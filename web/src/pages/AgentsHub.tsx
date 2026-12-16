import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Bot,
  Clock,
  Database,
  Inbox,
  KeyRound,
  Plug,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
import {
  AgentAuth,
  Audit,
  type AgentActivityItem,
  type AgentDailyUsage,
  type AgentKeySummary,
  type AgentKeyUsage,
  type AgentUsageStats,
  type AuditEntry,
  type PendingConfirmationItem,
  type VaultStatus,
} from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { NativeBarChart, type BarDatum } from "@/components/yunshu/charts/NativeSvgCharts";
import { AgentInboxDrawer } from "@/components/yunshu/agent/AgentInboxDrawer";
import {
  AgentWorkflowTemplatesCard,
  buildAgentWorkflowTemplates,
} from "@/components/yunshu/agent/AgentWorkflowTemplatesCard";
import { formatUserError } from "@/components/yunshu/EmptyState";
import {
  AgentAccessSection,
  channelBadgeLabel,
  formatAuditActionLabel,
} from "@/components/yunshu/settings/AgentAccessSection";
import { SpatialCard, SpatialSegmentedControl } from "@/components/yunshu/spatial";
import { useWorkspace } from "@/lib/go";
import { useTopbarSubnav, type TopbarSubnavItem } from "@/lib/topbar-slot";
import { cn } from "@/lib/utils";

const EMPTY_SUBNAV: readonly TopbarSubnavItem[] = [];

function useIsDesktopLg(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return isDesktop;
}

export type AgentsHubTab = "overview" | "keys" | "connect";

export const OPEN_CREATE_AGENT_KEY_EVENT = "yunshu:open-create-agent-key";

export type { AgentActivityItem, AgentDailyUsage, AgentKeyUsage, AgentUsageStats };

export interface AgentUsageLoadResult {
  stats: AgentUsageStats;
  source: "native" | "fallback";
  readOnly: boolean;
  vaultInitialized: boolean;
}

type AgentAuthDeps = Pick<typeof AgentAuth, "getUsageStats" | "status" | "listPendingConfirmations"> & {
  listKeys?: () => Promise<AgentKeySummary[]>;
};

type OptionalAuditExt = typeof Audit & {
  list?: (query?: { entrypoint?: string; action_prefix?: string; limit?: number }) => Promise<{
    items?: AuditEntry[];
    total?: number;
  }>;
};

export interface FetchAgentUsageDeps {
  agentAuth?: Partial<AgentAuthDeps>;
  audit?: OptionalAuditExt;
  now?: Date;
}

function parseAgentsTabFromHash(): AgentsHubTab {
  if (typeof window === "undefined") return "overview";
  const hash = window.location.hash || "";
  if (hash.includes("tab=keys")) return "keys";
  if (hash.includes("tab=connect")) return "connect";
  return "overview";
}

function formatShanghaiYmd(date: Date): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback below
  }
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function extractYmd(iso?: string): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (!Number.isNaN(dt.getTime())) {
    return formatShanghaiYmd(dt);
  }
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1]! : "";
}

function formatShortTimestamp(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isLedgerWriteAction(action: string): boolean {
  const lower = action.toLowerCase();
  return (
    lower.includes("ledger.create") ||
    lower.includes("ledger.draft") ||
    lower.includes("ledger.add") ||
    lower.includes("entry.create") ||
    lower.includes("entry.draft") ||
    lower.includes("entries.add") ||
    lower.includes("quick_capture")
  );
}

function normalizeUsageStats(raw: Partial<AgentUsageStats>, days: number, now: Date): AgentUsageStats {
  const safeDays = Math.max(1, Math.min(90, Math.round(days || 14)));
  const byDate = new Map<string, AgentDailyUsage>();
  for (const row of raw.daily_series ?? []) {
    if (row && typeof row.date === "string" && row.date.trim()) {
      byDate.set(row.date.trim(), {
        date: row.date.trim(),
        calls: Number.isFinite(row.calls) ? Math.max(0, Math.round(row.calls)) : 0,
        entries_written: Number.isFinite(row.entries_written)
          ? Math.max(0, Math.round(row.entries_written))
          : 0,
      });
    }
  }

  const series: AgentDailyUsage[] = [];
  if (byDate.size >= safeDays) {
    const sortedDates = Array.from(byDate.keys()).sort();
    for (const ymd of sortedDates.slice(-safeDays)) {
      series.push(byDate.get(ymd)!);
    }
  } else {
    for (let offset = safeDays - 1; offset >= 0; offset -= 1) {
      const dayDate = new Date(now.getTime() - offset * 24 * 60 * 60 * 1000);
      const ymd = formatShanghaiYmd(dayDate);
      series.push(byDate.get(ymd) ?? { date: ymd, calls: 0, entries_written: 0 });
    }
  }

  return {
    active_keys: Number.isFinite(raw.active_keys) ? Math.max(0, Math.round(raw.active_keys!)) : 0,
    paused_keys: Number.isFinite(raw.paused_keys) ? Math.max(0, Math.round(raw.paused_keys!)) : 0,
    revoked_keys: Number.isFinite(raw.revoked_keys) ? Math.max(0, Math.round(raw.revoked_keys!)) : 0,
    kill_switch: Boolean(raw.kill_switch),
    require_mcp_key: Boolean(raw.require_mcp_key),
    require_cli_key: Boolean(raw.require_cli_key),
    total_calls_7d: Number.isFinite(raw.total_calls_7d)
      ? Math.max(0, Math.round(raw.total_calls_7d!))
      : 0,
    entries_written_7d: Number.isFinite(raw.entries_written_7d)
      ? Math.max(0, Math.round(raw.entries_written_7d!))
      : 0,
    pending_review_count: Number.isFinite(raw.pending_review_count)
      ? Math.max(0, Math.round(raw.pending_review_count!))
      : 0,
    daily_series: series,
    by_key: Array.isArray(raw.by_key) ? raw.by_key : [],
    recent_activity: Array.isArray(raw.recent_activity) ? raw.recent_activity : [],
  };
}

/**
 * 纯函数聚合兜底：当后端尚未合并 `AgentAuth.GetUsageStats` 时，
 * 基于 `AgentAuth.status()` / `listKeys` + `Audit.listEvents()` + 待审队列合成完整的 14 日运行指标。
 */
export function buildFallbackUsageStats(params: {
  vault?: VaultStatus | null;
  keys?: readonly AgentKeySummary[];
  auditEvents?: readonly AuditEntry[];
  pendingItems?: readonly PendingConfirmationItem[];
  days?: number;
  now?: Date;
}): AgentUsageStats {
  const now = params.now ?? new Date();
  const safeDays = Math.max(1, Math.min(90, Math.round(params.days ?? 14)));
  const keys = params.keys ?? params.vault?.keys ?? [];
  const auditEvents = params.auditEvents ?? [];
  const pendingItems = params.pendingItems ?? [];

  let activeKeys = 0;
  let pausedKeys = 0;
  let revokedKeys = 0;
  for (const key of keys) {
    const st = (key.status || "").trim().toLowerCase();
    if (st === "revoked") revokedKeys += 1;
    else if (st === "paused" || st === "expired" || !key.enabled) pausedKeys += 1;
    else activeKeys += 1;
  }

  const dailyMap = new Map<string, AgentDailyUsage>();
  const validDates: string[] = [];
  for (let offset = safeDays - 1; offset >= 0; offset -= 1) {
    const ymd = formatShanghaiYmd(new Date(now.getTime() - offset * 24 * 60 * 60 * 1000));
    validDates.push(ymd);
    dailyMap.set(ymd, { date: ymd, calls: 0, entries_written: 0 });
  }
  const last7Set = new Set(validDates.slice(-7));

  const seenAudit = new Map<string, AuditEntry>();
  for (const ev of auditEvents) {
    if (!ev || !ev.audit_id) continue;
    const ep = (ev.entrypoint || "").toLowerCase();
    const act = (ev.action || "").toLowerCase();
    if (ep === "mcp" || ep === "cli" || ep === "agent" || act.startsWith("agent_auth.")) {
      seenAudit.set(ev.audit_id, ev);
    }
  }
  const sortedEvents = Array.from(seenAudit.values()).sort((a, b) =>
    a.occurred_at < b.occurred_at ? 1 : a.occurred_at > b.occurred_at ? -1 : 0,
  );

  let totalCalls7d = 0;
  let entriesWritten7d = 0;
  const writesByActor = new Map<string, number>();

  for (const ev of sortedEvents) {
    const ymd = extractYmd(ev.occurred_at);
    const isWrite = isLedgerWriteAction(ev.action);
    const bucket = dailyMap.get(ymd);
    if (bucket) {
      bucket.calls += 1;
      if (isWrite) bucket.entries_written += 1;
    }
    if (last7Set.has(ymd)) {
      totalCalls7d += 1;
      if (isWrite) entriesWritten7d += 1;
    }
    if (isWrite && ev.actor_id) {
      writesByActor.set(ev.actor_id, (writesByActor.get(ev.actor_id) ?? 0) + 1);
    }
  }

  const byKey: AgentKeyUsage[] = keys.map((k) => ({
    key_id: k.key_id,
    name: k.name,
    channel: k.channel,
    status: k.status,
    calls: k.use_count ?? 0,
    entries_written: writesByActor.get(k.key_id) ?? 0,
    last_used_at: k.last_used_at,
  }));

  const recentActivity: AgentActivityItem[] = sortedEvents.slice(0, 15).map((ev) => {
    const firstRef = ev.resource_refs[0] ?? "";
    const [entityType = ev.entrypoint || "agent", entityId = firstRef || ev.audit_id] =
      firstRef.includes(":") ? firstRef.split(":", 2) : [ev.entrypoint || "agent", firstRef];
    return {
      action: ev.action,
      entity_type: entityType,
      entity_id: entityId,
      created_at: ev.occurred_at,
      summary: `${formatAuditActionLabel(ev.action)}${firstRef ? ` · ${firstRef}` : ""}`,
    };
  });

  const pendingReviewCount = pendingItems.filter((item) => item.state === "pending").length;

  return {
    active_keys: activeKeys,
    paused_keys: pausedKeys,
    revoked_keys: revokedKeys,
    kill_switch: Boolean(params.vault?.policy?.kill_switch),
    require_mcp_key: Boolean(params.vault?.policy?.require_mcp_key),
    require_cli_key: Boolean(params.vault?.policy?.require_cli_key),
    total_calls_7d: totalCalls7d,
    entries_written_7d: entriesWritten7d,
    pending_review_count: pendingReviewCount,
    daily_series: validDates.map((d) => dailyMap.get(d)!),
    by_key: byKey,
    recent_activity: recentActivity,
  };
}

/**
 * 直接调用 v2.2 真实绑定 `AgentAuth.getUsageStats(14)`；
 * 若遇到异常或单测降级注入，则安全回退至 `AgentAuth.status()` + `Audit.listEvents()`，避免白屏。
 */
export async function fetchAgentUsageStats(
  days = 14,
  deps: FetchAgentUsageDeps = {},
): Promise<AgentUsageLoadResult> {
  const agentAuth: Partial<AgentAuthDeps> = deps.agentAuth ?? AgentAuth;
  const audit: OptionalAuditExt = deps.audit ?? (Audit as OptionalAuditExt);
  const now = deps.now ?? new Date();

  let vaultErr: unknown = null;
  const vaultPromise = agentAuth.status
    ? agentAuth.status().catch((err) => {
        vaultErr = err;
        return null;
      })
    : Promise.resolve(null);

  let nativeErr: unknown = null;
  // 1) 直接调用生成的 v2.2 绑定 AgentAuth.getUsageStats(days)
  if (typeof agentAuth.getUsageStats === "function") {
    try {
      const nativeStats = await agentAuth.getUsageStats(days);
      if (nativeStats && typeof nativeStats === "object") {
        const vault = await vaultPromise;
        return {
          stats: normalizeUsageStats(nativeStats, days, now),
          source: "native",
          readOnly: Boolean(vault?.read_only),
          vaultInitialized: Boolean(vault?.vault_initialized),
        };
      }
    } catch (err) {
      nativeErr = err;
      // 回退前保留原始错误；若回退链路亦全部失败则向外抛错，避免误报「正常放行」
    }
  }

  // 2) 平滑回退：聚合 AgentAuth.listKeys / status + Audit.listEvents / list + 待审队列
  let auditFailed = 0;
  const listAudit = async (q: { entrypoint?: string; action_prefix?: string; limit?: number }) => {
    if (typeof audit.listEvents === "function") {
      return audit.listEvents(q).catch(() => {
        auditFailed += 1;
        return { items: [] as AuditEntry[], total: 0 };
      });
    }
    if (typeof audit.list === "function") {
      return audit.list(q).catch(() => {
        auditFailed += 1;
        return { items: [] as AuditEntry[], total: 0 };
      });
    }
    return { items: [] as AuditEntry[], total: 0 };
  };

  let listKeysErr: unknown = null;
  const [vault, extraKeys, pendingItems, mcpAudit, cliAudit, authAudit] = await Promise.all([
    vaultPromise,
    typeof agentAuth.listKeys === "function"
      ? agentAuth.listKeys().catch((err) => {
          listKeysErr = err;
          return null;
        })
      : Promise.resolve(null),
    typeof agentAuth.listPendingConfirmations === "function"
      ? agentAuth.listPendingConfirmations().catch(() => [] as PendingConfirmationItem[])
      : Promise.resolve([] as PendingConfirmationItem[]),
    listAudit({ entrypoint: "mcp", limit: 100 }),
    listAudit({ entrypoint: "cli", limit: 100 }),
    listAudit({ action_prefix: "agent_auth.", limit: 50 }),
  ]);

  if (nativeErr && !vault && extraKeys === null && (vaultErr || listKeysErr || auditFailed >= 3)) {
    throw nativeErr instanceof Error ? nativeErr : new Error(String(nativeErr));
  }

  const combinedAudit: AuditEntry[] = [
    ...(mcpAudit.items ?? []),
    ...(cliAudit.items ?? []),
    ...(authAudit.items ?? []),
  ];

  const stats = buildFallbackUsageStats({
    vault,
    keys: extraKeys ?? vault?.keys ?? [],
    auditEvents: combinedAudit,
    pendingItems,
    days,
    now,
  });

  return {
    stats,
    source: "fallback",
    readOnly: Boolean(vault?.read_only),
    vaultInitialized: Boolean(vault?.vault_initialized),
  };
}

const DEFAULT_CONNECT_TEMPLATES = buildAgentWorkflowTemplates();

export const CONNECT_SNIPPETS = {
  mcpConfig: DEFAULT_CONNECT_TEMPLATES[0]!.snippet,
  codexConfig: DEFAULT_CONNECT_TEMPLATES[1]!.snippet,
  feishuDeepSeekWorkflow: DEFAULT_CONNECT_TEMPLATES[2]!.snippet,
  cliAndSqlite: DEFAULT_CONNECT_TEMPLATES[3]!.snippet,
} as const;

const ENTITY_TYPE_LABELS: Record<string, string> = {
  entry: "账目",
  entries: "账目",
  ledger: "账本",
  subscription: "订阅",
  account: "账户",
  category: "分类",
  goal: "目标",
  asset: "资产",
  liability: "负债",
  investment: "投资",
  agent: "Agent",
  agent_auth: "密钥策略",
  key: "密钥",
  mcp: "MCP",
  cli: "CLI",
  sync: "同步",
};

function formatEntityTypeLabel(raw?: string): string {
  const key = (raw || "").trim().toLowerCase();
  if (!key) return "Agent";
  return ENTITY_TYPE_LABELS[key] ?? raw!;
}

function keyStatusBadge(status: string): { label: string; className: string } {
  const st = status.trim().toLowerCase();
  if (st === "revoked") {
    return { label: "已吊销", className: "border-negative/35 bg-negative-bg text-negative" };
  }
  if (st === "expired") {
    return { label: "已过期", className: "border-warning/40 bg-warning-bg text-warning" };
  }
  if (st === "paused") {
    return { label: "已暂停", className: "border-warning/40 bg-warning-bg text-warning" };
  }
  return { label: "启用中", className: "border-positive/35 bg-positive/10 text-positive" };
}

export interface AgentsOverviewPanelProps {
  stats: AgentUsageStats;
  source: "native" | "fallback";
  loading?: boolean;
  onOpenInbox: () => void;
  onGoKeys: () => void;
  onTriggerCreateKey: () => void;
  onRefresh: () => void;
}

export function AgentsOverviewPanel({
  stats,
  source,
  loading = false,
  onOpenInbox,
  onGoKeys,
  onTriggerCreateKey,
  onRefresh,
}: AgentsOverviewPanelProps) {
  const [chartMetric, setChartMetric] = useState<"entries_written" | "calls">("entries_written");

  const barData = useMemo<BarDatum[]>(
    () =>
      stats.daily_series.map((d) => ({
        id: d.date,
        label: d.date.slice(5),
        value: chartMetric === "entries_written" ? d.entries_written : d.calls,
        subtitle: `${d.date} · 写入 ${d.entries_written} 笔 · 调用 ${d.calls} 次`,
        color: chartMetric === "entries_written" ? "var(--primary)" : "var(--chart-2)",
      })),
    [stats.daily_series, chartMetric],
  );

  const hasAnyChartActivity = useMemo(
    () => barData.some((item) => item.value > 0),
    [barData],
  );

  return (
    <div className="flex flex-col gap-4" data-testid="agents-overview-panel">
      {/* Kill Switch 告警条 */}
      {stats.kill_switch && (
        <div
          role="alert"
          data-testid="agents-overview-kill-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-negative/45 bg-negative-bg px-4 py-3 text-negative"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <ShieldOff className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-semibold">全局安全熔断（Kill Switch）已激活</p>
              <p className="mt-0.5 text-xs leading-5 text-foreground/85">
                所有外部 MCP 与 CLI Agent 请求已被实时拦截。请前往「密钥与权限」验证主密码后解除。
              </p>
            </div>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={onGoKeys}>
            前往密钥管理
          </Button>
        </div>
      )}

      {/* 4 个核心 KPI 卡（手机 2×2 网格，首屏直达趋势图） */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4" data-testid="agents-kpi-grid">
        <SpatialCard padding="compact" className="flex flex-col justify-between gap-2.5" data-testid="agents-kpi-keys">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">活跃连接密钥</span>
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <KeyRound className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="num text-3xl leading-none font-semibold tracking-tight text-foreground">
              {stats.active_keys}
            </span>
            <span className="text-xs text-muted-foreground">把启用中</span>
          </div>
          <p className="num text-[11px] text-muted-foreground">
            暂停 {stats.paused_keys} · 吊销 {stats.revoked_keys}
          </p>
        </SpatialCard>

        <SpatialCard padding="compact" className="flex flex-col justify-between gap-2.5" data-testid="agents-kpi-writes">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">近 7 日 Agent 写入</span>
            <span className="flex size-7 items-center justify-center rounded-lg bg-muted text-foreground">
              <Activity className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="num text-3xl leading-none font-semibold tracking-tight text-foreground">
              {stats.entries_written_7d}
            </span>
            <span className="text-xs text-muted-foreground">笔账目</span>
          </div>
          <p className="num text-[11px] text-muted-foreground">
            近 7 日累计调用 {stats.total_calls_7d} 次
          </p>
        </SpatialCard>

        <SpatialCard padding="compact" className="flex flex-col justify-between gap-2.5" data-testid="agents-kpi-pending">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">待人类审阅队列</span>
            <span
              className={cn(
                "flex size-7 items-center justify-center rounded-lg",
                stats.pending_review_count > 0
                  ? "bg-warning-bg text-warning"
                  : "bg-muted text-muted-foreground",
              )}
            >
              <Inbox className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-1.5">
              <span
                className={cn(
                  "num text-2xl leading-none font-semibold tracking-tight sm:text-3xl",
                  stats.pending_review_count > 0 ? "text-warning" : "text-foreground",
                )}
              >
                {stats.pending_review_count}
              </span>
              <span className="text-xs text-muted-foreground">条待核对</span>
            </div>
            <Button
              type="button"
              size="xs"
              variant={stats.pending_review_count > 0 ? "default" : "outline"}
              data-testid="agents-kpi-open-inbox-btn"
              onClick={onOpenInbox}
            >
              打开审阅
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground max-sm:hidden">
            Agent 提交的敏感变更需人工核对。
          </p>
        </SpatialCard>

        <SpatialCard padding="compact" className="flex flex-col justify-between gap-2.5" data-testid="agents-kpi-killswitch">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">全局安全熔断状态</span>
            <span
              className={cn(
                "flex size-7 items-center justify-center rounded-lg",
                stats.kill_switch
                  ? "bg-negative-bg text-negative"
                  : "bg-positive/10 text-positive",
              )}
            >
              {stats.kill_switch ? (
                <ShieldAlert className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <ShieldCheck className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "text-xl leading-tight font-semibold",
                stats.kill_switch ? "text-negative" : "text-positive",
              )}
            >
              {stats.kill_switch ? "已熔断阻断" : "正常放行"}
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            MCP 鉴权{stats.require_mcp_key ? "强制" : "默认"} · CLI 鉴权
            {stats.require_cli_key ? "强制" : "可选"}
          </p>
        </SpatialCard>
      </div>

      {/* 14 日 Agent 写入趋势柱状图 */}
      <SpatialCard className="flex flex-col gap-3" data-testid="agents-14d-chart-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">近 14 日 Agent 写入与调用趋势</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              每日 MCP / CLI 写入笔数与调用次数
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="趋势指标切换"
              className="ys-spatial-segment"
            >
              <button
                type="button"
                data-active={chartMetric === "entries_written" ? "true" : "false"}
                onClick={() => setChartMetric("entries_written")}
                className="ys-spatial-segment-btn cursor-pointer text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                写入笔数
              </button>
              <button
                type="button"
                data-active={chartMetric === "calls" ? "true" : "false"}
                onClick={() => setChartMetric("calls")}
                className="ys-spatial-segment-btn cursor-pointer text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                总调用次
              </button>
            </div>
            <Badge variant="outline" className="text-[11px]">
              {source === "native" ? "实时统计引擎" : "审计回放聚合"}
            </Badge>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={loading}
              onClick={onRefresh}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              刷新
            </Button>
          </div>
        </div>

        <NativeBarChart
          data={barData}
          orientation="vertical"
          height={210}
          integerTicks
          color={chartMetric === "entries_written" ? "var(--primary)" : "var(--chart-2)"}
          showPeakBadge={hasAnyChartActivity}
          formatValue={(v) => (chartMetric === "entries_written" ? `${Math.round(v)} 笔` : `${Math.round(v)} 次`)}
          ariaLabel="近 14 日 Agent 写入与调用趋势"
          emptyLabel="近 14 日暂无 Agent 写入记录"
        />
      </SpatialCard>

      {/* 下半部：按密钥活动表 + 最近写入审计轨迹 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <SpatialCard className="flex min-w-0 flex-col gap-3" data-testid="agents-by-key-table">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h3 className="text-sm font-semibold text-foreground">各连接密钥活跃度</h3>
            </div>
            <Button type="button" size="xs" variant="outline" onClick={onTriggerCreateKey}>
              <Plus className="size-3" aria-hidden="true" />
              签发新 Key
            </Button>
          </div>

          {stats.by_key.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center">
              <p className="text-sm font-medium text-foreground">尚未签发外部 Agent 密钥</p>
              <p className="mt-1 text-xs text-muted-foreground">
                前往「密钥与权限」初始化保险箱并签发最小权限 MCP / CLI Key。
              </p>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border-hairline sm:hidden">
                {stats.by_key.map((row) => {
                  const st = keyStatusBadge(row.status);
                  return (
                    <li key={row.key_id} className="flex flex-col gap-1.5 py-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {row.name}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Badge variant="outline" className="text-[11px]">
                            {channelBadgeLabel(row.channel)}
                          </Badge>
                          <Badge variant="outline" className={cn("text-[11px]", st.className)}>
                            {st.label}
                          </Badge>
                        </div>
                      </div>
                      <div className="num flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                        <span>
                          调用 {row.calls} · 写入 {row.entries_written}
                        </span>
                        <span>{formatShortTimestamp(row.last_used_at)}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className="hidden overflow-x-auto sm:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] text-muted-foreground">
                      <th className="min-w-[220px] py-2 pr-3 font-medium whitespace-nowrap">密钥名称</th>
                      <th className="px-1.5 py-2 font-medium whitespace-nowrap">渠道</th>
                      <th className="px-1.5 py-2 font-medium whitespace-nowrap">状态</th>
                      <th className="px-1.5 py-2 text-right font-medium whitespace-nowrap">调用</th>
                      <th className="px-1.5 py-2 text-right font-medium whitespace-nowrap">写入</th>
                      <th className="py-2 pl-2 text-right font-medium whitespace-nowrap">最近使用</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-hairline">
                    {stats.by_key.map((row) => {
                      const st = keyStatusBadge(row.status);
                      return (
                        <tr key={row.key_id} className="hover:bg-muted/35">
                          <td
                            title={row.name}
                            className="min-w-[220px] max-w-[340px] truncate py-2.5 pr-3 font-medium text-foreground"
                          >
                            {row.name}
                          </td>
                          <td className="px-1.5 py-2.5 whitespace-nowrap">
                            <Badge variant="outline" className="text-[11px]">
                              {channelBadgeLabel(row.channel)}
                            </Badge>
                          </td>
                          <td className="px-1.5 py-2.5 whitespace-nowrap">
                            <Badge variant="outline" className={cn("text-[11px]", st.className)}>
                              {st.label}
                            </Badge>
                          </td>
                          <td className="num px-1.5 py-2.5 text-right text-foreground whitespace-nowrap">{row.calls}</td>
                          <td className="num px-1.5 py-2.5 text-right font-medium text-foreground whitespace-nowrap">
                            {row.entries_written}
                          </td>
                          <td className="num py-2.5 pl-2 text-right text-[11px] text-muted-foreground whitespace-nowrap">
                            {formatShortTimestamp(row.last_used_at)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </SpatialCard>

        <SpatialCard className="flex min-w-0 flex-col gap-3" data-testid="agents-recent-activity">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h3 className="text-sm font-semibold text-foreground">近期 Agent 写入与操作审计</h3>
            </div>
            <span className="num text-[11px] text-muted-foreground">
              最近 {stats.recent_activity.length} 条
            </span>
          </div>

          {stats.recent_activity.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center">
              <p className="text-sm font-medium text-foreground">暂无 Agent 写入轨迹</p>
              <p className="mt-1 text-xs text-muted-foreground">
                通过 Claude Desktop、Cursor、Codex 或命令行接入后，每次读写都将落入防篡改审计链。
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-border-hairline">
              {stats.recent_activity.slice(0, 10).map((item, idx) => (
                <li
                  key={`${item.action}-${item.entity_id}-${item.created_at}-${idx}`}
                  className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-xs"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="text-[11px]">
                        {formatEntityTypeLabel(item.entity_type)}
                      </Badge>
                      <span className="font-medium text-foreground">
                        {formatAuditActionLabel(item.action)}
                      </span>
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {item.summary || item.entity_id || "—"}
                    </p>
                  </div>
                  <span className="num shrink-0 text-[11px] text-muted-foreground">
                    {formatShortTimestamp(item.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SpatialCard>
      </div>
    </div>
  );
}

const SECURITY_REFERENCE_ITEMS = [
  {
    id: "token",
    icon: KeyRound,
    title: "令牌与环境变量规范",
    detail: "统一通过 YUNSHU_AGENT_KEY 注入已签发密钥（ys_mcp_ / ys_cli_），明文仅签发时展示一次，切勿写入版本库。",
  },
  {
    id: "review",
    icon: Inbox,
    title: "草稿隔离与人类复核",
    detail: "外部 Agent 写入默认进入 pending 草稿，高风险变更须通过二次确认令牌并在待人类审阅队列中核对入账。",
  },
  {
    id: "sqlite",
    icon: Database,
    title: "整数分与只读 WAL 约束",
    detail: "金额严格采用整数最小货币单位 amount_minor；外部分析仅允许只读打开 yunshu.db，禁止直接改写账目或审计表。",
  },
] as const;

export function AgentsConnectPanel({
  onAnnounce,
  onOpenInbox,
  onGoKeys,
  pendingCount = 0,
}: {
  onAnnounce?: (msg: string) => void;
  onOpenInbox?: () => void;
  onGoKeys?: () => void;
  pendingCount?: number;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="agents-connect-panel">
      <AgentWorkflowTemplatesCard
        onCopy={(tpl) => onAnnounce?.(`已复制 ${tpl.tabLabel} 接入模板`)}
      />

      <SpatialCard
        padding="default"
        className="flex min-w-0 flex-col gap-3.5"
        data-testid="agents-connect-security-ref"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <span
              className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-positive/12 text-positive"
              aria-hidden="true"
            >
              <ShieldCheck className="size-4" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-foreground">安全边界与密钥速查</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                本地优先主权约定：统一经 yunshu-mcp 或 yunshu CLI 写入并落盘审计链
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onGoKeys && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="agents-connect-go-keys-btn"
                onClick={onGoKeys}
              >
                <KeyRound className="size-3" strokeWidth={1.75} aria-hidden="true" />
                管理密钥
              </Button>
            )}
            {onOpenInbox && (
              <Button
                type="button"
                size="xs"
                variant={pendingCount > 0 ? "default" : "outline"}
                data-testid="agents-connect-open-inbox-btn"
                onClick={onOpenInbox}
              >
                <Inbox className="size-3" strokeWidth={1.75} aria-hidden="true" />
                待人类审阅队列
                {pendingCount > 0 && (
                  <Badge variant="secondary" className="num text-[11px]">
                    {pendingCount}
                  </Badge>
                )}
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 divide-y divide-border-hairline rounded-xl border border-border-hairline bg-muted/20 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {SECURITY_REFERENCE_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.id} className="flex min-w-0 items-start gap-2.5 px-3.5 py-3">
                <Icon className="mt-0.5 size-4 shrink-0 text-primary" strokeWidth={1.8} aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">{item.title}</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{item.detail}</p>
                </div>
              </div>
            );
          })}
        </div>
      </SpatialCard>
    </div>
  );
}

/**
 * 独立「Agent 与连接」旗舰控制中心（#/agents）：
 * - 运行监控（overview）：4 KPI 卡 + 14 日写入柱图 + 密钥活跃表 + 近期审计 + 一键打开待审收件箱
 * - 密钥与权限（keys）：挂载 AgentAccessSection，并监听 yunshu:open-create-agent-key 快捷签发
 * - 快速接入（connect）：MCP / CLI / dsh+DeepSeek+飞书模板 / SQLite 安全 Schema 一键复制
 */
export default function AgentsHubPage({ initialTab }: { initialTab?: AgentsHubTab }) {
  const { info, version } = useWorkspace();
  const [tab, setTab] = useState<AgentsHubTab>(() => initialTab ?? parseAgentsTabFromHash());
  const isDesktopLg = useIsDesktopLg();
  const [topbarSlotMounted, setTopbarSlotMounted] = useState(false);
  const [createKeyTriggerSeq, setCreateKeyTriggerSeq] = useState(0);
  const [usage, setUsage] = useState<AgentUsageLoadResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [inboxOpen, setInboxOpen] = useState(false);
  const [pendingItems, setPendingItems] = useState<PendingConfirmationItem[]>([]);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);

  const keysContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingCreateTriggerRef = useRef(false);

  const loadPending = useCallback(async () => {
    setPendingLoading(true);
    setPendingError(null);
    try {
      const items = (await AgentAuth.listPendingConfirmations()) ?? [];
      setPendingItems(items);
    } catch (err) {
      setPendingError(formatUserError(err, "读取待确认请求").inlineText);
    } finally {
      setPendingLoading(false);
    }
  }, []);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const parsedAsOf = info?.as_of ? new Date(info.as_of) : undefined;
      const now = parsedAsOf && !Number.isNaN(parsedAsOf.getTime()) ? parsedAsOf : undefined;
      const res = await fetchAgentUsageStats(14, now ? { now } : {});
      setUsage(res);
    } catch (err) {
      setLoadError(formatUserError(err, "读取 Agent 运行监控").inlineText);
    } finally {
      setLoading(false);
    }
  }, [info?.as_of]);

  useEffect(() => {
    void loadOverview();
    void loadPending();
  }, [loadOverview, loadPending, version]);

  useEffect(() => {
    const syncHash = () => {
      if (!initialTab) setTab(parseAgentsTabFromHash());
    };
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, [initialTab]);

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("yunshu:hub-subtab", { detail: { route: "agents", tab } }),
    );
  }, [tab]);

  const handleTabChange = useCallback((next: AgentsHubTab) => {
    setTab(next);
    if (typeof window !== "undefined") {
      const desired = next === "overview" ? "#/agents" : `#/agents?tab=${next}`;
      if (window.location.hash !== desired && window.location.hash.startsWith("#/agents")) {
        window.history.replaceState(null, "", desired);
      }
    }
  }, []);

  const pendingBadgeCount =
    usage?.stats.pending_review_count ??
    pendingItems.filter((item) => item.state === "pending").length;

  const subnavItems = useMemo<readonly TopbarSubnavItem[]>(
    () => [
      {
        id: "overview",
        label: "运行监控",
        icon: Bot,
        badge: pendingBadgeCount > 0 ? pendingBadgeCount : undefined,
        testId: "agents-tab-overview",
      },
      { id: "keys", label: "密钥与权限", icon: KeyRound, testId: "agents-tab-keys" },
      { id: "connect", label: "快速接入", icon: Plug, testId: "agents-tab-connect" },
    ],
    [pendingBadgeCount],
  );

  useTopbarSubnav(
    isDesktopLg ? subnavItems : EMPTY_SUBNAV,
    tab,
    (next) => handleTabChange(next as AgentsHubTab),
    "Agent 与连接模块切换",
  );

  useEffect(() => {
    if (!isDesktopLg) {
      setTopbarSlotMounted(false);
      return;
    }
    const check = () => {
      setTopbarSlotMounted(Boolean(document.querySelector('[data-testid="topbar-subnav-slot"]')));
    };
    check();
    const raf = window.requestAnimationFrame(check);
    const timer = window.setTimeout(check, 50);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [isDesktopLg, tab]);

  // 触发 AgentAccessSection 内的「签发新 Key」按钮（供自定义事件 yunshu:open-create-agent-key 调用）
  const tryClickCreateKeyButton = useCallback((): boolean => {
    const root = keysContainerRef.current ?? document;
    const btn = root.querySelector<HTMLButtonElement>('[data-testid="agent-issue-key-btn"]');
    if (btn && !btn.disabled) {
      btn.click();
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    const onOpenCreateKey = () => {
      pendingCreateTriggerRef.current = true;
      setCreateKeyTriggerSeq((n) => n + 1);
      handleTabChange("keys");
    };
    window.addEventListener(OPEN_CREATE_AGENT_KEY_EVENT, onOpenCreateKey);
    return () => window.removeEventListener(OPEN_CREATE_AGENT_KEY_EVENT, onOpenCreateKey);
  }, [handleTabChange]);

  useEffect(() => {
    if (tab !== "keys" || !pendingCreateTriggerRef.current) return;
    let cancelled = false;
    let attempts = 0;

    const tick = () => {
      if (cancelled || !pendingCreateTriggerRef.current) return;
      if (tryClickCreateKeyButton()) {
        pendingCreateTriggerRef.current = false;
        return;
      }
      attempts += 1;
      if (attempts < 20) {
        window.setTimeout(tick, 75);
      } else {
        pendingCreateTriggerRef.current = false;
        const fallbackTarget = keysContainerRef.current?.querySelector<HTMLElement>(
          '[data-testid="agent-vault-onboarding"], [data-testid="agent-policy-card"]',
        );
        fallbackTarget?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    };
    const raf = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
    };
  }, [tab, createKeyTriggerSeq, tryClickCreateKeyButton]);

  const openInbox = useCallback(() => {
    setInboxOpen(true);
    void loadPending();
  }, [loadPending]);

  const triggerCreateKeyEvent = useCallback(() => {
    window.dispatchEvent(new CustomEvent(OPEN_CREATE_AGENT_KEY_EVENT));
  }, []);

  const showInlineSegment = !isDesktopLg || !topbarSlotMounted;

  return (
    <div className="flex flex-col gap-4" data-testid="agents-hub-page">
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>

      {/* 窄屏或独立挂载时呈现内联分段切换与待审触发；桌面端由 56px 顶栏单行插槽 + 各分页内上下文承接，避免空白占位行 */}
      {showInlineSegment && (
        <div
          data-testid="agents-inline-subnav-row"
          className={cn(
            "flex flex-wrap items-center justify-between gap-3",
            !isDesktopLg && "lg:hidden",
          )}
        >
          <SpatialSegmentedControl
            ariaLabel="Agent 与连接模块切换"
            data-testid="agents-tab"
            value={tab}
            onChange={handleTabChange}
            options={[
              { value: "overview", label: "运行监控", icon: Bot },
              { value: "keys", label: "密钥与权限", icon: KeyRound },
              { value: "connect", label: "快速接入", icon: Plug },
            ]}
          />

          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="agents-open-inbox-btn"
            onClick={openInbox}
            className="rounded-full"
          >
            <Inbox className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            待人类审阅队列
            {pendingBadgeCount > 0 && (
              <Badge variant="secondary" className="num text-[11px]">
                {pendingBadgeCount}
              </Badge>
            )}
          </Button>
        </div>
      )}

      {tab === "overview" && (
        <>
          {loading && !usage ? (
            <div className="flex flex-col gap-4" aria-busy="true">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Skeleton className="h-28 w-full rounded-2xl" />
                <Skeleton className="h-28 w-full rounded-2xl" />
                <Skeleton className="h-28 w-full rounded-2xl" />
                <Skeleton className="h-28 w-full rounded-2xl" />
              </div>
              <Skeleton className="h-64 w-full rounded-2xl" />
            </div>
          ) : loadError && !usage ? (
            <SpatialCard className="flex flex-wrap items-center justify-between gap-3">
              <p role="alert" className="text-sm text-negative">
                {loadError}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => void loadOverview()}>
                重试
              </Button>
            </SpatialCard>
          ) : usage ? (
            <AgentsOverviewPanel
              stats={usage.stats}
              source={usage.source}
              loading={loading}
              onOpenInbox={openInbox}
              onGoKeys={() => handleTabChange("keys")}
              onTriggerCreateKey={triggerCreateKeyEvent}
              onRefresh={() => {
                void loadOverview();
                void loadPending();
              }}
            />
          ) : null}
        </>
      )}

      {tab === "keys" && (
        <div ref={keysContainerRef} data-testid="agents-keys-panel">
          <SpatialCard padding="default">
            <AgentAccessSection
              onAnnounce={setAnnouncement}
              onChanged={() => {
                void loadOverview();
                void loadPending();
              }}
            />
          </SpatialCard>
        </div>
      )}

      {tab === "connect" && (
        <AgentsConnectPanel
          onAnnounce={setAnnouncement}
          onOpenInbox={openInbox}
          onGoKeys={() => handleTabChange("keys")}
          pendingCount={pendingBadgeCount}
        />
      )}

      <AgentInboxDrawer
        open={inboxOpen}
        onOpenChange={setInboxOpen}
        items={pendingItems}
        loading={pendingLoading}
        error={pendingError}
        readOnly={usage?.readOnly}
        onRefresh={() => void loadPending()}
        onReject={async (tokenId, reason) => {
          await AgentAuth.rejectPendingConfirmation(tokenId, reason);
          setAnnouncement("已驳回 Agent 待审请求并记录审计");
          await Promise.all([loadPending(), loadOverview()]);
        }}
      />
    </div>
  );
}
