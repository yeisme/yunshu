import {
  Ban,
  CheckCheck,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  ClockAlert,
  Hourglass,
  Loader,
  PieChart,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PENDING_REASON } from "@/lib/format";

/** 账目流水状态（向后兼容既有调用） */
export type EntryStatus = "confirmed" | "pending" | "anomaly" | "future" | "no_record" | "excluded";

/** 数据 Envelope 四态（UI-BEAUTY-V1 §C.1） */
export type EnvelopeStatus = "complete" | "empty" | "partial" | "error";

/** 异步执行与人工确认流程态（UI-BEAUTY-V1 §C.2） */
export type WorkflowStatus = "pending" | "running" | "awaiting" | "awaiting_human" | "done" | "failed";

export type BadgeStatus = EntryStatus | EnvelopeStatus | WorkflowStatus;

interface StatusSpec {
  label: string;
  icon: LucideIcon;
  cls: string;
  spin?: boolean;
  alert?: boolean;
}

const SPEC: Record<BadgeStatus, StatusSpec> = {
  // —— 账目流水状态 ——
  confirmed: { label: "已确认", icon: CircleCheck, cls: "text-positive bg-positive-bg" },
  pending: { label: "待确认", icon: ClockAlert, cls: "text-warning bg-warning-bg" },
  anomaly: { label: "异常", icon: TriangleAlert, cls: "text-negative bg-negative-bg" },
  future: { label: "未到", icon: Clock, cls: "text-info-text bg-info-bg border border-dashed border-info/45" },
  no_record: { label: "无记录", icon: CircleDashed, cls: "text-muted-foreground bg-neutral-bg border" },
  excluded: { label: "不计入", icon: Ban, cls: "text-muted-foreground bg-muted" },
  // —— Envelope 四态 ——
  complete: { label: "数据完整", icon: CircleCheck, cls: "text-positive bg-positive-bg" },
  empty: { label: "暂无记录", icon: CircleDashed, cls: "text-muted-foreground bg-neutral-bg border" },
  partial: { label: "部分数据", icon: PieChart, cls: "text-warning bg-warning-bg" },
  error: { label: "读取失败", icon: TriangleAlert, cls: "text-negative bg-negative-bg", alert: true },
  // —— 异步流程五态 ——
  running: { label: "处理中", icon: Loader, cls: "text-info-text bg-info-bg", spin: true },
  awaiting: { label: "待人工确认", icon: Hourglass, cls: "text-warning bg-warning-bg border border-warning/35" },
  awaiting_human: { label: "待人工确认", icon: Hourglass, cls: "text-warning bg-warning-bg border border-warning/35" },
  done: { label: "已完成", icon: CheckCheck, cls: "text-positive bg-positive-bg" },
  failed: { label: "失败", icon: CircleX, cls: "text-negative bg-negative-bg", alert: true },
};

export const STATUS_BADGE_KEYS = Object.keys(SPEC) as BadgeStatus[];

export interface StatusBadgeProps {
  status: BadgeStatus;
  /** pending_reason 等补充（显示成「待确认 · 来源不一致」） */
  reason?: string | null;
  /** 自定义覆盖显示文案 */
  label?: string;
  /** 只显示图标（表格密集时）；文字进 title 与 sr-only */
  compact?: boolean;
  /** 是否作为 aria-live 状态播报节点 */
  live?: boolean;
  className?: string;
}

/** 全站统一状态徽章：图标 + 文字双编码，全走 CSS token，禁用 emoji。 */
export function StatusBadge({ status, reason, label, compact, live = false, className }: StatusBadgeProps) {
  const s = SPEC[status] ?? SPEC.no_record;
  const why = reason ? PENDING_REASON[reason] ?? reason : null;
  const baseLabel = label ?? s.label;
  const text = why ? `${baseLabel} · ${why}` : baseLabel;
  const liveProps = live
    ? s.alert
      ? { role: "alert" as const }
      : { role: "status" as const, "aria-live": "polite" as const }
    : {};

  return (
    <span
      data-status={status}
      className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap", s.cls, compact && "px-1", className)}
      title={text}
      {...liveProps}
    >
      <s.icon className={cn("size-3.5 shrink-0", s.spin && "motion-safe:animate-spin")} strokeWidth={1.75} aria-hidden="true" />
      {compact ? <span className="sr-only">{text}</span> : <span>{text}</span>}
    </span>
  );
}
