import { z } from "zod";

import { departments, purchaseRequestListPageSize } from "@/lib/constants";
import { isReceiptQuantity, MAX_RECEIPT_QUANTITY } from "@/lib/receipt-quantity";
import {
  priorities,
  filterablePurchaseRequestStatuses,
  purchaseRequestListStatusFilters,
  purchaseRequestQuickFilters,
} from "@/lib/types";

const optionalTrimmedString = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

const cancellationReasonSchema = z
  .string()
  .trim()
  .min(5, "กรุณาระบุเหตุผลการยกเลิกอย่างน้อย 5 ตัวอักษร")
  .max(2000, "เหตุผลการยกเลิกต้องไม่เกิน 2,000 ตัวอักษร");

const optionalCancellationCommentSchema = z
  .string()
  .trim()
  .max(2000, "หมายเหตุต้องไม่เกิน 2,000 ตัวอักษร")
  .optional()
  .transform((value) => value || undefined);

const positiveInteger = z.coerce.number().int().positive();

const optionalPositiveInteger = z.preprocess(
  (value) => {
    if (value === "" || value === null || value === undefined) {
      return undefined;
    }

    return value;
  },
  positiveInteger.optional(),
);

const optionalPageSizeInteger = z.preprocess(
  (value) => {
    if (value === "" || value === null || value === undefined) {
      return undefined;
    }

    return value;
  },
  positiveInteger.max(100).optional(),
);

const optionalPositiveNumber = z.preprocess(
  (value) => {
    if (
      value === "" ||
      value === null ||
      value === undefined ||
      (typeof value === "number" && Number.isNaN(value))
    ) {
      return undefined;
    }

    return value;
  },
  z.coerce.number().nonnegative("ราคาต่อหน่วยต้องไม่ติดลบ").optional(),
);

export const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(2, "กรุณาระบุอีเมล username หรือเบอร์โทร"),
  password: z.string().min(6, "รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร"),
});

export const purchaseRequestItemSchema = z
  .object({
    id: z.string().optional(),
    productId: z.string().min(1).nullable().optional(),
    productConfirmed: z.boolean().optional(),
    productVersion: z.number().int().nonnegative().optional(),
    itemName: z.string().trim().min(1, "กรุณาระบุชื่อสินค้า"),
    description: optionalTrimmedString,
    supplierName: optionalTrimmedString,
    quantity: z.coerce.number().int().positive("จำนวนต้องมากกว่า 0"),
    unit: optionalTrimmedString,
    unitPrice: optionalPositiveNumber,
    amount: z.coerce.number().nonnegative(),
  })
  .transform((item) => ({
    ...item,
    amount: Number((item.quantity * (item.unitPrice ?? 0)).toFixed(2)),
  }));

export const purchaseRequestPayloadSchema = z.object({
  requestDate: z.iso.date("กรุณาระบุวันที่เอกสาร"),
  department: z.enum(departments, { error: "กรุณาเลือกแผนก" }),
  reason: z.string().trim().min(10, "กรุณาระบุเหตุผลอย่างน้อย 10 ตัวอักษร"),
  urgency: z.enum(priorities, { error: "กรุณาเลือกระดับความเร่งด่วน" }),
  items: z.array(purchaseRequestItemSchema).min(1, "ต้องมีอย่างน้อย 1 รายการ"),
  submit: z.boolean().optional().default(false),
  requesterComment: optionalTrimmedString,
});

export const purchaseRequestFiltersSchema = z.object({
  query: optionalTrimmedString,
  status: z.preprocess(
    (value) => (value === "SUBMITTED" ? "ALL" : value),
    z
      .enum(["ALL", ...filterablePurchaseRequestStatuses, "AWAITING_RECEIPT_REFERENCES"] as const)
      .optional()
      .default("ALL"),
  ),
  urgency: z
    .enum(["ALL", ...priorities] as const)
    .optional()
    .default("ALL"),
  preset: z.enum(purchaseRequestQuickFilters).optional(),
  department: z
    .enum(["ALL", ...departments] as const)
    .optional()
    .default("ALL"),
  from: optionalTrimmedString,
  to: optionalTrimmedString,
  sort: z.preprocess(
    (value) => {
      if (value === "newest") {
        return "pr_desc";
      }

      if (value === "oldest") {
        return "pr_asc";
      }

      if (value === "amount_desc" || value === "amount_asc") {
        return "pr_desc";
      }

      return value;
    },
    z
      .enum(["pr_desc", "pr_asc", "updated_desc", "status_asc"])
      .optional()
      .default("updated_desc"),
  ),
});

export const purchaseRequestListFiltersSchema = purchaseRequestFiltersSchema.extend({
  status: z.preprocess(
    (value) => value === undefined ? [] : typeof value === "string" ? [value] : value,
    z.array(z.enum(["ALL", "SUBMITTED", ...purchaseRequestListStatusFilters] as const)),
  ).transform((statuses) => {
    if (statuses.includes("ALL") || statuses.includes("SUBMITTED")) {
      return [];
    }

    return [...new Set(statuses.filter((status) => status !== "ALL" && status !== "SUBMITTED"))];
  }),
});

export const purchaseRequestPaginationSchema = z.object({
  page: optionalPositiveInteger.default(1),
  limit: optionalPageSizeInteger.default(purchaseRequestListPageSize),
});

export const approvalDecisionSchema = z
  .object({
    action: z.enum(["APPROVED", "REJECTED", "RETURNED"]),
    comment: optionalTrimmedString,
  })
  .superRefine((value, ctx) => {
    if (
      (value.action === "REJECTED" || value.action === "RETURNED") &&
      !value.comment
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["comment"],
        message: "กรุณาระบุเหตุผลหรือหมายเหตุประกอบการดำเนินการ",
      });
    }
  });

export const purchaseRequestCommentSchema = z.object({
  comment: z
    .string()
    .trim()
    .min(1, "กรุณาระบุหมายเหตุ")
    .max(2000, "หมายเหตุต้องไม่เกิน 2,000 ตัวอักษร"),
});

export const purchasingProgressSchema = z
  .object({
    action: z.enum([
      "ORDERED",
      "RECEIVED",
      "REQUEST_REVISION",
      "REQUEST_CLARIFICATION",
    ]),
    comment: optionalTrimmedString,
    receivedDate: z.iso.date("กรุณาระบุวันที่รับของ").optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === "RECEIVED" && !value.receivedDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["receivedDate"],
        message: "กรุณาระบุวันที่รับของ",
      });
    }

    if (
      (value.action === "REQUEST_REVISION" ||
        value.action === "REQUEST_CLARIFICATION") &&
      !value.comment
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["comment"],
        message: "กรุณาระบุเหตุผลหรือคำถามประกอบการดำเนินการ",
      });
    }
  });

export const purchaseRequestCancellationSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("CANCEL"),
    reason: cancellationReasonSchema,
    cancellationReference: z
      .string()
      .trim()
      .max(200, "เลขอ้างอิงการยกเลิกต้องไม่เกิน 200 ตัวอักษร")
      .optional()
      .transform((value) => value || undefined),
  }),
  z.object({
    action: z.literal("REQUEST"),
    reason: cancellationReasonSchema,
  }),
  z.object({
    action: z.literal("CONFIRM"),
    reason: optionalCancellationCommentSchema,
  }),
  z.object({
    action: z.literal("REJECT"),
    reason: cancellationReasonSchema,
  }),
]);

export const receiptReferenceSchema = z
  .object({
    receiptNumber: optionalTrimmedString,
    taxInvoiceNumber: optionalTrimmedString,
    note: optionalTrimmedString,
    expectedVersion: z.number().int().nonnegative().optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.receiptNumber && !value.taxInvoiceNumber) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["receiptNumber"],
        message: "กรุณาระบุหมายเลขรับของหรือเลขที่ใบกำกับภาษี",
      });
    }
  });

const receiptNoteSchema = z.string().trim().max(2000, "หมายเหตุต้องไม่เกิน 2,000 ตัวอักษร").optional();
const receiptQuantitySchema = z.number().positive("จำนวนต้องมากกว่า 0").max(MAX_RECEIPT_QUANTITY)
  .refine(isReceiptQuantity, "จำนวนต้องมากกว่า 0 และมีทศนิยมไม่เกิน 3 ตำแหน่ง");

export const receiptEntrySchema = z
  .object({
    action: z.enum(["RECEIVED", "CLOSE_REMAINDER"]),
    expectedVersion: z.number().int().nonnegative(),
    receivedDate: z.iso.date("กรุณาระบุวันที่รับของ").optional(),
    items: z.array(z.object({
      itemId: z.string().min(1),
      quantity: receiptQuantitySchema,
      receivedQuantity: receiptQuantitySchema.optional(),
      receivedUnit: z.string().trim()
        .min(1, "กรุณาระบุหน่วยรับสินค้า")
        .max(50, "หน่วยรับสินค้าต้องไม่เกิน 50 ตัวอักษร")
        .optional(),
    })).min(1, "กรุณาระบุจำนวนสินค้าอย่างน้อยหนึ่งรายการ").max(500),
    comment: receiptNoteSchema,
    overReceiptReason: receiptNoteSchema,
    receiptNumber: z.string().trim().max(200).optional(),
    taxInvoiceNumber: z.string().trim().max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === "RECEIVED" && !value.receivedDate) {
      ctx.addIssue({ code: "custom", path: ["receivedDate"], message: "กรุณาระบุวันที่รับของ" });
    }
    if (value.action === "CLOSE_REMAINDER" && (!value.comment || value.comment.length < 5)) {
      ctx.addIssue({ code: "custom", path: ["comment"], message: "กรุณาระบุเหตุผลการปิดยอดค้างรับอย่างน้อย 5 ตัวอักษร" });
    }
    if (value.action === "CLOSE_REMAINDER") {
      value.items.forEach((item, index) => {
        if (item.receivedQuantity !== undefined || item.receivedUnit !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["items", index],
            message: "ไม่สามารถระบุจำนวนหรือหน่วยรับสินค้าสำหรับการปิดยอดค้างรับได้",
          });
        }
      });
    }
    if (new Set(value.items.map((item) => item.itemId)).size !== value.items.length) {
      ctx.addIssue({ code: "custom", path: ["items"], message: "รายการสินค้าซ้ำกัน" });
    }
  });

export type ReceiptEntryInput = z.infer<typeof receiptEntrySchema>;

export const closePurchaseRequestSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
}).strict();

export type ClosePurchaseRequestInput = z.infer<typeof closePurchaseRequestSchema>;
