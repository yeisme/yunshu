import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { EntryRow } from "@/mygo";
import { deriveCategoryAnalyticsSuite } from "@/lib/derive/category-analytics";
import { SEED_SYSTEM_CATEGORIES } from "@/lib/categories";
import { CategoryRangeSummary, matchingStatementCount, reconcileMonthlyFlow } from "./CategoryRangeSummary";

function row(id: number, data: Partial<EntryRow> = {}): EntryRow {
  return {
    entry_id: "e" + id, business_date: "2026-11-05", occurred_at: "2026-11-05T12:00:00+08:00",
    merchant_name: null, category_id: "cat_food", category_name: "餐饮", account_name: "储蓄卡",
    amount_minor: 500, currency: "CNY", direction: "expense", status: "confirmed",
    pending_reason: null, source_ref_count: 1, revision: 1, ...data,
  };
}

const rows = [
  row(0, { category_id: "cat_housing", category_name: "居住", amount_minor: 80000 }),
  ...Array.from({ length: 40 }, (_, i) => row(i + 1)),
  row(41, { direction: "income", amount_minor: 200000, category_id: "salary", category_name: "工资" }),
  row(42, { status: "pending", category_id: null }),
  row(43, { direction: "transfer" }),
  row(44, { status: "voided" }),
];
const statement = {
  month: "2026-11", currency: "CNY", total_income_minor: 200000,
  fixed_expense_minor: 80000, discretionary_expense_minor: 20000,
};
function summary(direction: "income" | "expense") {
  return deriveCategoryAnalyticsSuite({
    rows, categories: [...SEED_SYSTEM_CATEGORIES], currency: "CNY", sources: [], asOf: "2026-11-30", rangeKey: "mtd", direction,
  });
}

function labels(direction: "income" | "expense", masked = false) {
  return renderToStaticMarkup(<CategoryRangeSummary suite={summary(direction)} masked={masked} onDrill={() => {}} />)
    .replace(/<[^>]+>/g, "");
}

describe("分类区间摘要与资金流向", () => {
  test("先列最大分类和占比，方向 41 笔或 1 笔与区间收支 42 笔分开", () => {
    const text = labels("expense");
    expect(text.startsWith("最大分类居住80.0%")).toBe(true);
    expect(text.includes("已确认支出 41 笔")).toBe(true);
    expect(text.includes("另有 1 笔支出待核对，未计入")).toBe(true);
    expect(text.includes("待归类")).toBe(false);
    expect(text.includes("¥")).toBe(false);
    expect(labels("income").includes("已确认收入 1 笔")).toBe(true);
    for (const side of ["expense", "income"] as const) {
      expect(matchingStatementCount(summary(side), rows, statement)).toBe(42);
    }
  });

  test("不同月份、区间、币种或月结不全时不折叠独立结果", () => {
    const current = summary("expense");
    for (const other of [null, { ...statement, month: "2026-10" }, { ...statement, currency: "USD" },
      { ...statement, fixed_expense_minor: null }, { ...statement, total_income_minor: 199999 },
      { ...statement, discretionary_expense_minor: 19999 }]) {
      expect(matchingStatementCount(current, rows, other)).toBe(null);
    }
    expect(matchingStatementCount({ ...current, to: "2026-11-18" }, rows, statement)).toBe(null);
    expect(matchingStatementCount({ ...current, rangeKey: "3m" }, rows, statement)).toBe(null);
  });

  test("即使金额碰巧相同，退款、原币混合或结算折算也不能合并", () => {
    const current = summary("expense");
    for (const data of [{ direction: "refund" }, { currency: "USD" }, { settlement_currency: "CNY", settlement_amount_minor: 500 }]) {
      const different = rows.map(r => r.entry_id === "e1" ? { ...r, ...data } : r);
      expect(matchingStatementCount(current, different, statement)).toBe(null);
    }
  });

  test("隐私模式只保留方向、笔数和状态", () => {
    expect(labels("expense", true)).toBe("已确认支出 41 笔另有 1 笔支出待核对，未计入已隐藏金额与占比");
  });
});

describe("当期留存与月结余核对", () => {
  const entries = [
    row(1, { direction: "income", amount_minor: 2400000 }),
    row(2, { amount_minor: 467430 }),
    row(3, { account_name: "信用卡", amount_minor: 178343 }),
    row(4, { account_name: "支付宝", amount_minor: 127098 }),
    row(5, { status: "pending", amount_minor: 9900 }),
  ];
  const month = {
    ...statement, total_income_minor: 2400000, fixed_expense_minor: 412700,
    discretionary_expense_minor: 360171, net_savings_minor: 1627129,
  };
  const suite = { ...summary("expense"), confirmedCount: 3, totalConfirmedMinor: 772871 };
  const exact = "当期留存 ¥19,325.70 − 缺口 ¥3,054.41 = 月结余 ¥16,271.29";

  test("合并多个缺口，以原币分精确核对，切到收入仍显示同一等式", () => {
    expect(reconcileMonthlyFlow(suite, entries, month, false)).toEqual({ sharedCount: 4, equation: exact });
    expect(reconcileMonthlyFlow({ ...suite, direction: "income", totalConfirmedMinor: 2400000 },
      entries, month, false).equation).toBe(exact);
  });

  test("隐私模式、差一分、未知净额、仅有留存或缺口时均不展示", () => {
    expect(reconcileMonthlyFlow(suite, entries, month, true)).toEqual({ sharedCount: 4, equation: null });
    for (const net_savings_minor of [null, 1627128, 1627130]) {
      expect(reconcileMonthlyFlow(suite, entries, { ...month, net_savings_minor }, false).equation).toBe(null);
    }
    const oneAccount = entries.map(entry => ({ ...entry, account_name: "储蓄卡" }));
    expect(reconcileMonthlyFlow(suite, oneAccount, month, false).equation).toBe(null);
    const overspent = oneAccount.map(entry => entry.direction === "income" ? { ...entry, amount_minor: 100 } : entry);
    expect(reconcileMonthlyFlow(suite, overspent, { ...month, total_income_minor: 100, net_savings_minor: -772771 }, false).equation).toBe(null);
  });

  test("跨期、异币或退款时独立呈现区间数字，禁止套用整月等式", () => {
    const independent = { sharedCount: null, equation: null };
    expect(reconcileMonthlyFlow({ ...suite, rangeKey: "3m" }, entries, month, false)).toEqual(independent);
    expect(reconcileMonthlyFlow(suite, entries, { ...month, currency: "USD" }, false)).toEqual(independent);
    expect(reconcileMonthlyFlow(suite, [...entries, row(6, { direction: "refund" })], month, false)).toEqual(independent);
    expect(reconcileMonthlyFlow(suite, [...entries, row(6, { currency: "USD" })], month, false)).toEqual(independent);
  });
});
