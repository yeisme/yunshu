import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertCircle, Check, Clock3, FileUp, ListChecks, RefreshCw, Wallet, type LucideIcon } from "lucide-react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { analyzeSparseSeries, SparseChart, type SparsePoint, type SparseState } from "@/components/yunshu/SparseChart";
import {
  Ledger,
  LedgerEnvelope,
  type Coverage,
  type DailyPoint,
  type EntryRow,
  type EnvelopeLedgerTodayPayload,
  type LedgerTodayPayload,
  type ReviewPayload,
} from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { money, moneyCompact, mmdd, percent, timeHM } from "@/lib/format";
import { formatDailyAmount, formatKpiAmount, isBusinessDateCovered } from "@/lib/today-zero";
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

/** 唯一页面级覆盖摘要：点名滞后来源与缺口日期区间，不再在 7 个区块重复橙色告警（UI-BEAUTY-V1 §B/§C.1）。 */
function CoverageSummaryBanner({
  state,
  coverage,
  asOf,
  error,
  onRetry,
}: {
  state: TodayState;
  coverage: Coverage;
  asOf?: string;
  error: string | null;
  onRetry: () => void;
}) {
  if (state === "complete") return null;

  if (state === "error") {
    return (
      <div
        id="today-coverage-summary"
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3.5 py-2.5 text-xs text-negative"
      >
        <span className="flex items-center gap-2 font-medium">
          <AlertCircle className="size-4 shrink-0" aria-hidden />
          {error ?? "暂时读不到本地账本数据"}
        </span>
        <Button size="xs" variant="outline" onClick={onRetry}>
          <RefreshCw className="size-3.5" aria-hidden />
          重试
        </Button>
      </div>
    );
  }

  if (state === "empty") {
    return (
      <div
        id="today-coverage-summary"
        role="status"
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground"
      >
        <span>当前还没有账单记录；导入第一份 CSV 后开始统计，不用示例数字填空。</span>
        <Button
          size="xs"
          variant="outline"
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

  // partial：合并呈现滞后来源名 + 具体缺口区间
  const asOfDate = asOf?.slice(0, 10) ?? "";
  const lagging = coverage.sources.filter(
    (s) => s.coverage_end != null && asOfDate.length > 0 && s.coverage_end < asOfDate,
  );
  const range = coverage.missing_ranges[0];
  const laggingText = lagging
    .map((s) => {
      const end = s.coverage_end ?? "";
      const next = end ? new Date(Date.parse(`${end}T00:00:00Z`) + 86400000).toISOString().slice(0, 10) : "";
      return next && asOfDate ? `${s.name}覆盖至 ${mmdd(end)}（${mmdd(next)} 至 ${mmdd(asOfDate)} 未覆盖）` : `${s.name}覆盖至 ${mmdd(end)}`;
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
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-[var(--state-warning-bg)] px-3.5 py-2 text-xs text-warning"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="hatch size-3 shrink-0 rounded-[2px] border border-warning/50" aria-hidden />
        <span className="font-medium">存在缺口</span>
        <span className="text-foreground/85">
          {gapSummary}，本月合计仅算已覆盖部分，缺口不补 0。
        </span>
      </span>
      <Button size="xs" variant="ghost" onClick={() => (location.hash = "/settings")}>
        看来源
      </Button>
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
  className,
}: {
  label: string;
  value: string;
  note: string;
  icon: LucideIcon;
  state: TodayState;
  primary?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 flex-1 px-4 py-3 first:pl-0 last:pr-0", primary && "min-[900px]:min-w-[220px]", className)}>
      <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Icon className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden />
        <span className="truncate">{label}</span>
      </div>
      <div
        className={cn(
          "num mt-1 truncate font-semibold tracking-tight transition-opacity duration-150",
          primary ? "text-[30px] leading-9" : "text-lg leading-7",
          state === "error" && "text-muted-foreground",
        )}
      >
        {value}
      </div>
      <div className="mt-0.5 truncate text-xs text-muted-foreground">{note}</div>
    </div>
  );
}

function comparisonNote(data: LedgerTodayPayload | null): string {
  const comparison = data?.comparison;
  if (!comparison || comparison.state === "not_comparable") return "上月无记录，暂不可比";
  if (comparison.ratio != null) return `较${comparison.previous_label} ${percent(comparison.ratio, 1, true)}`;
  return comparison.reason || "暂无可比区间";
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

  return (
    <div
      className="border-y border-border/80"
      data-testid="today-kpi-strip"
      aria-describedby={state !== "complete" ? "today-coverage-summary" : undefined}
    >
      <div className="grid grid-cols-1 divide-y divide-border/80 sm:grid-cols-2 sm:divide-y-0">
        <Metric
          primary
          label="本月已确认支出"
          value={mtdUnknown ? "—" : mtdDisplay.value}
          note={mtdDisplay.note ?? (mtdUnknown ? "暂无已确认支出" : comparisonNote(data))}
          icon={Wallet}
          state={state}
          className="px-0 sm:border-b sm:border-border/80 sm:pr-5"
        />
        <Metric
          label="今日已确认"
          value={todayValue}
          note={todayNote}
          icon={Clock3}
          state={state}
          className="px-0 sm:border-b sm:border-l sm:border-border/80 sm:pl-5"
        />
        <Metric
          label="待确认"
          value={state === "empty" || state === "error" ? "—" : data?.pending.cleared ? "清完了" : `${data?.pending.count ?? 0} 笔`}
          note="不计入本月合计"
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
          className="px-0 sm:border-l sm:border-border/80 sm:pl-5"
        />
      </div>
    </div>
  );
}

interface SparkPoint {
  date: string;
  label: string;
  amount: number | null;
  count: number;
  isToday: boolean;
}

/**
 * 日支出图（UI-BEAUTY-V1 §E 反噪点 + 逐日精确下钻）：
 * - too_sparse / sparse / dense+fragmented gaps：走 SparseChart（柱 + 缺口斜线底带 + 文字锚点），消灭锯齿碎线
 * - 连续 dense 无碎片缺口：折线 + 点击具体业务日下钻该日流水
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
        count: point.entry_count,
        isToday: point.business_date === today,
      })),
    [points, today],
  );
  const pointByDate = useMemo(() => new Map(points.map((p) => [p.business_date, p])), [points]);

  if (state === "error") {
    return <p className="py-3 text-xs text-muted-foreground">读取失败，暂不绘制日支出趋势。</p>;
  }
  if (state === "empty" || analysis.observedCount === 0) {
    return <p className="py-4 text-xs text-muted-foreground">还没有日支出记录，导入账单后自动生成。</p>;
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

  return (
    <div data-sparse-tier="dense">
      <div className="h-32 w-full min-w-0" aria-label="日支出折线图">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={lineRows}
            margin={{ top: 10, right: 8, left: 8, bottom: 2 }}
            onClick={(chartState) => {
              const payload = (chartState as { activePayload?: Array<{ payload?: SparkPoint }> } | null)?.activePayload?.[0]?.payload;
              if (payload) onSelectDate(payload.date, pointByDate.get(payload.date));
            }}
          >
            <XAxis dataKey="label" hide />
            <YAxis hide domain={[0, "auto"]} />
            <Tooltip
              cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const point = active && (payload?.[0]?.payload as SparkPoint | undefined);
                if (!point || point.amount == null) return null;
                return (
                  <div className="rounded-md border border-border/80 bg-popover px-2.5 py-1.5 text-xs shadow-sm">
                    <span className="num font-medium">
                      {point.label} · {money(Math.round(point.amount * 100))}
                    </span>
                    <span className="ml-2 text-muted-foreground">{point.count} 笔 · 点按查当日</span>
                  </div>
                );
              }}
            />
            <Line
              dataKey="amount"
              type="linear"
              stroke="var(--series-accent)"
              strokeWidth={1.75}
              connectNulls={false}
              isAnimationActive={!reducedMotion}
              animationDuration={180}
              dot={(point: { cx?: number; cy?: number; payload?: SparkPoint }) =>
                point.payload?.amount != null && point.cx != null && point.cy != null ? (
                  <circle
                    cx={point.cx}
                    cy={point.cy}
                    r={point.payload.isToday ? 3.5 : 2.5}
                    fill="var(--series-accent)"
                    stroke="var(--background)"
                    strokeWidth={1.5}
                  />
                ) : (
                  <g />
                )
              }
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
        <span>单位：元 · 点击任意业务日查看当日流水</span>
        <span>{lineRows.find((row) => row.isToday)?.amount == null ? "今天暂无已确认记录" : "高亮 = 今天"}</span>
      </div>
    </div>
  );
}

/** 拆解覆盖环矛盾（Audit Issue #1）：圆环只表达业务日覆盖比例，来源滞后以独立一行写明。 */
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
  const laggingSources = coverage.sources.filter(
    (s) => s.coverage_end != null && asOfDate.length > 0 && s.coverage_end < asOfDate,
  );
  const okSourceCount = coverage.sources.length - laggingSources.length;

  const hasDayGap = missingDays > 0;
  const radius = 31;
  const circumference = 2 * Math.PI * radius;
  const dash = circumference * (value ?? 0);

  return (
    <section className="border-b border-border/80 pb-5" data-testid="today-rings">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">来源覆盖</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">区分业务日覆盖与来源同步进度</p>
        </div>
        <Button size="xs" variant="ghost" onClick={() => (location.hash = "/settings")}>
          明细
        </Button>
      </div>
      <div className="flex items-center gap-4">
        <div
          className="relative size-[76px] shrink-0"
          role="img"
          aria-label={`业务日覆盖：${state === "error" ? "读取失败" : value == null ? "暂无数据" : `${Math.round(value * 100)}%`}`}
        >
          <svg viewBox="0 0 76 76" className="size-full -rotate-90" aria-hidden="true">
            <circle
              cx="38"
              cy="38"
              r={radius}
              fill="none"
              stroke="var(--border)"
              strokeWidth="6"
              strokeDasharray={hasDayGap ? "4 4" : undefined}
            />
            {state !== "empty" && state !== "error" && value != null && (
              <circle
                cx="38"
                cy="38"
                r={radius}
                fill="none"
                stroke={hasDayGap ? "var(--state-warning)" : "var(--series-accent)"}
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
            <div className="flex flex-col gap-1">
              <p className="num font-medium">{coverage.covered_days} 个业务日已覆盖</p>
              <p className="num text-xs text-muted-foreground">
                来源状态：{okSourceCount}/{coverage.sources.length} 正常
                {laggingSources.length > 0 ? ` · ${laggingSources.length} 个滞后` : ""}
              </p>
              {laggingSources.length > 0 && (
                <p className="text-xs text-warning">
                  {laggingSources.map((s) => `${s.name}（至 ${mmdd(s.coverage_end ?? "")}）`).join("、")}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function PendingQueuePanel({
  pending,
  state,
  onSelect,
}: {
  pending: ReviewPayload | null;
  state: TodayState;
  onSelect: (row: EntryRow) => void;
}) {
  const empty = pending == null || pending.cleared || pending.items.length === 0;
  return (
    <section className="border-b border-border/80 py-5" data-testid="today-pending">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">待处理队列</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">待确认不进入本月合计</p>
        </div>
        {!empty && pending && (
          <Button size="xs" variant="ghost" onClick={() => (location.hash = "/ledger")}>
            全部 {pending.count} 笔
          </Button>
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
        <div className="divide-y divide-border/80">
          {pending.items.slice(0, 5).map((item) => (
            <button
              type="button"
              key={item.entry_id}
              onClick={() => onSelect(item)}
              className="today-entry-row flex min-h-11 w-full items-center gap-2.5 px-1.5 py-2 text-left"
            >
              <BrandIcon merchant={item.merchant_name} categoryId={item.category_id} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{item.merchant_name ?? "未知商户"}</p>
                <p className="num text-xs text-muted-foreground">{mmdd(item.business_date)}</p>
              </div>
              <MoneyCell minor={item.amount_minor} currency={item.currency} direction="expense" muted className="text-xs tabular-nums" />
              <StatusBadge status="pending" reason={item.pending_reason} compact />
            </button>
          ))}
        </div>
      )}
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
    <section className="border-b border-border/80 py-5" data-testid="today-recent">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">最近账目</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">状态、来源与金额保持同一行，点按查详情</p>
        </div>
        <span className="num text-xs text-muted-foreground">最多 8 笔</span>
      </div>
      {state === "error" ? (
        <p className="py-2 text-xs text-negative">最近账目读取失败</p>
      ) : rows.length === 0 || state === "empty" ? (
        <p className="py-2 text-xs text-muted-foreground">还没有账目记录。</p>
      ) : (
        <div className="divide-y divide-border/80">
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
              <StatusBadge status={row.status as EntryStatus} reason={row.pending_reason} compact />
              <MoneyCell
                minor={row.amount_minor}
                currency={row.currency}
                direction={row.direction as "expense" | "income" | "refund" | "transfer"}
                muted={row.status === "pending"}
                struck={row.status === "excluded"}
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
}: {
  asOf?: string;
  timezone?: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 pb-3">
      <span className="num text-xs text-muted-foreground">
        {asOf ? `截至 ${mmdd(asOf)} ${timeHM(asOf)} · ${timezone ?? "Asia/Shanghai"}` : "本地账本"}
      </span>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            sessionStorage.setItem("yunshu.openImport", "1");
            location.hash = "/ledger";
          }}
        >
          <FileUp className="size-4" aria-hidden />
          导入 CSV
        </Button>
        <Button size="sm" onClick={() => (location.hash = "/ledger")}>
          <Wallet className="size-4" aria-hidden />
          记一笔
        </Button>
      </div>
    </div>
  );
}

export default function TodayPage() {
  const { version } = useWorkspace();
  const today = useGo(() => LedgerEnvelope.today(), [version]);
  const entries = useGo(() => Ledger.entries("", "", "all", 0), [version]);
  const [detail, setDetail] = useState<{
    title: string;
    subtitle?: string;
    body: ReactNode;
    evidence?: ReactNode;
    actions?: ReactNode;
  } | null>(null);

  const screen = today.data;
  const data = screen?.data ?? null;
  const state = stateFrom(screen, today.error);
  const asOf = screen?.as_of;
  const missingRanges = screen?.coverage.missing_ranges ?? [];
  const error = screen?.error?.message ?? today.error?.message ?? null;
  const coverage = screen?.coverage ?? { covered_days: 0, missing_ranges: [], sources: [] };
  const reducedMotion = usePrefersReducedMotion();
  const allEntries = entries.data?.rows ?? [];
  const todayYmd = asOf?.slice(0, 10) ?? "";
  const hasFullGap = (data?.daily ?? []).some((p) => p.state === "unavailable");
  const hasPartialLag = coverage.sources.some((s) => s.coverage_end != null && todayYmd.length > 0 && s.coverage_end < todayYmd);
  const dailySubtitle = hasFullGap
    ? "本月已确认按日分布 · 全来源缺口用斜线标示，不补 0 · 点击具体日期查流水"
    : hasPartialLag
      ? "本月已确认按日分布 · 部分来源滞后日用弱琥珀标示（其余来源已覆盖）· 点击具体日期查流水"
      : "本月已确认按日分布 · 点击具体日期查流水";

  const openEntryDetail = (row: EntryRow) =>
    setDetail({
      title: row.merchant_name ?? "未知商户",
      subtitle: `${row.business_date} · ${row.status === "pending" ? "待确认" : row.status === "excluded" ? "不计入" : "已确认"}`,
      body: (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">金额</dt>
          <dd className="num text-right font-medium">{money(row.amount_minor, row.currency)}</dd>
          <dt className="text-muted-foreground">分类</dt>
          <dd className="text-right">{row.category_name}</dd>
          <dt className="text-muted-foreground">状态</dt>
          <dd className="text-right">{row.status === "pending" ? "待确认，不计入本月合计" : row.status}</dd>
        </dl>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {row.source_ref_count > 0 ? `Ledger.Entries · 来源引用 ${row.source_ref_count} 条 · revision ${row.revision}` : "无来源可追"}
        </p>
      ),
      actions: (
        <div className="flex w-full items-center justify-between gap-2">
          <Button size="sm" variant="outline" onClick={() => (location.hash = "/ledger")}>
            去账本查看
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>
            关闭
          </Button>
        </div>
      ),
    });

  const openDayDetail = (date: string, point?: DailyPoint) => {
    const dayRows = allEntries.filter((row) => row.business_date === date);
    const covered = date.length > 0 && isBusinessDateCovered(date, coverage);
    setDetail({
      title: `日支出 · ${date || "未知日期"}`,
      subtitle: dayRows.length
        ? `${dayRows.length} 笔流水`
        : point?.state === "gap" || !covered
          ? "来源未覆盖该业务日"
          : "已覆盖，当日无消费",
      body: dayRows.length ? (
        <div className="divide-y">
          {dayRows.map((row) => (
            <div key={row.entry_id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">{row.merchant_name ?? "未知商户"}</p>
                <p className="text-xs text-muted-foreground">
                  {row.category_name} · {row.status === "pending" ? "待确认（不计入）" : row.status === "excluded" ? "不计入" : "已确认"}
                </p>
              </div>
              <MoneyCell minor={row.amount_minor} currency={row.currency} muted={row.status === "pending"} struck={row.status === "excluded"} />
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {point?.state === "gap" || !covered ? "无数据，非 0（该日存在来源覆盖缺口）" : "来源已覆盖，当日无已确认支出（真 0）"}
        </p>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {coverage.covered_days > 0 ? `Ledger.Entries · ${date} · 覆盖 ${coverage.covered_days} 天` : "无来源可追"}
        </p>
      ),
      actions: (
        <div className="flex w-full items-center justify-between gap-2">
          <Button size="sm" variant="outline" onClick={() => (location.hash = "/ledger")}>
            去账本看流水
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>
            关闭
          </Button>
        </div>
      ),
    });
  };

  if (today.loading && !today.data) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <div className="h-8 w-40 animate-pulse bg-muted" />
        <div className="h-20 animate-pulse border-y border-border/80 bg-muted/30" />
        <div className="h-72 animate-pulse border-b border-border/80 bg-muted/20" />
      </div>
    );
  }

  return (
    <div className="today-page grid gap-4" data-testid="today-workbench" data-state={state}>
      <TodayToolbar asOf={asOf} timezone={screen?.timezone} />
      <CoverageSummaryBanner state={state} coverage={coverage} asOf={asOf} error={error} onRetry={today.reload} />
      <div className="today-split grid min-w-0 grid-cols-1 min-[900px]:grid-cols-[64fr_36fr]">
        <div className="today-main min-w-0 min-[900px]:pr-6">
          <KpiStrip data={data} state={state} asOf={asOf} missingRanges={missingRanges} coverage={coverage} />
          <section
            className="today-block border-b border-border/80"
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
          <RecentEntries rows={data?.recent_entries ?? []} state={state} onSelect={openEntryDetail} />
        </div>
        <aside className="today-side min-w-0 min-[900px]:border-l min-[900px]:border-border/80 min-[900px]:pl-6">
          <CoverageRing coverage={coverage} state={state} asOf={asOf} missingRanges={missingRanges} reducedMotion={reducedMotion} />
          <PendingQueuePanel pending={data?.pending ?? null} state={state} onSelect={openEntryDetail} />
        </aside>
      </div>
      <ChartDetailSheet
        open={detail != null}
        onClose={() => setDetail(null)}
        title={detail?.title ?? ""}
        subtitle={detail?.subtitle}
        evidence={detail?.evidence}
        actions={detail?.actions}
      >
        {detail?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>
    </div>
  );
}
