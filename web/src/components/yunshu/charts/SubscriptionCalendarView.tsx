import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Subscription } from "@/lib/derive/subscriptions";
import { buildSubscriptionMonthGrid, type SubscriptionCalendarCell } from "@/lib/subscription-calendar";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { ChartEmptyState, ChartHoverTooltip, useChartDrilldown, type ChartDrilldownPayload } from "./shared";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function parseAnchorYm(asOf: string): { year: number; month: number } {
  const m = asOf.match(/^(\d{4})-(\d{2})/);
  if (m) {
    return { year: Number(m[1]), month: Number(m[2]) };
  }
  return { year: 2026, month: 11 };
}

function shiftYm(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

export function SubscriptionCalendarView({
  subs,
  asOf,
  onSelectSubscription,
}: {
  subs: readonly Subscription[];
  asOf: string;
  onSelectSubscription?: (subscriptionId: string) => void;
}) {
  const anchor = useMemo(() => parseAnchorYm(asOf), [asOf]);
  const [cursor, setCursor] = useState(anchor);

  const grid = useMemo(
    () => buildSubscriptionMonthGrid(subs, cursor.year, cursor.month),
    [subs, cursor.year, cursor.month],
  );

  const activeCells = useMemo(() => grid.cells.filter((c) => c.inMonth && c.events.length > 0), [grid]);

  const buildPayload = (cell: SubscriptionCalendarCell): ChartDrilldownPayload<SubscriptionCalendarCell> => ({
    chartId: "subscription-calendar",
    title: `订阅扣费日历 · ${cell.date}`,
    time: cell.date,
    value: cell.totalMinor > 0 ? money(cell.totalMinor) : "待定金额",
    rawValue: cell.totalMinor,
    unit: "元",
    source: "Subscriptions.CalendarProjection",
    status: cell.events.some((e) => e.kind === "after_cancel") ? "partial" : "observed",
    statusLabel: `${cell.events.length} 笔预计/实扣记录`,
    note: "由已确认周期与订阅档案推算，不计入月度消费合计",
    breakdown: cell.events.map((ev) => ({
      label: `${ev.merchant_name}${ev.plan_name ? ` · ${ev.plan_name}` : ""}`,
      value: ev.amount_minor != null ? money(ev.amount_minor) : "金额待定",
      tone: ev.kind === "after_cancel" ? ("warning" as const) : ("default" as const),
    })),
    formula: "sub-calendar-v1",
    raw: cell,
  });

  const drill = useChartDrilldown<SubscriptionCalendarCell>(activeCells.length, {
    buildPayload: (idx) => {
      const c = activeCells[idx];
      return c ? buildPayload(c) : null;
    },
    onPointSelect: (_idx, payload) => {
      const firstId = payload.raw.events[0]?.subscription_id;
      if (firstId && payload.raw.events.length === 1 && onSelectSubscription) {
        onSelectSubscription(firstId);
      }
    },
    ariaLabel: "订阅扣费日历",
  });

  if (subs.length === 0) {
    return (
      <ChartEmptyState
        variant="zero"
        reason="暂无活跃订阅或固定账单"
        detail="识别或新增周期性扣费后，此处将按日历网格展示每月预计扣费节点。"
      />
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="subscription-calendar-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="size-7 px-0"
            aria-label="上一个月"
            onClick={() => setCursor((c) => shiftYm(c.year, c.month, -1))}
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
          </Button>
          <span className="num min-w-20 text-center text-sm font-semibold">{grid.label}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="size-7 px-0"
            aria-label="下一个月"
            onClick={() => setCursor((c) => shiftYm(c.year, c.month, 1))}
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
          {(cursor.year !== anchor.year || cursor.month !== anchor.month) && (
            <Button type="button" size="xs" variant="ghost" onClick={() => setCursor(anchor)}>
              回本月
            </Button>
          )}
        </div>
        <div className="num flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{grid.renewalDaysCount} 个扣费日</span>
          <span>· {grid.eventCount} 笔</span>
          <span className="font-medium text-foreground">合计 {money(grid.totalMinor)}</span>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border">
        <div className="grid grid-cols-7 border-b border-border bg-muted/40 text-center text-[11px] font-medium text-muted-foreground">
          {WEEKDAYS.map((d) => (
            <div key={d} className="py-1.5">
              周{d}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 divide-x divide-y divide-border/80 bg-card">
          {grid.cells.map((cell) => {
            const isToday = cell.date === asOf;
            const hasEvents = cell.inMonth && cell.events.length > 0;
            const activeIdx = hasEvents ? activeCells.findIndex((c) => c.date === cell.date) : -1;
            const cellBody = (
              <>
                <div className="flex w-full items-center justify-between gap-1">
                  <span
                    className={cn(
                      "num text-[11px] font-medium",
                      !cell.inMonth && "text-muted-foreground/40",
                      isToday && "rounded bg-primary px-1 text-primary-foreground",
                    )}
                  >
                    {cell.dayOfMonth}
                  </span>
                  {hasEvents && cell.totalMinor > 0 && (
                    <span className="num truncate text-[11px] font-medium text-foreground max-sm:hidden">
                      {money(cell.totalMinor, "CNY", { whole: true })}
                    </span>
                  )}
                </div>
                {hasEvents && (
                  <div className="mt-1 flex flex-wrap items-center gap-1">
                    {cell.events.slice(0, 3).map((ev) => (
                      <BrandIcon
                        key={`${cell.date}-${ev.subscription_id}`}
                        merchant={ev.merchant_name}
                        size="xs"
                        decorative
                      />
                    ))}
                    {cell.events.length > 3 && (
                      <span className="num text-[11px] text-muted-foreground">+{cell.events.length - 3}</span>
                    )}
                  </div>
                )}
              </>
            );

            if (!hasEvents) {
              return (
                <div
                  key={cell.date}
                  className={cn(
                    "flex min-h-16 flex-col justify-between p-1.5",
                    !cell.inMonth && "bg-muted/20",
                  )}
                >
                  {cellBody}
                </div>
              );
            }

            const tooltipText = `${cell.date} · ${cell.events.map((e) => e.merchant_name).join(" / ")} · ${money(cell.totalMinor)}`;
            return (
              <ChartHoverTooltip key={cell.date} content={tooltipText}>
                <button
                  type="button"
                  onClick={() => {
                    if (activeIdx >= 0) drill.triggerAt(activeIdx);
                  }}
                  aria-label={`${cell.date} 有 ${cell.events.length} 笔订阅扣费，合计 ${money(cell.totalMinor)}`}
                  className={cn(
                    "flex min-h-16 flex-col justify-between p-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    isToday && "bg-primary/5",
                  )}
                >
                  {cellBody}
                </button>
              </ChartHoverTooltip>
            );
          })}
        </div>
      </div>
      {drill.sheetElement}
    </div>
  );
}
