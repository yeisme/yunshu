import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  RotateCcw,
  X,
  AlertTriangle,
  Wrench,
} from "@/lib/ink-icons";
import { Circle, ListChecks, Square } from "lucide-react";
import {
  AgentAuth,
  Ledger,
  type AgentProposal,
  type ArtifactRecord,
  type RunSnapshot,
  type RunStep,
} from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { FolioFullscreenDialog, type FolioDocumentMeta } from "@/components/yunshu/folio";
import { Stamp } from "@/components/yunshu/objects";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import { MarkdownBlock } from "./MarkdownBlock";

function runStatusMeta(status: string): { label: string; cls: string } {
  switch (status) {
    case "running":
    case "queued":
      return { label: "执行中", cls: "border-primary/35 bg-primary/10 text-primary" };
    case "completed":
      return { label: "已完成", cls: "border-positive/35 bg-positive/10 text-positive" };
    case "cancelled":
      return { label: "已取消", cls: "border-warning/35 bg-warning-bg text-warning" };
    case "failed":
      return { label: "执行异常", cls: "border-negative/35 bg-negative-bg text-negative" };
    default:
      return { label: status, cls: "border-border bg-muted text-muted-foreground" };
  }
}

function routeForProposal(kind: string): { label: string; hash: string } {
  switch (kind) {
    case "ledger_draft":
      return { label: "前往流水", hash: "#/ledger" };
    case "subscription_change":
      return { label: "前往周期", hash: "#/recurring" };
    case "budget":
    case "rule":
      return { label: "前往规划", hash: "#/planning" };
    case "task":
      return { label: "前往周期", hash: "#/recurring" };
    default:
      return { label: "前往总览", hash: "#/overview" };
  }
}

function ToolStepRow({ step }: { step: RunStep }) {
  const [expanded, setExpanded] = useState(false);
  const isRunning = step.status === "running";
  const isFailed = step.status === "failed";

  return (
    <li className="border-t border-border/50 first:border-t-0">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="mt-0.5 shrink-0 text-muted-foreground">
          {expanded ? (
            <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <ChevronRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-foreground">{step.title || step.tool_name}</span>
            <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-2xs text-muted-foreground">
              {step.tool_name}
            </code>
            {isRunning && (
              <Badge variant="outline" className="border-primary/35 text-2xs text-primary">
                调用中
              </Badge>
            )}
            {isFailed && (
              <Badge variant="outline" className="border-negative/35 text-2xs text-negative">
                失败
              </Badge>
            )}
          </span>
          {step.summary && (
            <span className="mt-0.5 block break-words text-xs text-muted-foreground">
              {step.summary}
            </span>
          )}
        </span>
        {step.duration_ms > 0 && (
          <span className="num shrink-0 text-2xs text-muted-foreground">{step.duration_ms} ms</span>
        )}
      </button>

      {expanded && (
        <div className="space-y-2 border-t border-border/40 bg-muted/25 px-3 py-2.5 text-xs">
          {step.refs.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {step.refs.map((r) => (
                <Badge key={r} variant="outline" className="font-mono text-2xs">
                  {r}
                </Badge>
              ))}
            </div>
          )}
          <div className="grid gap-1.5 sm:grid-cols-2">
            <div className="min-w-0">
              <p className="mb-1 text-2xs font-medium text-muted-foreground">输入参数</p>
              <pre className="max-h-40 overflow-auto rounded-sm border border-border/60 bg-background p-2 font-mono text-2xs text-foreground">
                {step.input_json}
              </pre>
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-2xs font-medium text-muted-foreground">返回结果</p>
              <pre className="max-h-40 overflow-auto rounded-sm border border-border/60 bg-background p-2 font-mono text-2xs text-foreground">
                {step.output_json.length > 1800
                  ? `${step.output_json.slice(0, 1800)}…`
                  : step.output_json}
              </pre>
            </div>
          </div>
        </div>
      )}
    </li>
  );
}

function ProposalRow({
  proposal,
  onMutated,
}: {
  proposal: AgentProposal;
  onMutated: () => Promise<void> | void;
}) {
  const [status, setStatus] = useState(proposal.status);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [justStamped, setJustStamped] = useState(false);

  const liveStatus = proposal.status !== "pending" ? proposal.status : status;
  const nav = routeForProposal(proposal.kind);

  async function handleApprove() {
    setBusy(true);
    setError(null);
    try {
      let res;
      if (proposal.kind === "ledger_draft") {
        res = await AgentAuth.approveLedgerEntry(proposal.target_id, "工作台人工确认入账");
      } else if (proposal.token_id) {
        res = await AgentAuth.approvePendingConfirmation(proposal.token_id, "工作台人工批准执行");
      } else {
        const inbox = (await AgentAuth.listPendingConfirmations()) ?? [];
        const match = inbox.find((it) => it.target_id === proposal.target_id && it.state === "pending");
        if (!match) {
          throw new Error("未在待确认收件箱中找到该草稿，请刷新页面核对最新状态");
        }
        res = await AgentAuth.approvePendingConfirmation(match.token_id, "工作台人工批准执行");
      }
      setStatus("approved");
      setJustStamped(true);
      setReceipt(`${res.summary} · 审计 ${res.audit_id.slice(0, 14)}`);
      await onMutated();
    } catch (err) {
      setError(formatUserError(err, "批准执行").inlineText);
    } finally {
      setBusy(false);
    }
  }

  async function handleReject() {
    setBusy(true);
    setError(null);
    try {
      if (proposal.kind === "ledger_draft") {
        await Ledger.voidEntry(proposal.target_id, {
          idempotency_key: `void-prop-${proposal.target_id}-${Date.now()}`,
          reason: "工作台人工驳回 Agent 草稿",
        });
      } else if (proposal.token_id) {
        await AgentAuth.rejectPendingConfirmation(proposal.token_id, "工作台人工驳回");
      } else {
        const inbox = (await AgentAuth.listPendingConfirmations()) ?? [];
        const match = inbox.find((it) => it.target_id === proposal.target_id && it.state === "pending");
        if (match) {
          await AgentAuth.rejectPendingConfirmation(match.token_id, "工作台人工驳回");
        }
      }
      setStatus("rejected");
      setReceipt("已驳回并记录审计日志");
      await onMutated();
    } catch (err) {
      setError(formatUserError(err, "驳回草稿").inlineText);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-testid={`agent-proposal-${proposal.target_id}`}
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/25 px-3.5 py-2.5"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-foreground">{proposal.title}</span>
          {proposal.amount_minor != null && (
            <span className="num font-mono text-xs font-medium text-foreground">
              {money(proposal.amount_minor, proposal.currency || "CNY")}
            </span>
          )}
          {liveStatus === "pending" && proposal.needs_approval && (
            <Badge variant="outline" className="border-warning/40 bg-warning-bg text-2xs text-warning">
              待人工确认
            </Badge>
          )}
          {liveStatus === "approved" && (
            <Badge variant="outline" className="border-positive/35 bg-positive/10 text-2xs text-positive">
              已批准落印
            </Badge>
          )}
          {liveStatus === "applied" && (
            <Badge variant="outline" className="border-positive/35 bg-positive/10 text-2xs text-positive">
              已生效
            </Badge>
          )}
          {liveStatus === "rejected" && (
            <Badge variant="outline" className="border-negative/35 bg-negative-bg text-2xs text-negative">
              已驳回
            </Badge>
          )}
        </div>
        <p className="break-words text-xs text-muted-foreground">{proposal.summary}</p>
        {receipt && <p className="text-2xs text-positive">{receipt}</p>}
        {error && (
          <p role="alert" className="text-2xs text-negative">
            {error}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {justStamped && <Stamp label="已确认" size={40} animate />}
        {proposal.needs_approval && liveStatus === "pending" ? (
          <>
            <Button
              type="button"
              size="xs"
              disabled={busy}
              aria-busy={busy}
              data-testid={`agent-proposal-approve-${proposal.target_id}`}
              onClick={() => void handleApprove()}
            >
              <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />
              批准落印
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              data-testid={`agent-proposal-reject-${proposal.target_id}`}
              onClick={() => void handleReject()}
            >
              <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              驳回
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              window.location.hash = nav.hash.replace(/^#/, "");
            }}
          >
            {nav.label}
            <ArrowUpRight className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * 判断 Agent 回答是否达到“值得展开成册精读”的内容密度：
 * 正文长度 >= 260 字，或包含二级以上标题、GFM 表格或结构化清单。
 */
export function isSubstantiveAnswer(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.length >= 260) return true;
  if (/^#{1,4}\s+/m.test(trimmed)) return true;
  if (/^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/m.test(trimmed)) return true;
  if (/^(?:[-*+]\s+|\d+\.\s+)/m.test(trimmed)) return true;
  return false;
}

interface AgentRunCardProps {
  run: RunSnapshot;
  liveText?: string;
  onCancel: (runId: string) => void;
  onRetry: (runId: string) => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onProposalMutated: () => Promise<void> | void;
}

export function AgentRunCard({
  run,
  liveText,
  onCancel,
  onRetry,
  onOpenArtifact,
  onProposalMutated,
}: AgentRunCardProps) {
  const [traceOpen, setTraceOpen] = useState(run.status === "running");
  const [folioOpen, setFolioOpen] = useState(false);
  const statusInfo = runStatusMeta(run.status);
  const isRunning = run.status === "running" || run.status === "queued";
  const toolSteps = run.steps.filter((s) => s.kind === "tool_call");
  const displayAnswer = run.final_answer || liveText || "";
  const canOpenFolio = !isRunning && isSubstantiveAnswer(displayAnswer);
  const answerFolioMeta = useMemo<Partial<FolioDocumentMeta>>(
    () => ({
      title: run.prompt.trim().slice(0, 48) || "Agent 分析简报",
      kind: "研报答复",
      updatedAt: run.finished_at || run.updated_at || undefined,
    }),
    [run.prompt, run.finished_at, run.updated_at],
  );

  return (
    <article
      data-testid={`agent-run-card-${run.run_id}`}
      className="space-y-3 rounded-xl border border-border/80 bg-card p-5"
    >
      {/* Mission Prompt Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className={cn("text-2xs", statusInfo.cls)}>
              {statusInfo.label}
            </Badge>
            {run.model && (
              <span className="font-mono text-2xs text-muted-foreground">{run.model}</span>
            )}
            <span className="num text-2xs text-muted-foreground">
              工具调用 {run.tool_call_count} 次
            </span>
            {run.prompt_tokens + run.completion_tokens > 0 && (
              <span className="num text-2xs text-muted-foreground">
                · {(run.prompt_tokens + run.completion_tokens).toLocaleString()} tokens
              </span>
            )}
          </div>
          <p className="break-words text-sm font-semibold text-foreground">{run.prompt}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isRunning && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid={`agent-run-cancel-${run.run_id}`}
              onClick={() => onCancel(run.run_id)}
            >
              <Square className="size-3" strokeWidth={2} aria-hidden="true" />
              取消执行
            </Button>
          )}
          {(run.status === "failed" || run.status === "cancelled") && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid={`agent-run-retry-${run.run_id}`}
              onClick={() => onRetry(run.run_id)}
            >
              <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              重试任务
            </Button>
          )}
        </div>
      </div>

      {/* Live Progress Bar (no spinners per UI-SYSTEM-V3 §3) */}
      {isRunning && (
        <div className="space-y-1.5" aria-busy="true">
          <Skeleton className="h-1.5 w-full rounded-full" />
          <p className="text-2xs text-muted-foreground">
            正在通过原生账本工具读取数据并规划执行，所有结果均来自实时 SQLite 计算…
          </p>
        </div>
      )}

      {/* Structured Execution Plan */}
      {run.plan.length > 0 && (
        <div
          data-testid={`agent-run-plan-${run.run_id}`}
          className="rounded-lg border border-border/60 bg-muted/20 p-3"
        >
          <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-foreground">
            <ListChecks className="size-3.5 text-primary" strokeWidth={1.75} aria-hidden="true" />
            执行计划
          </div>
          <ol className="space-y-1.5">
            {run.plan.map((ps) => (
              <li key={ps.id} className="flex items-start gap-2 text-xs">
                <span className="mt-0.5 shrink-0">
                  {ps.status === "completed" ? (
                    <CheckCircle2 className="size-3.5 text-positive" strokeWidth={2} aria-hidden="true" />
                  ) : ps.status === "in_progress" ? (
                    <Clock className="size-3.5 text-primary" strokeWidth={2} aria-hidden="true" />
                  ) : ps.status === "failed" ? (
                    <AlertTriangle className="size-3.5 text-negative" strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <Circle className="size-3.5 text-muted-foreground/60" strokeWidth={1.75} aria-hidden="true" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      ps.status === "completed"
                        ? "text-muted-foreground"
                        : "font-medium text-foreground",
                    )}
                  >
                    {ps.title}
                  </span>
                  {ps.detail && (
                    <span className="ml-1.5 text-2xs text-muted-foreground">· {ps.detail}</span>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* Collapsible Tool Trace */}
      {toolSteps.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-border/70">
          <button
            type="button"
            onClick={() => setTraceOpen((v) => !v)}
            data-testid={`agent-run-trace-toggle-${run.run_id}`}
            className="flex w-full items-center justify-between gap-2 bg-muted/30 px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center gap-1.5">
              <Wrench className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              原生工具执行轨迹（<span className="num">{toolSteps.length}</span> 步）
            </span>
            {traceOpen ? (
              <ChevronDown className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
          {traceOpen && (
            <ul>
              {toolSteps.map((step) => (
                <ToolStepRow key={step.step_id} step={step} />
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Actionable Proposals / D->C Human Confirmations */}
      {run.proposals.length > 0 && (
        <div className="space-y-2" data-testid={`agent-run-proposals-${run.run_id}`}>
          <p className="text-xs font-medium text-muted-foreground">
            生成的待确认草稿与业务变更（<span className="num">{run.proposals.length}</span>）
          </p>
          <div className="grid gap-2">
            {run.proposals.map((prop) => (
              <ProposalRow
                key={prop.proposal_id}
                proposal={prop}
                onMutated={onProposalMutated}
              />
            ))}
          </div>
        </div>
      )}

      {/* Published Reusable Artifacts */}
      {run.artifacts.length > 0 && (
        <div className="space-y-2" data-testid={`agent-run-artifacts-${run.run_id}`}>
          <p className="text-xs font-medium text-muted-foreground">
            沉淀的成果文档（可阅读、编辑、置顶与导出）
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {run.artifacts.map((art) => (
              <button
                key={art.artifact_id}
                type="button"
                data-testid={`agent-artifact-card-${art.artifact_id}`}
                onClick={() => onOpenArtifact(art)}
                className="flex items-start justify-between gap-3 rounded-lg border border-border/80 bg-muted/20 px-3.5 py-3 text-left transition-colors hover:border-primary/40 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <FileText className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate text-xs font-semibold text-foreground">
                      {art.title}
                    </span>
                  </div>
                  {art.summary && (
                    <p className="line-clamp-2 text-2xs text-muted-foreground">{art.summary}</p>
                  )}
                </div>
                <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Error Banner */}
      {run.status === "failed" && run.error_message && (
        <div
          role="alert"
          className="rounded-lg border border-negative/35 bg-negative-bg px-3.5 py-2.5 text-xs text-negative"
        >
          <p className="font-medium">任务未能完成</p>
          <p className="mt-0.5 break-words">{run.error_message}</p>
        </div>
      )}

      {/* Final / Streaming Answer */}
      {displayAnswer && (
        <div className="border-t border-border/60 pt-3" data-testid={`agent-run-answer-${run.run_id}`}>
          {canOpenFolio && (
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-2xs text-muted-foreground">长篇回答支持精装对开书 / 墨水屏精读</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="agent-run-folio-btn"
                onClick={() => setFolioOpen(true)}
              >
                <BookOpen className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                展开成册
              </Button>
            </div>
          )}
          <MarkdownBlock content={displayAnswer} />
        </div>
      )}

      {canOpenFolio && (
        <FolioFullscreenDialog
          open={folioOpen}
          onOpenChange={setFolioOpen}
          content={displayAnswer}
          meta={answerFolioMeta}
          testId={`agent-run-folio-dialog-${run.run_id}`}
        />
      )}
    </article>
  );
}
