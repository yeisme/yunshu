import { describe, expect, test } from "bun:test";
import type { AssetValuation, Liability, NetWorthPoint } from "@/mygo";
import {
  applyNetWorthBasis,
  canMutateBalanceDataset,
  deriveCurrencyExposureFallback,
  deriveWealthBridgeFallback,
  filterNetWorthSeriesByWindow,
  formatMinorForBalanceInput,
  formatRatioToPercentInput,
  getBalanceWriteNotice,
  isRealBalanceDataset,
  parseDisplayAmountToMinor,
  parsePercentToBps,
} from "./balance-service";

const SAMPLE_SERIES: NetWorthPoint[] = [
  {
    d: "2026-01-31",
    nw_minor: 1000000,
    assets_minor: 1500000,
    liabilities_minor: 500000,
    cash_minor: 400000,
    fixed_minor: 200000,
    equity_minor: 300000,
    locked_minor: 200000,
    self_use_minor: 400000,
    flags: [],
  },
  {
    d: "2026-02-28",
    nw_minor: 1100000,
    assets_minor: 1550000,
    liabilities_minor: 450000,
    cash_minor: 450000,
    fixed_minor: 200000,
    equity_minor: 310000,
    locked_minor: 210000,
    self_use_minor: 380000,
    flags: [],
  },
  {
    d: "2026-03-31",
    nw_minor: 1200000,
    assets_minor: 1600000,
    liabilities_minor: 400000,
    cash_minor: 500000,
    fixed_minor: 200000,
    equity_minor: 320000,
    locked_minor: 220000,
    self_use_minor: 360000,
    flags: [],
  },
  {
    d: "2026-04-30",
    nw_minor: 1350000,
    assets_minor: 1700000,
    liabilities_minor: 350000,
    cash_minor: 550000,
    fixed_minor: 220000,
    equity_minor: 350000,
    locked_minor: 230000,
    self_use_minor: 350000,
    flags: [],
  },
];

describe("balance-service", () => {
  test("converts display amounts to exact integer minor units via BigInt", () => {
    expect(parseDisplayAmountToMinor("12500.50", "CNY")).toEqual({ ok: true, minor: 1250050 });
    expect(parseDisplayAmountToMinor("¥1,280.05", "CNY")).toEqual({ ok: true, minor: 128005 });
    // Classic IEEE-754 float trap: 19.99 * 100 === 1998.9999999999998
    expect(parseDisplayAmountToMinor("19.99", "CNY")).toEqual({ ok: true, minor: 1999 });
    expect(parseDisplayAmountToMinor("0", "CNY", { allowZero: true })).toEqual({ ok: true, minor: 0 });
    expect(parseDisplayAmountToMinor("0", "CNY", { allowZero: false }).ok).toBe(false);
    expect(parseDisplayAmountToMinor("", "CNY", { optional: true })).toEqual({ ok: true, minor: null });
    expect(parseDisplayAmountToMinor("", "CNY", { optional: false }).ok).toBe(false);

    // Zero-decimal & 3-decimal currencies
    expect(parseDisplayAmountToMinor("50000", "JPY")).toEqual({ ok: true, minor: 50000 });
    expect(parseDisplayAmountToMinor("500.5", "JPY").ok).toBe(false);
    expect(parseDisplayAmountToMinor("12.345", "KWD")).toEqual({ ok: true, minor: 12345 });
    expect(parseDisplayAmountToMinor("12.3456", "KWD").ok).toBe(false);

    // Rejects negative, scientific notation, overflow
    expect(parseDisplayAmountToMinor("-100", "CNY").ok).toBe(false);
    expect(parseDisplayAmountToMinor("1e5", "CNY").ok).toBe(false);
    expect(parseDisplayAmountToMinor("9999999999999999", "CNY").ok).toBe(false);

    expect(formatMinorForBalanceInput(1250050, "CNY")).toBe("12500.50");
    expect(formatMinorForBalanceInput(50000, "JPY")).toBe("50000");
    expect(formatMinorForBalanceInput(12345, "KWD")).toBe("12.345");
    expect(formatMinorForBalanceInput(null, "CNY")).toBe("");
  });

  test("parses percentage strings to exact integer bps", () => {
    expect(parsePercentToBps("4.25")).toEqual({ ok: true, bps: 425 });
    expect(parsePercentToBps("18.2%")).toEqual({ ok: true, bps: 1820 });
    expect(parsePercentToBps("")).toEqual({ ok: true, bps: null });
    expect(parsePercentToBps("-1.5").ok).toBe(false);
    expect(parsePercentToBps("4.256").ok).toBe(false);
    expect(formatRatioToPercentInput(0.0425)).toBe("4.25");
  });

  test("slices net worth series cleanly by window mode", () => {
    expect(filterNetWorthSeriesByWindow(SAMPLE_SERIES, "3M").map((p) => p.d)).toEqual([
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
    expect(filterNetWorthSeriesByWindow(SAMPLE_SERIES, "6M").length).toBe(4);
    expect(filterNetWorthSeriesByWindow(SAMPLE_SERIES, "1Y").length).toBe(4);
    expect(filterNetWorthSeriesByWindow(SAMPLE_SERIES, "ALL").length).toBe(4);
  });

  test("slices net worth series by calendar month range when multiple check-ins occur in the same month", () => {
    const mkPoint = (d: string, nwMinor: number): NetWorthPoint => ({
      ...SAMPLE_SERIES[0]!,
      d,
      nw_minor: nwMinor,
    });
    const denseSeries: NetWorthPoint[] = [
      mkPoint("2025-01-31", 100000),
      mkPoint("2025-06-30", 150000),
      mkPoint("2025-07-31", 160000),
      mkPoint("2025-11-30", 200000),
      mkPoint("2025-12-10", 210000),
      mkPoint("2025-12-31", 220000),
      mkPoint("2026-01-05", 225000),
      mkPoint("2026-01-15", 230000),
      mkPoint("2026-01-31", 235000),
    ];

    // 3M relative to 2026-01 -> 2025-11, 2025-12, 2026-01 (all 6 points in those 3 calendar months)
    expect(filterNetWorthSeriesByWindow(denseSeries, "3M").map((p) => p.d)).toEqual([
      "2025-11-30",
      "2025-12-10",
      "2025-12-31",
      "2026-01-05",
      "2026-01-15",
      "2026-01-31",
    ]);

    // 6M relative to 2026-01 -> 2025-08..2026-01 (excludes 2025-07 and earlier)
    expect(filterNetWorthSeriesByWindow(denseSeries, "6M").map((p) => p.d)).toEqual([
      "2025-11-30",
      "2025-12-10",
      "2025-12-31",
      "2026-01-05",
      "2026-01-15",
      "2026-01-31",
    ]);

    // 1Y relative to 2026-01 -> 2025-02..2026-01 (excludes 2025-01-31)
    expect(filterNetWorthSeriesByWindow(denseSeries, "1Y").map((p) => p.d)).toEqual([
      "2025-06-30",
      "2025-07-31",
      "2025-11-30",
      "2025-12-10",
      "2025-12-31",
      "2026-01-05",
      "2026-01-15",
      "2026-01-31",
    ]);

    expect(filterNetWorthSeriesByWindow(denseSeries, "ALL").length).toBe(denseSeries.length);
  });

  test("applies excludeSelfUse and excludeLocked basis using exact integer subtraction", () => {
    const noSelfUse = applyNetWorthBasis(SAMPLE_SERIES, {
      excludeSelfUse: true,
      excludeLocked: false,
    });
    expect(noSelfUse[0]!.assets_minor).toBe(1100000);
    expect(noSelfUse[0]!.nw_minor).toBe(600000);
    expect(noSelfUse[0]!.self_use_minor).toBe(0);
    expect(noSelfUse[0]!.locked_minor).toBe(200000);

    const liquidOnly = applyNetWorthBasis(SAMPLE_SERIES, {
      excludeSelfUse: true,
      excludeLocked: true,
    });
    expect(liquidOnly[3]!.assets_minor).toBe(1120000);
    expect(liquidOnly[3]!.nw_minor).toBe(770000);
    expect(liquidOnly[3]!.self_use_minor).toBe(0);
    expect(liquidOnly[3]!.locked_minor).toBe(0);
  });

  test("derives currency exposure fallback and wealth bridge cleanly", () => {
    const assets: AssetValuation[] = [
      {
        asset_id: "ast_1",
        name: "招行活期",
        asset_class: "cash",
        liquidity: "T+0",
        market_value_minor: 1000000,
        cost_minor: null,
        valuation_source: "statement",
        valuation_at: "2026-11-30",
        stale_after_days: 7,
        stale_days: 0,
        valuation_status: "observed",
        goal_id: null,
        auto_inflow_minor: null,
        currency: "CNY",
      },
      {
        asset_id: "ast_2",
        name: "美股账户",
        asset_class: "equity",
        liquidity: "T+1",
        market_value_minor: 725000,
        cost_minor: null,
        valuation_source: "market",
        valuation_at: "2026-11-30",
        stale_after_days: 7,
        stale_days: 0,
        valuation_status: "observed",
        goal_id: null,
        auto_inflow_minor: null,
        currency: "USD",
        original_value_minor: 100000,
        fx_rate_num: 725,
        fx_rate_den: 100,
      },
      {
        asset_id: "ast_3",
        name: "港股待折算",
        asset_class: "equity",
        liquidity: "T+1",
        market_value_minor: 0,
        cost_minor: null,
        valuation_source: "market",
        valuation_at: "2026-11-30",
        stale_after_days: 7,
        stale_days: 0,
        valuation_status: "unavailable",
        goal_id: null,
        auto_inflow_minor: null,
        currency: "HKD",
        original_value_minor: 50000,
      },
    ];
    const liabilities: Liability[] = [
      {
        liability_id: "lia_1",
        name: "房贷",
        type: "mortgage",
        link_status: "linked",
        balance_minor: 300000,
        billed_minor: null,
        unbilled_minor: null,
        unbilled_known: true,
        short_term_minor: null,
        annual_rate: 0.035,
        apr: 0.035,
        installment: null,
        due_on: null,
        note: "",
        currency: "CNY",
      },
    ];

    const exposure = deriveCurrencyExposureFallback(assets, liabilities);
    expect(exposure.map((e) => e.currency)).toEqual(["CNY", "HKD", "USD"]);
    expect(exposure[0]!.cny_net_minor).toBe(700000);
    expect(exposure[1]!.fx_missing).toBe(true);
    expect(exposure[1]!.original_assets_minor).toBe(50000);
    expect(exposure[2]!.original_assets_minor).toBe(100000);
    expect(exposure[2]!.cny_assets_minor).toBe(725000);

    const bridge = deriveWealthBridgeFallback(SAMPLE_SERIES, {
      delta_minor: 350000,
      savings_minor: 150000,
      market_minor: 70000,
      depreciation_minor: 20000,
    });
    expect(bridge == null).toBe(false);
    expect(
      bridge!.opening_minor +
        bridge!.savings_minor +
        bridge!.market_delta_minor -
        bridge!.depreciation_minor -
        bridge!.liabilities_delta_minor,
    ).toBe(bridge!.closing_minor);
  });

  test("enforces demo-vs-real write guardrails", () => {
    expect(isRealBalanceDataset("real")).toBe(true);
    expect(isRealBalanceDataset("demo")).toBe(false);
    expect(canMutateBalanceDataset("demo", false)).toBe(false);
    expect(canMutateBalanceDataset(undefined, true)).toBe(false);
    expect(canMutateBalanceDataset("real", false)).toBe(true);

    expect(getBalanceWriteNotice("real", false)).toBe(null);
    expect(getBalanceWriteNotice("demo", false)?.readOnly).toBe(true);
    expect(getBalanceWriteNotice(undefined, true)?.readOnly).toBe(true);
  });
});
