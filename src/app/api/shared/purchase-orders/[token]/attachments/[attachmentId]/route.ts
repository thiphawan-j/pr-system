import { attachmentDownloadResponse } from "@/server/attachments/attachment-response";
import { getSharedPurchaseOrderPhoto, purchaseOrderShareResponseHeaders, sharedPurchaseOrderUnavailableMessage } from "@/server/purchase-orders/purchase-order-share.service";
import { isAppError } from "@/server/shared/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ token: string; attachmentId: string }> }) {
  try {
    const { token, attachmentId } = await context.params;
    const { attachment, bytes } = await getSharedPurchaseOrderPhoto(token, attachmentId);
    const response = attachmentDownloadResponse(request, attachment, bytes);
    for (const [name, value] of Object.entries(purchaseOrderShareResponseHeaders)) response.headers.set(name, value);
    return response;
  } catch (error) {
    if (isAppError(error) && error.statusCode === 404) {
      return Response.json({ error: sharedPurchaseOrderUnavailableMessage }, { status: 404, headers: purchaseOrderShareResponseHeaders });
    }
    // The bearer capability and storage path must not appear in logs.
    console.error("[shared-purchase-order-photo]", { type: error instanceof Error ? error.name : typeof error });
    return Response.json({ error: "ไม่สามารถโหลดเอกสารได้" }, { status: 500, headers: purchaseOrderShareResponseHeaders });
  }
}
