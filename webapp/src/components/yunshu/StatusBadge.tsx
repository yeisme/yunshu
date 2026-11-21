import { Ban, CircleCheck, CircleDashed, Clock, ClockAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PENDING_REASON } from "@/lib/format";

export type EntryStatus = "confirmed" | "pending" | "anomaly" | "future" | "no_record" | "excluded";

const SPEC: Record<EntryStatus, { label: string; icon: LucideIcon; cls: string }> = {
  confirmed: { label: "已确认", icon: CircleCheck, cls: "text-positive bg-positive-bg" },
  pending: { label: "待确认", icon: ClockAlert, cls: "text-warning bg-[var(--state-warning-bg)]" },
  anomaly: { label: "异常", icon: TriangleAlert, cls: "text-negative bg-negative-bg" },
  future: { label: "未到", icon: Clock, cls: "text-info border border-dashed border-info/50" },
  no_record: { label: "无记录", icon: CircleDashed, cls: "text-muted-foreground border" },
  excluded: { label: "不计入", icon: Ban, cls: "text-muted-foreground bg-muted" },
};

export interface StatusBadgeProps {
  status: EntryStatus;
  /** pending_reason 等补充（显示成「待确认 · 来源不一致」） */
  reason?: string | null;
  /** 只显示图标（表格密集时）；文字进 title */
  compact?: boolean;
  className?: string;
}

/** 五态（+ 不计入）状态徽章：图标 + 文字，不只靠颜色（ui-contract §7）。 */
export function StatusBadge({ status, reason, compact, className }: StatusBadgeProps) {
  const s = SPEC[status];
  const why = reason ? PENDING_REASON[reason] ?? reason : null;
  const text = why ? `${s.label} · ${why}` : s.label;
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap", s.cls, compact && "px-1", className)} title={text}>
      <s.icon className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
      {compact ? <span className="sr-only">{text}</span> : text}
    </span>
  );
}
