import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { PurchaseRequestForm } from "@/components/purchase-requests/purchase-request-form";
import { requireSession } from "@/server/auth/session";
import { getCurrentDictionary } from "@/server/i18n";
import { getPurchaseRequestById } from "@/server/purchase-requests/purchase-request.service";
import { isAppError } from "@/server/shared/errors";

const loadEditableRequest = cache(async (id: string) => {
  const session = await requireSession();
  const request = await getPurchaseRequestById(id, session).catch((error: unknown) => {
    if (isAppError(error) && (error.statusCode === 403 || error.statusCode === 404)) notFound();
    throw error;
  });
  const canEditStatus =
    request.status === "DRAFT" ||
    request.status === "NEED_REVISION" ||
    request.status === "NEED_CLARIFICATION";

  if (!canEditStatus || (request.requester.id !== session.id && session.role !== "ADMIN")) {
    redirect(`/purchase-requests/${id}`);
  }
  return { session, request };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const [{ request }, dictionary] = await Promise.all([loadEditableRequest(id), getCurrentDictionary()]);
  return { title: `${dictionary.purchaseRequests.editTitle} ${request.prNumber}` };
}

export default async function EditPurchaseRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [{ session, request }, dictionary] = await Promise.all([loadEditableRequest(id), getCurrentDictionary()]);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">
          {dictionary.purchaseRequests.editTitle} · {request.prNumber}
        </h1>
        <p className="text-muted-foreground">
          {dictionary.purchaseRequests.editDescription}
        </p>
      </div>

      <PurchaseRequestForm
        mode="edit"
        session={session}
        requestId={id}
        initialData={request}
      />
    </div>
  );
}
