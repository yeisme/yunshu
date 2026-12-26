import type { EntryRow, MonthReview, ReviewDay } from "@/mygo";
import { hasPricedData, historySummary, reviewAmount } from "./month-review";
import { formatCurrencyAmount } from "./fx";

// Print via an allowlist. Never give the canvas renderer a ledger row, source,
// user-entered category, merchant, account, note, attachment or record ID.
const categories = new Map(Object.entries({
  cat_housing: "居住", cat_food: "餐饮", cat_transport: "交通", cat_subscription: "订阅",
  cat_cloud: "云服务", cat_software: "软件", cat_shopping: "购物", cat_health: "健康",
  cat_family: "家庭", cat_other: "其他", uncategorized: "未归类",
}));
const direction = new Map(Object.entries({ income: "收入", expense: "支出", refund: "退款", transfer: "转账" }));

export type PosterSource =
  | { kind: "month"; review: MonthReview }
  | { kind: "day"; day: ReviewDay; rows: readonly EntryRow[] };

export const receiptPageSize = 96;
function printableRows(source: Extract<PosterSource, { kind: "day" }>) {
  return source.rows.filter(row => row.business_date === source.day.date && row.status !== "voided");
}

export const posterPages = (source: PosterSource) =>
  source.kind === "month" ? 1 : Math.max(1, Math.ceil(printableRows(source).length / receiptPageSize));

export function posterContent(source: PosterSource, visible: boolean, page = 0) {
  const fmt = (minor: number | null, currency = "CNY") => visible ? formatCurrencyAmount(minor, currency) : "••••";
  const t = source.kind === "day" ? source.day.totals : source.review.totals;
  const net = source.kind === "month" ? reviewAmount(source.review)
    : hasPricedData(t, source.day.covered) ? t.net_expense_minor : null;
  const header = {
    net: fmt(net), income: fmt(net == null ? null : t.income_minor),
    refund: fmt(net == null ? null : t.refund_minor), balance: fmt(net == null ? null : t.balance_minor),
    count: t.entry_count, masked: !visible,
    note: [t.missing_fx_count ? t.missing_fx_count + " 笔缺汇率" : "", t.pending_count ? t.pending_count + " 笔待确认" : ""]
      .filter(Boolean).join(" · "),
  };
  if (source.kind === "day") {
    const rows = printableRows(source);
    return { ...header, kind: "day" as const, date: source.day.date, covered: source.day.covered,
      page, pages: Math.max(1, Math.ceil(rows.length / receiptPageSize)), total: rows.length,
      rows: rows.slice(page * receiptPageSize, (page + 1) * receiptPageSize).map(row => ({
        name: categories.get(row.category_id ?? "uncategorized") ?? "其他分类",
        type: direction.get(row.direction) ?? "其他",
        amount: fmt(row.amount_minor, /^[A-Z]{3}$/.test(row.currency) ? row.currency : "—"),
        hint: row.status === "pending" ? "待确认" : row.status === "excluded" ? "不计入" : "",
      })) };
  }
  const r = source.review;
  const { active, longest } = historySummary(r);
  const grouped = new Map<string, { name: string; count: number; minor: number }>();
  for (const c of r.categories) {
    if (!c.entry_count) continue;
    const name = categories.get(c.category_id) ?? "其他分类";
    const item = grouped.get(name) ?? { name, count: 0, minor: 0 };
    item.count += c.entry_count;
    item.minor += c.amount_minor;
    grouped.set(name, item);
  }
  const ranking = [...grouped.values()].sort((a, b) => (visible ? b.minor - a.minor : b.count - a.count)
    || a.name.localeCompare(b.name, "zh-CN")).slice(0, 5);
  return { ...header, kind: "month" as const, date: r.month, active, longest, until: r.as_of.slice(0, 10),
    covered: r.coverage.covered_days,
    categories: ranking.map(c => ({ name: c.name, amount: fmt(c.minor), count: c.count })),
    days: r.days.map(day => day.state === "future" ? "future" : day.totals.entry_count || day.totals.income_count ?
      "active" : day.covered ? "empty" : "gap") };
}

export type PosterContent = ReturnType<typeof posterContent>;

/** Reserve the exact print area before fonts, illustration and blob are ready. */
export function posterSize(data: PosterContent) {
  return { width: 1080, height: data.kind === "month" ? 1440 : Math.max(1120, 1016 + data.rows.length * 84) };
}
