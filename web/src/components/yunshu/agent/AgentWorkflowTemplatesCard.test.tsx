import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AgentWorkflowTemplatesCard,
  buildAgentWorkflowTemplates,
  DEFAULT_AGENT_DB_PATH,
  DEFAULT_MCP_BINARY_PATH,
} from "./AgentWorkflowTemplatesCard";

describe("AgentWorkflowTemplatesCard", () => {
  test("builds all 4 buyer workflows with valid Claude JSON, Codex CLI, Feishu+DeepSeek, and CLI+SQLite snippets", () => {
    const templates = buildAgentWorkflowTemplates();
    expect(templates.map((t) => t.id)).toEqual(["claude", "codex", "feishu-deepseek", "cli-sqlite"]);

    const claude = templates[0]!;
    const parsed = JSON.parse(claude.snippet) as {
      mcpServers: { yunshu: { command: string; args: string[]; env: Record<string, string> } };
    };
    expect(parsed.mcpServers.yunshu.command).toBe(DEFAULT_MCP_BINARY_PATH);
    expect(parsed.mcpServers.yunshu.args).toEqual(["--db", DEFAULT_AGENT_DB_PATH]);
    expect(typeof parsed.mcpServers.yunshu.env.YUNSHU_AGENT_KEY).toBe("string");

    const codex = templates[1]!;
    expect(codex.snippet.includes("codex mcp add yunshu")).toBe(true);
    expect(codex.snippet.includes("[mcp_servers.yunshu]")).toBe(true);

    const feishu = templates[2]!;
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
    }
  });

  test("substitutes custom dbPath and mcpBinaryPath cleanly", () => {
    const custom = buildAgentWorkflowTemplates({
      dbPath: "/opt/finance/book.db",
      mcpBinaryPath: "/usr/local/bin/yunshu-mcp",
    });
    expect(custom[0]!.snippet.includes("/opt/finance/book.db")).toBe(true);
    expect(custom[0]!.snippet.includes("/usr/local/bin/yunshu-mcp")).toBe(true);
    expect(custom[3]!.snippet.includes("/opt/finance/book.db")).toBe(true);
  });

  test("renders segmented controls, active workflow code panel, and obeys strict audit contracts", () => {
    const html = renderToStaticMarkup(<AgentWorkflowTemplatesCard defaultWorkflow="feishu-deepseek" />);
    expect(html.includes('data-testid="agent-workflow-templates-card"')).toBe(true);
    expect(html.includes('data-testid="agent-workflow-tabs"')).toBe(true);
    expect(html.includes('data-testid="agent-workflow-panel-feishu-deepseek"')).toBe(true);
    expect(html.includes('data-testid="agent-workflow-copy-feishu-deepseek"')).toBe(true);
    expect(html.includes("overflow-x-auto")).toBe(true);
    expect(html.includes("min-w-0")).toBe(true);
    expect(html.includes("飞书 + DeepSeek")).toBe(true);
    expect(html.includes("<h1")).toBe(false);
    expect(html.includes('data-slot="card"')).toBe(false);

    const claudeHtml = renderToStaticMarkup(<AgentWorkflowTemplatesCard defaultWorkflow="claude" />);
    expect(claudeHtml.includes("Cursor")).toBe(true);

    const src = readFileSync(
      fileURLToPath(new URL("./AgentWorkflowTemplatesCard.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareFocusLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes("outline-" + "none") && !line.includes("focus-visible:"));
    expect(bareFocusLines).toEqual([]);
  });
});
