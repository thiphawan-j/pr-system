import "server-only";

import { MAX_ITEM_PHOTOS, MAX_PR_UPLOAD_TOTAL_SIZE } from "@/lib/attachment-limits";
import type { PurchaseRequestAttachmentInput } from "@/lib/types";
import {
  deleteSavedAttachmentFiles,
  getFilesFromFormData,
  saveAttachmentFiles,
  validateAttachmentFiles,
} from "@/server/attachments/attachment.service";
import { purchaseRequestPayloadSchema } from "@/server/purchase-requests/purchase-request.schemas";
import { AppError } from "@/server/shared/errors";

function parseJsonPayload(value: FormDataEntryValue | null) {
  if (typeof value !== "string") {
    throw new AppError("ไม่พบข้อมูลเอกสาร PR ที่ต้องการบันทึก", 400);
  }

  try {
    return JSON.parse(value);
  } catch {
    throw new AppError("รูปแบบข้อมูลเอกสาร PR ไม่ถูกต้อง", 400);
  }
}

export async function parsePurchaseRequestRequest(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const formData = await request.formData();
    const payload = purchaseRequestPayloadSchema.parse(
      parseJsonPayload(formData.get("payload")),
    );
    const files = getFilesFromFormData(formData);
    const itemPhotos = new Map<number, File[]>();

    validateAttachmentFiles(files);
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith("itemPhotos")) continue;
      const match = /^itemPhotos:(0|[1-9]\d*)$/.exec(key);
      const index = match ? Number(match[1]) : -1;
      if (!Number.isSafeInteger(index) || index < 0 || index >= payload.items.length || !(value instanceof File)) {
        throw new AppError("ข้อมูลรูปสินค้ากับรายการสินค้าไม่ตรงกัน", 400);
      }
      const group = itemPhotos.get(index) ?? [];
      group.push(value);
      itemPhotos.set(index, group);
    }
    for (const group of itemPhotos.values()) {
      validateAttachmentFiles(group, { maxCount: MAX_ITEM_PHOTOS, imagesOnly: true });
    }
    const uploadSize = [...files, ...Array.from(itemPhotos.values()).flat()].reduce((size, file) => size + file.size, 0);
    if (uploadSize > MAX_PR_UPLOAD_TOTAL_SIZE) {
      throw new AppError("ขนาดไฟล์รวมต้องไม่เกิน 19 MB", 400);
    }

    return { payload, files, itemPhotos };
  }

  const payload = purchaseRequestPayloadSchema.parse(await request.json());

  return { payload, files: [], itemPhotos: new Map<number, File[]>() };
}

type SavedPurchaseRequestUploads = {
  attachments: PurchaseRequestAttachmentInput[];
  itemPhotos: Map<number, PurchaseRequestAttachmentInput[]>;
};

export function allSavedPurchaseRequestUploads(uploads: SavedPurchaseRequestUploads) {
  return [...uploads.attachments, ...Array.from(uploads.itemPhotos.values()).flat()];
}

export async function savePurchaseRequestUploads(files: File[], itemPhotos: Map<number, File[]>): Promise<SavedPurchaseRequestUploads> {
  const uploads: SavedPurchaseRequestUploads = { attachments: [], itemPhotos: new Map() };
  try {
    uploads.attachments = await saveAttachmentFiles(files);
    for (const [index, photos] of itemPhotos) {
      uploads.itemPhotos.set(index, await saveAttachmentFiles(photos, { imagesOnly: true, maxCount: MAX_ITEM_PHOTOS }));
    }
    return uploads;
  } catch (error) {
    await deleteSavedAttachmentFiles(allSavedPurchaseRequestUploads(uploads));
    throw error;
  }
}
