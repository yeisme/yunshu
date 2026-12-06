import { expect, test } from "bun:test";
import type { EntryRow } from "@/mygo";
import { filterPreviewLedger, previewEntriesPage, previewEntriesSummary } from "./preview-ledger-page";

const asOf = "2026-11-30T15:00:00+08:00";
const sample = (id: string, at: string, amount: number): EntryRow => ({ entry_id:id, occurred_at:at, business_date:"2026-11-30", amount_minor:amount,
  account_name:"日常", currency:"CNY", direction:"expense", status:"confirmed", category_name:"课程", category_id:"cat_study", source_ref_count:1,
  pending_reason:null, revision:1, merchant_name:"学校", attachment_count:1 });

test("preview page stitches filtered IDs across offsets and sub-millisecond ties", () => {
  const rows = [sample("c", "2026-11-30T14:02:00.000000001+08:00", 10), sample("a", "2026-11-30T06:02:00.000000002Z",20), sample("b", "2026-11-30T06:02:00.000000002Z", 30)];
  const q = { as_of:asOf, keyword:"课程", has_evidence:true, page_size:2 };
  const first = previewEntriesPage(filterPreviewLedger(rows,q,asOf,()=>"acct_1"),q,asOf);
  const last = previewEntriesPage([...rows],{...q,cursor:first.next_cursor!},asOf);
  expect([...first.rows,...last.rows].map(r=>r.entry_id)).toEqual(["b","a","c"]);
  expect(last.next_cursor).toBe(null);
  const summary = previewEntriesSummary(rows,q,asOf,[],null);
  expect([summary.total,summary.total_minor,summary.groups[0]?.total_minor]).toEqual([3,60,60]);
  expect(filterPreviewLedger(rows,{category_id:"cat_miss"},asOf,()=>"").length).toBe(0);
  let rejected = false;
  try { previewEntriesPage([...rows],{...q, keyword:"else",cursor:first.next_cursor!},asOf); } catch { rejected = true; }
  expect(rejected).toBe(true);
});

test("UTC cutoff uses the Shanghai business date and currency-specific search precision", () => {
  const at = "2026-11-29T16:30:00Z";
  const row = { ...sample("led_tokyo", at, 12345), currency: "JPY", settlement_amount_minor: 123456, settlement_currency: "CNY" };
  for (const keyword of ["12,345", "12345", "1,234.56", "1234.56"]) {
    expect(filterPreviewLedger([row], { keyword }, at, () => "日常").length).toBe(1);
  }
  const summary = previewEntriesSummary([row], {}, at, [], null);
  expect(summary.daily.at(-1)?.date).toBe("2026-11-30");
  expect(summary.current_minor).toBe(123456);
});
