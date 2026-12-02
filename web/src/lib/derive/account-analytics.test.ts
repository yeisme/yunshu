import { describe, expect, test } from "bun:test";
import type { AccountSnapshot, EntryRow } from "@/mygo";
import {
  computeShareBpsBigInt,
  deriveAccountAnalytics,
  formatShareBps,
  resolveSettledCnyMinor,
  type AnalyticsEntryRow,
} from "./account-analytics";

function mkAccount(
  partial: Partial<AccountSnapshot> & { account_id: string; name: string },
): AccountSnapshot {
  return {
    account_type: "bank",
    institution: "招商银行",
    card_network: null,
    currency: "CNY",
    last4: null,
    status: "active",
    source_id: null,
    opened_on: "2024-01-01",
    closed_on: null,
    revision: 1,
    updated_at: "2026-11-01T00:00:00+08:00",
    ...partial,
  };
}

function mkEntry(
  partial: Partial<AnalyticsEntryRow> & {
    entry_id: string;
    business_date: string;
    amount_minor: number;
  },
): AnalyticsEntryRow {
  return {
    occurred_at: `${partial.business_date}T12:00:00+08:00`,
    merchant_name: "测试商户",
    category_id: "cat_food",
    category_name: "餐饮",
    account_name: "招商银行储蓄卡",
    currency: "CNY",
    direction: "expense",
    status: "confirmed",
    pending_reason: null,
    source_ref_count: 1,
    revision: 1,
    ...partial,
  };
}

describe("resolveSettledCnyMinor & BigInt helpers", () => {
  test("resolves CNY, settled FX (effective_cny_minor & settlement_amount_minor), and unsettled FX = null", () => {
    expect(resolveSettledCnyMinor(mkEntry({ entry_id: "e1", business_date: "2026-11-01", amount_minor: 12345, currency: "CNY" }))).toBe(12345);
    expect(
      resolveSettledCnyMinor(
        mkEntry({
          entry_id: "e2",
          business_date: "2026-11-02",
          amount_minor: 9900,
          currency: "USD",
          effective_cny_minor: 71824,
        }),
      ),
    ).toBe(71824);
    expect(
      resolveSettledCnyMinor(
        mkEntry({
          entry_id: "e3",
          business_date: "2026-11-03",
          amount_minor: 1000,
          currency: "USD",
          settlement_currency: "CNY",
          settlement_amount_minor: 7250,
        }),
      ),
    ).toBe(7250);
    expect(
      resolveSettledCnyMinor(
        mkEntry({
          entry_id: "e4",
          business_date: "2026-11-04",
          amount_minor: 5000,
          currency: "USD",
        }),
      ),
    ).toBe(null);
  });

  test("computeShareBpsBigInt & formatShareBps handle zero, exact, and sub-0.1% without float drift", () => {
    expect(computeShareBpsBigInt(0n, 10000n)).toBe(0);
    expect(computeShareBpsBigInt(10000n, 0n)).toBe(0);
    expect(computeShareBpsBigInt(1n, 3n)).toBe(3333);
    expect(computeShareBpsBigInt(2n, 3n)).toBe(6667);
    expect(computeShareBpsBigInt(1000000000000n, 1000000000000n)).toBe(10000);

    expect(formatShareBps(0)).toBe("0%");
    expect(formatShareBps(3)).toBe("<0.1%");
    expect(formatShareBps(3333)).toBe("33.3%");
    expect(formatShareBps(5000)).toBe("50%");
    expect(formatShareBps(10000)).toBe("100%");
  });
});

describe("deriveAccountAnalytics", () => {
  const accounts: AccountSnapshot[] = [
    mkAccount({ account_id: "acct_cmb", name: "招商银行信用卡", account_type: "card", currency: "CNY" }),
    mkAccount({ account_id: "acct_usd", name: "全币种信用卡", account_type: "card", currency: "USD" }),
    mkAccount({ account_id: "acct_alipay", name: "支付宝", account_type: "wallet", currency: "CNY" }),
    mkAccount({ account_id: "acct_jpy_old", name: "旧日元账户", account_type: "bank", currency: "JPY", status: "archived" }),
  ];

  test("counts settled USD by effective_cny_minor, flags unsettled USD without mixing raw minor, and excludes non-confirmed/non-expense", () => {
    const rows: AnalyticsEntryRow[] = [
      // CNY settled: 300.00 CNY = 30000 minor
      mkEntry({
        entry_id: "e_cny_1",
        business_date: "2026-11-10",
        account_name: "招商银行信用卡",
        amount_minor: 30000,
        currency: "CNY",
      }),
      // USD settled via effective_cny_minor: $99.00 -> ¥700.00 (70000 minor)
      mkEntry({
        entry_id: "e_usd_settled_eff",
        business_date: "2026-11-12",
        account_name: "全币种信用卡",
        amount_minor: 9900,
        currency: "USD",
        effective_cny_minor: 70000,
      }),
      // USD unsettled: $50.00 -> must NOT add 5000 into CNY totals, must increment unsettledForeignCount
      mkEntry({
        entry_id: "e_usd_unsettled",
        business_date: "2026-11-14",
        account_name: "全币种信用卡",
        amount_minor: 5000,
        currency: "USD",
      }),
      // USD settled via settlement_amount_minor on 支付宝: $10.00 -> ¥72.50 -> Wait use 10000 minor? Let's test 10000? Use 0? No, 10000 = ¥100
      mkEntry({
        entry_id: "e_usd_settled_stl",
        business_date: "2026-10-05",
        account_name: "支付宝",
        amount_minor: 1400,
        currency: "USD",
        settlement_currency: "CNY",
        settlement_amount_minor: 10000,
      }),
      // Pending, voided, and income must be ignored completely
      mkEntry({
        entry_id: "e_pending",
        business_date: "2026-11-15",
        account_name: "招商银行信用卡",
        amount_minor: 99999,
        status: "pending",
      }),
      mkEntry({
        entry_id: "e_voided",
        business_date: "2026-11-15",
        account_name: "招商银行信用卡",
        amount_minor: 88888,
        status: "voided",
      }),
      mkEntry({
        entry_id: "e_income",
        business_date: "2026-11-15",
        account_name: "招商银行信用卡",
        amount_minor: 500000,
        direction: "income",
      }),
    ];

    const res = deriveAccountAnalytics({
      accounts,
      rows,
      asOf: "2026-11-30",
    });

    // Total settled = 30000 + 70000 + 10000 = 110000 (5000 unsettled USD NOT summed!)
    expect(res.totalSettledCnyMinor).toBe(110000);
    expect(res.totalConfirmedCount).toBe(4);
    expect(res.totalUnsettledForeignCount).toBe(1);
    expect(res.hasConfirmedExpenses).toBe(true);

    // Top accounts sorted by settledCnyMinor desc: 全币种信用卡 (70000) -> 招商银行信用卡 (30000) -> 支付宝 (10000)
    expect(res.topAccounts.map((a) => a.account_id)).toEqual(["acct_usd", "acct_cmb", "acct_alipay"]);

    const usdAcct = res.perAccountMap["acct_usd"]!;
    expect(usdAcct.settledCnyMinor).toBe(70000);
    expect(usdAcct.unsettledForeignCount).toBe(1);
    expect(usdAcct.settledEntryCount).toBe(1);
    expect(usdAcct.entryCount).toBe(2);
    expect(usdAcct.shareBps).toBe(6364); // round(70000 / 110000 * 10000) = 6364

    const cmbAcct = res.perAccountMap["acct_cmb"]!;
    expect(cmbAcct.settledCnyMinor).toBe(30000);
    expect(cmbAcct.unsettledForeignCount).toBe(0);
    expect(cmbAcct.shareBps).toBe(2727);

    const alipayAcct = res.perAccountMap["acct_alipay"]!;
    expect(alipayAcct.settledCnyMinor).toBe(10000);
    expect(alipayAcct.shareBps).toBe(909);
  });

  test("excludes archived accounts from active currency and type structure", () => {
    const res = deriveAccountAnalytics({
      accounts,
      rows: [],
      asOf: "2026-11-30",
    });

    expect(res.structure.totalAccounts).toBe(4);
    expect(res.structure.activeCount).toBe(3);
    expect(res.structure.archivedCount).toBe(1);
    // Active currencies: CNY (2), USD (1) — JPY archived must NOT appear!
    expect(res.structure.byCurrency).toEqual([
      { currency: "CNY", count: 2, shareBps: 6667 },
      { currency: "USD", count: 1, shareBps: 3333 },
    ]);
    // Active types: card (2), wallet (1) — bank archived must NOT appear!
    expect(res.structure.byType).toEqual([
      { account_type: "card", count: 2, shareBps: 6667 },
      { account_type: "wallet", count: 1, shareBps: 3333 },
    ]);
  });

  test("empty entries produces graceful empty state while retaining 6 chronological months", () => {
    const res = deriveAccountAnalytics({
      accounts,
      rows: [] as EntryRow[],
      asOf: "2026-02-15",
    });

    expect(res.hasConfirmedExpenses).toBe(false);
    expect(res.totalSettledCnyMinor).toBe(0);
    expect(res.totalUnsettledForeignCount).toBe(0);
    expect(res.accountsBySpend).toEqual([]);
    expect(res.topAccounts).toEqual([]);
    expect(res.months).toEqual([
      "2025-09",
      "2025-10",
      "2025-11",
      "2025-12",
      "2026-01",
      "2026-02",
    ]);
    expect(res.monthlySeries.map((m) => m.month)).toEqual(res.months);
    expect(res.monthlySeries.every((m) => m.totalCnyMinor === 0)).toBe(true);
  });

  test("tracks account with only unsettled foreign expenses without mixing raw minor", () => {
    const res = deriveAccountAnalytics({
      accounts,
      rows: [
        mkEntry({
          entry_id: "e_only_unsettled",
          business_date: "2026-11-20",
          account_name: "全币种信用卡",
          amount_minor: 4500,
          currency: "USD",
        }),
      ],
      asOf: "2026-11-30",
    });

    expect(res.hasConfirmedExpenses).toBe(true);
    expect(res.totalSettledCnyMinor).toBe(0);
    expect(res.totalUnsettledForeignCount).toBe(1);
    expect(res.topAccounts.length).toBe(1);
    expect(res.topAccounts[0]!.account_id).toBe("acct_usd");
    expect(res.topAccounts[0]!.settledCnyMinor).toBe(0);
    expect(res.topAccounts[0]!.shareBps).toBe(0);
    expect(res.topAccounts[0]!.unsettledForeignCount).toBe(1);
  });

  test("computes 6-month chronological monthly CNY settled spend per top account", () => {
    const rows: AnalyticsEntryRow[] = [
      mkEntry({ entry_id: "m1", business_date: "2026-06-05", account_name: "支付宝", amount_minor: 10000 }),
      mkEntry({ entry_id: "m2", business_date: "2026-08-15", account_name: "支付宝", amount_minor: 20000 }),
      mkEntry({ entry_id: "m3", business_date: "2026-08-18", account_name: "招商银行信用卡", amount_minor: 15000 }),
      mkEntry({ entry_id: "m4", business_date: "2026-11-01", account_name: "招商银行信用卡", amount_minor: 50000 }),
      // Outside 6-month window (2026-05): counted in overall spend, NOT in 2026-06..2026-11 series
      mkEntry({ entry_id: "m0", business_date: "2026-05-25", account_name: "支付宝", amount_minor: 40000 }),
    ];

    const res = deriveAccountAnalytics({
      accounts,
      rows,
      asOf: "2026-11-30",
    });

    expect(res.months).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(res.monthlySeries[0]!.totalCnyMinor).toBe(10000);
    expect(res.monthlySeries[0]!.byAccountMinor["acct_alipay"]).toBe(10000);
    expect(res.monthlySeries[1]!.totalCnyMinor).toBe(0);
    expect(res.monthlySeries[2]!.totalCnyMinor).toBe(35000);
    expect(res.monthlySeries[2]!.byAccountMinor["acct_alipay"]).toBe(20000);
    expect(res.monthlySeries[2]!.byAccountMinor["acct_cmb"]).toBe(15000);
    expect(res.monthlySeries[5]!.totalCnyMinor).toBe(50000);
    expect(res.monthlySeries[5]!.byAccountMinor["acct_cmb"]).toBe(50000);
  });
});
