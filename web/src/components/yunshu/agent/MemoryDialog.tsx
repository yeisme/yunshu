import { useState } from "react";
import { Plus, Trash2 } from "@/lib/ink-icons";
import { BookMarked } from "lucide-react";
import { AgentRuntime, type MemoryRecord } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatUserError } from "@/components/yunshu/EmptyState";

const SCOPE_LABELS: Record<string, string> = {
  ledger: "账本约定",
  preference: "个人偏好",
  workflow: "工作流",
  lesson: "复盘经验",
};

interface MemoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  memories: MemoryRecord[];
  onChanged: () => Promise<void> | void;
}

export function MemoryDialog({
  open,
  onOpenChange,
  memories,
  onChanged,
}: MemoryDialogProps) {
  const [title, setTitle] = useState("");
  const [scope, setScope] = useState<"ledger" | "preference" | "workflow" | "lesson">("preference");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleAdd() {
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await AgentRuntime.upsertMemory({
        scope,
        title: title.trim(),
        content: content.trim(),
        enabled: true,
      });
      setTitle("");
      setContent("");
      await onChanged();
    } catch (err) {
      setError(formatUserError(err, "保存记忆").inlineText);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(m: MemoryRecord, enabled: boolean) {
    setError(null);
    try {
      await AgentRuntime.upsertMemory({
        memory_id: m.memory_id,
        scope: m.scope,
        title: m.title,
        content: m.content,
        enabled,
      });
      await onChanged();
    } catch (err) {
      setError(formatUserError(err, "更新记忆状态").inlineText);
    }
  }

  async function handleDelete(memoryId: string) {
    setError(null);
    try {
      await AgentRuntime.deleteMemory(memoryId);
      await onChanged();
    } catch (err) {
      setError(formatUserError(err, "删除记忆").inlineText);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="max-h-[86svh] overflow-y-auto" data-testid="agent-memory-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <BookMarked className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
            长期财务记忆
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            已启用的记忆会在每次新任务自动注入上下文。所有记忆完全保存在本机 SQLite 中，由你随时编辑或停用。
          </DialogDescription>
        </DialogHeader>

        {/* Add memory form */}
        <div className="grid gap-2.5 rounded-lg border border-border/70 bg-muted/25 p-3">
          <div className="flex flex-wrap gap-1.5">
            {(["preference", "ledger", "workflow", "lesson"] as const).map((sc) => (
              <Button
                key={sc}
                type="button"
                size="xs"
                variant={scope === sc ? "default" : "outline"}
                onClick={() => setScope(sc)}
              >
                {SCOPE_LABELS[sc]}
              </Button>
            ))}
          </div>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="记忆标题（例如：差旅支出默认记为待报销）"
            data-testid="agent-memory-title-input"
          />
          <Input
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="详细说明（例如：高铁、机票、酒店优先归类差旅，并在报告中单列报销追踪）"
            data-testid="agent-memory-content-input"
          />
          <div className="flex justify-end">
            <Button
              type="button"
              size="xs"
              disabled={saving || !title.trim() || !content.trim()}
              aria-busy={saving}
              data-testid="agent-memory-add-btn"
              onClick={() => void handleAdd()}
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              新增记忆
            </Button>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-xs text-negative">
            {error}
          </p>
        )}

        {memories.length === 0 ? (
          <p className="py-4 text-center text-xs text-muted-foreground">
            暂无长期记忆。可手动添加，或在任务复盘后自动保存。
          </p>
        ) : (
          <ul className="grid gap-2">
            {memories.map((m) => (
              <li
                key={m.memory_id}
                className="flex items-start justify-between gap-3 rounded-lg border border-border/70 px-3 py-2.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="text-2xs">
                      {SCOPE_LABELS[m.scope] ?? m.scope}
                    </Badge>
                    <span className="text-xs font-medium text-foreground">{m.title}</span>
                  </div>
                  <p className="break-words text-xs text-muted-foreground">{m.content}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    checked={m.enabled}
                    onCheckedChange={(checked) => void handleToggle(m, checked)}
                    aria-label={`切换记忆 ${m.title}`}
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={`删除记忆 ${m.title}`}
                    onClick={() => void handleDelete(m.memory_id)}
                  >
                    <Trash2 className="size-3.5 text-muted-foreground" strokeWidth={1.75} />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
