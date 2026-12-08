import { useMemo, useState, type CSSProperties } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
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

export type CalendarHeatmapMetric = "expense" | "income" | "net";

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

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;
const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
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
  const nextM = (((total % 12) + 12) % 12) + 1;
  return `${nextY}-${pad2(nextM)}`;
}

/** 将绝对金额映射为 0..4 级热力强度（0 表示静默/零发生，1..4 递进可读） */
export function computeHeatLevel(magnitude: number, maxMagnitude: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isFinite(magnitude) || magnitude <= 0 || maxMagnitude <= 0) return 0;
  const ratio = magnitude / maxMagnitude;
  if (ratio <= 0.22) return 1;
  if (ratio <= 0.48) return 2;
  if (ratio <= 0.76) return 3;
  return 4;
}

function resolveCellHeatStyle(
  level: 0 | 1 | 2 | 3 | 4,
  metric: CalendarHeatmapMetric,
  netSign: number,
): CSSProperties | undefined {
  if (level === 0) return undefined;
  const pct = level === 1 ? 10 : level === 2 ? 17 : level === 3 ? 26 : 36;
  const borderPct = level === 1 ? 22 : level === 2 ? 32 : level === 3 ? 42 : 52;
  const baseToken =
    metric === "income" || (metric === "net" && netSign >= 0)
      ? "var(--state-positive)"
      : "var(--primary)";
  return {
    backgroundColor: `color-mix(in oklab, ${baseToken} ${pct}%, var(--card))`,
    borderColor: `color-mix(in oklab, ${baseToken} ${borderPct}%, var(--border))`,
  };
}

function formatCompactMinor(minor: number, currency: string): string {
  const abs = Math.abs(Math.round(minor));
  if (!Number.isSafeInteger(abs) || abs === 0) return "";
  if (currency.toUpperCase() === "CNY" && abs >= 1000000) {
    return `${(abs / 1000000).toFixed(1)}万`;
  }
  return money(abs, currency, { whole: abs >= 10000 });
}

/**
 * 流水月度中文热力日历视图（v2.2 商业精雕版）：
 * - 顶部 4 格月度汇总条（支出 / 收入 / 净流 / 零消费冷静天数 + 待确认提醒）；
 * - 7 列中文周一至周日触感网格，清晰区分零消费静默日、4 档 OKLCH 热力、今日徽标与选中聚焦环；
 * - 点击任意日期联动筛选当日流水明细。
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
  const [metric, setMetric] = useState<CalendarHeatmapMetric>("expense");
  const { year, month: monthNum } = useMemo(() => parseYearMonth(month), [month]);

  const calendar = useMemo(() => {
    const byDate = new Map<string, LedgerCalendarDaySummary>();
    let expenseMinor = 0;
    let incomeMinor = 0;
    let count = 0;
    let pendingCount = 0;

    for (const d of days) {
      byDate.set(d.date, d);
      expenseMinor += d.expense_minor;
      incomeMinor += d.income_minor;
      count += d.count;
      pendingCount += d.pending_count ?? 0;
    }

    const totalDays = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
    const firstJsDay = new Date(Date.UTC(year, monthNum - 1, 1)).getUTCDay();
    const leadingBlanks = (firstJsDay + 6) % 7;

    let maxMagnitude = 0;
    let zeroSpendDays = 0;
    let activeDays = 0;

    const rawCells: Array<{
      date: string;
      dayNum: number;
      isWeekend: boolean;
      summary: LedgerCalendarDaySummary;
      magnitude: number;
      netMinor: number;
      isZeroSpend: boolean;
    }> = [];

    for (let dayNum = 1; dayNum <= totalDays; dayNum += 1) {
      const date = `${year}-${pad2(monthNum)}-${pad2(dayNum)}`;
      const slot = leadingBlanks + (dayNum - 1);
      const col = slot % 7;
      const summary = byDate.get(date) ?? {
        date,
        expense_minor: 0,
        income_minor: 0,
        count: 0,
        pending_count: 0,
      };
      const exp = Math.abs(summary.expense_minor);
      const inc = Math.abs(summary.income_minor);
      const netMinor = inc - exp;
      const magnitude = metric === "income" ? inc : metric === "net" ? Math.abs(netMinor) : exp;
      if (magnitude > maxMagnitude) maxMagnitude = magnitude;
      const isZeroSpend = exp === 0;
      if (isZeroSpend) zeroSpendDays += 1;
      if (summary.count > 0) activeDays += 1;

      rawCells.push({
        date,
        dayNum,
        isWeekend: col >= 5,
        summary,
        magnitude,
        netMinor,
        isZeroSpend,
      });
    }

    const cells = rawCells.map((c) => ({
      ...c,
      heatLevel: computeHeatLevel(c.magnitude, maxMagnitude),
    }));

    return {
      leadingBlanks,
      totalDays,
      cells,
      expenseMinor,
      incomeMinor,
      netMinor: incomeMinor - expenseMinor,
      count,
      pendingCount,
      zeroSpendDays,
      activeDays,
      byDate,
    };
  }, [year, monthNum, days, metric]);

  const formatMinorValue = (raw: number) => {
    const rounded = Math.round(raw);
    return Number.isSafeInteger(rounded) ? money(rounded, currency) : "—";
  };

  const selectedSummary = selectedDate ? calendar.byDate.get(selectedDate) ?? null : null;

  return (
    <section
      data-testid="ledger-calendar-view"
      className={cn("ys-spatial-card flex flex-col gap-3.5 rounded-2xl p-4 sm:p-5", className)}
    >
      {/* 顶栏：月份导航 + 口径切换 + 热力图例 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary" aria-hidden="true">
            <CalendarDays className="size-4" strokeWidth={1.85} />
          </span>
          {onMonthChange ? (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                aria-label="上个月"
                onClick={() => onMonthChange(shiftYearMonth(month, -1))}
                className={cn(
                  "grid size-7 cursor-pointer place-items-center rounded-lg border border-border-hairline bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                  FOCUS_RING,
                )}
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </button>
              <span className="num min-w-22 text-center text-sm font-semibold text-foreground">
                {year}年{monthNum}月
              </span>
              <button
                type="button"
                aria-label="下个月"
                onClick={() => onMonthChange(shiftYearMonth(month, 1))}
                className={cn(
                  "grid size-7 cursor-pointer place-items-center rounded-lg border border-border-hairline bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
                  FOCUS_RING,
                )}
              >
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <h2 className="num text-sm font-semibold text-foreground">
              {year}年{monthNum}月流水日历
            </h2>
          )}

          {calendar.pendingCount > 0 && (
            <span className="num rounded-full border border-warning/35 bg-warning-bg px-2 py-0.5 text-[11px] font-medium text-warning">
              待确认 {calendar.pendingCount} 笔
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* 5 档可读热力图例 */}
          <div className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:flex" aria-hidden="true">
            <span>静</span>
            <span className="size-2.5 rounded-[3px] border border-border-hairline bg-muted/25" />
            {([1, 2, 3, 4] as const).map((lvl) => (
              <span
                key={lvl}
                className="size-2.5 rounded-[3px] border border-border-hairline"
                style={resolveCellHeatStyle(lvl, metric, metric === "income" ? 1 : -1)}
              />
            ))}
            <span>浓</span>
          </div>

          <div
            role="group"
            aria-label="切换热力口径"
            className="inline-flex rounded-lg border border-border-hairline bg-muted/50 p-0.5"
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
                  "min-h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors",
                  FOCUS_RING,
                  metric === opt.id ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 月度汇总条（4 格扁平发丝分隔，零嵌套 Card） */}
      <div
        data-testid="ledger-calendar-summary"
        className="grid grid-cols-2 divide-y divide-border-hairline rounded-xl border border-border-hairline bg-muted/20 sm:grid-cols-4 sm:divide-x sm:divide-y-0"
      >
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-[11px] text-muted-foreground">本月支出</span>
          <span className="num text-sm font-semibold text-foreground">{formatMinorValue(calendar.expenseMinor)}</span>
        </div>
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-[11px] text-muted-foreground">本月收入</span>
          <span className="num text-sm font-semibold text-positive">{formatMinorValue(calendar.incomeMinor)}</span>
        </div>
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-[11px] text-muted-foreground">月度净流</span>
          <span
            className={cn(
              "num text-sm font-semibold",
              calendar.netMinor > 0 ? "text-positive" : calendar.netMinor < 0 ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {calendar.netMinor > 0 ? "+" : calendar.netMinor < 0 ? "-" : ""}
            {formatMinorValue(Math.abs(calendar.netMinor))}
          </span>
        </div>
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-[11px] text-muted-foreground">零消费冷静日</span>
          <span className="num text-sm font-semibold text-foreground">
            {calendar.zeroSpendDays} 天
            <span className="ml-1 text-[11px] font-normal text-muted-foreground">
              / {calendar.activeDays} 天记账
            </span>
          </span>
        </div>
      </div>

      {/* 7 列中文热力日历主体 */}
      <div
        role="grid"
        aria-label={`${year}年${monthNum}月流水热力日历，点击日期筛选当日记录`}
        data-testid="ledger-calendar-grid"
        className="flex flex-col gap-1.5"
      >
        <div role="row" className="grid grid-cols-7 gap-1.5 text-center">
          {WEEKDAYS.map((wd, idx) => (
            <span
              key={wd}
              role="columnheader"
              className={cn(
                "py-1 text-[11px] font-medium",
                idx >= 5 ? "text-muted-foreground/80" : "text-muted-foreground",
              )}
            >
              周{wd}
            </span>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: calendar.leadingBlanks }).map((_, idx) => (
            <div key={`blank-${idx}`} aria-hidden="true" className="min-h-14 rounded-xl bg-transparent sm:min-h-16" />
          ))}

          {calendar.cells.map((cell) => {
            const isSelected = selectedDate === cell.date;
            const isToday = today === cell.date;
            const hasPending = (cell.summary.pending_count ?? 0) > 0;
            const metricValue =
              metric === "income"
                ? cell.summary.income_minor
                : metric === "net"
                  ? cell.netMinor
                  : cell.summary.expense_minor;
            const compactAmount = formatCompactMinor(metricValue, currency);
            const heatStyle = resolveCellHeatStyle(cell.heatLevel, metric, cell.netMinor >= 0 ? 1 : -1);
            const ariaDesc =
              cell.summary.count > 0
                ? `${cell.date}，共 ${cell.summary.count} 笔，支出 ${formatMinorValue(cell.summary.expense_minor)}，收入 ${formatMinorValue(cell.summary.income_minor)}${hasPending ? `，含 ${cell.summary.pending_count} 笔待确认` : ""}`
                : `${cell.date}，零消费静默日`;

            return (
              <button
                key={cell.date}
                type="button"
                role="gridcell"
                aria-label={ariaDesc}
                aria-pressed={isSelected}
                aria-current={isToday ? "date" : undefined}
                data-testid={`ledger-cal-day-${cell.date}`}
                data-heat-level={cell.heatLevel}
                data-zero-spend={cell.isZeroSpend ? "true" : "false"}
                data-selected={isSelected ? "true" : undefined}
                data-today={isToday ? "true" : undefined}
                style={heatStyle}
                onClick={() => onSelectDate(cell.date)}
                className={cn(
                  "group relative flex min-h-14 cursor-pointer flex-col justify-between rounded-xl border p-1.5 text-left transition-colors sm:min-h-16 sm:p-2",
                  FOCUS_RING,
                  cell.heatLevel === 0
                    ? "border-border-hairline/70 bg-muted/18 text-muted-foreground hover:border-border hover:bg-muted/35"
                    : "border-border-hairline text-foreground hover:border-primary/45",
                  isToday && !isSelected && "ring-1 ring-inset ring-primary/65",
                  isSelected && "ring-2 ring-primary ring-offset-1 ring-offset-card",
                )}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={cn(
                      "num text-xs leading-none",
                      isSelected || isToday
                        ? "font-semibold text-primary"
                        : cell.heatLevel > 0
                          ? "font-medium text-foreground"
                          : cell.isWeekend
                            ? "text-muted-foreground/75"
                            : "text-muted-foreground",
                    )}
                  >
                    {cell.dayNum}
                  </span>
                  <div className="flex items-center gap-1">
                    {isToday && (
                      <span className="rounded bg-primary/14 px-1 py-0.5 text-[11px] leading-none font-semibold text-primary">
                        今
                      </span>
                    )}
                    {hasPending && (
                      <span
                        aria-hidden="true"
                        className="inline-block size-1.5 rounded-full bg-warning"
                      />
                    )}
                  </div>
                </div>

                <div className="flex flex-col gap-0.5 overflow-hidden">
                  {compactAmount ? (
                    <span
                      className={cn(
                        "num truncate text-[11px] leading-tight font-medium",
                        metric === "income" || (metric === "net" && cell.netMinor > 0)
                          ? "text-positive"
                          : "text-foreground",
                      )}
                    >
                      {metric === "net" && cell.netMinor > 0 ? "+" : ""}
                      {compactAmount}
                    </span>
                  ) : (
                    <span
                      aria-hidden="true"
                      className="text-[11px] leading-tight text-muted-foreground/45"
                    >
                      ·
                    </span>
                  )}
                  {cell.summary.count > 0 && (
                    <span className="num hidden truncate text-[11px] leading-none text-muted-foreground sm:inline">
                      {cell.summary.count} 笔
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 底部选中日 / 冷静节律说明条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-hairline pt-2.5 text-[11px] text-muted-foreground">
        {selectedDate ? (
          <span className="num text-foreground" data-testid="ledger-calendar-selected-info">
            已选中 <strong>{selectedDate}</strong>：
            {selectedSummary && selectedSummary.count > 0
              ? `支出 ${formatMinorValue(selectedSummary.expense_minor)} · 收入 ${formatMinorValue(selectedSummary.income_minor)} · ${selectedSummary.count} 笔`
              : "当日无记账流水（零消费静默日）"}
          </span>
        ) : (
          <span>点击任意日期即可筛选当日流水；灰静格代表零消费冷静日</span>
        )}
        <span className="num">本月共 {calendar.count} 笔流水</span>
      </div>
    </section>
  );
}
