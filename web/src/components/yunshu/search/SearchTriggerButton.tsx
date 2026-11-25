import { Search } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SearchTriggerButtonProps {
  onClick: () => void;
  className?: string;
}

/** 顶栏全局搜索入口按钮（⌘K / Ctrl+K）；窄屏收成 36px 纯图标方钮 */
export function SearchTriggerButton({ onClick, className }: SearchTriggerButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="global-search-trigger"
      aria-label="全局搜索（快捷键 ⌘K）"
      className={cn(
        "inline-flex h-8 items-center gap-2 rounded-md border border-border bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:size-9 max-md:justify-center max-md:px-0",
        className,
      )}
    >
      <Search className="size-3.5 shrink-0 max-md:size-4" strokeWidth={1.75} aria-hidden="true" />
      <span className="hidden md:inline">搜索</span>
      <kbd
        aria-hidden="true"
        className="num hidden rounded border border-border/80 bg-muted px-1 py-0.5 font-mono text-[11px] leading-none text-muted-foreground lg:inline-block"
      >
        ⌘K
      </kbd>
    </button>
  );
}
