import type { CSSProperties } from "react";
import { resolveCategoryIcon } from "@/lib/categories";
import { resolveCategoryTokens } from "@/lib/category-palette";
import { cn } from "@/lib/utils";

const PLATE_SIZE = {
  xs: "size-5 rounded-[6px]",
  sm: "size-6 rounded-[8px]",
  md: "size-8 rounded-[10px]",
  lg: "size-10 rounded-[13px]",
} as const;

const GLYPH_SIZE = {
  xs: "size-3",
  sm: "size-3.5",
  md: "size-4",
  lg: "size-5",
} as const;

export interface CategoryIconBadgeProps {
  categoryId?: string | null;
  iconKey?: string | null;
  size?: keyof typeof PLATE_SIZE;
  className?: string;
}

/** 统一分类徽章底板：Soft Duotone Squircle（color-mix 淡底 + 柔和描边 + 顶部内高光），无硬编码 hex。 */
export function CategoryIconBadge({ categoryId, iconKey, size = "sm", className }: CategoryIconBadgeProps) {
  const Icon = resolveCategoryIcon(categoryId, iconKey);
  const tokens = resolveCategoryTokens(categoryId, iconKey);
  return (
    <span
      className={cn("ys-icon-plate grid shrink-0 place-items-center", PLATE_SIZE[size], className)}
      style={{ "--ys-plate-color": tokens.color } as CSSProperties}
      aria-hidden="true"
    >
      <Icon className={GLYPH_SIZE[size]} strokeWidth={1.85} aria-hidden="true" focusable="false" />
    </span>
  );
}
