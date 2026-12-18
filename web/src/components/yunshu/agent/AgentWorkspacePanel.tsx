import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  Archive,
  BookMarked,
  Bot,
  Cpu,
  FileText,
  Inbox,
  MessageSquarePlus,
  Pin,
  Send,
  Wrench,
} from "lucide-react";
import {
  AgentRuntime,
  type ArtifactRecord,
  type RunContext,
  type RunSnapshot,
  type SessionDetail,
  type WorkspaceSnapshot,
} from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { Notice } from "@/components/yunshu/kit";
import { useWorkspace } from "@/lib/go";
import { subscribeAgentRunEvents } from "@/lib/go-rpc";
import { cn } from "@/lib/utils";
import { AgentRunCard } from "./AgentRunCard";
import { ArtifactInspectorSheet } from "./ArtifactInspectorSheet";
import { MemoryDialog } from "./MemoryDialog";
import { ProviderConfigDialog } from "./ProviderConfigDialog";

interface StarterMission {
  id: string;
  title: string;
  summary: string;
  prompt: string;
}

const STARTER_MISSIONS: readonly StarterMission[] = [
  {
    id: "monthly-audit",
    title: "本月财务深度体检与复盘报告",
    summary: "并行检查总览、分类支出、预算进度、固定订阅与覆盖缺口，生成可编辑月度复盘文档。",
    prompt:
      "请对当前月份做一次完整的财务深度体检：先规划步骤，并行读取工作空间概览、预算执行进度、固定订阅预测、异常事件与账户余额，汇总关键指标（严格基于工具返回数据，缺口注明未知不填0），针对需要关注的风险创建 1~2 条具体行动任务，并发布一份结构化的月度财务体检报告文档。",
  },
  {
    id: "triage-and-rules",
    title: "排查待核对账目并起草分类规则",
    summary: "检查待核对与高频商户流水，预演命中效果后创建持久化自动分类规则。",
    prompt:
      "请先读取工作空间目录与最近 30 笔流水，找出高频出现或尚未规范分类的商户，用 rules_inspect 预演候选分类规则的命中效果，为最稳妥的一条高频商户创建自动分类规则，并总结当前待核对账目中需要我优先确认的重点条目。",
  },
  {
    id: "shock-and-budget",
    title: "3 个月停薪压力测试与预算调优",
    summary: "模拟收入中断下的资金跑道，结合消费结构提出可削减类目并校准预算。",
    prompt:
      "请对当前账本执行一次财务压力测试：模拟收入中断 3 个月且发生 ¥10,000（1000000 分）突发支出，结合当前现金流预测、预算执行进度与储蓄目标，分析流动资金跑道和优先可削减的弹性支出，最后发布一份《现金流抗压与预算调优方案》文档。",
  },
  {
    id: "batch-capture",
    title: "批量解析自然语言消费并建草稿",
    summary: "将多笔口语消费自动识别日期、账户、AA 分摊并写入待确认队列等待落印。",
    prompt:
      "请帮我解析并记入以下两笔待确认草稿（仅建草稿，等待我人工批准落印）：\n1. 今天 星巴克买美式 38.5元 招行卡\n2. 昨天 和3个朋友吃海底捞 AA 360元 #聚餐",
  },
];

function starterMissionsForRoute(route?: string): readonly StarterMission[] {
  if (route === "overview") {
    return [
      STARTER_MISSIONS[0]!,
      {
        id: "overview-pending",
        title: "诊断本月待核对队列与异常",
        summary: "检查本月待确认账目、来源覆盖缺口与高额消费，给出核对优先级。",
        prompt: "请读取工作空间概览、最近待确认账目与异常事件，总结需要我优先核对的条目与覆盖缺口，并给出一份精简核对清单。",
      },
    ];
  }
  if (route === "ledger") {
    return [STARTER_MISSIONS[1]!, STARTER_MISSIONS[3]!];
  }
  if (route === "planning" || route === "recurring") {
    return [STARTER_MISSIONS[2]!, STARTER_MISSIONS[0]!];
  }
  return STARTER_MISSIONS;
}

export interface AgentWorkspacePanelProps {
  compact?: boolean;
  defaultContext?: RunContext;
  pendingCount?: number;
  onOpenInbox?: () => void;
  onExpandToFull?: () => void;
  onAnnounce?: (msg: string) => void;
}

export function AgentWorkspacePanel({
  compact = false,
  defaultContext,
  pendingCount = 0,
  onOpenInbox,
  onExpandToFull,
  onAnnounce,
}: AgentWorkspacePanelProps) {
  const { info, refresh: refreshWorkspace } = useWorkspace();
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [sessionDetail, setSessionDetail] = useState<SessionDetail | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);

  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [liveDeltas, setLiveDeltas] = useState<Record<string, string>>({});

  const [providerDialogOpen, setProviderDialogOpen] = useState(false);
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
  const [toolsDialogOpen, setToolsDialogOpen] = useState(false);
  const [inspectArtifact, setInspectArtifact] = useState<ArtifactRecord | null>(null);

  const lastEventIdRef = useRef<Record<string, number>>({});
  const activeRunId = useMemo(() => {
    const runs = sessionDetail?.runs ?? [];
    for (let i = runs.length - 1; i >= 0; i -= 1) {
      const st = runs[i]!.status;
      if (st === "running" || st === "queued") return runs[i]!.run_id;
    }
    return "";
  }, [sessionDetail]);

  const activeProvider = useMemo(() => {
    const list = workspace?.providers ?? [];
    return list.find((p) => p.enabled && p.is_default) ?? list.find((p) => p.enabled) ?? null;
  }, [workspace]);

  const loadWorkspace = useCallback(
    async (selectSessionId?: string) => {
      try {
        const snap = await AgentRuntime.workspace();
        setWorkspace(snap);
        setError(null);
        setActiveSessionId((prev) => {
          if (selectSessionId !== undefined) return selectSessionId;
          if (prev && snap.sessions.some((s) => s.session_id === prev)) return prev;
          if (compact) return "";
          return snap.sessions[0]?.session_id ?? "";
        });
      } catch (err) {
        setError(formatUserError(err, "加载智能体工作台").inlineText);
      } finally {
        setLoading(false);
      }
    },
    [compact],
  );

  const loadSession = useCallback(async (sessionId: string) => {
    if (!sessionId) {
      setSessionDetail(null);
      return;
    }
    setSessionLoading(true);
    try {
      const detail = await AgentRuntime.getSession(sessionId);
      setSessionDetail(detail);
    } catch (err) {
      setError(formatUserError(err, "加载会话详情").inlineText);
    } finally {
      setSessionLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (activeSessionId) {
      void loadSession(activeSessionId);
    } else {
      setSessionDetail(null);
    }
  }, [activeSessionId, loadSession]);

  // Live SSE + resilient polling subscription while any run in the active session is running.
  useEffect(() => {
    if (!activeRunId) return;
    let disposed = false;

    const applyUpdatedRun = (updatedRun: RunSnapshot, done: boolean) => {
      setSessionDetail((prev) => {
        if (!prev || prev.session.session_id !== updatedRun.session_id) return prev;
        const exists = prev.runs.some((r) => r.run_id === updatedRun.run_id);
        const runs = exists
          ? prev.runs.map((r) => (r.run_id === updatedRun.run_id ? updatedRun : r))
          : [...prev.runs, updatedRun];
        return { ...prev, runs };
      });
      if (done) {
        setLiveDeltas((prev) => {
          const next = { ...prev };
          delete next[updatedRun.run_id];
          return next;
        });
        void loadWorkspace(updatedRun.session_id);
        refreshWorkspace();
        onAnnounce?.(
          updatedRun.status === "completed"
            ? "智能体任务已执行完成"
            : updatedRun.status === "cancelled"
              ? "智能体任务已取消"
              : "智能体任务执行结束",
        );
      }
    };

    const syncOnce = async () => {
      if (disposed) return;
      try {
        const afterId = lastEventIdRef.current[activeRunId] ?? 0;
        const page = await AgentRuntime.pollRunEvents(activeRunId, afterId);
        if (disposed) return;
        lastEventIdRef.current[activeRunId] = page.last_event_id;
        for (const ev of page.events) {
          if (ev.event_type === "text_delta") {
            try {
              const p = JSON.parse(ev.payload_json) as { delta?: string };
              if (p.delta) {
                setLiveDeltas((prev) => ({
                  ...prev,
                  [activeRunId]: (prev[activeRunId] ?? "") + p.delta,
                }));
              }
            } catch {
              // ignore malformed delta
            }
          }
        }
        applyUpdatedRun(page.run, page.done);
      } catch {
        // transient poll error; next tick will recover
      }
    };

    const unsubSSE = subscribeAgentRunEvents(activeRunId, (ev) => {
      if (disposed) return;
      if (ev.event_id > (lastEventIdRef.current[activeRunId] ?? 0)) {
        lastEventIdRef.current[activeRunId] = ev.event_id;
      }
      if (ev.event_type === "text_delta") {
        try {
          const p = JSON.parse(ev.payload_json) as { delta?: string };
          if (p.delta) {
            setLiveDeltas((prev) => ({
              ...prev,
              [activeRunId]: (prev[activeRunId] ?? "") + p.delta,
            }));
          }
        } catch {
          // ignore
        }
      } else {
        void syncOnce();
      }
    });

    const timer = window.setInterval(() => {
      void syncOnce();
    }, 900);
    void syncOnce();

    return () => {
      disposed = true;
      unsubSSE();
      window.clearInterval(timer);
    };
  }, [activeRunId, loadWorkspace, onAnnounce, refreshWorkspace]);

  const currentMonth = useMemo(() => {
    if (defaultContext?.month) return defaultContext.month;
    return info?.as_of ? info.as_of.slice(0, 7) : "";
  }, [defaultContext?.month, info?.as_of]);

  async function launchPrompt(textToRun: string) {
    const trimmed = textToRun.trim();
    if (!trimmed || submitting) return;
    if (!activeProvider) {
      setProviderDialogOpen(true);
      setError("请先配置并启用一个 AI 模型服务后再发起任务");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const run = await AgentRuntime.startRun({
        session_id: activeSessionId || undefined,
        prompt: trimmed,
        profile_id: activeProvider.profile_id,
        context: {
          route: defaultContext?.route || "agents",
          entity_id: defaultContext?.entity_id || "",
          month: currentMonth,
          note: defaultContext?.note || "",
        },
      });
      setPrompt("");
      lastEventIdRef.current[run.run_id] = 0;
      setActiveSessionId(run.session_id);
      await Promise.all([loadWorkspace(run.session_id), loadSession(run.session_id)]);
      onAnnounce?.("智能体已开始执行任务");
    } catch (err) {
      setError(formatUserError(err, "启动智能体任务").inlineText);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleNewSession() {
    setActiveSessionId("");
    setSessionDetail(null);
    setError(null);
  }

  async function handleArchiveSession(sessionId: string) {
    try {
      await AgentRuntime.archiveSession(sessionId);
      const nextId = activeSessionId === sessionId ? "" : activeSessionId;
      await loadWorkspace(nextId);
      onAnnounce?.("已归档会话");
    } catch (err) {
      setError(formatUserError(err, "归档会话").inlineText);
    }
  }

  async function handleCancelRun(runId: string) {
    try {
      const updated = await AgentRuntime.cancelRun(runId);
      setSessionDetail((prev) =>
        prev
          ? { ...prev, runs: prev.runs.map((r) => (r.run_id === runId ? updated : r)) }
          : prev,
      );
      onAnnounce?.("已取消正在执行的任务");
    } catch (err) {
      setError(formatUserError(err, "取消任务").inlineText);
    }
  }

  async function handleRetryRun(runId: string) {
    try {
      const run = await AgentRuntime.retryRun(runId);
      lastEventIdRef.current[run.run_id] = 0;
      await loadSession(run.session_id);
      onAnnounce?.("已重新启动任务");
    } catch (err) {
      setError(formatUserError(err, "重试任务").inlineText);
    }
  }

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void launchPrompt(prompt);
    }
  }

  if (loading && !workspace) {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-14 w-full rounded-xl" />
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    );
  }

  const sessions = workspace?.sessions ?? [];
  const artifacts = workspace?.artifacts ?? [];
  const memories = workspace?.memories ?? [];
  const tools = workspace?.tools ?? [];
  const enabledMemoryCount = memories.filter((m) => m.enabled).length;

  return (
    <div className="flex flex-col gap-4" data-testid="agent-workspace-panel">
      {/* Top Runtime Control Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-card px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Bot className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-foreground">云枢原生智能体</span>
              {activeProvider ? (
                <Badge
                  variant="outline"
                  data-testid="agent-active-provider-badge"
                  className="border-positive/35 bg-positive/10 text-2xs text-positive"
                >
                  {activeProvider.name}
                </Badge>
              ) : (
                <Badge variant="outline" className="border-warning/40 bg-warning-bg text-2xs text-warning">
                  未配置模型
                </Badge>
              )}
              {currentMonth && (
                <span className="num text-2xs text-muted-foreground">基准月 {currentMonth}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant={activeProvider ? "outline" : "default"}
            data-testid="agent-open-provider-config-btn"
            onClick={() => setProviderDialogOpen(true)}
          >
            <Cpu className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            模型配置
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="agent-open-memory-btn"
            onClick={() => setMemoryDialogOpen(true)}
          >
            <BookMarked className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            记忆 <span className="num">{enabledMemoryCount}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="agent-open-tools-btn"
            onClick={() => setToolsDialogOpen(true)}
          >
            <Wrench className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            原生工具 <span className="num">{tools.length}</span>
          </Button>
          {onOpenInbox && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onOpenInbox}
            >
              <Inbox className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              审阅队列
              {pendingCount > 0 && (
                <Badge variant="secondary" className="num text-2xs">
                  {pendingCount}
                </Badge>
              )}
            </Button>
          )}
          {compact && onExpandToFull && (
            <Button type="button" size="xs" variant="ghost" onClick={onExpandToFull}>
              在工作台展开
            </Button>
          )}
        </div>
      </div>

      {/* Onboarding Notice when no LLM provider is configured yet */}
      {!activeProvider && (
        <Notice
          tone="warning"
          title="尚未启用 AI 模型服务，请先完成一次模型配置"
          action={
            <Button
              type="button"
              size="xs"
              data-testid="agent-notice-configure-btn"
              onClick={() => setProviderDialogOpen(true)}
            >
              立即配置模型
            </Button>
          }
          points={[
            "DeepSeek / GLM / Gemini / Ollama",
            "D→C 人工确认落印保护",
          ]}
        />
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-negative/35 bg-negative-bg px-3.5 py-2.5 text-xs text-negative"
        >
          {error}
        </div>
      )}

      {/* Main Split Desk */}
      <div
        className={cn(
          "grid min-w-0 gap-4",
          compact ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)]",
        )}
      >
        {/* Left Rail: Sessions & Reusable Artifacts (full mode) */}
        {!compact && (
          <aside className="flex min-w-0 flex-col gap-4">
            <div className="space-y-2.5 rounded-xl border border-border/80 bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-foreground">任务会话</h2>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="agent-new-session-btn"
                  onClick={() => void handleNewSession()}
                >
                  <MessageSquarePlus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  新任务
                </Button>
              </div>

              {sessions.length === 0 ? (
                <p className="py-3 text-xs text-muted-foreground">
                  暂无历史会话，点击右侧快捷任务或输入目标即可开始。
                </p>
              ) : (
                <ul className="space-y-1">
                  {sessions.map((s) => {
                    const selected = s.session_id === activeSessionId;
                    return (
                      <li key={s.session_id} className="group flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setActiveSessionId(s.session_id)}
                          data-testid={`agent-session-item-${s.session_id}`}
                          className={cn(
                            "flex min-w-0 flex-1 flex-col rounded-lg px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            selected
                              ? "bg-primary/10 text-foreground"
                              : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                          )}
                        >
                          <span className="truncate text-xs font-medium text-foreground">
                            {s.title}
                          </span>
                          <span className="num text-2xs text-muted-foreground">
                            {s.run_count} 轮执行
                            {s.last_run_status === "running" ? " · 运行中" : ""}
                          </span>
                        </button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={`归档会话 ${s.title}`}
                          className="opacity-60 hover:opacity-100"
                          onClick={() => void handleArchiveSession(s.session_id)}
                        >
                          <Archive className="size-3.5" strokeWidth={1.75} />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Saved Artifacts Shelf */}
            <div className="space-y-2.5 rounded-xl border border-border/80 bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-foreground">
                  成果文档库（<span className="num">{artifacts.length}</span>）
                </h2>
              </div>
              {artifacts.length === 0 ? (
                <p className="py-2 text-xs text-muted-foreground">
                  月度体检、预算方案与压力测试报告会自动保存在这里，支持编辑和导出。
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {artifacts.slice(0, 10).map((art) => (
                    <li key={art.artifact_id}>
                      <button
                        type="button"
                        onClick={() => setInspectArtifact(art)}
                        className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {art.pinned ? (
                          <Pin className="mt-0.5 size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium text-foreground">
                            {art.title}
                          </span>
                          {art.summary && (
                            <span className="block truncate text-2xs text-muted-foreground">
                              {art.summary}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        )}

        {/* Right Desk: Runs Stream + Starter Missions + Composer */}
        <section className="flex min-w-0 flex-col gap-4">
          {compact && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant={activeSessionId === "" ? "default" : "outline"}
                  onClick={() => void handleNewSession()}
                >
                  <MessageSquarePlus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  新任务
                </Button>
                {sessions.slice(0, 3).map((s) => (
                  <Button
                    key={s.session_id}
                    type="button"
                    size="xs"
                    variant={activeSessionId === s.session_id ? "default" : "outline"}
                    onClick={() => setActiveSessionId(s.session_id)}
                    className="max-w-44 truncate"
                  >
                    <span className="truncate">{s.title}</span>
                  </Button>
                ))}
              </div>
            </div>
          )}

          {/* Runs or Starter Missions */}
          {sessionLoading && !sessionDetail ? (
            <div className="space-y-3" aria-busy="true">
              <Skeleton className="h-44 w-full rounded-xl" />
            </div>
          ) : sessionDetail && sessionDetail.runs.length > 0 ? (
            <div className="flex flex-col gap-3" data-testid="agent-runs-list">
              {sessionDetail.runs.map((run) => (
                <AgentRunCard
                  key={run.run_id}
                  run={run}
                  liveText={liveDeltas[run.run_id]}
                  onCancel={(id) => void handleCancelRun(id)}
                  onRetry={(id) => void handleRetryRun(id)}
                  onOpenArtifact={(art) => setInspectArtifact(art)}
                  onProposalMutated={async () => {
                    await loadSession(sessionDetail.session.session_id);
                    refreshWorkspace();
                  }}
                />
              ))}
            </div>
          ) : (
            <div
              className="space-y-3 rounded-xl border border-border/80 bg-card p-5"
              data-testid="agent-starter-missions"
            >
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-foreground">
                  直接委托一项真实财务任务
                </h2>
                <p className="text-xs text-muted-foreground">
                  智能体会自主规划、并行调用云枢原生账本引擎查数、起草可一键落印的变更，并沉淀结构化文档。
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {starterMissionsForRoute(compact ? defaultContext?.route : undefined).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    data-testid={`agent-starter-${m.id}`}
                    onClick={() => void launchPrompt(m.prompt)}
                    className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 p-3.5 text-left transition-colors hover:border-primary/45 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="text-xs font-semibold text-foreground">{m.title}</span>
                    <span className="text-2xs leading-relaxed text-muted-foreground">
                      {m.summary}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Mission Composer */}
          <div className="space-y-2.5 rounded-xl border border-border/80 bg-card p-4">
            <label htmlFor={compact ? "agent-copilot-prompt" : "agent-workspace-prompt"} className="sr-only">
              输入给云枢智能体的任务指令
            </label>
            <textarea
              id={compact ? "agent-copilot-prompt" : "agent-workspace-prompt"}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handleComposerKeyDown}
              rows={compact ? 3 : 3}
              placeholder="描述你的财务目标，例如：分析本月餐饮和固定订阅占比、找出异常支出、帮我起草预算并记一笔昨日差旅费…"
              data-testid={compact ? "agent-copilot-input" : "agent-workspace-input"}
              className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-2xs text-muted-foreground">
                ⌘/Ctrl + Enter 发送 · 涉及入账与订阅/异常变更均生成待确认草稿，由你一键落印
              </p>
              <Button
                type="button"
                size="sm"
                disabled={submitting || !prompt.trim()}
                aria-busy={submitting}
                data-testid={compact ? "agent-copilot-send-btn" : "agent-workspace-send-btn"}
                onClick={() => void launchPrompt(prompt)}
              >
                <Send className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                {submitting ? "启动中…" : "发起任务"}
              </Button>
            </div>
          </div>
        </section>
      </div>

      {/* Provider Configuration Modal */}
      <ProviderConfigDialog
        open={providerDialogOpen}
        onOpenChange={setProviderDialogOpen}
        providers={workspace?.providers ?? []}
        presets={workspace?.presets ?? []}
        onSaved={() => loadWorkspace()}
      />

      {/* Memory Manager Modal */}
      <MemoryDialog
        open={memoryDialogOpen}
        onOpenChange={setMemoryDialogOpen}
        memories={memories}
        onChanged={() => loadWorkspace()}
      />

      {/* Native Tools Catalog Modal */}
      <Dialog open={toolsDialogOpen} onOpenChange={setToolsDialogOpen}>
        <DialogContent size="md" className="max-h-[84svh] overflow-y-auto" data-testid="agent-tools-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <Wrench className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
              原生财务工具目录（<span className="num">{tools.length}</span>）
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              只读工具（R）支持并发执行；变更工具（D）全部写入审计链，敏感入账和订阅/异常改动必须经人工确认。
            </DialogDescription>
          </DialogHeader>
          <ul className="divide-y divide-border/60">
            {tools.map((tool) => (
              <li key={tool.name} className="space-y-1 py-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-foreground">{tool.title}</span>
                  <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-2xs text-muted-foreground">
                    {tool.name}
                  </code>
                  <Badge variant="outline" className="text-2xs">
                    {tool.permission}
                  </Badge>
                  <Badge variant="secondary" className="text-2xs">
                    {tool.category}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">{tool.description}</p>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      {/* Reusable Artifact Inspector & Editor */}
      <ArtifactInspectorSheet
        artifact={inspectArtifact}
        open={inspectArtifact !== null}
        onOpenChange={(open) => {
          if (!open) setInspectArtifact(null);
        }}
        onUpdated={(updated) => {
          setInspectArtifact(updated);
          void loadWorkspace();
          if (activeSessionId) void loadSession(activeSessionId);
        }}
        onDeleted={() => {
          setInspectArtifact(null);
          void loadWorkspace();
          if (activeSessionId) void loadSession(activeSessionId);
        }}
      />
    </div>
  );
}
