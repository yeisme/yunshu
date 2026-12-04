import { useState } from "react";
import type { PendingConfirmationItem } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatUserError } from "@/components/yunshu/EmptyState";

export function formatPendingExpiry(expiresAt: string): string {
  if (!expiresAt) return "未设置到期时间";
  const date = new Date(expiresAt);
  if (!Number.isFinite(date.getTime())) return "到期时间未知";
  return date.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function sanitizeUntrustedSummary(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
}

interface AgentInboxDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: PendingConfirmationItem[];
  loading: boolean;
  error: string | null;
  readOnly?: boolean;
  onRefresh: () => void;
  onReject: (tokenId: string, reason: string) => Promise<void>;
}

function PendingRequest({ item, readOnly, onReject }: Pick<AgentInboxDrawerProps, "readOnly" | "onReject"> & { item: PendingConfirmationItem }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = readOnly || busy || item.state !== "pending";

  async function reject() {
    if (disabled) return;
    setBusy(true);
    setError(null);
    try {
      await onReject(item.token_id, reason.trim());
    } catch (err) {
      setError(formatUserError(err, "驳回请求").inlineText);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="min-w-0 space-y-2 rounded-xl border border-border/60 bg-muted/20 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline" className="h-auto max-w-full whitespace-normal break-all">{item.action}</Badge>
        <Badge variant="secondary">{item.state}</Badge>
      </div>
      <p className="text-xs text-muted-foreground">目标 ID <bdi className="break-all font-mono text-foreground">{sanitizeUntrustedSummary(item.target_id)}</bdi></p>
      <blockquote dir="auto" className="break-words border-l-2 border-border pl-3 text-sm [overflow-wrap:anywhere]">
        {sanitizeUntrustedSummary(item.summary)}
      </blockquote>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>SHA-256 <code>{item.digest_sha256.slice(0, 12)}</code></span>
        <span>有效期 · {formatPendingExpiry(item.expires_at)}</span>
      </p>
      <label className="grid gap-1 text-xs text-muted-foreground">
        驳回原因（可选）
        <Input value={reason} onChange={(event) => setReason(event.target.value)} disabled={disabled} />
      </label>
      <Button type="button" size="sm" variant="destructive" disabled={disabled} onClick={() => void reject()}>
        {busy ? "驳回中…" : "驳回并记审计"}
      </Button>
      {error && <p role="alert" className="text-xs text-negative">{error}</p>}
    </li>
  );
}

export function AgentInboxList({ items, loading, error, readOnly, onReject }: Pick<AgentInboxDrawerProps, "items" | "loading" | "error" | "readOnly" | "onReject">) {
  if (loading) return <p role="status" className="text-sm text-muted-foreground">加载中…</p>;
  if (error) return <p role="alert" className="text-sm text-negative">{error}</p>;
  if (!items.length) return <p role="status" className="text-sm text-muted-foreground">当前暂无待确认的 Agent 写操作请求</p>;
  return (
    <ul className="grid min-w-0 gap-3">
      {items.map((item) => <PendingRequest key={item.token_id} item={item} readOnly={readOnly} onReject={onReject} />)}
    </ul>
  );
}

export function AgentInboxDrawer({ open, onOpenChange, onRefresh, ...list }: AgentInboxDrawerProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="max-h-[85svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="pr-8 text-base">Agent 待确认收件箱</DialogTitle>
          <DialogDescription className="rounded-md bg-warning/10 px-3 py-2 text-xs text-warning">
            由外部 Agent 提交的待确认操作，请核对摘要与目标 ID 后决定是否驳回
          </DialogDescription>
        </DialogHeader>
        <AgentInboxList {...list} />
        <Button type="button" size="sm" variant="outline" className="justify-self-start" disabled={list.loading} onClick={onRefresh}>刷新</Button>
      </DialogContent>
    </Dialog>
  );
}
