import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Download, ImageIcon } from "lucide-react";

import { PrintPurchaseOrderButton } from "@/components/purchase-orders/print-purchase-order-button";
import { PurchaseOrderDocumentPreview } from "@/components/purchase-orders/purchase-order-document";
import { ItemPhotoList } from "@/components/shared/item-photo-list";
import { Button } from "@/components/ui/button";
import { DownloadButton } from "@/components/shared/download-button";
import { formatDateTime, formatNumber } from "@/lib/format";
import { getCurrentDictionary, getCurrentLocale } from "@/server/i18n";
import { getSharedPurchaseOrderDocument } from "@/server/purchase-orders/purchase-order-share.service";
import { isAppError } from "@/server/shared/errors";

import "@/components/purchase-orders/purchase-order-print.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const loadSharedOrder = cache(getSharedPurchaseOrderDocument);

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const [{ token }, dictionary, locale] = await Promise.all([params, getCurrentDictionary(), getCurrentLocale()]);
  const shared = await loadSharedOrder(token, locale).catch(() => null);
  return {
    title: shared
      ? `${dictionary.sharePurchaseOrder.publicTitle} ${shared.poNumber}`
      : dictionary.sharePurchaseOrder.publicUnavailableTitle,
    robots: { index: false, follow: false, nocache: true },
    referrer: "no-referrer",
  };
}

export default async function SharedPurchaseOrderPage({ params }: { params: Promise<{ token: string }> }) {
  const [{ token }, dictionary, locale] = await Promise.all([params, getCurrentDictionary(), getCurrentLocale()]);
  const shared = await loadSharedOrder(token, locale).catch((error: unknown) => {
    if (isAppError(error) && error.statusCode === 404) notFound();
    console.error("Shared purchase order page failed", { errorType: error instanceof Error ? error.name : typeof error });
    throw new Error("Shared purchase order is unavailable");
  });
  const labels = dictionary.sharePurchaseOrder;

  return <main className="purchase-order-view mx-auto min-h-screen max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
    <header className="purchase-order-actions space-y-4 rounded-2xl border border-border/70 bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <h1 className="text-2xl font-semibold">{labels.publicTitle} · {shared.poNumber}</h1>
          <p className="break-words text-muted-foreground">{shared.supplierName}</p>
          <p className="text-sm text-muted-foreground">{labels.publicDescription}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {shared.itemPhotos.length ? <Button asChild variant="outline" className="rounded-xl"><a href="#shared-po-photos"><ImageIcon />{dictionary.purchaseRequests.itemPhotos}</a></Button> : null}
          <DownloadButton id="download-shared-purchase-order-pdf" href={`/api/shared/purchase-orders/${encodeURIComponent(token)}/pdf`} filename={`${shared.poNumber}.pdf`} className="rounded-xl"><Download />{dictionary.purchaseOrders.downloadPdf}</DownloadButton>
          <PrintPurchaseOrderButton />
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-3 text-sm">
        <div><dt className="text-muted-foreground">{dictionary.poChanges.revision}</dt><dd id="shared-po-revision" className="font-medium">{formatNumber(shared.revision, locale)}</dd></div>
        <div><dt className="text-muted-foreground">{labels.expiresAt}</dt><dd id="shared-po-expires-at" className="font-medium">{formatDateTime(shared.expiresAt, locale)}</dd></div>
      </dl>
    </header>
    <PurchaseOrderDocumentPreview document={shared.document} />
    {shared.itemPhotos.length ? (
      <section id="shared-po-photos" className="purchase-order-actions scroll-mt-6 space-y-4 rounded-2xl border border-border/70 bg-card p-4 sm:p-5" aria-labelledby="shared-po-photos-title">
        <h2 id="shared-po-photos-title" className="text-lg font-semibold">{dictionary.purchaseRequests.itemPhotos}</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {shared.itemPhotos.map((item, index) => (
            <div key={index} className="min-w-0 space-y-3 rounded-xl border p-3" data-testid="shared-po-item-photos">
              <h3 className="break-words text-sm font-semibold">{item.itemName}</h3>
              <ItemPhotoList photos={item.photos.map((photo) => {
                const url = `/api/shared/purchase-orders/${encodeURIComponent(token)}/attachments/${encodeURIComponent(photo.id)}`;
                return { ...photo, previewUrl: `${url}?disposition=inline`, downloadUrl: url };
              })} />
            </div>
          ))}
        </div>
      </section>
    ) : null}
  </main>;
}
