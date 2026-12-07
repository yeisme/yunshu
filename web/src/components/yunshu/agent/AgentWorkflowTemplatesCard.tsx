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

export const DEFAULT_AGENT_DB_PATH = "~/.yunshu/yunshu.db";
export const DEFAULT_MCP_BINARY_PATH = "/Applications/Yunshu.app/Contents/MacOS/yunshu-mcp";

export interface AgentWorkflowTemplate {
  readonly id: AgentWorkflowId;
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
  dbPath?: string;
  mcpBinaryPath?: string;
}

export function buildAgentWorkflowTemplates(
  opts: AgentWorkflowTemplatesOptions = {},
): readonly AgentWorkflowTemplate[] {
  const dbPath = (opts.dbPath ?? "").trim() || DEFAULT_AGENT_DB_PATH;
  const mcpBinary = (opts.mcpBinaryPath ?? "").trim() || DEFAULT_MCP_BINARY_PATH;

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

  const codexSnippet = [
    "# 1. 使用 Codex CLI 一行注册云枢本地 MCP 服务",
    `codex mcp add yunshu --env YUNSHU_AGENT_KEY="<ys_mcp_...>" -- \\`,
    `  ${mcpBinary} --db ${dbPath}`,
    "",
    "# 2. 或直接写入 ~/.codex/config.toml",
    "[mcp_servers.yunshu]",
    `command = "${mcpBinary}"`,
    `args = ["--db", "${dbPath}"]`,
    "",
    "[mcp_servers.yunshu.env]",
    'YUNSHU_AGENT_KEY = "<在此粘贴 ys_mcp_... 密钥>"',
  ].join("\n");

  const feishuDeepseekSnippet = [
    "# 飞书 + DeepSeek (dsh) 日常自动记账工作流模板",
    "# 1) 在飞书群/机器人发送消费描述或票据图片链接（例：\"午饭星巴克 38.50 招行卡 https://...\"）",
    "# 2) 外部 dsh / DeepSeek 技能提取结构化 JSON 后调用云枢 CLI 或 MCP：",
    "",
    'export YUNSHU_AGENT_KEY="<在此粘贴 ys_cli_... 或 ys_mcp_... 密钥>"',
    "",
    "# 写入待审阅队列（纯整数分 3850 = ¥38.50，绝不绕过人类确认）",
    `yunshu --db ${dbPath} ledger add \\`,
    '  --amount-minor 3850 --currency CNY --direction expense \\',
    '  --merchant "星巴克" --occurred-at "2026-12-07T12:30:00+08:00" \\',
    '  --note "飞书消息 · DeepSeek 提取"',
    "",
    "# 附挂飞书/云盘远程票据链接并自动安全落盘防失效（MCP 对应 attach_evidence_url）",
    `yunshu --db ${dbPath} ledger attach \\`,
    '  --entry "<返回的 entry_id>" \\',
    '  --url "https://files.example.com/receipts/2026-12-07.jpg" \\',
    '  --mode archive --role receipt',
    "",
    "# 3) 回到云枢「Agent 与连接 → 待人类审阅队列」一键核对并入账",
  ].join("\n");

  const cliSqliteSnippet = [
    "# 原生 yunshu CLI 常用指令（均走同一份 SQLite 账本与审计日志）",
    `yunshu --db ${dbPath} ledger add \\`,
    '  --amount-minor 6800 --currency CNY --direction expense --merchant "盒马鲜生"',
    `yunshu --db ${dbPath} ledger attach \\`,
    '  --entry "<entry_id>" --url "https://s3.example.com/bill.pdf" --mode link --role invoice',
    `yunshu --db ${dbPath} subscription list --json`,
    "",
    "# 只读 SQLite 直查示例（禁止绕过应用层直接写表；所有金额均为整数分 amount_minor）",
    `sqlite3 -readonly ${dbPath} \\`,
    `  "SELECT business_date, merchant_name, amount_minor, currency, status`,
    `   FROM ledger_entries`,
    `   WHERE status = 'confirmed'`,
    `   ORDER BY occurred_at DESC LIMIT 10;"`,
  ].join("\n");

  return [
    {
      id: "claude",
      tabLabel: "Claude MCP",
      title: "Claude Desktop / Cursor / Claude Code (MCP)",
      subtitle: "将配置粘贴至 claude_desktop_config.json、.cursor/mcp.json 或项目 .mcp.json，即刻获得 68 项本地记账与分析工具。",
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
      tabLabel: "Codex CLI",
      title: "Codex CLI (MCP)",
      subtitle: "终端一行注册云枢 MCP Server，适合开发与自动化脚本中随手查账、核对订阅与归档票据。",
      badge: "CLI 一行接入",
      icon: Code2,
      languageLabel: "Shell / TOML",
      snippet: codexSnippet,
      highlights: [
        "与 ~/.codex/config.toml 完整兼容",
        "支持环境变量注入密钥，避免明文落入项目仓库",
      ],
    },
    {
      id: "feishu-deepseek",
      tabLabel: "飞书 + DeepSeek",
      title: "飞书 + DeepSeek (dsh) 日常自动记账模板",
      subtitle: "把外部 AI 工具链与云枢组合：飞书发消息 → DeepSeek 抽字段 → yunshu CLI / attach_evidence_url 结构化入待审队列。",
      badge: "双模外链归档",
      icon: Workflow,
      languageLabel: "Workflow / Shell",
      snippet: feishuDeepseekSnippet,
      highlights: [
        "自动写入 pending 待确认队列，人类最终拍板入账",
        "支持远程票据 URL 安全抓取落盘（archive）或轻量外链引用（link）",
      ],
    },
    {
      id: "cli-sqlite",
      tabLabel: "CLI & SQLite",
      title: "原生 yunshu CLI 与只读 SQLite 直查",
      subtitle: "面向进阶用户与自有脚本：写操作走 yunshu CLI 留审计，分析查询可直接只读打开本机 SQLite。",
      badge: "100% 数据主权",
      icon: Database,
      languageLabel: "Shell / SQL",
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
  onCopy?: (template: AgentWorkflowTemplate) => void;
  className?: string;
}

/**
 * 商业版 Agent 接入工作流模板展示卡（用于 AgentsHub 连接中心）：
 * - 覆盖 Claude MCP、Codex CLI、飞书 + DeepSeek (dsh) 记账流、原生 CLI 与只读 SQLite 直查；
 * - 默认全部使用通用安全路径，不含个人用户名或本机绝对路径，支持一键复制与已复制状态反馈。
 */
export function AgentWorkflowTemplatesCard({
  dbPath,
  mcpBinaryPath,
  defaultWorkflow = "claude",
  onCopy,
  className,
}: AgentWorkflowTemplatesCardProps) {
  const [activeId, setActiveId] = useState<AgentWorkflowId>(defaultWorkflow);
  const [copiedId, setCopiedId] = useState<AgentWorkflowId | null>(null);
  const timerRef = useRef<number | null>(null);

  const templates = useMemo(
    () => buildAgentWorkflowTemplates({ dbPath, mcpBinaryPath }),
    [dbPath, mcpBinaryPath],
  );
  const active = templates.find((t) => t.id === activeId) ?? templates[0]!;

  useEffect(() => {
    return () => {
      if (timerRef.current != null && typeof window !== "undefined") {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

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
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-primary/14 text-primary" aria-hidden="true">
            <Terminal className="size-4" strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">快速接入与实战工作流模板</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              复制即用的标准模板，无缝对接 Claude、Codex、飞书 + DeepSeek 与本地只读分析脚本。
            </p>
          </div>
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

      {/* 当前工作流面板（单层扁平轻槽，零嵌套 Card） */}
      <div
        role="tabpanel"
        data-testid={`agent-workflow-panel-${active.id}`}
        className="flex min-w-0 flex-col gap-3 rounded-xl border border-border-hairline bg-muted/20 p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-border-hairline bg-card text-foreground" aria-hidden="true">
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
            <span>通用安全路径 · 按需替换密钥与数据库位置</span>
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
