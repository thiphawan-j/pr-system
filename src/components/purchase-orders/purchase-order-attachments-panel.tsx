"use client";

import { Download, Paperclip, X } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { useI18n } from "@/components/i18n/i18n-provider";
import { DownloadButton } from "@/components/shared/download-button";
import { ItemPhotoList } from "@/components/shared/item-photo-list";
import { ItemPhotoPicker } from "@/components/shared/item-photo-picker";
import { Button } from "@/components/ui/button";
import { MAX_ATTACHMENT_SIZE, MAX_DOCUMENT_ATTACHMENTS } from "@/lib/attachment-limits";
import { formatFileSize } from "@/lib/format";
import { translateMessage } from "@/lib/i18n";
import type { PurchaseOrderAttachmentItem } from "@/lib/types";

export function PurchaseOrderAttachmentsPanel({
  orderId,
  items,
  attachments,
  canEdit,
}: {
  orderId: string;
  items: { id: string; itemName: string }[];
  attachments: PurchaseOrderAttachmentItem[];
  canEdit: boolean;
}) {
  const { dictionary, locale } = useI18n();
  const labels = dictionary.purchaseRequests;
  const poLabels = dictionary.purchaseOrders;
  const [saved, setSaved] = useState(attachments);
  const [busy, setBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const busyRef = useRef(false);
  const documentInput = useRef<HTMLInputElement>(null);
  const baseUrl = `/api/purchase-orders/${encodeURIComponent(orderId)}/attachments`;
  const documents = saved.filter((attachment) => attachment.itemId === null);

  async function uploadFiles(files: File[], itemId?: string) {
    if (!canEdit || busyRef.current || !files.length) return;
    if (!itemId && documents.length + files.length > MAX_DOCUMENT_ATTACHMENTS) {
      toast.error(labels.documentAttachmentLimit);
      return;
    }
    if (files.some((file) => !file.size || file.size > MAX_ATTACHMENT_SIZE)) {
      toast.error(labels.attachmentSizeError);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      // Send one file per request so a selection of large files stays within the upload body limit.
      for (const file of files) {
        const body = new FormData();
        body.append("attachments", file);
        if (itemId) body.append("itemId", itemId);
        const response = await fetch(baseUrl, { method: "POST", body });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !Array.isArray(payload?.attachments)) {
          throw new Error(translateMessage(payload?.error, locale) ?? poLabels.uploadMediaError);
        }
        const added = payload.attachments as PurchaseOrderAttachmentItem[];
        setSaved((current) => [...current.filter((attachment) => !added.some((entry) => entry.id === attachment.id)), ...added]);
      }
      toast.success(poLabels.uploadMediaSuccess);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : poLabels.uploadMediaError);
    } finally {
      setBusy(false);
      busyRef.current = false;
    }
  }

  async function removeFile(id: string) {
    if (!canEdit || busyRef.current) return;
    busyRef.current = true;
    setRemovingId(id);
    try {
      const response = await fetch(`${baseUrl}/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(translateMessage(payload?.error, locale) ?? labels.deleteAttachmentError);
      }
      setSaved((current) => current.filter((attachment) => attachment.id !== id));
      toast.success(labels.deleteAttachmentSuccess);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : labels.deleteAttachmentError);
    } finally {
      setRemovingId(null);
      busyRef.current = false;
    }
  }

  if (!canEdit && !saved.length) return null;
  const disabled = busy || removingId !== null;

  return (
    <section id="po-attachments" className="purchase-order-actions scroll-mt-24 space-y-5 rounded-2xl border border-border/70 bg-card p-4 sm:p-5" aria-labelledby="po-attachments-title">
      <header>
        <h2 id="po-attachments-title" className="text-lg font-semibold">{poLabels.mediaTitle}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{poLabels.mediaDescription}</p>
      </header>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((item, index) => {
          const photos = saved.filter((attachment) => attachment.itemId === item.id).map((attachment) => {
            const url = `${baseUrl}/${encodeURIComponent(attachment.id)}`;
            return { ...attachment, previewUrl: `${url}?disposition=inline`, downloadUrl: url };
          });
          if (!canEdit && !photos.length) return null;
          return (
            <div key={item.id} className="min-w-0 space-y-3 rounded-xl border p-3" data-testid="po-item-photos">
              <h3 className="break-words text-sm font-semibold">{index + 1}. {item.itemName}</h3>
              {canEdit ? (
                <ItemPhotoPicker id={`po-item-photo-${item.id}`} label={`${labels.itemPhotos} ${item.itemName}`} files={[]} existingPhotos={photos} onFilesChange={(files) => void uploadFiles(files, item.id)} onRemoveExisting={(id) => void removeFile(id)} disabled={disabled} removingId={removingId} />
              ) : <ItemPhotoList photos={photos} />}
            </div>
          );
        })}
      </div>
      <div className="space-y-3 border-t border-border/70 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{poLabels.mediaDocumentsTitle}</h3>
          <span className="text-xs tabular-nums text-muted-foreground">{documents.length}/{MAX_DOCUMENT_ATTACHMENTS}</span>
        </div>
        {documents.length ? (
          <ul className="space-y-2">
            {documents.map((attachment) => (
              <li key={attachment.id} className="flex flex-wrap items-center gap-2 rounded-xl border p-2 sm:flex-nowrap" data-testid="po-document-attachment">
                <Paperclip className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">{attachment.originalName}</p>
                  <p className="text-xs text-muted-foreground">{formatFileSize(attachment.size, locale)}</p>
                </div>
                <DownloadButton href={`${baseUrl}/${encodeURIComponent(attachment.id)}`} filename={attachment.originalName} size="icon" aria-label={`${labels.downloadAttachment} ${attachment.originalName}`}><Download /></DownloadButton>
                {canEdit ? <Button type="button" size="icon" variant="ghost" className="text-destructive" loading={removingId === attachment.id} disabled={disabled} onClick={() => void removeFile(attachment.id)} aria-label={`${labels.removeAttachment} ${attachment.originalName}`}><X /></Button> : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{labels.noAttachments}</p>}
        {canEdit ? (
          <>
            <input ref={documentInput} id="po-document-files" type="file" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv" hidden multiple disabled={disabled || documents.length >= MAX_DOCUMENT_ATTACHMENTS} onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              void uploadFiles(files);
            }} />
            <Button type="button" variant="outline" className="w-full rounded-xl sm:w-auto" disabled={disabled || documents.length >= MAX_DOCUMENT_ATTACHMENTS} onClick={() => documentInput.current?.click()} aria-describedby="po-document-files-hint"><Paperclip />{poLabels.addDocuments}</Button>
            <p id="po-document-files-hint" className="text-xs text-muted-foreground">{labels.attachmentsHint}</p>
          </>
        ) : null}
      </div>
      {busy ? <p role="status" className="text-sm text-muted-foreground">{poLabels.uploadingMedia}</p> : null}
    </section>
  );
}
