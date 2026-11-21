import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export interface KpiCardProps {
  label: string;
  icon?: ReactNode;
  /** 大数字（已格式化） */
  value: ReactNode;
  /** 右上角徽章（DeltaBadge / StatusBadge） */
  badge?: ReactNode;
  /** 一句结论 */
  conclusion?: ReactNode;
  /** 一句注脚（口径、时点） */
  footnote?: ReactNode;
  /** 可选图形槽：sparkline / donut */
  visual?: ReactNode;
  /** 数字是否是「未知」（灰显，提醒不是 0） */
  unknown?: boolean;
  className?: string;
}

/** KPI 卡：label → 大数字 → 右上徽章 → 结论 → 注脚 五层（refs/04 §2），右下可嵌 sparkline / donut。 */
export function KpiCard({ label, icon, value, badge, conclusion, footnote, visual, unknown, className }: KpiCardProps) {
  return (
    <Card className={cn("relative gap-3 overflow-hidden p-5", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground">
          {icon}
          {label}
        </span>
        {badge && <span className="shrink-0">{badge}</span>}
      </div>
      <div className="flex items-end justify-between gap-3">
        <div className={cn("num text-3xl font-semibold tracking-tight", unknown && "text-muted-foreground")}>{value}</div>
        {visual && <div className="shrink-0">{visual}</div>}
      </div>
      {(conclusion || footnote) && (
        <div className="flex flex-col gap-0.5">
          {conclusion && <div className="text-sm font-medium">{conclusion}</div>}
          {footnote && <div className="text-xs text-muted-foreground">{footnote}</div>}
        </div>
      )}
    </Card>
  );
}
