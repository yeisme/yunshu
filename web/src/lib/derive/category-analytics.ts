// 分类图表按原币最小单位汇总。
// - 所有金额严格以最小整数单位（minor）计算，绝不出现浮点金额误差
// - 只将 status === "confirmed" 计入已确认总额；pending 单列不计入；voided / excluded 永远不计入
// - 来源未覆盖的月份或对照区间严格标记为 gap / null（显示「—」与斜线纹理），绝不补 0 伪造趋势
import { cashFlowCurrencies, flowCurrency } from "@/lib/cashflow-sankey";
import type { EntryRow, Source } from "@/mygo";
import type { CategoryGroupTag, CategoryKind, ManagedCategory } from "@/lib/categories";
import { addDays, addMonths, money, percent } from "@/lib/format";

export type CategoryRangeKey = "mtd" | "3m" | "6m" | "12m" | "all";
export type CategoryDirectionFilter = "expense" | "income";

export const CATEGORY_RANGE_OPTIONS: readonly { key: CategoryRangeKey; label: string; shortLabel: string }[] = [
  { key: "mtd", label: "本月至今", shortLabel: "本月" },
  { key: "3m", label: "近 3 个月", shortLabel: "近 3 月" },
  { key: "6m", label: "近 6 个月", shortLabel: "近 6 月" },
  { key: "12m", label: "近 12 个月", shortLabel: "近 12 月" },
  { key: "all", label: "全部区间", shortLabel: "全部" },
] as const;

export const UNCATEGORIZED_ID = "uncategorized";

export interface CategoryMerchantItem {
  merchant: string;
  amountMinor: number;
  count: number;
  share: number;
}

export interface CategoryBreakdownItem {
  categoryId: string;
  name: string;
  kind: CategoryKind;
  isSystem: boolean;
  status: "active" | "archived";
  iconKey: string;
  groupTag: CategoryGroupTag | null;
  sortOrder: number;
  amountMinor: number;
  share: number | null;
  cumulativeShare: number | null;
  entryCount: number;
  avgTicketMinor: number | null;
  maxTicketMinor: number | null;
  pendingCount: number;
  pendingMinor: number;
  /** null 表示前期无来源覆盖或不在可比区间，不可比 ≠ 0 */
  prevMinor: number | null;
  deltaMinor: number | null;
  deltaRatio: number | null;
  deltaDirection: "up" | "down" | "flat" | "unknown";
  /** 当前最新月（asOf 所在月）的已确认金额与用户设置的月度参考上限 */
  currentMonthMinor: number;
  monthlyBudgetMinor: number | null;
  budgetUsageRatio: number | null;
  distinctMerchantCount: number;
  top1MerchantShare: number | null;
  top3MerchantShare: number | null;
  topMerchants: CategoryMerchantItem[];
}

export interface CategoryMonthPoint {
  month: string; // YYYY-MM
  label: string; // e.g. "11 月"
  covered: boolean;
  /** null 表示该月无来源覆盖（缺口，绝不补 0） */
  totalMinor: number | null;
  byCategory: Record<string, number>;
  entryCount: number;
}

export interface WeekdayHeatmapCell {
  weekdayIndex: number; // 0 = 周一 ... 6 = 周日
  weekdayLabel: string;
  amountMinor: number;
  count: number;
  /** 占该分类在当前区间总额的比例 */
  rowRatio: number;
  /** 占全表单格最大金额的比例（用于全局金额视角密度阶梯） */
  heatLevel: 0 | 1 | 2 | 3 | 4;
  /** 占该分类自身最高星期单格的比例（用于行内分布视角密度阶梯，消除房租等大类压扁效应） */
  rowHeatLevel: 0 | 1 | 2 | 3 | 4;
  entries: EntryRow[];
}

export interface WeekdayHeatmapRow {
  categoryId: string;
  name: string;
  iconKey: string;
  totalMinor: number;
  weekendMinor: number;
  weekendRatio: number | null;
  cells: WeekdayHeatmapCell[];
}

export type QuadrantKey = "high_freq_high_ticket" | "low_freq_high_ticket" | "high_freq_low_ticket" | "low_freq_low_ticket";

export interface CategoryScatterPoint {
  categoryId: string;
  name: string;
  iconKey: string;
  entryCount: number;
  avgTicketMinor: number;
  totalMinor: number;
  share: number;
  quadrant: QuadrantKey;
  quadrantLabel: string;
}

/** 同期增减归因单行（用于发散变动条形图） */
export interface CategoryDeltaAttributionItem {
  categoryId: string;
  name: string;
  iconKey: string;
  currentMinor: number;
  prevMinor: number;
  deltaMinor: number;
  deltaRatio: number | null;
  entryCount: number;
}

export type StabilityTier = "rigid" | "moderate" | "elastic" | "unknown";

/** 分类月度稳定性与预算参照（跨已覆盖月份的极差、月均、最新月与变异系数） */
export interface CategoryStabilityItem {
  categoryId: string;
  name: string;
  iconKey: string;
  groupTag: CategoryGroupTag | null;
  coveredMonths: number;
  activeMonths: number;
  minMinor: number | null;
  maxMinor: number | null;
  avgMinor: number | null;
  latestMinor: number | null;
  latestCovered: boolean;
  /** 变异系数 (stddev / mean)；少于 3 个覆盖月或均值为 0 时为 null */
  cv: number | null;
  tier: StabilityTier;
  tierLabel: string;
  monthlyBudgetMinor: number | null;
  budgetRatio: number | null;
  series: Array<{
    month: string;
    label: string;
    covered: boolean;
    amountMinor: number | null;
  }>;
}

export type MerchantConcentrationTier = "single_dominant" | "oligopoly" | "dispersed";

/** 分类 × 商户集中度分析行 */
export interface CategoryMerchantConcentrationItem {
  categoryId: string;
  name: string;
  iconKey: string;
  totalMinor: number;
  entryCount: number;
  distinctMerchants: number;
  top1Name: string;
  top1Minor: number;
  top1Share: number;
  top2to3Share: number;
  tailShare: number;
  tier: MerchantConcentrationTier;
  tierLabel: string;
  topMerchants: CategoryMerchantItem[];
}

export interface CategoryAnalyticsSuite {
  rangeKey: CategoryRangeKey;
  rangeLabel: string;
  from: string;
  to: string;
  prevFrom: string | null;
  prevTo: string | null;
  prevComparable: boolean;
  direction: CategoryDirectionFilter;
  currency: string;
  totalConfirmedMinor: number;
  confirmedCount: number;
  pendingCount: number;
  pendingMinor: number;
  prevTotalMinor: number | null;
  totalDeltaMinor: number | null;
  totalDeltaRatio: number | null;
  uncategorizedMinor: number;
  uncategorizedCount: number;
  categorizedRatio: number | null;
  activeCategoryCount: number;
  totalManagedCount: number;
  top3Share: number | null;
  top3Names: string[];
  /** Pareto 达到 80% 所需的分类数 */
  pareto80Count: number | null;
  /** 赫芬达尔指数 (0..10000)，越高说明支出越集中 */
  concentrationIndex: number | null;
  breakdown: CategoryBreakdownItem[];
  deltaBreakdown: {
    comparable: boolean;
    netDeltaMinor: number | null;
    totalIncreaseMinor: number;
    totalDecreaseMinor: number;
    items: CategoryDeltaAttributionItem[];
  };
  monthlyTrend: {
    months: CategoryMonthPoint[];
    topCategoryIds: string[];
    topCategoryNames: Record<string, string>;
    allActiveCategoryIds: string[];
    allActiveCategoryNames: Record<string, string>;
    coveredMonthAvgMinor: number | null;
    hasOtherBucket: boolean;
    hasUncategorized: boolean;
    hasGapMonth: boolean;
  };
  weekdayHeatmap: {
    weekdayLabels: readonly string[];
    rows: WeekdayHeatmapRow[];
    maxCellMinor: number;
    weekdayTotals: number[];
  };
  scatter: {
    points: CategoryScatterPoint[];
    medianCount: number | null;
    medianAvgTicketMinor: number | null;
  };
  stability: {
    coveredMonthCount: number;
    latestMonth: string;
    items: CategoryStabilityItem[];
  };
  merchantConcentration: {
    items: CategoryMerchantConcentrationItem[];
  };
  uncategorizedEntries: EntryRow[];
}

export interface CategoryDrilldownAnalytics {
  categoryId: string;
  name: string;
  iconKey: string;
  kind: CategoryKind;
  groupTag: CategoryGroupTag | null;
  status: "active" | "archived";
  isSystem: boolean;
  revision: number;
  rangeLabel: string;
  amountMinor: number;
  share: number | null;
  rank: number | null;
  totalRankedCategories: number;
  entryCount: number;
  avgTicketMinor: number | null;
  maxEntry: EntryRow | null;
  prevMinor: number | null;
  deltaMinor: number | null;
  deltaRatio: number | null;
  pendingCount: number;
  pendingMinor: number;
  currentMonthMinor: number;
  monthlyBudgetMinor: number | null;
  budgetUsageRatio: number | null;
  cv: number | null;
  stabilityTier: StabilityTier;
  distinctMerchantCount: number;
  monthlySeries: Array<{
    month: string;
    label: string;
    covered: boolean;
    amountMinor: number | null;
    entryCount: number;
  }>;
  monthlyAvgMinor: number | null;
  topMerchants: CategoryMerchantItem[];
  weekdayShares: Array<{ label: string; amountMinor: number; ratio: number }>;
  weekendRatio: number | null;
  recentEntries: EntryRow[];
  signals: Array<{
    id: string;
    tone: "warning" | "positive" | "info" | "neutral";
    title: string;
    detail: string;
  }>;
}

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;

const QUADRANT_LABELS: Record<QuadrantKey, string> = {
  high_freq_high_ticket: "高频大额 · 重点管控",
  low_freq_high_ticket: "低频大额 · 刚性/大件",
  high_freq_low_ticket: "高频小额 · 习惯积少成多",
  low_freq_low_ticket: "低频小额 · 偶发消费",
};

const STABILITY_LABELS: Record<StabilityTier, string> = {
  rigid: "刚性稳定",
  moderate: "中度波动",
  elastic: "高度弹性",
  unknown: "样本不足",
};

const CONCENTRATION_LABELS: Record<MerchantConcentrationTier, string> = {
  single_dominant: "单一商户主导",
  oligopoly: "头部集中",
  dispersed: "商户分散",
};

function computeCv(values: readonly number[]): { cv: number | null; tier: StabilityTier } {
  if (values.length < 3) return { cv: null, tier: "unknown" };
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  if (mean <= 0) return { cv: null, tier: "unknown" };
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;
  const cv = Math.sqrt(variance) / mean;
  const tier: StabilityTier = cv < 0.15 ? "rigid" : cv < 0.45 ? "moderate" : "elastic";
  return { cv, tier };
}

export function ratioToHeatLevel(amountMinor: number, maxMinor: number): 0 | 1 | 2 | 3 | 4 {
  if (amountMinor <= 0 || maxMinor <= 0) return 0;
  const ratio = amountMinor / maxMinor;
  if (ratio <= 0.22) return 1;
  if (ratio <= 0.48) return 2;
  if (ratio <= 0.78) return 3;
  return 4;
}

function monthStartOf(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

function monthEndOf(ym: string): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(lastDay).padStart(2, "0")}`;
}

function listMonthsBack(asOfYmd: string, count: number): string[] {
  const out: string[] = [];
  const baseFirst = `${asOfYmd.slice(0, 7)}-01`;
  for (let i = count - 1; i >= 0; i--) {
    out.push(addMonths(baseFirst, -i, 1).slice(0, 7));
  }
  return out;
}

function formatMonthTick(ym: string): string {
  const m = Number(ym.slice(5, 7));
  return m === 1 ? `${ym.slice(2, 4)}/1月` : `${m}月`;
}

/** 0=周一 .. 6=周日（严格按业务日 UTC 解析，避免本地时区漂移） */
function weekdayMonZero(ymd: string): number {
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(5, 7));
  const d = Number(ymd.slice(8, 10));
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  return (dow + 6) % 7;
}

function matchesDirection(row: EntryRow, direction: CategoryDirectionFilter): boolean {
  if (direction === "expense") return row.direction === "expense";
  return row.direction === "income";
}

function isRangeCoveredBySources(
  from: string,
  to: string,
  sources: readonly Source[],
  loadedFrom: string | null,
  confirmedRowsInSpan: number,
): boolean {
  if (confirmedRowsInSpan > 0) return true;
  if (loadedFrom && to < loadedFrom) return false;
  return sources.some(
    (s) =>
      s.coverage_start != null &&
      s.coverage_end != null &&
      s.coverage_start <= to &&
      s.coverage_end >= from,
  );
}

function resolvePeriodBounds(
  rangeKey: CategoryRangeKey,
  asOf: string,
  rows: readonly EntryRow[],
): {
  from: string;
  to: string;
  prevFrom: string | null;
  prevTo: string | null;
  rangeLabel: string;
  trendMonths: number;
} {
  const to = asOf;
  if (rangeKey === "mtd") {
    const from = monthStartOf(asOf);
    const prevStart = addMonths(from, -1, 1);
    const prevEnd = addMonths(asOf, -1);
    return {
      from,
      to,
      prevFrom: prevStart,
      prevTo: prevEnd,
      rangeLabel: `${from.slice(5)} 至 ${to.slice(5)}（本月至今）`,
      trendMonths: 6,
    };
  }
  if (rangeKey === "3m" || rangeKey === "6m" || rangeKey === "12m") {
    const n = rangeKey === "3m" ? 3 : rangeKey === "6m" ? 6 : 12;
    const from = addMonths(monthStartOf(asOf), -(n - 1), 1);
    const prevTo = addDays(from, -1);
    const prevFrom = addMonths(from, -n, 1);
    return {
      from,
      to,
      prevFrom,
      prevTo,
      rangeLabel: `${from.slice(0, 7)} 至 ${to.slice(0, 7)}（近 ${n} 个月）`,
      trendMonths: n === 12 ? 12 : 6,
    };
  }
  const dates = rows
    .filter((r) => r.status !== "voided")
    .map((r) => r.business_date)
    .filter(Boolean)
    .sort();
  const earliest = dates[0] ?? monthStartOf(asOf);
  return {
    from: earliest,
    to,
    prevFrom: null,
    prevTo: null,
    rangeLabel: `${earliest} 至 ${to}（全部区间）`,
    trendMonths: 12,
  };
}

function medianOf(sortedNums: readonly number[]): number | null {
  if (sortedNums.length === 0) return null;
  const mid = Math.floor(sortedNums.length / 2);
  if (sortedNums.length % 2 === 1) return sortedNums[mid] ?? null;
  const lo = sortedNums[mid - 1];
  const hi = sortedNums[mid];
  if (lo == null || hi == null) return null;
  return Math.round((lo + hi) / 2);
}

/** Choose one original currency for the comparison periods, the figures,
 * and their drill-downs. Keep all in-range rows for the currency selector. */
export function categoryCurrencyScope(rows: EntryRow[], categories: ManagedCategory[],
  range: CategoryRangeKey, asOf: string, preferred: string) {
  const bounds = resolvePeriodBounds(range, asOf, rows);
  const inRange = rows.filter(r => r.business_date >= bounds.from && r.business_date <= bounds.to);
  const available = cashFlowCurrencies(inRange);
  const pending = inRange.find(row => row.status === "pending");
  const currency = available.includes(preferred) ? preferred : available[0] ?? (pending ? flowCurrency(pending) : "CNY");
  return {
    inRange, currency,
    rows: rows.filter(row => flowCurrency(row) === currency),
    // Category budgets are denominated in CNY, never in a selected foreign currency.
    categories: currency === "CNY" ? categories : categories.map(category => ({
      ...category, monthly_budget_minor: null,
    })),
  };
}

/**
 * 一次派生完整分类分析工作台所需的全部指标与 6 类图表数据。
 */
export function deriveCategoryAnalyticsSuite(params: {
  rows: EntryRow[];
  currency?: string;
  categories: ManagedCategory[];
  sources: Source[];
  asOf: string;
  rangeKey: CategoryRangeKey;
  direction: CategoryDirectionFilter;
  loadedFrom?: string | null;
}): CategoryAnalyticsSuite {
  const { rows, categories, sources, asOf, rangeKey, direction, loadedFrom = null } = params;
  const bounds = resolvePeriodBounds(rangeKey, asOf, rows);
  const catMap = new Map(categories.map((c) => [c.category_id, c]));
  const managedForDirection = categories.filter((c) => c.kind === direction);

  const scopedRows = rows.filter((r) => r.status !== "voided" && matchesDirection(r, direction));
  const inRangeRows = scopedRows.filter((r) => r.business_date >= bounds.from && r.business_date <= bounds.to);
  const confirmedInRange = inRangeRows.filter((r) => r.status === "confirmed");
  const pendingInRange = inRangeRows.filter((r) => r.status === "pending");

  const prevConfirmedRows =
    bounds.prevFrom && bounds.prevTo
      ? scopedRows.filter(
          (r) =>
            r.status === "confirmed" &&
            r.business_date >= bounds.prevFrom! &&
            r.business_date <= bounds.prevTo!,
        )
      : [];

  const prevComparable = Boolean(
    bounds.prevFrom &&
      bounds.prevTo &&
      isRangeCoveredBySources(bounds.prevFrom, bounds.prevTo, sources, loadedFrom, prevConfirmedRows.length),
  );

  // 按分类归集本期已确认 / 待确认 / 前期已确认
  interface Acc {
    categoryId: string;
    confirmedMinor: number;
    confirmedCount: number;
    maxTicketMinor: number;
    pendingMinor: number;
    pendingCount: number;
    prevMinor: number;
    merchants: Map<string, { amountMinor: number; count: number }>;
  }

  const accMap = new Map<string, Acc>();
  const ensureAcc = (catId: string): Acc => {
    let acc = accMap.get(catId);
    if (!acc) {
      acc = {
        categoryId: catId,
        confirmedMinor: 0,
        confirmedCount: 0,
        maxTicketMinor: 0,
        pendingMinor: 0,
        pendingCount: 0,
        prevMinor: 0,
        merchants: new Map(),
      };
      accMap.set(catId, acc);
    }
    return acc;
  };

  let totalConfirmedMinor = 0;
  let pendingMinor = 0;
  let uncategorizedMinor = 0;
  let uncategorizedCount = 0;

  for (const r of confirmedInRange) {
    const cid = r.category_id ?? UNCATEGORIZED_ID;
    const amt = Math.trunc(r.amount_minor);
    const acc = ensureAcc(cid);
    acc.confirmedMinor += amt;
    acc.confirmedCount += 1;
    if (amt > acc.maxTicketMinor) acc.maxTicketMinor = amt;
    totalConfirmedMinor += amt;
    if (cid === UNCATEGORIZED_ID) {
      uncategorizedMinor += amt;
      uncategorizedCount += 1;
    }
    const mName = (r.merchant_name ?? "").trim() || "未知商户";
    const prevM = acc.merchants.get(mName) ?? { amountMinor: 0, count: 0 };
    prevM.amountMinor += amt;
    prevM.count += 1;
    acc.merchants.set(mName, prevM);
  }

  for (const r of pendingInRange) {
    const cid = r.category_id ?? UNCATEGORIZED_ID;
    const amt = Math.trunc(r.amount_minor);
    const acc = ensureAcc(cid);
    acc.pendingMinor += amt;
    acc.pendingCount += 1;
    pendingMinor += amt;
  }

  let prevTotalMinorRaw = 0;
  if (prevComparable) {
    for (const r of prevConfirmedRows) {
      const cid = r.category_id ?? UNCATEGORIZED_ID;
      const amt = Math.trunc(r.amount_minor);
      const acc = ensureAcc(cid);
      acc.prevMinor += amt;
      prevTotalMinorRaw += amt;
    }
  }

  // 最新月（asOf 所在月）单分类已确认金额，供预算参照与稳定性指标共用
  const latestMonthYm = asOf.slice(0, 7);
  const currentMonthByCat = new Map<string, number>();
  for (const r of scopedRows) {
    if (r.status !== "confirmed" || r.business_date.slice(0, 7) !== latestMonthYm) continue;
    const cid = r.category_id ?? UNCATEGORIZED_ID;
    currentMonthByCat.set(cid, (currentMonthByCat.get(cid) ?? 0) + Math.trunc(r.amount_minor));
  }

  // 生成已排序分类明细
  const rawItems: CategoryBreakdownItem[] = [];
  for (const acc of accMap.values()) {
    if (acc.confirmedMinor === 0 && acc.pendingMinor === 0 && acc.prevMinor === 0) continue;

    const meta = catMap.get(acc.categoryId);
    const isUncat = acc.categoryId === UNCATEGORIZED_ID;
    const share = totalConfirmedMinor > 0 ? acc.confirmedMinor / totalConfirmedMinor : null;
    const prevVal = prevComparable ? acc.prevMinor : null;
    const deltaMinor = prevVal != null ? acc.confirmedMinor - prevVal : null;
    const deltaRatio = prevVal != null && prevVal > 0 ? (acc.confirmedMinor - prevVal) / prevVal : null;
    const deltaDirection: CategoryBreakdownItem["deltaDirection"] =
      deltaMinor == null ? "unknown" : deltaMinor > 0 ? "up" : deltaMinor < 0 ? "down" : "flat";

    const sortedMerchants = [...acc.merchants.entries()].sort((a, b) =>
      b[1].amountMinor !== a[1].amountMinor
        ? b[1].amountMinor - a[1].amountMinor
        : a[0].localeCompare(b[0], "zh-CN"),
    );

    const topMerchants: CategoryMerchantItem[] = sortedMerchants.slice(0, 5).map(([merchant, stats]) => ({
      merchant,
      amountMinor: stats.amountMinor,
      count: stats.count,
      share: acc.confirmedMinor > 0 ? stats.amountMinor / acc.confirmedMinor : 0,
    }));

    const top1Minor = sortedMerchants[0]?.[1].amountMinor ?? 0;
    const top3MinorM = sortedMerchants.slice(0, 3).reduce((s, x) => s + x[1].amountMinor, 0);
    const currentMonthMinor = currentMonthByCat.get(acc.categoryId) ?? 0;
    const monthlyBudgetMinor = isUncat ? null : (meta?.monthly_budget_minor ?? null);
    const budgetUsageRatio =
      monthlyBudgetMinor != null && monthlyBudgetMinor > 0
        ? currentMonthMinor / monthlyBudgetMinor
        : null;

    rawItems.push({
      categoryId: acc.categoryId,
      name: isUncat ? "未归类" : (meta?.name ?? acc.categoryId),
      kind: isUncat ? direction : (meta?.kind ?? direction),
      isSystem: isUncat ? false : (meta?.is_system ?? false),
      status: isUncat ? "active" : (meta?.status ?? "active"),
      iconKey: isUncat ? "uncategorized" : (meta?.icon_key ?? "other"),
      groupTag: isUncat ? null : (meta?.group_tag ?? null),
      sortOrder: isUncat ? 9999 : (meta?.sort_order ?? 999),
      amountMinor: acc.confirmedMinor,
      share,
      cumulativeShare: null,
      entryCount: acc.confirmedCount,
      avgTicketMinor: acc.confirmedCount > 0 ? Math.round(acc.confirmedMinor / acc.confirmedCount) : null,
      maxTicketMinor: acc.confirmedCount > 0 ? acc.maxTicketMinor : null,
      pendingCount: acc.pendingCount,
      pendingMinor: acc.pendingMinor,
      prevMinor: prevVal,
      deltaMinor,
      deltaRatio,
      deltaDirection,
      currentMonthMinor,
      monthlyBudgetMinor,
      budgetUsageRatio,
      distinctMerchantCount: sortedMerchants.length,
      top1MerchantShare: acc.confirmedMinor > 0 && sortedMerchants.length > 0 ? top1Minor / acc.confirmedMinor : null,
      top3MerchantShare: acc.confirmedMinor > 0 && sortedMerchants.length > 0 ? top3MinorM / acc.confirmedMinor : null,
      topMerchants,
    });
  }

  rawItems.sort((a, b) => {
    if (b.amountMinor !== a.amountMinor) return b.amountMinor - a.amountMinor;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name, "zh-CN");
  });

  // ---- 同期增减归因（发散条形图用，只保留有差额的分类，按绝对差额降序） ----
  const deltaItems: CategoryDeltaAttributionItem[] = prevComparable
    ? rawItems
        .filter((i) => i.deltaMinor != null && i.deltaMinor !== 0)
        .map((i) => ({
          categoryId: i.categoryId,
          name: i.name,
          iconKey: i.iconKey,
          currentMinor: i.amountMinor,
          prevMinor: i.prevMinor ?? 0,
          deltaMinor: i.deltaMinor!,
          deltaRatio: i.deltaRatio,
          entryCount: i.entryCount,
        }))
        .sort((a, b) => Math.abs(b.deltaMinor) - Math.abs(a.deltaMinor))
    : [];
  const totalIncreaseMinor = deltaItems.filter((d) => d.deltaMinor > 0).reduce((s, d) => s + d.deltaMinor, 0);
  const totalDecreaseMinor = deltaItems.filter((d) => d.deltaMinor < 0).reduce((s, d) => s + d.deltaMinor, 0);

  // 帕累托累计占比 + 集中度指标
  let runningMinor = 0;
  let pareto80Count: number | null = null;
  let hhiSum = 0;
  const activeWithSpend = rawItems.filter((item) => item.amountMinor > 0);
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i]!;
    if (totalConfirmedMinor > 0 && item.amountMinor > 0) {
      runningMinor += item.amountMinor;
      item.cumulativeShare = runningMinor / totalConfirmedMinor;
      if (pareto80Count == null && item.cumulativeShare >= 0.8) {
        pareto80Count = i + 1;
      }
      const s = item.amountMinor / totalConfirmedMinor;
      hhiSum += s * s;
    }
  }
  if (pareto80Count == null && activeWithSpend.length > 0) {
    pareto80Count = activeWithSpend.length;
  }

  const top3Items = activeWithSpend.slice(0, 3);
  const top3Minor = top3Items.reduce((s, x) => s + x.amountMinor, 0);
  const top3Share = totalConfirmedMinor > 0 ? top3Minor / totalConfirmedMinor : null;
  const concentrationIndex = totalConfirmedMinor > 0 ? Math.round(hhiSum * 10000) : null;
  const categorizedRatio =
    totalConfirmedMinor > 0 ? (totalConfirmedMinor - uncategorizedMinor) / totalConfirmedMinor : null;

  const prevTotalMinor = prevComparable ? prevTotalMinorRaw : null;
  const totalDeltaMinor = prevTotalMinor != null ? totalConfirmedMinor - prevTotalMinor : null;
  const totalDeltaRatio =
    prevTotalMinor != null && prevTotalMinor > 0 ? (totalConfirmedMinor - prevTotalMinor) / prevTotalMinor : null;

  // ---- 月度热力表（严格识别来源缺口月，缺口月为 null，不补 0） ----
  const trendMonthKeys = listMonthsBack(asOf, bounds.trendMonths);
  const allActiveCategoryIds = activeWithSpend
    .filter((x) => x.categoryId !== UNCATEGORIZED_ID)
    .map((x) => x.categoryId);
  const allActiveCategoryNames: Record<string, string> = {};
  for (const cid of allActiveCategoryIds) {
    allActiveCategoryNames[cid] = catMap.get(cid)?.name ?? cid;
  }
  const topCategoryIds = allActiveCategoryIds.slice(0, 5);
  const topSet = new Set(topCategoryIds);
  const topCategoryNames: Record<string, string> = {};
  for (const cid of topCategoryIds) {
    topCategoryNames[cid] = allActiveCategoryNames[cid] ?? cid;
  }

  let hasOtherBucket = false;
  let hasUncategorized = false;
  let hasGapMonth = false;

  const monthRowsMap = new Map<string, EntryRow[]>();
  for (const r of scopedRows) {
    if (r.status !== "confirmed") continue;
    const ym = r.business_date.slice(0, 7);
    const list = monthRowsMap.get(ym);
    if (list) list.push(r);
    else monthRowsMap.set(ym, [r]);
  }

  const monthlyPoints: CategoryMonthPoint[] = trendMonthKeys.map((ym) => {
    const mStart = `${ym}-01`;
    const mEnd = ym === asOf.slice(0, 7) ? asOf : monthEndOf(ym);
    const mRows = monthRowsMap.get(ym) ?? [];
    const covered = isRangeCoveredBySources(mStart, mEnd, sources, loadedFrom, mRows.length);
    if (!covered) {
      hasGapMonth = true;
      return {
        month: ym,
        label: formatMonthTick(ym),
        covered: false,
        totalMinor: null,
        byCategory: {},
        entryCount: 0,
      };
    }

    const byCategory: Record<string, number> = {};
    let mTotal = 0;
    for (const r of mRows) {
      const amt = Math.trunc(r.amount_minor);
      mTotal += amt;
      const cid = r.category_id ?? UNCATEGORIZED_ID;
      byCategory[cid] = (byCategory[cid] ?? 0) + amt;
      if (cid === UNCATEGORIZED_ID && amt > 0) hasUncategorized = true;
      else if (!topSet.has(cid) && amt > 0) hasOtherBucket = true;
    }
    return {
      month: ym,
      label: formatMonthTick(ym),
      covered: true,
      totalMinor: mTotal,
      byCategory,
      entryCount: mRows.length,
    };
  });

  const coveredTrendMonths = monthlyPoints.filter((m) => m.covered && m.totalMinor != null);
  const coveredMonthAvgMinor =
    coveredTrendMonths.length > 0
      ? Math.round(coveredTrendMonths.reduce((s, m) => s + (m.totalMinor ?? 0), 0) / coveredTrendMonths.length)
      : null;

  // ---- 分类月度稳定性与预算参照（跨覆盖月的极差、月均、最新月与变异系数） ----
  const stabilityItems: CategoryStabilityItem[] = activeWithSpend.slice(0, 10).map((cat) => {
    const series = monthlyPoints.map((m) => ({
      month: m.month,
      label: m.label,
      covered: m.covered,
      amountMinor: m.covered ? (m.byCategory[cat.categoryId] ?? 0) : null,
    }));
    const coveredVals = series.filter((s) => s.covered && s.amountMinor != null).map((s) => s.amountMinor!);
    const activeMonths = coveredVals.filter((v) => v > 0).length;
    const minMinor = coveredVals.length > 0 ? Math.min(...coveredVals) : null;
    const maxMinor = coveredVals.length > 0 ? Math.max(...coveredVals) : null;
    const avgMinor =
      coveredVals.length > 0
        ? Math.round(coveredVals.reduce((s, v) => s + v, 0) / coveredVals.length)
        : null;
    const latestPt = series[series.length - 1];
    const latestCovered = Boolean(latestPt?.covered);
    const latestMinor = latestPt?.covered ? (latestPt.amountMinor ?? 0) : null;
    const { cv, tier } = computeCv(coveredVals);
    const budgetMinor = cat.monthlyBudgetMinor;
    const budgetRatio =
      budgetMinor != null && budgetMinor > 0 && latestCovered && latestMinor != null
        ? latestMinor / budgetMinor
        : null;

    return {
      categoryId: cat.categoryId,
      name: cat.name,
      iconKey: cat.iconKey,
      groupTag: cat.groupTag,
      coveredMonths: coveredVals.length,
      activeMonths,
      minMinor,
      maxMinor,
      avgMinor,
      latestMinor,
      latestCovered,
      cv,
      tier,
      tierLabel: STABILITY_LABELS[tier],
      monthlyBudgetMinor: budgetMinor,
      budgetRatio,
      series,
    };
  });

  // ---- 分类 × 商户集中度剖析 ----
  const merchantConcentrationItems: CategoryMerchantConcentrationItem[] = activeWithSpend
    .filter((c) => c.distinctMerchantCount > 0 && c.amountMinor > 0)
    .slice(0, 8)
    .map((cat) => {
      const top1 = cat.topMerchants[0]!;
      const top1Share = top1.share;
      const top2to3Share = cat.topMerchants.slice(1, 3).reduce((s, m) => s + m.share, 0);
      const tailShare = Math.max(0, 1 - top1Share - top2to3Share);
      const tier: MerchantConcentrationTier =
        top1Share >= 0.6
          ? "single_dominant"
          : top1Share + top2to3Share >= 0.75
            ? "oligopoly"
            : "dispersed";
      return {
        categoryId: cat.categoryId,
        name: cat.name,
        iconKey: cat.iconKey,
        totalMinor: cat.amountMinor,
        entryCount: cat.entryCount,
        distinctMerchants: cat.distinctMerchantCount,
        top1Name: top1.merchant,
        top1Minor: top1.amountMinor,
        top1Share,
        top2to3Share,
        tailShare,
        tier,
        tierLabel: CONCENTRATION_LABELS[tier],
        topMerchants: cat.topMerchants,
      };
    });

  // ---- 分类 × 星期消费热力表（Top 8 活跃分类） ----
  const heatmapCats = activeWithSpend.slice(0, 8);
  const weekdayTotals = [0, 0, 0, 0, 0, 0, 0];
  let maxCellMinor = 0;

  const rawHeatRows = heatmapCats.map((cat) => {
    const cellAmounts = [0, 0, 0, 0, 0, 0, 0];
    const cellCounts = [0, 0, 0, 0, 0, 0, 0];
    const cellEntries: EntryRow[][] = [[], [], [], [], [], [], []];

    for (const r of confirmedInRange) {
      const cid = r.category_id ?? UNCATEGORIZED_ID;
      if (cid !== cat.categoryId) continue;
      const dow = weekdayMonZero(r.business_date);
      const amt = Math.trunc(r.amount_minor);
      cellAmounts[dow]! += amt;
      cellCounts[dow]! += 1;
      cellEntries[dow]!.push(r);
      weekdayTotals[dow]! += amt;
    }
    for (const a of cellAmounts) {
      if (a > maxCellMinor) maxCellMinor = a;
    }
    const weekendMinor = (cellAmounts[5] ?? 0) + (cellAmounts[6] ?? 0);
    return { cat, cellAmounts, cellCounts, cellEntries, weekendMinor };
  });

  const heatmapRows: WeekdayHeatmapRow[] = rawHeatRows.map(({ cat, cellAmounts, cellCounts, cellEntries, weekendMinor }) => {
    const rowMaxMinor = Math.max(0, ...cellAmounts);
    const cells: WeekdayHeatmapCell[] = WEEKDAY_LABELS.map((label, idx) => {
      const amountMinor = cellAmounts[idx] ?? 0;
      const count = cellCounts[idx] ?? 0;
      const heatLevel = ratioToHeatLevel(amountMinor, maxCellMinor);
      const rowHeatLevel = ratioToHeatLevel(amountMinor, rowMaxMinor);
      return {
        weekdayIndex: idx,
        weekdayLabel: label,
        amountMinor,
        count,
        rowRatio: cat.amountMinor > 0 ? amountMinor / cat.amountMinor : 0,
        heatLevel,
        rowHeatLevel,
        entries: cellEntries[idx]!,
      };
    });
    return {
      categoryId: cat.categoryId,
      name: cat.name,
      iconKey: cat.iconKey,
      totalMinor: cat.amountMinor,
      weekendMinor,
      weekendRatio: cat.amountMinor > 0 ? weekendMinor / cat.amountMinor : null,
      cells,
    };
  });

  // ---- 频次 × 单笔均价四象限散点 ----
  const scatterCandidates = activeWithSpend.filter((c) => c.entryCount > 0 && c.avgTicketMinor != null);
  const sortedCounts = scatterCandidates.map((c) => c.entryCount).sort((a, b) => a - b);
  const sortedAvgs = scatterCandidates.map((c) => c.avgTicketMinor!).sort((a, b) => a - b);
  const medianCount = scatterCandidates.length >= 3 ? medianOf(sortedCounts) : null;
  const medianAvgTicketMinor = scatterCandidates.length >= 3 ? medianOf(sortedAvgs) : null;

  const scatterPoints: CategoryScatterPoint[] = scatterCandidates.map((c) => {
    const highFreq = medianCount != null ? c.entryCount >= medianCount : false;
    const highTicket = medianAvgTicketMinor != null ? c.avgTicketMinor! >= medianAvgTicketMinor : false;
    const quadrant: QuadrantKey =
      highFreq && highTicket
        ? "high_freq_high_ticket"
        : !highFreq && highTicket
          ? "low_freq_high_ticket"
          : highFreq && !highTicket
            ? "high_freq_low_ticket"
            : "low_freq_low_ticket";
    return {
      categoryId: c.categoryId,
      name: c.name,
      iconKey: c.iconKey,
      entryCount: c.entryCount,
      avgTicketMinor: c.avgTicketMinor!,
      totalMinor: c.amountMinor,
      share: c.share ?? 0,
      quadrant,
      quadrantLabel: QUADRANT_LABELS[quadrant],
    };
  });

  // 全部未归类账目（按日期倒序，含待确认与已确认，供快速清理工作台使用）
  const uncategorizedEntries = rows
    .filter((r) => r.status !== "voided" && r.status !== "excluded" && !r.category_id)
    .sort((a, b) => (b.business_date !== a.business_date ? (b.business_date > a.business_date ? 1 : -1) : b.occurred_at.localeCompare(a.occurred_at)));

  return {
    rangeKey,
    rangeLabel: bounds.rangeLabel,
    from: bounds.from,
    to: bounds.to,
    prevFrom: bounds.prevFrom,
    prevTo: bounds.prevTo,
    prevComparable,
    direction,
    currency: params.currency || confirmedInRange[0]?.currency || "CNY",
    totalConfirmedMinor,
    confirmedCount: confirmedInRange.length,
    pendingCount: pendingInRange.length,
    pendingMinor,
    prevTotalMinor,
    totalDeltaMinor,
    totalDeltaRatio,
    uncategorizedMinor,
    uncategorizedCount,
    categorizedRatio,
    activeCategoryCount: activeWithSpend.filter((x) => x.categoryId !== UNCATEGORIZED_ID).length,
    totalManagedCount: managedForDirection.filter((c) => c.status === "active").length,
    top3Share,
    top3Names: top3Items.map((x) => x.name),
    pareto80Count,
    concentrationIndex,
    breakdown: rawItems,
    deltaBreakdown: {
      comparable: prevComparable,
      netDeltaMinor: totalDeltaMinor,
      totalIncreaseMinor,
      totalDecreaseMinor,
      items: deltaItems,
    },
    monthlyTrend: {
      months: monthlyPoints,
      topCategoryIds,
      topCategoryNames,
      allActiveCategoryIds,
      allActiveCategoryNames,
      coveredMonthAvgMinor,
      hasOtherBucket,
      hasUncategorized,
      hasGapMonth,
    },
    weekdayHeatmap: {
      weekdayLabels: WEEKDAY_LABELS,
      rows: heatmapRows,
      maxCellMinor,
      weekdayTotals,
    },
    scatter: {
      points: scatterPoints,
      medianCount,
      medianAvgTicketMinor,
    },
    stability: {
      coveredMonthCount: coveredTrendMonths.length,
      latestMonth: latestMonthYm,
      items: stabilityItems,
    },
    merchantConcentration: {
      items: merchantConcentrationItems,
    },
    uncategorizedEntries,
  };
}

/**
 * 推导单个分类的深度分析数据（供 CategoryDetailDrawer 右侧抽屉使用）。
 */
export function deriveCategoryDrilldownAnalytics(params: {
  categoryId: string;
  suite: CategoryAnalyticsSuite;
  rows: EntryRow[];
  categories: ManagedCategory[];
  sources: Source[];
  asOf: string;
  loadedFrom?: string | null;
}): CategoryDrilldownAnalytics {
  const { categoryId, suite, rows, categories, sources, asOf, loadedFrom = null } = params;
  const isUncat = categoryId === UNCATEGORIZED_ID;
  const meta = categories.find((c) => c.category_id === categoryId);
  const item = suite.breakdown.find((b) => b.categoryId === categoryId);
  const rankedIndex = suite.breakdown
    .filter((b) => b.amountMinor > 0)
    .findIndex((b) => b.categoryId === categoryId);

  const matchingAll = rows.filter(
    (r) =>
      r.status !== "voided" &&
      matchesDirection(r, suite.direction) &&
      (isUncat ? !r.category_id : r.category_id === categoryId),
  );
  const matchingInRange = matchingAll.filter(
    (r) => r.business_date >= suite.from && r.business_date <= suite.to,
  );
  const confirmedInRange = matchingInRange.filter((r) => r.status === "confirmed");

  let maxEntry: EntryRow | null = null;
  for (const r of confirmedInRange) {
    if (!maxEntry || r.amount_minor > maxEntry.amount_minor) maxEntry = r;
  }

  // 月度趋势（近 6 或 12 月，与主图一致）
  const trendMonths = listMonthsBack(asOf, suite.rangeKey === "12m" || suite.rangeKey === "all" ? 12 : 6);
  const monthlySeries = trendMonths.map((ym) => {
    const mStart = `${ym}-01`;
    const mEnd = ym === asOf.slice(0, 7) ? asOf : monthEndOf(ym);
    const allMonthConfirmed = rows.filter(
      (r) => r.status === "confirmed" && matchesDirection(r, suite.direction) && r.business_date.slice(0, 7) === ym,
    );
    const covered = isRangeCoveredBySources(mStart, mEnd, sources, loadedFrom, allMonthConfirmed.length);
    if (!covered) {
      return { month: ym, label: formatMonthTick(ym), covered: false, amountMinor: null, entryCount: 0 };
    }
    const catMonthRows = allMonthConfirmed.filter((r) =>
      isUncat ? !r.category_id : r.category_id === categoryId,
    );
    const total = catMonthRows.reduce((s, r) => s + Math.trunc(r.amount_minor), 0);
    return { month: ym, label: formatMonthTick(ym), covered: true, amountMinor: total, entryCount: catMonthRows.length };
  });

  const coveredMonths = monthlySeries.filter((m) => m.covered && m.amountMinor != null);
  const monthlyAvgMinor =
    coveredMonths.length > 0
      ? Math.round(coveredMonths.reduce((s, m) => s + (m.amountMinor ?? 0), 0) / coveredMonths.length)
      : null;
  const { cv: drillCv, tier: stabilityTier } = computeCv(coveredMonths.map((m) => m.amountMinor ?? 0));
  const latestMonthYm = asOf.slice(0, 7);
  const currentMonthMinor =
    monthlySeries.find((m) => m.month === latestMonthYm)?.amountMinor ?? item?.currentMonthMinor ?? 0;
  const monthlyBudgetMinor = isUncat ? null : (meta?.monthly_budget_minor ?? item?.monthlyBudgetMinor ?? null);
  const budgetUsageRatio =
    monthlyBudgetMinor != null && monthlyBudgetMinor > 0 ? currentMonthMinor / monthlyBudgetMinor : null;

  // 星期分布
  const dowTotals = [0, 0, 0, 0, 0, 0, 0];
  for (const r of confirmedInRange) {
    dowTotals[weekdayMonZero(r.business_date)]! += Math.trunc(r.amount_minor);
  }
  const confirmedSum = confirmedInRange.reduce((s, r) => s + Math.trunc(r.amount_minor), 0);
  const weekdayShares = WEEKDAY_LABELS.map((label, idx) => ({
    label,
    amountMinor: dowTotals[idx] ?? 0,
    ratio: confirmedSum > 0 ? (dowTotals[idx] ?? 0) / confirmedSum : 0,
  }));
  const weekendMinor = (dowTotals[5] ?? 0) + (dowTotals[6] ?? 0);
  const weekendRatio = confirmedSum > 0 ? weekendMinor / confirmedSum : null;

  // 确定性事实信号（去 AI 味：只在有真实异常、待处理或显著集中度时提示，绝不生成「结构平稳」类填充文案）
  const signals: CategoryDrilldownAnalytics["signals"] = [];
  if (isUncat && confirmedSum > 0) {
    signals.push({
      id: "uncat-alert",
      tone: "warning",
      title: `${confirmedInRange.length} 笔未归类已确认`,
      detail: `合计 ${money(confirmedSum, suite.currency)}，归类后并入对应分类统计`,
    });
  }
  if (item?.deltaRatio != null && Math.abs(item.deltaRatio) >= 0.15) {
    signals.push({
      id: "period-delta",
      tone: item.deltaRatio > 0 ? "warning" : "positive",
      title:
        item.deltaRatio > 0
          ? `较上期增加 ${percent(item.deltaRatio, 1)}`
          : `较上期减少 ${percent(Math.abs(item.deltaRatio), 1)}`,
      detail: `本期 ${money(item.amountMinor, suite.currency)}，上期 ${money(item.prevMinor, suite.currency)}（${money(item.deltaMinor, suite.currency, { sign: true })}）`,
    });
  }
  if (item && item.topMerchants.length > 0 && item.topMerchants[0]!.share >= 0.65 && item.entryCount >= 3) {
    const top1 = item.topMerchants[0]!;
    signals.push({
      id: "merchant-concentration",
      tone: "info",
      title: `主要集中于「${top1.merchant}」`,
      detail: `占该分类 ${percent(top1.share, 0)}（${top1.count} 笔 · ${money(top1.amountMinor, suite.currency)}）`,
    });
  }
  if (item && item.pendingCount > 0) {
    signals.push({
      id: "pending-excluded",
      tone: "warning",
      title: `另有 ${item.pendingCount} 笔待确认未计入`,
      detail: `待确认合计 ${money(item.pendingMinor, suite.currency)}，确认后自动并入`,
    });
  }

  const recentEntries = [...matchingInRange]
    .sort((a, b) => (b.business_date !== a.business_date ? (b.business_date > a.business_date ? 1 : -1) : b.occurred_at.localeCompare(a.occurred_at)))
    .slice(0, 12);

  return {
    categoryId,
    name: isUncat ? "未归类" : (meta?.name ?? item?.name ?? categoryId),
    iconKey: isUncat ? "uncategorized" : (meta?.icon_key ?? item?.iconKey ?? "other"),
    kind: isUncat ? suite.direction : (meta?.kind ?? suite.direction),
    groupTag: isUncat ? null : (meta?.group_tag ?? item?.groupTag ?? null),
    status: isUncat ? "active" : (meta?.status ?? "active"),
    isSystem: isUncat ? false : (meta?.is_system ?? false),
    revision: meta?.revision ?? 1,
    rangeLabel: suite.rangeLabel,
    amountMinor: item?.amountMinor ?? 0,
    share: item?.share ?? null,
    rank: rankedIndex >= 0 ? rankedIndex + 1 : null,
    totalRankedCategories: suite.breakdown.filter((b) => b.amountMinor > 0).length,
    entryCount: item?.entryCount ?? 0,
    avgTicketMinor: item?.avgTicketMinor ?? null,
    maxEntry,
    prevMinor: item?.prevMinor ?? null,
    deltaMinor: item?.deltaMinor ?? null,
    deltaRatio: item?.deltaRatio ?? null,
    pendingCount: item?.pendingCount ?? 0,
    pendingMinor: item?.pendingMinor ?? 0,
    currentMonthMinor,
    monthlyBudgetMinor,
    budgetUsageRatio,
    cv: drillCv,
    stabilityTier,
    distinctMerchantCount: item?.distinctMerchantCount ?? 0,
    monthlySeries,
    monthlyAvgMinor,
    topMerchants: item?.topMerchants ?? [],
    weekdayShares,
    weekendRatio,
    recentEntries,
    signals: signals.slice(0, 3),
  };
}
