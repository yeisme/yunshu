import { useMemo, useState } from "react";
import { CartesianGrid, Cell, ReferenceLine, Scatter, ScatterChart, XAxis, YAxis, ZAxis } from "recharts";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryScatterPoint,
} from "@/lib/derive/category-analytics";
import { money, moneyCompact, percent } from "@/lib/format";
import { resolveCategoryColorIndex, resolveCategoryTokens } from "@/lib/category-palette";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import {
  ChartEmptyState,
  ChartSparseSummary,
  ChartUnitBar,
  computeNiceScale,
  formatChartMoneyAxis,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
} from "@/components/yunshu/charts/shared";
import { layoutScatterLabels, roundedMedian, type ScatterLabelSlot } from "./chart-math";
import { ChartTooltipCard, ChartTooltipRow, toggleChipClass } from "./primitives";

const scatterConfig = {
  avgYuan: { label: "单笔均价", color: "var(--series-accent)" },
} satisfies ChartConfig;

type ScatterScaleMode = "log" | "linear";

const LOG_TICKS_YUAN = [10, 30, 100, 300, 1000, 3000, 10000, 30000] as const;

/** 与 <ScatterChart> 的 margin / 轴宽 / 高度保持一致，窄屏标签避让据此估算气泡像素位置 */
const PLOT = { height: 265, marginTop: 22, marginRight: 24, marginLeft: 4, marginBottom: 10, yAxisWidth: 56, xAxisHeight: 30 };

const bubbleRadius = (size: number) => Math.max(5.5, Math.min(13, Math.sqrt(size / Math.PI)));

/** 消费特征四象限散点：消费频次 × 单笔均价，气泡大小为总金额。 */
export function CategoryQuadrantScatter({
  suite,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  onSelectCategory: (categoryId: string) => void;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef, wrapWidth] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const isMobile = useIsMobile();

  const { points: allPoints } = suite.scatter;
  // 检测极端大额离群项（如房租均价远高于中位数），默认启用对数 Y 轴，防止气泡挤在 X 轴底部
  const hasStrongSkew = useMemo(() => {
    const med = suite.scatter.medianAvgTicketMinor;
    if (!med || med <= 0) return false;
    const maxAvg = Math.max(0, ...allPoints.map((p) => p.avgTicketMinor));
    return maxAvg / med >= 4;
  }, [allPoints, suite.scatter.medianAvgTicketMinor]);

  const [scaleChoice, setScaleChoice] = useState<ScatterScaleMode | null>(null);
  const [excludeTop, setExcludeTop] = useState(false);
  const [kbFocused, setKbFocused] = useState(false);

  const topAvgPoint = useMemo(() => {
    if (allPoints.length < 4) return null;
    return [...allPoints].sort((a, b) => b.avgTicketMinor - a.avgTicketMinor)[0] ?? null;
  }, [allPoints]);

  const points = useMemo(() => {
    if (!excludeTop || !topAvgPoint) return allPoints;
    return allPoints.filter((p) => p.categoryId !== topAvgPoint.categoryId);
  }, [allPoints, excludeTop, topAvgPoint]);

  const scaleMode: ScatterScaleMode = scaleChoice ?? (hasStrongSkew && !excludeTop ? "log" : "linear");

  const { medianCount, medianAvgTicketMinor } = useMemo(() => {
    if (points.length < 3) return { medianCount: null, medianAvgTicketMinor: null };
    return {
      medianCount: roundedMedian(points.map((p) => p.entryCount)),
      medianAvgTicketMinor: roundedMedian(points.map((p) => p.avgTicketMinor)),
    };
  }, [points]);

  const data = useMemo(
    () =>
      points.map((p) => {
        const avgYuan = Math.max(1, Math.round(p.avgTicketMinor) / 100);
        const totalYuan = Math.round(p.totalMinor) / 100;
        const plotY = scaleMode === "log" ? Math.log10(Math.max(10, avgYuan)) : avgYuan;
        return { ...p, avgYuan, totalYuan, plotY };
      }),
    [points, scaleMode],
  );

  const drill = useChartDrilldown<CategoryScatterPoint>(points.length, {
    legacySelect: (raw) => onSelectCategory(raw.categoryId),
    buildPayload: (idx) => {
      const p = points[idx];
      if (!p) return null;
      return {
        chartId: "category-quadrant",
        title: `分类 · ${p.name}`,
        time: suite.rangeLabel,
        value: money(p.totalMinor, suite.currency),
        rawValue: p.totalMinor,
        unit: "元",
        source: "Ledger.Entries · 频次与客单价",
        status: "observed",
        statusLabel: p.quadrantLabel,
        raw: p,
      };
    },
    insideButton,
    ariaLabel: "分类消费频次与客单价四象限图",
  });

  if (allPoints.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState variant="zero" reason="暂无消费特征样本" detail="本区间没有已确认分类消费记录。" />
      </div>
    );
  }

  if (allPoints.length < 3) {
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={allPoints.map((p) => ({
            key: p.categoryId,
            label: `${p.entryCount} 笔`,
            valueText: `均 ${money(p.avgTicketMinor, suite.currency)}`,
            note: `${p.name} · 共 ${money(p.totalMinor, suite.currency)}`,
            payload: {
              chartId: "category-quadrant",
              title: p.name,
              time: suite.rangeLabel,
              value: money(p.totalMinor, suite.currency),
              source: "Ledger.Entries",
              status: "observed",
              statusLabel: `${p.entryCount} 笔`,
              raw: p,
            },
          }))}
          ariaLabel="分类消费特征稀疏摘要"
          insideButton={insideButton}
          summaryText={`仅 ${allPoints.length} 个分类有记录，至少 3 类时生成频次-均价四象限图。`}
          onSelect={(idx) => {
            const target = allPoints[idx];
            if (target) onSelectCategory(target.categoryId);
          }}
        />
      </div>
    );
  }

  const maxCount = Math.max(5, ...data.map((d) => d.entryCount));
  const maxAvgYuan = Math.max(100, ...data.map((d) => d.avgYuan));
  const minAvgYuan = Math.min(...data.map((d) => d.avgYuan));
  const linearYScale = computeNiceScale(0, maxAvgYuan * 1.1, { tickCount: 4, includeZero: true });

  const logMinTick = LOG_TICKS_YUAN.reduce((acc, v) => (v <= Math.max(10, minAvgYuan * 0.7) ? v : acc), 10);
  const logMaxTick = LOG_TICKS_YUAN.find((v) => v >= maxAvgYuan * 1.25) ?? 30000;
  const logDomain: [number, number] = [Math.log10(logMinTick), Math.log10(logMaxTick)];
  const logTicks = LOG_TICKS_YUAN.filter((v) => v >= logMinTick && v <= logMaxTick).map((v) => Math.log10(v));

  const yDomain: [number, number] = scaleMode === "log" ? logDomain : linearYScale.domain;
  const yTicks = scaleMode === "log" ? logTicks : linearYScale.ticks;
  const medianPlotY =
    medianAvgTicketMinor != null
      ? scaleMode === "log"
        ? Math.log10(Math.max(10, medianAvgTicketMinor / 100))
        : medianAvgTicketMinor / 100
      : null;

  const xMax = Math.ceil(maxCount * 1.18);

  // 窄屏标签避让：用与 <ScatterChart> 一致的几何估出每个气泡的像素位置（估算误差由 PAD 吸收）
  let labelLayout: Map<string, ScatterLabelSlot | null> | null = null;
  if (isMobile && wrapWidth > 0) {
    const plot = {
      x0: PLOT.marginLeft + PLOT.yAxisWidth,
      x1: wrapWidth - PLOT.marginRight,
      y0: PLOT.marginTop,
      y1: PLOT.height - PLOT.marginBottom - PLOT.xAxisHeight,
    };
    const maxTotal = Math.max(1, ...data.map((d) => d.totalYuan));
    const yLo = yDomain[0];
    const ySpan = Math.max(1e-6, yDomain[1] - yDomain[0]);
    labelLayout = layoutScatterLabels(
      [...data]
        .sort((a, b) => b.totalYuan - a.totalYuan)
        .map((d) => ({
          id: d.categoryId,
          name: d.name,
          cx: plot.x0 + (d.entryCount / xMax) * (plot.x1 - plot.x0),
          cy: plot.y1 - ((d.plotY - yLo) / ySpan) * (plot.y1 - plot.y0),
          r: bubbleRadius(90 + (420 - 90) * (d.totalYuan / maxTotal)),
        })),
      plot,
    );
  }

  const pointColor = (p: Pick<CategoryScatterPoint, "categoryId" | "iconKey">) => {
    if (p.categoryId === UNCATEGORIZED_ID) return t.warningSafe;
    return t.categories[resolveCategoryColorIndex(p.categoryId, p.iconKey)] ?? t.accentSafe;
  };

  const kbPoint = kbFocused ? points[drill.activeIndex] ?? null : null;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      onFocus={(e) => {
        if (e.target === e.currentTarget) setKbFocused(true);
      }}
      onBlur={(e) => {
        if (e.target === e.currentTarget) setKbFocused(false);
      }}
      data-chart-interactive="true"
      data-testid="category-quadrant-scatter"
      className="flex flex-col gap-2.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartUnitBar
          className="flex-1 max-md:basis-full"
          unit={scaleMode === "log" ? "X：笔数 / Y：均价（对数元）" : "X：笔数 / Y：均价（元）"}
          right={
            <span className="num">
              中位 {medianCount ?? "—"} 笔 / {medianAvgTicketMinor != null ? moneyCompact(medianAvgTicketMinor) : "—"}
            </span>
          }
        />

        <div className="flex flex-wrap items-center gap-1.5">
          {topAvgPoint && hasStrongSkew && (
            <button
              type="button"
              aria-pressed={excludeTop}
              data-testid="scatter-exclude-top"
              onClick={() => setExcludeTop((v) => !v)}
              className={cn(
                "min-h-6 rounded-md border px-2 text-[11px] transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9 max-md:px-2.5",
                toggleChipClass(excludeTop),
              )}
            >
              {excludeTop ? `恢复「${topAvgPoint.name}」` : `排除「${topAvgPoint.name}」`}
            </button>
          )}
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={scaleMode}
            onValueChange={(v) => v && setScaleChoice(v as ScatterScaleMode)}
            aria-label="切换散点图 Y 轴刻度"
          >
            <ToggleGroupItem value="log" className="px-2 text-xs max-md:h-9" data-testid="scatter-scale-log">
              对数
            </ToggleGroupItem>
            <ToggleGroupItem value="linear" className="px-2 text-xs max-md:h-9" data-testid="scatter-scale-linear">
              线性
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {kbPoint && (
        <div
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs"
        >
          <span className="num font-medium text-foreground">
            {kbPoint.name}（{kbPoint.quadrantLabel}）：{kbPoint.entryCount} 笔 · 均 {money(kbPoint.avgTicketMinor, suite.currency)}
          </span>
          <span className="text-[11px] text-muted-foreground">左右键切换，回车查分类</span>
        </div>
      )}

      {/* 象限语义微标（4 角结构一目了然） */}
      <div className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-14 top-2 z-10 flex justify-between text-[11px] text-muted-foreground/75"
        >
          <span>{isMobile ? "刚性" : "低频大额 · 刚性"}</span>
          <span>{isMobile ? "重点关注" : "高频大额 · 重点关注"}</span>
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-14 bottom-9 z-10 flex justify-between text-[11px] text-muted-foreground/75"
        >
          <span>{isMobile ? "偶发" : "低频小额 · 偶发"}</span>
          <span>{isMobile ? "习惯" : "高频小额 · 习惯"}</span>
        </div>

        <ChartContainer config={scatterConfig} className="aspect-auto h-[265px] w-full">
          <ScatterChart
            accessibilityLayer={false}
            margin={{ top: PLOT.marginTop, right: PLOT.marginRight, left: PLOT.marginLeft, bottom: PLOT.marginBottom }}
          >
            <CartesianGrid stroke={t.grid} strokeDasharray="3 3" />
            <XAxis
              type="number"
              dataKey="entryCount"
              name="笔数"
              domain={[0, xMax]}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: t.muted }}
              tickFormatter={(v: number) => `${v}笔`}
            />
            <YAxis
              type="number"
              dataKey="plotY"
              name="单笔均价"
              width={PLOT.yAxisWidth}
              domain={yDomain}
              ticks={yTicks}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: t.muted }}
              tickFormatter={(v: number) => formatChartMoneyAxis((scaleMode === "log" ? Math.round(10 ** v) : v) * 100)}
            />
            <ZAxis type="number" dataKey="totalYuan" range={[90, 420]} name="总金额" />
            {medianCount != null && <ReferenceLine x={medianCount} stroke={t.referenceSafe} strokeDasharray="4 4" />}
            {medianPlotY != null && <ReferenceLine y={medianPlotY} stroke={t.referenceSafe} strokeDasharray="4 4" />}
            <ChartTooltip
              cursor={{ strokeDasharray: "3 3", stroke: t.grid }}
              content={({ active, payload }) => {
                const p = active && payload?.[0] ? (payload[0].payload as (typeof data)[number]) : null;
                if (!p) return null;
                return (
                  <ChartTooltipCard title={p.name} value={money(p.totalMinor, suite.currency)}>
                    <ChartTooltipRow label="象限" value={p.quadrantLabel} color={pointColor(p)} swatch="dot" />
                    <ChartTooltipRow label="笔数" value={`${p.entryCount} 笔`} />
                    <ChartTooltipRow label="单笔均价" value={money(p.avgTicketMinor, suite.currency)} />
                    <ChartTooltipRow label="占比" value={percent(p.share, 1)} />
                  </ChartTooltipCard>
                );
              }}
            />
            <Scatter
              data={data}
              isAnimationActive={false}
              cursor="pointer"
              onClick={(_, idx) => {
                const p = data[idx];
                if (p) onSelectCategory(p.categoryId);
              }}
              shape={(props: unknown) => {
                const s = props as { cx?: number; cy?: number; size?: number; payload?: (typeof data)[number] };
                if (s.cx == null || s.cy == null || !s.payload) return <g />;
                const r = bubbleRadius(s.size ?? 120);
                const placeLeft = s.payload.entryCount > xMax * 0.72;
                // 窄屏：用避让布局给的偏移，找不到位置的气泡不写名字；桌面沿用左 / 右二选一
                const label: ScatterLabelSlot | null = labelLayout
                  ? (labelLayout.get(s.payload.categoryId) ?? null)
                  : { dx: placeLeft ? -r - 4 : r + 4, dy: 3.5, anchor: placeLeft ? "end" : "start" };
                return (
                  <g>
                    <circle cx={s.cx} cy={s.cy} r={r} fill={pointColor(s.payload)} fillOpacity={0.86} stroke="var(--card)" strokeWidth={1.5} />
                    {label && (
                      <text
                        x={s.cx + label.dx}
                        y={s.cy + label.dy}
                        textAnchor={label.anchor}
                        fontSize={11}
                        fontWeight={500}
                        fill="var(--foreground)"
                      >
                        {s.payload.name}
                      </text>
                    )}
                  </g>
                );
              }}
            >
              {data.map((p) => (
                <Cell key={p.categoryId} fill={pointColor(p)} />
              ))}
            </Scatter>
          </ScatterChart>
        </ChartContainer>
      </div>

      {/* 四象限标签速览（点击气泡名也可下钻，兼顾键盘直达） */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2">
        {points.slice(0, 6).map((p) => (
          <button
            key={p.categoryId}
            type="button"
            onClick={() => onSelectCategory(p.categoryId)}
            className={cn(
              "inline-flex min-h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[11px] text-foreground transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9 max-md:px-2.5",
              kbPoint?.categoryId === p.categoryId && "border-primary/50 bg-info-bg text-info-text",
            )}
            aria-label={`${p.name}，${p.quadrantLabel}，点击查看明细`}
          >
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: resolveCategoryTokens(p.categoryId, p.iconKey).color }} aria-hidden="true" />
            <span className="font-medium">{p.name}</span>
            <span className="num text-muted-foreground">
              {p.entryCount}笔·均{moneyCompact(p.avgTicketMinor)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
