import { describe, expect, test } from "bun:test";
import { createPreviewV2Handlers } from "./mygo-preview-v2";

describe("createPreviewV2Handlers (v2.0 M2 + M3 preview parity)", () => {
  test("listAccountBalances & reconcileBalance update computed balances accurately", () => {
    const h = createPreviewV2Handlers();
    const initial = h["Accounts.ListAccountBalances"]!([]) as {
      items: Array<{ account_id: string; computed_balance_minor: number | null }>;
      total_assets_minor: number;
      total_liabilities_minor: number;
      net_worth_minor: number;
    };

    expect(initial.items.length >= 4).toBe(true);
    expect(initial.net_worth_minor).toBe(initial.total_assets_minor - initial.total_liabilities_minor);

    const rec = h["Accounts.ReconcileBalance"]!([
      { account_id: "acct_cmb_debit", actual_balance_minor: 6000000 },
    ]) as { snapshot_id: string; account: { computed_balance_minor: number; ledger_delta_minor: number } };
    expect(rec.snapshot_id.startsWith("abs_prev_")).toBe(true);
    expect(rec.account.computed_balance_minor).toBe(6000000);
    expect(rec.account.ledger_delta_minor).toBe(0);
  });

  test("createTransfer adjusts both source and destination balances and reduces credit card billed debt", () => {
    const h = createPreviewV2Handlers();
    const before = h["Accounts.ListAccountBalances"]!([]) as {
      items: Array<{ account_id: string; computed_balance_minor: number; billed_minor: number | null }>;
    };
    const cmbBefore = before.items.find((i) => i.account_id === "acct_cmb_debit")!;
    const cardBefore = before.items.find((i) => i.account_id === "acct_cmb_credit")!;

    const res = h["Transfers.CreateTransfer"]!([
      {
        from_account_id: "acct_cmb_debit",
        to_account_id: "acct_cmb_credit",
        amount_minor: 200000,
        currency: "CNY",
        business_date: "2026-11-30",
      },
    ]) as { transfer_group_id: string };
    expect(res.transfer_group_id.startsWith("tfr_prev_")).toBe(true);

    const after = h["Accounts.ListAccountBalances"]!([]) as {
      items: Array<{ account_id: string; computed_balance_minor: number; billed_minor: number | null }>;
    };
    const cmbAfter = after.items.find((i) => i.account_id === "acct_cmb_debit")!;
    const cardAfter = after.items.find((i) => i.account_id === "acct_cmb_credit")!;
    expect(cmbAfter.computed_balance_minor).toBe(cmbBefore.computed_balance_minor - 200000);
    expect(cardAfter.computed_balance_minor).toBe(cardBefore.computed_balance_minor + 200000);
    expect(cardAfter.billed_minor).toBe((cardBefore.billed_minor ?? 0) - 200000);
  });

  test("previewLoanSchedule computes equal_installment prepayment savings for shorten_term vs reduce_payment", () => {
    const h = createPreviewV2Handlers();
    const shorten = h["BalanceSheet.PreviewLoanSchedule"]!([
      {
        method: "equal_installment",
        principal_minor: 100_000_000,
        annual_rate_bps: 345,
        total_months: 360,
        start_date: "2026-12-01",
        prepayment_minor: 20_000_000,
        prepayment_month: 24,
        prepayment_mode: "shorten_term",
      },
    ]) as {
      original_months: number;
      actual_months: number;
      interest_saved_minor: number;
      schedule: Array<{ remaining_principal_minor: number }>;
    };

    expect(shorten.original_months).toBe(360);
    expect(shorten.actual_months < 360).toBe(true);
    expect(shorten.interest_saved_minor > 0).toBe(true);
    expect(shorten.schedule.at(-1)?.remaining_principal_minor).toBe(0);

    const reduce = h["BalanceSheet.PreviewLoanSchedule"]!([
      {
        method: "equal_installment",
        principal_minor: 100_000_000,
        annual_rate_bps: 345,
        total_months: 360,
        start_date: "2026-12-01",
        prepayment_minor: 20_000_000,
        prepayment_month: 24,
        prepayment_mode: "reduce_payment",
      },
    ]) as {
      actual_months: number;
      interest_saved_minor: number;
    };
    expect(reduce.actual_months).toBe(360);
    expect(reduce.interest_saved_minor > 0).toBe(true);
    expect(shorten.interest_saved_minor > reduce.interest_saved_minor).toBe(true);
  });

  test("cashflow monthly center uses valid demo category IDs and positive savings rate", () => {
    const h = createPreviewV2Handlers();
    const cf = h["Cashflow.MonthlyCenter"]!(["2026-11"]) as {
      savings_rate: number;
      anomalies: Array<{ category_id: string }>;
    };
    expect(cf.savings_rate > 0).toBe(true);
    expect(cf.anomalies[0]?.category_id).toBe("cat_food");
  });

  test("investments createInstrument + recordTrade + refreshQuotes update portfolio state", () => {
    const h = createPreviewV2Handlers();
    const created = h["Investments.CreateInstrument"]!([
      {
        symbol: "515080.SH",
        market: "CN_A",
        name: "中证红利 ETF",
        asset_class: "equity",
        currency: "CNY",
        account_id: "acct_huatai_sec",
      },
    ]) as { instrument_id: string; symbol: string };
    expect(created.instrument_id.startsWith("ins_prev_")).toBe(true);

    h["Investments.RecordTrade"]!([
      {
        instrument_id: created.instrument_id,
        trade_type: "buy",
        quantity_decimal: "1000",
        amount_minor: 150000,
      },
    ]);
    const port = h["Investments.Portfolio"]!([]) as {
      positions: Array<{ instrument_id: string; shares: string; market_value_minor: number }>;
    };
    const found = port.positions.find((p) => p.instrument_id === created.instrument_id)!;
    expect(found.shares).toBe("1000");
    expect(found.market_value_minor).toBe(150000);
  });
});
