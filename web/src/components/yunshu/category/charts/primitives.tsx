import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { cn } from "@/lib/utils";
import type { DeltaTone } from "./chart-math";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** Heat levels as produced by `ratioToHeatLevel` (lib/derive/category-analytics). */
export type HeatLevel = 0 | 1 | 2 | 3 | 4;

/**
 * Four-step heat ramp on the accent token, shared by the weekday heatmap and the trend matrix so
 * both read on one scale. Level 0 is a muted empty cell, never a tinted zero.
 */
export function heatCellStyle(level: HeatLevel): CSSProperties {
  if (level === 0) return { backgroundColor: "var(--muted)", opacity: 0.45 };
  if (level === 1) return { backgroundColor: "color-mix(in oklab, var(--series-accent) 18%, transparent)" };
  if (level === 2) return { backgroundColor: "color-mix(in oklab, var(--series-accent) 36%, transparent)" };
  if (level === 3) return { backgroundColor: "color-mix(in oklab, var(--series-accent) 62%, transparent)" };
  return { backgroundColor: "var(--series-accent)" };
}

/** Legend for the heat ramp: 低 ▢▢▢▢ 高 */
export function HeatScaleLegend() {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span>低</span>
      {([1, 2, 3, 4] as const).map((lv) => (
        <span key={lv} className="inline-block h-2.5 w-4 rounded-[3px]" style={heatCellStyle(lv)} aria-hidden="true" />
      ))}
      <span>高</span>
    </span>
  );
}

/** Text colour for a signed change, see `deltaTone`. */
export const DELTA_TEXT_CLASS: Record<DeltaTone, string> = {
  positive: "text-positive",
  negative: "text-negative",
  neutral: "text-muted-foreground",
};

/** Bar fill for a signed change, see `deltaTone`. */
export const DELTA_FILL: Record<DeltaTone, string> = {
  positive: "var(--state-positive)",
  negative: "var(--state-negative)",
  neutral: "var(--state-neutral)",
};

/** Pressed / resting look for in-chart toggle chips (compare categories, exclude the outlier, …). */
export function toggleChipClass(active: boolean): string {
  return active
    ? "border-primary/50 bg-primary/10 font-medium text-foreground"
    : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground";
}

export interface FloatingTooltipPositionInput {
  /** Anchor X inside container coordinates (px). */
  x: number;
  /** Anchor Y inside container coordinates (px). */
  y: number;
  /** Width of the `position: relative` plot container (px). */
  containerWidth: number;
  /** Height of the `position: relative` plot container (px). */
  containerHeight: number;
  /** Tooltip box width (measured or estimated, px). Defaults to 204. */
  tooltipWidth?: number;
  /** Tooltip box height (measured or estimated, px). Defaults to 112. */
  tooltipHeight?: number;
  /** Horizontal gap away from anchor (px). Defaults to 12. */
  offsetX?: number;
  /** Vertical gap away from anchor (px). Defaults to 12. */
  offsetY?: number;
  /** Safe inner margin from all four container edges (px). Defaults to 8. */
  padding?: number;
  /** Preferred side before auto-flipping on overflow. Defaults to "right". */
  preferHorizontal?: "right" | "left";
  /** Preferred vertical side before auto-flipping on overflow. Defaults to "above". */
  preferVertical?: "above" | "below";
}

export interface FloatingTooltipPosition {
  left: number;
  top: number;
  horizontal: "right" | "left";
  vertical: "above" | "below";
}

/**
 * Computes edge-clamped, auto-flipping coordinates for an `absolute` floating chart tooltip inside
 * a `relative` plot wrapper. Pure & deterministic so SSR and unit tests match runtime geometry.
 */
export function computeFloatingTooltipPosition({
  x,
  y,
  containerWidth,
  containerHeight,
  tooltipWidth = 204,
  tooltipHeight = 112,
  offsetX = 12,
  offsetY = 12,
  padding = 8,
  preferHorizontal = "right",
  preferVertical = "above",
}: FloatingTooltipPositionInput): FloatingTooltipPosition {
  const safeW = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 560;
  const safeH = Number.isFinite(containerHeight) && containerHeight > 0 ? containerHeight : 250;
  const safeX = Number.isFinite(x) ? Math.min(safeW, Math.max(0, x)) : safeW / 2;
  const safeY = Number.isFinite(y) ? Math.min(safeH, Math.max(0, y)) : safeH / 2;
  const safeOffsetX = Number.isFinite(offsetX) && offsetX >= 0 ? offsetX : 12;
  const safeOffsetY = Number.isFinite(offsetY) && offsetY >= 0 ? offsetY : 12;
  const rawPad = Number.isFinite(padding) && padding >= 0 ? padding : 8;
  const pad = Math.min(rawPad, safeW / 4, safeH / 4);

  const maxAllowedW = Math.max(1, safeW - pad * 2);
  const maxAllowedH = Math.max(1, safeH - pad * 2);
  const boxW = Math.min(
    Number.isFinite(tooltipWidth) && tooltipWidth > 0 ? tooltipWidth : 204,
    maxAllowedW,
  );
  const boxH = Math.min(
    Number.isFinite(tooltipHeight) && tooltipHeight > 0 ? tooltipHeight : 112,
    maxAllowedH,
  );

  const rightLeft = safeX + safeOffsetX;
  const leftLeft = safeX - safeOffsetX - boxW;
  const fitsRight = rightLeft + boxW <= safeW - pad;
  const fitsLeft = leftLeft >= pad;

  let horizontal: "right" | "left";
  let rawLeft: number;
  if (preferHorizontal === "right") {
    if (fitsRight) {
      horizontal = "right";
      rawLeft = rightLeft;
    } else if (fitsLeft) {
      horizontal = "left";
      rawLeft = leftLeft;
    } else {
      horizontal = safeW - safeX >= safeX ? "right" : "left";
      rawLeft = horizontal === "right" ? rightLeft : leftLeft;
    }
  } else if (fitsLeft) {
    horizontal = "left";
    rawLeft = leftLeft;
  } else if (fitsRight) {
    horizontal = "right";
    rawLeft = rightLeft;
  } else {
    horizontal = safeX >= safeW - safeX ? "left" : "right";
    rawLeft = horizontal === "left" ? leftLeft : rightLeft;
  }

  const aboveTop = safeY - safeOffsetY - boxH;
  const belowTop = safeY + safeOffsetY;
  const fitsAbove = aboveTop >= pad;
  const fitsBelow = belowTop + boxH <= safeH - pad;

  let vertical: "above" | "below";
  let rawTop: number;
  if (preferVertical === "above") {
    if (fitsAbove) {
      vertical = "above";
      rawTop = aboveTop;
    } else if (fitsBelow) {
      vertical = "below";
      rawTop = belowTop;
    } else {
      vertical = safeY < safeH / 2 ? "below" : "above";
      rawTop = vertical === "below" ? belowTop : aboveTop;
    }
  } else if (fitsBelow) {
    vertical = "below";
    rawTop = belowTop;
  } else if (fitsAbove) {
    vertical = "above";
    rawTop = aboveTop;
  } else {
    vertical = safeY > safeH / 2 ? "above" : "below";
    rawTop = vertical === "above" ? aboveTop : belowTop;
  }

  const maxLeft = Math.max(pad, safeW - boxW - pad);
  const maxTop = Math.max(pad, safeH - boxH - pad);

  return {
    left: Math.round(Math.min(maxLeft, Math.max(pad, rawLeft))),
    top: Math.round(Math.min(maxTop, Math.max(pad, rawTop))),
    horizontal,
    vertical,
  };
}

export interface CategoryFloatingTooltipProps {
  /** Anchor X inside the enclosing `<div className="relative">` (px or SVG viewBox units). */
  x: number;
  /** Anchor Y inside the enclosing `<div className="relative">` (px or SVG viewBox units). */
  y: number;
  /** Container width matching the anchor coordinate system (px or SVG viewBox width). */
  containerWidth: number;
  /** Container height matching the anchor coordinate system (px or SVG viewBox height). */
  containerHeight: number;
  /** Header title; omit to render `children` directly inside the popover surface. */
  title?: ReactNode;
  /** Optional right-aligned headline figure in the header. */
  value?: ReactNode;
  /** Optional semantic class for the header value (e.g. `DELTA_TEXT_CLASS[tone]`). */
  valueClassName?: string;
  /** Optional secondary line under the header. */
  subtitle?: ReactNode;
  /** Optional category icon badge in the header. */
  categoryId?: string | null;
  iconKey?: string | null;
  /** Optional Lucide icon fallback when no `categoryId` is given. */
  icon?: LucideIcon;
  /** Optional inline badge next to the header title. */
  badge?: string;
  /** Key/value detail rows or custom popover content. */
  children?: ReactNode;
  /** Initial box estimates before live DOM measurement runs. */
  estimatedWidth?: number;
  estimatedHeight?: number;
  offsetX?: number;
  offsetY?: number;
  padding?: number;
  preferHorizontal?: "right" | "left";
  preferVertical?: "above" | "below";
  className?: string;
  testId?: string;
}

/**
 * Self-contained edge-clamped floating tooltip for all category analytics charts.
 * Always `position: absolute; pointer-events: none; z-30` inside a `<div className="relative">`
 * plot wrapper so hovering nodes never shifts layout height (`0px` delta) or triggers hover flicker.
 */
export function CategoryFloatingTooltip({
  x,
  y,
  containerWidth,
  containerHeight,
  title,
  value,
  valueClassName,
  subtitle,
  categoryId,
  iconKey,
  icon: Icon,
  badge,
  children,
  estimatedWidth = 204,
  estimatedHeight = 112,
  offsetX = 12,
  offsetY = 12,
  padding = 8,
  preferHorizontal = "right",
  preferVertical = "above",
  className,
  testId = "category-floating-tooltip",
}: CategoryFloatingTooltipProps) {
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<{
    boxW: number;
    boxH: number;
    parentW: number;
    parentH: number;
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    const el = tooltipRef.current;
    if (!el) return;
    const boxW = el.offsetWidth;
    const boxH = el.offsetHeight;
    const parent = el.offsetParent as HTMLElement | null;
    const parentW = parent?.clientWidth ?? 0;
    const parentH = parent?.clientHeight ?? 0;
    if (boxW <= 0 && boxH <= 0) return;
    setMeasured((prev) => {
      if (
        prev &&
        Math.abs(prev.boxW - boxW) < 1 &&
        Math.abs(prev.boxH - boxH) < 1 &&
        Math.abs(prev.parentW - parentW) < 1 &&
        Math.abs(prev.parentH - parentH) < 1
      ) {
        return prev;
      }
      return { boxW, boxH, parentW, parentH };
    });
  }, [x, y, containerWidth, containerHeight, title, value, subtitle, children]);

  const hasLiveParent = measured != null && measured.parentW > 0 && measured.parentH > 0;
  const effContainerW = hasLiveParent ? measured.parentW : containerWidth;
  const effContainerH = hasLiveParent ? measured.parentH : containerHeight;
  const scaleX = hasLiveParent && containerWidth > 0 ? measured.parentW / containerWidth : 1;
  const scaleY = hasLiveParent && containerHeight > 0 ? measured.parentH / containerHeight : 1;

  const pos = computeFloatingTooltipPosition({
    x: x * scaleX,
    y: y * scaleY,
    containerWidth: effContainerW,
    containerHeight: effContainerH,
    tooltipWidth: measured && measured.boxW > 0 ? measured.boxW : estimatedWidth,
    tooltipHeight: measured && measured.boxH > 0 ? measured.boxH : estimatedHeight,
    offsetX,
    offsetY,
    padding,
    preferHorizontal,
    preferVertical,
  });

  return (
    <div
      ref={tooltipRef}
      data-testid={testId}
      data-placement-x={pos.horizontal}
      data-placement-y={pos.vertical}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className={cn(
        "pointer-events-none absolute z-30 min-w-44 max-w-[calc(100%-16px)] rounded-xl border border-border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-lg backdrop-blur-md motion-safe:transition-[left,top] motion-safe:duration-75 motion-safe:ease-out",
        className,
      )}
    >
      {title != null ? (
        <>
          <div className="flex items-center justify-between gap-4 font-medium whitespace-nowrap text-foreground">
            <span className="flex min-w-0 items-center gap-1.5">
              {categoryId !== undefined && categoryId !== null ? (
                <CategoryIconBadge categoryId={categoryId} iconKey={iconKey} size="xs" />
              ) : Icon ? (
                <span
                  className="grid size-5 shrink-0 place-items-center rounded-[6px] border border-border/60 bg-muted/50 text-muted-foreground"
                  aria-hidden="true"
                >
                  <Icon className="size-3" strokeWidth={1.85} />
                </span>
              ) : null}
              <span className="truncate">{title}</span>
              {badge && (
                <span className="shrink-0 rounded bg-muted px-1 py-0 text-[11px] font-normal text-muted-foreground">
                  {badge}
                </span>
              )}
            </span>
            {value != null && <span className={cn("num shrink-0 font-semibold", valueClassName)}>{value}</span>}
          </div>
          {subtitle != null && <div className="mt-0.5 text-[11px] text-muted-foreground">{subtitle}</div>}
          {children != null && (
            <div className="mt-1.5 flex flex-col gap-1 border-t border-border/70 pt-1.5">{children}</div>
          )}
        </>
      ) : (
        children
      )}
    </div>
  );
}

/**
 * Shell for every SVG tooltip in the category charts: one surface, one 12px scale, a title
 * line with its headline figure, then aligned key/value rows under a hairline.
 */
export function ChartTooltipCard({
  title,
  value,
  children,
  className,
}: {
  title: ReactNode;
  value?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "min-w-44 rounded-xl border border-border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-lg backdrop-blur-md",
        className,
      )}
    >
      <div className="flex items-baseline justify-between gap-4 font-medium whitespace-nowrap text-foreground">
        <span>{title}</span>
        {value != null && <span className="num">{value}</span>}
      </div>
      {children != null && (
        <div className="mt-1.5 flex flex-col gap-0.5 border-t border-border pt-1.5">{children}</div>
      )}
    </div>
  );
}

/** One tooltip row: swatch · label … value, the value right-aligned on tabular figures. */
export function ChartTooltipRow({
  label,
  value,
  color,
  swatch = "square",
  valueClassName,
}: {
  label: ReactNode;
  value: ReactNode;
  color?: string;
  swatch?: "square" | "dot";
  valueClassName?: string;
}) {
  return (
    <div className="num flex items-center justify-between gap-4 whitespace-nowrap">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        {color && (
          <span
            className={cn("size-2 shrink-0", swatch === "dot" ? "rounded-full" : "rounded-[2px]")}
            style={{ backgroundColor: color }}
            aria-hidden="true"
          />
        )}
        {label}
      </span>
      <span className={cn("font-medium text-foreground", valueClassName)}>{value}</span>
    </div>
  );
}
