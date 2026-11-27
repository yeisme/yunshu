import { cn } from "@/lib/utils";

const MARK_SIZE = {
  sm: "size-7 rounded-lg",
  md: "size-9 rounded-xl",
  lg: "size-12 rounded-2xl",
} as const;

export interface YunshuMarkProps {
  size?: keyof typeof MARK_SIZE;
  className?: string;
}

/**
 * 云枢（Yunshu）Quiet macOS 几何品牌印记：
 * 仅使用 CSS 变量驱动的纯几何柱状平衡线 + 中枢锚点，零渐变、零滤镜。
 */
export function YunshuMark({ size = "sm", className }: YunshuMarkProps) {
  return (
    <span
      className={cn("grid shrink-0 place-items-center select-none", MARK_SIZE[size], className)}
      style={{ backgroundColor: "var(--brand-plate)" }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" className="size-4/5" fill="none" aria-hidden="true" focusable="false">
        <rect x="4.5" y="13" width="3.5" height="6" rx="1.25" fill="var(--brand-bar-3)" />
        <rect x="10.25" y="5" width="3.5" height="14" rx="1.25" fill="var(--brand-bar-1)" />
        <rect x="16" y="9" width="3.5" height="10" rx="1.25" fill="var(--brand-bar-2)" />
        <circle cx="12" cy="19.5" r="0.01" fill="var(--brand-bar-1)" />
      </svg>
    </span>
  );
}
