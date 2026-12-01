import { describe, expect, test } from "bun:test";
import {
  computeEffectiveRateLabel,
  computeEffectiveRational,
  convertMinorBigInt,
  extractMissingCurrencyPairs,
  extractStaleSnapshotIds,
  formatCurrencyAmount,
  formatCurrencyTyping,
  formatFxWarning,
  formatMinorDecimal,
  formatRate,
  formatRationalDecimal,
  formatRationalRounded,
  formatSettlementSummary,
  formatStaleWindow,
  hasCnySettlement,
  isCurrencyMixedError,
  isForeignUnsettled,
  isSnapshotStale,
  isTodayCurrencyMixed,
  parseDecimalRate,
  parseMinorAmount,
} from "./fx";

describe("fx helpers", () => {
  test("detects YUNSHU_CURRENCY_MIXED across envelope, Error, and raw strings", () => {
    expect(isCurrencyMixedError("YUNSHU_CURRENCY_MIXED: USD/CNY")).toBe(true);
    expect(isCurrencyMixedError(new Error("RPC failed: YUNSHU_CURRENCY_MIXED"))).toBe(true);
    expect(isCurrencyMixedError({ code: "YUNSHU_CURRENCY_MIXED", message: "mixed" })).toBe(true);
    expect(isCurrencyMixedError("YUNSHU_STORAGE_BUSY")).toBe(false);
    expect(isCurrencyMixedError(null)).toBe(false);

    expect(
      isTodayCurrencyMixed({
        state: "error",
        error: { code: "YUNSHU_CURRENCY_MIXED", message: "本月含多种币种", retryable: false },
      }),
    ).toBe(true);
    expect(
      isTodayCurrencyMixed({
        state: "complete",
        error: null,
      }),
    ).toBe(false);
    expect(isTodayCurrencyMixed(null, new Error("YUNSHU_CURRENCY_MIXED"))).toBe(true);
  });

  test("parses decimal rate strings deterministically with BigInt without float drift", () => {
    expect(parseDecimalRate("7.25")).toEqual({ ok: true, rateNum: 725, rateDen: 100 });
    expect(parseDecimalRate(" 7.2500 ")).toEqual({ ok: true, rateNum: 725, rateDen: 100 });
    expect(parseDecimalRate("7.00")).toEqual({ ok: true, rateNum: 7, rateDen: 1 });
    expect(parseDecimalRate("150")).toEqual({ ok: true, rateNum: 150, rateDen: 1 });
    expect(parseDecimalRate("0.0485")).toEqual({ ok: true, rateNum: 485, rateDen: 10000 });
    expect(parseDecimalRate("0.00000001")).toEqual({ ok: true, rateNum: 1, rateDen: 100000000 });
    // Classic IEEE-754 float trap: 1.005 * 100 === 100.49999999999999 in float
    expect(parseDecimalRate("1.005")).toEqual({ ok: true, rateNum: 1005, rateDen: 1000 });
    expect(parseDecimalRate("19.99")).toEqual({ ok: true, rateNum: 1999, rateDen: 100 });

    expect(parseDecimalRate("").ok).toBe(false);
    expect(parseDecimalRate("0").ok).toBe(false);
    expect(parseDecimalRate("0.00").ok).toBe(false);
    expect(parseDecimalRate("-7.25").ok).toBe(false);
    expect(parseDecimalRate("7.25e2").ok).toBe(false);
    expect(parseDecimalRate("7.").ok).toBe(false);
    expect(parseDecimalRate(".25").ok).toBe(false);
    expect(parseDecimalRate("1.123456789").ok).toBe(false);
    expect(parseDecimalRate("abc").ok).toBe(false);
  });

  test("formats integer rationals and FX rate pairs accurately", () => {
    expect(formatRationalDecimal(725, 100)).toEqual({ text: "7.25", exact: true });
    expect(formatRationalDecimal(29, 4)).toEqual({ text: "7.25", exact: true });
    expect(formatRationalDecimal(7, 1)).toEqual({ text: "7", exact: true });
    expect(formatRationalDecimal(1, 3, 6)).toEqual({ text: "0.333333", exact: false });

    expect(formatRate("USD", "CNY", 725, 100)).toBe("1 USD = 7.25 CNY");
    expect(formatRate("USD", "CNY", 29, 4)).toBe("1 USD = 7.25 CNY");
    expect(formatRate("JPY", "CNY", 485, 10000)).toBe("1 JPY = 0.0485 CNY");
    expect(formatRate("CNY", "USD", 1, 7)).toBe("1 CNY ≈ 0.14285714 USD");
    expect(formatRate("USD", "CNY", 0, 100)).toBe("—");
  });

  test("converts minor units with BigInt half-away-from-zero parity", () => {
    // $99.00 USD * 7.25 = ¥717.75 (71775 分)
    expect(convertMinorBigInt(9900, "USD", "CNY", 725, 100)).toBe(71775);
    // Half-away-from-zero rounding: 100 JPY * 0.0485 = 4.85 CNY -> 485 分; 1 JPY * 0.045 = 0.045 CNY -> 5 分
    expect(convertMinorBigInt(1, "JPY", "CNY", 45, 1000)).toBe(5);
    expect(convertMinorBigInt(-1, "JPY", "CNY", 45, 1000)).toBe(-5);
    expect(convertMinorBigInt(100, "USD", "CNY", 0, 100)).toBe(null);
  });

  test("formats fx_missing and fx_stale warnings into natural Chinese", () => {
    expect(formatFxWarning("fx_missing:USD/CNY")).toBe("缺少 USD → CNY 汇率快照，相关账目暂未折算");
    expect(formatFxWarning("fx_stale:fx_20261130_01")).toBe("汇率快照（fx_20261130_01）已超过有效期，请录入最新汇率");
    expect(formatFxWarning("YUNSHU_AMOUNT_OVERFLOW")).toBe("部分外币金额折算后超出安全整数范围，未纳入合计");
  });

  test("extracts missing pairs, stale snapshot IDs, and staleness status", () => {
    const report = {
      state: "partial",
      reporting_currency: "CNY",
      conversion_as_of: "2026-12-01T10:00:00+08:00",
      total_minor: null,
      converted_count: 1,
      unconverted_count: 2,
      items: [
        {
          ref: "led_1",
          source_minor: 5000,
          source_currency: "CNY",
          target_minor: 5000,
          target_currency: "CNY",
          converted: true,
        },
        {
          ref: "led_2",
          source_minor: 9900,
          source_currency: "USD",
          target_minor: null,
          target_currency: "CNY",
          warning: "fx_missing:USD/CNY",
          converted: false,
        },
        {
          ref: "led_3",
          source_minor: 1500,
          source_currency: "EUR",
          target_minor: null,
          target_currency: "CNY",
          warning: "fx_stale:fx_old_eur",
          converted: false,
        },
      ],
      refs: [],
      warnings: ["fx_missing:USD/CNY", "fx_stale:fx_old_eur"],
    };
    expect(extractMissingCurrencyPairs(report)).toEqual([{ baseCurrency: "USD", quoteCurrency: "CNY" }]);
    expect(extractStaleSnapshotIds(report)).toEqual(["fx_old_eur"]);
    expect(formatStaleWindow(86400)).toBe("24 小时");
    expect(formatStaleWindow(604800)).toBe("7 天");

    const nowMs = Date.parse("2026-12-01T12:00:00Z");
    expect(
      isSnapshotStale({ rate_timestamp: "2026-11-30T10:00:00Z", stale_after_seconds: 86400 }, nowMs),
    ).toBe(true);
    expect(
      isSnapshotStale({ rate_timestamp: "2026-12-01T10:00:00Z", stale_after_seconds: 86400 }, nowMs),
    ).toBe(false);
  });

  test("computes exact effective rational and rate label with zero float math", () => {
    expect(computeEffectiveRational(9900, "USD", 71824, "CNY")).toEqual({
      rateNum: 17956,
      rateDen: 2475,
    });
    expect(computeEffectiveRateLabel(9900, "USD", 71824, "CNY")).toBe("7.2549");
    expect(computeEffectiveRateLabel(2000, "USD", 14500, "CNY")).toBe("7.25");
    // JPY (exp=0) -> CNY (exp=2): 1000 JPY settled at 4850 CNY分 (¥48.50) -> 0.0485
    expect(computeEffectiveRational(1000, "JPY", 4850, "CNY")).toEqual({
      rateNum: 97,
      rateDen: 2000,
    });
    expect(computeEffectiveRateLabel(1000, "JPY", 4850, "CNY")).toBe("0.0485");
    // Rounding half away from zero at 4 decimals: 1/3 -> 0.3333, 2/3 -> 0.6667
    expect(formatRationalRounded(1, 3, 4)).toBe("0.3333");
    expect(formatRationalRounded(2, 3, 4)).toBe("0.6667");
    expect(formatRationalRounded(700, 100, 4)).toBe("7");
    expect(computeEffectiveRateLabel(0, "USD", 71824, "CNY")).toBe("—");
    expect(computeEffectiveRateLabel(9900, "USD", 0, "CNY")).toBe("—");
  });

  test("identifies settled vs unsettled foreign entries and formats summaries", () => {
    const settledUsd = {
      amount_minor: 9900,
      currency: "USD",
      settlement_currency: "CNY",
      settlement_amount_minor: 71824,
      settlement_mode: "actual_billed",
      settlement_date: "2026-11-24",
      effective_rate_num: 17956,
      effective_rate_den: 2475,
    };
    const unsettledUsd = {
      amount_minor: 9900,
      currency: "USD",
    };
    const cnyRow = {
      amount_minor: 8800,
      currency: "CNY",
    };

    expect(hasCnySettlement(settledUsd)).toBe(true);
    expect(isForeignUnsettled(settledUsd)).toBe(false);
    expect(hasCnySettlement(unsettledUsd)).toBe(false);
    expect(isForeignUnsettled(unsettledUsd)).toBe(true);
    expect(hasCnySettlement(cnyRow)).toBe(false);
    expect(isForeignUnsettled(cnyRow)).toBe(false);

    expect(formatSettlementSummary(settledUsd)).toBe(
      "银行实付 ¥718.24（原币 $99.00 · 汇率 7.2549 · 2026-11-24）",
    );
    expect(formatSettlementSummary(unsettledUsd)).toBe("待人民币结算（原币 $99.00）");
    expect(formatSettlementSummary(cnyRow)).toBe("人民币记账 ¥88.00");
  });

  test("parses and formats multi-currency minor amounts with BigInt across exponents", () => {
    expect(parseMinorAmount("99.00", "USD")).toEqual({ ok: true, minor: 9900 });
    expect(parseMinorAmount("$1,299.50", "USD")).toEqual({ ok: true, minor: 129950 });
    expect(parseMinorAmount("718.24", "CNY")).toEqual({ ok: true, minor: 71824 });
    // Classic float trap: 19.99 * 100 in float is 1998.9999999999998
    expect(parseMinorAmount("19.99", "USD")).toEqual({ ok: true, minor: 1999 });
    // Zero-exponent JPY
    expect(parseMinorAmount("1500", "JPY")).toEqual({ ok: true, minor: 1500 });
    expect(parseMinorAmount("1500.5", "JPY").ok).toBe(false);
    expect(parseMinorAmount("-10", "USD").ok).toBe(false);
    expect(parseMinorAmount("0", "USD").ok).toBe(false);

    expect(formatMinorDecimal(71824, "CNY")).toBe("718.24");
    expect(formatMinorDecimal(1500, "JPY")).toBe("1,500");
    expect(formatCurrencyAmount(9900, "USD", { symbol: true })).toBe("$99.00");
    expect(formatCurrencyAmount(9900, "USD")).toBe("USD 99.00");
    expect(formatCurrencyAmount(1500, "JPY", { symbol: true })).toBe("¥1,500");
    expect(formatCurrencyTyping("$1234.5", "USD")).toBe("1,234.5");
    expect(formatCurrencyTyping("1500", "JPY")).toBe("1,500");
  });
});
