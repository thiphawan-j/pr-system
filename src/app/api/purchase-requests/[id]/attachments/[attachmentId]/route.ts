import { requireSession } from "@/server/auth/session";
import {
  deleteAttachmentFromPurchaseRequest,
  getAttachmentForDownload,
} from "@/server/attachments/attachment.service";
import { attachmentDownloadResponse } from "@/server/attachments/attachment-response";
import { toErrorResponse } from "@/server/shared/errors";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; attachmentId: string }> },
) {
  try {
    const session = await requireSession();
    const { id, attachmentId } = await context.params;
    const { attachment, bytes } = await getAttachmentForDownload(
      id,
      attachmentId,
      session,
    );

    return attachmentDownloadResponse(request, attachment, bytes);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string; attachmentId: string }> },
) {
  try {
    const session = await requireSession();
    const { id, attachmentId } = await context.params;

    await deleteAttachmentFromPurchaseRequest(id, attachmentId, session);

    return Response.json({ success: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
