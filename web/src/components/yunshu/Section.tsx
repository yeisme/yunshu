import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  id?: string;
}

/**
 * 区块卡片：全站统一的留白与字号梯级——卡片内边距 24、标题与内容间 16；
 * 标题 16 半粗 + 图标（默认 h2），说明 12 灰。页面上卡片之间一律 gap-4（16）。
 */
export function Section({ title, icon: Icon, description, action, headingLevel = 2, children, className, contentClassName, id }: SectionProps) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <Card className={cn("gap-4", className)} id={id}>
      <CardHeader className="flex flex-row flex-nowrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <CardTitle>
            <Heading className="flex items-center gap-2 text-base font-semibold">
              <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              {title}
            </Heading>
          </CardTitle>
          {description && <CardDescription className="text-xs leading-5">{description}</CardDescription>}
        </div>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </CardHeader>
      <CardContent className={contentClassName}>{children}</CardContent>
    </Card>
  );
}
