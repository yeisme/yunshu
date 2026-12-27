import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarClock, Check, Plus, RefreshCw, Ban, Copy, Trash2, Zap } from "@/lib/ink-icons";
import { Cpu, Inbox, Pause, Play, Server, Webhook } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/yunshu/Section";
import { Notice, Panel, SubNav, formatList, type SubNavOption } from "@/components/yunshu/kit";
import {
  EVENT_AGENT_HEARTBEAT,
  EVENT_ROUTINE_RUN_UPDATED,
  getRpcAccessToken,
  getRpcBaseUrl,
} from "@/lib/go-rpc";
import {
  createIngressToken,
  createRoutine,
  deleteRoutine,
  formatNetworkZoneLabel,
  listAgentNodes,
  listIngressTokens,
  listRoutineRuns,
  listRoutines,
  pauseRoutine,
  resumeRoutine,
  revokeIngressToken,
  triggerRoutineRun,
  type AgentNode,
  type AgentRoutine,
  type AgentRoutineRun,
  type CreateIngressTokenResponse,
  type IngressScope,
  type IngressToken,
  type NetworkZone,
  type RemoteClientOptions,
  type RoutineTemplateKey,
} from "@/lib/remote-auth";
import { cn } from "@/lib/utils";

export type FinancialRoutinePresetId =
  | "daily_brief"
  | "weekly_subscriptions"
  | "anomaly_patrol"
  | "auto_classify_draft";

export interface FinancialRoutineTemplateSpec {
  readonly id: FinancialRoutinePresetId;
  readonly templateKey: RoutineTemplateKey;
  readonly name: string;
  readonly scheduleLabel: string;
  readonly summary: string;
  readonly trigger: "cron" | "event";
  readonly cronExpr?: string;
  readonly eventType?: string;
  readonly executor: "builtin" | "remote_agent";
}

export const FINANCIAL_ROUTINE_TEMPLATES: readonly FinancialRoutineTemplateSpec[] = [
  {
    id: "daily_brief",
    templateKey: "daily_spend_brief",
    name: "每日消费简报",
    scheduleLabel: "每天 21:00",
    summary: "汇总当日净支出、预算剩余与待审草稿笔数。",
    trigger: "cron",
    cronExpr: "0 21 * * *",
    executor: "builtin",
  },
  {
    id: "weekly_subscriptions",
    templateKey: "weekly_subscription_alert",
    name: "每周订阅续费预警",
    scheduleLabel: "每周一 09:00",
    summary: "盘点未来 14 天即将扣费的订阅项目与合计金额。",
    trigger: "cron",
    cronExpr: "0 9 * * 1",
    executor: "builtin",
  },
  {
    id: "anomaly_patrol",
    templateKey: "anomaly_patrol",
    name: "异常消费巡检",
    scheduleLabel: "每天 20:00",
    summary: "扫描重复扣费、大额离群支出与未知商户草稿。",
    trigger: "cron",
    cronExpr: "0 20 * * *",
    executor: "builtin",
  },
  {
    id: "auto_classify_draft",
    templateKey: "import_auto_draft_categorize",
    name: "导入账单自动归类草稿",
    scheduleLabel: "导入提交后触发",
    summary: "为新导入的未分类草稿建议分类并保留人工复核。",
    trigger: "event",
    eventType: "on_import_committed",
    executor: "builtin",
  },
] as const;

export type IngressSnippetKind = "ios_shortcut" | "feishu" | "webhook";

export function sanitizeDeskText(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
}

export function buildIngressSnippet(
  kind: IngressSnippetKind,
  hubBaseUrl?: string,
  tokenPlaceholder = "<填写签发的 yst_... 令牌>",
): string {
  const origin = (hubBaseUrl || "").trim().replace(/\/+$/, "") || "https://your-yunshu-hub:8787";
  const endpoint = `${origin}/v1/ingress/capture`;

  if (kind === "ios_shortcut") {
    return [
      "# iOS 快捷指令（获取 URL 内容 · POST JSON）",
      `URL: ${endpoint}`,
      "Method: POST",
      `Header Authorization: Bearer ${tokenPlaceholder}`,
      "Header Content-Type: application/json",
      "",
      JSON.stringify(
        {
          idempotency_key: "ios-<ShortcutUUID>",
          source: "ios_shortcut",
          text: "星巴克咖啡 38.50 元",
        },
        null,
        2,
      ),
    ].join("\n");
  }

  if (kind === "feishu") {
    return [
      "# 飞书机器人 / 群消息自动收件（仅写入待确认草稿）",
      `curl -sS -X POST "${endpoint}" \\`,
      `  -H "Authorization: Bearer ${tokenPlaceholder}" \\`,
      '  -H "Content-Type: application/json" \\',
      `  -d '${JSON.stringify({
        idempotency_key: "feishu-msg-<message_id>",
        source: "feishu",
        text: "盒马鲜生买菜 86.40",
        note: "来自飞书财务群",
      })}'`,
    ].join("\n");
  }

  return [
    "# 通用 Webhook 结构化收件（amount_minor 为整数分）",
    `curl -sS -X POST "${endpoint}" \\`,
    `  -H "Authorization: Bearer ${tokenPlaceholder}" \\`,
    '  -H "Content-Type: application/json" \\',
    `  -d '${JSON.stringify({
      idempotency_key: "wh-20261217-001",
      source: "webhook",
      amount_minor: 4250,
      currency: "CNY",
      direction: "expense",
      merchant_name: "Manner Coffee",
      note: "自动化收件",
    })}'`,
  ].join("\n");
}

function formatShortTime(iso?: string): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return iso.slice(0, 16).replace("T", " ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function runStatusBadge(status: AgentRoutineRun["status"]): { label: string; className: string } {
  switch (status) {
    case "succeeded":
      return { label: "已完成", className: "border-positive/35 bg-positive-bg text-positive" };
    case "failed":
      return { label: "失败", className: "border-negative/35 bg-negative-bg text-negative" };
    case "running":
      return { label: "执行中", className: "border-info/35 bg-info-bg text-info-text" };
    case "queued":
      return { label: "排队中", className: "border-warning/35 bg-warning-bg text-warning" };
    default:
      return { label: "已取消", className: "border-border bg-muted text-muted-foreground" };
  }
}

function nodeStatusLabel(status: AgentNode["status"]): string {
  if (status === "online") return "在线";
  if (status === "busy") return "执行中";
  return "离线";
}

function ingressScopeLabel(scope: IngressScope): string {
  switch (scope) {
    case "capture:pending":
      return "写入草稿";
    case "capture:confirm":
      return "结构化确认";
    case "widgets:read":
      return "组件只读";
  }
}

export interface AgentRoutinesSectionProps {
  hubBaseUrl?: string;
  readOnly?: boolean;
  defaultSubTab?: "routines" | "ingress";
  initialNodes?: readonly AgentNode[];
  initialRoutines?: readonly AgentRoutine[];
  initialRuns?: readonly AgentRoutineRun[];
  initialIngressTokens?: readonly IngressToken[];
  /** Suppress initial fetch on mount (for deterministic SSR unit tests). */
  disableAutoLoad?: boolean;
  onAnnounce?: (msg: string) => void;
  onTokensChanged?: () => void;
  className?: string;
}

const SUBTAB_OPTIONS: readonly SubNavOption<"routines" | "ingress">[] = [
  { value: "routines", label: "财务值守日程", icon: CalendarClock, testId: "routines-subtab-routines" },
  { value: "ingress", label: "多源收件入口", icon: Inbox, testId: "routines-subtab-ingress" },
] as const;

const SNIPPET_OPTIONS: readonly SubNavOption<IngressSnippetKind>[] = [
  { value: "ios_shortcut", label: "iOS 快捷指令", testId: "ingress-snippet-ios" },
  { value: "feishu", label: "飞书机器人", testId: "ingress-snippet-feishu" },
  { value: "webhook", label: "通用 Webhook", testId: "ingress-snippet-webhook" },
] as const;

const INGRESS_ZONES: readonly { id: NetworkZone; label: string }[] = [
  { id: "lan", label: "局域网" },
  { id: "tailscale", label: "Tailscale" },
  { id: "public", label: "公网" },
] as const;

/**
 * UI-SYSTEM-V3 安静台面：「财务值守日程与多源远程收件」。
 * 仅使用 Section / Panel / Notice / SubNav 与墨染行，无嵌套卡片、无呼吸发光、无文字墙。
 */
export function AgentRoutinesSection({
  hubBaseUrl,
  readOnly = false,
  defaultSubTab = "routines",
  initialNodes,
  initialRoutines,
  initialRuns,
  initialIngressTokens,
  disableAutoLoad = false,
  onAnnounce,
  onTokensChanged,
  className,
}: AgentRoutinesSectionProps) {
  const [subTab, setSubTab] = useState<"routines" | "ingress">(defaultSubTab);
  const [nodes, setNodes] = useState<AgentNode[]>(() => [...(initialNodes ?? [])]);
  const [routines, setRoutines] = useState<AgentRoutine[]>(() => [...(initialRoutines ?? [])]);
  const [runs, setRuns] = useState<AgentRoutineRun[]>(() => [...(initialRuns ?? [])]);
  const [ingressTokens, setIngressTokens] = useState<IngressToken[]>(() => [
    ...(initialIngressTokens ?? []),
  ]);
  const [loading, setLoading] = useState(!disableAutoLoad && initialRoutines === undefined);
  const [unavailableHint, setUnavailableHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Ingress token creation form
  const [tokenLabel, setTokenLabel] = useState("");
  const [tokenTtlDays, setTokenTtlDays] = useState<number>(180);
  const [tokenForceMasked, setTokenForceMasked] = useState(true);
  const [tokenZones, setTokenZones] = useState<NetworkZone[]>(["lan", "tailscale"]);
  const [issuedToken, setIssuedToken] = useState<CreateIngressTokenResponse | null>(null);
  const [snippetKind, setSnippetKind] = useState<IngressSnippetKind>("ios_shortcut");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const clientOpts = useCallback(
    (): RemoteClientOptions => ({
      baseUrl: hubBaseUrl ?? getRpcBaseUrl(),
      accessToken: getRpcAccessToken(),
    }),
    [hubBaseUrl],
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    setUnavailableHint(null);
    const opts = clientOpts();
    try {
      const [nodesRes, routinesRes, runsRes, tokensRes] = await Promise.allSettled([
        listAgentNodes(opts),
        listRoutines(opts),
        listRoutineRuns(opts, { limit: 20 }),
        listIngressTokens(opts),
      ]);
      const allRejected =
        nodesRes.status === "rejected" &&
        routinesRes.status === "rejected" &&
        tokensRes.status === "rejected";
      if (allRejected) {
        setUnavailableHint("当前未连接远程宿主中枢，开启宿主机或配对远程 Hub 后即可调度值守日程与收件入口。");
        return;
      }
      if (nodesRes.status === "fulfilled") setNodes(nodesRes.value.nodes ?? []);
      if (routinesRes.status === "fulfilled") setRoutines(routinesRes.value.routines ?? []);
      if (runsRes.status === "fulfilled") setRuns(runsRes.value.runs ?? []);
      if (tokensRes.status === "fulfilled") setIngressTokens(tokensRes.value.tokens ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [clientOpts]);

  useEffect(() => {
    if (disableAutoLoad) return;
    void loadAll();
  }, [disableAutoLoad, loadAll]);

  useEffect(() => {
    if (disableAutoLoad || typeof window === "undefined") return;
    const onLiveUpdate = () => {
      void loadAll();
    };
    window.addEventListener(EVENT_AGENT_HEARTBEAT, onLiveUpdate);
    window.addEventListener(EVENT_ROUTINE_RUN_UPDATED, onLiveUpdate);
    return () => {
      window.removeEventListener(EVENT_AGENT_HEARTBEAT, onLiveUpdate);
      window.removeEventListener(EVENT_ROUTINE_RUN_UPDATED, onLiveUpdate);
    };
  }, [disableAutoLoad, loadAll]);

  const onlineNodesCount = useMemo(
    () => nodes.filter((n) => n.status === "online" || n.status === "busy").length,
    [nodes],
  );

  const handleEnableTemplate = async (tpl: FinancialRoutineTemplateSpec) => {
    if (readOnly || busyId) return;
    setBusyId(`tpl:${tpl.id}`);
    setError(null);
    try {
      const created = await createRoutine(clientOpts(), {
        name: tpl.name,
        template: tpl.templateKey,
        trigger: tpl.trigger,
        cron_expr: tpl.cronExpr,
        event_type: tpl.eventType,
        executor: tpl.executor,
        enabled: true,
      });
      setRoutines((prev) => [created, ...prev]);
      onAnnounce?.(`已启用值守模板「${tpl.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (routine: AgentRoutine) => {
    if (readOnly || busyId) return;
    setBusyId(`run:${routine.routine_id}`);
    setError(null);
    try {
      const run = await triggerRoutineRun(clientOpts(), routine.routine_id);
      setRuns((prev) => [run, ...prev.slice(0, 19)]);
      onAnnounce?.(`已触发执行「${routine.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleRoutine = async (routine: AgentRoutine) => {
    if (readOnly || busyId) return;
    setBusyId(`toggle:${routine.routine_id}`);
    setError(null);
    try {
      const updated = routine.enabled
        ? await pauseRoutine(clientOpts(), routine.routine_id)
        : await resumeRoutine(clientOpts(), routine.routine_id);
      setRoutines((prev) =>
        prev.map((item) => (item.routine_id === updated.routine_id ? updated : item)),
      );
      onAnnounce?.(updated.enabled ? `已恢复「${routine.name}」` : `已暂停「${routine.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRoutine = async (routine: AgentRoutine) => {
    if (readOnly || busyId) return;
    setBusyId(`del:${routine.routine_id}`);
    setError(null);
    try {
      await deleteRoutine(clientOpts(), routine.routine_id);
      setRoutines((prev) => prev.filter((item) => item.routine_id !== routine.routine_id));
      onAnnounce?.(`已删除值守日程「${routine.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const toggleTokenZone = (zone: NetworkZone) => {
    setTokenZones((prev) => {
      const exists = prev.includes(zone);
      const next = exists ? prev.filter((z) => z !== zone) : [...prev, zone];
      return next.length > 0 ? next : prev;
    });
  };

  const handleIssueIngressToken = async () => {
    if (readOnly || busyId) return;
    const clean = tokenLabel.trim();
    if (!clean) {
      setError("请填写收件令牌名称，例如「iPhone 快捷指令」或「飞书财务群」。");
      return;
    }
    setBusyId("issue-ingress");
    setError(null);
    try {
      const created = await createIngressToken(clientOpts(), {
        label: clean,
        scopes: ["capture:pending"],
        force_masked: tokenForceMasked,
        ttl_days: tokenTtlDays,
        allowed_zones: tokenZones,
        source_hint: snippetKind,
      });
      setIssuedToken(created);
      setIngressTokens((prev) => [created, ...prev]);
      setTokenLabel("");
      onTokensChanged?.();
      onAnnounce?.(`已签发收件令牌「${created.label}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeIngressToken = async (token: IngressToken) => {
    if (readOnly || busyId) return;
    setBusyId(`revoke:${token.token_id}`);
    setError(null);
    try {
      await revokeIngressToken(clientOpts(), token.token_id);
      setIngressTokens((prev) =>
        prev.map((item) =>
          item.token_id === token.token_id ? { ...item, status: "revoked" } : item,
        ),
      );
      onTokensChanged?.();
      onAnnounce?.(`已吊销收件令牌「${token.label}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleCopy = async (key: string, text: string, label: string) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        onAnnounce?.(`已复制${label}`);
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      }
    } catch {
      // ignore clipboard errors
    }
  };

  const activeSnippet = useMemo(
    () => buildIngressSnippet(snippetKind, hubBaseUrl || getRpcBaseUrl(), issuedToken?.token),
    [snippetKind, hubBaseUrl, issuedToken?.token],
  );

  return (
    <div className={cn("flex min-w-0 flex-col gap-4", className)} data-testid="agent-routines-section">
      {/* 1. 远端 Agent 在线节点状态条（静谧台面 Panel，静态实心/空心点） */}
      <Panel padding="compact" data-testid="agent-nodes-strip" className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">远端 Agent 节点</h2>
            <span className="num text-2xs text-muted-foreground">
              {onlineNodesCount} / {nodes.length} 在线
            </span>
          </div>
          <div className="flex items-center gap-2">
            <SubNav
              ariaLabel="值守与收件切换"
              size="sm"
              testId="agent-routines-subnav"
              value={subTab}
              onChange={setSubTab}
              options={SUBTAB_OPTIONS}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={loading}
              aria-busy={loading || undefined}
              onClick={() => void loadAll()}
            >
              <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              刷新
            </Button>
          </div>
        </div>

        {loading && nodes.length === 0 ? (
          <Skeleton className="h-10 w-full rounded-md" />
        ) : nodes.length === 0 ? (
          <p className="text-xs text-muted-foreground" data-testid="agent-nodes-empty">
            暂无已上报心跳的远端 Agent 节点；可通过 <code>yunshu agent worker --hub ...</code> 接入远端算力节点。
          </p>
        ) : (
          <ul className="divide-y divide-border-hairline" data-testid="agent-nodes-list">
            {nodes.map((node) => (
              <li
                key={node.node_id}
                className="ys-desk-row flex flex-wrap items-center justify-between gap-2 rounded-sm px-2 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="ys-node-dot"
                    data-status={node.status}
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium text-foreground">
                    <bdi>{sanitizeDeskText(node.hostname || node.agent_name)}</bdi>
                  </span>
                  {node.version && (
                    <Badge variant="outline" className="font-mono text-2xs">
                      v{sanitizeDeskText(node.version)}
                    </Badge>
                  )}
                  <Badge variant="secondary" className="text-2xs">
                    {formatNetworkZoneLabel(node.network_zone || "public")}
                  </Badge>
                </div>
                <div className="num flex shrink-0 items-center gap-3 text-2xs text-muted-foreground">
                  <span>{nodeStatusLabel(node.status)}</span>
                  <span>心跳 {formatShortTime(node.last_heartbeat_at)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {unavailableHint && (
        <Notice
          tone="info"
          title={unavailableHint}
          testId="agent-routines-unavailable"
          dismissible
          dismissKey="agent-routines-unavailable"
        />
      )}
      {error && <Notice tone="negative" role="alert" title={error} testId="agent-routines-error" />}

      {/* 2A. 财务值守日程 */}
      {subTab === "routines" && (
        <Section
          title="财务值守日程"
          icon={CalendarClock}
          description="启用定时巡检或派发给远端 Agent，所有结果均记录 run_id 与审计日志。"
          size="sm"
        >
          <div className="flex flex-col gap-5">
            {/* 4 套财务值守模板（发丝线列表，零嵌套卡片） */}
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted-foreground">定时值守模板</span>
              <div
                className="grid grid-cols-1 divide-y divide-border-hairline rounded-md border border-border-hairline sm:grid-cols-2 sm:divide-x sm:divide-y-0"
                data-testid="routine-templates-grid"
              >
                {FINANCIAL_ROUTINE_TEMPLATES.map((tpl) => {
                  const alreadyEnabled = routines.some(
                    (r) => r.template === tpl.templateKey || r.template === tpl.id,
                  );
                  const isBusy = busyId === `tpl:${tpl.id}`;
                  return (
                    <div
                      key={tpl.id}
                      data-testid={`routine-template-${tpl.id}`}
                      className="ys-desk-row flex items-start justify-between gap-3 border-b border-border-hairline p-3 last:border-b-0 sm:[&:nth-last-child(-n+2)]:border-b-0"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-foreground">{tpl.name}</span>
                          <Badge variant="outline" className="text-2xs">
                            {tpl.scheduleLabel}
                          </Badge>
                        </div>
                        <p className="mt-1 text-2xs text-muted-foreground">{tpl.summary}</p>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant={alreadyEnabled ? "outline" : "default"}
                        disabled={readOnly || isBusy}
                        aria-busy={isBusy || undefined}
                        data-testid={`routine-enable-${tpl.id}`}
                        onClick={() => void handleEnableTemplate(tpl)}
                      >
                        <Plus className="size-3" strokeWidth={1.75} aria-hidden="true" />
                        {alreadyEnabled ? "再建一条" : "启用"}
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 已配置值守列表 */}
            <div className="flex flex-col gap-2 border-t border-border-hairline pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">已启用的值守任务</span>
                <span className="num text-2xs text-muted-foreground">{routines.length} 条</span>
              </div>

              {routines.length === 0 ? (
                <p className="py-2 text-xs text-muted-foreground" data-testid="routines-empty">
                  尚未配置值守日程，可从上方模板快速启用。
                </p>
              ) : (
                <ul className="divide-y divide-border-hairline" data-testid="routines-list">
                  {routines.map((rt) => {
                    const rowBusy =
                      busyId === `run:${rt.routine_id}` ||
                      busyId === `toggle:${rt.routine_id}` ||
                      busyId === `del:${rt.routine_id}`;
                    return (
                      <li
                        key={rt.routine_id}
                        data-testid={`routine-row-${rt.routine_id}`}
                        className="ys-desk-row flex flex-wrap items-center justify-between gap-2 rounded-sm px-2 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">
                              <bdi>{sanitizeDeskText(rt.name)}</bdi>
                            </span>
                            <Badge variant="outline" className="font-mono text-2xs">
                              {rt.cron_expr || rt.event_type || rt.trigger}
                            </Badge>
                            <Badge variant="secondary" className="text-2xs">
                              <Cpu className="mr-1 size-3" strokeWidth={1.75} aria-hidden="true" />
                              {rt.executor === "remote_agent" ? "远端 Agent" : "内置执行"}
                            </Badge>
                            {!rt.enabled && (
                              <Badge
                                variant="outline"
                                className="border-warning/35 bg-warning-bg text-2xs text-warning"
                              >
                                已暂停
                              </Badge>
                            )}
                          </div>
                          <p className="num mt-0.5 text-2xs text-muted-foreground">
                            上次运行 {formatShortTime(rt.last_run_at)} · 下次预计 {formatShortTime(rt.next_run_at)}
                          </p>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={readOnly || rowBusy}
                            aria-busy={busyId === `run:${rt.routine_id}` || undefined}
                            data-testid={`routine-run-btn-${rt.routine_id}`}
                            onClick={() => void handleRunNow(rt)}
                          >
                            <Zap className="size-3" strokeWidth={1.75} aria-hidden="true" />
                            立即运行
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={readOnly || rowBusy}
                            aria-busy={busyId === `toggle:${rt.routine_id}` || undefined}
                            data-testid={`routine-toggle-btn-${rt.routine_id}`}
                            onClick={() => void handleToggleRoutine(rt)}
                          >
                            {rt.enabled ? (
                              <>
                                <Pause className="size-3" strokeWidth={1.75} aria-hidden="true" />
                                暂停
                              </>
                            ) : (
                              <>
                                <Play className="size-3" strokeWidth={1.75} aria-hidden="true" />
                                恢复
                              </>
                            )}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            aria-label={`删除 ${sanitizeDeskText(rt.name)}`}
                            disabled={readOnly || rowBusy}
                            onClick={() => void handleDeleteRoutine(rt)}
                          >
                            <Trash2 className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* 近期运行历史（run_id + 状态 + 耗时 + 审计编号） */}
            <div className="flex flex-col gap-2 border-t border-border-hairline pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">近期运行记录</span>
                <span className="num text-2xs text-muted-foreground">最近 {runs.length} 次</span>
              </div>

              {runs.length === 0 ? (
                <p className="py-1 text-xs text-muted-foreground" data-testid="routine-runs-empty">
                  暂无值守运行历史。
                </p>
              ) : (
                <ul className="divide-y divide-border-hairline" data-testid="routine-runs-list">
                  {runs.slice(0, 10).map((run) => {
                    const badge = runStatusBadge(run.status);
                    return (
                      <li
                        key={run.run_id}
                        className="ys-desk-row flex flex-wrap items-center justify-between gap-2 rounded-sm px-2 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" className={cn("text-2xs", badge.className)}>
                              {badge.label}
                            </Badge>
                            <span className="font-medium text-foreground">
                              <bdi>{sanitizeDeskText(run.routine_name || run.routine_id)}</bdi>
                            </span>
                            <code className="font-mono text-2xs text-muted-foreground">{run.run_id}</code>
                          </div>
                          {run.summary && (
                            <p className="mt-0.5 truncate text-2xs text-muted-foreground">
                              <bdi>{sanitizeDeskText(run.summary)}</bdi>
                            </p>
                          )}
                        </div>
                        <div className="num flex shrink-0 items-center gap-2 text-2xs text-muted-foreground">
                          {typeof run.duration_ms === "number" && <span>{run.duration_ms} ms</span>}
                          {run.audit_id && <code className="font-mono">{run.audit_id}</code>}
                          <span>{formatShortTime(run.started_at)}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </Section>
      )}

      {/* 2B. 统一多源收件入口（yst_ 令牌 + iOS 快捷指令 / 飞书机器人 / Webhook 模板） */}
      {subTab === "ingress" && (
        <Section
          title="统一多源收件入口"
          icon={Webhook}
          description="签发 yst_ 专用收件令牌，承接 iOS 快捷指令、飞书机器人与 Webhook，写入一律先入待审草稿。"
          size="sm"
        >
          <div className="flex flex-col gap-5">
            {/* 签发表单 */}
            <div className="flex flex-col gap-3" data-testid="ingress-token-form">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
                <Input
                  aria-label="收件令牌名称"
                  data-testid="ingress-token-label-input"
                  value={tokenLabel}
                  disabled={readOnly || busyId === "issue-ingress"}
                  onChange={(e) => setTokenLabel(e.target.value)}
                  placeholder="例如：iPhone 快捷指令 · 快速记账"
                  className="h-9 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={readOnly || busyId === "issue-ingress"}
                  aria-busy={busyId === "issue-ingress" || undefined}
                  data-testid="ingress-token-issue-btn"
                  onClick={() => void handleIssueIngressToken()}
                >
                  <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  签发 yst_ 令牌
                </Button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted-foreground">允许网段</span>
                  {INGRESS_ZONES.map((z) => {
                    const active = tokenZones.includes(z.id);
                    return (
                      <Button
                        key={z.id}
                        type="button"
                        size="xs"
                        variant={active ? "default" : "outline"}
                        onClick={() => toggleTokenZone(z.id)}
                      >
                        {z.label}
                      </Button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-2xs text-muted-foreground">
                    <span>强制脱敏响应</span>
                    <Switch checked={tokenForceMasked} onCheckedChange={setTokenForceMasked} />
                  </label>
                  <div className="flex items-center gap-1">
                    {([30, 180, 365] as const).map((days) => (
                      <Button
                        key={days}
                        type="button"
                        size="xs"
                        variant={tokenTtlDays === days ? "secondary" : "ghost"}
                        onClick={() => setTokenTtlDays(days)}
                      >
                        {days} 天
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {issuedToken && (
              <Notice
                tone="positive"
                title={`已签发「${issuedToken.label}」，请立即保存明文令牌（仅展示一次）`}
                testId="ingress-token-reveal"
                action={
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => void handleCopy("issued-yst", issuedToken.token, "收件令牌")}
                  >
                    {copiedKey === "issued-yst" ? (
                      <>
                        <Check className="size-3 text-positive" aria-hidden="true" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="size-3" aria-hidden="true" />
                        复制 yst_
                      </>
                    )}
                  </Button>
                }
                detail={
                  <code className="block break-all font-mono text-2xs text-foreground">
                    {issuedToken.token}
                  </code>
                }
              />
            )}

            {/* 已签发 yst_ 令牌列表 */}
            <div className="flex flex-col gap-2 border-t border-border-hairline pt-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">已签发收件令牌</span>
                <span className="num text-2xs text-muted-foreground">{ingressTokens.length} 个</span>
              </div>
              {ingressTokens.length === 0 ? (
                <p className="py-1 text-xs text-muted-foreground" data-testid="ingress-tokens-empty">
                  暂无收件令牌。
                </p>
              ) : (
                <ul className="divide-y divide-border-hairline" data-testid="ingress-tokens-list">
                  {ingressTokens.map((tok) => {
                    const revoked = tok.status === "revoked";
                    return (
                      <li
                        key={tok.token_id}
                        className="ys-desk-row flex flex-wrap items-center justify-between gap-2 rounded-sm px-2 py-2 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">
                              <bdi>{sanitizeDeskText(tok.label)}</bdi>
                            </span>
                            <Badge variant="outline" className="text-2xs">
                              {formatList(tok.scopes.map(ingressScopeLabel), { max: 3 })}
                            </Badge>
                            {revoked && (
                              <Badge
                                variant="outline"
                                className="border-negative/35 bg-negative-bg text-2xs text-negative"
                              >
                                已吊销
                              </Badge>
                            )}
                          </div>
                          <p className="num mt-0.5 text-2xs text-muted-foreground">
                            最近使用 {formatShortTime(tok.last_used_at)} · 创建 {formatShortTime(tok.created_at)}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive"
                          disabled={readOnly || revoked || busyId === `revoke:${tok.token_id}`}
                          aria-busy={busyId === `revoke:${tok.token_id}` || undefined}
                          data-testid={`ingress-revoke-${tok.token_id}`}
                          onClick={() => void handleRevokeIngressToken(tok)}
                        >
                          <Ban className="size-3" strokeWidth={1.75} aria-hidden="true" />
                          {revoked ? "已吊销" : "吊销"}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* 可复制的多源接入片段（iOS 快捷指令 / 飞书机器人 / Webhook） */}
            <div className="flex flex-col gap-2.5 border-t border-border-hairline pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SubNav
                  ariaLabel="收件接入方式示例"
                  size="sm"
                  testId="ingress-snippet-tabs"
                  value={snippetKind}
                  onChange={setSnippetKind}
                  options={SNIPPET_OPTIONS}
                />
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="ingress-snippet-copy-btn"
                  onClick={() => void handleCopy(`snip-${snippetKind}`, activeSnippet, "收件接入代码")}
                >
                  {copiedKey === `snip-${snippetKind}` ? (
                    <>
                      <Check className="size-3 text-positive" aria-hidden="true" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" aria-hidden="true" />
                      复制代码
                    </>
                  )}
                </Button>
              </div>
              <pre
                data-testid="ingress-snippet-code"
                className="max-w-full overflow-x-auto rounded-md border border-border-hairline bg-muted/30 p-3 font-mono text-2xs leading-5 text-foreground"
              >
                <code>{activeSnippet}</code>
              </pre>
            </div>
          </div>
        </Section>
      )}
    </div>
  );
}
