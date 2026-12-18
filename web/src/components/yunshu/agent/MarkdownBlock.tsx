import { useMemo } from "react";
import { EditorialBlocks, parseEditorialMarkdown } from "@/components/yunshu/folio";
import { cn } from "@/lib/utils";

/**
 * 安全纯 React Markdown 渲染器（零 dangerouslySetInnerHTML）：
 * 委托至 UI-SYSTEM-V4 `parseEditorialMarkdown` + `EditorialBlocks`，兼容普通 Markdown、
 * GFM 三线表、清单、代码块与轻量书刊扩展指令，并严格保证不产出 `<h1>`。
 */
export function MarkdownBlock({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  const blocks = useMemo(() => {
    const parsed = parseEditorialMarkdown(content);
    return parsed.blocks.map((block) =>
      block.type === "p" && block.dropcap ? { ...block, dropcap: false } : block,
    );
  }, [content]);

  return <EditorialBlocks blocks={blocks} className={cn("space-y-2.5", className)} />;
}
