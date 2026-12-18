import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PendingConfirmationItem } from "@/mygo";
import { AgentInboxList, formatPendingExpiry, sanitizeUntrustedSummary } from "./AgentInboxDrawer";

const item: PendingConfirmationItem = {
  token_id: "token-1", action: "ledger.confirm", target_id: "entry-2", summary: "金额 <script>alert(1)</script>",
  digest_sha256: "ab".repeat(32), state: "pending", created_at: "2026-12-01T18:00:00Z", expires_at: "2026-12-02T18:00:00Z",
};

function list(items: PendingConfirmationItem[], readOnly = false, loading = false, error: string | null = null) {
  return renderToStaticMarkup(<AgentInboxList items={items} readOnly={readOnly} loading={loading} error={error} onReject={async () => {}} />);
}

describe("agent pending confirmations", () => {
  test("removes control, bidi and invisible formatting characters without interpreting markup", () => {
    expect(sanitizeUntrustedSummary("现\u0000\u001b\u007f\u0085金\u200b\u200d\u202e\u2066\ufeff<script>")).toBe("现金<script>");
    const html = list([item]);
    expect(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;")).toBe(true);
    expect(html.includes("<script>")).toBe(false);
    expect(html.includes('<blockquote dir="auto"')).toBe(true);
    for (const field of [item.target_id, item.action, item.state, item.digest_sha256.slice(0, 12)]) expect(html.includes(field)).toBe(true);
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
    for (const [state, readOnly, disabled] of [["pending", false, false], ["expired", false, true], ["pending", true, true], ["unknown", false, true]] as const) {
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
