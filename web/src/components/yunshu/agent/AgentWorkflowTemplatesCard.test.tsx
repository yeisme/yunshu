import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AgentWorkflowTemplatesCard,
  buildAgentWorkflowTemplates,
  buildRemoteWorkflowTemplates,
  detectAgentTemplatePlatform,
} from "./AgentWorkflowTemplatesCard";

describe("AgentWorkflowTemplatesCard", () => {
  test("detects all three platforms with macOS precedence and a stable fallback", () => {
    expect(detectAgentTemplatePlatform("Darwin", "Linux")).toBe("macos");
    expect(detectAgentTemplatePlatform("MacIntel", "")).toBe("macos");
    expect(detectAgentTemplatePlatform("Win32", "Linux")).toBe("windows");
    expect(detectAgentTemplatePlatform("", "X11; Linux aarch64")).toBe("linux");
    expect(detectAgentTemplatePlatform("", "")).toBe("macos");
    expect(detectAgentTemplatePlatform("unknown", "unknown")).toBe("macos");
  });

  for (const [platform, db, executable] of [
    ["macos", "~/Library/Application Support/Yunshu/yunshu.db", "/usr/local/bin/yunshu-mcp"],
    ["linux", "~/.config/Yunshu/yunshu.db", "~/.local/bin/yunshu-mcp"],
    ["windows", "%APPDATA%\\Yunshu\\yunshu.db", "C:\\Program Files\\Yunshu\\yunshu-mcp.exe"],
  ] as const) {
    test(`${platform} templates use local paths, valid JSON and the correct CLI syntax`, () => {
      const templates = buildAgentWorkflowTemplates({ platform });
      expect(templates.map(t => t.id)).toEqual(["claude", "codex", "feishu-deepseek", "cli-sqlite"]);
      const [claude, codex, feishu, sqlite] = templates;
      const server = JSON.parse(claude!.snippet).mcpServers.yunshu;
      expect(server.env.YUNSHU_AGENT_KEY.includes("ys_mcp_")).toBe(true);
      expect(server.args.slice(-2)).toEqual(["--token-env", "YUNSHU_AGENT_KEY"]);
      expect(claude!.subtitle.includes(db)).toBe(true);
      if (platform === "linux") {
        expect(server.command).toBe("/bin/sh");
        expect(server.args.slice(0, 3)).toEqual(["-c", 'exec ~/.local/bin/yunshu-mcp "$@"', "yunshu-mcp"]);
        expect(sqlite!.snippet.includes("sqlite3 -readonly ~/.config/Yunshu/yunshu.db")).toBe(true);
      } else {
        expect(server.command).toBe(executable);
      }
      expect(codex!.snippet.includes("codex mcp add yunshu")).toBe(true);
      expect(codex!.snippet.includes(executable)).toBe(true);
      expect(codex!.snippet.includes("[mcp_servers.yunshu]")).toBe(true);
      const cli = platform === "windows" ? "yunshu-cli.exe" : "yunshu";
      expect(feishu!.snippet.includes(platform === "windows" ? "$env:YUNSHU_AGENT_KEY" : "export YUNSHU_AGENT_KEY=")).toBe(true);
      expect(feishu!.snippet.includes(cli + " ledger add")).toBe(true);
      expect(feishu!.snippet.includes("--amount 38.50")).toBe(true);
      expect(feishu!.snippet.includes("--dry-run")).toBe(true);
      expect(sqlite!.snippet.includes(cli + " ledger attach")).toBe(true);
      expect(sqlite!.snippet.includes("amount_minor")).toBe(true);
      for (const tpl of templates) {
        expect(tpl.platform).toBe(platform);
        expect(/\/Users\/|\/home\/[^/]+\/|C:\\+Users\\+/i.test(tpl.snippet)).toBe(false);
      }
    });

    test(`${platform} keeps explicit binary and database paths as separate arguments`, () => {
      const db = platform === "windows" ? "D:\\My Books\\book.db" : "/opt/My Books/book.db";
      const command = platform === "windows" ? "D:\\My Tools\\yunshu-mcp.exe" : "/opt/My Tools/yunshu-mcp";
      const [claude] = buildAgentWorkflowTemplates({ platform, dbPath: db, mcpBinaryPath: command });
      const server = JSON.parse(claude!.snippet).mcpServers.yunshu;
      expect(server.command).toBe(command);
      expect(server.args).toEqual(["--token-env", "YUNSHU_AGENT_KEY", "--db", db]);
    });
  }

  test("renders macOS, Linux & Windows platform toggle, active workflow panel, and obeys strict audit contracts", () => {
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

    const linuxHtml = renderToStaticMarkup(<AgentWorkflowTemplatesCard defaultPlatform="linux" />);
    expect(linuxHtml.includes('data-testid="agent-workflow-platform-linux"')).toBe(true);
    expect(linuxHtml.includes('data-platform="linux"')).toBe(true);
    expect(linuxHtml.includes("~/.local/bin/yunshu-mcp")).toBe(true);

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

  test("generates Streamable HTTP (/v1/mcp) templates for Claude, Codex, DSH, and remote CLI", () => {
    const remote = buildRemoteWorkflowTemplates({
      hubUrl: "https://mac.tail1234.ts.net:8787/",
      platform: "macos",
    });
    expect(remote.map((t) => t.id)).toEqual(["claude", "codex", "feishu-deepseek", "cli-sqlite"]);
    const claudeCfg = JSON.parse(remote[0]!.snippet) as {
      mcpServers: { yunshu: { type: string; url: string; headers: { Authorization: string } } };
    };
    expect(claudeCfg.mcpServers.yunshu.type).toBe("http");
    expect(claudeCfg.mcpServers.yunshu.url).toBe("https://mac.tail1234.ts.net:8787/v1/mcp");
    expect(claudeCfg.mcpServers.yunshu.headers.Authorization.startsWith("Bearer ")).toBe(true);
    expect(remote[1]!.snippet.includes("https://mac.tail1234.ts.net:8787/v1/mcp")).toBe(true);
    expect(remote[2]!.snippet.includes("/v1/ingress/capture")).toBe(true);
    expect(remote[3]!.snippet.includes("yunshu agent worker --hub")).toBe(true);

    const html = renderToStaticMarkup(
      <AgentWorkflowTemplatesCard
        defaultTransport="remote"
        hubUrl="https://mac.tail1234.ts.net:8787"
      />,
    );
    expect(html.includes('data-transport="remote"')).toBe(true);
    expect(html.includes('data-testid="agent-workflow-transport-local"')).toBe(true);
    expect(html.includes('data-testid="agent-workflow-transport-remote"')).toBe(true);
    expect(html.includes("https://mac.tail1234.ts.net:8787/v1/mcp")).toBe(true);
  });
});
