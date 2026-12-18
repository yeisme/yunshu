import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const PAD = {
  default: "p-5 max-md:p-4",
  compact: "p-4 max-md:p-3",
  none: "",
} as const;

export interface PanelProps extends HTMLAttributes<HTMLElement> {
  as?: "div" | "section" | "article" | "aside";
  /** 内边距只有三档（layout-audit：cardPaddings ≤ 3）：default 20/16 · compact 16/12 · none */
  padding?: keyof typeof PAD;
  /** 可点按的整块面板：悬停抬升 */
  interactive?: boolean;
}

/**
 * 面板（UI-SYSTEM-V3 §2.2「Panel」）：台面层唯一的卡片容器。
 * 14px 圆角、1px 发丝边、面板阴影；面板里不再嵌面板（nestedCards = 0），分组用发丝线。
 */
export function Panel({ as: Tag = "div", padding = "default", interactive = false, className, ...rest }: PanelProps) {
  return (
    <Tag
      {...rest}
      data-slot="panel"
      className={cn(
        "ys-spatial-card min-w-0 rounded-lg",
        PAD[padding],
        interactive && "ys-spatial-card-interactive",
        className,
      )}
    />
  );
}
