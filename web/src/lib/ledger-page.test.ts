import { expect, test } from "bun:test";
import type { EntryRow, LedgerPageQuery } from "@/mygo";
import { detailQueries, ledgerTableQuery, mergeLedgerRows, readLedgerMatches, sortedLedgerGroups } from "./ledger-page";
import { filterPreviewLedger, previewEntriesPage, previewEntriesSummary } from "./preview-ledger-page";

const asOf = "2026-11-30T23:00:00+08:00";
function entry(id: string, extra: Partial<EntryRow> = {}): EntryRow {
  return {
    entry_id: id, business_date: "2026-11-30", occurred_at: "2026-11-30T10:00:00.001+08:00",
    account_name: "日常", category_id: "food", category_name: "餐饮", currency: "CNY", amount_minor: 8800,
    status: "confirmed", merchant_name: "早市", direction: "expense", pending_reason: null,
    revision: 1, source_ref_count: 1, attachment_count: 1, ...extra,
  };
}
const signal = () => new AbortController().signal;
function previewReader(rows: EntryRow[], calls: LedgerPageQuery[]) {
  return async (query: LedgerPageQuery) => {
    calls.push(query);
    const cutoff = query.as_of ?? asOf;
    const matches = filterPreviewLedger(rows, query, cutoff, () => "acct");
    return previewEntriesPage(matches, query, cutoff);
  };
}

test("table filters and global amount order survive the cursor boundary and pin the cutoff", async () => {
  const rows = Array.from({ length: 205 }, (_, i) => entry(String(i).padStart(3, "0"), { amount_minor: 10000 - i }));
  rows.unshift(entry("outside", { attachment_count: 0, amount_minor: 1 }), entry("pending", { status: "pending" }));
  const scope = { from: "2026-11-30", to: "2026-11-30", has_evidence: true, account_id: "acct" };
  const query = ledgerTableQuery(scope, "  餐饮  ", "confirmed", "amount_minor", false);
  const calls: LedgerPageQuery[] = [];
  const all = await readLedgerMatches(query, signal(), previewReader(rows, calls));
  expect(calls.length).toBe(2);
  expect(calls[1]).toEqual({ ...calls[0], cursor: calls[1]?.cursor, as_of: asOf });
  expect(Boolean(calls[1]?.cursor)).toBe(true);
  expect(calls[0]?.page_size).toBe(200);
  expect(all.map(r => r.amount_minor)).toEqual(Array.from({ length: 205 }, (_, i) => 9796 + i));
  expect(all.reduce((sum, r) => sum + r.amount_minor, 0)).toBe(2029090);
});

test("same-millisecond entries remain distinct, stable and deduplicated by entry ID", async () => {
  const rows = Array.from({ length: 202 }, (_, i) => entry(String(i).padStart(3, "0")));
  const all = await readLedgerMatches({}, signal(), previewReader(rows, []));
  expect(all.map(r => r.entry_id)).toEqual(rows.map(r => r.entry_id).reverse());
  const overlap = [{ ...all[199]!, revision: 2 }, ...all.slice(200)];
  const merged = mergeLedgerRows(all.slice(0, 200), overlap);
  expect(merged.map(r => r.entry_id)).toEqual(all.map(r => r.entry_id));
  expect(merged[199]?.revision).toBe(2);
});

test("an empty keyword result terminates after one read; clearing filters recovers the whole scope", async () => {
  const rows = [entry("e1", { currency: "USD", settlement_amount_minor: 6468, settlement_currency: "CNY" })];
  const calls: LedgerPageQuery[] = [];
  const read = previewReader(rows, calls);
  expect(await readLedgerMatches(ledgerTableQuery({}, "没有这家店", "all"), signal(), read)).toEqual([]);
  expect(calls.length).toBe(1);
  for (const term of ["88.00", "64.68", "USD", ""]) {
    expect((await readLedgerMatches(ledgerTableQuery({}, term, "all"), signal(), read)).map(r => r.entry_id)).toEqual(["e1"]);
  }
});

test("group totals use settled expenses and refunds across pages, leave unknown totals null", () => {
  const rows = Array.from({ length: 52 }, (_, i) => entry(String(i), { amount_minor: 100 }));
  rows.push(entry("refund", { direction: "refund", amount_minor: 500 }),
    entry("foreign", { currency: "USD", settlement_currency: "CNY", settlement_amount_minor: 730 }),
    entry("missing", { currency: "JPY", category_id: null, category_name: "未归类" }));
  const summary = previewEntriesSummary(rows, {}, asOf, [], null);
  const groups = sortedLedgerGroups(summary.groups, "amount_minor", true);
  expect(groups.map(g => [g.category_id, g.count, g.total_minor])).toEqual([["food", 54, 5430], ["uncategorized", 1, null]]);
});

test("entry drilldown reads all related month, category and merchant records including leap-day history", () => {
  expect(detailQueries(entry("d", { business_date: "2024-02-01" }))).toEqual([
    { from: "2024-02-01", to: "2024-02-29" }, { category_id: "food" }, { merchant_name: "早市" },
  ]);
  expect(detailQueries(entry("u", { merchant_name: null, category_id: null }))).toEqual([
    { from: "2026-11-01", to: "2026-11-30" }, { category_id: "uncategorized" },
  ]);
});

test("closing a drilldown during a read prevents the next page request", async () => {
  const controller = new AbortController();
  let calls = 0;
  let cancelled = false;
  try {
    await readLedgerMatches({}, controller.signal, async () => {
      calls++;
      controller.abort();
      return { as_of: asOf, rows: [entry("e")], total: 2, next_cursor: "next" };
    });
  } catch { cancelled = controller.signal.aborted; }
  expect(calls).toBe(1);
  expect(cancelled).toBe(true);
});
