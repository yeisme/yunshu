import { useMemo, useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryScatterPoint,
} from "@/lib/derive/category-analytics";
import { currencyScale, currencyUnit, money, moneyCompact, percent } from "@/lib/format";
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
import { CategoryFloatingTooltip, ChartTooltipRow, toggleChipClass } from "./primitives";

type ScatterScaleMode = "log" | "linear";

const LOG_TICKS_YUAN = [10, 30, 100, 300, 1000, 3000, 10000, 30000] as const;

/** 绘图区边距与轴宽（窄屏标签避让与原生 SVG 坐标共用同一几何） */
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
  const scale = currencyScale(suite.currency);
  const unit = currencyUnit(suite.currency);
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
  const [hoveredId, setHoveredId] = useState<string | null>(null);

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
        const avgYuan = Math.max(1, Math.round(p.avgTicketMinor) / scale);
        const totalYuan = Math.round(p.totalMinor) / scale;
        const plotY = scaleMode === "log" ? Math.log10(Math.max(10, avgYuan)) : avgYuan;
        return { ...p, avgYuan, totalYuan, plotY };
      }),
    [points, scaleMode, scale],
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
        unit,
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
        ? Math.log10(Math.max(10, medianAvgTicketMinor / scale))
        : medianAvgTicketMinor / scale
      : null;

  const xMax = Math.ceil(maxCount * 1.18);
  const svgW = wrapWidth > 120 ? wrapWidth : 560;
  const plot = {
    x0: PLOT.marginLeft + PLOT.yAxisWidth,
    x1: svgW - PLOT.marginRight,
    y0: PLOT.marginTop,
    y1: PLOT.height - PLOT.marginBottom - PLOT.xAxisHeight,
  };
  const maxTotal = Math.max(1, ...data.map((d) => d.totalYuan));
  const yLo = yDomain[0];
  const ySpan = Math.max(1e-6, yDomain[1] - yDomain[0]);
  const xAt = (count: number) => plot.x0 + (count / Math.max(1, xMax)) * (plot.x1 - plot.x0);
  const yAt = (plotY: number) => plot.y1 - ((plotY - yLo) / ySpan) * (plot.y1 - plot.y0);
  const radiusOf = (totalYuan: number) => bubbleRadius(90 + (420 - 90) * (totalYuan / maxTotal));

  let labelLayout: Map<string, ScatterLabelSlot | null> | null = null;
  if (isMobile) {
    labelLayout = layoutScatterLabels(
      [...data]
        .sort((a, b) => b.totalYuan - a.totalYuan)
        .map((d) => ({
          id: d.categoryId,
          name: d.name,
          cx: xAt(d.entryCount),
          cy: yAt(d.plotY),
          r: radiusOf(d.totalYuan),
        })),
      plot,
    );
  }

  const pointColor = (p: Pick<CategoryScatterPoint, "categoryId" | "iconKey">) => {
    if (p.categoryId === UNCATEGORIZED_ID) return t.warningSafe;
    return t.categories[resolveCategoryColorIndex(p.categoryId, p.iconKey)] ?? t.accentSafe;
  };

  const kbPoint = kbFocused ? points[drill.activeIndex] ?? null : null;
  const hoveredPoint = hoveredId ? data.find((d) => d.categoryId === hoveredId) ?? null : null;
  const xTicks = [0, Math.round(xMax * 0.25), Math.round(xMax * 0.5), Math.round(xMax * 0.75), xMax];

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
          unit={`横轴：笔数 / 纵轴：笔均（${unit}${scaleMode === "log" ? "，对数" : ""}）`}
          right={
            <span className="num">
              中位 {medianCount ?? "—"} 笔 / {medianAvgTicketMinor != null ? moneyCompact(medianAvgTicketMinor, suite.currency) : "—"}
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
                "min-h-6 rounded-md border px-2 text-2xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9 max-md:px-2.5",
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
          <span className="text-2xs text-muted-foreground">左右键切换，回车查分类</span>
        </div>
      )}

      {/* 象限语义微标（4 角结构一目了然） */}
      <div className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-14 top-2 z-10 flex justify-between text-2xs text-muted-foreground/75"
        >
          <span>{isMobile ? "刚性" : "低频大额 · 刚性"}</span>
          <span>{isMobile ? "重点关注" : "高频大额 · 重点关注"}</span>
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-14 bottom-9 z-10 flex justify-between text-2xs text-muted-foreground/75"
        >
          <span>{isMobile ? "偶发" : "低频小额 · 偶发"}</span>
          <span>{isMobile ? "习惯" : "高频小额 · 习惯"}</span>
        </div>

        <svg
          role="img"
          aria-label="分类消费频次与客单价四象限散点图"
          viewBox={`0 0 ${svgW} ${PLOT.height}`}
          className="block h-auto w-full overflow-visible"
          onMouseLeave={() => setHoveredId(null)}
        >
          {yTicks.map((tv, idx) => {
            const y = yAt(tv);
            const yuanVal = scaleMode === "log" ? Math.round(10 ** tv) : tv;
            return (
              <g key={`y-${idx}`}>
                <line
                  x1={plot.x0}
                  x2={plot.x1}
                  y1={Number(y.toFixed(1))}
                  y2={Number(y.toFixed(1))}
                  stroke={t.grid}
                  strokeDasharray="3 3"
                />
                <text
                  x={plot.x0 - 8}
                  y={Number((y + 3.5).toFixed(1))}
                  textAnchor="end"
                  fill={t.muted}
                  fontSize={11}
                  className="num"
                >
                  {formatChartMoneyAxis(Math.round(yuanVal * scale), suite.currency)}
                </text>
              </g>
            );
          })}

          {xTicks.map((xv, idx) => {
            const x = xAt(xv);
            return (
              <g key={`x-${idx}`}>
                <line
                  x1={Number(x.toFixed(1))}
                  x2={Number(x.toFixed(1))}
                  y1={plot.y0}
                  y2={plot.y1}
                  stroke={t.grid}
                  strokeDasharray="3 3"
                />
                <text
                  x={Number(x.toFixed(1))}
                  y={PLOT.height - 8}
                  textAnchor="middle"
                  fill={t.muted}
                  fontSize={11}
                  className="num"
                >
                  {xv}笔
                </text>
              </g>
            );
          })}

          {medianCount != null && (
            <line
              x1={Number(xAt(medianCount).toFixed(1))}
              x2={Number(xAt(medianCount).toFixed(1))}
              y1={plot.y0}
              y2={plot.y1}
              stroke={t.referenceSafe}
              strokeDasharray="4 4"
            />
          )}
          {medianPlotY != null && (
            <line
              x1={plot.x0}
              x2={plot.x1}
              y1={Number(yAt(medianPlotY).toFixed(1))}
              y2={Number(yAt(medianPlotY).toFixed(1))}
              stroke={t.referenceSafe}
              strokeDasharray="4 4"
            />
          )}

          {data.map((p) => {
            const cx = xAt(p.entryCount);
            const cy = yAt(p.plotY);
            const r = radiusOf(p.totalYuan);
            const placeLeft = p.entryCount > xMax * 0.72;
            const label: ScatterLabelSlot | null = labelLayout
              ? (labelLayout.get(p.categoryId) ?? null)
              : { dx: placeLeft ? -r - 4 : r + 4, dy: 3.5, anchor: placeLeft ? "end" : "start" };
            const isActive = hoveredId === p.categoryId;
            const isDimmed = hoveredId != null && !isActive;

            return (
              <g
                key={p.categoryId}
                className="cursor-pointer"
                opacity={isDimmed ? 0.42 : 1}
                onMouseEnter={() => setHoveredId(p.categoryId)}
                onMouseLeave={() => setHoveredId((cur) => (cur === p.categoryId ? null : cur))}
                onClick={() => onSelectCategory(p.categoryId)}
              >
                <circle
                  cx={Number(cx.toFixed(1))}
                  cy={Number(cy.toFixed(1))}
                  r={Number(Math.max(10, r + 3).toFixed(1))}
                  fill="transparent"
                />
                <circle
                  cx={Number(cx.toFixed(1))}
                  cy={Number(cy.toFixed(1))}
                  r={Number((isActive ? r + 2 : r).toFixed(1))}
                  fill={pointColor(p)}
                  fillOpacity={0.86}
                  stroke="var(--card)"
                  strokeWidth={1.5}
                />
                {label && (
                  <text
                    x={Number((cx + label.dx).toFixed(1))}
                    y={Number((cy + label.dy).toFixed(1))}
                    textAnchor={label.anchor}
                    fontSize={11}
                    fontWeight={500}
                    fill="var(--foreground)"
                  >
                    {p.name}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {hoveredPoint && (
          <CategoryFloatingTooltip
            x={xAt(hoveredPoint.entryCount)}
            y={yAt(hoveredPoint.plotY)}
            containerWidth={svgW}
            containerHeight={PLOT.height}
            offsetX={Math.round(radiusOf(hoveredPoint.totalYuan)) + 10}
            offsetY={Math.round(radiusOf(hoveredPoint.totalYuan)) + 8}
            estimatedHeight={128}
            title={hoveredPoint.name}
            value={money(hoveredPoint.totalMinor, suite.currency)}
            categoryId={hoveredPoint.categoryId}
            iconKey={hoveredPoint.iconKey}
            testId="scatter-floating-tooltip"
          >
            <ChartTooltipRow label="象限" value={hoveredPoint.quadrantLabel} color={pointColor(hoveredPoint)} swatch="dot" />
            <ChartTooltipRow label="笔数" value={`${hoveredPoint.entryCount} 笔`} />
            <ChartTooltipRow label="单笔均价" value={money(hoveredPoint.avgTicketMinor, suite.currency)} />
            <ChartTooltipRow label="占比" value={percent(hoveredPoint.share, 1)} />
          </CategoryFloatingTooltip>
        )}
      </div>

      {/* 四象限标签速览（点击气泡名也可下钻，兼顾键盘直达） */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2">
        {points.slice(0, 6).map((p) => (
          <button
            key={p.categoryId}
            type="button"
            onClick={() => onSelectCategory(p.categoryId)}
            className={cn(
              "inline-flex min-h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-2xs text-foreground transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9 max-md:px-2.5",
              kbPoint?.categoryId === p.categoryId && "border-primary/50 bg-info-bg text-info-text",
            )}
            aria-label={`${p.name}，${p.quadrantLabel}，点击查看明细`}
          >
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: resolveCategoryTokens(p.categoryId, p.iconKey).color }} aria-hidden="true" />
            <span className="font-medium">{p.name}</span>
            <span className="num text-muted-foreground">
              {p.entryCount}笔·均{moneyCompact(p.avgTicketMinor, suite.currency)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
