import type { EntryRow, LedgerCategoryGroup, LedgerPage, LedgerPageQuery, LedgerSummary, Source } from "@/mygo";
import { resolveSettledCnyMinor } from "./derive/account-analytics";
import { dailyWindow, ledgerOverview, merchantCompare } from "./derive/ledger";
import { formatMinorDecimal } from "./fx";

const compare = (a: string | number, b: string | number) => a < b ? -1 : a > b ? 1 : 0;
const columns = ["business_date", "category_name", "merchant_name", "amount_minor", "status", "account_name"] as const;
type Column = (typeof columns)[number];
const businessDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" });
const invalid = () => new Error("YUNSHU_INVALID_ARGUMENT: 无效的分页参数或游标");
function fraction(at: string) { return Number(at.match(/\.\d{3}(\d{1,6})/)?.[1]?.padEnd(6, "0") ?? 0); }
function instant(a: string, b: string) { return Date.parse(a) - Date.parse(b) || fraction(a) - fraction(b); }
function validate(q: LedgerPageQuery, asOf: string) {
  if ((q.sort && !columns.includes(q.sort as Column)) || (q.status && !["all", "pending", "confirmed", "excluded", "voided", "draft"].includes(q.status)) ||
      (q.page_size != null && (!Number.isInteger(q.page_size) || q.page_size < 0 || q.page_size > 200)) ||
      (q.days && ![14, 30, 90].includes(q.days)) || !Number.isFinite(Date.parse(asOf))) throw invalid();
  for (const d of [q.from, q.to]) {
    if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0,10) !== d)) throw invalid();
  }
  if (q.from && q.to && q.from > q.to) throw invalid();
}
export function filterPreviewLedger(rows: EntryRow[], q: LedgerPageQuery, asOf: string, accountId: (name: string) => string) {
  validate(q, asOf);
  const ids = q.entry_ids?.length ? new Set(q.entry_ids) : null;
  const term = q.keyword?.trim().toLowerCase();
  const status = q.status === "draft" ? "pending" : q.status;
  return rows.filter(r => {
    if (instant(r.occurred_at, asOf) > 0 || (q.from && r.business_date < q.from) || (q.to && r.business_date > q.to) ||
        (status && status !== "all" && r.status !== status) || (q.category_id && (r.category_id ?? "uncategorized") !== q.category_id) ||
        (q.account_id && q.account_id !== accountId(r.account_name) && q.account_id !== r.account_name) ||
        (q.has_evidence != null && Boolean(r.attachment_count) !== q.has_evidence) || (ids && !ids.has(r.entry_id)) ||
        (q.merchant_name && r.merchant_name !== q.merchant_name)) return false;
    if (!term) return true;
    return [r.merchant_name ?? "未知商户", r.category_name, r.account_name, r.currency,
      formatMinorDecimal(r.amount_minor, r.currency), formatMinorDecimal(r.amount_minor, r.currency, false),
      ...(r.settlement_amount_minor == null ? [] : [formatMinorDecimal(r.settlement_amount_minor, "CNY"),
        formatMinorDecimal(r.settlement_amount_minor, "CNY", false)])].join(" ").toLowerCase().includes(term);
  });
}

function scope(q: LedgerPageQuery, asOf: string) {
  return JSON.stringify([asOf, q.from, q.to, q.status, q.keyword, q.account_id, q.category_id, q.merchant_name,
    q.sort || "business_date", q.desc, q.has_evidence, q.entry_ids]);
}

export function previewEntriesPage(rows: EntryRow[], q: LedgerPageQuery, asOf: string): LedgerPage {
  const column = (q.sort || "business_date") as Column;
  const direction = (q.desc ?? (column === "business_date")) ? -1 : 1;
  rows.sort((a, b) => direction * ((column === "business_date" ? instant(a.occurred_at, b.occurred_at) : compare(a[column] ?? "", b[column] ?? "")) || compare(a.entry_id, b.entry_id)));
  let offset = 0;
  const key = scope(q, asOf);
  if (q.cursor) {
    let cursor;
    try { cursor = JSON.parse(q.cursor); } catch { throw invalid(); }
    if (!Array.isArray(cursor) || cursor[0] !== key || typeof cursor[1] !== "string") throw invalid();
    offset = rows.findIndex(r => r.entry_id === cursor[1]) + 1;
    if (!offset || offset >= rows.length) throw invalid();
  }
  const page = rows.slice(offset, offset + (q.page_size || 50));
  return { rows: page, as_of: asOf, total: rows.length,
    next_cursor: offset + page.length < rows.length ? JSON.stringify([key, page[page.length - 1]!.entry_id]) : null };
}

export function previewEntriesSummary(rows: EntryRow[], q: LedgerPageQuery, asOf: string, sources: Source[], loadedFrom: string | null): LedgerSummary {
  const date = businessDay.format(new Date(asOf));
  sources = sources.map(source => ({ ...source,
    coverage_start: source.coverage_start && q.from && source.coverage_start < q.from ? q.from : source.coverage_start,
    coverage_end: source.coverage_end && q.to && source.coverage_end > q.to ? q.to : source.coverage_end,
  }));
  const overview = ledgerOverview(rows, sources, date, loadedFrom);
  const daily = !q.days || q.days === 30 ? overview.current : dailyWindow(rows, sources, date, q.days, loadedFrom);
  const merchants = merchantCompare(rows, sources, date, 30, 8, loadedFrom);
  const groups = new Map<string, LedgerCategoryGroup>();
  const status_counts: Record<string, number> = {};
  const accounts = new Set<string>();
  const queues = { pending: { key: "", currency:"", mixed:false, minor:0 }, excluded: { key:"", currency:"", mixed:false, minor:0 } };
  let totalMinor = 0, missing = 0, evidence = 0;
  for (const row of rows) {
    const id = row.category_id ?? "uncategorized";
    const g = groups.get(id) ?? { category_id: id, category_name: row.category_name, count: 0, total_minor: 0 };
    groups.set(id,g); g.count++;
    accounts.add(row.account_name);
    if (row.attachment_count) evidence++;
    status_counts[row.status] = (status_counts[row.status] ?? 0) + 1;
    const queue = row.status === "pending" ? queues.pending : row.status === "excluded" || row.status === "voided" ? queues.excluded : null;
    if (queue) {
      const key = row.currency + ":" + row.direction;
      if (queue.key && queue.key !== key) queue.mixed = true;
      queue.key = key; queue.currency = row.currency; queue.minor += row.amount_minor;
    }
    if (row.status !== "confirmed" || (row.direction !== "expense" && row.direction !== "refund")) continue;
    const value = resolveSettledCnyMinor(row);
    if (value == null) { missing++; g.total_minor = null; continue; }
    const net = row.direction === "refund" ? -value : value;
    totalMinor += net; if (g.total_minor != null) g.total_minor += net;
  }
  const homogeneous = (v: typeof queues.pending) => Boolean(v.key) && !v.mixed;
  return { as_of: asOf, total: rows.length, total_minor: missing ? null : totalMinor, missing_fx: missing, status_counts, evidence_count: evidence,
    pending_amount_minor: homogeneous(queues.pending) ? queues.pending.minor : null, pending_currency: homogeneous(queues.pending) ? queues.pending.currency : null,
    excluded_amount_minor: homogeneous(queues.excluded) ? queues.excluded.minor : null, excluded_currency: homogeneous(queues.excluded) ? queues.excluded.currency : null,
    account_names: [...accounts].sort(), daily: daily.days, merchants: merchants.rows, merchant_rest_minor: merchants.rest, merchant_rest_count: merchants.restCount,
    merchant_missing_fx: merchants.missingFx, prev_covered: merchants.prevCovered, current_minor: overview.current.missingConfirmedFx || !overview.current.coveredDays ? null : overview.current.total,
    previous_minor: overview.previousTotal, current_covered_days: overview.current.coveredDays, current_missing_fx: overview.current.missingConfirmedFx,
    daily_missing_fx: daily.missingConfirmedFx + daily.missingPendingFx, daily_covered_days: daily.coveredDays, daily_total_minor: daily.total,
    groups: [...groups.values()].sort((a,b)=>compare(a.category_name,b.category_name) || compare(a.category_id,b.category_id)) };
}
