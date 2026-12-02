import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentAuth, Appearance, Audit } from "@/mygo";
import { installPreviewRuntime } from "@/lib/mygo-preview";
import {
  AGENT_KEY_PRESETS,
  buildCliEnvSnippet,
  buildMcpConfigSnippet,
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
  test("maps all three scenario presets with expected channels, scopes, render and redaction rules", () => {
    expect(AGENT_KEY_PRESETS.map((p) => p.id)).toEqual([
      "readonly_chart",
      "draft_assistant",
      "personal_cli",
    ]);

    const chart = createDraftFromPreset("readonly_chart");
    expect(chart.channel).toBe("mcp");
    expect(chart.scopes).toEqual(["R"]);
    expect(chart.allowRender).toBe(true);
    expect(chart.allowSensitive).toBe(false);
    expect(chart.allowedTools.includes("yunshu.reports.generate")).toBe(true);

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
  });

  test("generates valid MCP JSON snippet and CLI export snippet", () => {
    const mcpSnippet = buildMcpConfigSnippet("ys_mcp_demo_token_001");
    const parsed = JSON.parse(mcpSnippet) as {
      mcpServers: { yunshu: { command: string; env: { YUNSHU_MCP_TOKEN: string } } };
    };
    expect(parsed.mcpServers.yunshu.command).toBe("yunshu-mcp");
    expect(parsed.mcpServers.yunshu.env.YUNSHU_MCP_TOKEN).toBe("ys_mcp_demo_token_001");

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
    expect(readOnlyHtml.includes("演示数据只读模式")).toBe(true);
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

describe("Browser preview stubs for Appearance.* and AgentAuth.*", () => {
  test("executes Appearance and AgentAuth lifecycle end-to-end in preview runtime", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevMygo = g.mygo;
    const prevLocation = g.location;
    delete g.mygo;
    g.location = { search: "" };

    try {
      await installPreviewRuntime();

      // Appearance.*
      expect(await Appearance.get("account", "acc_1")).toBe(null);
      const saved = await Appearance.upsert({
        entity_type: "account",
        entity_id: "acc_1",
        icon_mode: "brand",
        icon_value: "alipay",
        card_style: "minimal",
      });
      expect(saved.icon_value).toBe("alipay");
      expect((await Appearance.get("account", "acc_1"))?.card_style).toBe("minimal");
      expect((await Appearance.list("account")).length).toBe(1);
      const cached = await Appearance.cacheIconURL({
        url: "https://example.com/icon.png",
        entity_type: "account",
        entity_id: "acc_1",
      });
      expect(cached.data_url.startsWith("data:image/svg+xml")).toBe(true);

      // AgentAuth.*
      const before = await AgentAuth.status();
      expect(before.vault_initialized).toBe(false);

      const inited = await AgentAuth.initializeVault({
        passphrase: "owner-passphrase-2026",
        require_mcp_key: true,
        require_cli_key: false,
        kill_switch: false,
      });
      expect(inited.vault_initialized).toBe(true);
      expect(inited.policy.require_mcp_key).toBe(true);

      const issued = await AgentAuth.createKey({
        passphrase: "owner-passphrase-2026",
        name: "图表助手",
        channel: "mcp",
        scopes: ["R"],
        allow_sensitive: false,
        allow_render: true,
      });
      expect(issued.plaintext_key.startsWith("ys_mcp_")).toBe(true);
      expect(issued.key.status).toBe("active");

      const paused = await AgentAuth.setKeyEnabled({
        passphrase: "owner-passphrase-2026",
        key_id: issued.key.key_id,
        enabled: false,
      });
      expect(paused.status).toBe("paused");

      const rotated = await AgentAuth.rotateKey({
        passphrase: "owner-passphrase-2026",
        key_id: issued.key.key_id,
      });
      expect(rotated.plaintext_key.startsWith("ys_mcp_")).toBe(true);
      expect(rotated.plaintext_key !== issued.plaintext_key).toBe(true);

      const policy = await AgentAuth.updatePolicy({
        passphrase: "owner-passphrase-2026",
        require_mcp_key: true,
        require_cli_key: true,
        kill_switch: true,
      });
      expect(policy.kill_switch).toBe(true);

      const revoked = await AgentAuth.revokeKey({
        passphrase: "owner-passphrase-2026",
        key_id: issued.key.key_id,
      });
      expect(revoked.status).toBe("revoked");

      const audits = await Audit.listEvents({ action_prefix: "agent_auth.", limit: 10 });
      expect(audits.items.length >= 5).toBe(true);
    } finally {
      if (prevMygo === undefined) delete g.mygo;
      else g.mygo = prevMygo;
      if (prevLocation === undefined) delete g.location;
      else g.location = prevLocation;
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
