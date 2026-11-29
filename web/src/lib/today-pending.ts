import type { EntryRow, ReviewPayload } from "@/mygo";

/**
 * 把 Today 的待处理队列与账目列表对齐（纯函数，供 Today 的 useMemo 调用）。
 *
 * 队列项来自 Go：真实应用里是带 `direction` / `status` / 分类的 `EntryRow`；浏览器预览回放的快照是
 * `PendingItem`，只有 id / 日期 / 商户 / 金额 / 币种 / 原因，以及可选的 `direction`（Go 已补，旧快照里没有）。
 * 账目列表里的同一条记录是权威行，因此：
 * - 方向以 Go 给的 `item.direction` 为准；只有它缺失时（旧快照）才借同一条记录的方向，金额才能带正负号；
 * - 账目列表里有同一条 → 用它补齐分类（给图标用）；它已不再是 pending（本会话里被确认 / 排除）→ 移出队列并扣减计数；
 * - 账目列表里没有（仍在加载，或不在当前页）→ 原样保留，绝不当作「已处理」，也不臆造方向；
 * - 本会话新建的待确认账目（预览）补到队首并计数，已在队列里的不重复。
 *
 * 没有任何可对齐的信息时返回原对象，调用方可据此保持引用稳定。
 */
export function mergePendingQueue(
  pending: ReviewPayload,
  entries: readonly EntryRow[],
  created: readonly EntryRow[],
): ReviewPayload {
  const byId = new Map(entries.map((r) => [r.entry_id, r]));
  let matched = false;
  const items: EntryRow[] = [];
  for (const item of pending.items) {
    const row = byId.get(item.entry_id);
    if (!row) {
      items.push(item);
      continue;
    }
    matched = true;
    if (row.status !== "pending") continue;
    // 类型写的是必填，但旧快照回放的 PendingItem 运行时没有 direction：为空才借。
    const direction = item.direction || row.direction;
    items.push(direction === row.direction ? row : { ...row, direction });
  }
  const removed = pending.items.length - items.length;
  const kept = new Set(items.map((r) => r.entry_id));
  const extra = created.filter((r) => r.status === "pending" && !kept.has(r.entry_id));
  if (!matched && extra.length === 0) return pending;
  const count = Math.max(0, pending.count - removed + extra.length);
  return { ...pending, cleared: count === 0, count, items: [...extra, ...items] };
}
