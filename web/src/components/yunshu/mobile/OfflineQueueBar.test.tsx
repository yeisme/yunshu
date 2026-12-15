import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { QueueItemView, QueueSummary } from "@/lib/offline-queue";
import { OfflineQueueBarView, resolveQueueBarModel } from "./OfflineQueueBar";
import { formatItemDetails, OfflineQueueSheetView, queueStateLabel, unavailableNotice } from "./OfflineQueueSheet";

const NOW = 1_000_000;

function summary(over: Partial<QueueSummary> = {}): QueueSummary {
  return {
    available: true,
    online: true,
    total: 0,
    queued: 0,
    sending: 0,
    retryWait: 0,
    blockedAuth: 0,
    needsAttention: 0,
    ...over,
  };
}

function item(over: Partial<QueueItemView> = {}): QueueItemView {
  return {
    id: "mqe_00000000000000000000000000000001",
    method: "Ledger.CreateEntry",
    state: "queued",
    attempts: 1,
    created_at: NOW,
    captured_at: "2026-12-15T10:00:00+08:00",
    next_attempt_at: NOW,
    hint: { direction: "expense", category_id: "food" },
    ...over,
  };
}

describe("resolveQueueBarModel priority", () => {
  test("1 blocked_auth outranks everything else", () => {
    const model = resolveQueueBarModel(
      summary({ blockedAuth: 2, needsAttention: 3, queued: 1, online: false, sending: 4, retryWait: 5 }),
      NOW,
    );
    expect(model?.key).toBe("auth");
    expect(model?.text).toBe("需要重新连接 · 2 笔待回传");
    expect(model?.live).toBe("assertive");
    expect(model?.heightClass).toBe("h-11");
    expect(model?.tone).toBe("warning");
    expect(model?.action).toEqual({ kind: "reconnect", label: "重新连接" });
  });

  test("2 needsAttention outranks the offline and replaying rows", () => {
    const model = resolveQueueBarModel(summary({ needsAttention: 3, queued: 1, online: false }), NOW);
    expect(model?.key).toBe("attention");
    expect(model?.text).toBe("3 笔离线记录需要处理");
    expect(model?.action).toEqual({ kind: "view", label: "查看" });
    expect(model?.heightClass).toBe("h-11");
  });

  test("3 offline with queued records", () => {
    const model = resolveQueueBarModel(summary({ online: false, queued: 4 }), NOW);
    expect(model?.key).toBe("offline");
    expect(model?.text).toBe("离线 · 已暂存 4 笔，联网后自动回传");
    expect(model?.tone).toBe("muted");
    expect(model?.heightClass).toBe("h-9");
    expect(model?.icon).toBe("off");
    expect(model?.action).toBe(undefined);
  });

  test("4a replaying sends count, 4b retry countdown with seconds", () => {
    expect(resolveQueueBarModel(summary({ sending: 2 }), NOW)?.text).toBe("正在回传 2 笔…");
    const retry = resolveQueueBarModel(summary({ retryWait: 2, nextRetryAt: NOW + 5_000 }), NOW);
    expect(retry?.key).toBe("retry");
    expect(retry?.text).toBe("回传失败，5 秒后重试");
    expect(retry?.action).toEqual({ kind: "retry", label: "立即重试" });
    // 倒计时不会出现负数。
    expect(resolveQueueBarModel(summary({ retryWait: 1, nextRetryAt: NOW - 9_000 }), NOW)?.text).toBe(
      "回传失败，0 秒后重试",
    );
  });

  test("5 success notice and the empty case", () => {
    const success = resolveQueueBarModel(summary({ lastCommittedCount: 3 }), NOW);
    expect(success?.key).toBe("success");
    expect(success?.text).toBe("已回传 3 笔");
    expect(success?.tone).toBe("success");
    expect(resolveQueueBarModel(summary(), NOW)).toBe(null);
    expect(resolveQueueBarModel(summary({ available: false, reasonUnavailable: "insecure_context" }), NOW)).toBe(null);
  });
});

describe("OfflineQueueBarView markup", () => {
  test("renders the active model with height, live region and action button", () => {
    const model = resolveQueueBarModel(summary({ blockedAuth: 1 }), NOW);
    if (!model) throw new Error("expected a model");
    const html = renderToStaticMarkup(<OfflineQueueBarView model={model} />);
    expect(html.includes('data-testid="offline-queue-bar"')).toBe(true);
    expect(html.includes('data-state="auth"')).toBe(true);
    expect(html.includes('aria-live="assertive"')).toBe(true);
    expect(html.includes("h-11")).toBe(true);
    expect(html.includes("需要重新连接 · 1 笔待回传")).toBe(true);
    expect(html.includes('data-testid="offline-queue-bar-reconnect"')).toBe(true);
    expect(html.includes("重新连接")).toBe(true);
  });

  test("never renders outlines, spinners or raw HTML injection hooks", () => {
    const model = resolveQueueBarModel(summary({ retryWait: 1, nextRetryAt: NOW + 1_000 }), NOW);
    if (!model) throw new Error("expected a model");
    const html = renderToStaticMarkup(<OfflineQueueBarView model={model} />);
    const spinnerClass = ["animate", "spin"].join("-");
    const bareOutlineClass = `${["outline", "none"].join("-")}"`;
    expect(html.includes(spinnerClass)).toBe(false);
    expect(html.includes(bareOutlineClass)).toBe(false);
    expect(html.includes("dangerouslySetInnerHTML")).toBe(false);
    // 焦点可见环必须存在，不能抹掉键盘可达性。
    expect(html.includes("focus-visible:ring-2")).toBe(true);
  });

  test("the bar DOM leaks neither amounts nor merchants", () => {
    const models = [
      resolveQueueBarModel(summary({ blockedAuth: 1 }), NOW),
      resolveQueueBarModel(summary({ needsAttention: 2 }), NOW),
      resolveQueueBarModel(summary({ online: false, queued: 3 }), NOW),
      resolveQueueBarModel(summary({ sending: 1 }), NOW),
      resolveQueueBarModel(summary({ retryWait: 1, nextRetryAt: NOW + 3_000 }), NOW),
      resolveQueueBarModel(summary({ lastCommittedCount: 2 }), NOW),
    ];
    for (const model of models) {
      if (!model) throw new Error("expected a model");
      const html = renderToStaticMarkup(<OfflineQueueBarView model={model} />);
      expect(html.includes("¥")).toBe(false);
      expect(html.includes("某商户")).toBe(false);
      expect(html.includes("12345")).toBe(false);
      expect(html.includes("私密备注")).toBe(false);
    }
  });
});

describe("OfflineQueueSheetView markup", () => {
  test("lists Chinese state labels and never the plaintext payload", () => {
    const html = renderToStaticMarkup(
      <OfflineQueueSheetView
        summary={summary({ total: 2, queued: 1, needsAttention: 1 })}
        items={[
          item(),
          item({ id: "mqe_failed", state: "rejected", last_error_code: "INVALID_ARGUMENT" }),
        ]}
      />,
    );
    expect(html.includes("等待回传")).toBe(true);
    expect(html.includes("已被拒绝")).toBe(true);
    expect(html.includes("支出")).toBe(true);
    expect(html.includes("INVALID_ARGUMENT")).toBe(true);
    // 内部枚举值不应直接暴露给用户。
    expect(html.includes(">queued<")).toBe(false);
    expect(html.includes("¥")).toBe(false);
    expect(html.includes("某商户")).toBe(false);
    expect(html.includes("12345")).toBe(false);
    expect(html.includes("私密备注")).toBe(false);
  });

  test("offers edit-retry, discard with a confirmation step, and copy details", () => {
    const html = renderToStaticMarkup(
      <OfflineQueueSheetView summary={summary({ total: 1, queued: 1 })} items={[item()]} pendingDiscardId={null} />,
    );
    expect(html.includes('data-testid="offline-queue-item-retry"')).toBe(true);
    expect(html.includes('data-testid="offline-queue-item-discard"')).toBe(true);
    expect(html.includes('data-testid="offline-queue-item-copy"')).toBe(true);
    expect(html.includes("编辑后重试")).toBe(true);
    expect(html.includes("确认丢弃")).toBe(false);

    const confirming = renderToStaticMarkup(
      <OfflineQueueSheetView
        summary={summary({ total: 1, queued: 1 })}
        items={[item()]}
        pendingDiscardId={item().id}
      />,
    );
    expect(confirming.includes('data-testid="offline-queue-item-confirm-discard"')).toBe(true);
    expect(confirming.includes("确认丢弃？")).toBe(true);
    expect(confirming.includes('data-testid="offline-queue-item-cancel-discard"')).toBe(true);
  });

  test("shows the unavailable notice instead of pretending the queue works", () => {
    const html = renderToStaticMarkup(
      <OfflineQueueSheetView
        summary={summary({ available: false, reasonUnavailable: "insecure_context" })}
        items={[]}
      />,
    );
    expect(html.includes("当前连接不是 HTTPS，离线暂存不可用")).toBe(true);
    expect(html.includes("没有待回传的离线记录")).toBe(false);
    expect(unavailableNotice(summary({ available: true }))).toBe(null);
    expect(unavailableNotice(summary({ available: false, reasonUnavailable: "no_indexeddb" }))).toBe(
      "当前浏览器禁用了本地存储（例如隐私模式），离线暂存不可用。",
    );
    expect(unavailableNotice(summary({ available: false, reasonUnavailable: "native_runtime" }))).toBe(
      "原生应用已本机离线优先，不需要离线暂存队列。",
    );
  });

  test("copy details carry only scheduling metadata", () => {
    const details = formatItemDetails(
      item({ state: "rejected", last_error_code: "INVALID_ARGUMENT", result_entry_id: "ent_1" }),
    );
    expect(details.includes("某商户")).toBe(false);
    expect(details.includes("¥")).toBe(false);
    expect(details.includes("amount")).toBe(false);
    expect(details.includes("error: INVALID_ARGUMENT")).toBe(true);
    expect(details.includes("category_id: food")).toBe(true);
    expect(queueStateLabel("blocked_auth")).toBe("需要重新连接");
    expect(queueStateLabel("conflict")).toBe("需要处理");
  });
});
