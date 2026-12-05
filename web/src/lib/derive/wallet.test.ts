import { describe, expect, test } from "bun:test";
import type { AccountSnapshot, AssetValuation, CurrencyExposureItem, FXRateSnapshot, Liability } from "@/mygo";
import { deriveWallet } from "./wallet";

const account: AccountSnapshot = { account_id: "a", name: "日常", account_type: "card", institution: null, currency: "CNY",
  last4: null, card_network: null, status: "active", source_id: null, opened_on: null, closed_on: null, revision: 1, updated_at: null };
const asset: AssetValuation = { asset_id: "cash", account_id: "a", name: "日常", asset_class: "cash", liquidity: "T+0",
  market_value_minor: 0, cost_minor: null, valuation_source: "statement", valuation_at: "2026-11-30", stale_after_days: 3,
  stale_days: 1, valuation_status: "observed", goal_id: null, auto_inflow_minor: null };
const foreign: AssetValuation = { ...asset, asset_id: "usd", currency: "USD", market_value_minor: 700,
  original_value_minor: 100, fx_rate_num: 7, fx_rate_den: 1 };
const exposure: CurrencyExposureItem = { currency: "USD", asset_count: 1, liability_count: 0, original_assets_minor: 100,
  original_liabilities_minor: 0, cny_assets_minor: 700, cny_liabilities_minor: 0, cny_net_minor: 700, fx_snapshot_id: "usd-rate" };
const snapshot: FXRateSnapshot = { snapshot_id: "usd-rate", base_currency: "USD", quote_currency: "CNY", rate_num: 7, rate_den: 1,
  rate_ref: "record", rate_timestamp: "2026-11-30T18:00:00Z", stale_after_seconds: 86400, rounding_mode: "half_away_from_zero",
  confirmed_by: "owner", audit_id: "audit", created_at: "2026-12-01" };
const statement: Liability = { liability_id: "bill", account_id: "a", name: "本期", type: "credit_card", link_status: "linked",
  balance_minor: 2000, billed_minor: 1200, unbilled_minor: null, unbilled_known: false, short_term_minor: null, annual_rate: null,
  apr: null, installment: null, due_on: "2026-12-10", note: "" };

describe("account wallet", () => {
  test("joins only by account ID, excludes archived accounts and distinguishes a valued zero from no link", () => {
    const cards = deriveWallet([account, { ...account, account_id: "b" }, { ...account, account_id: "c", status: "archived" }],
      [asset, { ...asset, account_id: undefined, market_value_minor: 100 }], []);
    expect(cards.map((card) => [card.account.account_id, card.balanceMinor, card.assets.length])).toEqual([["a", 0, 1], ["b", null, 0]]);
  });

  test("uses converted minor units and dates only from the identified, matching snapshot", () => {
    const [card] = deriveWallet([account], [{ ...asset, market_value_minor: 310 }, foreign], [], [exposure], [snapshot]);
    expect(card!.balanceMinor).toBe(1010);
    expect(card!.foreignValues[0]).toEqual({ assetId: "usd", currency: "USD", converted: true, originalMinor: 100, snapshotDate: "2026-12-01" });
    for (const unrelated of [{ ...snapshot, snapshot_id: "other" }, { ...snapshot, rate_num: 99 }, { ...snapshot, quote_currency: "EUR" }]) {
      expect(deriveWallet([account], [foreign], [], [exposure], [unrelated])[0]!.foreignValues[0]!.snapshotDate).toBe(null);
    }
  });

  test("omits unavailable FX even if its converted placeholder is zero or nonzero", () => {
    const missing = { ...foreign, valuation_status: "unavailable", market_value_minor: 0 };
    for (const row of [missing, { ...foreign, fx_rate_den: undefined }, foreign]) {
      const [card] = deriveWallet([account], [row], [], [{ ...exposure, fx_missing: true }]);
      expect(card!.balanceMinor).toBe(null);
      expect(card!.missingFx).toBe(true);
      expect(card!.foreignValues[0]!.originalMinor).toBe(100);
      expect(card!.foreignValues[0]!.converted).toBe(false);
    }
    const [partial] = deriveWallet([account], [asset, missing], []);
    expect(partial!.missingFx).toBe(true);
    expect(partial!.balanceMinor).toBe(0);
  });

  test("reports stale evidence and excludes pending or invalid valuations", () => {
    const [card] = deriveWallet([account], [{ ...asset, stale_days: 90 }, { ...asset, asset_id: "old", valuation_status: "stale", stale_days: 8 },
      { ...asset, asset_id: "pending", valuation_status: "pending", market_value_minor: 3456 }], []);
    expect(card!.staleDays).toBe(8);
    expect(card!.missingValuation).toBe(true);
    expect(card!.balanceMinor).toBe(0);
    expect(deriveWallet([account], [{ ...asset, market_value_minor: 1.25 }], [])[0]!.balanceMinor).toBe(null);
    expect(deriveWallet([account], [{ ...asset, market_value_minor: Number.MAX_SAFE_INTEGER }, { ...asset, asset_id: "next", market_value_minor: 1 }], [])[0]!.balanceMinor).toBe(null);
  });

  test("keeps each linked credit statement in original units and never treats liability as an asset balance", () => {
    const [card] = deriveWallet([account], [], [statement, { ...statement, account_id: undefined }, { ...statement, type: "mortgage" },
      { ...statement, link_status: "unlinked" }, { ...statement, liability_id: "usd-bill", currency: "USD", fx_missing: true }]);
    expect(card!.balanceMinor).toBe(null);
    expect(card!.statements.map((row) => row.liability_id)).toEqual(["bill", "usd-bill"]);
    expect(card!.statements[0]?.unbilled_known).toBe(false);
  });
});
