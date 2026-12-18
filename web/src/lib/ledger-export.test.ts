import { expect, test } from "bun:test";
import type { EntryRow, LedgerPageQuery } from "@/mygo";
import { exportFilteredLedgerCsv } from "./ledger-export";

const row = (id: string, merchant: string): EntryRow => ({
  entry_id: id, business_date: "2026-12-01", occurred_at: "2026-12-01T10:00:00+08:00",
  merchant_name: merchant, category_name: "餐饮", account_name: "现金", direction: "expense",
  status: "confirmed", pending_reason: null, amount_minor: 1234, currency: "CNY", revision: 1,
} as EntryRow);

test("exportFilteredLedgerCsv paginates and downloads escaped CSV", async () => {
  const calls: LedgerPageQuery[] = [];
  const downloads: Array<[string, string]> = [];
  const result = await exportFilteredLedgerCsv({ keyword: "咖啡" }, async (query) => {
    calls.push(query);
    return calls.length === 1 ? { rows: [row("1", "=SUM(A1)")], total: 2, next_cursor: "next", as_of: "" } : { rows: [row("2", "第二笔")], total: 2, next_cursor: null, as_of: "" };
  }, { now: () => new Date("2026-12-13T00:00:00Z"), download: (name, content) => downloads.push([name, content]) });
  expect(result).toEqual({ ok: true, count: 2, filename: "yunshu-ledger-2026-12-13.csv" });
  expect(calls.map((q) => q.page_size)).toEqual([200, 200]);
  expect(calls[1]?.cursor).toBe("next");
  expect(downloads[0]?.[1].includes("'=SUM(A1)")).toBe(true);
  expect(downloads[0]?.[1].includes("第二笔")).toBe(true);
});

test("exportFilteredLedgerCsv returns empty without downloading", async () => {
  let downloaded = false;
  const result = await exportFilteredLedgerCsv({}, async () => ({ rows: [], total: 0, next_cursor: null, as_of: "" }), { download: () => { downloaded = true; } });
  expect(result).toEqual({ ok: false, count: 0, reason: "empty" });
  expect(downloaded).toBe(false);
});

test("exportFilteredLedgerCsv propagates fetch errors", async () => {
  const error = new Error("RPC unavailable");
  let caught: unknown;
  try { await exportFilteredLedgerCsv({}, async () => { throw error; }); } catch (err) { caught = err; }
  expect(caught).toBe(error);
});
