import type { AccountSnapshot, AssetValuation, FXRateSnapshot, SubscriptionSnapshot } from "@/mygo";
import { addDays, addMonths, daysBetween } from "@/lib/format";
import { convertMinorBigInt } from "@/lib/fx";
import type { Forecast, Subscription } from "./subscriptions";

export interface DeckTicket extends Forecast {
  key: string;
  subscription_id: string;
  merchant_name: string;
  plan_name: string | null;
  billing_period: Subscription["billing_period"];
  dayOffset: number;
  currency: string;
  account_id: string | null;
  is_forecast: true;
}

export const knownCycle = (s: Subscription) => s.billing_period !== "unknown" && s.billing_period !== "irregular";
export const forecastMinor = (f: Forecast) =>
  f.kind === "variable" || !Number.isSafeInteger(f.amount_minor) ? null : f.amount_minor;

/** A persisted schedule has an explicit next date and cadence, even when it has no ledger history yet. */
export function snapshotForecasts(snap: SubscriptionSnapshot, asOf: string, history?: Subscription): Forecast[] {
  const first = snap.next_renewal_at?.slice(0, 10);
  if (
    !asOf ||
    !first ||
    first < asOf ||
    snap.lifecycle_status === "ended" ||
    snap.lifecycle_status === "suspected_stopped"
  )
    return [];
  const months: Record<string, number> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
  const weekly = snap.billing_period === "weekly";
  const stride = months[snap.billing_period];
  if (!weekly && !stride) return [];
  const end = addDays(asOf, 30);
  const items: Forecast[] = [];
  for (let date = first, i = 0; date <= end;) {
    if (date > asOf) {
      const prior = history?.forecasts.find((f) => f.date === date);
      const kind =
        snap.price_minor == null
          ? "variable"
          : i === 0 && snap.lifecycle_status === "trial"
            ? "trial_convert"
            : history?.renewal === "manual"
              ? "manual"
              : "renewal";
      items.push({
        date,
        amount_minor: snap.price_minor,
        kind: prior?.kind === "after_cancel" ? "after_cancel" : kind,
        price_up: prior?.price_up === true && prior.amount_minor === snap.price_minor,
      });
    }
    i++;
    date = weekly ? addDays(first, 7 * i) : addMonths(first, stride! * i);
  }
  return items;
}

export function buildDeckTickets(
  subs: readonly Subscription[],
  asOf: string,
  snapshotById: ReadonlyMap<string, SubscriptionSnapshot>,
  horizon = 30,
) {
  const tickets: DeckTicket[] = [];
  let excludedUnknownCycle = 0;
  for (const sub of subs) {
    if (!knownCycle(sub)) {
      excludedUnknownCycle++;
      continue;
    }
    for (const f of sub.forecasts) {
      const dayOffset = daysBetween(asOf, f.date);
      if (!asOf || !(dayOffset >= 1 && dayOffset <= horizon)) continue;
      tickets.push({
        ...f,
        amount_minor: forecastMinor(f),
        key: sub.subscription_id + ":" + f.date,
        subscription_id: sub.subscription_id,
        merchant_name: sub.merchant_name,
        plan_name: sub.plan_name,
        billing_period: sub.billing_period,
        currency: sub.currency,
        dayOffset,
        is_forecast: true,
        account_id: snapshotById.get(sub.subscription_id)?.account_id ?? null,
      });
    }
  }
  tickets.sort((a, b) => a.dayOffset - b.dayOffset || a.key.localeCompare(b.key));
  return { tickets, excludedUnknownCycle };
}

interface CurrencySplit {
  currency: string;
  paid_minor: number;
  paid_count: number;
  forecast_minor: number;
  forecast_count: number;
  variable_count: number;
}
export interface MonthSplit {
  month: string;
  byCurrency: CurrencySplit[];
  pending_count: number;
}

export function buildMonthSplit(subs: readonly Subscription[], asOf: string): MonthSplit {
  const month = asOf.slice(0, 7);
  const groups = new Map<string, CurrencySplit>();
  let pending_count = 0;
  function group(currency: string) {
    let row = groups.get(currency);
    if (!row) {
      row = { currency, paid_minor: 0, paid_count: 0, forecast_minor: 0, forecast_count: 0, variable_count: 0 };
      groups.set(currency, row);
    }
    return row;
  }
  for (const sub of subs) {
    for (const c of sub.charges) {
      if (c.date.slice(0, 7) !== month || c.date > asOf) continue;
      if (c.status === "pending") {
        pending_count++;
        continue;
      }
      if (c.status !== "confirmed" || !Number.isSafeInteger(c.amount_minor)) continue;
      const row = group(sub.currency);
      row.paid_minor += c.amount_minor;
      row.paid_count++;
    }
    if (!knownCycle(sub)) continue;
    for (const f of sub.forecasts) {
      if (f.date <= asOf || f.date.slice(0, 7) !== month) continue;
      const row = group(sub.currency);
      const minor = forecastMinor(f);
      if (minor == null) {
        row.variable_count++;
        continue;
      }
      row.forecast_minor += minor;
      row.forecast_count++;
    }
  }
  return {
    month,
    byCurrency: [...groups.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
    pending_count,
  };
}

export type CoverageState = "covered" | "short" | "stale" | "unknown_balance" | "fx_missing";
export interface AccountCoverage {
  account_id: string;
  account_name: string;
  currency: string;
  due_minor: number;
  balance_minor: number | null;
  state: CoverageState;
  shortfall_date: string | null;
  shortfall_minor: number | null;
  stale_days: number | null;
  variable_count: number;
  fx_dates: string[];
}
export interface CoverageResult {
  rows: AccountCoverage[];
  unlinkedCount: number;
  unlinkedByCurrency: Record<string, number>;
}

type Rate = Pick<FXRateSnapshot, "rate_timestamp" | "rate_num" | "rate_den">;
export function buildAccountCoverage(
  tickets: readonly DeckTicket[],
  accounts: readonly AccountSnapshot[],
  assets: readonly AssetValuation[],
  rates: ReadonlyMap<string, Rate> = new Map(),
): CoverageResult {
  const byAccount = new Map<string, DeckTicket[]>();
  const unlinked = new Set<string>();
  const unlinkedByCurrency: Record<string, number> = {};
  for (const t of tickets) {
    if (!t.account_id) {
      unlinked.add(t.subscription_id);
      if (t.amount_minor != null)
        unlinkedByCurrency[t.currency] = (unlinkedByCurrency[t.currency] ?? 0) + t.amount_minor;
      continue;
    }
    const group = byAccount.get(t.account_id) ?? [];
    group.push(t);
    byAccount.set(t.account_id, group);
  }
  const rows: AccountCoverage[] = [];
  for (const [id, group] of byAccount) {
    const linked = assets.filter(
      (a) => a.account_id === id && a.valuation_status !== "unavailable" && Number.isSafeInteger(a.market_value_minor),
    );
    const stale = linked.filter((a) => a.valuation_status === "stale");
    const ages = stale.flatMap((a) => (a.stale_days == null ? [] : [a.stale_days]));
    const balance = linked.length ? linked.reduce((n, a) => n + a.market_value_minor, 0) : null;
    const dates = new Set<string>();
    const daily = new Map<string, number>();
    let variable_count = 0;
    let missingFx = false;
    let due = 0;
    for (const t of group) {
      if (t.amount_minor == null) {
        variable_count++;
        continue;
      }
      let minor: number | null = t.amount_minor;
      if (t.currency !== "CNY") {
        const rate = rates.get(t.currency);
        minor = rate ? convertMinorBigInt(minor, t.currency, "CNY", rate.rate_num, rate.rate_den) : null;
        if (rate && minor != null) dates.add(rate.rate_timestamp.slice(0, 10));
      }
      if (minor == null) {
        missingFx = true;
        continue;
      }
      due += minor;
      daily.set(t.date, (daily.get(t.date) ?? 0) + minor);
    }
    let shortfall_date: string | null = null;
    let shortfall_minor: number | null = null;
    if (!missingFx && balance != null) {
      let left = balance;
      for (const day of [...daily.keys()].sort()) {
        left -= daily.get(day)!;
        if (left < 0) {
          shortfall_date = day;
          shortfall_minor = -left;
          break;
        }
      }
    }
    rows.push({
      account_id: id,
      account_name: accounts.find((a) => a.account_id === id)?.name ?? id,
      currency: "CNY",
      due_minor: due,
      balance_minor: balance,
      variable_count,
      fx_dates: [...dates].sort(),
      state: missingFx
        ? "fx_missing"
        : balance == null
          ? "unknown_balance"
          : stale.length
            ? "stale"
            : shortfall_date
              ? "short"
              : "covered",
      shortfall_date,
      shortfall_minor,
      stale_days: ages.length ? Math.max(...ages) : null,
    });
  }
  return { rows, unlinkedCount: unlinked.size, unlinkedByCurrency };
}
