import type { ManagedCategory } from "@/lib/categories";
import { deriveCategoryAnalyticsSuite } from "@/lib/derive/category-analytics";
import { dailyWindow, merchantCompare } from "@/lib/derive/ledger";
import { addDays } from "@/lib/format";
import type { EntryRow, NetWorthPoint, Source } from "@/mygo";

const end = "2026-11-30";
const start = addDays(end, -179);
const sources: Source[] = [
  {
    source_id: "statement",
    name: "账户对账单",
    source_type: "bank",
    last_success_at: end,
    coverage_start: start,
    coverage_end: end,
    status: "active",
  },
];

function entry(
  date: string,
  merchant: string,
  category: string,
  minor: number,
  direction = "expense",
): EntryRow {
  return {
    entry_id: date + "/" + merchant,
    business_date: date,
    occurred_at: date + "T12:00:00+08:00",
    merchant_name: merchant,
    category_id: category,
    category_name: category,
    account_name: "工资卡",
    amount_minor: minor,
    currency: "CNY",
    direction,
    status: "confirmed",
    pending_reason: null,
    source_ref_count: 1,
    revision: 1,
  };
}
const merchants = [
  ["盒马鲜生", "生鲜采买", 8300],
  ["社区面馆", "日常餐饮", 2600],
  ["地铁出行", "交通", 400],
  ["瑞幸咖啡", "日常餐饮", 1800],
  ["京东超市", "生活用品", 9200],
  ["独立书店", "书籍", 4900],
  ["全家便利店", "日常餐饮", 2100],
  ["社区食堂", "日常餐饮", 2300],
] as const;
const entries = Array.from({ length: 180 }, (_, i) => {
  const date = addDays(start, i);
  if (date.endsWith("-05")) return entry(date, "房屋租赁", "固定居住", 380000);
  const [name, category, base] = merchants[(i * 5 + Math.floor(i / 7)) % merchants.length]!;
  return entry(date, name, category, base + ((i * 193) % 1300));
});
export const ledger = dailyWindow(entries, sources, end, 90);
export const merchantTotals = merchantCompare(entries, sources, end, 90, 8);
const categories: ManagedCategory[] = [...new Set(entries.map((row) => row.category_name))].map(
  (name, i) => ({
    category_id: name,
    name,
    kind: "expense",
    is_system: true,
    sort_order: i,
    status: "active",
    revision: 1,
    icon_key: ["utensils", "shopping-bag", "train", "book", "house"][i % 5]!,
  }),
);
export const categorySuite = deriveCategoryAnalyticsSuite({
  rows: entries,
  categories,
  sources,
  asOf: end,
  rangeKey: "3m",
  direction: "expense",
});
export const monthlyFlow = [
  entry("2026-11-01", "薪资入账", "工资", 1680000, "income"),
  entry("2026-11-16", "设计稿款", "副业收入", 240000, "income"),
  entry("2026-11-05", "房屋租赁", "固定居住", 380000),
  entry("2026-11-30", "餐费合计", "日常餐饮", 284600),
  entry("2026-11-18", "软件订阅", "订阅工具", 15800),
  entry("2026-11-28", "基金定投", "储蓄与投资", 500000),
];
export const netWorth: NetWorthPoint[] = Array.from({ length: 12 }, (_, i) => {
  const equity = 5430000 + i * 157000 + Math.round(Math.sin(i * 1.4) * 364000);
  const cash = 6030000 + i * 194000;
  const assets = cash + equity;
  const liabilities = 1730000 - i * 80000;
  return {
    d: addDays(`2026-${String(i + 1).padStart(2, "0")}-01`, -1),
    nw_minor: assets - liabilities,
    assets_minor: assets,
    liabilities_minor: liabilities,
    cash_minor: cash,
    fixed_minor: 0,
    equity_minor: equity,
    locked_minor: 0,
    self_use_minor: 0,
    flags: [],
  };
});

// README.md, 50,000-row SQLite run. The forecast query has no before measurement.
export const benchmarks = [
  ["金额筛选（>500）", "848.34", "0.75", "0.56", "1,526×"],
  ["搜索「阿里云」", "89.64", "1.03", "0.60", "148.4×"],
  ["搜索「星巴克」", "70.28", "1.79", "0.84", "83.4×"],
  ["月历聚合（30 天）", "48.82", "0.69", "0.79", "71.4×"],
  ["已确认流水（200 页）", "15,823", "713", "670.6", "23.6×"],
  ["订阅扣费预测", "—", "0.102", "0.038", "新增直查"],
] as const;
