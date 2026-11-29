import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface PageToolbarProps {
  /** 左侧一句口径说明（12px 注脚）；也可传入 h2 等自定义标题节点 */
  lead: ReactNode;
  /** 右侧页面级操作（统一 size="sm" 32px 按钮 / 分段控件） */
  actions?: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/**
 * 页顶工具行（全站唯一 h1 与演示胶囊收敛在 App 顶栏，本行只放口径与页面级操作）。
 *
 * 统一节奏：min-h 44px（32px 控件 + 12px 底留白）+ 底部 1px 发丝线。
 * 窄屏：口径与操作放不下一行时自动折成两行（口径在上），操作组内部也可换行。
 * 这条发丝线即下方首个区块的上边界——紧随其后的发丝线条带只画底线（border-b），不再画 border-y，避免双线。
 */
export function PageToolbar({ lead, actions, className, "data-testid": testId }: PageToolbarProps) {
  return (
    <div
      data-slot="page-toolbar"
      data-testid={testId}
      className={cn(
        "flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border pb-3",
        className,
      )}
    >
      {/* 窄屏 basis 16rem：放不下时口径整行在上、操作换到下一行，而不是把口径挤成「一字一行」；桌面仍是 flex-1 */}
      <div className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground max-md:basis-64">{lead}</div>
      {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
