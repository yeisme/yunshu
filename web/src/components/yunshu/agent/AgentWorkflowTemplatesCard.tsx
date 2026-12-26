import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Laptop, ShieldCheck, Copy, Database, Globe, Terminal } from "@/lib/ink-icons";
import { Bot, Code2, Workflow, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Panel, SubNav, type SubNavOption } from "@/components/yunshu/kit";
import { cn } from "@/lib/utils";

export type AgentWorkflowId = "claude" | "codex" | "feishu-deepseek" | "cli-sqlite";
export type AgentTemplatePlatform = "macos" | "linux" | "windows";
export type AgentTransportMode = "local" | "remote";

export const DEFAULT_AGENT_DB_PATH_MACOS = "~/Library/Application Support/Yunshu/yunshu.db";
export const DEFAULT_MCP_BINARY_PATH_MACOS = "/usr/local/bin/yunshu-mcp";
export const DEFAULT_AGENT_DB_PATH_LINUX = "~/.config/Yunshu/yunshu.db";
export const DEFAULT_MCP_BINARY_PATH_LINUX = "~/.local/bin/yunshu-mcp";
export const DEFAULT_AGENT_DB_PATH_WINDOWS = "%APPDATA%\\Yunshu\\yunshu.db";
export const DEFAULT_MCP_BINARY_PATH_WINDOWS = "C:\\Program Files\\Yunshu\\yunshu-mcp.exe";

export const DEFAULT_AGENT_DB_PATH = DEFAULT_AGENT_DB_PATH_MACOS;
export const DEFAULT_MCP_BINARY_PATH = DEFAULT_MCP_BINARY_PATH_MACOS;

export function detectAgentTemplatePlatform(
  platformOverride?: string,
  uaOverride?: string,
): AgentTemplatePlatform {
  if (
    platformOverride === undefined &&
    uaOverride === undefined &&
    typeof document !== "undefined"
  ) {
    const domPlatform = document.documentElement?.dataset?.platform;
    if (domPlatform === "macos" || domPlatform === "windows" || domPlatform === "linux") return domPlatform;
  }
  const plat =
    platformOverride ?? (typeof navigator !== "undefined" ? (navigator.platform ?? "") : "");
  const ua =
    uaOverride ?? (typeof navigator !== "undefined" ? (navigator.userAgent ?? "") : "");
  const combined = `${plat} ${ua}`;
  if (/mac|darwin/i.test(combined)) return "macos";
  if (/win/i.test(combined)) return "windows";
  if (/linux/i.test(combined)) return "linux";
  return "macos";
}

export interface AgentWorkflowTemplate {
  readonly id: AgentWorkflowId;
  readonly platform: AgentTemplatePlatform;
  readonly tabLabel: string;
  readonly title: string;
  readonly subtitle: string;
  readonly badge: string;
  readonly icon: LucideIcon;
  readonly languageLabel: string;
  readonly snippet: string;
  readonly highlights: readonly string[];
}

export interface AgentWorkflowTemplatesOptions {
  platform?: AgentTemplatePlatform;
  dbPath?: string;
  mcpBinaryPath?: string;
  hubUrl?: string;
}

const platformPaths = {
  macos: { label: "macOS", db: DEFAULT_AGENT_DB_PATH_MACOS, mcp: DEFAULT_MCP_BINARY_PATH_MACOS },
  linux: { label: "Linux", db: DEFAULT_AGENT_DB_PATH_LINUX, mcp: DEFAULT_MCP_BINARY_PATH_LINUX },
  windows: { label: "Windows", db: DEFAULT_AGENT_DB_PATH_WINDOWS, mcp: DEFAULT_MCP_BINARY_PATH_WINDOWS },
} as const;

function posixArg(value: string): string {
  if (value.startsWith("~/")) return "~/" + posixArg(value.slice(2));
  return /^[a-zA-Z0-9_./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

function powerShellArg(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

export function buildAgentWorkflowTemplates(
  opts: AgentWorkflowTemplatesOptions = {},
): readonly AgentWorkflowTemplate[] {
  const platform = opts.platform ?? "macos";
  const defaults = platformPaths[platform];
  const isWindows = platform === "windows";
  const customDb = opts.dbPath?.trim();
  const dbPath = customDb || defaults.db;
  const mcpBinary = opts.mcpBinaryPath?.trim() || defaults.mcp;
  const cli = isWindows ? "yunshu-cli.exe" : "yunshu";
  const dbArg = isWindows
    ? (customDb ? powerShellArg(customDb) : '"$env:APPDATA\\Yunshu\\yunshu.db"')
    : posixArg(dbPath);
  const mcpArgs = ["--token-env", "YUNSHU_AGENT_KEY"];
  // Without --db the server resolves the OS config directory (including XDG_CONFIG_HOME).
  if (customDb) mcpArgs.push("--db", customDb);
  // JSON and TOML clients launch a process directly, so a home-relative command needs a shell.
  const homeRelative = !isWindows && mcpBinary.startsWith("~/");
  const command = homeRelative ? "/bin/sh" : mcpBinary;
  const args = homeRelative
    ? ["-c", `exec ${posixArg(mcpBinary)} "$@"`, "yunshu-mcp", ...mcpArgs]
    : mcpArgs;
  const key = "<填写云枢签发的 ys_mcp_... 密钥>";
  const claudeJson = JSON.stringify({
    mcpServers: { yunshu: { command, args, env: { YUNSHU_AGENT_KEY: key } } },
  }, null, 2);

  const shellArg = isWindows ? powerShellArg : posixArg;
  const codexSnippet = [
    "# 在终端注册，或使用下方 TOML 配置。",
    `codex mcp add yunshu --env YUNSHU_AGENT_KEY="${key}" -- ${shellArg(mcpBinary)} ${mcpArgs.map(shellArg).join(" ")}`,
    "",
    isWindows ? "# %USERPROFILE%\\.codex\\config.toml" : "# ~/.codex/config.toml",
    "[mcp_servers.yunshu]",
    `command = ${JSON.stringify(command)}`,
    `args = ${JSON.stringify(args)}`,
    "[mcp_servers.yunshu.env]",
    `YUNSHU_AGENT_KEY = ${JSON.stringify(key)}`,
  ].join("\n");

  const feishuDeepseekSnippet = [
    `# 飞书 + DeepSeek (dsh) · ${defaults.label}`,
    "# 从飞书消息提取金额、商户和日期，用已签发的 CLI 密钥预览。",
    isWindows
      ? '$env:YUNSHU_AGENT_KEY = "<填写 ys_cli_... 密钥>"'
      : 'export YUNSHU_AGENT_KEY="<填写 ys_cli_... 密钥>"',
    `${cli} ledger add --db ${dbArg} --amount 38.50 --merchant "星巴克" --dry-run`,
    "# 核对预览后，将 --dry-run 换成 --yes 写入待审队列。",
    "",
    "# 用上一步返回的条目 ID 保存票据（MCP 工具为 attach_evidence_url）。",
    `${cli} ledger attach --db ${dbArg} --entry "<entry_id>" --url "https://files.example.com/receipt.jpg" --mode archive --role receipt`,
  ].join("\n");

  const cliSqliteSnippet = [
    `${cli} ledger add --db ${dbArg} --amount 68.00 --merchant "盒马鲜生" --dry-run`,
    `${cli} ledger attach --db ${dbArg} --entry "<entry_id>" --url "https://files.example.com/bill.pdf" --mode link --role invoice`,
    `${cli} subscription list --db ${dbArg} --json`,
    "",
    "# 只读查看最近十笔已确认账目，amount_minor 以最小货币单位计。",
    `${isWindows ? "sqlite3.exe" : "sqlite3"} -readonly ${dbArg} "SELECT business_date, merchant_name, amount_minor, currency FROM ledger_entries WHERE status = 'confirmed' ORDER BY occurred_at_epoch_ms DESC LIMIT 10;"`,
  ].join("\n");

  return [
    {
      id: "claude",
      platform,
      tabLabel: "Claude MCP",
      title: "Claude Desktop / Cursor / Claude Code (MCP)",
      subtitle: `把 JSON 加入客户端的 MCP 配置，填写密钥。系统默认账本位于 ${defaults.db}。`,
      badge: "Stdio",
      icon: Bot,
      languageLabel: "JSON",
      snippet: claudeJson,
      highlights: [
        "支持 R/D/C 分级权限与高风险二次确认令牌",
        "全程 Stdio 本机通信，不暴露公网端口",
      ],
    },
    {
      id: "codex",
      platform,
      tabLabel: "Codex CLI",
      title: "Codex CLI (MCP)",
      subtitle: "使用 codex mcp add 注册，或将 TOML 段落写入用户配置。",
      badge: "Codex CLI",
      icon: Code2,
      languageLabel: isWindows ? "PowerShell / TOML" : "Shell / TOML",
      snippet: codexSnippet,
      highlights: [
        isWindows ? "与 %USERPROFILE%\\.codex\\config.toml 完整兼容" : "与 ~/.codex/config.toml 完整兼容",
        "含密钥的配置保存在用户目录",
      ],
    },
    {
      id: "feishu-deepseek",
      platform,
      tabLabel: "飞书 + DeepSeek",
      title: "飞书 + DeepSeek (dsh) 日常自动记账模板",
      subtitle: "从飞书消息提取消费记录，预览金额与商户后再提交。",
      badge: "待确认账目",
      icon: Workflow,
      languageLabel: isWindows ? "Workflow / PowerShell" : "Workflow / Shell",
      snippet: feishuDeepseekSnippet,
      highlights: [
        "草稿确认后计入报表",
        "支持远程票据 URL 安全抓取落盘（archive）或轻量外链引用（link）",
      ],
    },
    {
      id: "cli-sqlite",
      platform,
      tabLabel: "CLI & SQLite",
      title: isWindows ? "原生 yunshu-cli.exe 与只读 SQLite 直查" : "原生 yunshu CLI 与只读 SQLite 直查",
      subtitle: "用命令行预览支出、附加票据，或用 SQLite 只读查询已确认账目。",
      badge: "SQLite",
      icon: Database,
      languageLabel: isWindows ? "PowerShell / SQL" : "Shell / SQL",
      snippet: cliSqliteSnippet,
      highlights: [
        "amount_minor 以最小货币单位计，如人民币分",
        "通过云枢修改账目时会写入审计记录",
      ],
    },
  ];
}

export function buildRemoteWorkflowTemplates(
  opts: AgentWorkflowTemplatesOptions = {},
): readonly AgentWorkflowTemplate[] {
  const platform = opts.platform ?? "macos";
  const defaults = platformPaths[platform];
  const isWindows = platform === "windows";
  const cli = isWindows ? "yunshu-cli.exe" : "yunshu";
  const origin =
    (opts.hubUrl || "").trim().replace(/\/+$/, "") || "https://your-yunshu-hub:8787";
  const mcpUrl = `${origin}/v1/mcp`;
  const key = "<填写云枢签发的 ys_mcp_... 密钥>";

  const claudeRemoteJson = JSON.stringify(
    {
      mcpServers: {
        yunshu: {
          type: "http",
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${key}`,
          },
        },
      },
    },
    null,
    2,
  );

  const codexRemoteSnippet = [
    "# 远程 Streamable HTTP MCP 注册（无需本机 SQLite）",
    isWindows
      ? `$env:YUNSHU_AGENT_KEY = "${key}"`
      : `export YUNSHU_AGENT_KEY="${key}"`,
    `codex mcp add yunshu --url ${JSON.stringify(mcpUrl)} --bearer-token-env-var YUNSHU_AGENT_KEY`,
    "",
    isWindows ? "# %USERPROFILE%\\.codex\\config.toml" : "# ~/.codex/config.toml",
    "[mcp_servers.yunshu]",
    `url = ${JSON.stringify(mcpUrl)}`,
    'bearer_token_env_var = "YUNSHU_AGENT_KEY"',
  ].join("\n");

  const dshRemoteSnippet = [
    `# 飞书 + DeepSeek (dsh) 远程接入 · ${defaults.label}`,
    "# 方式一：已信任设备免密登录远程中枢（不落盘主密码）",
    `${cli} login --hub ${JSON.stringify(origin)}`,
    `${cli} ledger add --hub ${JSON.stringify(origin)} --amount 38.50 --merchant "星巴克" --dry-run`,
    "",
    "# 方式二：使用 yst_ 收件令牌直接推送待确认草稿",
    `curl -sS -X POST ${JSON.stringify(`${origin}/v1/ingress/capture`)} \\`,
    '  -H "Authorization: Bearer <填写 yst_... 收件令牌>" \\',
    '  -H "Content-Type: application/json" \\',
    '  -d \'{"idempotency_key":"dsh-001","source":"feishu","text":"星巴克 38.50"}\'',
  ].join("\n");

  const cliRemoteSnippet = [
    "# 远程 CLI 登录与多 Hub 上下文切换（零本地 SQLite）",
    `${cli} login --hub ${JSON.stringify(origin)}`,
    `${cli} whoami --json`,
    `${cli} today --hub ${JSON.stringify(origin)}`,
    "",
    "# 启动远端值守 Worker 节点（认领异步财务巡检任务）",
    `${cli} agent worker --hub ${JSON.stringify(origin)}`,
  ].join("\n");

  return [
    {
      id: "claude",
      platform,
      tabLabel: "Claude MCP",
      title: "Claude Desktop / Cursor / Claude Code (Streamable HTTP)",
      subtitle: `通过远程 Streamable HTTP 端点 ${mcpUrl} 接入，C 级操作自动进入纸质审批笺叠。`,
      badge: "Streamable HTTP",
      icon: Bot,
      languageLabel: "JSON",
      snippet: claudeRemoteJson,
      highlights: [
        "零正缓存动态鉴权，Kill Switch 立即生效",
        "支持远端 R/D 执行与 C 级异步落印审批",
      ],
    },
    {
      id: "codex",
      platform,
      tabLabel: "Codex CLI",
      title: "Codex CLI (Streamable HTTP /v1/mcp)",
      subtitle: "通过 HTTPS + Bearer Token 直连远程云枢中枢，无需同步本地账本文件。",
      badge: "Remote MCP",
      icon: Code2,
      languageLabel: isWindows ? "PowerShell / TOML" : "Shell / TOML",
      snippet: codexRemoteSnippet,
      highlights: [
        "令牌仅经环境变量注入，不写入明文配置文件",
        "自动受安全哨兵网段与每日配额保护",
      ],
    },
    {
      id: "feishu-deepseek",
      platform,
      tabLabel: "飞书 + DeepSeek",
      title: "飞书 + DeepSeek (DSH 远程接入)",
      subtitle: "通过远程 CLI 或 yst_ 多源收件入口提交待确认草稿并实时推送 SSE。",
      badge: "Remote Ingress",
      icon: Workflow,
      languageLabel: isWindows ? "PowerShell" : "Shell / cURL",
      snippet: dshRemoteSnippet,
      highlights: [
        "默认写入待审草稿并携带 source_channel 溯源",
        "支持 idempotency_key 幂等防重",
      ],
    },
    {
      id: "cli-sqlite",
      platform,
      tabLabel: "远程 CLI",
      title: "远程 yunshu CLI 与值守 Worker",
      subtitle: "无头终端通过 6 位印码登录中枢，零本地数据库执行查询或认领值守日程。",
      badge: "Remote CLI",
      icon: Database,
      languageLabel: isWindows ? "PowerShell" : "Shell",
      snippet: cliRemoteSnippet,
      highlights: [
        "凭据托管于系统钥匙串，支持多 Hub 上下文切换",
        "C 级命令传 --wait 实时等待已信任设备落印",
      ],
    },
  ];
}

export interface AgentWorkflowTemplatesCardProps {
  dbPath?: string;
  mcpBinaryPath?: string;
  hubUrl?: string;
  defaultTransport?: AgentTransportMode;
  defaultWorkflow?: AgentWorkflowId;
  defaultPlatform?: AgentTemplatePlatform;
  onCopy?: (template: AgentWorkflowTemplate) => void;
  className?: string;
}

const TRANSPORT_OPTIONS: readonly SubNavOption<AgentTransportMode>[] = [
  { value: "local", label: "本机 Stdio", icon: Laptop, testId: "agent-workflow-transport-local" },
  { value: "remote", label: "远程 Streamable HTTP", icon: Globe, testId: "agent-workflow-transport-remote" },
] as const;

const PLATFORM_OPTIONS: readonly { id: AgentTemplatePlatform; label: string }[] = [
  { id: "macos", label: "macOS" },
  { id: "linux", label: "Linux" },
  { id: "windows", label: "Windows" },
];

export function AgentWorkflowTemplatesCard({
  dbPath,
  mcpBinaryPath,
  hubUrl,
  defaultTransport = "local",
  defaultWorkflow = "claude",
  defaultPlatform,
  onCopy,
  className,
}: AgentWorkflowTemplatesCardProps) {
  const [transport, setTransport] = useState<AgentTransportMode>(defaultTransport);
  const [platform, setPlatform] = useState<AgentTemplatePlatform>(
    () => defaultPlatform ?? detectAgentTemplatePlatform(),
  );
  const [activeId, setActiveId] = useState<AgentWorkflowId>(defaultWorkflow);
  const [copiedId, setCopiedId] = useState<AgentWorkflowId | null>(null);
  const timerRef = useRef<number | null>(null);

  const templates = useMemo(
    () =>
      transport === "remote"
        ? buildRemoteWorkflowTemplates({ platform, hubUrl })
        : buildAgentWorkflowTemplates({ platform, dbPath, mcpBinaryPath }),
    [transport, platform, dbPath, mcpBinaryPath, hubUrl],
  );
  const active = templates.find((t) => t.id === activeId) ?? templates[0]!;

  useEffect(() => {
    return () => {
      if (timerRef.current != null && typeof window !== "undefined") {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleSelectPlatform = (next: AgentTemplatePlatform) => {
    setPlatform(next);
    setCopiedId(null);
  };

  const handleCopy = async () => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(active.snippet);
      }
      setCopiedId(active.id);
      onCopy?.(active);
      if (typeof window !== "undefined") {
        if (timerRef.current != null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopiedId(null), 1800);
      }
    } catch {
      setCopiedId(null);
    }
  };

  const ActiveIcon = active.icon;
  const isCopied = copiedId === active.id;

  return (
    <Panel
      padding="default"
      data-testid="agent-workflow-templates-card"
      data-transport={transport}
      className={cn("flex min-w-0 flex-col gap-4", className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span
            className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-primary/14 text-primary"
            aria-hidden="true"
          >
            <Terminal className="size-4" strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">连接与命令示例</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              切换本机 Stdio 或远程 Streamable HTTP（/v1/mcp），复制客户端配置。
            </p>
          </div>
        </div>

        <SubNav
          ariaLabel="切换本机与远程接入协议"
          size="sm"
          testId="agent-workflow-transport-toggle"
          value={transport}
          onChange={(next) => {
            setTransport(next);
            setCopiedId(null);
          }}
          options={TRANSPORT_OPTIONS}
        />
      </div>

      <div className="flex max-w-full flex-wrap items-center justify-between gap-2">
        <SubNav
          ariaLabel="选择 Agent 接入模板"
          size="sm"
          testId="agent-workflow-tabs"
          value={activeId}
          onChange={setActiveId}
          options={templates.map((t) => ({
            value: t.id,
            label: t.tabLabel,
            icon: t.icon,
          }))}
        />

        <div
          role="group"
          aria-label="切换配置模板操作系统"
          data-testid="agent-workflow-platform-toggle"
          className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border-hairline bg-muted/60 p-0.5"
        >
          {PLATFORM_OPTIONS.map((opt) => {
            const selected = platform === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={selected}
                data-active={selected ? "true" : "false"}
                data-testid={`agent-workflow-platform-${opt.id}`}
                onClick={() => handleSelectPlatform(opt.id)}
                className={cn(
                  "min-h-7 cursor-pointer rounded-md px-2.5 text-2xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  selected
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 当前工作流面板（单层扁平轻槽，零嵌套 Card） */}
      <div
        role="tabpanel"
        data-platform={platform}
        data-testid={`agent-workflow-panel-${active.id}`}
        className="flex min-w-0 flex-col gap-3 rounded-xl border border-border-hairline bg-muted/20 p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <span
              className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-border-hairline bg-card text-foreground"
              aria-hidden="true"
            >
              <ActiveIcon className="size-3.5" strokeWidth={1.85} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">{active.title}</h3>
                <span className="rounded-full border border-border-hairline bg-card px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                  {active.badge}
                </span>
              </div>
              <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{active.subtitle}</p>
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            variant={isCopied ? "secondary" : "outline"}
            data-testid={`agent-workflow-copy-${active.id}`}
            onClick={() => void handleCopy()}
            className="shrink-0 max-md:h-9"
          >
            {isCopied ? (
              <>
                <Check className="size-3.5 text-positive" strokeWidth={2} aria-hidden="true" />
                已复制
              </>
            ) : (
              <>
                <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                复制模板
              </>
            )}
          </Button>
        </div>

        <div className="min-w-0 overflow-hidden rounded-xl border border-border-hairline bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline bg-muted/35 px-3 py-1.5 text-2xs text-muted-foreground">
            <span className="font-mono font-medium">{active.languageLabel}</span>
            <span>
              {platformPaths[platform].label}
            </span>
          </div>
          <pre
            data-testid={`agent-workflow-code-${active.id}`}
            className="max-w-full overflow-x-auto p-3.5 font-mono text-xs leading-5 text-foreground"
          >
            <code>{active.snippet}</code>
          </pre>
        </div>

        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-2xs text-muted-foreground">
          {active.highlights.map((item) => (
            <li key={item} className="inline-flex items-center gap-1.5">
              <ShieldCheck className="size-3.5 shrink-0 text-positive" strokeWidth={1.8} aria-hidden="true" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}
