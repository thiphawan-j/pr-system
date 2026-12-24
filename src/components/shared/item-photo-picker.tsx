"use client";

import { ImagePlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { useI18n } from "@/components/i18n/i18n-provider";
import { ItemPhotoTile, type ItemPhoto } from "@/components/shared/item-photo-list";
import { Button } from "@/components/ui/button";
import { MAX_ATTACHMENT_SIZE, MAX_ITEM_PHOTOS, PHOTO_ACCEPT, isPhotoMimeType } from "@/lib/attachment-limits";

function LocalPhoto({ file, disabled, onRemove }: { file: File; disabled?: boolean; onRemove: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  if (!url) return null;
  return (
    <ItemPhotoTile
      photo={{ id: url, originalName: file.name, mimeType: file.type, size: file.size, previewUrl: url, downloadUrl: url }}
      onRemove={onRemove}
      disabled={disabled}
    />
  );
}

export function ItemPhotoPicker({
  id,
  files,
  onFilesChange,
  existingPhotos = [],
  onRemoveExisting,
  disabled,
  removingId,
  label,
  remainingUploadBytes,
}: {
  id: string;
  files: File[];
  onFilesChange: (files: File[]) => void;
  existingPhotos?: ItemPhoto[];
  onRemoveExisting?: (id: string) => void;
  disabled?: boolean;
  removingId?: string | null;
  label?: string;
  remainingUploadBytes?: number;
}) {
  const { dictionary } = useI18n();
  const labels = dictionary.purchaseRequests;
  const inputRef = useRef<HTMLInputElement>(null);
  const count = files.length + existingPhotos.length;
  const full = count >= MAX_ITEM_PHOTOS;

  function addPhotos(incoming: File[]) {
    if (disabled || !incoming.length) return;
    if (count + incoming.length > MAX_ITEM_PHOTOS) {
      toast.error(labels.itemPhotoLimit);
      return;
    }
    if (incoming.some((file) => !isPhotoMimeType(file.type))) {
      toast.error(labels.itemPhotoTypeError);
      return;
    }
    if (incoming.some((file) => file.size <= 0 || file.size > MAX_ATTACHMENT_SIZE)) {
      toast.error(labels.attachmentSizeError);
      return;
    }
    if (remainingUploadBytes !== undefined && incoming.reduce((total, file) => total + file.size, 0) > remainingUploadBytes) {
      toast.error(labels.prUploadTotalLimit);
      return;
    }
    onFilesChange([...files, ...incoming]);
  }

  return (
    <div className="min-w-0 space-y-2" role="group" aria-label={label ?? labels.itemPhotos} data-testid="item-photo-picker">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{labels.itemPhotos}</p>
        <span className="text-xs tabular-nums text-muted-foreground">{count}/{MAX_ITEM_PHOTOS}</span>
      </div>
      {count > 0 ? (
        <div className="grid grid-cols-3 gap-2">
          {existingPhotos.map((photo) => (
            <ItemPhotoTile
              key={photo.id}
              photo={photo}
              disabled={disabled}
              removing={removingId === photo.id}
              onRemove={onRemoveExisting ? () => onRemoveExisting(photo.id) : undefined}
            />
          ))}
          {files.map((file, index) => (
            <LocalPhoto key={`${file.name}-${file.size}-${file.lastModified}-${index}`} file={file} disabled={disabled} onRemove={() => onFilesChange(files.filter((_, fileIndex) => fileIndex !== index))} />
          ))}
        </div>
      ) : null}
      <input
        id={id}
        ref={inputRef}
        type="file"
        hidden
        multiple
        accept={PHOTO_ACCEPT}
        disabled={disabled || full}
        onChange={(event) => {
          addPhotos(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <Button
        type="button"
        variant="outline"
        className="w-full rounded-xl border-dashed"
        disabled={disabled || full}
        aria-describedby={`${id}-hint`}
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          addPhotos(Array.from(event.dataTransfer.files));
        }}
      >
        <ImagePlus aria-hidden="true" /> {labels.addItemPhotos}
      </Button>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">{labels.itemPhotoHint}</p>
    </div>
  );
}
