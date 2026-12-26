import { RowPrint } from "@/components/yunshu/RowPrint";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  BookOpen,
  ChevronRight,
  Plus,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
  ArrowRightLeft,
  FileUp,
  FileText,
  ArrowLeft,
} from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { FxSnapshotDialog } from "@/components/yunshu/FxSnapshotDialog";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { Notice } from "@/components/yunshu/kit/Notice";
import { FlipCard, ObjectSurface } from "@/components/yunshu/objects";
import { TodayOverview, type PendingPreviewRow } from "@/components/yunshu/today/TodayOverview";
import { MonthControl } from "@/components/ui/month-control";
import { MonthGrid } from "@/components/yunshu/ledger/LedgerCalendarView";
import { useReviewCalendar, type ReviewCalendar } from "@/components/yunshu/ledger/use-review-calendar";
import { MonthlyReviewReader } from "@/components/yunshu/today/MonthlyReviewReader";
import { DayReceiptButton } from "@/components/yunshu/today/ReviewShareDialog";
import { readCalendarLink, replaceCalendarLink } from "@/lib/calendar-links";
import { readMonthReview, reviewAmount, reviewDays } from "@/lib/month-review";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { CashflowRunwayStrip } from "@/components/yunshu/CashflowRunwayStrip";
import { BudgetProgressStrip, readBudgetStatus } from "@/components/yunshu/budget/BudgetProgressStrip";
import { NativeAreaLineChart, type AreaLinePoint } from "@/components/yunshu/charts/NativeSvgCharts";
import { ChartFocusBar } from "@/components/yunshu/charts/shared";
import { DayDetailPanel } from "@/components/yunshu/sidebar/DrilldownAnalyticsPanels";
import {
  EntryDetailDrawer,
  EntryFormDialog,
  EntrySettlementDialog,
  EntryVoidDialog,
  confirmEntries,
  generateIdempotencyKey,
  parseEntryApiError,
  useMergedEntryRows,
} from "@/components/yunshu/entry";
import { RealLedgerOnboardingCard, TodayOnboarding } from "@/components/yunshu/onboarding";
import { analyzeSparseSeries, SparseChart, type SparsePoint, type SparseState } from "@/components/yunshu/SparseChart";
import {
  Accounts,
  AgentAuth,
  FX,
  Ledger,
  LedgerEnvelope,
  Planner,
  BalanceSheet,
  type DailyPoint,
  type EntryRow,
  type EnvelopeFXConversionReport,
  type EnvelopeLedgerTodayPayload,
  type LedgerTodayPayload,
  type WriteResult,
} from "@/mygo";
import { detailQueries, EMPTY_LEDGER_ROWS, mergeLedgerRows, readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { useIsMobile } from "@/lib/use-mobile";
import { invalidateQueryCache, useGo, useWorkspace } from "@/lib/go";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { EVENT_OPEN_QUICK_ENTRY } from "@/lib/shortcuts";
import { money, moneyCompact, mmdd, timeHM } from "@/lib/format";
import {
  extractMissingCurrencyPairs,
  formatFxWarning,
  hasCnySettlement,
  isTodayCurrencyMixed,
} from "@/lib/fx";
import { deriveTodayOnboarding } from "@/lib/onboarding";
import { spanLabel, summarizeCoverage, type CoverageSummary } from "@/lib/coverage-summary";
import { isBusinessDateCovered } from "@/lib/today-zero";
import { mergePendingQueue } from "@/lib/today-pending";
import { cn } from "@/lib/utils";

type TodayState = "complete" | "empty" | "partial" | "error";

function stateFrom(screen: EnvelopeLedgerTodayPayload | null, transportError: Error | null): TodayState {
  if (transportError || screen?.state === "error") return "error";
  if (!screen || screen.state === "empty") return "empty";
  if (screen.state === "partial") return "partial";
  if (screen.state === "complete") return "complete";
  return "error";
}

function toSparseState(point: DailyPoint): SparseState {
  if (point.state === "observed") return "observed";
  if (point.state === "no_record") return "no_record";
  if (point.state === "future") return "future";
  return "gap";
}

/** 页面级阻塞/空态横幅：仅在 error / empty 时置于顶部全宽；partial 态收敛至右栏顶部摘要，避免与覆盖环重复说明并挤占首屏。 */
function CoverageSummaryBanner({
  state,
  error,
  onRetry,
}: {
  state: TodayState;
  error: string | null;
  onRetry: () => void;
}) {
  if (state === "complete" || state === "partial") return null;

  if (state === "error") {
    const friendly = formatUserError(error, "读取今日账本");
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3.5 py-2.5 text-xs text-negative"
      >
        <span className="flex items-center gap-2 font-medium">
          <AlertCircle className="size-4 shrink-0" aria-hidden />
          {friendly.inlineText}
        </span>
        <Button size="sm" variant="outline" className="max-md:h-10" onClick={onRetry}>
          <RefreshCw className="size-3.5" aria-hidden />
          重试
        </Button>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground"
    >
      <span>还没有账单记录 · 导入第一份 CSV 后开始统计，不用示例数字填空。</span>
      <Button
        size="sm"
        variant="outline"
        className="max-md:h-10"
        onClick={() => {
          sessionStorage.setItem("yunshu.openImport", "1");
          location.hash = "/ledger";
        }}
      >
        <FileUp className="size-3.5" aria-hidden />
        导入账单
      </Button>
    </div>
  );
}

/** 多币种账本触发 YUNSHU_CURRENCY_MIXED 时的折算卡片：不隐式折算原表，显式调用 FX.convertCurrentMonth("CNY") 展示折算结果与缺失汇率指引。 */
function MultiCurrencyTodayCard({
  envelope,
  loading,
  error,
  allEntries,
  onRetry,
  onOpenRecordDialog,
  onSettleEntry,
}: {
  envelope: EnvelopeFXConversionReport | null;
  loading: boolean;
  error: Error | null;
  allEntries: EntryRow[];
  onRetry: () => void;
  onOpenRecordDialog: (baseCurrency?: string, quoteCurrency?: string) => void;
  onSettleEntry: (row: EntryRow) => void;
}) {
  const report = envelope?.data ?? null;
  const missingPairs = useMemo(() => extractMissingCurrencyPairs(report), [report]);
  const primaryMissing = missingPairs[0];
  const reportingCurrency = report?.reporting_currency || "CNY";
  const entryById = useMemo(
    () => new Map(allEntries.map((r) => [r.entry_id, r])),
    [allEntries],
  );
  const statusLabel =
    report?.state === "complete"
      ? "已全部折算"
      : report?.state === "partial"
        ? "部分未折算"
        : report?.state === "error"
          ? "待补充汇率"
          : "多币种折算";

  return (
    <section
      aria-label="本月多币种参考折算"
      data-testid="today-fx-conversion-card"
      className="flex flex-col gap-3 rounded-xl border border-border bg-muted/20 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <ArrowRightLeft className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              本月账目含多种币种 · 已切换为参考折算视图
            </span>
            {report && (
              <span
                className={cn(
                  "inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium",
                  report.state === "complete"
                    ? "border-positive/35 bg-positive-bg text-positive"
                    : "border-warning/40 bg-warning-bg text-warning",
                )}
              >
                {statusLabel}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            原币金额保留。录入当日汇率可统一折算，也可逐笔补录人民币实付金额。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10"
            onClick={onRetry}
            data-testid="today-fx-retry-btn"
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            刷新折算
          </Button>
          <Button
            type="button"
            size="sm"
            className="max-md:h-10"
            onClick={() => onOpenRecordDialog(primaryMissing?.baseCurrency ?? "USD", primaryMissing?.quoteCurrency ?? reportingCurrency)}
            data-testid="today-fx-record-btn"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            {primaryMissing ? `补充 ${primaryMissing.baseCurrency}→${primaryMissing.quoteCurrency} 汇率` : "录入汇率快照"}
          </Button>
        </div>
      </div>

      {loading && !report ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative">
          <span>{formatUserError(error, "执行多币种汇率折算").inlineText}</span>
        </div>
      ) : report ? (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-3 border-y border-border py-3">
            <div>
              <p className="text-xs text-muted-foreground">
                {report.total_minor != null
                  ? `本月已确认净支出（折算为 ${reportingCurrency}）`
                  : `本月折算总额暂不合计（存在未折算外币）`}
              </p>
              <p className="num mt-1 text-xl font-semibold tracking-tight text-foreground" data-testid="today-fx-total">
                {report.total_minor != null ? (
                  <MoneyCell minor={report.total_minor} currency={reportingCurrency} />
                ) : (
                  "—"
                )}
              </p>
            </div>
            <div className="num text-right text-xs text-muted-foreground">
              <p>
                已折算 {report.converted_count} 笔
                {report.unconverted_count > 0 ? ` · 未折算 ${report.unconverted_count} 笔` : ""}
              </p>
              <p className="mt-0.5">
                折算基准 {mmdd(report.conversion_as_of)} {timeHM(report.conversion_as_of)}
              </p>
            </div>
          </div>

          {report.warnings.length > 0 && (
            <ul className="flex flex-col gap-1.5 rounded-lg border border-warning/35 bg-warning-bg px-3 py-2 text-xs text-warning" data-testid="today-fx-warnings">
              {report.warnings.map((w) => (
                <li key={w} className="flex items-start gap-1.5">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span>{formatFxWarning(w)}</span>
                </li>
              ))}
            </ul>
          )}

          {report.items.length > 0 && (
            <div className="max-h-52 overflow-y-auto rounded-lg border border-border bg-background/60">
              <ul className="divide-y divide-border text-xs" data-testid="today-fx-items">
                {report.items.map((item, idx) => {
                  const matchedEntry = item.ref ? entryById.get(item.ref) : undefined;
                  const canSettle = Boolean(matchedEntry && matchedEntry.status !== "voided" && !item.converted);
                  return (
                    <li key={`${item.ref ?? "fx"}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="num font-medium text-foreground">
                            <MoneyCell minor={item.source_minor} currency={item.source_currency} />
                          </span>
                          <span className="text-muted-foreground">→</span>
                          {item.converted && item.target_minor != null ? (
                            <span className="num font-medium text-foreground">
                              <MoneyCell minor={item.target_minor} currency={item.target_currency} />
                            </span>
                          ) : (
                            <span className="text-warning">
                              {item.warning ? formatFxWarning(item.warning) : "未折算"}
                            </span>
                          )}
                        </div>
                        {(item.ref || item.snapshot_id || item.rate_ref) && (
                          <p className="num mt-0.5 truncate text-2xs text-muted-foreground">
                            {[
                              matchedEntry?.merchant_name || item.ref,
                              item.rate_ref,
                              item.snapshot_id,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        )}
                      </div>
                      {canSettle && matchedEntry ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          data-testid={`today-fx-settle-${matchedEntry.entry_id}`}
                          onClick={() => onSettleEntry(matchedEntry)}
                        >
                          补录结算
                        </Button>
                      ) : !item.converted && item.source_currency !== reportingCurrency ? (
                        <a
                          href="#/ledger"
                          className="inline-flex shrink-0 items-center gap-0.5 text-2xs font-medium text-foreground hover:underline"
                        >
                          去账本结算
                          <ChevronRight className="size-3" aria-hidden="true" />
                        </a>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
            <span className="num truncate">
              {report.refs.length > 0 ? `引用快照：${report.refs.join(" · ")}` : "尚未引用外部汇率快照"}
            </span>
            <div className="flex shrink-0 items-center gap-3">
              <a
                href="#/ledger"
                className="inline-flex items-center gap-0.5 font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                去账本按笔结算
                <ChevronRight className="size-3" aria-hidden="true" />
              </a>
              <a
                href="#/settings"
                className="inline-flex items-center gap-0.5 font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                前往设置管理快照
                <ChevronRight className="size-3" aria-hidden="true" />
              </a>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

/**
 * 右栏 V3 本月账页日格 3D 翻面卡（UI-SYSTEM-V3 §2）：
 * - 正面（宣纸）：本月 31 格瓷砖日历（支出分档着色、/ 缺口、\ 未来、今日朱砂下划线），点击任意日直接打开右侧流水检视
 * - 背面（瓷面）：由 lib/coverage-summary 合并后的逻辑来源清单（逐日手工记账折叠为 1 项且永不算滞后）与口径摘要
 * - 完整保留 id="today-coverage-summary" / data-testid="today-coverage-summary" / data-testid="today-rings" 以兼容审计与读屏引用
 */
export function TodayLedgerCalendarCard({ calendar, today, onSelectDate, onOpenFolio }: {
  calendar: ReviewCalendar;
  today: string;
  onSelectDate: (date: string, point?: DailyPoint) => void;
  onOpenFolio: () => void;
}) {
  const [flipped, setFlipped] = useState(false);
  const { masked } = usePrivacy();
  const { month, current, summary, data, loading, error, days, onMonthChange, reload } = calendar;
  const visibleGroups = summary?.groups.slice(0, 4) ?? [];
  const hiddenGroupCount = Math.max(0, (summary?.groups.length ?? 0) - visibleGroups.length);
  if (!month) return <Skeleton className="h-96 rounded-3xl" />;
  return (
    <section id="today-coverage-summary" data-testid="today-coverage-summary" className="ys-month-calendar">
      <div data-testid="today-rings">
        <FlipCard
          flipped={flipped}
          testId="today-calendar-flip-card"
          front={
            <ObjectSurface material="paper" className="ys-linen-spine-edge ys-calendar-face flex h-full flex-col gap-3 p-4">
              <div className="ys-month-tools flex-wrap">
                <MonthControl month={month} current={current} onChange={onMonthChange} label="总览" />
                <button type="button" data-testid="today-calendar-flip-btn" aria-pressed={flipped}
                  disabled={!summary} onClick={() => setFlipped(true)} aria-label="覆盖详情">
                  <FileText size={14} aria-hidden="true" />覆盖详情
                </button>
              </div>
              <div className="ys-cal-stats flex-wrap">
                <span>净支出 <strong>{!data ? "—" : masked ? PRIVACY_MASK_TEXT : money(reviewAmount(data))}</strong></span>
                {summary && (
                  <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-1" data-testid="today-calendar-coverage">
                    <span>已覆盖 {summary.month.covered} / {summary.month.elapsed} 天</span>
                    {summary.lagging.length > 0 && <span className="text-warning">{summary.lagging.length} 个来源待同步</span>}
                  </span>
                )}
              </div>
              <MonthGrid small {...{ days, month, today, onMonthChange, loading, error }} onRetry={reload}
                onSelectDate={date => onSelectDate(date, calendar.points.find(p => p.business_date === date))} />
              <div className="ys-calendar-foot">
                <span>{data && data.totals.missing_fx_count > 0 ? `另有 ${data.totals.missing_fx_count} 笔缺汇率` :
                  summary && (summary.month.gaps ? `${summary.month.gaps} 天未覆盖` :
                    `${data?.totals.entry_count ?? 0} 笔支出及退款`)}</span>
                <button type="button" data-testid="today-open-folio-btn" disabled={!data}
                  className="ys-statement-action" onClick={onOpenFolio}>
                  <BookOpen size={15} aria-hidden="true" />查看月报
                </button>
              </div>
            </ObjectSurface>
          }
          back={!summary ? <Skeleton className="h-80" /> : (
            <ObjectSurface material="porcelain" className="flex h-full flex-col justify-between gap-3 p-4">
              <div className="flex items-center justify-between gap-2 border-b border-border-hairline pb-2.5">
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  <ShieldCheck className="size-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                  来源与口径
                </span>
                <button
                  type="button"
                  data-testid="today-calendar-flip-back-btn"
                  aria-label="返回月历"
                  aria-pressed={flipped}
                  onClick={() => setFlipped(false)}
                  className="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border-hairline bg-card/90 px-2.5 py-0.5 text-2xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <ArrowLeft className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  返回月历
                </button>
              </div>

              {visibleGroups.length === 0 ? (
                <p className="py-3 text-xs text-muted-foreground">还没有接入账单来源，可在设置中导入或开启同步。</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border-hairline text-xs">
                  {visibleGroups.map((g) => (
                    <li key={g.key} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                      <span className="min-w-0 truncate font-medium text-foreground">{g.name}</span>
                      <span className={cn("num shrink-0 text-2xs", g.lagging ? "text-warning" : "text-muted-foreground")}>
                        {g.kind === "manual"
                          ? `已记 ${g.manualDays} 天`
                          : g.lagging && g.until
                            ? `截至 ${mmdd(g.until)} · 滞后 ${g.lagDays} 天`
                            : g.until
                              ? `截至 ${mmdd(g.until)}`
                              : "正常"}
                      </span>
                    </li>
                  ))}
                  {hiddenGroupCount > 0 && (
                    <li className="pt-2 text-2xs text-muted-foreground">另有 {hiddenGroupCount} 个来源</li>
                  )}
                </ul>
              )}

              {(summary.currentGaps.length > 0 || summary.comparisonGaps.length > 0) && (
                <p className="text-2xs leading-relaxed text-muted-foreground">
                  {summary.currentGaps.length > 0
                    ? `本月 ${spanLabel(summary.currentGaps[0]!)} 暂无记录，合计只计已记日期。`
                    : `上月同期 ${spanLabel(summary.comparisonGaps[0]!)} 无记录，暂不计算同比。`}
                </p>
              )}

              <div className="flex items-center justify-between border-t border-border-hairline pt-2.5 text-xs">
                <span className="num text-2xs text-muted-foreground">
                  本月 {summary.month.covered}/{summary.month.elapsed} 天
                </span>
                <a
                  href="#/settings?section=accounts"
                  className="inline-flex min-h-7 items-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  管理来源
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                </a>
              </div>
            </ObjectSurface>)
          }
        />
      </div>
    </section>
  );
}

interface SparkPoint {
  date: string;
  label: string;
  amountMinor: number | null;
  cumAmountMinor: number | null;
  count: number;
  isToday: boolean;
}

/**
 * 日支出图（UI-BEAUTY-V1 §E 反噪点 + 逐日精确下钻，纯原生 SVG）：
 * - too_sparse / sparse / dense+fragmented gaps：走 SparseChart（柱 + 缺口斜线底带 + 文字锚点），消灭锯齿碎线
 * - 连续 dense 无碎片缺口：NativeAreaLineChart（支持日支出/累计切换）+ 点击/键盘 ←→ + Enter 下钻具体业务日流水
 */
function DailySpendPanel({
  points,
  today,
  state,
  coverageSummary,
  onSelectDate,
}: {
  points: DailyPoint[];
  today: string;
  state: TodayState;
  coverageSummary: CoverageSummary;
  onSelectDate: (date: string, point?: DailyPoint) => void;
}) {
  const { masked } = usePrivacy();
  const [lineMode, setLineMode] = useState<"daily" | "cumulative">("daily");
  const [focusIdx, setFocusIdx] = useState(0);

  // 仅统计真正滞后的外部导入/同步源，绝不因逐日手工记账给整月打上滞后斜纹
  const earliestLagEnd = useMemo(() => {
    const ends = coverageSummary.lagging
      .map((g) => g.until)
      .filter((d): d is string => Boolean(d) && today.length > 0 && d! < today)
      .sort();
    return ends[0] ?? null;
  }, [coverageSummary.lagging, today]);

  const sparsePoints = useMemo<SparsePoint[]>(
    () =>
      points.map((p) => ({
        key: p.business_date,
        label: mmdd(p.business_date),
        state: toSparseState(p),
        value: p.state === "observed" && p.amount_minor != null ? p.amount_minor : null,
        note: p.entry_count > 0 ? `${p.entry_count} 笔已确认` : undefined,
        highlight: p.business_date === today,
        partialLag: earliestLagEnd != null && p.business_date > earliestLagEnd && p.business_date <= today && p.state !== "unavailable",
      })),
    [points, today, earliestLagEnd],
  );
  const analysis = useMemo(() => analyzeSparseSeries(sparsePoints), [sparsePoints]);
  const lineRows = useMemo<SparkPoint[]>(
    () =>
      points.map((point) => ({
        date: point.business_date,
        label: mmdd(point.business_date),
        amountMinor: point.state === "observed" && point.amount_minor != null ? point.amount_minor : null,
        cumAmountMinor: point.cumulative_minor ?? null,
        count: point.entry_count,
        isToday: point.business_date === today,
      })),
    [points, today],
  );
  const pointByDate = useMemo(() => new Map(points.map((p) => [p.business_date, p])), [points]);
  const chartSeriesData = useMemo<AreaLinePoint[]>(
    () =>
      lineRows.map((row) => ({
        label: row.label,
        value: lineMode === "cumulative" ? row.cumAmountMinor : row.amountMinor,
        detail: `${row.count} 笔 · 点按查当日`,
      })),
    [lineRows, lineMode],
  );

  useEffect(() => {
    const todayIdx = lineRows.findIndex((r) => r.isToday);
    setFocusIdx(todayIdx >= 0 ? todayIdx : Math.max(0, lineRows.length - 1));
  }, [lineRows.length]);

  if (state === "error") {
    return <p className="py-3 text-xs text-muted-foreground">读取失败，暂不绘制日支出趋势；可点击顶部「重试」重新加载。</p>;
  }
  if (state === "empty" || analysis.observedCount === 0) {
    return (
      <EmptyState
        variant="no_data"
        layout="compact"
        title="还没有日支出 · 导入账单后自动生成"
        description="导入第一份账单并确认后，这里会按日展示支出分布与缺口区间。"
      />
    );
  }

  if (masked) return <p className="py-3 text-sm text-muted-foreground">隐私遮罩已开启，已隐藏每日金额和支出走势。</p>;

  // too_sparse / sparse / 存在缺口或部分来源滞后：使用 SparseChart（含峰值断口标注与逐日点击/键盘下钻）
  if (analysis.tier !== "dense" || analysis.gapCount > 0 || earliestLagEnd != null) {
    return (
      <SparseChart
        points={sparsePoints}
        height={144}
        format={(v) => money(v)}
        compactFormat={(v) => moneyCompact(v)}
        valueLabels="max"
        labelStep={sparsePoints.length > 14 ? 5 : 1}
        ariaLabel="本月每日已确认支出（点击或用方向键加回车查看当日流水）"
        onSelectPoint={(pt) => onSelectDate(pt.key, pointByDate.get(pt.key))}
      />
    );
  }

  const clampedFocusIdx = lineRows.length > 0 ? Math.min(focusIdx, lineRows.length - 1) : 0;
  const focusedPoint = lineRows[clampedFocusIdx];
  const focusedValMinor = focusedPoint
    ? lineMode === "cumulative"
      ? focusedPoint.cumAmountMinor
      : focusedPoint.amountMinor
    : null;
  const formatSafeMoney = (raw: number) => {
    const minor = Math.round(raw);
    return Number.isSafeInteger(minor) ? money(minor) : "—";
  };
  const formatSafeAxis = (raw: number) => {
    const minor = Math.round(raw);
    return Number.isSafeInteger(minor) ? moneyCompact(minor) : "";
  };

  return (
    <div
      data-sparse-tier="dense"
      tabIndex={0}
      role="group"
      aria-label="日支出交互折线图，方向键切换日期，回车查看当日流水"
      onKeyDown={(e) => {
        if (lineRows.length === 0) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault();
          setFocusIdx((cur) => Math.max(0, cur - 1));
        } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          e.preventDefault();
          setFocusIdx((cur) => Math.min(lineRows.length - 1, cur + 1));
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (focusedPoint) onSelectDate(focusedPoint.date, pointByDate.get(focusedPoint.date));
        }
      }}
      className="flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="折线图统计视图">
          {([
            { id: "daily", label: "当日支出" },
            { id: "cumulative", label: "本月累计" },
          ] as const).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={lineMode === opt.id}
              onClick={() => setLineMode(opt.id)}
              className={cn(
                "min-h-6 rounded-sm px-2 text-2xs font-medium transition-colors",
                lineMode === opt.id ? "bg-background text-foreground shadow-sm dark:bg-foreground/15" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="text-2xs text-muted-foreground">点按或 ←→ + Enter 查看当日流水</span>
      </div>
      <div className="w-full min-w-0">
        <NativeAreaLineChart
          data={chartSeriesData}
          curve="linear"
          seriesLabel={lineMode === "cumulative" ? "本月累计" : "当日支出"}
          color="var(--series-accent)"
          height={148}
          showArea
          showGrid
          showZeroLine
          formatValue={formatSafeMoney}
          formatAxisValue={formatSafeAxis}
          onPointClick={(_pt, idx) => {
            const row = lineRows[idx];
            if (row) {
              setFocusIdx(idx);
              onSelectDate(row.date, pointByDate.get(row.date));
            }
          }}
          ariaLabel="本月每日已确认支出趋势图"
        />
      </div>
      {focusedPoint && (
        <ChartFocusBar
          label={`${focusedPoint.label}（${focusedPoint.count} 笔）`}
          value={focusedValMinor != null ? money(focusedValMinor) : "—"}
          index={clampedFocusIdx}
          total={lineRows.length}
          onPrev={() => setFocusIdx((cur) => Math.max(0, cur - 1))}
          onNext={() => setFocusIdx((cur) => Math.min(lineRows.length - 1, cur + 1))}
          onInspect={() => onSelectDate(focusedPoint.date, pointByDate.get(focusedPoint.date))}
        />
      )}
    </div>
  );
}

function RecentEntries({
  rows,
  state,
  selectedEntryId = null,
  onSelect,
}: {
  rows: EntryRow[];
  state: TodayState;
  selectedEntryId?: string | null;
  onSelect: (row: EntryRow) => void;
}) {
  return (
    <section id="today-recent" className="scroll-mt-28 pt-4 max-md:scroll-mt-24" data-testid="today-recent">
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <h2 className="text-base leading-6 font-medium">最近账目</h2>
        <a
          href="#/ledger"
          data-testid="today-recent-all"
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-10 max-md:px-2.5"
        >
          查看全部
          <ChevronRight className="size-3.5" aria-hidden />
        </a>
      </div>
      {state === "error" ? (
        <p className="py-2 text-xs text-negative">最近账目读取失败；可点击顶部「重试」重新加载。</p>
      ) : rows.length === 0 || state === "empty" ? (
        <EmptyState
          variant="no_data"
          layout="compact"
          title="还没有账目 · 导入账单后显示"
          description="最近 8 笔账目会出现在这里，点按可查看来源与口径。"
        />
      ) : (
        <div className="divide-y divide-border">
          {rows.slice(0, 8).map((row) => {
            const isSelected = selectedEntryId === row.entry_id;
            return (
            <button
              type="button"
              key={row.entry_id}
              data-testid="today-entry-row"
              data-selected={isSelected ? "true" : undefined}
              aria-current={isSelected ? "true" : undefined}
              onClick={() => onSelect(row)}
              className={cn(
                "today-entry-row flex min-h-11 w-full items-center gap-2.5 px-2 py-2 text-left transition-colors",
                isSelected && "ys-selected-row",
              )}
            >
              <div className="min-w-0 flex-initial">
                <p className="truncate text-sm font-medium">{row.merchant_name ?? "未知商户"}</p>
                <p className="num truncate text-xs text-muted-foreground">
                  {row.category_name || "未归类"} · {mmdd(row.business_date)} {timeHM(row.occurred_at)}
                </p>
              </div>
              <RowPrint merchant={row.merchant_name} categoryId={row.category_id} />
              {row.status === "voided" ? (
                <StatusBadge status="excluded" label="已作废" compact />
              ) : (
                <StatusBadge status={row.status as EntryStatus} reason={row.pending_reason} compact />
              )}
              <MoneyCell
                minor={hasCnySettlement(row) ? row.settlement_amount_minor! : row.amount_minor}
                currency={hasCnySettlement(row) ? "CNY" : row.currency}
                direction={row.direction as "expense" | "income" | "refund" | "transfer"}
                muted={row.status === "pending" || row.status === "voided"}
                struck={row.status === "excluded" || row.status === "voided"}
                className="min-w-20 text-sm font-medium tabular-nums"
              />
            </button>
          );
          })}
        </div>
      )}
    </section>
  );
}

export default function TodayPage({ quickEntryVersion = 0 }: { quickEntryVersion?: number }) {
  const { info, version, profileId } = useWorkspace();
  const [cashflowHorizon, setCashflowHorizon] = useState<30 | 90>(30);
  const cashflow = useGo(() => Planner.forecastCashflow(cashflowHorizon), [version, cashflowHorizon], { cacheKey: "today.cashflow" });
  // 同一账本新增待核对项，仅重读总览和队列。保留页面、滚动位置和正在查看的日期。
  const today = useGo(() => LedgerEnvelope.today(), [version, quickEntryVersion], { cacheKey: "today.envelope" });
  const onboardingAccounts = useGo(
    () => (info?.dataset ? Accounts.listAccounts({ status: "active" }) : Promise.resolve({ items: [], total: 0 })),
    [version, info?.dataset],
    { cacheKey: "today.onboarding-accounts" },
  );
  const onboardingAgentStatus = useGo(
    () => (info?.dataset ? AgentAuth.status().catch(() => null) : Promise.resolve(null)),
    [version, info?.dataset],
    { cacheKey: "today.onboarding-agent-status" },
  );
  const entries = useGo(() => Ledger.queryEntriesPage({ status: "pending", page_size: 50 }), [version, quickEntryVersion], { cacheKey: "today.pending-page" });
  const valuations = useGo(async () => {
    const balance = await BalanceSheet.snapshot();
    return balance.assets.filter(asset => asset.valuation_status === "stale");
  }, [version, profileId, info?.dataset], { cacheKey: "today.stale-assets" });
  const [createOpen, setCreateOpen] = useState(false);
  const [folioOpen, setFolioOpen] = useState(false);
  const [fxDialogOpen, setFxDialogOpen] = useState(false);
  const [fxDialogPair, setFxDialogPair] = useState<{ base: string; quote: string }>({ base: "USD", quote: "CNY" });
  const [fxReloadTick, setFxReloadTick] = useState(0);
  const [fxReport, setFxReport] = useState<EnvelopeFXConversionReport | null>(null);
  const [fxLoading, setFxLoading] = useState(false);
  const [fxError, setFxError] = useState<Error | null>(null);

  useEffect(() => {
    if (sessionStorage.getItem("yunshu.openCreate") === "1") {
      sessionStorage.removeItem("yunshu.openCreate");
      setCreateOpen(true);
    }
    const onQuickEntry = () => {
      sessionStorage.removeItem("yunshu.openCreate");
      setCreateOpen(true);
    };
    window.addEventListener(EVENT_OPEN_QUICK_ENTRY, onQuickEntry);
    return () => window.removeEventListener(EVENT_OPEN_QUICK_ENTRY, onQuickEntry);
  }, []);
  const [createPrefill, setCreatePrefill] = useState<{
    merchant?: string;
    date?: string;
    categoryId?: string | null;
  } | null>(null);
  const [inspectTarget, setInspectTarget] = useState<EntryRow | null>(null);
  const [editTarget, setEditTarget] = useState<EntryRow | null>(null);
  const [voidTarget, setVoidTarget] = useState<EntryRow | null>(null);
  const [settleTarget, setSettleTarget] = useState<EntryRow | null>(null);
  const [confirmingPendingId, setConfirmingPendingId] = useState<string | null>(null);
  const { masked } = usePrivacy();
  const [feedback, setFeedback] = useState<{ message: string; failed: boolean } | null>(null);
  const setCreateFeedback = (message: string, failed = false) => setFeedback(message ? { message, failed } : null);
  const createFeedback = !feedback ? "" : !masked ? feedback.message
    : feedback.failed ? "确认未完成，请刷新账本核对状态。" : "账本已更新";
  const lastWrite = useRef<{ dataset?: string; result: WriteResult } | null>(null);
  const [detail, setDetail] = useState<{
    title: string;
    date: string;
    isGapDay: boolean;
    dayIndex?: number;
    evidence?: ReactNode;
    evidenceSummary?: string;
    actions?: ReactNode;
  } | null>(null);

  const openCreateModal = (prefill?: { merchant?: string; date?: string; categoryId?: string | null }) => {
    setCreatePrefill(prefill ?? null);
    setCreateOpen(true);
  };

  const month = (today.data?.as_of || info?.as_of)?.slice(0, 7);
  const budget = useGo(() => month ? readBudgetStatus(month) : Promise.resolve(null), [version, month], { cacheKey: "today.budget" });
  const reloadLedger = () => {
    invalidateQueryCache();
    today.reload();
    entries.reload();
    budget.reload();
    setFxReloadTick((n) => n + 1);
  };
  const handleEntryMutated = (result: WriteResult, summary: string) => {
    lastWrite.current = { dataset: info?.dataset, result };
    setCreateFeedback(summary);
    reloadLedger();
  };

  const screen = today.data;
  const data = screen?.data ?? null;
  const state = stateFrom(screen, today.error);
  const isCurrencyMixed = isTodayCurrencyMixed(screen, today.error);
  const asOf = screen?.as_of;
  const error = screen?.error?.message ?? today.error?.message ?? null;
  const coverage = screen?.coverage ?? { covered_days: 0, missing_ranges: [], sources: [] };

  useEffect(() => {
    if (!isCurrencyMixed) {
      setFxReport(null);
      setFxError(null);
      setFxLoading(false);
      return;
    }
    let alive = true;
    setFxLoading(true);
    setFxError(null);
    FX.convertCurrentMonth("CNY").then(
      (env) => {
        if (!alive) return;
        setFxReport(env);
        setFxLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        setFxError(err instanceof Error ? err : new Error(String(err)));
        setFxLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [isCurrencyMixed, version, fxReloadTick]);
  const calendar = useReviewCalendar(asOf, JSON.stringify([info?.dataset, version, fxReloadTick]), true,
    readCalendarLink("review") ?? "");
  const { current, onMonthChange } = calendar;
  useEffect(() => {
    if (!current) return;
    const followLink = () => {
      const issue = readCalendarLink("review", current);
      if (issue) onMonthChange(issue);
      else replaceCalendarLink("review", null);
      setFolioOpen(!!issue);
    };
    followLink();
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, [current, onMonthChange]);
  useEffect(() => {
    if (folioOpen && calendar.month) replaceCalendarLink("review", calendar.month);
  }, [folioOpen, calendar.month]);
  const day = detail?.date;
  // The overview chart can open a current-month day while the calendar is browsing history.
  const dayMonth = day?.slice(0, 7);
  const otherMonth = useLedgerRead(dayMonth && dayMonth !== calendar.month ?
    JSON.stringify(["detail", info?.dataset, version, asOf, fxReloadTick, dayMonth]) : null,
    signal => readMonthReview(dayMonth!, signal));
  const detailReview = dayMonth === calendar.month ? calendar.data : otherMonth.data;
  const selectedReviewDay = detailReview?.days.find(d => d.date === day);
  const detailCutoff = detailReview?.as_of ?? asOf;
  const detailDays = useMemo(() => (detailReview ? reviewDays(detailReview) : data?.daily ?? [])
    .filter(point => point.state !== "future"), [detailReview, data?.daily]);
  const readKey = (input: unknown) => JSON.stringify([info?.dataset, version, asOf, fxReloadTick, input]);
  const dayPage = useLedgerRead(day ? readKey([day, detailCutoff]) : null,
    signal => readLedgerMatches({ from: day, to: day, as_of: detailCutoff }, signal));
  const history = useLedgerRead(createOpen || editTarget ? readKey("form") : null,
    async () => (await Ledger.queryEntriesPage({ page_size: 200, as_of: asOf })).rows);
  const neighbors = useLedgerRead(inspectTarget ? readKey(inspectTarget.entry_id) : null, async signal => {
    const pages = await Promise.all(detailQueries(inspectTarget!).map(q => readLedgerMatches({ ...q, as_of: asOf }, signal)));
    return mergeLedgerRows(...pages);
  });
  const fxIds = fxReport?.data?.items.flatMap(item => !item.converted && item.ref ? [item.ref] : []) ?? [];
  const fxEntries = useLedgerRead(fxIds.length ? readKey(fxIds) : null,
    signal => readLedgerMatches({ entry_ids: fxIds, as_of: asOf }, signal));
  const dayRows = useMergedEntryRows(dayPage.data ?? EMPTY_LEDGER_ROWS, info?.dataset).filter(r => r.business_date === day);
  const baseRows = useMemo(() => mergeLedgerRows(data?.recent_entries ?? [], entries.data?.rows ?? [],
    fxEntries.data ?? [], neighbors.data ?? [], history.data ?? []), [data, entries.data, fxEntries.data, neighbors.data, history.data]);
  const allEntries = useMergedEntryRows(baseRows, info?.dataset);
  const recentRows = useMemo(() => {
    const base = data?.recent_entries ?? [];
    const byId = new Map(allEntries.map((r) => [r.entry_id, r]));
    return base.map((r) => byId.get(r.entry_id) ?? r);
  }, [data?.recent_entries, allEntries]);
  // The queue may reload before the ledger. The committed write also carries the resulting status and revision.
  const receiptStatus = (id: string) => {
    const write = lastWrite.current;
    const candidates = [allEntries.find((row) => row.entry_id === id), data?.recent_entries.find((row) => row.entry_id === id),
      write && write.dataset === info?.dataset && write.result.entry_id === id ? write.result : undefined];
    let latest: Pick<EntryRow, "status" | "revision"> | undefined;
    for (const row of candidates) {
      if (row && (!latest || row.revision >= latest.revision)) latest = row;
    }
    return latest?.status;
  };
  const mergedData = useMemo<LedgerTodayPayload | null>(() => {
    if (!data) return null;
    const pending = mergePendingQueue(data.pending, allEntries, EMPTY_LEDGER_ROWS);
    return pending === data.pending ? data : { ...data, pending };
  }, [data, allEntries]);
  const onboarding = deriveTodayOnboarding({
    ready: Boolean(info && data && !today.loading),
    todayState: state,
    confirmedCount: data?.confirmed_count ?? 0,
    pendingCount: data?.pending.count ?? 0,
  });
  const todayYmd = asOf?.slice(0, 10) ?? "";
  const coverageSummary = useMemo(
    () => summarizeCoverage({ coverage, asOf, daily: data?.daily }),
    [coverage, asOf, data?.daily],
  );
  const hasFullGap = coverageSummary.month.gaps > 0;
  const hasPartialLag = coverageSummary.lagging.length > 0;
  const dailySubtitle = hasFullGap
    ? "按日统计 · 斜线表示未覆盖日，点按查明细"
    : hasPartialLag
      ? "按日统计 · 琥珀斜线表示部分来源待同步"
      : "按日统计 · 点按柱条查看当日明细";

  const observedDailyPoints = useMemo(
    () => detailDays.filter((p) => p.state === "observed" && p.amount_minor != null),
    [detailDays],
  );
  const dailyAvgMinor = useMemo(() => {
    if (observedDailyPoints.length === 0) return null;
    const sum = observedDailyPoints.reduce((acc, p) => acc + (p.amount_minor ?? 0), 0);
    return Math.round(sum / observedDailyPoints.length);
  }, [observedDailyPoints]);

  const openEntryDetail = (row: EntryRow) => setInspectTarget(row);

  const pendingPreviewRows = useMemo<PendingPreviewRow[]>(() => {
    const items = mergedData?.pending.items ?? [];
    return items.slice(0, 7).map((item) => ({
      entry_id: item.entry_id,
      merchant_name: item.merchant_name,
      category_name: item.category_name,
      amount_minor: hasCnySettlement(item) ? item.settlement_amount_minor! : item.amount_minor,
      currency: hasCnySettlement(item) ? "CNY" : item.currency,
      direction: item.direction,
      occurred_on: item.business_date,
    }));
  }, [mergedData?.pending.items]);

  const openPendingLedger = () => {
    location.hash = "/ledger?pending=1";
  };

  const handleInspectPending = (entryId: string) => {
    const row =
      mergedData?.pending.items.find((item) => item.entry_id === entryId) ??
      allEntries.find((item) => item.entry_id === entryId);
    if (row) {
      openEntryDetail(row);
    } else {
      openPendingLedger();
    }
  };

  const handleConfirmPending = async (entryId: string) => {
    if (confirmingPendingId || receiptStatus(entryId) === "confirmed") return;
    const row =
      mergedData?.pending.items.find((item) => item.entry_id === entryId) ??
      allEntries.find((item) => item.entry_id === entryId);
    if (!row || row.status !== "pending") return;
    setConfirmingPendingId(entryId);
    try {
      const results = await confirmEntries(
        [row.entry_id],
        {
          idempotency_key: generateIdempotencyKey("confirm"),
          expected_revisions: { [row.entry_id]: row.revision },
          reason: "总览核对卡片快捷确认入账",
        },
        { dataset: info?.dataset, allRows: allEntries },
      );
      const first = results[0];
      if (!first || first.entry_id !== row.entry_id || first.status !== "confirmed") {
        setCreateFeedback("未收到确认回执，请刷新账本核对状态。", true);
        return;
      }
      handleEntryMutated(first, `已确认「${row.merchant_name ?? "未知商户"}」入账`);
    } catch (err) {
      setCreateFeedback(parseEntryApiError(err).message, true);
    } finally {
      setConfirmingPendingId((cur) => (cur === entryId ? null : cur));
    }
  };

  const openDayDetail = (date: string, point?: DailyPoint) => {
    const inCalendar = date.slice(0, 7) === calendar.month && calendar.data;
    const dailyList = (inCalendar ? calendar.points : data?.daily ?? []).filter(p => p.state !== "future");
    const dateCoverage = inCalendar ? inCalendar.coverage : coverage;
    const dayIndex = dailyList.findIndex((p) => p.business_date === date);
    const covered = date.length > 0 && isBusinessDateCovered(date, dateCoverage);
    const isGapDay = point?.state === "gap" || point?.state === "unavailable" || !covered;
    setDetail({
      title: date || "每日分析",
      dayIndex: dayIndex >= 0 ? dayIndex : undefined,
      date,
      isGapDay,
      evidenceSummary: isGapDay
        ? `覆盖核验 · ${date} 存在来源缺口`
        : `覆盖核验 · 本月已覆盖 ${dateCoverage.covered_days} 天`,
      evidence: (
        <p className="text-xs text-muted-foreground">
          {dateCoverage.covered_days > 0
            ? `统计基准：${date} 北京时间，本月累计覆盖 ${dateCoverage.covered_days} 个业务日。`
            : "当前尚未接入外部账单来源。"}
        </p>
      ),
      actions: (
        <div className="flex w-full items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="max-md:h-10"
              onClick={() => {
                setDetail(null);
                openCreateModal({ date });
              }}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              补记该日一笔
            </Button>
            <Button size="sm" variant="ghost" className="max-md:h-10" onClick={() => (location.hash = `/ledger?date=${date}`)}>
              查看当日流水
            </Button>
          </div>
          <Button size="sm" variant="ghost" className="max-md:h-10" onClick={() => setDetail(null)}>
            关闭
          </Button>
        </div>
      ),
    });
  };

  const mobile = useIsMobile();
  const pendingCount = mergedData?.pending.count ?? 0;
  const staleValuationCount = valuations.data?.length ?? 0;
  const syncGap = hasFullGap && coverageSummary.groups.some(group => group.kind === "feed");
  const showTopNotice = !onboarding.visible && state !== "error" && state !== "empty" &&
    (pendingCount > 0 || staleValuationCount > 0 || hasPartialLag || syncGap);
  const noticeTitle = pendingCount > 0
    ? `有 ${pendingCount} 笔账目待核对`
    : staleValuationCount > 0
      ? `${staleValuationCount} 项资产估值已过期`
      : hasPartialLag
        ? `${coverageSummary.lagging.length} 个来源同步滞后`
        : coverageSummary.headline;
  const noticePoints: string[] = [];
  if (pendingCount > 0 && staleValuationCount > 0) {
    noticePoints.push(`${staleValuationCount} 项估值待更新`);
  }
  if (hasPartialLag) {
    for (const group of coverageSummary.lagging.slice(0, 2)) {
      noticePoints.push(group.until ? `${group.name}至 ${mmdd(group.until)}` : `${group.name}待同步`);
    }
  } else if (syncGap) {
    for (const span of coverageSummary.currentGaps.slice(0, 2)) {
      noticePoints.push(`${spanLabel(span)} 未覆盖`);
    }
  }
  const noticeAction = pendingCount > 0
    ? { href: "#/ledger?pending=1", label: "去核对" }
    : staleValuationCount > 0
      ? { href: "#/accounts", label: "查看资产" }
      : { href: "#/settings?section=accounts", label: "看来源" };

  if (today.loading && !today.data) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  return (
    <div className="today-page grid min-w-0 gap-4" data-testid="today-workbench" data-state={state}>
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="today-live-region">
        {createFeedback}
      </div>
      {createFeedback && (
        <div
          role={feedback?.failed ? "alert" : "status"}
          data-testid="today-create-feedback"
          className={cn(
            "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
            feedback?.failed ? "border-negative/35 bg-negative-bg text-negative" : "border-positive/35 bg-positive-bg text-positive",
          )}
        >
          <span className="font-medium text-foreground">{createFeedback}</span>
          <Button type="button" size="xs" variant="ghost" onClick={() => setCreateFeedback("")}>
            知道了
          </Button>
        </div>
      )}
      {info && onboarding.visible && !onboardingAccounts.loading && !onboardingAccounts.error && (
        <RealLedgerOnboardingCard
          accountsCount={onboardingAccounts.data?.total ?? onboardingAccounts.data?.items.length ?? 0}
          entriesCount={info.datasets.find((d) => d.key === "real")?.entry_count ?? allEntries.length}
          agentKeysCount={(onboardingAgentStatus.data?.keys ?? []).filter((k) => k.status === "active").length}
          onNavigateAgents={() => {
            window.location.hash = "#/agents?tab=keys";
          }}
          onOpenImport={() => {
            sessionStorage.setItem("yunshu.openImport", "1");
            window.location.hash = "#/ledger";
          }}
          onOpenNewAccount={() => {
            sessionStorage.setItem("yunshu.openAccountWizard", "1");
            window.location.hash = "#/accounts";
          }}
          onCreateEntry={() => openCreateModal()}
        />
      )}
      {onboarding.visible ? (
        <TodayOnboarding
          model={onboarding}
        />
      ) : isCurrencyMixed ? (
        <MultiCurrencyTodayCard
          envelope={fxReport}
          loading={fxLoading}
          error={fxError}
          allEntries={allEntries}
          onRetry={() => {
            today.reload();
            setFxReloadTick((n) => n + 1);
          }}
          onOpenRecordDialog={(base = "USD", quote = "CNY") => {
            setFxDialogPair({ base, quote });
            setFxDialogOpen(true);
          }}
          onSettleEntry={(row) => setSettleTarget(row)}
        />
      ) : (
        <CoverageSummaryBanner state={state} error={error} onRetry={today.reload} />
      )}
      <div className="today-split">
        <TodayOverview
          key={info?.dataset}
          issue={{ revision: readKey("summary"), cutoff: asOf, currentReview: calendar.data }}
          data={mergedData}
          state={state}
          coverage={coverage}
          coverageSummary={coverageSummary}
          onOpenFolio={() => { calendar.onMonthChange(""); setFolioOpen(true); }}
          onSelectDate={openDayDetail}
          onReview={openPendingLedger}
          receiptStatus={receiptStatus}
          pendingRows={pendingPreviewRows}
          onInspectPending={handleInspectPending}
          onConfirmPending={handleConfirmPending}
          confirmingId={confirmingPendingId}
        />
        <div className="ys-today-tools">
          {showTopNotice && (
            <Notice
              tone="warning"
              title={noticeTitle}
              points={mobile ? undefined : noticePoints}
              testId="today-personal-brief-strip"
              dismissible
              dismissKey={`today-brief:${info?.dataset ?? "default"}`}
              detail={mobile && (
                <div className="grid gap-1 text-xs">
                  {noticePoints.map((point, i) => <p key={i}>{point}</p>)}
                  <a className="inline-flex min-h-11 items-center font-medium text-primary" href={noticeAction.href}>
                    {noticeAction.label}<ChevronRight className="size-3" aria-hidden="true" />
                  </a>
                </div>
              )}
              action={!mobile && (
                <a href={noticeAction.href} className="inline-flex shrink-0 items-center gap-0.5 rounded-sm px-1.5 text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                  {noticeAction.label}<ChevronRight className="size-3" aria-hidden="true" />
                </a>
              )}
            />
          )}
          {budget.error ? <div role="alert" className="flex items-center gap-2 text-xs text-muted-foreground">
            {formatUserError(budget.error, "读取本月预算").title}<Button variant="outline" size="xs" onClick={budget.reload}>重试</Button>
          </div> : month && !budget.loading && <BudgetProgressStrip report={budget.data} onConfigure={() => {
            sessionStorage.setItem("yunshu.categoriesTab", "manage");
            sessionStorage.setItem("yunshu.openBudget", "1");
            location.hash = "/categories";
          }} />}
        </div>
        <div className="today-main">
          <RecentEntries rows={recentRows} state={state} selectedEntryId={inspectTarget?.entry_id ?? null} onSelect={openEntryDetail} />
          <section
            id="today-trend"
            className="today-block scroll-mt-28 max-md:scroll-mt-24"
            data-testid="today-sparkline"
            aria-describedby={state !== "complete" ? "today-coverage-summary" : undefined}
          >
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <div>
                <h2 className="text-base leading-6 font-medium">日支出</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">{dailySubtitle}</p>
              </div>
            </div>
            <DailySpendPanel
              points={data?.daily ?? []}
              today={todayYmd}
              state={state}
              coverageSummary={coverageSummary}
              onSelectDate={openDayDetail}
            />
          </section>
          <CashflowRunwayStrip
            envelope={cashflow.data}
            horizonDays={cashflowHorizon}
            onChangeHorizon={setCashflowHorizon}
          />
        </div>
        <aside id="today-todo" className="today-side scroll-mt-24">
          <TodayLedgerCalendarCard calendar={calendar} today={todayYmd}
            onSelectDate={openDayDetail} onOpenFolio={() => setFolioOpen(true)} />
        </aside>
      </div>
      {history.error && <Button variant="outline" onClick={history.reload}>读取账本失败 · 重试</Button>}
      <EntryFormDialog
        mode="create"
        open={createOpen && !!history.data}
        onClose={() => {
          setCreateOpen(false);
          setCreatePrefill(null);
        }}
        existingRows={allEntries}
        onSuccess={handleEntryMutated}
        initialMerchant={createPrefill?.merchant}
        initialDate={createPrefill?.date}
        initialCategoryId={createPrefill?.categoryId}
      />
      <EntryFormDialog
        mode="edit"
        open={editTarget != null && !!history.data}
        entry={editTarget}
        onClose={() => setEditTarget(null)}
        existingRows={allEntries}
        onSuccess={handleEntryMutated}
        onRefreshRequested={reloadLedger}
      />
      <EntryVoidDialog
        open={voidTarget != null}
        entry={voidTarget}
        allRows={allEntries}
        onClose={() => setVoidTarget(null)}
        onVoided={handleEntryMutated}
        onRefreshRequested={reloadLedger}
      />
      <EntryDetailDrawer
        row={inspectTarget}
        allRows={allEntries}
        onClose={() => setInspectTarget(null)}
        onSelectEntry={(next) => setInspectTarget(next)}
        onEdit={(row) => setEditTarget(row)}
        onVoid={(row) => setVoidTarget(row)}
        onMutated={handleEntryMutated}
        onCreateSimilar={(row) =>
          openCreateModal({
            merchant: row.merchant_name ?? undefined,
            categoryId: row.category_id,
          })
        }
      />
      <ChartDetailSheet
        open={detail != null}
        onClose={() => setDetail(null)}
        className="ys-day-inspector"
        hideCollector
        title={detail?.title ?? ""}
        subtitle={dayPage.data && detail ? (dayRows.length ? dayRows.length + " 笔记录 · " : "") +
          (detail.isGapDay ? "部分来源未覆盖" : (dayMonth === calendar.month && calendar.summary || coverageSummary).lagging.some(g => g.until && g.until < detail.date)
            ? "部分来源待同步" : "来源覆盖完整") : undefined}
        evidence={detail?.evidence}
        evidenceSummary={detail?.evidenceSummary}
        actions={detail?.actions}
        navigation={
          detail?.dayIndex != null && detailDays.length > 1
            ? {
                index: detail.dayIndex,
                total: detailDays.length,
                prevLabel: "上一天",
                nextLabel: "下一天",
                onPrev: () => {
                  const prev = detailDays[Math.max(0, detail.dayIndex! - 1)];
                  if (prev) openDayDetail(prev.business_date, prev);
                },
                onNext: () => {
                  const next = detailDays[Math.min(detailDays.length - 1, detail.dayIndex! + 1)];
                  if (next) openDayDetail(next.business_date, next);
                },
              }
            : undefined
        }
      >
        {dayPage.error ? <Button variant="outline" onClick={dayPage.reload}>读取当日流水失败 · 重试</Button>
          : dayPage.data && detail ? <>
            <DayReceiptButton date={detail.date} rows={dayRows} cutoff={detailCutoff} day={selectedReviewDay} />
            <DayDetailPanel reviewDay={selectedReviewDay} date={detail.date} allRows={dayRows} dailyAvgMinor={dailyAvgMinor}
            isGapDay={detail.isGapDay} onSelectEntry={row => { setDetail(null); setInspectTarget(row); }} /></>
          : <p role="status">正在读取当日流水…</p>}
      </ChartDetailSheet>
      <FxSnapshotDialog
        open={fxDialogOpen}
        onClose={() => setFxDialogOpen(false)}
        initialBaseCurrency={fxDialogPair.base}
        initialQuoteCurrency={fxDialogPair.quote}
        onSuccess={(_res, summary) => {
          setCreateFeedback(summary);
          reloadLedger();
        }}
      />
      <EntrySettlementDialog
        open={settleTarget != null}
        entry={settleTarget}
        allRows={allEntries}
        onClose={() => setSettleTarget(null)}
        onSettled={(_res, summary) => {
          setCreateFeedback(summary);
          reloadLedger();
        }}
      />
      {folioOpen && <MonthlyReviewReader calendar={calendar} currentBudget={budget.data ?? null}
        onOpenChange={open => {
          if (!open) replaceCalendarLink("review", null);
          setFolioOpen(open);
        }} />}
    </div>
  );
}
