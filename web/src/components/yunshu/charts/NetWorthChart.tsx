import { useEffect, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { NetWorthPoint } from "@/mygo";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  ChartEmptyState,
  ChartFocusBar,
  ChartInteractiveLegend,
  ChartSparseSummary,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  GapLegendSwatch,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const config = {
  cash: { label: "现金类", color: "var(--series-accent)" },
  fixed: { label: "固收", color: "var(--series-2)" },
  equity: { label: "权益", color: "var(--series-1)" },
  locked: { label: "公积金（锁定）", color: "var(--series-3)" },
  use: { label: "自用资产", color: "var(--state-neutral)" },
  liab: { label: "负债", color: "var(--state-negative)" },
  nw: { label: "净值", color: "var(--foreground)" },
} satisfies ChartConfig;

const AREA_CLASS_KEY: Record<"cash" | "fixed" | "equity" | "locked" | "use", keyof NetWorthPoint> = {
  cash: "cash_minor",
  fixed: "fixed_minor",
  equity: "equity_minor",
  locked: "locked_minor",
  use: "self_use_minor",
};

/** 净值曲线：资产按类别堆叠在 0 上方、负债画在 0 下方、净值一条线；支持时间窗口切换、区间游标与图例交互。 */
export function NetWorthChart({
  points,
  height = 300,
  unit = "元",
  highlightedClass = null,
  onPointSelect,
}: {
  points: NetWorthPoint[];
  height?: number;
  unit?: string;
  highlightedClass?: keyof NetWorthPoint | null;
  onPointSelect?: ChartPointSelectHandler<NetWorthPoint>;
}) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [windowMode, setWindowMode] = useState<"3M" | "6M" | "1Y" | "ALL">("ALL");
  const [endOffset, setEndOffset] = useState(0);
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(() => new Set());
  const toggleSeries = (key: string) =>
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  useEffect(() => {
    setEndOffset(0);
  }, [points.length, windowMode]);

  const spanCount =
    windowMode === "3M" ? 3 : windowMode === "6M" ? 6 : windowMode === "1Y" ? 12 : points.length;
  const maxOffset = Math.max(0, points.length - spanCount);
  const clampedOffset = Math.min(endOffset, maxOffset);
  const endIdx = Math.max(0, points.length - clampedOffset);
  const startIdx = Math.max(0, endIdx - spanCount);
  const visiblePoints = points.slice(startIdx, endIdx);

  const rows = visiblePoints.map((p) => ({
    d: p.d.slice(2, 7).replace("-", "/"),
    date: p.d,
    cash: p.cash_minor / 100,
    fixed: p.fixed_minor / 100,
    equity: p.equity_minor / 100,
    locked: p.locked_minor / 100,
    use: p.self_use_minor / 100,
    liab: -p.liabilities_minor / 100,
    nw: p.nw_minor / 100,
    flags: p.flags,
    raw: p,
  }));

  const buildPayload = (p: NetWorthPoint, idx: number): ChartDrilldownPayload<NetWorthPoint> => {
    const prev = idx > 0 ? points[idx - 1] : undefined;
    const delta = prev ? p.nw_minor - prev.nw_minor : null;
    const hasFlags = p.flags.length > 0;
    return {
      chartId: "net-worth",
      title: `净值快照 · ${p.d}`,
      time: p.d,
      value: money(p.nw_minor, "CNY", { whole: true }),
      rawValue: p.nw_minor,
      unit,
      source: "BalanceSheet.Snapshot",
      status: hasFlags ? "partial" : "observed",
      statusLabel: hasFlags ? `估值有缺项（${p.flags.join("、")}）` : "月末估值完整",
      note: delta != null ? `较上月 ${money(delta, "CNY", { whole: true, sign: true })}` : "首期基准快照",
      breakdown: [
        { label: "净值", value: money(p.nw_minor, "CNY", { whole: true }) },
        { label: "资产合计", value: money(p.assets_minor, "CNY", { whole: true }), tone: "positive" },
        { label: "现金类", value: money(p.cash_minor, "CNY", { whole: true }), tone: "muted" },
        { label: "固收", value: money(p.fixed_minor, "CNY", { whole: true }), tone: "muted" },
        { label: "权益", value: money(p.equity_minor, "CNY", { whole: true }), tone: "muted" },
        { label: "公积金（锁定）", value: money(p.locked_minor, "CNY", { whole: true }), tone: "muted" },
        { label: "自用资产（摊销）", value: money(p.self_use_minor, "CNY", { whole: true }), tone: "muted" },
        { label: "负债合计", value: `−${money(p.liabilities_minor, "CNY", { whole: true })}`, tone: "negative" },
      ],
      formula: "balance-snapshot-v1",
      raw: p,
    };
  };

  const drill = useChartDrilldown<NetWorthPoint>(rows.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const pt = visiblePoints[idx];
      if (!pt) return null;
      const globalIdx = startIdx + idx;
      return buildPayload(pt, globalIdx);
    },
    insideButton,
    ariaLabel: "净值曲线",
  });

  if (points.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="unavailable"
          reason="暂无月末净值估值快照"
          detail="补充资产或负债估值快照后，展示净值变化曲线。"
        />
      </div>
    );
  }

  if (points.length < 3) {
    const summaryItems = points.map((p, idx) => ({
      key: p.d,
      label: p.d,
      valueText: money(p.nw_minor, "CNY", { whole: true }),
      note: `资产 ${money(p.assets_minor, "CNY", { whole: true })} · 负债 ${money(p.liabilities_minor, "CNY", { whole: true })}`,
      payload: buildPayload(p, idx),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="净值估值稀疏摘要"
          insideButton={insideButton}
          summaryText={`只有 ${points.length} 个估值点，少于 3 个点暂不拉伸为空图。补充更多月末估值后再显示曲线。`}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const minLiab = Math.min(0, ...rows.map((r) => r.liab));
  const maxAssets = Math.max(100, ...rows.map((r) => r.cash + r.fixed + r.equity + r.locked + r.use));
  const scale = computeNiceScale(minLiab, maxAssets, { tickCount: 5, includeZero: true });
  const xInterval = computeTickInterval(rows.length, width, 48, 68);
  const flaggedRows = rows.filter((r) => r.flags.length > 0);
  const activeRow = rows[drill.activeIndex];

  const layerColor = {
    use: theme.neutralSafe,
    locked: theme.series3Safe,
    equity: theme.series1Safe,
    fixed: theme.series2Safe,
    cash: theme.accentSafe,
  } as const;

  const showAssets = !hiddenSeries.has("assets");
  const showLiab = !hiddenSeries.has("liab");
  const showNw = !hiddenSeries.has("nw");
  const firstVis = visiblePoints[0];
  const lastVis = visiblePoints[visiblePoints.length - 1];
  const windowDeltaMinor = firstVis && lastVis ? lastVis.nw_minor - firstVis.nw_minor : null;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      className="flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="净值曲线时间窗口">
          {([
            { id: "3M", label: "3M" },
            { id: "6M", label: "6M" },
            { id: "1Y", label: "1Y" },
            { id: "ALL", label: "全部" },
          ] as const).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={windowMode === opt.id}
              onClick={() => setWindowMode(opt.id)}
              className={cn(
                "min-h-6 rounded-sm px-2 text-[11px] font-medium transition-colors",
                windowMode === opt.id ? "bg-background text-foreground shadow-sm dark:bg-foreground/15" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <ChartInteractiveLegend
          items={[
            { key: "nw", label: "净值", color: "var(--foreground)" },
            { key: "assets", label: "资产堆叠", color: "var(--series-accent)" },
            { key: "liab", label: "负债", color: "var(--state-negative)" },
          ]}
          hiddenKeys={hiddenSeries}
          onToggle={toggleSeries}
        />
      </div>
      {windowMode !== "ALL" && maxOffset > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/15 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <span className="num">
            滑窗：{firstVis?.d ?? "—"} → {lastVis?.d ?? "—"}
          </span>
          <input
            type="range"
            min={0}
            max={maxOffset}
            value={maxOffset - clampedOffset}
            onChange={(e) => setEndOffset(maxOffset - Number(e.target.value))}
            aria-label="净值曲线时间区间游标"
            className="h-4 min-w-24 flex-1 cursor-pointer accent-[var(--primary)]"
          />
          {windowDeltaMinor != null && (
            <span className={cn("num font-medium", windowDeltaMinor >= 0 ? "text-positive" : "text-negative")}>
              区间净变化 {money(windowDeltaMinor, "CNY", { whole: true, sign: true })}
            </span>
          )}
        </div>
      )}
      <ChartUnitBar
        unit={unit}
        right={
          flaggedRows.length > 0 ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-warning">
              <GapLegendSwatch />
              琥珀虚线 = 月末估值有缺项（不补 0）
            </span>
          ) : (
            <span>点击或 ←→ + Enter 查单月快照</span>
          )
        }
      />
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart
          data={rows}
          accessibilityLayer={false}
          margin={{ top: 12, right: 18, left: 4, bottom: 0 }}
          stackOffset="sign"
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, rows, "d", event, { leftAxisPx: 66, rightPadPx: 18 });
            if (idx != null) drill.triggerAt(idx);
          }}
        >
          <CartesianGrid vertical={false} stroke={theme.grid} strokeDasharray="3 3" />
          <XAxis dataKey="d" tickLine={false} axisLine={false} interval={xInterval} minTickGap={16} padding={{ left: 6, right: 10 }} tickMargin={8} />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={62}
            domain={scale.domain}
            ticks={scale.ticks}
            tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
          />
          <ReferenceLine y={0} stroke={theme.fg} strokeOpacity={0.38} strokeWidth={1.25} />
          {flaggedRows.map((r) => (
            <ReferenceLine
              key={`gap-${r.d}`}
              x={r.d}
              stroke={theme.warningSafe}
              strokeDasharray="3 2"
              strokeOpacity={0.55}
            />
          ))}
          {activeRow && (
            <ReferenceLine x={activeRow.d} stroke={theme.accentSafe} strokeOpacity={0.35} strokeWidth={1.5} />
          )}
          <ChartTooltip
            content={({ active, payload }) => {
              const r = active && payload?.[0] ? (payload[0].payload as (typeof rows)[number]) : null;
              if (!r) return null;
              return (
                <div className="min-w-48 rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="mb-1 flex justify-between font-medium">
                    <span>{r.date}</span>
                    <span className="num">净值 {money(Math.round(r.nw * 100))}</span>
                  </div>
                  {(["cash", "fixed", "equity", "locked", "use"] as const).map((k) => (
                    <div key={k} className="num flex justify-between gap-4 text-muted-foreground">
                      <span>{config[k].label}</span>
                      <span>{money(Math.round(r[k] * 100))}</span>
                    </div>
                  ))}
                  <div className="num flex justify-between gap-4 text-negative">
                    <span>负债</span>
                    <span>{money(Math.round(r.liab * 100))}</span>
                  </div>
                  {r.flags.map((f) => (
                    <div key={f} className="mt-1 text-warning">
                      ◌ {f}
                    </div>
                  ))}
                </div>
              );
            }}
          />
          {showAssets &&
            (["use", "locked", "equity", "fixed", "cash"] as const).map((k) => {
              const matched = highlightedClass != null && AREA_CLASS_KEY[k] === highlightedClass;
              const dimmed = highlightedClass != null && !matched;
              return (
                <Area
                  key={k}
                  dataKey={k}
                  stackId="assets"
                  type="monotone"
                  stroke={layerColor[k]}
                  strokeWidth={matched ? 2.5 : 1.5}
                  strokeOpacity={dimmed ? 0.35 : theme.dark ? 0.92 : 0.78}
                  fill={layerColor[k]}
                  fillOpacity={matched ? 0.42 : dimmed ? 0.08 : theme.dark ? 0.24 : 0.2}
                  isAnimationActive={false}
                />
              );
            })}
          {showLiab && (
            <Area
              dataKey="liab"
              stackId="liab"
              type="monotone"
              stroke={theme.negativeSafe}
              strokeWidth={1.75}
              fill={theme.negativeSafe}
              fillOpacity={theme.dark ? 0.24 : 0.18}
              isAnimationActive={false}
            />
          )}
          {showNw && (
            <Line
              dataKey="nw"
              type="monotone"
              stroke={theme.fg}
              strokeWidth={2.25}
              isAnimationActive={false}
              dot={(p: { cx?: number; cy?: number; index?: number; payload?: { flags: string[] } }) =>
                p.cx == null || p.cy == null ? (
                  <g key={p.index} />
                ) : (
                  <circle
                    key={p.index}
                    cx={p.cx}
                    cy={p.cy}
                    r={p.payload?.flags.length ? 4.5 : p.index === drill.activeIndex ? 4 : 2.5}
                    fill={p.payload?.flags.length ? theme.surface : theme.fg}
                    stroke={p.payload?.flags.length ? theme.warningSafe : theme.fg}
                    strokeWidth={p.payload?.flags.length ? 2 : 1.5}
                  />
                )
              }
            />
          )}
        </ComposedChart>
      </ChartContainer>
      {drill.activePayload && (
        <ChartFocusBar
          label={drill.activePayload.time}
          value={drill.activePayload.value}
          index={drill.activeIndex}
          total={rows.length}
          onPrev={() => drill.setActiveIndex(Math.max(0, drill.activeIndex - 1))}
          onNext={() => drill.setActiveIndex(Math.min(rows.length - 1, drill.activeIndex + 1))}
          onInspect={() => drill.triggerAt(drill.activeIndex)}
        />
      )}
      {drill.sheetElement}
    </div>
  );
}
