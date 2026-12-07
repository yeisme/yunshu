import { useMemo, useState } from "react";
import { BarChart3, ChevronRight, PieChart as PieChartIcon, Table2, TrendingUp } from "lucide-react";
import type { VenturePortfolioAnalytics } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import {
  NativeAreaLineChart,
  NativeBarChart,
  NativeDonutChart,
} from "@/components/yunshu/charts/NativeSvgCharts";
import { ChartEmptyState, ChartUnitBar } from "@/components/yunshu/charts/shared";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { VENTURE_KIND_LABEL, VENTURE_STATUS_META, type VentureKind, type VentureStatus } from "@/lib/ventures";

/** 事业组合图表语义色板（严格使用 CSS 令牌，零硬编码十六进制颜色） */
export const VENTURE_CHART_TOKENS: readonly string[] = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--cat-5)",
  "var(--cat-7)",
  "var(--cat-8)",
] as const;

export type VentureTrendMode = "stacked" | "rev_cost" | "cumulative" | "payback";
export type VentureMonthsWindow = 6 | 12 | 24;
export type VentureMetricMode = "net" | "revenue" | "cost";

export interface VentureAnalyticsChartsProps {
  analytics: VenturePortfolioAnalytics;
  months: VentureMonthsWindow;
  onMonthsChange: (months: VentureMonthsWindow) => void;
  onSelectVenture?: (ventureId: string) => void;
  loading?: boolean;
}

export interface MonthlyTrendRow {
  month: string;
  shortLabel: string;
  total_revenue_minor: number;
  total_cost_minor: number;
  total_net_minor: number;
  cumulative_revenue_minor: number;
  cumulative_cost_minor: number;
  cumulative_net_minor: number;
  payback_pct: number | null;
  margin_pct: number | null;
  [ventureKey: string]: string | number | null;
}

export interface VentureMatrixRow {
  venture_id: string;
  name: string;
  kind: string;
  status: string;
  color: string;
  cells: Array<{ month: string; revenue_minor: number; cost_minor: number; net_minor: number }>;
  row_total_minor: number;
  lifetime_total_minor: number;
}

export interface VentureRevenueMatrix {
  metric: VentureMetricMode;
  months: string[];
  rows: VentureMatrixRow[];
  month_totals: number[];
  grand_total_minor: number;
  max_cell_minor: number;
}

export function ventureColorToken(index: number): string {
  return VENTURE_CHART_TOKENS[index % VENTURE_CHART_TOKENS.length] ?? "var(--chart-1)";
}

export function formatShortMonth(ym: string): string {
  if (!ym || ym.length < 7) return ym;
  const m = Number(ym.slice(5, 7));
  if (m === 1) return `${ym.slice(2, 4)}/1月`;
  return `${m}月`;
}

export function formatMomDelta(
  currentMinor: number,
  prevMinor: number,
): { text: string; tone: "positive" | "negative" | "neutral" } | null {
  if (prevMinor <= 0 && currentMinor <= 0) return null;
  if (prevMinor <= 0 && currentMinor > 0) {
    return { text: "新进收入", tone: "positive" };
  }
  const diff = currentMinor - prevMinor;
  const pct = Math.round((diff / prevMinor) * 100);
  if (pct === 0) return { text: "持平", tone: "neutral" };
  return {
    text: `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`,
    tone: pct > 0 ? "positive" : "negative",
  };
}

/** 将 VenturePortfolioAnalytics 转换为原生 SVG 月度图表行数据（含收入、支出、净盈亏分事业切片） */
export function buildMonthlyTrendRows(analytics: VenturePortfolioAnalytics): MonthlyTrendRow[] {
  let runningCostMinor = 0;
  return analytics.monthly_series.map((pt) => {
    runningCostMinor += pt.total_cost_minor;
    const paybackPct =
      runningCostMinor > 0 ? Math.round((pt.cumulative_revenue_minor / runningCostMinor) * 100) : null;
    const marginPct =
      pt.total_revenue_minor > 0 ? Math.round((pt.total_net_minor / pt.total_revenue_minor) * 100) : null;
    const row: MonthlyTrendRow = {
      month: pt.month,
      shortLabel: formatShortMonth(pt.month),
      total_revenue_minor: pt.total_revenue_minor,
      total_cost_minor: pt.total_cost_minor,
      total_net_minor: pt.total_net_minor,
      cumulative_revenue_minor: pt.cumulative_revenue_minor,
      cumulative_cost_minor: runningCostMinor,
      cumulative_net_minor: pt.cumulative_net_minor,
      payback_pct: paybackPct,
      margin_pct: marginPct,
    };
    for (const slice of pt.by_venture) {
      row[`v_${slice.venture_id}`] = slice.revenue_minor;
      row[`c_${slice.venture_id}`] = slice.cost_minor;
      row[`n_${slice.venture_id}`] = slice.net_minor;
    }
    return row;
  });
}

function pickCellMetricMinor(
  cell: { revenue_minor: number; cost_minor: number; net_minor: number },
  metric: VentureMetricMode,
): number {
  if (metric === "cost") return cell.cost_minor;
  if (metric === "net") return cell.net_minor;
  return cell.revenue_minor;
}

/** 构建「事业 × 月份」明细矩阵及行列汇总（支持按 净盈亏 / 收入 / 支出 切换；默认保持 revenue 兼容） */
export function buildVentureRevenueMatrix(
  analytics: VenturePortfolioAnalytics,
  metric: VentureMetricMode = "revenue",
): VentureRevenueMatrix {
  const months = analytics.monthly_series.map((m) => m.month);
  const totalsOrder = analytics.venture_totals;
  const monthSliceLookup = new Map<
    string,
    Map<string, { revenue_minor: number; cost_minor: number; net_minor: number }>
  >();
  for (const pt of analytics.monthly_series) {
    const map = new Map<string, { revenue_minor: number; cost_minor: number; net_minor: number }>();
    for (const slice of pt.by_venture) {
      map.set(slice.venture_id, {
        revenue_minor: slice.revenue_minor,
        cost_minor: slice.cost_minor,
        net_minor: slice.net_minor,
      });
    }
    monthSliceLookup.set(pt.month, map);
  }

  let maxCell = 0;
  const monthTotals = months.map(() => 0);
  let grandTotal = 0;

  const rows: VentureMatrixRow[] = totalsOrder.map((v, idx) => {
    let rowSum = 0;
    const cells = months.map((m, mIdx) => {
      const slice = monthSliceLookup.get(m)?.get(v.venture_id);
      const rev = slice?.revenue_minor ?? 0;
      const cost = slice?.cost_minor ?? 0;
      const net = slice?.net_minor ?? 0;
      const cell = { month: m, revenue_minor: rev, cost_minor: cost, net_minor: net };
      const val = pickCellMetricMinor(cell, metric);
      rowSum += val;
      monthTotals[mIdx] = (monthTotals[mIdx] ?? 0) + val;
      const mag = Math.abs(val);
      if (mag > maxCell) maxCell = mag;
      return cell;
    });
    grandTotal += rowSum;
    const lifetimeTotal =
      metric === "cost"
        ? v.total_cost_minor
        : metric === "net"
          ? v.total_net_minor
          : v.total_revenue_minor;
    return {
      venture_id: v.venture_id,
      name: v.name,
      kind: v.kind,
      status: v.status,
      color: ventureColorToken(idx),
      cells,
      row_total_minor: rowSum,
      lifetime_total_minor: lifetimeTotal,
    };
  });

  return {
    metric,
    months,
    rows,
    month_totals: monthTotals,
    grand_total_minor: grandTotal,
    max_cell_minor: maxCell,
  };
}

function cellIntensityClass(valueMinor: number, maxCellMinor: number, metric: VentureMetricMode): string {
  if (valueMinor === 0 || maxCellMinor <= 0) return "";
  const ratio = Math.abs(valueMinor) / maxCellMinor;
  const isNegativeTone = metric === "cost" || (metric === "net" && valueMinor < 0);
  if (isNegativeTone) {
    if (ratio >= 0.75) return "bg-negative/25 text-negative font-semibold";
    if (ratio >= 0.45) return "bg-negative/20 text-negative font-medium";
    if (ratio >= 0.2) return "bg-negative/15 text-foreground";
    return "bg-negative/10 text-foreground";
  }
  if (ratio >= 0.75) return "bg-positive/25 text-positive font-semibold";
  if (ratio >= 0.45) return "bg-positive/20 text-positive font-medium";
  if (ratio >= 0.2) return "bg-positive/15 text-foreground";
  return "bg-positive/10 text-foreground";
}

function formatMatrixMoney(valueMinor: number, metric: VentureMetricMode): string {
  if (metric === "net") {
    return money(valueMinor, "CNY", { sign: true });
  }
  if (metric === "cost") {
    return valueMinor > 0 ? `−${money(valueMinor)}` : "—";
  }
  return valueMinor > 0 ? `+${money(valueMinor)}` : "—";
}

const MONTHS_OPTIONS: readonly { value: VentureMonthsWindow; label: string }[] = [
  { value: 6, label: "近 6 月" },
  { value: 12, label: "近 12 月" },
  { value: 24, label: "近 24 月" },
] as const;

const METRIC_OPTIONS: readonly { value: VentureMetricMode; label: string }[] = [
  { value: "net", label: "净盈亏" },
  { value: "revenue", label: "收入" },
  { value: "cost", label: "支出" },
] as const;

const MODE_OPTIONS: readonly { value: VentureTrendMode; label: string }[] = [
  { value: "stacked", label: "各事业分项" },
  { value: "rev_cost", label: "收入 vs 支出" },
  { value: "cumulative", label: "累计曲线" },
  { value: "payback", label: "回本与毛利轨迹" },
] as const;

export function VentureAnalyticsCharts({
  analytics,
  months,
  onMonthsChange,
  onSelectVenture,
  loading = false,
}: VentureAnalyticsChartsProps) {
  const [metricMode, setMetricMode] = useState<VentureMetricMode>("net");
  const [trendMode, setTrendMode] = useState<VentureTrendMode>("rev_cost");
  const [selectedMonthIdx, setSelectedMonthIdx] = useState<number | null>(null);

  const trendRows = useMemo(() => buildMonthlyTrendRows(analytics), [analytics]);
  const matrix = useMemo(() => buildVentureRevenueMatrix(analytics, metricMode), [analytics, metricMode]);

  const hasAnyActivity =
    analytics.grand_total_revenue_minor > 0 || analytics.grand_total_cost_minor > 0;

  const selectedMonth = selectedMonthIdx != null ? analytics.monthly_series[selectedMonthIdx] ?? null : null;

  const barData = useMemo(
    () =>
      trendRows.map((row) => ({
        id: row.month,
        label: row.shortLabel,
        value:
          metricMode === "revenue"
            ? row.total_revenue_minor / 100
            : metricMode === "cost"
              ? row.total_cost_minor / 100
              : row.total_net_minor / 100,
        subtitle: `收 +${money(row.total_revenue_minor)} · 支 −${money(row.total_cost_minor)}`,
      })),
    [trendRows, metricMode],
  );

  const areaData = useMemo(
    () =>
      trendRows.map((row) => {
        if (trendMode === "payback") {
          return {
            label: row.shortLabel,
            value: row.payback_pct,
            secondaryValue: row.margin_pct,
            detail: `${row.month} 回本进度 ${row.payback_pct ?? "—"}%`,
          };
        }
        return {
          label: row.shortLabel,
          value: row.cumulative_revenue_minor / 100,
          secondaryValue: row.cumulative_cost_minor / 100,
          detail: `${row.month} 累计净盈亏 ${money(row.cumulative_net_minor, "CNY", { sign: true })}`,
        };
      }),
    [trendRows, trendMode],
  );

  const donutSegments = useMemo(
    () =>
      analytics.venture_totals
        .map((v, idx) => ({
          id: v.venture_id,
          label: v.name,
          value:
            metricMode === "cost"
              ? v.total_cost_minor / 100
              : metricMode === "net"
                ? Math.max(0, v.total_net_minor) / 100
                : v.total_revenue_minor / 100,
          color: ventureColorToken(idx),
        }))
        .filter((s) => s.value > 0),
    [analytics.venture_totals, metricMode],
  );

  return (
    <div className={cn("flex flex-col gap-4", loading && "opacity-75 transition-opacity")}>
      {/* 1. 月度组合趋势卡片 */}
      <section
        id="ventures-monthly-trend"
        className="scroll-mt-24 flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TrendingUp className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">事业组合月度趋势</h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div role="group" aria-label="指标维度" className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              {METRIC_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={metricMode === opt.value}
                  onClick={() => setMetricMode(opt.value)}
                  className={cn(
                    "min-h-7 rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    metricMode === opt.value ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div role="group" aria-label="图表模式" className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={trendMode === opt.value}
                  onClick={() => setTrendMode(opt.value)}
                  className={cn(
                    "min-h-7 rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    trendMode === opt.value ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div role="group" aria-label="时间窗口" className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              {MONTHS_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={months === opt.value}
                  onClick={() => onMonthsChange(opt.value)}
                  className={cn(
                    "min-h-7 rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    months === opt.value ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <ChartUnitBar unit={trendMode === "payback" ? "%" : "元"} right={<span>点击任意月份查分事业明细</span>} />

        {!hasAnyActivity ? (
          <ChartEmptyState
            variant="zero"
            reason="暂无事业月度收支数据"
            detail="为任意事业记录收入或支出后，这里会自动汇总组合月度趋势与累计回本曲线。"
          />
        ) : trendMode === "cumulative" || trendMode === "payback" ? (
          <NativeAreaLineChart
            data={areaData}
            seriesLabel={trendMode === "payback" ? "累计回本率" : "累计收入"}
            secondarySeriesLabel={trendMode === "payback" ? "当月毛利率" : "累计支出"}
            color="var(--positive, var(--state-positive))"
            secondaryColor="var(--negative, var(--state-negative))"
            height={230}
            showZeroLine
            formatValue={(v) => (trendMode === "payback" ? `${v.toFixed(0)}%` : money(Math.round(v * 100)))}
            onPointClick={(_, idx) => setSelectedMonthIdx(idx)}
            ariaLabel={trendMode === "payback" ? "事业回本与毛利率曲线" : "事业累计收入与支出曲线"}
          />
        ) : (
          <NativeBarChart
            data={barData}
            height={230}
            color={
              metricMode === "cost"
                ? "var(--negative, var(--state-negative))"
                : "var(--positive, var(--state-positive))"
            }
            formatValue={(v) => money(Math.round(v * 100), "CNY", { sign: metricMode === "net" })}
            onBarClick={(_, idx) => setSelectedMonthIdx(idx)}
            ariaLabel="事业组合月度柱状图"
          />
        )}
      </section>

      {/* 2. 各事业全周期贡献排行与占比 */}
      <section
        id="ventures-totals"
        className="scroll-mt-24 grid grid-cols-1 gap-4 rounded-xl border border-border bg-card p-4 lg:grid-cols-2"
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <PieChartIcon className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">各事业贡献占比</h2>
          </div>
          <NativeDonutChart
            segments={donutSegments}
            centerLabel={metricMode === "cost" ? "累计支出" : metricMode === "net" ? "正收益事业" : "累计收入"}
            centerValue={money(
              metricMode === "cost"
                ? analytics.grand_total_cost_minor
                : metricMode === "net"
                  ? analytics.grand_total_net_minor
                  : analytics.grand_total_revenue_minor,
            )}
            formatValue={(v) => money(Math.round(v * 100))}
            onSegmentClick={(seg) => seg.id && onSelectVenture?.(seg.id)}
            ariaLabel="各事业累计贡献环形图"
          />
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">全周期盈亏排行</h2>
          </div>
          {analytics.venture_totals.length === 0 ? (
            <ChartEmptyState variant="zero" reason="暂无事业排行" detail="创建并关联账目后显示排行。" />
          ) : (
            <ul className="divide-y divide-border/70">
              {analytics.venture_totals.map((v, idx) => {
                const statusMeta = VENTURE_STATUS_META[v.status as VentureStatus];
                return (
                  <li key={v.venture_id}>
                    <button
                      type="button"
                      onClick={() => onSelectVenture?.(v.venture_id)}
                      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: ventureColorToken(idx) }}
                        />
                        <EntityAvatar
                          entityType="venture"
                          entityId={v.venture_id}
                          fallbackQuery={v.name}
                          size="xs"
                          decorative
                        />
                        <span className="truncate text-sm font-medium text-foreground">{v.name}</span>
                        <Badge variant="outline" className="shrink-0 text-[11px]">
                          {VENTURE_KIND_LABEL[v.kind as VentureKind] ?? v.kind}
                        </Badge>
                        {statusMeta && (
                          <span className="text-[11px] text-muted-foreground">{statusMeta.label}</span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <span
                          className={cn(
                            "num text-sm font-semibold",
                            v.total_net_minor >= 0 ? "text-positive" : "text-negative",
                          )}
                        >
                          {money(v.total_net_minor, "CNY", { sign: true })}
                        </span>
                        <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* 3. 事业 × 月份热力明细矩阵 */}
      <section
        id="ventures-matrix"
        className="scroll-mt-24 flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Table2 className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">事业 × 月份收支矩阵</h2>
          </div>
          <span className="num text-xs text-muted-foreground">
            区间合计 {formatMatrixMoney(matrix.grand_total_minor, metricMode)}
          </span>
        </div>

        {matrix.rows.length === 0 ? (
          <ChartEmptyState variant="zero" reason="暂无矩阵数据" detail="新增事业后按月展示分项矩阵。" />
        ) : (
          <div data-mobile-scroll="true" className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="sticky left-0 bg-card py-2 pr-3 text-left font-medium">事业</th>
                  {matrix.months.map((m) => (
                    <th key={m} className="num px-2 py-2 text-right font-medium">
                      {formatShortMonth(m)}
                    </th>
                  ))}
                  <th className="num py-2 pl-3 text-right font-semibold text-foreground">合计</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {matrix.rows.map((row) => (
                  <tr key={row.venture_id}>
                    <td className="sticky left-0 bg-card py-2 pr-3 font-medium text-foreground">
                      <button
                        type="button"
                        onClick={() => onSelectVenture?.(row.venture_id)}
                        className="inline-flex items-center gap-1.5 rounded text-left hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span
                          aria-hidden="true"
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: row.color }}
                        />
                        <span className="truncate">{row.name}</span>
                      </button>
                    </td>
                    {row.cells.map((cell) => {
                      const val = pickCellMetricMinor(cell, metricMode);
                      return (
                        <td
                          key={cell.month}
                          className={cn(
                            "num rounded px-2 py-2 text-right",
                            cellIntensityClass(val, matrix.max_cell_minor, metricMode),
                          )}
                        >
                          {formatMatrixMoney(val, metricMode)}
                        </td>
                      );
                    })}
                    <td className="num py-2 pl-3 text-right font-semibold text-foreground">
                      {formatMatrixMoney(row.row_total_minor, metricMode)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-border font-semibold text-foreground">
                  <td className="sticky left-0 bg-card py-2 pr-3">月度总计</td>
                  {matrix.month_totals.map((tot, idx) => (
                    <td key={matrix.months[idx] ?? idx} className="num px-2 py-2 text-right">
                      {formatMatrixMoney(tot, metricMode)}
                    </td>
                  ))}
                  <td className="num py-2 pl-3 text-right">
                    {formatMatrixMoney(matrix.grand_total_minor, metricMode)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      <ChartDetailSheet
        open={selectedMonth != null}
        onClose={() => setSelectedMonthIdx(null)}
        title={`事业月度明细 · ${selectedMonth?.month ?? ""}`}
        subtitle="当月各事业按 share_bp 折算的收入、支出与净盈亏"
      >
        {selectedMonth && (
          <div className="flex flex-col gap-3">
            <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
              <dt className="text-muted-foreground">总收入</dt>
              <dd className="num text-right text-positive">+{money(selectedMonth.total_revenue_minor)}</dd>
              <dt className="text-muted-foreground">总支出</dt>
              <dd className="num text-right text-negative">−{money(selectedMonth.total_cost_minor)}</dd>
              <dt className="text-muted-foreground">当月净盈亏</dt>
              <dd className="num text-right font-semibold">
                {money(selectedMonth.total_net_minor, "CNY", { sign: true })}
              </dd>
            </dl>
            <ul className="divide-y divide-border/70 border-t border-border pt-2">
              {selectedMonth.by_venture.map((s) => (
                <li key={s.venture_id} className="flex items-center justify-between py-2 text-xs">
                  <span className="font-medium text-foreground">{s.name}</span>
                  <span className="num text-muted-foreground">
                    收 +{money(s.revenue_minor)} · 支 −{money(s.cost_minor)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </ChartDetailSheet>
    </div>
  );
}
