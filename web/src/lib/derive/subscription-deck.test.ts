import { expect, test } from "bun:test";
import type { AccountSnapshot, AssetValuation, SubscriptionSnapshot } from "@/mygo";
import type { Forecast, Subscription } from "./subscriptions";
import { buildAccountCoverage, buildDeckTickets, buildMonthSplit, snapshotForecasts } from "./subscription-deck";

const asOf = "2024-02-20";
function forecast(date: string, amount_minor: number | null = 120): Forecast {
  return { date, amount_minor, kind: amount_minor == null ? "variable" : "renewal", price_up: false };
}
function sub(id: string, overrides: Partial<Subscription> = {}): Subscription {
  return {
    subscription_id: id,
    merchant_name: id,
    plan_name: null,
    category_id: null,
    kind: "subscription",
    currency: "CNY",
    price_minor: 120,
    billing_period: "weekly",
    period_days: 7,
    started_on: null,
    started_at_earliest_record: false,
    trial_until: null,
    next_renewal_at: null,
    next_amount_minor: null,
    cancel_effective_at: null,
    lifecycle_status: "active",
    renewal: "auto",
    charges: [],
    price_changes: [],
    forecasts: [],
    annualized_minor: null,
    monthly_minor: null,
    variable: null,
    missed: 0,
    declared: false,
    note: null,
    ...overrides,
  };
}
const snapshot: SubscriptionSnapshot = {
  subscription_id: "b",
  account_id: "a1",
  merchant_name: "Shop",
  plan_name: null,
  price_minor: null,
  currency: "CNY",
  billing_period: "monthly",
  next_renewal_at: null,
  lifecycle_status: "active",
  source_id: "manual",
  revision: 1,
  updated_at: null,
};
const account: AccountSnapshot = {
  account_id: "a1",
  name: "工资卡",
  account_type: "bank",
  institution: null,
  currency: "CNY",
  last4: null,
  card_network: null,
  status: "active",
  source_id: null,
  opened_on: null,
  closed_on: null,
  revision: 1,
  updated_at: null,
};
const asset: AssetValuation = {
  asset_id: "cash",
  name: "现金",
  account_id: "a1",
  asset_class: "cash",
  liquidity: "T+0",
  market_value_minor: 200,
  cost_minor: null,
  valuation_source: "statement",
  valuation_at: null,
  stale_after_days: 7,
  stale_days: null,
  valuation_status: "fresh",
  goal_id: null,
  auto_inflow_minor: null,
};
const snapshots = new Map([["b", snapshot]]);

test("deck uses the open/closed business-day horizon, stable same-day order and explicit account links", () => {
  const subs = [
    sub("b", {
      forecasts: [forecast("2024-03-21"), forecast(asOf), forecast("2024-03-22"), forecast("2024-02-21", null)],
    }),
    sub("a", { forecasts: [forecast("2024-02-21", 0)] }),
    ...(["unknown", "irregular"] as const).map((billing_period) =>
      sub(billing_period, { billing_period, forecasts: [forecast("2024-02-21")] }),
    ),
  ];
  const result = buildDeckTickets(subs, asOf, snapshots);
  expect(result.excludedUnknownCycle).toBe(2);
  expect(result.tickets.map((t) => [t.key, t.dayOffset, t.amount_minor, t.account_id, t.is_forecast])).toEqual([
    ["a:2024-02-21", 1, 0, null, true],
    ["b:2024-02-21", 1, null, "a1", true],
    ["b:2024-03-21", 30, 120, "a1", true],
  ]);
  expect(buildDeckTickets(subs, asOf, snapshots, 0).tickets).toEqual([]);
});

test("month settlement separates paid, pending and known forecasts, including leap day, with no cross-currency addition", () => {
  const charges = ["2024-01-31", "2024-02-01", asOf, asOf, "2024-02-21"].map((date, i) => ({
    entry_id: String(i),
    date,
    amount_minor: 40,
    status: i === 3 ? ("pending" as const) : ("confirmed" as const),
    after_cancel: false,
    price_up: false,
  }));
  const subs = [
    sub("usd", {
      currency: "USD",
      charges,
      forecasts: [forecast(asOf), forecast("2024-02-29"), forecast("2024-03-01")],
    }),
    sub("cny", { forecasts: [forecast("2024-02-21", 0), forecast("2024-02-25", null)] }),
    sub("irregular", {
      billing_period: "irregular",
      charges: charges.slice(1, 2),
      forecasts: [forecast("2024-02-22")],
    }),
  ];
  expect(buildMonthSplit(subs, asOf)).toEqual({
    month: "2024-02",
    pending_count: 1,
    byCurrency: [
      { currency: "CNY", paid_minor: 40, paid_count: 1, forecast_minor: 0, forecast_count: 1, variable_count: 1 },
      { currency: "USD", paid_minor: 80, paid_count: 2, forecast_minor: 120, forecast_count: 1, variable_count: 0 },
    ],
  });
  expect(buildMonthSplit([], asOf).byCurrency).toEqual([]);
});

const charges = [forecast("2024-02-25", 300), forecast("2024-02-21", 90), forecast("2024-02-22", 150)];
const tickets = buildDeckTickets([sub("b", { forecasts: charges })], asOf, snapshots).tickets.reverse();
const coverage = (assets: AssetValuation[]) => buildAccountCoverage(tickets, [account], assets).rows[0]!;
test("coverage sums linked available valuations and identifies the first short day chronologically", () => {
  const row = coverage([
    asset,
    { ...asset, asset_id: "other", account_id: "elsewhere" },
    { ...asset, valuation_status: "unavailable" },
  ]);
  expect([
    row.account_name,
    row.state,
    row.balance_minor,
    row.due_minor,
    row.shortfall_date,
    row.shortfall_minor,
  ]).toEqual(["工资卡", "short", 200, 540, "2024-02-22", 40]);
  expect(coverage([asset, { ...asset, asset_id: "extra", market_value_minor: 340 }]).state).toBe("covered");
  expect(coverage([{ ...asset, market_value_minor: 0 }]).state).toBe("short");
  expect([coverage([]).state, coverage([]).balance_minor]).toEqual(["unknown_balance", null]);
  const stale = coverage([{ ...asset, valuation_status: "stale", stale_days: 18 }]);
  expect([stale.state, stale.stale_days, stale.shortfall_minor]).toEqual(["stale", 18, 40]);
});

test("foreign dues share a balance only with a dated FX snapshot and exclude variable amounts", () => {
  const foreign = { ...tickets[0]!, amount_minor: 10, currency: "USD" };
  const all = [tickets[1]!, foreign, { ...foreign, amount_minor: null }];
  const missing = buildAccountCoverage(all, [account], [asset]).rows[0]!;
  expect([missing.state, missing.shortfall_date]).toEqual(["fx_missing", null]);
  const row = buildAccountCoverage(
    all,
    [account],
    [asset],
    new Map([["USD", { rate_num: 725, rate_den: 100, rate_timestamp: "2024-02-19" }]]),
  ).rows[0]!;
  expect([row.state, row.due_minor, row.shortfall_minor, row.variable_count, row.fx_dates]).toEqual([
    "short",
    223,
    23,
    1,
    ["2024-02-19"],
  ]);
});

test("unlinked counts distinct subscriptions; sums known dues per currency without inferring an account", () => {
  const all = tickets.map((t) => ({ ...t, account_id: null }));
  const result = buildAccountCoverage(
    [...all, { ...all[0]!, subscription_id: "c", currency: "USD" }],
    [account],
    [asset],
  );
  expect(result).toEqual({ rows: [], unlinkedCount: 2, unlinkedByCurrency: { CNY: 540, USD: 300 } });
});

test("persisted weekly dues include every recurrence and a due-today anchor never enters the forecast", () => {
  const snap = {
    ...snapshot,
    billing_period: "weekly",
    lifecycle_status: "trial",
    next_renewal_at: asOf,
    price_minor: 30,
  };
  const weekly = snapshotForecasts(snap, asOf);
  expect(weekly.map((f) => f.date)).toEqual(["2024-02-27", "2024-03-05", "2024-03-12", "2024-03-19"]);
  expect(weekly.every((f) => f.kind === "renewal")).toBe(true);
  expect(snapshotForecasts({ ...snap, price_minor: null }, asOf)[0]?.amount_minor).toBe(null);
  expect(snapshotForecasts({ ...snap, lifecycle_status: "ended" }, asOf)).toEqual([]);
  expect(snapshotForecasts({ ...snap, billing_period: "irregular" }, asOf)).toEqual([]);
  expect(
    snapshotForecasts({ ...snap, billing_period: "monthly", next_renewal_at: "2024-01-31" }, "2024-01-30").map(
      (f) => f.date,
    ),
  ).toEqual(["2024-01-31", "2024-02-29"]);
});
