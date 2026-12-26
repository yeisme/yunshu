import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  Database,
  FileCheck2,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "@/lib/ink-icons";
import { Activity, Inbox, ShieldOff } from "lucide-react";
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
import { NativeBarChart, type BarDatum } from "@/components/yunshu/charts/NativeSvgCharts";
import {
  AgentInboxDrawer,
  AgentInboxList,
} from "@/components/yunshu/agent/AgentInboxDrawer";
import { AgentWorkspacePanel } from "@/components/yunshu/agent/AgentWorkspacePanel";
import {
  AgentKeyDeck,
  type AgentDeckCardItem,
  type AgentDeckCardStatus,
  type AgentDeckCredentialKind,
  type AgentPermissionScope,
  type NetworkZoneKind,
} from "@/components/yunshu/agent/AgentKeyDeck";
import { AgentRoutinesSection } from "@/components/yunshu/agent/AgentRoutinesSection";
import {
  AgentWorkflowTemplatesCard,
  buildAgentWorkflowTemplates,
  buildRemoteWorkflowTemplates,
} from "@/components/yunshu/agent/AgentWorkflowTemplatesCard";
import {
  GuestPassDialog,
  type CreateGuestPassInput,
  type IssuedGuestPassResult,
} from "@/components/yunshu/agent/GuestPassDialog";
import { SecuritySentinelSection } from "@/components/yunshu/agent/SecuritySentinelSection";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { Notice, Panel, SubNav, type NoticeTone } from "@/components/yunshu/kit";
import {
  AgentAccessSection,
  channelBadgeLabel,
  formatAuditActionLabel,
} from "@/components/yunshu/settings/AgentAccessSection";
import { useWorkspace } from "@/lib/go";
import {
  EVENT_AGENT_HEARTBEAT,
  EVENT_APPROVAL_UPDATED,
  EVENT_SECURITY_ALERT,
  getRpcAccessToken,
  getRpcBaseUrl,
  type ApprovalUpdatedEventPayload,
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
import { useTopbarSubnav, type TopbarSubnavItem } from "@/lib/topbar-slot";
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
  if (tripped) return "tripped";
  const st = status.trim().toLowerCase();
  if (st === "revoked") return "revoked";
  if (st === "expired" || st === "exhausted") return "expired";
  if (st === "paused" || enabled === false) return "paused";
  return "active";
}

function toDeckScopes(scopes?: readonly string[]): AgentPermissionScope[] {
  const out: AgentPermissionScope[] = [];
  for (const s of scopes ?? []) {
    if (s === "R" || s === "D" || s === "C") out.push(s);
  }
  return out.length > 0 ? out : ["R"];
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

export type AttributedAgentActivityItem = AgentActivityItem & {
  audit_id?: string | null;
  key_id?: string | null;
  actor_id?: string | null;
};

function normalizeAuditKeyRef(raw?: string | null): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("key:")) {
    const stripped = trimmed.slice(4).trim();
    return stripped || null;
  }
  return trimmed;
}

function normalizeAuditRefTail(raw?: string | null): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const idx = trimmed.lastIndexOf(":");
  return idx >= 0 ? trimmed.slice(idx + 1).trim() : trimmed;
}

function parseAuditTimeMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * 严格按可验证的钥匙标识（key_id / actor_id）归属单卡审计记录：
 * 1. 若同条记录同时携带两个相互冲突的钥匙标识（如 key_id=A 且 actor_id=key:B），留在全局核查、绝不归属任一卡；
 * 2. 合并 recentActivity 与 auditEvents 时按可靠事件 ID / 语义键去重；
 * 3. 统一按时间倒序排列并截取最近 3 条，绝不按名称猜配或将全局动态串台署给某把钥匙。
 */
export function filterKeyAttributedAudit(
  keyId: string,
  recentActivity?: readonly AttributedAgentActivityItem[],
  auditEvents?: readonly AuditEntry[],
): Array<{ id?: string; action: string; summary: string; occurredAt: string }> {
  const target = normalizeAuditKeyRef(keyId);
  if (!target) return [];

  type Candidate = {
    id?: string;
    action: string;
    summary: string;
    occurredAt: string;
    timeMs: number;
    dedupKeys: string[];
  };

  const merged: Candidate[] = [];
  const seen = new Set<string>();

  const pushUnique = (cand: Candidate) => {
    if (cand.dedupKeys.some((k) => seen.has(k))) return;
    for (const k of cand.dedupKeys) seen.add(k);
    merged.push(cand);
  };

  for (const ev of recentActivity ?? []) {
    const kId = normalizeAuditKeyRef(ev.key_id);
    const aId = normalizeAuditKeyRef(ev.actor_id);
    // 双标识冲突时拒绝归属给任何单卡
    if (kId && aId && kId !== aId) continue;
    const owner = kId ?? aId;
    if (owner !== target) continue;

    const timeMs = parseAuditTimeMs(ev.created_at);
    const refTail = normalizeAuditRefTail(ev.entity_id);
    const eventId = (ev.audit_id ?? "").trim() || (ev.entity_id ?? "").trim() || undefined;
    const dedupKeys: string[] = [];
    if (ev.audit_id?.trim()) dedupKeys.push(`aid:${ev.audit_id.trim()}`);
    if (refTail) dedupKeys.push(`sig:${timeMs}|${ev.action}|${refTail}`);
    else dedupKeys.push(`raw:${timeMs}|${ev.action}|${ev.summary ?? ""}`);

    pushUnique({
      id: eventId,
      action: ev.action,
      summary: ev.summary || ev.action,
      occurredAt: ev.created_at,
      timeMs,
      dedupKeys,
    });
  }

  for (const ev of auditEvents ?? []) {
    const owner = normalizeAuditKeyRef(ev.actor_id);
    if (owner !== target) continue;

    const timeMs = parseAuditTimeMs(ev.occurred_at);
    const firstRef = ev.resource_refs?.[0] ?? "";
    const refTail = normalizeAuditRefTail(firstRef);
    const dedupKeys: string[] = [];
    if (ev.audit_id?.trim()) dedupKeys.push(`aid:${ev.audit_id.trim()}`);
    if (refTail) dedupKeys.push(`sig:${timeMs}|${ev.action}|${refTail}`);
    else dedupKeys.push(`raw:${timeMs}|${ev.action}|${firstRef}`);

    pushUnique({
      id: ev.audit_id || undefined,
      action: ev.action,
      summary: firstRef
        ? `${formatAuditActionLabel(ev.action)} · ${firstRef}`
        : formatAuditActionLabel(ev.action),
      occurredAt: ev.occurred_at,
      timeMs,
      dedupKeys,
    });
  }

  merged.sort((a, b) => b.timeMs - a.timeMs || b.occurredAt.localeCompare(a.occurredAt));

  return merged.slice(0, 3).map(({ id, action, summary, occurredAt }) => ({
    id,
    action,
    summary,
    occurredAt,
  }));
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
  recentActivity?: readonly AttributedAgentActivityItem[];
  auditEvents?: readonly AuditEntry[];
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
    const hasDailyQuota = Boolean(pol && pol.daily_quota > 0);
    items.push({
      id: `key:${key.key_id}`,
      name: key.name,
      kind: toDeckKind(key.channel),
      keyPrefix: key.key_prefix,
      status: toDeckStatus(key.status, key.enabled, pol?.tripped),
      scopes: toDeckScopes(key.scopes),
      online: onlineKeyIds.has(key.key_id),
      lastSeenAt: key.last_used_at ?? null,
      quotaUsed: hasDailyQuota ? pol!.daily_used : undefined,
      quotaLimit: hasDailyQuota ? pol!.daily_quota : null,
      totalUses: !hasDailyQuota ? key.use_count : undefined,
      expiresAt: key.expires_at ?? null,
      allowedTools: key.allowed_tools,
      allowedCommands: key.allowed_commands,
      allowedAccounts: resolveAccounts(key.account_ids),
      allowedZones: pol?.allowed_zones ? toNetworkZones(pol.allowed_zones) : ["loopback"],
      recentAudit: filterKeyAttributedAudit(key.key_id, params.recentActivity, params.auditEvents),
      stampedAt: formatStampArc(key.revoked_at || key.expires_at),
      readOnly: params.readOnly,
    });
  }

  for (const tok of params.ingressTokens ?? []) {
    const scopes: AgentPermissionScope[] = tok.scopes.includes("capture:confirm")
      ? ["D", "C"]
      : tok.scopes.includes("capture:pending")
        ? ["D"]
        : ["R"];
    items.push({
      id: `ingress:${tok.token_id}`,
      name: tok.label,
      kind: "ingress",
      keyPrefix: `yst_…${tok.token_id.slice(-4)}`,
      status: toDeckStatus(tok.status),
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

      {/* 4 个核心 KPI 卡 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="agents-kpi-grid">
        <Panel padding="compact" className="flex flex-col justify-between gap-2.5" data-testid="agents-kpi-keys">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">活跃连接密钥</span>
            <span className="ys-icon-plate flex size-7 items-center justify-center bg-primary/10 text-primary">
              <KeyRound className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="num text-3xl leading-none font-semibold tracking-tight text-foreground">
              {stats.active_keys}
            </span>
            <span className="text-xs text-muted-foreground">把启用中</span>
          </div>
          <p className="num text-2xs text-muted-foreground">
            暂停 {stats.paused_keys} · 吊销 {stats.revoked_keys}
          </p>
        </Panel>

        <Panel padding="compact" className="flex flex-col justify-between gap-2.5" data-testid="agents-kpi-writes">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">近 7 日 Agent 写入</span>
            <span className="ys-icon-plate flex size-7 items-center justify-center bg-muted text-foreground">
              <Activity className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="num text-3xl leading-none font-semibold tracking-tight text-foreground">
              {stats.entries_written_7d}
            </span>
            <span className="text-xs text-muted-foreground">笔账目</span>
          </div>
          <p className="num text-2xs text-muted-foreground">
            近 7 日累计调用 {stats.total_calls_7d} 次
          </p>
        </Panel>

        <Panel padding="compact" className="flex flex-col justify-between gap-2.5" data-testid="agents-kpi-pending">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">待人类审阅队列</span>
            <span
              className={cn(
                "ys-icon-plate flex size-7 items-center justify-center",
                stats.pending_review_count > 0
                  ? "bg-warning-bg text-warning"
                  : "bg-muted text-muted-foreground",
              )}
            >
              <Inbox className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span
                className={cn(
                  "num text-3xl leading-none font-semibold tracking-tight",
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
          <p className="text-2xs text-muted-foreground">
            Agent 提交的敏感变更需人工核对。
          </p>
        </Panel>

        <Panel padding="compact" className="flex flex-col justify-between gap-2.5" data-testid="agents-kpi-killswitch">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">全局安全熔断状态</span>
            <span
              className={cn(
                "ys-icon-plate flex size-7 items-center justify-center",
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
          <p className="text-2xs text-muted-foreground">
            MCP 鉴权{stats.require_mcp_key ? "强制" : "默认"} · CLI 鉴权
            {stats.require_cli_key ? "强制" : "可选"}
          </p>
        </Panel>
      </div>

      {/* 14 日 Agent 写入趋势柱状图 */}
      <Panel className="flex flex-col gap-3" data-testid="agents-14d-chart-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">近 14 日 Agent 写入与调用趋势</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              按北京时间统计每日 MCP / CLI 写入笔数与调用次数。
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
            <Badge variant="outline" className="text-2xs">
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
      </Panel>

      {/* 下半部：按密钥活动表 + 最近写入审计轨迹 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Panel className="flex min-w-0 flex-col gap-3" data-testid="agents-by-key-table">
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
                          <Badge variant="outline" className="text-2xs">
                            {channelBadgeLabel(row.channel)}
                          </Badge>
                          <Badge variant="outline" className={cn("text-2xs", st.className)}>
                            {st.label}
                          </Badge>
                        </div>
                      </div>
                      <div className="num flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-2xs text-muted-foreground">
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
                    <tr className="border-b border-border text-2xs text-muted-foreground">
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
                            <Badge variant="outline" className="text-2xs">
                              {channelBadgeLabel(row.channel)}
                            </Badge>
                          </td>
                          <td className="px-1.5 py-2.5 whitespace-nowrap">
                            <Badge variant="outline" className={cn("text-2xs", st.className)}>
                              {st.label}
                            </Badge>
                          </td>
                          <td className="num px-1.5 py-2.5 text-right text-foreground whitespace-nowrap">{row.calls}</td>
                          <td className="num px-1.5 py-2.5 text-right font-medium text-foreground whitespace-nowrap">
                            {row.entries_written}
                          </td>
                          <td className="num py-2.5 pl-2 text-right text-2xs text-muted-foreground whitespace-nowrap">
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
        </Panel>

        <Panel className="flex min-w-0 flex-col gap-3" data-testid="agents-recent-activity">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clock className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <h3 className="text-sm font-semibold text-foreground">全局近期动态 · 写入与操作审计</h3>
            </div>
            <span className="num text-2xs text-muted-foreground">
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
  onOpenInbox,
  onGoKeys,
  pendingCount = 0,
  hubUrl,
}: {
  onAnnounce?: (msg: string) => void;
  onOpenInbox?: () => void;
  onGoKeys?: () => void;
  pendingCount?: number;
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
                  <Badge variant="secondary" className="num text-2xs">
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
      </Panel>
    </div>
  );
}

/**
 * UI-SYSTEM-V3 §7「Agent 与连接」器物台控制中心（#/agents）：
 * 1. 顶部 Notice（实时汇总在线远端 Agent、待落印审批笺、哨兵/Kill Switch 态势）
 * 2. 主角器物 Hero：AgentKeyDeck（横幅珐琅钥匙卡组，统一 Agent Key / 收件令牌 / 访客通行证）+ 7 日精简数字带
 * 3. SubNav 四段切换（≥ lg 顶栏插槽同步）：钥匙与通行证 (keys) / 审批笺叠 (approvals) / 值守与收件 (routines) / 安全哨兵与接入 (connect)
 * 4. 完整兼容历史 hash（tab=overview|keys|connect 及 approvals|routines）与既有 data-testid
 */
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
  const [topbarSlotMounted, setTopbarSlotMounted] = useState(false);
  const [deckPref, setDeckPref] = useState<boolean | null>(() => readAgentsDeckPref());
  const [createKeyTriggerSeq, setCreateKeyTriggerSeq] = useState(0);
  const [usage, setUsage] = useState<AgentUsageLoadResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [inboxOpen, setInboxOpen] = useState(false);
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
  const [keyAuditEvents, setKeyAuditEvents] = useState<AuditEntry[]>([]);
  const [busyDeckCardId, setBusyDeckCardId] = useState<string | null>(null);

  const keysContainerRef = useRef<HTMLDivElement | null>(null);
  const pendingCreateTriggerRef = useRef(false);

  const remoteClientOpts = useCallback(
    () => ({
      baseUrl: getRpcBaseUrl(),
      accessToken: getRpcAccessToken(),
    }),
    [],
  );

  const loadPending = useCallback(async () => {
    setPendingLoading(true);
    setPendingError(null);
    try {
      const [localRes, remoteRes] = await Promise.allSettled([
        AgentAuth.listPendingConfirmations(),
        listApprovals(remoteClientOpts(), { state: "pending", limit: 50 }),
      ]);
      const nextLocal = localRes.status === "fulfilled" ? (localRes.value ?? []) : [];
      const nextRemote =
        remoteRes.status === "fulfilled" ? (remoteRes.value.approvals ?? []) : [];
      setPendingItems(nextLocal);
      setRemoteApprovals(nextRemote);
      if (localRes.status === "rejected" && remoteRes.status === "rejected") {
        setPendingError(formatUserError(localRes.reason, "读取待确认请求").inlineText);
      }
      const total =
        nextLocal.filter((i) => i.state === "pending").length +
        nextRemote.filter((r) => r.state === "pending").length;
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent<ApprovalUpdatedEventPayload>(EVENT_APPROVAL_UPDATED, {
            detail: { kind: "decided", pending_count: total },
          }),
        );
      }
    } catch (err) {
      setPendingError(formatUserError(err, "读取待确认请求").inlineText);
    } finally {
      setPendingLoading(false);
    }
  }, [remoteClientOpts]);

  const loadRemoteHubState = useCallback(async () => {
    const opts = remoteClientOpts();
    const [nodesRes, ingressRes, guestsRes, secStatusRes, secPolRes, accRes, auditRes] =
      await Promise.allSettled([
        listAgentNodes(opts),
        listIngressTokens(opts),
        listGuestPasses(opts),
        getSecurityStatus(opts),
        listSecurityPolicies(opts),
        Accounts.listAccounts({ limit: 200 }),
        Audit.listEvents({ limit: 80 }),
      ]);
    if (nodesRes.status === "fulfilled") setRemoteNodes(nodesRes.value.nodes ?? []);
    if (ingressRes.status === "fulfilled") setIngressTokens(ingressRes.value.tokens ?? []);
    if (guestsRes.status === "fulfilled") setGuestPasses(guestsRes.value.passes ?? []);
    if (secStatusRes.status === "fulfilled") setSecurityStatus(secStatusRes.value);
    if (secPolRes.status === "fulfilled") setSecurityPolicies(secPolRes.value.policies ?? []);
    if (accRes.status === "fulfilled") setAccounts(accRes.value.items ?? []);
    if (auditRes.status === "fulfilled") setKeyAuditEvents(auditRes.value.items ?? []);
  }, [remoteClientOpts]);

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
    const onApprovalEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<ApprovalUpdatedEventPayload | undefined>).detail;
      // 忽略本组件自己回写的 pending_count 同步事件，避免递归刷新
      if (detail && typeof detail.pending_count === "number") return;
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

  const subnavItems = useMemo<readonly TopbarSubnavItem[]>(
    () => [
      { id: "keys", label: "钥匙", icon: KeyRound, testId: "agents-tab-keys" },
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
        auditEvents: keyAuditEvents,
        accountNames,
        readOnly: usage?.readOnly,
      }),
    [
      usage?.vaultKeys,
      usage?.stats.recent_activity,
      usage?.readOnly,
      keyAuditEvents,
      ingressTokens,
      guestPasses,
      remoteNodes,
      securityPolicies,
      accountNames,
    ],
  );

  const onlineAgentsCount = useMemo(() => {
    const fromNodes = remoteNodes.filter((n) => n.status === "online" || n.status === "busy").length;
    return Math.max(fromNodes, securityStatus?.online_agents ?? 0);
  }, [remoteNodes, securityStatus?.online_agents]);

  const killSwitchActive = Boolean(usage?.stats.kill_switch || securityStatus?.kill_switch);
  const trippedCount = securityStatus?.tripped_keys ?? 0;
  const activeKeysCount = usage?.stats.active_keys ?? 0;
  const hasActionableNotice = killSwitchActive || pendingBadgeCount > 0 || trippedCount > 0;
  const hasActiveKeys = activeKeysCount > 0 || deckItems.length > 0;
  const deckExpanded = deckPref !== null ? deckPref : (defaultDeckExpanded ?? hasActiveKeys);

  const toggleDeckExpanded = useCallback((next: boolean) => {
    setDeckPref(next);
    writeAgentsDeckPref(next);
  }, []);

  const topNotice = useMemo<{ tone: NoticeTone; title: string; points: string[] } | null>(() => {
    if (!hasActionableNotice) return null;
    const points = [
      `在线远端 Agent ${onlineAgentsCount}`,
      `待落印审批 ${pendingBadgeCount}`,
      `活跃密钥 ${activeKeysCount}`,
    ];
    if (killSwitchActive) {
      return {
        tone: "negative",
        title: "安全熔断总闸已激活，所有外部 Agent 与远程调用已被拦截",
        points,
      };
    }
    if (pendingBadgeCount > 0) {
      return {
        tone: "warning",
        title: `有 ${pendingBadgeCount} 份待落印审批笺等待核对，确认前不会落账`,
        points,
      };
    }
    return {
      tone: "warning",
      title: `安全哨兵已自动熔断 ${trippedCount} 把异常密钥，请在安全区核查`,
      points,
    };
  }, [hasActionableNotice, killSwitchActive, onlineAgentsCount, pendingBadgeCount, trippedCount, activeKeysCount]);

  const handleCopyDeckConfig = useCallback(
    async (item: AgentDeckCardItem) => {
      const hubOrigin = getRpcBaseUrl() || undefined;
      const remoteTemplates = buildRemoteWorkflowTemplates({ hubUrl: hubOrigin });
      const text =
        item.kind === "cli"
          ? remoteTemplates[3]!.snippet
          : item.kind === "ingress"
            ? remoteTemplates[2]!.snippet
            : remoteTemplates[0]!.snippet;
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          setAnnouncement(`已复制「${item.name}」的远程接入配置模板`);
        }
      } catch {
        // ignore clipboard failure
      }
    },
    [],
  );

  const handleRevokeDeckItem = useCallback(
    async (item: AgentDeckCardItem) => {
      if (item.id.startsWith("ingress:")) {
        const tokenId = item.id.slice("ingress:".length);
        setBusyDeckCardId(item.id);
        try {
          await revokeIngressToken(remoteClientOpts(), tokenId);
          setAnnouncement(`已吊销收件令牌「${item.name}」`);
          await loadRemoteHubState();
        } finally {
          setBusyDeckCardId(null);
        }
        return;
      }
      if (item.id.startsWith("guest:")) {
        const passId = item.id.slice("guest:".length);
        setBusyDeckCardId(item.id);
        try {
          await revokeGuestPass(remoteClientOpts(), passId);
          setAnnouncement(`已吊销访客通行证「${item.name}」`);
          await loadRemoteHubState();
        } finally {
          setBusyDeckCardId(null);
        }
        return;
      }
      handleTabChange("keys");
      keysContainerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    },
    [remoteClientOpts, loadRemoteHubState, handleTabChange],
  );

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
  const calls7d = usage?.stats.total_calls_7d ?? 0;
  const writes7d = usage?.stats.entries_written_7d ?? 0;

  const quietStatusPill = !hasActionableNotice ? (
    <span
      data-testid="agents-hub-status-pill"
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border-hairline bg-muted/40 px-2 py-0.5 text-2xs font-medium text-muted-foreground"
    >
      <span className="size-1.5 rounded-full bg-positive" aria-hidden="true" />
      {onlineAgentsCount > 0 ? `运行正常 · 在线 ${onlineAgentsCount}` : "运行正常"}
    </span>
  ) : null;

  return (
    <div className="flex flex-col gap-4 max-md:pb-16" data-testid="agents-hub-page">
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>

      {/* ① 按需态势 Notice：仅存在待处理风险或审批时呈现，正常态不占顶栏通栏 */}
      {topNotice && (
        <Notice
          tone={topNotice.tone}
          role={killSwitchActive ? "alert" : "status"}
          title={topNotice.title}
          points={topNotice.points}
          testId="agents-hub-status-notice"
          dismissible={!killSwitchActive}
          dismissKey={
            killSwitchActive
              ? undefined
              : `agents-hub-notice-${pendingBadgeCount}-${trippedCount}`
          }
          action={
            pendingBadgeCount > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => handleTabChange("approvals")}
              >
                前往落印
              </Button>
            ) : trippedCount > 0 && !killSwitchActive ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => handleTabChange("connect")}
              >
                查看安全
              </Button>
            ) : undefined
          }
        />
      )}

      {/* ② 可折叠钥匙卡组 Hero：默认有密钥时展开 3D 珐琅钥匙卡组，0 密钥时收起为单行摘要条 */}
      {deckExpanded ? (
        <Panel padding="default" data-testid="agents-hub-hero" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline pb-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <KeyRound className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <span className="text-xs font-medium text-foreground">钥匙卡组</span>
              <span className="num text-2xs text-muted-foreground">
                {deckItems.length > 0 ? `${deckItems.length} 张` : "暂无钥匙卡"}
              </span>
              {quietStatusPill}
            </div>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="agents-deck-toggle"
              aria-expanded={true}
              onClick={() => toggleDeckExpanded(false)}
              className="text-muted-foreground hover:text-foreground"
            >
              收起卡组
              <ChevronUp className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>

          <AgentKeyDeck
            items={deckItems}
            busyCardId={busyDeckCardId}
            onCreateKey={triggerCreateKeyEvent}
            onCreateGuestPass={() => setGuestDialogOpen(true)}
            onCopyConfig={(item) => void handleCopyDeckConfig(item)}
            onToggleEnabled={() => {
              handleTabChange("keys");
              keysContainerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }}
            onRotate={() => {
              handleTabChange("keys");
              keysContainerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }}
            onRevoke={(item) => void handleRevokeDeckItem(item)}
          />

          <div
            className="grid grid-cols-2 divide-x divide-border-hairline border-t border-border-hairline pt-3 sm:grid-cols-4"
            data-testid="agents-hero-numeric-strip"
          >
            <div className="flex flex-col gap-0.5 px-2 first:pl-0 max-sm:pb-2.5">
              <span className="text-2xs text-muted-foreground">活跃钥匙卡</span>
              <span className="num text-xl font-semibold text-foreground">{activeKeysCount}</span>
              <span className="text-2xs text-muted-foreground">本机与远端启用</span>
            </div>
            <div className="flex flex-col gap-0.5 px-3 max-sm:pb-2.5">
              <span className="text-2xs text-muted-foreground">近 7 日调用</span>
              <span className="num text-xl font-semibold text-foreground">{calls7d}</span>
              <span className="text-2xs text-muted-foreground">全通道汇总</span>
            </div>
            <div className="flex flex-col gap-0.5 px-3 max-sm:border-t max-sm:border-border-hairline max-sm:border-l-0 max-sm:pt-2.5 max-sm:pl-0">
              <span className="text-2xs text-muted-foreground">近 7 日写入</span>
              <span className="num text-xl font-semibold text-foreground">{writes7d}</span>
              <span className="text-2xs text-muted-foreground">全通道汇总</span>
            </div>
            <button
              type="button"
              data-testid="agents-hero-approvals-btn"
              onClick={() => handleTabChange("approvals")}
              className="group flex cursor-pointer flex-col gap-0.5 rounded-md px-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-sm:border-t max-sm:border-border-hairline max-sm:pt-2.5"
            >
              <span className="flex items-center justify-between gap-1 text-2xs text-muted-foreground">
                <span>待落印审批</span>
                {pendingBadgeCount > 0 && (
                  <span className="font-medium text-warning group-hover:underline">待落印签 →</span>
                )}
              </span>
              <span
                className={cn(
                  "num text-xl font-semibold",
                  pendingBadgeCount > 0 ? "text-warning" : "text-foreground",
                )}
              >
                {pendingBadgeCount}
              </span>
              <span className="text-2xs text-muted-foreground">确认前不落账</span>
            </button>
          </div>
        </Panel>
      ) : (
        <Panel
          padding="compact"
          data-testid="agents-hub-hero"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            {quietStatusPill}
            <div
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
              data-testid="agents-hero-numeric-strip"
            >
              <span className="inline-flex items-baseline gap-1">
                <span>活跃密钥</span>
                <span className="num font-semibold text-foreground">{activeKeysCount}</span>
              </span>
              <span className="text-border" aria-hidden="true">·</span>
              <span className="inline-flex items-baseline gap-1">
                <span>近 7 日调用</span>
                <span className="num font-semibold text-foreground">{calls7d}</span>
              </span>
              <span className="text-border" aria-hidden="true">·</span>
              <span className="inline-flex items-baseline gap-1">
                <span>近 7 日写入</span>
                <span className="num font-semibold text-foreground">{writes7d}</span>
              </span>
              <span className="text-border" aria-hidden="true">·</span>
              <span className="inline-flex items-baseline gap-1">
                <span>待落印审批</span>
                <span
                  className={cn(
                    "num font-semibold",
                    pendingBadgeCount > 0 ? "text-warning" : "text-foreground",
                  )}
                >
                  {pendingBadgeCount}
                </span>
              </span>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="default"
              data-testid="agents-collapsed-create-key-btn"
              onClick={triggerCreateKeyEvent}
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              创建钥匙卡
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="agents-collapsed-guest-btn"
              onClick={() => setGuestDialogOpen(true)}
            >
              访客通行证
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="agents-deck-toggle"
              aria-expanded={false}
              onClick={() => toggleDeckExpanded(true)}
              className="text-muted-foreground hover:text-foreground"
            >
              展开钥匙卡组
              <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        </Panel>
      )}

      {/* ③ V3 §7 二级切换 SubNav（窄屏或独立挂载时内联展示，桌面端同步至 56px 顶栏插槽） */}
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
              <Badge variant="secondary" className="num text-2xs">
                {pendingBadgeCount}
              </Badge>
            )}
          </Button>
        </div>
      )}

      {tab === "workspace" && (
        <AgentWorkspacePanel
          pendingCount={pendingBadgeCount}
          onOpenInbox={openInbox}
          onAnnounce={setAnnouncement}
        />
      )}

      {/* Tab 1：钥匙与通行证（密钥保险箱 + 14 日运行监控） */}
      {tab === "keys" && (
        <div ref={keysContainerRef} className="flex flex-col gap-4" data-testid="agents-keys-panel">
          <Panel padding="default">
            <AgentAccessSection onAnnounce={setAnnouncement} />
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
              onOpenInbox={openInbox}
              onGoKeys={() => keysContainerRef.current?.scrollIntoView({ behavior: "smooth" })}
              onTriggerCreateKey={triggerCreateKeyEvent}
              onRefresh={() => {
                void loadOverview();
                void loadPending();
                void loadRemoteHubState();
              }}
            />
          ) : null}
        </div>
      )}

      {/* Tab 2：纸质审批笺叠（远程 C 级落印审批 + 本机确认队列） */}
      {tab === "approvals" && (
        <Panel padding="default" data-testid="agents-approvals-panel" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-foreground">纸质审批笺叠</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                外部 MCP / CLI 提交的 C 级操作须经主人核对差异并落印批准，绝不自签确认令牌。
              </p>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={pendingLoading}
              aria-busy={pendingLoading || undefined}
              onClick={() => void loadPending()}
            >
              <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              刷新笺叠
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
            onOpenInbox={() => handleTabChange("approvals")}
            onGoKeys={() => handleTabChange("keys")}
            pendingCount={pendingBadgeCount}
          />
        </div>
      )}

      {/* ④ 浮层：纸质审批笺叠抽屉 + 限时访客通行证弹窗 */}
      <AgentInboxDrawer
        open={inboxOpen}
        onOpenChange={setInboxOpen}
        items={pendingItems}
        remoteItems={remoteApprovals}
        loading={pendingLoading}
        error={pendingError}
        readOnly={usage?.readOnly}
        requirePasskey={Boolean(securityStatus?.require_passkey_for_c_level)}
        onRefresh={() => void loadPending()}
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
