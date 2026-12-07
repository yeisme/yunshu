import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, ArrowRightLeft, Check, ChevronRight, Clock3, FileUp, ListChecks, Minus, Plus, RefreshCw, TrendingDown, TrendingUp, Wallet, type LucideIcon } from "lucide-react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { FxSnapshotDialog } from "@/components/yunshu/FxSnapshotDialog";
import { PageToolbar } from "@/components/yunshu/PageToolbar";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { AnimatedAmount, useExitGhosts } from "@/components/yunshu/motion";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { CashflowRunwayStrip } from "@/components/yunshu/CashflowRunwayStrip";
import { BudgetProgressStrip, readBudgetStatus } from "@/components/yunshu/budget/BudgetProgressStrip";
import { ChartFocusBar } from "@/components/yunshu/charts/shared";
import { DayDetailPanel } from "@/components/yunshu/sidebar/DrilldownAnalyticsPanels";
import {
  EntryDetailDrawer,
  EntryFormDialog,
  EntrySettlementDialog,
  EntryVoidDialog,
  useMergedEntryRows,
  usePreviewCreatedEntries,
} from "@/components/yunshu/entry";
import { TodayOnboarding } from "@/components/yunshu/onboarding";
import { analyzeSparseSeries, SparseChart, type SparsePoint, type SparseState } from "@/components/yunshu/SparseChart";
import {
  FX,
  Ledger,
  LedgerEnvelope,
  Planner,
  BalanceSheet,
  type Coverage,
  type DailyPoint,
  type EntryRow,
  type EnvelopeFXConversionReport,
  type EnvelopeLedgerTodayPayload,
  type LedgerTodayPayload,
  type ReviewPayload,
  type WriteResult,
} from "@/mygo";
import { detailQueries, EMPTY_LEDGER_ROWS, mergeLedgerRows, readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { useGo, useWorkspace } from "@/lib/go";
import { usePageAnchors, type PageAnchorItem } from "@/lib/page-anchors";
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
import { formatDailyAmount, formatKpiAmount, isBusinessDateCovered } from "@/lib/today-zero";
import { paceVerdict, pendingSummary, type PaceTone, type PaceVerdict } from "@/lib/today-pace";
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

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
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
        id="today-coverage-summary"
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
      id="today-coverage-summary"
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
      id="today-coverage-summary"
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
                  "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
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
            原账目币种与原始金额保持不变；可录入当日汇率快照统一折算，或点击未折算条目单独补录人民币实付结算。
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
                          <p className="num mt-0.5 truncate text-[11px] text-muted-foreground">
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
                          className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-foreground hover:underline"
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

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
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

/** 右栏顶部摘要：唯一一处点名滞后来源与缺口区间，与下方覆盖环、待处理队列组成单一纵向节奏。 */
function RightRailSummary({
  state,
  coverage,
  asOf,
}: {
  state: TodayState;
  coverage: Coverage;
  asOf?: string;
}) {
  const asOfDate = asOf?.slice(0, 10) ?? "";
  if (state === "partial") {
    const lagging = coverage.sources.filter(
      (s) => s.coverage_end != null && asOfDate.length > 0 && s.coverage_end < asOfDate,
    );
    const range = coverage.missing_ranges[0];
    const laggingText = lagging
      .map((s) => {
        const end = s.coverage_end ?? "";
        const next = end ? new Date(Date.parse(`${end}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) : "";
        return next && asOfDate
          ? `${s.name}覆盖至 ${mmdd(end)}（${mmdd(next)} 至 ${mmdd(asOfDate)} 未覆盖）`
          : `${s.name}覆盖至 ${mmdd(end)}`;
      })
      .join("、");
    const gapSummary = range
      ? `${lagging.length ? `${lagging.map((s) => `${s.name}至 ${mmdd(s.coverage_end ?? "")}`).join("、")}；` : ""}${mmdd(range.from)} 至 ${mmdd(range.to)} 未覆盖`
      : laggingText || "部分来源存在覆盖缺口";

    return (
      <div
        id="today-coverage-summary"
        role="status"
        aria-live="polite"
        data-state="partial"
        data-testid="today-coverage-summary"
        className="pb-3.5"
      >
        <div className="rounded-lg border border-warning/35 bg-[var(--state-warning-bg)] px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-medium text-warning">
              <span className="hatch size-3 shrink-0 rounded-[2px] border border-warning/50" aria-hidden />
              {range ? "存在缺口" : "来源滞后"}
            </span>
            <a
              href="#/settings"
              className="inline-flex min-h-6 items-center gap-0.5 rounded px-1 text-xs font-medium text-warning hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              看来源
              <ChevronRight className="size-3" aria-hidden />
            </a>
          </div>
          <p className="mt-1 leading-relaxed text-foreground/85">
            {gapSummary}，本月合计不含缺口日，不补 0。
          </p>
        </div>
      </div>
    );
  }

  if (state === "complete") {
    return (
      <div className="flex items-center justify-between gap-2 pb-3.5 text-xs text-muted-foreground">
        <span className="num truncate">
          {coverage.sources.length > 0
            ? `来源 ${coverage.sources.length}/${coverage.sources.length} 正常 · 截至 ${asOfDate ? mmdd(asOfDate) : "今日"}`
            : "本地账本正常"}
        </span>
        <a
          href="#/settings"
          className="inline-flex min-h-6 shrink-0 items-center gap-0.5 rounded px-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          看来源
          <ChevronRight className="size-3" aria-hidden />
        </a>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-2 pb-3.5 text-xs text-muted-foreground">
      <span>{state === "error" ? "来源状态读取失败" : "尚未接入数据来源"}</span>
      <a
        href="#/settings"
        className="inline-flex min-h-6 shrink-0 items-center gap-0.5 rounded px-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        去设置
        <ChevronRight className="size-3" aria-hidden />
      </a>
    </div>
  );
}

function Metric({
  label,
  value,
  note,
  icon: Icon,
  state,
  primary,
  sensitive,
  attention,
  conclusion,
  className,
}: {
  label: string;
  value: ReactNode;
  note: string;
  icon: LucideIcon;
  state: TodayState;
  primary?: boolean;
  sensitive?: boolean;
  /** 标签旁的琥珀色提示点：有需要处理的事项（例如待核对账目） */
  attention?: boolean;
  /** 取代注脚的一行结论（主指标的「与上月同期比」判断） */
  conclusion?: ReactNode;
  className?: string;
}) {
  const { masked } = usePrivacy();
  const displayValue = masked && sensitive && state !== "empty" && state !== "error" ? PRIVACY_MASK_TEXT : value;
  return (
    <div
      className={cn(
        "min-w-0 flex-1 px-4 py-3 first:pl-0 last:pr-0",
        // 手机（< sm）：次要指标改成「左 标签+注脚 / 右 数值」的一行（iOS 设置列表式），三行合计比纵向堆叠矮近 40%，
        // 首屏就能看到日支出图；主指标仍是整宽大数字。≥ sm 沿用原来的 2×2 格，桌面不变。
        !primary && "max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-3 max-sm:py-2.5",
        className,
      )}
    >
      <div className={cn("flex items-center gap-1.5 text-sm text-muted-foreground", !primary && "max-sm:col-start-1 max-sm:row-start-1")}>
        <Icon className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden />
        <span className="truncate">{label}</span>
        {attention && <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />}
      </div>
      <div
        className={cn(
          "num mt-1 truncate font-semibold tracking-tight transition-opacity duration-150",
          primary ? "text-[30px] leading-9" : "text-xl leading-7",
          !primary && "max-sm:col-start-2 max-sm:row-span-2 max-sm:row-start-1 max-sm:mt-0 max-sm:text-right max-sm:whitespace-nowrap",
          state === "error" && "text-muted-foreground",
        )}
      >
        {displayValue}
      </div>
      {conclusion ?? (
        <div className={cn("mt-0.5 truncate text-xs text-muted-foreground", !primary && "max-sm:col-start-1 max-sm:row-start-2 max-sm:whitespace-normal")}>
          {note}
        </div>
      )}
    </div>
  );
}

const PACE_STYLE: Record<PaceTone, { cls: string; Icon: LucideIcon }> = {
  positive: { cls: "text-positive", Icon: TrendingDown },
  neutral: { cls: "text-foreground", Icon: Minus },
  caution: { cls: "text-warning", Icon: TrendingUp },
  alert: { cls: "text-negative", Icon: TrendingUp },
  unknown: { cls: "text-muted-foreground", Icon: Minus },
};

/**
 * 「本月还好吗？」一行结论：先给带语气色的判断（比上月同期多/少 x%），再给判断依据的事实，
 * 窄屏自动换行而不是截断。金额在隐私遮罩下由 paceVerdict 去掉，只留百分比。
 */
function PaceLine({ verdict }: { verdict: PaceVerdict }) {
  const { cls, Icon } = PACE_STYLE[verdict.tone];
  return (
    <p
      className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
      data-testid="today-pace-verdict"
      data-tone={verdict.tone}
    >
      <span className={cn("inline-flex shrink-0 items-center gap-1 font-medium", cls)}>
        <Icon className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        {verdict.headline}
      </span>
      {verdict.detail && <span className="num min-w-0 text-muted-foreground">{verdict.detail}</span>}
    </p>
  );
}

function KpiStrip({
  data,
  state,
  asOf,
  missingRanges,
  coverage,
}: {
  data: LedgerTodayPayload | null;
  state: TodayState;
  asOf?: string;
  missingRanges: Coverage["missing_ranges"];
  coverage: Coverage;
}) {
  const todayDate = asOf?.slice(0, 10) ?? "";
  const today = data?.daily.find((point) => point.business_date === todayDate);
  const todayCovered = todayDate.length > 0 && isBusinessDateCovered(todayDate, coverage);
  const mtdUnknown = data?.mtd.total_minor == null;
  const mtdDisplay = formatKpiAmount(data?.mtd.total_minor, state, missingRanges.length > 0, data?.mtd.currency);
  const todayValue = state === "empty" || state === "error" ? "—" : formatDailyAmount(today, todayCovered);
  const todayNote =
    today?.state === "no_record" && todayCovered
      ? "来源已覆盖，今天为 0"
      : !todayCovered && todayDate
        ? "今天来源未覆盖，非 0"
        : "业务日支出";
  const { masked } = usePrivacy();
  const readable = state !== "empty" && state !== "error";
  const pace = paceVerdict(data?.comparison, {
    available: readable && !mtdUnknown,
    hasCoverageGap: missingRanges.length > 0,
    currency: data?.mtd.currency,
    hideAmounts: masked,
  });
  const pending = pendingSummary(data?.pending, readable, { currency: data?.mtd.currency, hideAmounts: masked });

  return (
    <div
      className="border-b border-border"
      data-testid="today-kpi-strip"
      aria-describedby={state !== "complete" ? "today-coverage-summary" : undefined}
    >
      <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-y-0">
        <Metric
          primary
          label="本月已确认支出"
          value={readable ? <AnimatedAmount split="kpi" minor={data?.mtd.total_minor} currency={data?.mtd.currency} /> : "—"}
          note={mtdDisplay.note ?? "暂无已确认支出"}
          conclusion={readable && !mtdUnknown ? <PaceLine verdict={pace} /> : undefined}
          icon={Wallet}
          state={state}
          className="px-0 sm:border-b sm:border-border sm:pr-5"
        />
        <Metric
          sensitive
          label="今日已确认"
          value={todayValue}
          note={todayNote}
          icon={Clock3}
          state={state}
          className="px-0 sm:border-b sm:border-l sm:border-border sm:pl-5"
        />
        <Metric
          label="待确认"
          value={pending.value}
          note={pending.note}
          attention={pending.waiting}
          icon={ListChecks}
          state={state}
          className="px-0 sm:pr-5"
        />
        <Metric
          label="已确认笔数"
          value={state === "empty" || state === "error" ? "—" : `${data?.confirmed_count ?? 0} 笔`}
          note="来源已确认的账目"
          icon={Check}
          state={state}
          className="px-0 sm:border-l sm:border-border sm:pl-5"
        />
      </div>
    </div>
  );
}

interface SparkPoint {
  date: string;
  label: string;
  amount: number | null;
  cumAmount: number | null;
  count: number;
  isToday: boolean;
}

/**
 * 日支出图（UI-BEAUTY-V1 §E 反噪点 + 逐日精确下钻）：
 * - too_sparse / sparse / dense+fragmented gaps：走 SparseChart（柱 + 缺口斜线底带 + 文字锚点），消灭锯齿碎线
 * - 连续 dense 无碎片缺口：折线（支持日支出/累计切换）+ 点击/键盘 ←→ + Enter 下钻具体业务日流水
 */
function DailySpendPanel({
  points,
  today,
  state,
  coverage,
  reducedMotion,
  onSelectDate,
}: {
  points: DailyPoint[];
  today: string;
  state: TodayState;
  coverage: Coverage;
  reducedMotion: boolean;
  onSelectDate: (date: string, point?: DailyPoint) => void;
}) {
  const [lineMode, setLineMode] = useState<"daily" | "cumulative">("daily");
  const [focusIdx, setFocusIdx] = useState(0);

  const earliestLagEnd = useMemo(() => {
    const ends = coverage.sources
      .map((s) => s.coverage_end)
      .filter((d): d is string => Boolean(d) && today.length > 0 && d! < today)
      .sort();
    return ends[0] ?? null;
  }, [coverage.sources, today]);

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
        amount: point.state === "observed" && point.amount_minor != null ? point.amount_minor / 100 : null,
        cumAmount: point.cumulative_minor != null ? point.cumulative_minor / 100 : null,
        count: point.entry_count,
        isToday: point.business_date === today,
      })),
    [points, today],
  );
  const pointByDate = useMemo(() => new Map(points.map((p) => [p.business_date, p])), [points]);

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
  const activeKey = lineMode === "cumulative" ? "cumAmount" : "amount";
  const focusedValMinor = focusedPoint
    ? lineMode === "cumulative"
      ? focusedPoint.cumAmount != null
        ? Math.round(focusedPoint.cumAmount * 100)
        : null
      : focusedPoint.amount != null
        ? Math.round(focusedPoint.amount * 100)
        : null
    : null;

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
                "min-h-6 rounded-sm px-2 text-[11px] font-medium transition-colors",
                lineMode === opt.id ? "bg-background text-foreground shadow-sm dark:bg-foreground/15" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="text-[11px] text-muted-foreground">单位：元 · ←→ + Enter 查看当日流水</span>
      </div>
      <div className="h-32 w-full min-w-0" aria-label="日支出折线图">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={lineRows}
            margin={{ top: 10, right: 8, left: 8, bottom: 2 }}
            onClick={(chartState) => {
              const payload = (chartState as { activePayload?: Array<{ payload?: SparkPoint }> } | null)?.activePayload?.[0]?.payload;
              if (payload) {
                const idx = lineRows.findIndex((r) => r.date === payload.date);
                if (idx >= 0) setFocusIdx(idx);
                onSelectDate(payload.date, pointByDate.get(payload.date));
              }
            }}
          >
            <XAxis dataKey="label" hide />
            <YAxis hide domain={[0, "auto"]} />
            <Tooltip
              cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const point = active && (payload?.[0]?.payload as SparkPoint | undefined);
                if (!point) return null;
                const val = lineMode === "cumulative" ? point.cumAmount : point.amount;
                if (val == null) return null;
                return (
                  <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs shadow-sm">
                    <span className="num font-medium">
                      {point.label} · {lineMode === "cumulative" ? "累计 " : ""}{money(Math.round(val * 100))}
                    </span>
                    <span className="ml-2 text-muted-foreground">{point.count} 笔 · 点按查当日</span>
                  </div>
                );
              }}
            />
            <Line
              dataKey={activeKey}
              type="linear"
              stroke="var(--series-accent)"
              strokeWidth={1.75}
              connectNulls={false}
              isAnimationActive={!reducedMotion}
              animationDuration={180}
              dot={(point: { cx?: number; cy?: number; index?: number; payload?: SparkPoint }) => {
                const val = lineMode === "cumulative" ? point.payload?.cumAmount : point.payload?.amount;
                const isFocused = point.index === clampedFocusIdx;
                return val != null && point.cx != null && point.cy != null ? (
                  <circle
                    key={point.payload?.date ?? point.index}
                    cx={point.cx}
                    cy={point.cy}
                    r={isFocused ? 4.5 : point.payload?.isToday ? 3.5 : 2.5}
                    fill="var(--series-accent)"
                    stroke="var(--background)"
                    strokeWidth={1.5}
                  />
                ) : (
                  <g key={point.index} />
                );
              }}
            />
          </LineChart>
        </ResponsiveContainer>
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

/** 拆解覆盖环矛盾（Audit Issue #1）：圆环只表达业务日覆盖比例，来源计数简明一行；具体缺口原因由顶部摘要承担，不重复刷屏。 */
function CoverageRing({
  coverage,
  state,
  asOf,
  missingRanges,
  reducedMotion,
}: {
  coverage: Coverage;
  state: TodayState;
  asOf?: string;
  missingRanges: Coverage["missing_ranges"];
  reducedMotion: boolean;
}) {
  const missingDays = missingRanges.reduce((total, range) => {
    const from = Date.parse(`${range.from}T00:00:00Z`);
    const to = Date.parse(`${range.to}T00:00:00Z`);
    return total + (Number.isFinite(from) && Number.isFinite(to) ? Math.floor((to - from) / 86400000) + 1 : 0);
  }, 0);
  const totalDays = coverage.covered_days + missingDays;
  const available = coverage.sources.length > 0 && totalDays > 0;
  const value = available ? coverage.covered_days / totalDays : null;
  const asOfDate = asOf?.slice(0, 10) ?? "";
  const laggingCount = coverage.sources.filter(
    (s) => s.coverage_end != null && asOfDate.length > 0 && s.coverage_end < asOfDate,
  ).length;
  const okSourceCount = coverage.sources.length - laggingCount;

  const hasDayGap = missingDays > 0;
  // 颜色表达「是否需要留意」，数字只表达业务日覆盖比例：日缺口或来源滞后都转琥珀，与右栏标题「存在缺口 / 来源滞后」同一口径
  const attention = hasDayGap || laggingCount > 0;
  const radius = 29;
  const circumference = 2 * Math.PI * radius;
  const dash = circumference * (value ?? 0);

  return (
    <section className="py-3.5" data-testid="today-rings">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">来源覆盖</h2>
        <a
          href="#/settings"
          className="inline-flex min-h-8 items-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-10 max-md:px-2.5"
        >
          明细
          <ChevronRight className="size-3.5" aria-hidden />
        </a>
      </div>
      <div className="flex items-center gap-3.5">
        <div
          className="relative size-[70px] shrink-0"
          role="img"
          aria-label={`业务日覆盖：${state === "error" ? "读取失败" : value == null ? "暂无数据" : `${Math.round(value * 100)}%${laggingCount > 0 ? `，${laggingCount} 个来源滞后` : ""}`}`}
        >
          <svg viewBox="0 0 72 72" className="size-full -rotate-90" aria-hidden="true">
            <circle
              cx="36"
              cy="36"
              r={radius}
              fill="none"
              stroke="var(--border)"
              strokeWidth="6"
              strokeDasharray={hasDayGap ? "4 4" : undefined}
            />
            {state !== "empty" && state !== "error" && value != null && (
              <circle
                cx="36"
                cy="36"
                r={radius}
                fill="none"
                stroke={attention ? "var(--state-warning)" : "var(--series-accent)"}
                strokeWidth="6"
                strokeLinecap="round"
                strokeDasharray={`${dash} ${circumference - dash}`}
                className={cn(!reducedMotion && "transition-[stroke-dasharray] duration-200")}
              />
            )}
          </svg>
          <span
            className={cn(
              "num absolute inset-0 grid place-items-center text-sm font-semibold",
              state === "error" && "text-negative",
              (state === "empty" || value == null) && "text-muted-foreground",
            )}
          >
            {state === "error" ? "!" : value == null ? "—" : `${Math.round(value * 100)}%`}
          </span>
        </div>
        <div className="min-w-0 flex-1 text-sm">
          {state === "empty" ? (
            <p className="text-xs text-muted-foreground">尚未接入数据来源</p>
          ) : state === "error" ? (
            <p className="text-xs text-negative">来源状态读取失败</p>
          ) : (
            <div className="flex flex-col gap-0.5">
              <p className="num font-medium">{coverage.covered_days} 个业务日已覆盖</p>
              <p className="num text-xs text-muted-foreground">
                来源：{okSourceCount}/{coverage.sources.length} 正常
                {laggingCount > 0 ? <span className="text-warning"> · {laggingCount} 滞后</span> : ""}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** 跨年的待处理项写全日期：截至 2026-11 时「12-01」会被读成下个月，必须带年份才不误导。 */
function railDate(date: string, asOfDate: string): string {
  return asOfDate.length >= 4 && date.slice(0, 4) !== asOfDate.slice(0, 4) ? date.slice(0, 10) : mmdd(date);
}

function PendingQueuePanel({
  pending,
  statusFor,
  state,
  asOf,
  onSelect,
}: {
  pending: ReviewPayload | null;
  statusFor: (id: string) => string | undefined;
  state: TodayState;
  asOf?: string;
  onSelect: (row: EntryRow) => void;
}) {
  const empty = pending == null || pending.cleared || pending.items.length === 0;
  const asOfDate = asOf?.slice(0, 10) ?? "";
  const containerRef = useRef<HTMLElement>(null);
  const ghosts = useExitGhosts({
    containerRef,
    ids: pending?.cleared ? [] : (pending?.items ?? []).map((row) => row.entry_id),
    stampFor: (id) => statusFor(id) === "confirmed" ? "已确认" : null,
  });
  return (
    <section ref={containerRef} className="relative pt-3.5" data-testid="today-pending">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="text-base font-semibold">待处理队列</h2>
          <span className="truncate text-xs text-muted-foreground">不计入合计</span>
        </div>
        {!empty && pending && (
          <a
            href="#/ledger"
            className="inline-flex min-h-8 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-10 max-md:px-2.5"
          >
            全部 {pending.count} 笔
            <ChevronRight className="size-3.5" aria-hidden />
          </a>
        )}
      </div>
      {state === "error" ? (
        <p className="py-2 text-xs text-negative">待处理队列读取失败</p>
      ) : state === "empty" ? (
        <p className="py-2 text-xs text-muted-foreground">导入账单后，需核对的记录会出现在这里。</p>
      ) : empty ? (
        <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
          <Check className="size-4" aria-hidden />
          今日无待处理事项
        </div>
      ) : (
        <>
          {pending &&
            (pending.warnings?.includes("pending_mixed_directions") ||
              pending.warnings?.includes("pending_mixed_currencies")) && (
              <p className="mb-1.5 text-xs text-muted-foreground" data-testid="today-pending-mixed-note">
                {pending.warnings.includes("pending_mixed_directions") &&
                pending.warnings.includes("pending_mixed_currencies")
                  ? "含多种方向与币种，不合并总额"
                  : pending.warnings.includes("pending_mixed_directions")
                    ? "含多种方向，不合并总额"
                    : "含多种币种，不合并总额"}
              </p>
            )}
          <div className="divide-y divide-border">
          {pending.items.slice(0, 5).map((item) => (
            <button
              type="button"
              key={item.entry_id}
              data-ghost-key={item.entry_id}
              onClick={() => onSelect(item)}
              className="today-entry-row ys-receipt flex min-h-11 w-full items-center gap-2.5 px-1.5 py-1.5 text-left"
            >
              <BrandIcon merchant={item.merchant_name} categoryId={item.category_id} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{item.merchant_name ?? "未知商户"}</p>
                <p className="num text-xs text-muted-foreground">{railDate(item.business_date, asOfDate)}</p>
              </div>
              {/* 与「最近账目」同序：状态在前、金额贴右缘，两列金额共用一条右对齐线 */}
              <StatusBadge status="pending" reason={item.pending_reason} compact />
              <MoneyCell
                minor={hasCnySettlement(item) ? item.settlement_amount_minor! : item.amount_minor}
                currency={hasCnySettlement(item) ? "CNY" : item.currency}
                direction={item.direction as "expense" | "income" | "refund" | "transfer"}
                muted
                className="min-w-20 text-sm tabular-nums"
              />
            </button>
          ))}
          </div>
        </>
      )}
      {ghosts}
    </section>
  );
}

function RecentEntries({
  rows,
  state,
  onSelect,
}: {
  rows: EntryRow[];
  state: TodayState;
  onSelect: (row: EntryRow) => void;
}) {
  return (
    <section id="today-recent" className="scroll-mt-28 pt-4 max-md:scroll-mt-24" data-testid="today-recent">
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">最近账目</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">最多 8 笔 · 点按查看详情</p>
        </div>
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
          {rows.slice(0, 8).map((row) => (
            <button
              type="button"
              key={row.entry_id}
              onClick={() => onSelect(row)}
              className="today-entry-row flex min-h-11 w-full items-center gap-2.5 px-1.5 py-2 text-left"
            >
              <BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{row.merchant_name ?? "未知商户"}</p>
                <p className="num truncate text-xs text-muted-foreground">
                  {row.category_name} · {mmdd(row.business_date)} {timeHM(row.occurred_at)}
                </p>
              </div>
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
          ))}
        </div>
      )}
    </section>
  );
}

/** 紧凑工具行（全站唯一 h1 与演示胶囊均收敛于 App 顶栏，本页不重复）。 */
function TodayToolbar({
  asOf,
  timezone,
  onOpenDay,
  onCreateEntry,
}: {
  asOf?: string;
  timezone?: string;
  onOpenDay: (date: string) => void;
  onCreateEntry: () => void;
}) {
  const date = asOf?.slice(0, 10);
  return (
    <PageToolbar
      lead={
        <span className="num flex items-center gap-3">
          {date && (
            <button type="button" className="ys-desk-cal shrink-0 text-center focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="today-desk-calendar" aria-label={`查看 ${date} 当日明细`} onClick={() => onOpenDay(date)}>
              <span className="ys-desk-cal-band text-[11px] leading-4">{Number(date.slice(5, 7))}月</span>
              <span className="self-center text-xl font-semibold leading-6">{Number(date.slice(8))}</span>
              <span className="text-[11px] leading-4">周{"日一二三四五六"[new Date(date).getUTCDay()]}</span>
            </button>
          )}
          {asOf ? `截至 ${mmdd(asOf)} ${timeHM(asOf)} · ${timezone ?? "Asia/Shanghai"}` : "本地账本"}
        </span>
      }
      actions={
        <>
          {/* 手机上两个主操作 40px 高（拇指区好点），桌面仍是 sm 的 32px */}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10 max-md:px-3.5"
            onClick={() => {
              sessionStorage.setItem("yunshu.openImport", "1");
              location.hash = "/ledger";
            }}
          >
            <FileUp className="size-4" aria-hidden="true" />
            导入 CSV
          </Button>
          <Button type="button" size="sm" variant="outline" className="max-md:h-10 max-md:px-3.5" onClick={onCreateEntry} data-testid="today-create-entry-btn">
            <Wallet className="size-4" aria-hidden="true" />
            表单记账
          </Button>
        </>
      }
    />
  );
}

export default function TodayPage() {
  const { info, version, setDataset } = useWorkspace();
  const [cashflowHorizon, setCashflowHorizon] = useState<30 | 90>(30);
  const cashflow = useGo(() => Planner.forecastCashflow(cashflowHorizon), [version, cashflowHorizon]);
  const today = useGo(() => LedgerEnvelope.today(), [version]);
  const entries = useGo(() => Ledger.queryEntriesPage({ status: "pending", page_size: 50 }), [version]);
  const valuations = useGo(async () => {
    if (info?.dataset !== "demo") return 0;
    const balance = await BalanceSheet.snapshot();
    return balance.assets.filter(asset => asset.valuation_status === "stale").length;
  }, [version]);
  const [createOpen, setCreateOpen] = useState(false);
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
  const [createFeedback, setCreateFeedback] = useState("");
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
  const budget = useGo(() => month ? readBudgetStatus(month) : Promise.resolve(null), [version, month]);
  const reloadLedger = () => {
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
  const missingRanges = screen?.coverage.missing_ranges ?? [];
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
  const reducedMotion = usePrefersReducedMotion();
  const day = detail?.date;
  const readKey = (input: unknown) => JSON.stringify([info?.dataset, version, asOf, fxReloadTick, input]);
  const dayPage = useLedgerRead(day ? readKey(day) : null,
    signal => readLedgerMatches({ from: day, to: day, as_of: asOf }, signal));
  const history = useLedgerRead(createOpen || editTarget ? readKey("form") : null,
    signal => readLedgerMatches({ as_of: asOf }, signal));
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
  const previewCreated = usePreviewCreatedEntries(info?.dataset);
  const recentRows = useMemo(() => {
    const base = data?.recent_entries ?? [];
    const byId = new Map(allEntries.map((r) => [r.entry_id, r]));
    const updatedBase = base.map((r) => byId.get(r.entry_id) ?? r);
    const seen = new Set(updatedBase.map((r) => r.entry_id));
    const newlyCreated = previewCreated.filter((r) => !seen.has(r.entry_id));
    return [...newlyCreated, ...updatedBase];
  }, [data?.recent_entries, allEntries, previewCreated]);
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
    const pending = mergePendingQueue(data.pending, allEntries, previewCreated);
    return pending === data.pending ? data : { ...data, pending };
  }, [data, allEntries, previewCreated]);
  const onboarding = deriveTodayOnboarding({
    dataset: info?.dataset,
    todayState: state,
    confirmedCount: data?.confirmed_count ?? 0,
    pendingCount: data?.pending.count ?? 0,
    totalEntries: Math.max(allEntries.length, info?.datasets.find(d => d.key === info.dataset)?.entry_count ?? 0),
    sourceCount: coverage.sources.length,
    demoEntryCount: info?.datasets.find((d) => d.key === "demo")?.entry_count,
    realEntryCount: info?.datasets.find((d) => d.key === "real")?.entry_count,
  });
  const todayYmd = asOf?.slice(0, 10) ?? "";
  const hasFullGap = (data?.daily ?? []).some((p) => p.state === "unavailable");
  const hasPartialLag = coverage.sources.some((s) => s.coverage_end != null && todayYmd.length > 0 && s.coverage_end < todayYmd);
  const dailySubtitle = hasFullGap
    ? "本月已确认按日分布 · 全来源缺口用斜线标示，不补 0 · 点击具体日期查流水"
    : hasPartialLag
      ? "本月已确认按日分布 · 部分来源滞后日用弱琥珀标示（其余来源已覆盖）· 点击具体日期查流水"
      : "本月已确认按日分布 · 点击具体日期查流水";

  const observedDailyPoints = useMemo(
    () => (data?.daily ?? []).filter((p) => p.state === "observed" && p.amount_minor != null),
    [data?.daily],
  );
  const dailyAvgMinor = useMemo(() => {
    if (observedDailyPoints.length === 0) return null;
    const sum = observedDailyPoints.reduce((acc, p) => acc + (p.amount_minor ?? 0), 0);
    return Math.round(sum / observedDailyPoints.length);
  }, [observedDailyPoints]);

  const openEntryDetail = (row: EntryRow) => setInspectTarget(row);

  const openDayDetail = (date: string, point?: DailyPoint) => {
    const dailyList = data?.daily ?? [];
    const dayIndex = dailyList.findIndex((p) => p.business_date === date);
    const covered = date.length > 0 && isBusinessDateCovered(date, coverage);
    const isGapDay = point?.state === "gap" || !covered;
    setDetail({
      title: `每日分析 · ${date || "未知日期"}`,
      dayIndex: dayIndex >= 0 ? dayIndex : undefined,
      date,
      isGapDay,
      evidenceSummary: isGapDay
        ? `覆盖核验 · ${date} 存在来源缺口`
        : `覆盖核验 · 本月已覆盖 ${coverage.covered_days} 天`,
      evidence: (
        <p className="text-xs text-muted-foreground">
          {coverage.covered_days > 0
            ? `统计基准：${date} 北京时间，本月累计覆盖 ${coverage.covered_days} 个业务日。`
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
            <Button size="sm" variant="ghost" className="max-md:h-10" onClick={() => (location.hash = "/ledger")}>
              去账本
            </Button>
          </div>
          <Button size="sm" variant="ghost" className="max-md:h-10" onClick={() => setDetail(null)}>
            关闭
          </Button>
        </div>
      ),
    });
  };

  const pendingCount = mergedData?.pending.count ?? 0;
  const briefNotes = [
    pendingCount > 0 && pendingCount + " 笔待确认账目等待核对（不计入统计）",
    valuations.data && valuations.data + " 项资产估值已过期，建议盘点更新",
    ...(screen?.warnings ?? []),
  ].filter(Boolean).slice(0, 2);

  const todayAnchors = useMemo<readonly PageAnchorItem[]>(
    () =>
      !today.loading && !onboarding.visible
        ? [
            { id: "today-overview", label: "今日总览", icon: Wallet },
            { id: "today-trend", label: "消费趋势", icon: TrendingUp },
            { id: "today-todo", label: "分类与待办", icon: ListChecks },
            { id: "today-recent", label: "最近流水", icon: Clock3 },
          ]
        : [],
    [today.loading, onboarding.visible],
  );
  usePageAnchors(todayAnchors, "today");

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
    <div className="today-page grid gap-4" data-testid="today-workbench" data-state={state}>
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="today-live-region">
        {createFeedback}
      </div>
      <TodayToolbar asOf={asOf} timezone={screen?.timezone} onOpenDay={openDayDetail} onCreateEntry={() => setCreateOpen(true)} />
      {budget.error ? <div role="alert" className="flex items-center gap-2 text-xs text-muted-foreground">
        {formatUserError(budget.error, "读取本月预算").title}<Button variant="outline" size="xs" onClick={budget.reload}>重试</Button>
      </div> : month && !budget.loading && <BudgetProgressStrip report={budget.data} onConfigure={() => {
        sessionStorage.setItem("yunshu.categoriesTab", "manage");
        sessionStorage.setItem("yunshu.openBudget", "1");
        location.hash = "/categories";
      }} />}
      {!onboarding.visible && state !== "error" && state !== "empty" && briefNotes.length > 0 && (
        <div
          data-testid="today-personal-brief-strip"
          className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3.5 py-2 text-xs text-muted-foreground"
        >
          <span className="min-w-0 flex-1 leading-relaxed">{briefNotes.join(" · ")}</span>
          {pendingCount > 0 && (
            <a
              href="#/ledger"
              className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              去待确认核对
              <ChevronRight className="size-3" aria-hidden="true" />
            </a>
          )}
        </div>
      )}
      {createFeedback && (
        <div
          role="status"
          aria-live="polite"
          data-testid="today-create-feedback"
          className="flex items-center justify-between gap-2 rounded-lg border border-positive/35 bg-positive-bg px-3 py-2 text-xs text-positive"
        >
          <span className="font-medium text-foreground">{createFeedback}</span>
          <Button type="button" size="xs" variant="ghost" onClick={() => setCreateFeedback("")}>
            知道了
          </Button>
        </div>
      )}
      {onboarding.visible ? (
        <TodayOnboarding
          model={onboarding}
          onSwitchToDemo={() => setDataset("demo")}
          onImported={reloadLedger}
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
      <div className="today-split grid min-w-0 grid-cols-1 min-[900px]:grid-cols-[64fr_36fr] min-[1680px]:grid-cols-[68fr_32fr]">
        <div className="today-main min-w-0">
          <div id="today-overview" className="scroll-mt-28 max-md:scroll-mt-24">
            <KpiStrip data={mergedData} state={state} asOf={asOf} missingRanges={missingRanges} coverage={coverage} />
          </div>
          <section
            id="today-trend"
            className="today-block scroll-mt-28 border-b border-border max-md:scroll-mt-24"
            data-testid="today-sparkline"
            aria-describedby={state !== "complete" ? "today-coverage-summary" : undefined}
          >
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">日支出</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">{dailySubtitle}</p>
              </div>
            </div>
            <DailySpendPanel
              points={data?.daily ?? []}
              today={todayYmd}
              state={state}
              coverage={coverage}
              reducedMotion={reducedMotion}
              onSelectDate={openDayDetail}
            />
          </section>
          <CashflowRunwayStrip
            envelope={cashflow.data}
            horizonDays={cashflowHorizon}
            onChangeHorizon={setCashflowHorizon}
          />
          <RecentEntries rows={recentRows} state={state} onSelect={openEntryDetail} />
        </div>
        {/* 分栏内边距与竖向发丝线由 .today-main / .today-side（style.css，非 layer）统一给出，此处不再叠同名工具类 */}
        <aside id="today-todo" className="today-side !gap-0 min-w-0 scroll-mt-28 divide-y divide-border max-md:scroll-mt-24">
          <RightRailSummary state={state} coverage={coverage} asOf={asOf} />
          <CoverageRing coverage={coverage} state={state} asOf={asOf} missingRanges={missingRanges} reducedMotion={reducedMotion} />
          <PendingQueuePanel key={info?.dataset} pending={mergedData?.pending ?? null} statusFor={receiptStatus} state={state} asOf={asOf} onSelect={openEntryDetail} />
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
        title={detail?.title ?? ""}
        subtitle={dayPage.data && detail ? (dayRows.length ? dayRows.length + " 笔记录 · " : "") + (detail.isGapDay ? "部分来源未覆盖" : "来源覆盖完整") : undefined}
        evidence={detail?.evidence}
        evidenceSummary={detail?.evidenceSummary}
        actions={detail?.actions}
        navigation={
          detail?.dayIndex != null && (data?.daily.length ?? 0) > 1
            ? {
                index: detail.dayIndex,
                total: data!.daily.length,
                prevLabel: "上一天",
                nextLabel: "下一天",
                onPrev: () => {
                  const prev = data!.daily[Math.max(0, detail.dayIndex! - 1)];
                  if (prev) openDayDetail(prev.business_date, prev);
                },
                onNext: () => {
                  const next = data!.daily[Math.min(data!.daily.length - 1, detail.dayIndex! + 1)];
                  if (next) openDayDetail(next.business_date, next);
                },
              }
            : undefined
        }
      >
        {dayPage.error ? <Button variant="outline" onClick={dayPage.reload}>读取当日流水失败 · 重试</Button>
          : dayPage.data && detail ? <DayDetailPanel date={detail.date} allRows={dayRows} dailyAvgMinor={dailyAvgMinor}
            isGapDay={detail.isGapDay} onSelectEntry={row => { setDetail(null); setInspectTarget(row); }} />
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
    </div>
  );
}
