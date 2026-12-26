import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentKeySummary, AuditEntry, PendingConfirmationItem, VaultStatus } from "@/mygo";
import { WorkspaceProvider } from "@/lib/go";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import {
  FONT_PRESETS,
  FontSettingsCard,
  isFontPresetId,
} from "@/components/yunshu/settings/FontSettingsCard";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { DEFAULT_MCP_BINARY_PATH } from "@/components/yunshu/agent/AgentWorkflowTemplatesCard";
import AgentsHubPage, {
  AgentsConnectPanel,
  AgentsOverviewPanel,
  CONNECT_SNIPPETS,
  OPEN_CREATE_AGENT_KEY_EVENT,
  buildFallbackUsageStats,
  buildUnifiedDeckItems,
  fetchAgentUsageStats,
  filterKeyAttributedAudit,
  normalizeAgentsTab,
  parseAgentsTabFromHash,
  type AgentUsageStats,
} from "./AgentsHub";

const FIXED_NOW = new Date("2026-12-07T08:00:00Z"); // 2026-12-07 16:00 Asia/Shanghai

function makeSampleKeys(): AgentKeySummary[] {
  return [
    {
      key_id: "key_mcp_1",
      name: "Claude 记账助手",
      key_prefix: "ys_mcp_9a1b",
      channel: "mcp",
      scopes: ["R", "D"],
      allow_sensitive: false,
      allow_render: false,
      enabled: true,
      status: "active",
      created_at: "2026-11-20T08:00:00+08:00",
      last_used_at: "2026-12-07T14:20:00+08:00",
      use_count: 19,
    },
    {
      key_id: "key_cli_2",
      name: "飞书同步脚本",
      key_prefix: "ys_cli_4f2c",
      channel: "cli",
      scopes: ["R", "D"],
      allow_sensitive: false,
      allow_render: false,
      enabled: false,
      status: "paused",
      created_at: "2026-11-25T10:00:00+08:00",
      last_used_at: "2026-12-04T09:15:00+08:00",
      use_count: 6,
    },
    {
      key_id: "key_old_3",
      name: "已废弃旧密钥",
      key_prefix: "ys_mcp_0001",
      channel: "both",
      scopes: ["R"],
      allow_sensitive: false,
      allow_render: false,
      enabled: false,
      status: "revoked",
      created_at: "2026-10-01T10:00:00+08:00",
      revoked_at: "2026-11-01T10:00:00+08:00",
      use_count: 2,
    },
  ];
}

function makeSampleVault(killSwitch = false): VaultStatus {
  return {
    vault_dir: "/tmp/yunshu-vault",
    vault_initialized: true,
    index_valid: true,
    read_only: false,
    legacy_token_count: 0,
    policy: {
      vault_initialized: true,
      require_mcp_key: true,
      require_cli_key: false,
      kill_switch: killSwitch,
      updated_at: "2026-12-07T10:00:00+08:00",
    },
    active_key_count: 1,
    keys: makeSampleKeys(),
  };
}

function makeSampleAuditEvents(): AuditEntry[] {
  return [
    {
      audit_id: "aud_1",
      trace_id: "tr_1",
      actor_id: "key_mcp_1",
      actor_type: "agent",
      entrypoint: "mcp",
      action: "ledger.draft",
      permission_used: "D",
      resource_refs: ["entry:led_001"],
      evidence_refs: [],
      event_hash: "h1",
      occurred_at: "2026-12-07T14:10:00+08:00",
    },
    {
      audit_id: "aud_2",
      trace_id: "tr_2",
      actor_id: "key_mcp_1",
      actor_type: "agent",
      entrypoint: "mcp",
      action: "ledger.query",
      permission_used: "R",
      resource_refs: ["ledger:2026-12"],
      evidence_refs: [],
      event_hash: "h2",
      occurred_at: "2026-12-06T12:00:00+08:00",
    },
    {
      audit_id: "aud_3",
      trace_id: "tr_3",
      actor_id: "key_cli_2",
      actor_type: "agent",
      entrypoint: "cli",
      action: "ledger.add",
      permission_used: "D",
      resource_refs: ["entry:led_002"],
      evidence_refs: [],
      event_hash: "h3",
      occurred_at: "2026-12-02T09:00:00+08:00",
    },
    // Older than 7d but within 14d
    {
      audit_id: "aud_4",
      trace_id: "tr_4",
      actor_id: "key_cli_2",
      actor_type: "agent",
      entrypoint: "cli",
      action: "entry.create",
      permission_used: "D",
      resource_refs: ["entry:led_000"],
      evidence_refs: [],
      event_hash: "h4",
      occurred_at: "2026-11-28T09:00:00+08:00",
    },
    // Non-agent UI event must be ignored
    {
      audit_id: "aud_ui_ignored",
      trace_id: "tr_ui",
      actor_id: "owner",
      actor_type: "user",
      entrypoint: "desktop",
      action: "ledger.update",
      permission_used: "C",
      resource_refs: ["entry:led_ui"],
      evidence_refs: [],
      event_hash: "h5",
      occurred_at: "2026-12-07T15:00:00+08:00",
    },
  ];
}

function makeSamplePending(): PendingConfirmationItem[] {
  return [
    {
      token_id: "tok_1",
      action: "yunshu.ledger.confirm",
      target_id: "led_001",
      summary: "确认星巴克 ¥42.50 消费草稿",
      digest_sha256: "abcdef1234567890abcdef1234567890",
      expires_at: "2026-12-08T14:00:00+08:00",
      state: "pending",
      created_at: "2026-12-07T14:10:00+08:00",
    },
    {
      token_id: "tok_2",
      action: "yunshu.ledger.confirm",
      target_id: "led_old",
      summary: "已过期请求",
      digest_sha256: "1234567890abcdef1234567890abcdef",
      expires_at: "2026-12-01T14:00:00+08:00",
      state: "expired",
      created_at: "2026-11-30T14:10:00+08:00",
    },
  ];
}

describe("AgentsHub standalone v2.2 flagship module", () => {
  test("source satisfies strict audit rules: zero h1, zero hex colors, zero bare outline suppression", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./AgentsHub.tsx", import.meta.url)),
      "utf8",
    );
    expect(/<h1[\s>]/i.test(src)).toBe(false);
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const badLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(badLines).toEqual([]);
    expect(src.includes("useTopbarSubnav")).toBe(true);
    expect(OPEN_CREATE_AGENT_KEY_EVENT).toBe("yunshu:open-create-agent-key");
  });

  test("fetchAgentUsageStats preserves full 14-day backend daily_series anchored at demo as_of date", async () => {
    const demoSeries = Array.from({ length: 14 }, (_, i) => ({
      date: `2026-11-${String(17 + i).padStart(2, "0")}`,
      calls: (i % 3) + 1,
      entries_written: i % 2 === 0 ? 1 : 0,
    }));
    const result = await fetchAgentUsageStats(14, {
      now: FIXED_NOW, // 2026-12-07 (7 days after demo as_of 2026-11-30)
      agentAuth: {
        getUsageStats: async () => ({
          active_keys: 2,
          paused_keys: 0,
          revoked_keys: 0,
          kill_switch: false,
          require_mcp_key: true,
          require_cli_key: false,
          total_calls_7d: 14,
          entries_written_7d: 7,
          pending_review_count: 5,
          daily_series: demoSeries,
          by_key: [],
          recent_activity: [],
        }),
        status: async () => makeSampleVault(false),
      } as never,
    });
    expect(result.stats.daily_series).toEqual(demoSeries);
  });

  test("fetchAgentUsageStats uses native AgentAuth.getUsageStats(14) when available", async () => {
    const nativePayload: AgentUsageStats = {
      active_keys: 2,
      paused_keys: 1,
      revoked_keys: 0,
      kill_switch: false,
      require_mcp_key: true,
      require_cli_key: true,
      total_calls_7d: 48,
      entries_written_7d: 14,
      pending_review_count: 3,
      daily_series: [
        { date: "2026-12-06", calls: 8, entries_written: 3 },
        { date: "2026-12-07", calls: 12, entries_written: 5 },
      ],
      by_key: [
        {
          key_id: "k1",
          name: "Codex MCP",
          channel: "mcp",
          status: "active",
          calls: 36,
          entries_written: 11,
          last_used_at: "2026-12-07T14:00:00+08:00",
        },
      ],
      recent_activity: [
        {
          action: "ledger.draft",
          entity_type: "entry",
          entity_id: "led_900",
          created_at: "2026-12-07T14:00:00+08:00",
          summary: "写入草稿：星巴克 ¥38.00",
        },
      ],
    };

    const result = await fetchAgentUsageStats(14, {
      now: FIXED_NOW,
      agentAuth: {
        getUsageStats: async (days: number) => {
          expect(days).toBe(14);
          return nativePayload;
        },
        status: async () => makeSampleVault(false),
      } as never,
    });

    expect(result.source).toBe("native");
    expect(result.stats.active_keys).toBe(2);
    expect(result.stats.entries_written_7d).toBe(14);
    expect(result.stats.pending_review_count).toBe(3);
    expect(result.stats.daily_series.length).toBe(14);
    expect(result.stats.daily_series[13]).toEqual({
      date: "2026-12-07",
      calls: 12,
      entries_written: 5,
    });
    expect(result.stats.daily_series[0]).toEqual({
      date: "2026-11-24",
      calls: 0,
      entries_written: 0,
    });
  });

  test("fetchAgentUsageStats gracefully falls back to status/listKeys + Audit when getUsageStats fails", async () => {
    const result = await fetchAgentUsageStats(14, {
      now: FIXED_NOW,
      agentAuth: {
        getUsageStats: async () => {
          throw new Error("AgentAuth.GetUsageStats unavailable");
        },
        status: async () => makeSampleVault(true),
        listPendingConfirmations: async () => makeSamplePending(),
      } as never,
      audit: {
        listEvents: async ({ entrypoint }: { entrypoint?: string }) => {
          const all = makeSampleAuditEvents();
          return {
            items: entrypoint ? all.filter((e) => e.entrypoint === entrypoint) : all,
            total: all.length,
          };
        },
      } as never,
    });

    expect(result.source).toBe("fallback");
    expect(result.stats.active_keys).toBe(1);
    expect(result.stats.paused_keys).toBe(1);
    expect(result.stats.revoked_keys).toBe(1);
    expect(result.stats.kill_switch).toBe(true);
    expect(result.stats.pending_review_count).toBe(1);
    expect(result.stats.total_calls_7d).toBe(3);
    expect(result.stats.entries_written_7d).toBe(2);
    expect(result.stats.daily_series.length).toBe(14);
    expect(result.stats.by_key.length).toBe(3);
    expect(result.stats.recent_activity.length).toBe(4);
    expect(result.stats.recent_activity.some((a) => a.entity_id === "led_ui")).toBe(false);
  });

  test("AgentsOverviewPanel renders 4 KPI cards, integer-tick 14-day bar chart, widened key table, audit trail, and Kill Switch alert", () => {
    const sampleVault = makeSampleVault(true);
    sampleVault.keys = [
      {
        ...sampleVault.keys[0]!,
        name: "Claude Desktop · 财务分析 MCP",
      },
      {
        ...sampleVault.keys[1]!,
        name: "飞书 · DeepSeek 记账助手 (dsh)",
      },
      sampleVault.keys[2]!,
    ];
    const stats = buildFallbackUsageStats({
      vault: sampleVault,
      auditEvents: makeSampleAuditEvents(),
      pendingItems: makeSamplePending(),
      days: 14,
      now: FIXED_NOW,
    });

    const html = renderToStaticMarkup(
      <AgentsOverviewPanel
        stats={stats}
        source="fallback"
        onOpenInbox={() => undefined}
        onGoKeys={() => undefined}
        onTriggerCreateKey={() => undefined}
        onRefresh={() => undefined}
      />,
    );

    expect(html.includes("<h1")).toBe(false);
    expect(html.includes("agents-overview-panel")).toBe(true);
    expect(html.includes("agents-overview-kill-banner")).toBe(true);
    expect(html.includes("活跃连接密钥")).toBe(true);
    expect(html.includes("近 7 日 Agent 写入")).toBe(true);
    expect(html.includes("待人类审阅队列")).toBe(true);
    expect(html.includes("全局安全熔断状态")).toBe(true);
    expect(html.includes("已熔断阻断")).toBe(true);
    expect(html.includes("agents-14d-chart-card")).toBe(true);
    expect(html.includes("<svg")).toBe(true);
    // Max daily writes is 1 in sample audit events; integerTicks must avoid 0.5 fractional Y ticks
    expect(html.includes(">0.5<")).toBe(false);
    expect(html.includes('data-axis="y-tick"')).toBe(true);
    expect(html.includes("agents-by-key-table")).toBe(true);
    expect(html.includes("Claude Desktop · 财务分析 MCP")).toBe(true);
    expect(html.includes("飞书 · DeepSeek 记账助手 (dsh)")).toBe(true);
    expect(html.includes("max-w-[160px]")).toBe(false);
    expect(html.includes("min-w-[220px]")).toBe(true);
    expect(html.includes("agents-recent-activity")).toBe(true);
    expect(html.includes("全局近期动态 · 写入与操作审计")).toBe(true);
    expect(html.includes("agents-kpi-open-inbox-btn")).toBe(true);
  });

  test("AgentsConnectPanel uses AgentWorkflowTemplatesCard as single showcase without duplicate cards and includes concise security reference", () => {
    const parsedMcp = JSON.parse(CONNECT_SNIPPETS.mcpConfig) as {
      mcpServers: { yunshu: { command: string; env: { YUNSHU_AGENT_KEY: string } } };
    };
    expect(parsedMcp.mcpServers.yunshu.command).toBe(DEFAULT_MCP_BINARY_PATH);
    expect(typeof parsedMcp.mcpServers.yunshu.env.YUNSHU_AGENT_KEY).toBe("string");
    expect(CONNECT_SNIPPETS.codexConfig.includes("codex mcp add yunshu")).toBe(true);
    expect(CONNECT_SNIPPETS.feishuDeepSeekWorkflow.includes("dsh")).toBe(true);
    expect(CONNECT_SNIPPETS.feishuDeepSeekWorkflow.includes("DeepSeek")).toBe(true);
    expect(CONNECT_SNIPPETS.feishuDeepSeekWorkflow.includes("飞书")).toBe(true);
    expect(CONNECT_SNIPPETS.cliAndSqlite.includes("ledger add")).toBe(true);
    expect(CONNECT_SNIPPETS.cliAndSqlite.includes("ledger attach")).toBe(true);
    expect(CONNECT_SNIPPETS.cliAndSqlite.includes("sqlite3 -readonly")).toBe(true);
    expect(CONNECT_SNIPPETS.cliAndSqlite.includes("ledger_entries")).toBe(true);

    const html = renderToStaticMarkup(
      <AgentsConnectPanel
        onOpenInbox={() => undefined}
        onGoKeys={() => undefined}
        pendingCount={25}
      />,
    );
    expect(html.includes("agents-connect-panel")).toBe(true);
    expect(html.includes('data-testid="agent-workflow-templates-card"')).toBe(true);
    expect(html.includes('data-testid="agents-connect-security-ref"')).toBe(true);
    expect(html.includes('data-testid="agents-connect-go-keys-btn"')).toBe(true);
    expect(html.includes('data-testid="agents-connect-open-inbox-btn"')).toBe(true);
    expect(html.includes("25")).toBe(true);
    expect(html.includes("overflow-x-auto")).toBe(true);
    // Duplicate cards below AgentWorkflowTemplatesCard must be eliminated
    expect(html.includes("agents-connect-card-mcp")).toBe(false);
    expect(html.includes("agents-connect-card-cli")).toBe(false);
    expect(html.includes("agents-connect-card-feishu-deepseek")).toBe(false);
    expect(html.includes("agents-connect-card-sqlite")).toBe(false);
    // Single flat security reference strip, zero nested Card slots
    expect(html.includes('data-slot="card"')).toBe(false);
  });

  test("AgentsHubPage renders UI-SYSTEM-V3 §7 skeleton with Notice, AgentKeyDeck Hero, 4 SubNav tabs, and hash compatibility without h1", () => {
    expect(parseAgentsTabFromHash("#/agents")).toBe("keys");
    expect(parseAgentsTabFromHash("#/agents?tab=overview")).toBe("keys");
    expect(parseAgentsTabFromHash("#/agents?tab=keys")).toBe("keys");
    expect(parseAgentsTabFromHash("#/agents?tab=approvals")).toBe("approvals");
    expect(parseAgentsTabFromHash("#/agents?tab=routines")).toBe("routines");
    expect(parseAgentsTabFromHash("#/agents?tab=connect")).toBe("connect");
    expect(normalizeAgentsTab("overview")).toBe("keys");

    const unified = buildUnifiedDeckItems({
      keys: makeSampleKeys(),
      ingressTokens: [
        {
          token_id: "atk_1",
          label: "iOS 快捷指令",
          scopes: ["capture:pending"],
          force_masked: true,
          status: "active",
          created_at: "2026-12-01T00:00:00Z",
        },
      ],
      guestPasses: [
        {
          pass_id: "gsp_1",
          label: "报税会计只读",
          profile_id: "default",
          account_ids: ["acc_1"],
          max_uses: 10,
          used_count: 2,
          status: "active",
          created_at: "2026-12-01T00:00:00Z",
          expires_at: "2026-12-20T00:00:00Z",
        },
      ],
      accountNames: { acc_1: "招行储蓄" },
    });
    expect(unified.length).toBe(5);
    expect(unified.some((item) => item.kind === "ingress")).toBe(true);
    expect(unified.some((item) => item.kind === "guest_pass")).toBe(true);
    // Unbounded keys preserve totalUses instead of mislabeling cumulative use_count as daily quota
    const claudeDeck = unified.find((item) => item.id === "key:key_mcp_1");
    expect(claudeDeck?.quotaLimit).toBe(null);
    expect(claudeDeck?.quotaUsed).toBe(undefined);
    expect(claudeDeck?.totalUses).toBe(19);

    const overviewHtml = renderToStaticMarkup(
      <ThemeProvider>
        <WorkspaceProvider>
          <AgentsHubPage initialTab="overview" />
        </WorkspaceProvider>
      </ThemeProvider>,
    );
    expect(overviewHtml.includes("<h1")).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-hub-page"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-hub-status-notice"')).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-hub-status-pill"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-hub-hero"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agent-key-deck"')).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-deck-toggle"')).toBe(true);
    expect(overviewHtml.includes("展开钥匙卡组")).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-hero-numeric-strip"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-keys"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-workspace"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-approvals"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-routines"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-connect"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-open-inbox-btn"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-quick-create-key-btn"')).toBe(false);

    const expandedHtml = renderToStaticMarkup(
      <ThemeProvider>
        <WorkspaceProvider>
          <AgentsHubPage initialTab="keys" defaultDeckExpanded />
        </WorkspaceProvider>
      </ThemeProvider>,
    );
    expect(expandedHtml.includes('data-testid="agent-key-deck"')).toBe(true);
    expect(expandedHtml.includes('data-testid="agents-hero-approvals-btn"')).toBe(true);
    expect(expandedHtml.includes("本机与远端启用")).toBe(true);
    expect(expandedHtml.includes("全通道汇总")).toBe(true);
    expect(expandedHtml.includes("确认前不落账")).toBe(true);
    expect(expandedHtml.includes("收起卡组")).toBe(true);

    const keysHtml = renderToStaticMarkup(
      <ThemeProvider>
        <WorkspaceProvider>
          <AgentsHubPage initialTab="keys" />
        </WorkspaceProvider>
      </ThemeProvider>,
    );
    expect(keysHtml.includes('data-testid="agents-keys-panel"')).toBe(true);
    expect(keysHtml.includes('data-testid="agent-access-section"')).toBe(true);

    const approvalsHtml = renderToStaticMarkup(
      <ThemeProvider>
        <WorkspaceProvider>
          <AgentsHubPage initialTab="approvals" />
        </WorkspaceProvider>
      </ThemeProvider>,
    );
    expect(approvalsHtml.includes('data-testid="agents-approvals-panel"')).toBe(true);

    const routinesHtml = renderToStaticMarkup(
      <ThemeProvider>
        <WorkspaceProvider>
          <AgentsHubPage initialTab="routines" />
        </WorkspaceProvider>
      </ThemeProvider>,
    );
    expect(routinesHtml.includes('data-testid="agent-routines-section"')).toBe(true);

    const connectHtml = renderToStaticMarkup(
      <ThemeProvider>
        <WorkspaceProvider>
          <AgentsHubPage initialTab="connect" />
        </WorkspaceProvider>
      </ThemeProvider>,
    );
    expect(connectHtml.includes('data-testid="security-sentinel-section"')).toBe(true);
    expect(connectHtml.includes('data-testid="agents-connect-panel"')).toBe(true);
  });

  test("strictly attributes per-key card-back audit records by exact key_id/actor_id and never leaks global unattributed activity", () => {
    const interleavedActivity = [
      {
        action: "ledger.draft",
        entity_type: "entry",
        entity_id: "led_claude_1",
        created_at: "2026-12-07T14:20:00+08:00",
        summary: "Claude 写入星巴克 ¥38",
        key_id: "key_mcp_1",
      },
      {
        action: "ledger.add",
        entity_type: "entry",
        entity_id: "led_feishu_1",
        created_at: "2026-12-07T13:10:00+08:00",
        summary: "飞书同步地铁 ¥6",
        actor_id: "key:key_cli_2",
      },
      {
        // Untagged global record mentioning Claude in summary — must NOT be guessed onto key_mcp_1!
        action: "ledger.query",
        entity_type: "ledger",
        entity_id: "global_untagged_1",
        created_at: "2026-12-07T15:00:00+08:00",
        summary: "Claude 记账助手全局查询（无 key_id）",
      },
    ];

    const claudeAudit = filterKeyAttributedAudit("key_mcp_1", interleavedActivity);
    expect(claudeAudit.length).toBe(1);
    expect(claudeAudit[0]?.summary).toBe("Claude 写入星巴克 ¥38");

    const feishuAudit = filterKeyAttributedAudit("key_cli_2", interleavedActivity);
    expect(feishuAudit.length).toBe(1);
    expect(feishuAudit[0]?.summary).toBe("飞书同步地铁 ¥6");

    const oldKeyAudit = filterKeyAttributedAudit("key_old_3", interleavedActivity);
    expect(oldKeyAudit).toEqual([]);

    // Also verifies buildUnifiedDeckItems preserves strict per-key isolation and auditEvents fallback
    const items = buildUnifiedDeckItems({
      keys: makeSampleKeys(),
      recentActivity: interleavedActivity,
      auditEvents: makeSampleAuditEvents(),
    });
    const k1 = items.find((i) => i.id === "key:key_mcp_1");
    const k2 = items.find((i) => i.id === "key:key_cli_2");
    const k3 = items.find((i) => i.id === "key:key_old_3");
    expect((k1?.recentAudit?.length ?? 0) > 0).toBe(true);
    expect((k2?.recentAudit?.length ?? 0) > 0).toBe(true);
    expect(
      k1?.recentAudit?.every((r) => !(r.summary ?? "").includes("飞书") && !(r.summary ?? "").includes("无 key_id")),
    ).toBe(true);
    expect(
      k2?.recentAudit?.every((r) => !(r.summary ?? "").includes("Claude") && !(r.summary ?? "").includes("无 key_id")),
    ).toBe(true);
    expect(k3?.recentAudit).toEqual([]);

    // ART1-04: conflicting dual IDs (key_id=A, actor_id=key:B) must be excluded from BOTH cards;
    // cross-source duplicates must be deduplicated; out-of-order timestamps must be sorted descending (newest 3).
    const conflictAndDupActivity = [
      {
        action: "ledger.record",
        entity_type: "entry",
        entity_id: "ent_conflict",
        created_at: "2026-12-07T16:00:00+08:00",
        summary: "双标识冲突记录（不可归属任一卡）",
        key_id: "key_mcp_1",
        actor_id: "key:key_cli_2",
      },
      {
        action: "ledger.draft",
        entity_type: "entry",
        entity_id: "led_001",
        created_at: "2026-12-07T14:10:00+08:00",
        summary: "同事件 recentActivity 版本",
        key_id: "key_mcp_1",
      },
      {
        action: "ledger.query",
        entity_type: "ledger",
        entity_id: "ent_oldest",
        created_at: "2026-12-01T08:00:00+08:00",
        summary: "最旧记录（应排在第 4 条被截断）",
        key_id: "key_mcp_1",
      },
      {
        action: "ledger.record",
        entity_type: "entry",
        entity_id: "ent_newest",
        created_at: "2026-12-07T18:30:00+08:00",
        summary: "最新记录（应排第 1）",
        key_id: "key_mcp_1",
      },
    ];
    const k1Strict = filterKeyAttributedAudit(
      "key_mcp_1",
      conflictAndDupActivity,
      makeSampleAuditEvents(),
    );
    const k2Strict = filterKeyAttributedAudit(
      "key_cli_2",
      conflictAndDupActivity,
      [],
    );
    // Conflict event excluded from both A and B
    expect(k1Strict.some((r) => r.summary.includes("双标识冲突"))).toBe(false);
    expect(k2Strict).toEqual([]);
    // Deduplicated across recentActivity + auditEvents (led_001 appears once) & sorted newest first (top 3)
    expect(k1Strict.length).toBe(3);
    expect(k1Strict[0]?.summary).toBe("最新记录（应排第 1）");
    expect(k1Strict[1]?.summary).toBe("同事件 recentActivity 版本");
    expect(k1Strict[2]?.occurredAt).toBe("2026-12-06T12:00:00+08:00");
    expect(k1Strict.some((r) => r.summary.includes("最旧记录"))).toBe(false);
  });
});

describe("FontSettingsCard & Right Floating Inspector Polish", () => {
  test("FontSettingsCard renders all 4 offline SIL OFL 1.1 fonts, perforated proof-print preview, and license compliance badge", () => {
    expect(FONT_PRESETS.map((p) => p.id)).toEqual([
      "source-sans",
      "lxgw-wenkai",
      "source-serif",
      "system",
    ]);
    expect(isFontPresetId("lxgw-wenkai")).toBe(true);
    expect(isFontPresetId("comic-sans")).toBe(false);

    const html = renderToStaticMarkup(
      <FontSettingsCard value="lxgw-wenkai" onChange={() => undefined} />,
    );
    expect(html.includes('data-testid="font-settings-card"')).toBe(true);
    expect(html.includes("思源黑体 + Inter")).toBe(true);
    expect(html.includes("霞鹜文楷 + Inter")).toBe(true);
    expect(html.includes("思源宋体 + Inter")).toBe(true);
    expect(html.includes("系统原生")).toBe(true);
    expect(html.includes("齿孔试印票")).toBe(true);
    expect(html.includes("ys-notched-ticket")).toBe(true);
    expect(html.includes("ys-ticket-tear")).toBe(true);
    expect(html.includes("2026-11-30")).toBe(true);
    expect(html.includes("0123456789")).toBe(true);
    expect(html.includes("¥12,480.50")).toBe(true);
    // "本月结余" appears only once inside the proof-print preview (no duplicate label)
    expect(html.split("本月结余").length - 1).toBe(1);
    expect(html.includes("SIL OFL 1.1")).toBe(true);
    expect(html.includes('data-active-font="lxgw-wenkai"')).toBe(true);
    expect(html.includes('data-testid="font-preset-lxgw-wenkai"')).toBe(true);
    expect(html.includes('aria-checked="true"')).toBe(true);
  });

  test("FontSettingsCard, ChartDetailSheet, EntryDetailDrawer, and Evidence TSX satisfy strict static audit rules", () => {
    const bareToken = ["outline", "none"].join("-");
    const ownedTsx = [
      "../components/yunshu/settings/FontSettingsCard.tsx",
      "../components/yunshu/ChartDetailSheet.tsx",
      "../components/yunshu/entry/EntryDetailDrawer.tsx",
      "../components/yunshu/evidence/EvidencePasteDropzone.tsx",
      "../components/yunshu/evidence/EvidenceGallery.tsx",
    ];
    for (const rel of ownedTsx) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
      const bareLines = src
        .split(/\r?\n/)
        .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
      expect(bareLines).toEqual([]);
    }
    // Verify ChartDetailSheet accepts optional hero & footer slots cleanly (type + runtime smoke)
    const closedMarkup = renderToStaticMarkup(
      <ThemeProvider>
        <PrivacyProvider>
          <ChartDetailSheet
            open={false}
            onClose={() => undefined}
            title="账目详情"
            hero={<div data-testid="custom-hero">Hero</div>}
            footer={<div data-testid="custom-footer">Footer</div>}
          >
            <div>Body</div>
          </ChartDetailSheet>
        </PrivacyProvider>
      </ThemeProvider>,
    );
    expect(typeof closedMarkup).toBe("string");
  });
});
