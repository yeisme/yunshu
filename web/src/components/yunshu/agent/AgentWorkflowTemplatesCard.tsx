import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  Code2,
  Copy,
  Database,
  ShieldCheck,
  Terminal,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SpatialCard, SpatialSegmentedControl } from "@/components/yunshu/spatial";
import { cn } from "@/lib/utils";

export type AgentWorkflowId = "claude" | "codex" | "feishu-deepseek" | "cli-sqlite";
export type AgentTemplatePlatform = "macos" | "windows";

export const DEFAULT_AGENT_DB_PATH_MACOS = "~/Library/Application Support/Yunshu/yunshu.db";
export const DEFAULT_MCP_BINARY_PATH_MACOS = "/Applications/云枢.app/Contents/MacOS/yunshu-mcp";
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
    if (domPlatform === "windows") return "windows";
    if (domPlatform === "macos") return "macos";
  }
  const plat =
    platformOverride ?? (typeof navigator !== "undefined" ? (navigator.platform ?? "") : "");
  const ua =
    uaOverride ?? (typeof navigator !== "undefined" ? (navigator.userAgent ?? "") : "");
  const combined = `${plat} ${ua}`;
  return /win/i.test(combined) && !/mac|darwin/i.test(combined) ? "windows" : "macos";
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
}

function toPowerShellDbPath(dbPath: string): string {
  return dbPath.replace(/^%APPDATA%/i, "$env:APPDATA");
}

function quotePosixArg(raw: string): string {
  return /\s/.test(raw) ? `"${raw}"` : raw;
}

export function buildAgentWorkflowTemplates(
  opts: AgentWorkflowTemplatesOptions = {},
): readonly AgentWorkflowTemplate[] {
  const platform: AgentTemplatePlatform = opts.platform ?? "macos";
  const isWindows = platform === "windows";
  const dbPath =
    (opts.dbPath ?? "").trim() ||
    (isWindows ? DEFAULT_AGENT_DB_PATH_WINDOWS : DEFAULT_AGENT_DB_PATH_MACOS);
  const mcpBinary =
    (opts.mcpBinaryPath ?? "").trim() ||
    (isWindows ? DEFAULT_MCP_BINARY_PATH_WINDOWS : DEFAULT_MCP_BINARY_PATH_MACOS);

  const claudeJson = JSON.stringify(
    {
      mcpServers: {
        yunshu: {
          command: mcpBinary,
          args: ["--db", dbPath],
          env: {
            YUNSHU_AGENT_KEY: "<在此粘贴在云枢签发的 ys_mcp_... 密钥>",
          },
        },
      },
    },
    null,
    2,
  );

  const posixDbArg = quotePosixArg(dbPath);
  const posixMcpArg = quotePosixArg(mcpBinary);
  const psDbPath = toPowerShellDbPath(dbPath);

  const codexSnippet = isWindows
    ? [
        "# 1. 在 PowerShell 中一行注册云枢本地 MCP 服务（若已加入 PATH 可直接写 yunshu-mcp.exe）",
        `codex mcp add yunshu --env YUNSHU_AGENT_KEY="<ys_mcp_...>" -- \``,
        `  "${mcpBinary}" --db "${dbPath}"`,
        "",
        "# 2. 或直接写入 %USERPROFILE%\\.codex\\config.toml",
        "[mcp_servers.yunshu]",
        `command = ${JSON.stringify(mcpBinary)}`,
        `args = ["--db", ${JSON.stringify(dbPath)}]`,
        "",
        "[mcp_servers.yunshu.env]",
        'YUNSHU_AGENT_KEY = "<在此粘贴 ys_mcp_... 密钥>"',
      ].join("\n")
    : [
        "# 1. 使用 Codex CLI 一行注册云枢本地 MCP 服务（或使用 ~/.local/bin/yunshu-mcp）",
        `codex mcp add yunshu --env YUNSHU_AGENT_KEY="<ys_mcp_...>" -- \\`,
        `  ${posixMcpArg} --db ${posixDbArg}`,
        "",
        "# 2. 或直接写入 ~/.codex/config.toml",
        "[mcp_servers.yunshu]",
        `command = ${JSON.stringify(mcpBinary)}`,
        `args = ["--db", ${JSON.stringify(dbPath)}]`,
        "",
        "[mcp_servers.yunshu.env]",
        'YUNSHU_AGENT_KEY = "<在此粘贴 ys_mcp_... 密钥>"',
      ].join("\n");

  const feishuDeepseekSnippet = isWindows
    ? [
        "# 飞书 + DeepSeek (dsh) 日常自动记账工作流模板（Windows PowerShell）",
        `# 默认账本路径：${dbPath}`,
        "# 1) 在飞书群/机器人发送消费描述或票据图片链接（例：\"午饭星巴克 38.50 招行卡 https://...\"）",
        "# 2) 外部 dsh / DeepSeek 技能提取结构化 JSON 后调用云枢 CLI 或 MCP：",
        "",
        '$env:YUNSHU_AGENT_KEY = "<在此粘贴 ys_cli_... 或 ys_mcp_... 密钥>"',
        "",
        "# 写入待审阅队列（纯整数分 3850 = ¥38.50，绝不绕过人类确认）",
        `yunshu-cli.exe ledger add --db "${psDbPath}" \``,
        '  --amount-minor 3850 --currency CNY --direction expense `',
        '  --merchant "星巴克" --occurred-at "2026-12-07T12:30:00+08:00" `',
        '  --note "飞书消息 · DeepSeek 提取"',
        "",
        "# 附挂飞书/云盘远程票据链接并自动安全落盘防失效（MCP 对应 attach_evidence_url）",
        `yunshu-cli.exe ledger attach --db "${psDbPath}" \``,
        '  --entry "<返回的 entry_id>" `',
        '  --url "https://files.example.com/receipts/2026-12-07.jpg" `',
        "  --mode archive --role receipt",
        "",
        "# 3) 回到云枢「Agent 与连接 → 待人类审阅队列」一键核对并入账",
      ].join("\n")
    : [
        "# 飞书 + DeepSeek (dsh) 日常自动记账工作流模板（macOS）",
        "# 1) 在飞书群/机器人发送消费描述或票据图片链接（例：\"午饭星巴克 38.50 招行卡 https://...\"）",
        "# 2) 外部 dsh / DeepSeek 技能提取结构化 JSON 后调用云枢 CLI 或 MCP：",
        "",
        'export YUNSHU_AGENT_KEY="<在此粘贴 ys_cli_... 或 ys_mcp_... 密钥>"',
        "",
        "# 写入待审阅队列（纯整数分 3850 = ¥38.50，绝不绕过人类确认）",
        `yunshu --db ${posixDbArg} ledger add \\`,
        '  --amount-minor 3850 --currency CNY --direction expense \\',
        '  --merchant "星巴克" --occurred-at "2026-12-07T12:30:00+08:00" \\',
        '  --note "飞书消息 · DeepSeek 提取"',
        "",
        "# 附挂飞书/云盘远程票据链接并自动安全落盘防失效（MCP 对应 attach_evidence_url）",
        `yunshu --db ${posixDbArg} ledger attach \\`,
        '  --entry "<返回的 entry_id>" \\',
        '  --url "https://files.example.com/receipts/2026-12-07.jpg" \\',
        "  --mode archive --role receipt",
        "",
        "# 3) 回到云枢「Agent 与连接 → 待人类审阅队列」一键核对并入账",
      ].join("\n");

  const cliSqliteSnippet = isWindows
    ? [
        `# 原生 yunshu-cli.exe 常用指令（默认账本：${dbPath}，统一走审计日志）`,
        `yunshu-cli.exe ledger add --db "${psDbPath}" \``,
        '  --amount-minor 6800 --currency CNY --direction expense --merchant "盒马鲜生"',
        `yunshu-cli.exe ledger attach --db "${psDbPath}" \``,
        '  --entry "<entry_id>" --url "https://s3.example.com/bill.pdf" --mode link --role invoice',
        `yunshu-cli.exe subscription list --db "${psDbPath}" --json`,
        "",
        "# 只读 SQLite 直查示例（禁止绕过应用层直接写表；所有金额均为整数分 amount_minor）",
        `sqlite3.exe -readonly "${psDbPath}" \``,
        `  "SELECT business_date, merchant_name, amount_minor, currency, status`,
        `   FROM ledger_entries`,
        `   WHERE status = 'confirmed'`,
        `   ORDER BY occurred_at DESC LIMIT 10;"`,
      ].join("\n")
    : [
        "# 原生 yunshu CLI 常用指令（均走同一份 SQLite 账本与审计日志）",
        `yunshu --db ${posixDbArg} ledger add \\`,
        '  --amount-minor 6800 --currency CNY --direction expense --merchant "盒马鲜生"',
        `yunshu --db ${posixDbArg} ledger attach \\`,
        '  --entry "<entry_id>" --url "https://s3.example.com/bill.pdf" --mode link --role invoice',
        `yunshu --db ${posixDbArg} subscription list --json`,
        "",
        "# 只读 SQLite 直查示例（禁止绕过应用层直接写表；所有金额均为整数分 amount_minor）",
        `sqlite3 -readonly ${posixDbArg} \\`,
        `  "SELECT business_date, merchant_name, amount_minor, currency, status`,
        `   FROM ledger_entries`,
        `   WHERE status = 'confirmed'`,
        `   ORDER BY occurred_at DESC LIMIT 10;"`,
      ].join("\n");

  return [
    {
      id: "claude",
      platform,
      tabLabel: "Claude MCP",
      title: "Claude Desktop / Cursor / Claude Code (MCP)",
      subtitle: isWindows
        ? "将配置粘贴至 %APPDATA%\\Claude\\claude_desktop_config.json、.cursor\\mcp.json 或项目 .mcp.json，即刻获得 68 项本地记账与分析工具。"
        : "将配置粘贴至 claude_desktop_config.json、.cursor/mcp.json 或项目 .mcp.json，即刻获得 68 项本地记账与分析工具。",
      badge: "Stdio 本地直连",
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
      subtitle: isWindows
        ? "PowerShell 一行注册云枢 MCP Server（或直接写入 %USERPROFILE%\\.codex\\config.toml），适合自动化脚本查账与票据归档。"
        : "终端一行注册云枢 MCP Server，适合开发与自动化脚本中随手查账、核对订阅与归档票据。",
      badge: "CLI 一行接入",
      icon: Code2,
      languageLabel: isWindows ? "PowerShell / TOML" : "Shell / TOML",
      snippet: codexSnippet,
      highlights: [
        isWindows ? "与 %USERPROFILE%\\.codex\\config.toml 完整兼容" : "与 ~/.codex/config.toml 完整兼容",
        "支持环境变量注入密钥，避免明文落入项目仓库",
      ],
    },
    {
      id: "feishu-deepseek",
      platform,
      tabLabel: "飞书 + DeepSeek",
      title: "飞书 + DeepSeek (dsh) 日常自动记账模板",
      subtitle: isWindows
        ? "把外部 AI 工具链与云枢组合：飞书发消息 → DeepSeek 抽字段 → yunshu-cli.exe / attach_evidence_url 结构化入待审队列。"
        : "把外部 AI 工具链与云枢组合：飞书发消息 → DeepSeek 抽字段 → yunshu CLI / attach_evidence_url 结构化入待审队列。",
      badge: "双模外链归档",
      icon: Workflow,
      languageLabel: isWindows ? "Workflow / PowerShell" : "Workflow / Shell",
      snippet: feishuDeepseekSnippet,
      highlights: [
        "自动写入 pending 待确认队列，人类最终拍板入账",
        "支持远程票据 URL 安全抓取落盘（archive）或轻量外链引用（link）",
      ],
    },
    {
      id: "cli-sqlite",
      platform,
      tabLabel: "CLI & SQLite",
      title: isWindows ? "原生 yunshu-cli.exe 与只读 SQLite 直查" : "原生 yunshu CLI 与只读 SQLite 直查",
      subtitle: isWindows
        ? "面向进阶用户与自有脚本：写操作走 yunshu-cli.exe 留审计，分析查询可直接只读打开本机 SQLite。"
        : "面向进阶用户与自有脚本：写操作走 yunshu CLI 留审计，分析查询可直接只读打开本机 SQLite。",
      badge: "100% 数据主权",
      icon: Database,
      languageLabel: isWindows ? "PowerShell / SQL" : "Shell / SQL",
      snippet: cliSqliteSnippet,
      highlights: [
        "金额统一采用整数最小货币单位 amount_minor，零浮点误差",
        "WAL 并发只读安全，audit_log 遵循只追加不可篡改原则",
      ],
    },
  ];
}

export interface AgentWorkflowTemplatesCardProps {
  dbPath?: string;
  mcpBinaryPath?: string;
  defaultWorkflow?: AgentWorkflowId;
  defaultPlatform?: AgentTemplatePlatform;
  onCopy?: (template: AgentWorkflowTemplate) => void;
  className?: string;
}

const PLATFORM_OPTIONS: readonly { id: AgentTemplatePlatform; label: string }[] = [
  { id: "macos", label: "macOS" },
  { id: "windows", label: "Windows" },
];

/**
 * 商业版 Agent 接入工作流模板展示卡（用于 AgentsHub 连接中心）：
 * - 覆盖 Claude MCP、Codex CLI、飞书 + DeepSeek (dsh) 记账流、原生 CLI 与只读 SQLite 直查；
 * - 内置 macOS | Windows 平台一键切换（按当前系统自动预选），默认全部使用通用安全路径，不含个人用户名或本机绝对路径。
 */
export function AgentWorkflowTemplatesCard({
  dbPath,
  mcpBinaryPath,
  defaultWorkflow = "claude",
  defaultPlatform,
  onCopy,
  className,
}: AgentWorkflowTemplatesCardProps) {
  const [platform, setPlatform] = useState<AgentTemplatePlatform>(
    () => defaultPlatform ?? detectAgentTemplatePlatform(),
  );
  const [activeId, setActiveId] = useState<AgentWorkflowId>(defaultWorkflow);
  const [copiedId, setCopiedId] = useState<AgentWorkflowId | null>(null);
  const timerRef = useRef<number | null>(null);

  const templates = useMemo(
    () => buildAgentWorkflowTemplates({ platform, dbPath, mcpBinaryPath }),
    [platform, dbPath, mcpBinaryPath],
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
    <SpatialCard
      padding="default"
      data-testid="agent-workflow-templates-card"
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
            <h2 className="text-sm font-semibold text-foreground">快速接入与实战工作流模板</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              复制即用的标准模板，无缝对接 Claude、Codex、飞书 + DeepSeek 与本地只读分析脚本。
            </p>
          </div>
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-2">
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
                    "min-h-7 cursor-pointer rounded-md px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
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

          <SpatialSegmentedControl
            ariaLabel="选择 Agent 接入模板"
            data-testid="agent-workflow-tabs"
            value={activeId}
            onChange={setActiveId}
            options={templates.map((t) => ({
              value: t.id,
              label: t.tabLabel,
              icon: t.icon,
            }))}
          />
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
                <span className="rounded-full border border-border-hairline bg-card px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline bg-muted/35 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span className="font-mono font-medium">{active.languageLabel}</span>
            <span>
              {platform === "windows"
                ? "Windows 通用安全路径 · 按需替换密钥与数据库位置"
                : "macOS 通用安全路径 · 按需替换密钥与数据库位置"}
            </span>
          </div>
          <pre
            data-testid={`agent-workflow-code-${active.id}`}
            className="max-w-full overflow-x-auto p-3.5 font-mono text-xs leading-5 text-foreground"
          >
            <code>{active.snippet}</code>
          </pre>
        </div>

        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
          {active.highlights.map((item) => (
            <li key={item} className="inline-flex items-center gap-1.5">
              <ShieldCheck className="size-3.5 shrink-0 text-positive" strokeWidth={1.8} aria-hidden="true" />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    </SpatialCard>
  );
}
