import "server-only";

import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Prisma } from "@prisma/client";

import { isPhotoMimeType, MAX_ATTACHMENT_SIZE, MAX_DOCUMENT_ATTACHMENTS, MAX_ITEM_PHOTOS } from "@/lib/attachment-limits";
import type {
  PurchaseRequestAttachmentInput,
  SessionUser,
} from "@/lib/types";
import {
  canManageRequestAsOwner,
  hasGlobalPurchaseRequestVisibility,
} from "@/server/auth/authorization";
import { getDb } from "@/server/db";
import { AppError } from "@/server/shared/errors";

const storageRoot = path.join(process.cwd(), "storage");

type AttachmentFileOptions = {
  maxCount?: number;
  imagesOnly?: boolean;
  storageKind?: "pr" | "po";
};

const allowedMimeTypes = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
]);

function isAllowedMimeType(mimeType: string) {
  return mimeType.startsWith("image/") || allowedMimeTypes.has(mimeType);
}

function sanitizeFileName(fileName: string) {
  const extension = path.extname(fileName);
  const baseName = path.basename(fileName, extension);
  const safeBaseName =
    baseName
      .normalize("NFKD")
      .replace(/[^\w.-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 80) || "attachment";

  return `${safeBaseName}${extension.toLowerCase()}`;
}

function getRelativeAttachmentPath(storedName: string, directory: string) {
  return path.posix.join(directory, storedName);
}

function getAbsoluteAttachmentPath(storagePath: string) {
  const resolvedPath = path.resolve(storageRoot, storagePath);

  if (!resolvedPath.startsWith(storageRoot + path.sep)) {
    throw new AppError("Invalid attachment path", 400);
  }

  return resolvedPath;
}

export function getFilesFromFormData(formData: FormData) {
  return formData
    .getAll("attachments")
    .filter((value): value is File => value instanceof File && value.size > 0);
}

export function validateAttachmentFiles(files: File[], options: AttachmentFileOptions = {}) {
  const maxAttachmentCount = options.maxCount ?? (options.imagesOnly ? MAX_ITEM_PHOTOS : MAX_DOCUMENT_ATTACHMENTS);
  if (files.length > maxAttachmentCount) {
    throw new AppError(options.imagesOnly
      ? `แนบรูปสินค้าได้สูงสุด ${maxAttachmentCount} รูปต่อรายการ`
      : `แนบไฟล์ได้สูงสุด ${maxAttachmentCount} ไฟล์`, 400);
  }

  for (const file of files) {
    if (!file.size) {
      throw new AppError(`ไฟล์ ${file.name} ว่างเปล่า`, 400);
    }
    if (file.size > MAX_ATTACHMENT_SIZE) {
      throw new AppError(`ไฟล์ ${file.name} มีขนาดเกิน 10 MB`, 400);
    }

    if (options.imagesOnly ? !isPhotoMimeType(file.type) : !isAllowedMimeType(file.type)) {
      throw new AppError(`ไม่รองรับประเภทไฟล์ ${file.name}`, 400);
    }
  }
}

function matchesPhotoSignature(bytes: Buffer, mimeType: string) {
  switch (mimeType) {
    case "image/jpeg":
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/png":
      return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/webp":
      return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    case "image/gif":
      return ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6));
    case "image/avif": {
      if (bytes.length < 16 || bytes.toString("ascii", 4, 8) !== "ftyp") return false;
      const end = Math.min(bytes.readUInt32BE(0), bytes.length);
      if (["avif", "avis"].includes(bytes.toString("ascii", 8, 12))) return true;
      for (let offset = 16; offset + 4 <= end; offset += 4) {
        if (["avif", "avis"].includes(bytes.toString("ascii", offset, offset + 4))) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

async function writeStoredAttachment(originalName: string, mimeType: string, bytes: Buffer, directory: string): Promise<PurchaseRequestAttachmentInput> {
  const safeName = sanitizeFileName(originalName);
  const storedName = `${randomUUID()}-${safeName}`;
  const storagePath = getRelativeAttachmentPath(storedName, directory);
  const absolutePath = getAbsoluteAttachmentPath(storagePath);
  try {
    await writeFile(absolutePath, bytes, { flag: "wx" });
  } catch (error) {
    if (!(typeof error === "object" && error && "code" in error && error.code === "EEXIST")) {
      await deleteSavedAttachmentFiles([{ storagePath }]);
    }
    throw error;
  }
  return { originalName, storedName, mimeType, size: bytes.length, storagePath };
}

export async function readStoredAttachment(storagePath: string) {
  return readFile(getAbsoluteAttachmentPath(storagePath));
}

export async function saveAttachmentFiles(files: File[], options: AttachmentFileOptions = {}) {
  validateAttachmentFiles(files, options);
  if (!files.length) return [];
  const savedFiles: PurchaseRequestAttachmentInput[] = [];
  const directory = options.storageKind === "po" ? "po-attachments" : "pr-attachments";
  const attachmentStorageRoot = path.join(storageRoot, directory);

  try {
    await mkdir(attachmentStorageRoot, { recursive: true });

    for (const file of files) {
      const bytes = Buffer.from(await file.arrayBuffer());
      if (options.imagesOnly && !matchesPhotoSignature(bytes, file.type)) {
        throw new AppError(`ข้อมูลรูปภาพไม่ถูกต้อง: ${file.name}`, 400);
      }
      savedFiles.push(await writeStoredAttachment(file.name, file.type || "application/octet-stream", bytes, directory));
    }

    return savedFiles;
  } catch (error) {
    await deleteSavedAttachmentFiles(savedFiles);

    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string" &&
      ["EACCES", "EPERM", "EROFS", "ENOENT"].includes(error.code)
    ) {
      console.error("[attachments] failed to save attachment files", {
        code: error.code,
        storageRoot,
        attachmentStorageRoot,
      });
      throw new AppError(
        "ระบบจัดเก็บไฟล์แนบยังไม่พร้อม กรุณาแจ้งผู้ดูแลระบบ",
        500,
      );
    }

    throw error;
  }
}

export async function deleteSavedAttachmentFiles(
  attachments: Array<Pick<PurchaseRequestAttachmentInput, "storagePath">>,
) {
  const results = await Promise.allSettled(
    attachments.map(async (attachment) => unlink(getAbsoluteAttachmentPath(attachment.storagePath))),
  );

  results.forEach((result, index) => {
    if (result.status !== "rejected") {
      return;
    }

    const reason = result.reason;
    if (
      reason &&
      typeof reason === "object" &&
      "code" in reason &&
      reason.code === "ENOENT"
    ) {
      return;
    }

    console.error("[attachments] failed to delete attachment file", {
      storagePath: attachments[index]?.storagePath,
      error: reason,
    });
  });
}

export function toAttachmentCreateManyInput(
  attachments: PurchaseRequestAttachmentInput[],
  uploadedById: string,
) {
  return attachments.map((attachment) => ({
    ...attachment,
    uploadedById,
  }));
}

function canViewPurchaseRequest(
  session: SessionUser,
  request: {
    requesterId: string;
    department: string;
    currentApproverId?: string | null;
  },
) {
  if (hasGlobalPurchaseRequestVisibility(session)) {
    return true;
  }

  if (session.role === "EMPLOYEE") {
    return request.requesterId === session.id;
  }

  if (session.role === "APPROVER") {
    return (
      request.department === session.department ||
      request.currentApproverId === session.id ||
      request.requesterId === session.id
    );
  }

  return false;
}

export async function getAttachmentForDownload(
  purchaseRequestId: string,
  attachmentId: string,
  session: SessionUser,
) {
  const db = getDb();
  const attachment = await db.purchaseRequestAttachment.findUnique({
    where: { id: attachmentId },
    include: {
      purchaseRequest: true,
    },
  });

  if (!attachment || attachment.purchaseRequestId !== purchaseRequestId) {
    throw new AppError("ไม่พบไฟล์แนบที่ต้องการ", 404);
  }

  if (!canViewPurchaseRequest(session, attachment.purchaseRequest)) {
    throw new AppError("คุณไม่มีสิทธิ์เข้าถึงข้อมูลส่วนนี้", 403);
  }

  const bytes = await readStoredAttachment(attachment.storagePath);

  return {
    attachment,
    bytes,
  };
}

export async function deleteAttachmentFromPurchaseRequest(
  purchaseRequestId: string,
  attachmentId: string,
  session: SessionUser,
) {
  const db = getDb();
  const attachment = await db.purchaseRequestAttachment.findUnique({
    where: { id: attachmentId },
    include: {
      purchaseRequest: {
        select: {
          id: true,
          requesterId: true,
          status: true,
          updatedAt: true,
        },
      },
    },
  });

  if (!attachment || attachment.purchaseRequestId !== purchaseRequestId) {
    throw new AppError("ไม่พบไฟล์แนบที่ต้องการ", 404);
  }

  if (
    !canManageRequestAsOwner(session, attachment.purchaseRequest.requesterId)
  ) {
    throw new AppError("คุณไม่มีสิทธิ์แก้ไขเอกสารนี้", 403);
  }

  if (
    !["DRAFT", "NEED_REVISION", "NEED_CLARIFICATION"].includes(
      attachment.purchaseRequest.status,
    )
  ) {
    throw new AppError("เอกสารที่ส่งอนุมัติแล้วไม่สามารถแก้ไขได้", 400);
  }

  await db.$transaction(async (transaction) => {
    const claimed = await transaction.purchaseRequest.updateMany({
      where: {
        id: purchaseRequestId,
        status: attachment.purchaseRequest.status,
        updatedAt: attachment.purchaseRequest.updatedAt,
      },
      data: {
        updatedAt: new Date(Math.max(Date.now(), attachment.purchaseRequest.updatedAt.getTime() + 1)),
      },
    });

    if (claimed.count !== 1) {
      throw new AppError(
        "สถานะเอกสารมีการเปลี่ยนแปลง กรุณาลองใหม่อีกครั้ง",
        409,
      );
    }

    await transaction.purchaseRequestAttachment.delete({
      where: { id: attachment.id },
    });
  });

  await deleteSavedAttachmentFiles([{ storagePath: attachment.storagePath }]);
}

export type PurchaseRequestAttachmentCreateInput =
  Prisma.PurchaseRequestAttachmentCreateWithoutPurchaseRequestInput;
