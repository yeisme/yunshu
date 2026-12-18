import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { SecurityEvent, SecurityPolicy, SecurityStatusResponse } from "@/lib/remote-auth";
import { SecuritySentinelSection, resolveSecurityPosture } from "./SecuritySentinelSection";

const HEALTHY_STATUS: SecurityStatusResponse = {
  kill_switch: false,
  require_passkey_for_c_level: true,
  active_sessions: 2,
  online_agents: 1,
  pending_approvals: 0,
  active_guest_passes: 1,
  tripped_keys: 0,
  recent_alerts_24h: 0,
};

const SAMPLE_POLICIES: SecurityPolicy[] = [
  {
    subject_id: "global",
    daily_quota: 500,
    rpm_limit: 30,
    allowed_zones: ["loopback", "lan", "tailscale"],
    auto_trip_failures: 5,
    require_passkey_for_c_level: true,
  },
  {
    subject_id: "key_mcp_1",
    subject_kind: "agent_key",
    daily_quota: 200,
    rpm_limit: 15,
    allowed_zones: ["lan", "tailscale"],
    auto_trip_failures: 3,
    tripped: true,
  },
];

const SAMPLE_EVENTS: SecurityEvent[] = [
  {
    event_id: "sec_1",
    event_type: "network_policy_denied",
    severity: "warning",
    actor_label: "Codex 远端助手",
    network_zone: "public",
    client_ip: "203.0.113.42",
    summary: "公网来源超出允许网段边界已被拦截",
    created_at: "2026-12-17T09:30:00Z",
  },
];

describe("SecuritySentinelSection V3 Desk", () => {
  test("computes accurate posture Notice tone across healthy, warning, kill-switch, and disconnected states", () => {
    expect(resolveSecurityPosture(null).tone).toBe("neutral");
    expect(resolveSecurityPosture(HEALTHY_STATUS).tone).toBe("positive");
    expect(resolveSecurityPosture({ ...HEALTHY_STATUS, tripped_keys: 1 }).tone).toBe("warning");
    expect(resolveSecurityPosture({ ...HEALTHY_STATUS, kill_switch: true }).tone).toBe("negative");
  });

  test("renders posture Notice, policy editor, recent security alerts, and sober two-step emergency freeze", () => {
    const html = renderToStaticMarkup(
      <SecuritySentinelSection
        disableAutoLoad
        initialStatus={HEALTHY_STATUS}
        initialPolicies={SAMPLE_POLICIES}
        initialEvents={SAMPLE_EVENTS}
        subjectLabels={{ key_mcp_1: "Codex MCP" }}
      />,
    );

    expect(html.includes('data-testid="security-sentinel-section"')).toBe(true);
    expect(html.includes('data-testid="sentinel-posture-notice"')).toBe(true);
    expect(html.includes("安全哨兵运行正常")).toBe(true);
    expect(html.includes("启动紧急冻结")).toBe(true);
    expect(html.includes('data-testid="sentinel-daily-quota-input"')).toBe(true);
    expect(html.includes('data-testid="sentinel-rpm-limit-input"')).toBe(true);
    expect(html.includes("Codex MCP")).toBe(true);
    expect(html.includes("公网来源超出允许网段边界已被拦截")).toBe(true);
    expect(html.includes("203.0.113.42")).toBe(true);
  });

  test("renders step-2 Passkey-gated emergency freeze confirmation box when armed", () => {
    const html = renderToStaticMarkup(
      <SecuritySentinelSection
        disableAutoLoad
        initialStatus={HEALTHY_STATUS}
        initialFreezeArmed
      />,
    );
    expect(html.includes('data-testid="sentinel-freeze-confirm-box"')).toBe(true);
    expect(html.includes("Passkey 验证并冻结")).toBe(true);
    expect(html.includes("吊销其他活跃会话")).toBe(true);
  });

  test("source satisfies UI-SYSTEM-V3 static hygiene contracts", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./SecuritySentinelSection.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
    expect(src.includes('.join("、")')).toBe(false);
    expect(/\brounded-\[/.test(src)).toBe(false);
    expect(/\bas\s+any\b/.test(src)).toBe(false);
  });
});
