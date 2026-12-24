import "server-only";

import { Prisma } from "@prisma/client";

import { MAX_DOCUMENT_ATTACHMENTS, MAX_ITEM_PHOTOS } from "@/lib/attachment-limits";
import { toBangkokIsoString } from "@/lib/format";
import type { PurchaseOrderAttachmentItem, PurchaseRequestAttachmentInput, SessionUser } from "@/lib/types";
import { deleteSavedAttachmentFiles, readStoredAttachment, saveAttachmentFiles, validateAttachmentFiles } from "@/server/attachments/attachment.service";
import { isPurchasing } from "@/server/auth/authorization";
import { getDb } from "@/server/db";
import { assertCanViewOrderSources, orderSources } from "@/server/purchase-orders/purchase-order-access";
import { assertLegacyProcurementWriter } from "@/server/purchase-orders/procurement-ownership";
import { lockPurchaseRequests } from "@/server/purchase-orders/purchase-order-state";
import { AppError, invariant } from "@/server/shared/errors";

const sourceAccessSelect = {
  status: true, receivedAt: true, requesterId: true, department: true, currentApproverId: true,
  approvals: { where: { action: "APPROVED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { approverId: true } },
} satisfies Prisma.PurchaseRequestSelect;

export const purchaseOrderAttachmentSelect = {
  id: true, purchaseOrderItemId: true, originalName: true, mimeType: true, size: true, createdAt: true,
} satisfies Prisma.PurchaseOrderAttachmentSelect;

export function activePurchaseOrderAttachmentWhere(orderId: string) {
  return {
    OR: [
      { isItemPhoto: false, purchaseOrderItemId: null },
      { isItemPhoto: true, purchaseOrderItem: { purchaseOrderId: orderId } },
    ],
  } satisfies Prisma.PurchaseOrderAttachmentWhereInput;
}

export function toPurchaseOrderAttachmentItem(attachment: Prisma.PurchaseOrderAttachmentGetPayload<{ select: typeof purchaseOrderAttachmentSelect }>): PurchaseOrderAttachmentItem {
  return {
    id: attachment.id, itemId: attachment.purchaseOrderItemId,
    originalName: attachment.originalName, mimeType: attachment.mimeType,
    size: attachment.size, createdAt: toBangkokIsoString(attachment.createdAt),
  };
}

/** The same lock order and eligibility conditions as the commercial edit path. */
async function assertEditablePurchaseOrder(transaction: Prisma.TransactionClient, orderId: string, session: SessionUser) {
  const reference = await transaction.purchaseOrder.findUnique({
    where: { id: orderId }, select: { purchaseRequestId: true, purchaseRequests: { select: { id: true } } },
  });
  invariant(reference, "ไม่พบเอกสาร PO ที่ต้องการ", 404);
  await lockPurchaseRequests(transaction, [reference.purchaseRequestId, ...reference.purchaseRequests.map((source) => source.id)]);
  await transaction.$queryRaw(Prisma.sql`SELECT "id" FROM "PurchaseOrder" WHERE "id" = ${orderId} FOR UPDATE`);
  const order = await transaction.purchaseOrder.findUnique({
    where: { id: orderId }, select: {
      status: true, purchaseRequest: { select: sourceAccessSelect }, purchaseRequests: { select: sourceAccessSelect },
      changes: { where: { status: "PENDING" }, take: 1, select: { id: true } },
    },
  });
  invariant(order, "ไม่พบเอกสาร PO ที่ต้องการ", 404);
  const sources = orderSources(order);
  assertCanViewOrderSources(session, sources);
  invariant(order.status === "ISSUED" && sources.every((source) => source.status === "ORDERED" || source.status === "COMPLETED")
    && sources.some((source) => source.status === "ORDERED" && !source.receivedAt) && order.changes.length === 0,
  "ไม่สามารถแก้ไขไฟล์แนบของ PO ในสถานะปัจจุบันได้", 400);
}

function assertAttachmentWriter(session: SessionUser) {
  assertLegacyProcurementWriter();
  invariant(isPurchasing(session), "คุณไม่มีสิทธิ์แก้ไขเอกสารนี้", 403);
}

export async function addPurchaseOrderAttachments(orderId: string, itemId: string | null, session: SessionUser, files: File[]) {
  assertAttachmentWriter(session);
  invariant(files.length > 0, "กรุณาเลือกไฟล์แนบ", 400);
  const isItemPhoto = itemId !== null;
  const options = { imagesOnly: isItemPhoto, storageKind: "po" as const };
  validateAttachmentFiles(files, options);
  let savedFiles: PurchaseRequestAttachmentInput[] = [];
  try {
    return await getDb().$transaction(async (transaction) => {
      await assertEditablePurchaseOrder(transaction, orderId, session);
      if (isItemPhoto) {
        invariant(await transaction.purchaseOrderItem.findFirst({ where: { id: itemId, purchaseOrderId: orderId }, select: { id: true } }),
          "ไม่พบรายการสินค้าใน PO นี้", 404);
      }
      const count = await transaction.purchaseOrderAttachment.count({ where: { purchaseOrderId: orderId, purchaseOrderItemId: itemId, isItemPhoto } });
      invariant(count + files.length <= (isItemPhoto ? MAX_ITEM_PHOTOS : MAX_DOCUMENT_ATTACHMENTS),
        isItemPhoto ? `แนบรูปสินค้าได้สูงสุด ${MAX_ITEM_PHOTOS} รูปต่อรายการ` : `แนบไฟล์ได้สูงสุด ${MAX_DOCUMENT_ATTACHMENTS} ไฟล์`, 400);

      savedFiles = await saveAttachmentFiles(files, options);
      const attachments: PurchaseOrderAttachmentItem[] = [];
      for (const file of savedFiles) {
        const attachment = await transaction.purchaseOrderAttachment.create({
          data: { ...file, purchaseOrderId: orderId, purchaseOrderItemId: itemId, isItemPhoto, uploadedById: session.id },
          select: purchaseOrderAttachmentSelect,
        });
        attachments.push(toPurchaseOrderAttachmentItem(attachment));
      }
      return attachments;
    }, { timeout: 30000 });
  } catch (error) {
    await deleteSavedAttachmentFiles(savedFiles);
    throw error;
  }
}

export async function getPurchaseOrderAttachmentForDownload(orderId: string, attachmentId: string, session: SessionUser) {
  const attachment = await getDb().purchaseOrderAttachment.findFirst({
    where: { id: attachmentId, purchaseOrderId: orderId, ...activePurchaseOrderAttachmentWhere(orderId) },
    select: {
      originalName: true, mimeType: true, size: true, storagePath: true,
      purchaseOrder: { select: { purchaseRequest: { select: sourceAccessSelect }, purchaseRequests: { select: sourceAccessSelect } } },
    },
  });
  invariant(attachment, "ไม่พบไฟล์แนบที่ต้องการ", 404);
  assertCanViewOrderSources(session, orderSources(attachment.purchaseOrder));
  const bytes = await readPurchaseOrderAttachmentBytes(attachment.storagePath);
  return { attachment, bytes };
}

export async function deletePurchaseOrderAttachment(orderId: string, attachmentId: string, session: SessionUser) {
  assertAttachmentWriter(session);
  const attachment = await getDb().$transaction(async (transaction) => {
    await assertEditablePurchaseOrder(transaction, orderId, session);
    const current = await transaction.purchaseOrderAttachment.findFirst({
      where: { id: attachmentId, purchaseOrderId: orderId, ...activePurchaseOrderAttachmentWhere(orderId) },
      select: { id: true, storagePath: true },
    });
    invariant(current, "ไม่พบไฟล์แนบที่ต้องการ", 404);
    await transaction.purchaseOrderAttachment.delete({ where: { id: current.id } });
    return current;
  });
  await deleteSavedAttachmentFiles([attachment]);
}

export async function readPurchaseOrderAttachmentBytes(storagePath: string) {
  try {
    return await readStoredAttachment(storagePath);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      throw new AppError("ไม่พบไฟล์แนบที่ต้องการ", 404);
    }
    throw error;
  }
}
