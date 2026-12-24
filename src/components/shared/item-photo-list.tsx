"use client";

import { Download, X } from "lucide-react";
import { useSyncExternalStore } from "react";

import { useI18n } from "@/components/i18n/i18n-provider";
import { DownloadButton } from "@/components/shared/download-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { formatFileSize } from "@/lib/format";

const subscribeHydration = () => () => {};
const clientHydrated = () => true;
const serverHydrated = () => false;

export type ItemPhoto = {
  id: string;
  originalName: string;
  mimeType: string;
  size: number;
  previewUrl: string;
  downloadUrl: string;
};

export function ItemPhotoTile({
  photo,
  onRemove,
  disabled,
  removing,
}: {
  photo: ItemPhoto;
  onRemove?: () => void;
  disabled?: boolean;
  removing?: boolean;
}) {
  const { dictionary, locale } = useI18n();
  const labels = dictionary.purchaseRequests;
  const hydrated = useSyncExternalStore(subscribeHydration, clientHydrated, serverHydrated);

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-border/70 bg-card">
      <Dialog>
        <DialogTrigger asChild>
          <button
            type="button"
            disabled={!hydrated || disabled}
            className="block w-full rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
            aria-label={`${labels.previewAttachment} ${photo.originalName}`}
          >
            <div className="relative aspect-square overflow-hidden bg-muted/40">
              {/* The browser must fetch authorized previews directly, outside the image optimizer. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.previewUrl} alt={photo.originalName} loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
            </div>
            <span title={photo.originalName} className="block truncate px-2 py-1.5 text-xs font-medium">{photo.originalName}</span>
          </button>
        </DialogTrigger>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="break-words">{photo.originalName}</DialogTitle>
            <DialogDescription>{formatFileSize(photo.size, locale)}</DialogDescription>
          </DialogHeader>
          <div className="relative h-[min(60dvh,32rem)] overflow-hidden rounded-xl bg-muted/30">
            {/* The browser must fetch authorized previews directly, outside the image optimizer. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.previewUrl} alt={photo.originalName} decoding="async" className="absolute inset-0 h-full w-full object-contain" />
          </div>
          <DialogFooter>
            <DownloadButton href={photo.downloadUrl} filename={photo.originalName} download={photo.originalName} variant="outline">
              <Download /> {labels.downloadAttachment}
            </DownloadButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {onRemove ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full rounded-none border-t border-border/70 text-destructive hover:text-destructive"
          aria-label={`${labels.removeAttachment} ${photo.originalName}`}
          disabled={!hydrated || disabled}
          loading={removing}
          onClick={onRemove}
        >
          <X aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

export function ItemPhotoList({
  photos,
  onRemovePhoto,
  disabled,
  removingId,
}: {
  photos: ItemPhoto[];
  onRemovePhoto?: (id: string) => void;
  disabled?: boolean;
  removingId?: string | null;
}) {
  if (!photos.length) return null;

  return (
    <div className="grid grid-cols-3 gap-2" data-testid="item-photo-list">
      {photos.map((photo) => (
        <ItemPhotoTile
          key={photo.id}
          photo={photo}
          disabled={disabled}
          removing={removingId === photo.id}
          onRemove={onRemovePhoto ? () => onRemovePhoto(photo.id) : undefined}
        />
      ))}
    </div>
  );
}
