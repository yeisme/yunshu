import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import { EChart } from "./EChart";
import type { Budget, CategoryShare, DailyPoint } from "@/lib/api";
import { money, moneyLabel, percent } from "@/lib/format";
import { useChartTheme, type ChartTheme } from "@/lib/chart-theme";
import { EmptyState } from "@/components/yunshu/EmptyState";

const tip = (t: ChartTheme) => ({ backgroundColor: t.surface, borderColor: t.grid, textStyle: { color: t.fg, fontSize: 12 }, extraCssText: "border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.12)" });

/** 逐日日历热力（ECharts calendar + heatmap）：无记录灰格、未到虚格、缺口斜线格；颜色只表示有记录的金额。 */
export function CalendarHeatmap({ points, month }: { points: DailyPoint[]; month: string }) {
  const t = useChartTheme();
  const option = useMemo<EChartsCoreOption>(() => {
    const observed = points.filter((p) => p.state === "observed");
    const max = Math.max(1, ...observed.map((p) => (p.amount_minor ?? 0) / 100));
    const data = points.map((p) => [p.business_date, p.state === "observed" ? (p.amount_minor ?? 0) / 100 : p.state === "no_record" ? 0 : -1, p.state, p.entry_count]);
    return {
      tooltip: {
        ...tip(t),
        formatter: (x: { value: [string, number, string, number] }) => {
          const [d, v, s, n] = x.value;
          const text = s === "observed" ? `${money(Math.round(v * 100))} · ${n} 笔` : s === "no_record" ? "无记录（来源已覆盖）" : s === "future" ? "未到" : "无数据（来源未覆盖）";
          return `${d.slice(5)}<br/>${text}`;
        },
      },
      visualMap: {
        show: false,
        type: "piecewise",
        dimension: 1,
        pieces: [
          { lt: 0, color: t.dark ? "#3f3f46" : "#f4f4f5" },
          { value: 0, color: t.dark ? "#27272a" : "#e4e4e7" },
          { gt: 0, lte: max * 0.15, color: t.dark ? "#1e3a8a" : "#dbeafe" },
          { gt: max * 0.15, lte: max * 0.4, color: t.dark ? "#1d4ed8" : "#93c5fd" },
          { gt: max * 0.4, lte: max * 0.75, color: t.dark ? "#3b82f6" : "#3b82f6" },
          { gt: max * 0.75, color: t.dark ? "#93c5fd" : "#1d4ed8" },
        ],
      },
      calendar: {
        range: month,
        orient: "horizontal",
        cellSize: ["auto", 26],
        top: 26,
        left: 30,
        right: 8,
        bottom: 4,
        splitLine: { show: false },
        itemStyle: { borderWidth: 3, borderColor: t.surface, color: "transparent" },
        dayLabel: { firstDay: 1, nameMap: ["日", "一", "二", "三", "四", "五", "六"], color: t.muted, fontSize: 11 },
        monthLabel: { show: false },
        yearLabel: { show: false },
      },
      series: [
        {
          type: "heatmap",
          coordinateSystem: "calendar",
          data,
          itemStyle: { borderRadius: 4 },
          label: { show: true, fontSize: 10, color: t.muted, formatter: (x: { value: [string, number] }) => String(Number(x.value[0].slice(8))) },
        },
      ],
    };
  }, [points, month, t]);
  return <EChart option={option} height={210} ariaLabel={`${month} 每日支出日历热力图`} />;
}

/** 分类树图（ECharts treemap）：面积 = 金额，「未归类」琥珀色提醒处理。 */
export function CategoryTreemap({ rows }: { rows: CategoryShare[] }) {
  const t = useChartTheme();
  const option = useMemo<EChartsCoreOption>(() => {
    const shades = [t.series1, t.series2, t.series3, t.chart[2] ?? t.series2, t.chart[1] ?? t.series3];
    return {
      tooltip: { ...tip(t), formatter: (x: { name: string; value: number; data: { share: number | null } }) => `${x.name}<br/>${money(Math.round(x.value * 100))} · ${percent(x.data.share)}` },
      series: [
        {
          type: "treemap",
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          left: 0, right: 0, top: 0, bottom: 0,
          label: { show: true, formatter: (x: { name: string; value: number }) => `${x.name}\n${moneyLabel(Math.round(x.value * 100))}`, fontSize: 12, lineHeight: 16, color: "#fff" },
          itemStyle: { borderColor: t.surface, borderWidth: 2, gapWidth: 2, borderRadius: 4 },
          data: rows.filter((r) => r.amount_minor > 0).map((r, i) => ({
            name: r.name,
            value: r.amount_minor / 100,
            share: r.share,
            itemStyle: { color: r.category_id === "uncategorized" ? t.warning : shades[i % shades.length] },
            label: { color: i % shades.length >= 2 && r.category_id !== "uncategorized" ? (t.dark ? "#fff" : "#18181b") : "#fff" },
          })),
        },
      ],
    };
  }, [rows, t]);
  if (!rows.some((r) => r.amount_minor > 0)) return <EmptyState variant="empty_period" compact />;
  return <EChart option={option} height={210} ariaLabel="本月分类构成树图" />;
}

/** 仪表盘（ECharts gauge）：本月已确认支出占可支配额；没有收入口径时显示空态而不是 0%。 */
export function BudgetGauge({ budget }: { budget: Budget }) {
  const t = useChartTheme();
  const option = useMemo<EChartsCoreOption>(() => {
    const v = Math.round((budget.ratio ?? 0) * 1000) / 10;
    return {
      series: [
        {
          type: "gauge",
          startAngle: 210,
          endAngle: -30,
          min: 0,
          max: 100,
          radius: "96%",
          center: ["50%", "58%"],
          progress: { show: true, width: 12, roundCap: true, itemStyle: { color: v >= 90 ? t.negative : v >= 70 ? t.warning : t.accent } },
          axisLine: { lineStyle: { width: 12, color: [[0.7, t.dark ? "#27272a" : "#f4f4f5"], [0.9, t.dark ? "#422006" : "#fef3c7"], [1, t.dark ? "#450a0a" : "#fee2e2"]] } },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { distance: -32, color: t.muted, fontSize: 10, formatter: (x: number) => (x % 50 === 0 ? `${x}%` : "") },
          pointer: { show: false },
          anchor: { show: false },
          title: { offsetCenter: [0, "38%"], color: t.muted, fontSize: 11 },
          detail: { offsetCenter: [0, "4%"], valueAnimation: false, formatter: "{value}%", color: t.fg, fontSize: 26, fontWeight: 600 },
          data: [{ value: v, name: "占可支配" }],
        },
      ],
    };
  }, [budget, t]);
  if (budget.state !== "observed") {
    return <EmptyState variant="not_configured" compact title="算不出占比" description={budget.unavailable_cause || "缺少收入口径"} />;
  }
  return <EChart option={option} height={190} ariaLabel={`本月支出占可支配 ${percent(budget.ratio)}`} />;
}
