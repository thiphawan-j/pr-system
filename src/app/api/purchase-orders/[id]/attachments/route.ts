import { isPurchasing } from "@/server/auth/authorization";
import { requireSession } from "@/server/auth/session";
import { addPurchaseOrderAttachments } from "@/server/purchase-orders/purchase-order-attachment.service";
import { AppError, invariant, toErrorResponse } from "@/server/shared/errors";

export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireSession();
    invariant(isPurchasing(session), "คุณไม่มีสิทธิ์แก้ไขเอกสารนี้", 403);
    const { id } = await context.params;
    const form = await request.formData().catch(() => { throw new AppError("ข้อมูลที่ส่งมาไม่ถูกต้อง", 400); });
    const itemIds = form.getAll("itemId");
    invariant(itemIds.length <= 1 && itemIds.every((value) => typeof value === "string" && value.trim().length > 0 && value.length <= 100),
      "ข้อมูลที่ส่งมาไม่ถูกต้อง", 400);
    const itemId = typeof itemIds[0] === "string" ? itemIds[0].trim() : null;
    const files = form.getAll("attachments");
    invariant(files.length > 0 && files.every((file): file is File => file instanceof File && file.size > 0), "กรุณาเลือกไฟล์แนบ", 400);
    const attachments = await addPurchaseOrderAttachments(id, itemId, session, files);
    return Response.json({ attachments }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}
