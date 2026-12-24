import { attachmentDownloadResponse } from "@/server/attachments/attachment-response";
import { requireSession } from "@/server/auth/session";
import { deletePurchaseOrderAttachment, getPurchaseOrderAttachmentForDownload } from "@/server/purchase-orders/purchase-order-attachment.service";
import { toErrorResponse } from "@/server/shared/errors";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string; attachmentId: string }> }) {
  try {
    const session = await requireSession();
    const { id, attachmentId } = await context.params;
    const { attachment, bytes } = await getPurchaseOrderAttachmentForDownload(id, attachmentId, session);
    return attachmentDownloadResponse(request, attachment, bytes);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string; attachmentId: string }> }) {
  try {
    const session = await requireSession();
    const { id, attachmentId } = await context.params;
    await deletePurchaseOrderAttachment(id, attachmentId, session);
    return new Response(null, { status: 204 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
