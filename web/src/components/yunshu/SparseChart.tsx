import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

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
  /** x 轴标签抽稀步长（如 30 天日图可传 5，避免挤在一起） */
  labelStep?: number;
  ariaLabel: string;
  legend?: boolean;
  className?: string;
}

const STATE_TEXT: Record<SparseState, string> = {
  observed: "有数据",
  open: "进行中",
  no_record: "无记录",
  future: "未到",
  gap: "无数据（来源未覆盖）",
};

const LEGEND: { state: SparseState; cls: string; text: string }[] = [
  { state: "observed", cls: "bg-[var(--series-1)]", text: "有数据" },
  { state: "open", cls: "border-2 border-dashed border-[var(--series-accent)] bg-[color-mix(in_oklab,var(--series-accent)_22%,transparent)]", text: "进行中" },
  { state: "no_record", cls: "h-[3px] bg-muted-foreground/60", text: "无记录（有来源，没花钱）" },
  { state: "future", cls: "border border-dashed border-muted-foreground/70", text: "未到" },
  { state: "gap", cls: "hatch border border-dashed border-muted-foreground/50", text: "缺口（来源未覆盖，不补 0）" },
];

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
  labelStep = 1,
  ariaLabel,
  legend = true,
  className,
}: SparseChartProps) {
  const live = (p: SparsePoint) => p.state === "observed" || p.state === "open";
  const analysis = analyzeSparseSeries(points);
  const observedPoints = points.filter((p) => live(p) && p.value != null);

  // too_sparse：观测点 < 3 时不画空坐标轴，直接降级为紧凑数据摘要（UI-BEAUTY-V1 §E）
  if (analysis.tier === "too_sparse") {
    return (
      <figure className={cn("m-0", className)} aria-label={ariaLabel} data-sparse-tier="too_sparse">
        {observedPoints.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
            当前区间暂无可展示的已确认观测记录（不补 0）。
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {observedPoints.map((p) => {
              const content = (
                <>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="num text-sm font-medium text-foreground">{format(p.value ?? 0)}</span>
                    <span className="num text-xs text-muted-foreground">{p.label}</span>
                  </div>
                  {p.note && <p className="mt-0.5 truncate text-xs text-muted-foreground">{p.note}</p>}
                </>
              );
              return onSelectPoint ? (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => onSelectPoint(p)}
                  className="rounded-md border border-border/80 border-l-2 border-l-[var(--series-accent)] px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {content}
                </button>
              ) : (
                <div key={p.key} className="rounded-md border border-border/80 border-l-2 border-l-[var(--series-1)] px-3 py-2">
                  {content}
                </div>
              );
            })}
          </div>
        )}
        <figcaption className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            仅 {analysis.observedCount} 个点有观测数据
            {analysis.gapCount > 0 ? `，另有 ${analysis.gapCount} 个点来源未覆盖` : ""}
            ，暂不绘制趋势图（不补 0）。
          </span>
          {analysis.gapRanges.length > 0 && (
            <span className="num">
              缺口：{analysis.gapRanges.map((r) => (r.from === r.to ? r.from : `${r.from}–${r.to}`)).join("、")}
            </span>
          )}
        </figcaption>
      </figure>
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
  const scaleCap = hasOutlierPeak ? Math.max(p90 * 2.4, reference?.value ?? 0) : Math.max(1, reference?.value ?? 0, peak);
  const maxKey = points.find((p) => live(p) && (p.value ?? 0) === peak)?.key ?? null;
  const shown = (p: SparsePoint) => live(p) && p.value != null && (valueLabels === "all" || (valueLabels === "max" && p.key === maxKey));
  const hasPartialLag = points.some((p) => p.partialLag);
  // 量每根柱分到多宽：12px 数字约 6.8px/字，放不下就换紧凑标签，避免相邻标签压在一起
  const gridRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = gridRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const slot = width / Math.max(1, points.length) - 8;
  const longest = Math.max(0, ...points.filter(shown).map((p) => format(p.value ?? 0).length));
  const label = compactFormat && width > 0 && longest * 6.8 > slot ? compactFormat : format;
  const present = new Set(points.map((p) => p.state));
  // 整张图只占一个 Tab 位：←→ / Home / End 在柱之间移动，Enter / Space 下钻
  const [cursor, setCursor] = useState(0);
  const active = Math.min(cursor, Math.max(0, points.length - 1));
  const focusBar = (i: number) => {
    const next = Math.max(0, Math.min(points.length - 1, i));
    setCursor(next);
    gridRef.current?.querySelectorAll<HTMLElement>("[data-bar]")[next]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLElement>, i: number, point: SparsePoint) => {
    if ((e.key === "Enter" || e.key === " ") && onSelectPoint) {
      e.preventDefault();
      onSelectPoint(point);
      return;
    }
    const to =
      e.key === "ArrowRight"
        ? i + 1
        : e.key === "ArrowLeft"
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
  const compactBars = points.length >= 16;

  return (
    <figure className={cn("m-0", className)} aria-label={ariaLabel} data-sparse-tier={analysis.tier}>
      <div className="relative">
        <div
          ref={gridRef}
          className={cn("grid items-end border-b border-border", compactBars ? "gap-1" : "gap-2")}
          style={{ height, gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}
        >
          {points.map((p, i) => {
            const isOutlier = hasOutlierPeak && live(p) && (p.value ?? 0) > scaleCap;
            const h = p.value != null && live(p) ? (isOutlier ? PLOT : Math.max(5, Math.min(PLOT, (p.value / scaleCap) * PLOT))) : 0;
            const share = shareBase && p.value != null && p.value / shareBase >= 0.5 ? Math.round((p.value / shareBase) * 1000) / 10 : null;
            const full = `${p.label} · ${STATE_TEXT[p.state]}${p.partialLag ? "（部分来源滞后）" : ""}${p.value != null ? ` · ${format(p.value)}` : ""}${p.note ? ` · ${p.note}` : ""}`;
            const showPeakCallout = compactBars && shown(p) && p.key === maxKey && p.value != null;
            return (
              <div
                key={p.key}
                data-bar
                role={onSelectPoint ? "button" : "img"}
                tabIndex={i === active ? 0 : -1}
                onFocus={() => setCursor(i)}
                onClick={onSelectPoint ? () => onSelectPoint(p) : undefined}
                onKeyDown={(e) => onKey(e, i, p)}
                className={cn(
                  "group relative flex h-full min-w-0 flex-col items-center justify-end rounded-sm",
                  p.partialLag && p.state !== "gap" && "bg-[color-mix(in_oklab,var(--state-warning)_10%,transparent)]",
                  onSelectPoint && "cursor-pointer hover:bg-muted/40",
                )}
                title={full}
                aria-label={onSelectPoint ? `${full}，点击查看明细` : full}
              >
                {showPeakCallout && (
                  <span
                    className={cn(
                      "num pointer-events-none absolute top-0 z-10 rounded bg-background/95 px-1 text-[11px] leading-4 font-semibold whitespace-nowrap text-foreground",
                      i > points.length * 0.7 ? "right-0" : "left-0",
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
                    {p.state === "no_record" && <span className="text-muted-foreground">无记录</span>}
                    {p.state === "future" && <span className="text-muted-foreground">未到</span>}
                  </span>
                )}
                {p.state === "observed" && (
                  <span
                    className={cn(
                      "relative block w-full max-w-11 overflow-hidden rounded-t-[3px] transition-opacity group-hover:opacity-80",
                      p.highlight ? "bg-[var(--series-accent)]" : "bg-[var(--series-1)]",
                    )}
                    style={{ height: `${h}%` }}
                  >
                    {isOutlier && (
                      <span
                        aria-hidden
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
                  <span className="flex h-[3px] w-full max-w-11 items-center justify-between" aria-hidden>
                    <i className="block h-full w-[40%] rounded-full bg-muted-foreground/60" />
                    <i className="block h-full w-[40%] rounded-full bg-muted-foreground/60" />
                  </span>
                )}
                {p.state === "future" && (
                  <span className="block h-[16%] w-full max-w-11 rounded-t-[3px] border border-b-0 border-dashed border-muted-foreground/70" aria-hidden />
                )}
                {p.state === "gap" && (
                  <span
                    className="hatch flex h-[76%] w-full max-w-11 items-center justify-center rounded-t-[3px] border border-b-0 border-dashed border-muted-foreground/50"
                    aria-hidden
                  >
                    {!compactBars && (
                      <span className="rounded bg-background/90 px-0.5 text-xs text-muted-foreground [writing-mode:vertical-rl]">无数据</span>
                    )}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        {reference && reference.value > 0 && (
          <div
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[var(--series-reference)]"
            style={{ bottom: `${Math.min(PLOT, (reference.value / scaleCap) * PLOT)}%` }}
            aria-hidden
          >
            <span className="num absolute -top-2.5 right-0 rounded bg-card px-1 text-xs leading-5 text-[var(--series-reference)]">
              {reference.label}
            </span>
          </div>
        )}
      </div>
      {labelStep > 1 ? (
        <div className="relative mt-1.5 h-4 text-xs text-muted-foreground">
          {points.map((p, i) => {
            const isFirst = i === 0;
            const isLast = i === points.length - 1;
            const showLabel = isFirst || isLast || (i % labelStep === 0 && points.length - 1 - i >= Math.ceil(labelStep / 2));
            if (!showLabel) return null;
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
          className={cn("mt-1.5 grid text-center text-xs text-muted-foreground", compactBars ? "gap-1" : "gap-2")}
          style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}
        >
          {points.map((p) => (
            <span key={p.key} className={cn("num truncate", p.highlight && "font-medium text-foreground")}>
              {p.label}
            </span>
          ))}
        </div>
      )}
      {(legend || analysis.gapRanges.length > 0 || hasPartialLag) && (
        <figcaption className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {legend &&
            LEGEND.filter((l) => present.has(l.state)).map((l) => (
              <span key={l.state} className="inline-flex items-center gap-1.5">
                <i className={cn("inline-block h-2.5 w-3 rounded-[2px]", l.cls)} aria-hidden />
                {l.text}
              </span>
            ))}
          {legend && hasPartialLag && (
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2.5 w-3 rounded-[2px] border border-warning/40 bg-[color-mix(in_oklab,var(--state-warning)_16%,transparent)]" aria-hidden />
              部分来源滞后（非全缺口）
            </span>
          )}
          {legend && hasOutlierPeak && (
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block h-2.5 w-3 rounded-[2px] border border-border bg-[var(--series-1)]" aria-hidden />
              单日峰值断口标注
            </span>
          )}
          {legend && reference && reference.value > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block w-3 border-t border-dashed border-[var(--series-reference)]" aria-hidden />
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
    </figure>
  );
}

/**
 * 同一套稀疏语法给 Recharts 用：作为 <Bar shape> 画单根柱。需要 <Bar background> 提供整条带的尺寸。
 * payload.state 取 SparseState；hatchId 指向图表 <defs> 里的斜线 pattern。
 */
export function sparseBarShape(
  hatchId: string,
  colors: { solid: string; accent: string; muted: string },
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
            <rect x={p.x} y={base - 2} width={w * 0.38} height={2} rx={1} fill={colors.muted} opacity={0.6} />
            <rect x={p.x + w * 0.62} y={base - 2} width={w * 0.38} height={2} rx={1} fill={colors.muted} opacity={0.6} />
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
            y={bandTop + bandH * 0.15}
            width={w}
            height={bandH * 0.85}
            rx={2}
            fill={`url(#${hatchId})`}
            stroke={colors.muted}
            strokeOpacity={0.35}
            strokeDasharray="3 2"
          />
        );
    }
  };
}
