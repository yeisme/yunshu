import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import {
  ChartEmptyState,
  ChartHoverTooltip,
  ChartSparseSummary,
  ChartUnitBar,
  computeNiceScale,
  formatChartMoneyAxis,
  GAP_PATTERN,
  GapLegendSwatch,
  pickResponsiveIndices,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "@/components/yunshu/charts/shared";

/**
 * 稀疏数据的五种状态（aggregation §4–§6 / UI-BEAUTY-V1 §E 诚实规则）：
 *   observed 有数据 → 实心；open 进行中 → 实心浅色 + 虚线顶；no_record 已覆盖但没花钱 → 断线短横；
 *   future 还没到 → 虚框；gap 来源没覆盖（unavailable / missing_coverage）→ 缺口斜线。
 * 不补 0、不连假趋势：只有 observed/open 有柱高。
 */
export type SparseState = "observed" | "open" | "no_record" | "future" | "gap";

/**
 * 图表数据覆盖密度：
 *   dense      观测充足且未碎裂
 *   sparse     中度稀疏或存在缺口分段（展示柱 + 缺口纹理与文字锚点）
 *   too_sparse 观测过少（< 3），不画空坐标轴，改紧凑数据摘要
 */
export type SparseTier = "dense" | "sparse" | "too_sparse";

export function sparseTier(observedDays: number): SparseTier {
  if (observedDays >= 10) return "dense";
  if (observedDays >= 3) return "sparse";
  return "too_sparse";
}

export interface SparseSeriesAnalysis {
  observedCount: number;
  gapCount: number;
  segmentCount: number;
  minSegmentLength: number;
  fragmented: boolean;
  tier: SparseTier;
  gapRanges: Array<{ from: string; to: string }>;
}

/**
 * 分析序列观测密度与缺口分段（UI-BEAUTY-V1 §E.2 反噪点规则）：
 * 当 observedCount >= 4 但被缺口/无记录切成 >= 2 段且存在 < 5 天的短段时，判定为 fragmented，
 * 避免折线被切成锯齿碎片，改用柱 + 缺口纹理 + 文字锚点。
 */
export function analyzeSparseSeries(points: Array<{ label: string; state: SparseState }>): SparseSeriesAnalysis {
  let observedCount = 0;
  let gapCount = 0;
  let curSeg = 0;
  const segments: number[] = [];
  const gapRanges: Array<{ from: string; to: string }> = [];
  let inGap = false;

  for (const pt of points) {
    const isObs = pt.state === "observed" || pt.state === "open";
    if (isObs) {
      observedCount++;
      curSeg++;
    } else if (curSeg > 0) {
      segments.push(curSeg);
      curSeg = 0;
    }

    if (pt.state === "gap") {
      gapCount++;
      if (!inGap) {
        gapRanges.push({ from: pt.label, to: pt.label });
        inGap = true;
      } else {
        gapRanges[gapRanges.length - 1]!.to = pt.label;
      }
    } else {
      inGap = false;
    }
  }
  if (curSeg > 0) segments.push(curSeg);

  const minSegmentLength = segments.length > 0 ? Math.min(...segments) : 0;
  const fragmented = observedCount >= 4 && segments.length >= 2 && minSegmentLength < 5;
  const baseTier = sparseTier(observedCount);
  const tier: SparseTier = baseTier === "dense" && fragmented ? "sparse" : baseTier;

  return {
    observedCount,
    gapCount,
    segmentCount: segments.length,
    minSegmentLength,
    fragmented,
    tier,
    gapRanges,
  };
}

export interface SparsePoint {
  key: string;
  /** x 轴文字 */
  label: string;
  state: SparseState;
  value: number | null;
  /** hover 说明（日期范围、笔数） */
  note?: string;
  /** 强调（当前月/本周） */
  highlight?: boolean;
  /** 部分来源滞后（非全来源缺口）：以弱琥珀标示，区别于全缺口斜线 */
  partialLag?: boolean;
}

export interface SparseChartProps {
  points: SparsePoint[];
  /** 图形区高度 px */
  height?: number;
  format: (v: number) => string;
  /** 每根柱分到的宽度放不下 format 的标签时改用它（如 ¥1.16万）；悬停提示与读屏始终用 format（到分） */
  compactFormat?: (v: number) => string;
  /** 柱顶数值：全部 / 只标最大 / 不标 */
  valueLabels?: "all" | "max" | "none";
  /** 占比基数：给了就在数值下标「占 xx%」（≥50% 才标，避免刷屏） */
  shareBase?: number;
  /** 对照线（例如「完整月均值」）：虚线横贯，右端标数 */
  reference?: { value: number; label: string } | null;
  /** 逐点下钻回调（点击或键盘 Enter/Space 触发） */
  onSelectPoint?: (point: SparsePoint) => void;
  /** 统一逐点下钻回调 */
  onPointSelect?: ChartPointSelectHandler<SparsePoint>;
  /** 单位文本（默认 "元"） */
  unit?: string;
  /** 数据来源描述 */
  sourceLabel?: string;
  /** 是否显示左侧 Y 轴刻度与单位（默认 true） */
  showYAxis?: boolean;
  /** x 轴标签抽稀步长（如 30 天日图可传 5，避免挤在一起） */
  labelStep?: number;
  ariaLabel: string;
  legend?: boolean;
  className?: string;
}

const STATE_TEXT: Record<SparseState, string> = {
  observed: "有数据",
  open: "进行中",
  no_record: "无记录（来源已覆盖）",
  future: "未到",
  gap: "无数据（来源未覆盖）",
};

/** 柱的绘图区占整块高度的比例（上方留给数值标签） */
const PLOT = 76;

export function SparseChart({
  points,
  height = 168,
  format,
  compactFormat,
  valueLabels = "all",
  shareBase,
  reference,
  onSelectPoint,
  onPointSelect,
  unit = "元",
  sourceLabel = "Ledger.Entries · 已确认",
  showYAxis = true,
  labelStep = 1,
  ariaLabel,
  legend = true,
  className,
}: SparseChartProps) {
  const theme = useAccessibleChartTheme();
  const [rootRef, containerWidth] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(rootRef);
  const gridRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(0);
  // 手机（< md）且图表不在按钮内：30 根 6px 宽的柱不再各自成为触控目标（挤在一起的微型点击区），
  // 改为整块绘图区一个目标——轻点按横坐标映射到最近的一天并下钻；键盘是单一 Tab 停靠点，方向键逐日切换。
  // 桌面 / 平板（≥ 768px）仍是逐柱 role="button" + 漫游 tabindex，标记与交互完全不变。
  const isMobile = useIsMobile();
  const singleTarget = isMobile && !insideButton;
  /** 手指正按着的那一天（给触屏即时反馈：柱太细，不亮出来用户不知道会点开哪天） */
  const [pressed, setPressed] = useState<number | null>(null);
  /** 单一目标模式下方向键切换日期的读屏播报（容器 aria-label 变化不一定会被读出） */
  const [announce, setAnnounce] = useState("");

  const live = (p: SparsePoint) => p.state === "observed" || p.state === "open";
  const analysis = analyzeSparseSeries(points);
  const observedPoints = points.filter((p) => live(p) && p.value != null);

  const buildPayload = (point: SparsePoint): ChartDrilldownPayload<SparsePoint> => {
    const isGap = point.state === "gap";
    return {
      chartId: "sparse-chart",
      title: `${point.label} 明细`,
      time: point.key || point.label,
      value: point.value != null && live(point) ? format(point.value) : "—",
      rawValue: point.value,
      unit,
      source: sourceLabel,
      status: point.partialLag && !isGap ? "partial" : point.state,
      statusLabel: point.partialLag && !isGap ? `${STATE_TEXT[point.state]} · 部分来源滞后` : STATE_TEXT[point.state],
      note: point.note ?? (isGap ? "该日存在全来源覆盖缺口，不补 0" : point.partialLag ? "部分来源滞后，已覆盖来源如实计入" : undefined),
      formula: "agg-v1",
      raw: point,
    };
  };

  const drill = useChartDrilldown<SparsePoint>(points.length, {
    onPointSelect,
    legacySelect: onSelectPoint ? (raw) => onSelectPoint(raw) : undefined,
    buildPayload: (idx) => {
      const pt = points[idx];
      return pt ? buildPayload(pt) : null;
    },
    insideButton,
  });

  // 1. 全空态：无任何观测记录
  if (observedPoints.length === 0) {
    const hasGap = analysis.gapCount > 0;
    const gapDesc =
      analysis.gapRanges.length > 0
        ? `缺口区间：${analysis.gapRanges.map((r) => (r.from === r.to ? r.from : `${r.from}–${r.to}`)).join("、")}，不补 0。`
        : "当前区间暂无可展示的已确认观测记录（不补 0）。";
    return (
      <div ref={rootRef}>
        <figure className={cn("m-0", className)} aria-label={ariaLabel} data-sparse-tier="empty">
          <ChartEmptyState
            variant={hasGap ? "gap" : "zero"}
            reason={hasGap ? "来源未覆盖当前区间" : "当前区间暂无已确认记录"}
            detail={gapDesc}
          />
        </figure>
      </div>
    );
  }

  // 2. too_sparse：观测点 < 3 时不画空坐标轴，直接降级为紧凑数据摘要（UI-BEAUTY-V1 §E）
  if (analysis.tier === "too_sparse") {
    const summaryItems = observedPoints.map((p) => ({
      key: p.key,
      label: p.label,
      valueText: format(p.value ?? 0),
      note: p.note,
      payload: buildPayload(p),
    }));
    const gapNote =
      analysis.gapRanges.length > 0
        ? `；缺口：${analysis.gapRanges.map((r) => (r.from === r.to ? r.from : `${r.from}–${r.to}`)).join("、")}`
        : "";
    return (
      <div ref={rootRef} className={className}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel={ariaLabel}
          insideButton={insideButton}
          summaryText={`仅 ${analysis.observedCount} 个点有观测数据${analysis.gapCount > 0 ? `，另有 ${analysis.gapCount} 个点来源未覆盖` : ""}，少于 3 个点暂不绘制趋势图（不补 0）${gapNote}。`}
          onSelect={(_, pl) => {
            const origIdx = points.findIndex((p) => p.key === pl.raw.key);
            drill.triggerAt(origIdx >= 0 ? origIdx : 0, pl);
          }}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const observedVals = points
    .filter((p) => live(p) && p.value != null && (p.value ?? 0) > 0)
    .map((p) => p.value ?? 0)
    .sort((a, b) => a - b);
  const peak = observedVals.length > 0 ? observedVals[observedVals.length - 1]! : 0;
  const p90 = observedVals.length >= 4 ? observedVals[Math.floor((observedVals.length - 1) * 0.9)]! : 0;
  // 异常峰值截断（UI-BEAUTY-V1 / Audit V2 #2）：单日峰值 > 3×p90 时压低比例尺并画断口 + 柱顶标金额
  const hasOutlierPeak = p90 > 0 && peak > p90 * 3;
  const rawScaleCap = hasOutlierPeak ? Math.max(p90 * 2.4, reference?.value ?? 0) : Math.max(1, reference?.value ?? 0, peak);
  const isMoneyUnit = unit === "元" && format(10000).includes("¥");
  const scale = computeNiceScale(0, isMoneyUnit ? rawScaleCap / 100 : rawScaleCap, { tickCount: 3, includeZero: true });
  const scaleCap = isMoneyUnit ? scale.domain[1] * 100 : scale.domain[1];
  const yTicks = isMoneyUnit ? scale.ticks.map((v) => v * 100) : scale.ticks;
  const formatAxisTick = (val: number) => {
    if (isMoneyUnit) return formatChartMoneyAxis(val);
    if (compactFormat) return compactFormat(val);
    return format(val);
  };

  const maxKey = points.find((p) => live(p) && (p.value ?? 0) === peak)?.key ?? null;
  const shown = (p: SparsePoint) => live(p) && p.value != null && (valueLabels === "all" || (valueLabels === "max" && p.key === maxKey));
  const hasPartialLag = points.some((p) => p.partialLag);
  const axisWidth = showYAxis ? 48 : 0;
  const plotWidth = Math.max(160, (containerWidth > 0 ? containerWidth : 520) - axisWidth);
  const slot = plotWidth / Math.max(1, points.length) - 8;
  const longest = Math.max(0, ...points.filter(shown).map((p) => format(p.value ?? 0).length));
  const label = compactFormat && plotWidth > 0 && longest * 6.8 > slot ? compactFormat : format;
  const present = new Set(points.map((p) => p.state));
  const active = Math.min(cursor, Math.max(0, points.length - 1));
  const compactBars = points.length >= 16;

  // 响应式 X 轴抽稀：1100px 与窄栏内保证相邻标签间距 >= 44px
  const visibleXIndices =
    labelStep > 1 || plotWidth / Math.max(1, points.length) < 42
      ? pickResponsiveIndices(points.length, plotWidth, Math.max(44, labelStep * 14))
      : null;

  const focusBar = (i: number) => {
    const next = Math.max(0, Math.min(points.length - 1, i));
    setCursor(next);
    gridRef.current?.querySelectorAll<HTMLElement>("[data-bar]")[next]?.focus();
  };

  const onKey = (e: KeyboardEvent<HTMLElement>, i: number, point: SparsePoint) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      drill.triggerAt(i, buildPayload(point));
      return;
    }
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? i + 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? i - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? points.length - 1
              : null;
    if (to == null) return;
    e.preventDefault();
    focusBar(to);
  };

  /** 单点的完整读法（title / aria-label / 播报共用） */
  const describePoint = (p: SparsePoint) =>
    `${p.label} · ${STATE_TEXT[p.state]}${p.partialLag ? "（部分来源滞后）" : ""}${p.value != null ? ` · ${format(p.value)}` : ""}${p.note ? ` · ${p.note}` : ""}`;

  /** 横坐标 → 柱序号（取最近的一天；等分网格，柱间 gap 的误差 ≤ 半个 gap，可忽略） */
  const indexAtX = (clientX: number): number => {
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || points.length === 0) return active;
    return Math.max(0, Math.min(points.length - 1, Math.floor(((clientX - rect.left) / rect.width) * points.length)));
  };

  const onGridClick = (e: MouseEvent<HTMLElement>) => {
    // detail === 0：读屏 / 键盘合成的点击没有真实坐标，按当前游标那一天算
    const i = e.detail === 0 ? active : indexAtX(e.clientX);
    const pt = points[i];
    if (!pt) return;
    setCursor(i);
    drill.triggerAt(i, buildPayload(pt));
  };
  const onGridPointer = (e: PointerEvent<HTMLElement>) => setPressed(indexAtX(e.clientX));
  const clearPressed = () => setPressed(null);

  const onGridKey = (e: KeyboardEvent<HTMLElement>) => {
    const cur = active;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      const pt = points[cur];
      if (pt) drill.triggerAt(cur, buildPayload(pt));
      return;
    }
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? cur + 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? cur - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? points.length - 1
              : null;
    if (to == null) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(points.length - 1, to));
    setCursor(next);
    const pt = points[next];
    if (pt) setAnnounce(describePoint(pt));
  };

  const legendItems: { state: SparseState; cls: string; isGap?: boolean; text: string }[] = [
    { state: "observed", cls: "bg-[var(--series-1)]", text: "有数据" },
    {
      state: "open",
      cls: "border-2 border-dashed border-[var(--series-accent)] bg-[color-mix(in_oklab,var(--series-accent)_22%,transparent)]",
      text: "进行中",
    },
    { state: "no_record", cls: "h-[3px] bg-muted-foreground/65", text: "无记录（有来源，没花钱）" },
    { state: "future", cls: "border border-dashed border-muted-foreground/70", text: "未到" },
    { state: "gap", cls: "", isGap: true, text: GAP_PATTERN.label },
  ];

  return (
    <div ref={rootRef}>
      <figure className={cn("m-0", className)} aria-label={ariaLabel} data-sparse-tier={analysis.tier}>
      {showYAxis && (
        <ChartUnitBar
          unit={unit}
          className="mb-1.5"
          right={
            hasOutlierPeak ? (
              <span className="num text-[11px] text-muted-foreground">
                断轴缩放（峰值 {formatAxisTick(peak)}）
              </span>
            ) : undefined
          }
        />
      )}

      <div className="flex items-stretch gap-2">
        {showYAxis && (
          <div className="relative w-12 shrink-0 select-none" style={{ height }} aria-hidden="true">
            {yTicks.map((tickVal) => {
              const pct = scaleCap > 0 ? Math.min(PLOT, Math.max(0, (tickVal / scaleCap) * PLOT)) : 0;
              return (
                <span
                  key={tickVal}
                  className="num absolute right-0 translate-y-1/2 text-[11px] leading-none whitespace-nowrap text-muted-foreground"
                  style={{ bottom: `${pct}%` }}
                >
                  {formatAxisTick(tickVal)}
                </span>
              );
            })}
          </div>
        )}

        <div className="relative min-w-0 flex-1">
          {showYAxis && (
            <div className="pointer-events-none absolute inset-0" aria-hidden="true">
              {yTicks.slice(1).map((tickVal) => {
                const pct = scaleCap > 0 ? Math.min(PLOT, Math.max(0, (tickVal / scaleCap) * PLOT)) : 0;
                return (
                  <div
                    key={tickVal}
                    className="absolute inset-x-0 border-t border-dashed border-border/60"
                    style={{ bottom: `${pct}%` }}
                  />
                );
              })}
            </div>
          )}

          <div
            ref={gridRef}
            className={cn(
              "relative z-10 grid items-end border-b border-border",
              compactBars ? "gap-1" : "gap-2",
              singleTarget && "group/chart cursor-pointer touch-manipulation focus-visible:outline-none",
            )}
            style={{ height, gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}
            {...(singleTarget
              ? {
                  role: "group",
                  tabIndex: 0,
                  "aria-label": `逐日柱状图，共 ${points.length} 天，当前 ${points[active] ? describePoint(points[active]) : "—"}；左右方向键切换，回车或空格查看当日明细`,
                  onClick: onGridClick,
                  onKeyDown: onGridKey,
                  onPointerDown: onGridPointer,
                  onPointerMove: pressed != null ? onGridPointer : undefined,
                  onPointerUp: clearPressed,
                  onPointerCancel: clearPressed,
                  onPointerLeave: clearPressed,
                }
              : null)}
          >
            {points.map((p, i) => {
              const isOutlier = hasOutlierPeak && live(p) && (p.value ?? 0) > scaleCap;
              const h =
                p.value != null && live(p)
                  ? isOutlier
                    ? PLOT
                    : Math.max(5, Math.min(PLOT, (p.value / scaleCap) * PLOT))
                  : 0;
              const share = shareBase && p.value != null && p.value / shareBase >= 0.5 ? Math.round((p.value / shareBase) * 1000) / 10 : null;
              const full = describePoint(p);
              const showPeakCallout = compactBars && shown(p) && p.key === maxKey && p.value != null;
              const nearLeft = i <= 2;
              const nearRight = i >= points.length - 3;

              return (
                <ChartHoverTooltip key={p.key} content={full}>
                  <div
                    data-bar
                    // 单一目标模式（手机）：柱只是图形，不再是 button / tab 停靠点；焦点与点击由外层绘图区统一承接
                    data-active={singleTarget ? i === active : undefined}
                    data-pressed={singleTarget && pressed === i ? true : undefined}
                    role={singleTarget || insideButton ? undefined : "button"}
                    tabIndex={singleTarget || insideButton ? undefined : i === active ? 0 : -1}
                    onFocus={singleTarget ? undefined : () => setCursor(i)}
                    onClick={
                      singleTarget
                        ? undefined
                        : (e) => {
                            if (insideButton) e.stopPropagation();
                            drill.triggerAt(i, buildPayload(p));
                          }
                    }
                    onKeyDown={singleTarget ? undefined : (e) => onKey(e, i, p)}
                    className={cn(
                      "group relative flex h-full min-w-0 flex-col items-center justify-end rounded-sm transition-colors",
                      singleTarget
                        ? "data-[pressed=true]:bg-muted/60 group-focus-visible/chart:data-[active=true]:bg-muted/60 group-focus-visible/chart:data-[active=true]:ring-2 group-focus-visible/chart:data-[active=true]:ring-ring"
                        : "cursor-pointer hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      p.partialLag && p.state !== "gap" && "border-t border-dashed border-warning/50",
                    )}
                    style={p.partialLag && p.state !== "gap" ? GAP_PATTERN.partialHtmlStyle : undefined}
                    aria-label={singleTarget ? undefined : `${full}，按回车查看明细`}
                  >
                    {showPeakCallout && (
                      <span
                        className={cn(
                          "num pointer-events-none absolute top-0 z-20 rounded bg-card/95 px-1 text-[11px] leading-4 font-semibold whitespace-nowrap text-foreground",
                          nearRight ? "right-0" : nearLeft ? "left-0" : "left-1/2 -translate-x-1/2",
                        )}
                      >
                        {compactFormat ? compactFormat(p.value ?? 0) : format(p.value ?? 0)}
                        {isOutlier ? " ↗" : ""}
                      </span>
                    )}
                    {!compactBars && (
                      <span className="mb-1 flex flex-col items-center text-xs leading-tight whitespace-nowrap">
                        {shown(p) && <span className={cn("num font-medium", p.highlight && "text-[var(--series-accent)]")}>{label(p.value ?? 0)}</span>}
                        {share != null && <span className="num text-muted-foreground">{share}%</span>}
                        {p.state === "no_record" && <span className="text-[11px] text-muted-foreground">无记录</span>}
                        {p.state === "future" && <span className="text-[11px] text-muted-foreground">未到</span>}
                      </span>
                    )}
                    {p.state === "observed" && (
                      <span
                        className={cn(
                          "relative block w-full max-w-11 overflow-hidden rounded-t-[3px] transition-opacity group-hover:opacity-85",
                        )}
                        style={{
                          height: `${h}%`,
                          backgroundColor: p.highlight ? theme.accentSafe : theme.series1Safe,
                        }}
                      >
                        {isOutlier && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-x-0 top-2.5 h-1 -rotate-6 bg-background"
                          />
                        )}
                      </span>
                    )}
                    {p.state === "open" && (
                      <span
                        className="block w-full max-w-11 rounded-t-[3px] border-2 border-b-0 border-dashed border-[var(--series-accent)] bg-[color-mix(in_oklab,var(--series-accent)_22%,transparent)]"
                        style={{ height: `${h}%` }}
                      />
                    )}
                    {p.state === "no_record" && (
                      <span className="flex h-[3px] w-full max-w-11 items-center justify-between" aria-hidden="true">
                        <i className="block h-full w-[40%] rounded-full bg-muted-foreground/65" />
                        <i className="block h-full w-[40%] rounded-full bg-muted-foreground/65" />
                      </span>
                    )}
                    {p.state === "future" && (
                      <span
                        className="block h-[16%] w-full max-w-11 rounded-t-[3px] border border-b-0 border-dashed border-muted-foreground/70"
                        aria-hidden="true"
                      />
                    )}
                    {p.state === "gap" && (
                      <span
                        className="flex h-[76%] w-full max-w-11 items-center justify-center rounded-t-[3px] border border-b-0 border-dashed border-warning/70"
                        style={GAP_PATTERN.htmlStyle}
                        aria-hidden="true"
                      >
                        {!compactBars && (
                          <span className="rounded bg-background/90 px-0.5 text-[11px] text-warning [writing-mode:vertical-rl]">
                            无数据
                          </span>
                        )}
                      </span>
                    )}
                  </div>
                </ChartHoverTooltip>
              );
            })}
          </div>

          {reference && reference.value > 0 && (
            <div
              className="pointer-events-none absolute inset-x-0 z-20 border-t border-dashed border-[var(--series-reference)]"
              style={{ bottom: `${Math.min(PLOT, (reference.value / scaleCap) * PLOT)}%` }}
              aria-hidden="true"
            >
              <span className="num absolute -top-2.5 right-0 rounded bg-card px-1 text-[11px] leading-5 text-[var(--series-reference)]">
                {reference.label}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* X 轴标签：与右侧绘图区对齐 */}
      <div className="flex gap-2">
        {showYAxis && <div className="w-12 shrink-0" aria-hidden="true" />}
        <div className="min-w-0 flex-1">
          {visibleXIndices ? (
            <div className="relative mt-1.5 h-4 text-[11px] text-muted-foreground">
              {points.map((p, i) => {
                if (!visibleXIndices.has(i)) return null;
                const isFirst = i === 0;
                const isLast = i === points.length - 1;
                const leftPct = ((i + 0.5) / points.length) * 100;
                return (
                  <span
                    key={p.key}
                    className={cn(
                      "num absolute top-0 whitespace-nowrap",
                      isFirst ? "left-0" : isLast ? "right-0" : "-translate-x-1/2",
                      p.highlight && "font-medium text-foreground",
                    )}
                    style={isFirst || isLast ? undefined : { left: `${leftPct}%` }}
                  >
                    {p.label}
                  </span>
                );
              })}
            </div>
          ) : (
            <div
              className={cn("mt-1.5 grid text-center text-[11px] text-muted-foreground", compactBars ? "gap-1" : "gap-2")}
              style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}
            >
              {points.map((p) => (
                <span key={p.key} className={cn("num truncate", p.highlight && "font-medium text-foreground")}>
                  {p.label}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {(legend || analysis.gapRanges.length > 0 || hasPartialLag) && (
        <figcaption className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {legend &&
            legendItems
              .filter((l) => present.has(l.state))
              .map((l) => (
                <span key={l.state} className="inline-flex items-center gap-1.5">
                  {l.isGap ? <GapLegendSwatch /> : <i className={cn("inline-block h-2.5 w-3 rounded-[2px]", l.cls)} aria-hidden="true" />}
                  {l.text}
                </span>
              ))}
          {legend && hasPartialLag && (
            <span className="inline-flex items-center gap-1.5">
              <i
                className="inline-block h-2.5 w-3 rounded-[2px] border border-dashed border-warning/65"
                style={GAP_PATTERN.partialHtmlStyle}
                aria-hidden="true"
              />
              {GAP_PATTERN.partialLabel}
            </span>
          )}
          {legend && hasOutlierPeak && (
            <span className="inline-flex items-center gap-1.5">
              {/* 样例里画出与柱顶同款的斜向断口，否则和「有数据」的实心样例无从区分 */}
              <i
                className="relative inline-block h-2.5 w-3 overflow-hidden rounded-[2px] border border-border bg-[var(--series-1)]"
                aria-hidden="true"
              >
                <span className="absolute inset-x-0 top-1 h-0.5 -rotate-6 bg-background" />
              </i>
              单日峰值断口标注
            </span>
          )}
          {legend && reference && reference.value > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block w-3 border-t border-dashed border-[var(--series-reference)]" aria-hidden="true" />
              对照线
            </span>
          )}
          {analysis.gapRanges.length > 0 && (
            <span className="num ml-auto text-warning">
              缺口锚点：{analysis.gapRanges.map((r) => (r.from === r.to ? r.from : `${r.from}–${r.to}`)).join("、")}
            </span>
          )}
        </figcaption>
      )}
      {singleTarget && (
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {announce}
        </span>
      )}
      {drill.sheetElement}
      </figure>
    </div>
  );
}

/**
 * 同一套稀疏语法给 Recharts 用：作为 <Bar shape> 画单根柱。需要 <Bar background> 提供整条带的尺寸。
 * payload.state 取 SparseState；hatchId 指向图表 <defs> 里的斜线 pattern。
 */
export function sparseBarShape(
  hatchId: string,
  colors: { solid: string; accent: string; muted: string; warning?: string },
  /** 轴封顶时，超出的柱画断口并标实际金额（refs/02「断口」）；需要 payload.amount */
  overflow?: { surface: string; fg: string; format: (v: number) => string },
) {
  return function SparseBar(props: unknown) {
    const p = props as {
      x: number;
      y: number;
      width: number;
      height: number;
      background?: { y: number; height: number };
      payload: { state: SparseState; highlight?: boolean; amount?: number };
    };
    const bandTop = p.background?.y ?? p.y;
    const bandH = p.background?.height ?? p.height;
    const base = bandTop + bandH;
    const w = Math.max(2, p.width);
    const gapStroke = colors.warning ?? colors.muted;
    switch (p.payload.state) {
      case "observed": {
        const fill = p.payload.highlight ? colors.accent : colors.solid;
        if (overflow && p.y < bandTop - 0.5) {
          const top = bandTop + 2;
          return (
            <g>
              <rect x={p.x} y={top} width={w} height={base - top} rx={2} fill={fill} />
              <polygon
                points={`${p.x - 2},${top + 12} ${p.x + w + 2},${top + 7} ${p.x + w + 2},${top + 11} ${p.x - 2},${top + 16}`}
                fill={overflow.surface}
              />
              <text x={p.x + w + 4} y={top + 6} fontSize={11} fontWeight={600} fill={overflow.fg} className="num">
                {overflow.format(p.payload.amount ?? 0)}
              </text>
            </g>
          );
        }
        return <rect x={p.x} y={p.y} width={w} height={Math.max(2, p.height)} rx={2} fill={fill} />;
      }
      case "open":
        return (
          <rect
            x={p.x}
            y={p.y}
            width={w}
            height={Math.max(2, p.height)}
            rx={2}
            fill={colors.accent}
            fillOpacity={0.25}
            stroke={colors.accent}
            strokeDasharray="3 2"
          />
        );
      case "no_record":
        return (
          <g>
            <rect x={p.x} y={base - 2} width={w * 0.38} height={2} rx={1} fill={colors.muted} opacity={0.65} />
            <rect x={p.x + w * 0.62} y={base - 2} width={w * 0.38} height={2} rx={1} fill={colors.muted} opacity={0.65} />
          </g>
        );
      case "future":
        return (
          <rect
            x={p.x + 0.5}
            y={base - bandH * 0.12}
            width={w - 1}
            height={bandH * 0.12}
            rx={2}
            fill="none"
            stroke={colors.muted}
            strokeDasharray="3 2"
            opacity={0.8}
          />
        );
      case "gap":
        return (
          <rect
            x={p.x}
            y={bandTop + bandH * 0.12}
            width={w}
            height={bandH * 0.88}
            rx={2}
            fill={`url(#${hatchId})`}
            stroke={gapStroke}
            strokeOpacity={0.72}
            strokeDasharray="3 2"
          />
        );
    }
  };
}
