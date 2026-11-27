import { FlaskConical } from "lucide-react";
import { useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** A deliberately prominent disclosure for the generated, non-personal dataset. */
export function DemoDataBanner() {
  const { info } = useWorkspace();
  if (info?.dataset !== "demo") return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          role="status"
          data-testid="demo-data-banner"
          className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border border-warning/40 bg-warning-bg px-2 text-xs font-medium text-warning"
        >
          <FlaskConical className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          演示数据 · 非真实
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-72">
        {isPreview()
          ? "浏览器回放固定种子演示快照，仅用于功能预览"
          : "固定种子生成，仅用于功能预览，与本地 SQLite 账本隔离"}
      </TooltipContent>
    </Tooltip>
  );
}
