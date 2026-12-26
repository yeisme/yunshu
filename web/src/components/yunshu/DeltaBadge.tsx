import { ArrowUpRight, Minus, ArrowDownRight, ArrowRight } from "@/lib/ink-icons";
import { cn } from "@/lib/utils";
import { money, percent } from "@/lib/format";

export type DeltaState = "up" | "down" | "flat" | "not_comparable";

export interface DeltaBadgeProps {
  state: DeltaState;
  deltaMinor?: number | null;
  ratio?: number | null;
  /** 不可比的原因（默认「上月无记录 · 不可比」） */
  reason?: string;
  /** 默认支出口径：涨 = 坏；资产口径传 true（涨 = 好） */
  upIsGood?: boolean;
  className?: string;
}

/** 涨/跌/持平/不可比 四态，色 + 图标 + 文字三编码；不可比时绝不显示百分比。 */
export function DeltaBadge({ state, deltaMinor, ratio, reason, upIsGood = false, className }: DeltaBadgeProps) {
  if (state === "not_comparable") {
    return (
      <span className={cn("inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs font-medium text-muted-foreground", className)}>
        <Minus className="size-3.5" strokeWidth={1.5} />
        {reason ?? "上月无记录 · 不可比"}
      </span>
    );
  }
  const good = state === "flat" ? null : (state === "up") === upIsGood;
  const Icon = state === "up" ? ArrowUpRight : state === "down" ? ArrowDownRight : ArrowRight;
  const word = state === "up" ? "多" : state === "down" ? "少" : "持平";
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium",
        good === null && "bg-muted text-muted-foreground",
        good === true && "bg-positive-bg text-positive",
        good === false && "bg-negative-bg text-negative",
        className,
      )}
    >
      <Icon className="size-3.5" strokeWidth={1.5} />
      {word}
      {deltaMinor != null && state !== "flat" && <span className="num">{money(Math.abs(deltaMinor))}</span>}
      {ratio != null && state !== "flat" && <span className="num opacity-80">{percent(ratio, 1, true)}</span>}
    </span>
  );
}

/** 把口径层的 comparison 翻成徽章状态。 */
export function deltaStateOf(c: { state: string; delta_minor: number | null }): DeltaState {
  if (c.state !== "comparable" && c.state !== "zero_base") return "not_comparable";
  const d = c.delta_minor ?? 0;
  return d > 0 ? "up" : d < 0 ? "down" : "flat";
}
