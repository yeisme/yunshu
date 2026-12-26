import { PaperBar } from "./PaperPlot";
import { RowPrint } from "@/components/yunshu/RowPrint";
import { useId, useState } from "react";
import { CheckCircle2, Clock } from "@/lib/ink-icons";
import type { LedgerDay, MerchantCompare } from "@/lib/derive/ledger";
import { money, moneyCompact, mmdd } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import {
  ChartEmptyState,
  ChartFloatingTooltip,
  ChartFocusBar,
  ChartHoverTooltip,
  ChartSparseSummary,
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
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerSize,
  useContainerWidth,
  useInsideButton,
  useInteractiveSeries,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const DAY_STATE_LABEL: Record<LedgerDay["state"], string> = {
  observed: "有已确认支出",
  no_record: "无记录（来源已覆盖）",
  gap: "缺口（来源未覆盖）",
};

const LEDGER_SERIES_KEYS = ["confirmed", "pending"] as const;

export type LedgerDailyScaleMode = "break" | "linear";

export interface DailyBreakAxisAnalysis {
  hasOutliers: boolean;
  p90Yuan: number;
  maxYuan: number;
  peakIndex: number;
  peakTotalMinor: number;
  /** 启用断轴缩放时的纵轴上限（元） */
  breakCapYuan: number;
  outlierIndices: number[];
}

/**
 * 在等高网格（fill=true）下根据实测容器高度计算 SVG 实际绘图高度：
 * 填满卡片剩余空间（下限 max(height, 240)，上限 440），避免顶部或底部出现空白带。
 */
export function resolveEffectivePlotHeight(
  baseHeight: number,
  measuredHeight: number,
  fill: boolean,
  opts: { minFillHeight?: number; maxFillHeight?: number } = {},
): number {
  const safeBase = Number.isFinite(baseHeight) && baseHeight > 0 ? Math.round(baseHeight) : 220;
  if (!fill) return safeBase;
  const minH = Math.max(safeBase, opts.minFillHeight ?? 240);
  const maxH = Math.max(minH, opts.maxFillHeight ?? 440);
  const raw = Number.isFinite(measuredHeight) && measuredHeight > 0 ? Math.round(measuredHeight) : minH;
  return Math.max(minH, Math.min(maxH, raw));
}

/**
 * 判断每日柱图横轴索引是否显示日期刻度标签：
 * - 末尾日期（total - 1）始终保留；
 * - xInterval <= 0（全量放得下）时所有日期均可无碰撞显示；
 * - 抽稀模式下按步长 step = xInterval + 1 取整刻度，并跳过距离末尾 <= max(2, floor(step * 0.65)) 的常规刻度，
 *   防止 90 天视图下倒数第二个日期（如 11-29）与末尾日期（11-30）发生重叠。
 */
export function shouldShowLedgerDailyTick(idx: number, total: number, xInterval: number): boolean {
  if (total <= 0 || idx < 0 || idx >= total) return false;
  const lastIdx = total - 1;
  if (idx === lastIdx) return true;
  if (xInterval <= 0) return true;
  const step = xInterval + 1;
  if (idx % step !== 0) return false;
  const minFinalGap = Math.max(2, Math.floor(step * 0.65));
  return lastIdx - idx > minFinalGap;
}

/**
 * 检测逐日柱图的极端离群峰值（如房租/大额单日支出把其余 87 天压成 2px 小点）：
 * 当有 >= 4 个正支出日且峰值 >= ratioThreshold * p90（默认 3.5）时启用断轴缩放。
 */
export function analyzeLedgerDailyBreakAxis(
  days: readonly LedgerDay[],
  opts: {
    averageMinor?: number | null;
    showConfirmed?: boolean;
    showPending?: boolean;
    ratioThreshold?: number;
  } = {},
): DailyBreakAxisAnalysis {
  const showConfirmed = opts.showConfirmed ?? true;
  const showPending = opts.showPending ?? true;
  const ratioThreshold = opts.ratioThreshold ?? 3.5;

  let peakIndex = -1;
  let peakTotalMinor = 0;
  const totalsYuan: number[] = [];
  const positiveYuan: number[] = [];

  for (let i = 0; i < days.length; i += 1) {
    const d = days[i]!;
    const confMinor = showConfirmed && d.state !== "gap" ? Math.max(0, d.confirmed_minor) : 0;
    const pendMinor = showPending ? Math.max(0, d.pending_minor) : 0;
    const totalMinor = confMinor + pendMinor;
    const totalYuan = totalMinor / 100;
    totalsYuan.push(totalYuan);
    if (totalMinor > peakTotalMinor) {
      peakTotalMinor = totalMinor;
      peakIndex = i;
    }
    if (totalYuan > 0) {
      positiveYuan.push(totalYuan);
    }
  }

  const maxYuan = peakTotalMinor / 100;
  if (positiveYuan.length < 4 || maxYuan <= 0) {
    return {
      hasOutliers: false,
      p90Yuan: 0,
      maxYuan,
      peakIndex,
      peakTotalMinor,
      breakCapYuan: maxYuan,
      outlierIndices: [],
    };
  }

  const sorted = [...positiveYuan].sort((a, b) => a - b);
  const p90Yuan = sorted[Math.floor((sorted.length - 1) * 0.9)] ?? 0;

  if (p90Yuan <= 0 || maxYuan < p90Yuan * ratioThreshold) {
    return {
      hasOutliers: false,
      p90Yuan,
      maxYuan,
      peakIndex,
      peakTotalMinor,
      breakCapYuan: maxYuan,
      outlierIndices: [],
    };
  }

  const avgYuan = opts.averageMinor != null && opts.averageMinor > 0 ? opts.averageMinor / 100 : 0;
  const rawCap = Math.max(p90Yuan * 2.2, Math.min(avgYuan * 1.15, maxYuan * 0.6));
  const cappedScale = computeNiceScale(0, rawCap, { tickCount: 5, includeZero: true });
  const breakCapYuan = cappedScale.domain[1];

  const outlierIndices: number[] = [];
  for (let i = 0; i < totalsYuan.length; i += 1) {
    if ((totalsYuan[i] ?? 0) > breakCapYuan) {
      outlierIndices.push(i);
    }
  }

  const hasOutliers = outlierIndices.length > 0 && breakCapYuan < maxYuan * 0.85;
  return {
    hasOutliers,
    p90Yuan,
    maxYuan,
    peakIndex,
    peakTotalMinor,
    breakCapYuan: hasOutliers ? breakCapYuan : maxYuan,
    outlierIndices: hasOutliers ? outlierIndices : [],
  };
}

/** 每日流水柱状图：已确认实心、待确认琥珀描边叠在上面（不计入）；缺口日画斜线底；极端峰值支持断轴缩放/原比例切换；虚线是覆盖日的日均。 */
export function LedgerDailyChart({
  ready = true,
  days,
  average,
  height = 220,
  fill = false,
  unit = "元",
  selectedDate,
  onDayClick,
  onPointSelect,
  initialScaleMode = "break",
  initialHoveredIndex = null,
}: {
  ready?: boolean;
  days: LedgerDay[];
  average: number | null;
  height?: number;
  /** 在等高网格里撑满卡片剩余高度：height 退为最小高度，图表随卡片等比伸展，不留大段空白 */
  fill?: boolean;
  unit?: string;
  selectedDate?: string | null;
  onDayClick?: (day: LedgerDay) => void;
  onPointSelect?: ChartPointSelectHandler<LedgerDay>;
  /** 仅用于测试或预设初始纵轴缩放模式，默认 "break"（存在极端峰值时自动断轴） */
  initialScaleMode?: LedgerDailyScaleMode;
  /** 仅用于测试或预设初始悬停柱索引，默认 null */
  initialHoveredIndex?: number | null;
}) {
  const t = useAccessibleChartTheme();
  const isMobile = useIsMobile();
  const [wrapRef, wrapWidth] = useContainerWidth<HTMLDivElement>();
  const [plotRef, plotSize] = useContainerSize<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const series = useInteractiveSeries(LEDGER_SERIES_KEYS);
  const [scaleMode, setScaleMode] = useState<LedgerDailyScaleMode>(initialScaleMode);
  const [touchedIdx, setTouchedIdx] = useState<number | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(initialHoveredIndex);
  const hatchId = useId();
  const showConfirmed = !series.isMuted("confirmed");
  const showPending = !series.isMuted("pending");
  const windowLabel = days.length > 0 ? `近 ${days.length} 天` : "近 30 天";

  const activeDays = days.filter((d) => d.state === "observed" || d.pending_minor > 0);
  const allGap = days.length === 0 || days.every((d) => d.state === "gap");

  const breakAxis = analyzeLedgerDailyBreakAxis(days, {
    averageMinor: average,
    showConfirmed,
    showPending,
  });
  const isBreakAxisActive = breakAxis.hasOutliers && scaleMode === "break";
  const outlierSet = new Set(breakAxis.outlierIndices);

  const linearMaxYuan = Math.max(
    ...days.map((d) => (Math.max(0, d.confirmed_minor) + d.pending_minor) / 100),
    average ? average / 100 : 0,
    100,
  );
  const minYuan = Math.min(0, ...days.map((d) => d.confirmed_minor / 100));
  const scale = computeNiceScale(
    minYuan,
    isBreakAxisActive ? breakAxis.breakCapYuan : linearMaxYuan,
    { tickCount: 5, includeZero: true },
  );
  const scaleMax = scale.domain[1];
  const data = days.map((d) => ({
    ...d,
    label: mmdd(d.date),
    confirmed: d.confirmed_minor / 100,
    pending: d.pending_minor / 100,
    gap: d.state === "gap" ? scaleMax * 0.92 : 0,
  }));

  const buildPayload = (d: LedgerDay): ChartDrilldownPayload<LedgerDay> => ({
    chartId: "ledger-daily",
    title: `每日流水 · ${d.date}`,
    time: d.date,
    value: d.state === "gap" ? "—" : money(d.confirmed_minor),
    rawValue: d.state === "gap" ? null : d.confirmed_minor,
    unit,
    source: "Ledger.DailyExpense + Ledger.Entries",
    status: d.state,
    statusLabel: DAY_STATE_LABEL[d.state],
    note: d.state === "gap" ? "来源未覆盖该日，不计入日均且不补 0" : `${d.count} 笔已确认${d.pending_minor > 0 ? ` · 待确认 ${money(d.pending_minor)}（不计入）` : ""}`,
    breakdown: [
      ...(d.state !== "gap" ? [{ label: "已确认支出", value: money(d.confirmed_minor) }] : []),
      ...(d.pending_minor > 0 ? [{ label: "待确认（不计入）", value: money(d.pending_minor), tone: "warning" as const }] : []),
    ],
    formula: "agg-v1",
    raw: d,
  });

  const drill = useChartDrilldown<LedgerDay>(data.length, {
    onPointSelect,
    legacySelect: onDayClick ? (raw) => onDayClick(raw) : undefined,
    buildPayload: (idx) => {
      const d = days[idx];
      return d ? buildPayload(d) : null;
    },
    insideButton,
    ariaLabel: `${windowLabel}每日支出`,
  });

  if (activeDays.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant={allGap ? "gap" : "zero"}
          reason={allGap ? `${windowLabel}来源均未覆盖` : `${windowLabel}暂无支出记录`}
          detail={allGap ? "请在设置页检查数据来源覆盖范围，缺口日不补 0。" : "来源已覆盖，这段时间没有已确认或待确认支出。"}
        />
      </div>
    );
  }

  if (activeDays.length < 3) {
    const summaryItems = activeDays.map((d) => ({
      key: d.date,
      label: mmdd(d.date),
      valueText: d.confirmed_minor > 0 ? money(d.confirmed_minor) : `待确认 ${money(d.pending_minor)}`,
      note: `${d.count} 笔已确认${d.pending_minor > 0 ? ` · 待确认 ${money(d.pending_minor)}` : ""}`,
      payload: buildPayload(d),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel={`${windowLabel}每日支出稀疏摘要`}
          insideButton={insideButton}
          summaryText={`${windowLabel}仅 ${activeDays.length} 天有支出记录，少于 3 个点暂不绘制柱状图（不补 0）。`}
          onSelect={(_, pl) => {
            const idx = days.findIndex((x) => x.date === pl.raw.date);
            drill.triggerAt(idx >= 0 ? idx : 0, pl);
          }}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const measuredWidth = plotSize.width > 120 ? plotSize.width : wrapWidth;
  const plotWidth = measuredWidth > 120 ? measuredWidth : 600;
  const minPlotHeight = fill ? Math.max(240, height) : height;
  const effectiveHeight = resolveEffectivePlotHeight(height, plotSize.height, fill);
  const xInterval = computeTickInterval(data.length, plotWidth, 46, 68);
  const touchedDay = isMobile && touchedIdx != null ? days[touchedIdx] ?? null : null;
  const hoveredDay = !isMobile && hoveredIdx != null ? days[hoveredIdx] ?? null : null;
  const hoveredDatum = !isMobile && hoveredIdx != null ? data[hoveredIdx] ?? null : null;
  const hoveredTruncated = hoveredIdx != null && isBreakAxisActive && outlierSet.has(hoveredIdx);
  const padL = 58;
  const padR = 16;
  const padT = isBreakAxisActive ? 26 : 10;
  const padB = 26;
  const innerW = Math.max(60, plotWidth - padL - padR);
  const innerH = Math.max(60, effectiveHeight - padT - padB);
  const [domMin, domMax] = scale.domain;
  const domSpan = domMax - domMin || 1;
  const yAt = (yuan: number) => padT + ((domMax - yuan) / domSpan) * innerH;
  const zeroY = yAt(0);
  const slotW = innerW / Math.max(1, data.length);
  const barW = Math.max(4, Math.min(18, slotW * 0.7));
  const barRx = Number(Math.min(4, Math.max(1.5, barW * 0.35)).toFixed(1));

  const getPlottedConfirmed = (d: (typeof data)[number]) =>
    isBreakAxisActive
      ? showPending && d.pending > 0
        ? Math.min(domMax * 0.94, d.confirmed)
        : Math.min(domMax, d.confirmed)
      : d.confirmed;
  const getPlottedPendingTop = (d: (typeof data)[number]) => {
    const base = Math.max(0, showConfirmed ? getPlottedConfirmed(d) : 0);
    const rawTop = base + d.pending;
    return isBreakAxisActive ? Math.min(domMax, rawTop) : rawTop;
  };

  const hoveredAnchorX = hoveredIdx != null ? padL + hoveredIdx * slotW + slotW / 2 : 0;
  const hoveredAnchorY = hoveredDatum
    ? hoveredDatum.state === "gap"
      ? yAt(hoveredDatum.gap)
      : Math.min(
          zeroY,
          showConfirmed ? yAt(getPlottedConfirmed(hoveredDatum)) : zeroY,
          showPending && hoveredDatum.pending > 0 ? yAt(getPlottedPendingTop(hoveredDatum)) : zeroY,
        )
    : zeroY;

  const activateDay = (idx: number) => {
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

  const averageYuan = average != null && average > 0 ? average / 100 : null;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      className={cn(
        "ys-chart-sketch-frame flex flex-col gap-1.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        fill && "flex-1",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <InteractiveChartLegend
          items={[
            { key: "confirmed", label: "已确认", color: "var(--series-1)", icon: CheckCircle2 },
            { key: "pending", label: "待确认（不计入）", color: "var(--state-warning)", icon: Clock },
          ]}
          muted={series.muted}
          hoveredKey={series.hoveredKey}
          onHover={series.setHoveredKey}
          onToggleMute={series.toggleMute}
          onIsolate={series.isolate}
          onReset={series.reset}
        />
        {breakAxis.hasOutliers && !insideButton && (
          <div
            className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-muted p-0.5"
            role="group"
            aria-label="纵轴比例模式"
            data-testid="ledger-daily-scale-toggle"
          >
            {(
              [
                { id: "break", label: "断轴缩放" },
                { id: "linear", label: "原比例" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={scaleMode === opt.id}
                onClick={() => setScaleMode(opt.id)}
                className={cn(
                  "min-h-6 rounded-sm px-2 text-2xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-8",
                  scaleMode === opt.id
                    ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <ChartUnitBar
        unit={unit}
        right={
          average != null && average > 0 ? (
            <span className="num inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[var(--series-reference)]">
              <i
                className="inline-block w-3.5 shrink-0 border-t border-dashed border-[var(--series-reference)]"
                aria-hidden="true"
              />
              覆盖日均 {moneyCompact(average)}
            </span>
          ) : undefined
        }
      />
      {isMobile && (
        <MobileChartReadoutBar
          activeItem={
            touchedDay
              ? {
                  title: mmdd(touchedDay.date),
                  value: touchedDay.state === "gap" ? "缺口" : money(touchedDay.confirmed_minor),
                  subtitle:
                    touchedDay.state === "gap"
                      ? "来源未覆盖，不补 0"
                      : `${touchedDay.count} 笔已确认${touchedDay.pending_minor > 0 ? ` · 待确认 ${money(touchedDay.pending_minor)}` : ""}`,
                  icon: CheckCircle2,
                  color: touchedDay.state === "gap" ? "var(--state-warning)" : "var(--series-1)",
                }
              : null
          }
          onInspect={() => touchedIdx != null && drill.triggerAt(touchedIdx)}
          onDismiss={() => setTouchedIdx(null)}
        />
      )}
      <div
        ref={plotRef}
        data-testid="ledger-daily-plot-host"
        data-scale-mode={isBreakAxisActive ? "break" : "linear"}
        className={cn("relative w-full", fill && "min-h-[240px] flex-1")}
        style={fill ? { minHeight: minPlotHeight } : { height }}
      >
        {ready ? (
          <>
            {hoveredDay && (
              <ChartFloatingTooltip
                x={hoveredAnchorX}
                y={hoveredAnchorY}
                containerWidth={plotWidth}
                containerHeight={effectiveHeight}
                placement="top"
                estimatedWidth={210}
                estimatedHeight={106}
                data-testid="ledger-daily-floating-tooltip"
              >
                <ChartTooltipCard
                  title={mmdd(hoveredDay.date)}
                  value={
                    hoveredDay.state === "gap"
                      ? "缺口"
                      : hoveredDay.state === "no_record"
                        ? "无记录"
                        : money(hoveredDay.confirmed_minor)
                  }
                  subtitle={
                    hoveredDay.state === "gap"
                      ? "来源未覆盖，不补 0"
                      : hoveredDay.state === "no_record"
                        ? "来源已覆盖，当日无消费"
                        : `${hoveredDay.count} 笔已确认${hoveredTruncated ? " · 峰值已断轴" : ""}`
                  }
                  icon={CheckCircle2}
                >
                  {hoveredDay.state === "observed" && showConfirmed && (
                    <ChartTooltipRow
                      icon={CheckCircle2}
                      label="已确认支出"
                      value={money(hoveredDay.confirmed_minor)}
                      color={t.series1Safe}
                      dimmed={series.hoveredKey != null && series.hoveredKey !== "confirmed"}
                    />
                  )}
                  {hoveredDay.pending_minor > 0 && showPending && (
                    <ChartTooltipRow
                      icon={Clock}
                      label="待确认"
                      badge="不计入"
                      value={money(hoveredDay.pending_minor)}
                      color={t.warningSafe}
                      dimmed={series.hoveredKey != null && series.hoveredKey !== "pending"}
                    />
                  )}
                </ChartTooltipCard>
              </ChartFloatingTooltip>
            )}
            <svg
              role="img"
              aria-label={`${windowLabel}每日支出柱状图`}
              viewBox={`0 0 ${plotWidth} ${effectiveHeight}`}
              className={cn("block h-full w-full overflow-visible", fill && "absolute inset-0")}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <defs>
                <GapPatternDef id={hatchId} />
              </defs>

              {scale.ticks.map((tickVal, idx) => {
                const y = yAt(tickVal);
                return (
                  <g key={idx}>
                    <line
                      x1={padL}
                      x2={plotWidth - padR}
                      y1={Number(y.toFixed(1))}
                      y2={Number(y.toFixed(1))}
                      stroke={t.grid}
                      strokeDasharray={tickVal === 0 ? undefined : "3 3"}
                    />
                    <text
                      x={padL - 8}
                      y={Number((y + 3.5).toFixed(1))}
                      textAnchor="end"
                      fill={t.muted}
                      fontSize={11}
                      className="num"
                    >
                      {formatChartMoneyAxis(Math.round(tickVal * 100))}
                    </text>
                  </g>
                );
              })}

              {averageYuan != null && averageYuan <= domMax && (
                <line
                  x1={padL}
                  x2={plotWidth - padR}
                  y1={Number(yAt(averageYuan).toFixed(1))}
                  y2={Number(yAt(averageYuan).toFixed(1))}
                  stroke={t.referenceSafe}
                  strokeDasharray="5 4"
                />
              )}

              {data.map((d, idx) => {
                const slotX = padL + idx * slotW;
                const barX = slotX + (slotW - barW) / 2;
                const isSelected = Boolean(selectedDate && d.date === selectedDate);
                const isFocused = hoveredIdx === idx || drill.activeIndex === idx;
                const showTick = shouldShowLedgerDailyTick(idx, data.length, xInterval);
                const isTruncated = isBreakAxisActive && outlierSet.has(idx);

                const plottedConf = getPlottedConfirmed(d);
                const confY = yAt(plottedConf);
                const confTop = Math.min(zeroY, confY);
                const confH = d.confirmed !== 0 ? Math.max(2, Math.abs(confY - zeroY)) : 0;

                const pendBaseYuan = Math.max(0, showConfirmed ? plottedConf : 0);
                const pendTopYuan = getPlottedPendingTop(d);
                const pendTopY = yAt(pendTopYuan);
                const pendBottomY = yAt(pendBaseYuan);
                const pendH = d.pending > 0 && pendTopYuan > pendBaseYuan ? Math.max(2, pendBottomY - pendTopY) : 0;

                const gapTopY = yAt(d.gap);
                const gapH = d.state === "gap" ? Math.max(2, zeroY - gapTopY) : 0;

                const barTop = showPending && pendH > 0 ? pendTopY : confTop;
                const barSpanH = Math.max(0, zeroY - barTop);
                const slashY = Math.min(zeroY - 10, barTop + Math.min(18, Math.max(10, barSpanH * 0.18)));
                const slashDy = Math.max(2.2, Math.min(4.2, barW * 0.42));

                return (
                  <g
                    key={d.date}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onClick={(e) => {
                      if (insideButton) e.stopPropagation();
                      activateDay(idx);
                    }}
                  >
                    <rect
                      x={Number(slotX.toFixed(1))}
                      y={padT}
                      width={Number(slotW.toFixed(1))}
                      height={innerH}
                      fill={isFocused ? "var(--muted)" : "transparent"}
                      fillOpacity={isFocused ? 0.45 : 0}
                    />

                    {isSelected && (
                      <line
                        x1={Number((slotX + slotW / 2).toFixed(1))}
                        x2={Number((slotX + slotW / 2).toFixed(1))}
                        y1={padT}
                        y2={padT + innerH}
                        stroke={t.accentSafe}
                        strokeWidth={2}
                      />
                    )}

                    {d.state === "gap" && gapH > 0 && (
                      <rect
                        x={Number(barX.toFixed(1))}
                        y={Number(gapTopY.toFixed(1))}
                        width={Number(barW.toFixed(1))}
                        height={Number(gapH.toFixed(1))}
                        rx={barRx}
                        fill={`url(#${hatchId})`}
                        stroke={t.warningSafe}
                        strokeOpacity={0.72}
                        strokeDasharray="3 2"
                      />
                    )}

                    {showConfirmed && confH > 0 && (
                      <PaperBar
                        x={Number(barX.toFixed(1))}
                        y={Number(confTop.toFixed(1))}
                        width={Number(barW.toFixed(1))}
                        height={Number(confH.toFixed(1))}
                        rx={barRx}
                        fill={t.series1Safe}
                        opacity={series.getOpacity("confirmed")}
                      />
                    )}

                    {showPending && pendH > 0 && (
                      <rect
                        x={Number(barX.toFixed(1))}
                        y={Number(pendTopY.toFixed(1))}
                        width={Number(barW.toFixed(1))}
                        height={Number(pendH.toFixed(1))}
                        rx={barRx}
                        fill="transparent"
                        stroke={t.warningSafe}
                        strokeOpacity={series.getOpacity("pending")}
                        strokeDasharray="3 2"
                      />
                    )}

                    {isTruncated && barSpanH >= 14 && (
                      <g data-axis-break-mark="true" aria-hidden="true">
                        <line
                          x1={Number((barX - 1.5).toFixed(1))}
                          y1={Number((slashY + slashDy).toFixed(1))}
                          x2={Number((barX + barW + 1.5).toFixed(1))}
                          y2={Number((slashY - slashDy).toFixed(1))}
                          stroke="var(--card)"
                          strokeWidth={2.2}
                          strokeLinecap="round"
                        />
                        <line
                          x1={Number((barX - 1.5).toFixed(1))}
                          y1={Number((slashY + slashDy + 4.5).toFixed(1))}
                          x2={Number((barX + barW + 1.5).toFixed(1))}
                          y2={Number((slashY - slashDy + 4.5).toFixed(1))}
                          stroke="var(--card)"
                          strokeWidth={2.2}
                          strokeLinecap="round"
                        />
                      </g>
                    )}

                    {showTick && (
                      <text
                        data-axis="x-tick"
                        data-tick-index={idx}
                        x={Number((slotX + slotW / 2).toFixed(1))}
                        y={effectiveHeight - 6}
                        textAnchor="middle"
                        fill={t.muted}
                        fontSize={11}
                        className="num"
                      >
                        {d.label}
                      </text>
                    )}
                  </g>
                );
              })}

              {isBreakAxisActive &&
                breakAxis.peakIndex >= 0 &&
                breakAxis.peakTotalMinor > 0 &&
                (() => {
                  const peakCenterX = padL + breakAxis.peakIndex * slotW + slotW / 2;
                  const nearLeft = peakCenterX < padL + 42;
                  const nearRight = peakCenterX > plotWidth - padR - 42;
                  const anchor = nearLeft ? "start" : nearRight ? "end" : "middle";
                  const labelX = nearLeft
                    ? Math.max(padL, peakCenterX - barW / 2)
                    : nearRight
                      ? Math.min(plotWidth - padR, peakCenterX + barW / 2)
                      : peakCenterX;
                  const peakText = `${moneyCompact(breakAxis.peakTotalMinor)} ↗`;
                  return (
                    <text
                      data-testid="ledger-daily-peak-badge"
                      x={Number(labelX.toFixed(1))}
                      y={Number((padT - 8).toFixed(1))}
                      textAnchor={anchor}
                      fill={t.series1Safe}
                      fontSize={11}
                      fontWeight={600}
                      className="num pointer-events-none"
                    >
                      {peakText}
                    </text>
                  );
                })()}
            </svg>
          </>
        ) : (
          <div aria-hidden="true" className="h-full w-full" />
        )}
      </div>
      {drill.activePayload && (
        <ChartFocusBar
          label={drill.activePayload.title}
          value={drill.activePayload.value}
          index={drill.activeIndex}
          total={data.length}
          onPrev={() => drill.setActiveIndex(Math.max(0, drill.activeIndex - 1))}
          onNext={() => drill.setActiveIndex(Math.min(data.length - 1, drill.activeIndex + 1))}
          onInspect={() => drill.triggerAt(drill.activeIndex)}
        />
      )}
      {days.some((d) => d.state === "gap") && (
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <GapLegendSwatch />
            {GAP_PATTERN.label}
          </span>
        </div>
      )}
      {drill.sheetElement}
    </div>
  );
}

/** 商户 Top：本期实心条，上期细灰条在下面做对照；前一段没覆盖就只画本期并写明。 */
export function MerchantCompareBars({
  ready = true,
  rows,
  prevCovered,
  unit = "元",
  onMerchantClick,
  onPointSelect,
}: {
  ready?: boolean;
  rows: MerchantCompare[];
  prevCovered: boolean;
  unit?: string;
  onMerchantClick?: (row: MerchantCompare) => void;
  onPointSelect?: ChartPointSelectHandler<MerchantCompare>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  // 手机（< 768px）按视口宽度换行结构：商户名 + 金额一行、条形整行宽一行（不再把条形挤进两个文字列之间的 ~90px）
  const isMobile = useIsMobile();

  const buildPayload = (r: MerchantCompare): ChartDrilldownPayload<MerchantCompare> => {
    const delta = r.prev_minor == null ? null : r.now_minor - r.prev_minor;
    return {
      chartId: "merchant-compare",
      title: `商户 · ${r.merchant}`,
      time: "近 30 天",
      value: money(r.now_minor),
      rawValue: r.now_minor,
      unit,
      source: "Ledger.Entries · merchant",
      status: prevCovered ? "observed" : "partial",
      statusLabel: prevCovered ? "近 30 天已确认（含上期对照）" : "近 30 天已确认（上期无覆盖）",
      note: `${r.count} 笔已确认`,
      breakdown: [
        { label: "本期合计", value: money(r.now_minor) },
        {
          label: "上期合计",
          value: r.prev_minor == null ? "—（上期无覆盖）" : money(r.prev_minor),
          tone: r.prev_minor == null ? "warning" : "muted",
        },
        ...(delta != null
          ? [
              {
                label: "环比差额",
                value: delta === 0 ? "持平" : money(delta, "CNY", { sign: true }),
                tone: (delta > 0 ? "negative" : delta < 0 ? "positive" : "muted") as "negative" | "positive" | "muted",
              },
            ]
          : []),
      ],
      formula: "agg-v1",
      raw: r,
    };
  };

  const drill = useChartDrilldown<MerchantCompare>(rows.length, {
    onPointSelect,
    legacySelect: onMerchantClick ? (raw) => onMerchantClick(raw) : undefined,
    buildPayload: (idx) => {
      const r = rows[idx];
      return r ? buildPayload(r) : null;
    },
    insideButton,
  });

  if (rows.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState variant="zero" reason="近 30 天没有已确认支出" detail="导入或确认流水后，这里展示消费最多的商户。" />
      </div>
    );
  }

  if (rows.length < 3) {
    const summaryItems = rows.map((r) => ({
      key: r.merchant,
      label: `${r.count} 笔`,
      valueText: money(r.now_minor),
      note: r.merchant,
      merchant: r.merchant,
      payload: buildPayload(r),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="本期商户紧凑列表"
          insideButton={insideButton}
          summaryText={`本期只有 ${rows.length} 个商户，已收紧为列表。至少有 3 个商户时再显示对比条。`}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const maxMinor = Math.max(...rows.map((r) => Math.max(r.now_minor, r.prev_minor ?? 0)), 100);
  const scale = computeNiceScale(0, maxMinor / 100, { tickCount: 3, includeZero: true });
  const maxScaledMinor = Math.max(100, scale.domain[1] * 100);
  const compact = width > 0 && width < 400;

  return (
    <div ref={wrapRef} className="ys-chart-sketch-frame flex flex-col gap-2.5">
      <ChartUnitBar unit={unit} right={<span>粗条 本期 · 细条 前 30 天</span>} />
      <ul className="flex flex-col gap-2">
        {rows.map((r, idx) => {
          if (!ready) return <li key={r.merchant} aria-hidden="true" className="h-12 max-md:h-16" />;
          const delta = r.prev_minor == null ? null : r.now_minor - r.prev_minor;
          if (isMobile) {
            // 右列定宽 6rem：每行条形区一样宽，条长才能跨行比较
            return (
              <li key={r.merchant}>
                <button
                  type="button"
                  className="grid min-h-14 w-full grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-3 gap-y-1.5 rounded-md px-1.5 py-2 text-left transition-colors active:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  onClick={() => drill.triggerAt(idx, buildPayload(r))}
                  aria-label={`${r.merchant}，本期 ${money(r.now_minor)}${r.prev_minor != null ? `，上期 ${money(r.prev_minor)}` : ""}，查看明细`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm">{r.merchant}</span>
                    <RowPrint merchant={r.merchant} categoryId={r.category_id} />
                  </span>
                  <span className="num text-right text-sm font-medium whitespace-nowrap">{money(r.now_minor)}</span>
                  <CompareBarPair
                    nowMinor={r.now_minor}
                    prevMinor={r.prev_minor}
                    maxMinor={maxScaledMinor}
                    nowColor={t.series1Safe}
                    prevColor={t.series2Safe}
                  />
                  <span
                    className={cn(
                      "num text-right text-xs whitespace-nowrap",
                      delta == null ? "text-muted-foreground" : delta > 0 ? "text-negative" : delta < 0 ? "text-positive" : "text-muted-foreground",
                    )}
                  >
                    {delta == null ? (prevCovered ? "—" : "上期无覆盖") : delta === 0 ? "持平" : `${delta > 0 ? "多" : "少"} ${money(Math.abs(delta))}`}
                  </span>
                </button>
              </li>
            );
          }
          return (
            <li key={r.merchant}>
              <ChartHoverTooltip
                content={
                  <div className="flex min-w-44 flex-col gap-1">
                    <ChartTooltipRow
                      merchant={r.merchant}
                      label={r.merchant}
                      value={money(r.now_minor)}
                      badge={`${r.count} 笔`}
                    />
                    <ChartTooltipRow
                      label="前 30 天"
                      value={r.prev_minor == null ? "上期无覆盖" : money(r.prev_minor)}
                    />
                  </div>
                }
              >
                <button
                  type="button"
                  className={cn(
                    "grid w-full min-h-[44px] items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    compact ? "grid-cols-[minmax(0,6.5rem)_1fr_auto]" : "grid-cols-[minmax(0,8rem)_1fr_auto]",
                  )}
                  onClick={() => drill.triggerAt(idx, buildPayload(r))}
                  aria-label={`${r.merchant}，本期 ${money(r.now_minor)}${r.prev_minor != null ? `，上期 ${money(r.prev_minor)}` : ""}，查看明细`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm">{r.merchant}</span>
                    <RowPrint merchant={r.merchant} categoryId={r.category_id} />
                  </span>
                  <CompareBarPair
                    nowMinor={r.now_minor}
                    prevMinor={r.prev_minor}
                    maxMinor={maxScaledMinor}
                    nowColor={t.series1Safe}
                    prevColor={t.series2Safe}
                  />
                  <span className="flex min-w-22 flex-col items-end">
                    <span className="num text-sm font-medium">{money(r.now_minor)}</span>
                    <span
                      className={cn(
                        "num text-xs",
                        delta == null ? "text-muted-foreground" : delta > 0 ? "text-negative" : delta < 0 ? "text-positive" : "text-muted-foreground",
                      )}
                    >
                      {delta == null ? (prevCovered ? "—" : "上期无覆盖") : delta === 0 ? "持平" : `${delta > 0 ? "多" : "少"} ${money(Math.abs(delta))}`}
                    </span>
                  </span>
                </button>
              </ChartHoverTooltip>
            </li>
          );
        })}
      </ul>
      {/* 底部金额刻度尺 */}
      {isMobile ? (
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-x-3 px-1.5 text-2xs text-muted-foreground" aria-hidden="true">
          <div className="num flex justify-between border-t border-border/60 pt-1">
            <span>{formatChartMoneyAxis(0)}</span>
            <span>{formatChartMoneyAxis(maxScaledMinor / 2)}</span>
            <span>{formatChartMoneyAxis(maxScaledMinor)}</span>
          </div>
          <span />
        </div>
      ) : (
        <div
          className={cn(
            "grid items-center gap-2.5 px-1.5 text-2xs text-muted-foreground",
            compact ? "grid-cols-[minmax(0,6.5rem)_1fr_auto]" : "grid-cols-[minmax(0,8rem)_1fr_auto]",
          )}
          aria-hidden="true"
        >
          <span />
          <div className="num flex justify-between border-t border-border/60 pt-1">
            <span>{formatChartMoneyAxis(0)}</span>
            <span>{formatChartMoneyAxis(maxScaledMinor / 2)}</span>
            <span>{formatChartMoneyAxis(maxScaledMinor)}</span>
          </div>
          <span className="min-w-22" />
        </div>
      )}
      {drill.sheetElement}
    </div>
  );
}

/**
 * 本期粗条 + 上期细条，各自落在 bg-muted 轨道里（与分类排行同一条形语言）。
 * 没有轨道时，极小值会缩成「竖胶囊 + 圆点」，读起来像一个感叹号；有轨道后短条就是短条。
 */
function CompareBarPair({
  nowMinor,
  prevMinor,
  maxMinor,
  nowColor,
  prevColor,
}: {
  nowMinor: number;
  prevMinor: number | null;
  maxMinor: number;
  nowColor: string;
  prevColor: string;
}) {
  const pct = (minor: number) => Math.min(100, (minor / maxMinor) * 100);
  return (
    <span
      className="flex flex-col gap-1"
      title={`本期 ${money(nowMinor)}${prevMinor == null ? "" : ` · 上期 ${money(prevMinor)}`}`}
      aria-hidden="true"
    >
      <span className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full transition-[width] duration-200"
          style={{
            width: `${Math.max(1.5, pct(nowMinor))}%`,
            backgroundColor: nowColor,
          }}
        />
      </span>
      {prevMinor != null && (
        <span className="h-1 w-full overflow-hidden rounded-full bg-muted">
          <span
            className="block h-full rounded-full"
            style={{ width: `${Math.max(prevMinor ? 1.5 : 0, pct(prevMinor))}%`, backgroundColor: prevColor }}
          />
        </span>
      )}
    </span>
  );
}
