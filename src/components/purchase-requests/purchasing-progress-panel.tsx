"use client";

import Link from "@/components/loading/navigation-link";
import { useAppRouter as useRouter } from "@/components/loading/use-app-router";
import { startTransition, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { useI18n } from "@/components/i18n/i18n-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { translateMessage } from "@/lib/i18n";
import type { PurchaseRequestStatus } from "@/lib/types";

type PurchasingProgressPanelProps = {
  requestId: string;
  status: PurchaseRequestStatus;
  allowExternalOrder?: boolean;
  /** undefined keeps legacy; null means the PO destination is not configured. */
  poWorkspaceHref?: string | null;
};

type PurchasingAction = "ORDERED" | "REQUEST_REVISION" | "REQUEST_CLARIFICATION";

export function PurchasingProgressPanel({
  requestId,
  status,
  allowExternalOrder = true,
  poWorkspaceHref,
}: PurchasingProgressPanelProps) {
  const router = useRouter();
  const [comment, setComment] = useState("");
  const [commentRequired, setCommentRequired] = useState(false);
  const [pendingAction, setPendingAction] = useState<PurchasingAction | null>(null);
  const [isPending, setIsPending] = useState(false);
  const pendingRef = useRef(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const actionBarRef = useRef<HTMLDivElement>(null);
  const busy = isPending || router.isPending;
  const commentInvalid = commentRequired && !comment.trim();
  const { dictionary, locale } = useI18n();

  useEffect(() => {
    setComment("");
    setCommentRequired(false);
  }, [status]);

  function keepCommentVisible() {
    const input = commentRef.current;
    const actionBar = actionBarRef.current;
    if (!input || !actionBar || window.getComputedStyle(actionBar).position !== "fixed") return;

    const inputBounds = input.getBoundingClientRect();
    const errorBottom = document.getElementById("purchasing-comment-error")?.getBoundingClientRect().bottom ?? inputBounds.bottom;
    if (inputBounds.top < 96 || errorBottom > actionBar.getBoundingClientRect().top - 12) {
      input.scrollIntoView({ block: "center", inline: "nearest" });
    }
  }

  function handleSubmit(action: PurchasingAction) {
    if (pendingRef.current || busy) return;
    if (action !== "ORDERED" && !comment.trim()) {
      setCommentRequired(true);
      commentRef.current?.focus();
      requestAnimationFrame(keepCommentVisible);
      return;
    }

    setCommentRequired(false);
    setPendingAction(action);
    pendingRef.current = true;
    setIsPending(true);
    startTransition(async () => {
      let saved = false;
      try {
        const response = await fetch(`/api/purchase-requests/${requestId}/status`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action,
            comment,
          }),
        });
        const payload = await response.json().catch(() => null);

        if (!response.ok) {
          toast.error(
            translateMessage(payload?.error, locale) ?? dictionary.approval.updateError,
          );
          return;
        }

        saved = true;
        toast.success(dictionary.approval.updateSuccess);
        setComment("");
        router.refresh();
      } catch {
        toast.error(dictionary.approval.updateError);
      } finally {
        pendingRef.current = false;
        setIsPending(false);
        if (!saved) setPendingAction(null);
      }
    });
  }

  return (
    <Card className="gap-3 border-border/70 py-3 lg:gap-4 lg:py-4">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>{dictionary.approval.purchasingTitle}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="purchasing-comment">{dictionary.common.comment}</Label>
          <Textarea
            id="purchasing-comment"
            ref={commentRef}
            className="max-lg:max-h-40 max-lg:scroll-mt-24 max-lg:scroll-mb-36"
            rows={3}
            disabled={busy}
            value={comment}
            aria-invalid={commentInvalid}
            aria-describedby={commentInvalid ? "purchasing-comment-error" : undefined}
            onFocus={keepCommentVisible}
            onChange={(event) => setComment(event.target.value)}
            placeholder={dictionary.approval.purchasingCommentPlaceholder}
          />
          {commentInvalid ? (
            <p id="purchasing-comment-error" role="alert" className="text-xs text-destructive">
              {dictionary.approval.purchasingCommentRequired}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {dictionary.approval.purchasingReturnExamples.map((example) => (
              <Button
                key={example}
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                disabled={busy}
                onClick={() =>
                  setComment((currentComment) =>
                    currentComment ? `${currentComment}\n${example}` : example,
                  )
                }
              >
                {example}
              </Button>
            ))}
          </div>
        </div>
        {poWorkspaceHref === null ? (
          <p className="text-sm text-muted-foreground">
            {locale === "th" ? "ออกใบสั่งซื้อในระบบ PO กรุณาติดต่อผู้ดูแลหากยังไม่มีลิงก์เข้าระบบ" : "Create purchase orders in PO. Contact an administrator if you do not have the PO link."}
          </p>
        ) : null}
        {poWorkspaceHref === undefined && allowExternalOrder ? (
          <p className="text-xs text-muted-foreground">{dictionary.purchaseOrders.externalPoHint}</p>
        ) : null}
        <div ref={actionBarRef} data-testid="purchasing-action-bar" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-2 gap-2 border-t border-border bg-card p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-lg lg:static lg:grid-cols-1 lg:border-0 lg:p-0 lg:shadow-none">
          {poWorkspaceHref ? (
            <Button asChild className="col-span-2 h-auto min-h-11 rounded-xl px-2 py-2 whitespace-normal lg:col-span-1">
              <a id="convert-pr-to-po" href={poWorkspaceHref}>
                {locale === "th" ? "เปิดใบนี้ในระบบ PO" : "Open this request in PO"}
              </a>
            </Button>
          ) : poWorkspaceHref === undefined ? (
          <Button asChild className={`h-auto min-h-11 rounded-xl px-2 py-2 whitespace-normal ${allowExternalOrder ? "" : "col-span-2 lg:col-span-1"}`}>
            <Link
              id="convert-pr-to-po"
              href={`/purchase-requests/${requestId}/purchase-orders/new`}
              aria-disabled={busy}
              tabIndex={busy ? -1 : undefined}
              onClick={(event) => { if (busy) event.preventDefault(); }}
            >
              {dictionary.purchaseOrders.convert}
            </Link>
          </Button>
          ) : null}
          {poWorkspaceHref === undefined && allowExternalOrder ? (
          <Button
            type="button"
            variant="outline"
            className="h-auto min-h-11 rounded-xl px-2 py-2 whitespace-normal"
            disabled={busy}
            loading={busy && pendingAction === "ORDERED"}
            onClick={() => handleSubmit("ORDERED")}
          >
            {busy && pendingAction === "ORDERED"
              ? dictionary.common.saving
              : dictionary.approval.approvePo}
          </Button>
          ) : null}
            <Button
              type="button"
              variant="secondary"
              className="h-auto min-h-11 rounded-xl px-2 py-2 whitespace-normal"
              disabled={busy}
              loading={busy && pendingAction === "REQUEST_CLARIFICATION"}
            onClick={() => handleSubmit("REQUEST_CLARIFICATION")}
            >
              {busy && pendingAction === "REQUEST_CLARIFICATION"
                ? dictionary.common.saving
                : dictionary.approval.requestClarification}
            </Button>
            <Button
              type="button"
              variant="secondary"
              className="h-auto min-h-11 rounded-xl px-2 py-2 whitespace-normal"
              disabled={busy}
              loading={busy && pendingAction === "REQUEST_REVISION"}
            onClick={() => handleSubmit("REQUEST_REVISION")}
            >
              {busy && pendingAction === "REQUEST_REVISION"
                ? dictionary.common.saving
                : dictionary.approval.requestRevision}
            </Button>
        </div>
      </CardContent>
    </Card>
  );
}
