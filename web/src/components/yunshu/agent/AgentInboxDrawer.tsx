import { useState } from "react";
import { Check, Clock, RefreshCw, ShieldCheck, X, ArrowRight, Globe, RotateCw } from "@/lib/ink-icons";
import { Cpu, Fingerprint } from "lucide-react";
import type { ApproveConfirmationResult, PendingConfirmationItem } from "@/mygo";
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
import { Skeleton } from "@/components/ui/skeleton";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { Notice } from "@/components/yunshu/kit";
import { FlipCard, ObjectSurface, Stamp } from "@/components/yunshu/objects";
import { money } from "@/lib/format";
import {
  formatNetworkZoneLabel,
  type ApprovalDiffField,
  type PasskeyAssertionPayload,
  type RemoteApprovalRequest,
} from "@/lib/remote-auth";
import { cn } from "@/lib/utils";

export function formatPendingExpiry(expiresAt: string): string {
  if (!expiresAt) return "未设置到期时间";
  const date = new Date(expiresAt);
  if (!Number.isFinite(date.getTime())) return "到期时间未知";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function sanitizeUntrustedSummary(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
}

function formatStampArcDate(iso?: string): string | null {
  const dt = iso ? new Date(iso) : new Date();
  if (!Number.isFinite(dt.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(dt.getMonth() + 1)}.${pad(dt.getDate())}`;
}

function formatDiffValue(val: string | number | null | undefined, field: string, currency = "CNY"): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "number" && field.endsWith("_minor") && Number.isSafeInteger(val)) {
    return money(val, currency);
  }
  return sanitizeUntrustedSummary(String(val));
}

export type RemoteVoucherStamp = "已准" | "已驳" | "已过期";

export function resolveRemoteApprovalStamp(
  state: RemoteApprovalRequest["state"],
  localOutcome: "approve" | "reject" | null,
): RemoteVoucherStamp | null {
  if (localOutcome === "approve" || state === "approved" || state === "executed") return "已准";
  if (localOutcome === "reject" || state === "rejected") return "已驳";
  if (state === "expired") return "已过期";
  return null;
}

export async function executeRemoteApprovalDecision(params: {
  request: RemoteApprovalRequest;
  decision: "approve" | "reject";
  reason?: string;
  requirePasskey?: boolean;
  onRequestPasskeyStepUp?: (req: RemoteApprovalRequest) => Promise<PasskeyAssertionPayload>;
  onApprove?: (
    req: RemoteApprovalRequest,
    opts: { reason?: string; passkeyAssertion?: PasskeyAssertionPayload },
  ) => Promise<void>;
  onReject?: (req: RemoteApprovalRequest, opts: { reason?: string }) => Promise<void>;
}): Promise<"approve" | "reject"> {
  const cleanReason = params.reason?.trim() || undefined;
  if (params.decision === "approve") {
    if (!params.onApprove) {
      throw new Error("当前视图未启用远程落印批准处理。");
    }
    let passkeyAssertion: PasskeyAssertionPayload | undefined;
    if (params.requirePasskey) {
      if (!params.onRequestPasskeyStepUp) {
        throw new Error("策略要求 Passkey 二次验证，但当前设备未就绪。");
      }
      passkeyAssertion = await params.onRequestPasskeyStepUp(params.request);
    }
    await params.onApprove(params.request, { reason: cleanReason, passkeyAssertion });
    return "approve";
  }
  if (!params.onReject) {
    throw new Error("当前视图未启用远程驳回处理。");
  }
  await params.onReject(params.request, { reason: cleanReason });
  return "reject";
}

export interface AgentInboxDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: PendingConfirmationItem[];
  remoteItems?: readonly RemoteApprovalRequest[];
  loading: boolean;
  error: string | null;
  readOnly?: boolean;
  requirePasskey?: boolean;
  onRefresh: () => void;
  onApprove?: (tokenId: string, reason: string) => Promise<ApproveConfirmationResult | void>;
  onReject: (tokenId: string, reason: string) => Promise<void>;
  onApproveRemote?: (
    req: RemoteApprovalRequest,
    opts: { reason?: string; passkeyAssertion?: PasskeyAssertionPayload },
  ) => Promise<void>;
  onRejectRemote?: (req: RemoteApprovalRequest, opts: { reason?: string }) => Promise<void>;
  onRequestPasskeyStepUp?: (req: RemoteApprovalRequest) => Promise<PasskeyAssertionPayload>;
}

export interface RemoteApprovalVoucherProps {
  request: RemoteApprovalRequest;
  readOnly?: boolean;
  requirePasskey?: boolean;
  initialFlipped?: boolean;
  initialOutcome?: "approve" | "reject" | null;
  onApprove?: AgentInboxDrawerProps["onApproveRemote"];
  onReject?: AgentInboxDrawerProps["onRejectRemote"];
  onRequestPasskeyStepUp?: AgentInboxDrawerProps["onRequestPasskeyStepUp"];
}

/**
 * UI-SYSTEM-V3「纸质审批笺」：单张远程 C 级异步审批凭证。
 * 正面展示动作、金额/前后值差异、发起 Agent 与落印按钮；背面展示 summary_hash、来源 IP 与请求编号。
 */
export function RemoteApprovalVoucher({
  request,
  readOnly = false,
  requirePasskey = false,
  initialFlipped = false,
  initialOutcome = null,
  onApprove,
  onReject,
  onRequestPasskeyStepUp,
}: RemoteApprovalVoucherProps) {
  const [flipped, setFlipped] = useState(initialFlipped);
  const [reason, setReason] = useState("");
  const [busyAction, setBusyAction] = useState<"approve" | "reject" | null>(null);
  const [outcome, setOutcome] = useState<"approve" | "reject" | null>(initialOutcome);
  const [justStamped, setJustStamped] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stamp = resolveRemoteApprovalStamp(request.state, outcome);
  const actionable = !readOnly && request.state === "pending" && outcome === null && busyAction === null;
  const currency = request.summary.currency || "CNY";
  const hasAmount =
    typeof request.summary.amount_minor === "number" && Number.isSafeInteger(request.summary.amount_minor);
  const diffs: readonly ApprovalDiffField[] = Array.isArray(request.summary.diffs)
    ? request.summary.diffs
    : [];
  const headline = sanitizeUntrustedSummary(
    request.summary.title || request.summary.merchant || request.action,
  );
  const summaryNote = request.summary.note ? sanitizeUntrustedSummary(request.summary.note) : "";
  const shortHash = sanitizeUntrustedSummary(request.summary_hash || "").slice(0, 12);
  const zoneLabel = request.network_zone ? formatNetworkZoneLabel(request.network_zone) : "未知网段";

  const handleDecision = async (decision: "approve" | "reject") => {
    if (!actionable) return;
    setBusyAction(decision);
    setError(null);
    try {
      const done = await executeRemoteApprovalDecision({
        request,
        decision,
        reason,
        requirePasskey,
        onRequestPasskeyStepUp,
        onApprove,
        onReject,
      });
      setOutcome(done);
      setJustStamped(true);
    } catch (err) {
      setError(formatUserError(err, decision === "approve" ? "落印批准" : "驳回审批").inlineText);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <li className="min-w-0" data-testid={`remote-approval-voucher-${request.approval_id}`}>
      <FlipCard
        flipped={flipped}
        testId={`remote-approval-flip-${request.approval_id}`}
        front={
          <ObjectSurface material="paper" className="ys-voucher-paper flex flex-col">
            <div className="ys-voucher-perf relative z-1" aria-hidden="true" />
            <div className="relative z-1 flex flex-col gap-3 p-4">
              {/* 抬头：动作徽标 + 发起 Agent + 翻面核验 */}
              <div className="ys-voucher-rule flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="h-auto max-w-full whitespace-normal break-all text-2xs">
                    {sanitizeUntrustedSummary(request.action)}
                  </Badge>
                  <Badge variant="secondary" className="text-2xs">
                    <Cpu className="mr-1 size-3" strokeWidth={1.75} aria-hidden="true" />
                    <bdi>{sanitizeUntrustedSummary(request.agent_name || "远端 Agent")}</bdi>
                  </Badge>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-pressed={flipped}
                  data-testid={`remote-approval-flip-btn-${request.approval_id}`}
                  onClick={() => setFlipped(true)}
                >
                  <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  核验摘要
                </Button>
              </div>

              {/* 摘要主体：标题 + 金额 + 不可信数据引用块 */}
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-foreground">
                    <bdi>{headline}</bdi>
                  </p>
                  {request.target_id && (
                    <p className="mt-0.5 text-2xs text-muted-foreground">
                      目标 ID <bdi className="break-all font-mono text-foreground">{sanitizeUntrustedSummary(request.target_id)}</bdi>
                    </p>
                  )}
                </div>
                {hasAmount && (
                  <span className="num shrink-0 text-xl font-semibold tracking-tight text-foreground" data-testid="remote-approval-amount">
                    {money(request.summary.amount_minor ?? null, currency)}
                  </span>
                )}
              </div>

              {summaryNote && (
                <blockquote
                  dir="auto"
                  className="ys-voucher-rule break-words border-l-2 pl-3 text-xs text-foreground [overflow-wrap:anywhere]"
                >
                  {summaryNote}
                </blockquote>
              )}

              {/* 前后值差异对照 */}
              {diffs.length > 0 && (
                <div
                  className="ys-verify-code-well divide-y divide-border-hairline px-3 py-1.5 text-xs"
                  data-testid="remote-approval-diffs"
                >
                  {diffs.slice(0, 6).map((diff) => (
                    <div key={diff.field} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                      <span className="text-2xs font-medium text-muted-foreground">
                        {sanitizeUntrustedSummary(diff.label || diff.field)}
                      </span>
                      <span className="num flex min-w-0 items-center gap-1.5 font-mono text-2xs">
                        <span className="truncate text-muted-foreground line-through">
                          <bdi>{formatDiffValue(diff.before, diff.field, currency)}</bdi>
                        </span>
                        <ArrowRight className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                        <span className="truncate font-semibold text-foreground">
                          <bdi>{formatDiffValue(diff.after, diff.field, currency)}</bdi>
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* 元数据行：哈希前缀 + 有效期 */}
              <div className="ys-voucher-muted flex flex-wrap items-center justify-between gap-2 text-2xs">
                <span className="font-mono">摘要 {shortHash || "—"}</span>
                <span className="num inline-flex items-center gap-1">
                  <Clock className="size-3" strokeWidth={1.75} aria-hidden="true" />
                  有效期 · {formatPendingExpiry(request.expires_at)}
                </span>
              </div>

              {/* 审批原因与落印动作 */}
              {request.state === "pending" && outcome === null && (
                <div className="flex flex-col gap-2.5 pt-1">
                  <Input
                    aria-label="审批或驳回备注（可选）"
                    placeholder="备注或驳回原因（可选）"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    disabled={!actionable}
                    className="h-8 text-xs"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={!actionable || !onReject}
                      aria-busy={busyAction === "reject" || undefined}
                      data-testid={`remote-approval-reject-btn-${request.approval_id}`}
                      onClick={() => void handleDecision("reject")}
                    >
                      <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      {busyAction === "reject" ? "驳回中…" : "驳回"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!actionable || !onApprove}
                      aria-busy={busyAction === "approve" || undefined}
                      data-testid={`remote-approval-approve-btn-${request.approval_id}`}
                      onClick={() => void handleDecision("approve")}
                    >
                      {requirePasskey ? (
                        <Fingerprint className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <ShieldCheck className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      )}
                      {busyAction === "approve"
                        ? "落印执行中…"
                        : requirePasskey
                          ? "验证并落印"
                          : "落印批准"}
                    </Button>
                  </div>
                </div>
              )}

              {error && <Notice tone="negative" role="alert" title={error} />}
            </div>

            {stamp && (
              <span
                className="ys-voucher-stamp-slot"
                data-testid={`remote-approval-stamp-${request.approval_id}`}
              >
                <Stamp
                  label={stamp}
                  arc={formatStampArcDate(request.decided_at || request.created_at)}
                  size={56}
                  animate={justStamped}
                />
              </span>
            )}
          </ObjectSurface>
        }
        back={
          <ObjectSurface
            material="porcelain"
            data-testid={`remote-approval-back-${request.approval_id}`}
            className="flex flex-col gap-3 p-4"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <ShieldCheck className="size-3.5 text-primary" strokeWidth={1.75} aria-hidden="true" />
                审批笺防篡改证据
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setFlipped(false)}
              >
                <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                返回正面
              </Button>
            </div>
            <dl className="grid gap-2 text-xs">
              <div className="flex items-baseline justify-between gap-2 border-b border-border/60 pb-1.5">
                <dt className="shrink-0 text-muted-foreground">摘要哈希</dt>
                <dd className="font-mono text-foreground">{shortHash || "—"}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-b border-border/60 pb-1.5">
                <dt className="shrink-0 text-muted-foreground">来源 IP / 网段</dt>
                <dd className="num flex min-w-0 items-center gap-1.5 font-mono text-foreground">
                  <Globe className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <bdi className="truncate">{sanitizeUntrustedSummary(request.client_ip || "未知")}</bdi>
                  <span className="text-muted-foreground">({zoneLabel})</span>
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-b border-border/60 pb-1.5">
                <dt className="shrink-0 text-muted-foreground">请求编号</dt>
                <dd className="min-w-0 truncate font-mono text-2xs text-foreground">
                  <bdi>{sanitizeUntrustedSummary(request.approval_id)}</bdi>
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="shrink-0 text-muted-foreground">发起密钥 ID</dt>
                <dd className="min-w-0 truncate font-mono text-2xs text-foreground">
                  <bdi>{sanitizeUntrustedSummary(request.agent_key_id)}</bdi>
                </dd>
              </div>
            </dl>
          </ObjectSurface>
        }
      />
    </li>
  );
}

function PendingRequest({
  item,
  readOnly,
  onApprove,
  onReject,
}: Pick<AgentInboxDrawerProps, "readOnly" | "onApprove" | "onReject"> & { item: PendingConfirmationItem }) {
  const [flipped, setFlipped] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [rejectedNow, setRejectedNow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approvedReceipt, setApprovedReceipt] = useState<string | null>(null);
  const disabled = readOnly || busy !== null || item.state !== "pending" || rejectedNow || approvedReceipt !== null;
  const shortDigest = item.digest_sha256.slice(0, 12);

  async function approve() {
    if (disabled || !onApprove) return;
    setBusy("approve");
    setError(null);
    try {
      const res = await onApprove(item.token_id, reason.trim());
      setApprovedReceipt(
        res && typeof res === "object" && "summary" in res
          ? `${res.summary} · 审计 ${res.audit_id.slice(0, 12)}`
          : "已批准并记录审计链",
      );
    } catch (err) {
      setError(formatUserError(err, "批准确认请求").inlineText);
    } finally {
      setBusy(null);
    }
  }

  async function reject() {
    if (disabled) return;
    setBusy("reject");
    setError(null);
    try {
      await onReject(item.token_id, reason.trim());
      setRejectedNow(true);
    } catch (err) {
      setError(formatUserError(err, "驳回请求").inlineText);
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="min-w-0" data-testid={`local-pending-voucher-${item.token_id}`}>
      <FlipCard
        flipped={flipped}
        front={
          <ObjectSurface material="paper" className="ys-voucher-paper flex flex-col">
            <div className="ys-voucher-perf relative z-1" aria-hidden="true" />
            <div className="relative z-1 flex flex-col gap-2.5 p-4">
              <div className="ys-voucher-rule flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="h-auto max-w-full whitespace-normal break-all">
                    {item.action}
                  </Badge>
                  <Badge variant="secondary">{approvedReceipt ? "approved" : item.state}</Badge>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  aria-pressed={flipped}
                  onClick={() => setFlipped(true)}
                >
                  <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  核验摘要
                </Button>
              </div>

              <p className="text-xs text-muted-foreground">
                目标 ID{" "}
                <bdi className="break-all font-mono text-foreground">
                  {sanitizeUntrustedSummary(item.target_id)}
                </bdi>
              </p>
              <blockquote
                dir="auto"
                className="ys-voucher-rule break-words border-l-2 pl-3 text-sm [overflow-wrap:anywhere]"
              >
                {sanitizeUntrustedSummary(item.summary)}
              </blockquote>
              <p className="ys-voucher-muted flex flex-wrap gap-x-3 gap-y-1 text-xs">
                <span>
                  SHA-256 <code>{shortDigest}</code>
                </span>
                <span>有效期 · {formatPendingExpiry(item.expires_at)}</span>
              </p>
              <label className="grid gap-1 text-xs text-muted-foreground">
                审阅备注 / 驳回原因（可选）
                <Input
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={disabled}
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {onApprove && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={disabled}
                    aria-busy={busy === "approve"}
                    data-testid={`agent-inbox-approve-${item.target_id}`}
                    onClick={() => void approve()}
                  >
                    <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
                    {busy === "approve" ? "落印中…" : "批准并落印"}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={disabled}
                  aria-busy={busy === "reject"}
                  onClick={() => void reject()}
                >
                  {busy === "reject" ? "驳回中…" : "驳回并记审计"}
                </Button>
              </div>
              {approvedReceipt && (
                <p role="status" className="text-xs text-positive">
                  {approvedReceipt}
                </p>
              )}
              {error && (
                <p role="alert" className="text-xs text-negative">
                  {error}
                </p>
              )}
            </div>

            {approvedReceipt && (
              <span className="ys-voucher-stamp-slot" data-testid={`local-pending-stamp-${item.token_id}`}>
                <Stamp label="已确认" arc={formatStampArcDate()} size={56} animate />
              </span>
            )}
            {rejectedNow && !approvedReceipt && (
              <span className="ys-voucher-stamp-slot" data-testid={`local-pending-stamp-${item.token_id}`}>
                <Stamp label="已驳" arc={formatStampArcDate()} size={56} animate />
              </span>
            )}
          </ObjectSurface>
        }
        back={
          <ObjectSurface material="porcelain" className="flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <ShieldCheck className="size-3.5 text-primary" strokeWidth={1.75} aria-hidden="true" />
                本机确认令牌核验
              </span>
              <Button type="button" size="xs" variant="ghost" onClick={() => setFlipped(false)}>
                <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                返回正面
              </Button>
            </div>
            <dl className="grid gap-2 text-xs">
              <div className="flex items-baseline justify-between gap-2 border-b border-border/60 pb-1.5">
                <dt className="shrink-0 text-muted-foreground">摘要前缀</dt>
                <dd className="font-mono text-foreground">{shortDigest}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2 border-b border-border/60 pb-1.5">
                <dt className="shrink-0 text-muted-foreground">令牌编号</dt>
                <dd className="min-w-0 truncate font-mono text-2xs text-foreground">
                  <bdi>{sanitizeUntrustedSummary(item.token_id)}</bdi>
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt className="shrink-0 text-muted-foreground">有效期</dt>
                <dd className="num text-foreground">{formatPendingExpiry(item.expires_at)}</dd>
              </div>
            </dl>
          </ObjectSurface>
        }
      />
    </li>
  );
}

export function AgentInboxList({
  items,
  remoteItems = [],
  loading,
  error,
  readOnly,
  requirePasskey,
  onApprove,
  onReject,
  onApproveRemote,
  onRejectRemote,
  onRequestPasskeyStepUp,
  className,
}: Pick<
  AgentInboxDrawerProps,
  | "items"
  | "remoteItems"
  | "loading"
  | "error"
  | "readOnly"
  | "requirePasskey"
  | "onApprove"
  | "onReject"
  | "onApproveRemote"
  | "onRejectRemote"
  | "onRequestPasskeyStepUp"
> & { className?: string }) {
  if (loading) {
    return (
      <div role="status" className={cn("flex flex-col gap-2.5", className)}>
        <p className="text-sm text-muted-foreground">加载中…</p>
        <Skeleton className="h-28 w-full rounded-lg" />
      </div>
    );
  }
  if (error) {
    return (
      <p role="alert" className="text-sm text-negative">
        {error}
      </p>
    );
  }
  if (!items.length && !remoteItems.length) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        当前暂无待确认的 Agent 写操作请求
      </p>
    );
  }
  return (
    <ul className={cn("grid min-w-0 gap-3", className)} data-testid="agent-approval-voucher-stack">
      {remoteItems.map((req) => (
        <RemoteApprovalVoucher
          key={req.approval_id}
          request={req}
          readOnly={readOnly}
          requirePasskey={requirePasskey}
          onApprove={onApproveRemote}
          onReject={onRejectRemote}
          onRequestPasskeyStepUp={onRequestPasskeyStepUp}
        />
      ))}
      {items.map((item) => (
        <PendingRequest
          key={item.token_id}
          item={item}
          readOnly={readOnly}
          onApprove={onApprove}
          onReject={onReject}
        />
      ))}
    </ul>
  );
}

export function AgentInboxDrawer({ open, onOpenChange, onRefresh, ...list }: AgentInboxDrawerProps) {
  const totalCount =
    list.items.filter((i) => i.state === "pending").length +
    (list.remoteItems ?? []).filter((r) => r.state === "pending").length;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" className="max-h-[85svh] overflow-y-auto" data-testid="agent-inbox-drawer">
        <DialogHeader>
          <DialogTitle className="pr-8 text-base">纸质审批笺叠 · 待确认收件箱</DialogTitle>
          <DialogDescription className="text-xs">
            本地或远端 Agent 提交的写入操作，需经本机或已信任设备核对摘要后确认落印或驳回。
          </DialogDescription>
        </DialogHeader>
        {totalCount > 0 && (
          <Notice
            tone="warning"
            title={`当前有 ${totalCount} 份待落印审批笺`}
            points={["点击「核验摘要」可翻面核对哈希与来源 IP"]}
          />
        )}
        <AgentInboxList {...list} />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="justify-self-start"
          disabled={list.loading}
          onClick={onRefresh}
        >
          <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          刷新
        </Button>
      </DialogContent>
    </Dialog>
  );
}
