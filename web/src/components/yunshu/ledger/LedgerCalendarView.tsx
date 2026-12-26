import { useState } from "react";
import { CalendarDays, BookOpen, RotateCw } from "@/lib/ink-icons";
import { buildCalendarMonthGrid, CHINESE_WEEKDAYS } from "@/components/ui/date-picker";
import { MonthControl, monthLabel, shiftMonth } from "@/components/ui/month-control";
import { handleCalendarKeys, useCalendarMotion, useCalendarPreview } from "@/lib/calendar-interactions";
import { money, moneyLabel, mmdd } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { reviewAmount, reviewCount, reviewDayLabel, reviewReadError } from "@/lib/month-review";
import type { MonthReview, ReviewDay, ReviewTotals } from "@/mygo";
import { cn } from "@/lib/utils";

export type CalendarHeatmapMetric = "expense" | "income" | "net";

export interface LedgerCalendarDaySummary {
  date: string;
  expense_minor: number;
  income_minor: number;
  refund_minor?: number;
  count: number;
  pending_count?: number;
  day?: ReviewDay;
}

export function calendarDay(day: ReviewDay): LedgerCalendarDaySummary {
  const { expense_minor, income_minor, refund_minor, pending_count } = day.totals;
  return { date: day.date, expense_minor, income_minor, refund_minor, count: reviewCount(day.totals), pending_count, day };
}

interface MonthGridProps {
  month: string;
  days: readonly LedgerCalendarDaySummary[];
  today?: string;
  selectedDate?: string | null;
  onSelectDate: (date: string) => void;
  onMonthChange?: (month: string) => void;
  loading?: boolean;
  error?: Error;
  onRetry?: () => void;
}

export function computeHeatLevel(magnitude: number, maxMagnitude: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isFinite(magnitude) || magnitude <= 0 || maxMagnitude <= 0) return 0;
  const ratio = magnitude / maxMagnitude;
  if (ratio <= 0.22) return 1;
  if (ratio <= 0.48) return 2;
  if (ratio <= 0.76) return 3;
  return 4;
}

function metricAmount(totals: ReviewTotals, metric: CalendarHeatmapMetric) {
  return metric === "expense" ? totals.net_expense_minor : metric === "income" ? totals.income_minor : totals.balance_minor;
}

function valueFor(s: LedgerCalendarDaySummary, metric: CalendarHeatmapMetric) {
  if (s.day) return metricAmount(s.day.totals, metric);
  // Compatibility with the unstructured CalendarMonth rollup.
  const net = s.expense_minor - (s.refund_minor ?? 0);
  return metric === "expense" ? net : metric === "income" ? s.income_minor : s.income_minor - net;
}

function compact(n: number) {
  return Math.abs(n) >= 1_000_000 ? (n / 1_000_000).toFixed(1) + "万" : moneyLabel(n);
}

function shortAmount(minor: number) {
  const abs = Math.abs(minor);
  const unit = abs >= 100_000_000 ? "百万" : abs >= 1_000_000 ? "万" : "";
  const divisor = unit === "百万" ? 100_000_000 : unit === "万" ? 1_000_000 : 100;
  const decimals = abs < 1_000 ? 2 : abs < 10_000 || (unit && abs < divisor * 10) ? 1 : 0;
  return (minor < 0 ? "−" : "") + Number((abs / divisor).toFixed(decimals)) + unit;
}

function labelFor(s: LedgerCalendarDaySummary, masked: boolean) {
  if (s.day) return reviewDayLabel(s.day, masked);
  return masked ? PRIVACY_MASK_TEXT : `支出 ${money(s.expense_minor)} · 收入 ${money(s.income_minor)}`;
}

/** The same six-week geometry and date interactions on the overview and ledger. */
export function MonthGrid({ month, today, days, onSelectDate, onMonthChange, loading, error, onRetry,
  selectedDate, metric = "expense", small = false }: MonthGridProps & { metric?: CalendarHeatmapMetric; small?: boolean }) {
  const { masked } = usePrivacy();
  const preview = useCalendarPreview(month, selectedDate?.startsWith(month + "-") && (!today || selectedDate <= today) ? selectedDate : today);
  const motion = useCalendarMotion(month, delta => {
    const next = shiftMonth(month, delta);
    if (next <= (today?.slice(0, 7) || "2100-12")) onMonthChange?.(next);
  });
  const grid = buildCalendarMonthGrid(Number(month.slice(0, 4)), Number(month.slice(5)));
  const map = new Map(days.map(d => [d.date, d]));
  const sorted = days.map(d => Math.abs(valueFor(d, metric))).filter(n => n > 0).sort((a, b) => a - b);
  // A single rent payment should not flatten the rest of a month into a single shade.
  const scale = sorted[Math.floor(sorted.length * 0.9)] ?? 0;
  const picked = map.get(preview.active) ?? map.get(selectedDate ?? "");
  return (
    <div className="ys-month-body" data-small={small || undefined}>
      <div className="ys-activity-week">{CHINESE_WEEKDAYS.map(d => <span key={d}>{d}</span>)}</div>
      <div {...motion} role="group" className="ys-activity-grid ys-calendar-swipe" onKeyDown={handleCalendarKeys}
        aria-label={monthLabel(month) + "，点按日期查看流水"} data-testid={small ? "overview-calendar-grid" : "ledger-calendar-grid"}
        aria-busy={!!loading}>
        {grid.map(({ iso, inCurrentMonth, day }) => {
          if (!inCurrentMonth) return <span key={iso} className="ys-outside-date" aria-hidden="true">{day}</span>;
          const s = map.get(iso);
          const pending = s?.pending_count ?? 0;
          const future = s?.day?.state === "future" || (!!today && iso > today && !s);
          const gap = s?.day && !s.day.covered && !future;
          const unknown = !!s?.day?.totals.missing_fx_count;
          const value = s ? valueFor(s, metric) : 0;
          const selected = selectedDate === iso;
          const level = masked ? 0 : computeHeatLevel(Math.abs(value), scale);
          const label = loading ? "正在读取" : error ? "读取失败" : future ? "尚未到达" : s ? labelFor(s, masked) : "无收支记录";
          return <button {...preview.cellProps(iso)} type="button" key={iso} disabled={future || loading || !!error}
            className="ys-activity-date" aria-label={`${iso} · ${label}`} aria-current={iso === today ? "date" : undefined}
            aria-pressed={selected} data-testid={small ? `today-cal-day-${iso}` : `ledger-cal-day-${iso}`}
            data-heat-level={level} data-selected={selected || undefined} data-today={iso === today || undefined}
            data-gap={gap || undefined} data-pending={pending > 0 || undefined} data-unknown={unknown || undefined}
            data-credit={!masked && (metric === "expense" ? value < 0 : value > 0) || undefined}
            data-zero-spend={!masked && !future && !gap && !unknown && !s?.expense_minor}
            onClick={() => onSelectDate(iso)}>
            <span>{day}</span>
            {!small && <><small>{s?.count ? s.count + " 笔" : ""}</small>
              <strong>{loading || error || future ? "" : masked ? s?.count ? PRIVACY_MASK_TEXT : ""
                : value ? <><span className="ys-full-money">{compact(value)}</span>
                  <span className="ys-short-money">{shortAmount(value)}</span></> : unknown ? "缺汇率" : gap ? "未覆盖" : "—"}</strong></>}
          </button>;
        })}
      </div>
      <div className="ys-month-readout" data-testid={picked && !small ? "ledger-calendar-selected-info" : undefined}>
        {error ? <><span role="status">{reviewReadError(error)}</span><button type="button" onClick={onRetry}><RotateCw size={14} aria-hidden="true" />重试</button></>
          : loading ? "正在读取账册…"
          : picked ? <><b>{mmdd(picked.date)}</b><span>{labelFor(picked, masked)}</span></>
          : <><span className="ys-activity-legend">{!masked && <>少{[1,2,3,4].map(level => <i key={level} data-heat-level={level} />)}多</>}</span>
            <span>{days.some(d => d.day?.state === "unavailable") ? "斜纹表示来源未覆盖" : "点按日期查看流水"}</span></>}
      </div>
    </div>
  );
}

export function LedgerCalendarView({ review, onOpenFolio, className, currency = "CNY", ...props }: MonthGridProps & {
  review?: MonthReview; onOpenFolio?: () => void; className?: string; currency?: string;
}) {
  const [metric, setMetric] = useState<CalendarHeatmapMetric>("expense");
  const { masked } = usePrivacy();
  const { days, month, today, onMonthChange, loading, error } = props;
  const current = today?.slice(0, 7) ?? month;
  const sum = (key: CalendarHeatmapMetric) => review ? metricAmount(review.totals, key)
    : days.reduce((total, day) => total + valueFor(day, key), 0);
  const pending = review?.totals.pending_count ?? days.reduce((n, s) => n + (s.pending_count ?? 0), 0);
  const missing = review?.totals.missing_fx_count ?? days.reduce((n, s) => n + (s.day?.totals.missing_fx_count ?? 0), 0);
  const hasData = review ? reviewAmount(review) != null :
    days.some(d => !d.day || (!missing && d.day.covered) || d.day.totals.entry_count || d.day.totals.income_count);
  const quiet = days.some(d => d.day) ? days.filter(d => d.day?.covered && !d.expense_minor && !d.day.totals.missing_fx_count).length
    : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate() - days.filter(d => d.expense_minor).length;
  const display = (n: number) => loading || error || !hasData ? "—" : masked ? PRIVACY_MASK_TEXT : money(n, currency);
  return <section className={cn("ys-ledger-calendar", className)} data-testid="ledger-calendar-view">
    <header>
      {onMonthChange ? <MonthControl month={month} current={current} onChange={onMonthChange} label="流水" />
        : <h2><CalendarDays size={18} aria-hidden="true" />{monthLabel(month)}</h2>}
      {pending > 0 && <span>待确认 {pending} 笔</span>}
      {missing > 0 && <span>未合计 {missing} 笔缺汇率的流水</span>}
      {onOpenFolio && <button className="ys-statement-action" type="button" disabled={loading || !!error} onClick={onOpenFolio}>
        <BookOpen size={15} aria-hidden="true" />月度复盘</button>}
    </header>
    <div className="ys-month-metrics" data-testid="ledger-calendar-summary" role="group" aria-label="切换日历金额">
      {([["expense", "净支出"], ["income", "收入"], ["net", "收支结余"]] as const).map(([id, label]) => (
        <button type="button" key={id} data-testid={`ledger-cal-metric-${id}`} aria-pressed={metric === id} onClick={() => setMetric(id)}>
          <span>{label}</span><strong>{display(sum(id))}</strong>
        </button>
      ))}
      <div><span>无支出日</span><strong>{loading || error || !hasData ? "—" : quiet + " 天"}</strong></div>
    </div>
    <MonthGrid {...props} metric={metric} />
  </section>;
}
