// 口径层（前端 mock 版）：spec/aggregation.md §1–§9 的 TypeScript 实现，逐函数对应 web/ledger.go。
// 规则：只算 confirmed；退款记负；pending / excluded 永不进合计；业务日按 Asia/Shanghai 切；
// 区间一律 [from, to) ∩ (−∞, as_of]；不知道 ≠ 0（null 就是 null，不画成 0）。
import type {
  Budget, CategoryShare, Comparison, DailyPoint, EntriesPage, EntryRow, LedgerEntry, Meta, MonthPoint, MtdExpense,
  PendingQueue, SourceCoverage, TodayScreen, WeekPoint,
} from "./contract";
import type { Dataset } from "./mock";

export const FORMULA_VERSION = "2026-11.1";

const H = 3_600_000;
const DAY = 24 * H;
const OFFSET = 8 * H; // Asia/Shanghai 没有夏令时，固定 +08:00
/** Go 版用 +1ns 表示「含端点」；这里时间精度是毫秒，+1ms 等价（账目时间都是整分钟）。 */
const EPS = 1;

/** 北京时间的年月日时分秒 → 绝对时间（ms）。Date.UTC 与 Go 的 time.Date 一样会把溢出的月 / 日进位。 */
export function cst(y: number, m: number, d: number, hh = 0, mi = 0, ss = 0): number {
  return Date.UTC(y, m - 1, d, hh, mi, ss) - OFFSET;
}
function parts(t: number) {
  const d = new Date(t + OFFSET);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mi: d.getUTCMinutes(), ss: d.getUTCSeconds(), wd: d.getUTCDay() };
}
export const ymd = (t: number) => new Date(t + OFFSET).toISOString().slice(0, 10);
export const rfc3339 = (t: number) => `${new Date(t + OFFSET).toISOString().slice(0, 19)}+08:00`;
const mmdd = (t: number) => ymd(t).slice(5);
const day0 = (t: number) => {
  const p = parts(t);
  return cst(p.y, p.m, p.d);
};
const monthStart = (t: number) => {
  const p = parts(t);
  return cst(p.y, p.m, 1);
};
const addMonths = (t: number, k: number) => {
  const p = parts(t);
  return cst(p.y, p.m + k, p.d, p.hh, p.mi, p.ss);
};
const addDays = (t: number, k: number) => t + k * DAY;

const timeCache = new WeakMap<Dataset, number[]>();
/** 每条账目的 occurred_at 解析成绝对时间，与 entries 下标对齐（对应 Go 的 dataset.times）。 */
function times(d: Dataset): number[] {
  let ts = timeCache.get(d);
  if (!ts) {
    ts = d.entries.map((e) => Date.parse(e.occurred_at));
    timeCache.set(d, ts);
  }
  return ts;
}
const asOfOf = (d: Dataset) => Date.parse(d.as_of);

export function requestId(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return `req_${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

function meta(d: Dataset, formula: string, scope: string, coverage: string, refs: string[] = [], warnings: string[] = []): Meta {
  return {
    request_id: requestId(), as_of: d.as_of, timezone: "Asia/Shanghai", data_scope: scope, coverage_state: coverage,
    formula_id: formula, formula_version: FORMULA_VERSION, source_refs: refs, warnings,
  };
}

const signed = (e: LedgerEntry) => (e.direction === "expense" ? e.amount_minor : e.direction === "refund" ? -e.amount_minor : 0);

/** 共用的已确认支出过滤（aggregation §1–§2）：[from, to) ∩ (−∞, as_of]。 */
function sum(d: Dataset, from: number, to: number, pred?: (e: LedgerEntry) => boolean) {
  const ts = times(d);
  const asOf = asOfOf(d);
  let total = 0;
  let n = 0;
  const ids: string[] = [];
  d.entries.forEach((e, i) => {
    if (e.status !== "confirmed" || e.currency !== "CNY" || (e.direction !== "expense" && e.direction !== "refund")) return;
    const t = ts[i] ?? Number.NaN;
    if (!(t >= from && t < to && t <= asOf)) return;
    if (pred && !pred(e)) return;
    total += signed(e);
    n++;
    ids.push(e.entry_id);
  });
  return { total, n, ids };
}

/** 至少有一个数据源覆盖了这一整天。 */
function covered(d: Dataset, day: number): boolean {
  const ds = ymd(day);
  return d.sources.some((s) => s.coverage_start != null && s.coverage_end != null && s.coverage_start <= ds && ds <= s.coverage_end);
}
function coveredRange(d: Dataset, from: number, to: number): boolean {
  for (let day = day0(from); day < to; day = addDays(day, 1)) if (covered(d, day)) return true;
  return false;
}

/** aggregation §2 mtd_expense：as_of 所在月，月初到 as_of。 */
export function mtd(d: Dataset): MtdExpense {
  const asOf = asOfOf(d);
  const start = monthStart(asOf);
  const end = Math.min(asOf, addMonths(start, 1));
  const base = { period_label: ymd(start).slice(0, 7), month_start: rfc3339(start), period_end: rfc3339(end), currency: "CNY" };
  if (d.sources.length === 0) {
    return { ...base, meta: meta(d, "mtd_expense", "confirmed_only", "empty", [], ["还没有账单"]), total_minor: null, entry_count: 0 };
  }
  const { total, n, ids } = sum(d, start, end + EPS);
  const today = ymd(asOf);
  const warn = d.sources.filter((s) => s.coverage_end == null || s.coverage_end < today).map((s) => `${s.name} 只覆盖到 ${s.coverage_end ?? "—"}`);
  return { ...base, meta: meta(d, "mtd_expense", "confirmed_only", warn.length ? "partial" : "complete", ids, warn), total_minor: total, entry_count: n };
}

/** aggregation §3：本月至今 vs 上月同期。上月没有任何记录 = 不可比，绝不对着「无」算百分比。 */
export function compare(d: Dataset): Comparison {
  const asOf = asOfOf(d);
  const a = parts(asOf);
  const start = monthStart(asOf);
  const cur = sum(d, start, asOf + EPS).total;
  const prevStart = addMonths(start, -1);
  const p = parts(prevStart);
  const daysInPrev = parts(addDays(start, -1)).d;
  const truncated = a.d > daysInPrev;
  const prevEnd = truncated ? start : cst(p.y, p.m, a.d, a.hh, a.mi, a.ss);
  const previous_label = `${mmdd(prevStart)} 至 ${mmdd(prevEnd - EPS)}`;
  const { total: prev, n } = sum(d, prevStart, prevEnd + EPS);
  const base = { current_minor: cur, truncated, previous_label };
  if (n === 0) return { ...base, state: "not_comparable", previous_minor: null, delta_minor: null, ratio: null, reason: "上月无记录，暂不可比" };
  if (prev === 0) return { ...base, state: "zero_base", previous_minor: prev, delta_minor: cur, ratio: null, reason: "上月为 0，百分比不可用" };
  return { ...base, state: "comparable", previous_minor: prev, delta_minor: cur - prev, ratio: (cur - prev) / prev, reason: "" };
}

/** aggregation §4：本月每一天 observed | no_record | future | unavailable，金额只给 observed。 */
export function daily(d: Dataset): DailyPoint[] {
  const asOf = asOfOf(d);
  const start = monthStart(asOf);
  const next = addMonths(start, 1);
  const today = day0(asOf);
  let running = 0;
  const out: DailyPoint[] = [];
  for (let day = start; day < next; day = addDays(day, 1)) {
    const p: DailyPoint = { business_date: ymd(day), state: "", amount_minor: null, entry_count: 0, cumulative_minor: null };
    if (day > today) p.state = "future";
    else if (!covered(d, day)) p.state = "unavailable";
    else {
      const { total, n } = sum(d, day, addDays(day, 1));
      running += total;
      p.cumulative_minor = running;
      if (n === 0) p.state = "no_record";
      else Object.assign(p, { state: "observed", amount_minor: total, entry_count: n });
    }
    out.push(p);
  }
  return out;
}

/** aggregation §5：与本月有交集的每个周一起算的自然周。 */
export function weekly(d: Dataset): WeekPoint[] {
  const asOf = asOfOf(d);
  const start = monthStart(asOf);
  const next = addMonths(start, 1);
  const out: WeekPoint[] = [];
  for (let w = addDays(start, -((parts(start).wd + 6) % 7)); w < next; w = addDays(w, 7)) {
    const end = addDays(w, 7);
    const p: WeekPoint = { week_start: ymd(w), week_end: ymd(addDays(end, -1)), state: "", amount_minor: null, entry_count: 0, month_overlap: w < start || end > next };
    if (w > asOf) p.state = "future";
    else if (!coveredRange(d, w, Math.min(end, asOf))) p.state = "unavailable";
    else {
      const { total, n } = sum(d, w, Math.min(end, asOf + EPS));
      p.entry_count = n;
      if (n === 0) p.state = "no_record";
      else Object.assign(p, { state: end > asOf ? "open" : "closed", amount_minor: total });
    }
    out.push(p);
  }
  return out;
}

/** aggregation §6：含本月在内的 6 个月。没有数据源覆盖的月份是 missing_coverage（null），不能画成 0。 */
export function monthly(d: Dataset): MonthPoint[] {
  const asOf = asOfOf(d);
  const cur = monthStart(asOf);
  const out: MonthPoint[] = [];
  for (let k = 5; k >= 0; k--) {
    const m = addMonths(cur, -k);
    const end = Math.min(addMonths(m, 1), asOf + EPS);
    const p: MonthPoint = { month: ymd(m).slice(0, 7), state: "missing_coverage", total_minor: null, is_current: k === 0 };
    if (coveredRange(d, m, end)) {
      const { total, n } = sum(d, m, end);
      Object.assign(p, n === 0 ? { state: "zero", total_minor: 0 } : { state: "observed", total_minor: total });
    }
    out.push(p);
  }
  return out;
}

/** aggregation §7：本月至今分类占比；只有上月同期可比时才给变化量。「未归类」是虚拟行，永远保留。 */
export function categories(d: Dataset): CategoryShare[] {
  const asOf = asOfOf(d);
  const start = monthStart(asOf);
  const cmp = compare(d);
  const prevStart = addMonths(start, -1);
  const prevEnd = prevStart + (asOf - start);
  const total = sum(d, start, asOf + EPS).total;
  const rows: CategoryShare[] = [];
  const add = (id: string, name: string, match: (e: LedgerEntry) => boolean) => {
    const { total: amt, n } = sum(d, start, asOf + EPS, match);
    const row: CategoryShare = { category_id: id, name, amount_minor: amt, share: total !== 0 ? amt / total : null, delta_minor: null, direction: "unknown", entry_count: n };
    if (cmp.state === "comparable" || cmp.state === "zero_base") {
      const delta = amt - sum(d, prevStart, prevEnd + EPS, match).total;
      row.delta_minor = delta;
      row.direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
    }
    if (n > 0 || id === "uncategorized") rows.push(row);
  };
  add("uncategorized", "未归类", (e) => e.category_id == null);
  for (const c of d.categories) add(c.category_id, c.name, (e) => e.category_id === c.category_id);
  return rows.sort((a, b) => b.amount_minor - a.amount_minor || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** aggregation §8：待确认单独列出，永不计入合计。 */
export function pending(d: Dataset): PendingQueue {
  const items = d.entries
    .filter((e) => e.status === "pending")
    .map((e) => ({ entry_id: e.entry_id, business_date: e.business_date, merchant_name: e.merchant_name, amount_minor: e.amount_minor, currency: e.currency, pending_reason: e.pending_reason ?? "—" }));
  return { count: items.length, amount_minor: items.reduce((s, x) => s + x.amount_minor, 0), cleared: items.length === 0, items };
}

function categoryName(d: Dataset, id: string | null): string {
  return (id != null && d.categories.find((c) => c.category_id === id)?.name) || "未归类";
}

function row(d: Dataset, e: LedgerEntry): EntryRow {
  return {
    entry_id: e.entry_id, business_date: e.business_date, occurred_at: e.occurred_at, merchant_name: e.merchant_name, category_id: e.category_id,
    category_name: categoryName(d, e.category_id), account_name: d.accounts[e.account_id]?.name ?? "", amount_minor: e.amount_minor, currency: e.currency,
    direction: e.direction, status: e.status, pending_reason: e.pending_reason, source_ref_count: e.source_refs.length, revision: e.revision,
  };
}

/** ui-contract §3 账目行，新的在前。status: all|pending|confirmed|excluded；from/to 是业务日（含）；limit ≤ 0 不限。 */
export function entries(d: Dataset, from: string, to: string, status: string, limit: number): EntriesPage {
  const ts = times(d);
  const asOf = asOfOf(d);
  const rows: EntryRow[] = [];
  for (let i = d.entries.length - 1; i >= 0; i--) {
    const e = d.entries[i];
    if (!e || (ts[i] ?? 0) > asOf || (status !== "" && status !== "all" && e.status !== status)) continue;
    if ((from !== "" && e.business_date < from) || (to !== "" && e.business_date > to)) continue;
    rows.push(row(d, e));
    if (limit > 0 && rows.length >= limit) break;
  }
  return { meta: meta(d, "ledger_rows", "all_statuses", "complete", rows.map((r) => r.entry_id)), rows };
}

/** aggregation §9：有几个数据源覆盖到了 as_of 当天。 */
export function coverage(d: Dataset): SourceCoverage {
  const today = ymd(asOfOf(d));
  const covered = d.sources.filter((s) => s.coverage_end != null && s.coverage_end >= today).length;
  const required = d.sources.length;
  return { state: required === 0 ? "empty" : covered === required ? "complete" : "partial", covered, required, sources: d.sources };
}

/** 本月支出占可支配：没有收入口径就是 unavailable（不猜）。 */
export function budget(d: Dataset, spent: number): Budget {
  if (d.income_minor == null) {
    return { state: "unavailable", disposable_minor: null, spent_minor: null, ratio: null, basis: d.income_basis, unavailable_cause: "没有工资类入账，算不出可支配额" };
  }
  const disposable = d.income_minor - d.debt_service_minor;
  return { state: "observed", disposable_minor: disposable, spent_minor: spent, ratio: spent / disposable, basis: d.income_basis, unavailable_cause: "" };
}

/** GET /ui/today（ui-contract §2）：今日页一次拿全。 */
export function today(d: Dataset): TodayScreen {
  const m = mtd(d);
  const ts = times(d);
  const asOf = asOfOf(d);
  const confirmed_count = d.entries.filter((e, i) => e.status === "confirmed" && (ts[i] ?? 0) <= asOf).length;
  return {
    meta: meta(d, "ui.today", "confirmed_only", m.meta.coverage_state, m.meta.source_refs, m.meta.warnings),
    data: {
      period_label: m.period_label, mtd: m, comparison: compare(d), pending: pending(d), confirmed_count,
      daily: daily(d), weekly: weekly(d), monthly_trend: monthly(d), categories: categories(d),
      recent_entries: entries(d, "", "", "all", 8).rows, source_coverage: coverage(d), budget: budget(d, m.total_minor ?? 0),
    },
  };
}
