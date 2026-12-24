import { requireSession } from "@/server/auth/session";
import { deleteSavedAttachmentFiles } from "@/server/attachments/attachment.service";
import {
  allSavedPurchaseRequestUploads,
  parsePurchaseRequestRequest,
  savePurchaseRequestUploads,
} from "@/server/purchase-requests/purchase-request.request";
import {
  deleteDraftPurchaseRequest,
  getPurchaseRequestById,
  updatePurchaseRequest,
} from "@/server/purchase-requests/purchase-request.service";
import { toErrorResponse } from "@/server/shared/errors";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireSession();
    const { id } = await context.params;
    const item = await getPurchaseRequestById(id, session);

    return Response.json(item);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  let uploads: Awaited<ReturnType<typeof savePurchaseRequestUploads>> | undefined;

  try {
    const session = await requireSession();
    const { id } = await context.params;
    const { payload, files, itemPhotos } = await parsePurchaseRequestRequest(request);
    uploads = await savePurchaseRequestUploads(files, itemPhotos);

    const updatedId = await updatePurchaseRequest(id, session, {
      ...payload,
      ...uploads,
    });

    return Response.json({ id: updatedId });
  } catch (error) {
    if (uploads) {
      await deleteSavedAttachmentFiles(allSavedPurchaseRequestUploads(uploads));
    }

    return toErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireSession();
    const { id } = await context.params;

    await deleteDraftPurchaseRequest(id, session);

    return Response.json({ ok: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
