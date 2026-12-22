import { notFound } from "next/navigation";

import { PurchaseRequestForm } from "@/components/purchase-requests/purchase-request-form";
import { requireSession } from "@/server/auth/session";
import { getCurrentDictionary } from "@/server/i18n";
import { getPurchaseRequestById } from "@/server/purchase-requests/purchase-request.service";
import { isAppError } from "@/server/shared/errors";

export async function generateMetadata() {
  const dictionary = await getCurrentDictionary();
  return { title: dictionary.purchaseRequests.createTitle };
}

export default async function CreatePurchaseRequestPage({
  searchParams,
}: {
  searchParams: Promise<{ copyFrom?: string | string[] }>;
}) {
  const [session, dictionary, { copyFrom }] = await Promise.all([
    requireSession(),
    getCurrentDictionary(),
    searchParams,
  ]);
  if (copyFrom !== undefined && (typeof copyFrom !== "string" || !copyFrom.trim())) {
    notFound();
  }
  const source = copyFrom
    ? await getPurchaseRequestById(copyFrom, session).catch((error: unknown) => {
        if (isAppError(error) && (error.statusCode === 403 || error.statusCode === 404)) {
          notFound();
        }
        throw error;
      })
    : null;

  // Allowlist editable PR rows only; never carry workflow, source IDs or attachments.
  const copiedItems = source?.items.map((item) => ({
    itemName: item.itemName,
    description: item.description ?? "",
    supplierName: item.supplierName ?? "",
    quantity: item.quantity,
    unit: item.unit ?? "",
    unitPrice: item.unitPrice,
    amount: item.amount,
  }));

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">
          {dictionary.purchaseRequests.createTitle}
        </h1>
        <p className="text-muted-foreground">
          {dictionary.purchaseRequests.createDescription}
        </p>
      </div>

      {source ? (
        <p className="rounded-xl border border-border bg-muted/60 px-4 py-3 text-sm">
          {source.prNumber}: {dictionary.purchaseRequests.copyInstructions}
        </p>
      ) : null}

      <PurchaseRequestForm
        key={source?.id ?? "new"}
        mode="create"
        session={session}
        copiedItems={copiedItems}
      />
    </div>
  );
}
