import { useState } from "react";
import {
  Car,
  Cloud,
  Coffee,
  Coins,
  CreditCard,
  HeartPulse,
  Home,
  Landmark,
  Music,
  PiggyBank,
  Plane,
  ShoppingBag,
  Smartphone,
  Target,
  TrendingUp,
  Wallet,
  Globe,
} from "@/lib/ink-icons";
import {
  Briefcase,
  Building2,
  Code2,
  Film,
  Gem,
  GraduationCap,
  Shield,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import type { EntityAppearance } from "@/mygo";
import {
  normalizeIconMode,
  useAttachmentDataUrl,
  useEntityAppearance,
  validateIconURL,
  type AppearanceDraft,
  type EntityAppearanceType,
} from "@/lib/appearance-service";
import { BRANDS, recognizeBrand, type BrandKey } from "@/lib/brands";
import { DAILY_SCENE_TONE_STYLES, getDailySceneByKey } from "@/lib/daily-scene-icons";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { cn } from "@/lib/utils";

export interface SceneIconPreset {
  key: string;
  label: string;
  keywords: string[];
  icon: LucideIcon;
}

export const SCENE_ICON_PRESETS: readonly SceneIconPreset[] = [
  { key: "landmark", label: "银行", keywords: ["bank", "银行", "储蓄"], icon: Landmark },
  { key: "credit-card", label: "信用卡", keywords: ["card", "credit", "信用卡"], icon: CreditCard },
  { key: "wallet", label: "钱包", keywords: ["wallet", "钱包", "现金"], icon: Wallet },
  { key: "piggy-bank", label: "储蓄罐", keywords: ["saving", "存款", "应急"], icon: PiggyBank },
  { key: "coins", label: "现金硬币", keywords: ["cash", "coin", "零钱"], icon: Coins },
  { key: "trending-up", label: "投资理财", keywords: ["invest", "stock", "fund", "基金", "股票"], icon: TrendingUp },
  { key: "building-2", label: "房产不动产", keywords: ["house", "property", "房产", "按揭"], icon: Building2 },
  { key: "home", label: "居住安家", keywords: ["home", "rent", "房租", "安家"], icon: Home },
  { key: "car", label: "车辆出行", keywords: ["car", "auto", "车贷", "购车"], icon: Car },
  { key: "plane", label: "旅行机票", keywords: ["travel", "flight", "旅行"], icon: Plane },
  { key: "shield", label: "保险保障", keywords: ["insurance", "security", "保险", "保障"], icon: Shield },
  { key: "heart-pulse", label: "医疗健康", keywords: ["health", "medical", "医疗"], icon: HeartPulse },
  { key: "graduation-cap", label: "教育进修", keywords: ["edu", "study", "教育", "学费"], icon: GraduationCap },
  { key: "briefcase", label: "事业工作", keywords: ["work", "job", "business", "副业"], icon: Briefcase },
  { key: "gem", label: "贵重资产", keywords: ["gold", "gem", "黄金", "收藏"], icon: Gem },
  { key: "target", label: "目标计划", keywords: ["goal", "target", "目标"], icon: Target },
  { key: "sparkles", label: "心愿清单", keywords: ["wish", "dream", "心愿"], icon: Sparkles },
  { key: "smartphone", label: "数码通信", keywords: ["phone", "mobile", "话费", "数码"], icon: Smartphone },
  { key: "cloud", label: "云服务", keywords: ["cloud", "server", "云"], icon: Cloud },
  { key: "code-2", label: "开发工具", keywords: ["code", "dev", "ai", "软件"], icon: Code2 },
  { key: "music", label: "音乐播客", keywords: ["music", "audio", "音乐"], icon: Music },
  { key: "film", label: "影音娱乐", keywords: ["video", "movie", "视频"], icon: Film },
  { key: "coffee", label: "餐饮日常", keywords: ["food", "coffee", "餐饮"], icon: Coffee },
  { key: "shopping-bag", label: "购物会员", keywords: ["shop", "member", "购物"], icon: ShoppingBag },
  { key: "globe", label: "跨境海外", keywords: ["global", "fx", "海外", "外币"], icon: Globe },
] as const;

const SCENE_ICON_MAP: Record<string, SceneIconPreset> = Object.fromEntries(
  SCENE_ICON_PRESETS.map((p) => [p.key, p]),
);

const SIZE_CLS = {
  xs: "size-5 rounded-[6px]",
  sm: "size-6 rounded-[8px]",
  md: "size-8 rounded-[10px]",
  lg: "size-10 rounded-[13px]",
} as const;

const ICON_CLS = {
  xs: "size-3",
  sm: "size-3.5",
  md: "size-4",
  lg: "size-5",
} as const;

export interface EntityAvatarProps {
  entityType?: EntityAppearanceType;
  entityId?: string | null;
  /** 可直接传入外观对象或草稿（优先于 entityType+entityId 缓存查询） */
  appearance?: EntityAppearance | AppearanceDraft | null;
  /** 自动识别用文本（机构名/账户名/商户名/资产名等） */
  fallbackQuery?: string | null;
  /** 品牌未识别时的默认 Lucide 图标（若不传则交给 BrandIcon 默认降级） */
  fallbackIcon?: LucideIcon;
  categoryId?: string | null;
  size?: keyof typeof SIZE_CLS;
  decorative?: boolean;
  className?: string;
}

function FallbackPlate({
  icon: Icon,
  size,
  decorative,
  label,
  className,
}: {
  icon: LucideIcon;
  size: keyof typeof SIZE_CLS;
  decorative: boolean;
  label: string;
  className?: string;
}) {
  return (
    <span
      data-avatar-mode="fallback"
      className={cn(
        "grid shrink-0 place-items-center bg-muted text-muted-foreground ring-1 ring-inset ring-foreground/[0.08]",
        SIZE_CLS[size],
        className,
      )}
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
    >
      <Icon className={ICON_CLS[size]} strokeWidth={1.75} aria-hidden="true" focusable="false" />
    </span>
  );
}

/**
 * 统一实体头像渲染器（支持 auto / preset / url / attachment / none 五种模式）。
 * - none: 严格返回 null（极简无图标模式）
 * - url: 安全 https:// 图片，加载失败时自动降级为 BrandIcon / fallbackIcon
 * - attachment: 从本地加密证据库读取 data URL 渲染
 * - preset: 支持 "brand:<key>" 与 "lucide:<key>" 两种预设
 * - auto: 走 BrandIcon 智能识别，未命中品牌时若提供 fallbackIcon 则渲染该图标
 */
export function EntityAvatar({
  entityType,
  entityId,
  appearance: providedAppearance,
  fallbackQuery,
  fallbackIcon,
  categoryId,
  size = "md",
  decorative = true,
  className,
}: EntityAvatarProps) {
  const cachedAppearance = useEntityAppearance(
    entityType ?? "account",
    providedAppearance === undefined && entityType ? entityId : null,
  );
  const effective = providedAppearance !== undefined ? providedAppearance : cachedAppearance;
  const mode = normalizeIconMode(effective?.icon_mode);
  const iconValue = (effective?.icon_value ?? "").trim();

  const attachmentUrl = useAttachmentDataUrl(mode === "attachment" ? iconValue : null);
  const [imgFailed, setImgFailed] = useState(false);

  const renderAutoFallback = () => {
    const match = recognizeBrand(fallbackQuery);
    if (match.brand) {
      return (
        <BrandIcon
          merchant={fallbackQuery}
          match={match}
          categoryId={categoryId}
          size={size}
          decorative={decorative}
          className={className}
        />
      );
    }
    if (fallbackIcon) {
      return (
        <FallbackPlate
          icon={fallbackIcon}
          size={size}
          decorative={decorative}
          label={fallbackQuery || "实体图标"}
          className={className}
        />
      );
    }
    return (
      <BrandIcon
        merchant={fallbackQuery}
        match={match}
        categoryId={categoryId}
        size={size}
        decorative={decorative}
        className={className}
      />
    );
  };

  if (mode === "none") {
    return null;
  }

  if (mode === "url") {
    const checked = validateIconURL(iconValue);
    if (checked.ok && !imgFailed) {
      return (
        <span
          data-avatar-mode="url"
          className={cn(
            "relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-muted/60 ring-1 ring-inset ring-foreground/[0.08]",
            SIZE_CLS[size],
            className,
          )}
        >
          <img
            src={checked.url}
            alt={decorative ? "" : fallbackQuery || "自定义图标"}
            aria-hidden={decorative || undefined}
            referrerPolicy="no-referrer"
            loading="lazy"
            className="size-full object-cover"
            onError={() => setImgFailed(true)}
          />
        </span>
      );
    }
    return renderAutoFallback();
  }

  if (mode === "attachment") {
    if (attachmentUrl && !imgFailed) {
      return (
        <span
          data-avatar-mode="attachment"
          className={cn(
            "relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-muted/60 ring-1 ring-inset ring-foreground/[0.08]",
            SIZE_CLS[size],
            className,
          )}
        >
          <img
            src={attachmentUrl}
            alt={decorative ? "" : fallbackQuery || "本地上传图标"}
            aria-hidden={decorative || undefined}
            className="size-full object-cover"
            onError={() => setImgFailed(true)}
          />
        </span>
      );
    }
    return renderAutoFallback();
  }

  if (mode === "preset" && iconValue) {
    if (iconValue.startsWith("scene:")) {
      const key = iconValue.slice("scene:".length);
      const scene = getDailySceneByKey(key);
      if (scene) {
        const tone = DAILY_SCENE_TONE_STYLES[scene.tone];
        const SceneIcon = scene.icon;
        return (
          <span
            data-avatar-mode="scene"
            data-daily-scene={scene.key}
            data-brand-registered="true"
            className={cn(
              "grid shrink-0 place-items-center ring-1 ring-inset ring-foreground/[0.08]",
              SIZE_CLS[size],
              className,
            )}
            style={{ background: tone.bg, color: tone.fg }}
            title={scene.label}
            {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": scene.label })}
          >
            <SceneIcon className={ICON_CLS[size]} strokeWidth={1.85} aria-hidden="true" focusable="false" />
          </span>
        );
      }
    }
    if (iconValue.startsWith("lucide:")) {
      const key = iconValue.slice("lucide:".length);
      const preset = SCENE_ICON_MAP[key];
      if (preset) {
        return (
          <FallbackPlate
            icon={preset.icon}
            size={size}
            decorative={decorative}
            label={preset.label}
            className={cn("bg-primary/10 text-primary", className)}
          />
        );
      }
    }
    const brandKey = (iconValue.startsWith("brand:") ? iconValue.slice("brand:".length) : iconValue) as BrandKey;
    if (brandKey in BRANDS) {
      const b = BRANDS[brandKey];
      return (
        <BrandIcon
          merchant={b.name}
          match={{ brand: { key: brandKey, ...b }, via: "exact", matched: b.name }}
          size={size}
          decorative={decorative}
          className={className}
        />
      );
    }
  }

  return renderAutoFallback();
}
