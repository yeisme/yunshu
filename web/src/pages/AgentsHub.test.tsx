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
import { AgentKeyList } from "@/components/yunshu/agent/AgentKeyList";
import { keyRequestBlocker } from "@/components/yunshu/settings/AgentAccessSection";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { DEFAULT_MCP_BINARY_PATH } from "@/components/yunshu/agent/AgentWorkflowTemplatesCard";
import AgentsHubPage, {
  AgentHubNotice,
  AgentKeysHeading,
  agentSubnavItems,
  AgentsConnectPanel,
  AgentsOverviewPanel,
  CONNECT_SNIPPETS,
  OPEN_CREATE_AGENT_KEY_EVENT,
  buildFallbackUsageStats,
  buildUnifiedDeckItems,
  credentialConfigTemplate,
  fetchAgentUsageStats,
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
    expect(src.includes("agent-issue-key-btn")).toBe(false);
    expect(src.includes(".click()")).toBe(false);
    expect(src.includes('addEventListener(EVENT_APPROVAL_UPDATED')).toBe(true);
    expect(src.includes('kind: "decided", pending_count:')).toBe(false);
    expect(src.includes('setKeyRequest({ kind: "issue" })')).toBe(true);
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

  test("key heading omits healthy counts, combines exceptions and does not double count vault totals", () => {
    const items = buildUnifiedDeckItems({ keys: makeSampleKeys() });
    const quiet = renderToStaticMarkup(<AgentKeysHeading items={[items[0]!]} />);
    expect(quiet.includes("密钥与通行证")).toBe(true);
    expect(quiet.includes("agents-key-exceptions")).toBe(false);
    const stats = { paused_keys: 1, revoked_keys: 1 };
    const html = renderToStaticMarkup(<AgentKeysHeading items={items} stats={stats} />);
    expect(html.includes("已暂停 1 · 已吊销 1")).toBe(true);
    expect(html.includes("启用中")).toBe(false);
    expect(html.includes("已过期")).toBe(false);
    expect(renderToStaticMarkup(<AgentKeysHeading items={[]} stats={stats} />).includes("已暂停 1 · 已吊销 1")).toBe(true);
  });

  test("AgentsOverviewPanel keeps one weekly summary, 14-day chart and audit without repeating key or approval totals", () => {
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
        onRefresh={() => undefined}
      />,
    );

    expect(html.includes("<h1")).toBe(false);
    expect(html.includes("agents-overview-panel")).toBe(true);
    expect(html.includes("agents-kpi-pending")).toBe(false);
    expect(html.includes("签发新 Key")).toBe(false);
    expect(/活跃连接密钥|把启用中|agents-kpi-grid|ys-icon-plate|按北京时间统计每日/.test(html)).toBe(false);
    expect(html.includes(`近 7 日写入 ${stats.entries_written_7d} 笔，调用 ${stats.total_calls_7d} 次`)).toBe(true);
    expect(html.includes("近 14 天写入与调用趋势")).toBe(true);
    expect(html.indexOf("agents-week-summary") < html.indexOf('data-axis="y-tick"')).toBe(true);
    const details = html.match(/<details[^>]*data-testid="agents-trend-details"[\s\S]*?<\/details>/)?.[0] ?? "";
    expect(details.includes("统计详情")).toBe(true);
    expect(details.includes("w-full")).toBe(true);
    expect(details.includes("max-w-[40rem]")).toBe(false);
    expect(details.includes("北京时间")).toBe(true);
    expect(details.includes("审计回放汇总")).toBe(true);
    expect(/北京时间|本地统计|审计回放汇总/.test(html.replace(details, ""))).toBe(false);
    expect(html.includes("agents-14d-chart-card")).toBe(true);
    expect(html.includes("<svg")).toBe(true);
    // A single write on the peak day must not produce fractional Y ticks.
    expect(html.includes(">0.5<")).toBe(false);
    expect(html.includes('data-axis="y-tick"')).toBe(true);
    expect(html.includes("agents-by-key-table")).toBe(true);
    expect(html.includes("Claude Desktop · 财务分析 MCP")).toBe(true);
    expect(html.includes("飞书 · DeepSeek 记账助手 (dsh)")).toBe(true);
    const activityText = html.split('data-testid="agents-by-key-table"')[1]!.split('data-testid="agents-recent-activity"')[0]!
      .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(/MCP MCP|启用中/.test(activityText)).toBe(false);
    expect(activityText.includes("已暂停")).toBe(true);
    expect(activityText.includes("已吊销")).toBe(true);
    expect(html.includes("max-w-[160px]")).toBe(false);
    expect(html.includes("min-w-[220px]")).toBe(true);
    expect(html.includes("agents-recent-activity")).toBe(true);
    expect(html.includes("agents-kpi-open-inbox-btn")).toBe(false);
  });

  test("flat trend shows both endpoint dates and keeps zero days keyboard-readable without painted bars", () => {
    const stats = buildFallbackUsageStats({ days: 14, now: FIXED_NOW });
    const renderTrend = () => {
      const html = renderToStaticMarkup(<AgentsOverviewPanel stats={stats} source="native" onRefresh={() => {}} />);
      return html.split('data-testid="agents-daily-trend"')[1]!.split("</svg>")[0]!;
    };
    const blank = renderTrend();
    expect(blank.includes('height="136"')).toBe(true);
    expect(blank.includes("近 14 天暂无写入")).toBe(true);
    expect(blank.includes(">11-24</text>")).toBe(true);
    expect(blank.includes(">12-07</text>")).toBe(true);
    expect(blank.match(/role="img"/g)?.length).toBe(14);
    expect(blank.match(/tabindex="0"/gi)?.length).toBe(1);
    expect(blank.match(/tabindex="-1"/gi)?.length).toBe(13);
    expect(blank.includes('aria-label="2026-11-24 · 写入 0 笔 · 调用 0 次"')).toBe(true);
    expect(blank.includes('fill="var(--chart-1)"')).toBe(false);
    stats.daily_series[13] = { date: "2026-12-07", entries_written: 6, calls: 10 };
    const trend = renderTrend();
    expect(trend.includes('aria-label="2026-12-07 · 写入 6 笔 · 调用 10 次"')).toBe(true);
    expect(trend.match(/rx="2" fill="var\(--chart-1\)"/g)?.length).toBe(1);
    expect(trend.match(/data-axis="y-tick"[^>]*>\d+<\/text>/g)?.length).toBe(4);
    expect(trend.includes('y1="110" y2="110"')).toBe(true);
    expect(/cursor-pointer|<pattern|<linearGradient|<polygon|暂无写入/.test(trend)).toBe(false);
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
        onGoKeys={() => undefined}
      />,
    );
    expect(html.includes("agents-connect-panel")).toBe(true);
    expect(html.includes('data-testid="agent-workflow-templates-card"')).toBe(true);
    expect(html.includes('data-testid="agents-connect-security-ref"')).toBe(true);
    expect(html.includes('data-testid="agents-connect-go-keys-btn"')).toBe(true);
    expect(html.includes('data-testid="agents-connect-open-inbox-btn"')).toBe(false);
    expect(html.includes("overflow-x-auto")).toBe(true);
    // Duplicate cards below AgentWorkflowTemplatesCard must be eliminated
    expect(html.includes("agents-connect-card-mcp")).toBe(false);
    expect(html.includes("agents-connect-card-cli")).toBe(false);
    expect(html.includes("agents-connect-card-feishu-deepseek")).toBe(false);
    expect(html.includes("agents-connect-card-sqlite")).toBe(false);
    // Single flat security reference strip, zero nested Card slots
    expect(html.includes('data-slot="card"')).toBe(false);
  });

  test("only the approvals tab carries the total, routine pending uses quiet inline status, and urgent warnings stay prominent", () => {
    expect(agentSubnavItems(25).filter((item) => item.badge).map((item) => [item.id, item.badge])).toEqual([["approvals", 25]]);
    expect(agentSubnavItems(0).some((item) => item.badge != null)).toBe(false);
    const props = { tab: "keys" as const, hasPending: true, paused: false, tripped: 0, onChange: () => {} };
    const html = renderToStaticMarkup(<AgentHubNotice {...props} />);
    expect(html.includes('data-testid="agents-hub-pending-note"')).toBe(true);
    expect(html.includes("justify-start")).toBe(true);
    expect(html.includes("写入请求须经审批才会执行")).toBe(true);
    expect(html.includes("查看审批")).toBe(true);
    expect(html.includes('data-testid="agents-hub-status-notice"')).toBe(false);
    expect(html.includes("ys-notice")).toBe(false);
    expect(html.includes(">25<")).toBe(false);
    expect(renderToStaticMarkup(<AgentHubNotice {...props} tab="approvals" />)).toBe("");
    expect(renderToStaticMarkup(<AgentHubNotice {...props} hasPending={false} />)).toBe("");

    const tripped = renderToStaticMarkup(<AgentHubNotice {...props} tripped={2} />);
    expect(tripped.includes('data-testid="agents-hub-status-notice"')).toBe(true);
    expect(tripped.includes('data-tone="warning"')).toBe(true);
    expect(tripped.includes("2 把异常密钥已自动停用")).toBe(true);
    expect(tripped.includes("查看安全")).toBe(true);

    const paused = renderToStaticMarkup(<AgentHubNotice {...props} paused />);
    expect(paused.includes('data-testid="agents-hub-status-notice"')).toBe(true);
    expect(paused.includes("全部 Agent 访问已紧急暂停")).toBe(true);
    expect(paused.includes('role="alert"')).toBe(true);
    expect(paused.includes("关闭提示")).toBe(false);
  });

  test("issuance respects initialized, writable, verified and unpaused vault state", () => {
    const vault = makeSampleVault();
    const issue = { kind: "issue" as const };
    expect(keyRequestBlocker(vault, issue, false)).toBe(null);
    for (const patch of [
      { read_only: true }, { vault_initialized: false }, { index_valid: false }, { tamper_error: "invalid" },
    ]) {
      expect(Boolean(keyRequestBlocker({ ...vault, ...patch }, issue, false))).toBe(true);
    }
    expect(Boolean(keyRequestBlocker(makeSampleVault(true), issue, false))).toBe(true);
    expect(Boolean(keyRequestBlocker(vault, issue, true))).toBe(true);
    expect(keyRequestBlocker(vault, { kind: "revoke", keyId: "key_mcp_1" }, true)).toBe(null);
  });

  test("compact key rows only show granted permissions and distinguish total usage from daily quotas", () => {
    const keys = makeSampleKeys();
    const items = buildUnifiedDeckItems({
      keys: [keys[0]!, { ...keys[1]!, scopes: [] }],
      policies: [{ subject_id: "key_cli_2", daily_quota: 5, daily_used: 2, rpm_limit: 0, allowed_zones: ["lan"], auto_trip_failures: 0 }],
      readOnly: true,
    });
    const html = renderToStaticMarkup(
      <AgentKeyList items={items} onRevoke={() => {}} onCopyConfig={() => {}} />,
    );
    expect(html.includes("查询 / 提草稿")).toBe(true);
    expect(html.includes("暂无授权")).toBe(true);
    expect(html.includes("累计 19 次 · 不限额")).toBe(true);
    expect(html.includes("今日 2 / 5")).toBe(true);
    expect(html.includes("今日 19")).toBe(false);
    expect(html.includes(keys[0]!.key_prefix)).toBe(false);
    expect(html.match(/data-testid="agent-list-quota-track"/g)?.length).toBe(1);
    expect(html.match(/<button[^>]*disabled=""[^>]*data-testid="agent-key-manage-btn"/g)?.length).toBe(2);
    const toggles = html.match(/<button[^>]*data-testid="agent-key-permissions-btn"[^>]*>/g) ?? [];
    expect(toggles.length).toBe(2);
    const ids = toggles.map((toggle) => toggle.match(/aria-controls="([^"]+)"/)?.[1]);
    expect(new Set(ids).size).toBe(2);
    for (const [i, toggle] of toggles.entries()) {
      expect(toggle.includes('aria-expanded="false"')).toBe(true);
      expect(toggle.includes(items[i]!.name)).toBe(true);
      expect(toggle.includes("focus-visible:outline-2")).toBe(true);
      expect(toggle.includes("disabled")).toBe(false);
      expect(html.includes(`id="${ids[i]}" hidden=""`)).toBe(true);
    }
    expect(html.match(/data-testid="agent-key-copy-config-btn"/g)?.length).toBe(2);
    expect(html.match(/<button[^>]*data-variant="ghost"[^>]*data-testid="agent-key-manage-btn"/g)?.length).toBe(2);
    expect(html.includes("agent-key-flip-btn")).toBe(false);
    expect(html.includes("查看权限")).toBe(false);
  });

  test("copy uses a template for the actual credential without embedding a prefix or inventing write access", () => {
    const [mcp, cli] = buildUnifiedDeckItems({ keys: makeSampleKeys() });
    const hub = "https://hub.example.test";
    const local = credentialConfigTemplate(mcp!);
    expect(local.includes("YUNSHU_MCP_TOKEN")).toBe(true);
    expect(local.includes(mcp!.keyPrefix!)).toBe(false);
    expect(credentialConfigTemplate(mcp!, hub).includes(hub + "/v1/mcp")).toBe(true);
    expect(credentialConfigTemplate(cli!).includes("YUNSHU_CLI_TOKEN")).toBe(true);
    expect(credentialConfigTemplate({ ...mcp!, kind: "guest_pass" }, hub)).toBe(hub + "/guest?guest_pass=YOUR_GUEST_PASS");
    const ingress = { ...mcp!, kind: "ingress" as const };
    expect(credentialConfigTemplate(ingress, hub).includes(hub + "/v1/ingress/capture")).toBe(true);
    expect(credentialConfigTemplate({ ...ingress, scopes: ["R"] }, hub).includes("/capture")).toBe(false);
  });

  test("compact list preserves names, suppresses explicit channel codes only and marks exceptions beside the name", () => {
    const [sample] = buildUnifiedDeckItems({ keys: makeSampleKeys() });
    const row = (name: string, kind: NonNullable<typeof sample>["kind"], status: NonNullable<typeof sample>["status"] = "active") =>
      renderToStaticMarkup(<AgentKeyList items={[{ ...sample!, name, kind, status }]} onCopyConfig={() => {}} />)
        .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const mcp = row("Claude Desktop · 财务分析 MCP", "mcp");
    expect(mcp.startsWith("Claude Desktop · 财务分析 MCP 查询 / 提草稿")).toBe(true);
    expect(mcp.includes("启用中")).toBe(false);
    expect(mcp.includes("累计 19 次 · 不限额 复制配置")).toBe(true);
    expect(row("Client 日报", "cli").includes("Client 日报 CLI · 查询 / 提草稿")).toBe(true);
    expect(row("报销（cli）", "cli").includes("报销（cli） 查询 / 提草稿")).toBe(true);
    expect(row("MCP 助理", "both").includes("MCP 助理 CLI · 查询 / 提草稿")).toBe(true);
    expect(row("CLI + MCP", "both").includes("CLI + MCP 查询 / 提草稿")).toBe(true);
    for (const [status, label] of [
      ["paused", "已暂停"], ["expired", "已过期"], ["tripped", "已停用"], ["revoked", "已吊销"],
    ] as const) {
      expect(row("归档助手", "mcp", status).startsWith(`归档助手 ${label} MCP · 查询`)).toBe(true);
    }
  });

  test("AgentsHubPage defaults to the compact list, retains the optional deck, five tabs and hash compatibility", () => {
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

    const overviewHtml = renderToStaticMarkup(
      <ThemeProvider>
        <WorkspaceProvider>
          <AgentsHubPage initialTab="overview" />
        </WorkspaceProvider>
      </ThemeProvider>,
    );
    expect(overviewHtml.includes("<h1")).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-hub-page"')).toBe(true);
    // Healthy state has no permanent banner or status chips.
    expect(overviewHtml.includes('data-testid="agents-hub-status-notice"')).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-hub-status-pill"')).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-hub-hero"')).toBe(true);
    for (const panel of ["agents-hub-hero", "agents-access-panel"]) {
      const tag = overviewHtml.match(new RegExp(`<div[^>]+data-testid="${panel}"[^>]*>`))?.[0] ?? "";
      expect(tag.includes("p-4")).toBe(true);
      expect(tag.includes("p-5")).toBe(false);
    }
    expect(overviewHtml.includes('data-testid="agent-key-list"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agent-key-deck"')).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-deck-toggle"')).toBe(true);
    expect(overviewHtml.includes("查看卡组")).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-hero-numeric-strip"')).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-tab-keys"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-workspace"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-approvals"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-routines"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-tab-connect"')).toBe(true);
    expect(overviewHtml.includes('data-testid="agents-open-inbox-btn"')).toBe(false);
    expect(overviewHtml.includes('data-testid="agents-quick-create-key-btn"')).toBe(false);

    // Expanding the key-card deck renders AgentKeyDeck with collapse control
    const expandedHtml = renderToStaticMarkup(
      <ThemeProvider>
        <WorkspaceProvider>
          <AgentsHubPage initialTab="keys" defaultDeckExpanded />
        </WorkspaceProvider>
      </ThemeProvider>,
    );
    expect(expandedHtml.includes('data-testid="agent-key-deck"')).toBe(true);
    expect(expandedHtml.includes("返回列表")).toBe(true);
    for (const html of [overviewHtml, expandedHtml]) {
      expect(/签发新 Key|创建钥匙卡|签发密钥|新建钥匙卡|agent-issue-key-btn/.test(html)).toBe(false);
    }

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
});

describe("FontSettingsCard & Right Floating Inspector Polish", () => {
  test("font choices share the appearance checks and expose only the active license in a native disclosure", () => {
    expect(FONT_PRESETS.map((p) => p.id)).toEqual([
      "source-sans",
      "lxgw-wenkai",
      "source-serif",
      "system",
    ]);
    expect(isFontPresetId("lxgw-wenkai")).toBe(true);
    expect(isFontPresetId("comic-sans")).toBe(false);

    for (const active of FONT_PRESETS) {
      const html = renderToStaticMarkup(<FontSettingsCard value={active.id} onChange={() => undefined} />);
      const details = html.match(/<details[\s\S]*?<\/details>/)?.[0] ?? "";
      expect(details.includes("字体信息")).toBe(true);
      expect(/<details[^>]* open/.test(details)).toBe(false);
      expect(details.includes(active.title)).toBe(true);
      expect(details.includes(active.id === "system" ? "OS 原生" : "SIL OFL 1.1")).toBe(true);
      expect(details.includes("SIL OFL 1.1")).toBe(active.id !== "system");
      expect(html.replace(details, "").includes(active.license)).toBe(false);
      expect(html.includes("示例 · 云枢账本")).toBe(true);
      expect(html.includes('class="tabular-nums">0123456789')).toBe(true);
      expect(/settings-type-sample|¥12,480.50|本月结余|text-2xl/.test(html)).toBe(false);
      expect(html.includes(`data-active-font="${active.id}"`)).toBe(true);
      const buttons = html.match(/<button[^>]*role="radio"[\s\S]*?<\/button>/g) ?? [];
      expect(buttons.length).toBe(4);
      for (const preset of FONT_PRESETS) {
        const button = buttons.find((tag) => tag.includes(`data-testid="font-preset-${preset.id}"`)) ?? "";
        const selected = active.id === preset.id;
        expect(button.includes(preset.title)).toBe(true);
        expect(button.includes(preset.fontFamily.replaceAll('"', "&quot;"))).toBe(true);
        expect(button.includes('aria-checked="true"')).toBe(selected);
        expect(/tabindex="0"/i.test(button)).toBe(selected);
        expect(button.includes("settings-choice-check ml-auto")).toBe(true);
        expect(button.includes("background-color:var(--ledger-selected)")).toBe(selected);
        expect(button.includes("focus-visible:outline-2")).toBe(true);
      }
    }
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
