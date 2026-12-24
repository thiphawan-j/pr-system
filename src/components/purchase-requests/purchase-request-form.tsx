"use client";

import { ProductSelector } from "@/components/products/product-selector";
import { DownloadButton } from "@/components/shared/download-button";
import { ItemPhotoPicker } from "@/components/shared/item-photo-picker";
import type { ItemPhoto } from "@/components/shared/item-photo-list";

import { zodResolver } from "@hookform/resolvers/zod";
import { Download, FileText, Paperclip, Plus, Trash2, X } from "lucide-react";
import { useAppRouter as useRouter } from "@/components/loading/use-app-router";
import {
  startTransition,
  type ClipboardEvent,
  type DragEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { useI18n } from "@/components/i18n/i18n-provider";
import { AttachmentPreviewButton } from "@/components/purchase-requests/attachment-preview-button";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { MAX_ATTACHMENT_SIZE, MAX_DOCUMENT_ATTACHMENTS, MAX_PR_UPLOAD_TOTAL_SIZE } from "@/lib/attachment-limits";
import { departments, units } from "@/lib/constants";
import {
  formatCurrency,
  formatDate,
  formatFileSize,
  toBangkokDateValue,
} from "@/lib/format";
import {
  getDepartmentLabel,
  interpolate,
  translateMessage,
} from "@/lib/i18n";
import { priorities } from "@/lib/types";
import { cn } from "@/lib/utils";
import { purchaseRequestPayloadSchema } from "@/server/purchase-requests/purchase-request.schemas";
import type { PurchaseRequestDetail, SessionUser } from "@/lib/types";

// Keep SSR controls inert until React and react-hook-form can retain edits.
const subscribeHydration = () => () => {};
const clientHydrated = () => true;
const serverHydrated = () => false;

const itemDefaults = {
  itemName: "",
  description: "",
  supplierName: "",
  quantity: 1,
  unit: "",
  unitPrice: undefined,
  amount: 0,
};

type PurchaseRequestFormValues = z.input<typeof purchaseRequestPayloadSchema>;
type PurchaseRequestFormPayload = z.output<typeof purchaseRequestPayloadSchema>;

type PurchaseRequestFormProps = {
  mode: "create" | "edit";
  session: SessionUser;
  requestId?: string;
  initialData?: PurchaseRequestDetail;
  copiedItems?: Array<Pick<PurchaseRequestFormValues["items"][number],
    "itemName" | "description" | "supplierName" | "quantity" | "unit" | "unitPrice" | "amount"
  >>;
};

export function PurchaseRequestForm({
  mode,
  session,
  requestId,
  initialData,
  copiedItems,
}: PurchaseRequestFormProps) {
  const router = useRouter();
  const rowIdPrefix = useId();
  const hydrated = useSyncExternalStore(subscribeHydration, clientHydrated, serverHydrated);
  const [isPending, setIsPending] = useState(false);
  const pendingRef = useRef(false);
  const [pendingIntent, setPendingIntent] = useState<boolean | null>(null);
  const savedRef = useRef(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [validationFailed, setValidationFailed] = useState(false);
  const busy = isPending || router.isPending;
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  const [photoFilesByRow, setPhotoFilesByRow] = useState<Record<string, File[]>>({});
  const attachmentInput = useRef<HTMLInputElement>(null);
  const [isDraggingAttachments, setIsDraggingAttachments] = useState(false);
  const [activeStep, setActiveStep] = useState(0);
  const [existingAttachments, setExistingAttachments] = useState(
    initialData?.attachments ?? [],
  );
  const [deletingAttachmentId, setDeletingAttachmentId] = useState<string | null>(null);
  const { dictionary, locale } = useI18n();
  const ux = locale === "th" ? {
    basics: "1. ข้อมูลพื้นฐาน", items: "2. รายการและไฟล์แนบ", review: "3. ตรวจสอบก่อนส่ง",
    steps: "ขั้นตอนการสร้างใบขอซื้อ", step: "ขั้นที่ {number}/3", dirty: "มีการแก้ไขที่ยังไม่ได้บันทึก",
    hint: "บันทึกร่างเพื่อส่งอนุมัติภายหลัง",
    errors: "ยังบันทึกไม่ได้ กรุณาตรวจช่องที่แจ้งข้อผิดพลาด", quantityInvalid: "กรุณาระบุจำนวนเต็มมากกว่า 0", reviewTitle: "ตรวจสอบใบขอซื้อก่อนส่ง",
    reviewHint: "ตรวจสอบข้อมูลก่อนยืนยันส่งใบขอซื้อเข้าสู่สายอนุมัติ",
    confirm: "ยืนยันส่งใบขอซื้อ", back: "กลับไปแก้ไข", unknown: "ยังไม่ระบุราคา", partial: "ยอดรวมเฉพาะรายการที่มีราคา",
    estimate: "ยอดประมาณการของใบขอซื้อ", attachments: "เอกสารแนบ",
  } : {
    basics: "1. Basic information", items: "2. Items and attachments", review: "3. Review before sending",
    steps: "Purchase request steps", step: "Step {number}/3", dirty: "Unsaved changes",
    hint: "Save a draft to submit for approval later",
    errors: "Unable to save. Please check the highlighted fields", quantityInvalid: "Enter a whole number greater than 0", reviewTitle: "Review purchase request before sending",
    reviewHint: "Check the details before sending the purchase request for approval.",
    confirm: "Confirm send request", back: "Back to editing", unknown: "Price not specified", partial: "Subtotal of priced items",
    estimate: "Estimated purchase request total", attachments: "Document attachments",
  };
  const isPurchasingReturnEdit =
    initialData?.status === "NEED_REVISION" ||
    initialData?.status === "NEED_CLARIFICATION";
  const form = useForm<
    PurchaseRequestFormValues,
    undefined,
    PurchaseRequestFormPayload
  >({
    resolver: zodResolver(purchaseRequestPayloadSchema),
    shouldFocusError: false,
    defaultValues: initialData
      ? {
          requestDate: toBangkokDateValue(initialData.requestDate),
          department: initialData.department as PurchaseRequestFormValues["department"],
          reason: initialData.reason,
          urgency: initialData.urgency,
          items: initialData.items.map((item) => ({
            id: item.id,
            productId: item.productId,
            productConfirmed: false,
            itemName: item.itemName,
            description: item.description ?? "",
            supplierName: item.supplierName ?? "",
            quantity: item.quantity,
            unit: item.unit ?? "",
            unitPrice: item.unitPrice,
            amount: item.amount,
          })),
          submit: false,
          requesterComment: "",
        }
      : {
          requestDate: toBangkokDateValue(),
          department: session.department as PurchaseRequestFormValues["department"],
          reason: "",
          urgency: "NORMAL",
          items: copiedItems?.length ? copiedItems : [{ ...itemDefaults }],
          submit: false,
          requesterComment: "",
        },
  });

  const itemsArray = useFieldArray({
    control: form.control,
    name: "items",
  });

  const watchedItems = useWatch({
    control: form.control,
    name: "items",
  });
  const watchedDepartment = useWatch({
    control: form.control,
    name: "department",
  });
  const watchedUrgency = useWatch({
    control: form.control,
    name: "urgency",
  });

  const watchedReason = useWatch({ control: form.control, name: "reason" });
  const watchedDate = useWatch({ control: form.control, name: "requestDate" });
  const reviewDate = watchedDate && !Number.isNaN(Date.parse(watchedDate))
    ? formatDate(watchedDate, locale)
    : dictionary.common.none;
  const { errors } = form.formState;
  const hasUnpricedItems = watchedItems.some((item) => item.unitPrice === undefined || item.unitPrice === null || item.unitPrice === "");
  const existingDocuments = existingAttachments.filter((attachment) => !attachment.itemId);
  const documentAttachmentCount = existingDocuments.length + attachmentFiles.length;
  const documentsFull = documentAttachmentCount >= MAX_DOCUMENT_ATTACHMENTS;
  const newPhotoFiles = Object.values(photoFilesByRow).flat();
  const newPhotoCount = newPhotoFiles.length;
  const pendingUploadBytes = [...attachmentFiles, ...newPhotoFiles].reduce((total, file) => total + file.size, 0);
  const persistedItemIds = new Set(watchedItems.map((item) => item.id));
  const existingPhotosByItemId = new Map<string, ItemPhoto[]>();
  let existingPhotoCount = 0;
  if (initialData) {
    for (const attachment of existingAttachments) {
      if (!attachment.itemId || !persistedItemIds.has(attachment.itemId)) continue;
      const downloadUrl = `/api/purchase-requests/${initialData.id}/attachments/${attachment.id}`;
      const photos = existingPhotosByItemId.get(attachment.itemId) ?? [];
      photos.push({
        id: attachment.id,
        originalName: attachment.originalName,
        mimeType: attachment.mimeType,
        size: attachment.size,
        downloadUrl,
        previewUrl: `${downloadUrl}?disposition=inline`,
      });
      existingPhotosByItemId.set(attachment.itemId, photos);
      existingPhotoCount += 1;
    }
  }
  const photoCount = newPhotoCount + existingPhotoCount;
  const unsaved = form.formState.isDirty || attachmentFiles.length > 0 || newPhotoCount > 0;
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsaved || savedRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const guardLink = (event: MouseEvent) => {
      if (savedRef.current || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) return;
      const next = new URL(anchor.href, window.location.href);
      if (next.origin === window.location.origin && next.pathname === window.location.pathname && next.search === window.location.search) return;
      // A document boundary is intentional: Back/Forward must run beforeunload.
      // Do not add synthetic history entries or race Next's popstate restoration.
      if (next.protocol !== "http:" && next.protocol !== "https:") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.location.assign(next.href);
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", guardLink, true);
    };
  }, [unsaved]);

  function jumpTo(id: string) {
    const section = document.getElementById(id);
    section?.scrollIntoView({ block: "start", behavior: "smooth" });
    section?.focus({ preventScroll: true });
  }

  async function reviewRequest() {
    if (pendingRef.current || busy || deletingAttachmentId) return;
    if (pendingUploadBytes > MAX_PR_UPLOAD_TOTAL_SIZE) {
      toast.error(dictionary.purchaseRequests.prUploadTotalLimit);
      return;
    }
    form.setValue("submit", true);
    const valid = await form.trigger();
    setValidationFailed(!valid);
    if (valid) setReviewOpen(true);
    else requestAnimationFrame(() => jumpTo("pr-form-errors"));
  }

  const grandTotal = useMemo(
    () =>
      watchedItems.reduce((sum, item) => {
        const quantity = Number(item?.quantity ?? 0);
        const unitPrice = Number(item?.unitPrice ?? 0);
        return sum + quantity * unitPrice;
      }, 0),
    [watchedItems],
  );

  useEffect(() => {
    setExistingAttachments(initialData?.attachments ?? []);
  }, [initialData?.attachments]);

  function addAttachmentFiles(files: FileList | File[] | null) {
    if (!files?.length || busy || deletingAttachmentId) return false;
    // Copy now: an input's FileList is live and is emptied when the input is
    // reset right after this call, while React may run the updater later.
    const incomingFiles = Array.from(files);
    if (documentAttachmentCount + incomingFiles.length > MAX_DOCUMENT_ATTACHMENTS) {
      toast.error(dictionary.purchaseRequests.documentAttachmentLimit);
      return false;
    }
    if (incomingFiles.some((file) => file.size <= 0 || file.size > MAX_ATTACHMENT_SIZE)) {
      toast.error(dictionary.purchaseRequests.attachmentSizeError);
      return false;
    }
    if (pendingUploadBytes + incomingFiles.reduce((total, file) => total + file.size, 0) > MAX_PR_UPLOAD_TOTAL_SIZE) {
      toast.error(dictionary.purchaseRequests.prUploadTotalLimit);
      return false;
    }

    setAttachmentFiles((currentFiles) => [
      ...currentFiles,
      ...incomingFiles,
    ]);
    return true;
  }

  function handleAttachmentPaste(event: ClipboardEvent<HTMLButtonElement>) {
    const pastedImages = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith("image/"),
    );

    if (!pastedImages.length) {
      return;
    }

    event.preventDefault();
    const timestamp = Date.now();
    const namedImages = pastedImages.map((file, index) => {
      const rawExtension = file.type.split("/")[1] || "png";
      const extension = rawExtension === "jpeg" ? "jpg" : rawExtension;

      return new File(
        [file],
        `screenshot-${timestamp}-${index + 1}.${extension}`,
        {
          type: file.type,
          lastModified: timestamp,
        },
      );
    });

    if (addAttachmentFiles(namedImages)) {
      toast.success(dictionary.purchaseRequests.attachmentPasteSuccess);
    }
  }

  function handleAttachmentDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault();
    setIsDraggingAttachments(false);

    const droppedFiles = Array.from(event.dataTransfer.files);

    if (!droppedFiles.length) {
      return;
    }

    if (addAttachmentFiles(droppedFiles)) {
      toast.success(dictionary.purchaseRequests.attachmentDropSuccess);
    }
  }

  function removeAttachmentFile(index: number) {
    setAttachmentFiles((currentFiles) =>
      currentFiles.filter((_, fileIndex) => fileIndex !== index),
    );
  }

  function removeItem(index: number, rowId: string) {
    setPhotoFilesByRow((current) => {
      const next = { ...current };
      delete next[rowId];
      return next;
    });
    if (itemsArray.fields.length > 1) {
      itemsArray.remove(index);
    } else {
      form.setValue("items", [{ ...itemDefaults }], { shouldDirty: true });
    }
  }

  function removeExistingAttachment(attachmentId: string) {
    if (!initialData || pendingRef.current || busy || deletingAttachmentId) return;
    pendingRef.current = true;
    setDeletingAttachmentId(attachmentId);
    startTransition(async () => {
      try {
        const response = await fetch(
          `/api/purchase-requests/${initialData.id}/attachments/${attachmentId}`,
          {
            method: "DELETE",
          },
        );
        const responsePayload = await response.json().catch(() => null);

        if (!response.ok) {
          toast.error(
            translateMessage(responsePayload?.error, locale) ??
              dictionary.purchaseRequests.deleteAttachmentError,
          );
          return;
        }

        setExistingAttachments((currentAttachments) =>
          currentAttachments.filter((attachment) => attachment.id !== attachmentId),
        );
        toast.success(dictionary.purchaseRequests.deleteAttachmentSuccess);
        router.refresh();
      } catch {
        toast.error(dictionary.purchaseRequests.deleteAttachmentError);
      } finally {
        pendingRef.current = false;
        setDeletingAttachmentId(null);
      }
    });
  }

  function submit(submit: boolean) {
    if (pendingRef.current || busy || deletingAttachmentId) return;
    if (pendingUploadBytes > MAX_PR_UPLOAD_TOTAL_SIZE) {
      toast.error(dictionary.purchaseRequests.prUploadTotalLimit);
      return;
    }
    pendingRef.current = true;
    setValidationFailed(false);
    form.setValue("submit", submit);
    void form.handleSubmit((values: PurchaseRequestFormPayload) => {
      setPendingIntent(submit);
      setIsPending(true);
      startTransition(async () => {
        let saved = false;
        try {
          const url =
            mode === "edit" && requestId
              ? `/api/purchase-requests/${requestId}`
              : "/api/purchase-requests";
          const payload = {
            ...values,
            submit,
            items: values.items.map(
              (item: PurchaseRequestFormPayload["items"][number]) => ({
                ...item,
                amount: Number((item.quantity * (item.unitPrice ?? 0)).toFixed(2)),
              }),
            ),
          };
          const formData = new FormData();

          formData.append("payload", JSON.stringify(payload));
          attachmentFiles.forEach((file) => {
            formData.append("attachments", file);
          });
          itemsArray.fields.forEach((field, index) => {
            for (const file of photoFilesByRow[field.id] ?? []) {
              formData.append(`itemPhotos:${index}`, file);
            }
          });

          const response = await fetch(url, {
            method: mode === "edit" ? "PATCH" : "POST",
            body: formData,
          });
          const responsePayload = await response.json().catch(() => null);

          if (!response.ok) {
            toast.error(
              translateMessage(responsePayload?.error, locale) ??
                dictionary.purchaseRequests.saveError,
            );
            return;
          }

          saved = true;
          savedRef.current = true;
          setReviewOpen(false);
          toast.success(
            submit
              ? isPurchasingReturnEdit
                ? dictionary.purchaseRequests.resubmittedToPurchasing
                : dictionary.purchaseRequests.submittedSaved
              : dictionary.purchaseRequests.draftSaved,
          );
          // Replace the completed form with a fresh document, not a same-document
          // forward entry that could bypass beforeunload after returning to edit.
          window.location.replace(`/purchase-requests/${responsePayload.id}`);
        } catch {
          toast.error(dictionary.purchaseRequests.saveError);
        } finally {
          // A successful document navigation is asynchronous. Keep controls locked
          // until unload so a slow destination cannot permit a duplicate save.
          if (!saved) {
            pendingRef.current = false;
            setIsPending(false);
            setPendingIntent(null);
          }
        }
      });
    }, () => { pendingRef.current = false; setValidationFailed(true); requestAnimationFrame(() => jumpTo("pr-form-errors")); })().catch(() => {
      pendingRef.current = false;
      setIsPending(false);
      setPendingIntent(null);
      toast.error(dictionary.purchaseRequests.saveError);
    });
  }

  return (
    <fieldset data-testid="purchase-request-form" className="min-w-0 space-y-6" disabled={!hydrated || busy || Boolean(deletingAttachmentId)}>
      <nav aria-label={ux.steps} className="flex gap-2 sm:grid sm:grid-cols-3">
        {[ ["pr-form-basics", ux.basics], ["pr-form-items", ux.items], ["pr-form-review", ux.review] ].map(([id, label], index) => (
          <Button
            key={id}
            type="button"
            variant={activeStep === index ? "secondary" : "outline"}
            aria-label={label}
            aria-current={activeStep === index ? "step" : undefined}
            className={cn("h-auto min-h-11 min-w-11 whitespace-normal rounded-xl sm:justify-start", activeStep === index && "flex-1")}
            onClick={() => {
              setActiveStep(index);
              jumpTo(id);
            }}
          >
            <span className="sm:hidden">{activeStep === index ? interpolate(ux.step, { number: String(index + 1) }) : index + 1}</span>
            <span className="hidden sm:inline">{label}</span>
          </Button>
        ))}
      </nav>
      <p className="text-sm text-muted-foreground">{ux.hint} · {dictionary.purchaseRequests.prUploadTotalHint}</p>
      {validationFailed ? <div id="pr-form-errors" tabIndex={-1} role="alert" className="scroll-mt-24 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">{ux.errors}</div> : null}
      <Card id="pr-form-basics" tabIndex={-1} onFocus={() => setActiveStep(0)} className="scroll-mt-24 border-border/70">
        <CardHeader>
          <CardTitle>{ux.basics}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="requestDate">{dictionary.common.documentDate}</Label>
            <Input
              id="requestDate"
              type="date"
              aria-invalid={Boolean(errors.requestDate)}
              aria-describedby={errors.requestDate ? "requestDate-error" : undefined}
              {...form.register("requestDate")}
            />
            {errors.requestDate ? (
              <p id="requestDate-error" className="text-xs text-destructive">
                {translateMessage(errors.requestDate.message, locale)}
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="department">{dictionary.common.department}</Label>
            <Select
              value={watchedDepartment}
              onValueChange={(value) =>
                form.setValue("department", value as PurchaseRequestFormValues["department"], {
                  shouldDirty: true,
                  shouldValidate: Boolean(errors.department),
                })
              }
            >
              <SelectTrigger
                id="department"
                className="w-full"
                aria-invalid={Boolean(errors.department)}
                aria-describedby={errors.department ? "department-error" : undefined}
              >
                <SelectValue
                  placeholder={dictionary.purchaseRequests.departmentPlaceholder}
                >
                  {getDepartmentLabel(watchedDepartment, locale)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {departments.map((department) => (
                  <SelectItem key={department} value={department}>
                    {getDepartmentLabel(department, locale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.department ? (
              <p id="department-error" className="text-xs text-destructive">
                {translateMessage(errors.department.message, locale)}
              </p>
            ) : null}
          </div>

          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="reason">{dictionary.purchaseRequests.reason}</Label>
            <Textarea
              id="reason"
              rows={4}
              aria-invalid={Boolean(errors.reason)}
              aria-describedby={errors.reason ? "reason-error" : undefined}
              placeholder={dictionary.purchaseRequests.reasonPlaceholder}
              {...form.register("reason")}
            />
            {errors.reason ? (
              <p id="reason-error" className="text-xs text-destructive">
                {translateMessage(errors.reason.message, locale)}
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="urgency">{dictionary.common.priority}</Label>
            <Select
              value={watchedUrgency}
              onValueChange={(value) =>
                form.setValue("urgency", value as PurchaseRequestFormValues["urgency"], {
                  shouldDirty: true,
                  shouldValidate: Boolean(errors.urgency),
                })
              }
            >
              <SelectTrigger
                id="urgency"
                className="w-full"
                aria-invalid={Boolean(errors.urgency)}
                aria-describedby={errors.urgency ? "urgency-error" : undefined}
              >
                <SelectValue
                  placeholder={dictionary.purchaseRequests.priorityPlaceholder}
                />
              </SelectTrigger>
              <SelectContent>
                {priorities.map((priority) => (
                  <SelectItem key={priority} value={priority}>
                    {dictionary.priorities[priority]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.urgency ? (
              <p id="urgency-error" className="text-xs text-destructive">
                {translateMessage(errors.urgency.message, locale)}
              </p>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card id="pr-form-items" tabIndex={-1} onFocus={() => setActiveStep(1)} className="scroll-mt-24 border-border/70">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>{ux.items}</CardTitle>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => itemsArray.append({ ...itemDefaults })}
          >
            <Plus />
            {dictionary.purchaseRequests.addItem}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <div aria-hidden="true" className="hidden items-end gap-3 px-3 pb-1 text-xs font-semibold text-muted-foreground xl:grid xl:grid-cols-[2.5rem_minmax(0,2.5fr)_minmax(0,.8fr)_minmax(0,1fr)_minmax(0,1.15fr)_minmax(0,1.25fr)_2.75rem]">
            <span>#</span>
            <span>{dictionary.purchaseRequests.itemName}</span>
            <span>{dictionary.purchaseRequests.quantity}</span>
            <span>{dictionary.purchaseRequests.unitOptional}</span>
            <span>{dictionary.purchaseRequests.unitPriceOptional}</span>
            <span>{dictionary.purchaseRequests.lineTotal}</span>
            <span />
          </div>
          {itemsArray.fields.map((field, index) => {
            const quantity = Number(watchedItems[index]?.quantity ?? 0);
            const unitPrice = Number(watchedItems[index]?.unitPrice ?? 0);
            const amount = quantity * unitPrice;
            const inputId = `${rowIdPrefix}-item-${index}`;
            const rowTitle = `${locale === "th" ? "รายการ" : "Item"} ${index + 1}`;
            const itemErrors = errors.items?.[index];
            const persistedItemId = watchedItems[index]?.id;
            const existingPhotos = persistedItemId ? existingPhotosByItemId.get(persistedItemId) ?? [] : [];

            return (
              <div
                key={field.id}
                role="group"
                aria-label={rowTitle}
                data-testid="pr-item-row"
                className="min-w-0 rounded-xl border border-border/70 bg-card"
              >
                <div className="grid min-w-0 grid-cols-2 items-start gap-3 p-3 xl:grid-cols-[2.5rem_minmax(0,2.5fr)_minmax(0,.8fr)_minmax(0,1fr)_minmax(0,1.15fr)_minmax(0,1.25fr)_2.75rem]">
                  <div className="col-start-1 row-start-1 flex min-h-11 items-center xl:min-h-10">
                    <span className="rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold tabular-nums text-primary">
                      <span className="xl:hidden">{rowTitle}</span>
                      <span aria-hidden="true" className="hidden xl:inline">{index + 1}</span>
                    </span>
                  </div>
                  <div className="col-span-2 min-w-0 space-y-2 xl:col-span-1">
                    <Label htmlFor={`${inputId}-name`} className="xl:sr-only">{dictionary.purchaseRequests.itemName}</Label>
                    <Input
                      id={`${inputId}-name`}
                      className="min-w-0"
                      aria-invalid={Boolean(itemErrors?.itemName)}
                      aria-describedby={itemErrors?.itemName ? `${inputId}-name-error` : undefined}
                      {...form.register(`items.${index}.itemName`, { onChange: () => {
                        form.setValue(`items.${index}.productId`, null, { shouldDirty: true });
                        form.setValue(`items.${index}.productConfirmed`, false);
                      } })}
                    />
                    <ProductSelector name={watchedItems[index]?.itemName ?? ""} value={watchedItems[index]?.productId} disabled={busy}
                      label={initialData?.items.find(item => item.id === watchedItems[index]?.id && item.productId === watchedItems[index]?.productId)?.productCodeSnapshot}
                      onChange={product => {
                        form.setValue(`items.${index}.productId`, product?.id ?? null, { shouldDirty: true });
                        form.setValue(`items.${index}.productConfirmed`, !!product, { shouldDirty: true });
                        form.setValue(`items.${index}.productVersion`, product?.version, { shouldDirty: true });
                      }} />
                    {itemErrors?.itemName ? (
                      <p id={`${inputId}-name-error`} className="text-xs text-destructive">
                        {translateMessage(
                          itemErrors.itemName.message,
                          locale,
                        )}
                      </p>
                    ) : null}
                  </div>

                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`${inputId}-quantity`} className="xl:sr-only">{dictionary.purchaseRequests.quantity}</Label>
                    <Input
                      id={`${inputId}-quantity`}
                      type="number"
                      min={1}
                      step={1}
                      aria-invalid={Boolean(itemErrors?.quantity)}
                      aria-describedby={itemErrors?.quantity ? `${inputId}-quantity-error` : undefined}
                      {...form.register(`items.${index}.quantity`, {
                        valueAsNumber: true,
                      })}
                    />
                    {itemErrors?.quantity ? (
                      <p id={`${inputId}-quantity-error`} className="text-xs text-destructive">{ux.quantityInvalid}</p>
                    ) : null}
                  </div>

                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`${inputId}-unit`} className="xl:sr-only">{dictionary.purchaseRequests.unitOptional}</Label>
                    <Input
                      id={`${inputId}-unit`}
                      list={`${inputId}-unit-options`}
                      {...form.register(`items.${index}.unit`)}
                    />
                    <datalist id={`${inputId}-unit-options`}>
                      {units.map((unit) => (
                        <option key={unit} value={unit}>
                          {dictionary.units[unit]}
                        </option>
                      ))}
                    </datalist>
                  </div>

                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`${inputId}-price`} className="xl:sr-only">{dictionary.purchaseRequests.unitPriceOptional}</Label>
                    <Input
                      id={`${inputId}-price`}
                      type="number"
                      min={0}
                      step={0.01}
                      aria-invalid={Boolean(itemErrors?.unitPrice)}
                      aria-describedby={itemErrors?.unitPrice ? `${inputId}-price-error` : undefined}
                      {...form.register(`items.${index}.unitPrice`)}
                    />
                    {itemErrors?.unitPrice ? (
                      <p id={`${inputId}-price-error`} className="text-xs text-destructive">
                        {translateMessage(itemErrors.unitPrice.message, locale)}
                      </p>
                    ) : null}
                  </div>

                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`${inputId}-total`} className="xl:sr-only">{dictionary.purchaseRequests.lineTotal}</Label>
                    <Input id={`${inputId}-total`} className="min-w-0 bg-muted/40 tabular-nums" value={watchedItems[index]?.unitPrice === undefined || watchedItems[index]?.unitPrice === "" ? ux.unknown : formatCurrency(amount, locale)} readOnly />
                  </div>

                  <div className="col-start-2 row-start-1 flex items-start justify-end xl:col-start-7">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-11 gap-1.5 text-destructive hover:text-destructive xl:min-h-10 xl:w-10 xl:px-0"
                      title={dictionary.purchaseRequests.removeItem}
                      onClick={() => removeItem(index, field.id)}
                    >
                      <Trash2 aria-hidden="true" className="size-4" />
                      <span className="xl:sr-only">{dictionary.purchaseRequests.removeItem}</span>
                    </Button>
                  </div>
                </div>
                <div className="grid gap-3 rounded-b-xl border-t border-border/60 bg-muted/25 p-3 sm:grid-cols-2 xl:pl-[4.1rem]">
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`${inputId}-description`}>{dictionary.purchaseRequests.description}</Label>
                    <Input id={`${inputId}-description`} {...form.register(`items.${index}.description`)} />
                  </div>

                  <div className="min-w-0 space-y-2">
                    <Label htmlFor={`${inputId}-supplier`}>{dictionary.purchaseRequests.supplierName}</Label>
                    <Input
                      id={`${inputId}-supplier`}
                      placeholder={dictionary.purchaseRequests.supplierNamePlaceholder}
                      {...form.register(`items.${index}.supplierName`)}
                    />
                  </div>
                  <div className="min-w-0 max-w-md sm:col-span-2">
                    <ItemPhotoPicker
                      id={`${inputId}-photos`}
                      label={`${dictionary.purchaseRequests.itemPhotos} · ${rowTitle}`}
                      files={photoFilesByRow[field.id] ?? []}
                      onFilesChange={(files) => setPhotoFilesByRow((current) => ({ ...current, [field.id]: files }))}
                      existingPhotos={existingPhotos}
                      onRemoveExisting={removeExistingAttachment}
                      disabled={!hydrated || busy || Boolean(deletingAttachmentId)}
                      removingId={deletingAttachmentId}
                      remainingUploadBytes={MAX_PR_UPLOAD_TOTAL_SIZE - pendingUploadBytes}
                    />
                  </div>
                </div>
              </div>
            );
          })}

          <div className="flex items-center justify-between rounded-2xl border border-primary/20 bg-primary/5 px-4 py-4">
            <div>
              <p className="text-sm text-muted-foreground">
                {hasUnpricedItems ? ux.partial : dictionary.purchaseRequests.grandTotal}
              </p>
              <p className="text-2xl font-semibold">
                {formatCurrency(grandTotal, locale)}
              </p>
            </div>
            <div className="text-right text-sm text-muted-foreground">
              <p>
                {interpolate(dictionary.purchaseRequests.requesterLine, {
                  name: session.name,
                })}
              </p>
              <p>
                {interpolate(dictionary.purchaseRequests.departmentLine, {
                  department: getDepartmentLabel(watchedDepartment, locale),
                })}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/70" onFocus={() => setActiveStep(1)}>
        <CardHeader className="space-y-2">
          <CardTitle className="flex items-center gap-2">
            <Paperclip className="size-5 text-primary" />
            {dictionary.purchaseRequests.attachmentsTitle}
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {dictionary.purchaseRequests.attachmentsDescription}
          </p>
          <p className="text-xs tabular-nums text-muted-foreground">{documentAttachmentCount}/{MAX_DOCUMENT_ATTACHMENTS}</p>
          <p className="text-xs text-muted-foreground" aria-live="polite">{dictionary.purchaseRequests.prUploadTotalHint} · {formatFileSize(pendingUploadBytes, locale)} / {formatFileSize(MAX_PR_UPLOAD_TOTAL_SIZE, locale)}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <input
            ref={attachmentInput}
            id="attachments"
            type="file"
            hidden
            multiple
            disabled={documentsFull}
            accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv"
            onChange={(event) => {
              addAttachmentFiles(event.currentTarget.files);
              event.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            className={cn(
              "w-full cursor-pointer rounded-2xl border border-dashed border-primary/30 bg-primary/5 px-4 py-5 text-center outline-none transition-colors hover:bg-primary/10 focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-50",
              isDraggingAttachments &&
                "border-primary bg-primary/15 ring-3 ring-primary/20",
            )}
            aria-label={dictionary.purchaseRequests.attachmentPasteTitle}
            aria-describedby="attachments-hint attachments-limit"
            disabled={documentsFull}
            onClick={() => attachmentInput.current?.click()}
            onPaste={handleAttachmentPaste}
            onDragEnter={(event) => {
              event.preventDefault();
              setIsDraggingAttachments(true);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
              setIsDraggingAttachments(true);
            }}
            onDragLeave={(event) => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
                setIsDraggingAttachments(false);
              }
            }}
            onDrop={handleAttachmentDrop}
          >
            <span className="block text-sm font-medium">
              {dictionary.purchaseRequests.attachmentPasteTitle}
            </span>
            <span id="attachments-hint" className="mt-1 block text-xs text-muted-foreground">
              {dictionary.purchaseRequests.attachmentPasteHint}
            </span>
            <span id="attachments-limit" className="mt-1 block text-xs text-muted-foreground">
              {dictionary.purchaseRequests.attachmentsHint}
            </span>
          </button>

          {attachmentFiles.length ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">
                {dictionary.purchaseRequests.selectedAttachments}
              </p>
              <div className="grid gap-2">
                {attachmentFiles.map((file, index) => (
                  <div
                    key={`${file.name}-${file.size}-${index}`}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-border/70 bg-muted/30 px-4 py-3"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <FileText className="size-4 shrink-0 text-primary" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{file.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {formatFileSize(file.size, locale)}
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="shrink-0 rounded-full"
                      aria-label={dictionary.purchaseRequests.removeAttachment}
                      onClick={() => removeAttachmentFile(index)}
                    >
                      <X />
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {initialData && existingDocuments.length ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">
                {dictionary.purchaseRequests.existingAttachments}
              </p>
              <div className="grid gap-2">
                {existingDocuments.map((attachment) => (
                  <div
                    key={attachment.id}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-border/70 px-4 py-3 text-sm"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">
                        {attachment.originalName}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {formatFileSize(attachment.size, locale)}
                      </span>
                    </span>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <AttachmentPreviewButton
                        requestId={initialData.id}
                        attachment={attachment}
                      />
                      <DownloadButton variant="outline" size="sm" className="rounded-xl" filename={attachment.originalName}
                          href={`/api/purchase-requests/${initialData.id}/attachments/${attachment.id}`}
                        >
                          <Download />
                          {dictionary.purchaseRequests.downloadAttachment}
                      </DownloadButton>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="rounded-full"
                        aria-label={dictionary.purchaseRequests.removeAttachment}
                        disabled={busy || Boolean(deletingAttachmentId)}
                        loading={deletingAttachmentId === attachment.id}
                        onClick={() => removeExistingAttachment(attachment.id)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {isPurchasingReturnEdit ? (
        <Card className="border-border/70" onFocus={() => setActiveStep(1)}>
          <CardHeader className="space-y-2">
            <CardTitle>
              {dictionary.purchaseRequests.requesterCommentTitle}
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {dictionary.purchaseRequests.requesterCommentDescription}
            </p>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Label htmlFor="requesterComment">
                {dictionary.purchaseRequests.requesterCommentLabel}
              </Label>
              <Textarea
                id="requesterComment"
                rows={4}
                placeholder={dictionary.purchaseRequests.requesterCommentPlaceholder}
                {...form.register("requesterComment")}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card id="pr-form-review" tabIndex={-1} onFocus={() => setActiveStep(2)} className="scroll-mt-24 border-primary/20 bg-primary/5">
        <CardHeader><CardTitle>{ux.review}</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="break-words"><strong>{session.name}</strong> · {getDepartmentLabel(watchedDepartment, locale)} · {reviewDate}</p>
          <p className="whitespace-pre-wrap break-words">{watchedReason}</p>
          <p>{watchedItems.length} {dictionary.purchaseRequests.itemList} · {documentAttachmentCount} {ux.attachments} · {photoCount} {dictionary.purchaseRequests.itemPhotos}</p>
          <p className="font-semibold">{hasUnpricedItems ? ux.partial : dictionary.purchaseRequests.grandTotal}: {formatCurrency(grandTotal, locale)}</p>
          {hasUnpricedItems ? <p>{ux.unknown}: {watchedItems.filter(item => item.unitPrice === undefined || item.unitPrice === null || item.unitPrice === "").length}</p> : null}
          <p className="text-muted-foreground">{ux.estimate}</p>
        </CardContent>
      </Card>
      <div className="sticky bottom-0 z-10 flex items-center gap-2 rounded-xl border border-border bg-background/95 p-2 shadow-sm backdrop-blur sm:justify-end sm:gap-3 sm:p-4">
        <p className="sr-only text-xs text-muted-foreground sm:not-sr-only sm:mr-auto" aria-live="polite">{unsaved ? ux.dirty : ux.hint}</p>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 flex-1 rounded-xl sm:flex-none"
          disabled={busy || Boolean(deletingAttachmentId)}
          loading={busy && pendingIntent === false}
          onClick={() => submit(false)}
        >
          {busy && pendingIntent === false ? dictionary.common.saving : dictionary.purchaseRequests.saveDraft}
        </Button>
        <Button
          type="button"
          className="min-h-11 flex-1 rounded-xl sm:flex-none"
          disabled={busy || Boolean(deletingAttachmentId)}
          loading={busy && pendingIntent === true}
          onClick={() => void reviewRequest()}
        >
          {busy && pendingIntent === true
            ? dictionary.common.sending
            : isPurchasingReturnEdit
              ? dictionary.purchaseRequests.resubmitToPurchasing
              : dictionary.purchaseRequests.saveAndSubmit}
        </Button>
      </div>
      <Dialog open={reviewOpen} onOpenChange={(open) => { if (!busy) setReviewOpen(open); }}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>{ux.reviewTitle}</DialogTitle><DialogDescription>{ux.reviewHint}</DialogDescription></DialogHeader>
          <div className="space-y-3 text-sm">
            <p>{session.name} · {getDepartmentLabel(watchedDepartment, locale)} · {reviewDate}</p>
            <p className="whitespace-pre-wrap break-words">{watchedReason}</p>
            {watchedItems.map((item, index) => <div key={index} className="rounded-xl border p-3"><p className="break-words font-medium">{item.itemName}</p><p>{String(item.quantity ?? "")} {item.unit} · {item.unitPrice === undefined || item.unitPrice === "" ? ux.unknown : formatCurrency(Number(item.unitPrice), locale)}</p></div>)}
            <p>{documentAttachmentCount} {ux.attachments} · {photoCount} {dictionary.purchaseRequests.itemPhotos}</p>
            <p className="font-semibold">{hasUnpricedItems ? ux.partial : dictionary.purchaseRequests.grandTotal}: {formatCurrency(grandTotal, locale)}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setReviewOpen(false)}>{ux.back}</Button>
            <Button type="button" data-testid="confirm-pr-submit" disabled={busy} loading={busy && pendingIntent === true} onClick={() => submit(true)}>{ux.confirm}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </fieldset>
  );
}
