import { forecastMinor, knownCycle } from "./derive/subscription-deck";
import type { ForecastKind, Subscription } from "@/lib/derive/subscriptions";

export interface CalendarRenewalEvent {
  subscription_id: string;
  merchant_name: string;
  plan_name: string | null;
  billing_period: Subscription["billing_period"];
  amount_minor: number | null;
  key: string;
  currency: string;
  status: "confirmed" | "pending" | "forecast";
  kind: ForecastKind | "observed";
  lifecycle_status: Subscription["lifecycle_status"];
}

export interface SubscriptionCalendarCell {
  date: string;
  dayOfMonth: number;
  inMonth: boolean;
  events: CalendarRenewalEvent[];
  /** Available only when all amounts share a currency and charge status. */
  totalMinor: number | null;
  amounts: CalendarAmount[];
}

export interface SubscriptionMonthGrid {
  year: number;
  month: number; // 1..12
  label: string;
  cells: SubscriptionCalendarCell[];
  eventCount: number;
  renewalDaysCount: number;
  /** Available only when all amounts share a currency and charge status. */
  totalMinor: number | null;
  amounts: CalendarAmount[];
}

export interface CalendarAmount {
  currency: string;
  status: CalendarRenewalEvent["status"];
  minor: number;
}
function amountsFor(events: CalendarRenewalEvent[]) {
  const groups = new Map<string, CalendarAmount>();
  for (const e of events) {
    if (e.amount_minor == null || !Number.isSafeInteger(e.amount_minor)) continue;
    const key = e.currency + ":" + e.status;
    const group = groups.get(key) ?? { currency: e.currency, status: e.status, minor: 0 };
    group.minor += e.amount_minor;
    groups.set(key, group);
  }
  const amounts = [...groups.values()];
  const totalMinor = events.length === 0 ? 0 : amounts.length === 1 && events.every(e => e.amount_minor != null) ? amounts[0]!.minor : null;
  return { amounts, totalMinor };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseYmd(ymd: string | null | undefined): { y: number; m: number; d: number } | null {
  if (!ymd) return null;
  const match = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

function formatYmd(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${pad2(m)}-${pad2(d)}`;
}

function addDaysUtc(y: number, m: number, d: number, deltaDays: number): { y: number; m: number; d: number } {
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function projectedDatesInMonth(sub: Subscription, year: number, month: number): string[] {
  if (sub.lifecycle_status === "ended" || sub.lifecycle_status === "suspected_stopped") {
    return [];
  }
  const anchorStr = sub.next_renewal_at ?? sub.charges[sub.charges.length - 1]?.date ?? sub.started_on;
  const anchor = parseYmd(anchorStr);
  if (!anchor) return [];

  const maxDay = daysInMonth(year, month);
  const monthStart = formatYmd(year, month, 1);
  const monthEnd = formatYmd(year, month, maxDay);
  const minBound = sub.started_on ?? "0000-01-01";
  const maxBound = sub.cancel_effective_at ?? "9999-12-31";
  const withinLifecycle = (ymd: string) => ymd >= minBound && ymd <= maxBound;

  if (sub.billing_period === "monthly") {
    const candidate = formatYmd(year, month, Math.min(anchor.d, maxDay));
    return withinLifecycle(candidate) ? [candidate] : [];
  }

  if (sub.billing_period === "quarterly") {
    const diffMonths = (year - anchor.y) * 12 + (month - anchor.m);
    if (((diffMonths % 3) + 3) % 3 !== 0) return [];
    const candidate = formatYmd(year, month, Math.min(anchor.d, maxDay));
    return withinLifecycle(candidate) ? [candidate] : [];
  }

  if (sub.billing_period === "half_yearly") {
    const diffMonths = (year - anchor.y) * 12 + (month - anchor.m);
    if (((diffMonths % 6) + 6) % 6 !== 0) return [];
    const candidate = formatYmd(year, month, Math.min(anchor.d, maxDay));
    return withinLifecycle(candidate) ? [candidate] : [];
  }

  if (sub.billing_period === "yearly") {
    if (anchor.m !== month) return [];
    const candidate = formatYmd(year, month, Math.min(anchor.d, maxDay));
    return withinLifecycle(candidate) ? [candidate] : [];
  }

  if (sub.billing_period === "weekly") {
    const anchorMs = Date.UTC(anchor.y, anchor.m - 1, anchor.d);
    const startMs = Date.UTC(year, month - 1, 1);
    const weekMs = 7 * 86400_000;
    const stepStart = Math.floor((startMs - anchorMs) / weekMs);
    const out: string[] = [];
    for (let k = stepStart - 1; k <= stepStart + 6; k++) {
      const dt = new Date(anchorMs + k * weekMs);
      const ymd = formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
      if (ymd >= monthStart && ymd <= monthEnd && withinLifecycle(ymd)) {
        out.push(ymd);
      }
    }
    return out;
  }

  // 不定或未知周期仅当 next_renewal_at 显式落入本月时展示
  if (sub.next_renewal_at && sub.next_renewal_at >= monthStart && sub.next_renewal_at <= monthEnd) {
    return withinLifecycle(sub.next_renewal_at) ? [sub.next_renewal_at] : [];
  }
  return [];
}

/**
 * 将订阅扣费与周期续费计划投影到周一为首日的 7 列月历网格。
 * 金额严格以整数分聚合，月末天数自动钳制（例如 31 号在 2 月/小月自动落到月末日）。
 */
export function buildSubscriptionMonthGrid(
  subs: readonly Subscription[],
  year: number,
  month: number,
  asOf?: string,
): SubscriptionMonthGrid {
  const eventsByDate = new Map<string, CalendarRenewalEvent[]>();

  for (const sub of subs) {
    const seenDates = new Set<string>();
    const base = { subscription_id: sub.subscription_id, merchant_name: sub.merchant_name, plan_name: sub.plan_name,
      billing_period: sub.billing_period, currency: sub.currency, lifecycle_status: sub.lifecycle_status };
    function add(date: string, event: CalendarRenewalEvent) {
      const list = eventsByDate.get(date) ?? [];
      list.push(event);
      eventsByDate.set(date, list);
      seenDates.add(date);
    }
    const inMonth = (date: string) => date.slice(0, 7) === year + "-" + pad2(month);
    for (const c of sub.charges) {
      if (!inMonth(c.date) || (asOf && c.date > asOf)) continue;
      add(c.date, { ...base, key: c.entry_id, status: c.status, amount_minor: c.amount_minor, kind: c.after_cancel ? "after_cancel" : "observed" });
    }
    if (!knownCycle(sub)) continue;
    for (const f of sub.forecasts) {
      if (!inMonth(f.date) || (asOf && f.date <= asOf) || seenDates.has(f.date)) continue;
      add(f.date, { ...base, key: sub.subscription_id + ":" + f.date, status: "forecast", amount_minor: forecastMinor(f), kind: f.kind });
    }
    for (const date of projectedDatesInMonth(sub, year, month)) {
      if ((asOf && (date <= asOf || (sub.next_renewal_at && date < sub.next_renewal_at))) || seenDates.has(date)) continue;
      add(date, { ...base, key: sub.subscription_id + ":" + date, status: "forecast",
        amount_minor: sub.variable ? null : sub.next_amount_minor,
        kind: sub.lifecycle_status === "trial" ? "trial_convert" : sub.renewal === "manual" ? "manual" : "renewal" });
    }
  }

  const totalDays = daysInMonth(year, month);
  // 周一=0 .. 周日=6
  const firstDow = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const totalCells = firstDow + totalDays > 35 ? 42 : 35;

  const cells: SubscriptionCalendarCell[] = [];
  let eventCount = 0;
  let renewalDaysCount = 0;

  for (let i = 0; i < totalCells; i++) {
    const offset = i - firstDow;
    const d = addDaysUtc(year, month, 1, offset);
    const ymd = formatYmd(d.y, d.m, d.d);
    const inMonth = d.y === year && d.m === month;
    const events = inMonth ? (eventsByDate.get(ymd) ?? []) : [];
    if (inMonth && events.length > 0) {
      renewalDaysCount += 1;
      eventCount += events.length;
    }
    cells.push({
      date: ymd,
      dayOfMonth: d.d,
      inMonth,
      events,
      ...amountsFor(events),
    });
  }

  return {
    year,
    month,
    label: `${year}-${pad2(month)}`,
    cells,
    eventCount,
    renewalDaysCount,
    ...amountsFor(cells.flatMap(c => c.events)),
  };
}
