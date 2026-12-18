import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentNode, AgentRoutine, AgentRoutineRun, IngressToken } from "@/lib/remote-auth";
import {
  AgentRoutinesSection,
  FINANCIAL_ROUTINE_TEMPLATES,
  buildIngressSnippet,
} from "./AgentRoutinesSection";

const SAMPLE_NODES: AgentNode[] = [
  {
    node_id: "nod_1",
    agent_key_id: "key_1",
    agent_name: "Mac mini 值守节点",
    hostname: "mac-mini.local",
    version: "3.0.0",
    capabilities: ["mcp", "routine_worker"],
    status: "online",
    network_zone: "tailscale",
    last_heartbeat_at: "2026-12-17T10:00:00Z",
  },
];

const SAMPLE_ROUTINES: AgentRoutine[] = [
  {
    routine_id: "rtn_1",
    name: "每日消费简报",
    template: "daily_spend_brief",
    trigger: "cron",
    cron_expr: "0 21 * * *",
    executor: "builtin",
    enabled: true,
    last_run_at: "2026-12-16T13:00:00Z",
    next_run_at: "2026-12-17T13:00:00Z",
    created_at: "2026-12-01T00:00:00Z",
  },
];

const SAMPLE_RUNS: AgentRoutineRun[] = [
  {
    run_id: "run_20261217_01",
    routine_id: "rtn_1",
    routine_name: "每日消费简报",
    executor: "builtin",
    status: "succeeded",
    summary: "当日支出 3 笔，预算剩余健康",
    audit_id: "aud_9001",
    started_at: "2026-12-16T13:00:00Z",
    duration_ms: 48,
  },
];

const SAMPLE_TOKENS: IngressToken[] = [
  {
    token_id: "atk_1",
    label: "iPhone 快捷指令",
    scopes: ["capture:pending"],
    force_masked: true,
    status: "active",
    created_at: "2026-12-10T00:00:00Z",
  },
];

describe("AgentRoutinesSection V3 Desk", () => {
  test("defines all 4 financial routine templates", () => {
    expect(FINANCIAL_ROUTINE_TEMPLATES.map((t) => t.id)).toEqual([
      "daily_brief",
      "weekly_subscriptions",
      "anomaly_patrol",
      "auto_classify_draft",
    ]);
  });

  test("renders online remote agent nodes, 4 templates, active routines, and run_id history", () => {
    const html = renderToStaticMarkup(
      <AgentRoutinesSection
        disableAutoLoad
        initialNodes={SAMPLE_NODES}
        initialRoutines={SAMPLE_ROUTINES}
        initialRuns={SAMPLE_RUNS}
        initialIngressTokens={SAMPLE_TOKENS}
      />,
    );

    expect(html.includes('data-testid="agent-routines-section"')).toBe(true);
    expect(html.includes("mac-mini.local")).toBe(true);
    expect(html.includes("v3.0.0")).toBe(true);
    expect(html.includes("Tailscale")).toBe(true);
    expect(html.includes("每日消费简报")).toBe(true);
    expect(html.includes("每周订阅续费预警")).toBe(true);
    expect(html.includes("异常消费巡检")).toBe(true);
    expect(html.includes("导入账单自动归类草稿")).toBe(true);
    expect(html.includes("run_20261217_01")).toBe(true);
    expect(html.includes("aud_9001")).toBe(true);
    expect(html.includes("立即运行")).toBe(true);
  });

  test("renders Multi-Source Ingress sub-view with yst_ tokens and copyable snippets", () => {
    const html = renderToStaticMarkup(
      <AgentRoutinesSection
        disableAutoLoad
        defaultSubTab="ingress"
        hubBaseUrl="https://hub.example.com:8787"
        initialIngressTokens={SAMPLE_TOKENS}
      />,
    );

    expect(html.includes("统一多源收件入口")).toBe(true);
    expect(html.includes("iPhone 快捷指令")).toBe(true);
    expect(html.includes("https://hub.example.com:8787/v1/ingress/capture")).toBe(true);

    expect(buildIngressSnippet("ios_shortcut", "https://h.local").includes("ios_shortcut")).toBe(true);
    expect(buildIngressSnippet("feishu", "https://h.local").includes('"source":"feishu"')).toBe(true);
    expect(buildIngressSnippet("webhook", "https://h.local").includes("amount_minor")).toBe(true);
  });

  test("source satisfies UI-SYSTEM-V3 static hygiene contracts", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./AgentRoutinesSection.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
    expect(src.includes('.join("、")')).toBe(false);
    expect(/\brounded-\[/.test(src)).toBe(false);
    expect(/\bas\s+any\b/.test(src)).toBe(false);
  });
});
