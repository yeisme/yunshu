import { Ledger, type DailyPoint, type LedgerTodayPayload, type MonthReview, type ReviewDay, type ReviewTotals } from "@/mygo";
import { summarizeCoverage } from "./coverage-summary";
import { money } from "./format";
import { PRIVACY_MASK_TEXT } from "./privacy";

export async function readMonthReview(month: string, signal: AbortSignal) {
  const result = await Ledger.monthReview(month);
  signal.throwIfAborted();
  if (result.month !== month) throw new Error("读取的账册月份不一致，请重试");
  return result;
}

export function reviewReadError(error: Error) {
  return /unknown method Ledger\.MonthReview/i.test(error.message)
    ? "账本服务版本较旧，更新后可查看月度账册" : "账册读取失败";
}

export function reviewCount(totals: ReviewTotals) {
  return totals.entry_count + totals.income_count + totals.pending_count + totals.missing_fx_count
    + totals.transfer_count + totals.excluded_count;
}

export function reviewDays(review: MonthReview): DailyPoint[] {
  let cumulative = 0;
  return review.days.map(({ date, state, totals }) => {
    cumulative += totals.net_expense_minor;
    return {
      business_date: date,
      amount_minor: totals.entry_count ? totals.net_expense_minor : null,
      cumulative_minor: state === "future" || state === "unavailable" ? null : cumulative,
      entry_count: totals.entry_count, state,
    };
  });
}

export function monthCoverage(review: MonthReview) {
  return summarizeCoverage({
    coverage: review.coverage, asOf: review.as_of,
    daily: review.days.map(day => ({ business_date: day.date, state: day.covered ? day.state : day.state === "future" ? "future" : "unavailable" })),
  });
}

export function hasPricedData(t: ReviewTotals, covered: boolean) {
  return t.entry_count > 0 || t.income_count > 0 || (covered && !t.missing_fx_count);
}

export function reviewAmount(review: MonthReview): number | null {
  return hasPricedData(review.totals, review.coverage.covered_days > 0) ? review.totals.net_expense_minor : null;
}

// Keep the existing text/Markdown export on the same month as the printed pages.
export function reviewAsToday(r: MonthReview): LedgerTodayPayload {
  return {
    period_label: r.month, comparison: r.comparison, categories: r.categories, daily: reviewDays(r),
    mtd: { period_label: r.month, month_start: r.month + "-01", period_end: r.as_of,
      currency: "CNY", total_minor: reviewAmount(r), entry_count: r.totals.entry_count },
    pending: { count: r.totals.pending_count, cleared: !r.totals.pending_count, amount_minor: null, items: [] },
    confirmed_count: r.totals.entry_count + r.totals.income_count,
    weekly: [], monthly_trend: [], recent_entries: [],
  };
}

export function reviewDayLabel(day: ReviewDay, masked: boolean) {
  if (day.state === "future") return "尚未到达";
  const t = day.totals;
  const amount = (n: number) => masked ? PRIVACY_MASK_TEXT : money(n);
  return [
    t.expense_minor > 0 && "支出 " + amount(t.expense_minor),
    t.income_count > 0 && "收入 " + amount(t.income_minor),
    t.refund_minor > 0 && "退款 " + amount(t.refund_minor),
    t.pending_count > 0 && `${t.pending_count} 笔待确认`,
    t.missing_fx_count > 0 && `${t.missing_fx_count} 笔缺汇率`,
    t.transfer_count > 0 && `${t.transfer_count} 笔转账`,
    t.excluded_count > 0 && `${t.excluded_count} 笔不计入`,
    !day.covered && "来源未覆盖",
  ].filter(Boolean).join(" · ") || "无收支记录";
}

export function historySummary(review: MonthReview) {
  let streak = 0, longest = 0, active = 0;
  for (const day of review.days) {
    if (day.totals.entry_count + day.totals.income_count > 0) {
      active++;
      longest = Math.max(longest, ++streak);
    } else {
      streak = 0;
    }
  }
  const peak = review.days.filter(day => day.totals.net_expense_minor > 0)
    .sort((a, b) => b.totals.net_expense_minor - a.totals.net_expense_minor)[0];
  return { active, longest, peak };
}
