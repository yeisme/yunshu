import { expect, test } from "bun:test";
import type { EntryRow, Source } from "@/mygo";
import { dailyWindow, ledgerOverview, ledgerStatusAmount, merchantCompare } from "./ledger";

const sources: Source[] = [{ source_id: "s", name: "账户", status: "active", source_type: "manual",
  coverage_start: "2026-09-01", coverage_end: "2026-11-30", last_success_at: null }];
const expense = (overrides: Partial<EntryRow> = {}): EntryRow => ({
  entry_id: "e", occurred_at: "2026-11-01T12:00:00+08:00", business_date: "2026-11-01", currency: "CNY",
  amount_minor: 100, status: "confirmed", direction: "expense", category_id: null, category_name: "未归类",
  account_name: "账户", merchant_name: "店", revision: 1, pending_reason: null, source_ref_count: 1, ...overrides,
});

test("30-day KPI includes previous-only and unnamed merchants regardless of the daily chart window", () => {
  const rows = [expense(), expense({ business_date: "2026-10-16", merchant_name: null, amount_minor: 300 }),
    expense({ business_date: "2026-10-02", merchant_name: "旧商户", amount_minor: 200 })];
  const result = ledgerOverview(rows, sources, "2026-11-30", null);
  expect(result.current.total).toBe(100);
  expect(result.previousTotal).toBe(500);
  expect(dailyWindow(rows, sources, "2026-11-30", 14).total).toBe(0);
  expect(ledgerOverview(rows, sources, "2026-11-30", "2026-10-15").previousTotal).toBe(null);
});

test("cash charts use settlement amounts, subtract refunds and identify missing conversion", () => {
  const rows = [expense({ currency: "USD", amount_minor: 100, settlement_currency: "CNY", settlement_amount_minor: 720 }),
    expense({ direction: "refund", amount_minor: 120 }), expense({ currency: "JPY", amount_minor: 10000 }),
    expense({ status: "pending", currency: "USD" }), expense({ direction: "income", amount_minor: 900 })];
  const day = dailyWindow(rows, sources, "2026-11-30");
  expect([day.total, day.missingConfirmedFx, day.missingPendingFx]).toEqual([600, 1, 1]);
  const merchants = merchantCompare(rows, sources, "2026-11-30");
  expect([merchants.rows[0]?.now_minor, merchants.missingFx]).toEqual([600, 1]);
  expect(ledgerStatusAmount([expense({ currency: "JPY" })])).toBe("JPY 100");
  expect(ledgerStatusAmount(rows)).toBe(null);
  expect(ledgerStatusAmount([expense(), expense({ direction: "refund" })])).toBe(null);
});
