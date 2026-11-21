import type { SimpleIcon } from "simple-icons";
import { recognizeBrand, type BrandMatch } from "@/lib/brands";
import { resolveIcon, type IconSemantic } from "@/lib/icon-semantics";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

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

function Glyph({ icon, color, className }: { icon: SimpleIcon; color: string; className: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill={color} aria-hidden="true" focusable="false">
      <path d={icon.path} />
    </svg>
  );
}

/** 品牌图标通过单一语义 registry 解析，保留原有 merchant/categoryId/match 调用兼容性。 */
export function BrandIcon({ merchant, categoryId, size = "md", match, className }: BrandIconProps) {
  const { resolved } = useTheme();
  const m = match ?? recognizeBrand(merchant);
  const semantic: IconSemantic = m.brand ? ("brand." + m.brand.key) as IconSemantic : "brand.unknown";
  const resolution = resolveIcon(semantic, { merchant, categoryId, match: m });
  if (resolution.kind === "brand-glyph") {
    const dark = resolved === "dark";
    const color = dark && luminance(resolution.brand.hex) < 0.18 ? "var(--foreground)" : resolution.color;
    return (
      <span
        data-brand-tier="glyph"
        className={cn("grid shrink-0 place-items-center", SIZE[size], className)}
        style={{ background: "color-mix(in oklab, " + resolution.color + " " + (dark ? 22 : 12) + "%, transparent)" }}
        title={resolution.title}
        aria-label={resolution.label}
      >
        <Glyph icon={resolution.icon} color={color} className={GLYPH[size]} />
      </span>
    );
  }
  if (resolution.kind === "brand-initial") {
    return (
      <span
        data-brand-tier="initial"
        className={cn("grid shrink-0 place-items-center font-semibold text-white", SIZE[size], size === "sm" ? "text-xs" : "text-sm", className)}
        style={{ background: resolution.color }}
        title={resolution.title}
        aria-label={resolution.label}
      >
        {resolution.initial}
      </span>
    );
  }
  return (
    <span data-brand-tier="category" className={cn("grid shrink-0 place-items-center bg-muted text-muted-foreground", SIZE[size], className)} title={resolution.title} aria-label={resolution.label}>
      <resolution.icon className={GLYPH[size]} strokeWidth={1.5} aria-hidden="true" focusable="false" />
    </span>
  );
}
