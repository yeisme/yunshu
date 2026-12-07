import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  NativeCalendarHeatmap,
  type CalendarHeatmapDay,
} from "@/components/yunshu/charts/NativeSvgCharts";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

/** 与后端 Ledger.CalendarMonth(month) 对齐的按日收支汇总结构 */
export interface LedgerCalendarDaySummary {
  readonly date: string; // YYYY-MM-DD
  readonly expense_minor: number;
  readonly income_minor: number;
  readonly count: number;
  readonly pending_count?: number;
}

export interface LedgerCalendarViewProps {
  /** 月份 YYYY-MM（如 2026-12） */
  month: string;
  days: readonly LedgerCalendarDaySummary[];
  selectedDate?: string | null;
  today?: string;
  currency?: string;
  onSelectDate: (ymd: string) => void;
  onMonthChange?: (nextMonth: string) => void;
  className?: string;
}

function parseYearMonth(ym: string): { year: number; month: number } {
  const m = ym.trim().match(/^(\d{4})-(\d{2})$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12) {
      return { year, month };
    }
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const { year, month } = parseYearMonth(ym);
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextY = Math.floor(total / 12);
  const nextM = ((total % 12) + 12) % 12 + 1;
  return `${nextY}-${nextM < 10 ? `0${nextM}` : nextM}`;
}

/**
 * 流水月度中文热力日历视图（v2.2）：
 * - 基于零依赖 NativeCalendarHeatmap，展示每日支出/收入/净流热力与笔数；
 * - 点击任意日期回调 onSelectDate(ymd) 联动过滤当日流水明细。
 */
export function LedgerCalendarView({
  month,
  days,
  selectedDate = null,
  today,
  currency = "CNY",
  onSelectDate,
  onMonthChange,
  className,
}: LedgerCalendarViewProps) {
  const [metric, setMetric] = useState<"expense" | "income" | "net">("expense");
  const { year, month: monthNum } = useMemo(() => parseYearMonth(month), [month]);

  const totals = useMemo(() => {
    let expenseMinor = 0;
    let incomeMinor = 0;
    let count = 0;
    let pendingCount = 0;
    for (const d of days) {
      expenseMinor += d.expense_minor;
      incomeMinor += d.income_minor;
      count += d.count;
      pendingCount += d.pending_count ?? 0;
    }
    return { expenseMinor, incomeMinor, count, pendingCount };
  }, [days]);

  const heatmapDays = useMemo<CalendarHeatmapDay[]>(
    () =>
      days.map((d) => ({
        date: d.date,
        expenseMinor: d.expense_minor,
        incomeMinor: d.income_minor,
        count: d.count,
        label:
          d.pending_count && d.pending_count > 0
            ? `${d.count} 笔（含 ${d.pending_count} 笔待确认）`
            : `${d.count} 笔流水`,
      })),
    [days],
  );

  const formatMinorValue = (raw: number) => {
    const rounded = Math.round(raw);
    return Number.isSafeInteger(rounded) ? money(rounded, currency) : "—";
  };

  return (
    <section
      data-testid="ledger-calendar-view"
      className={cn("flex flex-col gap-3 rounded-xl border border-border bg-card p-4", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {onMonthChange ? (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                aria-label="上个月"
                onClick={() => onMonthChange(shiftYearMonth(month, -1))}
                className="grid size-7 place-items-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </button>
              <span className="num min-w-20 text-center text-sm font-semibold text-foreground">
                {year}年{monthNum}月
              </span>
              <button
                type="button"
                aria-label="下个月"
                onClick={() => onMonthChange(shiftYearMonth(month, 1))}
                className="grid size-7 place-items-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <h2 className="num text-sm font-semibold text-foreground">
              {year}年{monthNum}月流水日历
            </h2>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="num">
              支出 <strong className="font-semibold text-foreground">{formatMinorValue(totals.expenseMinor)}</strong>
            </span>
            <span className="num">
              收入 <strong className="font-semibold text-positive">{formatMinorValue(totals.incomeMinor)}</strong>
            </span>
            {totals.pendingCount > 0 && (
              <span className="num rounded-full bg-warning-bg px-2 py-0.5 text-[11px] font-medium text-warning">
                待确认 {totals.pendingCount} 笔
              </span>
            )}
          </div>
        </div>

        <div
          role="group"
          aria-label="切换热力口径"
          className="inline-flex rounded-lg border border-border bg-muted/50 p-0.5"
        >
          {(
            [
              { id: "expense", label: "支出" },
              { id: "income", label: "收入" },
              { id: "net", label: "净流" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={metric === opt.id}
              data-testid={`ledger-cal-metric-${opt.id}`}
              onClick={() => setMetric(opt.id)}
              className={cn(
                "min-h-7 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                metric === opt.id ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <NativeCalendarHeatmap
        year={year}
        month={monthNum}
        days={heatmapDays}
        metric={metric}
        selectedDate={selectedDate}
        today={today}
        formatValue={formatMinorValue}
        onDayClick={(day) => onSelectDate(day.date)}
        ariaLabel={`${year}年${monthNum}月流水热力日历，点击日期筛选当日记录`}
      />
    </section>
  );
}
