"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useAppRouter as useRouter } from "@/components/loading/use-app-router";
import { startTransition, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";

import { useI18n } from "@/components/i18n/i18n-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatCurrency } from "@/lib/format";
import { translateMessage } from "@/lib/i18n";
import { approvalDecisionSchema } from "@/server/purchase-requests/purchase-request.schemas";

type ApprovalActionPanelProps = {
  requestId: string;
  prNumber: string;
  requesterName: string;
  totalAmount: number;
};

type ApprovalFormValues = z.input<typeof approvalDecisionSchema>;
type ApprovalFormPayload = z.output<typeof approvalDecisionSchema>;
type ApprovalAction = ApprovalFormValues["action"];

const approvalRequestTimeoutMs = 20_000;

export function ApprovalActionPanel({
  requestId,
  prNumber,
  requesterName,
  totalAmount,
}: ApprovalActionPanelProps) {
  const router = useRouter();
  const [confirmation, setConfirmation] = useState<ApprovalFormPayload | null>(null);
  const [isPending, setIsPending] = useState(false);
  const pendingRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const busy = isPending || router.isPending;
  const { dictionary, locale } = useI18n();
  const form = useForm<ApprovalFormValues, undefined, ApprovalFormPayload>({
    resolver: zodResolver(approvalDecisionSchema),
    defaultValues: {
      action: "APPROVED",
      comment: "",
    },
  });

  const actions = [
    { value: "APPROVED", label: dictionary.approval.approve, confirmLabel: dictionary.approval.confirmApprove, variant: "default" },
    { value: "RETURNED", label: dictionary.approval.return, confirmLabel: dictionary.approval.confirmReturn, variant: "secondary" },
    { value: "REJECTED", label: dictionary.approval.reject, confirmLabel: dictionary.approval.confirmReject, variant: "destructive" },
  ] as const;
  const selectedAction = actions.find((action) => action.value === confirmation?.action);

  function review(action: ApprovalAction, trigger: HTMLButtonElement) {
    if (pendingRef.current || busy) return;
    pendingRef.current = true;
    form.setValue("action", action);
    triggerRef.current = trigger;
    void form.handleSubmit(setConfirmation)().catch(() => {
      toast.error(dictionary.approval.saveError);
    }).finally(() => {
      pendingRef.current = false;
    });
  }

  function confirm() {
    if (!confirmation || pendingRef.current || busy) return;
    const values = confirmation;
    pendingRef.current = true;
    setIsPending(true);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(
      () => controller.abort(),
      approvalRequestTimeoutMs,
    );
    startTransition(async () => {
      try {
        const response = await fetch(
          `/api/purchase-requests/${requestId}/approval`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify(values),
            signal: controller.signal,
          },
        );
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          toast.error(
            translateMessage(payload?.error, locale) ?? dictionary.approval.saveError,
          );
          return;
        }
        setConfirmation(null);
        toast.success(dictionary.approval.saveSuccess);
        router.refresh();
      } catch {
        toast.error(dictionary.approval.saveError);
      } finally {
        window.clearTimeout(timeoutId);
        pendingRef.current = false;
        setIsPending(false);
      }
    });
  }

  return (
    <Card className="border-border/70">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>{dictionary.approval.title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="approval-comment">
            {dictionary.approval.decisionComment}
          </Label>
          <Textarea
            id="approval-comment"
            rows={4}
            disabled={busy}
            placeholder={dictionary.approval.decisionPlaceholder}
            aria-invalid={Boolean(form.formState.errors.comment)}
            aria-describedby={form.formState.errors.comment ? "approval-comment-error" : undefined}
            {...form.register("comment")}
          />
          {form.formState.errors.comment ? (
            <p id="approval-comment-error" className="text-xs text-destructive" role="alert">
              {translateMessage(form.formState.errors.comment.message, locale)}
            </p>
          ) : null}
        </div>

        <div className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-[1fr_1.3fr_1fr] gap-2 border-t border-border bg-card p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-lg lg:static lg:grid-cols-1 lg:border-0 lg:p-0 lg:shadow-none">
          {actions.map((action) => (
            <Button
              key={action.value}
              type="button"
              variant={action.variant}
              className="h-auto min-h-11 rounded-xl px-2 py-2 whitespace-normal"
              disabled={busy}
              aria-haspopup="dialog"
              onClick={(event) => review(action.value, event.currentTarget)}
            >
              {action.label}
            </Button>
          ))}
        </div>
        <Dialog
          open={confirmation !== null}
          onOpenChange={(open) => { if (!open && !busy) setConfirmation(null); }}
        >
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
            showCloseButton={false}
            onOpenAutoFocus={(event) => { event.preventDefault(); cancelRef.current?.focus(); }}
            onCloseAutoFocus={(event) => { event.preventDefault(); triggerRef.current?.focus(); }}
          >
            <DialogHeader>
              <DialogTitle>{dictionary.approval.confirmDecision}</DialogTitle>
              <DialogDescription>{selectedAction?.label}</DialogDescription>
            </DialogHeader>
            <dl className="space-y-3 rounded-xl bg-muted/50 p-4 break-words">
              <div>
                <dt className="text-xs text-muted-foreground">{dictionary.purchaseRequests.prNumber}</dt>
                <dd className="font-medium">{prNumber}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{dictionary.common.requester}</dt>
                <dd className="font-medium">{requesterName}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">{dictionary.common.totalAmount}</dt>
                <dd className="text-xl font-semibold tabular-nums">{formatCurrency(totalAmount, locale)}</dd>
              </div>
              {confirmation?.comment ? (
                <div>
                  <dt className="text-xs text-muted-foreground">{dictionary.approval.decisionComment}</dt>
                  <dd className="whitespace-pre-wrap">{confirmation.comment}</dd>
                </div>
              ) : null}
            </dl>
            <DialogFooter>
              <Button ref={cancelRef} type="button" variant="outline" disabled={busy} onClick={() => setConfirmation(null)}>
                {dictionary.common.cancel}
              </Button>
              <Button
                type="button"
                variant={selectedAction?.variant}
                disabled={busy}
                loading={isPending}
                data-testid="confirm-approval-decision"
                onClick={confirm}
              >
                {isPending ? dictionary.common.saving : selectedAction?.confirmLabel}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
