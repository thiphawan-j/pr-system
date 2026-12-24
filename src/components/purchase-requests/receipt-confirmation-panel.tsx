"use client";

import { useAppRouter as useRouter } from "@/components/loading/use-app-router";
import { startTransition, useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";

import { useI18n } from "@/components/i18n/i18n-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { units } from "@/lib/constants";
import { formatNumber, toBangkokDateValue } from "@/lib/format";
import { getUnitLabel, interpolate, translateMessage } from "@/lib/i18n";
import {
  MAX_RECEIPT_QUANTITY,
  isReceiptQuantity,
  receiptQuantityFromUnits,
  receiptQuantityUnits,
  suggestMetricReceiptEquivalent,
} from "@/lib/receipt-quantity";
import type { PurchaseRequestDetail } from "@/lib/types";

type ReceiptConfirmationPanelProps = {
  requestId: string;
  expectedVersion: number;
  items: PurchaseRequestDetail["receivingItems"];
  canCloseOutstanding: boolean;
};

export function ReceiptConfirmationPanel({
  requestId,
  expectedVersion,
  items,
  canCloseOutstanding,
}: ReceiptConfirmationPanelProps) {
  const router = useRouter();
  const [receivedDate, setReceivedDate] = useState(toBangkokDateValue());
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((item) => [item.id, String(item.remainingQuantity)])),
  );
  const [receivingUnits, setReceivingUnits] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((item) => [item.id, item.unit ?? ""])),
  );
  const [equivalentQuantities, setEquivalentQuantities] = useState<Record<string, string>>({});
  const [comment, setComment] = useState("");
  const [overReceiptReason, setOverReceiptReason] = useState("");
  const [receiptNumber, setReceiptNumber] = useState("");
  const [taxInvoiceNumber, setTaxInvoiceNumber] = useState("");
  const [closeQuantities, setCloseQuantities] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map((item) => [item.id, String(item.remainingQuantity)])),
  );
  const [closeReason, setCloseReason] = useState("");
  const [isPending, setIsPending] = useState(false);
  const pendingRef = useRef(false);
  const busy = isPending || router.isPending;
  const [pendingAction, setPendingAction] = useState<"RECEIVED" | "CLOSE_REMAINDER" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closeError, setCloseError] = useState<string | null>(null);
  const { dictionary, locale } = useI18n();
  const labels = dictionary.receiptWorkflow;
  const receiptEntries = items.map((item) => {
    const receivedQuantity = Number(quantities[item.id] || 0);
    const orderedUnit = item.unit?.trim() ?? "";
    const receivedUnit = (receivingUnits[item.id] ?? "").trim();
    const needsEquivalent = Boolean(orderedUnit && receivedUnit && orderedUnit !== receivedUnit);
    const metricSuggestion = needsEquivalent ? suggestMetricReceiptEquivalent(receivedQuantity, receivedUnit, orderedUnit) : null;
    const quantity = needsEquivalent && receivedQuantity !== 0
      ? Number(equivalentQuantities[item.id] || 0)
      : receivedQuantity;
    return { item, quantity, receivedQuantity, receivedUnit, orderedUnit, needsEquivalent, metricSuggestion };
  });
  const overReceived = receiptEntries.some(({ item, quantity, receivedQuantity }) => {
    return isReceiptQuantity(receivedQuantity) && isReceiptQuantity(quantity) && quantity > 0 &&
      receiptQuantityUnits(quantity) + receiptQuantityUnits(item.receivedQuantity) > receiptQuantityUnits(item.quantity);
  });
  const outstandingItems = items.filter((item) => item.remainingQuantity > 0);

  function updateEquivalentQuantity(itemId: string, quantity: number, receivedUnit: string, orderedUnit: string) {
    const suggested = suggestMetricReceiptEquivalent(quantity, receivedUnit, orderedUnit);
    setEquivalentQuantities((current) => ({
      ...current,
      [itemId]: suggested !== null && suggested > 0 ? String(suggested) : "",
    }));
  }

  function submitReceipt(action: "RECEIVED" | "CLOSE_REMAINDER") {
    if (pendingRef.current || busy) return;
    const isClosure = action === "CLOSE_REMAINDER";
    const setCurrentError = isClosure ? setCloseError : setError;
    const nextItems = isClosure ? items.map((item) => ({
      item,
      quantity: Number(closeQuantities[item.id] || 0),
    })) : receiptEntries;

    if (nextItems.some((entry) => entry.quantity > MAX_RECEIPT_QUANTITY) ||
      (!isClosure && receiptEntries.some((entry) => entry.receivedQuantity > MAX_RECEIPT_QUANTITY))) {
      setCurrentError(labels.quantityLimit);
      return;
    }
    if (nextItems.some((entry) => !isReceiptQuantity(entry.quantity)) ||
      (!isClosure && receiptEntries.some((entry) => !isReceiptQuantity(entry.receivedQuantity)))) {
      setCurrentError(labels.invalidQuantity);
      return;
    }
    if (!isClosure) {
      const receivedEntries = receiptEntries.filter((entry) => entry.receivedQuantity > 0);
      if (receivedEntries.some((entry) => entry.orderedUnit && !entry.receivedUnit)) {
        setCurrentError(labels.receivingUnitRequired);
        return;
      }
      if (receivedEntries.some((entry) => entry.receivedUnit !== entry.orderedUnit && entry.receivedUnit.length > 50)) {
        setCurrentError(labels.receivingUnitLimit);
        return;
      }
      if (receivedEntries.some((entry) => entry.needsEquivalent && entry.quantity <= 0)) {
        setCurrentError(labels.equivalentQuantityRequired);
        return;
      }
    }
    if (!isClosure && nextItems.some(({ item, quantity }) =>
      receiptQuantityUnits(quantity) + receiptQuantityUnits(item.receivedQuantity) > receiptQuantityUnits(MAX_RECEIPT_QUANTITY))) {
      setCurrentError(labels.quantityLimit);
      return;
    }
    if (!nextItems.some((item) => item.quantity > 0)) {
      setCurrentError(isClosure ? labels.closeQuantityRequired : labels.quantityRequired);
      return;
    }
    if (isClosure) {
      if (nextItems.some(({ item, quantity }) => receiptQuantityUnits(quantity) > receiptQuantityUnits(item.remainingQuantity))) {
        setCurrentError(labels.closeQuantityExceeded);
        return;
      }
      if (closeReason.trim().length < 5) {
        setCurrentError(labels.closeReasonRequired);
        return;
      }
    } else {
      if (!receivedDate) {
        setCurrentError(translateMessage("กรุณาระบุวันที่รับของ", locale) ?? dictionary.approval.updateError);
        return;
      }
      if (nextItems.some(({ item, quantity }) => item.closedQuantity > 0 &&
        receiptQuantityUnits(quantity) > receiptQuantityUnits(item.remainingQuantity))) {
        setCurrentError(labels.closedQuantityLocked);
        return;
      }
      if (overReceived && overReceiptReason.trim().length < 5) {
        setCurrentError(labels.overReceiptReasonRequired);
        return;
      }
    }

    setPendingAction(action);
    setCurrentError(null);
    pendingRef.current = true;
    setIsPending(true);
    startTransition(async () => {
      let saved = false;
      try {
        const payloadItems = isClosure
          ? nextItems.filter((entry) => entry.quantity > 0).map(({ item, quantity }) => ({ itemId: item.id, quantity }))
          : receiptEntries.filter((entry) => entry.receivedQuantity > 0).map(({ item, quantity, receivedQuantity, receivedUnit }) => ({
              itemId: item.id,
              quantity,
              receivedQuantity,
              // Older order unit labels may exceed the current limit. Let the server use
              // the original unit for an unchanged legacy label.
              receivedUnit: receivedUnit && receivedUnit.length <= 50 ? receivedUnit : undefined,
            }));
        const response = await fetch(`/api/purchase-requests/${requestId}/receipts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            expectedVersion,
            items: payloadItems,
            receivedDate: isClosure ? undefined : receivedDate,
            comment: isClosure ? closeReason : comment,
            overReceiptReason: !isClosure && overReceived ? overReceiptReason : undefined,
            receiptNumber: isClosure ? undefined : receiptNumber,
            taxInvoiceNumber: isClosure ? undefined : taxInvoiceNumber,
          }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          setCurrentError(translateMessage(payload?.error, locale) ?? dictionary.approval.updateError);
          if (response.status === 409) router.refresh();
          return;
        }
        saved = true;
        toast.success(isClosure ? labels.closeSaved : labels.receiptSaved);
        router.refresh();
      } catch {
        setCurrentError(dictionary.approval.updateError);
      } finally {
        pendingRef.current = false;
        setIsPending(false);
        if (!saved) setPendingAction(null);
      }
    });
  }

  return (
    <>
      <Card className="min-w-0 border-border/70">
        <CardHeader className="border-b">
          <CardTitle>{dictionary.approval.receivedTitle}</CardTitle>
          <CardDescription>{labels.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2 sm:max-w-xs">
            <Label htmlFor="received-date">{dictionary.common.receivedDate}</Label>
            <Input id="received-date" type="date" required disabled={busy} value={receivedDate} onChange={(event) => setReceivedDate(event.target.value)} />
          </div>
          <datalist id="receipt-unit-options">
            {units.map((unit) => <option key={unit} value={unit}>{getUnitLabel(unit, locale)}</option>)}
          </datalist>
          <div className="space-y-3">
            {receiptEntries.map(({ item, receivedQuantity, receivedUnit, orderedUnit, needsEquivalent, metricSuggestion }) => (
              <div key={item.id} className="grid min-w-0 gap-4 rounded-xl border border-border/70 bg-muted/20 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,24rem)] sm:items-start">
                <div className="min-w-0 space-y-1.5">
                  <p className="font-medium [overflow-wrap:anywhere]">{item.itemName}</p>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {labels.ordered} {formatNumber(item.quantity, locale)} · {labels.received} {formatNumber(item.receivedQuantity, locale)} · {labels.remaining} {formatNumber(item.remainingQuantity, locale)}
                    {item.unit ? ` ${getUnitLabel(item.unit, locale)}` : ""}
                  </p>
                </div>
                <div className="grid min-w-0 grid-cols-2 items-end gap-3">
                  <div className="min-w-0 space-y-2">
                    <Label className="block leading-5 [overflow-wrap:anywhere]" htmlFor={`receipt-quantity-${item.id}`}>{labels.receiveNow}</Label>
                    <Input
                      id={`receipt-quantity-${item.id}`}
                      aria-label={`${labels.receiveNow} · ${item.itemName}`}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      max={needsEquivalent ? MAX_RECEIPT_QUANTITY : receiptQuantityFromUnits(receiptQuantityUnits(MAX_RECEIPT_QUANTITY) - receiptQuantityUnits(item.receivedQuantity))}
                      step="0.001"
                      disabled={busy}
                      value={quantities[item.id] ?? "0"}
                      onChange={(event) => {
                        const value = event.target.value;
                        setQuantities((current) => ({ ...current, [item.id]: value }));
                        updateEquivalentQuantity(item.id, Number(value), receivedUnit, orderedUnit);
                      }}
                    />
                  </div>
                  <div className="min-w-0 space-y-2">
                    <Label className="block leading-5 [overflow-wrap:anywhere]" htmlFor={`receipt-unit-${item.id}`}>{labels.receivingUnit}</Label>
                    <Input
                      id={`receipt-unit-${item.id}`}
                      aria-label={`${labels.receivingUnit} · ${item.itemName}`}
                      list="receipt-unit-options"
                      maxLength={50}
                      required={Boolean(orderedUnit) && receivedQuantity > 0}
                      disabled={busy}
                      value={receivingUnits[item.id] ?? ""}
                      onChange={(event) => {
                        const value = event.target.value;
                        setReceivingUnits((current) => ({ ...current, [item.id]: value }));
                        if (value.trim() !== receivedUnit) {
                          updateEquivalentQuantity(item.id, receivedQuantity, value.trim(), orderedUnit);
                        }
                      }}
                    />
                  </div>
                  {needsEquivalent && receivedQuantity > 0 ? (
                    <div className="col-span-2 min-w-0 space-y-2">
                      <Label className="block leading-5 [overflow-wrap:anywhere]" htmlFor={`receipt-equivalent-quantity-${item.id}`}>
                        {labels.equivalentQuantity} ({getUnitLabel(orderedUnit, locale)})
                      </Label>
                      <Input
                        id={`receipt-equivalent-quantity-${item.id}`}
                        aria-label={`${labels.equivalentQuantity} · ${item.itemName} · ${getUnitLabel(orderedUnit, locale)}`}
                        aria-describedby={`receipt-equivalent-hint-${item.id}`}
                        type="number"
                        inputMode="decimal"
                        min="0.001"
                        max={receiptQuantityFromUnits(receiptQuantityUnits(MAX_RECEIPT_QUANTITY) - receiptQuantityUnits(item.receivedQuantity))}
                        step="0.001"
                        required
                        disabled={busy}
                        value={equivalentQuantities[item.id] ?? ""}
                        onChange={(event) => setEquivalentQuantities((current) => ({ ...current, [item.id]: event.target.value }))}
                      />
                      <p id={`receipt-equivalent-hint-${item.id}`} className="text-xs text-muted-foreground">
                        {metricSuggestion !== null
                          ? labels.metricEquivalentHint
                          : interpolate(labels.equivalentQuantityHint, { unit: getUnitLabel(orderedUnit, locale) })}
                      </p>
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          {overReceived ? (
            <div className="space-y-3">
              <Alert className="border-amber-500/30 bg-amber-500/10">
                <CircleAlert className="size-4 text-amber-700" />
                <AlertDescription>{labels.overReceiptWarning}</AlertDescription>
              </Alert>
              <div className="space-y-2">
                <Label htmlFor="over-receipt-reason">{labels.overReceiptReason}</Label>
                <Textarea id="over-receipt-reason" required aria-required="true" maxLength={2000} disabled={busy} value={overReceiptReason} onChange={(event) => setOverReceiptReason(event.target.value)} placeholder={labels.overReceiptReasonPlaceholder} />
              </div>
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="receipt-comment">{dictionary.common.comment}</Label>
            <Textarea id="receipt-comment" rows={3} maxLength={2000} disabled={busy} value={comment} onChange={(event) => setComment(event.target.value)} placeholder={dictionary.approval.receivedCommentPlaceholder} />
          </div>
          <fieldset className="min-w-0 rounded-xl border border-border/70 p-4">
            <legend className="px-1 text-xs text-muted-foreground">{labels.optionalRoundReferences}</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-2">
                <Label htmlFor="round-receipt-number">{dictionary.common.receiptNumber}</Label>
                <Input id="round-receipt-number" maxLength={200} disabled={busy} value={receiptNumber} onChange={(event) => setReceiptNumber(event.target.value)} placeholder={dictionary.approval.receiptNumberPlaceholder} />
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="round-tax-invoice-number">{dictionary.common.taxInvoiceNumber}</Label>
                <Input id="round-tax-invoice-number" maxLength={200} disabled={busy} value={taxInvoiceNumber} onChange={(event) => setTaxInvoiceNumber(event.target.value)} placeholder={dictionary.approval.taxInvoiceNumberPlaceholder} />
              </div>
            </div>
          </fieldset>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <div className="flex justify-end border-t border-border/70 pt-4">
            <Button type="button" className="w-full rounded-xl sm:w-auto sm:min-w-44" loading={busy && pendingAction === "RECEIVED"} disabled={busy} onClick={() => submitReceipt("RECEIVED")}>
              {busy && pendingAction === "RECEIVED" ? dictionary.common.saving : dictionary.approval.confirmReceived}
            </Button>
          </div>
        </CardContent>
      </Card>
      {canCloseOutstanding && outstandingItems.length > 0 ? (
        <Card className="min-w-0 border-amber-500/30">
          <CardHeader className="border-b">
            <CardTitle>{labels.closeTitle}</CardTitle>
            <CardDescription>{labels.closeDescription}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {outstandingItems.map((item) => (
              <div key={item.id} className="grid min-w-0 gap-3 rounded-xl border border-border/70 bg-muted/20 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(9rem,12rem)] sm:items-center">
                <div className="min-w-0 space-y-1.5">
                  <Label className="block leading-5 [overflow-wrap:anywhere]" htmlFor={`close-quantity-${item.id}`}>{labels.closeQuantity} · {item.itemName}</Label>
                  <p className="text-xs text-muted-foreground">{labels.remaining}: {formatNumber(item.remainingQuantity, locale)}{item.unit ? ` ${getUnitLabel(item.unit, locale)}` : ""}</p>
                </div>
                <Input id={`close-quantity-${item.id}`} type="number" inputMode="decimal" min="0" max={item.remainingQuantity} step="0.001" disabled={busy} value={closeQuantities[item.id] ?? "0"} onChange={(event) => setCloseQuantities((current) => ({ ...current, [item.id]: event.target.value }))} />
              </div>
            ))}
            <div className="space-y-2">
              <Label htmlFor="close-remainder-reason">{labels.closeReason}</Label>
              <Textarea id="close-remainder-reason" required aria-required="true" rows={3} maxLength={2000} disabled={busy} value={closeReason} onChange={(event) => setCloseReason(event.target.value)} placeholder={labels.closeReasonPlaceholder} />
            </div>
            {closeError ? <p role="alert" className="text-sm text-destructive">{closeError}</p> : null}
            <div className="flex justify-end border-t border-border/70 pt-4">
              <Button type="button" variant="outline" className="w-full rounded-xl sm:w-auto sm:min-w-44" loading={busy && pendingAction === "CLOSE_REMAINDER"} disabled={busy} onClick={() => submitReceipt("CLOSE_REMAINDER")}>
                {busy && pendingAction === "CLOSE_REMAINDER" ? dictionary.common.saving : labels.closeOutstanding}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
