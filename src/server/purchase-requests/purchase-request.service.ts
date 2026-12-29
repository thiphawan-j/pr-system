import { resolveConfirmedProductLinks } from "@/server/products/product.service";
import { pendingDashboardFilter, workQueueFilters, workQueuePage, WORK_QUEUE_PAGE_SIZE, type WorkQueueSearchParams } from "./work-queue";
import { assertLegacyProcurementWriter, poOwnsProcurement } from "@/server/purchase-orders/procurement-ownership";
import "server-only";

import { randomUUID } from "node:crypto";
import {
  ApprovalAction,
  NotificationType,
  Prisma,
  PurchaseRequestStatus,
  Role,
} from "@prisma/client";
import {
  toBangkokDateValue,
  toBangkokIsoString,
  toBangkokMonthValue,
  toUtcEndOfDayFromDateValue,
  toUtcStartOfDayFromDateValue,
} from "@/lib/format";
import type {
  DashboardSummary,
  PurchaseRequestAttachmentInput,
  PurchaseRequestDetail,
  PurchaseRequestFilters,
  PurchaseRequestListPage,
  PurchaseRequestItemInput,
  PurchaseRequestListItem,
  ReportsSummary,
  SessionUser,
} from "@/lib/types";
import {
  deleteSavedAttachmentFiles,
  toAttachmentCreateManyInput,
} from "@/server/attachments/attachment.service";
import {
  canApprovePurchaseRequest,
  canCancelPurchaseRequestAsOwner,
  canHandlePurchaseRequestCancellation,
  canManageRequestAsOwner,
  hasGlobalPurchaseRequestVisibility,
  isApprover,
  isManagementApprover,
  isPurchasing,
} from "@/server/auth/authorization";
import {
  createNotifications,
  getUnreadNotificationCount,
  listNotificationsForUser,
} from "@/server/notifications/notification.service";
import { calculatePurchaseOrderPricing, calculateTaxLine } from "@/lib/purchase-order-tax";
import { MAX_DOCUMENT_ATTACHMENTS, MAX_ITEM_PHOTOS } from "@/lib/attachment-limits";
import { MAX_RECEIPT_QUANTITY } from "@/lib/receipt-quantity";
import { getDb } from "@/server/db";
import { AppError, invariant } from "@/server/shared/errors";
import type {
  ClosePurchaseRequestInput,
  ReceiptEntryInput,
} from "@/server/purchase-requests/purchase-request.schemas";
import {
  findApproverForDepartment,
  findPrimaryPurchasingUser,
} from "@/server/users/user.service";

type PersistedItem = {
  itemName: string;
  description?: string;
  supplierName?: string;
  quantity: number;
  unit?: string;
  unitPrice: number;
  amount: number;
};

type PurchaseRequestMediaInput = {
  attachments?: PurchaseRequestAttachmentInput[];
  itemPhotos?: ReadonlyMap<number, PurchaseRequestAttachmentInput[]>;
};

function assertDocumentAttachmentLimit(newCount: number, existingCount = 0) {
  invariant(newCount === 0 || existingCount + newCount <= MAX_DOCUMENT_ATTACHMENTS,
    `แนบไฟล์ได้สูงสุด ${MAX_DOCUMENT_ATTACHMENTS} ไฟล์`, 400);
}

function assertItemPhotoLimits(itemCount: number, photos: PurchaseRequestMediaInput["itemPhotos"], retainedCounts: number[] = []) {
  for (const [index, files] of photos ?? []) {
    invariant(Number.isSafeInteger(index) && index >= 0 && index < itemCount, "ข้อมูลรูปสินค้ากับรายการสินค้าไม่ตรงกัน", 400);
    invariant(files.length + (retainedCounts[index] ?? 0) <= MAX_ITEM_PHOTOS,
      `แนบรูปสินค้าได้สูงสุด ${MAX_ITEM_PHOTOS} รูปต่อรายการ`, 400);
  }
  invariant(retainedCounts.every((count) => count <= MAX_ITEM_PHOTOS),
    `แนบรูปสินค้าได้สูงสุด ${MAX_ITEM_PHOTOS} รูปต่อรายการ`, 400);
}

// Nested item creation may give every row the same timestamp. The IDs for a
// batch with photos therefore retain the input order as a tie-breaker, while
// remaining opaque and unique outside that batch.
function allocatePhotoItemIds(itemCount: number, hasPhotos: boolean) {
  if (!hasPhotos) return new Map<number, string>();
  const prefix = randomUUID();
  return new Map(Array.from({ length: itemCount }, (_, index) => [index, `${prefix}-${String(index).padStart(8, "0")}`]));
}

async function insertItemPhotos(
  transaction: Prisma.TransactionClient,
  purchaseRequestId: string,
  uploadedById: string,
  photos: PurchaseRequestMediaInput["itemPhotos"],
  photoItemIds: ReadonlyMap<number, string>,
) {
  const data = [...(photos ?? [])].flatMap(([index, files]) => {
    const purchaseRequestItemId = photoItemIds.get(index);
    invariant(purchaseRequestItemId, "ข้อมูลรูปสินค้ากับรายการสินค้าไม่ตรงกัน", 400);
    return files.map((file) => ({ ...file, purchaseRequestId, purchaseRequestItemId, uploadedById }));
  });
  if (data.length) await transaction.purchaseRequestAttachment.createMany({ data });
}

const purchaseRequestInclude = {
  requester: true,
  purchaseOrders: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: {
    _count: { select: { items: true } }, changes: { where: { status: "PENDING" }, select: { id: true } },
    items: { orderBy: { position: "asc" } },
    purchaseRequests: { select: {
      id: true, requesterId: true, department: true, currentApproverId: true,
      approvals: { where: { action: "APPROVED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { approverId: true } },
    } },
  } },
  currentApprover: true,
  cancelledBy: true,
  items: {
    include: { product: { select: { isActive: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  receipts: {
    include: {
      recordedBy: { select: { id: true, name: true } },
      items: { include: { item: { select: { itemName: true } }, purchaseOrderItem: { select: { itemName: true } } } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
  approvals: {
    include: {
      approver: true,
    },
    orderBy: {
      createdAt: "asc",
    },
  },
  attachments: {
    include: {
      uploadedBy: true,
    },
    orderBy: {
      createdAt: "asc",
    },
  },
} satisfies Prisma.PurchaseRequestInclude;

const receivingPurchaseOrders = {
  orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  select: { status: true, supplierName: true, taxMode: true, vatRate: true, items: { orderBy: { position: "asc" } } },
} satisfies Prisma.PurchaseOrderFindManyArgs;

type ReceivingRequest = {
  id: string;
  items: Prisma.PurchaseRequestItemGetPayload<object>[];
  purchaseOrders: Array<Pick<Prisma.PurchaseOrderGetPayload<object>, "status" | "supplierName" | "taxMode" | "vatRate"> & { items: Prisma.PurchaseOrderItemGetPayload<object>[] }>;
};

// Once POs exist, their lines and counters are the source of receiving
// quantities. PR specification updates do not rewrite these receiving balances.
// Linked lines retain their old public identity for existing receipt clients.
function receivingRows(request: ReceivingRequest) {
  if (request.purchaseOrders.length) {
    return request.purchaseOrders.filter((order) => order.status === "ISSUED").flatMap((order) => order.items.filter((item) => item.sourcePurchaseRequestId === request.id).map((item) => ({
      ...item,
      id: item.purchaseRequestItemId ?? item.id,
      sourceItemId: item.purchaseRequestItemId,
      purchaseOrderItemId: item.id,
      supplierName: order.supplierName, taxMode: item.taxMode ?? order.taxMode, vatRate: order.vatRate,
    })));
  }
  return request.items.map((item) => ({ ...item, sourceItemId: item.id, purchaseOrderItemId: null }));
}

// Unissued rows are still outstanding procurement. They can be explicitly
// closed by Purchasing, but can never be received against an unrelated PO.
function unissuedRows(request: ReceivingRequest) {
  if (!request.purchaseOrders.length) return [];
  const assigned = new Set(receivingRows(request).flatMap((item) => item.sourceItemId ? [item.sourceItemId] : []));
  return request.items.filter((item) => !assigned.has(item.id)).map((item) => ({
    ...item, sourceItemId: item.id, purchaseOrderItemId: null,
  }));
}

function settlementRows(request: ReceivingRequest) {
  return [...receivingRows(request), ...unissuedRows(request)];
}

function receiptLineSource(item: ReturnType<typeof receivingRows>[number]) {
  return { itemId: item.sourceItemId, purchaseOrderItemId: item.purchaseOrderItemId };
}

type ReceivingBalance = Pick<Prisma.PurchaseRequestItemGetPayload<object>, "quantity" | "receivedQuantity" | "closedQuantity">;

function remainingReceivingQuantity(item: ReceivingBalance) {
  return Prisma.Decimal.max(0, new Prisma.Decimal(item.quantity).minus(item.receivedQuantity).minus(item.closedQuantity));
}

function isReceivingSettled(item: ReceivingBalance) {
  return item.receivedQuantity.plus(item.closedQuantity).gte(item.quantity);
}

function receivingBalanceDto(item: ReceivingBalance) {
  return {
    receivedQuantity: decimalToNumber(item.receivedQuantity),
    closedQuantity: decimalToNumber(item.closedQuantity),
    remainingQuantity: decimalToNumber(remainingReceivingQuantity(item)),
    overReceivedQuantity: decimalToNumber(Prisma.Decimal.max(0, item.receivedQuantity.minus(item.quantity))),
  };
}

function validatedReceiptQuantity(value: number) {
  const quantity = new Prisma.Decimal(value);
  invariant(quantity.isFinite() && quantity.gt(0) && quantity.decimalPlaces() <= 3, "จำนวนต้องมากกว่า 0 และมีทศนิยมไม่เกิน 3 ตำแหน่ง", 400);
  invariant(quantity.lte(MAX_RECEIPT_QUANTITY), "จำนวนรับสินค้ามากเกินขอบเขตที่รองรับ", 400);
  return quantity;
}

function resolveReceivedMeasurement(entry: ReceiptEntryInput["items"][number], quantity: Prisma.Decimal, unit: string | null) {
  const receivedUnit = entry.receivedUnit?.trim() ?? unit;
  if (entry.receivedUnit !== undefined) {
    invariant(receivedUnit, "กรุณาระบุหน่วยรับสินค้า", 400);
    invariant(receivedUnit.length <= 50, "หน่วยรับสินค้าต้องไม่เกิน 50 ตัวอักษร", 400);
  }
  const receivedQuantity = entry.receivedQuantity === undefined
    ? quantity
    : validatedReceiptQuantity(entry.receivedQuantity);
  if (unit && receivedUnit !== unit) {
    invariant(entry.receivedQuantity !== undefined, "กรุณาระบุจำนวนที่รับจริงเมื่อหน่วยรับสินค้าแตกต่างจากหน่วยสั่งซื้อ", 400);
  } else {
    invariant(receivedQuantity.equals(quantity), "จำนวนที่รับจริงและจำนวนเทียบเท่าหน่วยสั่งซื้อต้องเท่ากันเมื่อใช้หน่วยเดียวกัน", 400);
  }
  return { receivedQuantity, receivedUnit };
}

async function incrementReceivingQuantity(
  transaction: Prisma.TransactionClient,
  item: ReturnType<typeof receivingRows>[number],
  field: "receivedQuantity" | "closedQuantity",
  quantity: Prisma.Decimal,
) {
  const data = { [field]: { increment: quantity } };
  if (item.purchaseOrderItemId) {
    await transaction.purchaseOrderItem.update({ where: { id: item.purchaseOrderItemId }, data });
  } else {
    await transaction.purchaseRequestItem.update({ where: { id: item.sourceItemId! }, data });
  }
}

const purchaseRequestListSelect = {
  id: true,
  prNumber: true,
  requestDate: true,
  receivedAt: true,
  receipts: { where: { action: "CLOSE_REMAINDER" }, select: { id: true }, take: 1 },
  updatedAt: true,
  requesterId: true,
  department: true,
  reason: true,
  urgency: true,
  status: true,
  totalAmount: true,
  items: {
    select: { itemName: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 2,
  },
  requester: {
    select: {
      name: true,
    },
  },
  currentApprover: {
    select: {
      name: true,
    },
  },
  approvals: {
    select: {
      comment: true,
    },
    orderBy: {
      createdAt: "desc",
    },
    take: 1,
  },
  _count: {
    select: {
      items: true,
      receipts: true,
    },
  },
} satisfies Prisma.PurchaseRequestSelect;

function decimalToNumber(value: Prisma.Decimal | number) {
  return Number(value);
}

function toPersistedItems(items: PurchaseRequestItemInput[]): PersistedItem[] {
  return items.map((item) => ({
    itemName: item.itemName,
    description: item.description,
    supplierName: item.supplierName,
    quantity: item.quantity,
    unit: item.unit,
    // Persist zero instead of null so older databases that still expect a
    // non-null unit price do not crash on valid "price omitted" requests.
    unitPrice:
      item.unitPrice === undefined ? 0 : Number(item.unitPrice.toFixed(2)),
    amount: Number((item.quantity * (item.unitPrice ?? 0)).toFixed(2)),
  }));
}

function calculateTotal(items: PersistedItem[]) {
  return Number(
    items.reduce((sum, item) => sum + item.amount, 0).toFixed(2),
  );
}

function parseDateValueAsUtc(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

function formatUtcDateValue(value: Date) {
  return value.toISOString().slice(0, 10);
}

function addDaysToDateValue(value: string, days: number) {
  const next = parseDateValueAsUtc(value);
  next.setUTCDate(next.getUTCDate() + days);

  return formatUtcDateValue(next);
}

function getWeekStartDateValue(value: string) {
  const date = parseDateValueAsUtc(value);
  const day = date.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  date.setUTCDate(date.getUTCDate() + diff);

  return formatUtcDateValue(date);
}

function addMonthsToDateValue(value: string, months: number) {
  const date = parseDateValueAsUtc(value);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);

  return formatUtcDateValue(date);
}

function buildVisibleWhere(session: SessionUser): Prisma.PurchaseRequestWhereInput {
  if (hasGlobalPurchaseRequestVisibility(session)) {
    return {};
  }

  if (session.role === "EMPLOYEE") {
    return { requesterId: session.id };
  }

  if (session.role === "APPROVER") {
    return {
      OR: [
        { department: session.department },
        { currentApproverId: session.id },
        { requesterId: session.id },
      ],
    };
  }

  return {};
}

function buildFilterWhere(
  session: SessionUser,
  filters: PurchaseRequestFilters,
  paginatedList = false,
): Prisma.PurchaseRequestWhereInput {
  const andConditions: Prisma.PurchaseRequestWhereInput[] = [buildVisibleWhere(session)];

  if (filters.query) {
    andConditions.push({
      OR: [
        { prNumber: { contains: filters.query, mode: "insensitive" } },
        { reason: { contains: filters.query, mode: "insensitive" } },
        { requester: { name: { contains: filters.query, mode: "insensitive" } } },
        {
          items: {
            some: {
              OR: [
                { itemName: { contains: filters.query, mode: "insensitive" } },
                { description: { contains: filters.query, mode: "insensitive" } },
                { supplierName: { contains: filters.query, mode: "insensitive" } },
              ],
            },
          },
        },
      ],
    });
  }

  const selectedStatuses = Array.isArray(filters.status)
    ? filters.status
    : filters.status && filters.status !== "ALL" ? [filters.status] : [];

  if (selectedStatuses.length) {
    const statusConditions = selectedStatuses.map((status): Prisma.PurchaseRequestWhereInput => {
      if (status === "AWAITING_RECEIPT_REFERENCES") {
        return {
          status: PurchaseRequestStatus.ORDERED,
          receivedAt: { not: null },
        };
      }

      if (status === "PARTIALLY_RECEIVED") {
        invariant(paginatedList, "สถานะรับบางส่วนใช้ได้เฉพาะรายการ PR", 400);
        return {
          status: PurchaseRequestStatus.ORDERED,
          receivedAt: null,
          receipts: { some: { action: "RECEIVED" } },
        };
      }

      if (status === "ORDERED") {
        return {
          status: PurchaseRequestStatus.ORDERED,
          receivedAt: null,
          ...(paginatedList ? { receipts: { none: { action: "RECEIVED" as const } } } : {}),
        };
      }

      return { status };
    });

    andConditions.push({ OR: statusConditions });
  }

  if (filters.urgency && filters.urgency !== "ALL") {
    andConditions.push({
      urgency: filters.urgency,
    });
  }

  if (filters.preset) {
    switch (filters.preset) {
      case "pending":
        andConditions.push(pendingDashboardFilter(session));
        break;
      case "approved":
        andConditions.push({
          status: {
            in: [
              PurchaseRequestStatus.APPROVED,
              PurchaseRequestStatus.CANCEL_REQUESTED,
              PurchaseRequestStatus.ORDERED,
              PurchaseRequestStatus.COMPLETED,
            ],
          },
        });
        break;
      case "rejected":
        andConditions.push({ status: PurchaseRequestStatus.REJECTED });
        break;
      case "needs_revision":
        andConditions.push({
          status: {
            in: [
              PurchaseRequestStatus.NEED_REVISION,
              PurchaseRequestStatus.NEED_CLARIFICATION,
            ],
          },
        });
        break;
      case "awaiting_receipt":
        andConditions.push({
          status: PurchaseRequestStatus.ORDERED,
          receivedAt: null,
        });
        break;
    }
  }

  if (filters.department && filters.department !== "ALL") {
    andConditions.push({
      department: filters.department,
    });
  }

  if (filters.from || filters.to) {
    andConditions.push({
      requestDate: {
        gte: filters.from ? toUtcStartOfDayFromDateValue(filters.from) : undefined,
        lte: filters.to ? toUtcEndOfDayFromDateValue(filters.to) : undefined,
      },
    });
  }

  return {
    AND: andConditions,
  };
}

function buildSortOrder(sort: PurchaseRequestFilters["sort"]) {
  switch (sort) {
    case "pr_asc":
      return [{ prNumber: "asc" }] satisfies Prisma.PurchaseRequestOrderByWithRelationInput[];
    case "updated_desc":
      return [{ updatedAt: "desc" }, { prNumber: "desc" }] satisfies Prisma.PurchaseRequestOrderByWithRelationInput[];
    case "status_asc":
      return [{ status: "asc" }, { prNumber: "desc" }] satisfies Prisma.PurchaseRequestOrderByWithRelationInput[];
    case "pr_desc":
    default:
      return [{ prNumber: "desc" }] satisfies Prisma.PurchaseRequestOrderByWithRelationInput[];
  }
}

function toListItem(
  request: Prisma.PurchaseRequestGetPayload<{
    select: typeof purchaseRequestListSelect;
  }>,
) {
  const latestApproval = request.approvals[0];

  return {
    id: request.id,
    prNumber: request.prNumber,
    requestDate: toBangkokDateValue(request.requestDate),
    receivedAt: request.receivedAt ? toBangkokDateValue(request.receivedAt) : null,
    hasPartialReceipt: request._count.receipts > 0 && !request.receivedAt,
    hasClosedRemainder: request.receipts.length > 0,
    updatedAt: toBangkokIsoString(request.updatedAt),
    requesterId: request.requesterId,
    requesterName: request.requester.name,
    requesterDepartment: request.department,
    reason: request.reason,
    urgency: request.urgency,
    status: request.status,
    totalAmount: decimalToNumber(request.totalAmount),
    itemCount: request._count.items,
    itemNames: request.items.map((item) => item.itemName),
    currentApproverName: request.currentApprover?.name ?? null,
    latestComment: latestApproval?.comment ?? null,
  } satisfies PurchaseRequestListItem;
}

function taxLineDto(item: Pick<Prisma.PurchaseRequestItemGetPayload<object>, "amount" | "taxMode" | "vatRate" | "discountType" | "discountValue" | "orderDiscountAmount">): Pick<PurchaseRequestDetail["items"][number], "taxMode" | "vatRate" | "netAmount" | "taxAmount" | "totalWithTax" | "discountType" | "discountValue" | "orderDiscountAmount" | "itemDiscountAmount" | "discountAmount" | "discountedAmount"> {
  const hasDiscount = item.discountType !== "NONE" || !item.discountValue.equals(0) || !item.orderDiscountAmount.equals(0);
  if (item.taxMode === "UNSPECIFIED" && item.vatRate.equals(7) && !hasDiscount) return {};
  const pricing = calculatePurchaseOrderPricing([{ amount: item.amount.toString(), discountType: item.discountType, discountValue: Number(item.discountValue) }], item.taxMode, Number(item.vatRate), { discountType: item.orderDiscountAmount.equals(0) ? "NONE" : "AMOUNT", discountValue: Number(item.orderDiscountAmount) });
  const line = pricing.lines[0]!;
  return {
    taxMode: item.taxMode, vatRate: Number(item.vatRate), netAmount: line.netAmount, taxAmount: line.taxAmount, totalWithTax: line.totalAmount,
    ...(hasDiscount ? { discountType: item.discountType, discountValue: Number(item.discountValue), orderDiscountAmount: line.orderDiscountAmount, itemDiscountAmount: line.itemDiscountAmount, discountAmount: line.discountAmount, discountedAmount: line.discountedAmount } : {}),
  };
}

function toDetail(
  request: Prisma.PurchaseRequestGetPayload<{
    include: typeof purchaseRequestInclude;
  }>,
  session: SessionUser,
) {
  const activeOrders = request.purchaseOrders.filter((order) => order.status === "ISSUED");
  const orderedSourceIds = new Set(activeOrders.flatMap((order) => order.items.filter((item) => item.sourcePurchaseRequestId === request.id).flatMap((item) => item.purchaseRequestItemId ? [item.purchaseRequestItemId] : [])));
  const hasPendingChange = activeOrders.some((order) => order.changes.length > 0);
  const canOrderItem = (item: typeof request.items[number]) => !hasPendingChange
    && (request.status === "APPROVED" || request.status === "ORDERED" && request.purchaseOrders.length > 0)
    && !orderedSourceIds.has(item.id) && item.receivedQuantity.isZero() && item.closedQuantity.isZero();
  const receivingItems = receivingRows(request).map((item) => ({
    id: item.id,
    itemName: item.itemName,
    description: item.description ?? undefined,
    supplierName: item.supplierName ?? undefined,
    quantity: item.quantity,
    ...receivingBalanceDto(item),
    unit: item.unit ?? undefined,
    unitPrice: item.unitPrice === null ? undefined : decimalToNumber(item.unitPrice),
    amount: decimalToNumber(item.amount),
    ...taxLineDto(item),
  }));
  return {
    id: request.id,
    prNumber: request.prNumber,
    requestDate: toBangkokDateValue(request.requestDate),
    department: request.department,
    reason: request.reason,
    urgency: request.urgency,
    status: request.status,
    totalAmount: decimalToNumber(request.totalAmount),
    requester: {
      id: request.requester.id,
      employeeCode: request.requester.employeeCode,
      name: request.requester.name,
      email: request.requester.email,
      department: request.requester.department,
      role: request.requester.role,
      title: request.requester.title,
    },
    currentApprover: request.currentApprover
      ? {
          id: request.currentApprover.id,
          name: request.currentApprover.name,
          email: request.currentApprover.email,
          role: request.currentApprover.role,
        }
      : null,
    submittedAt: request.submittedAt ? toBangkokIsoString(request.submittedAt) : null,
    approvedAt: request.approvedAt ? toBangkokIsoString(request.approvedAt) : null,
    orderedAt: request.orderedAt ? toBangkokIsoString(request.orderedAt) : null,
    receivedAt: request.receivedAt ? toBangkokDateValue(request.receivedAt) : null,
    purchaseOrders: request.purchaseOrders.map((order) => {
      const canView = order.purchaseRequests.every((source) => {
        if (canApprovePurchaseRequest(session, source.approvals[0]?.approverId)) return true;
        try { assertCanViewPurchaseRequest(session, source.requesterId, source.department, source.currentApproverId); return true; }
        catch { return false; }
      });
      const ownItems = order.items.filter((item) => item.sourcePurchaseRequestId === request.id);
      return { id: order.id, poNumber: order.poNumber, supplierName: order.supplierName,
        issuedAt: toBangkokIsoString(order.issuedAt), status: order.status, canView,
        totalAmount: canView ? Number(order.totalAmount) : ownItems.reduce((sum, item) => sum + calculateTaxLine(
          item.amount.toString(), item.taxMode ?? order.taxMode, Number(order.vatRate), {
            discountType: item.discountType, discountValue: Number(item.discountValue), orderDiscountAmount: Number(item.orderDiscountAmount),
          },
        ).totalAmount, 0),
        itemCount: canView ? order._count.items : ownItems.length,
      };
    }),
    hasSharedPurchaseOrder: activeOrders.some((order) => order.purchaseRequests.length > 1),
    orderableItemCount: request.items.filter(canOrderItem).length,
    hasPendingPurchaseOrderChange: hasPendingChange,
    canCloseOrder: isPurchasing(session) &&
      request.status === PurchaseRequestStatus.ORDERED &&
      !hasPendingChange,
    receiptVersion: request.receiptVersion,
    receivingItems,
    hasPartialReceipt: receivingItems.some((item) => item.receivedQuantity > 0) && !request.receivedAt,
    receipts: request.receipts.map((receipt) => ({
      id: receipt.id,
      action: receipt.action,
      receivedDate: toBangkokDateValue(receipt.receivedDate),
      comment: receipt.comment,
      overReceiptReason: receipt.overReceiptReason,
      receiptNumber: receipt.receiptNumber,
      taxInvoiceNumber: receipt.taxInvoiceNumber,
      createdAt: toBangkokIsoString(receipt.createdAt),
      recordedBy: receipt.recordedBy,
      items: receipt.items.map((item) => ({
        itemId: item.itemId ?? item.purchaseOrderItemId!,
        itemName: item.purchaseOrderItem?.itemName ?? item.item!.itemName,
        quantity: decimalToNumber(item.quantity),
        unit: item.unit,
        ...(receipt.action === "RECEIVED" ? {
          receivedQuantity: decimalToNumber(item.receivedQuantity ?? item.quantity),
          receivedUnit: item.receivedUnit ?? item.unit,
        } : {}),
      })),
    })),
    completedAt: request.completedAt ? toBangkokIsoString(request.completedAt) : null,
    cancellationRequestedAt: request.cancellationRequestedAt
      ? toBangkokIsoString(request.cancellationRequestedAt)
      : null,
    cancelledAt: request.cancelledAt
      ? toBangkokIsoString(request.cancelledAt)
      : null,
    cancellationReason: request.cancellationReason ?? null,
    cancellationReference: request.cancellationReference ?? null,
    cancelledBy: request.cancelledBy
      ? {
          id: request.cancelledBy.id,
          name: request.cancelledBy.name,
          email: request.cancelledBy.email,
          role: request.cancelledBy.role,
        }
      : null,
    receiptNumber: request.receiptNumber ?? null,
    taxInvoiceNumber: request.taxInvoiceNumber ?? null,
    receiptReferenceNote: request.receiptReferenceNote ?? null,
    createdAt: toBangkokIsoString(request.createdAt),
    updatedAt: toBangkokIsoString(request.updatedAt),
    orderPreparationVersion: request.updatedAt.toISOString(),
    items: request.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      productIsActive: item.product?.isActive,
      productCodeSnapshot: item.productCodeSnapshot,
      productNameSnapshot: item.productNameSnapshot,
      canOrder: canOrderItem(item),
      itemName: item.itemName,
      description: item.description ?? undefined,
      supplierName: item.supplierName ?? undefined,
      quantity: item.quantity,
      ...receivingBalanceDto(item),
      unit: item.unit ?? undefined,
      unitPrice:
        item.unitPrice === null
          ? undefined
          : (() => {
              const unitPrice = decimalToNumber(item.unitPrice);
              return unitPrice === 0 && decimalToNumber(item.amount) === 0 && request.purchaseOrders.length === 0
                ? undefined
                : unitPrice;
            })(),
      amount: decimalToNumber(item.amount),
      ...taxLineDto(item),
    })),
    attachments: request.attachments.map((attachment) => ({
      id: attachment.id,
      itemId: attachment.purchaseRequestItemId,
      originalName: attachment.originalName,
      storedName: attachment.storedName,
      mimeType: attachment.mimeType,
      size: attachment.size,
      storagePath: attachment.storagePath,
      createdAt: toBangkokIsoString(attachment.createdAt),
      uploadedBy: {
        id: attachment.uploadedBy.id,
        employeeCode: attachment.uploadedBy.employeeCode,
        name: attachment.uploadedBy.name,
        email: attachment.uploadedBy.email,
        department: attachment.uploadedBy.department,
        role: attachment.uploadedBy.role,
        title: attachment.uploadedBy.title,
      },
    })),
    approvals: request.approvals.map((approval) => ({
      id: approval.id,
      action: approval.action,
      comment: approval.comment,
      stepLabel: approval.stepLabel,
      createdAt: toBangkokIsoString(approval.createdAt),
      approver: {
        id: approval.approver.id,
        employeeCode: approval.approver.employeeCode,
        name: approval.approver.name,
        email: approval.approver.email,
        department: approval.approver.department,
        role: approval.approver.role,
        title: approval.approver.title,
      },
    })),
  } satisfies PurchaseRequestDetail;
}

export function assertCanViewPurchaseRequest(
  session: SessionUser,
  requesterId: string,
  department: string,
  currentApproverId?: string | null,
) {
  if (hasGlobalPurchaseRequestVisibility(session)) {
    return;
  }

  if (
    session.role === "APPROVER" &&
    (session.department === department || currentApproverId === session.id)
  ) {
    return;
  }

  if (session.id === requesterId) {
    return;
  }

  throw new AppError("คุณไม่มีสิทธิ์ดูเอกสารนี้", 403);
}

function assertEditableDraft(
  session: SessionUser,
  request: {
    requesterId: string;
    status: PurchaseRequestStatus;
  },
) {
  invariant(
    canManageRequestAsOwner(session, request.requesterId),
    "คุณไม่มีสิทธิ์แก้ไขเอกสารนี้",
    403,
  );
  invariant(
    isEditableRequestStatus(request.status),
    "เอกสารนี้ไม่สามารถแก้ไขได้",
    400,
  );
}

function isEditableRequestStatus(status: PurchaseRequestStatus) {
  return status === PurchaseRequestStatus.DRAFT || isPurchasingReturnStatus(status);
}

function isPurchasingReturnStatus(status: PurchaseRequestStatus) {
  return (
    status === PurchaseRequestStatus.NEED_REVISION ||
    status === PurchaseRequestStatus.NEED_CLARIFICATION
  );
}

async function generateNextPrNumber(requestDate: Date) {
  const db = getDb();
  const [year, month] = toBangkokMonthValue(requestDate).split("-");
  const prefix = `PR-${year}${month}`;

  const latest = await db.purchaseRequest.findFirst({
    where: {
      prNumber: {
        startsWith: prefix,
      },
    },
    orderBy: {
      prNumber: "desc",
    },
  });

  const nextSequence = latest
    ? Number(latest.prNumber.slice(-4)) + 1
    : 1;

  return `${prefix}-${`${nextSequence}`.padStart(4, "0")}`;
}

async function notifySubmission(
  requestId: string,
  prNumber: string,
  requesterName: string,
  approverId: string,
) {
  await createNotifications([
    {
      userId: approverId,
      title: "มี PR ใหม่รออนุมัติ",
      message: `${prNumber} จาก ${requesterName} ถูกส่งเข้าระบบแล้ว`,
      link: `/purchase-requests/${requestId}`,
      type: NotificationType.INFO,
    },
  ]);
}

async function notifyApprovalResult(input: {
  requestId: string;
  prNumber: string;
  requesterId: string;
  action: "APPROVED" | "REJECTED" | "RETURNED";
  purchasingUserId?: string | null;
}) {
  const notifications: Array<{
    userId: string;
    title: string;
    message: string;
    link: string;
    type: NotificationType;
  }> = [];

  if (input.action === "APPROVED") {
    notifications.push({
      userId: input.requesterId,
      title: "PR ได้รับการอนุมัติแล้ว",
      message: `${input.prNumber} ผ่านการอนุมัติและส่งต่อให้ฝ่ายจัดซื้อ`,
      link: `/purchase-requests/${input.requestId}`,
      type: NotificationType.SUCCESS,
    });

    if (input.purchasingUserId) {
      notifications.push({
        userId: input.purchasingUserId,
        title: "มี PR พร้อมดำเนินการสั่งซื้อ",
        message: `${input.prNumber} ได้รับการอนุมัติครบถ้วนแล้ว`,
        link: `/purchase-requests/${input.requestId}`,
        type: NotificationType.INFO,
      });
    }
  }

  if (input.action === "REJECTED") {
    notifications.push({
      userId: input.requesterId,
      title: "PR ถูกปฏิเสธ",
      message: `${input.prNumber} ถูกปฏิเสธ กรุณาตรวจสอบหมายเหตุ`,
      link: `/purchase-requests/${input.requestId}`,
      type: NotificationType.ERROR,
    });
  }

  if (input.action === "RETURNED") {
    notifications.push({
      userId: input.requesterId,
      title: "PR ถูกส่งกลับแก้ไข",
      message: `${input.prNumber} ต้องการข้อมูลเพิ่มเติมก่อนอนุมัติ`,
      link: `/purchase-requests/${input.requestId}`,
      type: NotificationType.WARNING,
    });
  }

  await createNotifications(notifications);
}

async function notifyPurchasingReturn(input: {
  requestId: string;
  prNumber: string;
  requesterId: string;
  action: "REQUEST_REVISION" | "REQUEST_CLARIFICATION";
}) {
  await createNotifications([
    {
      userId: input.requesterId,
      title:
        input.action === "REQUEST_REVISION"
          ? "PR รอแก้ไขจากผู้ขอซื้อ"
          : "PR ต้องการข้อมูลเพิ่มเติม",
      message:
        input.action === "REQUEST_REVISION"
          ? `${input.prNumber} ถูกฝ่ายจัดซื้อส่งกลับให้แก้ไข กรุณาตรวจสอบเหตุผล`
          : `${input.prNumber} ฝ่ายจัดซื้อต้องการข้อมูลเพิ่มเติม กรุณาตรวจสอบคำถาม`,
      link: `/purchase-requests/${input.requestId}`,
      type:
        input.action === "REQUEST_REVISION"
          ? NotificationType.ERROR
          : NotificationType.WARNING,
    },
  ]);
}

async function notifyProgressUpdate(input: {
  requestId: string;
  prNumber: string;
  requesterId: string;
  action: "ORDERED" | "COMPLETED";
}) {
  await createNotifications([
    {
      userId: input.requesterId,
      title:
        input.action === "ORDERED"
          ? "PR อยู่ระหว่างจัดซื้อ"
          : "PR ดำเนินการเสร็จสมบูรณ์",
      message:
        input.action === "ORDERED"
          ? `${input.prNumber} ถูกส่งคำสั่งซื้อแล้ว`
          : `${input.prNumber} ถูกปิดงานเรียบร้อยแล้ว`,
      link: `/purchase-requests/${input.requestId}`,
      type: NotificationType.SUCCESS,
    },
  ]);
}

async function notifyReceiptReferencesPending(input: {
  requestId: string;
  prNumber: string;
  purchasingUserId: string;
}) {
  await createNotifications([
    {
      userId: input.purchasingUserId,
      title: "PR รอกรอกเลขเอกสาร",
      message: `${input.prNumber} มีการยืนยันรับของแล้ว กรุณาบันทึกเลขรับของหรือใบกำกับภาษี`,
      link: `/purchase-requests/${input.requestId}`,
      type: NotificationType.WARNING,
    },
  ]);
}

async function notifyCancellationRequested(input: {
  requestId: string;
  prNumber: string;
  requesterId: string;
  purchasingUserId: string;
  actorId: string;
}) {
  const recipientIds = new Set<string>();

  if (input.purchasingUserId !== input.actorId) {
    recipientIds.add(input.purchasingUserId);
  }

  if (input.requesterId !== input.actorId) {
    recipientIds.add(input.requesterId);
  }

  await createNotifications(
    Array.from(recipientIds).map((userId) => ({
      userId,
      title: "มีคำขอยกเลิก PR",
      message: `${input.prNumber} รอฝ่ายจัดซื้อยืนยันการยกเลิก`,
      link: `/purchase-requests/${input.requestId}`,
      type: NotificationType.WARNING,
    })),
  );
}

async function notifyCancellationCompleted(input: {
  requestId: string;
  prNumber: string;
  requesterId: string;
  currentApproverId?: string | null;
  actorId: string;
}) {
  const recipientIds = new Set<string>();

  if (input.requesterId !== input.actorId) {
    recipientIds.add(input.requesterId);
  }

  if (input.currentApproverId && input.currentApproverId !== input.actorId) {
    recipientIds.add(input.currentApproverId);
  }

  await createNotifications(
    Array.from(recipientIds).map((userId) => ({
      userId,
      title: "PR ถูกยกเลิกแล้ว",
      message: `${input.prNumber} ถูกยกเลิกแล้ว กรุณาตรวจสอบเหตุผล`,
      link: `/purchase-requests/${input.requestId}`,
      type: NotificationType.ERROR,
    })),
  );
}

async function notifyCancellationDeclined(input: {
  requestId: string;
  prNumber: string;
  requesterId: string;
  actorId: string;
}) {
  if (input.requesterId === input.actorId) {
    return;
  }

  await createNotifications([
    {
      userId: input.requesterId,
      title: "คำขอยกเลิก PR ไม่ได้รับอนุมัติ",
      message: `${input.prNumber} ดำเนินการจัดซื้อต่อตามเดิม กรุณาตรวจสอบเหตุผล`,
      link: `/purchase-requests/${input.requestId}`,
      type: NotificationType.WARNING,
    },
  ]);
}

async function sendCancellationNotification(
  notification: () => Promise<void>,
) {
  try {
    await notification();
  } catch (error) {
    // The state transition and its audit entry are already committed. A
    // notification outage must not make a successful cancellation look failed.
    console.error("[purchase-requests] failed to create cancellation notification", error);
  }
}

export async function listPurchaseRequests(
  session: SessionUser,
  filters: PurchaseRequestFilters,
  limit?: number,
) {
  const db = getDb();
  const where = buildFilterWhere(session, filters);
  const orderBy = buildSortOrder(filters.sort);

  const requests = await db.purchaseRequest.findMany({
    where,
    select: purchaseRequestListSelect,
    orderBy,
    take: limit,
  });

  return requests.map(toListItem);
}

export async function listPurchaseRequestsPage(
  session: SessionUser,
  filters: PurchaseRequestFilters,
  pagination: {
    page: number;
    limit: number;
  },
) {
  const db = getDb();
  const where = buildFilterWhere(session, filters, true);
  const orderBy = buildSortOrder(filters.sort);
  const limit = pagination.limit;
  const totalCount = await db.purchaseRequest.count({ where });
  const totalPages = Math.ceil(totalCount / limit);
  const page = totalPages > 0 ? Math.min(pagination.page, totalPages) : 1;

  const requests = await db.purchaseRequest.findMany({
    where,
    select: {
      ...purchaseRequestListSelect,
      _count: { select: { items: true, receipts: { where: { action: "RECEIVED" } } } },
    },
    orderBy,
    skip: (page - 1) * limit,
    take: limit,
  });

  const hasMore = page < totalPages;
  const items = requests.map(toListItem);

  return {
    items,
    page,
    limit,
    totalCount,
    totalPages,
    hasMore,
    nextPage: hasMore ? page + 1 : null,
  } satisfies PurchaseRequestListPage;
}

export async function getPurchaseRequestById(id: string, session: SessionUser) {
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
    include: purchaseRequestInclude,
  });

  if (!request) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  assertCanViewPurchaseRequest(
    session,
    request.requesterId,
    request.department,
    request.currentApproverId,
  );

  return toDetail(request, session);
}

export async function addPurchaseRequestComment(
  id: string,
  session: SessionUser,
  input: { comment: string },
) {
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
    select: {
      requesterId: true,
      department: true,
      currentApproverId: true,
    },
  });

  if (!request) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  assertCanViewPurchaseRequest(
    session,
    request.requesterId,
    request.department,
    request.currentApproverId,
  );

  await db.purchaseRequest.update({
    where: { id },
    data: {
      updatedAt: new Date(),
      approvals: {
        create: {
          approverId: session.id,
          action: ApprovalAction.COMMENTED,
          comment: input.comment,
        },
      },
    },
  });
}

export async function createPurchaseRequest(
  session: SessionUser,
  input: {
    requestDate: string;
    department: string;
    reason: string;
    urgency: "LOW" | "NORMAL" | "HIGH" | "URGENT";
    items: PurchaseRequestItemInput[];
    submit: boolean;
    requesterComment?: string;
  } & PurchaseRequestMediaInput,
) {
  const db = getDb();
  assertDocumentAttachmentLimit(input.attachments?.length ?? 0);
  assertItemPhotoLimits(input.items.length, input.itemPhotos);
  if (input.itemPhotos?.size) {
    invariant(input.items.every((item) => item.id === undefined), "ไม่พบรายการสินค้าใน PR นี้", 400);
  }
  const photoItemIds = allocatePhotoItemIds(input.items.length, Boolean(input.itemPhotos?.size));
  const normalizedItems = toPersistedItems(input.items);
  const totalAmount = calculateTotal(normalizedItems);
  const requestDate = toUtcStartOfDayFromDateValue(input.requestDate);
  const prNumber = await generateNextPrNumber(requestDate);

  let currentApprover = null;
  if (input.submit) {
    currentApprover = await findApproverForDepartment(input.department, session.id);
    invariant(currentApprover, "ไม่พบผู้อนุมัติสำหรับแผนกนี้ กรุณาติดต่อผู้ดูแลระบบ", 400);
  }

  const request = await db.$transaction(async (transaction) => {
    const links = await resolveConfirmedProductLinks(transaction, input.items, session.id);
    const created = await transaction.purchaseRequest.create({
    data: {
      prNumber,
      requestDate,
      requesterId: session.id,
      currentApproverId: currentApprover?.id ?? null,
      department: input.department,
      reason: input.reason,
      urgency: input.urgency,
      status: input.submit
        ? PurchaseRequestStatus.PENDING_APPROVAL
        : PurchaseRequestStatus.DRAFT,
      submittedAt: input.submit ? new Date() : null,
      totalAmount,
      items: {
        create: normalizedItems.map((item, index) => ({
          ...item, ...links[index], id: photoItemIds.get(index),
        })),
      },
      attachments: input.attachments?.length
        ? {
            createMany: {
              data: toAttachmentCreateManyInput(input.attachments, session.id),
            },
          }
        : undefined,
      approvals: {
        create: {
          approverId: session.id,
          action: input.submit
            ? ApprovalAction.SUBMITTED
            : ApprovalAction.DRAFT_SAVED,
          stepLabel: "ผู้ขอซื้อ",
          comment: input.submit ? "สร้างและส่งเอกสารเข้าระบบ" : "บันทึกร่างเอกสาร",
        },
      },
    },
    });
    await insertItemPhotos(transaction, created.id, session.id, input.itemPhotos, photoItemIds);
    return created;
  });

  if (currentApprover) {
    try {
      await notifySubmission(request.id, request.prNumber, session.name, currentApprover.id);
    } catch (error) {
      console.error("[purchase-request-submission-notification]", error);
    }
  }

  return request.id;
}

export async function updatePurchaseRequest(
  id: string,
  session: SessionUser,
  input: {
    requestDate: string;
    department: string;
    reason: string;
    urgency: "LOW" | "NORMAL" | "HIGH" | "URGENT";
    items: PurchaseRequestItemInput[];
    submit: boolean;
    requesterComment?: string;
  } & PurchaseRequestMediaInput,
) {
  const db = getDb();
  const existing = await db.purchaseRequest.findUnique({
    where: { id },
    include: { items: { include: { photos: { select: { id: true, storagePath: true } } } } },
  });

  if (!existing) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  assertEditableDraft(session, existing);

  const existingItemsById = new Map(existing.items.map((item) => [item.id, item]));
  const retainedItemIds = input.items.flatMap((item) => item.id === undefined ? [] : [item.id]);
  invariant(new Set(retainedItemIds).size === retainedItemIds.length, "รายการสินค้าซ้ำกัน", 400);
  invariant(retainedItemIds.every((itemId) => existingItemsById.has(itemId)), "ไม่พบรายการสินค้าใน PR นี้", 400);
  const retainedPhotos = input.items.map((item) => item.id ? existingItemsById.get(item.id)?.photos ?? [] : []);
  const retainedPhotoCounts = retainedPhotos.map((photos) => photos.length);
  const photoItemIds = allocatePhotoItemIds(input.items.length, Boolean(input.itemPhotos?.size) || retainedPhotoCounts.some((count) => count > 0));
  const retainedItemIdSet = new Set(retainedItemIds);
  const removedPhotos = existing.items.filter((item) => !retainedItemIdSet.has(item.id)).flatMap((item) => item.photos);

  // Existing snapshots belong to the document, never refresh them from the catalog.
  const preserved = input.items.map((item) => {
    const old = existing.items.find((row) => row.id === item.id);
    if (old && (item.productId === undefined || item.productId === old.productId) && item.itemName === old.itemName && !item.productConfirmed) {
      return { productId: old.productId, productCodeSnapshot: old.productCodeSnapshot,
        productNameSnapshot: old.productNameSnapshot, productConfirmedById: old.productConfirmedById,
        productConfirmedAt: old.productConfirmedAt };
    }
    return null;
  });
  const normalizedItems = toPersistedItems(input.items);
  const totalAmount = calculateTotal(normalizedItems);
  const isReturningToPurchasing = isPurchasingReturnStatus(existing.status);
  let nextApproverId: string | null = null;

  // Any edit replaces the requested lines. Previous approval must never
  // authorize the new scope, even when Purchasing requested the revision.
  if (input.submit) {
    nextApproverId = (await findApproverForDepartment(input.department, existing.requesterId))?.id ?? null;
    invariant(nextApproverId, "ไม่พบผู้อนุมัติสำหรับแผนกนี้ กรุณาติดต่อผู้ดูแลระบบ", 400);
  }

  const nextStatus = input.submit
    ? PurchaseRequestStatus.PENDING_APPROVAL
    : existing.status;
  const updateComment = input.submit
    ? "แก้ไขและส่งเอกสารใหม่"
    : isReturningToPurchasing
      ? "แก้ไขเอกสารตามคำขอจัดซื้อ"
      : "แก้ไขร่างเอกสาร";
  const requesterComment = isReturningToPurchasing
    ? input.requesterComment?.trim()
    : undefined;
  const approvalHistory = [
    {
      approverId: session.id,
      action: input.submit
        ? ApprovalAction.SUBMITTED
        : ApprovalAction.DRAFT_SAVED,
      stepLabel: "ผู้ขอซื้อ",
      comment: updateComment,
    },
    ...(requesterComment
      ? [
          {
            approverId: session.id,
            action: ApprovalAction.COMMENTED,
            stepLabel: "ความเห็นจากผู้ขอซื้อ",
            comment: requesterComment,
          },
        ]
      : []),
  ];

  const claimedUpdatedAt = new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1));
  await db.$transaction(async (transaction) => {
    const links = await resolveConfirmedProductLinks(transaction, input.items.map((item, index) => preserved[index] ? {} : item), session.id);
    const claimed = await transaction.purchaseRequest.updateMany({
      where: {
        id,
        status: existing.status,
        updatedAt: existing.updatedAt,
      },
      data: {
        updatedAt: claimedUpdatedAt,
      },
    });

    invariant(
      claimed.count === 1,
      "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
      409,
    );
    assertItemPhotoLimits(input.items.length, input.itemPhotos, retainedPhotoCounts);
    // The compare-and-swap claim serializes this count check with attachment
    // deletion and another draft update. Legacy documents over the new limit
    // may still be edited as long as no more documents are added.
    if (input.attachments?.length) {
      const documentCount = await transaction.purchaseRequestAttachment.count({
        where: { purchaseRequestId: id, purchaseRequestItemId: null },
      });
      assertDocumentAttachmentLimit(input.attachments.length, documentCount);
    }

    invariant(await transaction.purchaseOrder.count({ where: { status: "ISSUED", purchaseRequests: { some: { id } } } }) === 0,
      "PR ที่มี PO ใช้งานอยู่ไม่สามารถเปลี่ยนรายการผ่านหน้า PR ได้", 409);
    // After cutover, even cancelled PO history belongs to the PO workspace.
    if (await transaction.purchaseOrder.count({ where: { purchaseRequests: { some: { id } } } })) {
      assertLegacyProcurementWriter();
    }
    await transaction.purchaseOrderItem.updateMany({
      where: { sourcePurchaseRequestId: id, purchaseOrder: { status: "CANCELLED" } },
      data: { purchaseRequestItemId: null },
    });
    await transaction.purchaseRequest.update({
      where: { id },
      data: {
        requestDate: toUtcStartOfDayFromDateValue(input.requestDate),
        updatedAt: claimedUpdatedAt,
        department: input.department,
        reason: input.reason,
        urgency: input.urgency,
        totalAmount,
        approvedAt: null,
        currentApproverId: input.submit
          ? nextApproverId
          : existing.currentApproverId,
        submittedAt: input.submit ? existing.submittedAt ?? new Date() : existing.submittedAt,
        status: nextStatus,
        items: {
          create: normalizedItems.map((item, index) => ({
            ...item, ...(preserved[index] ?? links[index]), id: photoItemIds.get(index),
          })),
        },
        approvals: {
          create: approvalHistory,
        },
      },
    });

    // New rows exist before moving their retained file references. Deleting
    // old rows afterwards cascades only the photos of removed line items.
    for (const [index, photos] of retainedPhotos.entries()) {
      if (!photos.length) continue;
      const moved = await transaction.purchaseRequestAttachment.updateMany({
        where: { purchaseRequestId: id, purchaseRequestItemId: input.items[index]!.id, id: { in: photos.map((photo) => photo.id) } },
        data: { purchaseRequestItemId: photoItemIds.get(index)! },
      });
      invariant(moved.count === photos.length, "ข้อมูลรูปสินค้ากับรายการสินค้าไม่ตรงกัน", 409);
    }
    await transaction.purchaseRequestItem.deleteMany({
      where: { purchaseRequestId: id, id: { in: existing.items.map((item) => item.id) } },
    });

    if (input.attachments?.length) {
      await transaction.purchaseRequestAttachment.createMany({
        data: input.attachments.map((attachment) => ({
          ...attachment,
          purchaseRequestId: id,
          uploadedById: session.id,
        })),
      });
    }
    await insertItemPhotos(transaction, id, session.id, input.itemPhotos, photoItemIds);
  });

  await deleteSavedAttachmentFiles(removedPhotos);

  if (nextApproverId && input.submit) {
    try {
      await notifySubmission(existing.id, existing.prNumber, session.name, nextApproverId);
    } catch (error) {
      console.error("[purchase-request-submission-notification]", error);
    }
  }

  return existing.id;
}

export async function deleteDraftPurchaseRequest(
  id: string,
  session: SessionUser,
) {
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
    select: {
      requesterId: true,
      status: true,
      submittedAt: true,
      updatedAt: true,
      attachments: {
        select: {
          storagePath: true,
        },
      },
    },
  });

  if (!request) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  invariant(
    canCancelPurchaseRequestAsOwner(session, request.requesterId),
    "คุณไม่มีสิทธิ์ลบร่างเอกสารนี้",
    403,
  );
  invariant(
    request.status === PurchaseRequestStatus.DRAFT && !request.submittedAt,
    "ลบได้เฉพาะร่างที่ยังไม่เคยส่งอนุมัติ",
    400,
  );

  const deleted = await db.purchaseRequest.deleteMany({
    where: {
      id,
      status: PurchaseRequestStatus.DRAFT,
      submittedAt: null,
      updatedAt: request.updatedAt,
    },
  });

  invariant(
    deleted.count === 1,
    "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
    409,
  );

  await deleteSavedAttachmentFiles(request.attachments);
}

type PurchaseRequestCancellationInput =
  | {
      action: "CANCEL";
      reason: string;
      cancellationReference?: string;
    }
  | {
      action: "REQUEST";
      reason: string;
    }
  | {
      action: "CONFIRM";
      reason?: string;
    }
  | {
      action: "REJECT";
      reason: string;
    };

function buildCancellationComment(
  reason: string,
  cancellationReference?: string,
) {
  return cancellationReference
    ? `${reason} | เลขอ้างอิงการยกเลิก PO: ${cancellationReference}`
    : reason;
}

function getCancellationDecisionStepLabel(session: SessionUser) {
  if (session.role === "ADMIN") {
    return "ผู้ดูแลระบบ";
  }

  if (isManagementApprover(session)) {
    return "บริหาร/จัดการ";
  }

  return "ฝ่ายจัดซื้อ";
}

/** Caller holds the same PR row lock used by PO issuance. */
async function assertNoPurchaseOrderForPrCancellation(transaction: Prisma.TransactionClient, id: string) {
  const linkedOrder = await transaction.purchaseOrder.findFirst({
    where: { OR: [{ purchaseRequestId: id }, { purchaseRequests: { some: { id } } }] },
    select: { id: true },
  });
  if (linkedOrder) assertLegacyProcurementWriter();
}

export async function updatePurchaseRequestCancellation(
  id: string,
  session: SessionUser,
  input: PurchaseRequestCancellationInput,
) {
  const cutover = poOwnsProcurement();
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
    include: { _count: { select: { receipts: true } } },
  });

  if (!request) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  invariant(
    session.id === request.requesterId ||
      canHandlePurchaseRequestCancellation(session),
    "คุณไม่มีสิทธิ์ดำเนินการยกเลิก PR นี้",
    403,
  );

  if (input.action === "REQUEST") {
    invariant(
      session.id === request.requesterId,
      "เฉพาะผู้ขอซื้อเท่านั้นที่ขอยกเลิก PR ที่อนุมัติแล้วได้",
      403,
    );
    invariant(
      request.status === PurchaseRequestStatus.APPROVED,
      "ขอยกเลิกได้เฉพาะ PR ที่อนุมัติแล้วและยังไม่เปิด PO",
      400,
    );

    const activeCurrentPurchasingUser = request.currentApproverId
      ? await db.user.findFirst({
          where: {
            id: request.currentApproverId,
            isActive: true,
            role: {
              in: [Role.PURCHASING, Role.ADMIN],
            },
          },
          select: {
            id: true,
          },
        })
      : null;
    const purchasingUserId =
      activeCurrentPurchasingUser?.id ??
      (await findPrimaryPurchasingUser())?.id ??
      null;

    invariant(purchasingUserId, "ไม่พบผู้รับผิดชอบฝ่ายจัดซื้อ", 400);

    await db.$transaction(async (transaction) => {
      if (cutover) {
        await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "PurchaseRequest" WHERE "id" = ${id} FOR UPDATE`);
        await assertNoPurchaseOrderForPrCancellation(transaction, id);
      }
      const updated = await transaction.purchaseRequest.updateMany({
        where: {
          id,
          status: PurchaseRequestStatus.APPROVED,
        },
        data: {
          status: PurchaseRequestStatus.CANCEL_REQUESTED,
          currentApproverId: purchasingUserId,
          cancellationRequestedAt: new Date(),
          cancellationReason: input.reason,
          cancellationReference: null,
          cancelledAt: null,
          cancelledById: null,
        },
      });

      invariant(
        updated.count === 1,
        "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
        409,
      );

      await transaction.approval.create({
        data: {
          purchaseRequestId: id,
          approverId: session.id,
          action: ApprovalAction.CANCELLATION_REQUESTED,
          stepLabel: "การยกเลิก PR",
          comment: input.reason,
        },
      });
    });

    await sendCancellationNotification(() =>
      notifyCancellationRequested({
        requestId: id,
        prNumber: request.prNumber,
        requesterId: request.requesterId,
        purchasingUserId,
        actorId: session.id,
      }),
    );
    return;
  }

  if (input.action === "CONFIRM" || input.action === "REJECT") {
    invariant(
      canHandlePurchaseRequestCancellation(session),
      "เฉพาะฝ่ายจัดซื้อ ผู้ดูแลระบบ หรือฝ่ายบริหาร/จัดการเท่านั้นที่พิจารณาคำขอยกเลิกได้",
      403,
    );
    invariant(
      session.id !== request.requesterId,
      "ผู้ขอซื้อไม่สามารถพิจารณาคำขอยกเลิกของตนเองได้",
      403,
    );
    invariant(
      request.status === PurchaseRequestStatus.CANCEL_REQUESTED,
      "เอกสารนี้ไม่ได้อยู่ในขั้นตอนรออนุมัติการยกเลิก",
      400,
    );

    const isConfirmed = input.action === "CONFIRM";

    await db.$transaction(async (transaction) => {
      if (cutover) {
        await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "PurchaseRequest" WHERE "id" = ${id} FOR UPDATE`);
        await assertNoPurchaseOrderForPrCancellation(transaction, id);
      }
      const updated = await transaction.purchaseRequest.updateMany({
        where: {
          id,
          status: PurchaseRequestStatus.CANCEL_REQUESTED,
        },
        data: isConfirmed
          ? {
              status: PurchaseRequestStatus.CANCELLED,
              currentApproverId: null,
              cancelledAt: new Date(),
              cancelledById: session.id,
            }
          : {
              status: PurchaseRequestStatus.APPROVED,
              cancellationRequestedAt: null,
              cancellationReason: null,
              cancellationReference: null,
              cancelledAt: null,
              cancelledById: null,
            },
      });

      invariant(
        updated.count === 1,
        "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
        409,
      );

      await transaction.approval.create({
        data: {
          purchaseRequestId: id,
          approverId: session.id,
          action: isConfirmed
            ? ApprovalAction.CANCELLED
            : ApprovalAction.CANCELLATION_DECLINED,
          stepLabel: getCancellationDecisionStepLabel(session),
          comment: input.reason,
        },
      });
    });

    if (isConfirmed) {
      await sendCancellationNotification(() =>
        notifyCancellationCompleted({
          requestId: id,
          prNumber: request.prNumber,
          requesterId: request.requesterId,
          currentApproverId: request.currentApproverId,
          actorId: session.id,
        }),
      );
    } else {
      await sendCancellationNotification(() =>
        notifyCancellationDeclined({
          requestId: id,
          prNumber: request.prNumber,
          requesterId: request.requesterId,
          actorId: session.id,
        }),
      );
    }
    return;
  }

  const isOrderedCancellation = request.status === PurchaseRequestStatus.ORDERED;
  const isOwnerCancellation =
    request.status === PurchaseRequestStatus.PENDING_APPROVAL ||
    request.status === PurchaseRequestStatus.NEED_REVISION ||
    request.status === PurchaseRequestStatus.NEED_CLARIFICATION ||
    (request.status === PurchaseRequestStatus.DRAFT && Boolean(request.submittedAt));

  if (isOrderedCancellation) {
    assertLegacyProcurementWriter();
    invariant(
      canHandlePurchaseRequestCancellation(session),
      "เฉพาะฝ่ายจัดซื้อ ผู้ดูแลระบบ หรือฝ่ายบริหาร/จัดการเท่านั้นที่ยกเลิก PR ที่เปิด PO แล้วได้",
      403,
    );
    invariant(
      !request.receivedAt && request._count.receipts === 0,
      "PR ที่รับของแล้วไม่สามารถยกเลิกได้",
      400,
    );
    invariant(
      input.cancellationReference,
      "กรุณาระบุเลขอ้างอิงการยกเลิก PO",
      400,
    );
    await assertNoPendingPurchaseOrderChanges(db, id);
  } else {
    invariant(isOwnerCancellation, "PR สถานะนี้ไม่สามารถยกเลิกได้", 400);
    invariant(
      canCancelPurchaseRequestAsOwner(session, request.requesterId),
      "เฉพาะผู้ขอซื้อ ผู้ดูแลระบบ หรือฝ่ายบริหาร/จัดการเท่านั้นที่ยกเลิก PR นี้ได้",
      403,
    );
  }

  await db.$transaction(async (transaction) => {
    await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "PurchaseRequest" WHERE "id" = ${id} FOR UPDATE`);
    if (cutover) await assertNoPurchaseOrderForPrCancellation(transaction, id);
    if (isOrderedCancellation) {
      const sharedOrder = await transaction.purchaseOrder.findFirst({
        where: { status: "ISSUED", AND: [
          { purchaseRequests: { some: { id } } },
          { purchaseRequests: { some: { id: { not: id } } } },
        ] }, select: { id: true },
      });
      invariant(!sharedOrder, "PR นี้มี PO รวมหลาย PR กรุณายกเลิกเฉพาะ PO ก่อนยกเลิก PR", 400);
    }
    const updated = await transaction.purchaseRequest.updateMany({
      where: {
        id,
        status: request.status,
        ...(isOrderedCancellation ? { receivedAt: null, receiptVersion: request.receiptVersion, receipts: { none: {} },
          purchaseOrders: { none: { changes: { some: { status: "PENDING" } } } },
        } : {}),
      },
      data: {
        status: PurchaseRequestStatus.CANCELLED,
        currentApproverId: null,
        cancellationRequestedAt: null,
        cancelledAt: new Date(),
        cancelledById: session.id,
        cancellationReason: input.reason,
        cancellationReference: isOrderedCancellation
          ? input.cancellationReference ?? null
          : null,
      },
    });

    invariant(
      updated.count === 1,
      "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
      409,
    );

    if (isOrderedCancellation) {
      await transaction.purchaseOrder.updateMany({
        where: { status: "ISSUED", purchaseRequests: { some: { id } } },
        data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: session.id,
          cancellationReason: input.reason, cancellationReference: input.cancellationReference ?? null,
          version: { increment: 1 } },
      });
    }

    await transaction.approval.create({
      data: {
        purchaseRequestId: id,
        approverId: session.id,
        action: ApprovalAction.CANCELLED,
        stepLabel: isOrderedCancellation
          ? getCancellationDecisionStepLabel(session)
          : "การยกเลิก PR",
        comment: buildCancellationComment(
          input.reason,
          isOrderedCancellation ? input.cancellationReference : undefined,
        ),
      },
    });
  });

  await sendCancellationNotification(() =>
    notifyCancellationCompleted({
      requestId: id,
      prNumber: request.prNumber,
      requesterId: request.requesterId,
      currentApproverId: request.currentApproverId,
      actorId: session.id,
    }),
  );
}

export async function submitPurchaseRequest(id: string, session: SessionUser) {
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
  });

  if (!request) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  assertEditableDraft(session, request);
  invariant(
    request.status === PurchaseRequestStatus.DRAFT,
    "เอกสารนี้ต้องแก้ไขและส่งกลับผ่านหน้าฟอร์ม",
    400,
  );

  const approver = await findApproverForDepartment(request.department, request.requesterId);
  invariant(approver, "ไม่พบผู้อนุมัติสำหรับแผนกนี้ กรุณาติดต่อผู้ดูแลระบบ", 400);

  await db.$transaction(async (transaction) => {
    const updated = await transaction.purchaseRequest.updateMany({
      where: {
        id,
        status: PurchaseRequestStatus.DRAFT,
        updatedAt: request.updatedAt,
      },
      data: {
        status: PurchaseRequestStatus.PENDING_APPROVAL,
        submittedAt: new Date(),
        currentApproverId: approver.id,
      },
    });

    invariant(
      updated.count === 1,
      "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
      409,
    );

    await transaction.approval.create({
      data: {
        purchaseRequestId: id,
        approverId: session.id,
        action: ApprovalAction.SUBMITTED,
        stepLabel: "ผู้ขอซื้อ",
        comment: "ส่งเอกสารเข้าระบบเพื่ออนุมัติ",
      },
    });
  });

  await notifySubmission(id, request.prNumber, session.name, approver.id);
}

export async function reviewPurchaseRequest(
  id: string,
  session: SessionUser,
  input: {
    action: "APPROVED" | "REJECTED" | "RETURNED";
    comment?: string;
  },
) {
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
  });

  if (!request) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  invariant(request.requesterId !== session.id, "คุณไม่สามารถพิจารณา PR ของตนเองได้", 403);
  invariant(isApprover(session), "เฉพาะผู้อนุมัติเท่านั้นที่ดำเนินการได้", 403);
  invariant(
    request.status === PurchaseRequestStatus.PENDING_APPROVAL,
    "เอกสารนี้ไม่ได้อยู่ในขั้นตอนรออนุมัติ",
    400,
  );
  invariant(
    canApprovePurchaseRequest(session, request.currentApproverId),
    "คุณไม่ใช่ผู้อนุมัติที่รับผิดชอบเอกสารนี้",
    403,
  );

  const purchasingUser =
    input.action === "APPROVED" ? await findPrimaryPurchasingUser() : null;

  const nextStatus =
    input.action === "APPROVED"
      ? PurchaseRequestStatus.APPROVED
      : input.action === "REJECTED"
        ? PurchaseRequestStatus.REJECTED
        : PurchaseRequestStatus.DRAFT;

  await db.$transaction(async (transaction) => {
    const updated = await transaction.purchaseRequest.updateMany({
      where: {
        id,
        status: PurchaseRequestStatus.PENDING_APPROVAL,
        currentApproverId: request.currentApproverId,
        updatedAt: request.updatedAt,
      },
      data: {
        status: nextStatus,
        approvedAt: input.action === "APPROVED" ? new Date() : null,
        currentApproverId:
          input.action === "APPROVED" ? purchasingUser?.id ?? null : null,
      },
    });

    invariant(
      updated.count === 1,
      "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
      409,
    );

    await transaction.approval.create({
      data: {
        purchaseRequestId: id,
        approverId: session.id,
        action:
          input.action === "APPROVED"
            ? ApprovalAction.APPROVED
            : input.action === "REJECTED"
              ? ApprovalAction.REJECTED
              : ApprovalAction.RETURNED,
        stepLabel: "หัวหน้าแผนก",
        comment: input.comment,
      },
    });
  });

  await notifyApprovalResult({
    requestId: id,
    prNumber: request.prNumber,
    requesterId: request.requesterId,
    action: input.action,
    purchasingUserId: purchasingUser?.id ?? null,
  });
}

async function assertNoPendingPurchaseOrderChanges(db: Pick<Prisma.TransactionClient, "purchaseOrderChange">, id: string) {
  const pending = await db.purchaseOrderChange.findFirst({ where: { purchaseOrder: { status: "ISSUED", purchaseRequests: { some: { id } } }, status: "PENDING" }, select: { id: true } });
  invariant(!pending, "PR นี้มี PO รอตรวจการแก้ไข กรุณาพิจารณาให้เสร็จก่อนรับสินค้า ยกเลิก หรือปิดงาน", 400);
}

export async function closePurchaseRequest(
  id: string,
  session: SessionUser,
  input: ClosePurchaseRequestInput,
) {
  assertLegacyProcurementWriter();
  invariant(isPurchasing(session), "เฉพาะฝ่ายจัดซื้อหรือผู้ดูแลระบบเท่านั้นที่ปิดงานออเดอร์ได้", 403);
  const result = await getDb().$transaction(async (transaction) => {
    // Share the same PR lock as PO revisions. Existing receipt and cancellation
    // updates also lock this row before changing quantities or document status.
    await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "PurchaseRequest" WHERE "id" = ${id} FOR UPDATE`);
    const request = await transaction.purchaseRequest.findUnique({
      where: { id },
      include: {
        items: true,
        purchaseOrders: receivingPurchaseOrders,
        receipts: { where: { action: "RECEIVED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 },
      },
    });
    invariant(request, "ไม่พบเอกสาร PR ที่ต้องการ", 404);
    invariant(request.receiptVersion === input.expectedVersion, "ข้อมูลการรับสินค้ามีการเปลี่ยนแปลง กรุณาโหลดข้อมูลใหม่", 409);
    invariant(request.status === PurchaseRequestStatus.ORDERED, "ปิดงานได้เฉพาะ PR ที่สั่งซื้อแล้วและยังไม่ปิดงาน", 400);
    const now = new Date();
    await assertNoPendingPurchaseOrderChanges(transaction, id);

    const remainingItems = settlementRows(request).flatMap((item) => {
      const quantity = remainingReceivingQuantity(item);
      return quantity.gt(0) ? [{ item, quantity }] : [];
    });
    const comment = remainingItems.length > 0
      ? "ปิดงาน โดยปิดยอดค้างรับที่เหลือทั้งหมด"
      : "ปิดงาน โดยไม่มียอดค้างรับเหลือ";
    const lastActualReceipt = request.receipts[0];
    const updated = await transaction.purchaseRequest.updateMany({
      where: {
        id,
        status: PurchaseRequestStatus.ORDERED,
        receiptVersion: input.expectedVersion,
        purchaseOrders: { none: { changes: { some: { status: "PENDING" } } } },
      },
      data: {
        status: PurchaseRequestStatus.COMPLETED,
        completedAt: now,
        receiptVersion: { increment: 1 },
        // This operation settles the undelivered balance; only a real receipt
        // supplies a goods-received date.
        receivedAt: lastActualReceipt ? request.receivedAt ?? lastActualReceipt.receivedDate : null,
      },
    });
    invariant(updated.count === 1, "ข้อมูลการรับสินค้ามีการเปลี่ยนแปลง กรุณาโหลดข้อมูลใหม่", 409);
    for (const { item, quantity } of remainingItems) {
      await incrementReceivingQuantity(transaction, item, "closedQuantity", quantity);
    }
    if (remainingItems.length > 0) {
      await transaction.purchaseRequestReceipt.create({
        data: {
          purchaseRequestId: id,
          recordedById: session.id,
          action: "CLOSE_REMAINDER",
          receivedDate: toUtcStartOfDayFromDateValue(toBangkokDateValue(now)),
          comment,
          items: { create: remainingItems.map(({ item, quantity }) => ({
            ...receiptLineSource(item), quantity, unit: item.unit?.trim() || null,
          })) },
        },
      });
    }
    await transaction.approval.create({
      data: {
        purchaseRequestId: id,
        approverId: session.id,
        action: ApprovalAction.COMPLETED,
        stepLabel: "ปิดงานออเดอร์",
        comment: [comment, remainingItems.map(({ item, quantity }) => `${item.itemName}: ${quantity}`).join(", ")].filter(Boolean).join(" | "),
      },
    });
    return { prNumber: request.prNumber, requesterId: request.requesterId };
  }, { timeout: 15000 });

  try {
    await notifyProgressUpdate({ requestId: id, prNumber: result.prNumber, requesterId: result.requesterId, action: "COMPLETED" });
  } catch (error) {
    console.error("[purchase-request-close-notification]", error);
  }
}

export async function recordPurchaseRequestReceipt(
  id: string,
  session: SessionUser,
  input: ReceiptEntryInput,
) {
  assertLegacyProcurementWriter();
  const db = getDb();
  const result = await db.$transaction(async (transaction) => {
    // Lock before reading either the PR version or its item balances so a
    // concurrent receipt, closure, or PO revision cannot split the snapshot.
    await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "PurchaseRequest" WHERE "id" = ${id} FOR UPDATE`);
    const request = await transaction.purchaseRequest.findUnique({
      where: { id },
      include: {
        items: true,
        purchaseOrders: receivingPurchaseOrders,
        receipts: { where: { action: "RECEIVED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 },
      },
    });
    invariant(request, "ไม่พบเอกสาร PR ที่ต้องการ", 404);
    assertCanViewPurchaseRequest(session, request.requesterId, request.department, request.currentApproverId);
    invariant(request.status === PurchaseRequestStatus.ORDERED, "PR ต้องถูกสั่งซื้อแล้วและยังไม่ปิดงานจึงจะบันทึกรับของได้", 400);
    invariant(request.receiptVersion === input.expectedVersion, "ข้อมูลการรับสินค้ามีการเปลี่ยนแปลง กรุณาโหลดข้อมูลใหม่", 409);
    await assertNoPendingPurchaseOrderChanges(transaction, id);

    const isClosing = input.action === "CLOSE_REMAINDER";
    const items = isClosing ? settlementRows(request) : receivingRows(request);
    if (isClosing) {
      invariant(isPurchasing(session), "เฉพาะฝ่ายจัดซื้อหรือผู้ดูแลระบบเท่านั้นที่ปิดยอดค้างรับได้", 403);
      invariant(input.comment && input.comment.trim().length >= 5, "กรุณาระบุเหตุผลการปิดยอดค้างรับอย่างน้อย 5 ตัวอักษร", 400);
      invariant(items.some((item) => item.receivedQuantity.gt(0)), "กรุณาบันทึกรับสินค้าบางส่วนก่อนปิดยอดค้างรับ", 400);
      invariant(input.items.every((entry) => entry.receivedQuantity === undefined && entry.receivedUnit === undefined),
        "ไม่สามารถระบุจำนวนหรือหน่วยรับสินค้าสำหรับการปิดยอดค้างรับได้", 400);
    } else {
      invariant(input.receivedDate, "กรุณาระบุวันที่รับของ", 400);
    }
    invariant(input.items.length > 0, "กรุณาระบุจำนวนสินค้าอย่างน้อยหนึ่งรายการ", 400);
    invariant(new Set(input.items.map((item) => item.itemId)).size === input.items.length, "รายการสินค้าซ้ำกัน", 400);
    const itemById = new Map(items.flatMap((item) => [
      [item.id, item] as const,
      ...(item.purchaseOrderItemId ? [[item.purchaseOrderItemId, item] as const] : []),
    ]));
    const resolvedIds = input.items.map((entry) => itemById.get(entry.itemId)?.id).filter(Boolean);
    invariant(new Set(resolvedIds).size === resolvedIds.length, "รายการสินค้าซ้ำกัน", 400);
    let hasOverReceipt = false;
    const receiptItems = input.items.map((entry) => {
      const item = itemById.get(entry.itemId);
      invariant(item, "ไม่พบรายการสินค้าใน PR นี้", 400);
      const quantity = validatedReceiptQuantity(entry.quantity);
      // Ordered-unit balances stay tied to the approved PR/PO. Record any
      // different receiving unit and measured quantity alongside the explicit
      // equivalent quantity used for settlement.
      const unit = item.unit?.trim() || null;
      const receivedMeasurement = isClosing ? { receivedQuantity: null, receivedUnit: null }
        : resolveReceivedMeasurement(entry, quantity, unit);
      const remaining = remainingReceivingQuantity(item);
      if (isClosing) {
        invariant(quantity.lte(remaining), "จำนวนปิดยอดต้องไม่เกินยอดค้างรับ", 400);
        item.closedQuantity = item.closedQuantity.plus(quantity);
      } else {
        invariant(item.closedQuantity.isZero() || quantity.lte(remaining), "ไม่สามารถรับสินค้าในส่วนที่ปิดยอดแล้วได้", 400);
        const nextReceived = item.receivedQuantity.plus(quantity);
        invariant(nextReceived.lte(MAX_RECEIPT_QUANTITY), "จำนวนรับสินค้ามากเกินขอบเขตที่รองรับ", 400);
        item.receivedQuantity = nextReceived;
        hasOverReceipt ||= item.receivedQuantity.gt(item.quantity);
      }
      return { item, quantity, unit, ...receivedMeasurement };
    });
    if (hasOverReceipt) {
      invariant(input.overReceiptReason && input.overReceiptReason.trim().length >= 5, "กรุณาระบุเหตุผลการรับเกินอย่างน้อย 5 ตัวอักษร", 400);
    }
    const allSettled = [...items, ...(!isClosing ? unissuedRows(request) : [])]
      .every(isReceivingSettled);
    const eventDate = toUtcStartOfDayFromDateValue(input.receivedDate ?? toBangkokDateValue(new Date()));
    // Closing an undelivered balance must not change the actual goods-received
    // date to the day Purchasing closed that balance.
    const settledReceivedAt = isClosing ? request.receipts[0]?.receivedDate ?? eventDate : eventDate;
    // Serialize all quantity changes, cancellation and completion on the PR.
    // A stale form or repeated submission cannot append another receipt.
    const updated = await transaction.purchaseRequest.updateMany({
      where: { id, status: PurchaseRequestStatus.ORDERED, receiptVersion: input.expectedVersion,
        purchaseOrders: { none: { changes: { some: { status: "PENDING" } } } },
      },
      data: {
        receiptVersion: { increment: 1 },
        receivedAt: allSettled ? settledReceivedAt : null,
        ...(!isClosing ? { receiptNumber: input.receiptNumber?.trim() || null, taxInvoiceNumber: input.taxInvoiceNumber?.trim() || null } : {}),
      },
    });
    invariant(updated.count === 1, "ข้อมูลการรับสินค้ามีการเปลี่ยนแปลง กรุณาโหลดข้อมูลใหม่", 409);
    for (const { item, quantity } of receiptItems) {
      await incrementReceivingQuantity(transaction, item, isClosing ? "closedQuantity" : "receivedQuantity", quantity);
    }
    const created = await transaction.purchaseRequestReceipt.create({
      data: {
        purchaseRequestId: id,
        recordedById: session.id,
        action: input.action,
        receivedDate: eventDate,
        comment: input.comment?.trim() || null,
        overReceiptReason: hasOverReceipt ? input.overReceiptReason?.trim() : null,
        receiptNumber: !isClosing ? input.receiptNumber?.trim() || null : null,
        taxInvoiceNumber: !isClosing ? input.taxInvoiceNumber?.trim() || null : null,
        items: { create: receiptItems.map(({ item, quantity, unit, receivedQuantity, receivedUnit }) => ({
          ...receiptLineSource(item), quantity, unit, receivedQuantity, receivedUnit,
        })) },
      },
    });
    const quantities = receiptItems.map(({ item, quantity, unit, receivedQuantity, receivedUnit }) => {
      const ordered = `${quantity}${unit ? ` ${unit}` : ""}`;
      if (!receivedQuantity) return `${item.itemName}: ${ordered}`;
      const actual = `${receivedQuantity}${receivedUnit ? ` ${receivedUnit}` : ""}`;
      const equivalent = unit && receivedUnit !== unit ? ` (${ordered})` : "";
      return `${item.itemName}: ${actual}${equivalent}`;
    }).join(", ");
    await transaction.approval.create({
      data: {
        purchaseRequestId: id,
        approverId: session.id,
        action: ApprovalAction.COMMENTED,
        stepLabel: isClosing ? "ปิดยอดค้างรับ" : "ยืนยันรับของ",
        comment: [quantities, input.comment, hasOverReceipt ? `เหตุผลรับเกิน: ${input.overReceiptReason}` : null].filter(Boolean).join(" | "),
      },
    });
    return {
      receiptId: created.id,
      prNumber: request.prNumber,
      notifyPurchasingUserId: allSettled && !request.receivedAt && request.currentApproverId !== session.id
        ? request.currentApproverId : null,
    };
  }, { timeout: 15000 });
  if (result.notifyPurchasingUserId) {
    try {
      await notifyReceiptReferencesPending({ requestId: id, prNumber: result.prNumber, purchasingUserId: result.notifyPurchasingUserId });
    } catch (error) {
      console.error("[receipt-notification]", error);
    }
  }
  return { id: result.receiptId };
}

export async function updatePurchaseRequestReceiptReferences(
  id: string,
  receiptId: string,
  session: SessionUser,
  input: { receiptNumber?: string; taxInvoiceNumber?: string; note?: string; expectedVersion?: number },
) {
  assertLegacyProcurementWriter();
  invariant(isPurchasing(session), "เฉพาะฝ่ายจัดซื้อเท่านั้นที่ดำเนินการได้", 403);
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
    include: { receipts: { where: { action: "RECEIVED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } },
  });
  invariant(request, "ไม่พบเอกสาร PR ที่ต้องการ", 404);
  invariant(input.expectedVersion === undefined || request.receiptVersion === input.expectedVersion, "ข้อมูลการรับสินค้ามีการเปลี่ยนแปลง กรุณาโหลดข้อมูลใหม่", 409);
  invariant(request.status === PurchaseRequestStatus.ORDERED || request.status === PurchaseRequestStatus.COMPLETED, "PR สถานะนี้ไม่สามารถแก้ไขเอกสารรับของได้", 400);
  const receipt = await db.purchaseRequestReceipt.findFirst({ where: { id: receiptId, purchaseRequestId: id, action: "RECEIVED" } });
  invariant(receipt, "ไม่พบรายการรับสินค้าใน PR นี้", 404);
  invariant(input.receiptNumber || input.taxInvoiceNumber, "กรุณาระบุหมายเลขรับของหรือเลขที่ใบกำกับภาษี", 400);
  await db.$transaction(async (transaction) => {
    const updated = await transaction.purchaseRequest.updateMany({
      where: { id, status: request.status, receiptVersion: request.receiptVersion },
      data: {
        receiptVersion: { increment: 1 },
        ...(request.receipts[0]?.id === receiptId ? { receiptNumber: input.receiptNumber || null, taxInvoiceNumber: input.taxInvoiceNumber || null } : {}),
      },
    });
    invariant(updated.count === 1, "ข้อมูลการรับสินค้ามีการเปลี่ยนแปลง กรุณาโหลดข้อมูลใหม่", 409);
    await transaction.purchaseRequestReceipt.update({ where: { id: receiptId }, data: { receiptNumber: input.receiptNumber || null, taxInvoiceNumber: input.taxInvoiceNumber || null } });
    await transaction.approval.create({ data: { purchaseRequestId: id, approverId: session.id, action: ApprovalAction.COMMENTED, stepLabel: "อัปเดตเอกสารรับสินค้า", comment: buildReceiptReferenceComment(input) } });
  });
}

export async function progressPurchaseRequest(
  id: string,
  session: SessionUser,
  input: {
    action: "ORDERED" | "RECEIVED" | "REQUEST_REVISION" | "REQUEST_CLARIFICATION";
    comment?: string;
    receivedDate?: string;
  },
) {
  if (input.action === "ORDERED" || input.action === "RECEIVED") {
    assertLegacyProcurementWriter();
  }
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
    include: { items: true, purchaseOrders: receivingPurchaseOrders },
  });

  if (!request) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  // Preserve the original all-at-once API for existing clients. New clients
  // submit explicit item quantities and a version through the receipts route.
  if (input.action === "RECEIVED") {
    const items = receivingRows(request)
      .map((item) => ({ itemId: item.id, quantity: decimalToNumber(remainingReceivingQuantity(item)) }))
      .filter((item) => item.quantity > 0);
    invariant(items.length > 0, "ไม่มีจำนวนค้างรับ กรุณาใช้หน้ารับสินค้าเพื่อบันทึกรับเกิน", 400);
    await recordPurchaseRequestReceipt(id, session, {
      action: "RECEIVED",
      expectedVersion: request.receiptVersion,
      receivedDate: input.receivedDate,
      comment: input.comment,
      items,
    });
    return;
  }

  if (
    input.action === "ORDERED" ||
    input.action === "REQUEST_REVISION" ||
    input.action === "REQUEST_CLARIFICATION"
  ) {
    invariant(isPurchasing(session), "เฉพาะฝ่ายจัดซื้อเท่านั้นที่ดำเนินการได้", 403);
    invariant(
      request.status === PurchaseRequestStatus.APPROVED,
      "PR ต้องได้รับการอนุมัติก่อนฝ่ายจัดซื้อจึงจะดำเนินการได้",
      400,
    );
  }

  invariant(input.action !== "ORDERED" || request.purchaseOrders.length === 0,
    "PR นี้มีประวัติ PO ภายใน กรุณาสร้าง PO ใหม่จากรายการที่เหลือ", 400);

  if (
    (input.action === "REQUEST_REVISION" ||
      input.action === "REQUEST_CLARIFICATION") &&
    !input.comment
  ) {
    throw new AppError("กรุณาระบุเหตุผลหรือคำถามประกอบการดำเนินการ", 400);
  }

  const nextStatus =
    input.action === "REQUEST_REVISION"
      ? PurchaseRequestStatus.NEED_REVISION
      : input.action === "REQUEST_CLARIFICATION"
        ? PurchaseRequestStatus.NEED_CLARIFICATION
        : PurchaseRequestStatus.ORDERED;
  const nextApprovalAction =
    input.action === "ORDERED"
      ? ApprovalAction.ORDERED
      : input.action === "REQUEST_REVISION"
        ? ApprovalAction.REQUESTED_REVISION
        : input.action === "REQUEST_CLARIFICATION"
          ? ApprovalAction.REQUESTED_CLARIFICATION
          : ApprovalAction.COMMENTED;
  const nextStepLabel = "ฝ่ายจัดซื้อ";

  await db.$transaction(async (transaction) => {
    const updated = await transaction.purchaseRequest.updateMany({
      where: {
        id,
        status: PurchaseRequestStatus.APPROVED,
        ...(input.action === "ORDERED" ? { purchaseOrders: { none: {} } } : {}),
      },
      data: {
        status: nextStatus,
        orderedAt: input.action === "ORDERED" ? new Date() : request.orderedAt,
      },
    });

    invariant(
      updated.count === 1,
      "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
      409,
    );

    await transaction.approval.create({
      data: {
        purchaseRequestId: id,
        approverId: session.id,
        action: nextApprovalAction,
        stepLabel: nextStepLabel,
        comment: input.comment,
      },
    });
  });

  if (input.action === "ORDERED") {
    await notifyProgressUpdate({
      requestId: id,
      prNumber: request.prNumber,
      requesterId: request.requesterId,
      action: input.action,
    });
  }

  if (
    input.action === "REQUEST_REVISION" ||
    input.action === "REQUEST_CLARIFICATION"
  ) {
    await notifyPurchasingReturn({
      requestId: id,
      prNumber: request.prNumber,
      requesterId: request.requesterId,
      action: input.action,
    });
  }

}

function buildReceiptReferenceComment(input: {
  receiptNumber?: string;
  taxInvoiceNumber?: string;
  note?: string;
}) {
  const parts = [
    input.receiptNumber ? `เลขรับของ: ${input.receiptNumber}` : null,
    input.taxInvoiceNumber
      ? `เลขที่ใบกำกับภาษี: ${input.taxInvoiceNumber}`
      : null,
    input.note ? `หมายเหตุ: ${input.note}` : null,
  ].filter(Boolean);

  return parts.join(" | ");
}

export async function updateReceiptReferences(
  id: string,
  session: SessionUser,
  input: {
    receiptNumber?: string;
    taxInvoiceNumber?: string;
    note?: string;
    expectedVersion?: number;
  },
) {
  assertLegacyProcurementWriter();
  const db = getDb();
  const request = await db.purchaseRequest.findUnique({
    where: { id },
    include: { items: true, purchaseOrders: receivingPurchaseOrders, receipts: { where: { action: "RECEIVED" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });

  if (!request) {
    throw new AppError("ไม่พบเอกสาร PR ที่ต้องการ", 404);
  }

  invariant(isPurchasing(session), "เฉพาะฝ่ายจัดซื้อเท่านั้นที่ดำเนินการได้", 403);
  invariant(input.expectedVersion === undefined || request.receiptVersion === input.expectedVersion, "ข้อมูลการรับสินค้ามีการเปลี่ยนแปลง กรุณาโหลดข้อมูลใหม่", 409);
  await assertNoPendingPurchaseOrderChanges(db, id);
  invariant(
    request.status === PurchaseRequestStatus.ORDERED ||
      request.status === PurchaseRequestStatus.COMPLETED,
    "PR ต้องยืนยันรับของก่อนจึงจะบันทึกเลขเอกสารได้",
    400,
  );
  invariant(
    request.receivedAt,
    "PR ต้องยืนยันรับของก่อนจึงจะบันทึกเลขเอกสารได้",
    400,
  );
  invariant(settlementRows(request).every(isReceivingSettled), "ยังมียอดค้างรับ กรุณารับสินค้าหรือปิดยอดค้างรับให้ครบก่อนปิดงาน", 400);
  invariant(request.receipts.slice(0, -1).every((receipt) => receipt.receiptNumber || receipt.taxInvoiceNumber), "กรุณาบันทึกเลขเอกสารของการรับสินค้าแต่ละรอบให้ครบก่อนปิดงาน", 400);
  invariant(
    input.receiptNumber || input.taxInvoiceNumber,
    "กรุณาระบุหมายเลขรับของหรือเลขที่ใบกำกับภาษี",
    400,
  );

  const nextReceiptNumber = input.receiptNumber ?? null;
  const nextTaxInvoiceNumber = input.taxInvoiceNumber ?? null;
  const nextReceiptReferenceNote = input.note ?? null;
  const hasChanges =
    request.receiptNumber !== nextReceiptNumber ||
    request.taxInvoiceNumber !== nextTaxInvoiceNumber ||
    request.receiptReferenceNote !== nextReceiptReferenceNote;

  if (!hasChanges && request.status === PurchaseRequestStatus.COMPLETED) {
    return;
  }

  await db.$transaction(async (transaction) => {
    const updated = await transaction.purchaseRequest.updateMany({
      where: {
        id,
        status: request.status,
        receivedAt: request.receivedAt,
        updatedAt: request.updatedAt,
        receiptVersion: request.receiptVersion,
        purchaseOrders: { none: { changes: { some: { status: "PENDING" } } } },
      },
      data: {
        status:
          request.status === PurchaseRequestStatus.ORDERED
            ? PurchaseRequestStatus.COMPLETED
            : request.status,
        completedAt:
          request.status === PurchaseRequestStatus.ORDERED
            ? new Date()
            : request.completedAt,
        receiptNumber: nextReceiptNumber,
        taxInvoiceNumber: nextTaxInvoiceNumber,
        receiptReferenceNote: nextReceiptReferenceNote,
        receiptVersion: { increment: 1 },
      },
    });

    invariant(
      updated.count === 1,
      "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
      409,
    );

    const lastReceipt = request.receipts.at(-1);
    if (lastReceipt) {
      await transaction.purchaseRequestReceipt.update({
        where: { id: lastReceipt.id },
        data: { receiptNumber: nextReceiptNumber, taxInvoiceNumber: nextTaxInvoiceNumber },
      });
    }

    await transaction.approval.create({
      data: {
        purchaseRequestId: id,
        approverId: session.id,
        action:
          request.status === PurchaseRequestStatus.ORDERED
            ? ApprovalAction.COMPLETED
            : ApprovalAction.COMMENTED,
        stepLabel:
          request.status === PurchaseRequestStatus.ORDERED
            ? "ฝ่ายจัดซื้อ"
            : "อัปเดตเลขเอกสาร",
        comment: buildReceiptReferenceComment(input),
      },
    });
  });

  if (request.status === PurchaseRequestStatus.ORDERED) {
    await notifyProgressUpdate({
      requestId: id,
      prNumber: request.prNumber,
      requesterId: request.requesterId,
      action: "COMPLETED",
    });
  }
}

export async function getDashboardSummary(session: SessionUser) {
  const db = getDb();
  const visibleWhere = buildVisibleWhere(session);
  const today = toBangkokDateValue(new Date());
  const dailyStartDate = addDaysToDateValue(today, -13);
  const currentWeekStartDate = getWeekStartDateValue(today);
  const weeklyStartDate = addDaysToDateValue(currentWeekStartDate, -49);
  const currentMonthStartDate = `${toBangkokMonthValue(new Date())}-01`;
  const monthlyStartDate = addMonthsToDateValue(currentMonthStartDate, -5);

  const [pendingCount, approvedCount, revisionGroups, awaitingReceiptCount, recent] =
    await Promise.all([
      db.purchaseRequest.count({
        where: {
          ...visibleWhere,
          ...pendingDashboardFilter(session),
        },
      }),
      db.purchaseRequest.count({
        where: {
          ...visibleWhere,
          status: {
            in: [
              PurchaseRequestStatus.APPROVED,
              PurchaseRequestStatus.CANCEL_REQUESTED,
              PurchaseRequestStatus.ORDERED,
              PurchaseRequestStatus.COMPLETED,
            ],
          },
        },
      }),
      db.purchaseRequest.groupBy({
        by: ["status"],
        where: {
          ...visibleWhere,
          status: {
            in: [
              PurchaseRequestStatus.REJECTED,
              PurchaseRequestStatus.NEED_REVISION,
              PurchaseRequestStatus.NEED_CLARIFICATION,
            ],
          },
        },
        _count: { _all: true },
      }),
      db.purchaseRequest.count({
        where: {
          ...visibleWhere,
          status: PurchaseRequestStatus.ORDERED,
          receivedAt: null,
        },
      }),
      // One row per document date instead of one row per PR.
      db.purchaseRequest.groupBy({
        by: ["requestDate"],
        where: {
          ...visibleWhere,
          requestDate: {
            gte: toUtcStartOfDayFromDateValue(monthlyStartDate),
          },
        },
        _count: { _all: true },
      }),
    ]);

  const dailyMap = new Map<string, number>();
  const weeklyMap = new Map<string, number>();
  const monthlyMap = new Map<string, number>();

  recent.forEach((group) => {
    const count = group._count._all;
    const requestDate = toBangkokDateValue(group.requestDate);
    const weekStartDate = getWeekStartDateValue(requestDate);
    const monthStartDate = `${toBangkokMonthValue(group.requestDate)}-01`;

    if (requestDate >= dailyStartDate) {
      dailyMap.set(requestDate, (dailyMap.get(requestDate) ?? 0) + count);
    }

    if (weekStartDate >= weeklyStartDate) {
      weeklyMap.set(weekStartDate, (weeklyMap.get(weekStartDate) ?? 0) + count);
    }

    monthlyMap.set(monthStartDate, (monthlyMap.get(monthStartDate) ?? 0) + count);
  });

  const day = [];
  for (
    let cursor = dailyStartDate;
    cursor <= today;
    cursor = addDaysToDateValue(cursor, 1)
  ) {
    day.push({
      startDate: cursor,
      count: dailyMap.get(cursor) ?? 0,
    });
  }

  const week = [];
  for (
    let cursor = weeklyStartDate;
    cursor <= currentWeekStartDate;
    cursor = addDaysToDateValue(cursor, 7)
  ) {
    week.push({
      startDate: cursor,
      endDate: addDaysToDateValue(cursor, 6),
      count: weeklyMap.get(cursor) ?? 0,
    });
  }

  const month = [];
  for (
    let cursor = monthlyStartDate;
    cursor <= currentMonthStartDate;
    cursor = addMonthsToDateValue(cursor, 1)
  ) {
    month.push({
      startDate: cursor,
      count: monthlyMap.get(cursor) ?? 0,
    });
  }

  const rejectedCount = revisionGroups.find((group) => group.status === PurchaseRequestStatus.REJECTED)?._count._all ?? 0;
  const needsRevisionCount = revisionGroups
    .filter((group) => group.status !== PurchaseRequestStatus.REJECTED)
    .reduce((total, group) => total + group._count._all, 0);

  return {
    pendingCount,
    approvedCount,
    rejectedCount,
    needsRevisionCount,
    awaitingReceiptCount,
    requestVolumeChart: {
      day,
      week,
      month,
    },
  } satisfies DashboardSummary;
}

export async function getReportSummary(
  session: SessionUser,
  filters: PurchaseRequestFilters,
) {
  const db = getDb();
  const where = buildFilterWhere(session, filters);

  // Aggregate in PostgreSQL. requestDate has day granularity, so the date groups
  // stay small and months can still be derived in Bangkok time.
  const [dateGroups, departmentGroups, requesterGroups] = await Promise.all([
    db.purchaseRequest.groupBy({
      by: ["requestDate"],
      where,
      _count: { _all: true },
      _sum: { totalAmount: true },
      orderBy: { requestDate: "desc" },
    }),
    db.purchaseRequest.groupBy({
      by: ["department"],
      where,
      _count: { _all: true },
      _sum: { totalAmount: true },
      orderBy: { _max: { requestDate: "desc" } },
    }),
    db.purchaseRequest.groupBy({
      by: ["requesterId"],
      where,
      _count: { _all: true },
      _sum: { totalAmount: true },
      orderBy: { _max: { requestDate: "desc" } },
    }),
  ]);
  const requesters = await db.user.findMany({
    where: { id: { in: requesterGroups.map((group) => group.requesterId) } },
    select: { id: true, name: true },
  });
  const requesterNames = new Map(
    requesters.map((requester) => [requester.id, requester.name]),
  );

  const byDepartment = sumReportGroups(
    departmentGroups,
    (group) => group.department,
  );
  const byRequester = sumReportGroups(
    requesterGroups,
    (group) => requesterNames.get(group.requesterId) ?? group.requesterId,
  );
  const byMonth = sumReportGroups(dateGroups, (group) =>
    toBangkokMonthValue(group.requestDate),
  );

  return {
    totalAmount: Number(
      byMonth.reduce((sum, item) => sum + item.totalAmount, 0).toFixed(2),
    ),
    totalRequests: byMonth.reduce((sum, item) => sum + item.count, 0),
    byDepartment: byDepartment.map(({ key, ...totals }) => ({
      department: key,
      ...totals,
    })),
    byRequester: byRequester.map(({ key, ...totals }) => ({
      requesterName: key,
      ...totals,
    })),
    byMonth: byMonth.map(({ key, ...totals }) => ({ month: key, ...totals })),
  } satisfies ReportsSummary;
}

/** Merges database groups that share a label, keeping first-seen order. */
function sumReportGroups<
  Group extends {
    _count: { _all: number };
    _sum: { totalAmount: Prisma.Decimal | null };
  },
>(groups: Group[], getKey: (group: Group) => string) {
  const totals = new Map<string, { totalAmount: number; count: number }>();

  groups.forEach((group) => {
    const key = getKey(group);
    const current = totals.get(key) ?? { totalAmount: 0, count: 0 };

    current.totalAmount += decimalToNumber(group._sum.totalAmount ?? 0);
    current.count += group._count._all;
    totals.set(key, current);
  });

  return Array.from(totals.entries()).map(([key, value]) => ({
    key,
    totalAmount: Number(value.totalAmount.toFixed(2)),
    count: value.count,
  }));
}

export async function getShellContext(session: SessionUser) {
  const [notifications, unreadNotificationCount] = await Promise.all([
    listNotificationsForUser(session.id),
    getUnreadNotificationCount(session.id),
  ]);

  return {
    notifications,
    unreadNotificationCount,
  };
}

/** Read-only dashboard work, intersected with the same visibility as the PR list. */
export async function getPersonalWorkQueue(session: SessionUser, searchParams: WorkQueueSearchParams = {}) {
  const db = getDb();
  return Promise.all(workQueueFilters(session).map(async ({ key, where }) => {
    const scopedWhere = { AND: [buildVisibleWhere(session), where] };
    const total = await db.purchaseRequest.count({ where: scopedWhere });
    const { page, pageCount, skip } = workQueuePage(searchParams[`wq_${key}`], total);
    const requests = await db.purchaseRequest.findMany({
      where: scopedWhere, select: purchaseRequestListSelect,
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: WORK_QUEUE_PAGE_SIZE, skip,
    });
    return { key, total, page, pageCount, items: requests.map(toListItem) };
  }));
}
