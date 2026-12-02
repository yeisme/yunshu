import { brandContrastColor, brandSurfaceBg } from "@/lib/brands";
import { parseCardNetworkBadges } from "@/lib/card-networks";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

export interface CardNetworkBadgeProps {
  network: string | null | undefined;
  /** compact 用于下拉与列表行；card 用于银行卡预览右下角 */
  variant?: "compact" | "card";
  className?: string;
}

/**
 * 单标 / 双标卡组织紧凑矢量徽标（银联 / Visa / Mastercard / Amex / JCB / Discover）。
 * 零硬编码 hex，全部走品牌色表与 CSS 变量。
 */
export function CardNetworkBadge({
  network,
  variant = "compact",
  className,
}: CardNetworkBadgeProps) {
  const { resolved } = useTheme();
  const dark = resolved === "dark";
  const badges = parseCardNetworkBadges(network);
  if (badges.length === 0) return null;

  const isCard = variant === "card";

  return (
    <span
      data-slot="card-network-badge"
      data-network={network ?? ""}
      className={cn("inline-flex shrink-0 items-center gap-1", className)}
      aria-label={badges.map((b) => b.label).join(" / ")}
    >
      {badges.map((badge) => {
        const fg = isCard ? "currentColor" : brandContrastColor(badge.hex, dark);
        const bg = isCard ? undefined : brandSurfaceBg(badge.hex, dark, "glyph");
        return (
          <span
            key={badge.key}
            title={badge.label}
            data-brand-registered="true"
            className={cn(
              "inline-flex items-center gap-1 rounded-[5px] ring-1 ring-inset",
              isCard
                ? "h-6 bg-background/15 px-1.5 text-current ring-current/25 backdrop-blur-xs"
                : "h-5 px-1.5 text-[11px] font-medium ring-foreground/[0.08]",
            )}
            style={bg ? { background: bg } : undefined}
          >
            <svg
              viewBox="0 0 24 24"
              className={isCard ? "size-3.5 shrink-0" : "size-3 shrink-0"}
              fill={fg}
              aria-hidden="true"
              focusable="false"
            >
              <path d={badge.icon.path} />
            </svg>
            <span
              data-brand-registered="true"
              className={cn(
                "leading-none whitespace-nowrap",
                isCard ? "text-[11px] font-semibold tracking-tight" : "text-[11px]",
              )}
              style={isCard ? undefined : { color: fg }}
            >
              {badge.shortLabel}
            </span>
          </span>
        );
      })}
    </span>
  );
}
