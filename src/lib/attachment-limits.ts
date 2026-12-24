export const MAX_DOCUMENT_ATTACHMENTS = 5;
export const MAX_ITEM_PHOTOS = 3;
export const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024;
// PR uploads bundle form data and files in one request. Leave room under nginx's 20 MiB body limit.
export const MAX_PR_UPLOAD_TOTAL_SIZE = 19 * 1024 * 1024;

export const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"] as const;
export const PHOTO_ACCEPT = PHOTO_MIME_TYPES.join(",");

export function isPhotoMimeType(mimeType: string) {
  return PHOTO_MIME_TYPES.some((type) => type === mimeType);
}
