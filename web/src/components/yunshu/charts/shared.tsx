import { currencyScale } from "@/lib/format";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight } from "@/lib/ink-icons";
import { type LucideIcon } from "lucide-react";
import { Tooltip } from "radix-ui";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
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
export function formatChartMoneyAxis(minor: number | null | undefined, currency = "CNY"): string {
  if (minor == null || !Number.isFinite(minor)) return "—";
  const yuan = minor / currencyScale(currency);
  // Non-CNY axes print their code once in the unit bar.
  const symbol = currency === "CNY" ? "¥" : "";
  if (Math.abs(yuan) < 0.005) return symbol + "0";
  const sign = yuan < 0 ? "−" : "";
  const abs = Math.abs(yuan);
  if (abs >= 10000) {
    const wan = abs / 10000;
    const text = wan >= 100 ? String(Math.round(wan)) : wan.toFixed(1).replace(/\.0$/, "");
    return `${sign}${symbol}${text}万`;
  }
  return `${sign}${symbol}${INT_FMT.format(Math.round(abs))}`;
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

export interface ContainerSize {
  width: number;
  height: number;
}

export function normalizeContainerSize(width: number, height: number): ContainerSize | null {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return {
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
  };
}

export function observeElementSize(
  el: Pick<HTMLElement, "getBoundingClientRect">,
  onSize: (size: ContainerSize) => void,
): () => void {
  const emit = (width: number, height: number) => {
    const next = normalizeContainerSize(width, height);
    if (next) onSize(next);
  };
  const rect = el.getBoundingClientRect();
  emit(rect.width, rect.height);
  if (typeof ResizeObserver === "undefined") return () => {};
  const ro = new ResizeObserver((entries) => {
    const box = entries[0]?.contentRect;
    if (!box) return;
    emit(box.width, box.height);
  });
  ro.observe(el as Element);
  return () => ro.disconnect();
}

export function useContainerSize<T extends HTMLElement = HTMLDivElement>() {
  const [el, setEl] = useState<T | null>(null);
  const [size, setSize] = useState<ContainerSize>({ width: 0, height: 0 });
  useEffect(() => {
    if (!el) return;
    return observeElementSize(el, (next) => {
      setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
    });
  }, [el]);
  return [setEl, size] as const;
}

/** 计算横轴刻度步长（0 = 全显示，1 = 隔一显示，依此类推），保证窄屏不碰撞 */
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
  label: "未覆盖",
  partialLabel: "部分待同步",
  strokeDasharray: "3 2",
  htmlStyle: GAP_HTML_STYLE,
  partialHtmlStyle: PARTIAL_LAG_HTML_STYLE,
} as const;

/** 原生 SVG 通用斜线缺口 <pattern> 定义（斜线 + 琥珀底 tint） */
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

/** 将任意 CSS 颜色（含 oklch）转为标准十六进制颜色字符串供 Canvas 绘图使用 */
export function resolveCssColorHex(color: string, fallback = "currentColor"): string {
  const c = parseColor(color);
  if (!c) return fallback;
  return mixRgb(c, c, 0);
}

/** 热力图缺口斜线画布贴图辅助函数 */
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
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pr-1 text-2xs text-muted-foreground",
        className,
      )}
    >
      <span className="num shrink-0">单位：{unit}</span>
      {right ? <div className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">{right}</div> : null}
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
  /** 可选主标题（如商户名）；提供时左侧突出标题与说明，右侧对齐数值 */
  title?: string;
  label: string;
  valueText: string;
  note?: string;
  categoryId?: string | null;
  iconKey?: string | null;
  merchant?: string | null;
  icon?: LucideIcon;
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
  summaryText?: string;
  ariaLabel: string;
  insideButton?: boolean;
  onSelect?: (index: number, payload: ChartDrilldownPayload<T>) => void;
}) {
  return (
    <figure className="m-0 flex flex-col gap-2" aria-label={ariaLabel} data-sparse-tier="too_sparse">
      {items.length > 0 && (
        <div className="divide-y divide-border/70 border-y border-border/70">
          {items.map((item, idx) => {
            const ItemIcon = item.icon;
            const leading =
              item.categoryId != null ? (
                <CategoryIconBadge categoryId={item.categoryId} iconKey={item.iconKey} size="xs" />
              ) : item.merchant ? (
                <BrandIcon merchant={item.merchant} size="xs" decorative />
              ) : ItemIcon ? (
                <span className="grid size-5 shrink-0 place-items-center rounded-sm border border-border/60 bg-muted/50 text-muted-foreground" aria-hidden="true">
                  <ItemIcon className="size-3" strokeWidth={1.85} />
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    onSelect && !insideButton ? "bg-[var(--series-accent)]" : "bg-[var(--series-1)]",
                  )}
                />
              );

            const inner = item.title ? (
              <div className="flex w-full min-w-0 items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  {leading}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
                    {item.note ? (
                      <span className="truncate text-xs text-muted-foreground">{item.note}</span>
                    ) : item.label ? (
                      <span className="num truncate text-xs text-muted-foreground">{item.label}</span>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="num text-sm font-medium text-foreground">{item.valueText}</span>
                  {item.note && item.label ? (
                    <span className="num text-xs text-muted-foreground">{item.label}</span>
                  ) : null}
                </div>
              </div>
            ) : (
              <div className="flex w-full min-w-0 items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  {leading}
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium text-foreground">
                      {item.note || item.label}
                    </span>
                    {item.note && item.label ? (
                      <span className="num truncate text-xs text-muted-foreground">{item.label}</span>
                    ) : null}
                  </div>
                </div>
                <span className="num shrink-0 text-sm font-semibold text-foreground">{item.valueText}</span>
              </div>
            );

            if (onSelect && !insideButton) {
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => onSelect(idx, item.payload)}
                  className="flex min-h-11 w-full cursor-pointer items-center px-2 py-2 text-left transition-colors hover:bg-muted/45 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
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
                  "flex min-h-11 w-full items-center px-2 py-2",
                  onSelect && "cursor-pointer transition-colors hover:bg-muted/45",
                )}
              >
                {inner}
              </div>
            );
          })}
        </div>
      )}
      {summaryText ? <figcaption className="text-xs text-muted-foreground">{summaryText}</figcaption> : null}
    </figure>
  );
}

// ---- 7. 统一下钻与交互点击/键盘钩子 ----

/** 探测元素是否已被外层 <button> 或 [role=button] 包裹，避免产生非法嵌套按钮 */
export function useInsideButton(ref: React.RefObject<HTMLElement | null>): boolean {
  const [inside, setInside] = useState(false);
  useLayoutEffect(() => {
    setInside(Boolean(ref.current?.closest('button, [role="button"]')));
  }, [ref]);
  return inside;
}

/** 通用图表点击索引解析（保留向后兼容别名供尚未下线的 AnnualReviewPanel 使用，Wave 2C 可随 AnnualReviewPanel 一起移除）。 */
export function resolveChartClickIndex<T>(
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

const CHART_INTERACTIVE_CONTROL_SELECTOR =
  'button, a[href], input, select, textarea, summary, [role="button"], [role="switch"], [role="tab"], [role="slider"]';

/**
 * 判断点击目标是否为图表内部的原生交互控件（按钮、滑块、链接等）。
 * 点击 SVG 绘图区域时返回 false，供容器 mousedown 阻止外层 tabIndex=0 容器吃进鼠标焦点。
 */
export function isChartInteractiveControlTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as { closest?: unknown }).closest !== "function") return false;
  return Boolean((target as Element).closest(CHART_INTERACTIVE_CONTROL_SELECTOR));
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

  const handleMouseDown = (e: MouseEvent<HTMLElement>) => {
    if (insideButton) return;
    if (isChartInteractiveControlTarget(e.target)) return;
    // 鼠标点击柱体或画布时不把焦点落到整图外框，仅键盘 Tab 聚焦时展示 :focus-visible 焦点环
    e.preventDefault();
    if (typeof document !== "undefined" && document.activeElement === e.currentTarget) {
      e.currentTarget.blur();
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
        onMouseDown: handleMouseDown,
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

// ---- 6. 交互图例、键盘焦点栏、玻璃浮层提示、渐变与触屏读数条 ----

export type ChartFloatingTooltipPlacement = "auto" | "top" | "bottom";

export interface ChartFloatingTooltipPositionInput {
  /** 锚点横坐标（与 containerWidth 同坐标系，如 SVG viewBox X）。 */
  x?: number;
  /** 锚点纵坐标（与 containerHeight 同坐标系，如 SVG viewBox Y）。 */
  y?: number;
  /** 容器或 SVG viewBox 宽度（px）。 */
  containerWidth?: number;
  /** 容器或 SVG viewBox 高度（px）。 */
  containerHeight?: number;
  /** 直接传入横向百分比（0..100），未传 x 时使用。 */
  xPct?: number;
  /** 直接传入纵向百分比（0..100），未传 y 时使用。 */
  yPct?: number;
  /** 定位偏好：auto 左右侧跟随点位；top/bottom 柱顶/柱底自动翻转。 */
  placement?: ChartFloatingTooltipPlacement;
  /** 始终悬浮在容器顶部外侧（适用于细条形堆叠比例条，避免遮挡条体或下方图例）。 */
  aboveContainer?: boolean;
  /** 预估浮层宽度（用于边界夹紧与自动翻边计算，默认 224）。 */
  estimatedWidth?: number;
  /** 预估浮层高度（用于上下翻转判断，默认 110）。 */
  estimatedHeight?: number;
  /** 与数据点之间的间距（px，默认 12）。 */
  offset?: number;
  /** 距离容器边缘的安全留白（px，默认 8）。 */
  edgePadding?: number;
}

export interface ChartFloatingTooltipLayout {
  resolvedSide: "left" | "right" | "top" | "bottom";
  xPct: number;
  yPct: number;
  clampedLeft: number;
  clampedRight: number;
  style: CSSProperties;
}

/** 计算防裁切、自动翻边的图表悬浮浮层坐标与定位样式（纯函数，便于边界单测）。 */
export function computeFloatingTooltipPosition(
  input: ChartFloatingTooltipPositionInput,
): ChartFloatingTooltipLayout {
  const edgePadding = Math.max(0, input.edgePadding ?? 8);
  const offset = Math.max(0, input.offset ?? 12);
  const w =
    input.containerWidth != null && Number.isFinite(input.containerWidth) && input.containerWidth > 0
      ? input.containerWidth
      : 600;
  const h =
    input.containerHeight != null && Number.isFinite(input.containerHeight) && input.containerHeight > 0
      ? input.containerHeight
      : 220;
  const maxUsableW = Math.max(120, w - edgePadding * 2);
  const estW = Math.min(input.estimatedWidth ?? 224, maxUsableW);
  const estH = Math.max(40, input.estimatedHeight ?? 110);

  const rawXPct =
    input.xPct != null && Number.isFinite(input.xPct)
      ? input.xPct
      : input.x != null && Number.isFinite(input.x)
        ? (input.x / w) * 100
        : 50;
  const xPct = Math.max(0, Math.min(100, rawXPct));
  const anchorX = (xPct / 100) * w;

  const rawYPct =
    input.yPct != null && Number.isFinite(input.yPct)
      ? input.yPct
      : input.y != null && Number.isFinite(input.y)
        ? (input.y / h) * 100
        : 50;
  const yPct = Math.max(0, Math.min(100, rawYPct));
  const anchorY = (yPct / 100) * h;

  const computeHorizontalClamped = (pct: number) => {
    const p = pct / 100;
    const leftPx = edgePadding + p * Math.max(0, w - edgePadding * 2 - estW);
    const shiftPx = edgePadding - 2 * edgePadding * p;
    const leftCss =
      Math.abs(shiftPx) < 0.05
        ? `${(p * 100).toFixed(2)}%`
        : `calc(${(p * 100).toFixed(2)}% + ${shiftPx.toFixed(1)}px)`;
    return {
      clampedLeft: Number(leftPx.toFixed(1)),
      clampedRight: Number((leftPx + estW).toFixed(1)),
      leftCss,
      translateX: `translateX(-${(p * 100).toFixed(2)}%)`,
    };
  };

  if (input.aboveContainer) {
    const horiz = computeHorizontalClamped(xPct);
    return {
      resolvedSide: "top",
      xPct,
      yPct,
      clampedLeft: horiz.clampedLeft,
      clampedRight: horiz.clampedRight,
      style: {
        left: horiz.leftCss,
        transform: horiz.translateX,
      },
    };
  }

  const placement = input.placement ?? "auto";

  if (placement === "auto") {
    const spaceRight = w - anchorX - offset - edgePadding;
    const spaceLeft = anchorX - offset - edgePadding;
    if (Math.max(spaceRight, spaceLeft) >= estW) {
      const side: "left" | "right" =
        xPct <= 55 && spaceRight >= estW ? "right" : spaceLeft >= estW ? "left" : "right";
      const py = yPct / 100;
      const vShiftPx = edgePadding - 2 * edgePadding * py;
      const topCss =
        Math.abs(vShiftPx) < 0.05
          ? `${(py * 100).toFixed(2)}%`
          : `calc(${(py * 100).toFixed(2)}% + ${vShiftPx.toFixed(1)}px)`;
      const translateY = `translateY(-${(py * 100).toFixed(2)}%)`;

      if (side === "right") {
        const leftPx = Math.max(edgePadding, Math.min(anchorX + offset, w - estW - edgePadding));
        return {
          resolvedSide: "right",
          xPct,
          yPct,
          clampedLeft: Number(leftPx.toFixed(1)),
          clampedRight: Number((leftPx + estW).toFixed(1)),
          style: {
            left: `clamp(${edgePadding}px, calc(${xPct.toFixed(2)}% + ${offset}px), max(${edgePadding}px, calc(100% - ${Math.round(estW + edgePadding)}px)))`,
            top: topCss,
            transform: translateY,
          },
        };
      }

      const rightEdgePx = Math.min(w - edgePadding, Math.max(estW + edgePadding, anchorX - offset));
      return {
        resolvedSide: "left",
        xPct,
        yPct,
        clampedLeft: Number((rightEdgePx - estW).toFixed(1)),
        clampedRight: Number(rightEdgePx.toFixed(1)),
        style: {
          right: `clamp(${edgePadding}px, calc(${(100 - xPct).toFixed(2)}% + ${offset}px), max(${edgePadding}px, calc(100% - ${Math.round(estW + edgePadding)}px)))`,
          top: topCss,
          transform: translateY,
        },
      };
    }

    // 窄容器无法左右并排时，自动回落到上下悬浮并横向安全夹紧
    const fallbackSide: "top" | "bottom" = yPct >= 48 ? "top" : "bottom";
    const horiz = computeHorizontalClamped(xPct);
    return {
      resolvedSide: fallbackSide,
      xPct,
      yPct,
      clampedLeft: horiz.clampedLeft,
      clampedRight: horiz.clampedRight,
      style:
        fallbackSide === "top"
          ? {
              left: horiz.leftCss,
              bottom: `calc(${(100 - yPct).toFixed(2)}% + ${offset}px)`,
              transform: horiz.translateX,
            }
          : {
              left: horiz.leftCss,
              top: `calc(${yPct.toFixed(2)}% + ${offset}px)`,
              transform: horiz.translateX,
            },
    };
  }

  const spaceAbove = anchorY - offset - edgePadding;
  const spaceBelow = h - anchorY - offset - edgePadding;
  const minVert = Math.min(estH, h * 0.42);
  const resolvedSide: "top" | "bottom" =
    placement === "top"
      ? spaceAbove < minVert && spaceBelow > spaceAbove
        ? "bottom"
        : "top"
      : spaceBelow < minVert && spaceAbove > spaceBelow
        ? "top"
        : "bottom";

  const horiz = computeHorizontalClamped(xPct);
  return {
    resolvedSide,
    xPct,
    yPct,
    clampedLeft: horiz.clampedLeft,
    clampedRight: horiz.clampedRight,
    style:
      resolvedSide === "top"
        ? {
            left: horiz.leftCss,
            bottom: `calc(${(100 - yPct).toFixed(2)}% + ${offset}px)`,
            transform: horiz.translateX,
          }
        : {
            left: horiz.leftCss,
            top: `calc(${yPct.toFixed(2)}% + ${offset}px)`,
            transform: horiz.translateX,
          },
  };
}

export interface ChartFloatingTooltipProps extends ChartFloatingTooltipPositionInput {
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/** 零回流、防裁切的图表定位浮层包装器：始终 pointer-events-none，不抢占鼠标事件、不触发布局抖动。 */
export function ChartFloatingTooltip({
  children,
  className,
  "data-testid": testId,
  ...positionProps
}: ChartFloatingTooltipProps) {
  const layout = computeFloatingTooltipPosition(positionProps);
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={testId}
      data-tooltip-side={layout.resolvedSide}
      className={cn(
        "pointer-events-none absolute z-30 transition-[opacity,transform] duration-150 ease-out",
        positionProps.aboveContainer && "bottom-full mb-2",
        className,
      )}
      style={layout.style}
    >
      {children}
    </div>
  );
}

export interface ChartTooltipCardProps {
  title: ReactNode;
  value?: ReactNode;
  subtitle?: ReactNode;
  categoryId?: string | null;
  iconKey?: string | null;
  merchant?: string | null;
  icon?: LucideIcon;
  children?: ReactNode;
  className?: string;
}

/** 统一玻璃质感图表 Tooltip 容器 */
export function ChartTooltipCard({
  title,
  value,
  subtitle,
  categoryId,
  iconKey,
  merchant,
  icon: Icon,
  children,
  className,
}: ChartTooltipCardProps) {
  return (
    <div
      className={cn(
        "ys-paper-tooltip pointer-events-none min-w-[180px] max-w-[280px] px-3 py-2 text-xs",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-4 font-medium whitespace-nowrap text-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          {categoryId !== undefined && categoryId !== null ? (
            <CategoryIconBadge categoryId={categoryId} iconKey={iconKey} size="xs" />
          ) : merchant ? (
            <BrandIcon merchant={merchant} size="xs" decorative />
          ) : Icon ? (
            <span
              className="grid size-5 shrink-0 place-items-center rounded-[6px] border border-border/60 bg-muted/50 text-muted-foreground"
              aria-hidden="true"
            >
              <Icon className="size-3" strokeWidth={1.85} />
            </span>
          ) : null}
          <span className="truncate">{title}</span>
        </span>
        {value != null && <span className="num shrink-0 font-semibold">{value}</span>}
      </div>
      {subtitle != null && <div className="mt-0.5 text-2xs text-muted-foreground">{subtitle}</div>}
      {children != null && (
        <div className="mt-1.5 flex flex-col gap-1 border-t border-border/70 pt-1.5">{children}</div>
      )}
    </div>
  );
}

export interface ChartTooltipRowProps {
  label: ReactNode;
  value: ReactNode;
  color?: string;
  swatch?: "square" | "dot";
  categoryId?: string | null;
  iconKey?: string | null;
  merchant?: string | null;
  icon?: LucideIcon;
  badge?: string;
  valueClassName?: string;
  dimmed?: boolean;
}

/** 统一图标增强 Tooltip 明细行（优先渲染 CategoryIconBadge / BrandIcon / Lucide 图标，其次色点）。 */
export function ChartTooltipRow({
  label,
  value,
  color,
  swatch = "square",
  categoryId,
  iconKey,
  merchant,
  icon: Icon,
  badge,
  valueClassName,
  dimmed = false,
}: ChartTooltipRowProps) {
  return (
    <div className={cn("num flex items-center justify-between gap-4 whitespace-nowrap", dimmed && "opacity-55")}>
      <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        {categoryId !== undefined && categoryId !== null ? (
          <CategoryIconBadge categoryId={categoryId} iconKey={iconKey} size="xs" />
        ) : merchant ? (
          <BrandIcon merchant={merchant} size="xs" decorative />
        ) : Icon ? (
          <span
            className="grid size-5 shrink-0 place-items-center rounded-[6px] border border-border/60 bg-muted/50 text-muted-foreground"
            style={color ? { color } : undefined}
            aria-hidden="true"
          >
            <Icon className="size-3" strokeWidth={1.85} />
          </span>
        ) : color ? (
          <span
            className={cn("size-2 shrink-0", swatch === "dot" ? "rounded-full" : "rounded-[2px]")}
            style={{ backgroundColor: color }}
            aria-hidden="true"
          />
        ) : null}
        <span className="truncate">{label}</span>
        {badge && (
          <span className="shrink-0 rounded bg-muted px-1 py-0 text-2xs font-normal text-muted-foreground">
            {badge}
          </span>
        )}
      </span>
      <span className={cn("shrink-0 font-medium text-foreground", valueClassName)}>{value}</span>
    </div>
  );
}

/** SVG 柱状柔和渐变定义（支持纵向或横向条形）。 */
export function ChartBarGradientDef({
  id,
  color,
  topOpacity = 0.96,
  bottomOpacity = 0.66,
  direction = "vertical",
}: {
  id: string;
  color: string;
  topOpacity?: number;
  bottomOpacity?: number;
  direction?: "vertical" | "horizontal";
}) {
  const isHoriz = direction === "horizontal";
  return (
    <linearGradient id={id} x1="0" y1="0" x2={isHoriz ? "1" : "0"} y2={isHoriz ? "0" : "1"}>
      <stop offset="0%" stopColor={color} stopOpacity={isHoriz ? bottomOpacity : topOpacity} />
      <stop offset="100%" stopColor={color} stopOpacity={isHoriz ? topOpacity : bottomOpacity} />
    </linearGradient>
  );
}

/** 倾斜铅笔线与轻底色，线条在不同屏宽下保持相同间距。 */
export function ChartAreaGradientDef({
  id,
  color,
  topOpacity = 0.28,
  bottomOpacity = 0.02,
}: {
  id: string;
  color: string;
  topOpacity?: number;
  bottomOpacity?: number;
}) {
  return (
    <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(36)">
      <rect width="6" height="6" fill={color} fillOpacity={bottomOpacity + topOpacity * .24} />
      <path d="M1 0L1.15 6" stroke={color} strokeOpacity={topOpacity} strokeWidth="1.15" />
    </pattern>
  );
}

/**
 * 切换某个系列的静默隐藏状态；若会导致所有系列均被隐藏，则自动清空以恢复全部显示。
 */
export function toggleSeriesMute(
  muted: ReadonlySet<string>,
  key: string,
  allKeys: readonly string[],
): Set<string> {
  if (allKeys.length === 0) return new Set();
  const next = new Set<string>();
  for (const k of allKeys) {
    if (muted.has(k)) next.add(k);
  }
  if (next.has(key)) {
    next.delete(key);
    return next;
  }
  if (!allKeys.includes(key)) {
    return next;
  }
  next.add(key);
  if (allKeys.every((k) => next.has(k))) {
    return new Set();
  }
  return next;
}

/**
 * 独显（Isolate）切换：双击或 Alt+点击某系列时仅保留该系列；若已独显该系列则恢复全部。
 */
export function toggleSeriesIsolate(
  muted: ReadonlySet<string>,
  key: string,
  allKeys: readonly string[],
): Set<string> {
  if (allKeys.length <= 1 || !allKeys.includes(key)) return new Set();
  const alreadyIsolated = !muted.has(key) && allKeys.every((k) => k === key || muted.has(k));
  if (alreadyIsolated) {
    return new Set();
  }
  return new Set(allKeys.filter((k) => k !== key));
}

/**
 * 计算系列不透明度：被静默返回 0；有悬停焦点且非当前系列返回 0.22；其余返回 1。
 */
export function computeSeriesOpacity(
  key: string,
  hoveredKey: string | null,
  muted: ReadonlySet<string>,
): number {
  if (muted.has(key)) return 0;
  if (hoveredKey != null && hoveredKey !== key) return 0.22;
  return 1;
}

/** 管理图表系列悬停交叉高亮、单击隐藏与双击/Alt+点击独显状态。 */
export function useInteractiveSeries(allKeys: readonly string[]) {
  const [rawMuted, setRawMuted] = useState<Set<string>>(() => new Set());
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const muted = useMemo(() => {
    if (rawMuted.size === 0 || allKeys.length === 0) return new Set<string>();
    const valid = new Set<string>();
    for (const k of allKeys) {
      if (rawMuted.has(k)) valid.add(k);
    }
    return valid.size >= allKeys.length ? new Set<string>() : valid;
  }, [rawMuted, allKeys]);

  const toggleMute = (key: string) => {
    setRawMuted((prev) => toggleSeriesMute(prev, key, allKeys));
  };

  const isolate = (key: string) => {
    setRawMuted((prev) => toggleSeriesIsolate(prev, key, allKeys));
  };

  const reset = () => {
    setRawMuted(new Set());
    setHoveredKey(null);
  };

  const isMuted = (key: string) => muted.has(key);
  const getOpacity = (key: string) => computeSeriesOpacity(key, hoveredKey, muted);

  return {
    muted,
    hoveredKey,
    setHoveredKey,
    toggleMute,
    isolate,
    reset,
    isMuted,
    getOpacity,
    hasMuted: muted.size > 0,
  };
}

export interface InteractiveLegendItem {
  key: string;
  label: string;
  color: string;
  categoryId?: string | null;
  iconKey?: string | null;
  merchant?: string | null;
  icon?: LucideIcon;
  dashed?: boolean;
  meta?: string;
}

/** 支持图标徽章、悬停交叉高亮、静默切换与独显重置的交互式图表图例。 */
export function InteractiveChartLegend({
  items,
  muted,
  hoveredKey,
  onHover,
  onToggleMute,
  onIsolate,
  onReset,
  className,
}: {
  items: readonly InteractiveLegendItem[];
  muted: ReadonlySet<string>;
  hoveredKey: string | null;
  onHover?: (key: string | null) => void;
  onToggleMute: (key: string) => void;
  onIsolate?: (key: string) => void;
  onReset?: () => void;
  className?: string;
}) {
  const hasMuted = items.some((item) => muted.has(item.key));

  return (
    <div
      className={cn("flex flex-wrap items-center gap-1.5", className)}
      role="group"
      aria-label="图表系列交互图例（点击隐藏或显示，双击或 Alt+点击独显）"
    >
      {items.map((item) => {
        const isMuted = muted.has(item.key);
        const isHovered = hoveredKey === item.key;
        const isDimmed = hoveredKey != null && hoveredKey !== item.key && !isMuted;
        const Icon = item.icon;
        const hasBadge = (item.categoryId !== undefined && item.categoryId !== null) || Boolean(item.merchant);

        return (
          <button
            key={item.key}
            type="button"
            aria-pressed={!isMuted}
            onMouseEnter={() => onHover?.(item.key)}
            onMouseLeave={() => onHover?.(null)}
            onFocus={() => onHover?.(item.key)}
            onBlur={() => onHover?.(null)}
            onClick={(e) => {
              if (e.altKey && onIsolate) {
                onIsolate(item.key);
              } else {
                onToggleMute(item.key);
              }
            }}
            onDoubleClick={() => onIsolate?.(item.key)}
            className={cn(
              "inline-flex h-6 items-center gap-1.5 rounded-full border text-xs font-medium transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-8",
              hasBadge ? "pr-2 pl-0.5 max-md:pr-2.5 max-md:pl-1" : "px-2 max-md:px-2.5",
              isMuted
                ? "border-border/60 bg-muted/30 text-muted-foreground line-through opacity-55 hover:opacity-85"
                : isHovered
                  ? "border-primary/50 bg-primary/10 text-foreground shadow-xs"
                  : "border-border bg-card text-foreground hover:bg-muted/50",
              isDimmed && "opacity-50",
            )}
          >
            {item.categoryId !== undefined && item.categoryId !== null ? (
              <CategoryIconBadge categoryId={item.categoryId} iconKey={item.iconKey} size="xs" />
            ) : item.merchant ? (
              <BrandIcon merchant={item.merchant} size="xs" decorative />
            ) : Icon ? (
              <Icon className="size-3 shrink-0" style={{ color: item.color }} aria-hidden="true" />
            ) : item.dashed ? (
              <span
                className="inline-block h-0.5 w-3 border-t-2 border-dashed"
                style={{ borderColor: item.color }}
                aria-hidden="true"
              />
            ) : (
              <span
                className="inline-block size-2 shrink-0 rounded-full"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
            )}
            <span className="truncate">{item.label}</span>
            {item.meta && !isMuted && <span className="num text-2xs text-muted-foreground">{item.meta}</span>}
          </button>
        );
      })}
      {hasMuted && onReset && (
        <button
          type="button"
          onClick={onReset}
          className="inline-flex h-6 items-center rounded-full border border-border/80 bg-muted/40 px-2 text-2xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-8 max-md:px-2.5"
        >
          重置筛选
        </button>
      )}
    </div>
  );
}

export interface MobileChartReadoutItem {
  title: string;
  value: string;
  subtitle?: string;
  categoryId?: string | null;
  iconKey?: string | null;
  merchant?: string | null;
  icon?: LucideIcon;
  color?: string;
}

/** 移动端固定于图上方的触屏读数条，避免手指按压遮挡悬浮 Tooltip 并提供快捷「详情」下钻。 */
export function MobileChartReadoutBar({
  activeItem,
  onInspect,
  onDismiss,
  className,
}: {
  activeItem: MobileChartReadoutItem | null;
  onInspect?: () => void;
  onDismiss?: () => void;
  className?: string;
}) {
  if (!activeItem) return null;
  const Icon = activeItem.icon;

  return (
    <div
      data-testid="mobile-chart-readout-bar"
      className={cn(
        "flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/35 px-3 py-1.5 text-xs md:hidden",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {activeItem.categoryId !== undefined && activeItem.categoryId !== null ? (
          <CategoryIconBadge categoryId={activeItem.categoryId} iconKey={activeItem.iconKey} size="xs" />
        ) : activeItem.merchant ? (
          <BrandIcon merchant={activeItem.merchant} size="xs" decorative />
        ) : Icon ? (
          <span
            className="grid size-5 shrink-0 place-items-center rounded-[6px] border border-border/60 bg-background/80 text-muted-foreground"
            style={activeItem.color ? { color: activeItem.color } : undefined}
            aria-hidden="true"
          >
            <Icon className="size-3" strokeWidth={1.85} />
          </span>
        ) : activeItem.color ? (
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: activeItem.color }}
            aria-hidden="true"
          />
        ) : null}
        <div className="min-w-0">
          <div className="flex items-baseline gap-1.5">
            <span className="truncate font-medium text-foreground">{activeItem.title}</span>
            <span className="num shrink-0 font-semibold text-foreground">{activeItem.value}</span>
          </div>
          {activeItem.subtitle && (
            <div className="num truncate text-2xs text-muted-foreground">{activeItem.subtitle}</div>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {onInspect && (
          <button
            type="button"
            onClick={onInspect}
            className="inline-flex h-6 items-center rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-8"
          >
            详情
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="收起读数条"
            className="inline-flex h-6 items-center rounded-md px-1.5 text-2xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-8"
          >
            收起
          </button>
        )}
      </div>
    </div>
  );
}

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
              "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-2xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-8",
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
        <span className="hidden text-2xs text-muted-foreground sm:inline">· {hint}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {onPrev && onNext && index != null && total != null && total > 1 && (
          <>
            <button
              type="button"
              disabled={index <= 0}
              onClick={onPrev}
              aria-label="上一个数据点"
              className="grid size-6 place-items-center rounded border border-border bg-card text-foreground transition-colors hover:bg-muted disabled:opacity-40 max-md:size-8"
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={index >= total - 1}
              onClick={onNext}
              aria-label="下一个数据点"
              className="grid size-6 place-items-center rounded border border-border bg-card text-foreground transition-colors hover:bg-muted disabled:opacity-40 max-md:size-8"
            >
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </button>
          </>
        )}
        {onInspect && (
          <button
            type="button"
            onClick={onInspect}
            className="h-6 rounded border border-border bg-card px-2 text-2xs font-medium text-foreground transition-colors hover:bg-muted max-md:h-8"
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
            className="pointer-events-none z-50 max-w-72 rounded-xl border border-border/80 bg-popover/95 px-2.5 py-2 text-xs text-popover-foreground shadow-lg backdrop-blur-md"
          >
            {content}
            <Tooltip.Arrow className="fill-popover/95" />
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
