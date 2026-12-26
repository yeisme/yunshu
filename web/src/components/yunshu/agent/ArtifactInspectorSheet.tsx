import { useEffect, useMemo, useState } from "react";
import { BookOpen, Check, Download, FileText, Pencil, Copy, Trash2 } from "@/lib/ink-icons";
import { Pin, Save } from "lucide-react";
import { AgentRuntime, type ArtifactRecord } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatUserError } from "@/components/yunshu/EmptyState";
import {
  FolioBook,
  FolioFullscreenDialog,
  type FolioDocumentMeta,
} from "@/components/yunshu/folio";

const KIND_LABELS: Record<string, string> = {
  report: "财务报告",
  budget_plan: "预算方案",
  audit_memo: "核对备忘",
  cashflow_plan: "现金流推演",
  rule_pack: "规则清单",
  checklist: "行动清单",
  analysis: "深度分析",
};

export interface ArtifactInspectorSheetProps {
  artifact: ArtifactRecord | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: (updated: ArtifactRecord) => void;
  onDeleted: (artifactId: string) => void;
}

export function ArtifactInspectorSheet({
  artifact,
  open,
  onOpenChange,
  onUpdated,
  onDeleted,
}: ArtifactInspectorSheetProps) {
  const [editing, setEditing] = useState(false);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!artifact) return;
    setEditing(false);
    setFullscreenOpen(false);
    setTitle(artifact.title);
    setSummary(artifact.summary);
    setContent(artifact.content_md);
    setError(null);
    setCopied(false);
  }, [artifact]);

  useEffect(() => {
    if (!open) {
      setFullscreenOpen(false);
    }
  }, [open]);

  const kindLabel = artifact ? (KIND_LABELS[artifact.kind] ?? artifact.kind) : "";
  const folioMeta = useMemo<Partial<FolioDocumentMeta> | undefined>(() => {
    if (!artifact) return undefined;
    return {
      title: artifact.title,
      kind: kindLabel,
      summary: artifact.summary || undefined,
      refs: artifact.refs,
      updatedAt: artifact.updated_at,
    };
  }, [artifact, kindLabel]);

  if (!artifact) return null;

  async function handleSave() {
    if (!artifact) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await AgentRuntime.updateArtifact(artifact.artifact_id, {
        title: title.trim(),
        summary: summary.trim(),
        content_md: content,
      });
      onUpdated(updated);
      setEditing(false);
    } catch (err) {
      setError(formatUserError(err, "保存成果文档").inlineText);
    } finally {
      setSaving(false);
    }
  }

  async function handleTogglePin() {
    if (!artifact) return;
    setError(null);
    try {
      const updated = await AgentRuntime.updateArtifact(artifact.artifact_id, {
        pinned: !artifact.pinned,
      });
      onUpdated(updated);
    } catch (err) {
      setError(formatUserError(err, "更新置顶状态").inlineText);
    }
  }

  async function handleDelete() {
    if (!artifact) return;
    setError(null);
    try {
      await AgentRuntime.deleteArtifact(artifact.artifact_id);
      onDeleted(artifact.artifact_id);
      setFullscreenOpen(false);
      onOpenChange(false);
    } catch (err) {
      setError(formatUserError(err, "删除成果文档").inlineText);
    }
  }

  async function handleCopy() {
    if (!artifact) return;
    try {
      await navigator.clipboard.writeText(artifact.content_md);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("剪贴板不可用，请切换到编辑视图手动复制");
    }
  }

  function handleDownload() {
    if (!artifact) return;
    const safeName = artifact.title.replace(/[^\p{L}\p{N}_-]+/gu, "_") || artifact.artifact_id;
    const blob = new Blob([`# ${artifact.title}\n\n${artifact.content_md}\n`], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const fullscreenActions = (
    <>
      <Button type="button" size="xs" variant="outline" onClick={() => void handleTogglePin()}>
        <Pin className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        {artifact.pinned ? "取消置顶" : "置顶复用"}
      </Button>
      <Button type="button" size="xs" variant="outline" onClick={() => void handleCopy()}>
        {copied ? (
          <Check className="size-3.5 text-positive" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        )}
        {copied ? "已复制" : "复制 Markdown"}
      </Button>
      <Button type="button" size="xs" variant="outline" onClick={handleDownload}>
        <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        导出 .md
      </Button>
    </>
  );

  return (
    <>
      <Sheet
        open={open && !fullscreenOpen}
        onOpenChange={(next) => {
          if (!next && fullscreenOpen) return;
          onOpenChange(next);
        }}
      >
        <SheetContent
          side="right"
          size="lg"
          className="flex flex-col gap-0 p-0"
          data-testid="agent-artifact-sheet"
        >
          <SheetHeader className="border-b border-border/70 px-5 py-4">
            <div className="flex flex-wrap items-center gap-2 pr-8">
              <Badge variant="outline" className="text-2xs">
                {kindLabel}
              </Badge>
              {artifact.pinned && (
                <Badge variant="secondary" className="text-2xs">
                  已置顶
                </Badge>
              )}
              <span className="font-mono text-2xs text-muted-foreground">
                {artifact.artifact_id}
              </span>
            </div>
            <SheetTitle className="flex items-center gap-2 text-base">
              <FileText
                className="size-4 shrink-0 text-primary"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              {artifact.title}
            </SheetTitle>
            {artifact.summary && (
              <SheetDescription className="text-xs text-muted-foreground">
                {artifact.summary}
              </SheetDescription>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="agent-artifact-fullscreen-btn"
                onClick={() => {
                  setEditing(false);
                  setFullscreenOpen(true);
                }}
              >
                <BookOpen className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                展开成册
              </Button>
              <Button
                type="button"
                size="xs"
                variant={editing ? "default" : "outline"}
                data-testid="agent-artifact-edit-toggle"
                onClick={() => setEditing((v) => !v)}
              >
                <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                {editing ? "返回阅读" : "编辑文档"}
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => void handleTogglePin()}>
                <Pin className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                {artifact.pinned ? "取消置顶" : "置顶复用"}
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={() => void handleCopy()}>
                {copied ? (
                  <Check className="size-3.5 text-positive" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                )}
                {copied ? "已复制" : "复制 Markdown"}
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={handleDownload}>
                <Download className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                导出 .md
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="text-negative hover:text-negative"
                onClick={() => void handleDelete()}
              >
                <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                删除
              </Button>
            </div>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {error && (
              <p role="alert" className="mb-3 text-xs text-negative">
                {error}
              </p>
            )}

            {editing ? (
              <div className="grid gap-3">
                <label className="grid gap-1 text-xs text-muted-foreground">
                  文档标题
                  <Input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    data-testid="agent-artifact-title-input"
                  />
                </label>
                <label className="grid gap-1 text-xs text-muted-foreground">
                  摘要说明
                  <Input value={summary} onChange={(e) => setSummary(e.target.value)} />
                </label>
                <label className="grid gap-1 text-xs text-muted-foreground">
                  Markdown 正文
                  <textarea
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                    rows={18}
                    data-testid="agent-artifact-content-input"
                    className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </label>
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={saving}
                    aria-busy={saving}
                    data-testid="agent-artifact-save-btn"
                    onClick={() => void handleSave()}
                  >
                    <Save className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    {saving ? "保存中…" : "保存修改"}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <FolioBook
                  content={artifact.content_md}
                  meta={folioMeta}
                  compact
                  defaultMedium="eink"
                  allowFullscreen
                  onRequestFullscreen={() => setFullscreenOpen(true)}
                  testId="agent-artifact-folio"
                />
                {artifact.refs.length > 0 && (
                  <div className="border-t border-border/60 pt-3">
                    <p className="mb-1.5 text-2xs font-medium text-muted-foreground">
                      关联溯源对象
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {artifact.refs.map((ref) => (
                        <Badge key={ref} variant="outline" className="font-mono text-2xs">
                          {ref}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>

      <FolioFullscreenDialog
        open={open && fullscreenOpen}
        onOpenChange={setFullscreenOpen}
        content={artifact.content_md}
        meta={folioMeta}
        actions={fullscreenActions}
        testId="agent-artifact-fullscreen-dialog"
      />
    </>
  );
}
