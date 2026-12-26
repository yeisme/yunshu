import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  RefreshCw,
  ChevronDown,
  AlertTriangle,
  Lock,
  ShieldAlert,
} from "@/lib/ink-icons";
import { ShieldOff } from "lucide-react";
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
import { cn } from "@/lib/utils";
import { sanitizeDeckText } from "@/components/yunshu/agent/AgentKeyDeck";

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
          <p className="text-sm font-semibold">全部 Agent 访问已紧急暂停</p>
          <p className="mt-0.5 text-xs leading-5 text-foreground/85">
            所有 MCP 和 CLI 请求均已拦截。恢复访问需要验证主密码。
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

type PolicyFlag = "require_mcp_key" | "require_cli_key" | "kill_switch";

const policyOptions = [
  {
    field: "require_mcp_key", label: "MCP 连接需要密钥", id: "policy-require-mcp-switch",
    enable: "开启后，MCP 客户端必须提供有效密钥。",
    disable: "关闭后，本机 MCP 客户端可免密钥使用默认只读权限。",
  },
  {
    field: "require_cli_key", label: "命令行（CLI）需要密钥", id: "policy-require-cli-switch",
    enable: "开启后，命令行调用必须提供有效密钥。",
    disable: "关闭后，本地命令行可以免密钥连接。",
  },
  {
    field: "kill_switch", label: "暂停全部 Agent 访问", id: "policy-kill-switch",
    enable: "所有 MCP 和 CLI 请求将立即被拦截，直到你恢复访问。",
    disable: "恢复后，已启用且未过期的密钥将按原有权限生效。",
  },
] as const;

function invalidSignature(status: VaultStatus) {
  return !status.index_valid || Boolean(status.tamper_error);
}

export function AgentDetails({ title, testId, constrained = false, children }: {
  title: string;
  testId: string;
  constrained?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="group text-xs" data-testid={testId}>
      <summary
        className={cn(
          "flex min-h-[44px] w-full cursor-pointer list-none items-center gap-2 rounded-md border-t border-border-hairline px-2 text-sm font-medium text-foreground hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden",
          constrained && "max-w-[40rem]",
        )}
      >
        {title}
        <ChevronDown
          className="ml-auto size-4 shrink-0 text-muted-foreground group-open:rotate-180 motion-safe:transition-transform motion-safe:duration-150"
          aria-hidden="true"
        />
      </summary>
      {children}
    </details>
  );
}

export function AgentSecurityDetails({ status }: { status?: VaultStatus }) {
  return (
    <AgentDetails title="安全详情" testId="agent-security-details" constrained>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 py-2 leading-5 [&_dt]:text-muted-foreground">
        <dt>密钥派生</dt><dd>Argon2id</dd>
        <dt>保险箱加密</dt><dd>AES-256-GCM</dd>
        <dt>索引签名</dt>
        <dd className="break-words">
          Ed25519{status && (invalidSignature(status) ? " · 验签失败" : status.vault_initialized ? " · 验签通过" : "")}
          {status?.tamper_error && <p className="text-negative">{status.tamper_error}</p>}
        </dd>
        {status?.policy.updated_at && (
          <>
            <dt>策略更新时间</dt>
            <dd className="num"><time dateTime={status.policy.updated_at}>{formatShortTime(status.policy.updated_at)}</time></dd>
          </>
        )}
      </dl>
    </AgentDetails>
  );
}

export function AgentAuditDetails({ auditEvents }: { auditEvents: readonly AuditEntry[] }) {
  return (
    <AgentDetails title="最近访问记录" testId="agent-audit-card" constrained>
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
                <Badge variant="outline" className="text-2xs">
                  {ev.entrypoint}
                </Badge>
                <span className="font-medium text-foreground">
                  {formatAuditActionLabel(ev.action)}
                </span>
                {ev.resource_refs.length > 0 && (
                  <code className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                    {ev.resource_refs[0]}
                  </code>
                )}
              </div>
              <span className="num shrink-0 text-2xs text-muted-foreground">
                {formatShortTime(ev.occurred_at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </AgentDetails>
  );
}

export function AgentPolicyList({
  status, disabled, onChange,
}: {
  status: VaultStatus;
  disabled?: boolean;
  onChange: (field: PolicyFlag, checked: boolean) => void;
}) {
  return (
    <div data-testid="agent-policy-card" className="max-w-[40rem] divide-y divide-border-hairline border-t border-border-hairline">
      {policyOptions.map(({ field, label, id }) => (
        <div
          key={field}
          className={cn(
            "grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center justify-items-start gap-6 px-2 py-2 hover:bg-[var(--ledger-quiet)] focus-within:bg-[var(--ledger-quiet)]",
            field === "kill_switch" && "mt-3",
          )}
        >
          <label
            htmlFor={id}
            className={cn(
              "text-sm",
              field === "kill_switch" ? "font-semibold" : "font-medium",
              field === "kill_switch" && status.policy.kill_switch && "text-negative",
            )}
          >
            {label}
          </label>
          <Switch
            id={id}
            data-testid={id}
            disabled={disabled || status.read_only || invalidSignature(status)}
            checked={status.policy[field]}
            onCheckedChange={(checked) => onChange(field, checked)}
          />
        </div>
      ))}
    </div>
  );
}

export function AgentVaultAlerts({
  status, disabled, onResume,
}: {
  status: VaultStatus;
  disabled?: boolean;
  onResume: () => void;
}) {
  return (
    <>
      {invalidSignature(status) && (
        <div role="alert" data-testid="agent-vault-tamper-alert" className="flex items-center gap-2 rounded-md bg-negative-bg px-3 py-2 text-sm font-medium text-negative">
          <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
          保险箱验签失败，请检查密钥索引。
        </div>
      )}
      {status.read_only && status.vault_initialized && (
        <p role="status" data-testid="agent-vault-readonly-notice" className="text-sm font-medium text-info-text">
          密钥保险箱当前只读。
        </p>
      )}
      <KillSwitchBanner
        active={status.policy.kill_switch}
        disabled={disabled || status.read_only || invalidSignature(status)}
        onDisable={onResume}
      />
    </>
  );
}

export function AgentVaultOnboardingCard({
  readOnly,
  locked = false,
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
  locked?: boolean;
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
      className="flex flex-col gap-3 border-t border-border-hairline pt-3"
    >
      <div>
        <h3 className="text-sm font-semibold text-foreground">初始化密钥保险箱</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          设置主密码后即可签发密钥。更改访问权限时需要验证主密码。
        </p>
        <AgentSecurityDetails />
      </div>

      {readOnly ? (
        <div
          data-testid="agent-vault-readonly-notice"
          className="rounded-md border border-info/30 bg-info-bg px-3 py-2.5 text-xs text-info-text"
        >
          密钥保险箱当前只读。
        </div>
      ) : locked ? null : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="vault-init-passphrase" className="text-xs font-medium text-foreground">
                设置主密码（至少 8 位）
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
                确认主密码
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

          <div className="divide-y divide-border-hairline border-y border-border-hairline">
            <label className="flex min-h-12 cursor-pointer items-center justify-between gap-3 text-sm">
              MCP 连接需要密钥
              <Switch
                data-testid="vault-init-require-mcp"
                checked={requireMcpKey}
                onCheckedChange={onRequireMcpKeyChange}
              />
            </label>
            <label className="flex min-h-12 cursor-pointer items-center justify-between gap-3 text-sm">
              命令行（CLI）需要密钥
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

export type AgentKeyRequest =
  | { kind: "issue" }
  | { kind: "toggle" | "rotate" | "revoke"; keyId: string };

export function keyRequestBlocker(
  status: VaultStatus,
  request: AgentKeyRequest,
  emergencyPaused: boolean,
): string | null {
  if (status.read_only) return "密钥保险箱当前只读，无法更改密钥。";
  if (invalidSignature(status)) return "验签失败，无法更改密钥。";
  if (!status.vault_initialized) return "请先初始化密钥保险箱，再签发密钥。";
  if (request.kind === "issue" && (emergencyPaused || status.policy.kill_switch)) {
    return "Agent 访问已紧急暂停，解除暂停后才能签发密钥。";
  }
  return null;
}

export interface AgentAccessSectionProps {
  onAnnounce?: (msg: string) => void;
  keyRequest?: AgentKeyRequest | null;
  onRequestHandled?: () => void;
  onVaultChanged?: () => void;
  emergencyPaused?: boolean;
}

export function AgentAccessSection({
  onAnnounce, keyRequest, onRequestHandled, onVaultChanged, emergencyPaused = false,
}: AgentAccessSectionProps) {
  const sectionRef = useRef<HTMLElement>(null);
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
    if (initSubmitting || !status || status.read_only || status.vault_initialized || invalidSignature(status)) return;
    if (initPass.length < 8) {
      setInitError("主密码长度至少需要 8 位字符。");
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
      const msg = "密钥保险箱已初始化";
      setNotice({ tone: "positive", text: msg });
      onAnnounce?.(msg);
      onVaultChanged?.();
      void refresh();
    } catch (err) {
      setInitError(formatUserError(err, "初始化密钥保险箱").inlineText);
    } finally {
      setInitSubmitting(false);
    }
  };

  const openConfirm = useCallback((action: ConfirmAction) => {
    setConfirmAction(action);
    setConfirmPassphrase("");
    setConfirmError(null);
  }, []);

  useEffect(() => {
    if (!keyRequest || loading) return;
    onRequestHandled?.();
    const blocked = !status || loadError
      ? "无法读取保险箱状态，请刷新后重试。"
      : keyRequestBlocker(status, keyRequest, emergencyPaused);
    if (blocked || !status) {
      setNotice({ tone: "negative", text: blocked || "无法读取保险箱状态。" });
      sectionRef.current?.scrollIntoView({ block: "nearest" });
      return;
    }
    setNotice(null);
    if (keyRequest.kind === "issue") {
      setRevealResult(null);
      setKeyDialogOpen(true);
      return;
    }
    const key = status.keys.find((candidate) => candidate.key_id === keyRequest.keyId);
    if (!key || key.status === "revoked" || (keyRequest.kind === "toggle" && key.status === "expired")) {
      setNotice({ tone: "negative", text: "密钥状态已变化，请刷新后重试。" });
      return;
    }
    const name = sanitizeDeckText(key.name) || "未命名密钥";
    const target = `${channelBadgeLabel(key.channel)} 密钥「${name}」`;
    if (keyRequest.kind === "toggle") {
      openConfirm({
        kind: "toggle", key, enabled: !key.enabled,
        title: `${key.enabled ? "暂停" : "恢复"}${target}`,
        description: key.enabled ? "暂停后将拒绝使用此密钥的请求，可随时恢复。" : "恢复后此密钥将按原有权限生效。",
      });
    } else if (keyRequest.kind === "rotate") {
      openConfirm({
        kind: "rotate", key, title: `轮换${target}`,
        description: "旧密钥将立即失效。请保存只显示一次的新密钥，并更新客户端配置。",
      });
    } else {
      openConfirm({
        kind: "revoke", key, title: `永久吊销${target}？`, destructive: true,
        description: `密钥 ${sanitizeDeckText(key.key_prefix)} 将永久失效，无法恢复。历史审计记录仍会保留。`,
      });
    }
  }, [keyRequest, loading, loadError, status, emergencyPaused, onRequestHandled, openConfirm]);

  const closeConfirm = () => {
    if (confirmBusy) return;
    setConfirmAction(null);
    setConfirmPassphrase("");
    setConfirmError(null);
  };

  const executeConfirm = async () => {
    if (!confirmAction || confirmBusy || !status || status.read_only || invalidSignature(status) || loadError) return;
    if (!confirmPassphrase) {
      setConfirmError("请输入主密码确认此操作。");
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
          ? "已暂停全部 Agent 访问"
          : "已更新访问权限";
        setNotice({ tone: "positive", text: msg });
        onAnnounce?.(msg);
      } else if (confirmAction.kind === "toggle") {
        await AgentAuth.setKeyEnabled({
          passphrase: confirmPassphrase,
          key_id: confirmAction.key.key_id,
          enabled: confirmAction.enabled,
        });
        const msg = confirmAction.enabled
          ? `已恢复密钥「${confirmAction.key.name}」`
          : `已暂停密钥「${confirmAction.key.name}」`;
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
        const msg = `已轮换密钥「${confirmAction.key.name}」，请保存新明文`;
        setNotice({ tone: "positive", text: msg });
        onAnnounce?.(msg);
        onVaultChanged?.();
        void refresh();
        return;
      } else if (confirmAction.kind === "revoke") {
        await AgentAuth.revokeKey({
          passphrase: confirmPassphrase,
          key_id: confirmAction.key.key_id,
        });
        const msg = `已永久吊销密钥「${confirmAction.key.name}」`;
        setNotice({ tone: "positive", text: msg });
        onAnnounce?.(msg);
      }
      setConfirmAction(null);
      setConfirmPassphrase("");
      onVaultChanged?.();
      void refresh();
    } catch (err) {
      setConfirmError(formatUserError(err, confirmAction.title).inlineText);
    } finally {
      setConfirmBusy(false);
    }
  };

  const policyDisabled = loading || Boolean(loadError) || confirmAction != null || confirmBusy;
  const requestPolicyChange = (field: PolicyFlag, checked: boolean) => {
    if (!status || status.read_only || invalidSignature(status) || policyDisabled) return;
    const option = policyOptions.find((row) => row.field === field)!;
    openConfirm({
      kind: "policy",
      nextPolicy: {
        require_mcp_key: status.policy.require_mcp_key,
        require_cli_key: status.policy.require_cli_key,
        kill_switch: status.policy.kill_switch,
        [field]: checked,
      },
      title: field === "kill_switch"
        ? checked ? "暂停全部 Agent 访问？" : "恢复 Agent 访问？"
        : `${checked ? "开启" : "关闭"}「${option.label}」？`,
      description: checked ? option.enable : option.disable,
      destructive: field === "kill_switch" && checked,
    });
  };

  return (
    <section
      ref={sectionRef}
      className="flex min-w-0 flex-col gap-3"
      aria-labelledby="agent-access-heading"
      data-testid="agent-access-section"
    >
      <div className="flex max-w-[40rem] flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h2 id="agent-access-heading" className="text-base font-semibold text-foreground">访问权限</h2>
          {status?.vault_initialized && !invalidSignature(status) && !loadError && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Lock className="size-3.5" aria-hidden="true" />
              已加密
            </span>
          )}
        </div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          data-testid="agent-auth-refresh-btn"
          onClick={() => { void refresh(); onVaultChanged?.(); }}
          disabled={loading}
        >
          <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          刷新
        </Button>
      </div>

      {status && (
        <AgentVaultAlerts
          status={status}
          disabled={policyDisabled}
          onResume={() => requestPolicyChange("kill_switch", false)}
        />
      )}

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
        <div>
          {!status.vault_initialized ? (
            <AgentVaultOnboardingCard
              readOnly={status.read_only}
              passphrase={initPass}
              confirmPassphrase={initConfirm}
              requireMcpKey={initRequireMcp}
              requireCliKey={initRequireCli}
              locked={invalidSignature(status)}
              submitting={initSubmitting}
              error={initError}
              onPassphraseChange={setInitPass}
              onConfirmPassphraseChange={setInitConfirm}
              onRequireMcpKeyChange={setInitRequireMcp}
              onRequireCliKeyChange={setInitRequireCli}
              onSubmit={() => void handleInitVault()}
            />
          ) : (
            <>
              <AgentPolicyList status={status} disabled={policyDisabled} onChange={requestPolicyChange} />
              <AgentSecurityDetails status={status} />
            </>
          )}

          <AgentAuditDetails auditEvents={auditEvents} />
        </div>
      ) : null}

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
          const msg = `已签发密钥「${result.key.name}」`;
          setNotice({ tone: "positive", text: msg });
          onAnnounce?.(msg);
          onVaultChanged?.();
          void refresh();
        }}
      />

      {/* 主密码二次确认弹窗 */}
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
              主密码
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
              placeholder="输入主密码"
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
              {confirmBusy ? "提交中…" : confirmAction?.kind === "revoke" ? "确认吊销" : "确认执行"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
