import { PersonalWorkQueue } from "@/components/dashboard/personal-work-queue";
import Link from "@/components/loading/navigation-link";
import { Clock3, ReceiptText } from "lucide-react";

import { MonthlySpendChart } from "@/components/dashboard/monthly-spend-chart";
import { SummaryCard } from "@/components/dashboard/summary-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatNumber } from "@/lib/format";
import { interpolate } from "@/lib/i18n";
import { requireSession } from "@/server/auth/session";
import { getCurrentDictionary, getCurrentLocale } from "@/server/i18n";
import {
  getDashboardSummary,
  getPersonalWorkQueue,
  listPurchaseRequests,
} from "@/server/purchase-requests/purchase-request.service";

const pendingPreviewLimit = 5;

export async function generateMetadata() {
  const dictionary = await getCurrentDictionary();
  return { title: dictionary.dashboard.eyebrow };
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const queueParams = await searchParams;
  const session = await requireSession();
  const [summary, pendingRequests, locale, dictionary, workQueue] = await Promise.all([
    getDashboardSummary(session),
    listPurchaseRequests(
      session,
      {
        status: "PENDING_APPROVAL",
        sort: "pr_desc",
      },
      pendingPreviewLimit,
    ),
    getCurrentLocale(),
    getCurrentDictionary(),
    getPersonalWorkQueue(session, queueParams),
  ]);
  const pendingHref = "/purchase-requests?preset=pending";
  const approvedHref = "/purchase-requests?preset=approved";
  const rejectedHref = "/purchase-requests?preset=rejected";
  const needsRevisionHref = "/purchase-requests?preset=needs_revision";
  const awaitingReceiptHref = "/purchase-requests?preset=awaiting_receipt";

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-4 rounded-[2rem] border border-border/70 bg-card/80 p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-2">
            <p className="text-sm font-medium text-primary">
              {dictionary.dashboard.eyebrow}
            </p>
            <h1 className="text-3xl font-semibold tracking-tight">
              {interpolate(dictionary.dashboard.greeting, { name: session.name })}
            </h1>
            <p className="max-w-2xl text-muted-foreground">
              {interpolate(dictionary.dashboard.description, {
                role: dictionary.roles[session.role],
              })}
            </p>
          </div>
          <Button asChild className="rounded-xl">
            {/* Full document entry enables native unsaved-change protection on Back/Forward. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/purchase-requests/new">
              <ReceiptText />
              {dictionary.dashboard.createButton}
            </a>
          </Button>
        </div>
      </section>

      <PersonalWorkQueue groups={workQueue} locale={locale} />

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <SummaryCard
          title={dictionary.dashboard.pendingTitle}
          value={formatNumber(summary.pendingCount, locale)}
          subtitle={dictionary.dashboard.pendingSubtitle}
          accentClassName="from-amber-500/25 via-amber-300/10 to-transparent"
          href={pendingHref}
        />
        <SummaryCard
          title={dictionary.dashboard.approvedTitle}
          value={formatNumber(summary.approvedCount, locale)}
          subtitle={dictionary.dashboard.approvedSubtitle}
          accentClassName="from-emerald-500/25 via-emerald-300/10 to-transparent"
          href={approvedHref}
        />
        <SummaryCard
          title={dictionary.dashboard.rejectedTitle}
          value={formatNumber(summary.rejectedCount, locale)}
          subtitle={dictionary.dashboard.rejectedSubtitle}
          accentClassName="from-rose-500/25 via-rose-300/10 to-transparent"
          href={rejectedHref}
        />
        <SummaryCard
          title={dictionary.dashboard.needsRevisionTitle}
          value={formatNumber(summary.needsRevisionCount, locale)}
          subtitle={dictionary.dashboard.needsRevisionSubtitle}
          accentClassName="from-orange-500/25 via-orange-300/10 to-transparent"
          href={needsRevisionHref}
        />
        <SummaryCard
          title={dictionary.dashboard.awaitingReceiptTitle}
          value={formatNumber(summary.awaitingReceiptCount, locale)}
          subtitle={dictionary.dashboard.awaitingReceiptSubtitle}
          accentClassName="from-cyan-500/25 via-cyan-300/10 to-transparent"
          href={awaitingReceiptHref}
        />
      </section>

      <section className="grid gap-6 xl:grid-cols-[1.35fr_0.65fr]">
        <MonthlySpendChart data={summary.requestVolumeChart} />

        <Card className="border-border/70">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>{dictionary.dashboard.urgentTitle}</CardTitle>
            <Button asChild variant="ghost" size="sm">
              <Link href={pendingHref}>{dictionary.dashboard.viewAll}</Link>
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {pendingRequests.length ? (
              pendingRequests.map((request) => (
                <Link
                  key={request.id}
                  href={`/purchase-requests/${request.id}`}
                  className="block rounded-2xl border border-border/70 p-4 transition-colors hover:bg-muted/40"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-medium">{request.prNumber}</p>
                      <p className="text-sm text-muted-foreground">
                        {request.requesterName}
                      </p>
                    </div>
                    <Clock3 className="size-4 text-amber-400" />
                  </div>
                  <p className="mt-3 line-clamp-2 text-sm text-muted-foreground">
                    {request.reason}
                  </p>
                </Link>
              ))
            ) : (
              <div className="rounded-2xl border border-dashed border-border/70 p-6 text-sm text-muted-foreground">
                {dictionary.dashboard.emptyPending}
              </div>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
