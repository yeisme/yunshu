import { describe, expect, test } from "bun:test";
import type { Subscription } from "@/lib/derive/subscriptions";
import { buildSubscriptionMonthGrid, daysInMonth } from "./subscription-calendar";

function makeSub(overrides: Partial<Subscription>): Subscription {
  return {
    subscription_id: "sub_1",
    merchant_name: "iCloud+",
    plan_name: "200GB",
    category_id: "cat_subscription",
    kind: "subscription",
    currency: "CNY",
    price_minor: 2100,
    billing_period: "monthly",
    period_days: 30,
    started_on: "2026-01-31",
    started_at_earliest_record: false,
    trial_until: null,
    next_renewal_at: "2026-01-31",
    next_amount_minor: 2100,
    cancel_effective_at: null,
    lifecycle_status: "active",
    renewal: "auto",
    charges: [],
    price_changes: [],
    forecasts: [],
    annualized_minor: 25200,
    monthly_minor: 2100,
    variable: null,
    missed: 0,
    declared: false,
    note: null,
    ...overrides,
  };
}

describe("buildSubscriptionMonthGrid", () => {
  test("clamps billing day 31 safely onto Feb end", () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2024, 2)).toBe(29);

    const grid = buildSubscriptionMonthGrid([makeSub({})], 2026, 2);
    const feb28 = grid.cells.find((c) => c.date === "2026-02-28");
    expect(feb28?.events.length).toBe(1);
    expect(feb28?.totalMinor).toBe(2100);
    expect(grid.totalMinor).toBe(2100);
  });

  test("projects yearly and quarterly renewals only in matching months and skips ended subs", () => {
    const subs: Subscription[] = [
      makeSub({
        subscription_id: "q1",
        merchant_name: "Notion",
        billing_period: "quarterly",
        started_on: "2026-02-10",
        next_renewal_at: "2026-02-10",
        price_minor: 18000,
        next_amount_minor: 18000,
      }),
      makeSub({
        subscription_id: "ended1",
        merchant_name: "OldTool",
        lifecycle_status: "ended",
        next_renewal_at: "2026-11-12",
      }),
    ];
    const nov = buildSubscriptionMonthGrid(subs, 2026, 11);
    expect(nov.eventCount).toBe(1);
    expect(nov.cells.find((c) => c.date === "2026-11-10")?.totalMinor).toBe(18000);

    const oct = buildSubscriptionMonthGrid(subs, 2026, 10);
    expect(oct.eventCount).toBe(0);
    expect(oct.totalMinor).toBe(0);
  });
});

test("calendar keeps observed charge IDs and statuses, separates currencies, and never backfills a missing past charge", () => {
  const charges = (["confirmed", "pending"] as const).map(status => ({ entry_id: status, status, amount_minor: 100,
    date: "2026-02-03", after_cancel: false, price_up: false }));
  const sub = makeSub({ charges, next_renewal_at: "2026-02-01", forecasts: [{ date: "2026-02-13", amount_minor: null, kind: "variable", price_up: false }] });
  const grid = buildSubscriptionMonthGrid([sub, makeSub({ subscription_id: "usd", currency: "USD", charges: [charges[0]!] })], 2026, 2, "2026-02-10");
  const day = grid.cells.find(c => c.date === "2026-02-03")!;
  expect(day.totalMinor).toBe(null);
  expect(day.amounts.map(a => [a.currency, a.status, a.minor])).toEqual([["CNY", "confirmed", 100], ["CNY", "pending", 100], ["USD", "confirmed", 100]]);
  expect(grid.totalMinor).toBe(null);
  expect(grid.cells.find(c => c.date === "2026-02-01")!.events.length).toBe(0);
  const variable = grid.cells.find(c => c.date === "2026-02-13")!;
  expect([variable.events[0]?.status, variable.events[0]?.amount_minor, variable.totalMinor]).toEqual(["forecast", null, null]);
});
