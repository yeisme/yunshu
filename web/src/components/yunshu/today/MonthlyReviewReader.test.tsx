import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { buildCalendarMonthGrid } from "@/components/ui/date-picker";
import { MonthControl, shiftMonth } from "@/components/ui/month-control";
import { calendarDay, LedgerCalendarView } from "@/components/yunshu/ledger/LedgerCalendarView";
import { money, moneyLabel } from "@/lib/format";
import { historySummary, monthCoverage, reviewAmount, reviewAsToday, reviewDayLabel } from "@/lib/month-review";
import { posterContent, posterPages, receiptPageSize, type PosterSource } from "@/lib/review-poster";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { EntryRow, MonthReview, ReviewTotals } from "@/mygo";
import { monthlySheets, pageChunks } from "./ReviewSheets";
import { buildTodayMonthlyFolioMarkdown } from "./TodayMonthlyFolioDialog";

const zero: ReviewTotals = {
  expense_minor: 0, refund_minor: 0, income_minor: 0, net_expense_minor: 0, balance_minor: 0,
  entry_count: 0, income_count: 0, pending_count: 0, missing_fx_count: 0, transfer_count: 0, excluded_count: 0,
};
const totals: ReviewTotals = {
  ...zero, expense_minor: 14567, refund_minor: 1000, income_minor: 30000, net_expense_minor: 13567,
  balance_minor: 16433, entry_count: 2, income_count: 1, pending_count: 1, missing_fx_count: 1,
};
const review: MonthReview = {
  month: "2024-02", as_of: "2024-02-06T16:00:00+08:00", totals,
  coverage: { covered_days: 5, missing_ranges: [{ from: "2024-02-04", to: "2024-02-04", reason: "source_lag" }], sources: [] },
  days: Array.from({ length: 29 }, (_, i) => ({
    date: "2024-02-" + String(i + 1).padStart(2, "0"), covered: i < 6 && i !== 3,
    state: i > 5 ? "future" : i === 3 ? "unavailable" : i < 2 ? "observed" : "no_record",
    totals: i === 0 ? { ...totals, income_minor: 0, balance_minor: -13567, income_count: 0 } :
      i === 1 ? { ...zero, income_count: 1, income_minor: 30000, balance_minor: 30000 } : zero,
  })),
  categories: [{ category_id: "private-id", name: "private-category", amount_minor: 13567,
    share: 1, delta_minor: null, direction: "unknown", entry_count: 2 }],
  comparison: { state: "unavailable", current_minor: null, previous_minor: null, delta_minor: null,
    ratio: null, previous_label: "", reason: "部分支出缺少汇率", truncated: false },
};
const row: EntryRow = {
  entry_id: "private-entry", category_id: "private-id", category_name: "private-category",
  account_name: "private-account", merchant_name: "private-name", source_ref_count: 3,
  business_date: "2024-02-01", occurred_at: "2024-02-01T11:15:00+08:00", direction: "refund",
  status: "confirmed", pending_reason: "private-note", currency: "CNY", amount_minor: 1000, revision: 1,
};

describe("Month navigation and accounting", () => {
  test("six weeks at both date limits and leap days, history stops at the cutoff, forecasts continue", () => {
    for (const [y, m, n] of [[1900, 1, 31], [2024, 2, 29], [2100, 12, 31]] as const) {
      const grid = buildCalendarMonthGrid(y, m);
      expect(new Set(grid.map(cell => cell.iso)).size).toBe(42);
      expect(grid.filter(cell => cell.inCurrentMonth).length).toBe(n);
    }
    expect(shiftMonth("1900-01", -1)).toBe("1900-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2100-12", 1)).toBe("2100-12");
    const nav = (future: boolean) => renderToStaticMarkup(
      <MonthControl month="2024-02" current="2024-02" allowFuture={future} onChange={() => {}} />,
    );
    expect(/aria-label="下一个月"[^>]*disabled/.test(nav(false))).toBe(true);
    expect(/aria-label="下一个月"[^>]*disabled/.test(nav(true))).toBe(false);
  });

  test("counts pending, unpriced and income rows separately, subtracts refunds and preserves coverage", () => {
    expect(reviewAmount(review)).toBe(13567);
    expect(reviewAsToday(review).mtd.entry_count).toBe(2);
    expect(reviewAsToday(review).pending.count).toBe(1);
    expect(reviewAsToday(review).daily[3]?.cumulative_minor).toBe(null);
    expect(reviewAsToday(review).daily[6]?.cumulative_minor).toBe(null);
    expect(monthCoverage(review).month).toEqual({ covered: 5, elapsed: 6, gaps: 1, ratio: 5 / 6 });
    expect(historySummary(review)).toEqual({ active: 2, longest: 2, peak: review.days[0] });
    const day = review.days[0]!;
    expect(calendarDay(day).count).toBe(4);
    expect(reviewDayLabel(day, false).includes("退款 ¥10.00")).toBe(true);
    expect(reviewDayLabel(day, true).includes("¥")).toBe(false);
    expect(reviewDayLabel(review.days[6]!, false)).toBe("尚未到达");
    const html = renderToStaticMarkup(<LedgerCalendarView review={review} month={review.month} days={review.days.map(calendarDay)}
      onSelectDate={() => {}} today="2024-02-06" />);
    for (const word of ["¥135.67", "¥300.00", "¥164.33", "1 笔缺汇率", "4 天"]) expect(html.includes(word)).toBe(true);
    expect(html.match(/data-cal-date="[^"]+" tabindex="0"/g)?.length).toBe(1);
  });

  test("an unpriced month or an uncovered one cannot become a zero spend month", () => {
    const unpriced = { ...review, totals: { ...zero, missing_fx_count: 1 } };
    expect(reviewAmount(unpriced)).toBe(null);
    expect(reviewAmount({ ...review, totals: zero, coverage: { ...review.coverage, covered_days: 0 } })).toBe(null);
    expect(reviewAmount({ ...review, totals: zero })).toBe(0);
    expect(posterContent({ kind: "month", review: unpriced }, true).net).toBe("—");
  });

  test("copied statement uses the selected month and respects the same mask as the printed totals", () => {
    const copy = (masked: boolean) => buildTodayMonthlyFolioMarkdown({
      state: "partial", asOf: review.as_of, data: reviewAsToday(review), coverageSummary: monthCoverage(review), totals, masked,
    });
    const visible = copy(false);
    expect(visible.meta.issue).toBe("2024-02");
    for (const word of ["¥135.67", "¥10.00", "¥164.33", "1 笔缺少汇率", "1 笔待核对"]) {
      expect(visible.markdown.includes(word)).toBe(true);
    }
    expect(copy(true).markdown.includes("¥")).toBe(false);
    expect((copy(true).meta.summary ?? "").includes("¥")).toBe(false);
  });
});

describe("Printed pages and share images", () => {
  test("balances whole rows, preserves order, and yields an even number of sheets at any size", () => {
    const items = Array.from({ length: 49 }, (_, i) => i);
    for (const capacity of [1, 4, 6, 12, Infinity]) {
      const chunks = pageChunks(items, capacity);
      expect(chunks.flat()).toEqual(items);
      const sizes = chunks.map(c => c.length);
      expect(Math.max(...sizes) <= capacity).toBe(true);
      expect(Math.max(...sizes) - Math.min(...sizes) <= 1).toBe(true);
    }
    const categories = items.map(i => ({ ...review.categories[0]!, category_id: String(i), name: "第" + i + "类" }));
    for (const medium of ["book", "eink", "scroll"] as const) {
      const pages = monthlySheets({ review: { ...review, categories }, summary: monthCoverage(review), masked: true,
        budgetError: false, onInspect() {}, onSave() {}, lastAmount: { current: null } }, { width: 300, height: 445, medium });
      expect(pages.length % 2).toBe(0);
      expect(new Set(pages.map(p => p.id)).size).toBe(pages.length);
      const html = renderToStaticMarkup(<ThemeProvider><PrivacyProvider>
        {pages.map(p => <div key={p.id}>{p.body}</div>)}
      </PrivacyProvider></ThemeProvider>);
      expect(html.match(/第\d+类/g)?.length).toBe(items.length);
      expect(html.includes("¥")).toBe(false);
      expect(html.includes("收支结算单")).toBe(true);
      expect(html.includes("核对与归档")).toBe(true);
      expect(/data-print-heat="[1-4]"/.test(html)).toBe(false);
    }
  });

  test("only safe names enter either canvas, even with explicit amounts, without merchant or account metadata", () => {
    const day = review.days[0]!;
    const sources: PosterSource[] = [{ kind: "day", day, rows: [row] }, { kind: "month", review }];
    for (const source of sources) {
      const visible = posterContent(source, true);
      const hidden = posterContent(source, false);
      for (const image of [hidden, visible]) {
        expect(JSON.stringify(image).includes("private-")).toBe(false);
        expect(JSON.stringify(image).includes("其他分类")).toBe(true);
      }
      expect(visible.net).toBe("¥135.67");
      expect(hidden.net).toBe("••••");
      expect(/¥|13567|14567|16433|30000/.test(JSON.stringify(hidden))).toBe(false);
    }
  });

  test("cards, chart labels and printed receipts use the original currency precision", () => {
    const source: PosterSource = { kind: "day", day: review.days[0]!, rows: [
      { ...row, amount_minor: 12500, currency: "JPY" },
      { ...row, amount_minor: 1200, currency: "BHD" },
    ] };
    const visible = posterContent(source, true);
    const hidden = posterContent(source, false);
    if (visible.kind !== "day" || hidden.kind !== "day") throw Error("Expected day receipts");
    expect(visible.rows.map(r => r.amount)).toEqual(["JPY 12,500", "BHD 1.200"]);
    expect(hidden.rows.map(r => r.amount)).toEqual(["••••", "••••"]);
    expect(money(12500, "JPY")).toBe("JPY 12,500");
    expect(money(-12500, "JPY", {whole: true})).toBe("−JPY 12,500");
    expect(moneyLabel(1200, "BHD")).toBe("BHD 1.200");
    expect(moneyLabel(2000, "BHD")).toBe("BHD 2");
  });

  test("long receipts paginate all matching rows once, omit voided rows and foreign dates", () => {
    const rows = Array.from({ length: receiptPageSize }, (_, i) => ({ ...row, entry_id: String(i) }));
    const source: PosterSource = { kind: "day", day: review.days[0]!, rows: [
      { ...row, status: "voided" }, ...rows, { ...row, business_date: "2024-01-31" },
      { ...row, category_id: "cat_food", status: "pending", amount_minor: 577, currency: "USD" },
    ] };
    expect(posterPages(source)).toBe(2);
    const page = posterContent(source, true, 1);
    if (page.kind !== "day") throw new Error("Expected a day receipt");
    expect(page.total).toBe(receiptPageSize + 1);
    expect(page.rows).toEqual([{ name: "餐饮", hint: "待确认", type: "退款", amount: "USD 5.77" }]);
    expect(posterPages({ ...source, rows: [] })).toBe(1);
  });
});
