import { useId, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Briefcase,
  ChevronRight,
  CircleCheck,
  Layers,
  PieChart as PieChartIcon,
  Table2,
  TrendingUp,
} from "lucide-react";
import type {
  VentureLifetimeSummary,
  VenturePortfolioAnalytics,
  VenturePortfolioMonth,
} from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import {
  ChartAreaGradientDef,
  ChartEmptyState,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  InteractiveChartLegend,
  MobileChartReadoutBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useContainerWidth,
  useInteractiveSeries,
  type InteractiveLegendItem,
  type MobileChartReadoutItem,
} from "@/components/yunshu/charts/shared";
import { money } from "@/lib/format";
import { ICONS } from "@/lib/icons";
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

export type VentureTrendMode = "stacked" | "rev_cost" | "cumulative";
export type VentureMonthsWindow = 6 | 12 | 24;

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
  cumulative_net_minor: number;
  [ventureKey: string]: string | number;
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

/** 将 VenturePortfolioAnalytics 转换为 Recharts 月度图表行数据 */
export function buildMonthlyTrendRows(analytics: VenturePortfolioAnalytics): MonthlyTrendRow[] {
  return analytics.monthly_series.map((pt) => {
    const row: MonthlyTrendRow = {
      month: pt.month,
      shortLabel: formatShortMonth(pt.month),
      total_revenue_minor: pt.total_revenue_minor,
      total_cost_minor: pt.total_cost_minor,
      total_net_minor: pt.total_net_minor,
      cumulative_revenue_minor: pt.cumulative_revenue_minor,
      cumulative_net_minor: pt.cumulative_net_minor,
    };
    for (const slice of pt.by_venture) {
      row[`v_${slice.venture_id}`] = slice.revenue_minor;
    }
    return row;
  });
}

/** 构建「事业 × 月份」收入明细矩阵及行列汇总 */
export function buildVentureRevenueMatrix(analytics: VenturePortfolioAnalytics): VentureRevenueMatrix {
  const months = analytics.monthly_series.map((m) => m.month);
  const totalsOrder = analytics.venture_totals;
  const monthSliceLookup = new Map<string, Map<string, { revenue_minor: number; cost_minor: number; net_minor: number }>>();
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
      rowSum += rev;
      monthTotals[mIdx] = (monthTotals[mIdx] ?? 0) + rev;
      if (rev > maxCell) maxCell = rev;
      return { month: m, revenue_minor: rev, cost_minor: cost, net_minor: net };
    });
    grandTotal += rowSum;
    return {
      venture_id: v.venture_id,
      name: v.name,
      kind: v.kind,
      status: v.status,
      color: ventureColorToken(idx),
      cells,
      row_total_minor: rowSum,
      lifetime_total_minor: v.total_revenue_minor,
    };
  });

  return {
    months,
    rows,
    month_totals: monthTotals,
    grand_total_minor: grandTotal,
    max_cell_minor: maxCell,
  };
}

function cellIntensityClass(revenueMinor: number, maxCellMinor: number): string {
  if (revenueMinor <= 0 || maxCellMinor <= 0) return "";
  const ratio = revenueMinor / maxCellMinor;
  if (ratio >= 0.75) return "bg-positive/25 text-foreground font-semibold";
  if (ratio >= 0.45) return "bg-positive/20 text-foreground font-medium";
  if (ratio >= 0.2) return "bg-positive/15 text-foreground";
  return "bg-positive/10 text-foreground";
}

const MONTHS_OPTIONS: readonly { value: VentureMonthsWindow; label: string }[] = [
  { value: 6, label: "近 6 月" },
  { value: 12, label: "近 12 月" },
  { value: 24, label: "近 24 月" },
] as const;

const MODE_OPTIONS: readonly { value: VentureTrendMode; label: string }[] = [
  { value: "stacked", label: "各事业堆叠收入" },
  { value: "rev_cost", label: "收入 vs 成本" },
  { value: "cumulative", label: "累计总收入曲线" },
] as const;

export function VentureAnalyticsCharts({
  analytics,
  months,
  onMonthsChange,
  onSelectVenture,
  loading = false,
}: VentureAnalyticsChartsProps) {
  const uid = useId().replace(/:/g, "");
  const theme = useAccessibleChartTheme();
  const [trendContainerRef, trendWidth] = useContainerWidth<HTMLDivElement>();

  const [trendMode, setTrendMode] = useState<VentureTrendMode>("stacked");
  const [selectedMonthIdx, setSelectedMonthIdx] = useState<number | null>(null);
  const [mobileMonthIdx, setMobileMonthIdx] = useState<number | null>(null);

  const venturesOrdered = analytics.venture_totals;
  const ventureColorById = useMemo(() => {
    const map = new Map<string, string>();
    venturesOrdered.forEach((v, idx) => map.set(v.venture_id, ventureColorToken(idx)));
    return map;
  }, [venturesOrdered]);

  const trendRows = useMemo(() => buildMonthlyTrendRows(analytics), [analytics]);
  const matrix = useMemo(() => buildVentureRevenueMatrix(analytics), [analytics]);

  // 趋势图交互系列（按模式区分）
  const stackedKeys = useMemo(
    () => [...venturesOrdered.map((v) => `v_${v.venture_id}`), "total_net_minor"],
    [venturesOrdered],
  );
  const revCostKeys = useMemo(() => ["total_revenue_minor", "total_cost_minor", "total_net_minor"], []);
  const cumKeys = useMemo(() => ["cumulative_revenue_minor", "cumulative_net_minor"], []);

  const activeTrendKeys = trendMode === "stacked" ? stackedKeys : trendMode === "rev_cost" ? revCostKeys : cumKeys;
  const trendSeries = useInteractiveSeries(activeTrendKeys);

  // 环形图交互系列
  const donutVentures = useMemo(
    () => venturesOrdered.filter((v) => v.total_revenue_minor > 0),
    [venturesOrdered],
  );
  const donutKeys = useMemo(() => donutVentures.map((v) => v.venture_id), [donutVentures]);
  const donutSeries = useInteractiveSeries(donutKeys);

  const hasAnyMonthlyActivity = useMemo(
    () =>
      analytics.monthly_series.some(
        (m) => m.total_revenue_minor > 0 || m.total_cost_minor > 0 || m.total_net_minor !== 0,
      ),
    [analytics.monthly_series],
  );

  // 计算趋势图 Y 轴刻度
  const trendScale = useMemo(() => {
    let minVal = 0;
    let maxVal = 0;
    for (const row of trendRows) {
      if (trendMode === "stacked") {
        let revSum = 0;
        for (const v of venturesOrdered) {
          const k = `v_${v.venture_id}`;
          if (!trendSeries.isMuted(k)) {
            revSum += Number(row[k] ?? 0);
          }
        }
        maxVal = Math.max(maxVal, revSum);
        if (!trendSeries.isMuted("total_net_minor")) {
          minVal = Math.min(minVal, row.total_net_minor);
          maxVal = Math.max(maxVal, row.total_net_minor);
        }
      } else if (trendMode === "rev_cost") {
        if (!trendSeries.isMuted("total_revenue_minor")) maxVal = Math.max(maxVal, row.total_revenue_minor);
        if (!trendSeries.isMuted("total_cost_minor")) maxVal = Math.max(maxVal, row.total_cost_minor);
        if (!trendSeries.isMuted("total_net_minor")) {
          minVal = Math.min(minVal, row.total_net_minor);
          maxVal = Math.max(maxVal, row.total_net_minor);
        }
      } else {
        if (!trendSeries.isMuted("cumulative_revenue_minor")) maxVal = Math.max(maxVal, row.cumulative_revenue_minor);
        if (!trendSeries.isMuted("cumulative_net_minor")) {
          minVal = Math.min(minVal, row.cumulative_net_minor);
          maxVal = Math.max(maxVal, row.cumulative_net_minor);
        }
      }
    }
    return computeNiceScale(minVal, Math.max(maxVal, 100), { tickCount: 5, includeZero: true });
  }, [trendRows, trendMode, venturesOrdered, trendSeries]);

  const xTickInterval = computeTickInterval(trendRows.length, trendWidth, months >= 24 ? 44 : 40);

  const trendLegendItems = useMemo<InteractiveLegendItem[]>(() => {
    if (trendMode === "stacked") {
      return [
        ...venturesOrdered.map((v, idx) => ({
          key: `v_${v.venture_id}`,
          label: v.name,
          color: ventureColorToken(idx),
        })),
        {
          key: "total_net_minor",
          label: "月净收益",
          color: "var(--state-positive)",
          dashed: true,
        },
      ];
    }
    if (trendMode === "rev_cost") {
      return [
        { key: "total_revenue_minor", label: "总收入", color: "var(--state-positive)" },
        { key: "total_cost_minor", label: "总成本", color: "var(--state-negative)" },
        { key: "total_net_minor", label: "净收益", color: "var(--primary)", dashed: true },
      ];
    }
    return [
      { key: "cumulative_revenue_minor", label: "累计总收入", color: "var(--chart-1)" },
      { key: "cumulative_net_minor", label: "累计净收益", color: "var(--state-positive)", dashed: true },
    ];
  }, [trendMode, venturesOrdered]);

  const donutLegendItems = useMemo<InteractiveLegendItem[]>(
    () =>
      donutVentures.map((v) => ({
        key: v.venture_id,
        label: v.name,
        color: ventureColorById.get(v.venture_id) ?? "var(--chart-1)",
        meta: `${(v.share_bp / 100).toFixed(1).replace(/\.0$/, "")}%`,
      })),
    [donutVentures, ventureColorById],
  );

  const visibleDonutData = useMemo(
    () =>
      donutVentures
        .filter((v) => !donutSeries.isMuted(v.venture_id))
        .map((v) => ({
          venture_id: v.venture_id,
          name: v.name,
          value: v.total_revenue_minor,
          share_bp: v.share_bp,
          color: ventureColorById.get(v.venture_id) ?? "var(--chart-1)",
        })),
    [donutVentures, donutSeries, ventureColorById],
  );

  const visibleDonutTotal = useMemo(
    () => visibleDonutData.reduce((s, d) => s + d.value, 0),
    [visibleDonutData],
  );

  const selectedMonth: VenturePortfolioMonth | null =
    selectedMonthIdx != null ? (analytics.monthly_series[selectedMonthIdx] ?? null) : null;

  const mobileReadout: MobileChartReadoutItem | null = useMemo(() => {
    if (mobileMonthIdx == null) return null;
    const pt = analytics.monthly_series[mobileMonthIdx];
    if (!pt) return null;
    return {
      title: pt.month,
      value: `+${money(pt.total_revenue_minor)}`,
      subtitle: `成本 ${money(pt.total_cost_minor)} · 净 ${money(pt.total_net_minor, "CNY", { sign: true })}`,
      color: "var(--state-positive)",
    };
  }, [mobileMonthIdx, analytics.monthly_series]);

  const openMonthDetail = (idx: number) => {
    if (idx < 0 || idx >= analytics.monthly_series.length) return;
    setSelectedMonthIdx(idx);
    setMobileMonthIdx(idx);
  };

  return (
    <div className="flex flex-col gap-6" data-testid="venture-analytics-studio">
      {/* 1. 每月事业收入趋势 */}
      <section
        id="ventures-monthly-trend"
        data-testid="ventures-monthly-trend"
        className="scroll-mt-24 flex flex-col gap-3 rounded-xl border border-border bg-card p-5 max-md:p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <BarChart3 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h2 className="text-base font-semibold text-foreground">每月事业收入趋势</h2>
            </div>
            <p className="text-xs text-muted-foreground">
              点击任意月份柱条可展开当月各事业收入、成本、净收益与产出明细。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 视图模式切换 */}
            <div
              role="group"
              aria-label="趋势图视图模式"
              className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
            >
              {MODE_OPTIONS.map((opt) => {
                const active = trendMode === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    data-testid={`trend-mode-${opt.value}`}
                    onClick={() => setTrendMode(opt.value)}
                    className={cn(
                      "inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* 时间窗口切换 */}
            <div
              role="group"
              aria-label="趋势图时间范围"
              className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
            >
              {MONTHS_OPTIONS.map((opt) => {
                const active = months === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    disabled={loading}
                    data-testid={`trend-months-${opt.value}`}
                    onClick={() => onMonthsChange(opt.value)}
                    className={cn(
                      "inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <ChartUnitBar
          unit="元（CNY）"
          right={
            <span className="num text-[11px] text-muted-foreground">
              窗口：{analytics.monthly_series[0]?.month ?? "—"} 至 {analytics.anchor_month}
            </span>
          }
        />

        <InteractiveChartLegend
          items={trendLegendItems}
          muted={trendSeries.muted}
          hoveredKey={trendSeries.hoveredKey}
          onHover={trendSeries.setHoveredKey}
          onToggleMute={trendSeries.toggleMute}
          onIsolate={trendSeries.isolate}
          onReset={trendSeries.reset}
        />

        <MobileChartReadoutBar
          activeItem={mobileReadout}
          onInspect={mobileMonthIdx != null ? () => setSelectedMonthIdx(mobileMonthIdx) : undefined}
          onDismiss={() => setMobileMonthIdx(null)}
        />

        {!hasAnyMonthlyActivity ? (
          <ChartEmptyState
            reason="所选时间窗口内暂无事业收支记录"
            detail="点击页面右上角「+ 记事业收入」或挂载账本流水后，将自动绘制每月趋势。"
          />
        ) : (
          <div ref={trendContainerRef} className="h-72 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              {trendMode === "cumulative" ? (
                <AreaChart
                  data={trendRows}
                  margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
                  onClick={(state, evt) => {
                    const idx = resolveRechartsClickIndex(state, trendRows, "shortLabel", evt);
                    if (idx != null) openMonthDetail(idx);
                  }}
                >
                  <defs>
                    <ChartAreaGradientDef id={`vent-cum-rev-${uid}`} color="var(--chart-1)" topOpacity={0.28} bottomOpacity={0.02} />
                    <ChartAreaGradientDef id={`vent-cum-net-${uid}`} color="var(--state-positive)" topOpacity={0.18} bottomOpacity={0.01} />
                  </defs>
                  <CartesianGrid stroke={theme.grid} strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="shortLabel"
                    interval={xTickInterval}
                    tick={{ fill: theme.muted, fontSize: 11 }}
                    axisLine={{ stroke: theme.grid }}
                    tickLine={false}
                  />
                  <YAxis
                    domain={trendScale.domain}
                    ticks={trendScale.ticks}
                    tickFormatter={formatChartMoneyAxis}
                    tick={{ fill: theme.muted, fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={64}
                  />
                  <ReferenceLine y={0} stroke={theme.grid} strokeWidth={1} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const row = payload[0]?.payload as MonthlyTrendRow | undefined;
                      if (!row) return null;
                      return (
                        <ChartTooltipCard
                          title={row.month}
                          value={money(row.cumulative_revenue_minor)}
                          subtitle="窗口内累计总收入 · 点击查看当月明细"
                          icon={TrendingUp}
                        >
                          <ChartTooltipRow
                            label="累计总收入"
                            value={money(row.cumulative_revenue_minor)}
                            color="var(--chart-1)"
                            valueClassName="text-positive"
                          />
                          <ChartTooltipRow
                            label="累计净收益"
                            value={money(row.cumulative_net_minor, "CNY", { sign: true })}
                            color="var(--state-positive)"
                            valueClassName={row.cumulative_net_minor >= 0 ? "text-positive" : "text-negative"}
                          />
                          <ChartTooltipRow
                            label="当月新增收入"
                            value={`+${money(row.total_revenue_minor)}`}
                            color="var(--primary)"
                          />
                        </ChartTooltipCard>
                      );
                    }}
                  />
                  {!trendSeries.isMuted("cumulative_revenue_minor") && (
                    <Area
                      type="monotone"
                      dataKey="cumulative_revenue_minor"
                      name="累计总收入"
                      stroke="var(--chart-1)"
                      strokeWidth={2}
                      fill={`url(#vent-cum-rev-${uid})`}
                      fillOpacity={trendSeries.getOpacity("cumulative_revenue_minor")}
                      strokeOpacity={trendSeries.getOpacity("cumulative_revenue_minor")}
                      activeDot={{ r: 4 }}
                      isAnimationActive={false}
                    />
                  )}
                  {!trendSeries.isMuted("cumulative_net_minor") && (
                    <Area
                      type="monotone"
                      dataKey="cumulative_net_minor"
                      name="累计净收益"
                      stroke="var(--state-positive)"
                      strokeWidth={2}
                      strokeDasharray="4 3"
                      fill={`url(#vent-cum-net-${uid})`}
                      fillOpacity={trendSeries.getOpacity("cumulative_net_minor")}
                      strokeOpacity={trendSeries.getOpacity("cumulative_net_minor")}
                      activeDot={{ r: 4 }}
                      isAnimationActive={false}
                    />
                  )}
                </AreaChart>
              ) : (
                <ComposedChart
                  data={trendRows}
                  margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
                  onClick={(state, evt) => {
                    const idx = resolveRechartsClickIndex(state, trendRows, "shortLabel", evt);
                    if (idx != null) openMonthDetail(idx);
                  }}
                >
                  <CartesianGrid stroke={theme.grid} strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="shortLabel"
                    interval={xTickInterval}
                    tick={{ fill: theme.muted, fontSize: 11 }}
                    axisLine={{ stroke: theme.grid }}
                    tickLine={false}
                  />
                  <YAxis
                    domain={trendScale.domain}
                    ticks={trendScale.ticks}
                    tickFormatter={formatChartMoneyAxis}
                    tick={{ fill: theme.muted, fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={64}
                  />
                  <ReferenceLine y={0} stroke={theme.grid} strokeWidth={1} />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const row = payload[0]?.payload as MonthlyTrendRow | undefined;
                      if (!row) return null;
                      const monthObj = analytics.monthly_series.find((m) => m.month === row.month);
                      return (
                        <ChartTooltipCard
                          title={row.month}
                          value={`+${money(row.total_revenue_minor)}`}
                          subtitle="点击柱条打开当月分事业明细"
                          icon={Layers}
                        >
                          {trendMode === "stacked" ? (
                            <>
                              {(monthObj?.by_venture ?? [])
                                .filter((s) => s.revenue_minor > 0)
                                .sort((a, b) => b.revenue_minor - a.revenue_minor)
                                .map((s) => (
                                  <ChartTooltipRow
                                    key={s.venture_id}
                                    label={s.name}
                                    value={`+${money(s.revenue_minor)}`}
                                    color={ventureColorById.get(s.venture_id) ?? "var(--chart-1)"}
                                    dimmed={trendSeries.isMuted(`v_${s.venture_id}`)}
                                  />
                                ))}
                              <ChartTooltipRow
                                label="月度成本合计"
                                value={`−${money(row.total_cost_minor)}`}
                                color="var(--state-negative)"
                                valueClassName="text-negative"
                              />
                              <ChartTooltipRow
                                label="月度净收益"
                                value={money(row.total_net_minor, "CNY", { sign: true })}
                                color="var(--state-positive)"
                                valueClassName={row.total_net_minor >= 0 ? "text-positive" : "text-negative"}
                              />
                            </>
                          ) : (
                            <>
                              <ChartTooltipRow
                                label="月度总收入"
                                value={`+${money(row.total_revenue_minor)}`}
                                color="var(--state-positive)"
                                valueClassName="text-positive"
                              />
                              <ChartTooltipRow
                                label="月度总成本"
                                value={`−${money(row.total_cost_minor)}`}
                                color="var(--state-negative)"
                                valueClassName="text-negative"
                              />
                              <ChartTooltipRow
                                label="月度净收益"
                                value={money(row.total_net_minor, "CNY", { sign: true })}
                                color="var(--primary)"
                                valueClassName={row.total_net_minor >= 0 ? "text-positive" : "text-negative"}
                              />
                            </>
                          )}
                        </ChartTooltipCard>
                      );
                    }}
                  />
                  {trendMode === "stacked" ? (
                    <>
                      {venturesOrdered.map((v, idx) => {
                        const key = `v_${v.venture_id}`;
                        if (trendSeries.isMuted(key)) return null;
                        const color = ventureColorToken(idx);
                        return (
                          <Bar
                            key={key}
                            dataKey={key}
                            name={v.name}
                            stackId="venture-rev"
                            fill={color}
                            fillOpacity={trendSeries.getOpacity(key)}
                            maxBarSize={36}
                            radius={[2, 2, 0, 0]}
                            cursor="pointer"
                            isAnimationActive={false}
                          />
                        );
                      })}
                      {!trendSeries.isMuted("total_net_minor") && (
                        <Line
                          type="monotone"
                          dataKey="total_net_minor"
                          name="月净收益"
                          stroke="var(--state-positive)"
                          strokeWidth={2}
                          strokeDasharray="4 3"
                          dot={{ r: 3, fill: "var(--card)", stroke: "var(--state-positive)", strokeWidth: 2 }}
                          activeDot={{ r: 5 }}
                          strokeOpacity={trendSeries.getOpacity("total_net_minor")}
                          isAnimationActive={false}
                        />
                      )}
                    </>
                  ) : (
                    <>
                      {!trendSeries.isMuted("total_revenue_minor") && (
                        <Bar
                          dataKey="total_revenue_minor"
                          name="总收入"
                          fill="var(--state-positive)"
                          fillOpacity={trendSeries.getOpacity("total_revenue_minor")}
                          maxBarSize={26}
                          radius={[4, 4, 0, 0]}
                          cursor="pointer"
                          isAnimationActive={false}
                        />
                      )}
                      {!trendSeries.isMuted("total_cost_minor") && (
                        <Bar
                          dataKey="total_cost_minor"
                          name="总成本"
                          fill="var(--state-negative)"
                          fillOpacity={trendSeries.getOpacity("total_cost_minor")}
                          maxBarSize={26}
                          radius={[4, 4, 0, 0]}
                          cursor="pointer"
                          isAnimationActive={false}
                        />
                      )}
                      {!trendSeries.isMuted("total_net_minor") && (
                        <Line
                          type="monotone"
                          dataKey="total_net_minor"
                          name="净收益"
                          stroke="var(--primary)"
                          strokeWidth={2}
                          dot={{ r: 3, fill: "var(--card)", stroke: "var(--primary)", strokeWidth: 2 }}
                          activeDot={{ r: 5 }}
                          strokeOpacity={trendSeries.getOpacity("total_net_minor")}
                          isAnimationActive={false}
                        />
                      )}
                    </>
                  )}
                </ComposedChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* 2. 各事业累计总收入与占比 */}
      <section
        id="ventures-totals"
        data-testid="ventures-totals"
        className="scroll-mt-24 flex flex-col gap-4 rounded-xl border border-border bg-card p-5 max-md:p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <PieChartIcon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h2 className="text-base font-semibold text-foreground">各事业累计总收入与占比</h2>
            </div>
            <p className="text-xs text-muted-foreground">
              全生命周期口径统计每个事业的累计总收入、月均收入、历史最高月与目标达成度。
            </p>
          </div>
          <span className="num text-xs text-muted-foreground">
            共 {venturesOrdered.length} 个事业 · 累计总收入 {money(analytics.grand_total_revenue_minor)}
          </span>
        </div>

        <div className="grid gap-6 lg:grid-cols-[minmax(260px,340px)_1fr]">
          {/* 左侧：交互式环形占比图 */}
          <div className="flex flex-col items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted/15 p-4">
            {donutVentures.length === 0 ? (
              <div className="flex h-56 w-full items-center justify-center">
                <ChartEmptyState
                  reason="暂无已归属的事业收入"
                  detail="记录第一笔事业收入后，将在此呈现各事业收入占比分布。"
                />
              </div>
            ) : (
              <>
                <div className="relative h-56 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={visibleDonutData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius="58%"
                        outerRadius="86%"
                        paddingAngle={visibleDonutData.length > 1 ? 2 : 0}
                        stroke="var(--card)"
                        strokeWidth={2}
                        isAnimationActive={false}
                        onClick={(_, idx) => {
                          const target = visibleDonutData[idx];
                          if (target && onSelectVenture) onSelectVenture(target.venture_id);
                        }}
                      >
                        {visibleDonutData.map((entry) => (
                          <Cell
                            key={entry.venture_id}
                            fill={entry.color}
                            fillOpacity={donutSeries.getOpacity(entry.venture_id)}
                            cursor={onSelectVenture ? "pointer" : "default"}
                          />
                        ))}
                      </Pie>
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload || payload.length === 0) return null;
                          const item = payload[0]?.payload as {
                            name: string;
                            value: number;
                            share_bp: number;
                            color: string;
                          } | undefined;
                          if (!item) return null;
                          return (
                            <ChartTooltipCard
                              title={item.name}
                              value={money(item.value)}
                              subtitle={`占全部事业总收入 ${(item.share_bp / 100).toFixed(1).replace(/\.0$/, "")}%`}
                            >
                              <ChartTooltipRow
                                label="累计总收入"
                                value={money(item.value)}
                                color={item.color}
                                valueClassName="text-positive"
                              />
                            </ChartTooltipCard>
                          );
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  {/* 中心累计总收入读数 */}
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span className="text-[11px] text-muted-foreground">
                      {donutSeries.hasMuted ? "已选事业总收入" : "全部事业总收入"}
                    </span>
                    <span className="num text-xl font-semibold tracking-tight text-foreground">
                      {money(visibleDonutTotal, "CNY", { whole: visibleDonutTotal >= 1000000 })}
                    </span>
                  </div>
                </div>

                <InteractiveChartLegend
                  items={donutLegendItems}
                  muted={donutSeries.muted}
                  hoveredKey={donutSeries.hoveredKey}
                  onHover={donutSeries.setHoveredKey}
                  onToggleMute={donutSeries.toggleMute}
                  onIsolate={donutSeries.isolate}
                  onReset={donutSeries.reset}
                  className="justify-center"
                />
              </>
            )}
          </div>

          {/* 右侧：各事业累计总收入与净收益排行列表 */}
          <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
            {venturesOrdered.map((item) => (
              <VentureLifetimeRow
                key={item.venture_id}
                item={item}
                color={ventureColorById.get(item.venture_id) ?? "var(--chart-1)"}
                highlighted={donutSeries.hoveredKey === item.venture_id}
                dimmed={donutSeries.hoveredKey != null && donutSeries.hoveredKey !== item.venture_id}
                onHover={(hovered) => donutSeries.setHoveredKey(hovered ? item.venture_id : null)}
                onSelect={onSelectVenture ? () => onSelectVenture(item.venture_id) : undefined}
              />
            ))}
          </div>
        </div>
      </section>

      {/* 3. 事业 × 月份收入明细矩阵 */}
      <section
        id="ventures-matrix"
        data-testid="ventures-matrix"
        className="scroll-mt-24 flex flex-col gap-3 rounded-xl border border-border bg-card p-5 max-md:p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <Table2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h2 className="text-base font-semibold text-foreground">事业 × 月份收入明细矩阵</h2>
            </div>
            <p className="text-xs text-muted-foreground">
              横向对比每个事业的逐月收入，右侧固定汇总各事业总收入，底部汇总每月全部事业合计收入。
            </p>
          </div>
          <span className="num text-xs text-muted-foreground">
            {months} 个月窗口合计 {money(matrix.grand_total_minor)}
          </span>
        </div>

        <div
          data-mobile-scroll
          className="overflow-x-auto rounded-lg border border-border"
        >
          <table className="w-full border-collapse text-xs" data-testid="ventures-matrix-table">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                <th
                  scope="col"
                  className="sticky left-0 z-10 min-w-36 border-r border-border bg-card px-3 py-2.5 text-left font-medium"
                >
                  事业
                </th>
                {matrix.months.map((m, idx) => (
                  <th key={m} scope="col" className="min-w-20 px-2.5 py-2.5 text-right font-medium whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => openMonthDetail(idx)}
                      className="num inline-flex h-6 items-center rounded px-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {m}
                    </button>
                  </th>
                ))}
                <th
                  scope="col"
                  className="sticky right-0 z-10 min-w-28 border-l border-border bg-card px-3 py-2.5 text-right font-semibold text-foreground whitespace-nowrap"
                >
                  事业总收入
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {matrix.rows.map((row) => {
                const kindIcon = ICONS.venture[row.kind as VentureKind] ?? Briefcase;
                return (
                  <tr key={row.venture_id} className="transition-colors hover:bg-muted/20">
                    <th
                      scope="row"
                      className="sticky left-0 z-10 border-r border-border bg-card px-3 py-2 text-left font-medium text-foreground"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectVenture?.(row.venture_id)}
                        className="flex h-8 w-full min-w-0 items-center gap-2 rounded text-left transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: row.color }}
                          aria-hidden="true"
                        />
                        <EntityAvatar
                          entityType="venture"
                          entityId={row.venture_id}
                          fallbackQuery={row.name}
                          fallbackIcon={kindIcon}
                          size="xs"
                        />
                        <span className="truncate">{row.name}</span>
                      </button>
                    </th>
                    {row.cells.map((cell, mIdx) => (
                      <td
                        key={cell.month}
                        className={cn(
                          "num px-2.5 py-2 text-right whitespace-nowrap transition-colors",
                          cellIntensityClass(cell.revenue_minor, matrix.max_cell_minor),
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => openMonthDetail(mIdx)}
                          className="num inline-flex h-6 w-full items-center justify-end rounded px-1 text-right focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          aria-label={`${row.name} ${cell.month} 收入 ${cell.revenue_minor > 0 ? money(cell.revenue_minor) : "无收入"}`}
                        >
                          {cell.revenue_minor > 0 ? money(cell.revenue_minor) : (
                            <span className="text-muted-foreground/60">—</span>
                          )}
                        </button>
                      </td>
                    ))}
                    <td className="num sticky right-0 z-10 border-l border-border bg-card px-3 py-2 text-right font-semibold whitespace-nowrap text-positive">
                      {row.row_total_minor > 0 ? money(row.row_total_minor) : (
                        <span className="font-normal text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-border bg-muted/35 font-semibold text-foreground">
                <th
                  scope="row"
                  className="sticky left-0 z-10 border-r border-border bg-muted px-3 py-2.5 text-left text-xs font-semibold"
                >
                  每月全部事业合计
                </th>
                {matrix.month_totals.map((total, idx) => (
                  <td key={matrix.months[idx] ?? idx} className="num px-2.5 py-2.5 text-right whitespace-nowrap">
                    {total > 0 ? money(total) : <span className="font-normal text-muted-foreground">—</span>}
                  </td>
                ))}
                <td
                  data-testid="ventures-matrix-grand-total"
                  className="num sticky right-0 z-10 border-l border-border bg-muted px-3 py-2.5 text-right font-semibold whitespace-nowrap text-positive"
                >
                  {money(matrix.grand_total_minor)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* 月份柱条下钻抽屉 */}
      <ChartDetailSheet
        open={selectedMonth != null}
        onClose={() => setSelectedMonthIdx(null)}
        title={selectedMonth ? `${selectedMonth.month} 事业月度收支明细` : "月度收支明细"}
        subtitle={
          selectedMonth
            ? `总收入 +${money(selectedMonth.total_revenue_minor)} · 总成本 ${money(selectedMonth.total_cost_minor)} · 净收益 ${money(selectedMonth.total_net_minor, "CNY", { sign: true })}`
            : undefined
        }
        size="md"
        navigation={
          selectedMonthIdx != null && analytics.monthly_series.length > 1
            ? {
                index: selectedMonthIdx,
                total: analytics.monthly_series.length,
                prevLabel: "上一个月",
                nextLabel: "下一个月",
                onPrev: () => setSelectedMonthIdx(Math.max(0, selectedMonthIdx - 1)),
                onNext: () => setSelectedMonthIdx(Math.min(analytics.monthly_series.length - 1, selectedMonthIdx + 1)),
              }
            : undefined
        }
      >
        {selectedMonth && (
          <div className="flex flex-col gap-4" data-testid="venture-month-detail-sheet">
            <div className="grid grid-cols-3 gap-2 rounded-lg border border-border bg-muted/20 p-3 text-xs">
              <div className="flex flex-col gap-0.5">
                <span className="text-muted-foreground">当月总收入</span>
                <span className="num text-base font-semibold text-positive">
                  +{money(selectedMonth.total_revenue_minor)}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 border-l border-border pl-2.5">
                <span className="text-muted-foreground">当月总成本</span>
                <span className="num text-base font-semibold text-negative">
                  −{money(selectedMonth.total_cost_minor)}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 border-l border-border pl-2.5">
                <span className="text-muted-foreground">当月净收益</span>
                <span
                  className={cn(
                    "num text-base font-semibold",
                    selectedMonth.total_net_minor >= 0 ? "text-positive" : "text-negative",
                  )}
                >
                  {money(selectedMonth.total_net_minor, "CNY", { sign: true })}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">各事业当月拆解</h3>
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                {[...selectedMonth.by_venture]
                  .sort((a, b) => b.revenue_minor - a.revenue_minor || b.net_minor - a.net_minor)
                  .map((slice) => {
                    const kindIcon = ICONS.venture[slice.kind as VentureKind] ?? Briefcase;
                    const color = ventureColorById.get(slice.venture_id) ?? "var(--chart-1)";
                    return (
                      <li key={slice.venture_id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: color }}
                            aria-hidden="true"
                          />
                          <EntityAvatar
                            entityType="venture"
                            entityId={slice.venture_id}
                            fallbackQuery={slice.name}
                            fallbackIcon={kindIcon}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-foreground">{slice.name}</p>
                            <p className="num text-[11px] text-muted-foreground">
                              成本 {money(slice.cost_minor)}
                              {slice.output_count > 0 ? ` · 产出 ${slice.output_count} ${slice.unit_label || "期"}` : ""}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                          <span className="num text-sm font-semibold text-positive">
                            +{money(slice.revenue_minor)}
                          </span>
                          <span
                            className={cn(
                              "num text-[11px]",
                              slice.net_minor >= 0 ? "text-positive" : "text-negative",
                            )}
                          >
                            净 {money(slice.net_minor, "CNY", { sign: true })}
                          </span>
                        </div>
                      </li>
                    );
                  })}
              </ul>
            </div>
          </div>
        )}
      </ChartDetailSheet>
    </div>
  );
}

function VentureLifetimeRow({
  item,
  color,
  highlighted,
  dimmed,
  onHover,
  onSelect,
}: {
  item: VentureLifetimeSummary;
  color: string;
  highlighted: boolean;
  dimmed: boolean;
  onHover: (hovered: boolean) => void;
  onSelect?: () => void;
}) {
  const kind = (["content", "service", "product", "other"].includes(item.kind) ? item.kind : "other") as VentureKind;
  const status = (["active", "paused", "ended"].includes(item.status) ? item.status : "active") as VentureStatus;
  const KindIcon = ICONS.venture[kind] ?? Briefcase;
  const statusMeta = VENTURE_STATUS_META[status];
  const mom = formatMomDelta(item.current_month_revenue_minor, item.prev_month_revenue_minor);
  const sharePct = (item.share_bp / 100).toFixed(1).replace(/\.0$/, "");
  const marginPct = item.total_revenue_minor > 0 ? `${Math.round(item.margin_bp / 100)}%` : "—";
  const targetPct = item.revenue_target_minor && item.revenue_target_minor > 0 ? Math.min(100, Math.round(item.target_progress_bp / 100)) : null;

  return (
    <button
      type="button"
      data-testid={`venture-total-row-${item.venture_id}`}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onFocus={() => onHover(true)}
      onBlur={() => onHover(false)}
      onClick={onSelect}
      className={cn(
        "flex w-full flex-col gap-2 px-4 py-3 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        highlighted ? "bg-primary/5" : "hover:bg-muted/35",
        dimmed && "opacity-60",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
          <EntityAvatar
            entityType="venture"
            entityId={item.venture_id}
            fallbackQuery={item.name}
            fallbackIcon={KindIcon}
            size="sm"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-sm font-semibold text-foreground">{item.name}</span>
              <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">
                {VENTURE_KIND_LABEL[kind]}
              </Badge>
              {item.paid_back && (
                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-positive">
                  <CircleCheck className="size-3" aria-hidden="true" />
                  已回本
                </span>
              )}
              {status !== "active" && (
                <span className="text-[11px] text-muted-foreground">· {statusMeta.label}</span>
              )}
            </div>
            <div className="num flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
              <span>月均 {money(item.avg_monthly_revenue_minor)}</span>
              <span>
                峰值 {item.best_month ? `${item.best_month} (${money(item.best_month_revenue_minor)})` : "—"}
              </span>
              <span>毛利率 {marginPct}</span>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div className="flex flex-col items-end gap-0.5 text-right">
            <div className="flex items-baseline gap-1.5">
              <span className="num text-base font-semibold text-foreground">
                {money(item.total_revenue_minor)}
              </span>
              <span className="num text-[11px] text-muted-foreground">{sharePct}%</span>
            </div>
            <div className="num flex items-center gap-1.5 text-[11px]">
              <span className="text-muted-foreground">本月 {money(item.current_month_revenue_minor)}</span>
              {mom && (
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0 text-[11px] font-medium",
                    mom.tone === "positive" && "bg-positive-bg text-positive",
                    mom.tone === "negative" && "bg-negative-bg text-negative",
                    mom.tone === "neutral" && "bg-muted text-muted-foreground",
                  )}
                >
                  {mom.tone === "positive" ? (
                    <ArrowUpRight className="size-3" aria-hidden="true" />
                  ) : mom.tone === "negative" ? (
                    <ArrowDownRight className="size-3" aria-hidden="true" />
                  ) : null}
                  {mom.text}
                </span>
              )}
              <span className={item.total_net_minor >= 0 ? "text-positive" : "text-negative"}>
                净 {money(item.total_net_minor, "CNY", { sign: true })}
              </span>
            </div>
          </div>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </div>
      </div>

      {/* 目标达成进度条（仅当设定目标收入时显示） */}
      {targetPct != null && item.revenue_target_minor != null && (
        <div className="flex items-center gap-2 pl-5">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div
              className="h-full rounded-full transition-[width] duration-200"
              style={{ width: `${Math.max(2, targetPct)}%`, backgroundColor: color }}
            />
          </div>
          <span className="num shrink-0 text-[11px] text-muted-foreground">
            目标 {money(item.revenue_target_minor, "CNY", { whole: true })} · {Math.round(item.target_progress_bp / 100)}%
          </span>
        </div>
      )}
    </button>
  );
}
