import "@/styles/remote-v3.css";
import { StationeryPrint } from "@/components/yunshu/StationeryPrint";
import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import {
  Ban,
  ChevronDown,
  Clock,
  Copy,
  FileUp,
  Globe,
  History,
  KeyRound,
  Pause,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Terminal,
  Ticket,
  Wallet,
} from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import { SubNav, formatList, type SubNavOption } from "@/components/yunshu/kit";
import {
  FlipCard,
  GhostDeck,
  ObjectDeck,
  ObjectSurface,
  Stamp,
  createScrubChannel,
} from "@/components/yunshu/objects";
import { cn } from "@/lib/utils";

export type AgentDeckCredentialKind = "mcp" | "cli" | "both" | "ingress" | "guest_pass";

export type AgentDeckCardStatus = "active" | "paused" | "revoked" | "tripped" | "expired";

export type NetworkZoneKind = "loopback" | "lan" | "tailscale" | "public";

export type AgentPermissionScope = "R" | "D" | "C";

export type AgentDeckFilterKind = "all" | AgentDeckCredentialKind;

export type AgentKeyStampText = "已暂停" | "已吊销" | "已熔断" | "已过期";

export interface AgentDeckAuditLine {
  id?: string;
  action: string;
  summary?: string;
  occurredAt: string;
}

export interface AgentDeckCardItem {
  id: string;
  name: string;
  kind: AgentDeckCredentialKind;
  /** 脱敏前缀或尾号，例如 "ys_mcp_…7a9c" */
  keyPrefix?: string;
  status: AgentDeckCardStatus;
  /** R / D / C 权限级别 */
  scopes: readonly AgentPermissionScope[];
  /** 远端在线心跳（静态实心/空心点，绝不呼吸发光） */
  online?: boolean;
  /** 最近活跃时间戳 */
  lastSeenAt?: string | null;
  /** 今日已用与上限配额（用于细进度刻度） */
  quotaUsed?: number;
  quotaLimit?: number | null;
  /** 本地密钥累计调用次数（缺单日配额统计时使用，绝不误标为今日） */
  totalUses?: number;
  /** 到期时间 ISO 字符串；null / undefined 表示永不过期 */
  expiresAt?: string | null;
  /** 访客通行证访问次数与上限（可选） */
  usesUsed?: number;
  maxUses?: number | null;
  /** 背面权限边界 */
  allowedTools?: readonly string[];
  allowedCommands?: readonly string[];
  allowedAccounts?: readonly string[];
  allowedZones?: readonly NetworkZoneKind[];
  /** 最近审计记录（背面最多显示 3 条） */
  recentAudit?: readonly AgentDeckAuditLine[];
  /** 落印上弧事实日期，例如 "12.17" */
  stampedAt?: string | null;
  /** 仅本会话刚切换为非活跃状态时为 true，触发朱砂落印 */
  justStamped?: boolean;
  /** 只读账本模式下禁用变更动作 */
  readOnly?: boolean;
}

export interface AgentKeyDeckProps {
  items: readonly AgentDeckCardItem[];
  /** 受控当前选中卡片 ID（可选） */
  selectedId?: string | null;
  onSelectChange?: (item: AgentDeckCardItem, index: number) => void;
  /** 初始类型筛选，默认 "all" */
  defaultFilter?: AgentDeckFilterKind;
  /** 当凭证数 ≥ 2 时展示顶部类型筛选条（默认 true） */
  showFilter?: boolean;
  onCreateKey?: () => void;
  onCreateGuestPass?: () => void;
  onToggleEnabled?: (item: AgentDeckCardItem) => void;
  onRotate?: (item: AgentDeckCardItem) => void;
  onRevoke?: (item: AgentDeckCardItem) => void;
  onCopyConfig?: (item: AgentDeckCardItem) => void;
  /** 正在执行异步操作的卡片 ID（用于按钮 aria-busy 态） */
  busyCardId?: string | null;
  /** 用于单测确定性计算到期文案 */
  now?: Date;
  className?: string;
  testId?: string;
}

/** UI-SYSTEM-V3 珐琅色相纪律：只给色相，明度由主题 token 锁死 */
export const CREDENTIAL_KIND_HUE: Record<AgentDeckCredentialKind, number> = {
  mcp: 245,
  cli: 198,
  both: 278,
  ingress: 156,
  guest_pass: 38,
};

const CREDENTIAL_KIND_META: Record<AgentDeckCredentialKind, { label: string; icon: typeof KeyRound }> = {
  mcp: { label: "MCP", icon: Plug },
  cli: { label: "CLI", icon: Terminal },
  both: { label: "MCP + CLI", icon: KeyRound },
  ingress: { label: "收件令牌", icon: FileUp },
  guest_pass: { label: "访客通行证", icon: Ticket },
};

const NETWORK_ZONE_LABEL: Record<NetworkZoneKind, string> = {
  loopback: "本机",
  lan: "局域网",
  tailscale: "Tailscale",
  public: "公网",
};

const ALL_SCOPES: readonly AgentPermissionScope[] = ["R", "D", "C"] as const;

export function sanitizeDeckText(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
}

export function resolveCredentialHue(kind: AgentDeckCredentialKind): number {
  return CREDENTIAL_KIND_HUE[kind];
}

export function credentialKindLabel(kind: AgentDeckCredentialKind): string {
  return CREDENTIAL_KIND_META[kind].label;
}

export function statusStampLabel(status: AgentDeckCardStatus): AgentKeyStampText | null {
  switch (status) {
    case "paused":
      return "已暂停";
    case "revoked":
      return "已吊销";
    case "tripped":
      return "已熔断";
    case "expired":
      return "已过期";
    default:
      return null;
  }
}

export function formatNetworkZones(zones?: readonly NetworkZoneKind[]): string {
  if (!zones || zones.length === 0) return "仅本机";
  return formatList(
    zones.map((z) => NETWORK_ZONE_LABEL[z] ?? z),
    { max: 4, unit: "个网段" },
  );
}

export function formatPermissionBoundary(item: AgentDeckCardItem): { label: string; value: string } {
  if (item.kind === "guest_pass") {
    const acc = item.allowedAccounts?.length
      ? formatList(item.allowedAccounts, { max: 3, unit: "个账户" })
      : "全部账户（只读）";
    return { label: "可见账户", value: acc };
  }
  if (item.kind === "ingress") {
    return {
      label: "写入边界",
      value: item.allowedAccounts?.length
        ? `仅草稿 · ${formatList(item.allowedAccounts, { max: 2, unit: "个账户" })}`
        : "仅待确认草稿",
    };
  }
  if (item.kind === "cli") {
    return {
      label: "允许命令",
      value: item.allowedCommands?.length
        ? formatList(item.allowedCommands, { max: 3, unit: "条命令" })
        : "按权限级放行",
    };
  }
  if (item.kind === "mcp") {
    return {
      label: "允许工具",
      value: item.allowedTools?.length
        ? formatList(item.allowedTools, { max: 3, unit: "个工具" })
        : "按权限级放行",
    };
  }
  const merged = [...(item.allowedTools ?? []), ...(item.allowedCommands ?? [])];
  return {
    label: "工具与命令",
    value: merged.length > 0 ? formatList(merged, { max: 3, unit: "项" }) : "按权限级放行",
  };
}

export function formatAccountsBoundary(accounts?: readonly string[]): string {
  if (!accounts || accounts.length === 0) return "全部账户";
  return formatList(accounts, { max: 3, unit: "个账户" });
}

export function formatExpiryNote(expiresAt?: string | null, now: Date = new Date()): string {
  if (!expiresAt) return "永不过期";
  const target = new Date(expiresAt);
  if (!Number.isFinite(target.getTime())) return "到期未知";
  const diffMs = target.getTime() - now.getTime();
  if (diffMs <= 0) return "已过期";
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours < 24) return `${hours} 小时后到期`;
  const days = Math.ceil(diffMs / 86_400_000);
  return `${days} 天后到期`;
}

export function formatPermissionTokens(item: AgentDeckCardItem): {
  label: string;
  tokens: string[];
  overflowCount: number;
  fallbackText: string;
} {
  if (item.kind === "guest_pass") {
    const acc = item.allowedAccounts ?? [];
    return {
      label: "可见账户",
      tokens: acc.slice(0, 3),
      overflowCount: Math.max(0, acc.length - 3),
      fallbackText: "全部账户（只读）",
    };
  }
  if (item.kind === "ingress") {
    const acc = item.allowedAccounts ?? [];
    return {
      label: "写入边界",
      tokens: acc.length > 0 ? ["仅草稿", ...acc.slice(0, 2)] : ["仅待确认草稿"],
      overflowCount: Math.max(0, acc.length - 2),
      fallbackText: "仅待确认草稿",
    };
  }
  if (item.kind === "cli") {
    const cmds = item.allowedCommands ?? [];
    return {
      label: "允许命令",
      tokens: cmds.slice(0, 3),
      overflowCount: Math.max(0, cmds.length - 3),
      fallbackText: "按权限级放行",
    };
  }
  if (item.kind === "mcp") {
    const tools = item.allowedTools ?? [];
    return {
      label: "允许工具",
      tokens: tools.slice(0, 3),
      overflowCount: Math.max(0, tools.length - 3),
      fallbackText: "按权限级放行",
    };
  }
  const merged = [...(item.allowedTools ?? []), ...(item.allowedCommands ?? [])];
  return {
    label: "工具与命令",
    tokens: merged.slice(0, 3),
    overflowCount: Math.max(0, merged.length - 3),
    fallbackText: "按权限级放行",
  };
}

export function formatAuditActionBadge(action: string): string {
  const clean = sanitizeDeckText(action).trim();
  const lower = clean.toLowerCase();
  if (lower.includes("record") || lower.includes("propose")) return "写入草稿";
  if (lower.includes("draft") || lower.includes("capture")) return "提草稿";
  if (lower.includes("attach") || lower.includes("upload") || lower.includes("evidence")) return "附凭证";
  if (lower.includes("confirm") || lower.includes("approve") || lower.includes("write") || lower.includes("add") || lower.includes("create") || lower.includes("update")) return "写入";
  if (lower.includes("delete") || lower.includes("remove")) return "删除";
  if (lower.includes("query") || lower.includes("list") || lower.includes("read") || lower.includes("get") || lower.includes("search")) return "查询";
  if (lower.includes("report") || lower.includes("summary") || lower.includes("forecast")) return "报表";
  if (lower.includes("rotate") || lower.includes("revoke") || lower.includes("policy") || lower.includes("issue")) return "密钥";
  return "操作";
}

export function computeQuotaScale(item: AgentDeckCardItem): {
  ratio: number;
  bounded: boolean;
  label: string;
  tone: "normal" | "warning" | "negative";
} {
  if (item.kind === "guest_pass" && item.maxUses != null && item.maxUses > 0) {
    const used = Math.max(0, Math.round(item.usesUsed ?? 0));
    const limit = Math.max(1, Math.round(item.maxUses));
    const ratio = Math.min(1, used / limit);
    return {
      ratio,
      bounded: true,
      label: `访问 ${used} / ${limit} 次`,
      tone: ratio >= 1 ? "negative" : ratio >= 0.8 ? "warning" : "normal",
    };
  }
  if (item.quotaLimit == null || item.quotaLimit <= 0) {
    if (item.totalUses != null && Number.isFinite(item.totalUses)) {
      const total = Math.max(0, Math.round(item.totalUses));
      return {
        ratio: 0,
        bounded: false,
        label: `累计 ${total} 次 · 不限额`,
        tone: "normal",
      };
    }
    if (item.quotaUsed != null && Number.isFinite(item.quotaUsed)) {
      const used = Math.max(0, Math.round(item.quotaUsed));
      return {
        ratio: 0,
        bounded: false,
        label: `今日 ${used} 次 · 不限额`,
        tone: "normal",
      };
    }
    return {
      ratio: 0,
      bounded: false,
      label: "不限额",
      tone: "normal",
    };
  }
  const used = Math.max(0, Math.round(item.quotaUsed ?? 0));
  const limit = Math.max(1, Math.round(item.quotaLimit));
  const ratio = Math.min(1, used / limit);
  return {
    ratio,
    bounded: true,
    label: `今日 ${used} / ${limit}`,
    tone: ratio >= 1 ? "negative" : ratio >= 0.8 ? "warning" : "normal",
  };
}

function formatAuditShortTime(iso: string): string {
  const dt = new Date(iso);
  if (!Number.isFinite(dt.getTime())) return iso.slice(0, 10) || "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export interface AgentKeyCardFrontProps {
  item: AgentDeckCardItem;
  center: boolean;
  now?: Date;
}

/** 珐琅钥匙卡正面：名称、类型标签、R/D/C 刻度、静态心跳、今日配额细刻度、到期注记与朱砂落印 */
export function AgentKeyCardFront({ item, center, now }: AgentKeyCardFrontProps) {
  const kindMeta = CREDENTIAL_KIND_META[item.kind];
  const KindIcon = kindMeta.icon;
  const hue = resolveCredentialHue(item.kind);
  const stamp = statusStampLabel(item.status);
  const inactive = item.status !== "active";
  const quota = computeQuotaScale(item);
  const expiryText = formatExpiryNote(item.expiresAt, now);
  const cleanName = sanitizeDeckText(item.name || "未命名钥匙卡");
  const isOnline = Boolean(item.online && item.status === "active");

  return (
    <ObjectSurface
      material="enamel"
      hue={hue}
      data-testid={center ? "agent-key-card-front" : undefined}
      data-card-kind={item.kind}
      data-card-status={item.status}
      data-inactive={inactive ? "true" : undefined}
      className="ys-key-card flex size-full flex-col justify-between p-4 text-left"
    >
      <span className="ys-key-card-body relative z-1 flex size-full flex-col justify-between gap-2">
        {/* 顶行：图标 + 简洁名称 + 渠道徽标 + 静态心跳 */}
        <span className="flex min-w-0 items-start justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2">
            <KindIcon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="min-w-0 truncate text-sm font-semibold tracking-tight">
              <bdi>{cleanName}</bdi>
            </span>
          </span>
          <span className="ys-key-chip shrink-0">
            <span
              className="ys-key-heartbeat"
              data-online={isOnline ? "true" : "false"}
              aria-hidden="true"
            />
            <span>{kindMeta.label}</span>
            <span className="sr-only">{isOnline ? "在线" : "离线"}</span>
          </span>
        </span>

        {/* 中行：R / D / C 权限刻度 + 脱敏前缀（未授予档清晰虚线框+斜刻线） */}
        <span className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1" aria-label={`权限 ${formatList(item.scopes, { max: 3 })}`}>
            {ALL_SCOPES.map((sc) => {
              const granted = item.scopes.includes(sc);
              return (
                <span
                  key={sc}
                  className={cn(
                    "ys-key-scope-tick relative overflow-hidden",
                    !granted && "opacity-100! border-dashed text-(--enamel-ink)/80 border-(--enamel-ink)/45",
                  )}
                  data-scope={sc}
                  data-granted={granted ? "true" : "false"}
                >
                  {!granted && (
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 22 22"
                      className="pointer-events-none absolute inset-0 size-full"
                    >
                      <line
                        x1="3"
                        y1="19"
                        x2="19"
                        y2="3"
                        stroke="currentColor"
                        strokeOpacity="0.34"
                        strokeWidth="1.1"
                      />
                    </svg>
                  )}
                  <span className="relative z-1">{sc}</span>
                </span>
              );
            })}
          </span>
          <span className="ys-key-card-muted num truncate font-mono text-2xs">
            {item.keyPrefix ? <bdi>{sanitizeDeckText(item.keyPrefix)}</bdi> : isOnline ? "在线" : "离线"}
          </span>
        </span>

        {/* 底行：有上限时绘真实比例刻度条，不限额时改用钥匙齿纹次数铭牌 */}
        <span className="flex flex-col gap-1.5">
          {quota.bounded ? (
            <span className="ys-key-quota-track" aria-hidden="true">
              <span
                className="ys-key-quota-fill"
                data-tone={quota.tone}
                style={{ "--quota-ratio": quota.ratio.toFixed(3) } as CSSProperties}
              />
            </span>
          ) : (
            <span
              data-testid={center ? "agent-key-unlimited-notch" : undefined}
              className="ys-key-card-muted flex h-2 items-center gap-1.5"
              aria-hidden="true"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 120 8"
                className="h-2 w-full"
                preserveAspectRatio="none"
              >
                <path
                  d="M0 4H14L17 1.5L20 4H34L37 6.5L40 4H56L59 1.5L62 4H78L81 6.5L84 4H100L103 1.5L106 4H120"
                  fill="none"
                  stroke="currentColor"
                  strokeOpacity="0.45"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
          )}
          <span className="ys-key-card-muted flex items-center justify-between gap-2 text-2xs">
            <span className="num truncate">{quota.label}</span>
            <span className="num shrink-0">{expiryText}</span>
          </span>
        </span>
      </span>

      {/* 朱砂印：仅在暂停 / 吊销 / 熔断 / 过期态落印 */}
      {stamp && (
        <span className="ys-key-stamp-slot" data-testid={center ? "agent-key-card-stamp" : undefined}>
          <Stamp
            label={stamp}
            arc={item.stampedAt ?? null}
            size={56}
            animate={Boolean(item.justStamped)}
          />
        </span>
      )}
    </ObjectSurface>
  );
}

export interface AgentKeyCardBackProps {
  item: AgentDeckCardItem;
  center: boolean;
}

/** 珐琅钥匙卡背面（墨玉压边安全通行证背页）：钥匙版画铭牌、R/D/C 权限格、分栏命令徽标与三列审计联 */
export function AgentKeyCardBack({ item, center }: AgentKeyCardBackProps) {
  const boundary = formatPermissionBoundary(item);
  const boundaryTokens = formatPermissionTokens(item);
  const BoundaryIcon = item.kind === "guest_pass" ? Wallet : CREDENTIAL_KIND_META[item.kind].icon;
  const accountsText = item.kind === "guest_pass" ? "只读访客" : sanitizeDeckText(formatAccountsBoundary(item.allowedAccounts));
  const zonesText = formatNetworkZones(item.allowedZones);
  const recentLines = (item.recentAudit ?? []).slice(0, 3);
  const cleanName = sanitizeDeckText(item.name || "未命名钥匙卡");

  return (
    <ObjectSurface
      material="porcelain"
      data-back-kind="agent-key"
      data-testid={center ? "agent-key-card-back" : undefined}
      className="ys-key-back flex size-full flex-col justify-between gap-1 px-3.5 py-2.5 text-left"
    >
      {/* 背面抬头：钥匙小版画铭牌 + 名称 + 延续正面 R / D / C 权限格（高对比虚线与斜刻线） */}
      <span className="ys-key-back-divider flex items-center justify-between gap-2 border-b border-dashed pb-1">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <StationeryPrint subject="key" className="h-4 w-7 shrink-0 opacity-85" />
          <span className="truncate">
            <bdi>{cleanName}</bdi>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
          {ALL_SCOPES.map((sc) => {
            const granted = item.scopes.includes(sc);
            return (
              <span
                key={sc}
                data-scope={sc}
                data-granted={granted ? "true" : "false"}
                className={cn(
                  "relative inline-grid h-4 min-w-4 place-items-center overflow-hidden rounded-sm border px-1 font-mono text-2xs leading-none font-semibold",
                  granted
                    ? "border-foreground/35 bg-foreground/10 text-foreground"
                    : "border-dashed border-foreground/45 text-foreground/80",
                )}
              >
                {!granted && (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="pointer-events-none absolute inset-0 size-full"
                  >
                    <line
                      x1="2"
                      y1="14"
                      x2="14"
                      y2="2"
                      stroke="currentColor"
                      strokeOpacity="0.34"
                      strokeWidth="1"
                    />
                  </svg>
                )}
                <span className="relative z-1">{sc}</span>
              </span>
            );
          })}
        </span>
      </span>

      {/* 权限命令单行紧凑排布 + 账户/网段同排并列，确保下方 3 条审计永不被裁切 */}
      <span className="flex flex-col gap-0.5 text-2xs leading-4">
        <span className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap">
          <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
            <BoundaryIcon className="size-3.5" strokeWidth={1.75} aria-hidden />
            {boundaryTokens.label}
          </span>
          {boundaryTokens.tokens.length > 0 ? (
            <>
              {boundaryTokens.tokens.map((tok, idx) => {
                const name = sanitizeDeckText(tok);
                // Preserve the distinguishing suffix of long dotted tool names when space is tight.
                const tool = (item.kind === "mcp" || item.kind === "both") && /^[\w-]+(?:\.[\w-]+)+$/.test(name);
                return (
                  <span
                    key={`${tok}-${idx}`} title={name}
                    className="inline-flex min-w-0 items-center rounded border border-border-hairline bg-muted/40 px-1 py-0.5 font-mono text-2xs leading-none text-foreground"
                  >
                    <bdi className="truncate" dir={tool ? "rtl" : "auto"}>{name}</bdi>
                  </span>
                );
              })}
              {boundaryTokens.overflowCount > 0 && (
                <span className="num shrink-0 text-2xs text-muted-foreground">
                  +{boundaryTokens.overflowCount}
                </span>
              )}
            </>
          ) : (
            <span className="truncate text-foreground">
              <bdi>{sanitizeDeckText(boundaryTokens.fallbackText)}</bdi>
            </span>
          )}
          <span className="sr-only">{sanitizeDeckText(boundary.value)}</span>
        </span>

        <span className="grid grid-cols-2 gap-2 leading-4">
          <span className="flex min-w-0 items-center gap-1">
            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
              {item.kind === "guest_pass"
                ? <Ticket className="size-3.5" strokeWidth={1.75} aria-hidden />
                : <Wallet className="size-3.5" strokeWidth={1.75} aria-hidden />}
              {item.kind === "guest_pass" ? "通行权限" : "可见账户"}
            </span>
            <span className="min-w-0 truncate font-medium text-foreground" title={accountsText}>
              <bdi>{accountsText}</bdi>
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1">
            <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
              <Globe className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              允许网段
            </span>
            <span className="min-w-0 truncate font-medium text-foreground" title={zonesText}>{zonesText}</span>
          </span>
        </span>
      </span>

      {/* 骑缝虚线审计栏：3 条完整落在墨玉压边内（中文动作词靠左 · 对象居中 · 等宽时间靠右） */}
      <span className="ys-key-back-divider flex flex-col gap-0.5 border-t border-dashed pt-1">
        <span className="flex items-center justify-between gap-2 text-2xs leading-4 text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            本卡审计记录
          </span>
          <span className="num">{recentLines.length > 0 ? `${recentLines.length} 条` : "仅本卡归属"}</span>
        </span>
        {recentLines.length === 0 ? (
          <span
            data-testid={center ? "agent-key-back-audit-empty" : undefined}
            className="inline-flex items-center gap-1 text-2xs leading-4 text-muted-foreground"
          >
            <History className="size-3.5" strokeWidth={1.75} aria-hidden />
            本卡暂无可归属记录
          </span>
        ) : (
          recentLines.map((line, idx) => (
            <span
              key={line.id ?? `${line.action}-${line.occurredAt}-${idx}`}
              className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 text-2xs leading-4"
            >
              <span className="inline-flex items-center gap-1 font-medium text-foreground">
                <Clock className="size-3.5" strokeWidth={1.75} aria-hidden />
                {formatAuditActionBadge(line.action)}
              </span>
              <span className="min-w-0 truncate text-muted-foreground">
                <bdi>{sanitizeDeckText(line.summary || line.action)}</bdi>
              </span>
              <span className="num shrink-0 font-mono text-muted-foreground">
                {formatAuditShortTime(line.occurredAt)}
              </span>
            </span>
          ))
        )}
      </span>
    </ObjectSurface>
  );
}

/**
 * UI-SYSTEM-V3 §2 Agent 主角器物：「横幅 · 珐琅钥匙卡组」。
 *
 * - 复用 ObjectDeck（shape="landscape"）+ ObjectSurface（material="enamel"）+ FlipCard + GhostDeck + 朱砂 Stamp。
 * - 点按主卡或下方「翻面看权限」可在 3D 舞台上翻转至瓷面背面查看工具/命令/账户范围、允许网段与近 3 条审计。
 * - 紧凑操作栏置于卡组下方（避免 ObjectDeck 主卡按钮内嵌套交互按钮），支持复制远程配置、暂停/恢复、轮换与吊销。
 */
export function AgentKeyDeck({
  items,
  selectedId,
  onSelectChange,
  defaultFilter = "all",
  showFilter = true,
  onCreateKey,
  onCreateGuestPass,
  onToggleEnabled,
  onRotate,
  onRevoke,
  onCopyConfig,
  busyCardId = null,
  now,
  className,
  testId = "agent-key-deck",
}: AgentKeyDeckProps) {
  const [filter, setFilter] = useState<AgentDeckFilterKind>(defaultFilter);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [auditDetailOpen, setAuditDetailOpen] = useState(false);

  const filterOptions = useMemo<readonly SubNavOption<AgentDeckFilterKind>[]>(() => {
    const counts: Record<AgentDeckCredentialKind, number> = {
      mcp: 0,
      cli: 0,
      both: 0,
      ingress: 0,
      guest_pass: 0,
    };
    for (const item of items) {
      counts[item.kind] += 1;
    }
    const opts: SubNavOption<AgentDeckFilterKind>[] = [
      { value: "all", label: "全部", badge: items.length },
    ];
    for (const kind of ["mcp", "cli", "both", "ingress", "guest_pass"] as const) {
      if (counts[kind] > 0) {
        opts.push({ value: kind, label: CREDENTIAL_KIND_META[kind].label, badge: counts[kind] });
      }
    }
    return opts;
  }, [items]);

  const visibleItems = useMemo(
    () => (filter === "all" ? items : items.filter((item) => item.kind === filter)),
    [items, filter],
  );

  // 同步外部受控 selectedId 与筛选后边界
  const safeIndex = useMemo(() => {
    if (visibleItems.length === 0) return 0;
    if (selectedId) {
      const found = visibleItems.findIndex((item) => item.id === selectedId);
      if (found >= 0) return found;
    }
    return Math.max(0, Math.min(selectedIndex, visibleItems.length - 1));
  }, [visibleItems, selectedId, selectedIndex]);

  const channel = useMemo(
    () => createScrubChannel(visibleItems.map((_, idx) => idx)),
    [visibleItems],
  );

  useLayoutEffect(() => {
    channel.index(safeIndex, true);
    return () => channel.stop();
  }, [channel, safeIndex]);

  const activeItem = visibleItems[safeIndex] ?? null;
  const activeId = activeItem?.id ?? null;

  useEffect(() => {
    setFlipped(false);
    setAuditDetailOpen(false);
  }, [activeId, filter]);

  // 完全空态：幽灵钥匙卡组
  if (items.length === 0) {
    return (
      <div className={cn("flex min-w-0 flex-col", className)} data-testid={testId}>
        <GhostDeck
          shape="landscape"
          icon={KeyRound}
          objectLabel="珐琅钥匙卡"
          title="还没有钥匙卡"
          description="签发最小权限 MCP、CLI 或访客通行证后，这里会变成可翻阅的钥匙卡组。"
          testId="agent-key-deck-empty"
          actions={
            <>
              {onCreateKey && (
                <Button type="button" size="sm" data-testid="agent-key-empty-create-btn" onClick={onCreateKey}>
                  <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  创建钥匙卡
                </Button>
              )}
              {onCreateGuestPass && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="agent-key-empty-guest-btn"
                  onClick={onCreateGuestPass}
                >
                  <Ticket className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  访客通行证
                </Button>
              )}
            </>
          }
        />
      </div>
    );
  }

  const handleCommit = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(nextIdx, visibleItems.length - 1));
    setSelectedIndex(clamped);
    setFlipped(false);
    const target = visibleItems[clamped];
    if (target) onSelectChange?.(target, clamped);
  };

  const handleFilterChange = (next: AgentDeckFilterKind) => {
    setFilter(next);
    setSelectedIndex(0);
    setFlipped(false);
  };

  const activeBusy = activeItem != null && busyCardId === activeItem.id;
  const activeMutateDisabled =
    activeItem == null || activeBusy || Boolean(activeItem.readOnly) || activeItem.status === "revoked";
  const activeToggleDisabled = activeMutateDisabled || activeItem?.status === "expired";
  const activeCanRotate = activeItem != null && activeItem.kind !== "guest_pass";
  const isPausedOrTripped = activeItem?.status === "paused" || activeItem?.status === "tripped";

  return (
    <div
      className={cn("flex min-w-0 flex-col gap-3", className)}
      data-testid={testId}
      data-card-count={visibleItems.length}
    >
      {/* 顶栏：类型筛选（仅多类型时出现）+ 计数 + 快速签发动作 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {showFilter && filterOptions.length > 2 ? (
          <SubNav
            ariaLabel="钥匙卡类型筛选"
            size="sm"
            testId="agent-key-deck-filter"
            value={filter}
            onChange={handleFilterChange}
            options={filterOptions}
          />
        ) : (
          <span className="num text-xs text-muted-foreground" data-testid="agent-key-deck-counter">
            {visibleItems.length > 0 ? `${safeIndex + 1} / ${visibleItems.length} 张钥匙卡` : "0 张钥匙卡"}
          </span>
        )}
        {(onCreateKey || onCreateGuestPass) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {onCreateGuestPass && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="agent-key-deck-guest-btn"
                onClick={onCreateGuestPass}
              >
                <Ticket className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                访客通行证
              </Button>
            )}
            {onCreateKey && (
              <Button
                type="button"
                size="xs"
                data-testid="agent-key-deck-create-btn"
                onClick={onCreateKey}
              >
                <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                新建钥匙卡
              </Button>
            )}
          </div>
        )}
      </div>

      {/* 筛选后空态或真实横幅卡组舞台 */}
      {visibleItems.length === 0 ? (
        <GhostDeck
          shape="landscape"
          size="compact"
          icon={KeyRound}
          objectLabel="珐琅钥匙卡"
          title="该类型下还没有钥匙卡"
          testId="agent-key-deck-filter-empty"
          actions={
            <Button type="button" size="sm" variant="outline" onClick={() => handleFilterChange("all")}>
              查看全部钥匙卡
            </Button>
          }
        />
      ) : (
        <>
          <ObjectDeck
            items={visibleItems}
            getKey={(item) => item.id}
            selected={safeIndex}
            channel={channel}
            onCommit={handleCommit}
            shape="landscape"
            centerLabel={(item) =>
              `${sanitizeDeckText(item.name)}，${credentialKindLabel(item.kind)}，${
                flipped ? "背面权限与审计，按回车翻回正面" : "按回车翻面查看权限与审计"
              }`
            }
            onOpen={() => setFlipped((prev) => !prev)}
            idle={!flipped}
            testIds={{
              deck: "agent-key-deck-stage",
              center: "agent-key-deck-center",
              prev: "agent-key-deck-prev",
              next: "agent-key-deck-next",
            }}
            navLabels={{ prev: "上一张钥匙卡", next: "下一张钥匙卡" }}
            mobileScrollId="agent-key-deck"
            renderFace={(item, ctx) =>
              ctx.center ? (
                <FlipCard
                  flipped={flipped}
                  className="ys-key-flip size-full"
                  testId="agent-key-flip-card"
                  front={<AgentKeyCardFront item={item} center now={now} />}
                  back={<AgentKeyCardBack item={item} center />}
                />
              ) : (
                <AgentKeyCardFront item={item} center={false} now={now} />
              )
            }
          />

          {/* 指示点 + 翻面切换 + 紧凑操作栏 */}
          {activeItem && (
            <div
              className="flex flex-col items-center gap-2.5"
              data-testid="agent-key-deck-controls"
              data-card-flipped={flipped ? "true" : "false"}
            >
              {visibleItems.length > 1 && (
                <div className="flex items-center gap-2" role="tablist" aria-label="钥匙卡页码">
                  <span className="num text-2xs text-muted-foreground" data-testid="agent-key-deck-index">
                    {safeIndex + 1} / {visibleItems.length}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {visibleItems.map((item, idx) => (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={idx === safeIndex}
                        aria-label={`切换到 ${sanitizeDeckText(item.name)}`}
                        onClick={() => channel.animateTo(idx, { onComplete: handleCommit })}
                        className="inline-grid size-5 place-items-center rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <span className="ys-key-dot" data-active={idx === safeIndex ? "true" : "false"} />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div
                className="flex flex-wrap items-center justify-center gap-1.5"
                data-testid="agent-key-action-bar"
                role="toolbar"
                aria-label={`${sanitizeDeckText(activeItem.name)} 钥匙卡操作`}
              >
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-pressed={flipped}
                  data-testid="agent-key-flip-btn"
                  onClick={() => setFlipped((prev) => !prev)}
                >
                  <RotateCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  {flipped ? "翻回正面" : "翻面看权限"}
                </Button>

                {onCopyConfig && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={activeItem.status === "revoked" || activeBusy}
                    data-testid="agent-key-copy-config-btn"
                    onClick={() => onCopyConfig(activeItem)}
                  >
                    <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    复制配置
                  </Button>
                )}

                {onToggleEnabled && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={activeToggleDisabled}
                    aria-busy={activeBusy || undefined}
                    data-testid="agent-key-toggle-btn"
                    onClick={() => onToggleEnabled(activeItem)}
                  >
                    {isPausedOrTripped ? (
                      <>
                        <Play className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        恢复
                      </>
                    ) : (
                      <>
                        <Pause className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        暂停
                      </>
                    )}
                  </Button>
                )}

                {onRotate && activeCanRotate && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={activeMutateDisabled}
                    aria-busy={activeBusy || undefined}
                    data-testid="agent-key-rotate-btn"
                    onClick={() => onRotate(activeItem)}
                  >
                    <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    轮换
                  </Button>
                )}

                {onRevoke && (
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    disabled={activeMutateDisabled}
                    aria-busy={activeBusy || undefined}
                    data-testid="agent-key-revoke-btn"
                    onClick={() => onRevoke(activeItem)}
                  >
                    <Ban className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    吊销
                  </Button>
                )}

                {flipped && (activeItem.recentAudit?.length ?? 0) > 0 && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    aria-expanded={auditDetailOpen}
                    data-testid="agent-key-audit-expand-btn"
                    onClick={() => setAuditDetailOpen((v) => !v)}
                  >
                    {auditDetailOpen ? "收起记录全文" : "展开记录全文"}
                    <ChevronDown
                      className={cn("size-3.5 transition-transform", auditDetailOpen && "rotate-180")}
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </Button>
                )}
              </div>

              {flipped && auditDetailOpen && (activeItem.recentAudit?.length ?? 0) > 0 && (
                <ul
                  data-testid="agent-key-audit-expanded-list"
                  className="w-full max-w-xl divide-y divide-border-hairline rounded-xl border border-border-hairline bg-card px-3.5 py-2 text-left text-xs"
                >
                  {(activeItem.recentAudit ?? []).slice(0, 3).map((line, idx) => (
                    <li
                      key={line.id ?? `${line.action}-${line.occurredAt}-${idx}`}
                      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2.5 py-1.5"
                    >
                      <span className="shrink-0 font-medium text-foreground">
                        {formatAuditActionBadge(line.action)}
                      </span>
                      <span className="min-w-0 break-words text-muted-foreground">
                        <bdi>{sanitizeDeckText(line.summary || line.action)}</bdi>
                      </span>
                      <span className="num shrink-0 font-mono text-2xs text-muted-foreground">
                        {formatAuditShortTime(line.occurredAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <span className="sr-only" role="status" aria-live="polite">
                {flipped
                  ? `已翻面查看 ${sanitizeDeckText(activeItem.name)} 的权限边界与近期审计`
                  : `当前选中 ${sanitizeDeckText(activeItem.name)}`}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
