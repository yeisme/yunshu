import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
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
  /** 是否在隐私遮罩开启时隐藏金额 */
  sensitive?: boolean;
  /** 是否以紧凑次级数字（20px）呈现 */
  compactValue?: boolean;
  className?: string;
}

function KpiBody({
  label,
  icon,
  value,
  unit,
  badge,
  conclusion,
  footnote,
  visual,
  unknown,
  sensitive,
  compactValue,
}: Omit<KpiCardProps, "className">) {
  const { masked } = usePrivacy();
  const shouldMask = masked && !unknown && (sensitive || (typeof value === "string" && /[¥￥]/.test(value)));
  const shownValue = shouldMask ? PRIVACY_MASK_TEXT : value;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <span className="flex items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground [&_svg]:text-muted-foreground">
          {icon}
          {label}
        </span>
        {badge && <span className="shrink-0">{badge}</span>}
      </div>
      <div className="flex items-end justify-between gap-2">
        <div
          className={cn(
            "num flex items-baseline gap-1 leading-none font-semibold tracking-tight",
            compactValue ? "text-xl" : "text-3xl",
            unknown && "text-muted-foreground",
          )}
        >
          {shownValue}
          {!shouldMask && unit && <span className="text-sm font-normal tracking-normal text-muted-foreground">{unit}</span>}
        </div>
        {visual && <div className="shrink-0">{visual}</div>}
      </div>
      {(conclusion || footnote) && (
        <div className="flex flex-col gap-1">
          {conclusion && <div className="text-sm font-medium">{conclusion}</div>}
          {footnote && <div className="text-xs leading-5 text-muted-foreground">{footnote}</div>}
        </div>
      )}
    </>
  );
}

/**
 * KPI 独立卡：仅用于单卡独立展示；连续 ≥3 格 KPI 请统一使用 KpiStrip + KpiCell 消除卡片墙。
 * 内边距遵循两档规范（默认 p-4）。
 */
export function KpiCard({ className, ...props }: KpiCardProps) {
  return (
    <Card size="sm" className={cn("relative gap-2 p-4", className)}>
      <KpiBody {...props} />
    </Card>
  );
}

/**
 * 统一发丝线 KPI 条（LAYOUT-SYSTEM-V1 §五）：
 * 用单外框 + 1px 发丝线承载 2–4 个同级指标格，替代 3–4 张独立卡片墙，与 Today / Settings 视觉一致。
 */
export function KpiStrip({
  columns = 4,
  children,
  className,
  "aria-live": ariaLive,
  "aria-atomic": ariaAtomic,
  "data-testid": testId,
}: {
  columns?: 2 | 3 | 4;
  children: ReactNode;
  className?: string;
  "aria-live"?: "off" | "polite" | "assertive";
  "aria-atomic"?: boolean | "true" | "false";
  "data-testid"?: string;
}) {
  const colsCls =
    columns === 2
      ? "sm:grid-cols-2"
      : columns === 3
        ? "sm:grid-cols-2 xl:grid-cols-3"
        : "sm:grid-cols-2 xl:grid-cols-4";
  return (
    <div
      data-slot="kpi-strip"
      data-testid={testId}
      aria-live={ariaLive}
      aria-atomic={ariaAtomic}
      className={cn(
        "grid overflow-hidden rounded-xl border border-border bg-card",
        colsCls,
        className,
      )}
    >
      {children}
    </div>
  );
}

/** KpiStrip 内部单格：统一 16px（p-4）内边距与 1px 发丝线分隔 */
export function KpiCell({ className, ...props }: KpiCardProps) {
  return (
    <div
      data-slot="kpi-cell"
      className={cn(
        "relative flex min-w-0 flex-col gap-2 border-border p-4",
        className,
      )}
    >
      <KpiBody {...props} />
    </div>
  );
}
