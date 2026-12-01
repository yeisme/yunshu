import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { YunshuIcon } from "@/components/yunshu/YunshuIcon";
import { cn } from "@/lib/utils";

export interface SectionProps {
  title: ReactNode;
  /** 区块标题必须带图标（Lucide） */
  icon: LucideIcon;
  /** 一句口径 / 读法说明（12px 注脚） */
  description?: ReactNode;
  /** 标题右侧的操作或徽章 */
  action?: ReactNode;
  /** 标题语义层级（默认 h2，保证 h1 → h2 → h3 不跳级） */
  headingLevel?: 2 | 3;
  /** 卡片内边距两档：default=24px（大区块，默认） / sm=16px（紧凑区块） */
  size?: "default" | "sm";
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  id?: string;
  /** 可选页面锚点 ID（用于 ScrollSpy 跳转定位并自动留出顶栏安全距） */
  anchorId?: string;
}

/**
 * 区块卡片：全站统一的留白与字号梯级——卡片内边距严格两档（24px / 16px）、区块间距 gap-4（16px）。
 */
export function Section({
  title,
  icon: Icon,
  description,
  action,
  headingLevel = 2,
  size = "default",
  children,
  className,
  contentClassName,
  id,
  anchorId,
}: SectionProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const resolvedId = anchorId ?? id;
  return (
    <Card
      size={size}
      className={cn("gap-4", resolvedId && "scroll-mt-28 max-md:scroll-mt-24", className)}
      id={resolvedId}
    >
      {/* 窄屏（< md）允许换行：标题至少保留 11rem，操作放不下就整组换到标题下方，不再把标题挤成一字一行 */}
      <CardHeader className="flex flex-row flex-nowrap items-start justify-between gap-3 max-md:flex-wrap max-md:gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1 max-md:min-w-[min(100%,11rem)]">
          <CardTitle>
            <Heading className="flex items-center gap-2 text-base font-semibold">
              <YunshuIcon icon={Icon} size="sm" plate="tinted" tone="neutral" decorative />
              {title}
            </Heading>
          </CardTitle>
          {description && <CardDescription className="text-xs leading-5">{description}</CardDescription>}
        </div>
        {action && <div className="flex shrink-0 items-center gap-2 max-md:max-w-full max-md:flex-wrap">{action}</div>}
      </CardHeader>
      <CardContent className={contentClassName}>{children}</CardContent>
    </Card>
  );
}
