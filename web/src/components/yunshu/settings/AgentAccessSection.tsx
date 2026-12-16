import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  EyeOff,
  History,
  KeyRound,
  Lock,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from "lucide-react";
import {
  Accounts,
  AgentAuth,
  Audit,
  type AccountSnapshot,
  type AgentAccessPolicy,
  type AgentKeySummary,
  type AuditEntry,
  type IssuedKeyResult,
  type VaultStatus,
} from "@/mygo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { AgentKeyDialog } from "@/components/yunshu/settings/AgentKeyDialog";
import { AgentInboxDrawer } from "@/components/yunshu/agent/AgentInboxDrawer";
import { useGo } from "@/lib/go";
import { cn } from "@/lib/utils";

type ConfirmAction =
  | {
      kind: "policy";
      nextPolicy: Pick<AgentAccessPolicy, "require_mcp_key" | "require_cli_key" | "kill_switch">;
      title: string;
      description: string;
      destructive?: boolean;
    }
  | {
      kind: "toggle";
      key: AgentKeySummary;
      enabled: boolean;
      title: string;
      description: string;
      destructive?: boolean;
    }
  | {
      kind: "rotate";
      key: AgentKeySummary;
      title: string;
      description: string;
      destructive?: boolean;
    }
  | {
      kind: "revoke";
      key: AgentKeySummary;
      title: string;
      description: string;
      destructive: true;
    };

export function channelBadgeLabel(channel: string): string {
  const ch = channel.trim().toLowerCase();
  if (ch === "cli") return "CLI";
  if (ch === "both") return "MCP+CLI";
  return "MCP";
}

export function keyStatusMeta(key: AgentKeySummary): {
  label: string;
  className: string;
} {
  const st = key.status.trim().toLowerCase();
  if (st === "revoked") {
    return {
      label: "已吊销",
      className: "border-negative/35 bg-negative-bg text-negative",
    };
  }
  if (st === "expired") {
    return {
      label: "已过期",
      className: "border-warning/40 bg-warning-bg text-warning",
    };
  }
  if (st === "paused" || !key.enabled) {
    return {
      label: "已暂停",
      className: "border-warning/40 bg-warning-bg text-warning",
    };
  }
  return {
    label: "启用中",
    className: "border-positive/35 bg-positive/10 text-positive",
  };
}

export function formatAuditActionLabel(action: string): string {
  switch (action) {
    case "agent_auth.init":
      return "初始化密钥保险箱";
    case "agent_auth.policy":
      return "变更全局安全策略";
    case "agent_auth.key.create":
      return "签发 Agent Key";
    case "agent_auth.key.toggle":
      return "切换 Key 启停状态";
    case "agent_auth.key.rotate":
      return "轮换 Agent Key";
    case "agent_auth.key.revoke":
      return "永久吊销 Agent Key";
    case "entry.record":
    case "entry.create":
      return "写入待审记账草稿";
    case "attachment.attach":
      return "归档远程发票凭证";
    case "ledger.query":
      return "检索账本流水";
    case "cashflow.summary":
      return "汇总月度现金流";
    case "subscription.inspect":
      return "巡检订阅续费计划";
    case "budget.analyze":
      return "分析分类预算执行";
    case "balance.snapshot":
      return "读取净值与账户快照";
    default:
      return action;
  }
}

function formatShortTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function KillSwitchBanner({
  active,
  disabled,
  onDisable,
}: {
  active: boolean;
  disabled?: boolean;
  onDisable?: () => void;
}) {
  if (!active) return null;
  return (
    <div
      role="alert"
      data-testid="agent-kill-switch-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-negative/45 bg-negative-bg px-4 py-3 text-negative"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <ShieldOff className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm font-semibold">紧急全局暂停（Kill Switch）已激活</p>
          <p className="mt-0.5 text-xs leading-5 text-foreground/85">
            所有 MCP 与 CLI Agent 请求当前均已被拦截拒绝。确认风险解除后，可输入 Owner 主密码恢复放行。
          </p>
        </div>
      </div>
      {onDisable && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          data-testid="agent-kill-switch-disable-btn"
          onClick={onDisable}
        >
          解除暂停
        </Button>
      )}
    </div>
  );
}

export function AgentVaultOnboardingCard({
  readOnly,
  passphrase,
  confirmPassphrase,
  requireMcpKey,
  requireCliKey,
  submitting,
  error,
  onPassphraseChange,
  onConfirmPassphraseChange,
  onRequireMcpKeyChange,
  onRequireCliKeyChange,
  onSubmit,
}: {
  readOnly: boolean;
  passphrase: string;
  confirmPassphrase: string;
  requireMcpKey: boolean;
  requireCliKey: boolean;
  submitting: boolean;
  error: string | null;
  onPassphraseChange: (val: string) => void;
  onConfirmPassphraseChange: (val: string) => void;
  onRequireMcpKeyChange: (val: boolean) => void;
  onRequireCliKeyChange: (val: boolean) => void;
  onSubmit: () => void;
}) {
  return (
    <div
      data-testid="agent-vault-onboarding"
      className="flex flex-col gap-4 rounded-lg border border-border bg-muted/20 p-4"
    >
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground">
          <Lock className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">
            初始化本地密钥保险箱（agent_vault.enc）
          </h3>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            使用 Owner 主密码通过 Argon2id + AES-256-GCM 加密托管 Ed25519 签名私钥。密钥索引自带防篡改签名，MCP / CLI 运行时仅需公钥验签，明文密钥永不落盘。
          </p>
        </div>
      </div>

      {readOnly ? (
        <div
          data-testid="agent-vault-readonly-notice"
          className="rounded-md border border-info/30 bg-info-bg px-3 py-2.5 text-xs text-info-text"
        >
          密钥保险箱当前只读。
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="vault-init-passphrase" className="text-xs font-medium text-foreground">
                设置 Owner 主密码（至少 8 位）
              </label>
              <Input
                id="vault-init-passphrase"
                data-testid="vault-init-passphrase"
                type="password"
                autoComplete="new-password"
                value={passphrase}
                onChange={(e) => onPassphraseChange(e.target.value)}
                placeholder="输入至少 8 位主密码"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="vault-init-passphrase-confirm"
                className="text-xs font-medium text-foreground"
              >
                确认 Owner 主密码
              </label>
              <Input
                id="vault-init-passphrase-confirm"
                data-testid="vault-init-passphrase-confirm"
                type="password"
                autoComplete="new-password"
                value={confirmPassphrase}
                onChange={(e) => onConfirmPassphraseChange(e.target.value)}
                placeholder="再次输入主密码"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-background p-3 sm:grid-cols-2">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="block text-xs font-medium text-foreground">MCP 强制 Key 鉴权</span>
                <span className="block text-[11px] text-muted-foreground">
                  推荐开启：拒绝未携带有效 Key 的 MCP 调用
                </span>
              </span>
              <Switch
                data-testid="vault-init-require-mcp"
                checked={requireMcpKey}
                onCheckedChange={onRequireMcpKeyChange}
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="block text-xs font-medium text-foreground">CLI 强制 Key 鉴权</span>
                <span className="block text-[11px] text-muted-foreground">
                  开启后本地命令行也需提供 YUNSHU_CLI_TOKEN
                </span>
              </span>
              <Switch
                data-testid="vault-init-require-cli"
                checked={requireCliKey}
                onCheckedChange={onRequireCliKeyChange}
              />
            </label>
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
            >
              {error}
            </p>
          )}

          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              data-testid="vault-init-submit-btn"
              disabled={submitting}
              onClick={onSubmit}
            >
              {submitting ? "初始化中…" : "创建加密保险箱并启用"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export interface AgentAccessSectionProps {
  onAnnounce?: (msg: string) => void;
  onChanged?: () => void;
}

/**
 * Agent 授权与密钥安全控制台（Settings -> 高级）：
 * 1. 加密锁与全局安全策略卡（agent_vault.enc 状态、初始化引导、MCP/CLI 强制 Key、Kill Switch）
 * 2. 已签发 Agent Key 列表（渠道/权限级/脱敏/账户范围/状态 + 暂停恢复、轮换、永久吊销）
 * 3. 最近 Agent 访问审计记录（agent_auth.* 与 MCP 入口审计轨迹）
 */
export function AgentAccessSection({ onAnnounce, onChanged }: AgentAccessSectionProps) {
  const [inboxOpen, setInboxOpen] = useState(false);
  const pending = useGo(async () => {
    try {
      return (await AgentAuth.listPendingConfirmations?.()) ?? [];
    } catch (err) {
      if (/ListPendingConfirmations (?:is not bound|was not recorded)/i.test(String(err))) return [];
      throw err;
    }
  }, []);
  const pendingCount = pending.data?.filter((item) => item.state === "pending").length ?? 0;
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [accounts, setAccounts] = useState<AccountSnapshot[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "positive" | "negative"; text: string } | null>(null);

  // Onboarding state
  const [initPass, setInitPass] = useState("");
  const [initConfirm, setInitConfirm] = useState("");
  const [initRequireMcp, setInitRequireMcp] = useState(true);
  const [initRequireCli, setInitRequireCli] = useState(false);
  const [initSubmitting, setInitSubmitting] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);

  // Key creation / rotation reveal dialog
  const [keyDialogOpen, setKeyDialogOpen] = useState(false);
  const [revealResult, setRevealResult] = useState<IssuedKeyResult | null>(null);

  // Passphrase confirmation modal for policy toggle / pause / rotate / revoke
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [confirmPassphrase, setConfirmPassphrase] = useState("");
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const accountNameById = useMemo(
    () => new Map(accounts.map((a) => [a.account_id, a.name])),
    [accounts],
  );

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [vaultRes, accRes, authAuditRes, mcpAuditRes] = await Promise.all([
        AgentAuth.status(),
        Accounts.listAccounts({}).catch(() => ({ items: [] })),
        Audit.listEvents({ action_prefix: "agent_auth.", limit: 20 }).catch(() => ({
          items: [],
          total: 0,
        })),
        Audit.listEvents({ entrypoint: "mcp", limit: 20 }).catch(() => ({
          items: [],
          total: 0,
        })),
      ]);
      setStatus(vaultRes);
      setAccounts(accRes.items ?? []);

      const merged = new Map<string, AuditEntry>();
      for (const ev of [...(authAuditRes.items ?? []), ...(mcpAuditRes.items ?? [])]) {
        merged.set(ev.audit_id, ev);
      }
      const sorted = Array.from(merged.values()).sort((a, b) =>
        a.occurred_at < b.occurred_at ? 1 : a.occurred_at > b.occurred_at ? -1 : 0,
      );
      setAuditEvents(sorted.slice(0, 20));
    } catch (err) {
      setLoadError(formatUserError(err, "读取 Agent 授权状态").inlineText);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleInitVault = async () => {
    if (initSubmitting) return;
    if (initPass.length < 8) {
      setInitError("Owner 主密码长度至少需要 8 位字符。");
      return;
    }
    if (initPass !== initConfirm) {
      setInitError("两次输入的主密码不一致，请核对后重试。");
      return;
    }
    setInitSubmitting(true);
    setInitError(null);
    setNotice(null);
    try {
      const next = await AgentAuth.initializeVault({
        passphrase: initPass,
        require_mcp_key: initRequireMcp,
        require_cli_key: initRequireCli,
        kill_switch: false,
      });
      setStatus(next);
      setInitPass("");
      setInitConfirm("");
      const msg = "加密密钥保险箱（agent_vault.enc）已初始化";
      setNotice({ tone: "positive", text: msg });
      onAnnounce?.(msg);
      onChanged?.();
      void refresh();
    } catch (err) {
      setInitError(formatUserError(err, "初始化密钥保险箱").inlineText);
    } finally {
      setInitSubmitting(false);
    }
  };

  const openConfirm = (action: ConfirmAction) => {
    setConfirmAction(action);
    setConfirmPassphrase("");
    setConfirmError(null);
  };

  const closeConfirm = () => {
    if (confirmBusy) return;
    setConfirmAction(null);
    setConfirmPassphrase("");
    setConfirmError(null);
  };

  const executeConfirm = async () => {
    if (!confirmAction || confirmBusy) return;
    if (!confirmPassphrase) {
      setConfirmError("请输入 Owner 主密码以确认该安全操作。");
      return;
    }
    setConfirmBusy(true);
    setConfirmError(null);
    setNotice(null);
    try {
      if (confirmAction.kind === "policy") {
        await AgentAuth.updatePolicy({
          passphrase: confirmPassphrase,
          ...confirmAction.nextPolicy,
        });
        const msg = confirmAction.nextPolicy.kill_switch
          ? "已启用紧急全局暂停（Kill Switch），所有 Agent 调用已阻断"
          : "已更新 Agent 全局安全策略";
        setNotice({ tone: "positive", text: msg });
        onAnnounce?.(msg);
      } else if (confirmAction.kind === "toggle") {
        await AgentAuth.setKeyEnabled({
          passphrase: confirmPassphrase,
          key_id: confirmAction.key.key_id,
          enabled: confirmAction.enabled,
        });
        const msg = confirmAction.enabled
          ? `已恢复 Key「${confirmAction.key.name}」`
          : `已暂停 Key「${confirmAction.key.name}」`;
        setNotice({ tone: "positive", text: msg });
        onAnnounce?.(msg);
      } else if (confirmAction.kind === "rotate") {
        const rotated = await AgentAuth.rotateKey({
          passphrase: confirmPassphrase,
          key_id: confirmAction.key.key_id,
        });
        setConfirmAction(null);
        setConfirmPassphrase("");
        setRevealResult(rotated);
        setKeyDialogOpen(true);
        const msg = `已轮换 Key「${confirmAction.key.name}」，请保存新明文`;
        setNotice({ tone: "positive", text: msg });
        onAnnounce?.(msg);
        onChanged?.();
        void refresh();
        return;
      } else if (confirmAction.kind === "revoke") {
        await AgentAuth.revokeKey({
          passphrase: confirmPassphrase,
          key_id: confirmAction.key.key_id,
        });
        const msg = `已永久吊销 Key「${confirmAction.key.name}」`;
        setNotice({ tone: "positive", text: msg });
        onAnnounce?.(msg);
      }
      setConfirmAction(null);
      setConfirmPassphrase("");
      onChanged?.();
      void refresh();
    } catch (err) {
      setConfirmError(formatUserError(err, confirmAction.title).inlineText);
    } finally {
      setConfirmBusy(false);
    }
  };

  const requestPolicyChange = (
    patch: Partial<Pick<AgentAccessPolicy, "require_mcp_key" | "require_cli_key" | "kill_switch">>,
    title: string,
    description: string,
    destructive = false,
  ) => {
    if (!status) return;
    openConfirm({
      kind: "policy",
      nextPolicy: {
        require_mcp_key: patch.require_mcp_key ?? status.policy.require_mcp_key,
        require_cli_key: patch.require_cli_key ?? status.policy.require_cli_key,
        kill_switch: patch.kill_switch ?? status.policy.kill_switch,
      },
      title,
      description,
      destructive,
    });
  };

  const renderAccountScope = (ids?: string[]): string => {
    if (!ids || ids.length === 0) return "全部账户";
    const names = ids.map((id) => accountNameById.get(id) ?? id);
    if (names.length <= 2) return `限账户：${names.join("、")}`;
    return `限 ${names.length} 个账户（${names.slice(0, 2).join("、")}等）`;
  };

  return (
    <section
      className="flex flex-col gap-4 py-4"
      aria-labelledby="agent-access-heading"
      data-testid="agent-access-section"
    >
      {/* 标题栏 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2
            id="agent-access-heading"
            className="flex items-center gap-2 text-base font-semibold text-foreground"
          >
            <Shield className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            Agent 授权与密钥安全
          </h2>
          <p className="text-xs text-muted-foreground">
            管理本地加密保险箱（Argon2id + AES-256-GCM + Ed25519 防篡改签名）、MCP / CLI 细粒度 Key 与 Kill Switch 熔断开关
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="agent-auth-refresh-btn"
            onClick={() => { pending.reload(); void refresh(); }}
            disabled={loading}
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            刷新
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => { setInboxOpen(true); pending.reload(); }}>
            Agent 待确认收件箱
            {pendingCount > 0 && <Badge variant="secondary" className="num">{pendingCount}</Badge>}
          </Button>
          {status?.vault_initialized && !status.read_only && (
            <Button
              type="button"
              size="sm"
              data-testid="agent-issue-key-btn"
              onClick={() => {
                setRevealResult(null);
                setKeyDialogOpen(true);
              }}
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              签发新 Key
            </Button>
          )}
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className={cn(
            "rounded-lg border px-3.5 py-2.5 text-xs",
            notice.tone === "positive"
              ? "border-positive/35 bg-positive/10 text-positive"
              : "border-negative/40 bg-negative-bg text-negative",
          )}
        >
          {notice.text}
        </div>
      )}

      {loading && !status ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3.5 py-3 text-xs text-negative"
        >
          <span>{loadError}</span>
          <Button type="button" size="xs" variant="outline" onClick={() => void refresh()}>
            重试
          </Button>
        </div>
      ) : status ? (
        <>
          {/* 篡改告警 */}
          {(!status.index_valid || status.tamper_error) && (
            <div
              role="alert"
              data-testid="agent-vault-tamper-alert"
              className="flex items-start gap-2.5 rounded-lg border border-negative/45 bg-negative-bg px-4 py-3 text-xs text-negative"
            >
              <ShieldAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <div className="min-w-0 leading-5">
                <p className="font-semibold">检测到索引签名校验异常（可能被未授权篡改）</p>
                <p className="mt-0.5 text-foreground/80">
                  {status.tamper_error || "agent_vault.idx.json 的 Ed25519 签名未通过校验，运行时已自动拒绝所有外部访问。"}
                </p>
              </div>
            </div>
          )}

          {/* Kill Switch 激活横幅 */}
          <KillSwitchBanner
            active={status.vault_initialized && status.policy.kill_switch}
            disabled={status.read_only}
            onDisable={() =>
              requestPolicyChange(
                { kill_switch: false },
                "解除紧急全局暂停（Kill Switch）",
                "解除后，已启用且未过期的 Agent Key 将恢复按策略放行。",
              )
            }
          />

          {/* 1. 加密锁与全局安全策略卡 */}
          {!status.vault_initialized ? (
            <AgentVaultOnboardingCard
              readOnly={status.read_only}
              passphrase={initPass}
              confirmPassphrase={initConfirm}
              requireMcpKey={initRequireMcp}
              requireCliKey={initRequireCli}
              submitting={initSubmitting}
              error={initError}
              onPassphraseChange={setInitPass}
              onConfirmPassphraseChange={setInitConfirm}
              onRequireMcpKeyChange={setInitRequireMcp}
              onRequireCliKeyChange={setInitRequireCli}
              onSubmit={() => void handleInitVault()}
            />
          ) : (
            <div
              data-testid="agent-policy-card"
              className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="size-4 shrink-0 text-positive" strokeWidth={1.75} aria-hidden="true" />
                  <span className="text-sm font-semibold text-foreground">
                    加密锁与全局安全策略
                  </span>
                  <Badge variant="outline" className="border-positive/35 bg-positive/10 text-[11px] text-positive">
                    已加密 · Ed25519 签名正常
                  </Badge>
                </div>
                <span className="num text-xs text-muted-foreground">
                  活跃 Key {status.active_key_count} 个 · 更新于 {formatShortTime(status.policy.updated_at)}
                </span>
              </div>

              {status.read_only && (
                <div
                  data-testid="agent-vault-readonly-notice"
                  className="rounded-md border border-info/30 bg-info-bg px-3 py-2 text-xs text-info-text"
                >
                  密钥保险箱当前只读。
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background p-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-foreground">MCP 强制 Key 鉴权</p>
                    <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                      要求所有 MCP 连接必须携带有效 ys_mcp_ / ys_agt_ 密钥
                    </p>
                  </div>
                  <Switch
                    data-testid="policy-require-mcp-switch"
                    disabled={status.read_only}
                    checked={status.policy.require_mcp_key}
                    onCheckedChange={(checked) =>
                      requestPolicyChange(
                        { require_mcp_key: checked },
                        checked ? "开启 MCP 强制 Key 鉴权" : "关闭 MCP 强制 Key 鉴权",
                        checked
                          ? "开启后，未携带有效密钥的 MCP 客户端请求将被直接拒绝。"
                          : "关闭后，本机 MCP 客户端在无密钥时也可按默认只读策略接入。",
                      )
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background p-3">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-foreground">CLI 强制 Key 鉴权</p>
                    <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                      要求终端命令行通过 YUNSHU_CLI_TOKEN 验证身份
                    </p>
                  </div>
                  <Switch
                    data-testid="policy-require-cli-switch"
                    disabled={status.read_only}
                    checked={status.policy.require_cli_key}
                    onCheckedChange={(checked) =>
                      requestPolicyChange(
                        { require_cli_key: checked },
                        checked ? "开启 CLI 强制 Key 鉴权" : "关闭 CLI 强制 Key 鉴权",
                        checked
                          ? "开启后，终端 CLI 调用需要提供有效的 YUNSHU_CLI_TOKEN。"
                          : "关闭后，本地终端 CLI 将恢复免令牌直连模式。",
                      )
                    }
                  />
                </div>

                <div
                  className={cn(
                    "flex items-center justify-between gap-3 rounded-lg border p-3",
                    status.policy.kill_switch
                      ? "border-negative/45 bg-negative-bg"
                      : "border-border bg-background",
                  )}
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-negative">紧急全局暂停（Kill Switch）</p>
                    <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                      一键阻断全部 MCP 与 CLI Agent 访问，立即生效
                    </p>
                  </div>
                  <Switch
                    data-testid="policy-kill-switch"
                    disabled={status.read_only}
                    checked={status.policy.kill_switch}
                    onCheckedChange={(checked) =>
                      requestPolicyChange(
                        { kill_switch: checked },
                        checked ? "激活紧急全局暂停（Kill Switch）" : "解除紧急全局暂停（Kill Switch）",
                        checked
                          ? "激活后，所有已签发的 MCP 与 CLI Key 将立即被拒止，直到您手动解除。"
                          : "解除后，已启用的 Agent Key 将恢复正常鉴权。",
                        checked,
                      )
                    }
                  />
                </div>
              </div>
            </div>
          )}

          {/* 2. 已签发 Agent Key 列表 */}
          {status.vault_initialized && (
            <div
              data-testid="agent-keys-card"
              className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-foreground">已签发 Agent Key</h3>
                  <Badge variant="secondary" className="num text-[11px]">
                    {status.keys.length}
                  </Badge>
                </div>
                {!status.read_only && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setRevealResult(null);
                      setKeyDialogOpen(true);
                    }}
                  >
                    <Plus className="size-3" aria-hidden="true" />
                    签发 Key
                  </Button>
                )}
              </div>

              {status.keys.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center">
                  <p className="text-sm font-medium text-foreground">暂未签发任何 Agent Key</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    点击「签发新 Key」，可使用预设模板一键生成只读图表助手、记账草稿助手或个人终端 CLI 密钥。
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-border border-t border-border">
                  {status.keys.map((item) => {
                    const stMeta = keyStatusMeta(item);
                    const isRevoked = item.status === "revoked";
                    return (
                      <li
                        key={item.key_id}
                        data-testid={`agent-key-row-${item.key_id}`}
                        className="flex flex-col gap-2.5 py-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-sm font-semibold text-foreground">
                                {item.name}
                              </span>
                              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                                {item.key_prefix}
                              </code>
                              <Badge variant="outline" className="text-[11px]">
                                {channelBadgeLabel(item.channel)}
                              </Badge>
                              <Badge
                                variant="outline"
                                className={cn("text-[11px]", stMeta.className)}
                              >
                                {stMeta.label}
                              </Badge>
                            </div>

                            {/* 权限、脱敏、图表、账户范围 */}
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {item.scopes.map((sc) => (
                                <Badge key={sc} variant="secondary" className="text-[11px]">
                                  {sc}
                                </Badge>
                              ))}
                              <Badge variant="outline" className="text-[11px]">
                                {item.allow_render ? "允许图表渲染" : "禁止图表渲染"}
                              </Badge>
                              <Badge variant="outline" className="text-[11px]">
                                {item.allow_sensitive ? (
                                  "允许敏感字段"
                                ) : (
                                  <span className="inline-flex items-center gap-1">
                                    <EyeOff className="size-3" aria-hidden="true" />
                                    自动脱敏
                                  </span>
                                )}
                              </Badge>
                              <span className="text-[11px] text-muted-foreground">
                                {renderAccountScope(item.account_ids)}
                              </span>
                            </div>

                            {/* 有效期与使用统计 */}
                            <div className="num mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                              <span>
                                有效期：{item.expires_at ? formatShortTime(item.expires_at) : "永不过期"}
                              </span>
                              <span>
                                最近使用：{item.last_used_at ? formatShortTime(item.last_used_at) : "尚未使用"}
                              </span>
                              <span>调用次数：{item.use_count}</span>
                            </div>
                          </div>

                          {/* 操作按钮 */}
                          {!isRevoked && !status.read_only && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                data-testid={`agent-key-toggle-${item.key_id}`}
                                onClick={() =>
                                  openConfirm({
                                    kind: "toggle",
                                    key: item,
                                    enabled: !item.enabled,
                                    title: item.enabled
                                      ? `暂停 Key「${item.name}」`
                                      : `恢复 Key「${item.name}」`,
                                    description: item.enabled
                                      ? "暂停后该密钥将暂时被拒绝，可随时重新恢复。"
                                      : "恢复后该密钥将重新按其权限范围生效。",
                                  })
                                }
                              >
                                {item.enabled ? (
                                  <>
                                    <PauseCircle className="size-3" aria-hidden="true" />
                                    暂停
                                  </>
                                ) : (
                                  <>
                                    <PlayCircle className="size-3" aria-hidden="true" />
                                    恢复
                                  </>
                                )}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                data-testid={`agent-key-rotate-${item.key_id}`}
                                onClick={() =>
                                  openConfirm({
                                    kind: "rotate",
                                    key: item,
                                    title: `轮换 Key「${item.name}」`,
                                    description:
                                      "将生成全新密钥明文并立即作废旧密钥，新明文仅展示一次，需更新客户端配置。",
                                  })
                                }
                              >
                                <RotateCw className="size-3" aria-hidden="true" />
                                轮换
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="destructive"
                                data-testid={`agent-key-revoke-${item.key_id}`}
                                onClick={() =>
                                  openConfirm({
                                    kind: "revoke",
                                    key: item,
                                    title: `永久吊销 Key「${item.name}」`,
                                    description:
                                      "吊销后该密钥将永久失效且不可恢复，但历史审计记录仍会完整保留。",
                                    destructive: true,
                                  })
                                }
                              >
                                <Trash2 className="size-3" aria-hidden="true" />
                                吊销
                              </Button>
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* 3. 最近 Agent 访问审计记录 */}
          <div
            data-testid="agent-audit-card"
            className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                <h3 className="text-sm font-semibold text-foreground">最近 Agent 访问与密钥审计</h3>
              </div>
              <span className="num text-[11px] text-muted-foreground">
                最近 {auditEvents.length} 条
              </span>
            </div>

            {auditEvents.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">
                暂无 Agent 密钥变更或 MCP 访问审计记录。
              </p>
            ) : (
              <ul className="divide-y divide-border border-t border-border">
                {auditEvents.map((ev) => (
                  <li
                    key={ev.audit_id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Badge variant="outline" className="text-[11px]">
                        {ev.entrypoint}
                      </Badge>
                      <span className="font-medium text-foreground">
                        {formatAuditActionLabel(ev.action)}
                      </span>
                      {ev.resource_refs.length > 0 && (
                        <code className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                          {ev.resource_refs[0]}
                        </code>
                      )}
                    </div>
                    <span className="num shrink-0 text-[11px] text-muted-foreground">
                      {formatShortTime(ev.occurred_at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : null}

      <AgentInboxDrawer
        open={inboxOpen}
        onOpenChange={setInboxOpen}
        items={pending.data ?? []}
        loading={pending.loading}
        error={pending.error ? formatUserError(pending.error, "读取待确认请求").inlineText : null}
        readOnly={!status || status.read_only || Boolean(loadError)}
        onRefresh={pending.reload}
        onReject={async (tokenId, reason) => {
          await AgentAuth.rejectPendingConfirmation(tokenId, reason);
          pending.reload();
          void refresh();
          const message = "已驳回请求并记录审计";
          setNotice({ tone: "positive", text: message });
          onAnnounce?.(message);
          onChanged?.();
        }}
      />

      {/* 签发 / 轮换明文展示弹窗 */}
      <AgentKeyDialog
        open={keyDialogOpen}
        onOpenChange={(open) => {
          setKeyDialogOpen(open);
          if (!open) setRevealResult(null);
        }}
        initialReveal={revealResult}
        accounts={accounts}
        onIssued={(result) => {
          const msg = `已签发新 Agent Key「${result.key.name}」`;
          setNotice({ tone: "positive", text: msg });
          onAnnounce?.(msg);
          onChanged?.();
          void refresh();
        }}
      />

      {/* Owner 主密码二次确认弹窗 */}
      <Dialog open={confirmAction != null} onOpenChange={(open) => { if (!open) closeConfirm(); }}>
        <DialogContent size="md" data-testid="agent-passphrase-confirm-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              {confirmAction?.destructive ? (
                <AlertTriangle className="size-4 shrink-0 text-negative" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Lock className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              )}
              {confirmAction?.title}
            </DialogTitle>
            <DialogDescription className="text-xs leading-5">
              {confirmAction?.description}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-2">
            <label htmlFor="agent-confirm-passphrase" className="text-xs font-medium text-foreground">
              Owner 主密码
            </label>
            <Input
              id="agent-confirm-passphrase"
              data-testid="agent-confirm-passphrase-input"
              type="password"
              autoComplete="current-password"
              value={confirmPassphrase}
              onChange={(e) => setConfirmPassphrase(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void executeConfirm();
                }
              }}
              placeholder="输入 Owner 主密码以签名提交"
            />
            {confirmError && (
              <p
                role="alert"
                className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                {confirmError}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={closeConfirm}
              disabled={confirmBusy}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              variant={confirmAction?.destructive ? "destructive" : "default"}
              data-testid="agent-confirm-submit-btn"
              onClick={() => void executeConfirm()}
              disabled={confirmBusy}
            >
              {confirmBusy ? "提交中…" : "确认执行"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
