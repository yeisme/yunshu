import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Flame } from "lucide-react";
import type { Subscription } from "@/lib/derive/subscriptions";
import { buildSubscriptionMonthGrid, type SubscriptionCalendarCell } from "@/lib/subscription-calendar";
import { formatCurrencyAmount } from "@/lib/fx";
import { useIsMobile } from "@/lib/use-mobile";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { Button } from "@/components/ui/button";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { IconTile } from "@/components/yunshu/motion";
import { SubscriptionTicketStubRow, chargeStatus } from "@/components/yunshu/subscription/SubscriptionTicketStubRow";
import { ChartEmptyState, ChartHoverTooltip, useChartDrilldown, type ChartDrilldownPayload } from "./shared";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
export function SubscriptionCalendarView({
  subs,
  asOf,
  onSelectSubscription,
  accountNames,
}: {
  subs: readonly Subscription[];
  asOf: string;
  onSelectSubscription?: (id: string) => void;
  accountNames?: ReadonlyMap<string, string>;
}) {
  const [offset, setOffset] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const mobile = useIsMobile();
  const { masked } = usePrivacy();
  const cursor = Number(asOf.slice(0, 4)) * 12 + Number(asOf.slice(5, 7)) - 1 + offset;
  const grid = useMemo(
    () => buildSubscriptionMonthGrid(subs, Math.floor(cursor / 12), (cursor % 12) + 1, asOf),
    [subs, cursor, asOf],
  );
  const days = grid.cells.filter((c) => c.events.length > 0);
  // Rank comparable daily amounts only. A mixed-currency month has no single monetary peak.
  const oneCurrency = new Set(grid.amounts.map((a) => a.currency)).size === 1;
  const peak = oneCurrency ? Math.max(0, ...days.map((c) => c.totalMinor ?? 0)) : 0;
  const isPeak = (c: SubscriptionCalendarCell) => peak > 0 && c.totalMinor === peak;
  const preview = days.find((c) => c.date === picked) ?? days.find(isPeak) ?? days[0];
  const amount = (minor: number | null, currency: string) =>
    masked ? PRIVACY_MASK_TEXT : minor == null ? "金额不定" : formatCurrencyAmount(minor, currency);
  function summary(cell: SubscriptionCalendarCell) {
    const parts = cell.amounts.map((a) => chargeStatus[a.status] + " " + amount(a.minor, a.currency));
    if (cell.events.some((e) => e.amount_minor == null)) parts.push("金额不定");
    return parts.join(" · ");
  }
  function payload(c: SubscriptionCalendarCell): ChartDrilldownPayload<SubscriptionCalendarCell> {
    return {
      chartId: "subscription-calendar",
      title: "订阅扣费日历 · " + c.date,
      time: c.date,
      value: summary(c),
      rawValue: masked ? null : c.totalMinor,
      source: "Ledger.Entries · Subscriptions.CalendarProjection",
      status: c.events.every((e) => e.status === "confirmed")
        ? "observed"
        : c.events.every((e) => e.status === "forecast")
          ? "future"
          : "partial",
      statusLabel: c.events.length + " 笔扣费记录",
      note: "预计扣费不计入已发生",
      formula: "sub-calendar-v1",
      raw: c,
      breakdown: c.events.map((e) => ({
        label: [e.merchant_name, e.plan_name, chargeStatus[e.status]].filter(Boolean).join(" · "),
        value: amount(e.amount_minor, e.currency),
        tone: e.kind === "after_cancel" ? "warning" : "default",
      })),
    };
  }
  const drill = useChartDrilldown(days.length, {
    buildPayload: (idx) => (days[idx] ? payload(days[idx]) : null),
    ariaLabel: "订阅扣费日历",
  });
  function openDay(c: SubscriptionCalendarCell) {
    if (c.events.length === 1 && onSelectSubscription) onSelectSubscription(c.events[0]!.subscription_id);
    else drill.triggerAt(days.indexOf(c));
  }
  function stubs(c: SubscriptionCalendarCell, inPreview = false) {
    return c.events.map((e, i) => (
      <SubscriptionTicketStubRow
        key={e.key}
        event={e}
        date={c.date}
        accountName={accountNames?.get(e.subscription_id)}
        testId={
          (inPreview || c !== preview) &&
          c.events.findIndex((other) => other.subscription_id === e.subscription_id) === i
        }
        onOpen={onSelectSubscription ?? (() => openDay(c))}
      />
    ));
  }
  if (!subs.length)
    return (
      <ChartEmptyState
        variant="zero"
        reason="暂无活跃订阅或固定账单"
        detail="识别或新增周期性扣费后，可在月历查看扣费日期。"
      />
    );
  return (
    <div className="grid min-w-0 gap-4" data-testid="subscription-calendar-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="max-md:size-9"
            aria-label="上一个月"
            onClick={() => setOffset((v) => v - 1)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <span className="num min-w-20 text-center text-sm font-semibold">{grid.label}</span>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            className="max-md:size-9"
            aria-label="下一个月"
            onClick={() => setOffset((v) => v + 1)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
          {offset !== 0 && (
            <Button size="xs" variant="ghost" onClick={() => setOffset(0)}>
              回本月
            </Button>
          )}
        </div>
        <span className="num text-xs text-muted-foreground">
          {grid.renewalDaysCount} 个扣费日 · {grid.eventCount} 笔
        </span>
      </div>
      <div className="ys-cal-tray">
        <div className="ys-cal-grid pb-1 text-center text-[11px] text-muted-foreground">
          {WEEKDAYS.map((d) => (
            <span key={d}>周{d}</span>
          ))}
        </div>
        <div className="ys-cal-grid">
          {grid.cells.map((cell) => {
            const today = cell.date === asOf;
            if (!cell.events.length)
              return (
                <div
                  key={cell.date}
                  className="ys-cal-cell num text-xs"
                  data-today={today || undefined}
                  data-out-month={!cell.inMonth || undefined}
                >
                  {cell.dayOfMonth}
                </div>
              );
            const merchants = [...new Map(cell.events.map((e) => [e.subscription_id, e])).values()];
            const label = [
              cell.date,
              isPeak(cell) ? "本月峰值日" : null,
              merchants.map((e) => e.merchant_name).join("、"),
              summary(cell),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <ChartHoverTooltip key={cell.date} content={label}>
                <button
                  type="button"
                  className="ys-cal-cell focus-visible:outline-ring"
                  aria-label={label}
                  aria-pressed={cell === preview}
                  data-today={today || undefined}
                  data-selected={cell === preview || undefined}
                  data-has-events="true"
                  onClick={() => setPicked(cell.date)}
                >
                  {!mobile && (
                    <span className="flex items-start justify-between gap-1 text-xs">
                      <span className="num">{cell.dayOfMonth}</span>
                      {isPeak(cell) && (
                        <span className="inline-flex items-center gap-0.5 text-[11px] text-warning">
                          <Flame className="size-3" aria-hidden="true" />
                          峰值
                        </span>
                      )}
                    </span>
                  )}
                  <span className="relative mx-auto grid place-items-center">
                    <span className="ys-tile-stack">
                      {merchants
                        .slice(0, 3)
                        .reverse()
                        .map((e) => (
                          <IconTile key={e.subscription_id} size={mobile ? 34 : 40}>
                            <EntityAvatar
                              entityType="subscription"
                              entityId={e.subscription_id}
                              fallbackQuery={e.merchant_name}
                              size={mobile ? "sm" : "md"}
                              decorative
                            />
                          </IconTile>
                        ))}
                    </span>
                    {merchants.length > 1 && <span className="ys-tile-count num text-[11px]">{merchants.length}</span>}
                  </span>
                  {!mobile && <span className="num mt-1 truncate text-right text-xs">{summary(cell)}</span>}
                </button>
              </ChartHoverTooltip>
            );
          })}
        </div>
      </div>
      {preview && (
        <>
          <div className="grid gap-2" data-testid="calendar-day-preview">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="num text-sm font-semibold" aria-live="polite">
                {preview.date} · {preview.events.length} 笔
              </span>
              <Button
                size="xs"
                variant="outline"
                className="max-md:min-h-9"
                data-testid="calendar-preview-detail-btn"
                onClick={() => openDay(preview)}
              >
                查看完整明细
              </Button>
            </div>
            {stubs(preview, true)}
          </div>
          <div className="grid gap-2">
            <h3 className="text-base font-semibold">本月票根</h3>
            {days.some((c) => c.date === asOf) && (
              <div className="grid gap-1">
                <p className="text-xs">今天</p>
                {stubs(days.find((c) => c.date === asOf)!)}
              </div>
            )}
            <div className="ys-stagger grid gap-1">{days.filter((c) => c.date !== asOf).flatMap((c) => stubs(c))}</div>
          </div>
        </>
      )}
      {drill.sheetElement}
    </div>
  );
}
