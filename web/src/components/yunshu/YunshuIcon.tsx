import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type YunshuIconTone = "accent" | "neutral" | "positive" | "warning" | "negative" | "info";
export type YunshuIconPlate = "tinted" | "glass" | "plain";
export type YunshuIconSize = "xs" | "sm" | "md" | "lg";

export const YUNSHU_ICON_TONES: readonly YunshuIconTone[] = [
  "accent",
  "neutral",
  "positive",
  "warning",
  "negative",
  "info",
] as const;

export const YUNSHU_ICON_PLATES: readonly YunshuIconPlate[] = ["tinted", "glass", "plain"] as const;

export const YUNSHU_ICON_SIZE_CLASSES: Record<YunshuIconSize, string> = {
  xs: "size-5 rounded-[6px]",
  sm: "size-6 rounded-[8px]",
  md: "size-8 rounded-[10px]",
  lg: "size-10 rounded-[13px]",
};

export const YUNSHU_ICON_GLYPH_CLASSES: Record<YunshuIconSize, string> = {
  xs: "size-3",
  sm: "size-3.5",
  md: "size-4",
  lg: "size-5",
};

export const YUNSHU_ICON_PLATE_CLASSES: Record<YunshuIconPlate, string> = {
  tinted: "ys-icon-plate",
  glass: "ys-icon-plate-glass",
  plain: "ys-icon-plate-plain",
};

export const YUNSHU_ICON_STROKE_WIDTH = 1.85;

export function resolveYunshuIconA11yProps({
  decorative,
  label,
}: {
  decorative?: boolean;
  label?: string;
}): { "aria-hidden": true } | { role: "img"; "aria-label": string } {
  const trimmed = label?.trim() ?? "";
  if (decorative === true || trimmed.length === 0) {
    return { "aria-hidden": true };
  }
  return { role: "img", "aria-label": trimmed };
}

export function resolveYunshuIconClasses({
  plate = "tinted",
  size = "sm",
  className,
}: {
  plate?: YunshuIconPlate;
  size?: YunshuIconSize;
  className?: string;
}): string {
  return cn(
    "grid shrink-0 place-items-center",
    YUNSHU_ICON_PLATE_CLASSES[plate],
    YUNSHU_ICON_SIZE_CLASSES[size],
    className,
  );
}

export interface YunshuIconProps {
  icon: LucideIcon;
  tone?: YunshuIconTone;
  plate?: YunshuIconPlate;
  size?: YunshuIconSize;
  decorative?: boolean;
  label?: string;
  className?: string;
}

/**
 * 统一 Soft Duotone Squircle 图标底板：四档超椭圆圆角 + 语义色混色底板 + 统一 1.85 描边。
 * 颜色全部经由 style.css 的 data-tone CSS 变量驱动，不在 TSX 中硬编码任何颜色值。
 */
export function YunshuIcon({
  icon: Icon,
  tone = "neutral",
  plate = "tinted",
  size = "sm",
  decorative,
  label,
  className,
}: YunshuIconProps) {
  const a11yProps = resolveYunshuIconA11yProps({ decorative, label });
  return (
    <span
      data-ys-icon="true"
      data-tone={tone}
      data-plate={plate}
      data-size={size}
      className={resolveYunshuIconClasses({ plate, size, className })}
      {...a11yProps}
    >
      <Icon
        className={cn(YUNSHU_ICON_GLYPH_CLASSES[size], "shrink-0")}
        strokeWidth={YUNSHU_ICON_STROKE_WIDTH}
        aria-hidden="true"
        focusable="false"
      />
    </span>
  );
}
