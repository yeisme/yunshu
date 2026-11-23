import { FlaskConical } from "lucide-react";
import { useWorkspace } from "@/lib/go";

/** A deliberately prominent disclosure for the generated, non-personal dataset. */
export function DemoDataBanner({ marker = "演示数据 · 非真实" }: { marker?: string }) {
  const { info } = useWorkspace();
  if (info?.dataset !== "demo") return null;
  return (
    <div className="flex items-center gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm font-medium text-warning" role="status" data-testid="demo-data-banner">
      <FlaskConical className="size-4 shrink-0" aria-hidden />
      <span>{marker}</span>
      <span className="text-xs font-normal opacity-80">固定种子生成，仅用于功能演示与截图</span>
    </div>
  );
}
