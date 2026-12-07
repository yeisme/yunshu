import { useState } from "react";
import { money, monthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { MonthlyPnlPoint, VenturePnl } from "@/lib/ventures";
import { SvgStackedRatioBar, type SvgStackedSegment } from "./InteractiveSvgPrimitives";
import { buildSvgPolylinePath } from "./NativeSvgCharts";
import {
  ChartEmptyState,
  ChartInteractiveLegend,
  ChartSparseSummary,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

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
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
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
  const plotWidth = width > 120 ? width : 580;
  const narrow = plotWidth < 430;
  const padL = narrow ? 50 : 60;
  const padR = narrow ? 8 : 16;
  const padT = 12;
  const padB = 26;
  const innerW = Math.max(60, plotWidth - padL - padR);
  const innerH = Math.max(60, height - padT - padB);
  const [domMin, domMax] = scale.domain;
  const domSpan = domMax - domMin || 1;
  const yAt = (yuan: number) => padT + ((domMax - yuan) / domSpan) * innerH;
  const zeroY = yAt(0);
  const slotW = innerW / Math.max(1, data.length);
  const barW = Math.max(6, Math.min(26, slotW * 0.58));
  const xInterval = computeTickInterval(data.length, plotWidth, 42, padL + 10);
  const hoveredRow = hoveredIdx != null ? data[hoveredIdx] ?? null : null;
  const cumPts = data.map((d, i) => ({ x: padL + i * slotW + slotW / 2, y: yAt(d.cumNet) }));
  const cumLine = buildSvgPolylinePath(cumPts, true);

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
      {hoveredRow && (
        <ChartTooltipCard
          title={hoveredRow.month}
          value={money(hoveredRow.net_minor, "CNY", { sign: true })}
          subtitle={
            hoveredRow.output_count != null && hoveredRow.output_count > 0
              ? `产出 ${hoveredRow.output_count} ${outputUnit ?? "期"} · 单期支出 ${money(Math.round(hoveredRow.cost_minor / hoveredRow.output_count))}`
              : "未记录产出数，无法计算单期成本"
          }
        >
          <ChartTooltipRow label="收入" value={`+${money(hoveredRow.revenue_minor)}`} color={theme.positiveSafe} swatch="dot" />
          <ChartTooltipRow label="支出" value={`−${money(hoveredRow.cost_minor)}`} color={theme.negativeSafe} swatch="dot" />
        </ChartTooltipCard>
      )}
      <svg
        role="img"
        aria-label="事业月度损益对称柱状图"
        viewBox={`0 0 ${plotWidth} ${height}`}
        className="block h-auto w-full overflow-visible"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {scale.ticks.map((tickVal, idx) => {
          const y = yAt(tickVal);
          return (
            <g key={idx}>
              <line
                x1={padL}
                x2={plotWidth - padR}
                y1={Number(y.toFixed(1))}
                y2={Number(y.toFixed(1))}
                stroke={theme.grid}
                strokeDasharray="3 3"
              />
              <text
                x={padL - 8}
                y={Number((y + 3.5).toFixed(1))}
                textAnchor="end"
                fill={theme.muted}
                fontSize={11}
                className="num"
              >
                {tickVal === 0 ? "¥0" : formatChartMoneyAxis(Math.round(tickVal * 100))}
              </text>
            </g>
          );
        })}

        <line
          x1={padL}
          x2={plotWidth - padR}
          y1={Number(zeroY.toFixed(1))}
          y2={Number(zeroY.toFixed(1))}
          stroke={theme.fg}
          strokeOpacity={0.45}
          strokeWidth={1.25}
        />

        {data.map((entry, idx) => {
          const slotX = padL + idx * slotW;
          const barX = slotX + (slotW - barW) / 2;
          const showTick = idx % (xInterval + 1) === 0 || idx === data.length - 1;
          const isFocused = hoveredIdx === idx || drill.activeIndex === idx;

          const revY = yAt(entry.revenue);
          const revH = entry.revenue > 0 ? Math.max(2, zeroY - revY) : 0;

          const costY = yAt(entry.cost);
          const costH = entry.cost < 0 ? Math.max(2, costY - zeroY) : 0;

          const netY = yAt(entry.net);
          const netTop = Math.min(zeroY, netY);
          const netH = entry.net !== 0 ? Math.max(2, Math.abs(netY - zeroY)) : 0;

          return (
            <g
              key={entry.month}
              role="button"
              tabIndex={insideButton ? -1 : 0}
              aria-label={`${entry.month} 当月净盈亏 ${money(entry.net_minor, "CNY", { sign: true })}`}
              className="cursor-pointer outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              onMouseEnter={() => setHoveredIdx(idx)}
              onFocus={() => setHoveredIdx(idx)}
              onBlur={() => setHoveredIdx((cur) => (cur === idx ? null : cur))}
              onClick={(e) => {
                if (insideButton) e.stopPropagation();
                drill.triggerAt(idx);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  drill.triggerAt(idx);
                }
              }}
            >
              <rect
                x={Number(slotX.toFixed(1))}
                y={padT}
                width={Number(slotW.toFixed(1))}
                height={innerH}
                fill={isFocused ? "var(--muted)" : "transparent"}
                fillOpacity={isFocused ? 0.5 : 0}
              />

              {showRevenue && revH > 0 && (
                <rect
                  x={Number(barX.toFixed(1))}
                  y={Number(revY.toFixed(1))}
                  width={Number(barW.toFixed(1))}
                  height={Number(revH.toFixed(1))}
                  rx={3}
                  fill={theme.positiveSafe}
                />
              )}

              {showCost && costH > 0 && (
                <rect
                  x={Number(barX.toFixed(1))}
                  y={Number(zeroY.toFixed(1))}
                  width={Number(barW.toFixed(1))}
                  height={Number(costH.toFixed(1))}
                  rx={3}
                  fill={theme.negativeSafe}
                />
              )}

              {showMonthlyNet && netH > 0 && (
                <rect
                  x={Number(barX.toFixed(1))}
                  y={Number(netTop.toFixed(1))}
                  width={Number(barW.toFixed(1))}
                  height={Number(netH.toFixed(1))}
                  rx={3}
                  fill={entry.net_minor >= 0 ? theme.positiveSafe : theme.negativeSafe}
                />
              )}

              {showTick && (
                <text
                  x={Number((slotX + slotW / 2).toFixed(1))}
                  y={height - 6}
                  textAnchor="middle"
                  fill={theme.muted}
                  fontSize={11}
                  className="num"
                >
                  {entry.label}
                </text>
              )}
            </g>
          );
        })}

        {showCumNet && cumLine && (
          <g pointerEvents="none">
            <path
              d={cumLine}
              fill="none"
              stroke={theme.accentSafe}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {cumPts.map((pt, idx) => (
              <circle
                key={idx}
                cx={Number(pt.x.toFixed(1))}
                cy={Number(pt.y.toFixed(1))}
                r={idx === hoveredIdx ? 4 : 2.5}
                fill={theme.accentSafe}
              />
            ))}
          </g>
        )}
      </svg>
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
