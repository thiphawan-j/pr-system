"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { useI18n } from "@/components/i18n/i18n-provider";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { appTimeZone, formatDate, formatMonth, formatNumber, toUtcStartOfDayFromDateValue } from "@/lib/format";
import { getIntlLocale } from "@/lib/i18n";
import type { DashboardSummary } from "@/lib/types";

type MonthlySpendChartProps = {
  data: DashboardSummary["requestVolumeChart"];
};

type ChartGranularity = keyof DashboardSummary["requestVolumeChart"];

export function MonthlySpendChart({ data }: MonthlySpendChartProps) {
  const { dictionary, locale } = useI18n();
  const [granularity, setGranularity] = useState<ChartGranularity>("month");
  const chartConfig = {
    count: {
      label: dictionary.dashboard.chartCountLabel,
      color: "var(--chart-1)",
    },
  };
  const shortDateFormatter = new Intl.DateTimeFormat(getIntlLocale(locale), {
    timeZone: appTimeZone,
    day: "2-digit",
    month: "short",
  });
  const shortMonthFormatter = new Intl.DateTimeFormat(getIntlLocale(locale), {
    timeZone: appTimeZone,
    month: "short",
  });

  const chartData =
    granularity === "day"
      ? data.day.map((item) => ({
          label: shortDateFormatter.format(toUtcStartOfDayFromDateValue(item.startDate)),
          tooltipLabel: formatDate(item.startDate, locale),
          count: item.count,
        }))
      : granularity === "week"
        ? data.week.map((item) => ({
            label: shortDateFormatter.format(toUtcStartOfDayFromDateValue(item.startDate)),
            tooltipLabel: `${formatDate(item.startDate, locale)} - ${formatDate(item.endDate, locale)}`,
            count: item.count,
          }))
        : data.month.map((item) => ({
            label: shortMonthFormatter.format(toUtcStartOfDayFromDateValue(item.startDate)),
            tooltipLabel: formatMonth(item.startDate, locale),
            count: item.count,
          }));

  return (
    <Card className="min-w-0 border-border/70">
      <Tabs
        value={granularity}
        onValueChange={(value) => setGranularity(value as ChartGranularity)}
        className="min-w-0 gap-4"
      >
        <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>{dictionary.dashboard.chartTitle}</CardTitle>
          <TabsList aria-label={dictionary.dashboard.chartTitle} className="w-full group-data-horizontal/tabs:h-auto sm:w-auto">
            <TabsTrigger className="min-h-11 text-foreground sm:min-h-8" value="day">{dictionary.dashboard.chartDay}</TabsTrigger>
            <TabsTrigger className="min-h-11 text-foreground sm:min-h-8" value="week">{dictionary.dashboard.chartWeek}</TabsTrigger>
            <TabsTrigger className="min-h-11 text-foreground sm:min-h-8" value="month">{dictionary.dashboard.chartMonth}</TabsTrigger>
          </TabsList>
        </CardHeader>
        <CardContent>
          {(["day", "week", "month"] as const).map((value) => (
            <TabsContent key={value} value={value}>
              {value === granularity && (
                <ChartContainer config={chartConfig} className="h-[280px] w-full">
                  <BarChart data={chartData}>
                    <CartesianGrid vertical={false} strokeDasharray="3 3" />
                    <XAxis
                      dataKey="label"
                      tickLine={false}
                      axisLine={false}
                      tickMargin={10}
                      tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                    />
                    <YAxis
                      allowDecimals={false}
                      tickLine={false}
                      axisLine={false}
                      tickMargin={6}
                      tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                      width="auto"
                      tickFormatter={(value) => formatNumber(Number(value), locale)}
                    />
                    <ChartTooltip
                      cursor={false}
                      content={
                        <ChartTooltipContent
                          labelFormatter={(_, payload) =>
                            payload[0]?.payload?.tooltipLabel ?? ""
                          }
                          formatter={(value) => (
                            <span className="font-mono">
                              {formatNumber(Number(value), locale)}
                            </span>
                          )}
                        />
                      }
                    />
                    <Bar dataKey="count" radius={[12, 12, 0, 0]} fill="var(--color-count)" />
                  </BarChart>
                </ChartContainer>
              )}
            </TabsContent>
          ))}
        </CardContent>
      </Tabs>
    </Card>
  );
}
