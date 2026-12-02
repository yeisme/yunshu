import { Landmark } from "lucide-react";
import {
  CARD_STYLE_OPTIONS,
  type AppearanceDraft,
  type CardStyleId,
} from "@/lib/appearance-service";
import { recognizeBrand } from "@/lib/brands";
import { CardNetworkBadge } from "@/components/yunshu/CardNetworkBadge";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { cn } from "@/lib/utils";
import { accountTypeLabel } from "./account-service";

export interface BankCardPreviewProps {
  name: string;
  institution: string;
  accountType: string;
  currency: string;
  last4: string;
  cardNetwork: string;
  appearance: AppearanceDraft;
  onCardStyleChange?: (next: CardStyleId) => void;
  disabled?: boolean;
  className?: string;
}

const SURFACE_CLASS: Record<CardStyleId, string> = {
  auto: "bg-foreground text-background",
  obsidian: "bg-foreground text-background",
  emerald: "bg-positive text-on-accent",
  crimson: "bg-negative text-on-accent",
  cobalt: "bg-info text-on-accent",
  champagne: "bg-warning text-on-accent",
};

/**
 * 账户编辑弹窗内的实时银行卡/账户卡片预览与卡面风格切换器。
 * 严格使用设计系统不透明语义表面 token，零渐变、零硬编码 hex。
 */
export function BankCardPreview({
  name,
  institution,
  accountType,
  currency,
  last4,
  cardNetwork,
  appearance,
  onCardStyleChange,
  disabled = false,
  className,
}: BankCardPreviewProps) {
  const query = institution.trim() ? `${institution.trim()} ${name.trim()}` : name.trim();
  const brandMatch = recognizeBrand(query);
  const styleId = appearance.card_style || "auto";

  // auto 风格且命中品牌时，用 color-mix 生成沉稳的品牌单色卡面
  const autoBrandStyle =
    styleId === "auto" && brandMatch.brand
      ? {
          backgroundColor: `color-mix(in oklab, #${brandMatch.brand.hex} 68%, var(--foreground))`,
        }
      : undefined;

  const digits = last4.trim().replace(/\D/g, "").slice(0, 4);
  const maskedNumber = digits ? `••••  ••••  ••••  ${digits}` : "••••  ••••  ••••  ••••";

  return (
    <div className={cn("flex flex-col gap-2", className)} data-testid="bank-card-preview">
      <div
        data-card-style={styleId}
        style={autoBrandStyle}
        className={cn(
          "relative flex min-h-32 flex-col justify-between overflow-hidden rounded-xl border border-foreground/15 px-4 py-3.5 shadow-sm",
          SURFACE_CLASS[styleId],
        )}
      >
        {/* 顶部：发卡行/图标 + 名称 + 币种 */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <EntityAvatar
              appearance={appearance}
              fallbackQuery={query || "账户"}
              fallbackIcon={Landmark}
              size="md"
              className="bg-background/90 shadow-xs"
            />
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold leading-5">
                {name.trim() || "未命名账户"}
              </span>
              <span className="truncate text-[11px] opacity-80">
                {institution.trim() || accountTypeLabel(accountType)}
              </span>
            </div>
          </div>
          <span className="num inline-flex h-5 shrink-0 items-center rounded-full bg-background/15 px-2 font-mono text-[11px] font-medium backdrop-blur-xs">
            {(currency || "CNY").toUpperCase()}
          </span>
        </div>

        {/* 底部：卡号尾号 + 右下角单标/双标卡组织 */}
        <div className="mt-4 flex items-end justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-[11px] opacity-70">{accountTypeLabel(accountType)}</span>
            <span
              data-testid="bank-card-preview-last4"
              className="num font-mono text-xs tracking-wider opacity-95"
            >
              {maskedNumber}
            </span>
          </div>
          <CardNetworkBadge network={cardNetwork} variant="card" />
        </div>
      </div>

      {/* 卡面风格切换条 */}
      {onCardStyleChange && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">卡面风格</span>
          <div className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label="选择卡面风格">
            {CARD_STYLE_OPTIONS.map((opt) => {
              const active = styleId === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabled}
                  data-testid={`card-style-option-${opt.id}`}
                  onClick={() => onCardStyleChange(opt.id)}
                  className={cn(
                    "inline-flex h-6 items-center gap-1.5 rounded-full border px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "border-primary bg-primary/10 font-medium text-foreground"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span className={cn("size-2.5 rounded-full", opt.swatchClass)} aria-hidden="true" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
