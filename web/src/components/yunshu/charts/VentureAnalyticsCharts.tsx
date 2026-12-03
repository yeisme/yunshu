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

/** 将 VenturePortfolioAnalytics 转换为 Recharts 月度图表行数据（含收入、支出、净盈亏分事业切片） */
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
  const uid = useId().replace(/:/g, "");
  const theme = useAccessibleChartTheme();
  const [trendContainerRef, trendWidth] = useContainerWidth<HTMLDivElement>();

  const [metricMode, setMetricMode] = useState<VentureMetricMode>("net");
  const [trendMode, setTrendMode] = useState<VentureTrendMode>("rev_cost");
  const [selectedMonthIdx, setSelectedMonthIdx] = useState<number | null>(null);
  const [mobileMonthIdx, setMobileMonthIdx] = useState<number | null>(null);
  const [focusedVentureId, setFocusedVentureId] = useState<string | null>(null);

  const venturesOrdered = useMemo(() => {
    const list = [...analytics.venture_totals];
    if (metricMode === "cost") {
      return list.sort((a, b) => b.total_cost_minor - a.total_cost_minor || b.total_revenue_minor - a.total_revenue_minor);
    }
    if (metricMode === "net") {
      return list.sort((a, b) => b.total_net_minor - a.total_net_minor || b.total_revenue_minor - a.total_revenue_minor);
    }
    return list;
  }, [analytics.venture_totals, metricMode]);

  const focusedVenture = useMemo(
    () => venturesOrdered.find((v) => v.venture_id === focusedVentureId) ?? null,
    [venturesOrdered, focusedVentureId],
  );
  const toggleFocusVenture = (ventureId: string) => {
    setFocusedVentureId((cur) => (cur === ventureId ? null : ventureId));
  };
  const ventureColorById = useMemo(() => {
    const map = new Map<string, string>();
    analytics.venture_totals.forEach((v, idx) => map.set(v.venture_id, ventureColorToken(idx)));
    return map;
  }, [analytics.venture_totals]);

  const trendRows = useMemo(() => buildMonthlyTrendRows(analytics), [analytics]);
  const matrix = useMemo(() => buildVentureRevenueMatrix(analytics, metricMode), [analytics, metricMode]);

  const stackedPrefix = metricMode === "cost" ? "c_" : metricMode === "net" ? "n_" : "v_";
  const stackedOverlayKey =
    metricMode === "cost" ? "total_cost_minor" : metricMode === "revenue" ? "total_net_minor" : "total_net_minor";

  const stackedKeys = useMemo(
    () => [...venturesOrdered.map((v) => `${stackedPrefix}${v.venture_id}`), stackedOverlayKey],
    [venturesOrdered, stackedPrefix, stackedOverlayKey],
  );
  const revCostKeys = useMemo(() => ["total_revenue_minor", "total_cost_minor", "total_net_minor"], []);
  const cumKeys = useMemo(
    () => ["cumulative_revenue_minor", "cumulative_cost_minor", "cumulative_net_minor"],
    [],
  );
  const paybackKeys = useMemo(
    () => ["cumulative_revenue_minor", "cumulative_cost_minor", "payback_pct", "margin_pct"],
    [],
  );

  const activeTrendKeys =
    trendMode === "stacked"
      ? stackedKeys
      : trendMode === "rev_cost"
        ? revCostKeys
        : trendMode === "payback"
          ? paybackKeys
          : cumKeys;
  const trendSeries = useInteractiveSeries(activeTrendKeys);

  // 环形图交互系列（按指标切换：收入 / 支出 / 正净收益）
  const donutVentures = useMemo(() => {
    if (metricMode === "cost") {
      return venturesOrdered.filter((v) => v.total_cost_minor > 0);
    }
    if (metricMode === "net") {
      return venturesOrdered.filter((v) => v.total_net_minor > 0);
    }
    return venturesOrdered.filter((v) => v.total_revenue_minor > 0);
  }, [venturesOrdered, metricMode]);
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
        let posSum = 0;
        let negSum = 0;
        for (const v of venturesOrdered) {
          const k = `${stackedPrefix}${v.venture_id}`;
          if (!trendSeries.isMuted(k)) {
            const val = Number(row[k] ?? 0);
            if (val >= 0) posSum += val;
            else negSum += val;
          }
        }
        maxVal = Math.max(maxVal, posSum);
        minVal = Math.min(minVal, negSum);
        if (!trendSeries.isMuted(stackedOverlayKey)) {
          const ov = Number(row[stackedOverlayKey] ?? 0);
          minVal = Math.min(minVal, ov);
          maxVal = Math.max(maxVal, ov);
        }
      } else if (trendMode === "rev_cost") {
        if (!trendSeries.isMuted("total_revenue_minor")) maxVal = Math.max(maxVal, row.total_revenue_minor);
        if (!trendSeries.isMuted("total_cost_minor")) maxVal = Math.max(maxVal, row.total_cost_minor);
        if (!trendSeries.isMuted("total_net_minor")) {
          minVal = Math.min(minVal, row.total_net_minor);
          maxVal = Math.max(maxVal, row.total_net_minor);
        }
      } else if (trendMode === "payback") {
        if (!trendSeries.isMuted("cumulative_revenue_minor")) maxVal = Math.max(maxVal, row.cumulative_revenue_minor);
        if (!trendSeries.isMuted("cumulative_cost_minor")) maxVal = Math.max(maxVal, row.cumulative_cost_minor);
      } else {
        if (!trendSeries.isMuted("cumulative_revenue_minor")) maxVal = Math.max(maxVal, row.cumulative_revenue_minor);
        if (!trendSeries.isMuted("cumulative_cost_minor")) maxVal = Math.max(maxVal, row.cumulative_cost_minor);
        if (!trendSeries.isMuted("cumulative_net_minor")) {
          minVal = Math.min(minVal, row.cumulative_net_minor);
          maxVal = Math.max(maxVal, row.cumulative_net_minor);
        }
      }
    }
    return computeNiceScale(minVal, Math.max(maxVal, 100), { tickCount: 5, includeZero: true });
  }, [trendRows, trendMode, venturesOrdered, trendSeries, stackedPrefix, stackedOverlayKey]);

  const paybackPctMax = useMemo(() => {
    let peak = 120;
    for (const row of trendRows) {
      if (row.payback_pct != null && Number.isFinite(row.payback_pct)) peak = Math.max(peak, row.payback_pct);
      if (row.margin_pct != null && Number.isFinite(row.margin_pct)) peak = Math.max(peak, row.margin_pct);
    }
    return Math.ceil(peak / 50) * 50;
  }, [trendRows]);

  const xTickInterval = computeTickInterval(trendRows.length, trendWidth, months >= 24 ? 44 : 40);

  const trendLegendItems = useMemo<InteractiveLegendItem[]>(() => {
    if (trendMode === "stacked") {
      return [
        ...venturesOrdered.map((v) => ({
          key: `${stackedPrefix}${v.venture_id}`,
          label: v.name,
          color: ventureColorById.get(v.venture_id) ?? "var(--chart-1)",
        })),
        {
          key: stackedOverlayKey,
          label: metricMode === "cost" ? "月总支出" : "月净盈亏",
          color: metricMode === "cost" ? "var(--state-negative)" : "var(--state-positive)",
          dashed: true,
        },
      ];
    }
    if (trendMode === "rev_cost") {
      return [
        { key: "total_revenue_minor", label: "总收入", color: "var(--state-positive)" },
        { key: "total_cost_minor", label: "总支出", color: "var(--state-negative)" },
        { key: "total_net_minor", label: "净盈亏", color: "var(--primary)", dashed: true },
      ];
    }
    if (trendMode === "payback") {
      return [
        { key: "cumulative_revenue_minor", label: "累计收入", color: "var(--state-positive)" },
        { key: "cumulative_cost_minor", label: "累计支出", color: "var(--state-negative)" },
        { key: "payback_pct", label: "累计回本率 (%)", color: "var(--primary)" },
        { key: "margin_pct", label: "月毛利率 (%)", color: "var(--chart-3)", dashed: true },
      ];
    }
    return [
      { key: "cumulative_revenue_minor", label: "累计总收入", color: "var(--state-positive)" },
      { key: "cumulative_cost_minor", label: "累计总支出", color: "var(--state-negative)" },
      { key: "cumulative_net_minor", label: "累计净盈亏", color: "var(--primary)", dashed: true },
    ];
  }, [trendMode, venturesOrdered, ventureColorById, stackedPrefix, stackedOverlayKey, metricMode]);

  const donutTotalBase = useMemo(() => {
    if (metricMode === "cost") {
      return donutVentures.reduce((s, v) => s + v.total_cost_minor, 0);
    }
    if (metricMode === "net") {
      return donutVentures.reduce((s, v) => s + Math.max(0, v.total_net_minor), 0);
    }
    return donutVentures.reduce((s, v) => s + v.total_revenue_minor, 0);
  }, [donutVentures, metricMode]);

  const donutLegendItems = useMemo<InteractiveLegendItem[]>(
    () =>
      donutVentures.map((v) => {
        const val =
          metricMode === "cost"
            ? v.total_cost_minor
            : metricMode === "net"
              ? Math.max(0, v.total_net_minor)
              : v.total_revenue_minor;
        const pct = donutTotalBase > 0 ? ((val * 100) / donutTotalBase).toFixed(1).replace(/\.0$/, "") : "0";
        return {
          key: v.venture_id,
          label: v.name,
          color: ventureColorById.get(v.venture_id) ?? "var(--chart-1)",
          meta: `${pct}%`,
        };
      }),
    [donutVentures, ventureColorById, metricMode, donutTotalBase],
  );

  const visibleDonutData = useMemo(
    () =>
      donutVentures
        .filter((v) => !donutSeries.isMuted(v.venture_id))
        .map((v) => {
          const val =
            metricMode === "cost"
              ? v.total_cost_minor
              : metricMode === "net"
                ? Math.max(0, v.total_net_minor)
                : v.total_revenue_minor;
          const shareBp = donutTotalBase > 0 ? Math.round((val * 10000) / donutTotalBase) : 0;
          return {
            venture_id: v.venture_id,
            name: v.name,
            value: val,
            share_bp: shareBp,
            color: ventureColorById.get(v.venture_id) ?? "var(--chart-1)",
          };
        }),
    [donutVentures, donutSeries, ventureColorById, metricMode, donutTotalBase],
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
    if (metricMode === "cost") {
      return {
        title: pt.month,
        value: `−${money(pt.total_cost_minor)}`,
        subtitle: `收入 +${money(pt.total_revenue_minor)} · 净 ${money(pt.total_net_minor, "CNY", { sign: true })}`,
        color: "var(--state-negative)",
      };
    }
    if (metricMode === "net") {
      return {
        title: pt.month,
        value: money(pt.total_net_minor, "CNY", { sign: true }),
        subtitle: `收入 +${money(pt.total_revenue_minor)} · 支出 −${money(pt.total_cost_minor)}`,
        color: pt.total_net_minor >= 0 ? "var(--state-positive)" : "var(--state-negative)",
      };
    }
    return {
      title: pt.month,
      value: `+${money(pt.total_revenue_minor)}`,
      subtitle: `支出 −${money(pt.total_cost_minor)} · 净 ${money(pt.total_net_minor, "CNY", { sign: true })}`,
      color: "var(--state-positive)",
    };
  }, [mobileMonthIdx, analytics.monthly_series, metricMode]);

  const openMonthDetail = (idx: number) => {
    if (idx < 0 || idx >= analytics.monthly_series.length) return;
    setSelectedMonthIdx(idx);
    setMobileMonthIdx(idx);
  };

  const metricLabel = metricMode === "cost" ? "支出" : metricMode === "net" ? "净盈亏" : "收入";

  const renderMetricSwitcher = (testIdSuffix: string) => (
    <div
      role="group"
      aria-label="指标视角"
      data-testid={`venture-metric-switcher-${testIdSuffix}`}
      className="flex max-w-full flex-wrap items-center rounded-lg border border-border bg-muted/40 p-0.5"
    >
      {METRIC_OPTIONS.map((opt) => {
        const active = metricMode === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            data-testid={`venture-metric-${testIdSuffix}-${opt.value}`}
            onClick={() => setMetricMode(opt.value)}
            className={cn(
              "inline-flex h-8 max-md:min-h-9 items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? opt.value === "cost"
                  ? "bg-negative-bg text-negative shadow-xs"
                  : opt.value === "revenue"
                    ? "bg-positive-bg text-positive shadow-xs"
                    : "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="flex flex-col gap-6" data-testid="venture-analytics-studio">
      {/* 1. 每月事业收支趋势 */}
      <section
        id="ventures-monthly-trend"
        data-testid="ventures-monthly-trend"
        className="scroll-mt-24 flex flex-col gap-3 rounded-xl border border-border bg-card p-5 max-md:p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <BarChart3 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h2 className="text-base font-semibold text-foreground">每月事业收支趋势</h2>
            </div>
            <p className="text-xs text-muted-foreground">
              对称查看收入、支出与净盈亏轨迹，点击任意月份柱条可展开当月分事业明细。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {renderMetricSwitcher("trend")}

            {/* 视图模式切换 */}
            <div
              role="group"
              aria-label="趋势图视图模式"
              className="flex max-w-full flex-wrap items-center rounded-lg border border-border bg-muted/40 p-0.5"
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
                      "inline-flex h-8 max-md:min-h-9 items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
              className="flex max-w-full flex-wrap items-center rounded-lg border border-border bg-muted/40 p-0.5"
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
                      "inline-flex h-8 max-md:min-h-9 items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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

        {focusedVenture && (
          <div
            data-testid="venture-cross-filter-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-info-bg px-3 py-2 text-xs"
          >
            <span className="flex min-w-0 items-center gap-2 font-medium text-info-text">
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: ventureColorById.get(focusedVenture.venture_id) ?? "var(--chart-1)" }}
                aria-hidden="true"
              />
              <span className="truncate">
                跨图联动高亮：{focusedVenture.name}（收 +{money(focusedVenture.total_revenue_minor)} · 支 −{money(focusedVenture.total_cost_minor)} · 净 {money(focusedVenture.total_net_minor, "CNY", { sign: true })}）
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {onSelectVenture && (
                <button
                  type="button"
                  data-testid="venture-cross-filter-detail-btn"
                  onClick={() => onSelectVenture(focusedVenture.venture_id)}
                  className="inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-md border border-primary/40 bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  查看详情
                </button>
              )}
              <button
                type="button"
                data-testid="venture-cross-filter-clear-btn"
                onClick={() => setFocusedVentureId(null)}
                className="inline-flex min-h-6 max-md:min-h-9 items-center rounded-md px-2 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                清除高亮
              </button>
            </div>
          </div>
        )}

        <ChartUnitBar
          unit="元（CNY）"
          right={
            <span className="num text-[11px] text-muted-foreground">
              视角：{metricLabel} · 窗口：{analytics.monthly_series[0]?.month ?? "—"} 至 {analytics.anchor_month}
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
            detail="点击页面右上角「+ 记事业收支」或挂载账本流水后，将自动绘制每月趋势。"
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
                    <ChartAreaGradientDef id={`vent-cum-rev-${uid}`} color="var(--state-positive)" topOpacity={0.22} bottomOpacity={0.02} />
                    <ChartAreaGradientDef id={`vent-cum-cost-${uid}`} color="var(--state-negative)" topOpacity={0.2} bottomOpacity={0.02} />
                    <ChartAreaGradientDef id={`vent-cum-net-${uid}`} color="var(--primary)" topOpacity={0.18} bottomOpacity={0.01} />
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
                    cursor={{ stroke: "var(--primary)", strokeWidth: 1, strokeDasharray: "3 3" }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const row = payload[0]?.payload as MonthlyTrendRow | undefined;
                      if (!row) return null;
                      return (
                        <ChartTooltipCard
                          title={row.month}
                          value={
                            metricMode === "cost"
                              ? `−${money(row.cumulative_cost_minor)}`
                              : metricMode === "net"
                                ? money(row.cumulative_net_minor, "CNY", { sign: true })
                                : `+${money(row.cumulative_revenue_minor)}`
                          }
                          subtitle="窗口内累计收支 · 点击查看当月明细"
                          icon={TrendingUp}
                        >
                          <ChartTooltipRow
                            label="累计总收入"
                            value={`+${money(row.cumulative_revenue_minor)}`}
                            color="var(--state-positive)"
                            valueClassName="text-positive"
                          />
                          <ChartTooltipRow
                            label="累计总支出"
                            value={`−${money(row.cumulative_cost_minor)}`}
                            color="var(--state-negative)"
                            valueClassName="text-negative"
                          />
                          <ChartTooltipRow
                            label="累计净盈亏"
                            value={money(row.cumulative_net_minor, "CNY", { sign: true })}
                            color="var(--primary)"
                            valueClassName={row.cumulative_net_minor >= 0 ? "text-positive" : "text-negative"}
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
                      stroke="var(--state-positive)"
                      strokeWidth={metricMode === "revenue" ? 2.5 : 1.75}
                      fill={`url(#vent-cum-rev-${uid})`}
                      fillOpacity={trendSeries.getOpacity("cumulative_revenue_minor")}
                      strokeOpacity={trendSeries.getOpacity("cumulative_revenue_minor")}
                      activeDot={{ r: 4 }}
                      isAnimationActive={false}
                    />
                  )}
                  {!trendSeries.isMuted("cumulative_cost_minor") && (
                    <Area
                      type="monotone"
                      dataKey="cumulative_cost_minor"
                      name="累计总支出"
                      stroke="var(--state-negative)"
                      strokeWidth={metricMode === "cost" ? 2.5 : 1.75}
                      fill={`url(#vent-cum-cost-${uid})`}
                      fillOpacity={trendSeries.getOpacity("cumulative_cost_minor")}
                      strokeOpacity={trendSeries.getOpacity("cumulative_cost_minor")}
                      activeDot={{ r: 4 }}
                      isAnimationActive={false}
                    />
                  )}
                  {!trendSeries.isMuted("cumulative_net_minor") && (
                    <Area
                      type="monotone"
                      dataKey="cumulative_net_minor"
                      name="累计净盈亏"
                      stroke="var(--primary)"
                      strokeWidth={metricMode === "net" ? 2.5 : 1.75}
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
                  stackOffset={trendMode === "stacked" && metricMode === "net" ? "sign" : undefined}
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
                    yAxisId="left"
                    domain={trendScale.domain}
                    ticks={trendScale.ticks}
                    tickFormatter={formatChartMoneyAxis}
                    tick={{ fill: theme.muted, fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={64}
                  />
                  {trendMode === "payback" && (
                    <YAxis
                      yAxisId="pct"
                      orientation="right"
                      domain={[0, paybackPctMax]}
                      tickFormatter={(v: number) => `${v}%`}
                      tick={{ fill: theme.muted, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      width={44}
                    />
                  )}
                  <ReferenceLine yAxisId="left" y={0} stroke={theme.grid} strokeWidth={1} />
                  {trendMode === "payback" && (
                    <ReferenceLine
                      yAxisId="pct"
                      y={100}
                      stroke="var(--state-positive)"
                      strokeDasharray="4 3"
                      strokeOpacity={0.75}
                    />
                  )}
                  <Tooltip
                    cursor={{ stroke: "var(--primary)", strokeWidth: 1, strokeDasharray: "3 3" }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const row = payload[0]?.payload as MonthlyTrendRow | undefined;
                      if (!row) return null;
                      const monthObj = analytics.monthly_series.find((m) => m.month === row.month);
                      return (
                        <ChartTooltipCard
                          title={row.month}
                          value={
                            trendMode === "payback"
                              ? row.payback_pct != null
                                ? `回本 ${row.payback_pct}%`
                                : "暂无支出基准"
                              : metricMode === "cost"
                                ? `−${money(row.total_cost_minor)}`
                                : metricMode === "net"
                                  ? money(row.total_net_minor, "CNY", { sign: true })
                                  : `+${money(row.total_revenue_minor)}`
                          }
                          subtitle="点击柱条打开当月分事业明细"
                          icon={Layers}
                        >
                          {trendMode === "stacked" ? (
                            <>
                              {(monthObj?.by_venture ?? [])
                                .filter((s) =>
                                  metricMode === "cost"
                                    ? s.cost_minor > 0
                                    : metricMode === "net"
                                      ? s.net_minor !== 0
                                      : s.revenue_minor > 0,
                                )
                                .sort((a, b) =>
                                  metricMode === "cost"
                                    ? b.cost_minor - a.cost_minor
                                    : metricMode === "net"
                                      ? b.net_minor - a.net_minor
                                      : b.revenue_minor - a.revenue_minor,
                                )
                                .map((s) => {
                                  const vVal =
                                    metricMode === "cost"
                                      ? `−${money(s.cost_minor)}`
                                      : metricMode === "net"
                                        ? money(s.net_minor, "CNY", { sign: true })
                                        : `+${money(s.revenue_minor)}`;
                                  return (
                                    <ChartTooltipRow
                                      key={s.venture_id}
                                      label={s.name}
                                      value={vVal}
                                      color={ventureColorById.get(s.venture_id) ?? "var(--chart-1)"}
                                      dimmed={
                                        trendSeries.isMuted(`${stackedPrefix}${s.venture_id}`) ||
                                        (focusedVentureId != null && focusedVentureId !== s.venture_id)
                                      }
                                    />
                                  );
                                })}
                              <ChartTooltipRow
                                label="月度总收入"
                                value={`+${money(row.total_revenue_minor)}`}
                                color="var(--state-positive)"
                                valueClassName="text-positive"
                              />
                              <ChartTooltipRow
                                label="月度总支出"
                                value={`−${money(row.total_cost_minor)}`}
                                color="var(--state-negative)"
                                valueClassName="text-negative"
                              />
                              <ChartTooltipRow
                                label="月度净盈亏"
                                value={money(row.total_net_minor, "CNY", { sign: true })}
                                color="var(--primary)"
                                valueClassName={row.total_net_minor >= 0 ? "text-positive" : "text-negative"}
                              />
                            </>
                          ) : trendMode === "payback" ? (
                            <>
                              <ChartTooltipRow
                                label="累计收入"
                                value={`+${money(row.cumulative_revenue_minor)}`}
                                color="var(--state-positive)"
                                valueClassName="text-positive"
                              />
                              <ChartTooltipRow
                                label="累计支出"
                                value={`−${money(row.cumulative_cost_minor)}`}
                                color="var(--state-negative)"
                                valueClassName="text-negative"
                              />
                              <ChartTooltipRow
                                label="累计回本率"
                                value={row.payback_pct != null ? `${row.payback_pct}%` : "—"}
                                color="var(--primary)"
                              />
                              <ChartTooltipRow
                                label="当月毛利率"
                                value={row.margin_pct != null ? `${row.margin_pct}%` : "—"}
                                color="var(--chart-3)"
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
                                label="月度总支出"
                                value={`−${money(row.total_cost_minor)}`}
                                color="var(--state-negative)"
                                valueClassName="text-negative"
                              />
                              <ChartTooltipRow
                                label="月度净盈亏"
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
                      {venturesOrdered.map((v) => {
                        const key = `${stackedPrefix}${v.venture_id}`;
                        if (trendSeries.isMuted(key)) return null;
                        const color = ventureColorById.get(v.venture_id) ?? "var(--chart-1)";
                        const baseOpacity = trendSeries.getOpacity(key);
                        const focusDim = focusedVentureId != null && focusedVentureId !== v.venture_id ? 0.25 : baseOpacity;
                        return (
                          <Bar
                            key={key}
                            yAxisId="left"
                            dataKey={key}
                            name={v.name}
                            stackId="venture-metric"
                            fill={color}
                            fillOpacity={focusDim}
                            maxBarSize={36}
                            radius={[2, 2, 0, 0]}
                            cursor="pointer"
                            isAnimationActive={false}
                          />
                        );
                      })}
                      {!trendSeries.isMuted(stackedOverlayKey) && (
                        <Line
                          yAxisId="left"
                          type="monotone"
                          dataKey={stackedOverlayKey}
                          name={metricMode === "cost" ? "月总支出" : "月净盈亏"}
                          stroke={metricMode === "cost" ? "var(--state-negative)" : "var(--state-positive)"}
                          strokeWidth={2}
                          strokeDasharray="4 3"
                          dot={{
                            r: 3,
                            fill: "var(--card)",
                            stroke: metricMode === "cost" ? "var(--state-negative)" : "var(--state-positive)",
                            strokeWidth: 2,
                          }}
                          activeDot={{ r: 5 }}
                          strokeOpacity={trendSeries.getOpacity(stackedOverlayKey)}
                          isAnimationActive={false}
                        />
                      )}
                    </>
                  ) : trendMode === "payback" ? (
                    <>
                      {!trendSeries.isMuted("cumulative_revenue_minor") && (
                        <Bar
                          yAxisId="left"
                          dataKey="cumulative_revenue_minor"
                          name="累计收入"
                          fill="var(--state-positive)"
                          fillOpacity={trendSeries.getOpacity("cumulative_revenue_minor") * 0.85}
                          maxBarSize={22}
                          radius={[4, 4, 0, 0]}
                          cursor="pointer"
                          isAnimationActive={false}
                        />
                      )}
                      {!trendSeries.isMuted("cumulative_cost_minor") && (
                        <Bar
                          yAxisId="left"
                          dataKey="cumulative_cost_minor"
                          name="累计支出"
                          fill="var(--state-negative)"
                          fillOpacity={trendSeries.getOpacity("cumulative_cost_minor") * 0.72}
                          maxBarSize={22}
                          radius={[4, 4, 0, 0]}
                          cursor="pointer"
                          isAnimationActive={false}
                        />
                      )}
                      {!trendSeries.isMuted("payback_pct") && (
                        <Line
                          yAxisId="pct"
                          type="monotone"
                          dataKey="payback_pct"
                          name="累计回本率 (%)"
                          stroke="var(--primary)"
                          strokeWidth={2}
                          connectNulls
                          dot={{ r: 3, fill: "var(--card)", stroke: "var(--primary)", strokeWidth: 2 }}
                          activeDot={{ r: 5 }}
                          strokeOpacity={trendSeries.getOpacity("payback_pct")}
                          isAnimationActive={false}
                        />
                      )}
                      {!trendSeries.isMuted("margin_pct") && (
                        <Line
                          yAxisId="pct"
                          type="monotone"
                          dataKey="margin_pct"
                          name="月毛利率 (%)"
                          stroke="var(--chart-3)"
                          strokeWidth={1.75}
                          strokeDasharray="4 3"
                          connectNulls
                          dot={{ r: 2.5, fill: "var(--card)", stroke: "var(--chart-3)", strokeWidth: 1.5 }}
                          activeDot={{ r: 4 }}
                          strokeOpacity={trendSeries.getOpacity("margin_pct")}
                          isAnimationActive={false}
                        />
                      )}
                    </>
                  ) : (
                    <>
                      {!trendSeries.isMuted("total_revenue_minor") && (
                        <Bar
                          yAxisId="left"
                          dataKey="total_revenue_minor"
                          name="总收入"
                          fill="var(--state-positive)"
                          fillOpacity={trendSeries.getOpacity("total_revenue_minor") * (metricMode === "cost" ? 0.45 : 1)}
                          maxBarSize={26}
                          radius={[4, 4, 0, 0]}
                          cursor="pointer"
                          isAnimationActive={false}
                        />
                      )}
                      {!trendSeries.isMuted("total_cost_minor") && (
                        <Bar
                          yAxisId="left"
                          dataKey="total_cost_minor"
                          name="总支出"
                          fill="var(--state-negative)"
                          fillOpacity={trendSeries.getOpacity("total_cost_minor") * (metricMode === "revenue" ? 0.45 : 1)}
                          maxBarSize={26}
                          radius={[4, 4, 0, 0]}
                          cursor="pointer"
                          isAnimationActive={false}
                        />
                      )}
                      {!trendSeries.isMuted("total_net_minor") && (
                        <Line
                          yAxisId="left"
                          type="monotone"
                          dataKey="total_net_minor"
                          name="净盈亏"
                          stroke="var(--primary)"
                          strokeWidth={metricMode === "net" ? 2.5 : 1.75}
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

      {/* 2. 各事业累计收支与结构占比 */}
      <section
        id="ventures-totals"
        data-testid="ventures-totals"
        className="scroll-mt-24 flex flex-col gap-4 rounded-xl border border-border bg-card p-5 max-md:p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <PieChartIcon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h2 className="text-base font-semibold text-foreground">
                各事业累计{metricLabel}与占比
              </h2>
            </div>
            <p className="text-xs text-muted-foreground">
              全生命周期口径对称统计各事业的收入、支出、净盈亏、月均与目标达成度。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {renderMetricSwitcher("totals")}
            <span className="num text-xs text-muted-foreground">
              共 {venturesOrdered.length} 个事业 ·{" "}
              {metricMode === "cost"
                ? `累计支出 −${money(analytics.grand_total_cost_minor)}`
                : metricMode === "net"
                  ? `累计净盈亏 ${money(analytics.grand_total_net_minor, "CNY", { sign: true })}`
                  : `累计收入 +${money(analytics.grand_total_revenue_minor)}`}
            </span>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-[minmax(260px,340px)_1fr]">
          {/* 左侧：交互式环形占比图 */}
          <div className="flex flex-col items-center justify-between gap-3 rounded-lg border border-border/80 bg-muted/15 p-4">
            {donutVentures.length === 0 ? (
              <div className="flex h-56 w-full items-center justify-center">
                <ChartEmptyState
                  reason={
                    metricMode === "cost"
                      ? "暂无已归属的事业支出"
                      : metricMode === "net"
                        ? "当前暂无正净盈余事业"
                        : "暂无已归属的事业收入"
                  }
                  detail={
                    metricMode === "net"
                      ? "可切换「支出」或「收入」视角查看分布，或待事业扭亏为盈后展示。"
                      : "记录第一笔事业收支后，将在此呈现各事业占比分布。"
                  }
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
                          if (target) toggleFocusVenture(target.venture_id);
                        }}
                      >
                        {visibleDonutData.map((entry) => {
                          const baseOpacity = donutSeries.getOpacity(entry.venture_id);
                          const focusOpacity =
                            focusedVentureId != null && focusedVentureId !== entry.venture_id ? 0.32 : baseOpacity;
                          return (
                            <Cell
                              key={entry.venture_id}
                              fill={entry.color}
                              fillOpacity={focusOpacity}
                              cursor="pointer"
                            />
                          );
                        })}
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
                              value={metricMode === "cost" ? `−${money(item.value)}` : money(item.value)}
                              subtitle={`占所选${metricLabel} ${(item.share_bp / 100).toFixed(1).replace(/\.0$/, "")}%`}
                            >
                              <ChartTooltipRow
                                label={`累计${metricLabel}`}
                                value={metricMode === "cost" ? `−${money(item.value)}` : money(item.value)}
                                color={item.color}
                                valueClassName={metricMode === "cost" ? "text-negative" : "text-positive"}
                              />
                            </ChartTooltipCard>
                          );
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  {/* 中心累计读数 */}
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span className="text-[11px] text-muted-foreground">
                      {donutSeries.hasMuted ? `已选${metricLabel}` : metricMode === "net" ? "盈利事业净额" : `全部事业总${metricLabel}`}
                    </span>
                    <span
                      className={cn(
                        "num text-xl font-semibold tracking-tight",
                        metricMode === "cost" ? "text-negative" : "text-foreground",
                      )}
                    >
                      {metricMode === "cost" ? "−" : ""}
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

          {/* 右侧：各事业累计总收入 / 总支出 / 净盈亏排行列表 */}
          <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
            {venturesOrdered.map((item) => {
              const activeHover = donutSeries.hoveredKey === item.venture_id;
              const activeFocus = focusedVentureId === item.venture_id;
              const dimmed =
                (donutSeries.hoveredKey != null && !activeHover) ||
                (focusedVentureId != null && !activeFocus && !activeHover);
              return (
                <VentureLifetimeRow
                  key={item.venture_id}
                  item={item}
                  metricMode={metricMode}
                  color={ventureColorById.get(item.venture_id) ?? "var(--chart-1)"}
                  highlighted={activeHover || activeFocus}
                  focused={activeFocus}
                  dimmed={dimmed}
                  onHover={(hovered) => donutSeries.setHoveredKey(hovered ? item.venture_id : null)}
                  onToggleFocus={() => toggleFocusVenture(item.venture_id)}
                  onSelect={onSelectVenture ? () => onSelectVenture(item.venture_id) : undefined}
                />
              );
            })}
          </div>
        </div>
      </section>

      {/* 3. 事业 × 月份明细矩阵 */}
      <section
        id="ventures-matrix"
        data-testid="ventures-matrix"
        className="scroll-mt-24 flex flex-col gap-3 rounded-xl border border-border bg-card p-5 max-md:p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <Table2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h2 className="text-base font-semibold text-foreground">事业 × 月份{metricLabel}明细矩阵</h2>
            </div>
            <p className="text-xs text-muted-foreground">
              横向对比每个事业的逐月{metricLabel}，右侧固定汇总各事业合计，底部汇总每月全部事业合计。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {renderMetricSwitcher("matrix")}
            {focusedVenture && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-info-bg px-2.5 py-0.5 text-[11px] font-medium text-info-text">
                已高亮：{focusedVenture.name}
                {onSelectVenture && (
                  <button
                    type="button"
                    onClick={() => onSelectVenture(focusedVenture.venture_id)}
                    className="underline hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    查看详情
                  </button>
                )}
              </span>
            )}
            <span className="num text-xs text-muted-foreground">
              {months} 个月窗口合计{" "}
              <strong
                className={cn(
                  "font-semibold",
                  metricMode === "cost"
                    ? "text-negative"
                    : metricMode === "net"
                      ? matrix.grand_total_minor >= 0
                        ? "text-positive"
                        : "text-negative"
                      : "text-positive",
                )}
              >
                {formatMatrixMoney(matrix.grand_total_minor, metricMode)}
              </strong>
            </span>
          </div>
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
                  事业总{metricLabel}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {matrix.rows.map((row) => {
                const kindIcon = ICONS.venture[row.kind as VentureKind] ?? Briefcase;
                const isRowFocused = focusedVentureId === row.venture_id;
                const isRowDimmed = focusedVentureId != null && !isRowFocused;
                return (
                  <tr
                    key={row.venture_id}
                    className={cn(
                      "transition-colors hover:bg-muted/20",
                      isRowFocused && "bg-primary/5",
                      isRowDimmed && "opacity-45",
                    )}
                  >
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
                    {row.cells.map((cell, mIdx) => {
                      const val = pickCellMetricMinor(cell, metricMode);
                      const showDash = val === 0 && cell.revenue_minor === 0 && cell.cost_minor === 0;
                      return (
                        <td
                          key={cell.month}
                          className={cn(
                            "num px-2.5 py-2 text-right whitespace-nowrap transition-colors",
                            cellIntensityClass(val, matrix.max_cell_minor, metricMode),
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => openMonthDetail(mIdx)}
                            className="num inline-flex h-6 w-full items-center justify-end rounded px-1 text-right focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            aria-label={`${row.name} ${cell.month} ${metricLabel} ${showDash ? "无记录" : formatMatrixMoney(val, metricMode)}`}
                          >
                            {showDash ? (
                              <span className="text-muted-foreground/60">—</span>
                            ) : (
                              formatMatrixMoney(val, metricMode)
                            )}
                          </button>
                        </td>
                      );
                    })}
                    <td
                      className={cn(
                        "num sticky right-0 z-10 border-l border-border bg-card px-3 py-2 text-right font-semibold whitespace-nowrap",
                        metricMode === "cost"
                          ? "text-negative"
                          : metricMode === "net"
                            ? row.row_total_minor >= 0
                              ? "text-positive"
                              : "text-negative"
                            : "text-positive",
                      )}
                    >
                      {row.row_total_minor !== 0 ? (
                        formatMatrixMoney(row.row_total_minor, metricMode)
                      ) : (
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
                  <td
                    key={matrix.months[idx] ?? idx}
                    className={cn(
                      "num px-2.5 py-2.5 text-right whitespace-nowrap",
                      metricMode === "cost" && total > 0 && "text-negative",
                      metricMode === "net" && total < 0 && "text-negative",
                      metricMode === "net" && total > 0 && "text-positive",
                    )}
                  >
                    {total !== 0 ? (
                      formatMatrixMoney(total, metricMode)
                    ) : (
                      <span className="font-normal text-muted-foreground">—</span>
                    )}
                  </td>
                ))}
                <td
                  data-testid="ventures-matrix-grand-total"
                  className={cn(
                    "num sticky right-0 z-10 border-l border-border bg-muted px-3 py-2.5 text-right font-semibold whitespace-nowrap",
                    metricMode === "cost"
                      ? "text-negative"
                      : metricMode === "net"
                        ? matrix.grand_total_minor >= 0
                          ? "text-positive"
                          : "text-negative"
                        : "text-positive",
                  )}
                >
                  {formatMatrixMoney(matrix.grand_total_minor, metricMode)}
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
            ? `总收入 +${money(selectedMonth.total_revenue_minor)} · 总支出 −${money(selectedMonth.total_cost_minor)} · 净盈亏 ${money(selectedMonth.total_net_minor, "CNY", { sign: true })}`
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
                <span className="text-muted-foreground">当月总支出</span>
                <span className="num text-base font-semibold text-negative">
                  −{money(selectedMonth.total_cost_minor)}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 border-l border-border pl-2.5">
                <span className="text-muted-foreground">当月净盈亏</span>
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
                  .sort((a, b) =>
                    metricMode === "cost"
                      ? b.cost_minor - a.cost_minor || b.net_minor - a.net_minor
                      : metricMode === "net"
                        ? b.net_minor - a.net_minor || b.revenue_minor - a.revenue_minor
                        : b.revenue_minor - a.revenue_minor || b.net_minor - a.net_minor,
                  )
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
                              支出 −{money(slice.cost_minor)}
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
  metricMode,
  color,
  highlighted,
  focused,
  dimmed,
  onHover,
  onToggleFocus,
  onSelect,
}: {
  item: VentureLifetimeSummary;
  metricMode: VentureMetricMode;
  color: string;
  highlighted: boolean;
  focused: boolean;
  dimmed: boolean;
  onHover: (hovered: boolean) => void;
  onToggleFocus: () => void;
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
    <div
      className={cn(
        "flex items-center gap-3 px-4 py-3 transition-all max-md:flex-wrap",
        highlighted ? "bg-primary/5" : "hover:bg-muted/35",
        dimmed && "opacity-55",
      )}
    >
      <button
        type="button"
        aria-pressed={focused}
        data-testid={`venture-total-row-${item.venture_id}`}
        onMouseEnter={() => onHover(true)}
        onMouseLeave={() => onHover(false)}
        onFocus={() => onHover(true)}
        onBlur={() => onHover(false)}
        onClick={onToggleFocus}
        className="flex min-w-0 flex-1 flex-col gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
              <div className="flex flex-wrap items-center gap-1.5">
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
                <span>收入 +{money(item.total_revenue_minor)}</span>
                <span className="text-negative">支出 −{money(item.total_cost_minor)}</span>
                <span>月均 {money(item.avg_monthly_revenue_minor)}</span>
                <span>毛利率 {marginPct}</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
            <div className="flex items-baseline gap-1.5">
              {metricMode === "cost" ? (
                <span className="num text-base font-semibold text-negative">
                  −{money(item.total_cost_minor)}
                </span>
              ) : metricMode === "net" ? (
                <span
                  className={cn(
                    "num text-base font-semibold",
                    item.total_net_minor >= 0 ? "text-positive" : "text-negative",
                  )}
                >
                  {money(item.total_net_minor, "CNY", { sign: true })}
                </span>
              ) : (
                <>
                  <span className="num text-base font-semibold text-positive">
                    +{money(item.total_revenue_minor)}
                  </span>
                  <span className="num text-[11px] text-muted-foreground">{sharePct}%</span>
                </>
              )}
            </div>
            <div className="num flex items-center gap-1.5 text-[11px]">
              <span className="text-muted-foreground">本月收 {money(item.current_month_revenue_minor)}</span>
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

      {onSelect && (
        <button
          type="button"
          onClick={onSelect}
          data-testid={`venture-total-detail-${item.venture_id}`}
          aria-label={`查看「${item.name}」损益详情`}
          className="inline-flex min-h-6 max-md:min-h-9 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          查看详情
          <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
