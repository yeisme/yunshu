import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, ChevronDown, ChevronUp, Clock, KeyRound, RefreshCw, ShieldCheck, Database } from "@/lib/ink-icons";
import { Cpu, FileCheck2, Inbox } from "lucide-react";
import {
  Accounts,
  AgentAuth,
  Audit,
  type AccountSnapshot,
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
import { computeIntegerBarScale } from "@/components/yunshu/charts/NativeSvgCharts";
import { SvgChartTooltip } from "@/components/yunshu/charts/InteractiveSvgPrimitives";
import { ChartFloatingTooltip, useContainerWidth } from "@/components/yunshu/charts/shared";
import { AgentInboxList } from "@/components/yunshu/agent/AgentInboxDrawer";
import { AgentWorkspacePanel } from "@/components/yunshu/agent/AgentWorkspacePanel";
import {
  AgentKeyDeck,
  type AgentKeyControls,
  type AgentDeckCardItem,
  type AgentDeckCardStatus,
  type AgentDeckCredentialKind,
  type AgentPermissionScope,
  type NetworkZoneKind,
} from "@/components/yunshu/agent/AgentKeyDeck";
import { AgentKeyIdentity, AgentKeyList } from "@/components/yunshu/agent/AgentKeyList";
import { AgentRoutinesSection, buildIngressSnippet } from "@/components/yunshu/agent/AgentRoutinesSection";
import {
  AgentWorkflowTemplatesCard,
  buildAgentWorkflowTemplates,
} from "@/components/yunshu/agent/AgentWorkflowTemplatesCard";
import {
  GuestPassDialog,
  buildGuestPassShareUrl,
  type CreateGuestPassInput,
  type IssuedGuestPassResult,
} from "@/components/yunshu/agent/GuestPassDialog";
import { SecuritySentinelSection } from "@/components/yunshu/agent/SecuritySentinelSection";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { Notice, Panel, SubNav } from "@/components/yunshu/kit";
import {
  buildCliEnvSnippet, buildMcpConfigSnippet, buildRemoteMcpConfigSnippet,
} from "@/components/yunshu/settings/AgentKeyDialog";
import {
  AgentAccessSection,
  AgentDetails,
  type AgentKeyRequest,
  formatAuditActionLabel,
} from "@/components/yunshu/settings/AgentAccessSection";
import { useWorkspace } from "@/lib/go";
import {
  EVENT_AGENT_HEARTBEAT,
  EVENT_APPROVAL_UPDATED,
  EVENT_SECURITY_ALERT,
  getRpcAccessToken,
  getRpcBaseUrl,
  isHttpRpcRuntime,
  probeIsolatedGateway,
} from "@/lib/go-rpc";
import {
  beginPasskeyStepUp,
  createGuestPass,
  decideApproval,
  getPasskeyAssertion,
  getSecurityStatus,
  listAgentNodes,
  listApprovals,
  listGuestPasses,
  listIngressTokens,
  listSecurityPolicies,
  revokeGuestPass,
  revokeIngressToken,
  type AgentNode,
  type GuestPass,
  type IngressToken,
  type PasskeyAssertionPayload,
  type RemoteApprovalRequest,
  type SecurityPolicy,
  type SecurityStatusResponse,
} from "@/lib/remote-auth";
import { TopbarSubnavSetterContext, useTopbarSubnav, type TopbarSubnavItem } from "@/lib/topbar-slot";
import { cn } from "@/lib/utils";

const EMPTY_SUBNAV: readonly TopbarSubnavItem[] = [];
const AGENTS_DECK_STORAGE_KEY = "yunshu:agents-deck-expanded";

function readAgentsDeckPref(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AGENTS_DECK_STORAGE_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeAgentsDeckPref(expanded: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AGENTS_DECK_STORAGE_KEY, expanded ? "1" : "0");
  } catch {
    // ignore storage errors
  }
}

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

export type CanonicalAgentsTab = "workspace" | "keys" | "approvals" | "routines" | "connect";
export type AgentsHubTab = CanonicalAgentsTab | "overview";

export function normalizeAgentsTab(raw?: AgentsHubTab | string | null): CanonicalAgentsTab {
  if (raw === "workspace" || raw === "approvals" || raw === "routines" || raw === "connect" || raw === "keys") {
    return raw;
  }
  return "keys";
}

export const OPEN_CREATE_AGENT_KEY_EVENT = "yunshu:open-create-agent-key";

/** 明文仅在签发时可见。后续仅复制与凭证类型相符、等待用户填入密钥的模板。 */
export function credentialConfigTemplate(item: AgentDeckCardItem, hubUrl?: string): string {
  if (item.kind === "guest_pass") {
    return buildGuestPassShareUrl({ token: "YOUR_GUEST_PASS" }, hubUrl);
  }
  if (item.kind === "ingress") {
    return item.scopes.includes("D") || item.scopes.includes("C")
      ? buildIngressSnippet("webhook", hubUrl)
      : "Authorization: Bearer <填写签发的 yst_... 令牌>";
  }
  const placeholder = "<填写签发的 Agent 密钥>";
  if (item.kind === "cli") return buildCliEnvSnippet(placeholder);
  return hubUrl || item.allowedZones?.some((zone) => zone !== "loopback")
    ? buildRemoteMcpConfigSnippet(placeholder, hubUrl)
    : buildMcpConfigSnippet(placeholder);
}

export type { AgentActivityItem, AgentDailyUsage, AgentKeyUsage, AgentUsageStats };

export interface AgentUsageLoadResult {
  stats: AgentUsageStats;
  source: "native" | "fallback";
  readOnly: boolean;
  vaultInitialized: boolean;
  vaultKeys?: readonly AgentKeySummary[];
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

export function parseAgentsTabFromHash(rawHash?: string): CanonicalAgentsTab {
  const hash = rawHash ?? (typeof window !== "undefined" ? window.location.hash || "" : "");
  if (hash.includes("tab=workspace")) return "workspace";
  if (hash.includes("tab=approvals")) return "approvals";
  if (hash.includes("tab=routines")) return "routines";
  if (hash.includes("tab=connect")) return "connect";
  if (hash.includes("tab=keys") || hash.includes("tab=overview")) return "keys";
  return "keys";
}

function toDeckKind(channel: string): AgentDeckCredentialKind {
  const ch = channel.trim().toLowerCase();
  if (ch === "cli") return "cli";
  if (ch === "both") return "both";
  return "mcp";
}

function toDeckStatus(status: string, enabled?: boolean, tripped?: boolean): AgentDeckCardStatus {
  const st = status.trim().toLowerCase();
  if (st === "revoked") return "revoked";
  if (st === "expired" || st === "exhausted") return "expired";
  if (tripped) return "tripped";
  if (st === "paused" || enabled === false) return "paused";
  return "active";
}

function toDeckScopes(scopes?: readonly string[]): AgentPermissionScope[] {
  const out: AgentPermissionScope[] = [];
  for (const s of scopes ?? []) {
    if (s === "R" || s === "D" || s === "C") out.push(s);
  }
  return out;
}

function toNetworkZones(zones?: readonly string[]): NetworkZoneKind[] {
  const out: NetworkZoneKind[] = [];
  for (const z of zones ?? []) {
    if (z === "loopback" || z === "lan" || z === "tailscale" || z === "public") {
      out.push(z);
    }
  }
  return out;
}

function formatStampArc(iso?: string): string | null {
  if (!iso) return null;
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(dt.getMonth() + 1)}.${pad(dt.getDate())}`;
}

/**
 * 将本地/远端 Agent Keys、收件令牌（yst_）与限时访客通行证（ysg_）收敛为统一的 V3 珐琅钥匙卡组数据模型。
 */
export function buildUnifiedDeckItems(params: {
  keys?: readonly AgentKeySummary[];
  ingressTokens?: readonly IngressToken[];
  guestPasses?: readonly GuestPass[];
  nodes?: readonly AgentNode[];
  policies?: readonly SecurityPolicy[];
  recentActivity?: readonly AgentActivityItem[];
  accountNames?: Readonly<Record<string, string>>;
  readOnly?: boolean;
}): AgentDeckCardItem[] {
  const policyBySubject = new Map<string, SecurityPolicy>();
  for (const pol of params.policies ?? []) {
    policyBySubject.set(pol.subject_id, pol);
  }
  const onlineKeyIds = new Set<string>();
  for (const node of params.nodes ?? []) {
    if (node.status === "online" || node.status === "busy") {
      onlineKeyIds.add(node.agent_key_id);
    }
  }
  const resolveAccounts = (ids?: readonly string[]) =>
    (ids ?? []).map((id) => params.accountNames?.[id] || id);

  const items: AgentDeckCardItem[] = [];

  for (const key of params.keys ?? []) {
    const pol = policyBySubject.get(key.key_id);
    items.push({
      id: `key:${key.key_id}`,
      name: key.name,
      kind: toDeckKind(key.channel),
      keyPrefix: key.key_prefix,
      status: toDeckStatus(key.status, key.enabled, pol?.tripped),
      scopes: toDeckScopes(key.scopes),
      online: onlineKeyIds.has(key.key_id),
      lastSeenAt: key.last_used_at ?? null,
      quotaUsed: pol?.daily_used,
      totalUses: key.use_count,
      allowSensitive: key.allow_sensitive,
      allowRender: key.allow_render,
      quotaLimit: pol && pol.daily_quota > 0 ? pol.daily_quota : null,
      expiresAt: key.expires_at ?? null,
      allowedTools: key.allowed_tools,
      allowedCommands: key.allowed_commands,
      allowedAccounts: resolveAccounts(key.account_ids),
      allowedZones: pol?.allowed_zones ? toNetworkZones(pol.allowed_zones) : ["loopback"],
      recentAudit: (params.recentActivity ?? []).slice(0, 3).map((ev) => ({
        action: ev.action,
        summary: ev.summary || ev.action,
        occurredAt: ev.created_at,
      })),
      stampedAt: formatStampArc(key.revoked_at || key.expires_at),
      readOnly: params.readOnly,
    });
  }

  for (const tok of params.ingressTokens ?? []) {
    const scopes: AgentPermissionScope[] = [];
    if (tok.scopes.includes("widgets:read")) scopes.push("R");
    if (tok.scopes.includes("capture:pending")) scopes.push("D");
    if (tok.scopes.includes("capture:confirm")) scopes.push("C");
    const pol = policyBySubject.get(tok.token_id);
    items.push({
      id: `ingress:${tok.token_id}`,
      name: tok.label,
      kind: "ingress",
      keyPrefix: `yst_…${tok.token_id.slice(-4)}`,
      status: toDeckStatus(tok.status, undefined, pol?.tripped),
      quotaUsed: pol?.daily_used,
      quotaLimit: pol?.daily_quota,
      allowSensitive: !tok.force_masked,
      scopes,
      online: tok.status === "active" && Boolean(tok.last_used_at),
      lastSeenAt: tok.last_used_at ?? null,
      expiresAt: tok.expires_at ?? null,
      allowedZones: tok.allowed_zones ? toNetworkZones(tok.allowed_zones) : ["lan", "tailscale"],
      stampedAt: formatStampArc(tok.revoked_at || tok.expires_at),
      readOnly: params.readOnly,
    });
  }

  for (const pass of params.guestPasses ?? []) {
    items.push({
      id: `guest:${pass.pass_id}`,
      name: pass.label,
      kind: "guest_pass",
      keyPrefix: `ysg_…${pass.pass_id.slice(-4)}`,
      status: toDeckStatus(pass.status),
      scopes: ["R"],
      online: pass.status === "active" && Boolean(pass.last_used_at),
      lastSeenAt: pass.last_used_at ?? null,
      expiresAt: pass.expires_at,
      usesUsed: pass.used_count ?? pass.use_count ?? 0,
      maxUses: pass.max_uses > 0 ? pass.max_uses : null,
      allowedAccounts: resolveAccounts(pass.account_ids),
      allowedZones: pass.allowed_zones ? toNetworkZones(pass.allowed_zones) : ["lan", "tailscale"],
      stampedAt: formatStampArc(pass.revoked_at || pass.expires_at),
      readOnly: params.readOnly,
    });
  }

  return items;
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

  const vaultPromise = agentAuth.status?.().catch(() => null) ?? Promise.resolve(null);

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
          vaultKeys: vault?.keys ?? [],
        };
      }
    } catch {
      // 安全降级至 fallback，避免页面白屏
    }
  }

  // 2) 平滑回退：聚合 AgentAuth.listKeys / status + Audit.listEvents / list + 待审队列
  const listAudit = async (q: { entrypoint?: string; action_prefix?: string; limit?: number }) => {
    if (typeof audit.listEvents === "function") {
      return audit.listEvents(q).catch(() => ({ items: [] as AuditEntry[], total: 0 }));
    }
    if (typeof audit.list === "function") {
      return audit.list(q).catch(() => ({ items: [] as AuditEntry[], total: 0 }));
    }
    return { items: [] as AuditEntry[], total: 0 };
  };

  const [vault, extraKeys, pendingItems, mcpAudit, cliAudit, authAudit] = await Promise.all([
    vaultPromise,
    typeof agentAuth.listKeys === "function" ? agentAuth.listKeys().catch(() => null) : Promise.resolve(null),
    typeof agentAuth.listPendingConfirmations === "function"
      ? agentAuth.listPendingConfirmations().catch(() => [] as PendingConfirmationItem[])
      : Promise.resolve([] as PendingConfirmationItem[]),
    listAudit({ entrypoint: "mcp", limit: 100 }),
    listAudit({ entrypoint: "cli", limit: 100 }),
    listAudit({ action_prefix: "agent_auth.", limit: 50 }),
  ]);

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
    vaultKeys: extraKeys ?? vault?.keys ?? [],
  };
}

const DEFAULT_CONNECT_TEMPLATES = buildAgentWorkflowTemplates();

export const CONNECT_SNIPPETS = {
  mcpConfig: DEFAULT_CONNECT_TEMPLATES[0]!.snippet,
  codexConfig: DEFAULT_CONNECT_TEMPLATES[1]!.snippet,
  feishuDeepSeekWorkflow: DEFAULT_CONNECT_TEMPLATES[2]!.snippet,
  cliAndSqlite: DEFAULT_CONNECT_TEMPLATES[3]!.snippet,
} as const;

function ActivityKey({ row }: { row: AgentKeyUsage }) {
  return <AgentKeyIdentity name={row.name} kind={toDeckKind(row.channel)} status={toDeckStatus(row.status)} />;
}

export function AgentKeysHeading({ items, stats }: {
  items: readonly AgentDeckCardItem[];
  stats?: Pick<AgentUsageStats, "paused_keys" | "revoked_keys">;
}) {
  // 按当前列表统计，含访客与收件令牌。未取得本地明细时才用汇总值补齐密钥状态。
  const counts = { paused: 0, expired: 0, tripped: 0, revoked: 0 };
  for (const item of items) {
    if (item.status !== "active") counts[item.status]++;
  }
  if (stats && !items.some((item) => item.id.startsWith("key:"))) {
    counts.paused += stats.paused_keys;
    counts.revoked += stats.revoked_keys;
  }
  const exceptions = [
    counts.paused > 0 && `已暂停 ${counts.paused}`,
    counts.expired > 0 && `已过期 ${counts.expired}`,
    counts.tripped > 0 && `已停用 ${counts.tripped}`,
    counts.revoked > 0 && `已吊销 ${counts.revoked}`,
  ].filter(Boolean).join(" · ");
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 className="text-base font-semibold">密钥与通行证</h2>
      {exceptions && <span className="num text-xs text-muted-foreground" data-testid="agents-key-exceptions">{exceptions}</span>}
    </div>
  );
}

type TrendMetric = "entries_written" | "calls";

function AgentUsageTrend({ series, metric }: { series: readonly AgentDailyUsage[]; metric: TrendMetric }) {
  const [containerRef, measuredWidth] = useContainerWidth();
  const dayRefs = useRef<(SVGGElement | null)[]>([]);
  const [focused, setFocused] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const active = dismissed ? null : hovered ?? focused;
  const writing = metric === "entries_written";
  const color = writing ? "var(--chart-1)" : "var(--chart-2)";
  const height = 136;
  const baseline = 110;
  const width = measuredWidth || 560;
  const max = Math.max(0, ...series.map((day) => day[metric]));
  const { ticks, domainTop } = computeIntegerBarScale(0, max, 3);
  const left = Math.max(24, String(domainTop).length * 8 + 10);
  const right = width - 20;
  const step = Math.max(1, right - left) / Math.max(1, series.length);
  const barWidth = Math.min(32, step * 0.54);
  const labelStep = Math.ceil(52 / step);
  const y = (value: number) => baseline - value / domainTop * (baseline - 10);
  const last = series.length - 1;
  const barData = series.map((day, index) => ({
    date: day.date,
    value: day[metric],
    caption: `写入 ${day.entries_written} 笔 · 调用 ${day.calls} 次`,
    x: left + step * (index + 0.5),
    top: y(day[metric]),
    showDate: index === 0 || index === last || (index % labelStep === 0 && last - index >= labelStep),
  }));
  const current = active == null ? undefined : barData[active];

  return (
    <div ref={containerRef} className="relative min-w-0" data-testid="agents-daily-trend">
      <svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="num block cursor-default text-xs text-muted-foreground"
        role="group"
        aria-label={writing ? "近 14 天每日写入笔数" : "近 14 天每日调用次数"}
        aria-description="使用左右方向键逐日查看，Home 和 End 跳至首尾日期"
      >
        {ticks.map((tick) => (
          <g key={tick} aria-hidden="true">
            <line x1={left} x2={right} y1={y(tick)} y2={y(tick)}
              stroke={tick === 0 ? "var(--border)" : "var(--border-hairline)"} />
            <text data-axis="y-tick" x={left - 8} y={y(tick)} dy="0.35em" fill="currentColor" textAnchor="end">{tick}</text>
          </g>
        ))}
        {barData.map((day, index) => (
          <g
            key={day.date}
            ref={(node) => { dayRefs.current[index] = node; }}
            role="img"
            aria-label={`${day.date} · ${day.caption}`}
            tabIndex={index === (focused ?? 0) ? 0 : -1}
            className="focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
            onMouseEnter={() => { setDismissed(false); setHovered(index); }}
            onMouseLeave={() => setHovered(null)}
            onFocus={() => { setDismissed(false); setHovered(null); setFocused(index); }}
            onBlur={() => setFocused(null)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setDismissed(true);
                return;
              }
              const target = event.key === "ArrowLeft" ? index - 1
                : event.key === "ArrowRight" ? index + 1
                : event.key === "Home" ? 0 : event.key === "End" ? last : null;
              if (target == null) return;
              event.preventDefault();
              dayRefs.current[Math.max(0, Math.min(target, last))]?.focus();
            }}
          >
            <rect x={day.x - step / 2} y={0} width={step} height={height}
              fill={active === index ? "var(--ledger-selected)" : "transparent"} />
            {day.value > 0 && (
              <rect x={day.x - barWidth / 2} y={day.top} width={barWidth} height={baseline - day.top}
                rx={2} fill={color} fillOpacity={active === index ? 1 : 0.82} />
            )}
            {day.showDate && (
              <text data-axis="x-tick" x={day.x} y={130} textAnchor="middle" fill="currentColor">{day.date.slice(5)}</text>
            )}
          </g>
        ))}
        {max === 0 && !current && (
          <text x="50%" y="45%" textAnchor="middle" fill="currentColor" pointerEvents="none">
            {writing ? "近 14 天暂无写入" : "近 14 天暂无调用"}
          </text>
        )}
      </svg>
      {current && (
        <ChartFloatingTooltip
          x={current.x} y={Math.max(current.top, 44)} containerWidth={width} containerHeight={height}
          estimatedWidth={180} estimatedHeight={58} data-testid="agents-day-tooltip"
        >
          <SvgChartTooltip title={current.date} subtitle={current.caption} live={false} />
        </ChartFloatingTooltip>
      )}
    </div>
  );
}

export interface AgentsOverviewPanelProps {
  stats: AgentUsageStats;
  source: "native" | "fallback";
  loading?: boolean;
  onRefresh: () => void;
}

export function AgentsOverviewPanel({
  stats,
  source,
  loading = false,
  onRefresh,
}: AgentsOverviewPanelProps) {
  const [chartMetric, setChartMetric] = useState<TrendMetric>("entries_written");

  return (
    <div className="flex flex-col gap-4" data-testid="agents-overview-panel">
      <Panel padding="none" className="flex flex-col gap-2 px-4 py-3" data-testid="agents-14d-chart-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">近 14 天写入与调用趋势</h2>
            <p className="num mt-1 text-sm text-muted-foreground" data-testid="agents-week-summary">
              近 7 日写入 {stats.entries_written_7d} 笔，调用 {stats.total_calls_7d} 次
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
                aria-pressed={chartMetric === "entries_written"}
                onClick={() => setChartMetric("entries_written")}
                className="ys-spatial-segment-btn cursor-pointer text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                写入笔数
              </button>
              <button
                type="button"
                data-active={chartMetric === "calls" ? "true" : "false"}
                aria-pressed={chartMetric === "calls"}
                onClick={() => setChartMetric("calls")}
                className="ys-spatial-segment-btn cursor-pointer text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                调用次数
              </button>
            </div>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={loading}
              onClick={onRefresh}
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              刷新
            </Button>
          </div>
        </div>

        <AgentUsageTrend series={stats.daily_series} metric={chartMetric} />
        <AgentDetails title="统计详情" testId="agents-trend-details">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 py-1 [&_dt]:text-muted-foreground">
            <dt>时区</dt><dd>北京时间（UTC+8）</dd>
            <dt>统计来源</dt><dd>{source === "native" ? "本地统计" : "审计回放汇总"}</dd>
            <dt>统计范围</dt><dd>MCP 与 CLI 的写入和调用</dd>
          </dl>
        </AgentDetails>
      </Panel>

      {/* 下半部：按密钥活动表 + 最近写入审计轨迹 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Panel padding="none" className="flex min-w-0 flex-col gap-3 p-4" data-testid="agents-by-key-table">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h3 className="text-sm font-semibold text-foreground">各连接密钥活跃度</h3>
            </div>
          </div>

          {stats.by_key.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center">
              <p className="text-sm font-medium text-foreground">尚未签发外部 Agent 密钥</p>
            </div>
          ) : (
            <>
              <ul className="divide-y divide-border-hairline sm:hidden">
                {stats.by_key.map((row) => (
                  <li key={row.key_id} className="flex flex-col gap-1.5 py-2.5 text-xs">
                    <ActivityKey row={row} />
                    <div className="num flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-2xs text-muted-foreground">
                      <span>调用 {row.calls} · 写入 {row.entries_written}</span>
                      <span>{formatShortTimestamp(row.last_used_at)}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto sm:block">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-2xs text-muted-foreground">
                      <th className="min-w-[220px] py-2 pr-3 font-medium whitespace-nowrap">密钥名称</th>
                      <th className="px-1.5 py-2 text-right font-medium whitespace-nowrap">调用</th>
                      <th className="px-1.5 py-2 text-right font-medium whitespace-nowrap">写入</th>
                      <th className="py-2 pl-2 text-right font-medium whitespace-nowrap">最近使用</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-hairline">
                    {stats.by_key.map((row) => (
                      <tr key={row.key_id} className="hover:bg-muted/35">
                        <th scope="row" className="min-w-[220px] max-w-[340px] py-2.5 pr-3 text-left font-medium text-foreground">
                          <ActivityKey row={row} />
                        </th>
                        <td className="num px-1.5 py-2.5 text-right text-foreground whitespace-nowrap">{row.calls}</td>
                        <td className="num px-1.5 py-2.5 text-right font-medium text-foreground whitespace-nowrap">
                          {row.entries_written}
                        </td>
                        <td className="num py-2.5 pl-2 text-right text-2xs text-muted-foreground whitespace-nowrap">
                          {formatShortTimestamp(row.last_used_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Panel>

        <Panel padding="none" className="flex min-w-0 flex-col gap-3 p-4" data-testid="agents-recent-activity">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h3 className="text-sm font-semibold text-foreground">近期 Agent 写入与操作审计</h3>
            </div>
            {stats.recent_activity.length > 0 && (
              <span className="num text-2xs text-muted-foreground">
                最近 {Math.min(10, stats.recent_activity.length)} 条
              </span>
            )}
          </div>

          {stats.recent_activity.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center">
              <p className="text-sm font-medium text-foreground">暂无 Agent 写入轨迹</p>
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
                      <Badge variant="outline" className="text-2xs">
                        {item.entity_type || "agent"}
                      </Badge>
                      <span className="font-medium text-foreground">
                        {formatAuditActionLabel(item.action)}
                      </span>
                    </div>
                    <p className="truncate text-2xs text-muted-foreground">
                      {item.summary || item.entity_id || "—"}
                    </p>
                  </div>
                  <span className="num shrink-0 text-2xs text-muted-foreground">
                    {formatShortTimestamp(item.created_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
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
  onGoKeys,
  hubUrl,
}: {
  onAnnounce?: (msg: string) => void;
  onGoKeys?: () => void;
  hubUrl?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="agents-connect-panel">
      <AgentWorkflowTemplatesCard
        hubUrl={hubUrl}
        onCopy={(tpl) => onAnnounce?.(`已复制 ${tpl.tabLabel} 接入模板`)}
      />

      <Panel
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
      </Panel>
    </div>
  );
}

export function agentSubnavItems(pendingBadgeCount: number): readonly TopbarSubnavItem[] {
  return [
    { id: "keys", label: "密钥", icon: KeyRound, testId: "agents-tab-keys" },
    { id: "workspace", label: "工作台", icon: Cpu, testId: "agents-tab-workspace" },
    {
      id: "approvals",
      label: "审批",
      icon: FileCheck2,
      badge: pendingBadgeCount > 0 ? pendingBadgeCount : undefined,
      testId: "agents-tab-approvals",
    },
    { id: "routines", label: "值守", icon: CalendarClock, testId: "agents-tab-routines" },
    { id: "connect", label: "安全", icon: ShieldCheck, testId: "agents-tab-connect" },
  ];
}

export function AgentHubNotice({
  tab, paused, tripped, hasPending, onChange,
}: {
  tab: CanonicalAgentsTab;
  paused: boolean;
  tripped: number;
  hasPending: boolean;
  onChange: (tab: CanonicalAgentsTab) => void;
}) {
  if (paused) {
    return (
      <Notice
        testId="agents-hub-status-notice"
        role="alert"
        tone="negative"
        title="全部 Agent 访问已紧急暂停"
      />
    );
  }
  if (tripped > 0 && tab !== "connect") {
    return (
      <Notice
        testId="agents-hub-status-notice"
        tone="warning"
        title={`${tripped} 把异常密钥已自动停用`}
        action={<Button type="button" size="xs" variant="outline" onClick={() => onChange("connect")}>查看安全</Button>}
      />
    );
  }
  if (!hasPending || tab === "approvals") return null;
  return (
    <div
      role="status"
      data-testid="agents-hub-pending-note"
      className="flex flex-wrap items-center justify-start gap-x-2.5 gap-y-1 px-1 text-xs text-muted-foreground"
    >
      <span>写入请求须经审批才会执行</span>
      <button
        type="button"
        data-testid="agents-hub-pending-link"
        onClick={() => onChange("approvals")}
        className="inline-flex min-h-8 cursor-pointer items-center rounded-md px-1.5 text-xs font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:min-h-10"
      >
        查看审批
      </button>
    </div>
  );
}

export default function AgentsHubPage({
  initialTab,
  defaultDeckExpanded,
}: {
  initialTab?: AgentsHubTab;
  defaultDeckExpanded?: boolean;
}) {
  const { info, version } = useWorkspace();
  const [tab, setTab] = useState<CanonicalAgentsTab>(() =>
    initialTab ? normalizeAgentsTab(initialTab) : parseAgentsTabFromHash(),
  );
  const isDesktopLg = useIsDesktopLg();
  const topbarSlotMounted = useContext(TopbarSubnavSetterContext) !== null;
  const [deckPref, setDeckPref] = useState<boolean | null>(() => readAgentsDeckPref());
  const [keyRequest, setKeyRequest] = useState<AgentKeyRequest | null>(null);
  const [usage, setUsage] = useState<AgentUsageLoadResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [keyFeedback, setKeyFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const [guestDialogOpen, setGuestDialogOpen] = useState(false);
  const [pendingItems, setPendingItems] = useState<PendingConfirmationItem[]>([]);
  const [remoteApprovals, setRemoteApprovals] = useState<RemoteApprovalRequest[]>([]);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);

  // V3 统一远程中枢态（优雅降级：无中枢时静默保持空态，不阻断本机能力）
  const [accounts, setAccounts] = useState<AccountSnapshot[]>([]);
  const [remoteNodes, setRemoteNodes] = useState<AgentNode[]>([]);
  const [ingressTokens, setIngressTokens] = useState<IngressToken[]>([]);
  const [guestPasses, setGuestPasses] = useState<GuestPass[]>([]);
  const [securityStatus, setSecurityStatus] = useState<SecurityStatusResponse | null>(null);
  const [securityPolicies, setSecurityPolicies] = useState<SecurityPolicy[]>([]);
  const [busyDeckCardId, setBusyDeckCardId] = useState<string | null>(null);

  const remoteClientOpts = useCallback(
    () => ({
      baseUrl: getRpcBaseUrl(),
      accessToken: getRpcAccessToken(),
    }),
    [],
  );

  // The standalone ledger preview has real local RPC but no /v1 Hub router.
  // Share one probe between panel reads, and bypass it for explicit Hub connections.
  const isolated = useRef<Promise<boolean> | null>(null);
  const localOnly = useCallback(() => {
    if (!isHttpRpcRuntime() || getRpcBaseUrl() || getRpcAccessToken()) return Promise.resolve(false);
    return isolated.current ??= probeIsolatedGateway();
  }, []);

  const loadPending = useCallback(async () => {
    setPendingLoading(true);
    setPendingError(null);
    try {
      const [localRes, remoteRes] = await Promise.allSettled([
        AgentAuth.listPendingConfirmations(),
        localOnly().then(skip => skip ? null : listApprovals(remoteClientOpts(), { state: "pending", limit: 50 })),
      ]);
      const nextLocal = localRes.status === "fulfilled" ? (localRes.value ?? []) : [];
      const nextRemote =
        remoteRes.status === "fulfilled" ? (remoteRes.value?.approvals ?? []) : [];
      setPendingItems(nextLocal);
      setRemoteApprovals(nextRemote);
      if (localRes.status === "rejected" && (remoteRes.status === "rejected" || remoteRes.value === null)) {
        setPendingError(formatUserError(localRes.reason, "读取待确认请求").inlineText);
      }
    } catch (err) {
      setPendingError(formatUserError(err, "读取待确认请求").inlineText);
    } finally {
      setPendingLoading(false);
    }
  }, [remoteClientOpts, localOnly]);

  const loadRemoteHubState = useCallback(async () => {
    const skip = await localOnly();
    const opts = remoteClientOpts();
    const [nodesRes, ingressRes, guestsRes, secStatusRes, secPolRes, accRes] =
      await Promise.allSettled([
        skip ? null : listAgentNodes(opts),
        skip ? null : listIngressTokens(opts),
        skip ? null : listGuestPasses(opts),
        skip ? null : getSecurityStatus(opts),
        skip ? null : listSecurityPolicies(opts),
        Accounts.listAccounts({ limit: 200 }),
      ]);
    if (nodesRes.status === "fulfilled") setRemoteNodes(nodesRes.value?.nodes ?? []);
    if (ingressRes.status === "fulfilled") setIngressTokens(ingressRes.value?.tokens ?? []);
    if (guestsRes.status === "fulfilled") setGuestPasses(guestsRes.value?.passes ?? []);
    if (secStatusRes.status === "fulfilled") setSecurityStatus(secStatusRes.value);
    if (secPolRes.status === "fulfilled") setSecurityPolicies(secPolRes.value?.policies ?? []);
    if (accRes.status === "fulfilled") setAccounts(accRes.value.items ?? []);
  }, [remoteClientOpts, localOnly]);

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
    void loadRemoteHubState();
  }, [loadOverview, loadPending, loadRemoteHubState, version]);

  // 实时 SSE 事件监听：审批更新、节点心跳、安全哨兵告警自动刷新页面状态
  useEffect(() => {
    const onApprovalEvent = () => {
      void loadPending();
      void loadOverview();
    };
    const onHubLive = () => {
      void loadRemoteHubState();
    };
    window.addEventListener(EVENT_APPROVAL_UPDATED, onApprovalEvent);
    window.addEventListener(EVENT_AGENT_HEARTBEAT, onHubLive);
    window.addEventListener(EVENT_SECURITY_ALERT, onHubLive);
    return () => {
      window.removeEventListener(EVENT_APPROVAL_UPDATED, onApprovalEvent);
      window.removeEventListener(EVENT_AGENT_HEARTBEAT, onHubLive);
      window.removeEventListener(EVENT_SECURITY_ALERT, onHubLive);
    };
  }, [loadPending, loadOverview, loadRemoteHubState]);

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
    const canonical = normalizeAgentsTab(next);
    setTab(canonical);
    if (typeof window !== "undefined") {
      const desired = canonical === "keys" ? "#/agents" : `#/agents?tab=${canonical}`;
      if (window.location.hash !== desired && window.location.hash.startsWith("#/agents")) {
        window.history.replaceState(null, "", desired);
      }
    }
  }, []);

  const localPendingCount = pendingItems.filter((item) => item.state === "pending").length;
  const remotePendingCount = remoteApprovals.filter((req) => req.state === "pending").length;
  const pendingBadgeCount = Math.max(
    localPendingCount + remotePendingCount,
    usage?.stats.pending_review_count ?? 0,
  );

  const subnavItems = useMemo(() => agentSubnavItems(pendingBadgeCount), [pendingBadgeCount]);

  useTopbarSubnav(
    isDesktopLg ? subnavItems : EMPTY_SUBNAV,
    tab,
    (next) => handleTabChange(next as AgentsHubTab),
    "Agent 与连接模块切换",
  );

  // 顶栏和全局搜索共用此事件。等保险箱状态就绪后由弹窗消费一次请求。
  useEffect(() => {
    const onOpenCreateKey = () => {
      handleTabChange("keys");
      setKeyRequest({ kind: "issue" });
    };
    window.addEventListener(OPEN_CREATE_AGENT_KEY_EVENT, onOpenCreateKey);
    return () => window.removeEventListener(OPEN_CREATE_AGENT_KEY_EVENT, onOpenCreateKey);
  }, [handleTabChange]);

  useEffect(() => {
    if (tab !== "keys") setKeyRequest(null);
  }, [tab]);

  const accountNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const acc of accounts) map[acc.account_id] = acc.name;
    return map;
  }, [accounts]);

  const subjectLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const k of usage?.vaultKeys ?? []) map[k.key_id] = k.name;
    return map;
  }, [usage?.vaultKeys]);

  const deckItems = useMemo(
    () =>
      buildUnifiedDeckItems({
        keys: usage?.vaultKeys,
        ingressTokens,
        guestPasses,
        nodes: remoteNodes,
        policies: securityPolicies,
        recentActivity: usage?.stats.recent_activity,
        accountNames,
        readOnly: usage?.readOnly,
      }),
    [
      usage?.vaultKeys,
      usage?.stats.recent_activity,
      usage?.readOnly,
      ingressTokens,
      guestPasses,
      remoteNodes,
      securityPolicies,
      accountNames,
    ],
  );

  const killSwitchActive = Boolean(usage?.stats.kill_switch || securityStatus?.kill_switch);
  const trippedCount = securityStatus?.tripped_keys ?? 0;
  const deckExpanded = deckPref ?? defaultDeckExpanded ?? false;

  const toggleDeckExpanded = useCallback((next: boolean) => {
    setDeckPref(next);
    writeAgentsDeckPref(next);
  }, []);

  const handleCopyDeckConfig = useCallback(
    async (item: AgentDeckCardItem) => {
      const text = credentialConfigTemplate(item, getRpcBaseUrl() || undefined);
      try {
        if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
        await navigator.clipboard.writeText(text);
        setKeyFeedback({ error: false, message: `已复制「${item.name}」的配置模板` });
      } catch {
        setKeyFeedback({ error: true, message: "复制失败，请检查剪贴板权限后重试。" });
      }
    },
    [],
  );

  const handleRevokeDeckItem = async (item: AgentDeckCardItem) => {
    if (item.readOnly || item.status === "revoked" || busyDeckCardId) return;
    if (item.id.startsWith("key:")) {
      setKeyRequest({ kind: "revoke", keyId: item.id.slice(4) });
      return;
    }
    setBusyDeckCardId(item.id);
    try {
      if (item.kind === "ingress") {
        await revokeIngressToken(remoteClientOpts(), item.id.slice("ingress:".length));
      } else if (item.kind === "guest_pass") {
        await revokeGuestPass(remoteClientOpts(), item.id.slice("guest:".length));
      } else {
        return;
      }
      setKeyFeedback({ error: false, message: `已吊销「${item.name}」` });
      await loadRemoteHubState();
    } catch (err) {
      setKeyFeedback({ error: true, message: formatUserError(err, "吊销凭证").inlineText });
    } finally {
      setBusyDeckCardId(null);
    }
  };

  const keyControls: AgentKeyControls = {
    busyCardId: busyDeckCardId,
    onCopyConfig: handleCopyDeckConfig,
    onToggleEnabled: (item) => setKeyRequest({ kind: "toggle", keyId: item.id.slice(4) }),
    onRotate: (item) => setKeyRequest({ kind: "rotate", keyId: item.id.slice(4) }),
    onRevoke: handleRevokeDeckItem,
  };

  const handleIssueGuestPass = useCallback(
    async (input: CreateGuestPassInput): Promise<IssuedGuestPassResult> => {
      const created = await createGuestPass(remoteClientOpts(), {
        label: input.label,
        expires_at: input.expires_at,
        max_uses: input.max_uses ?? 0,
        account_ids: input.account_ids,
        redact_merchants: input.redaction.redact_merchants,
        redact_notes: input.redaction.redact_notes,
        redact_card_digits: input.redaction.redact_card_digits,
      });
      setAnnouncement(`已签发访客通行证「${created.label}」`);
      void loadRemoteHubState();
      return {
        pass_id: created.pass_id,
        label: created.label,
        token: created.token,
        share_url: created.share_url,
        expires_at: created.expires_at,
        max_uses: created.max_uses > 0 ? created.max_uses : null,
        account_ids: created.account_ids ?? input.account_ids,
        redaction: input.redaction,
      };
    },
    [remoteClientOpts, loadRemoteHubState],
  );

  const handlePasskeyStepUp = useCallback(async (): Promise<PasskeyAssertionPayload> => {
    const begin = await beginPasskeyStepUp(remoteClientOpts());
    return getPasskeyAssertion(begin.publicKey);
  }, [remoteClientOpts]);

  const handleApproveRemote = useCallback(
    async (
      req: RemoteApprovalRequest,
      opts: { reason?: string; passkeyAssertion?: PasskeyAssertionPayload },
    ) => {
      await decideApproval(remoteClientOpts(), {
        approval_id: req.approval_id,
        decision: "approve",
        reason: opts.reason,
        summary_hash: req.summary_hash,
        passkey_assertion: opts.passkeyAssertion,
      });
      setAnnouncement(`已落印批准「${req.action}」`);
      await Promise.all([loadPending(), loadOverview()]);
    },
    [remoteClientOpts, loadPending, loadOverview],
  );

  const handleRejectRemote = useCallback(
    async (req: RemoteApprovalRequest, opts: { reason?: string }) => {
      await decideApproval(remoteClientOpts(), {
        approval_id: req.approval_id,
        decision: "reject",
        reason: opts.reason,
        summary_hash: req.summary_hash,
      });
      setAnnouncement(`已驳回远程审批「${req.action}」`);
      await Promise.all([loadPending(), loadOverview()]);
    },
    [remoteClientOpts, loadPending, loadOverview],
  );

  const handleRejectLocal = useCallback(
    async (tokenId: string, reason: string) => {
      await AgentAuth.rejectPendingConfirmation(tokenId, reason);
      setAnnouncement("已驳回 Agent 待审请求并记录审计");
      await Promise.all([loadPending(), loadOverview()]);
    },
    [loadPending, loadOverview],
  );

  const showInlineSegment = !isDesktopLg || !topbarSlotMounted;
  return (
    <div className="flex flex-col gap-4 max-md:pb-16" data-testid="agents-hub-page">
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>

      {showInlineSegment && (
        <div
          data-testid="agents-inline-subnav-row"
          className={cn(
            "flex flex-wrap items-center justify-between gap-3",
            !isDesktopLg && "lg:hidden",
          )}
        >
          <SubNav
            ariaLabel="Agent 与连接模块切换"
            testId="agents-tab"
            value={tab}
            onChange={handleTabChange}
            options={subnavItems.map((item) => ({
              value: item.id as CanonicalAgentsTab,
              label: item.label,
              icon: item.icon,
              badge: item.badge,
              testId: item.testId,
            }))}
          />
        </div>
      )}

      <AgentHubNotice
        tab={tab}
        paused={killSwitchActive}
        tripped={trippedCount}
        hasPending={pendingBadgeCount > 0}
        onChange={handleTabChange}
      />

      {tab === "workspace" && (
        <AgentWorkspacePanel onAnnounce={setAnnouncement} />
      )}

      {tab === "keys" && (
        <div className="flex flex-col gap-4" data-testid="agents-keys-panel">
          <Panel padding="none" data-testid="agents-hub-hero" className="flex flex-col gap-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline pb-2">
              <AgentKeysHeading items={deckItems} stats={usage?.stats} />
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  data-testid="agents-guest-btn"
                  disabled={!usage || usage.readOnly || killSwitchActive}
                  onClick={() => setGuestDialogOpen(true)}
                >
                  访客通行证
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  data-testid="agents-deck-toggle"
                  aria-expanded={deckExpanded}
                  aria-controls="agents-key-view"
                  onClick={() => toggleDeckExpanded(!deckExpanded)}
                >
                  {deckExpanded ? "返回列表" : "查看卡组"}
                  {deckExpanded ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />}
                </Button>
              </div>
            </div>
            <div id="agents-key-view">
              {deckExpanded ? (
                <AgentKeyDeck items={deckItems} {...keyControls} />
              ) : (
                <>
                  <AgentKeyList items={deckItems} {...keyControls} />
                  {!usage && loading ? <Skeleton className="h-12 w-full" /> : deckItems.length === 0 && usage?.vaultInitialized ? (
                    <p className="py-2 text-sm text-muted-foreground">暂无密钥或通行证</p>
                  ) : null}
                </>
              )}
            </div>
            {keyFeedback && (
              <p role={keyFeedback.error ? "alert" : "status"} className={cn("text-xs", keyFeedback.error ? "text-negative" : "text-muted-foreground")}>
                {keyFeedback.message}
              </p>
            )}
          </Panel>
          <Panel padding="none" className="p-4" data-testid="agents-access-panel">
            <AgentAccessSection
              onAnnounce={setAnnouncement}
              keyRequest={keyRequest}
              onRequestHandled={() => setKeyRequest(null)}
              emergencyPaused={killSwitchActive}
              onVaultChanged={() => {
                void loadOverview();
                void loadRemoteHubState();
              }}
            />
          </Panel>
          {loading && !usage ? (
            <div className="flex flex-col gap-4" aria-busy="true">
              <Skeleton className="h-56 w-full rounded-lg" />
            </div>
          ) : loadError && !usage ? (
            <Notice
              tone="negative"
              role="alert"
              title={loadError}
              action={
                <Button type="button" size="xs" variant="outline" onClick={() => void loadOverview()}>
                  重试
                </Button>
              }
            />
          ) : usage ? (
            <AgentsOverviewPanel
              stats={usage.stats}
              source={usage.source}
              loading={loading}
              onRefresh={() => {
                void loadOverview();
                void loadPending();
                void loadRemoteHubState();
              }}
            />
          ) : null}
        </div>
      )}

      {/* 远程和本机待确认请求共用同一个审批页签。 */}
      {tab === "approvals" && (
        <Panel padding="default" data-testid="agents-approvals-panel" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-foreground">待核对请求</h2>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={pendingLoading}
              aria-busy={pendingLoading || undefined}
              onClick={() => void loadPending()}
            >
              <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              刷新
            </Button>
          </div>
          <AgentInboxList
            items={pendingItems}
            remoteItems={remoteApprovals}
            loading={pendingLoading}
            error={pendingError}
            readOnly={usage?.readOnly}
            requirePasskey={Boolean(securityStatus?.require_passkey_for_c_level)}
            onApprove={async (tokenId, reason) => {
              const receipt = await AgentAuth.approvePendingConfirmation(tokenId, reason);
              setAnnouncement(`已批准并落印：${receipt.summary}`);
              await Promise.all([loadPending(), loadOverview()]);
              return receipt;
            }}
            onReject={handleRejectLocal}
            onApproveRemote={handleApproveRemote}
            onRejectRemote={handleRejectRemote}
            onRequestPasskeyStepUp={handlePasskeyStepUp}
          />
        </Panel>
      )}

      {/* Tab 3：值守与收件（远端 Agent 节点 + 4 套财务值守模板 + yst_ 多源收件入口） */}
      {tab === "routines" && (
        <AgentRoutinesSection
          readOnly={usage?.readOnly}
          onAnnounce={setAnnouncement}
          onTokensChanged={() => void loadRemoteHubState()}
        />
      )}

      {/* Tab 4：安全哨兵与接入（Sentinel 配额/网段/紧急总闸 + Stdio / Streamable HTTP 模板） */}
      {tab === "connect" && (
        <div className="flex flex-col gap-4">
          <SecuritySentinelSection
            readOnly={usage?.readOnly}
            subjectLabels={subjectLabels}
            onRequestPasskeyStepUp={handlePasskeyStepUp}
            onFrozen={() => {
              void loadOverview();
              void loadRemoteHubState();
            }}
            onAnnounce={setAnnouncement}
          />
          <AgentsConnectPanel
            hubUrl={getRpcBaseUrl() || undefined}
            onAnnounce={setAnnouncement}
            onGoKeys={() => handleTabChange("keys")}
          />
        </div>
      )}

      <GuestPassDialog
        open={guestDialogOpen}
        onOpenChange={setGuestDialogOpen}
        accounts={accounts}
        hubBaseUrl={getRpcBaseUrl() || undefined}
        onIssue={handleIssueGuestPass}
        onRevoke={async (passId) => {
          await revokeGuestPass(remoteClientOpts(), passId);
          setAnnouncement("已吊销访客通行证");
          void loadRemoteHubState();
        }}
      />
    </div>
  );
}
