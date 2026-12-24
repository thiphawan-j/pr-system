import "server-only";

import { isPhotoMimeType } from "@/lib/attachment-limits";

function getAsciiFallbackFileName(fileName: string) {
  const extensionMatch = fileName.match(/(\.[A-Za-z0-9]{1,12})$/);
  const extension = extensionMatch?.[1] ?? "";
  const baseName = extension ? fileName.slice(0, -extension.length) : fileName;
  const safeBaseName = baseName
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "-")
    .replace(/["\\\/;,\r\n]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .trim();

  return `${safeBaseName || "attachment"}${extension}`;
}

function contentDisposition(fileName: string, disposition: "attachment" | "inline") {
  const encodedFileName = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${getAsciiFallbackFileName(fileName)}"; filename*=UTF-8''${encodedFileName}`;
}

export function attachmentDownloadResponse(
  request: Request,
  attachment: { originalName: string; mimeType: string; size: number },
  bytes: Uint8Array,
) {
  const params = new URL(request.url).searchParams;
  const wantsPreview = params.get("disposition") === "inline" || params.get("preview") === "1";
  const safeInline = isPhotoMimeType(attachment.mimeType) || ["application/pdf", "text/plain", "text/csv"].includes(attachment.mimeType);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": attachment.mimeType,
      "Content-Length": String(bytes.byteLength),
      "Content-Disposition": contentDisposition(attachment.originalName, wantsPreview && safeInline ? "inline" : "attachment"),
      "Cache-Control": "private, no-store, max-age=0",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
