import { describe, expect, test } from "bun:test";
import type { EntryRow, ReviewPayload } from "@/mygo";
import { mergePendingQueue } from "./today-pending";

const row = (id: string, over: Partial<EntryRow> = {}): EntryRow => ({
  entry_id: id,
  business_date: "2026-11-20",
  occurred_at: "2026-11-20T09:00:00+08:00",
  merchant_name: `商户 ${id}`,
  category_id: "cat_food",
  category_name: "餐饮",
  account_name: "支付宝",
  amount_minor: 1_000,
  currency: "CNY",
  direction: "expense",
  status: "pending",
  pending_reason: "missing_evidence",
  source_ref_count: 1,
  revision: 1,
  ...over,
});

/** Go 的 PendingItem 形状：没有 direction / status / 分类（运行时真实返回值）。 */
const goItem = (id: string, amount = 1_000): EntryRow =>
  ({
    entry_id: id,
    business_date: "2025-12-01",
    merchant_name: `商户 ${id}`,
    amount_minor: amount,
    currency: "CNY",
    pending_reason: "missing_evidence",
  }) as unknown as EntryRow;

const queue = (items: EntryRow[], count = items.length): ReviewPayload => ({
  count,
  amount_minor: items.reduce((s, r) => s + r.amount_minor, 0),
  cleared: count === 0,
  items,
});

describe("mergePendingQueue", () => {
  test("账目列表尚未加载：原样返回同一对象，不把队列项当作已处理", () => {
    const pending = queue([goItem("a"), goItem("b")], 25);
    const merged = mergePendingQueue(pending, [], []);
    expect(merged === pending).toBe(true);
    expect(merged.count).toBe(25);
    expect(merged.items.length).toBe(2);
  });

  test("账目列表里有同一条：用权威行补齐方向与分类，计数不变", () => {
    const pending = queue([goItem("a"), goItem("b")], 25);
    const merged = mergePendingQueue(pending, [row("a", { direction: "refund" })], []);
    expect(merged === pending).toBe(false);
    expect(merged.count).toBe(25);
    expect(merged.cleared).toBe(false);
    expect(merged.items.map((r) => r.entry_id)).toEqual(["a", "b"]);
    expect(merged.items[0]?.direction).toBe("refund");
    expect(merged.items[0]?.category_id).toBe("cat_food");
    // 没匹配到的保留原样（不臆造方向）
    expect(merged.items[1]?.direction).toBe(undefined);
  });

  test("本会话里已确认 / 排除的条目移出队列并扣减计数", () => {
    const pending = queue([goItem("a"), goItem("b"), goItem("c")], 3);
    const merged = mergePendingQueue(pending, [row("a", { status: "confirmed" }), row("b", { status: "excluded" }), row("c")], []);
    expect(merged.items.map((r) => r.entry_id)).toEqual(["c"]);
    expect(merged.count).toBe(1);
    expect(merged.cleared).toBe(false);
  });

  test("全部处理完：计数归零并标记 cleared", () => {
    const pending = queue([goItem("a")], 1);
    const merged = mergePendingQueue(pending, [row("a", { status: "confirmed" })], []);
    expect(merged.items).toEqual([]);
    expect(merged.count).toBe(0);
    expect(merged.cleared).toBe(true);
  });

  test("计数不会被扣成负数", () => {
    const pending = queue([goItem("a"), goItem("b")], 1);
    const merged = mergePendingQueue(pending, [row("a", { status: "confirmed" }), row("b", { status: "confirmed" })], []);
    expect(merged.count).toBe(0);
    expect(merged.cleared).toBe(true);
  });

  test("本会话新建的待确认账目补到队首；已在队列里的不重复，非待确认的不加入", () => {
    const pending = queue([goItem("a")], 5);
    const created = [row("new1"), row("a"), row("new2", { status: "confirmed" })];
    const merged = mergePendingQueue(pending, [], created);
    expect(merged.items.map((r) => r.entry_id)).toEqual(["new1", "a"]);
    expect(merged.count).toBe(6);
  });

  test("空队列 + 新建待确认：从 cleared 变为未清空", () => {
    const pending = queue([], 0);
    const merged = mergePendingQueue(pending, [], [row("n")]);
    expect(merged.cleared).toBe(false);
    expect(merged.count).toBe(1);
  });
});
