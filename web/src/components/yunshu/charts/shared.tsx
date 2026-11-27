import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Tooltip } from "radix-ui";
import {
  ChartDetailSheet,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
  type ChartPointStatus,
} from "@/components/yunshu/ChartDetailSheet";
import { useChartTheme, type ChartTheme } from "@/lib/chart-theme";
import { cn } from "@/lib/utils";

export type { ChartDrilldownPayload, ChartPointSelectHandler, ChartPointStatus };

// ---- 1. 统一金额与坐标轴刻度格式化 ----

const INT_FMT = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });

/**
 * 统一坐标轴金额格式化（金额以分为输入）：
 * - 0 显示为 "¥0"
 * - 绝对值 >= 10,000 元缩写为 "¥1.2万" / "−¥1.2万"
 * - < 10,000 元显示整元 "¥4,500" / "−¥800"
 */
export function formatChartMoneyAxis(minor: number | null | undefined): string {
  if (minor == null || !Number.isFinite(minor)) return "—";
  const yuan = minor / 100;
  if (Math.abs(yuan) < 0.005) return "¥0";
  const sign = yuan < 0 ? "−" : "";
  const abs = Math.abs(yuan);
  if (abs >= 10000) {
    const wan = abs / 10000;
    const text = wan >= 100 ? String(Math.round(wan)) : wan.toFixed(1).replace(/\.0$/, "");
    return `${sign}¥${text}万`;
  }
  return `${sign}¥${INT_FMT.format(Math.round(abs))}`;
}

/** 根据元尺度计算干净的人类可读步长 */
function niceStep(roughStep: number): number {
  if (!Number.isFinite(roughStep) || roughStep <= 0) return 1;
  const exp = Math.floor(Math.log10(roughStep));
  const base = 10 ** exp;
  const frac = roughStep / base;
  if (frac <= 1) return 1 * base;
  if (frac <= 2) return 2 * base;
  if (frac <= 2.5) return 2.5 * base;
  if (frac <= 5) return 5 * base;
  return 10 * base;
}

export interface AxisScale {
  domain: [number, number];
  ticks: number[];
}

/**
 * 统一计算 Y 轴域与刻度：
 * - 若包含负值（minVal < 0）或 includeZero，必包含 0 刻度
 * - 若 symmetric=true，生成以 0 严格居中的对称 5 档刻度
 */
export function computeNiceScale(
  minVal: number,
  maxVal: number,
  opts: { tickCount?: number; includeZero?: boolean; symmetric?: boolean } = {},
): AxisScale {
  const { tickCount = 5, includeZero = true, symmetric = false } = opts;

  if (symmetric) {
    const peak = Math.max(Math.abs(minVal), Math.abs(maxVal), 100);
    const rawBound = peak * 1.15;
    const halfStep = niceStep(rawBound / 2);
    const bound = Math.ceil(rawBound / (halfStep * 2)) * halfStep * 2;
    return {
      domain: [-bound, bound],
      ticks: [-bound, -bound / 2, 0, bound / 2, bound],
    };
  }

  let lo = includeZero ? Math.min(0, minVal) : minVal;
  let hi = includeZero ? Math.max(0, maxVal) : maxVal;
  if (lo === hi) {
    hi = lo + 100;
  }

  const span = hi - lo;
  const step = niceStep(span / Math.max(2, tickCount - 1));
  const niceMin = lo < 0 ? Math.floor(lo / step) * step : 0;
  const niceMax = Math.ceil(hi / step) * step;

  const ticks: number[] = [];
  const count = Math.round((niceMax - niceMin) / step);
  for (let i = 0; i <= count; i++) {
    const val = Math.round((niceMin + i * step) * 1e6) / 1e6;
    ticks.push(Object.is(val, -0) ? 0 : val);
  }
  if ((lo < 0 || includeZero) && !ticks.includes(0)) {
    ticks.push(0);
    ticks.sort((a, b) => a - b);
  }

  return { domain: [niceMin, niceMax], ticks };
}

// ---- 2. 响应式容器宽度与自动抽稀 ----

export function useContainerWidth<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number") setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** 计算 Recharts XAxis interval（0 = 全显示，1 = 隔一显示，依此类推），保证窄屏不碰撞 */
export function computeTickInterval(count: number, containerWidth: number, minLabelPx = 48, axisReservePx = 68): number {
  if (count <= 2) return 0;
  const plotW = Math.max(160, (containerWidth > 0 ? containerWidth : 520) - axisReservePx);
  const maxTicks = Math.max(2, Math.floor(plotW / minLabelPx));
  if (count <= maxTicks) return 0;
  return Math.max(1, Math.ceil(count / maxTicks) - 1);
}

/**
 * 为自定义 HTML/SVG 轴选出互不重叠的标签索引集合（首尾优先保留，确保最小像素间距）。
 */
export function pickResponsiveIndices(count: number, plotWidth: number, minGapPx = 48): Set<number> {
  const out = new Set<number>();
  if (count <= 0) return out;
  if (count === 1) {
    out.add(0);
    return out;
  }
  const usableW = plotWidth > 0 ? plotWidth : 520;
  const maxLabels = Math.max(2, Math.floor(usableW / minGapPx));
  const step = Math.max(1, Math.ceil((count - 1) / Math.max(1, maxLabels - 1)));
  const minRatioGap = minGapPx / usableW;

  out.add(0);
  for (let i = step; i < count - 1; i += step) {
    const ratio = i / (count - 1);
    if (1 - ratio >= minRatioGap * 0.9) {
      out.add(i);
    }
  }
  out.add(count - 1);
  return out;
}

// ---- 3. 深色模式 WCAG 对比度守护（>= 3.2:1） ----

interface RGB {
  r: number;
  g: number;
  b: number;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function oklchToRgb(l: number, c: number, hDeg: number): RGB {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const l3 = l_ ** 3;
  const m3 = m_ ** 3;
  const s3 = s_ ** 3;
  const linR = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3;
  const linG = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3;
  const linB = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3;
  const toSrgb = (x: number) => {
    const v = clamp01(x);
    return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  };
  return { r: toSrgb(linR) * 255, g: toSrgb(linG) * 255, b: toSrgb(linB) * 255 };
}

function parseColor(input: string): RGB | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      return {
        r: parseInt(hex[0]! + hex[0]!, 16),
        g: parseInt(hex[1]! + hex[1]!, 16),
        b: parseInt(hex[2]! + hex[2]!, 16),
      };
    }
    if (hex.length >= 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      };
    }
  }
  const rgbMatch = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/);
  if (rgbMatch) {
    return { r: Number(rgbMatch[1]), g: Number(rgbMatch[2]), b: Number(rgbMatch[3]) };
  }
  const oklchMatch = s.match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)/);
  if (oklchMatch) {
    const l = oklchMatch[2] === "%" ? Number(oklchMatch[1]) / 100 : Number(oklchMatch[1]);
    return oklchToRgb(l, Number(oklchMatch[3]), Number(oklchMatch[4]));
  }
  return null;
}

function relativeLuminance(c: RGB): number {
  const f = (ch: number) => {
    const v = ch / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
}

export function contrastRatio(colorA: string, colorB: string): number {
  const a = parseColor(colorA);
  const b = parseColor(colorB);
  if (!a || !b) return 4.5;
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function mixRgb(a: RGB, b: RGB, t: number): string {
  const r = Math.round(a.r + (b.r - a.r) * t);
  const g = Math.round(a.g + (b.g - a.g) * t);
  const bl = Math.round(a.b + (b.b - a.b) * t);
  const hex = (n: number) => Math.min(255, Math.max(0, n)).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(bl)}`;
}

/** 若色值相对底色对比度不足 minRatio，则向 target（通常是 theme.fg）线性混色直到满足 */
export function ensureMinContrast(color: string, surface: string, target: string, minRatio = 3.2): string {
  const c = parseColor(color);
  const bg = parseColor(surface);
  const tgt = parseColor(target);
  if (!c || !bg || !tgt) return color;
  if (contrastRatio(color, surface) >= minRatio) return color;
  for (let step = 1; step <= 16; step++) {
    const candidate = mixRgb(c, tgt, step / 16);
    if (contrastRatio(candidate, surface) >= minRatio) return candidate;
  }
  return target;
}

export interface AccessibleChartTheme extends ChartTheme {
  series1Safe: string;
  series2Safe: string;
  series3Safe: string;
  neutralSafe: string;
  accentSafe: string;
  referenceSafe: string;
  positiveSafe: string;
  negativeSafe: string;
  warningSafe: string;
  gapStroke: string;
  gapTint: string;
}

export function useAccessibleChartTheme(): AccessibleChartTheme {
  const t = useChartTheme();
  return useMemo(() => {
    const surface = t.surface || t.fg;
    const target = t.fg;
    return {
      ...t,
      series1Safe: ensureMinContrast(t.series1, surface, target, 3.2),
      series2Safe: ensureMinContrast(t.series2, surface, target, 3.2),
      series3Safe: ensureMinContrast(t.series3, surface, target, 3.2),
      neutralSafe: ensureMinContrast(t.neutral, surface, target, 3.2),
      accentSafe: ensureMinContrast(t.accent, surface, target, 3.2),
      referenceSafe: ensureMinContrast(t.reference, surface, target, 3.2),
      positiveSafe: ensureMinContrast(t.positive, surface, target, 3.2),
      negativeSafe: ensureMinContrast(t.negative, surface, target, 3.2),
      warningSafe: ensureMinContrast(t.warning, surface, target, 3.2),
      gapStroke: ensureMinContrast(t.warning, surface, target, 3.2),
      gapTint: t.warning,
    };
  }, [t]);
}

// ---- 4. 统一缺口视觉规范（gapPattern：斜线 + 虚线 + 琥珀边） ----

export const GAP_HTML_STYLE: CSSProperties = {
  backgroundColor: "color-mix(in oklab, var(--state-warning) 9%, transparent)",
  backgroundImage:
    "repeating-linear-gradient(135deg, color-mix(in oklab, var(--state-warning) 54%, transparent) 0 1px, transparent 1px 5px)",
};

export const PARTIAL_LAG_HTML_STYLE: CSSProperties = {
  backgroundColor: "color-mix(in oklab, var(--state-warning) 6%, transparent)",
  backgroundImage:
    "repeating-linear-gradient(135deg, color-mix(in oklab, var(--state-warning) 28%, transparent) 0 1px, transparent 1px 7px)",
};

export const GAP_PATTERN = {
  label: "缺口（来源未覆盖，不补 0）",
  partialLabel: "部分来源滞后（非全缺口）",
  strokeDasharray: "3 2",
  htmlStyle: GAP_HTML_STYLE,
  partialHtmlStyle: PARTIAL_LAG_HTML_STYLE,
} as const;

/** Recharts / SVG 通用斜线缺口 <pattern> 定义（斜线 + 琥珀底 tint） */
export function GapPatternDef({ id }: { id: string }) {
  const t = useAccessibleChartTheme();
  return (
    <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="6" height="6" fill={t.warningSafe} fillOpacity={t.dark ? 0.12 : 0.08} />
      <line x1="0" y1="0" x2="0" y2="6" stroke={t.warningSafe} strokeOpacity={t.dark ? 0.62 : 0.5} strokeWidth="1.5" />
    </pattern>
  );
}

/** 图例用缺口色块（斜线 + 虚线 + 琥珀边） */
export function GapLegendSwatch({ className }: { className?: string }) {
  return (
    <i
      aria-hidden="true"
      className={cn(
        "inline-block h-2.5 w-3.5 shrink-0 rounded-[2px] border border-dashed border-warning/70",
        className,
      )}
      style={GAP_HTML_STYLE}
    />
  );
}

/** 将任意 CSS 颜色（含 oklch）转为标准 #rrggbb 字符串供 Canvas / ECharts 使用 */
export function resolveCssColorHex(color: string, fallback = "currentColor"): string {
  const c = parseColor(color);
  if (!c) return fallback;
  return mixRgb(c, c, 0);
}

/** ECharts 热力图缺口斜线画布贴图（用于 CalendarHeatmap 等） */
export function createGapPatternCanvas(strokeColor: string, dark: boolean): HTMLCanvasElement | undefined {
  if (typeof document === "undefined") return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = 10;
  canvas.height = 10;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  const hex = resolveCssColorHex(strokeColor, strokeColor);
  ctx.fillStyle = hex;
  ctx.globalAlpha = dark ? 0.12 : 0.09;
  ctx.fillRect(0, 0, 10, 10);
  ctx.strokeStyle = hex;
  ctx.globalAlpha = dark ? 0.68 : 0.56;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(-2, 10);
  ctx.lineTo(10, -2);
  ctx.moveTo(0, 12);
  ctx.lineTo(12, 0);
  ctx.stroke();
  return canvas;
}

// ---- 5. 坐标轴单位标题行 ----

export function ChartUnitBar({
  unit,
  right,
  className,
}: {
  unit: string;
  right?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground", className)}>
      <span className="num">单位：{unit}</span>
      {right ? <div className="flex flex-wrap items-center gap-3">{right}</div> : null}
    </div>
  );
}

// ---- 6. 统一空态（「无数据 · 原因」）与稀疏摘要（<3 点） ----

export function ChartEmptyState({
  reason,
  detail,
  variant = "zero",
}: {
  reason: string;
  detail?: string;
  variant?: "zero" | "gap" | "unavailable";
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-sparse-tier="empty"
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border border-dashed px-3.5 py-4 text-xs",
        variant === "gap" ? "border-warning/60" : "border-border",
      )}
      style={variant === "gap" ? GAP_HTML_STYLE : undefined}
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        {variant === "gap" && <GapLegendSwatch />}
        <span>无数据 · {reason}</span>
      </div>
      {detail ? <p className="text-muted-foreground">{detail}</p> : null}
    </div>
  );
}

export interface SparseSummaryItem<T = unknown> {
  key: string;
  label: string;
  valueText: string;
  note?: string;
  payload: ChartDrilldownPayload<T>;
}

export function ChartSparseSummary<T>({
  items,
  summaryText,
  ariaLabel,
  insideButton = false,
  onSelect,
}: {
  items: SparseSummaryItem<T>[];
  summaryText: string;
  ariaLabel: string;
  insideButton?: boolean;
  onSelect?: (index: number, payload: ChartDrilldownPayload<T>) => void;
}) {
  return (
    <figure className="m-0 flex flex-col gap-2" aria-label={ariaLabel} data-sparse-tier="too_sparse">
      <div className="grid gap-2 sm:grid-cols-2">
        {items.map((item, idx) => {
          const inner = (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <span className="num text-sm font-semibold text-foreground">{item.valueText}</span>
                <span className="num text-xs text-muted-foreground">{item.label}</span>
              </div>
              {item.note ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.note}</p> : null}
            </>
          );
          if (onSelect && !insideButton) {
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelect(idx, item.payload)}
                className="min-h-[44px] rounded-md border border-border/80 border-l-2 border-l-[var(--series-accent)] px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {inner}
              </button>
            );
          }
          return (
            <div
              key={item.key}
              onClick={
                onSelect
                  ? (e) => {
                      e.stopPropagation();
                      onSelect(idx, item.payload);
                    }
                  : undefined
              }
              className={cn(
                "min-h-[44px] rounded-md border border-border/80 border-l-2 border-l-[var(--series-1)] px-3 py-2",
                onSelect && "cursor-pointer hover:bg-muted/50",
              )}
            >
              {inner}
            </div>
          );
        })}
      </div>
      <figcaption className="text-xs text-muted-foreground">{summaryText}</figcaption>
    </figure>
  );
}

// ---- 7. 统一下钻与 Recharts 3 点击/键盘钩子 ----

/** 探测元素是否已被外层 <button> 或 [role=button] 包裹，避免产生非法嵌套按钮 */
export function useInsideButton(ref: React.RefObject<HTMLElement | null>): boolean {
  const [inside, setInside] = useState(false);
  useLayoutEffect(() => {
    setInside(Boolean(ref.current?.closest('button, [role="button"]')));
  }, [ref]);
  return inside;
}

/** 从 Recharts 3 MouseHandlerDataParam 解析被点击的数据索引（含点击无前置 hover 时的坐标兜底） */
export function resolveRechartsClickIndex<T>(
  nextState: unknown,
  data: T[],
  labelKey?: keyof T,
  event?: { clientX?: number; currentTarget?: EventTarget | null },
  opts?: { leftAxisPx?: number; rightPadPx?: number },
): number | null {
  if (data.length === 0) return null;
  if (nextState && typeof nextState === "object") {
    const s = nextState as {
      activeTooltipIndex?: number | string | null;
      activeIndex?: number | string | null;
      activeLabel?: string | number;
    };
    const rawIdx = s.activeTooltipIndex ?? s.activeIndex;
    if (rawIdx != null && rawIdx !== "") {
      const idx = typeof rawIdx === "number" ? rawIdx : Number(rawIdx);
      if (Number.isInteger(idx) && idx >= 0 && idx < data.length) return idx;
    }
    if (labelKey != null && s.activeLabel != null) {
      const idx = data.findIndex((row) => String(row[labelKey]) === String(s.activeLabel));
      if (idx >= 0) return idx;
    }
  }
  if (event?.clientX != null && event.currentTarget instanceof Element) {
    const rect = event.currentTarget.getBoundingClientRect();
    const leftPad = opts?.leftAxisPx ?? 60;
    const rightPad = opts?.rightPadPx ?? 16;
    const plotW = Math.max(1, rect.width - leftPad - rightPad);
    const rel = (event.clientX - (rect.left + leftPad)) / plotW;
    if (rel >= -0.05 && rel <= 1.05) {
      const clamped = Math.min(0.9999, Math.max(0, rel));
      return Math.min(data.length - 1, Math.max(0, Math.floor(clamped * data.length)));
    }
  }
  return null;
}

/**
 * 统一管理：
 * 1. 触发外部 onPointSelect(index, payload) 与旧回调
 * 2. 若调用方未提供任何外部下钻回调，则打开内置 ChartDetailSheet
 * 3. 管理键盘漫游游标（←/→/↑/↓/Home/End + Enter/Space）与焦点容器属性
 */
export function useChartDrilldown<T>(
  count: number,
  options: {
    onPointSelect?: ChartPointSelectHandler<T>;
    legacySelect?: (raw: T, index: number) => void;
    buildPayload?: (index: number) => ChartDrilldownPayload<T> | null;
    insideButton?: boolean;
    ariaLabel?: string;
  },
) {
  const { onPointSelect, legacySelect, buildPayload, insideButton = false, ariaLabel } = options;
  const hasExternalHandler = Boolean(onPointSelect || legacySelect);
  const [sheetPayload, setSheetPayload] = useState<ChartDrilldownPayload<T> | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const clampedIndex = count > 0 ? Math.min(activeIndex, count - 1) : 0;

  const triggerAt = (index: number, explicitPayload?: ChartDrilldownPayload<T> | null) => {
    if (index < 0 || index >= count) return;
    setActiveIndex(index);
    const payload = explicitPayload ?? buildPayload?.(index) ?? null;
    if (!payload) return;
    onPointSelect?.(index, payload);
    legacySelect?.(payload.raw, index);
    if (!hasExternalHandler) {
      setSheetPayload(payload);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (count <= 0 || insideButton) return;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((cur) => Math.min(count - 1, cur + 1));
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((cur) => Math.max(0, cur - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIndex(count - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      triggerAt(clampedIndex);
    }
  };

  const activePayload = count > 0 ? buildPayload?.(clampedIndex) ?? null : null;
  const containerProps = insideButton
    ? {}
    : {
        tabIndex: 0,
        role: "group" as const,
        "aria-label": ariaLabel
          ? `${ariaLabel}${activePayload ? `，当前聚焦 ${activePayload.time} ${activePayload.value}，方向键切换，回车或空格查看明细` : ""}`
          : activePayload
            ? `交互图表，当前聚焦 ${activePayload.time} ${activePayload.value}，方向键切换，回车或空格查看明细`
            : "交互图表，回车或空格查看明细",
        onKeyDown: handleKeyDown,
      };

  const sheetElement = !hasExternalHandler ? (
    <ChartDetailSheet
      open={sheetPayload != null}
      onClose={() => setSheetPayload(null)}
      payload={sheetPayload}
      navigation={
        count > 1
          ? {
              index: clampedIndex,
              total: count,
              onPrev: () => triggerAt(Math.max(0, clampedIndex - 1)),
              onNext: () => triggerAt(Math.min(count - 1, clampedIndex + 1)),
            }
          : undefined
      }
    />
  ) : null;

  return {
    activeIndex: clampedIndex,
    activePayload,
    setActiveIndex,
    triggerAt,
    handleKeyDown,
    containerProps,
    sheetElement,
  };
}

// ---- 6. 交互图例、键盘焦点栏与 Radix Tooltip ----

export interface LegendSeriesItem {
  key: string;
  label: string;
  /** CSS color variable or token, e.g. "var(--series-accent)" (never raw hex in TSX) */
  color: string;
  dashed?: boolean;
}

/** 可点击、可键盘切换的图表系列图例（aria-pressed 清晰表达显隐状态）。 */
export function ChartInteractiveLegend({
  items,
  hiddenKeys,
  onToggle,
  className,
}: {
  items: readonly LegendSeriesItem[];
  hiddenKeys: ReadonlySet<string>;
  onToggle: (key: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)} role="group" aria-label="图表系列显隐切换">
      {items.map((item) => {
        const hidden = hiddenKeys.has(item.key);
        return (
          <button
            key={item.key}
            type="button"
            aria-pressed={!hidden}
            onClick={() => onToggle(item.key)}
            className={cn(
              "inline-flex min-h-6 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              hidden
                ? "border-border/60 bg-muted/30 text-muted-foreground line-through opacity-65 hover:opacity-90"
                : "border-border bg-card text-foreground hover:bg-muted/50",
            )}
          >
            {item.dashed ? (
              <span
                className="inline-block h-0.5 w-3 border-t-2 border-dashed"
                style={{ borderColor: item.color }}
                aria-hidden="true"
              />
            ) : (
              <span
                className="inline-block size-2 rounded-full"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
            )}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 键盘焦点与相邻点快速步进条，展示当前选中数据点并支持 ←/→ 与查看详情。 */
export function ChartFocusBar({
  label,
  value,
  hint = "方向键切换 · 回车看明细",
  index,
  total,
  onPrev,
  onNext,
  onInspect,
  className,
}: {
  label: string;
  value?: string;
  hint?: string;
  index?: number;
  total?: number;
  onPrev?: () => void;
  onNext?: () => void;
  onInspect?: () => void;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/20 px-2.5 py-1 text-xs",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium text-foreground">{label}</span>
        {value && <span className="num shrink-0 font-semibold text-foreground">{value}</span>}
        <span className="hidden text-[11px] text-muted-foreground sm:inline">· {hint}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onPrev && onNext && index != null && total != null && total > 1 && (
          <>
            <button
              type="button"
              disabled={index <= 0}
              onClick={onPrev}
              aria-label="上一个数据点"
              className="grid size-6 place-items-center rounded border border-border bg-card text-foreground transition-colors hover:bg-muted disabled:opacity-40"
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={index >= total - 1}
              onClick={onNext}
              aria-label="下一个数据点"
              className="grid size-6 place-items-center rounded border border-border bg-card text-foreground transition-colors hover:bg-muted disabled:opacity-40"
            >
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </button>
          </>
        )}
        {onInspect && (
          <button
            type="button"
            onClick={onInspect}
            className="h-6 rounded border border-border bg-card px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
          >
            明细
          </button>
        )}
      </div>
    </div>
  );
}

/** 基于 Radix Tooltip 的统一图表悬浮提示（替代浏览器原生 title 属性）。 */
export function ChartHoverTooltip({
  content,
  children,
}: {
  content: ReactNode;
  children: ReactNode;
}) {
  return (
    <Tooltip.Provider delayDuration={180}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side="top"
            sideOffset={6}
            className="z-50 max-w-64 rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-sm"
          >
            {content}
            <Tooltip.Arrow className="fill-popover" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
