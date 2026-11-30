import { useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { money, monthLabel } from "@/lib/format";
import type { MonthlyPnlPoint } from "@/lib/ventures";
import {
  ChartEmptyState,
  ChartInteractiveLegend,
  ChartSparseSummary,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const config = {
  revenue: { label: "收入（按比例计入）", color: "var(--state-positive)" },
  cost: { label: "成本（按比例计入）", color: "var(--state-negative)" },
  cumNet: { label: "累计净收益", color: "var(--series-accent)" },
} satisfies ChartConfig;

export interface VenturePnlChartProps {
  points: MonthlyPnlPoint[];
  outputUnit?: string | null;
  height?: number;
  unit?: string;
  onPointSelect?: ChartPointSelectHandler<MonthlyPnlPoint>;
}

/**
 * 月度损益柱状图（spec/venture-pnl.md §4.1）：
 * 收入为正（绿，向上），成本为负（红，向下），对称 Y 轴使零轴严格居中；叠加累计净收益曲线。
 */
export function VenturePnlChart({ points, outputUnit, height = 220, unit = "元", onPointSelect }: VenturePnlChartProps) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(() => new Set());
  const toggleSeries = (key: string) =>
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const hasAny = points.some((p) => p.revenue_minor > 0 || p.cost_minor > 0);
  let runningNetMinor = 0;
  const data = points.map((p) => {
    runningNetMinor += p.net_minor;
    return {
      ...p,
      label: monthLabel(p.month),
      revenue: p.revenue_minor / 100,
      cost: -p.cost_minor / 100,
      cum_net_minor: runningNetMinor,
      cumNet: runningNetMinor / 100,
    };
  });

  const buildPayload = (p: MonthlyPnlPoint): ChartDrilldownPayload<MonthlyPnlPoint> => ({
    chartId: "venture-pnl",
    title: `事业月度损益 · ${p.month}`,
    time: p.month,
    value: money(p.net_minor, "CNY", { sign: true }),
    rawValue: p.net_minor,
    unit,
    source: "Ventures.VenturePnLOf · 按 share_bp 折算",
    status: p.revenue_minor === 0 && p.cost_minor === 0 ? "no_record" : "observed",
    statusLabel: p.net_minor >= 0 ? "当月净盈余" : "当月净投入",
    note:
      p.output_count != null && p.output_count > 0
        ? `产出 ${p.output_count} ${outputUnit ?? "期"} · 单期成本 ${money(Math.round(p.cost_minor / p.output_count))}`
        : "未记录产出数，不估算单期成本",
    breakdown: [
      { label: "收入（正轴）", value: `+${money(p.revenue_minor)}`, tone: "positive" },
      { label: "成本（负轴 · 按 share_bp）", value: `−${money(p.cost_minor)}`, tone: "negative" },
      {
        label: "当月净收益",
        value: money(p.net_minor, "CNY", { sign: true }),
        tone: p.net_minor >= 0 ? "positive" : "negative",
      },
    ],
    formula: "venture-pnl",
    raw: p,
  });

  const drill = useChartDrilldown<MonthlyPnlPoint>(data.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const p = points[idx];
      return p ? buildPayload(p) : null;
    },
    insideButton,
    ariaLabel: "事业月度损益柱状图",
  });

  if (!hasAny) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="zero"
          reason="暂无月度收支"
          detail="挂入至少一笔成本或收入后，这里会按月展示收入与成本对照。"
        />
      </div>
    );
  }

  if (points.length < 3) {
    const summaryItems = points.map((p) => ({
      key: p.month,
      label: p.month,
      valueText: money(p.net_minor, "CNY", { sign: true }),
      note: `收 +${money(p.revenue_minor)} · 支 −${money(p.cost_minor)}`,
      payload: buildPayload(p),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="事业月度损益稀疏摘要"
          insideButton={insideButton}
          summaryText={`仅 ${points.length} 个月有收支记录，少于 3 个月暂不绘制对称柱图。`}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const showRevenue = !hiddenSeries.has("revenue");
  const showCost = !hiddenSeries.has("cost");
  const showCumNet = !hiddenSeries.has("cumNet");
  const maxYuan = Math.max(
    ...data.map((d) =>
      Math.max(
        showRevenue ? Math.abs(d.revenue) : 0,
        showCost ? Math.abs(d.cost) : 0,
        showCumNet ? Math.abs(d.cumNet) : 0,
      ),
    ),
    100,
  );
  const scale = computeNiceScale(-maxYuan, maxYuan, { symmetric: true });
  // 窄容器（手机）：Y 轴刻度收窄、右侧少留白，给柱子更多宽度
  const narrow = width > 0 && width < 430;
  const yAxisW = narrow ? 48 : 58;
  const rightPad = narrow ? 8 : 16;
  const xInterval = computeTickInterval(data.length, width, 42, yAxisW + 10);
  const activeLabel = data[drill.activeIndex]?.label;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      className="flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <ChartInteractiveLegend
        items={[
          { key: "revenue", label: "收入", color: "var(--state-positive)" },
          { key: "cost", label: "成本", color: "var(--state-negative)" },
          { key: "cumNet", label: "累计净收益", color: "var(--series-accent)" },
        ]}
        hiddenKeys={hiddenSeries}
        onToggle={toggleSeries}
      />
      <ChartUnitBar
        unit={unit}
        right={<span>{narrow ? "点按柱子查看单月" : "零轴居中 · 点击或 ←→ + Enter 查单月"}</span>}
      />
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart
          data={data}
          accessibilityLayer={false}
          stackOffset="sign"
          margin={{ top: 10, right: rightPad, left: 4, bottom: 0 }}
          barCategoryGap="28%"
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, data, "label", event, { leftAxisPx: yAxisW + 4, rightPadPx: rightPad });
            if (idx != null) drill.triggerAt(idx);
          }}
        >
          <CartesianGrid vertical={false} stroke={theme.grid} strokeDasharray="3 3" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval={xInterval} minTickGap={16} />
          <YAxis
            domain={scale.domain}
            ticks={scale.ticks}
            tickLine={false}
            axisLine={false}
            width={yAxisW}
            tickFormatter={(v: number) => (v === 0 ? "¥0" : formatChartMoneyAxis(v * 100))}
          />
          <ReferenceLine y={0} stroke={theme.fg} strokeOpacity={0.45} strokeWidth={1.25} />
          {activeLabel && (
            <ReferenceLine x={activeLabel} stroke={theme.accentSafe} strokeOpacity={0.28} strokeWidth={1} />
          )}
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.55 }}
            content={({ active, payload }) => {
              const p = active && payload?.[0] ? (payload[0].payload as MonthlyPnlPoint) : null;
              if (!p) return null;
              return (
                <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="mb-1 font-medium">{p.month}</div>
                  <div className="num flex items-center justify-between gap-4 text-positive">
                    <span>收入</span>
                    <span>+{money(p.revenue_minor)}</span>
                  </div>
                  <div className="num flex items-center justify-between gap-4 text-negative">
                    <span>成本</span>
                    <span>−{money(p.cost_minor)}</span>
                  </div>
                  <div className="num mt-1 flex items-center justify-between gap-4 border-t pt-1 font-medium">
                    <span>当月净收益</span>
                    <span className={p.net_minor >= 0 ? "text-positive" : "text-negative"}>
                      {money(p.net_minor, "CNY", { sign: true })}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {p.output_count != null && p.output_count > 0
                      ? `产出 ${p.output_count} ${outputUnit ?? "期"} · 单期成本 ${money(Math.round(p.cost_minor / p.output_count))}`
                      : "未记录产出数，无法计算单期成本"}
                  </div>
                </div>
              );
            }}
          />
          {showRevenue && (
            <Bar
              dataKey="revenue"
              stackId="pnl"
              fill={theme.positiveSafe}
              radius={[3, 3, 0, 0]}
              maxBarSize={26}
              isAnimationActive={false}
              cursor="pointer"
              onClick={(item, idx, e) => {
                e?.stopPropagation?.();
                const targetIdx = typeof item?.originalDataIndex === "number" ? item.originalDataIndex : idx;
                drill.triggerAt(targetIdx);
              }}
            />
          )}
          {showCost && (
            <Bar
              dataKey="cost"
              stackId="pnl"
              fill={theme.negativeSafe}
              radius={[3, 3, 0, 0]}
              maxBarSize={26}
              isAnimationActive={false}
              cursor="pointer"
              onClick={(item, idx, e) => {
                e?.stopPropagation?.();
                const targetIdx = typeof item?.originalDataIndex === "number" ? item.originalDataIndex : idx;
                drill.triggerAt(targetIdx);
              }}
            />
          )}
          {showCumNet && (
            <Line
              dataKey="cumNet"
              type="monotone"
              stroke={theme.accentSafe}
              strokeWidth={2}
              dot={{ r: 2.5, fill: theme.accentSafe }}
              isAnimationActive={false}
            />
          )}
        </ComposedChart>
      </ChartContainer>
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs" style={{ backgroundColor: theme.positiveSafe }} aria-hidden="true" />
          收入（正轴向上）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs" style={{ backgroundColor: theme.negativeSafe }} aria-hidden="true" />
          成本（负轴向下，已按 share_bp 折算）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-3 bg-[var(--series-accent)]" aria-hidden="true" />
          累计净收益
        </span>
        <span className="ml-auto max-md:ml-0">零轴居中 · 单位：{unit}</span>
      </div>
      {drill.sheetElement}
    </div>
  );
}
