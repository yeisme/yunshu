import { useMemo, useState } from "react";
import { Layers } from "lucide-react";
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryMonthPoint,
} from "@/lib/derive/category-analytics";
import { money, moneyCompact } from "@/lib/format";
import { resolveCategoryColorIndex, resolveCategoryTokens } from "@/lib/category-palette";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import {
  ChartAreaGradientDef,
  ChartBarGradientDef,
  ChartEmptyState,
  ChartTooltipCard,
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
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  useInteractiveSeries,
} from "@/components/yunshu/charts/shared";
import { toggleChipClass } from "./primitives";
import { TrendMatrixView } from "./TrendMatrixView";

/** 多月分类趋势：堆叠金额 / 100% 占比漂移 / 多类折线对比 / 月度热力矩阵 */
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
  const [kbFocused, setKbFocused] = useState(false);

  const coveredMonths = useMemo(() => months.filter((m) => m.covered && (m.totalMinor ?? 0) > 0), [months]);

  const chartData = useMemo(() => {
    const topSet = new Set(topCategoryIds);
    const maxTotalYuan = Math.max(100, ...months.map((m) => (m.totalMinor != null ? m.totalMinor / 100 : 0)));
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
        rec[s.key] = mode === "share" ? (denom > 0 ? Math.round((rawMinor / denom) * 1000) / 10 : 0) : rawMinor / 100;
      }
      // 折线对比支持全部活跃分类（不限于 Top 5）
      for (const cid of comparePoolIds) {
        if (rec[cid] === undefined) rec[cid] = (m.byCategory[cid] ?? 0) / 100;
      }
      return rec;
    });

    return { rows, yScale };
  }, [months, topCategoryIds, comparePoolIds, seriesKeys, mode]);

  const chartConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    for (const s of seriesKeys) cfg[s.key] = { label: s.label, color: s.color };
    return cfg;
  }, [seriesKeys]);

  const primaryCompareId = compareIds[0] ?? null;
  const primaryCompareAvgYuan = useMemo(() => {
    if (mode !== "compare" || !primaryCompareId) return null;
    const vals = months.filter((m) => m.covered).map((m) => (m.byCategory[primaryCompareId] ?? 0) / 100);
    if (vals.length === 0) return null;
    return vals.reduce((s, v) => s + v, 0) / vals.length;
  }, [mode, primaryCompareId, months]);

  const compareYScale = useMemo(() => {
    if (mode !== "compare") return chartData.yScale;
    let peak = 100;
    for (const m of months) {
      if (!m.covered) continue;
      for (const cid of compareIds) {
        const v = (m.byCategory[cid] ?? 0) / 100;
        if (v > peak) peak = v;
      }
    }
    return computeNiceScale(0, peak, { tickCount: 5, includeZero: true });
  }, [mode, months, compareIds, chartData.yScale]);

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
        unit: "元",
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

  const xInterval = computeTickInterval(months.length, width, 44, 68);
  const compareColors = compareIds.map((cid) =>
    cid === UNCATEGORIZED_ID ? t.warningSafe : (t.categories[resolveCategoryColorIndex(cid)] ?? t.accentSafe),
  );
  const coveredAvgMinor = coveredMonthAvgMinor != null && coveredMonthAvgMinor > 0 ? coveredMonthAvgMinor : null;
  const stackedAvgYuan = coveredAvgMinor != null ? coveredAvgMinor / 100 : null;
  const handleChartClick = (
    state: unknown,
    event?: { clientX?: number; currentTarget?: EventTarget | null; stopPropagation?: () => void },
  ) => {
    if (insideButton) event?.stopPropagation?.();
    const idx = resolveRechartsClickIndex(state, chartData.rows, "label", event, { leftAxisPx: 60, rightPadPx: 16 });
    if (idx == null) return;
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
          <span className="text-[11px] text-muted-foreground">左右键切换月份，回车查构成</span>
        </div>
      )}
      <ChartUnitBar
        unit={mode === "share" ? "占比 %" : "元"}
        right={
          <div className="flex flex-wrap items-center gap-3">
            {mode === "stacked" && coveredAvgMinor != null && (
              <span className="num inline-flex items-center gap-1.5 text-[var(--series-reference)]">
                <i className="inline-block w-3 border-t border-dashed border-[var(--series-reference)]" aria-hidden="true" />
                覆盖月均 {moneyCompact(coveredAvgMinor)}
              </span>
            )}
            {mode === "compare" && primaryCompareAvgYuan != null && primaryCompareId && (
              <span className="num inline-flex items-center gap-1.5 text-[var(--series-reference)]">
                <i className="inline-block w-3 border-t border-dashed border-[var(--series-reference)]" aria-hidden="true" />
                {compareNames[primaryCompareId]} 月均 {moneyCompact(Math.round(primaryCompareAvgYuan * 100))}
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

      <ChartContainer config={chartConfig} className="aspect-auto h-[250px] w-full">
        {mode === "compare" ? (
          <ComposedChart
            data={chartData.rows}
            accessibilityLayer={false}
            margin={{ top: 10, right: 16, left: 4, bottom: 2 }}
            onClick={handleChartClick}
          >
            <defs>
              <ChartAreaGradientDef
                id="trend-compare-primary-area"
                color={compareColors[0] ?? t.accentSafe}
                topOpacity={t.dark ? 0.28 : 0.22}
                bottomOpacity={0.02}
              />
            </defs>
            <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} interval={xInterval} tickMargin={8} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              domain={compareYScale.domain}
              ticks={compareYScale.ticks}
              tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
            />
            <ChartTooltip
              cursor={{ stroke: "var(--border)", strokeWidth: 1, strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active && payload?.[0] ? (payload[0].payload as Record<string, unknown>) : null;
                if (!row) return null;
                const covered = Boolean(row.covered);
                return (
                  <ChartTooltipCard title={String(row.month)} value={covered ? "已确认" : "缺口"}>
                    {covered ? (
                      compareIds.map((cid, i) => (
                        <ChartTooltipRow
                          key={cid}
                          label={compareNames[cid]}
                          value={money(Math.round(Number(row[cid] ?? 0) * 100), suite.currency)}
                          color={compareColors[i % compareColors.length]}
                          categoryId={cid}
                          dimmed={activeHoveredCompareId != null && activeHoveredCompareId !== cid}
                        />
                      ))
                    ) : (
                      <p className="text-warning">来源未覆盖，不补 0</p>
                    )}
                  </ChartTooltipCard>
                );
              }}
            />
            {primaryCompareAvgYuan != null && primaryCompareAvgYuan > 0 && (
              <ReferenceLine y={primaryCompareAvgYuan} stroke={t.referenceSafe} strokeDasharray="4 4" />
            )}
            {primaryCompareId && (
              <Area
                type="monotone"
                dataKey={primaryCompareId}
                stroke="none"
                fill="url(#trend-compare-primary-area)"
                fillOpacity={activeHoveredCompareId && activeHoveredCompareId !== primaryCompareId ? 0.2 : 1}
                connectNulls={false}
                isAnimationActive={false}
              />
            )}
            {compareIds.map((cid, idx) => {
              const color = compareColors[idx % compareColors.length];
              const dimmed = activeHoveredCompareId != null && activeHoveredCompareId !== cid;
              return (
                <Line
                  key={cid}
                  type="monotone"
                  dataKey={cid}
                  stroke={color}
                  strokeWidth={idx === 0 ? 2.25 : 1.85}
                  strokeOpacity={dimmed ? 0.22 : 1}
                  connectNulls={false}
                  isAnimationActive={false}
                  dot={{
                    r: idx === 0 ? 3.5 : 2.5,
                    fill: color,
                    fillOpacity: dimmed ? 0.25 : 1,
                    stroke: "var(--card)",
                    strokeWidth: 1.5,
                    strokeOpacity: dimmed ? 0.25 : 1,
                  }}
                  activeDot={{ r: 5.5, fill: color, stroke: "var(--card)", strokeWidth: 2 }}
                />
              );
            })}
          </ComposedChart>
        ) : (
          <BarChart
            data={chartData.rows}
            accessibilityLayer={false}
            margin={{ top: 10, right: 16, left: 4, bottom: 2 }}
            barCategoryGap="24%"
            onClick={handleChartClick}
          >
            <defs>
              <GapPatternDef id="hatch-cat-trend" />
              {seriesKeys.map((s) => (
                <ChartBarGradientDef
                  key={s.key}
                  id={`trend-bar-${safeGradId(s.key)}`}
                  color={s.color}
                  topOpacity={0.96}
                  bottomOpacity={0.68}
                />
              ))}
            </defs>
            <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
            {mode === "stacked" && stackedAvgYuan != null && (
              <ReferenceLine y={stackedAvgYuan} stroke={t.referenceSafe} strokeDasharray="4 4" />
            )}
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              interval={xInterval}
              tickMargin={8}
              tick={{ fontSize: 11, fill: t.muted }}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              domain={mode === "share" ? [0, 100] : chartData.yScale.domain}
              ticks={mode === "share" ? [0, 25, 50, 75, 100] : chartData.yScale.ticks}
              tickFormatter={(v: number) => (mode === "share" ? `${v}%` : formatChartMoneyAxis(v * 100))}
            />
            <ChartTooltip
              cursor={{ fill: "var(--muted)", fillOpacity: 0.42 }}
              content={({ active, payload }) => {
                const row = active && payload?.[0] ? (payload[0].payload as Record<string, unknown>) : null;
                if (!row) return null;
                const covered = Boolean(row.covered);
                return (
                  <ChartTooltipCard
                    title={String(row.month)}
                    value={covered ? money(row.totalMinor as number | null, suite.currency) : "缺口（非 0）"}
                  >
                    {covered ? (
                      visibleSeries.map((s) => {
                        const val = Number(row[s.key] ?? 0);
                        if (val <= 0) return null;
                        return (
                          <ChartTooltipRow
                            key={s.key}
                            label={s.label}
                            value={mode === "share" ? `${val.toFixed(1)}%` : money(Math.round(val * 100), suite.currency)}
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
                  </ChartTooltipCard>
                );
              }}
            />
            <Bar
              dataKey="gap"
              stackId="cat"
              fill="url(#hatch-cat-trend)"
              maxBarSize={28}
              isAnimationActive={false}
              shape={(props: unknown) => {
                const p = props as { x: number; y: number; width: number; height: number; payload: { covered?: boolean } };
                if (p.payload.covered || p.height <= 0) return <g />;
                return (
                  <rect
                    x={p.x}
                    y={p.y}
                    width={Math.max(4, p.width)}
                    height={p.height}
                    rx={5}
                    fill="url(#hatch-cat-trend)"
                    stroke={t.warningSafe}
                    strokeOpacity={0.7}
                    strokeDasharray="3 2"
                  />
                );
              }}
            />
            {visibleSeries.map((s, idx) => {
              const opacity = series.getOpacity(s.key);
              return (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  stackId="cat"
                  fill={`url(#trend-bar-${safeGradId(s.key)})`}
                  fillOpacity={opacity}
                  stroke="var(--card)"
                  strokeOpacity={opacity}
                  strokeWidth={1}
                  maxBarSize={28}
                  radius={idx === visibleSeries.length - 1 ? [5, 5, 0, 0] : [0, 0, 0, 0]}
                  isAnimationActive={false}
                  cursor="pointer"
                  onMouseEnter={() => series.setHoveredKey(s.key)}
                  onMouseLeave={() => series.setHoveredKey(null)}
                />
              );
            })}
          </BarChart>
        )}
      </ChartContainer>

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
        <span className="text-[11px] text-muted-foreground">对比分类（1–3 项）：</span>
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
