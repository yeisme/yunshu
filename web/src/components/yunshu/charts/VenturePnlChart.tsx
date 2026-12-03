import { useState } from "react";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { money, monthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { MonthlyPnlPoint, VenturePnl } from "@/lib/ventures";
import { SvgStackedRatioBar, type SvgStackedSegment } from "./InteractiveSvgPrimitives";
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
  cost: { label: "支出（按比例计入）", color: "var(--state-negative)" },
  net: { label: "当月净盈亏", color: "var(--primary)" },
  cumNet: { label: "累计净盈亏", color: "var(--series-accent)" },
} satisfies ChartConfig;

const COST_BUCKET_COLOR: Record<string, string> = {
  subscription: "var(--series-1)",
  amortization: "var(--series-2)",
  one_time: "var(--series-3)",
};

export type VenturePnlFocusMode = "all" | "net" | "revenue" | "cost";

const PNL_FOCUS_OPTIONS: readonly { value: VenturePnlFocusMode; label: string }[] = [
  { value: "all", label: "收支对照" },
  { value: "net", label: "净盈亏" },
  { value: "revenue", label: "收入" },
  { value: "cost", label: "支出" },
] as const;

export interface VenturePnlChartProps {
  points: MonthlyPnlPoint[];
  outputUnit?: string | null;
  height?: number;
  unit?: string;
  onPointSelect?: ChartPointSelectHandler<MonthlyPnlPoint>;
  costBreakdown?: VenturePnl["cost_breakdown"];
  paidBack?: boolean;
}

/**
 * 月度损益柱状图（spec/venture-pnl.md §4.1）：
 * 收入为正（绿，向上），支出为负（红，向下），对称 Y 轴使零轴严格居中；支持切换「收支对照 / 净盈亏 / 收入 / 支出」视角。
 */
export function VenturePnlChart({
  points,
  outputUnit,
  height = 220,
  unit = "元",
  onPointSelect,
  costBreakdown,
  paidBack,
}: VenturePnlChartProps) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [focusMode, setFocusMode] = useState<VenturePnlFocusMode>("all");
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(() => new Set());
  const toggleSeries = (key: string) =>
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const costSegments: SvgStackedSegment[] = (costBreakdown ?? [])
    .filter((item) => Number.isSafeInteger(item.amount_minor) && item.amount_minor > 0)
    .map((item) => ({
      id: item.bucket,
      label: item.label,
      value: item.amount_minor,
      displayValue: Number.isSafeInteger(item.amount_minor) ? money(item.amount_minor) : "—",
      color: COST_BUCKET_COLOR[item.bucket] ?? "var(--series-1)",
    }));

  const paybackBadge =
    paidBack !== undefined ? (
      <span
        data-testid="venture-pnl-payback-badge"
        className={cn(
          "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium",
          paidBack ? "bg-positive-bg text-positive" : "bg-muted text-muted-foreground",
        )}
      >
        {paidBack ? "已过回本线（累计净盈亏 ≥ 0）" : "投入期 · 尚未回本"}
      </span>
    ) : null;

  const costBreakdownBlock =
    costSegments.length > 0 ? (
      <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/20 p-3" data-testid="venture-pnl-cost-breakdown">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-foreground">支出结构分布（按 share_bp 折算）</span>
          {paybackBadge}
        </div>
        <SvgStackedRatioBar
          segments={costSegments}
          height={10}
          ariaLabel="事业支出构成比例条（订阅、设备摊销、一次性）"
          showLegend
        />
      </div>
    ) : paybackBadge ? (
      <div className="flex items-center justify-end">{paybackBadge}</div>
    ) : null;

  const hasAny = points.some((p) => p.revenue_minor > 0 || p.cost_minor > 0);
  let runningNetMinor = 0;
  const data = points.map((p) => {
    runningNetMinor += p.net_minor;
    return {
      ...p,
      label: monthLabel(p.month),
      revenue: p.revenue_minor / 100,
      cost: -p.cost_minor / 100,
      net: p.net_minor / 100,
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
        ? `产出 ${p.output_count} ${outputUnit ?? "期"} · 单期支出 ${money(Math.round(p.cost_minor / p.output_count))}`
        : "未记录产出数，不估算单期成本",
    breakdown: [
      { label: "收入（正轴）", value: `+${money(p.revenue_minor)}`, tone: "positive" },
      { label: "支出（负轴 · 按 share_bp）", value: `−${money(p.cost_minor)}`, tone: "negative" },
      {
        label: "当月净盈亏",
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
      <div ref={wrapRef} className="flex flex-col gap-3">
        {costBreakdownBlock}
        <ChartEmptyState
          variant="zero"
          reason="暂无月度收支"
          detail="记入至少一笔支出或收入后，这里会按月展示收入与支出对照。"
        />
      </div>
    );
  }

  if (points.length < 3) {
    const summaryItems = points.map((p) => ({
      key: p.month,
      label: p.month,
      valueText:
        focusMode === "cost"
          ? `−${money(p.cost_minor)}`
          : focusMode === "revenue"
            ? `+${money(p.revenue_minor)}`
            : money(p.net_minor, "CNY", { sign: true }),
      note: `收 +${money(p.revenue_minor)} · 支 −${money(p.cost_minor)}`,
      payload: buildPayload(p),
    }));
    return (
      <div ref={wrapRef} className="flex flex-col gap-3">
        {costBreakdownBlock}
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

  const showRevenue = (focusMode === "all" || focusMode === "revenue") && !hiddenSeries.has("revenue");
  const showCost = (focusMode === "all" || focusMode === "cost") && !hiddenSeries.has("cost");
  const showMonthlyNet = focusMode === "net" && !hiddenSeries.has("net");
  const showCumNet = (focusMode === "all" || focusMode === "net") && !hiddenSeries.has("cumNet");

  const maxYuan = Math.max(
    ...data.map((d) =>
      Math.max(
        showRevenue ? Math.abs(d.revenue) : 0,
        showCost ? Math.abs(d.cost) : 0,
        showMonthlyNet ? Math.abs(d.net) : 0,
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

  const legendItems =
    focusMode === "net"
      ? [
          { key: "net", label: "当月净盈亏", color: "var(--state-positive)" },
          { key: "cumNet", label: "累计净盈亏", color: "var(--series-accent)" },
        ]
      : focusMode === "revenue"
        ? [{ key: "revenue", label: "收入", color: "var(--state-positive)" }]
        : focusMode === "cost"
          ? [{ key: "cost", label: "支出", color: "var(--state-negative)" }]
          : [
              { key: "revenue", label: "收入", color: "var(--state-positive)" },
              { key: "cost", label: "支出", color: "var(--state-negative)" },
              { key: "cumNet", label: "累计净盈亏", color: "var(--series-accent)" },
            ];

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      className="flex flex-col gap-3 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {costBreakdownBlock}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartInteractiveLegend
          items={legendItems}
          hiddenKeys={hiddenSeries}
          onToggle={toggleSeries}
        />
        <div
          role="group"
          aria-label="月度损益图视角"
          data-testid="venture-pnl-focus-switcher"
          className="flex flex-wrap items-center rounded-lg border border-border bg-muted/40 p-0.5"
        >
          {PNL_FOCUS_OPTIONS.map((opt) => {
            const active = focusMode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                data-testid={`venture-pnl-focus-${opt.value}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setFocusMode(opt.value);
                }}
                className={cn(
                  "inline-flex min-h-7 items-center rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-9",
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
      </div>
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
                    <span>支出</span>
                    <span>−{money(p.cost_minor)}</span>
                  </div>
                  <div className="num mt-1 flex items-center justify-between gap-4 border-t pt-1 font-medium">
                    <span>当月净盈亏</span>
                    <span className={p.net_minor >= 0 ? "text-positive" : "text-negative"}>
                      {money(p.net_minor, "CNY", { sign: true })}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {p.output_count != null && p.output_count > 0
                      ? `产出 ${p.output_count} ${outputUnit ?? "期"} · 单期支出 ${money(Math.round(p.cost_minor / p.output_count))}`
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
          {showMonthlyNet && (
            <Bar
              dataKey="net"
              maxBarSize={26}
              radius={[3, 3, 0, 0]}
              isAnimationActive={false}
              cursor="pointer"
              onClick={(item, idx, e) => {
                e?.stopPropagation?.();
                const targetIdx = typeof item?.originalDataIndex === "number" ? item.originalDataIndex : idx;
                drill.triggerAt(targetIdx);
              }}
            >
              {data.map((entry) => (
                <Cell
                  key={entry.month}
                  fill={entry.net_minor >= 0 ? theme.positiveSafe : theme.negativeSafe}
                />
              ))}
            </Bar>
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
        {showRevenue && (
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-xs" style={{ backgroundColor: theme.positiveSafe }} aria-hidden="true" />
            收入（正轴向上）
          </span>
        )}
        {showCost && (
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-xs" style={{ backgroundColor: theme.negativeSafe }} aria-hidden="true" />
            支出（负轴向下，已按 share_bp 折算）
          </span>
        )}
        {showMonthlyNet && (
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-xs" style={{ backgroundColor: theme.positiveSafe }} aria-hidden="true" />
            当月净盈亏（正绿负红）
          </span>
        )}
        {showCumNet && (
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3 bg-[var(--series-accent)]" aria-hidden="true" />
            累计净盈亏
          </span>
        )}
        <span className="ml-auto max-md:ml-0">零轴居中 · 单位：{unit}</span>
      </div>
      {drill.sheetElement}
    </div>
  );
}
