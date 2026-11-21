import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export interface KpiCardProps {
  label: string;
  icon?: ReactNode;
  /** 大数字（已格式化） */
  value: ReactNode;
  /** 大数字后的单位或小字（例如「/ 月」） */
  unit?: ReactNode;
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

/**
 * KPI 卡：label → 大数字 → 右上徽章 → 结论 → 注脚 五层（refs/04 §2），右下可嵌 sparkline / donut。
 * 字号梯级：大数字 30 半粗 / 结论 14 / 注脚 12；内边距 24。
 */
export function KpiCard({ label, icon, value, unit, badge, conclusion, footnote, visual, unknown, className }: KpiCardProps) {
  return (
    <Card className={cn("relative gap-3 p-6", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground [&_svg]:text-muted-foreground">
          {icon}
          {label}
        </span>
        {badge && <span className="shrink-0">{badge}</span>}
      </div>
      <div className="flex items-end justify-between gap-3">
        <div className={cn("num flex items-baseline gap-1 text-3xl leading-none font-semibold tracking-tight", unknown && "text-muted-foreground")}>
          {value}
          {unit && <span className="text-sm font-normal tracking-normal text-muted-foreground">{unit}</span>}
        </div>
        {visual && <div className="shrink-0">{visual}</div>}
      </div>
      {(conclusion || footnote) && (
        <div className="flex flex-col gap-1">
          {conclusion && <div className="text-sm font-medium">{conclusion}</div>}
          {footnote && <div className="text-xs leading-5 text-muted-foreground">{footnote}</div>}
        </div>
      )}
    </Card>
  );
}
