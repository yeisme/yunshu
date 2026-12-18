import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Globe,
  KeyRound,
  Lock,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import {
  AgentAuth,
  type AccountSnapshot,
  type CreateAgentKeyRequest,
  type IssuedKeyResult,
} from "@/mygo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatUserError } from "@/components/yunshu/EmptyState";
import { getRpcAccessToken, getRpcBaseUrl } from "@/lib/go-rpc";
import { updateSecurityPolicy, type NetworkZone } from "@/lib/remote-auth";
import { cn } from "@/lib/utils";

export type AgentKeyPresetId =
  | "readonly_chart"
  | "draft_assistant"
  | "personal_cli"
  | "remote_mcp_http"
  | "custom";
export type AgentChannel = "mcp" | "cli" | "both";
export type AgentScope = "R" | "D" | "C";
export type AgentExpiryPreset = "7d" | "30d" | "90d" | "never";

export interface AgentKeyFormDraft {
  presetId: AgentKeyPresetId;
  name: string;
  channel: AgentChannel;
  scopes: AgentScope[];
  allowedTools: string[];
  allowedCommands: string[];
  accountIds: string[];
  allowedZones: NetworkZone[];
  dailyQuota: number;
  allowSensitive: boolean;
  allowRender: boolean;
  expiry: AgentExpiryPreset;
}

export const REMOTE_KEY_ZONE_OPTIONS: readonly { id: NetworkZone; label: string }[] = [
  { id: "lan", label: "局域网" },
  { id: "tailscale", label: "Tailscale" },
  { id: "public", label: "公网" },
] as const;

export interface AgentKeyPresetTemplate {
  id: Exclude<AgentKeyPresetId, "custom">;
  title: string;
  subtitle: string;
  badges: readonly string[];
  draft: Omit<AgentKeyFormDraft, "presetId" | "accountIds" | "expiry">;
}

export const MCP_TOOL_OPTIONS: readonly { id: string; label: string; scope: AgentScope }[] = [
  { id: "yunshu.ledger.query", label: "查询账目", scope: "R" },
  { id: "yunshu.reports.generate", label: "生成报表", scope: "R" },
  { id: "yunshu.subscriptions.list", label: "订阅列表", scope: "R" },
  { id: "yunshu.cashflow.forecast", label: "现金流预测", scope: "R" },
  { id: "yunshu.reimbursement.list", label: "报销单列表", scope: "R" },
  { id: "yunshu.fx.list", label: "汇率快照", scope: "R" },
  { id: "yunshu.ledger.draft", label: "记账草稿", scope: "D" },
  { id: "yunshu.quick_capture.draft", label: "快速记账草稿", scope: "D" },
  { id: "yunshu.ledger.confirm", label: "确认入账", scope: "C" },
] as const;

export const CLI_COMMAND_OPTIONS: readonly { id: string; label: string }[] = [
  { id: "status", label: "status（状态）" },
  { id: "entries", label: "entries（账目）" },
  { id: "draft", label: "draft（草稿）" },
  { id: "report", label: "report（报表）" },
  { id: "accounts", label: "accounts（账户）" },
  { id: "import", label: "import（导入）" },
] as const;

export const AGENT_KEY_PRESETS: readonly AgentKeyPresetTemplate[] = [
  {
    id: "readonly_chart",
    title: "只读图表助手",
    subtitle: "MCP · 仅 R · 允许渲染图表 · 自动脱敏",
    badges: ["MCP", "仅 R", "允许图表", "自动脱敏"],
    draft: {
      name: "只读图表助手",
      channel: "mcp",
      scopes: ["R"],
      allowedTools: [
        "yunshu.ledger.query",
        "yunshu.reports.generate",
        "yunshu.subscriptions.list",
        "yunshu.cashflow.forecast",
      ],
      allowedCommands: [],
      allowedZones: ["loopback"],
      dailyQuota: 0,
      allowSensitive: false,
      allowRender: true,
    },
  },
  {
    id: "draft_assistant",
    title: "记账草稿助手",
    subtitle: "MCP · R+D · 禁止看资产负债",
    badges: ["MCP", "R+D", "仅记账草稿", "脱敏"],
    draft: {
      name: "记账草稿助手",
      channel: "mcp",
      scopes: ["R", "D"],
      allowedTools: [
        "yunshu.ledger.query",
        "yunshu.ledger.draft",
        "yunshu.quick_capture.draft",
        "yunshu.reimbursement.list",
      ],
      allowedCommands: [],
      allowedZones: ["loopback"],
      dailyQuota: 0,
      allowSensitive: false,
      allowRender: false,
    },
  },
  {
    id: "personal_cli",
    title: "个人终端 CLI Key",
    subtitle: "CLI · R+D · 本地脚本与终端查询",
    badges: ["CLI", "R+D", "允许图表"],
    draft: {
      name: "个人终端 CLI Key",
      channel: "cli",
      scopes: ["R", "D"],
      allowedTools: [],
      allowedCommands: ["status", "entries", "draft", "report", "accounts"],
      allowedZones: ["loopback"],
      dailyQuota: 0,
      allowSensitive: false,
      allowRender: true,
    },
  },
  {
    id: "remote_mcp_http",
    title: "远程 MCP (Streamable HTTP)",
    subtitle: "MCP · R+D · 局域网 / Tailscale · 日配额 200",
    badges: ["远程 HTTP", "R+D", "LAN / TS", "限额 200"],
    draft: {
      name: "远程 MCP 助手",
      channel: "mcp",
      scopes: ["R", "D"],
      allowedTools: [
        "yunshu.ledger.query",
        "yunshu.reports.generate",
        "yunshu.subscriptions.list",
        "yunshu.ledger.draft",
        "yunshu.quick_capture.draft",
      ],
      allowedCommands: [],
      allowedZones: ["lan", "tailscale"],
      dailyQuota: 200,
      allowSensitive: false,
      allowRender: true,
    },
  },
] as const;

export const EXPIRY_OPTIONS: readonly { id: AgentExpiryPreset; label: string; days: number | null }[] = [
  { id: "7d", label: "7 天", days: 7 },
  { id: "30d", label: "30 天", days: 30 },
  { id: "90d", label: "90 天", days: 90 },
  { id: "never", label: "永不过期", days: null },
] as const;

export function createDraftFromPreset(
  presetId: Exclude<AgentKeyPresetId, "custom">,
): AgentKeyFormDraft {
  const found = AGENT_KEY_PRESETS.find((p) => p.id === presetId) ?? AGENT_KEY_PRESETS[0]!;
  return {
    presetId: found.id,
    name: found.draft.name,
    channel: found.draft.channel,
    scopes: [...found.draft.scopes],
    allowedTools: [...found.draft.allowedTools],
    allowedCommands: [...found.draft.allowedCommands],
    accountIds: [],
    allowedZones: [...found.draft.allowedZones],
    dailyQuota: found.draft.dailyQuota,
    allowSensitive: found.draft.allowSensitive,
    allowRender: found.draft.allowRender,
    expiry: "30d",
  };
}

export function computeExpiresAt(expiry: AgentExpiryPreset, now: Date = new Date()): string | undefined {
  const opt = EXPIRY_OPTIONS.find((item) => item.id === expiry);
  if (!opt || opt.days == null) return undefined;
  const target = new Date(now.getTime() + opt.days * 86_400_000);
  return target.toISOString();
}

export function buildMcpConfigSnippet(plaintextKey: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        yunshu: {
          command: "yunshu-mcp",
          env: {
            YUNSHU_MCP_TOKEN: plaintextKey,
          },
        },
      },
    },
    null,
    2,
  );
}

export function buildCliEnvSnippet(plaintextKey: string): string {
  const escaped = plaintextKey.replace(/(["\\$`])/g, "\\$1");
  return `export YUNSHU_CLI_TOKEN="${escaped}"`;
}

export function buildRemoteMcpConfigSnippet(plaintextKey: string, hubBaseUrl?: string): string {
  const origin =
    (hubBaseUrl || "").trim().replace(/\/+$/, "") || "https://your-yunshu-hub:8787";
  return JSON.stringify(
    {
      mcpServers: {
        yunshu: {
          type: "http",
          url: `${origin}/v1/mcp`,
          headers: {
            Authorization: `Bearer ${plaintextKey}`,
          },
        },
      },
    },
    null,
    2,
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  return false;
}

export interface AgentKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When provided, dialog opens directly in one-time plaintext reveal mode (e.g. after RotateKey). */
  initialReveal?: IssuedKeyResult | null;
  accounts: readonly AccountSnapshot[];
  onIssued?: (issued: IssuedKeyResult) => void;
}

export function AgentKeyDialog({
  open,
  onOpenChange,
  initialReveal = null,
  accounts,
  onIssued,
}: AgentKeyDialogProps) {
  const [draft, setDraft] = useState<AgentKeyFormDraft>(() =>
    createDraftFromPreset("readonly_chart"),
  );
  const [customToolsText, setCustomToolsText] = useState("");
  const [customCommandsText, setCustomCommandsText] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedKeyResult | null>(initialReveal);
  const [copiedSlot, setCopiedSlot] = useState<"key" | "mcp" | "remote-mcp" | "cli" | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPassphrase("");
    setCopiedSlot(null);
    if (initialReveal) {
      setIssued(initialReveal);
    } else {
      setIssued(null);
      setDraft(createDraftFromPreset("readonly_chart"));
      setCustomToolsText("");
      setCustomCommandsText("");
    }
  }, [open, initialReveal]);

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.status !== "archived"),
    [accounts],
  );

  const applyPreset = (presetId: Exclude<AgentKeyPresetId, "custom">) => {
    setDraft((prev) => ({
      ...createDraftFromPreset(presetId),
      accountIds: prev.accountIds,
      expiry: prev.expiry,
    }));
    setCustomToolsText("");
    setCustomCommandsText("");
    setError(null);
  };

  const toggleScope = (scope: AgentScope) => {
    setDraft((prev) => {
      const exists = prev.scopes.includes(scope);
      const next = exists
        ? prev.scopes.filter((s) => s !== scope)
        : [...prev.scopes, scope];
      if (next.length === 0) return prev;
      return { ...prev, presetId: "custom", scopes: next };
    });
  };

  const toggleTool = (toolId: string) => {
    setDraft((prev) => {
      const exists = prev.allowedTools.includes(toolId);
      return {
        ...prev,
        presetId: "custom",
        allowedTools: exists
          ? prev.allowedTools.filter((t) => t !== toolId)
          : [...prev.allowedTools, toolId],
      };
    });
  };

  const toggleCommand = (cmd: string) => {
    setDraft((prev) => {
      const exists = prev.allowedCommands.includes(cmd);
      return {
        ...prev,
        presetId: "custom",
        allowedCommands: exists
          ? prev.allowedCommands.filter((c) => c !== cmd)
          : [...prev.allowedCommands, cmd],
      };
    });
  };

  const toggleAccount = (accountId: string) => {
    setDraft((prev) => {
      const exists = prev.accountIds.includes(accountId);
      return {
        ...prev,
        accountIds: exists
          ? prev.accountIds.filter((id) => id !== accountId)
          : [...prev.accountIds, accountId],
      };
    });
  };

  const toggleAllowedZone = (zone: NetworkZone) => {
    setDraft((prev) => {
      const exists = prev.allowedZones.includes(zone);
      const next = exists
        ? prev.allowedZones.filter((z) => z !== zone)
        : [...prev.allowedZones, zone];
      return {
        ...prev,
        presetId: "custom",
        allowedZones: next.length > 0 ? next : ["loopback"],
      };
    });
  };

  const handleCreate = async () => {
    if (submitting) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setError("请填写 Key 名称，便于后续审计与辨识。");
      return;
    }
    if (draft.scopes.length === 0) {
      setError("请至少勾选一个权限级别（R / D / C）。");
      return;
    }
    if (!passphrase) {
      setError("请输入 Owner 主密码以签名签发新 Key。");
      return;
    }

    const extraTools = customToolsText
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const extraCommands = customCommandsText
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const mergedTools =
      draft.channel === "cli"
        ? undefined
        : Array.from(new Set([...draft.allowedTools, ...extraTools]));
    const mergedCommands =
      draft.channel === "mcp"
        ? undefined
        : Array.from(new Set([...draft.allowedCommands, ...extraCommands]));

    const req: CreateAgentKeyRequest = {
      passphrase,
      name: trimmedName,
      channel: draft.channel,
      scopes: draft.scopes,
      allowed_tools: mergedTools && mergedTools.length > 0 ? mergedTools : undefined,
      allowed_commands: mergedCommands && mergedCommands.length > 0 ? mergedCommands : undefined,
      account_ids: draft.accountIds.length > 0 ? draft.accountIds : undefined,
      allow_sensitive: draft.allowSensitive,
      allow_render: draft.allowRender,
      expires_at: computeExpiresAt(draft.expiry),
    };

    setSubmitting(true);
    setError(null);
    try {
      const result = await AgentAuth.createKey(req);
      const hasRemotePolicy =
        draft.dailyQuota > 0 || draft.allowedZones.some((z) => z !== "loopback");
      if (hasRemotePolicy && result.key?.key_id) {
        const zonesWithLoopback: NetworkZone[] = Array.from(
          new Set<NetworkZone>(["loopback", ...draft.allowedZones]),
        );
        await updateSecurityPolicy(
          { baseUrl: getRpcBaseUrl(), accessToken: getRpcAccessToken() },
          result.key.key_id,
          {
            allowed_zones: zonesWithLoopback,
            daily_quota: Math.max(0, Math.round(draft.dailyQuota)),
          },
        ).catch(() => undefined);
      }
      setIssued(result);
      setPassphrase("");
      onIssued?.(result);
    } catch (err) {
      setError(formatUserError(err, "签发 Agent Key").inlineText);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (slot: "key" | "mcp" | "remote-mcp" | "cli", text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedSlot(slot);
      window.setTimeout(() => {
        setCopiedSlot((prev) => (prev === slot ? null : prev));
      }, 2000);
    }
  };

  const showMcpControls = draft.channel === "mcp" || draft.channel === "both";
  const showCliControls = draft.channel === "cli" || draft.channel === "both";

  const revealShowMcp =
    issued != null && (issued.key.channel === "mcp" || issued.key.channel === "both");
  const revealShowCli =
    issued != null && (issued.key.channel === "cli" || issued.key.channel === "both");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        className="max-h-[88vh] overflow-y-auto"
        data-testid="agent-key-dialog"
      >
        {issued ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base font-semibold">
                <ShieldCheck className="size-4 shrink-0 text-positive" strokeWidth={1.75} aria-hidden="true" />
                {initialReveal ? "Key 已轮换 · 请立即保存新明文" : "Agent Key 已签发 · 请立即保存明文"}
              </DialogTitle>
              <DialogDescription className="text-xs">
                该密钥已通过 Ed25519 签名写入本地索引，系统仅保存加盐哈希。
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-4" data-testid="agent-key-reveal-panel">
              {/* 一次性提示 */}
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning-bg px-3.5 py-2.5 text-xs text-warning"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <div className="min-w-0 leading-5">
                  <p className="font-semibold">关闭弹窗后将无法再次查看，仅存哈希</p>
                  <p className="mt-0.5 text-foreground/80">
                    若后续遗失或怀疑泄露，请直接在控制台「轮换 Key」或「永久吊销」。
                  </p>
                </div>
              </div>

              {/* 明文 Key */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    完整明文 Key（{issued.key.name}）
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="text-2xs">
                      {issued.key.channel.toUpperCase()}
                    </Badge>
                    {issued.key.scopes.map((sc) => (
                      <Badge key={sc} variant="secondary" className="text-2xs">
                        {sc}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 p-2.5">
                  <code
                    className="min-w-0 flex-1 break-all font-mono text-xs text-foreground"
                    data-testid="agent-key-plaintext"
                  >
                    {issued.plaintext_key}
                  </code>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="copy-plaintext-key-btn"
                    onClick={() => void handleCopy("key", issued.plaintext_key)}
                  >
                    {copiedSlot === "key" ? (
                      <>
                        <Check className="size-3.5 text-positive" aria-hidden="true" />
                        已复制
                      </>
                    ) : (
                      <>
                        <Copy className="size-3.5" aria-hidden="true" />
                        复制 Key
                      </>
                    )}
                  </Button>
                </div>
              </div>

              {/* MCP JSON 配置片段 */}
              {revealShowMcp && (
                <div className="flex flex-col gap-1.5" data-testid="agent-key-mcp-snippet">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <KeyRound className="size-3.5 text-muted-foreground" aria-hidden="true" />
                      MCP 客户端 JSON 配置片段（含 YUNSHU_MCP_TOKEN）
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="copy-mcp-snippet-btn"
                      onClick={() =>
                        void handleCopy("mcp", buildMcpConfigSnippet(issued.plaintext_key))
                      }
                    >
                      {copiedSlot === "mcp" ? (
                        <>
                          <Check className="size-3 text-positive" aria-hidden="true" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" aria-hidden="true" />
                          复制 JSON
                        </>
                      )}
                    </Button>
                  </div>
                  <pre className="overflow-x-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5 text-foreground">
                    {buildMcpConfigSnippet(issued.plaintext_key)}
                  </pre>
                </div>
              )}

              {/* 远程 Streamable HTTP MCP JSON 片段 */}
              {revealShowMcp && draft.allowedZones.some((z) => z !== "loopback") && (
                <div className="flex flex-col gap-1.5" data-testid="agent-key-remote-mcp-snippet">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <Globe className="size-3.5 text-muted-foreground" aria-hidden="true" />
                      远程 Streamable HTTP MCP 配置片段（/v1/mcp）
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="copy-remote-mcp-snippet-btn"
                      onClick={() =>
                        void handleCopy(
                          "remote-mcp",
                          buildRemoteMcpConfigSnippet(issued.plaintext_key, getRpcBaseUrl()),
                        )
                      }
                    >
                      {copiedSlot === "remote-mcp" ? (
                        <>
                          <Check className="size-3 text-positive" aria-hidden="true" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" aria-hidden="true" />
                          复制远程 JSON
                        </>
                      )}
                    </Button>
                  </div>
                  <pre className="overflow-x-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5 text-foreground">
                    {buildRemoteMcpConfigSnippet(issued.plaintext_key, getRpcBaseUrl())}
                  </pre>
                </div>
              )}

              {/* CLI 环境变量片段 */}
              {revealShowCli && (
                <div className="flex flex-col gap-1.5" data-testid="agent-key-cli-snippet">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <Terminal className="size-3.5 text-muted-foreground" aria-hidden="true" />
                      CLI 终端环境变量片段
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="copy-cli-snippet-btn"
                      onClick={() =>
                        void handleCopy("cli", buildCliEnvSnippet(issued.plaintext_key))
                      }
                    >
                      {copiedSlot === "cli" ? (
                        <>
                          <Check className="size-3 text-positive" aria-hidden="true" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" aria-hidden="true" />
                          复制命令
                        </>
                      )}
                    </Button>
                  </div>
                  <pre className="overflow-x-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5 text-foreground">
                    {buildCliEnvSnippet(issued.plaintext_key)}
                  </pre>
                </div>
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                size="sm"
                data-testid="agent-key-reveal-done-btn"
                onClick={() => onOpenChange(false)}
              >
                我已安全保存，关闭
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base font-semibold">
                <KeyRound className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                签发新的 Agent Key
              </DialogTitle>
              <DialogDescription className="text-xs">
                先选择一键场景预设，再按需微调渠道、权限级别、工具白名单、账户范围与脱敏边界。
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-col gap-4">
              {/* 1. 一键场景预设 */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-muted-foreground">一键场景预设</span>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {AGENT_KEY_PRESETS.map((preset) => {
                    const active = draft.presetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`agent-preset-${preset.id}`}
                        onClick={() => applyPreset(preset.id)}
                        className={cn(
                          "flex min-w-0 flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-colors",
                          active
                            ? "border-ring bg-muted/60"
                            : "border-border bg-background hover:bg-muted/40",
                        )}
                      >
                        <span className="text-sm font-medium text-foreground">{preset.title}</span>
                        <span className="text-xs leading-4 text-muted-foreground">
                          {preset.subtitle}
                        </span>
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {preset.badges.map((badge) => (
                            <span
                              key={badge}
                              className="rounded border border-border bg-background px-1.5 py-0.5 text-2xs text-muted-foreground"
                            >
                              {badge}
                            </span>
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. 名称 & 渠道 */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="agent-key-name" className="text-xs font-medium text-foreground">
                    Key 名称
                  </label>
                  <Input
                    id="agent-key-name"
                    data-testid="agent-key-name-input"
                    value={draft.name}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, name: e.target.value }))
                    }
                    placeholder="例如：Claude 只读图表助手"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-foreground">允许渠道</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: "mcp", label: "MCP" },
                        { id: "cli", label: "CLI" },
                        { id: "both", label: "MCP+CLI" },
                      ] as const
                    ).map((ch) => (
                      <Button
                        key={ch.id}
                        type="button"
                        size="sm"
                        variant={draft.channel === ch.id ? "default" : "outline"}
                        data-testid={`agent-channel-${ch.id}`}
                        onClick={() =>
                          setDraft((prev) => ({ ...prev, presetId: "custom", channel: ch.id }))
                        }
                      >
                        {ch.label}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>

              {/* 3. 权限级 R / D / C */}
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">权限级别（可多选）</span>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(
                    [
                      { id: "R", title: "R · 只读查询", desc: "读取账目与统计报表" },
                      { id: "D", title: "D · 草稿提议", desc: "创建待确认草稿，不直接落账" },
                      { id: "C", title: "C · 确认写入", desc: "允许确认或变更已落账记录" },
                    ] as const
                  ).map((sc) => {
                    const checked = draft.scopes.includes(sc.id);
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        data-testid={`agent-scope-${sc.id}`}
                        aria-pressed={checked}
                        onClick={() => toggleScope(sc.id)}
                        className={cn(
                          "flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors",
                          checked
                            ? "border-ring bg-muted/60"
                            : "border-border bg-background hover:bg-muted/30",
                        )}
                      >
                        <span className="text-xs font-semibold text-foreground">{sc.title}</span>
                        <span className="text-2xs text-muted-foreground">{sc.desc}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 4. 工具 / 命令白名单 */}
              {showMcpControls && (
                <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      允许 MCP 工具白名单（留空则按权限级放行）
                    </span>
                    <span className="text-2xs text-muted-foreground">
                      已选 {draft.allowedTools.length} 项
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {MCP_TOOL_OPTIONS.map((tool) => {
                      const active = draft.allowedTools.includes(tool.id);
                      return (
                        <Button
                          key={tool.id}
                          type="button"
                          size="xs"
                          variant={active ? "default" : "outline"}
                          onClick={() => toggleTool(tool.id)}
                        >
                          {tool.label} ({tool.scope})
                        </Button>
                      );
                    })}
                  </div>
                  <Input
                    value={customToolsText}
                    onChange={(e) => setCustomToolsText(e.target.value)}
                    placeholder="补充自定义工具名，多个用英文逗号分隔（可选）"
                    className="h-8 text-xs"
                  />
                </div>
              )}

              {showCliControls && (
                <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      允许 CLI 命令白名单（留空则按权限级放行）
                    </span>
                    <span className="text-2xs text-muted-foreground">
                      已选 {draft.allowedCommands.length} 项
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {CLI_COMMAND_OPTIONS.map((cmd) => {
                      const active = draft.allowedCommands.includes(cmd.id);
                      return (
                        <Button
                          key={cmd.id}
                          type="button"
                          size="xs"
                          variant={active ? "default" : "outline"}
                          onClick={() => toggleCommand(cmd.id)}
                        >
                          {cmd.label}
                        </Button>
                      );
                    })}
                  </div>
                  <Input
                    value={customCommandsText}
                    onChange={(e) => setCustomCommandsText(e.target.value)}
                    placeholder="补充自定义命令名，多个用英文逗号分隔（可选）"
                    className="h-8 text-xs"
                  />
                </div>
              )}

              {/* 5. 账户范围限制 */}
              {activeAccounts.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      限制可见账户范围（不选则默认全部账户）
                    </span>
                    <span className="text-2xs text-muted-foreground">
                      {draft.accountIds.length === 0
                        ? "全部账户"
                        : `仅限 ${draft.accountIds.length} 个账户`}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeAccounts.map((acc) => {
                      const selected = draft.accountIds.includes(acc.account_id);
                      return (
                        <Button
                          key={acc.account_id}
                          type="button"
                          size="xs"
                          variant={selected ? "default" : "outline"}
                          onClick={() => toggleAccount(acc.account_id)}
                        >
                          {acc.name}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 6. 远程网段边界与每日配额（安全哨兵） */}
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/20 p-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <span className="flex items-center gap-1 text-xs font-medium text-foreground">
                    <Globe className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    允许远程来源网段（本机始终放行）
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {REMOTE_KEY_ZONE_OPTIONS.map((zone) => {
                      const active = draft.allowedZones.includes(zone.id);
                      return (
                        <Button
                          key={zone.id}
                          type="button"
                          size="xs"
                          variant={active ? "default" : "outline"}
                          data-testid={`agent-zone-${zone.id}`}
                          onClick={() => toggleAllowedZone(zone.id)}
                        >
                          {zone.label}
                        </Button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="agent-key-daily-quota" className="text-xs font-medium text-foreground">
                    每日调用配额（0 表示不限）
                  </label>
                  <Input
                    id="agent-key-daily-quota"
                    data-testid="agent-key-daily-quota-input"
                    type="number"
                    min={0}
                    value={draft.dailyQuota}
                    onChange={(e) => {
                      const val = Math.max(0, Number.parseInt(e.target.value || "0", 10) || 0);
                      setDraft((prev) => ({ ...prev, presetId: "custom", dailyQuota: val }));
                    }}
                    className="num h-8 text-xs"
                  />
                </div>
              </div>

              {/* 7. 脱敏与图表渲染开关 + 有效期 */}
              <div className="grid grid-cols-1 gap-2 rounded-lg border border-border p-3 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-foreground">允许查看敏感字段</span>
                    <span className="block text-2xs text-muted-foreground">
                      关闭时自动脱敏账号尾号、备注与敏感商户信息
                    </span>
                  </span>
                  <Switch
                    checked={draft.allowSensitive}
                    onCheckedChange={(checked) =>
                      setDraft((prev) => ({
                        ...prev,
                        presetId: "custom",
                        allowSensitive: checked,
                      }))
                    }
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block text-xs font-medium text-foreground">允许图表渲染</span>
                    <span className="block text-2xs text-muted-foreground">
                      允许助手调用图表可视化与汇总视图
                    </span>
                  </span>
                  <Switch
                    checked={draft.allowRender}
                    onCheckedChange={(checked) =>
                      setDraft((prev) => ({
                        ...prev,
                        presetId: "custom",
                        allowRender: checked,
                      }))
                    }
                  />
                </label>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">密钥有效期</span>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {EXPIRY_OPTIONS.map((opt) => (
                    <Button
                      key={opt.id}
                      type="button"
                      size="sm"
                      variant={draft.expiry === opt.id ? "default" : "outline"}
                      data-testid={`agent-expiry-${opt.id}`}
                      onClick={() => setDraft((prev) => ({ ...prev, expiry: opt.id }))}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </div>
              </div>

              {/* 7. Owner 主密码确认 */}
              <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/30 p-3">
                <label
                  htmlFor="agent-key-passphrase"
                  className="flex items-center gap-1.5 text-xs font-medium text-foreground"
                >
                  <Lock className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Owner 主密码（解锁 Ed25519 私钥签名签发）
                </label>
                <Input
                  id="agent-key-passphrase"
                  data-testid="agent-key-passphrase-input"
                  type="password"
                  autoComplete="current-password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleCreate();
                    }
                  }}
                  placeholder="输入已设置的 Owner 主密码"
                />
              </div>

              {error && (
                <p
                  role="alert"
                  className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
                >
                  {error}
                </p>
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="agent-key-submit-btn"
                onClick={() => void handleCreate()}
                disabled={submitting}
              >
                {submitting ? "签发中…" : "确认签发 Key"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
