import { useCallback, useEffect, useState } from "react";
import { Ledger, type EntryRow, type LedgerCategoryGroup, type LedgerPage, type LedgerPageQuery } from "@/mygo";
import { addDays, addMonths } from "@/lib/format";

export const LEDGER_PAGE_SIZE = 50;
export const EMPTY_LEDGER_ROWS: EntryRow[] = [];

export function mergeLedgerRows(...pages: EntryRow[][]): EntryRow[] {
  const entries = new Map<string, EntryRow>();
  for (const rows of pages) {
    for (const row of rows) entries.set(row.entry_id, row);
  }
  return [...entries.values()];
}

export function ledgerTableQuery(scope: LedgerPageQuery, keyword: string, status: string, sort = "business_date", desc = true): LedgerPageQuery {
  return {
    ...scope,
    ...(keyword.trim() && { keyword: keyword.trim() }),
    ...(status !== "all" && { status }),
    sort,
    desc,
  };
}

export function sortedLedgerGroups(groups: LedgerCategoryGroup[], sort?: string, desc?: boolean) {
  if (sort !== "category_name" && sort !== "amount_minor") return groups;
  const direction = desc ? -1 : 1;
  return [...groups].sort((a, b) => {
    if (sort === "amount_minor") {
      if (a.total_minor == null || b.total_minor == null) return Number(a.total_minor == null) - Number(b.total_minor == null);
      if (a.total_minor !== b.total_minor) return direction * (a.total_minor - b.total_minor);
    }
    if (a.category_name === b.category_name) return 0;
    return direction * (a.category_name < b.category_name ? -1 : 1);
  });
}

type ReadPage = (query: LedgerPageQuery) => Promise<LedgerPage>;

/** Only explicit detail/queue actions need every match. Keep the same scope and cutoff on every page. */
export async function readLedgerMatches(query: LedgerPageQuery, signal: AbortSignal, read: ReadPage = Ledger.queryEntriesPage) {
  let cursor: string | undefined;
  let asOf = query.as_of;
  const cursors = new Set<string>();
  const entries = new Map<string, EntryRow>();
  do {
    signal.throwIfAborted();
    const page = await read({ ...query, as_of: asOf, cursor, page_size: 200 });
    signal.throwIfAborted();
    asOf = page.as_of;
    for (const row of page.rows) entries.set(row.entry_id, row);
    cursor = page.next_cursor ?? undefined;
    if (cursor && cursors.has(cursor)) throw new Error("账本分页游标重复，请刷新重试");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return [...entries.values()];
}

export function detailQueries(row: EntryRow): LedgerPageQuery[] {
  const monthStart = row.business_date.slice(0, 7) + "-01";
  return [
    { from: monthStart, to: addDays(addMonths(monthStart, 1), -1) },
    { category_id: row.category_id || "uncategorized" },
    ...(row.merchant_name ? [{ merchant_name: row.merchant_name }] : []),
  ];
}

/** Drop stale data immediately when the workspace, filters or cutoff change. */
export function useLedgerRead<T>(key: string | null, read: (signal: AbortSignal) => Promise<T>, retainFor?: string) {
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt(n => n + 1), []);
  const [result, setResult] = useState<{ key: string; attempt: number; retainFor?: string; data?: T; error?: Error }>();
  useEffect(() => {
    if (key === null) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return read(controller.signal);
    }).then(data => {
      if (!controller.signal.aborted) setResult({ key, attempt, retainFor, data });
    }, reason => {
      if (!controller.signal.aborted) setResult({ key, attempt, error: reason instanceof Error ? reason : new Error(String(reason)) });
    });
    return () => controller.abort();
    // The key includes every input to this read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt, retainFor]);
  const current = result?.key === key && result.attempt === attempt ? result : undefined;
  const canRetain = key !== null && retainFor !== undefined && result?.retainFor === retainFor;
  const displayed = current ?? (canRetain ? result : undefined);
  return {
    data: displayed?.data, loadedKey: displayed?.key, error: current?.error,
    loading: key !== null && !current, reload,
  };
}

export function useLedgerPages(query: LedgerPageQuery, version: string, enabled: boolean) {
  const key = JSON.stringify([version, query]);
  const [request, setRequest] = useState<{ key: string; previous?: LedgerPage; cursor?: string }>({ key });
  if (request.key !== key) setRequest({ key });
  const previous = request.key === key ? request.previous : undefined;
  const cursor = request.key === key ? request.cursor : undefined;
  const page = useLedgerRead(enabled ? JSON.stringify([key, cursor]) : null, async () => {
    const next = await Ledger.queryEntriesPage({ ...query, page_size: LEDGER_PAGE_SIZE, cursor, as_of: previous?.as_of ?? query.as_of });
    if (next.next_cursor && next.next_cursor === cursor) throw new Error("账本分页游标重复，请刷新重试");
    return previous ? { ...next, rows: mergeLedgerRows(previous.rows, next.rows) } : next;
  });
  const data = page.data ?? previous;
  return {
    ...page, data,
    loadMore() {
      if (page.data?.next_cursor) setRequest({ key, previous: page.data, cursor: page.data.next_cursor });
    },
  };
}
