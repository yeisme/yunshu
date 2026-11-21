import { ICONS } from "@/lib/icons";
import { recognizeBrand, type BrandMatch } from "@/lib/brands";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const CATEGORY_ICON: Record<string, keyof typeof ICONS.category> = {
  cat_housing: "housing", cat_food: "food", cat_transport: "transport", cat_subscription: "subscription", cat_cloud: "cloud",
  cat_software: "software", cat_shopping: "shopping", cat_health: "health", cat_family: "family", cat_other: "other",
};

const SIZE = { sm: "size-6 rounded-md", md: "size-8 rounded-lg", lg: "size-10 rounded-xl" } as const;
const GLYPH = { sm: "size-3.5", md: "size-4.5", lg: "size-5.5" } as const;

function luminance(hex: string): number {
  const v = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return 0.2126 * v(0) + 0.7152 * v(2) + 0.0722 * v(4);
}

export interface BrandIconProps {
  /** 原始商户名（merchant_name）；空 = 未知商户 */
  merchant: string | null | undefined;
  /** 第 3 级降级用的分类 */
  categoryId?: string | null;
  size?: keyof typeof SIZE;
  /** 预先算好的识别结果（列表里批量识别时传入） */
  match?: BrandMatch;
  className?: string;
}

/** 品牌徽记三级降级：simple-icons 品牌图形 → 品牌色首字 → 分类图标。title 里写识别路径，方便查误识别。 */
export function BrandIcon({ merchant, categoryId, size = "md", match, className }: BrandIconProps) {
  const { resolved } = useTheme();
  const m = match ?? recognizeBrand(merchant);
  const b = m.brand;
  if (b?.icon) {
    const dark = resolved === "dark";
    const color = dark && luminance(b.hex) < 0.18 ? "var(--foreground)" : `#${b.hex}`;
    return (
      <span
        className={cn("grid shrink-0 place-items-center", SIZE[size], className)}
        style={{ background: `color-mix(in oklab, #${b.hex} ${dark ? 22 : 12}%, transparent)` }}
        title={`${b.name}（${m.via === "exact" ? "精确" : m.via === "alias" ? "别名" : "模糊"}识别：${merchant ?? ""}）`}
      >
        <svg viewBox="0 0 24 24" className={GLYPH[size]} fill={color} aria-label={b.name} role="img">
          <path d={b.icon.path} />
        </svg>
      </span>
    );
  }
  if (b) {
    return (
      <span
        className={cn("grid shrink-0 place-items-center font-semibold text-white", SIZE[size], size === "sm" ? "text-[11px]" : "text-sm", className)}
        style={{ background: `#${b.hex}` }}
        title={`${b.name}（品牌图形未收录，用首字）`}
        aria-label={b.name}
      >
        {b.initial}
      </span>
    );
  }
  const Icon = ICONS.category[CATEGORY_ICON[categoryId ?? ""] ?? "uncategorized"];
  return (
    <span className={cn("grid shrink-0 place-items-center bg-muted text-muted-foreground", SIZE[size], className)} title={merchant ? `未识别品牌：${merchant}` : "未知商户"}>
      <Icon className={GLYPH[size]} strokeWidth={1.5} aria-hidden />
    </span>
  );
}
