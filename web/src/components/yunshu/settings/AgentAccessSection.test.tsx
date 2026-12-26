import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentAuth, Appearance, Audit } from "@/mygo";
import { createHttpRpcRuntime } from "@/lib/go-rpc";
import {
  AGENT_KEY_PRESETS,
  buildCliEnvSnippet,
  buildMcpConfigSnippet,
  buildRemoteMcpConfigSnippet,
  computeExpiresAt,
  createDraftFromPreset,
} from "./AgentKeyDialog";
import {
  AgentVaultOnboardingCard,
  KillSwitchBanner,
  channelBadgeLabel,
  formatAuditActionLabel,
  keyStatusMeta,
} from "./AgentAccessSection";

describe("AgentKeyDialog presets & config snippet generators", () => {
  test("maps all four scenario presets including remote Streamable HTTP MCP with expected channels, zones, quota, scopes, render and redaction rules", () => {
    expect(AGENT_KEY_PRESETS.map((p) => p.id)).toEqual([
      "readonly_chart",
      "draft_assistant",
      "personal_cli",
      "remote_mcp_http",
    ]);

    const chart = createDraftFromPreset("readonly_chart");
    expect(chart.channel).toBe("mcp");
    expect(chart.scopes).toEqual(["R"]);
    expect(chart.allowRender).toBe(true);
    expect(chart.allowSensitive).toBe(false);
    expect(chart.allowedTools.includes("yunshu.reports.generate")).toBe(true);
    expect(chart.allowedZones).toEqual(["loopback"]);
    expect(chart.dailyQuota).toBe(0);

    const draft = createDraftFromPreset("draft_assistant");
    expect(draft.channel).toBe("mcp");
    expect(draft.scopes).toEqual(["R", "D"]);
    expect(draft.allowSensitive).toBe(false);
    expect(draft.allowRender).toBe(false);
    expect(draft.allowedTools.includes("yunshu.ledger.draft")).toBe(true);
    expect(draft.allowedTools.some((t) => t.includes("balance"))).toBe(false);

    const cli = createDraftFromPreset("personal_cli");
    expect(cli.channel).toBe("cli");
    expect(cli.scopes).toEqual(["R", "D"]);
    expect(cli.allowedCommands.includes("entries")).toBe(true);
    expect(cli.allowedTools).toEqual([]);

    const remoteHttp = createDraftFromPreset("remote_mcp_http");
    expect(remoteHttp.channel).toBe("mcp");
    expect(remoteHttp.scopes).toEqual(["R", "D"]);
    expect(remoteHttp.allowedZones).toEqual(["lan", "tailscale"]);
    expect(remoteHttp.dailyQuota).toBe(200);
    expect(remoteHttp.allowSensitive).toBe(false);
    expect(remoteHttp.allowRender).toBe(true);
  });

  test("generates valid stdio MCP, remote Streamable HTTP MCP, and CLI export snippets", () => {
    const mcpSnippet = buildMcpConfigSnippet("ys_mcp_demo_token_001");
    const parsed = JSON.parse(mcpSnippet) as {
      mcpServers: { yunshu: { command: string; env: { YUNSHU_MCP_TOKEN: string } } };
    };
    expect(parsed.mcpServers.yunshu.command).toBe("yunshu-mcp");
    expect(parsed.mcpServers.yunshu.env.YUNSHU_MCP_TOKEN).toBe("ys_mcp_demo_token_001");

    const remoteMcp = buildRemoteMcpConfigSnippet("ys_mcp_remote_01", "https://hub.ts.net:8787");
    const parsedRemote = JSON.parse(remoteMcp) as {
      mcpServers: { yunshu: { type: string; url: string; headers: { Authorization: string } } };
    };
    expect(parsedRemote.mcpServers.yunshu.type).toBe("http");
    expect(parsedRemote.mcpServers.yunshu.url).toBe("https://hub.ts.net:8787/v1/mcp");
    expect(parsedRemote.mcpServers.yunshu.headers.Authorization).toBe("Bearer ys_mcp_remote_01");

    const cliSnippet = buildCliEnvSnippet("ys_cli_demo_token_002");
    expect(cliSnippet).toBe('export YUNSHU_CLI_TOKEN="ys_cli_demo_token_002"');
  });

  test("computes expiration timestamps accurately for 7d/30d/90d/never", () => {
    const base = new Date("2026-12-01T00:00:00.000Z");
    expect(computeExpiresAt("7d", base)).toBe("2026-12-08T00:00:00.000Z");
    expect(computeExpiresAt("30d", base)).toBe("2026-12-31T00:00:00.000Z");
    expect(computeExpiresAt("90d", base)).toBe("2027-03-01T00:00:00.000Z");
    expect(computeExpiresAt("never", base)).toBe(undefined);
  });
});

describe("AgentAccessSection rendering states & helpers", () => {
  test("renders prominent Kill Switch warning banner when active and omits when inactive", () => {
    const inactiveHtml = renderToStaticMarkup(<KillSwitchBanner active={false} />);
    expect(inactiveHtml).toBe("");

    const activeHtml = renderToStaticMarkup(
      <KillSwitchBanner active={true} onDisable={() => undefined} />,
    );
    expect(activeHtml.includes("agent-kill-switch-banner")).toBe(true);
    expect(activeHtml.includes("紧急全局暂停（Kill Switch）已激活")).toBe(true);
    expect(activeHtml.includes("解除暂停")).toBe(true);
  });

  test("renders uninitialized onboarding card in writable and demo read-only modes", () => {
    const writableHtml = renderToStaticMarkup(
      <AgentVaultOnboardingCard
        readOnly={false}
        passphrase=""
        confirmPassphrase=""
        requireMcpKey={true}
        requireCliKey={false}
        submitting={false}
        error={null}
        onPassphraseChange={() => undefined}
        onConfirmPassphraseChange={() => undefined}
        onRequireMcpKeyChange={() => undefined}
        onRequireCliKeyChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(writableHtml.includes("agent-vault-onboarding")).toBe(true);
    expect(writableHtml.includes("agent_vault.enc")).toBe(true);
    expect(writableHtml.includes("Argon2id + AES-256-GCM")).toBe(true);
    expect(writableHtml.includes("创建加密保险箱并启用")).toBe(true);

    const readOnlyHtml = renderToStaticMarkup(
      <AgentVaultOnboardingCard
        readOnly={true}
        passphrase=""
        confirmPassphrase=""
        requireMcpKey={true}
        requireCliKey={false}
        submitting={false}
        error={null}
        onPassphraseChange={() => undefined}
        onConfirmPassphraseChange={() => undefined}
        onRequireMcpKeyChange={() => undefined}
        onRequireCliKeyChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(readOnlyHtml.includes("agent-vault-readonly-notice")).toBe(true);
    expect(readOnlyHtml.includes("密钥保险箱当前只读")).toBe(true);
  });

  test("formats channel labels, key status badges, and audit action names", () => {
    expect(channelBadgeLabel("mcp")).toBe("MCP");
    expect(channelBadgeLabel("cli")).toBe("CLI");
    expect(channelBadgeLabel("both")).toBe("MCP+CLI");

    const baseKey = {
      key_id: "k1",
      name: "test",
      key_prefix: "ys_mcp_123456…",
      channel: "mcp",
      scopes: ["R"],
      allow_sensitive: false,
      allow_render: true,
      enabled: true,
      status: "active",
      created_at: "2026-12-01T00:00:00Z",
      use_count: 0,
    };
    expect(keyStatusMeta(baseKey).label).toBe("启用中");
    expect(keyStatusMeta({ ...baseKey, enabled: false, status: "paused" }).label).toBe("已暂停");
    expect(keyStatusMeta({ ...baseKey, enabled: false, status: "revoked" }).label).toBe("已吊销");
    expect(formatAuditActionLabel("agent_auth.key.rotate")).toBe("轮换 Agent Key");
  });
});

describe("HTTP RPC transport wiring for Appearance.*, AgentAuth.*, and Audit.*", () => {
  test("routes Appearance, AgentAuth, and Audit calls over POST /api/rpc/{Service}/{Method}", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevMygo = g.mygo;
    const calls: string[] = [];

    const fetchImpl = (async (input: RequestInfo | URL) => {
      const path = String(input);
      calls.push(path);
      if (path.endsWith("/Appearance/Upsert")) {
        return new Response(
          JSON.stringify({
            result: {
              appearance_id: "app_1",
              entity_type: "account",
              entity_id: "acc_1",
              icon_mode: "brand",
              icon_value: "alipay",
              card_style: "minimal",
              updated_at: "2026-12-07T00:00:00Z",
            },
          }),
          { status: 200 },
        );
      }
      if (path.endsWith("/AgentAuth/CreateKey")) {
        return new Response(
          JSON.stringify({
            result: {
              plaintext_key: "ys_mcp_real_rpc_test_key",
              key: { key_id: "key_1", status: "active" },
            },
          }),
          { status: 200 },
        );
      }
      if (path.endsWith("/Audit/ListEvents")) {
        return new Response(JSON.stringify({ result: { items: [], total: 0 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: null }), { status: 200 });
    }) as typeof fetch;

    try {
      g.mygo = createHttpRpcRuntime({ fetchImpl });

      const saved = await Appearance.upsert({
        entity_type: "account",
        entity_id: "acc_1",
        icon_mode: "brand",
        icon_value: "alipay",
        card_style: "minimal",
      });
      expect(saved.icon_value).toBe("alipay");

      const issued = await AgentAuth.createKey({
        passphrase: "owner-passphrase-2026",
        name: "图表助手",
        channel: "mcp",
        scopes: ["R"],
        allow_sensitive: false,
        allow_render: true,
      });
      expect(issued.plaintext_key).toBe("ys_mcp_real_rpc_test_key");

      const audits = await Audit.listEvents({ action_prefix: "agent_auth.", limit: 10 });
      expect(audits.total).toBe(0);
      expect(calls).toEqual([
        "/api/rpc/Appearance/Upsert",
        "/api/rpc/AgentAuth/CreateKey",
        "/api/rpc/Audit/ListEvents",
      ]);
    } finally {
      if (prevMygo === undefined) delete g.mygo;
      else g.mygo = prevMygo;
    }
  });
});

describe("Visual & typography hygiene contracts for AgentAccessSection & AgentKeyDialog", () => {
  test("contains zero hardcoded hex colors and only allowed typography tokens", async () => {
    const bunRuntime = (
      globalThis as unknown as {
        Bun: { file: (url: URL) => { text: () => Promise<string> } };
      }
    ).Bun;
    const files = ["./AgentAccessSection.tsx", "./AgentKeyDialog.tsx"];
    const hexPattern = new RegExp("#[0-9a-f]{3,8}\\b", "i");
    const forbiddenTextPattern = /\btext-(?:lg|2xl|3xl|4xl|\[(?:10|13|15|17|18|19|22|24)px\])\b/;
    const forbiddenDesktopHeightPattern = /\b(?<!max-md:)h-(?:7|11)\b/;

    for (const rel of files) {
      const src = await bunRuntime.file(new URL(rel, import.meta.url)).text();
      expect(hexPattern.test(src)).toBe(false);
      expect(forbiddenTextPattern.test(src)).toBe(false);
      expect(forbiddenDesktopHeightPattern.test(src)).toBe(false);
    }
  });
});
