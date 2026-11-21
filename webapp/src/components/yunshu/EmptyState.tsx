import { CloudOff, FileText, Inbox, Plug, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type EmptyVariant = "no_source" | "empty_period" | "unavailable" | "not_configured";

const SPEC: Record<EmptyVariant, { icon: LucideIcon; title: string; body: string; action: string }> = {
  no_source: { icon: FileText, title: "还没有账单", body: "导入第一份账单后，这里才会有数字。", action: "导入第一份" },
  empty_period: { icon: Inbox, title: "这段时间暂无支出", body: "来源已覆盖，只是没有已确认的账目；不是读不到。", action: "看账本" },
  unavailable: { icon: CloudOff, title: "暂时读不到数据", body: "为避免误导，不显示上一次的结果。", action: "重试" },
  not_configured: { icon: Plug, title: "还没接入来源", body: "这一块需要先配置来源，云枢不会用示例数字填空。", action: "配置来源" },
};

export interface EmptyStateProps {
  variant: EmptyVariant;
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  compact?: boolean;
  className?: string;
}

/** 空态：图标 + 标题 + 说明 + 一个动作，不用插画（refs/05 §4）。四种变体对应 ui-contract 的 coverage_state。 */
export function EmptyState({ variant, title, description, actionLabel, onAction, compact, className }: EmptyStateProps) {
  const s = SPEC[variant];
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 text-center", compact ? "py-6" : "py-12", className)} role="status">
      <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
        <s.icon className="size-5" strokeWidth={1.5} />
      </span>
      <p className="text-base font-medium">{title ?? s.title}</p>
      <p className="max-w-xs text-sm text-muted-foreground">{description ?? s.body}</p>
      {onAction && (
        <Button size="sm" variant="outline" className="mt-1" onClick={onAction}>
          {actionLabel ?? s.action}
        </Button>
      )}
    </div>
  );
}
