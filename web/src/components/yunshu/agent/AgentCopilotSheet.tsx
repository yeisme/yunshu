import { Bot } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { AgentWorkspacePanel } from "./AgentWorkspacePanel";

const ROUTE_LABEL: Record<string, string> = {
  overview: "总览",
  ledger: "流水账本",
  accounts: "账户与净值",
  investments: "投资持仓",
  recurring: "周期与目标",
  planning: "规划与预算",
  agents: "Agent 与连接",
  settings: "设置",
};

interface AgentCopilotSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  route: string;
  onNavigateAgents: () => void;
}

export function AgentCopilotSheet({
  open,
  onOpenChange,
  route,
  onNavigateAgents,
}: AgentCopilotSheetProps) {
  const label = ROUTE_LABEL[route] ?? route;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        size="lg"
        className="flex flex-col gap-0 p-0"
        data-testid="agent-copilot-sheet"
      >
        <SheetHeader className="border-b border-border/70 px-5 py-4">
          <SheetTitle className="flex items-center gap-2 pr-8 text-base">
            <Bot className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
            云枢智能副驾 · {label}
          </SheetTitle>
          <SheetDescription className="text-xs text-muted-foreground">
            已自动关联当前「{label}」上下文，可直接查数分析、起草记账或生成复盘文档。
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {open && (
            <AgentWorkspacePanel
              compact
              defaultContext={{ route, note: `用户当前正在查看「${label}」页面` }}
              onExpandToFull={() => {
                onOpenChange(false);
                onNavigateAgents();
              }}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
