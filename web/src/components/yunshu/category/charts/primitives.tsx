import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { DeltaTone } from "./chart-math";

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

/**
 * Shell for every Recharts tooltip in the category charts: one surface, one 12px scale, a title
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
        "min-w-44 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md",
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
