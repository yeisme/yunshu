import { describe, expect, test } from "bun:test";
import type { EntryRow, PendingItem, ReviewPayload } from "@/mygo";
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

/**
 * Go 的 PendingItem 形状（运行时真实返回值）：没有 status / 分类。
 * direction 由 Go 给出（omitempty）；不传即模拟没有该字段的旧快照。
 */
const goItem = (id: string, amount = 1_000, direction?: string): EntryRow => {
  const item: PendingItem = {
    entry_id: id,
    business_date: "2025-12-01",
    merchant_name: `商户 ${id}`,
    amount_minor: amount,
    currency: "CNY",
    pending_reason: "missing_evidence",
    ...(direction === undefined ? {} : { direction }),
  };
  return item as unknown as EntryRow;
};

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

  test("Go 已给方向：以 Go 为准，不被账目列表覆盖；分类仍取账目列表", () => {
    const pending = queue([goItem("a", 1_000, "income")], 3);
    const merged = mergePendingQueue(pending, [row("a", { direction: "expense" })], []);
    expect(merged.items[0]?.direction).toBe("income");
    expect(merged.items[0]?.category_id).toBe("cat_food");
    expect(merged.items[0]?.status).toBe("pending");
    expect(merged.count).toBe(3);
  });

  test("Go 已给方向、账目列表未加载：原样返回，方向不丢", () => {
    const pending = queue([goItem("a", 1_000, "transfer")], 1);
    const merged = mergePendingQueue(pending, [], []);
    expect(merged === pending).toBe(true);
    expect(merged.items[0]?.direction).toBe("transfer");
  });

  test("旧快照缺方向（或为空串）：逐条回退到同一条账目，新旧混排互不影响", () => {
    const pending = queue([goItem("a", 1_000, "refund"), goItem("b"), goItem("c", 1_000, "")], 3);
    const entries = [row("a", { direction: "expense" }), row("b", { direction: "income" }), row("c", { direction: "transfer" })];
    const merged = mergePendingQueue(pending, entries, []);
    expect(merged.items.map((r) => r.direction)).toEqual(["refund", "income", "transfer"]);
    expect(merged.count).toBe(3);
  });

  test("Go 已给方向但本会话已确认：照常移出并扣减计数", () => {
    const pending = queue([goItem("a", 1_000, "refund"), goItem("b", 1_000, "expense")], 2);
    const merged = mergePendingQueue(pending, [row("a", { status: "confirmed", direction: "refund" })], []);
    expect(merged.items.map((r) => r.entry_id)).toEqual(["b"]);
    expect(merged.items[0]?.direction).toBe("expense");
    expect(merged.count).toBe(1);
    expect(merged.amount_minor).toBe(1_000);
    expect(merged.warnings).toBe(undefined);
    expect(merged.groups).toEqual([{ direction: "expense", currency: "CNY", count: 1, amount_minor: 1_000 }]);
  });

  test("单方向单币种待确认：返回合计 amount_minor、单组汇总且无混合警告", () => {
    const pending = queue([goItem("a", 1_500, "expense")], 1);
    const merged = mergePendingQueue(pending, [], [row("b", { amount_minor: 2_500, direction: "expense", currency: "CNY" })]);
    expect(merged.count).toBe(2);
    expect(merged.amount_minor).toBe(4_000);
    expect(merged.warnings).toBe(undefined);
    expect(merged.groups).toEqual([{ direction: "expense", currency: "CNY", count: 2, amount_minor: 4_000 }]);
  });

  test("混合方向（如 expense + refund）返回 amount_minor=null 与 pending_mixed_directions", () => {
    const pending = queue([goItem("a", 5_000, "expense")], 1);
    const merged = mergePendingQueue(pending, [], [row("b", { amount_minor: 1_200, direction: "refund", currency: "CNY" })]);
    expect(merged.count).toBe(2);
    expect(merged.amount_minor).toBe(null);
    expect(merged.warnings).toEqual(["pending_mixed_directions"]);
    expect(merged.groups).toEqual([
      { direction: "expense", currency: "CNY", count: 1, amount_minor: 5_000 },
      { direction: "refund", currency: "CNY", count: 1, amount_minor: 1_200 },
    ]);
  });

  test("混合币种（如 CNY + USD）返回 amount_minor=null 与 pending_mixed_currencies", () => {
    const pending = queue([goItem("a", 3_000, "expense")], 1);
    const merged = mergePendingQueue(pending, [], [row("b", { amount_minor: 900, direction: "expense", currency: "USD" })]);
    expect(merged.count).toBe(2);
    expect(merged.amount_minor).toBe(null);
    expect(merged.warnings).toEqual(["pending_mixed_currencies"]);
    expect(merged.groups).toEqual([
      { direction: "expense", currency: "CNY", count: 1, amount_minor: 3_000 },
      { direction: "expense", currency: "USD", count: 1, amount_minor: 900 },
    ]);
  });

  test("同时混合方向与币种返回 amount_minor=null 且同时保留两条混合警告", () => {
    const pending = queue([goItem("a", 3_000, "expense")], 1);
    const merged = mergePendingQueue(
      pending,
      [],
      [
        row("b", { amount_minor: 900, direction: "expense", currency: "USD" }),
        row("c", { amount_minor: 400, direction: "refund", currency: "USD" }),
      ],
    );
    expect(merged.count).toBe(3);
    expect(merged.amount_minor).toBe(null);
    expect(merged.warnings).toEqual(["pending_mixed_directions", "pending_mixed_currencies"]);
    expect(merged.groups).toEqual([
      { direction: "expense", currency: "CNY", count: 1, amount_minor: 3_000 },
      { direction: "expense", currency: "USD", count: 1, amount_minor: 900 },
      { direction: "refund", currency: "USD", count: 1, amount_minor: 400 },
    ]);
  });
});

test("只补齐首页商户保留全队列统计，金额或状态有变时不能拿局部重算", () => {
  const groups = [{ direction: "expense", currency: "CNY", count: 25, amount_minor: 591393 }];
  const pending = { ...queue([goItem("a", 1000, "expense")], 25), amount_minor: 591393, groups };
  expect(mergePendingQueue(pending, [row("a")], []).groups).toEqual(groups);
  expect(mergePendingQueue(pending, [row("a", { amount_minor: 30 })], []).groups).toBe(undefined);
  expect(mergePendingQueue(pending, [row("a", { status: "confirmed" })], []).groups).toBe(undefined);
});
