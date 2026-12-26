import type { EntryRow, ReviewPayload } from "@/mygo";

export interface PendingGroupSummary {
  direction: string;
  currency: string;
  count: number;
  amount_minor: number;
}

export type MergeableReviewPayload = ReviewPayload & {
  groups?: PendingGroupSummary[];
  warnings?: string[];
};

const MIXED_DIRECTION_WARNING = "pending_mixed_directions";
const MIXED_CURRENCY_WARNING = "pending_mixed_currencies";

function summarizeMergedItems(items: readonly EntryRow[]): {
  groups: PendingGroupSummary[];
  warnings: string[];
  sum: number;
} {
  const grouped = new Map<string, PendingGroupSummary>();
  const directions = new Set<string>();
  const currencies = new Set<string>();
  let sum = 0;

  for (const item of items) {
    sum += item.amount_minor;
    const direction = item.direction || "";
    const currency = item.currency || "";
    if (direction) directions.add(direction);
    if (currency) currencies.add(currency);
    const key = `${direction}\u0000${currency}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
      existing.amount_minor += item.amount_minor;
    } else {
      grouped.set(key, {
        direction,
        currency,
        count: 1,
        amount_minor: item.amount_minor,
      });
    }
  }

  const groups = Array.from(grouped.values()).sort((a, b) => {
    if (a.direction !== b.direction) return a.direction < b.direction ? -1 : 1;
    if (a.currency !== b.currency) return a.currency < b.currency ? -1 : 1;
    return 0;
  });

  const warnings: string[] = [];
  if (directions.size > 1) warnings.push(MIXED_DIRECTION_WARNING);
  if (currencies.size > 1) warnings.push(MIXED_CURRENCY_WARNING);
  return { groups, warnings, sum };
}

/**
 * 把 Today 的待处理队列与账目列表对齐（纯函数，供 Today 的 useMemo 调用）。
 *
 * 队列项来自 Go：真实应用里是带 `direction` / `status` / 分类的 `EntryRow`；浏览器预览回放的快照是
 * `PendingItem`，只有 id / 日期 / 商户 / 金额 / 币种 / 原因，以及可选的 `direction`（Go 已补，旧快照里没有）。
 * 账目列表里的同一条记录是权威行，因此：
 * - 方向以 Go 给的 `item.direction` 为准；只有它缺失时（旧快照）才借同一条记录的方向，金额才能带正负号；
 * - 账目列表里有同一条 → 用它补齐分类（给图标用）；它已不再是 pending（本会话里被确认 / 排除）→ 移出队列并扣减计数；
 * - 账目列表里没有（仍在加载，或不在当前页）→ 原样保留，绝不当作「已处理」，也不臆造方向；
 * - 本会话新建的待确认账目（预览）补到队首并计数，已在队列里的不重复；
 * - 队列条目跨越多种方向或多种币种时，`amount_minor` 置为 `null` 并标注 `pending_mixed_directions` / `pending_mixed_currencies`（D4）。
 *
 * 没有任何可对齐的信息时返回原对象，调用方可据此保持引用稳定。
 */
export function mergePendingQueue(
  pending: MergeableReviewPayload,
  entries: readonly EntryRow[],
  created: readonly EntryRow[],
): MergeableReviewPayload {
  const byId = new Map(entries.map((r) => [r.entry_id, r]));
  let matched = false;
  const items: EntryRow[] = [];
  let removedSum = 0;
  for (const item of pending.items) {
    const row = byId.get(item.entry_id);
    if (!row) {
      items.push(item);
      continue;
    }
    matched = true;
    if (row.status !== "pending") {
      removedSum += item.amount_minor;
      continue;
    }
    // 类型写的是必填，但旧快照回放的 PendingItem 运行时没有 direction：为空才借。
    const direction = item.direction || row.direction;
    items.push(direction === row.direction ? row : { ...row, direction });
  }
  const removed = pending.items.length - items.length;
  const kept = new Set(items.map((r) => r.entry_id));
  const extra = created.filter((r) => r.status === "pending" && !kept.has(r.entry_id));
  if (!matched && extra.length === 0) return pending;

  const mergedItems = [...extra, ...items];
  const count = Math.max(0, pending.count - removed + extra.length);
  const nonMixedWarnings = (pending.warnings ?? []).filter(
    (w) => w !== MIXED_DIRECTION_WARNING && w !== MIXED_CURRENCY_WARNING,
  );

  if (count === 0) {
    const out: MergeableReviewPayload = {
      ...pending,
      cleared: true,
      count: 0,
      amount_minor: 0,
      items: [],
    };
    delete out.groups;
    if (nonMixedWarnings.length > 0) {
      out.warnings = nonMixedWarnings;
    } else {
      delete out.warnings;
    }
    return out;
  }

  const { groups, warnings: detectedWarnings, sum } = summarizeMergedItems(mergedItems);
  const completeInMemory = count === mergedItems.length;

  let warnings: string[];
  let amountMinor: number | null;
  if (completeInMemory) {
    warnings = [...nonMixedWarnings, ...detectedWarnings];
    amountMinor = detectedWarnings.length > 0 ? null : sum;
  } else {
    const existingMixed = (pending.warnings ?? []).filter(
      (w) => w === MIXED_DIRECTION_WARNING || w === MIXED_CURRENCY_WARNING,
    );
    warnings = Array.from(new Set([...nonMixedWarnings, ...existingMixed, ...detectedWarnings]));
    const hasMixed = warnings.includes(MIXED_DIRECTION_WARNING) || warnings.includes(MIXED_CURRENCY_WARNING);
    if (hasMixed || pending.amount_minor == null) {
      amountMinor = null;
    } else {
      const extraSum = extra.reduce((s, r) => s + r.amount_minor, 0);
      amountMinor = pending.amount_minor - removedSum + extraSum;
    }
  }

  const out: MergeableReviewPayload = {
    ...pending,
    cleared: false,
    count,
    amount_minor: amountMinor,
    items: mergedItems,
  };
  // Enriching a preview row with its merchant/category does not invalidate
  // server totals covering the rest of the queue. A changed amount, direction,
  // currency or membership does, and cannot be inferred from this page alone.
  const unchanged = !removed && !extra.length && items.every((item, i) => {
    const source = pending.items[i]!;
    return item.direction === source.direction && item.currency === source.currency && item.amount_minor === source.amount_minor;
  });
  if (completeInMemory && groups.length > 0) {
    out.groups = groups;
  } else if (unchanged && pending.groups?.reduce((n, g) => n + g.count, 0) === count) {
    out.groups = pending.groups;
  } else {
    delete out.groups;
  }
  if (warnings.length > 0) {
    out.warnings = warnings;
  } else {
    delete out.warnings;
  }
  return out;
}
