import type { EntryRow, ReviewPayload } from "@/mygo";

/**
 * 把 Today 的待处理队列与账目列表对齐（纯函数，供 Today 的 useMemo 调用）。
 *
 * Go 的 `PendingPayload.items` 是 `PendingItem`：只有 id / 日期 / 商户 / 金额 / 币种 / 原因，
 * 没有 `direction`、`status`、分类。账目列表里的同一条记录才是权威行，因此：
 * - 账目列表里有同一条 → 用它替换（补齐方向，金额才能带正负号；分类给图标用）；
 *   它已不再是 pending（本会话里被确认 / 排除）→ 移出队列并扣减计数；
 * - 账目列表里没有（仍在加载，或不在当前页）→ 原样保留，绝不当作「已处理」；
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
    if (row.status === "pending") items.push(row);
  }
  const removed = pending.items.length - items.length;
  const kept = new Set(items.map((r) => r.entry_id));
  const extra = created.filter((r) => r.status === "pending" && !kept.has(r.entry_id));
  if (!matched && extra.length === 0) return pending;
  const count = Math.max(0, pending.count - removed + extra.length);
  return { ...pending, cleared: count === 0, count, items: [...extra, ...items] };
}
