import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentAuth, Appearance, Audit, type VaultStatus } from "@/mygo";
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
  AgentAuditDetails,
  AgentDetails,
  AgentPolicyList,
  AgentSecurityDetails,
  AgentVaultAlerts,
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
  const vault: VaultStatus = {
    vault_dir: "",
    vault_initialized: true,
    index_valid: true,
    read_only: false,
    keys: [],
    active_key_count: 0,
    legacy_token_count: 0,
    policy: {
      vault_initialized: true,
      require_mcp_key: true,
      require_cli_key: false,
      kill_switch: false,
      updated_at: "2026-12-01T08:00:00Z",
    },
  };

  test("keeps algorithms, verification and policy time inside closed security details", () => {
    const details = renderToStaticMarkup(<AgentSecurityDetails status={vault} />);
    expect(details.includes("<details")).toBe(true);
    expect(/<details[^>]* open/.test(details)).toBe(false);
    expect(details.includes("安全详情")).toBe(true);
    for (const label of ["Argon2id", "AES-256-GCM", "Ed25519", "验签通过", "策略更新时间"]) {
      expect(details.indexOf(label) > details.indexOf("</summary>")).toBe(true);
    }
    const rows = renderToStaticMarkup(<AgentPolicyList status={vault} onChange={() => {}} />);
    expect(rows.match(/role="switch"/g)?.length).toBe(3);
    expect(rows.match(/<label /g)?.length).toBe(3);
    expect(rows.includes("暂停全部 Agent 访问")).toBe(true);
    expect(rows.includes("divide-border-hairline")).toBe(true);
    expect(/rounded-lg|bg-card|Kill Switch|密钥派生|Ed25519|YUNSHU_CLI_TOKEN/.test(rows)).toBe(false);
    expect(renderToStaticMarkup(<AgentVaultAlerts status={vault} onResume={() => {}} />)).toBe("");
  });

  test("policy rows use a bounded two-column grid and guide hover/focus without enlarging the switch label into the gap", () => {
    const html = renderToStaticMarkup(<AgentPolicyList status={vault} onChange={() => {}} />);
    expect(html.includes("max-w-[40rem]")).toBe(true);
    const rows = html.match(/<div class="[^"]*min-h-12[^"]*"><label[^>]+>/g) ?? [];
    expect(rows.length).toBe(3);
    for (const [index, row] of rows.entries()) {
      expect(row.includes("grid-cols-[minmax(0,1fr)_auto]")).toBe(true);
      expect(row.includes("justify-items-start")).toBe(true);
      expect(row.includes("hover:bg-[var(--ledger-quiet)]")).toBe(true);
      expect(row.includes("focus-within:bg-[var(--ledger-quiet)]")).toBe(true);
      expect(row.includes("mt-3")).toBe(index === 2);
      expect(row.includes("font-semibold")).toBe(index === 2);
      expect(/cursor-pointer|flex-1|w-full|role="button"/.test(row)).toBe(false);
    }
    expect(rows[2]?.includes('for="policy-kill-switch"')).toBe(true);
    // D12: kill_switch relies on single parent divide-y separator without a duplicate border-t
    expect(rows[2]?.includes("border-t")).toBe(false);
    const paused = { ...vault, policy: { ...vault.policy, kill_switch: true } };
    const disabled = renderToStaticMarkup(<AgentPolicyList status={paused} disabled onChange={() => {}} />);
    expect(disabled.includes("text-negative")).toBe(true);
    expect(disabled.match(/<button[^>]*disabled=""/g)?.length).toBe(3);
  });

  test("security and audit share 40rem-bounded native disclosure controls while unconstrained AgentDetails spans full width", () => {
    const summaries = [
      renderToStaticMarkup(<AgentSecurityDetails status={vault} />),
      renderToStaticMarkup(<AgentAuditDetails auditEvents={[]} />),
    ].map((html) => html.match(/<summary[\s\S]*?<\/summary>/)?.[0] ?? "");
    expect(summaries[0]!.replace("安全详情", "")).toBe(summaries[1]!.replace("最近访问记录", ""));
    for (const summary of summaries) {
      for (const token of ["min-h-[44px]", "w-full", "max-w-[40rem]", "text-sm", "ml-auto", "group-open:rotate-180", "hover:bg-muted/50", "focus-visible:outline-2"]) {
        expect(summary.includes(token)).toBe(true);
      }
      expect(summary.match(/<svg/g)?.length).toBe(1);
    }

    const fullWidthDetails = renderToStaticMarkup(
      <AgentDetails title="统计详情" testId="agents-trend-details">
        <div>full width body</div>
      </AgentDetails>,
    );
    const fullWidthSummary = fullWidthDetails.match(/<summary[\s\S]*?<\/summary>/)?.[0] ?? "";
    expect(fullWidthSummary.includes("w-full")).toBe(true);
    expect(fullWidthSummary.includes("max-w-[40rem]")).toBe(false);

    const expandedAudit = renderToStaticMarkup(
      <AgentAuditDetails
        auditEvents={[
          {
            audit_id: "a1",
            entrypoint: "mcp",
            action: "ledger.list",
            resource_refs: ["entries"],
            occurred_at: "2026-12-01T08:00:00Z",
          } as unknown as Parameters<typeof AgentAuditDetails>[0]["auditEvents"][number],
        ]}
      />,
    );
    const auditBody = expandedAudit.split("</summary>")[1] ?? "";
    expect(auditBody.includes("max-w-[40rem]")).toBe(false);
  });

  test("a bad signature, read-only mode and emergency pause stay visible together and disable all switches", () => {
    const blocked = {
      ...vault, read_only: true, index_valid: false, tamper_error: "invalid signature",
      policy: { ...vault.policy, kill_switch: true },
    };
    const html = renderToStaticMarkup(
      <>
        <AgentVaultAlerts status={blocked} onResume={() => {}} />
        <AgentPolicyList status={blocked} onChange={() => {}} />
        <AgentSecurityDetails status={blocked} />
      </>,
    );
    const visible = html.split("<details")[0]!;
    expect(visible.includes("验签失败")).toBe(true);
    expect(visible.includes("只读")).toBe(true);
    expect(visible.includes("全部 Agent 访问已紧急暂停")).toBe(true);
    expect(visible.includes("invalid signature")).toBe(false);
    expect(html.includes("验签通过")).toBe(false);
    expect(visible.match(/<button[^>]*disabled=""/g)?.length).toBe(4);
    for (const status of [{ ...vault, read_only: true }, { ...vault, index_valid: false }, { ...vault, tamper_error: "bad" }]) {
      const rows = renderToStaticMarkup(<AgentPolicyList status={status} onChange={() => {}} />);
      expect(rows.match(/<button[^>]*disabled=""/g)?.length).toBe(3);
    }
  });

  test("renders prominent Kill Switch warning banner when active and omits when inactive", () => {
    const inactiveHtml = renderToStaticMarkup(<KillSwitchBanner active={false} />);
    expect(inactiveHtml).toBe("");

    const activeHtml = renderToStaticMarkup(
      <KillSwitchBanner active={true} onDisable={() => undefined} />,
    );
    expect(activeHtml.includes("agent-kill-switch-banner")).toBe(true);
    expect(activeHtml.includes("全部 Agent 访问已紧急暂停")).toBe(true);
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
    expect(writableHtml.includes("初始化密钥保险箱")).toBe(true);
    expect(writableHtml.includes("agent_vault.enc")).toBe(false);
    expect(writableHtml.includes("安全详情")).toBe(true);
    expect(writableHtml.replace(/<details[\s\S]*?<\/details>/g, "").includes("Argon2id")).toBe(false);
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
