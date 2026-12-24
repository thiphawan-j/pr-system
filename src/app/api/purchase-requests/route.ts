import type { NextRequest } from "next/server";

import { requireSession } from "@/server/auth/session";
import { deleteSavedAttachmentFiles } from "@/server/attachments/attachment.service";
import {
  purchaseRequestListFiltersSchema,
  purchaseRequestPaginationSchema,
} from "@/server/purchase-requests/purchase-request.schemas";
import {
  allSavedPurchaseRequestUploads,
  parsePurchaseRequestRequest,
  savePurchaseRequestUploads,
} from "@/server/purchase-requests/purchase-request.request";
import {
  createPurchaseRequest,
  listPurchaseRequestsPage,
} from "@/server/purchase-requests/purchase-request.service";
import { toErrorResponse } from "@/server/shared/errors";

export async function GET(request: NextRequest) {
  try {
    const session = await requireSession();
    const filters = purchaseRequestListFiltersSchema.parse({
      query: request.nextUrl.searchParams.get("query") ?? undefined,
      status: request.nextUrl.searchParams.getAll("status"),
      urgency: request.nextUrl.searchParams.get("urgency") ?? undefined,
      preset: request.nextUrl.searchParams.get("preset") ?? undefined,
      department: request.nextUrl.searchParams.get("department") ?? undefined,
      from: request.nextUrl.searchParams.get("from") ?? undefined,
      to: request.nextUrl.searchParams.get("to") ?? undefined,
      sort: request.nextUrl.searchParams.get("sort") ?? undefined,
    });
    const pagination = purchaseRequestPaginationSchema.parse({
      page: request.nextUrl.searchParams.get("page") ?? undefined,
      limit: request.nextUrl.searchParams.get("limit") ?? undefined,
    });

    const result = await listPurchaseRequestsPage(session, filters, pagination);

    return Response.json(result);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  let uploads: Awaited<ReturnType<typeof savePurchaseRequestUploads>> | undefined;

  try {
    const session = await requireSession();
    const { payload, files, itemPhotos } = await parsePurchaseRequestRequest(request);
    uploads = await savePurchaseRequestUploads(files, itemPhotos);

    const id = await createPurchaseRequest(session, {
      ...payload,
      ...uploads,
    });

    return Response.json({ id });
  } catch (error) {
    if (uploads) {
      await deleteSavedAttachmentFiles(allSavedPurchaseRequestUploads(uploads));
    }

    return toErrorResponse(error);
  }
}
