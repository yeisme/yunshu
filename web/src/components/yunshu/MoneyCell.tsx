import { cn } from "@/lib/utils";
import { money } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";

export interface MoneyCellProps {
  /** 整数分；null = 未知（显示 —，不是 0） */
  minor: number | null | undefined;
  /** ISO 4217；CNY 显示 ¥，其余打代码 */
  currency?: string;
  /** 方向决定符号：expense −、income/refund +、transfer 不带符号 */
  direction?: "expense" | "income" | "refund" | "transfer";
  /** 差值：总带 +/− */
  signed?: boolean;
  /** 只显示到元 */
  whole?: boolean;
  /** 不计入合计（待确认）→ 灰 */
  muted?: boolean;
  /** 已排除 → 删除线 */
  struck?: boolean;
  className?: string;
}

/** 金额单元：右对齐、tabular-nums、分转元、多币种。 */
export function MoneyCell({ minor, currency = "CNY", direction, signed, whole, muted, struck, className }: MoneyCellProps) {
  const { masked } = usePrivacy();
  const value = minor == null ? null : direction === "expense" ? -minor : minor;
  const text = money(value, currency, { sign: signed || direction === "income" || direction === "refund", whole });
  const isMasked = masked && minor != null;
  return (
    <span
      data-privacy-masked={isMasked ? "true" : undefined}
      className={cn("num inline-block text-right whitespace-nowrap", muted && "text-muted-foreground", struck && "line-through text-muted-foreground", className)}
      title={isMasked ? "隐私遮罩已开启 (⌘⇧P)" : minor == null ? "未知，不等于 0" : undefined}
    >
      {isMasked ? PRIVACY_MASK_TEXT : text}
    </span>
  );
}
