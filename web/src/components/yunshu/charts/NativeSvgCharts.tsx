import { PaperBar, ReadingRule, RingPaper } from "./PaperPlot";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";
import { ChartFloatingTooltip } from "./shared";

/**
 * Zero-Dependency Native SVG Chart Primitives (v2.2):
 * - 零第三方图表库依赖，纯 React + 原生 SVG 实现
 * - 100% 语义 CSS 变量（零硬编码十六进制色，通过 tools/gate/contracts/visual.mjs 与 hex.mjs）
 * - 响应式 viewBox + ResizeObserver 容器宽度自适应，完整无障碍（role="img" / aria-label / 键盘焦点与浮层提示）
 */

const SERIES_PALETTE = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;

const POSITIVE_COLOR = "var(--positive, var(--state-positive))";
const NEGATIVE_COLOR = "var(--negative, var(--state-negative))";
const WEEKDAY_HEADERS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function defaultNumberFormat(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 10000) {
    return `${(value / 10000).toFixed(abs >= 100000 ? 1 : 2)}万`;
  }
  return Number.isInteger(value) ? value.toLocaleString("zh-CN") : value.toFixed(2);
}

function formatIntegerAxis(value: number): string {
  if (!Number.isFinite(value)) return "";
  const rounded = Math.round(value);
  if (rounded === 0) return "0";
  const abs = Math.abs(rounded);
  if (abs >= 10000) {
    const w = rounded / 10000;
    return Number.isInteger(w) ? `${w}万` : `${w.toFixed(abs >= 100000 ? 0 : 1)}万`;
  }
  if (abs >= 1000) {
    const k = rounded / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return String(rounded);
}

export interface IntegerBarScale {
  readonly domainBottom: number;
  readonly domainTop: number;
  readonly ticks: readonly number[];
}

/**
 * 为计数型柱状图计算整齐的整数 Y 轴刻度（杜绝 0 / 0.5 / 1 等小数刻度）：
 * - 全零数据时返回 [0, 1]，避免重复 0 刻度重叠；
 * - 从 {1, 2, 5} × 10^k（以及 k>=1 时的 2.5 × 10^k）选最小整数步长，保证 2~5 条网格线。
 */
export function computeIntegerBarScale(
  rawMin: number,
  rawMax: number,
  maxIntervals = 4,
): IntegerBarScale {
  const safeMin = Number.isFinite(rawMin) ? Math.min(0, rawMin) : 0;
  const safeMax = Number.isFinite(rawMax) ? Math.max(0, rawMax) : 0;
  const floorMin = Math.floor(safeMin);
  const ceilMax = safeMax > 0 ? Math.ceil(safeMax) : floorMin < 0 ? 0 : 1;
  const limit = Math.max(1, Math.round(maxIntervals));

  let step = 1;
  let bottom = floorMin;
  let top = ceilMax;

  for (let exp = 0; exp < 12; exp += 1) {
    const base = 10 ** exp;
    const multipliers = exp === 0 ? [1, 2, 5] : [1, 2, 2.5, 5];
    let found = false;
    for (const m of multipliers) {
      const candidate = Math.round(m * base);
      if (candidate < 1) continue;
      const candBottom = Math.floor(floorMin / candidate) * candidate;
      const candTop = Math.ceil(ceilMax / candidate) * candidate;
      const intervals = (candTop - candBottom) / candidate;
      if (intervals >= 1 && intervals <= limit) {
        step = candidate;
        bottom = candBottom;
        top = candTop;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  const ticks: number[] = [];
  for (let v = bottom; v <= top; v += step) {
    ticks.push(v);
  }
  if (ticks.length === 0) {
    return { domainBottom: 0, domainTop: 1, ticks: [0, 1] };
  }
  return { domainBottom: bottom, domainTop: top, ticks };
}

function defaultCompactAxis(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 10000) return `${(value / 10000).toFixed(abs >= 100000 ? 0 : 1)}万`;
  if (abs >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function safeCoord(n: number, fallback = 0): number {
  return Number.isFinite(n) ? Number(n.toFixed(2)) : fallback;
}

function paletteAt(index: number): string {
  return SERIES_PALETTE[((index % SERIES_PALETTE.length) + SERIES_PALETTE.length) % SERIES_PALETTE.length]!;
}

/** 响应式容器宽度测量（SSR 环境下回退至 fallbackWidth，客户端通过 ResizeObserver 实时更新）。 */
function useContainerWidth(fallbackWidth: number): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(fallbackWidth);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 40) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 40) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return [ref, width];
}

/** 单调平滑折线路径（Fritsch-Carlson 切线限幅，避免三次贝塞尔在拐点过冲）。 */
export function buildSvgPolylinePath(
  points: readonly { x: number; y: number }[],
  smooth: boolean,
): string {
  if (points.length === 0) return "";
  const first = points[0]!;
  if (points.length === 1) return `M ${safeCoord(first.x)} ${safeCoord(first.y)}`;
  if (!smooth || points.length === 2) {
    return points
      .map((pt, idx) => `${idx === 0 ? "M" : "L"} ${safeCoord(pt.x)} ${safeCoord(pt.y)}`)
      .join(" ");
  }

  const n = points.length;
  const dx: number[] = [];
  const dy: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const dxi = p1.x - p0.x;
    const dyi = p1.y - p0.y;
    dx.push(dxi);
    dy.push(dyi);
    slopes.push(dxi === 0 ? 0 : dyi / dxi);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = slopes[0] ?? 0;
  tangents[n - 1] = slopes[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i += 1) {
    const m0 = slopes[i - 1] ?? 0;
    const m1 = slopes[i] ?? 0;
    if (m0 * m1 <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * (dx[i] ?? 1) + (dx[i - 1] ?? 1);
      const w2 = (dx[i] ?? 1) + 2 * (dx[i - 1] ?? 1);
      tangents[i] = (w1 + w2) / (w1 / m0 + w2 / m1);
    }
  }

  let d = `M ${safeCoord(first.x)} ${safeCoord(first.y)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const step = (dx[i] ?? 0) / 3;
    const cp1x = p0.x + step;
    const cp1y = p0.y + (tangents[i] ?? 0) * step;
    const cp2x = p1.x - step;
    const cp2y = p1.y - (tangents[i + 1] ?? 0) * step;
    d += ` C ${safeCoord(cp1x)} ${safeCoord(cp1y)}, ${safeCoord(cp2x)} ${safeCoord(cp2y)}, ${safeCoord(p1.x)} ${safeCoord(p1.y)}`;
  }
  return d;
}

interface TooltipRow {
  readonly label: string;
  readonly value: string;
  readonly color?: string;
}

function ChartTooltipBar({
  title,
  value,
  subtitle,
  rows,
  live = true,
  className,
}: {
  title: ReactNode;
  value?: ReactNode;
  subtitle?: ReactNode;
  rows?: readonly TooltipRow[];
  live?: boolean;
  className?: string;
}) {
  return (
    <div
      role={live ? "status" : undefined}
      aria-live={live ? "polite" : undefined}
      className={cn(
        "pointer-events-none min-w-[168px] max-w-[260px] rounded-xl border border-border/80 bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-lg backdrop-blur-md",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3 font-medium whitespace-nowrap text-foreground">
        <span className="truncate">{title}</span>
        {value != null ? <span className="num shrink-0 font-semibold">{value}</span> : null}
      </div>
      {subtitle != null ? (
        <div className="mt-0.5 truncate text-2xs text-muted-foreground">{subtitle}</div>
      ) : null}
      {rows && rows.length > 0 ? (
        <div className="mt-1 flex flex-col gap-0.5 border-t border-border/70 pt-1">
          {rows.map((row, idx) => (
            <div key={`${row.label}-${idx}`} className="flex items-center justify-between gap-3 text-2xs whitespace-nowrap">
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                {row.color ? (
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-[2px]"
                    style={{ backgroundColor: row.color }}
                  />
                ) : null}
                <span className="truncate">{row.label}</span>
              </span>
              <span className="num shrink-0 font-medium text-foreground">{row.value}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ChartEmptyState({ label, className }: { label: string; className?: string }) {
  return (
    <div
      role="img"
      aria-label={label}
      className={cn(
        "grid min-h-24 place-items-center rounded-xl border border-dashed border-border bg-muted/30 px-4 py-6 text-xs text-muted-foreground",
        className,
      )}
    >
      {label}
    </div>
  );
}

function onActivateKey(e: KeyboardEvent, handler?: () => void) {
  if (!handler) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    handler();
  }
}

export interface IsometricBar3DProps {
  x: number; y: number; width: number; height: number; fill: string;
  depth?: number; opacity?: number;
}
export function IsometricBar3D({ x, y, width, height, fill, depth = 5, opacity = 1 }: IsometricBar3DProps) {
  const solid = width >= 6 && height >= 4;
  const d = Math.min(depth, width / 3, height / 3);
  if (!solid) return <rect x={safeCoord(x)} y={safeCoord(y)} width={safeCoord(width)} height={safeCoord(height)} fill={fill} opacity={opacity} rx={2} />;
  return (
    <g opacity={opacity} filter="url(#ys-handdrawn-ink)">
      <PaperBar x={safeCoord(x)} y={safeCoord(y + d)} width={safeCoord(width - d)} height={safeCoord(height - d)} fill={fill} rx={0} />
      <path d={`M ${safeCoord(x)} ${safeCoord(y + d)} L ${safeCoord(x + d)} ${safeCoord(y)} L ${safeCoord(x + width)} ${safeCoord(y)} L ${safeCoord(x + width - d)} ${safeCoord(y + d)} Z`} fill={`color-mix(in oklab, ${fill} 78%, var(--card))`} stroke="currentColor" strokeOpacity="0.28" />
      <path d={`M ${safeCoord(x + width - d)} ${safeCoord(y + d)} L ${safeCoord(x + width)} ${safeCoord(y)} L ${safeCoord(x + width)} ${safeCoord(y + height - d)} L ${safeCoord(x + width - d)} ${safeCoord(y + height)} Z`} fill={`color-mix(in oklab, ${fill} 68%, var(--foreground))`} stroke="currentColor" strokeOpacity="0.28" />
    </g>
  );
}

// ============================================================================
// 1. NativeAreaLineChart
// ============================================================================

export interface AreaLinePoint {
  readonly label: string;
  readonly value: number | null;
  readonly secondaryValue?: number | null;
  readonly detail?: string;
}

export interface NativeAreaLineChartProps {
  data: readonly AreaLinePoint[];
  curve?: "smooth" | "linear";
  seriesLabel?: string;
  secondarySeriesLabel?: string;
  color?: string;
  secondaryColor?: string;
  height?: number;
  showArea?: boolean;
  showGrid?: boolean;
  showZeroLine?: boolean;
  formatValue?: (value: number) => string;
  formatAxisValue?: (value: number) => string;
  onPointClick?: (point: AreaLinePoint, index: number) => void;
  ariaLabel?: string;
  emptyLabel?: string;
  className?: string;
}

export function NativeAreaLineChart({
  data,
  curve = "smooth",
  seriesLabel = "主序列",
  secondarySeriesLabel = "对比序列",
  color = "var(--primary)",
  secondaryColor = "var(--chart-2)",
  height = 220,
  showArea = true,
  showGrid = true,
  showZeroLine = false,
  formatValue = defaultNumberFormat,
  formatAxisValue = defaultCompactAxis,
  onPointClick,
  ariaLabel = "面积折线图",
  emptyLabel = "暂无趋势数据",
  className,
}: NativeAreaLineChartProps) {
  const [containerRef, width] = useContainerWidth(560);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const areaGradId = useId();

  const geometry = useMemo(() => {
    const padLeft = 48;
    const padRight = 16;
    const padTop = 16;
    const padBottom = 28;
    const innerW = Math.max(40, width - padLeft - padRight);
    const innerH = Math.max(40, height - padTop - padBottom);

    const nums: number[] = [];
    for (const pt of data) {
      if (pt.value != null && Number.isFinite(pt.value)) nums.push(pt.value);
      if (pt.secondaryValue != null && Number.isFinite(pt.secondaryValue)) nums.push(pt.secondaryValue);
    }
    if (nums.length === 0) return null;

    let minVal = Math.min(...nums, showZeroLine ? 0 : Infinity);
    let maxVal = Math.max(...nums, showZeroLine ? 0 : -Infinity);
    if (!Number.isFinite(minVal)) minVal = 0;
    if (!Number.isFinite(maxVal)) maxVal = 1;
    if (minVal === maxVal) {
      const delta = Math.abs(minVal) > 0 ? Math.abs(minVal) * 0.2 : 1;
      minVal -= delta;
      maxVal += delta;
    } else {
      const pad = (maxVal - minVal) * 0.08;
      if (!showZeroLine || minVal < 0) minVal -= pad;
      maxVal += pad;
    }

    const span = maxVal - minVal || 1;
    const xAt = (idx: number) =>
      data.length <= 1 ? padLeft + innerW / 2 : padLeft + (idx / (data.length - 1)) * innerW;
    const yAt = (val: number) => padTop + innerH - ((val - minVal) / span) * innerH;
    const baseY = padTop + innerH;

    // 拆段支持 null 断点
    const primarySegments: { idx: number; x: number; y: number; value: number }[][] = [];
    const primaryPoints: ({ idx: number; x: number; y: number; value: number } | null)[] = [];
    let currentSeg: { idx: number; x: number; y: number; value: number }[] = [];

    const secondarySegments: { idx: number; x: number; y: number; value: number }[][] = [];
    const secondaryPoints: ({ idx: number; x: number; y: number; value: number } | null)[] = [];
    let currentSecSeg: { idx: number; x: number; y: number; value: number }[] = [];

    data.forEach((pt, idx) => {
      const x = xAt(idx);
      if (pt.value != null && Number.isFinite(pt.value)) {
        const mapped = { idx, x, y: yAt(pt.value), value: pt.value };
        currentSeg.push(mapped);
        primaryPoints.push(mapped);
      } else {
        if (currentSeg.length > 0) {
          primarySegments.push(currentSeg);
          currentSeg = [];
        }
        primaryPoints.push(null);
      }

      if (pt.secondaryValue != null && Number.isFinite(pt.secondaryValue)) {
        const mapped = { idx, x, y: yAt(pt.secondaryValue), value: pt.secondaryValue };
        currentSecSeg.push(mapped);
        secondaryPoints.push(mapped);
      } else {
        if (currentSecSeg.length > 0) {
          secondarySegments.push(currentSecSeg);
          currentSecSeg = [];
        }
        secondaryPoints.push(null);
      }
    });
    if (currentSeg.length > 0) primarySegments.push(currentSeg);
    if (currentSecSeg.length > 0) secondarySegments.push(currentSecSeg);

    const smooth = curve === "smooth";
    const primaryPaths = primarySegments.map((seg) => {
      const line = buildSvgPolylinePath(seg, smooth);
      const first = seg[0]!;
      const last = seg[seg.length - 1]!;
      const area =
        seg.length >= 2
          ? `${line} L ${safeCoord(last.x)} ${safeCoord(baseY)} L ${safeCoord(first.x)} ${safeCoord(baseY)} Z`
          : "";
      return { line, area };
    });

    const secondaryPaths = secondarySegments.map((seg) => buildSvgPolylinePath(seg, smooth));

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const value = minVal + span * t;
      return { value, y: yAt(value) };
    });

    const maxXLabels = Math.max(2, Math.floor(innerW / 76));
    const stepX = Math.max(1, Math.ceil(data.length / maxXLabels));
    const xTicks: { idx: number; x: number; label: string }[] = [];
    for (let i = 0; i < data.length; i += stepX) {
      xTicks.push({ idx: i, x: xAt(i), label: data[i]!.label });
    }
    if (data.length > 1 && xTicks[xTicks.length - 1]?.idx !== data.length - 1) {
      xTicks.push({ idx: data.length - 1, x: xAt(data.length - 1), label: data[data.length - 1]!.label });
    }

    const zeroY = minVal <= 0 && maxVal >= 0 ? yAt(0) : null;

    return {
      padLeft,
      padRight,
      padTop,
      padBottom,
      innerW,
      innerH,
      baseY,
      primaryPaths,
      secondaryPaths,
      primaryPoints,
      secondaryPoints,
      yTicks,
      xTicks,
      zeroY,
      xAt,
    };
  }, [data, width, height, curve, showZeroLine]);

  if (!geometry || data.length === 0) {
    return <ChartEmptyState label={emptyLabel} className={className} />;
  }

  const activeDatum = activeIdx != null ? data[activeIdx] ?? null : null;
  const activePrimary = activeIdx != null ? geometry.primaryPoints[activeIdx] ?? null : null;
  const activeSecondary = activeIdx != null ? geometry.secondaryPoints[activeIdx] ?? null : null;
  const hitWidth = Math.max(12, geometry.innerW / Math.max(1, data.length));

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      {activeDatum && activeIdx != null ? (
        <ChartFloatingTooltip
          x={geometry.xAt(activeIdx)}
          y={activePrimary?.y ?? activeSecondary?.y ?? geometry.padTop + geometry.innerH / 2}
          containerWidth={width}
          containerHeight={height}
          placement="auto"
          estimatedWidth={210}
          estimatedHeight={96}
          data-testid="native-area-tooltip"
        >
          <ChartTooltipBar
            title={activeDatum.label}
            value={
              activeDatum.secondaryValue == null
                ? activeDatum.value != null
                  ? formatValue(activeDatum.value)
                  : "—"
                : undefined
            }
            subtitle={activeDatum.detail}
            live={false}
            rows={
              activeDatum.secondaryValue != null
                ? [
                    {
                      label: seriesLabel,
                      value: activeDatum.value != null ? formatValue(activeDatum.value) : "—",
                      color,
                    },
                    {
                      label: secondarySeriesLabel,
                      value: formatValue(activeDatum.secondaryValue),
                      color: secondaryColor,
                    },
                  ]
                : undefined
            }
          />
        </ChartFloatingTooltip>
      ) : null}

      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${width} ${height}`}
        className="block h-auto w-full overflow-visible"
        onMouseLeave={() => setActiveIdx(null)}
      >
        <defs>
          <pattern id={`${areaGradId}-hatch`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(38)">
            <path d="M0 0V6" stroke={color} strokeOpacity={0.18} strokeWidth="1" />
          </pattern>
        </defs>

        {/* 水平网格与 Y 轴刻度 */}
        {geometry.yTicks.map((tick, idx) => (
          <g key={idx}>
            {showGrid ? (
              <line
                x1={geometry.padLeft}
                x2={width - geometry.padRight}
                y1={safeCoord(tick.y)}
                y2={safeCoord(tick.y)}
                stroke="var(--border)"
                strokeDasharray={idx === 0 ? undefined : "3 3"}
              />
            ) : null}
            <text
              x={geometry.padLeft - 8}
              y={safeCoord(tick.y + 3.5)}
              textAnchor="end"
              fill="var(--muted-foreground)"
              fontSize={11}
              className="num"
            >
              {formatAxisValue(tick.value)}
            </text>
          </g>
        ))}

        {/* 零轴参考线 */}
        {showZeroLine && geometry.zeroY != null ? (
          <line
            x1={geometry.padLeft}
            x2={width - geometry.padRight}
            y1={safeCoord(geometry.zeroY)}
            y2={safeCoord(geometry.zeroY)}
            stroke="var(--muted-foreground)"
            strokeOpacity={0.5}
            strokeDasharray="4 3"
          />
        ) : null}

        {/* 面积填充 */}
        {showArea
          ? geometry.primaryPaths.map((seg, idx) =>
              seg.area ? (
                <path key={`area-${idx}`} d={seg.area} fill={`url(#${areaGradId}-hatch)`} />
              ) : null,
            )
          : null}

        {/* 对比折线 */}
        {geometry.secondaryPaths.map((d, idx) =>
          d ? (
            <path
              key={`sec-${idx}`}
              d={d}
              fill="none"
              stroke={secondaryColor}
              strokeWidth={1.75}
              strokeDasharray="4 3"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#ys-handdrawn-ink)"
            />
          ) : null,
        )}

        {/* 主折线 */}
        {geometry.primaryPaths.map((seg, idx) =>
          seg.line ? (
            <path
              key={`line-${idx}`}
              d={seg.line}
              fill="none"
              stroke={color}
              strokeWidth={2.25}
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#ys-handdrawn-ink)"
            />
          ) : null,
        )}

        {/* 悬停参考线与锚点 */}
        {activeIdx != null ? (
          <ReadingRule x={safeCoord(geometry.xAt(activeIdx))} top={geometry.padTop} bottom={geometry.baseY} color={color} />
        ) : null}
        {activeSecondary ? (
          <circle
            cx={safeCoord(activeSecondary.x)}
            cy={safeCoord(activeSecondary.y)}
            r={4}
            fill="var(--card)"
            stroke={secondaryColor}
            strokeWidth={2}
          />
        ) : null}
        {activePrimary ? (
          <circle
            cx={safeCoord(activePrimary.x)}
            cy={safeCoord(activePrimary.y)}
            r={4.5}
            fill="var(--card)"
            stroke={color}
            strokeWidth={2.5}
          />
        ) : null}

        {/* X 轴标签 */}
        {geometry.xTicks.map((tick) => (
          <text
            key={tick.idx}
            x={safeCoord(tick.x)}
            y={height - 8}
            textAnchor="middle"
            fill="var(--muted-foreground)"
            fontSize={11}
          >
            {tick.label}
          </text>
        ))}

        {/* 透明交互热区（支持鼠标悬停、键盘焦点与点击） */}
        {data.map((pt, idx) => {
          const cx = geometry.xAt(idx);
          const rx = Math.max(geometry.padLeft, cx - hitWidth / 2);
          const rw = Math.min(width - geometry.padRight - rx, hitWidth);
          return (
            <rect
              key={`hit-${idx}`}
              x={safeCoord(rx)}
              y={geometry.padTop}
              width={safeCoord(Math.max(4, rw))}
              height={geometry.innerH}
              fill="transparent"
              className="cursor-pointer"
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => onPointClick?.(pt, idx)}
            />
          );
        })}
      </svg>
    </div>
  );
}

// ============================================================================
// 2. NativeBarChart
// ============================================================================

export interface BarDatum {
  readonly id?: string;
  readonly label: string;
  readonly value: number;
  readonly color?: string;
  readonly subtitle?: string;
}

export interface NativeBarChartProps {
  data: readonly BarDatum[];
  orientation?: "vertical" | "horizontal";
  height?: number;
  color?: string;
  negativeColor?: string;
  showPeakBadge?: boolean;
  /** 峰值截断压缩阈值：当最大值 >= breakAxisRatio * 非零中位数时启用断轴压缩与峰值徽标，默认 2.8 */
  breakAxisRatio?: number;
  /** 计数型柱状图强制使用整数 Y 轴刻度（避免 0 / 0.5 / 1 等小数刻度） */
  integerTicks?: boolean;
  selectedId?: string | null;
  formatValue?: (value: number) => string;
  onBarClick?: (item: BarDatum, index: number) => void;
  ariaLabel?: string;
  emptyLabel?: string;
  /** 仅用于测试/预设初始悬停柱索引，默认 null。 */
  initialHoverIndex?: number | null;
  className?: string;
}

export function NativeBarChart({
  data,
  orientation = "vertical",
  height = 220,
  color = "var(--chart-1)",
  negativeColor = NEGATIVE_COLOR,
  showPeakBadge = true,
  breakAxisRatio = 2.8,
  integerTicks = false,
  selectedId = null,
  formatValue = defaultNumberFormat,
  onBarClick,
  ariaLabel = "柱状图",
  emptyLabel = "暂无柱状图数据",
  initialHoverIndex = null,
  className,
}: NativeBarChartProps) {
  const [containerRef, width] = useContainerWidth(560);
  const [hoverIdx, setHoverIdx] = useState<number | null>(initialHoverIndex);

  const stats = useMemo(() => {
    if (data.length === 0) return null;
    const absVals = data.map((d) => Math.abs(d.value)).filter((v) => Number.isFinite(v));
    const maxAbs = Math.max(...absVals, 0);
    const nonZeroSorted = absVals.filter((v) => v > 0).sort((a, b) => a - b);
    const median =
      nonZeroSorted.length > 0
        ? nonZeroSorted[Math.floor(nonZeroSorted.length / 2)]!
        : 0;

    let peakIdx = -1;
    for (let i = 0; i < data.length; i += 1) {
      if (Math.abs(data[i]!.value) === maxAbs && maxAbs > 0) {
        peakIdx = i;
        break;
      }
    }

    const secondMax =
      nonZeroSorted.length >= 2 ? nonZeroSorted[nonZeroSorted.length - 2]! : maxAbs;
    const hasAxisBreak =
      nonZeroSorted.length >= 3 &&
      median > 0 &&
      maxAbs >= median * breakAxisRatio &&
      maxAbs > secondMax * 1.6;
    const compressedCap = hasAxisBreak ? secondMax * 1.28 : maxAbs || 1;

    return { maxAbs, peakIdx, hasAxisBreak, compressedCap };
  }, [data, breakAxisRatio]);

  if (!stats || data.length === 0) {
    return <ChartEmptyState label={emptyLabel} className={className} />;
  }

  const activeDatum = hoverIdx != null ? data[hoverIdx] ?? null : null;
  const peakDatum = stats.peakIdx >= 0 ? data[stats.peakIdx] ?? null : null;

  if (orientation === "horizontal") {
    const rowH = 30;
    const padTop = 8;
    const padBottom = 8;
    const labelW = Math.min(116, Math.round(width * 0.28));
    const valueW = 74;
    const barAreaW = Math.max(40, width - labelW - valueW - 12);
    const svgH = Math.max(height, padTop + padBottom + data.length * rowH);

    const activeBarEndX =
      activeDatum != null
        ? labelW +
          Math.max(
            Math.abs(activeDatum.value) > 0 ? 3 : 0,
            Math.min(1, Math.abs(activeDatum.value) / (stats.compressedCap || 1)) * barAreaW,
          )
        : labelW;

    return (
      <div ref={containerRef} className={cn("relative w-full", className)}>
        {showPeakBadge && peakDatum ? (
          <div className="mb-1.5 flex min-h-6 flex-wrap items-center justify-between gap-2">
            <span
              data-testid="bar-peak-badge"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/70 px-2 py-0.5 text-2xs font-medium text-foreground"
            >
              <span>峰值 {peakDatum.label}</span>
              <span className="num text-primary">{formatValue(peakDatum.value)}</span>
              {stats.hasAxisBreak ? <span className="text-muted-foreground">· 断轴压缩</span> : null}
            </span>
          </div>
        ) : null}

        <div className="relative">
          {activeDatum && hoverIdx != null ? (
            <ChartFloatingTooltip
              x={activeBarEndX}
              y={padTop + hoverIdx * rowH + rowH / 2}
              containerWidth={width}
              containerHeight={svgH}
              placement="auto"
              estimatedWidth={196}
              estimatedHeight={76}
              data-testid="native-bar-tooltip"
            >
              <ChartTooltipBar
                title={activeDatum.label}
                value={formatValue(activeDatum.value)}
                subtitle={activeDatum.subtitle}
                live={false}
              />
            </ChartFloatingTooltip>
          ) : null}

          <svg
            role="img"
            aria-label={ariaLabel}
            viewBox={`0 0 ${width} ${svgH}`}
            className="block h-auto w-full"
            onMouseLeave={() => setHoverIdx(null)}
          >
          {data.map((item, idx) => {
            const y = padTop + idx * rowH;
            const absVal = Math.abs(item.value);
            const isBroken = stats.hasAxisBreak && absVal > stats.compressedCap;
            const ratio = Math.min(1, absVal / (stats.compressedCap || 1));
            const barW = Math.max(absVal > 0 ? 3 : 0, ratio * barAreaW);
            const fill = item.color ?? (item.value < 0 ? negativeColor : color);
            const isDimmed =
              (hoverIdx != null && hoverIdx !== idx) ||
              (selectedId != null && (item.id ?? item.label) !== selectedId);

            return (
              <g
                key={item.id ?? `${item.label}-${idx}`}
                className="cursor-pointer"
                opacity={isDimmed ? 0.48 : 1}
                onMouseEnter={() => setHoverIdx(idx)}
                onClick={() => onBarClick?.(item, idx)}
              >
                <text
                  x={labelW - 8}
                  y={safeCoord(y + 18)}
                  textAnchor="end"
                  fill="var(--foreground)"
                  className="text-2xs"
                >
                  {item.label.length > 8 ? `${item.label.slice(0, 7)}…` : item.label}
                </text>
                <rect
                  x={labelW}
                  y={safeCoord(y + 6)}
                  width={safeCoord(barAreaW)}
                  height={16}
                  rx={4}
                  fill="var(--muted)"
                  fillOpacity={0.55}
                />
                <PaperBar
                  x={labelW}
                  y={safeCoord(y + 6)}
                  width={safeCoord(barW)}
                  height={16}
                  rx={4}
                  fill={fill}
                />
                {isBroken ? (
                  <path
                    d={`M ${safeCoord(labelW + barW - 14)} ${safeCoord(y + 5)} l 4 6 l -4 6 l 4 6`}
                    fill="none"
                    stroke="var(--card)"
                    strokeWidth={2}
                  />
                ) : null}
                <text
                  x={safeCoord(labelW + barAreaW + 8)}
                  y={safeCoord(y + 18)}
                  textAnchor="start"
                  fill="var(--muted-foreground)"
                  className="num text-2xs"
                >
                  {formatValue(item.value)}
                </text>
              </g>
            );
          })}
          </svg>
        </div>
      </div>
    );
  }

  // Vertical bars
  const padLeft = 44;
  const padRight = 14;
  const padTop = 20;
  const padBottom = 28;
  const innerW = Math.max(40, width - padLeft - padRight);
  const innerH = Math.max(40, height - padTop - padBottom);
  const hasNeg = data.some((d) => d.value < 0);
  const hasPos = data.some((d) => d.value > 0);
  const effectiveCap =
    integerTicks && stats.hasAxisBreak
      ? Math.max(1, Math.ceil(stats.compressedCap))
      : stats.compressedCap;
  const maxPos = Math.max(0, ...data.map((d) => Math.min(d.value, effectiveCap)));
  const minNeg = Math.min(0, ...data.map((d) => Math.max(d.value, -effectiveCap)));
  const intScale = integerTicks ? computeIntegerBarScale(minNeg, maxPos) : null;
  const domainTop = intScale ? intScale.domainTop : hasPos ? Math.max(maxPos, 1) : 0;
  const domainBottom = intScale ? intScale.domainBottom : hasNeg ? Math.min(minNeg, -1) : 0;
  const domainSpan = domainTop - domainBottom || 1;
  const yTicks = intScale
    ? intScale.ticks
    : domainTop === domainBottom
      ? [domainBottom]
      : [domainBottom, (domainBottom + domainTop) / 2, domainTop];
  const yAt = (v: number) => padTop + ((domainTop - v) / domainSpan) * innerH;
  const zeroY = yAt(0);
  const slotW = innerW / data.length;
  const barW = Math.max(6, Math.min(36, slotW * 0.62));

  const activeBarAnchorX =
    hoverIdx != null ? padLeft + hoverIdx * slotW + slotW / 2 : padLeft;
  const activeBarAnchorY =
    activeDatum != null
      ? Math.min(zeroY, yAt(Math.max(-effectiveCap, Math.min(effectiveCap, activeDatum.value))))
      : zeroY;

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      {showPeakBadge && peakDatum ? (
        <div className="mb-1.5 flex min-h-6 flex-wrap items-center justify-between gap-2">
          <span
            data-testid="bar-peak-badge"
            className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/70 px-2 py-0.5 text-2xs font-medium text-foreground"
          >
            <span>峰值 {peakDatum.label}</span>
            <span className="num text-primary">{formatValue(peakDatum.value)}</span>
            {stats.hasAxisBreak ? <span className="text-muted-foreground">· 断轴压缩</span> : null}
          </span>
        </div>
      ) : null}

      <div className="relative">
        {activeDatum && hoverIdx != null ? (
          <ChartFloatingTooltip
            x={activeBarAnchorX}
            y={activeBarAnchorY}
            containerWidth={width}
            containerHeight={height}
            placement="top"
            estimatedWidth={190}
            estimatedHeight={76}
            data-testid="native-bar-tooltip"
          >
            <ChartTooltipBar
              title={activeDatum.label}
              value={formatValue(activeDatum.value)}
              subtitle={activeDatum.subtitle}
              live={false}
            />
          </ChartFloatingTooltip>
        ) : null}

        <svg
          role="img"
          aria-label={ariaLabel}
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full overflow-visible"
          onMouseLeave={() => setHoverIdx(null)}
        >
        {/* 水平参考线 */}
        {yTicks.map((tick, idx) => {
          const y = yAt(tick);
          return (
            <g key={`${tick}-${idx}`}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={safeCoord(y)}
                y2={safeCoord(y)}
                stroke="var(--border)"
                strokeDasharray={tick === 0 ? undefined : "3 3"}
              />
              <text
                x={padLeft - 6}
                y={safeCoord(y + 3.5)}
                textAnchor="end"
                fill="var(--muted-foreground)"
                fontSize={11}
                data-axis="y-tick"
                className="num"
              >
                {integerTicks ? formatIntegerAxis(tick) : defaultCompactAxis(tick)}
              </text>
            </g>
          );
        })}

        {data.map((item, idx) => {
          const clamped = Math.max(-effectiveCap, Math.min(effectiveCap, item.value));
          const isBroken = stats.hasAxisBreak && Math.abs(item.value) > effectiveCap;
          const x = padLeft + idx * slotW + (slotW - barW) / 2;
          const valY = yAt(clamped);
          const barY = Math.min(zeroY, valY);
          const barH = Math.max(item.value !== 0 ? 2 : 0, Math.abs(valY - zeroY));
          const fill = item.color ?? (item.value < 0 ? negativeColor : color);
          const isDimmed =
            (hoverIdx != null && hoverIdx !== idx) ||
            (selectedId != null && (item.id ?? item.label) !== selectedId);
          const isPeak = idx === stats.peakIdx;

          return (
            <g
              key={item.id ?? `${item.label}-${idx}`}
              className="cursor-pointer"
              opacity={isDimmed ? 0.45 : 1}
              onMouseEnter={() => setHoverIdx(idx)}
              onClick={() => onBarClick?.(item, idx)}
            >
              <rect
                x={safeCoord(padLeft + idx * slotW)}
                y={padTop}
                width={safeCoord(slotW)}
                height={innerH}
                fill={hoverIdx === idx ? "var(--muted)" : "transparent"}
                fillOpacity={hoverIdx === idx ? 0.35 : 0}
              />
              {barH > 0 ? (
                <IsometricBar3D
                  x={x}
                  y={barY}
                  width={barW}
                  height={barH}
                  fill={fill}
                  depth={5}
                />
              ) : null}
              {isBroken ? (
                <path
                  d={`M ${safeCoord(x - 1)} ${safeCoord(barY + 11)} l ${safeCoord(barW / 3)} -3 l ${safeCoord(barW / 3)} 5 l ${safeCoord(barW / 3 + 2)} -3`}
                  fill="none"
                  stroke="var(--card)"
                  strokeWidth={2.2}
                />
              ) : null}
              {showPeakBadge && isPeak ? (
                <circle
                  cx={safeCoord(x + barW / 2)}
                  cy={safeCoord(Math.max(8, barY - 6))}
                  r={3}
                  fill={fill}
                />
              ) : null}
              <text
                x={safeCoord(x + barW / 2)}
                y={height - 8}
                textAnchor="middle"
                fill="var(--muted-foreground)"
                fontSize={11}
              >
                {item.label}
              </text>
            </g>
          );
        })}
        </svg>
      </div>
    </div>
  );
}

// ============================================================================
// 3. NativeStackedBar
// ============================================================================

export interface StackedBarSegment {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly color?: string;
  readonly detail?: string;
}

export interface NativeStackedBarProps {
  segments: readonly StackedBarSegment[];
  height?: number;
  interactiveFilter?: boolean;
  selectedId?: string | null;
  onToggleSegment?: (id: string, nextHiddenIds: readonly string[]) => void;
  onSelectSegment?: (segment: StackedBarSegment) => void;
  formatValue?: (value: number) => string;
  ariaLabel?: string;
  emptyLabel?: string;
  className?: string;
}

export function NativeStackedBar({
  segments,
  height = 18,
  interactiveFilter = true,
  selectedId = null,
  onToggleSegment,
  onSelectSegment,
  formatValue = defaultNumberFormat,
  ariaLabel = "比例堆叠条",
  emptyLabel = "暂无占比数据",
  className,
}: NativeStackedBarProps) {
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const clipId = useId();

  const positiveSegments = useMemo(
    () => segments.filter((s) => Number.isFinite(s.value) && s.value > 0),
    [segments],
  );

  const visibleSegments = useMemo(
    () => positiveSegments.filter((s) => !hiddenIds.includes(s.id)),
    [positiveSegments, hiddenIds],
  );

  const total = useMemo(
    () => visibleSegments.reduce((sum, s) => sum + s.value, 0),
    [visibleSegments],
  );

  if (positiveSegments.length === 0) {
    return <ChartEmptyState label={emptyLabel} className={className} />;
  }

  const toggleVisibility = (id: string) => {
    if (!interactiveFilter) return;
    const isHidden = hiddenIds.includes(id);
    // 防止全部隐藏导致空白：仅剩 1 项可见时允许重置
    const next = isHidden
      ? hiddenIds.filter((item) => item !== id)
      : visibleSegments.length <= 1
        ? []
        : [...hiddenIds, id];
    setHiddenIds(next);
    onToggleSegment?.(id, next);
  };

  const vbWidth = 400;
  let runningX = 0;
  const laidOutSegments = visibleSegments.map((seg, idx) => {
    const w = total > 0 ? (seg.value / total) * vbWidth : 0;
    const x = runningX;
    runningX += w;
    const xPct = total > 0 ? ((x + w / 2) / vbWidth) * 100 : 50;
    return { seg, idx, x, w, xPct };
  });
  const hoveredLayout = laidOutSegments.find((item) => item.seg.id === hoverId) ?? null;

  return (
    <div className={cn("flex w-full flex-col gap-2", className)}>
      <div className="relative">
        {hoveredLayout ? (
          <ChartFloatingTooltip
            xPct={hoveredLayout.xPct}
            aboveContainer
            edgePadding={0}
            data-testid="native-stacked-bar-tooltip"
          >
            <ChartTooltipBar
              title={hoveredLayout.seg.label}
              value={`${formatValue(hoveredLayout.seg.value)} (${total > 0 ? ((hoveredLayout.seg.value / total) * 100).toFixed(1) : "0.0"}%)`}
              subtitle={hoveredLayout.seg.detail}
              live={false}
            />
          </ChartFloatingTooltip>
        ) : null}

        <svg
          role="img"
          aria-label={ariaLabel}
          viewBox={`0 0 ${vbWidth} ${height}`}
          preserveAspectRatio="none"
          className="block w-full overflow-hidden rounded-full"
          style={{ height }}
          onMouseLeave={() => setHoverId(null)}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={0} y={0} width={vbWidth} height={height} rx={height / 2} />
            </clipPath>
          </defs>
          <rect x={0} y={0} width={vbWidth} height={height} rx={height / 2} fill="var(--muted)" />
          <g clipPath={`url(#${clipId})`}>
            {laidOutSegments.map(({ seg, idx, x, w }) => {
              const fill = seg.color ?? paletteAt(idx);
              const isDimmed =
                (hoverId != null && hoverId !== seg.id) ||
                (selectedId != null && selectedId !== seg.id);
              return (
                <rect
                  key={seg.id}
                  x={safeCoord(x)}
                  y={0}
                  width={safeCoord(Math.max(0, w - (idx < visibleSegments.length - 1 ? 1.5 : 0)))}
                  height={height}
                  fill={fill}
                  opacity={isDimmed ? 0.45 : 1}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoverId(seg.id)}
                  onClick={() => onSelectSegment?.(seg)}
                />
              );
            })}
          </g>
        </svg>
      </div>

      {/* 可交互图例筛选条 */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="分段图例筛选">
        {positiveSegments.map((seg, idx) => {
          const isHidden = hiddenIds.includes(seg.id);
          const pct = !isHidden && total > 0 ? ((seg.value / total) * 100).toFixed(1) : "0.0";
          const fill = seg.color ?? paletteAt(idx);
          return (
            <button
              key={seg.id}
              type="button"
              aria-pressed={!isHidden}
              onClick={() => {
                toggleVisibility(seg.id);
                if (!interactiveFilter) onSelectSegment?.(seg);
              }}
              onMouseEnter={() => !isHidden && setHoverId(seg.id)}
              onMouseLeave={() => setHoverId((cur) => (cur === seg.id ? null : cur))}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-2xs transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isHidden ? "bg-muted/40 text-muted-foreground line-through opacity-50" : "bg-card text-foreground hover:bg-accent",
              )}
            >
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: fill }}
              />
              <span>{seg.label}</span>
              <span className="num text-muted-foreground">{pct}%</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ============================================================================
// 4. NativeWaterfallChart
// ============================================================================

export interface WaterfallStep {
  readonly id?: string;
  readonly label: string;
  /** 金额：income 为正，outflow 可传正或负（自动按流出向下扣减），net/subtotal 若未给则自动汇总当前结余 */
  readonly amount: number;
  readonly kind: "income" | "outflow" | "subtotal" | "net";
  readonly color?: string;
  readonly detail?: string;
}

export interface NativeWaterfallChartProps {
  steps: readonly WaterfallStep[];
  height?: number;
  formatValue?: (value: number) => string;
  onStepClick?: (step: WaterfallStep, index: number) => void;
  ariaLabel?: string;
  emptyLabel?: string;
  className?: string;
}

export function NativeWaterfallChart({
  steps,
  height = 240,
  formatValue = defaultNumberFormat,
  onStepClick,
  ariaLabel = "月度现金流瀑布图",
  emptyLabel = "暂无现金流瀑布数据",
  className,
}: NativeWaterfallChartProps) {
  const [containerRef, width] = useContainerWidth(580);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const computed = useMemo(() => {
    if (steps.length === 0) return null;
    let running = 0;
    const bars: {
      step: WaterfallStep;
      index: number;
      start: number;
      end: number;
      delta: number;
      fill: string;
    }[] = [];

    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i]!;
      if (step.kind === "net" || step.kind === "subtotal") {
        const end = Number.isFinite(step.amount) && step.amount !== 0 ? step.amount : running;
        bars.push({
          step,
          index: i,
          start: 0,
          end,
          delta: end,
          fill: step.color ?? (end >= 0 ? "var(--primary)" : NEGATIVE_COLOR),
        });
        running = end;
      } else if (step.kind === "outflow") {
        const delta = -Math.abs(step.amount);
        const start = running;
        const end = running + delta;
        bars.push({
          step,
          index: i,
          start,
          end,
          delta,
          fill: step.color ?? NEGATIVE_COLOR,
        });
        running = end;
      } else {
        const delta = Math.abs(step.amount);
        const start = running;
        const end = running + delta;
        bars.push({
          step,
          index: i,
          start,
          end,
          delta,
          fill: step.color ?? POSITIVE_COLOR,
        });
        running = end;
      }
    }

    let minVal = 0;
    let maxVal = 0;
    for (const b of bars) {
      minVal = Math.min(minVal, b.start, b.end);
      maxVal = Math.max(maxVal, b.start, b.end);
    }
    if (minVal === maxVal) maxVal = 1;
    const pad = (maxVal - minVal) * 0.1;
    maxVal += pad;
    if (minVal < 0) minVal -= pad;

    return { bars, minVal, maxVal };
  }, [steps]);

  if (!computed || steps.length === 0) {
    return <ChartEmptyState label={emptyLabel} className={className} />;
  }

  const padLeft = 50;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 30;
  const innerW = Math.max(40, width - padLeft - padRight);
  const innerH = Math.max(40, height - padTop - padBottom);
  const span = computed.maxVal - computed.minVal || 1;
  const yAt = (v: number) => padTop + ((computed.maxVal - v) / span) * innerH;
  const zeroY = yAt(0);
  const slotW = innerW / computed.bars.length;
  const barW = Math.max(10, Math.min(44, slotW * 0.58));

  const activeBar = hoverIdx != null ? computed.bars[hoverIdx] ?? null : null;

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      {activeBar && hoverIdx != null ? (
        <ChartFloatingTooltip
          x={padLeft + hoverIdx * slotW + slotW / 2}
          y={Math.min(yAt(activeBar.start), yAt(activeBar.end))}
          containerWidth={width}
          containerHeight={height}
          placement="top"
          estimatedWidth={204}
          estimatedHeight={80}
          data-testid="native-waterfall-tooltip"
        >
          <ChartTooltipBar
            title={activeBar.step.label}
            value={formatValue(activeBar.delta)}
            subtitle={
              activeBar.step.detail ??
              `结余定位：${formatValue(activeBar.end)}`
            }
            live={false}
          />
        </ChartFloatingTooltip>
      ) : null}

      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${width} ${height}`}
        className="block h-auto w-full overflow-visible"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {/* 零线与刻度 */}
        {[computed.minVal, 0, computed.maxVal].map((v, idx) => {
          const y = yAt(v);
          return (
            <g key={idx}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={safeCoord(y)}
                y2={safeCoord(y)}
                stroke={v === 0 ? "var(--muted-foreground)" : "var(--border)"}
                strokeOpacity={v === 0 ? 0.55 : 1}
                strokeDasharray={v === 0 ? undefined : "3 3"}
              />
              <text
                x={padLeft - 6}
                y={safeCoord(y + 3.5)}
                textAnchor="end"
                fill="var(--muted-foreground)"
                fontSize={11}
                className="num"
              >
                {defaultCompactAxis(v)}
              </text>
            </g>
          );
        })}

        {/* 步骤间虚线连接器 */}
        {computed.bars.slice(0, -1).map((bar, idx) => {
          const next = computed.bars[idx + 1]!;
          const x1 = padLeft + idx * slotW + (slotW + barW) / 2;
          const x2 = padLeft + (idx + 1) * slotW + (slotW - barW) / 2;
          const connY = yAt(bar.end);
          return (
            <line
              key={`conn-${idx}`}
              x1={safeCoord(x1)}
              x2={safeCoord(x2)}
              y1={safeCoord(connY)}
              y2={safeCoord(connY)}
              stroke="var(--border)"
              strokeDasharray="2 2"
              opacity={next.step.kind === "net" ? 0.75 : 0.9}
            />
          );
        })}

        {/* 瀑布柱体 */}
        {computed.bars.map((bar, idx) => {
          const x = padLeft + idx * slotW + (slotW - barW) / 2;
          const yStart = yAt(bar.start);
          const yEnd = yAt(bar.end);
          const topY = Math.min(yStart, yEnd);
          const h = Math.max(2, Math.abs(yEnd - yStart));
          const isDimmed = hoverIdx != null && hoverIdx !== idx;
          return (
            <g
              key={bar.step.id ?? `${bar.step.label}-${idx}`}
              className="cursor-pointer"
              opacity={isDimmed ? 0.48 : 1}
              onMouseEnter={() => setHoverIdx(idx)}
              onClick={() => onStepClick?.(bar.step, idx)}
            >
              <rect
                x={safeCoord(padLeft + idx * slotW)}
                y={padTop}
                width={safeCoord(slotW)}
                height={innerH}
                fill={hoverIdx === idx ? "var(--muted)" : "transparent"}
                fillOpacity={hoverIdx === idx ? 0.35 : 0}
              />
              <rect
                x={safeCoord(x)}
                y={safeCoord(topY)}
                width={safeCoord(barW)}
                height={safeCoord(h)}
                rx={4}
                fill={bar.fill}
              />
              <text
                x={safeCoord(x + barW / 2)}
                y={safeCoord(Math.max(10, topY - 4))}
                textAnchor="middle"
                fill="var(--muted-foreground)"
                fontSize={11}
                className="num"
              >
                {defaultCompactAxis(bar.delta)}
              </text>
              <text
                x={safeCoord(x + barW / 2)}
                y={height - 8}
                textAnchor="middle"
                fill="var(--foreground)"
                fontSize={11}
              >
                {bar.step.label}
              </text>
            </g>
          );
        })}

        {/* 零基线重描防遮挡 */}
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={safeCoord(zeroY)}
          y2={safeCoord(zeroY)}
          stroke="var(--border)"
        />
      </svg>
    </div>
  );
}

// ============================================================================
// 5. NativeDonutChart
// ============================================================================

export interface DonutSegment {
  readonly id?: string;
  readonly label: string;
  readonly value: number;
  readonly color?: string;
}

export interface NativeDonutChartProps {
  segments: readonly DonutSegment[];
  size?: number;
  thickness?: number;
  centerLabel?: ReactNode;
  centerValue?: ReactNode;
  centerSublabel?: ReactNode;
  showLegend?: boolean;
  formatValue?: (value: number) => string;
  onSegmentClick?: (segment: DonutSegment, index: number) => void;
  ariaLabel?: string;
  emptyLabel?: string;
  className?: string;
}

export function NativeDonutChart({
  segments,
  size = 168,
  thickness = 18,
  centerLabel,
  centerValue,
  centerSublabel,
  showLegend = true,
  formatValue = defaultNumberFormat,
  onSegmentClick,
  ariaLabel = "环形占比图",
  emptyLabel = "暂无分布数据",
  className,
}: NativeDonutChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const positive = useMemo(
    () => segments.filter((s) => Number.isFinite(s.value) && s.value > 0),
    [segments],
  );
  const total = useMemo(() => positive.reduce((sum, s) => sum + s.value, 0), [positive]);

  if (positive.length === 0 || total <= 0) {
    return <ChartEmptyState label={emptyLabel} className={className} />;
  }

  const cx = size / 2;
  const cy = size / 2;
  const radius = Math.max(12, size / 2 - thickness / 2 - 4);
  const circumference = 2 * Math.PI * radius;
  const activeSeg = hoverIdx != null ? positive[hoverIdx] ?? null : null;

  let offsetAcc = 0;

  return (
    <div className={cn("flex flex-col items-center gap-3 sm:flex-row sm:items-center", className)}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg
          role="img"
          aria-label={ariaLabel}
          viewBox={`0 0 ${size} ${size}`}
          className="block size-full"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <RingPaper x={cx} y={cy} radius={radius} thickness={thickness} />
          <circle
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            stroke="var(--muted)"
            strokeWidth={thickness}
          />
          {positive.map((seg, idx) => {
            const fraction = seg.value / total;
            const arcLen = Math.max(0, fraction * circumference - (positive.length > 1 ? 2 : 0));
            const dashOffset = -offsetAcc;
            offsetAcc += fraction * circumference;
            const strokeColor = seg.color ?? paletteAt(idx);
            const isHovered = hoverIdx === idx;
            const isDimmed = hoverIdx != null && hoverIdx !== idx;

            return (
              <circle
                key={seg.id ?? `${seg.label}-${idx}`}
                cx={cx}
                cy={cy}
                r={radius}
                fill="none"
                stroke={strokeColor}
                strokeWidth={isHovered ? thickness + 2.5 : thickness}
                strokeDasharray={`${safeCoord(arcLen)} ${safeCoord(circumference)}`}
                strokeDashoffset={safeCoord(dashOffset)}
                transform={`translate(${isHovered ? 3 * Math.sin((arcLen / 2 - dashOffset) / radius) : 0} ${isHovered ? -3 * Math.cos((arcLen / 2 - dashOffset) / radius) : 0}) rotate(-90 ${cx} ${cy})`}
                opacity={isDimmed ? 0.45 : 1}
                data-raised={isHovered || undefined}
                className="ys-ring-arc cursor-pointer transition-[stroke-width,opacity] duration-150"
                onMouseEnter={() => setHoverIdx(idx)}
                onClick={() => onSegmentClick?.(seg, idx)}
              />
            );
          })}
        </svg>

        {/* 中心指标读数 */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
          <span className="truncate text-2xs text-muted-foreground">
            {activeSeg ? activeSeg.label : (centerLabel ?? "总计")}
          </span>
          <span className="num max-w-full truncate text-base font-semibold text-foreground">
            {activeSeg ? formatValue(activeSeg.value) : (centerValue ?? formatValue(total))}
          </span>
          {activeSeg ? (
            <span className="num text-2xs text-primary">
              {((activeSeg.value / total) * 100).toFixed(1)}%
            </span>
          ) : centerSublabel != null ? (
            <span className="truncate text-2xs text-muted-foreground">{centerSublabel}</span>
          ) : null}
        </div>
      </div>

      {showLegend ? (
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {positive.map((seg, idx) => {
            const fill = seg.color ?? paletteAt(idx);
            const pct = ((seg.value / total) * 100).toFixed(1);
            return (
              <button
                key={seg.id ?? `${seg.label}-${idx}`}
                type="button"
                onMouseEnter={() => setHoverIdx(idx)}
                onMouseLeave={() => setHoverIdx((cur) => (cur === idx ? null : cur))}
                onClick={() => onSegmentClick?.(seg, idx)}
                className="flex items-center justify-between gap-2 rounded-md px-1.5 py-0.5 text-left text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 items-center gap-1.5 text-foreground">
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: fill }}
                  />
                  <span className="truncate">{seg.label}</span>
                </span>
                <span className="num shrink-0 text-2xs text-muted-foreground">
                  {formatValue(seg.value)} · {pct}%
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

// ============================================================================
// 6. NativeDumbbellChart (Goal Deadline vs Projected Date)
// ============================================================================

export interface DumbbellItem {
  readonly id: string;
  readonly label: string;
  /** 目标截止日期 YYYY-MM-DD */
  readonly deadlineDate: string;
  /** 预测达成日期 YYYY-MM-DD（null 表示当前储蓄速率无法按期预测） */
  readonly projectedDate: string | null;
  readonly statusLabel?: string;
}

export interface NativeDumbbellChartProps {
  items: readonly DumbbellItem[];
  height?: number;
  onItemClick?: (item: DumbbellItem, index: number) => void;
  ariaLabel?: string;
  emptyLabel?: string;
  className?: string;
}

function isoToDayNumber(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? Math.round(ms / 86_400_000) : null;
}

function dayNumberToMonthLabel(dayNum: number): string {
  const d = new Date(dayNum * 86_400_000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  return `${y}-${m < 10 ? `0${m}` : m}`;
}

export function NativeDumbbellChart({
  items,
  height,
  onItemClick,
  ariaLabel = "目标截止与预测达成对比图",
  emptyLabel = "暂无目标进度对比数据",
  className,
}: NativeDumbbellChartProps) {
  const [containerRef, width] = useContainerWidth(560);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const parsed = useMemo(() => {
    const rows = items
      .map((item) => {
        const deadline = isoToDayNumber(item.deadlineDate);
        if (deadline == null) return null;
        const projected = isoToDayNumber(item.projectedDate);
        const diffDays = projected != null ? projected - deadline : null;
        return { item, deadline, projected, diffDays };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    if (rows.length === 0) return null;

    const allDays: number[] = [];
    for (const r of rows) {
      allDays.push(r.deadline);
      if (r.projected != null) allDays.push(r.projected);
    }
    let minDay = Math.min(...allDays);
    let maxDay = Math.max(...allDays);
    if (minDay === maxDay) {
      minDay -= 15;
      maxDay += 15;
    } else {
      const pad = Math.max(7, Math.round((maxDay - minDay) * 0.08));
      minDay -= pad;
      maxDay += pad;
    }
    return { rows, minDay, maxDay };
  }, [items]);

  if (!parsed) {
    return <ChartEmptyState label={emptyLabel} className={className} />;
  }

  const rowH = 38;
  const padTop = 14;
  const padBottom = 26;
  const labelW = Math.min(120, Math.round(width * 0.26));
  const badgeW = 82;
  const trackLeft = labelW;
  const trackRight = Math.max(trackLeft + 60, width - badgeW);
  const trackW = trackRight - trackLeft;
  const svgH = height ?? padTop + padBottom + parsed.rows.length * rowH;
  const daySpan = parsed.maxDay - parsed.minDay || 1;
  const xAt = (dayNum: number) => trackLeft + ((dayNum - parsed.minDay) / daySpan) * trackW;

  const activeRow = hoverIdx != null ? parsed.rows[hoverIdx] ?? null : null;

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="size-2.5 rounded-full border-2 border-foreground bg-card" aria-hidden="true" />
            截止日期
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2.5 rounded-full bg-positive" aria-hidden="true" />
            提前/按期
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-2.5 rounded-full bg-negative" aria-hidden="true" />
            预计延期
          </span>
        </div>
      </div>

      <div className="relative">
        {activeRow && hoverIdx != null ? (
          <ChartFloatingTooltip
            x={
              activeRow.projected != null
                ? (xAt(activeRow.deadline) + xAt(activeRow.projected)) / 2
                : xAt(activeRow.deadline)
            }
            y={padTop + hoverIdx * rowH + rowH / 2}
            containerWidth={width}
            containerHeight={svgH}
            placement="top"
            estimatedWidth={224}
            estimatedHeight={82}
            data-testid="native-dumbbell-tooltip"
          >
            <ChartTooltipBar
              title={activeRow.item.label}
              value={
                activeRow.diffDays == null
                  ? "暂无法预测"
                  : activeRow.diffDays === 0
                    ? "按期达成"
                    : activeRow.diffDays < 0
                      ? `提前 ${Math.abs(activeRow.diffDays)} 天`
                      : `延期 ${activeRow.diffDays} 天`
              }
              subtitle={`截止 ${activeRow.item.deadlineDate} · 预测 ${activeRow.item.projectedDate ?? "未定"}`}
              live={false}
            />
          </ChartFloatingTooltip>
        ) : null}

        <svg
          role="img"
          aria-label={ariaLabel}
          viewBox={`0 0 ${width} ${svgH}`}
          className="block h-auto w-full overflow-visible"
          onMouseLeave={() => setHoverIdx(null)}
        >
        {/* 竖向时间网格刻度 */}
        {[0, 0.5, 1].map((t, idx) => {
          const dayNum = Math.round(parsed.minDay + daySpan * t);
          const x = xAt(dayNum);
          return (
            <g key={idx}>
              <line
                x1={safeCoord(x)}
                x2={safeCoord(x)}
                y1={padTop}
                y2={svgH - padBottom}
                stroke="var(--border)"
                strokeDasharray="3 3"
              />
              <text
                x={safeCoord(x)}
                y={svgH - 8}
                textAnchor={idx === 0 ? "start" : idx === 2 ? "end" : "middle"}
                fill="var(--muted-foreground)"
                fontSize={11}
                className="num"
              >
                {dayNumberToMonthLabel(dayNum)}
              </text>
            </g>
          );
        })}

        {parsed.rows.map((row, idx) => {
          const cy = padTop + idx * rowH + rowH / 2;
          const xDeadline = xAt(row.deadline);
          const xProjected = row.projected != null ? xAt(row.projected) : null;
          const isLate = row.diffDays != null && row.diffDays > 0;
          const tone = isLate ? NEGATIVE_COLOR : POSITIVE_COLOR;
          const isDimmed = hoverIdx != null && hoverIdx !== idx;
          const deltaLabel =
            row.item.statusLabel ??
            (row.diffDays == null
              ? "未预测"
              : row.diffDays === 0
                ? "按期"
                : row.diffDays < 0
                  ? `提前${Math.abs(row.diffDays)}天`
                  : `延${row.diffDays}天`);

          return (
            <g
              key={row.item.id}
              className="cursor-pointer"
              opacity={isDimmed ? 0.45 : 1}
              onMouseEnter={() => setHoverIdx(idx)}
              onClick={() => onItemClick?.(row.item, idx)}
            >
              <line
                x1={trackLeft}
                x2={trackRight}
                y1={safeCoord(cy)}
                y2={safeCoord(cy)}
                stroke="var(--border)"
                strokeOpacity={0.5}
              />
              <text
                x={labelW - 10}
                y={safeCoord(cy + 4)}
                textAnchor="end"
                fill="var(--foreground)"
                className="text-xs font-medium"
              >
                {row.item.label.length > 8 ? `${row.item.label.slice(0, 7)}…` : row.item.label}
              </text>

              {xProjected != null ? (
                <>
                  <line
                    x1={safeCoord(xDeadline)}
                    x2={safeCoord(xProjected)}
                    y1={safeCoord(cy)}
                    y2={safeCoord(cy)}
                    stroke={tone}
                    strokeWidth={3.5}
                    strokeLinecap="round"
                  />
                  <circle
                    cx={safeCoord(xProjected)}
                    cy={safeCoord(cy)}
                    r={5.5}
                    fill={tone}
                  />
                </>
              ) : null}

              {/* 截止日空心靶点 */}
              <circle
                cx={safeCoord(xDeadline)}
                cy={safeCoord(cy)}
                r={5.5}
                fill="var(--card)"
                stroke="var(--foreground)"
                strokeWidth={2}
              />

              <text
                x={trackRight + 10}
                y={safeCoord(cy + 4)}
                textAnchor="start"
                fill={row.diffDays == null ? "var(--muted-foreground)" : tone}
                className="num text-2xs font-medium"
              >
                {deltaLabel}
              </text>
            </g>
          );
        })}
        </svg>
      </div>
    </div>
  );
}

// ============================================================================
// 7. NativeSparkline
// ============================================================================

export interface NativeSparklineProps {
  values: readonly (number | null)[];
  labels?: readonly string[];
  width?: number;
  height?: number;
  color?: string;
  showArea?: boolean;
  showEndDot?: boolean;
  showZeroLine?: boolean;
  formatValue?: (value: number) => string;
  onHoverIndex?: (index: number | null) => void;
  ariaLabel?: string;
  decorative?: boolean;
  className?: string;
}

export function NativeSparkline({
  values,
  labels,
  width = 128,
  height = 34,
  color = "var(--primary)",
  showArea = true,
  showEndDot = true,
  showZeroLine = false,
  formatValue = defaultNumberFormat,
  onHoverIndex,
  ariaLabel = "迷你趋势图",
  decorative = false,
  className,
}: NativeSparklineProps) {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const geom = useMemo(() => {
    const padX = 4;
    const padY = 4;
    const innerW = Math.max(4, width - padX * 2);
    const innerH = Math.max(4, height - padY * 2);
    const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
    if (valid.length === 0) return null;

    let min = Math.min(...valid, showZeroLine ? 0 : Infinity);
    let max = Math.max(...valid, showZeroLine ? 0 : -Infinity);
    if (min === max) {
      min -= 1;
      max += 1;
    }
    const span = max - min || 1;
    const points: { idx: number; x: number; y: number; value: number }[] = [];
    values.forEach((v, idx) => {
      if (v == null || !Number.isFinite(v)) return;
      const x = values.length <= 1 ? padX + innerW / 2 : padX + (idx / (values.length - 1)) * innerW;
      const y = padY + innerH - ((v - min) / span) * innerH;
      points.push({ idx, x, y, value: v });
    });

    const line = buildSvgPolylinePath(points, true);
    const first = points[0]!;
    const last = points[points.length - 1]!;
    const baseY = padY + innerH;
    const area =
      points.length >= 2
        ? `${line} L ${safeCoord(last.x)} ${safeCoord(baseY)} L ${safeCoord(first.x)} ${safeCoord(baseY)} Z`
        : "";
    const zeroY = min <= 0 && max >= 0 ? padY + innerH - ((0 - min) / span) * innerH : null;

    return { points, line, area, last, zeroY };
  }, [values, width, height, showZeroLine]);

  if (!geom) {
    return (
      <span
        className={cn("inline-block text-2xs text-muted-foreground", className)}
        aria-hidden={decorative || undefined}
      >
        —
      </span>
    );
  }

  const hovered = hoverIdx != null ? geom.points.find((p) => p.idx === hoverIdx) ?? null : null;
  const setHover = (idx: number | null) => {
    setHoverIdx(idx);
    onHoverIndex?.(idx);
  };

  return (
    <span className={cn("relative inline-flex items-center gap-1.5 align-middle", className)}>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role={decorative ? undefined : "img"}
        aria-label={decorative ? undefined : ariaLabel}
        aria-hidden={decorative || undefined}
        className="block shrink-0 overflow-visible"
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.22} />
            <stop offset="100%" stopColor={color} stopOpacity={0.01} />
          </linearGradient>
        </defs>

        {showZeroLine && geom.zeroY != null ? (
          <line
            x1={2}
            x2={width - 2}
            y1={safeCoord(geom.zeroY)}
            y2={safeCoord(geom.zeroY)}
            stroke="var(--border)"
            strokeDasharray="2 2"
          />
        ) : null}

        {showArea && geom.area ? <path d={geom.area} fill={`url(#${gradId})`} /> : null}

        <path
          d={geom.line}
          fill="none"
          stroke={color}
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {showEndDot && !hovered ? (
          <circle cx={safeCoord(geom.last.x)} cy={safeCoord(geom.last.y)} r={2.5} fill={color} />
        ) : null}

        {hovered ? (
          <circle
            cx={safeCoord(hovered.x)}
            cy={safeCoord(hovered.y)}
            r={3.2}
            fill="var(--card)"
            stroke={color}
            strokeWidth={2}
          />
        ) : null}

        {!decorative
          ? geom.points.map((pt) => {
              const step = width / Math.max(1, geom.points.length);
              return (
                <rect
                  key={pt.idx}
                  x={safeCoord(Math.max(0, pt.x - step / 2))}
                  y={0}
                  width={safeCoord(Math.max(6, step))}
                  height={height}
                  fill="transparent"
                  tabIndex={0}
                  aria-label={`${labels?.[pt.idx] ?? `第${pt.idx + 1}点`}：${formatValue(pt.value)}`}
                  className="cursor-pointer outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  onMouseEnter={() => setHover(pt.idx)}
                  onFocus={() => setHover(pt.idx)}
                  onBlur={() => setHover(null)}
                />
              );
            })
          : null}
      </svg>

      {hovered && !decorative ? (
        <ChartFloatingTooltip
          x={hovered.x}
          containerWidth={width}
          aboveContainer
          edgePadding={0}
          data-testid="native-sparkline-tooltip"
        >
          <ChartTooltipBar
            title={labels?.[hovered.idx] ?? `第 ${hovered.idx + 1} 点`}
            value={formatValue(hovered.value)}
            live={false}
            className="min-w-[116px] px-2 py-1"
          />
        </ChartFloatingTooltip>
      ) : null}
    </span>
  );
}

// ============================================================================
// 8. NativeCalendarHeatmap (Chinese Monthly Calendar Intensity Grid)
// ============================================================================

export interface CalendarHeatmapDay {
  readonly date: string; // YYYY-MM-DD
  readonly expenseMinor?: number;
  readonly incomeMinor?: number;
  readonly count?: number;
  readonly label?: string;
}

export interface NativeCalendarHeatmapProps {
  year: number;
  month: number; // 1..12
  days: readonly CalendarHeatmapDay[];
  metric?: "expense" | "income" | "net";
  selectedDate?: string | null;
  today?: string;
  formatValue?: (value: number) => string;
  onDayClick?: (day: CalendarHeatmapDay) => void;
  ariaLabel?: string;
  className?: string;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function heatmapFill(intensity: number, metric: "expense" | "income" | "net", netSign: number): {
  fill: string;
  opacity: number;
} {
  if (intensity <= 0) return { fill: "var(--muted)", opacity: 0.45 };
  if (metric === "income" || (metric === "net" && netSign > 0)) {
    const level = intensity > 0.75 ? 0.85 : intensity > 0.45 ? 0.6 : intensity > 0.2 ? 0.38 : 0.22;
    return { fill: POSITIVE_COLOR, opacity: level };
  }
  if (metric === "net" && netSign < 0) {
    const level = intensity > 0.75 ? 0.85 : intensity > 0.45 ? 0.6 : intensity > 0.2 ? 0.38 : 0.22;
    return { fill: NEGATIVE_COLOR, opacity: level };
  }
  if (intensity > 0.75) return { fill: "var(--primary)", opacity: 0.88 };
  if (intensity > 0.45) return { fill: "var(--chart-high, var(--chart-1))", opacity: 0.72 };
  if (intensity > 0.2) return { fill: "var(--chart-mid, var(--chart-1))", opacity: 0.55 };
  return { fill: "var(--chart-low, var(--chart-1))", opacity: 0.45 };
}

export function NativeCalendarHeatmap({
  year,
  month,
  days,
  metric = "expense",
  selectedDate = null,
  today,
  formatValue = defaultNumberFormat,
  onDayClick,
  ariaLabel,
  className,
}: NativeCalendarHeatmapProps) {
  const [hoverDate, setHoverDate] = useState<string | null>(null);

  const grid = useMemo(() => {
    const byDate = new Map<string, CalendarHeatmapDay>();
    for (const d of days) {
      byDate.set(d.date, d);
    }

    const totalDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const firstJsDay = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const leadingBlanks = (firstJsDay + 6) % 7; // 周一为第 0 列
    const rowsCount = Math.ceil((leadingBlanks + totalDays) / 7);

    let maxMagnitude = 0;
    const cells: {
      col: number;
      row: number;
      dayNum: number;
      date: string;
      record: CalendarHeatmapDay;
      magnitude: number;
      netSign: number;
    }[] = [];

    for (let dayNum = 1; dayNum <= totalDays; dayNum += 1) {
      const slot = leadingBlanks + (dayNum - 1);
      const date = `${year}-${pad2(month)}-${pad2(dayNum)}`;
      const record = byDate.get(date) ?? { date, expenseMinor: 0, incomeMinor: 0, count: 0 };
      const exp = Math.abs(record.expenseMinor ?? 0);
      const inc = Math.abs(record.incomeMinor ?? 0);
      const net = inc - exp;
      const magnitude = metric === "income" ? inc : metric === "net" ? Math.abs(net) : exp;
      if (magnitude > maxMagnitude) maxMagnitude = magnitude;
      cells.push({
        col: slot % 7,
        row: Math.floor(slot / 7),
        dayNum,
        date,
        record,
        magnitude,
        netSign: net >= 0 ? 1 : -1,
      });
    }

    return { cells, rowsCount, maxMagnitude };
  }, [year, month, days, metric]);

  const cellW = 46;
  const cellH = 38;
  const gap = 5;
  const headerH = 22;
  const vbWidth = 7 * cellW + 6 * gap;
  const vbHeight = headerH + grid.rowsCount * cellH + Math.max(0, grid.rowsCount - 1) * gap + 4;

  const activeCell = hoverDate ? grid.cells.find((c) => c.date === hoverDate) ?? null : null;

  return (
    <div className={cn("flex w-full flex-col gap-2", className)}>
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          {year}年{month}月收支热力
        </span>
        <span className="flex items-center gap-1 text-2xs text-muted-foreground">
          <span>低</span>
          {[0, 0.25, 0.55, 0.9].map((lvl, idx) => {
            const tone = heatmapFill(lvl, metric, metric === "income" ? 1 : -1);
            return (
              <span
                key={idx}
                aria-hidden="true"
                className="size-2.5 rounded-[3px]"
                style={{ backgroundColor: tone.fill, opacity: tone.opacity }}
              />
            );
          })}
          <span>高</span>
        </span>
      </div>

      <div className="relative">
        {activeCell ? (
          <ChartFloatingTooltip
            x={activeCell.col * (cellW + gap) + cellW / 2}
            y={headerH + activeCell.row * (cellH + gap)}
            containerWidth={vbWidth}
            containerHeight={vbHeight}
            placement="top"
            estimatedWidth={216}
            estimatedHeight={82}
            data-testid="native-calendar-heatmap-tooltip"
          >
            <ChartTooltipBar
              title={activeCell.date}
              value={
                metric === "income"
                  ? `收入 ${formatValue(activeCell.record.incomeMinor ?? 0)}`
                  : `支出 ${formatValue(activeCell.record.expenseMinor ?? 0)}`
              }
              subtitle={
                activeCell.record.label ??
                `支出 ${formatValue(activeCell.record.expenseMinor ?? 0)} · 收入 ${formatValue(activeCell.record.incomeMinor ?? 0)} · ${activeCell.record.count ?? 0} 笔`
              }
              live={false}
            />
          </ChartFloatingTooltip>
        ) : null}

        <svg
          role="img"
          aria-label={ariaLabel ?? `${year}年${month}月每日收支热力日历`}
          viewBox={`0 0 ${vbWidth} ${vbHeight}`}
          className="block h-auto w-full"
          onMouseLeave={() => setHoverDate(null)}
        >
        {/* 中文星期表头 */}
        {WEEKDAY_HEADERS.map((wd, idx) => (
          <text
            key={wd}
            x={safeCoord(idx * (cellW + gap) + cellW / 2)}
            y={14}
            textAnchor="middle"
            fill="var(--muted-foreground)"
            className="text-2xs font-medium"
          >
            {wd}
          </text>
        ))}

        {/* 每日热力格 */}
        {grid.cells.map((cell) => {
          const x = cell.col * (cellW + gap);
          const y = headerH + cell.row * (cellH + gap);
          const intensity = grid.maxMagnitude > 0 ? cell.magnitude / grid.maxMagnitude : 0;
          const tone = heatmapFill(intensity, metric, cell.netSign);
          const isSelected = selectedDate === cell.date;
          const isToday = today === cell.date;
          const hasIncome = (cell.record.incomeMinor ?? 0) > 0;
          const hasExpense = (cell.record.expenseMinor ?? 0) > 0;
          const strongBg = intensity > 0.65;

          return (
            <g
              key={cell.date}
              role="button"
              tabIndex={0}
              data-date={cell.date}
              aria-label={`${cell.date}：支出 ${formatValue(cell.record.expenseMinor ?? 0)}，收入 ${formatValue(cell.record.incomeMinor ?? 0)}`}
              className="cursor-pointer outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              onMouseEnter={() => setHoverDate(cell.date)}
              onFocus={() => setHoverDate(cell.date)}
              onBlur={() => setHoverDate((cur) => (cur === cell.date ? null : cur))}
              onClick={() => onDayClick?.(cell.record)}
              onKeyDown={(e) => onActivateKey(e, () => onDayClick?.(cell.record))}
            >
              <rect
                x={safeCoord(x)}
                y={safeCoord(y)}
                width={cellW}
                height={cellH}
                rx={7}
                fill={tone.fill}
                fillOpacity={tone.opacity}
                stroke={
                  isSelected
                    ? "var(--foreground)"
                    : isToday
                      ? "var(--primary)"
                      : "var(--border)"
                }
                strokeWidth={isSelected || isToday ? 1.5 : 0.75}
              />
              <text
                x={safeCoord(x + cellW / 2)}
                y={safeCoord(y + 18)}
                textAnchor="middle"
                fill={strongBg ? "var(--primary-foreground)" : "var(--foreground)"}
                className="num text-2xs font-medium"
              >
                {cell.dayNum}
              </text>
              {cell.magnitude > 0 ? (
                <text
                  x={safeCoord(x + cellW / 2)}
                  y={safeCoord(y + 31)}
                  textAnchor="middle"
                  fill={strongBg ? "var(--primary-foreground)" : "var(--muted-foreground)"}
                  fillOpacity={strongBg ? 0.9 : 1}
                  fontSize={11}
                  className="num"
                >
                  {defaultCompactAxis(cell.magnitude)}
                </text>
              ) : null}
              {hasIncome && hasExpense ? (
                <circle
                  cx={safeCoord(x + cellW - 6)}
                  cy={safeCoord(y + 6)}
                  r={2.2}
                  fill={POSITIVE_COLOR}
                />
              ) : null}
            </g>
          );
        })}
        </svg>
      </div>
    </div>
  );
}
