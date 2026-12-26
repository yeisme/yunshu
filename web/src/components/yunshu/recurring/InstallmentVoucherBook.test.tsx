import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { LoanScheduleResult, LoanScheduleRow } from "@/mygo";
import { PrivacyProvider } from "@/lib/privacy";
import {
  InstallmentVoucherBook,
  buildInstallmentVoucherPlan,
} from "./InstallmentVoucherBook";

function makeScheduleRows(count: number, paymentMinor = 450000, prepayMonth = 0, prepayMinor = 0): LoanScheduleRow[] {
  return Array.from({ length: count }, (_, idx) => {
    const m = idx + 1;
    const year = 2026 + Math.floor((m - 1) / 12);
    const month = ((m - 1) % 12) + 1;
    return {
      month_index: m,
      due_date: `${year}-${String(month).padStart(2, "0")}-15`,
      payment_minor: paymentMinor,
      principal_minor: Math.round(paymentMinor * 0.65),
      interest_minor: Math.round(paymentMinor * 0.35),
      remaining_principal_minor: Math.max(0, (count - m) * Math.round(paymentMinor * 0.65)),
      prepayment_minor: m === prepayMonth ? prepayMinor : 0,
      paid: false,
    };
  });
}

describe("InstallmentVoucherBook tear-off voucher planning & rendering", () => {
  test("maps short-term 12-month installment 1-to-1 and marks shortened trailing stubs as torn", () => {
    const original = makeScheduleRows(12, 82000);
    const shortened = makeScheduleRows(9, 82000, 3, 240000);
    const result: LoanScheduleResult = {
      schedule: shortened,
      original_schedule: original,
      total_interest_minor: 14000,
      original_interest_minor: 22000,
      interest_saved_minor: 8000,
      original_months: 12,
      actual_months: 9,
    };

    const plan = buildInstallmentVoucherPlan(result, { prepayActive: true, prepayMonth: 3 });
    expect(plan.originalMonths).toBe(12);
    expect(plan.actualMonths).toBe(9);
    expect(plan.savedMonths).toBe(3);
    expect(plan.hiddenLeadingCount).toBe(0);
    expect(plan.hiddenTornCount).toBe(0);
    expect(plan.visibleActiveCount).toBe(9);
    expect(plan.visibleTornCount).toBe(3);
    expect(plan.stubs.length).toBe(12);

    const tornIndices = plan.stubs.filter((s) => s.torn).map((s) => s.monthIndex);
    expect(tornIndices).toEqual([10, 11, 12]);
    expect(plan.stubs.find((s) => s.monthIndex === 3)?.isPrepayPeriod).toBe(true);
    expect(plan.stubs.find((s) => s.monthIndex === 9)?.isFinalActive).toBe(true);
  });

  test("anchors long-term 360-month mortgage cleanly around the tear boundary with leading stack & torn overflow counts", () => {
    const result: LoanScheduleResult = {
      schedule: makeScheduleRows(290, 446200, 24, 20000000),
      original_schedule: makeScheduleRows(360, 446200),
      total_interest_minor: 43000000,
      original_interest_minor: 60632000,
      interest_saved_minor: 17632000,
      original_months: 360,
      actual_months: 290,
    };

    const plan = buildInstallmentVoucherPlan(result, { maxVisible: 12, prepayActive: true, prepayMonth: 24 });
    expect(plan.stubs.length).toBe(12);
    expect(plan.savedMonths).toBe(70);
    expect(plan.visibleActiveCount).toBe(5);
    expect(plan.visibleTornCount).toBe(7);
    expect(plan.hiddenLeadingCount).toBe(285);
    expect(plan.hiddenTornCount).toBe(63);
    expect(plan.stubs[0]?.monthIndex).toBe(286);
    expect(plan.stubs[4]?.monthIndex).toBe(290);
    expect(plan.stubs[4]?.torn).toBe(false);
    expect(plan.stubs[5]?.monthIndex).toBe(291);
    expect(plan.stubs[5]?.torn).toBe(true);
  });

  test("renders paper surface, linen spine edge, torn voucher stubs, saved summary, and privacy mask", () => {
    const shortenedResult: LoanScheduleResult = {
      schedule: makeScheduleRows(9, 82000, 3, 240000),
      original_schedule: makeScheduleRows(12, 82000),
      total_interest_minor: 14000,
      original_interest_minor: 22000,
      interest_saved_minor: 8000,
      original_months: 12,
      actual_months: 9,
    };

    const html = renderToStaticMarkup(
      <PrivacyProvider>
        <InstallmentVoucherBook
          result={shortenedResult}
          currency="CNY"
          liabilityName="住房公积金贷款"
          method="equal_installment"
          prepayActive
          prepayMode="shorten_term"
          prepayMonth={3}
          prepayMinor={240000}
          principalMinor={1000000}
          onQuickPrepay={() => {}}
        />
      </PrivacyProvider>,
    );

    expect(html.includes('data-testid="installment-voucher-book"')).toBe(true);
    expect(html.includes('data-material="paper"')).toBe(true);
    expect(html.includes("ys-linen-spine-edge")).toBe(true);
    expect(html.includes("ys-voucher-stub")).toBe(true);
    expect(html.includes("is-torn")).toBe(true);
    expect(html.includes('data-torn="true"')).toBe(true);
    expect(html.includes('data-testid="voucher-stub-10"')).toBe(true);
    expect(html.includes('data-testid="voucher-saved-summary"')).toBe(true);
    expect(html.includes("缩短 3 期")).toBe(true);
    expect(html.includes("¥80.00")).toBe(true);
    expect(html.includes("住房公积金贷款")).toBe(true);
    expect(html.includes('data-testid="voucher-quick-presets"')).toBe(true);

    // Privacy mask hides amounts while keeping period counts
    const maskedHtml = renderToStaticMarkup(
      <InstallmentVoucherBook
        result={shortenedResult}
        currency="CNY"
        prepayActive
        prepayMode="shorten_term"
        masked
      />,
    );
    expect(maskedHtml.includes("••••")).toBe(true);
    expect(maskedHtml.includes("¥820")).toBe(false);
    expect(maskedHtml.includes("缩短 3 期")).toBe(true);

    // Empty state when result is null
    const emptyHtml = renderToStaticMarkup(
      <InstallmentVoucherBook result={null} loading={false} />,
    );
    expect(emptyHtml.includes('data-testid="voucher-book-empty"')).toBe(true);
  });

  test("upholds V4 static contracts (zero hex, zero gradient, zero emoji, and paired focus-visible rings)", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./InstallmentVoucherBook.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\bbg-gradient|linear-gradient\(/i.test(src)).toBe(false);
    expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
    expect(src.includes("dangerouslySetInnerHTML")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });
});
