import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { PendingConfirmationItem } from "@/mygo";
import { ThemeProvider } from "@/lib/theme";
import type { PasskeyAssertionPayload, RemoteApprovalRequest } from "@/lib/remote-auth";
import {
  AgentInboxList,
  RemoteApprovalVoucher,
  executeRemoteApprovalDecision,
  formatPendingExpiry,
  resolveRemoteApprovalStamp,
  sanitizeUntrustedSummary,
} from "./AgentInboxDrawer";

const item: PendingConfirmationItem = {
  token_id: "token-1",
  action: "ledger.confirm",
  target_id: "entry-2",
  summary: "金额 <script>alert(1)</script>",
  digest_sha256: "ab".repeat(32),
  state: "pending",
  created_at: "2026-12-01T18:00:00Z",
  expires_at: "2026-12-02T18:00:00Z",
};

const remoteReq: RemoteApprovalRequest = {
  approval_id: "apr_demo_01",
  agent_key_id: "key_mcp_1",
  agent_name: "Codex 远端助手",
  action: "yunshu.ledger.confirm",
  target_id: "led_8801",
  summary: {
    title: "确认星巴克消费入账",
    merchant: "星巴克",
    amount_minor: 4250,
    currency: "CNY",
    note: "团队晨会咖啡 <img onerror=alert(1)>",
    diffs: [
      { field: "status", label: "状态", before: "pending", after: "confirmed" },
      { field: "amount_minor", label: "金额", before: 4000, after: 4250 },
    ],
  },
  summary_hash: "cd".repeat(32),
  state: "pending",
  client_ip: "100.88.12.5",
  network_zone: "tailscale",
  created_at: "2026-12-17T10:00:00Z",
  expires_at: "2026-12-17T10:15:00Z",
};

function list(
  items: PendingConfirmationItem[],
  readOnly = false,
  loading = false,
  error: string | null = null,
) {
  return renderToStaticMarkup(
    <AgentInboxList
      items={items}
      readOnly={readOnly}
      loading={loading}
      error={error}
      onReject={async () => {}}
    />,
  );
}

describe("agent pending confirmations", () => {
  test("removes control, bidi and invisible formatting characters without interpreting markup", () => {
    expect(
      sanitizeUntrustedSummary("现\u0000\u001b\u007f\u0085金\u200b\u200d\u202e\u2066\ufeff<script>"),
    ).toBe("现金<script>");
    const html = list([item]);
    expect(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;")).toBe(true);
    expect(html.includes("<script>")).toBe(false);
    expect(html.includes('<blockquote dir="auto"')).toBe(true);
    for (const field of [item.target_id, item.action, item.state, item.digest_sha256.slice(0, 12)]) {
      expect(html.includes(field)).toBe(true);
    }
    expect(html.includes(item.digest_sha256)).toBe(false);
  });

  test("reports empty, loading, and failed reads separately", () => {
    expect(list([]).includes("当前暂无待确认的 Agent 写操作请求")).toBe(true);
    expect(list([], false, true).includes("加载中…")).toBe(true);
    const failure = list([item], false, false, "读取失败");
    expect(failure.includes("读取失败")).toBe(true);
    expect(failure.includes("当前暂无")).toBe(false);
    expect(failure.includes("驳回并记审计")).toBe(false);
  });

  test("only a writable, pending request enables rejection and its reason field", () => {
    for (const [state, readOnly, disabled] of [
      ["pending", false, false],
      ["expired", false, true],
      ["pending", true, true],
      ["unknown", false, true],
    ] as const) {
      const html = list([{ ...item, state }], readOnly);
      expect(html.includes("驳回并记审计")).toBe(true);
      expect(/<button\b[^>]*\sdisabled=""/.test(html)).toBe(disabled);
      expect(/<input\b[^>]*\sdisabled=""/.test(html)).toBe(disabled);
    }
  });

  test("formats token expiration and handles undated drafts and malformed dates", () => {
    expect(formatPendingExpiry(item.expires_at).includes("2026")).toBe(true);
    expect(formatPendingExpiry("")).toBe("未设置到期时间");
    expect(formatPendingExpiry("invalid")).toBe("到期时间未知");
  });

  test("renders approve button when onApprove handler is provided", () => {
    const html = renderToStaticMarkup(
      <AgentInboxList
        items={[item]}
        readOnly={false}
        loading={false}
        error={null}
        onApprove={async () => undefined}
        onReject={async () => undefined}
      />,
    );
    expect(html.includes("批准并落印")).toBe(true);
    expect(html.includes(`data-testid="agent-inbox-approve-${item.target_id}"`)).toBe(true);
  });
});

describe("V3 perforated paper remote approval vouchers", () => {
  test("renders perforated paper front face with formatted amount, before/after diffs, and sanitized note", () => {
    const html = renderToStaticMarkup(
      <ul>
        <RemoteApprovalVoucher
          request={remoteReq}
          onApprove={async () => {}}
          onReject={async () => {}}
        />
      </ul>,
    );
    expect(html.includes('data-material="paper"')).toBe(true);
    expect(html.includes("ys-voucher-perf")).toBe(true);
    expect(html.includes("Codex 远端助手")).toBe(true);
    expect(html.includes("¥42.50")).toBe(true);
    expect(html.includes("¥40.00")).toBe(true);
    expect(html.includes("&lt;img onerror=alert(1)&gt;")).toBe(true);
    expect(html.includes("<img")).toBe(false);
    expect(html.includes("落印批准")).toBe(true);
    expect(html.includes(remoteReq.summary_hash.slice(0, 12))).toBe(true);
    expect(html.includes(remoteReq.summary_hash)).toBe(false);
  });

  test("renders FlipCard back face with summary_hash prefix, client IP, Tailscale zone, and request ID", () => {
    const html = renderToStaticMarkup(
      <ul>
        <RemoteApprovalVoucher
          request={remoteReq}
          initialFlipped
          onApprove={async () => {}}
          onReject={async () => {}}
        />
      </ul>,
    );
    expect(html.includes('data-flipped="true"')).toBe(true);
    expect(html.includes("100.88.12.5")).toBe(true);
    expect(html.includes("Tailscale")).toBe(true);
    expect(html.includes("apr_demo_01")).toBe(true);
    expect(html.includes("key_mcp_1")).toBe(true);
  });

  test("stamps cinnabar 已准 and 已驳 cleanly for decided approvals", () => {
    expect(resolveRemoteApprovalStamp("pending", null)).toBe(null);
    expect(resolveRemoteApprovalStamp("pending", "approve")).toBe("已准");
    expect(resolveRemoteApprovalStamp("executed", null)).toBe("已准");
    expect(resolveRemoteApprovalStamp("pending", "reject")).toBe("已驳");
    expect(resolveRemoteApprovalStamp("expired", null)).toBe("已过期");

    const approvedHtml = renderToStaticMarkup(
      <ThemeProvider>
        <ul>
          <RemoteApprovalVoucher request={remoteReq} initialOutcome="approve" />
        </ul>
      </ThemeProvider>,
    );
    expect(approvedHtml.includes("已准")).toBe(true);

    const rejectedHtml = renderToStaticMarkup(
      <ThemeProvider>
        <ul>
          <RemoteApprovalVoucher request={remoteReq} initialOutcome="reject" />
        </ul>
      </ThemeProvider>,
    );
    expect(rejectedHtml.includes("已驳")).toBe(true);
  });

  test("executes Passkey step-up before remote approve and forwards assertion payload", async () => {
    const fakeAssertion: PasskeyAssertionPayload = {
      id: "cred_step_up",
      rawId: "Y3JlZA",
      type: "public-key",
      response: {
        authenticatorData: "YXV0aA",
        clientDataJSON: "Y2xpZW50",
        signature: "c2ln",
      },
    };
    let stepUpCalled = false;
    let receivedAssertion: PasskeyAssertionPayload | undefined;

    const outcome = await executeRemoteApprovalDecision({
      request: remoteReq,
      decision: "approve",
      reason: "核对无误",
      requirePasskey: true,
      onRequestPasskeyStepUp: async () => {
        stepUpCalled = true;
        return fakeAssertion;
      },
      onApprove: async (_req, opts) => {
        receivedAssertion = opts.passkeyAssertion;
      },
    });

    expect(outcome).toBe("approve");
    expect(stepUpCalled).toBe(true);
    expect(receivedAssertion).toEqual(fakeAssertion);
  });

  test("rejects Passkey-required approval when step-up handler is unavailable", async () => {
    let errMsg = "";
    try {
      await executeRemoteApprovalDecision({
        request: remoteReq,
        decision: "approve",
        requirePasskey: true,
        onApprove: async () => {},
      });
    } catch (err) {
      errMsg = err instanceof Error ? err.message : String(err);
    }
    expect(errMsg.includes("Passkey")).toBe(true);
  });

  test("source complies with UI-SYSTEM-V3 hygiene rules", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./AgentInboxDrawer.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
    expect(/\bas\s+any\b/.test(src)).toBe(false);
    expect(/\brounded-\[/.test(src)).toBe(false);
  });
});
