import type { SimpleIcon } from "simple-icons";
import { brandContrastColor, brandSurfaceBg, recognizeBrand, type BrandMatch } from "@/lib/brands";
import { DAILY_SCENE_TONE_STYLES, matchDailyScene } from "@/lib/daily-scene-icons";
import { resolveIcon, type IconSemantic } from "@/lib/icon-semantics";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const SIZE = {
  xs: "size-5 rounded-[6px]",
  sm: "size-6 rounded-[8px]",
  md: "size-8 rounded-[10px]",
  lg: "size-10 rounded-[13px]",
} as const;

const PLATE_RING = "ring-1 ring-inset ring-foreground/[0.08]";

const GLYPH = {
  xs: "size-3",
  sm: "size-3.5",
  md: "size-4.5",
  lg: "size-5.5",
} as const;

const INITIAL_TEXT = {
  xs: "text-[11px]",
  sm: "text-xs",
  md: "text-sm",
  lg: "text-base",
} as const;

const BRAND_SWATCH_TOKENS = [
  "var(--brand-swatch-1)",
  "var(--brand-swatch-2)",
  "var(--brand-swatch-3)",
  "var(--brand-swatch-4)",
  "var(--brand-swatch-5)",
  "var(--brand-swatch-6)",
  "var(--brand-swatch-7)",
  "var(--brand-swatch-8)",
] as const;

/** 提取未知商户的确定性首字（仅取首个可读文字或数字，小写 ASCII 自动转大写；无可用字符则返回空）。 */
export function extractMerchantInitial(merchant: string | null | undefined): string {
  if (!merchant) return "";
  const cleaned = merchant.normalize("NFKC").trim().replace(/^[^\p{L}\p{N}]+/u, "");
  if (!cleaned) return "";
  const first = Array.from(cleaned)[0] ?? "";
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

/** FNV-1a 32-bit 确定性 hash：同一商户名在所有渲染与主题下稳定映射到同一色板 token。 */
export function hashMerchantSwatch(merchant: string): string {
  const key = merchant.normalize("NFKC").trim().toLowerCase();
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return BRAND_SWATCH_TOKENS[(hash >>> 0) % BRAND_SWATCH_TOKENS.length]!;
}

export interface BrandIconProps {
  /** 原始商户名（merchant_name）；空 = 未知商户 */
  merchant: string | null | undefined;
  /** 第 3 级降级用的分类 */
  categoryId?: string | null;
  size?: keyof typeof SIZE;
  /** 预先算好的识别结果（列表里批量识别时传入） */
  match?: BrandMatch;
  /** 纯装饰（紧邻同一商户文字时避免读屏重复） */
  decorative?: boolean;
  className?: string;
}

function Glyph({ icon, color, className }: { icon: SimpleIcon; color: string; className: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill={color} aria-hidden="true" focusable="false">
      <path d={icon.path} />
    </svg>
  );
}

/**
 * 品牌图标通过单一语义 registry 解析：
 * 1) 已收录品牌 SVG → 2) 已收录无图品牌首字母 → 3) 日常场景语义图标（燃气/水电/食堂/停车等）→ 4) 未知非空商户确定性首字母 + 稳定色板 → 5) 分类 Lucide 图标。
 */
export function BrandIcon({ merchant, categoryId, size = "md", match, decorative = false, className }: BrandIconProps) {
  const { resolved } = useTheme();
  const dark = resolved === "dark";
  const m = match ?? recognizeBrand(merchant);
  const semantic: IconSemantic = m.brand ? (("brand." + m.brand.key) as IconSemantic) : "brand.unknown";
  const resolution = resolveIcon(semantic, { merchant, categoryId, match: m });

  const a11yProps = decorative
    ? { "aria-hidden": true as const }
    : { role: "img" as const, "aria-label": resolution.label };

  if (resolution.kind === "brand-glyph") {
    const color = brandContrastColor(resolution.brand.hex, dark);
    return (
      <span
        data-brand-tier="glyph"
        data-brand-registered="true"
        className={cn("grid shrink-0 place-items-center", SIZE[size], PLATE_RING, className)}
        style={{ background: brandSurfaceBg(resolution.brand.hex, dark, "glyph") }}
        title={resolution.title}
        {...a11yProps}
      >
        <Glyph icon={resolution.icon} color={color} className={GLYPH[size]} />
      </span>
    );
  }

  if (resolution.kind === "brand-initial") {
    return (
      <span
        data-brand-tier="initial"
        data-brand-registered="true"
        className={cn("grid shrink-0 place-items-center font-semibold text-on-accent", SIZE[size], PLATE_RING, INITIAL_TEXT[size], className)}
        style={{ background: brandSurfaceBg(resolution.brand.hex, dark, "initial") }}
        title={resolution.title}
        {...a11yProps}
      >
        <span aria-hidden="true">{resolution.initial}</span>
      </span>
    );
  }

  const dailyScene = matchDailyScene(merchant);
  if (dailyScene) {
    const tone = DAILY_SCENE_TONE_STYLES[dailyScene.tone];
    const SceneIcon = dailyScene.icon;
    const sceneTitle = merchant ? `${dailyScene.label}：${merchant}` : dailyScene.label;
    const sceneA11yProps = decorative
      ? { "aria-hidden": true as const }
      : { role: "img" as const, "aria-label": dailyScene.label };
    return (
      <span
        data-brand-tier="scene"
        data-daily-scene={dailyScene.key}
        data-brand-registered="true"
        className={cn("grid shrink-0 place-items-center", SIZE[size], PLATE_RING, className)}
        style={{ background: tone.bg, color: tone.fg }}
        title={sceneTitle}
        {...sceneA11yProps}
      >
        <SceneIcon className={GLYPH[size]} strokeWidth={1.85} aria-hidden="true" focusable="false" />
      </span>
    );
  }

  const fallbackInitial = extractMerchantInitial(merchant);
  if (fallbackInitial && merchant) {
    const swatch = hashMerchantSwatch(merchant);
    return (
      <span
        data-brand-tier="initial"
        data-brand-fallback="true"
        className={cn("grid shrink-0 place-items-center font-semibold text-on-accent", SIZE[size], PLATE_RING, INITIAL_TEXT[size], className)}
        style={{ background: swatch }}
        title={resolution.title}
        {...a11yProps}
      >
        <span aria-hidden="true">{fallbackInitial}</span>
      </span>
    );
  }

  return (
    <span
      data-brand-tier="category"
      className={cn("grid shrink-0 place-items-center bg-muted text-muted-foreground", SIZE[size], PLATE_RING, className)}
      title={resolution.title}
      {...a11yProps}
    >
      <resolution.icon className={GLYPH[size]} strokeWidth={1.85} aria-hidden="true" focusable="false" />
    </span>
  );
}
