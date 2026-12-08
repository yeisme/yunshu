import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AgentWorkflowTemplatesCard,
  buildAgentWorkflowTemplates,
  DEFAULT_AGENT_DB_PATH,
  DEFAULT_AGENT_DB_PATH_MACOS,
  DEFAULT_AGENT_DB_PATH_WINDOWS,
  DEFAULT_MCP_BINARY_PATH,
  DEFAULT_MCP_BINARY_PATH_MACOS,
  DEFAULT_MCP_BINARY_PATH_WINDOWS,
  detectAgentTemplatePlatform,
} from "./AgentWorkflowTemplatesCard";

describe("AgentWorkflowTemplatesCard", () => {
  test("detects macOS and Windows platforms accurately for auto-defaulting", () => {
    expect(detectAgentTemplatePlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe("macos");
    expect(detectAgentTemplatePlatform("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(detectAgentTemplatePlatform("Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64)")).toBe("macos");
  });

  test("builds all 4 macOS workflows with valid Claude JSON, Codex CLI, Feishu+DeepSeek, and CLI+SQLite snippets", () => {
    const templates = buildAgentWorkflowTemplates({ platform: "macos" });
    expect(templates.map((t) => t.id)).toEqual(["claude", "codex", "feishu-deepseek", "cli-sqlite"]);
    expect(DEFAULT_MCP_BINARY_PATH).toBe(DEFAULT_MCP_BINARY_PATH_MACOS);
    expect(DEFAULT_AGENT_DB_PATH).toBe(DEFAULT_AGENT_DB_PATH_MACOS);
    expect(DEFAULT_MCP_BINARY_PATH_MACOS).toBe("/Applications/云枢.app/Contents/MacOS/yunshu-mcp");
    expect(DEFAULT_AGENT_DB_PATH_MACOS).toBe("~/Library/Application Support/Yunshu/yunshu.db");

    const claude = templates[0]!;
    const parsed = JSON.parse(claude.snippet) as {
      mcpServers: { yunshu: { command: string; args: string[]; env: Record<string, string> } };
    };
    expect(parsed.mcpServers.yunshu.command).toBe(DEFAULT_MCP_BINARY_PATH_MACOS);
    expect(parsed.mcpServers.yunshu.args).toEqual(["--db", DEFAULT_AGENT_DB_PATH_MACOS]);
    expect(typeof parsed.mcpServers.yunshu.env.YUNSHU_AGENT_KEY).toBe("string");

    const codex = templates[1]!;
    expect(codex.snippet.includes("codex mcp add yunshu")).toBe(true);
    expect(codex.snippet.includes("~/.local/bin/yunshu-mcp")).toBe(true);
    expect(codex.snippet.includes("[mcp_servers.yunshu]")).toBe(true);

    const feishu = templates[2]!;
    expect(feishu.snippet.includes("export YUNSHU_AGENT_KEY=")).toBe(true);
    expect(feishu.snippet.includes("飞书")).toBe(true);
    expect(feishu.snippet.includes("DeepSeek")).toBe(true);
    expect(feishu.snippet.includes("dsh")).toBe(true);
    expect(feishu.snippet.includes("ledger attach")).toBe(true);
    expect(feishu.snippet.includes("attach_evidence_url")).toBe(true);

    const cliSqlite = templates[3]!;
    expect(cliSqlite.snippet.includes("ledger add")).toBe(true);
    expect(cliSqlite.snippet.includes("ledger attach")).toBe(true);
    expect(cliSqlite.snippet.includes("sqlite3 -readonly")).toBe(true);
    expect(cliSqlite.snippet.includes("amount_minor")).toBe(true);

    // Must never embed personal usernames or home directories
    for (const tpl of templates) {
      expect(tpl.snippet.includes("/Users/")).toBe(false);
      expect(/C:\\Users\\/i.test(tpl.snippet)).toBe(false);
    }
  });

  test("builds all 4 Windows workflows with valid Claude JSON, PowerShell env/CLI, and zero personal paths", () => {
    const templates = buildAgentWorkflowTemplates({ platform: "windows" });
    expect(templates.map((t) => t.id)).toEqual(["claude", "codex", "feishu-deepseek", "cli-sqlite"]);
    expect(DEFAULT_MCP_BINARY_PATH_WINDOWS).toBe("C:\\Program Files\\Yunshu\\yunshu-mcp.exe");
    expect(DEFAULT_AGENT_DB_PATH_WINDOWS).toBe("%APPDATA%\\Yunshu\\yunshu.db");

    const claude = templates[0]!;
    const parsed = JSON.parse(claude.snippet) as {
      mcpServers: { yunshu: { command: string; args: string[]; env: Record<string, string> } };
    };
    expect(parsed.mcpServers.yunshu.command).toBe(DEFAULT_MCP_BINARY_PATH_WINDOWS);
    expect(parsed.mcpServers.yunshu.args).toEqual(["--db", DEFAULT_AGENT_DB_PATH_WINDOWS]);
    expect(typeof parsed.mcpServers.yunshu.env.YUNSHU_AGENT_KEY).toBe("string");

    const codex = templates[1]!;
    expect(codex.snippet.includes("codex mcp add yunshu")).toBe(true);
    expect(codex.snippet.includes("yunshu-mcp.exe")).toBe(true);
    expect(codex.snippet.includes("[mcp_servers.yunshu]")).toBe(true);
    expect(codex.snippet.includes("%APPDATA%")).toBe(true);

    const feishu = templates[2]!;
    expect(feishu.snippet.includes("$env:YUNSHU_AGENT_KEY")).toBe(true);
    expect(feishu.snippet.includes("yunshu-cli.exe ledger add")).toBe(true);
    expect(feishu.snippet.includes("yunshu-cli.exe ledger attach")).toBe(true);
    expect(feishu.snippet.includes("attach_evidence_url")).toBe(true);
    expect(feishu.snippet.includes("export YUNSHU_AGENT_KEY=")).toBe(false);

    const cliSqlite = templates[3]!;
    expect(cliSqlite.snippet.includes("yunshu-cli.exe ledger add")).toBe(true);
    expect(cliSqlite.snippet.includes("yunshu-cli.exe ledger attach")).toBe(true);
    expect(cliSqlite.snippet.includes("sqlite3.exe -readonly")).toBe(true);
    expect(cliSqlite.snippet.includes("amount_minor")).toBe(true);

    for (const tpl of templates) {
      expect(tpl.snippet.includes("/Users/")).toBe(false);
      expect(/C:\\Users\\/i.test(tpl.snippet)).toBe(false);
    }
  });

  test("substitutes custom dbPath and mcpBinaryPath cleanly on both platforms", () => {
    const customMac = buildAgentWorkflowTemplates({
      platform: "macos",
      dbPath: "/opt/finance/book.db",
      mcpBinaryPath: "/usr/local/bin/yunshu-mcp",
    });
    expect(customMac[0]!.snippet.includes("/opt/finance/book.db")).toBe(true);
    expect(customMac[0]!.snippet.includes("/usr/local/bin/yunshu-mcp")).toBe(true);
    expect(customMac[3]!.snippet.includes("/opt/finance/book.db")).toBe(true);

    const customWin = buildAgentWorkflowTemplates({
      platform: "windows",
      dbPath: "D:\\Finance\\book.db",
      mcpBinaryPath: "D:\\Tools\\yunshu-mcp.exe",
    });
    const parsedWin = JSON.parse(customWin[0]!.snippet) as {
      mcpServers: { yunshu: { command: string; args: string[] } };
    };
    expect(parsedWin.mcpServers.yunshu.command).toBe("D:\\Tools\\yunshu-mcp.exe");
    expect(parsedWin.mcpServers.yunshu.args).toEqual(["--db", "D:\\Finance\\book.db"]);
    expect(customWin[3]!.snippet.includes("D:\\Finance\\book.db")).toBe(true);
  });

  test("renders macOS & Windows platform toggle, active workflow panel, and obeys strict audit contracts", () => {
    const macHtml = renderToStaticMarkup(
      <AgentWorkflowTemplatesCard defaultWorkflow="feishu-deepseek" defaultPlatform="macos" />,
    );
    expect(macHtml.includes('data-testid="agent-workflow-templates-card"')).toBe(true);
    expect(macHtml.includes('data-testid="agent-workflow-platform-toggle"')).toBe(true);
    expect(macHtml.includes('data-testid="agent-workflow-platform-macos"')).toBe(true);
    expect(macHtml.includes('data-testid="agent-workflow-platform-windows"')).toBe(true);
    expect(macHtml.includes('data-platform="macos"')).toBe(true);
    expect(macHtml.includes('data-testid="agent-workflow-tabs"')).toBe(true);
    expect(macHtml.includes('data-testid="agent-workflow-panel-feishu-deepseek"')).toBe(true);
    expect(macHtml.includes('data-testid="agent-workflow-copy-feishu-deepseek"')).toBe(true);
    expect(macHtml.includes("export YUNSHU_AGENT_KEY=")).toBe(true);
    expect(macHtml.includes("overflow-x-auto")).toBe(true);
    expect(macHtml.includes("min-w-0")).toBe(true);
    expect(macHtml.includes("飞书 + DeepSeek")).toBe(true);
    expect(macHtml.includes("<h1")).toBe(false);
    expect(macHtml.includes('data-slot="card"')).toBe(false);

    const winClaudeHtml = renderToStaticMarkup(
      <AgentWorkflowTemplatesCard defaultWorkflow="claude" defaultPlatform="windows" />,
    );
    expect(winClaudeHtml.includes('data-platform="windows"')).toBe(true);
    expect(winClaudeHtml.includes("Cursor")).toBe(true);
    expect(winClaudeHtml.includes("yunshu-mcp.exe")).toBe(true);
    expect(winClaudeHtml.includes("%APPDATA%")).toBe(true);

    const winFeishuHtml = renderToStaticMarkup(
      <AgentWorkflowTemplatesCard defaultWorkflow="feishu-deepseek" defaultPlatform="windows" />,
    );
    expect(winFeishuHtml.includes("$env:YUNSHU_AGENT_KEY")).toBe(true);
    expect(winFeishuHtml.includes("yunshu-cli.exe ledger add")).toBe(true);

    const src = readFileSync(
      fileURLToPath(new URL("./AgentWorkflowTemplatesCard.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareFocusLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareFocusLines).toEqual([]);
  });
});
