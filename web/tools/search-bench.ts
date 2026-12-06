// Run from web with bun tools/search-bench.ts [rows]. All rows are generated in memory.
import { buildEntrySearchItems, searchGroupedItems } from "../src/lib/search";
import type { EntryRow } from "../src/mygo";

const rows = Number(process.argv[2] ?? 50_000);
if (!Number.isSafeInteger(rows) || rows < 100 || rows > 500_000) throw Error("rows must be 100..500000");
const start = Date.UTC(2023, 0, 1);
const entries = Array.from({ length: rows }, (_, i): EntryRow => {
  const timestamp = start + i * 60_000;
  const at = new Date(timestamp).toISOString();
  const day = new Date(timestamp + 8 * 3_600_000).toISOString().slice(0, 10);
  return {
    entry_id: String(i), occurred_at: at, business_date: day, merchant_name: "样本商户",
    category_id: null, category_name: "未归类", direction: "expense", amount_minor: i + 1, currency: "CNY",
    status: "confirmed", pending_reason: null, account_name: "测试账户", source_ref_count: 1, revision: 1,
  };
}).reverse(); // Ledger.Entries returns newest first.
const buildStart = performance.now();
const index = buildEntrySearchItems(entries);
const buildMs = performance.now() - buildStart;
const samples: number[] = [];
let first = "";
for (let i = 0; i < 110; i++) {
  const t = performance.now();
  const [group] = searchGroupedItems(index, "样本商户");
  const elapsed = performance.now() - t;
  if (group?.totalMatches !== rows || group.items.length !== 12) throw Error("wrong match count");
  first = group.items[0]!.id;
  if (i >= 10) samples.push(elapsed);
}
samples.sort((a, b) => a - b);
console.log(JSON.stringify({ rows, buildMs, samples: samples.length, p50Ms: samples[49], p95Ms: samples[94], first }));
if (first !== "entry:" + (rows - 1)) throw Error("latest entry missing at head");
