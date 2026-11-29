import { resolveCategoryIcon } from "@/lib/categories";
import { resolveCategoryTokens } from "@/lib/category-palette";
import { cn } from "@/lib/utils";

const PLATE_SIZE = {
  xs: "size-5 rounded",
  sm: "size-6 rounded-md",
  md: "size-8 rounded-lg",
  lg: "size-10 rounded-xl",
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

/** 统一分类徽章底板：用 --cat-N-bg 淡底配合 --cat-N 语义色线描图标，无硬编码 hex。 */
export function CategoryIconBadge({ categoryId, iconKey, size = "sm", className }: CategoryIconBadgeProps) {
  const Icon = resolveCategoryIcon(categoryId, iconKey);
  const tokens = resolveCategoryTokens(categoryId, iconKey);
  return (
    <span
      className={cn("grid shrink-0 place-items-center border border-border/60", PLATE_SIZE[size], className)}
      style={{
        backgroundColor: tokens.bg,
        color: tokens.color,
      }}
      aria-hidden="true"
    >
      <Icon className={GLYPH_SIZE[size]} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}
