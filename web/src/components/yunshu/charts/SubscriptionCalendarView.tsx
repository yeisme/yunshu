import { useMemo, useRef, useState } from "react";
import { Flame, Ticket } from "@/lib/ink-icons";
import { MonthControl, shiftMonth } from "@/components/ui/month-control";
import { handleCalendarKeys, useCalendarMotion } from "@/lib/calendar-interactions";
import type { Subscription } from "@/lib/derive/subscriptions";
import { buildSubscriptionMonthGrid, type SubscriptionCalendarCell } from "@/lib/subscription-calendar";
import { formatCurrencyAmount } from "@/lib/fx";
import { useIsMobile } from "@/lib/use-mobile";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { Button } from "@/components/ui/button";
import { sceneForEntry } from "@/lib/icon-semantics";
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
  const [selectedMonth, setMonth] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const bills = useRef<HTMLDivElement>(null);
  const mobile = useIsMobile();
  const { masked } = usePrivacy();
  const current = asOf.slice(0, 7);
  const month = selectedMonth || current;
  const selectMonth = (next: string) => {
    setMonth(next === current ? "" : next);
    setPicked(null);
    if (bills.current) bills.current.scrollTop = 0;
  };
  const selectDate = (date: string) => {
    setPicked(date);
    requestAnimationFrame(() => {
      if (!bills.current) return;
      bills.current.scrollTop = 0;
      if (mobile) bills.current.querySelector(".ys-stub-row")?.scrollIntoView({ block: "nearest" });
    });
  };
  const motion = useCalendarMotion(month, delta => selectMonth(shiftMonth(month, delta)));
  const grid = useMemo(
    () => buildSubscriptionMonthGrid(subs, Number(month.slice(0, 4)), Number(month.slice(5)), asOf),
    [subs, month, asOf],
  );
  const missed = month === current ? subs.filter(sub => sub.missed > 0 && sub.lifecycle_status !== "ended") : [];
  const days = grid.cells.filter((c) => c.events.length > 0);
  const total = grid.amounts.length === 1 && grid.totalMinor != null ? grid.amounts[0] : null;
  // Rank comparable daily amounts only. A mixed-currency month has no single monetary peak.
  const oneCurrency = new Set(grid.amounts.map((a) => a.currency)).size === 1;
  const peak = oneCurrency ? Math.max(0, ...days.map((c) => c.totalMinor ?? 0)) : 0;
  const isPeak = (c: SubscriptionCalendarCell) => !masked && peak > 0 && c.totalMinor === peak;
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
  function stubs(c: SubscriptionCalendarCell) {
    return c.events.map((e, i) => (
      <SubscriptionTicketStubRow
        key={e.key}
        event={e}
        date={c.date}
        accountName={accountNames?.get(e.subscription_id)}
        testId={c.events.findIndex((other) => other.subscription_id === e.subscription_id) === i}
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
    <div className="ys-renewals grid min-w-0 gap-4" data-testid="subscription-calendar-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <MonthControl month={month} current={current} onChange={selectMonth} allowFuture label="订阅" />
        <span className="num text-xs text-muted-foreground">
          {total && !masked && <>{chargeStatus[total.status]} {amount(total.minor, total.currency)} · </>}
          {grid.renewalDaysCount} 个扣费日 · {grid.eventCount} 笔
        </span>
      </div>
      {missed.length > 0 && <div className="ys-missed-charges">
        <span>逾期未见扣费</span>
        {missed.map(sub => <button key={sub.subscription_id} type="button" disabled={!onSelectSubscription}
          onClick={() => onSelectSubscription?.(sub.subscription_id)}>{sub.merchant_name} · {sub.missed} 期</button>)}
      </div>}
      <div className="ys-renewal-layout">
        <div className="ys-cal-tray ys-renewal-month">
          <div className="ys-cal-grid pb-1 text-center text-2xs text-muted-foreground">
            {WEEKDAYS.map((d) => (
              <span key={d}>周{d}</span>
            ))}
          </div>
          <div {...motion} className="ys-cal-grid ys-calendar-swipe" role="group" aria-label="选择扣费日期" onKeyDown={handleCalendarKeys}>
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
                    tabIndex={cell === preview ? 0 : -1}
                    aria-current={today ? "date" : undefined}
                    data-cal-date={cell.date}
                    data-today={today || undefined}
                    data-selected={cell === preview || undefined}
                    data-has-events="true"
                    data-charge={cell.events.every(e => e.status === "forecast") ? "forecast"
                      : cell.events.some(e => e.status === "pending") ? "pending" : "confirmed"}
                    onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setPicked(cell.date); }}
                    onClick={() => selectDate(cell.date)}
                  >
                    <span className="ys-renewal-day">
                      <span className="num">{cell.dayOfMonth}</span>
                      {!mobile && isPeak(cell) && (
                        <span className="ys-renewal-peak inline-flex items-center gap-0.5 text-2xs text-warning">
                          <Flame className="size-3" aria-hidden="true" />
                          峰值
                        </span>
                      )}
                    </span>
                    <span className="ys-renewal-stack relative mx-auto grid place-items-center">
                      <span className="ys-tile-stack">
                        {merchants
                          .slice(0, mobile ? 1 : 3)
                          .reverse()
                          .map((e) => {
                            const Scene = sceneForEntry(e.merchant_name, undefined, Ticket);
                            return <IconTile key={e.subscription_id} size={mobile ? 24 : 40}>
                              <Scene size={mobile ? 16 : 24} aria-hidden />
                            </IconTile>;
                          })}
                      </span>
                      {merchants.length > 1 && <span className="ys-tile-count num text-2xs">{merchants.length}</span>}
                    </span>
                    {!mobile && <span className="ys-renewal-value num mt-1 truncate text-right text-xs">{summary(cell)}</span>}
                  </button>
                </ChartHoverTooltip>
              );
            })}
          </div>
          <div className="ys-renewal-key"><span>已扣费</span><span>预计扣费</span><span>待确认</span></div>
        </div>
        {preview ? (
          <div ref={bills} className="ys-renewal-bills">
            <div key={preview.date} className="grid gap-2" data-testid="calendar-day-preview">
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
              {stubs(preview)}
            </div>
            {days.length > 1 && <div className="grid gap-2">
              <h3 className="text-sm font-semibold">本月其他扣费</h3>
              {days.filter(c => c !== preview).flatMap(c => stubs(c))}
            </div>}
          </div>
        ) : <div className="ys-renewal-empty" role="status">
          {month > current ? "这个月暂无预计扣费" : "这个月暂无扣费记录"}
        </div>}
      </div>
      {drill.sheetElement}
    </div>
  );
}
