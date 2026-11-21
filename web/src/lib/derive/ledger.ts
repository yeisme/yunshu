// 前端推导层（临时）：账本页的两张对照图从 Ledger.Entries 的账目行按天 / 按商户聚合。
// 统计规则同 spec/aggregation.md §1（只算已确认、待确认单列不计入）；BUILD-PLAN C.1 要求后续挪到 Go。
import type { EntryRow, Source } from "@/mygo";
import { addDays } from "@/lib/format";

export type DayState = "observed" | "no_record" | "gap";

export interface LedgerDay {
  date: string;
  state: DayState;
  confirmed_minor: number;
  pending_minor: number;
  count: number;
}

/** 这一天有没有来源覆盖；没覆盖（或预览里没载入）的日子是缺口，不画成 0 */
function coveredOn(sources: Source[], date: string, loadedFrom: string | null) {
  if (loadedFrom && date < loadedFrom) return false;
  return sources.some((s) => s.coverage_start != null && s.coverage_end != null && s.coverage_start <= date && date <= s.coverage_end);
}

/** 截至 asOf 的最近 days 天：已确认金额（计入）、待确认金额（单列，不计入） */
export function dailyWindow(rows: EntryRow[], sources: Source[], asOf: string, days = 30, loadedFrom: string | null = null) {
  const start = addDays(asOf, -(days - 1));
  const out: LedgerDay[] = Array.from({ length: days }, (_, i) => {
    const date = addDays(start, i);
    return { date, state: coveredOn(sources, date, loadedFrom) ? "no_record" : "gap", confirmed_minor: 0, pending_minor: 0, count: 0 };
  });
  const at = new Map(out.map((d) => [d.date, d]));
  for (const r of rows) {
    const d = at.get(r.business_date);
    if (!d || r.direction !== "expense") continue;
    if (r.status === "confirmed") {
      d.confirmed_minor += r.amount_minor;
      d.count++;
      d.state = "observed";
    } else if (r.status === "pending") {
      d.pending_minor += r.amount_minor;
    }
  }
  const observedDays = out.filter((d) => d.state !== "gap");
  const total = out.reduce((s, d) => s + d.confirmed_minor, 0);
  /** 日均只除以有来源覆盖的天数（缺口不当 0 天） */
  const average = observedDays.length ? Math.round(total / observedDays.length) : null;
  return { days: out, total, average, coveredDays: observedDays.length, pending: out.reduce((s, d) => s + d.pending_minor, 0) };
}

export interface MerchantCompare {
  merchant: string;
  category_id: string | null;
  now_minor: number;
  /** null = 前一段没有来源覆盖，不能比 */
  prev_minor: number | null;
  count: number;
}

/** 最近 days 天按商户合计（已确认），并配上前一个 days 天；前一段没有完整覆盖就不给对照数 */
export function merchantCompare(rows: EntryRow[], sources: Source[], asOf: string, days = 30, top = 8, loadedFrom: string | null = null) {
  const nowStart = addDays(asOf, -(days - 1));
  const prevStart = addDays(nowStart, -days);
  const prevEnd = addDays(nowStart, -1);
  let prevCovered = true;
  for (let d = prevStart; d <= prevEnd; d = addDays(d, 1)) if (!coveredOn(sources, d, loadedFrom)) prevCovered = false;
  const m = new Map<string, MerchantCompare>();
  for (const r of rows) {
    if (r.status !== "confirmed" || r.direction !== "expense" || !r.merchant_name) continue;
    const cur = m.get(r.merchant_name) ?? { merchant: r.merchant_name, category_id: r.category_id, now_minor: 0, prev_minor: prevCovered ? 0 : null, count: 0 };
    if (r.business_date >= nowStart && r.business_date <= asOf) {
      cur.now_minor += r.amount_minor;
      cur.count++;
    } else if (prevCovered && r.business_date >= prevStart && r.business_date <= prevEnd) {
      cur.prev_minor = (cur.prev_minor ?? 0) + r.amount_minor;
    }
    m.set(r.merchant_name, cur);
  }
  const list = [...m.values()].filter((x) => x.now_minor > 0).sort((a, b) => b.now_minor - a.now_minor);
  return { rows: list.slice(0, top), rest: list.slice(top).reduce((s, x) => s + x.now_minor, 0), restCount: Math.max(0, list.length - top), prevCovered, prevStart, prevEnd, nowStart };
}
