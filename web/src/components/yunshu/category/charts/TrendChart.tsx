import { useId, useMemo, useState } from "react";
import { Layers } from "@/lib/ink-icons";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryMonthPoint,
} from "@/lib/derive/category-analytics";
import { currencyScale, currencyUnit, money, moneyCompact } from "@/lib/format";
import { resolveCategoryColorIndex, resolveCategoryTokens } from "@/lib/category-palette";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import { buildSvgPolylinePath } from "@/components/yunshu/charts/NativeSvgCharts";
import {
  ChartAreaGradientDef,
  ChartBarGradientDef,
  ChartEmptyState,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  GAP_PATTERN,
  GapLegendSwatch,
  GapPatternDef,
  InteractiveChartLegend,
  MobileChartReadoutBar,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  useInteractiveSeries,
} from "@/components/yunshu/charts/shared";
import { CategoryFloatingTooltip, toggleChipClass } from "./primitives";
import { TrendMatrixView } from "./TrendMatrixView";

/** 多月分类趋势：堆叠金额 / 100% 占比漂移 / 多类折线对比 / 月度热力表 */
export type TrendViewMode = "stacked" | "share" | "compare" | "matrix";

const OTHER_BUCKET_KEY = "__other_bucket__";
const MAX_COMPARE = 3;

function safeGradId(key: string): string {
  return key.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function CategoryMonthlyTrendChart({
  suite,
  mode,
  onSelectMonth,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  mode: TrendViewMode;
  onSelectMonth?: (month: CategoryMonthPoint) => void;
  onSelectCategory?: (categoryId: string) => void;
}) {
  const scale = currencyScale(suite.currency);
  const unit = currencyUnit(suite.currency);
  const t = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const isMobile = useIsMobile();

  const {
    months,
    topCategoryIds,
    topCategoryNames,
    allActiveCategoryIds,
    allActiveCategoryNames,
    coveredMonthAvgMinor,
    hasOtherBucket,
    hasUncategorized,
    hasGapMonth,
  } = suite.monthlyTrend;

  const comparePoolIds = useMemo(
    () => (allActiveCategoryIds.length > 0 ? allActiveCategoryIds : topCategoryIds),
    [allActiveCategoryIds, topCategoryIds],
  );
  const compareNames = allActiveCategoryIds.length > 0 ? allActiveCategoryNames : topCategoryNames;

  // 折线对比默认选中前 3 大分类，可自由切换任意 1–3 个活跃分类，并提供「排除最大类」快捷切换
  const defaultCompareIds = useMemo(() => comparePoolIds.slice(0, MAX_COMPARE), [comparePoolIds]);
  const [selectedCompareIds, setSelectedCompareIds] = useState<string[] | null>(null);
  const compareIds = useMemo(() => {
    const base = selectedCompareIds ?? defaultCompareIds;
    const valid = base.filter((id) => comparePoolIds.includes(id));
    return valid.length > 0 ? valid : defaultCompareIds;
  }, [selectedCompareIds, defaultCompareIds, comparePoolIds]);

  const toggleCompareCategory = (catId: string) => {
    setSelectedCompareIds((prev) => {
      const cur = (prev ?? defaultCompareIds).filter((id) => comparePoolIds.includes(id));
      if (cur.includes(catId)) return cur.length > 1 ? cur.filter((id) => id !== catId) : cur;
      if (cur.length >= MAX_COMPARE) return [...cur.slice(1), catId];
      return [...cur, catId];
    });
  };

  const topOneId = comparePoolIds[0] ?? null;
  const isExcludingTopOne = Boolean(topOneId && !compareIds.includes(topOneId));
  const toggleExcludeTopOne = () => {
    if (!topOneId || comparePoolIds.length < 2) return;
    setSelectedCompareIds(isExcludingTopOne ? comparePoolIds.slice(0, MAX_COMPARE) : comparePoolIds.slice(1, MAX_COMPARE + 1));
  };

  const seriesKeys = useMemo(() => {
    const list: Array<{ key: string; label: string; color: string; domColor: string }> = [];
    topCategoryIds.forEach((cid) => {
      const idx = resolveCategoryColorIndex(cid);
      list.push({
        key: cid,
        label: topCategoryNames[cid] ?? cid,
        color: t.categories[idx] ?? t.series2Safe,
        domColor: resolveCategoryTokens(cid).color,
      });
    });
    if (hasOtherBucket) {
      list.push({
        key: OTHER_BUCKET_KEY,
        label: "其余分类",
        color: t.neutralSafe,
        domColor: "var(--state-neutral)",
      });
    }
    if (hasUncategorized) {
      list.push({
        key: UNCATEGORIZED_ID,
        label: "未归类",
        color: t.warningSafe,
        domColor: "var(--state-warning)",
      });
    }
    return list;
  }, [topCategoryIds, topCategoryNames, hasOtherBucket, hasUncategorized, t]);

  const allSeriesKeys = useMemo(() => seriesKeys.map((s) => s.key), [seriesKeys]);
  const series = useInteractiveSeries(allSeriesKeys);
  const visibleSeries = useMemo(
    () => seriesKeys.filter((s) => !series.isMuted(s.key)),
    [seriesKeys, series],
  );
  const [hoveredCompareId, setHoveredCompareId] = useState<string | null>(null);
  const [touchedIdx, setTouchedIdx] = useState<number | null>(null);
  const [hoveredMonthIdx, setHoveredMonthIdx] = useState<number | null>(null);
  const [kbFocused, setKbFocused] = useState(false);
  const gradPrefix = useId();

  const coveredMonths = useMemo(() => months.filter((m) => m.covered && (m.totalMinor ?? 0) > 0), [months]);

  const chartData = useMemo(() => {
    const topSet = new Set(topCategoryIds);
    const maxTotalYuan = Math.max(100, ...months.map((m) => (m.totalMinor != null ? m.totalMinor / scale : 0)));
    const yScale = computeNiceScale(0, maxTotalYuan, { tickCount: 5, includeZero: true });
    const gapHeight = mode === "share" ? 95 : yScale.domain[1] * 0.92;

    const rows = months.map((m) => {
      const rec: Record<string, string | number | boolean | null> = {
        month: m.month,
        label: m.label,
        covered: m.covered,
        totalMinor: m.totalMinor,
        entryCount: m.entryCount,
        gap: m.covered ? 0 : gapHeight,
      };
      if (!m.covered) {
        for (const s of seriesKeys) rec[s.key] = null;
        return rec;
      }

      let otherMinor = 0;
      for (const [cid, amt] of Object.entries(m.byCategory)) {
        if (cid === UNCATEGORIZED_ID || topSet.has(cid)) continue;
        otherMinor += amt;
      }

      const denom = m.totalMinor && m.totalMinor > 0 ? m.totalMinor : 0;
      for (const s of seriesKeys) {
        const rawMinor = s.key === OTHER_BUCKET_KEY ? otherMinor : (m.byCategory[s.key] ?? 0);
        rec[s.key] = mode === "share" ? (denom > 0 ? Math.round((rawMinor / denom) * 1000) / 10 : 0) : rawMinor / scale;
      }
      // 折线对比支持全部活跃分类（不限于 Top 5）
      for (const cid of comparePoolIds) {
        if (rec[cid] === undefined) rec[cid] = (m.byCategory[cid] ?? 0) / scale;
      }
      return rec;
    });

    return { rows, yScale };
  }, [months, topCategoryIds, comparePoolIds, seriesKeys, mode, scale]);

  const primaryCompareId = compareIds[0] ?? null;
  const primaryCompareAvgYuan = useMemo(() => {
    if (mode !== "compare" || !primaryCompareId) return null;
    const vals = months.filter((m) => m.covered).map((m) => (m.byCategory[primaryCompareId] ?? 0) / scale);
    if (vals.length === 0) return null;
    return vals.reduce((s, v) => s + v, 0) / vals.length;
  }, [mode, primaryCompareId, months, scale]);

  const compareYScale = useMemo(() => {
    if (mode !== "compare") return chartData.yScale;
    let peak = 100;
    for (const m of months) {
      if (!m.covered) continue;
      for (const cid of compareIds) {
        const v = (m.byCategory[cid] ?? 0) / scale;
        if (v > peak) peak = v;
      }
    }
    return computeNiceScale(0, peak, { tickCount: 5, includeZero: true });
  }, [mode, months, compareIds, chartData.yScale, scale]);

  const drill = useChartDrilldown<CategoryMonthPoint>(months.length, {
    legacySelect: onSelectMonth ? (raw) => onSelectMonth(raw) : undefined,
    buildPayload: (idx) => {
      const m = months[idx];
      if (!m) return null;
      return {
        chartId: "category-monthly-trend",
        title: `${m.month} 分类构成`,
        time: m.month,
        value: m.covered ? money(m.totalMinor, suite.currency) : "—",
        rawValue: m.totalMinor,
        unit,
        source: "Ledger.Entries · 按月已确认",
        status: m.covered ? "observed" : "gap",
        statusLabel: m.covered ? `${m.entryCount} 笔已确认` : "缺口（来源未覆盖）",
        raw: m,
      };
    },
    insideButton,
    ariaLabel: "多月分类趋势图",
  });

  if (coveredMonths.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant={hasGapMonth ? "gap" : "zero"}
          reason={hasGapMonth ? "趋势区间来源未覆盖" : "趋势区间暂无已确认记录"}
          detail={hasGapMonth ? "缺失来源的月份画斜线缺口，不补 0。" : "确认账目后自动生成多月分类趋势。"}
        />
      </div>
    );
  }

  if (mode === "matrix") {
    return (
      <TrendMatrixView
        rootRef={wrapRef}
        suite={suite}
        isMobile={isMobile}
        onSelectMonth={onSelectMonth}
        onSelectCategory={onSelectCategory}
      />
    );
  }

  const plotW = width > 120 ? width : 600;
  const plotH = 250;
  const padL = 56;
  const padR = 16;
  const padT = 12;
  const padB = 26;
  const innerW = Math.max(60, plotW - padL - padR);
  const innerH = Math.max(60, plotH - padT - padB);
  const xInterval = computeTickInterval(months.length, plotW, 44, 68);
  const compareColors = compareIds.map((cid) =>
    cid === UNCATEGORIZED_ID ? t.warningSafe : (t.categories[resolveCategoryColorIndex(cid)] ?? t.accentSafe),
  );
  const coveredAvgMinor = coveredMonthAvgMinor != null && coveredMonthAvgMinor > 0 ? coveredMonthAvgMinor : null;
  const stackedAvgYuan = coveredAvgMinor != null ? coveredAvgMinor / scale : null;
  const activateMonth = (idx: number) => {
    if (isMobile) {
      if (touchedIdx === idx) {
        drill.triggerAt(idx);
      } else {
        setTouchedIdx(idx);
      }
      return;
    }
    drill.triggerAt(idx);
  };

  const activeHoveredCompareId =
    hoveredCompareId && compareIds.includes(hoveredCompareId) ? hoveredCompareId : null;
  const touchedMonth = touchedIdx != null ? months[touchedIdx] ?? null : null;
  const touchedReadout = touchedMonth
    ? mode === "compare" && primaryCompareId
      ? {
          title: `${touchedMonth.month} · ${compareNames[primaryCompareId] ?? ""}`,
          value: touchedMonth.covered
            ? money(touchedMonth.byCategory[primaryCompareId] ?? 0, suite.currency)
            : "缺口",
          subtitle: touchedMonth.covered
            ? `全分类合计 ${money(touchedMonth.totalMinor, suite.currency)} · ${touchedMonth.entryCount} 笔`
            : "来源未覆盖，不补 0",
          categoryId: primaryCompareId,
        }
      : {
          title: touchedMonth.month,
          value: touchedMonth.covered ? money(touchedMonth.totalMinor, suite.currency) : "缺口",
          subtitle: touchedMonth.covered ? `${touchedMonth.entryCount} 笔已确认` : "来源未覆盖，不补 0",
          color: touchedMonth.covered ? "var(--series-accent)" : "var(--state-warning)",
        }
    : null;

  const kbMonth = kbFocused ? months[drill.activeIndex] ?? null : null;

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
      data-testid="category-monthly-trend"
      className="flex flex-col gap-2.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {kbMonth && (
        <div
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs"
        >
          <span className="num font-medium text-foreground">
            {kbMonth.month}：{kbMonth.covered ? money(kbMonth.totalMinor, suite.currency) : "来源未覆盖（缺口）"}
          </span>
          <span className="text-2xs text-muted-foreground">左右键切换月份，回车查构成</span>
        </div>
      )}
      <ChartUnitBar
        unit={mode === "share" ? "占比 %" : unit}
        right={
          <div className="flex flex-wrap items-center gap-3">
            {mode === "stacked" && coveredAvgMinor != null && (
              <span className="num inline-flex items-center gap-1.5 text-[var(--series-reference)]">
                <i className="inline-block w-3 border-t border-dashed border-[var(--series-reference)]" aria-hidden="true" />
                覆盖月均 {moneyCompact(coveredAvgMinor, suite.currency)}
              </span>
            )}
            {mode === "compare" && primaryCompareAvgYuan != null && primaryCompareId && (
              <span className="num inline-flex items-center gap-1.5 text-[var(--series-reference)]">
                <i className="inline-block w-3 border-t border-dashed border-[var(--series-reference)]" aria-hidden="true" />
                {compareNames[primaryCompareId]} 月均 {moneyCompact(Math.round(primaryCompareAvgYuan * scale), suite.currency)}
              </span>
            )}
            {hasGapMonth && (
              <span className="inline-flex items-center gap-1.5">
                <GapLegendSwatch />
                {GAP_PATTERN.label}
              </span>
            )}
            <span>点击任意月份查当月分类构成</span>
          </div>
        }
      />

      {mode === "compare" && comparePoolIds.length > 0 && (
        <TrendCompareChips
          poolIds={comparePoolIds}
          names={compareNames}
          selectedIds={compareIds}
          hoveredId={activeHoveredCompareId}
          onHover={setHoveredCompareId}
          onToggle={toggleCompareCategory}
          topOneId={topOneId}
          excludingTopOne={isExcludingTopOne}
          onToggleExcludeTopOne={toggleExcludeTopOne}
        />
      )}

      {isMobile && (
        <MobileChartReadoutBar
          activeItem={touchedReadout}
          onInspect={() => {
            if (touchedIdx != null) drill.triggerAt(touchedIdx);
          }}
          onDismiss={() => setTouchedIdx(null)}
        />
      )}

      {mode === "compare" ? (
        (() => {
          const yMax = compareYScale.domain[1] || 100;
          const xAt = (idx: number) =>
            chartData.rows.length <= 1
              ? padL + innerW / 2
              : padL + (idx / (chartData.rows.length - 1)) * innerW;
          const yAt = (v: number) => padT + innerH - (v / yMax) * innerH;
          const baseY = padT + innerH;

          const lineSeries = compareIds.map((cid, idx) => {
            const color = compareColors[idx % compareColors.length] ?? t.accentSafe;
            const segs: { x: number; y: number; rowIdx: number }[][] = [];
            let cur: { x: number; y: number; rowIdx: number }[] = [];
            chartData.rows.forEach((row, rIdx) => {
              if (row.covered && row[cid] != null) {
                cur.push({ x: xAt(rIdx), y: yAt(Number(row[cid])), rowIdx: rIdx });
              } else if (cur.length > 0) {
                segs.push(cur);
                cur = [];
              }
            });
            if (cur.length > 0) segs.push(cur);
            return { cid, color, idx, segs };
          });

          const hoveredRow = !isMobile && hoveredMonthIdx != null ? chartData.rows[hoveredMonthIdx] ?? null : null;
          const hoveredCovered = Boolean(hoveredRow?.covered);
          const hoveredPeakYuan =
            hoveredRow && hoveredCovered
              ? activeHoveredCompareId
                ? Number(hoveredRow[activeHoveredCompareId] ?? 0)
                : compareIds.reduce((peak, cid) => Math.max(peak, Number(hoveredRow[cid] ?? 0)), 0)
              : null;
          const tooltipY =
            hoveredPeakYuan != null ? yAt(Math.min(yMax, Math.max(0, hoveredPeakYuan))) : padT + innerH * 0.35;

          return (
            <div className="relative">
              <svg
                role="img"
                aria-label="多分类月度折线对比图"
                viewBox={`0 0 ${plotW} ${plotH}`}
                className="block h-auto w-full overflow-visible"
                onMouseLeave={() => setHoveredMonthIdx(null)}
              >
              <defs>
                <ChartAreaGradientDef
                  id={`${gradPrefix}-compare-area`}
                  color={compareColors[0] ?? t.accentSafe}
                  topOpacity={t.dark ? 0.28 : 0.22}
                  bottomOpacity={0.02}
                />
              </defs>

              {compareYScale.ticks.map((tv, idx) => {
                const y = yAt(tv);
                return (
                  <g key={idx}>
                    <line
                      x1={padL}
                      x2={plotW - padR}
                      y1={Number(y.toFixed(1))}
                      y2={Number(y.toFixed(1))}
                      stroke={t.grid}
                      strokeDasharray="3 3"
                    />
                    <text
                      x={padL - 8}
                      y={Number((y + 3.5).toFixed(1))}
                      textAnchor="end"
                      fill={t.muted}
                      fontSize={11}
                      className="num"
                    >
                      {formatChartMoneyAxis(Math.round(tv * scale), suite.currency)}
                    </text>
                  </g>
                );
              })}

              {primaryCompareAvgYuan != null && primaryCompareAvgYuan > 0 && (
                <line
                  x1={padL}
                  x2={plotW - padR}
                  y1={Number(yAt(primaryCompareAvgYuan).toFixed(1))}
                  y2={Number(yAt(primaryCompareAvgYuan).toFixed(1))}
                  stroke={t.referenceSafe}
                  strokeDasharray="4 4"
                />
              )}

              {lineSeries[0] &&
                lineSeries[0].segs.map((seg, sIdx) => {
                  if (seg.length < 2) return null;
                  const lp = buildSvgPolylinePath(seg, true);
                  const area = `${lp} L ${seg[seg.length - 1]!.x.toFixed(1)} ${baseY.toFixed(1)} L ${seg[0]!.x.toFixed(1)} ${baseY.toFixed(1)} Z`;
                  return (
                    <path
                      key={`area-${sIdx}`}
                      d={area}
                      fill={`url(#${gradPrefix}-compare-area)`}
                      fillOpacity={activeHoveredCompareId && activeHoveredCompareId !== primaryCompareId ? 0.2 : 1}
                    />
                  );
                })}

              {lineSeries.map(({ cid, color, idx, segs }) => {
                const dimmed = activeHoveredCompareId != null && activeHoveredCompareId !== cid;
                return (
                  <g key={cid}>
                    {segs.map((seg, sIdx) => (
                      <path
                        key={sIdx}
                        d={buildSvgPolylinePath(seg, true)}
                        fill="none"
                        stroke={color}
                        strokeWidth={idx === 0 ? 2.25 : 1.85}
                        strokeOpacity={dimmed ? 0.22 : 1}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}
                    {segs.flat().map((pt) => (
                      <circle
                        key={pt.rowIdx}
                        cx={Number(pt.x.toFixed(1))}
                        cy={Number(pt.y.toFixed(1))}
                        r={hoveredMonthIdx === pt.rowIdx ? 5 : idx === 0 ? 3.5 : 2.5}
                        fill={color}
                        fillOpacity={dimmed ? 0.25 : 1}
                        stroke="var(--card)"
                        strokeWidth={1.5}
                      />
                    ))}
                  </g>
                );
              })}

              {hoveredMonthIdx != null && (
                <line
                  x1={Number(xAt(hoveredMonthIdx).toFixed(1))}
                  x2={Number(xAt(hoveredMonthIdx).toFixed(1))}
                  y1={padT}
                  y2={baseY}
                  stroke="var(--border)"
                  strokeDasharray="3 3"
                />
              )}

              {chartData.rows.map((row, rIdx) => {
                const cx = xAt(rIdx);
                const showTick = rIdx % (xInterval + 1) === 0 || rIdx === chartData.rows.length - 1;
                const leftEdge = rIdx === 0 ? padL : (xAt(rIdx - 1) + cx) / 2;
                const rightEdge = rIdx === chartData.rows.length - 1 ? plotW - padR : (cx + xAt(rIdx + 1)) / 2;
                const rx = chartData.rows.length <= 1 ? padL : leftEdge;
                const rw = chartData.rows.length <= 1 ? innerW : Math.max(4, rightEdge - leftEdge);
                return (
                  <g key={String(row.month)}>
                    {showTick && (
                      <text
                        x={Number(cx.toFixed(1))}
                        y={plotH - 6}
                        textAnchor="middle"
                        fill={t.muted}
                        fontSize={11}
                        className="num"
                      >
                        {String(row.label)}
                      </text>
                    )}
                    <rect
                      x={Number(rx.toFixed(1))}
                      y={padT}
                      width={Number(rw.toFixed(1))}
                      height={innerH}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredMonthIdx(rIdx)}
                      onClick={(e) => {
                        if (insideButton) e.stopPropagation();
                        activateMonth(rIdx);
                      }}
                    />
                  </g>
                );
              })}
              </svg>
              {hoveredRow && hoveredMonthIdx != null && (
                <CategoryFloatingTooltip
                  x={xAt(hoveredMonthIdx)}
                  y={tooltipY}
                  containerWidth={plotW}
                  containerHeight={plotH}
                  estimatedHeight={118}
                  title={String(hoveredRow.month)}
                  value={hoveredCovered ? "已确认" : "缺口"}
                  testId="trend-floating-tooltip"
                >
                  {hoveredCovered ? (
                    compareIds.map((cid, i) => (
                      <ChartTooltipRow
                        key={cid}
                        label={compareNames[cid]}
                        value={money(Math.round(Number(hoveredRow[cid] ?? 0) * scale), suite.currency)}
                        color={compareColors[i % compareColors.length]}
                        categoryId={cid}
                        dimmed={activeHoveredCompareId != null && activeHoveredCompareId !== cid}
                      />
                    ))
                  ) : (
                    <p className="text-warning">来源未覆盖，不补 0</p>
                  )}
                </CategoryFloatingTooltip>
              )}
            </div>
          );
        })()
      ) : (
        (() => {
          const yTicks = mode === "share" ? [0, 25, 50, 75, 100] : chartData.yScale.ticks;
          const yMax = mode === "share" ? 100 : (chartData.yScale.domain[1] || 100);
          const yAt = (v: number) => padT + innerH - (v / yMax) * innerH;
          const baseY = padT + innerH;
          const slotW = innerW / Math.max(1, chartData.rows.length);
          const barW = Math.max(8, Math.min(28, slotW * 0.62));
          const xAt = (idx: number) => padL + idx * slotW + slotW / 2;

          const hoveredRow = !isMobile && hoveredMonthIdx != null ? chartData.rows[hoveredMonthIdx] ?? null : null;
          const hoveredCovered = Boolean(hoveredRow?.covered);
          const hoveredStackTotal =
            hoveredRow && hoveredCovered
              ? visibleSeries.reduce((sum, s) => sum + Math.max(0, Number(hoveredRow[s.key] ?? 0)), 0)
              : null;
          const tooltipY = hoveredRow
            ? hoveredCovered
              ? yAt(Math.min(yMax, hoveredStackTotal ?? 0))
              : yAt(Number(hoveredRow.gap ?? 0))
            : padT + innerH * 0.35;

          return (
            <div className="relative">
              <svg
                role="img"
                aria-label={mode === "share" ? "多月分类占比堆叠柱状图" : "多月分类金额堆叠柱状图"}
                viewBox={`0 0 ${plotW} ${plotH}`}
                className="block h-auto w-full overflow-visible"
                onMouseLeave={() => setHoveredMonthIdx(null)}
              >
              <defs>
                <GapPatternDef id={`${gradPrefix}-hatch`} />
                {seriesKeys.map((s) => (
                  <ChartBarGradientDef
                    key={s.key}
                    id={`${gradPrefix}-bar-${safeGradId(s.key)}`}
                    color={s.color}
                    topOpacity={0.96}
                    bottomOpacity={0.68}
                  />
                ))}
              </defs>

              {yTicks.map((tv, idx) => {
                const y = yAt(tv);
                return (
                  <g key={idx}>
                    <line
                      x1={padL}
                      x2={plotW - padR}
                      y1={Number(y.toFixed(1))}
                      y2={Number(y.toFixed(1))}
                      stroke={t.grid}
                      strokeDasharray="3 3"
                    />
                    <text
                      x={padL - 8}
                      y={Number((y + 3.5).toFixed(1))}
                      textAnchor="end"
                      fill={t.muted}
                      fontSize={11}
                      className="num"
                    >
                      {mode === "share" ? `${tv}%` : formatChartMoneyAxis(Math.round(tv * scale), suite.currency)}
                    </text>
                  </g>
                );
              })}

              {mode === "stacked" && stackedAvgYuan != null && (
                <line
                  x1={padL}
                  x2={plotW - padR}
                  y1={Number(yAt(stackedAvgYuan).toFixed(1))}
                  y2={Number(yAt(stackedAvgYuan).toFixed(1))}
                  stroke={t.referenceSafe}
                  strokeDasharray="4 4"
                />
              )}

              {chartData.rows.map((row, rIdx) => {
                const slotX = padL + rIdx * slotW;
                const barX = slotX + (slotW - barW) / 2;
                const showTick = rIdx % (xInterval + 1) === 0 || rIdx === chartData.rows.length - 1;
                const isFocused = hoveredMonthIdx === rIdx;
                const covered = Boolean(row.covered);
                let running = 0;

                return (
                  <g
                    key={String(row.month)}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredMonthIdx(rIdx)}
                    onClick={(e) => {
                      if (insideButton) e.stopPropagation();
                      activateMonth(rIdx);
                    }}
                  >
                    <rect
                      x={Number(slotX.toFixed(1))}
                      y={padT}
                      width={Number(slotW.toFixed(1))}
                      height={innerH}
                      fill={isFocused ? "var(--muted)" : "transparent"}
                      fillOpacity={isFocused ? 0.42 : 0}
                    />

                    {!covered ? (
                      <rect
                        x={Number(barX.toFixed(1))}
                        y={Number(yAt(Number(row.gap ?? 0)).toFixed(1))}
                        width={Number(barW.toFixed(1))}
                        height={Number(Math.max(4, baseY - yAt(Number(row.gap ?? 0))).toFixed(1))}
                        rx={5}
                        fill={`url(#${gradPrefix}-hatch)`}
                        stroke={t.warningSafe}
                        strokeOpacity={0.7}
                        strokeDasharray="3 2"
                      />
                    ) : (
                      visibleSeries.map((s, sIdx) => {
                        const val = Number(row[s.key] ?? 0);
                        if (val <= 0) return null;
                        const yBottom = yAt(running);
                        running += val;
                        const yTop = yAt(running);
                        const segH = Math.max(1.5, yBottom - yTop);
                        const opacity = series.getOpacity(s.key);
                        return (
                          <rect
                            key={s.key}
                            x={Number(barX.toFixed(1))}
                            y={Number(yTop.toFixed(1))}
                            width={Number(barW.toFixed(1))}
                            height={Number(segH.toFixed(1))}
                            rx={sIdx === visibleSeries.length - 1 ? 4 : 0}
                            fill={`url(#${gradPrefix}-bar-${safeGradId(s.key)})`}
                            fillOpacity={opacity}
                            stroke="var(--card)"
                            strokeOpacity={opacity}
                            strokeWidth={1}
                            onMouseEnter={() => series.setHoveredKey(s.key)}
                            onMouseLeave={() => series.setHoveredKey(null)}
                          />
                        );
                      })
                    )}

                    {showTick && (
                      <text
                        x={Number((slotX + slotW / 2).toFixed(1))}
                        y={plotH - 6}
                        textAnchor="middle"
                        fill={t.muted}
                        fontSize={11}
                        className="num"
                      >
                        {String(row.label)}
                      </text>
                    )}
                  </g>
                );
              })}
              </svg>
              {hoveredRow && hoveredMonthIdx != null && (
                <CategoryFloatingTooltip
                  x={xAt(hoveredMonthIdx)}
                  y={tooltipY}
                  containerWidth={plotW}
                  containerHeight={plotH}
                  offsetX={Math.round(barW / 2) + 10}
                  offsetY={10}
                  estimatedHeight={156}
                  title={String(hoveredRow.month)}
                  value={hoveredCovered ? money(hoveredRow.totalMinor as number | null, suite.currency) : "缺口（非 0）"}
                  testId="trend-floating-tooltip"
                >
                  {hoveredCovered ? (
                    visibleSeries.map((s) => {
                      const val = Number(hoveredRow[s.key] ?? 0);
                      if (val <= 0) return null;
                      return (
                        <ChartTooltipRow
                          key={s.key}
                          label={s.label}
                          value={mode === "share" ? `${val.toFixed(1)}%` : money(Math.round(val * scale), suite.currency)}
                          color={s.color}
                          categoryId={s.key === OTHER_BUCKET_KEY ? null : s.key}
                          icon={s.key === OTHER_BUCKET_KEY ? Layers : undefined}
                          dimmed={series.hoveredKey != null && series.hoveredKey !== s.key}
                        />
                      );
                    })
                  ) : (
                    <p className="text-warning">该月无账单来源覆盖，不补 0</p>
                  )}
                </CategoryFloatingTooltip>
              )}
            </div>
          );
        })()
      )}

      {/* 交互图例（折线模式已由上方对比芯片承担图例，此处仅在堆叠/占比模式展示） */}
      {mode !== "compare" && (
        <InteractiveChartLegend
          items={seriesKeys.map((s) => ({
            key: s.key,
            label: s.label,
            color: s.domColor,
            categoryId: s.key === OTHER_BUCKET_KEY ? null : s.key,
            icon: s.key === OTHER_BUCKET_KEY ? Layers : undefined,
          }))}
          muted={series.muted}
          hoveredKey={series.hoveredKey}
          onHover={series.setHoveredKey}
          onToggleMute={series.toggleMute}
          onIsolate={series.isolate}
          onReset={series.reset}
        />
      )}
      {drill.sheetElement}
    </div>
  );
}

/** 折线对比的分类芯片（兼作图例）与「排除最大类」快捷开关。 */
function TrendCompareChips({
  poolIds,
  names,
  selectedIds,
  hoveredId,
  onHover,
  onToggle,
  topOneId,
  excludingTopOne,
  onToggleExcludeTopOne,
}: {
  poolIds: string[];
  names: Record<string, string>;
  selectedIds: string[];
  hoveredId?: string | null;
  onHover?: (categoryId: string | null) => void;
  onToggle: (categoryId: string) => void;
  topOneId: string | null;
  excludingTopOne: boolean;
  onToggleExcludeTopOne: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="选择折线对比分类（最多 3 项）">
        <span className="text-2xs text-muted-foreground">对比分类（1–3 项）：</span>
        {poolIds.slice(0, 8).map((cid) => {
          const activeIdx = selectedIds.indexOf(cid);
          const active = activeIdx >= 0;
          const dimmed = active && hoveredId != null && hoveredId !== cid;
          return (
            <button
              key={cid}
              type="button"
              aria-pressed={active}
              data-testid={`trend-compare-chip-${cid}`}
              onMouseEnter={() => active && onHover?.(cid)}
              onMouseLeave={() => onHover?.(null)}
              onFocus={() => active && onHover?.(cid)}
              onBlur={() => onHover?.(null)}
              onClick={() => onToggle(cid)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-md border pr-2.5 pl-1.5 text-xs transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9 max-md:pr-2.5 max-md:pl-1.5",
                toggleChipClass(active),
                dimmed && "opacity-50",
              )}
            >
              <CategoryIconBadge categoryId={cid} size="xs" className={cn(!active && "opacity-55")} />
              <span>{names[cid]}</span>
            </button>
          );
        })}
      </div>
      {topOneId && poolIds.length >= 2 && (
        <button
          type="button"
          aria-pressed={excludingTopOne}
          data-testid="trend-compare-exclude-top"
          onClick={onToggleExcludeTopOne}
          className={cn(
            "h-8 shrink-0 rounded-md border px-2.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9",
            toggleChipClass(excludingTopOne),
          )}
        >
          {excludingTopOne ? `恢复含「${names[topOneId]}」` : `排除最大类「${names[topOneId]}」`}
        </button>
      )}
    </div>
  );
}
