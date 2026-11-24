// 侧边栏下钻分析推导层：纯函数、全整数分（minor）计算，样本不足或无基准时诚实返回 null（不伪造 0）。
import type { EntryRow } from "@/mygo";
import { addDays, daysBetween, money, monthLabel, percent } from "@/lib/format";
import { categoryNameById } from "@/components/yunshu/entry/entry-service";

export interface MerchantTrendPoint {
  entryId: string;
  date: string;
  amountMinor: number;
  isCurrent: boolean;
  status: string;
}

export interface MerchantAnalytics {
  name: string;
  totalCount: number;
  confirmedCount: number;
  confirmedTotalMinor: number;
  avgMinor: number | null;
  deltaVsAvgRatio: number | null;
  monthCount: number;
  medianIntervalDays: number | null;
  cadenceLabel: string;
  series: MerchantTrendPoint[];
  recentPeers: EntryRow[];
}

export interface CategoryTopMerchant {
  name: string;
  amountMinor: number;
  ratio: number;
  isCurrentMerchant: boolean;
}

export interface CategoryAnalytics {
  id: string | null;
  name: string;
  month: string;
  monthConfirmedTotalMinor: number;
  monthConfirmedCount: number;
  shareRatio: number | null;
  isProjected: boolean;
  categoryRankInMonth: number | null;
  totalCategoriesInMonth: number;
  /** 0–100 整数百分位：同类非作废账目中金额严格低于当前笔的比例；样本 < 3 时为 null */
  percentileHigherThan: number | null;
  topMerchantsInCategory: CategoryTopMerchant[];
}

export interface MonthImpactAnalytics {
  month: string;
  monthConfirmedExpenseMinor: number;
  projectedMonthExpenseMinor: number | null;
  shareOfMonthRatio: number | null;
  sameDayCount: number;
  sameDayTotalMinor: number;
}

export type EntrySignalTone = "warning" | "positive" | "info" | "neutral";

export type EntrySignalIcon =
  | "copy"
  | "trending-up"
  | "trending-down"
  | "repeat"
  | "tag"
  | "store"
  | "clock"
  | "check";

export interface EntrySignal {
  id: string;
  tone: EntrySignalTone;
  icon: EntrySignalIcon;
  title: string;
  detail: string;
}

export interface EntryAnalytics {
  merchant: MerchantAnalytics;
  category: CategoryAnalytics;
  monthImpact: MonthImpactAnalytics;
  signals: EntrySignal[];
}

export interface DayCategoryBreakdownItem {
  categoryId: string | null;
  categoryName: string;
  amountMinor: number;
  count: number;
  ratio: number;
}

export interface DayAnalytics {
  date: string;
  rows: EntryRow[];
  confirmedTotalMinor: number;
  pendingTotalMinor: number;
  confirmedCount: number;
  pendingCount: number;
  deltaVsDailyAvgRatio: number | null;
  maxEntry: EntryRow | null;
  categoryBreakdown: DayCategoryBreakdownItem[];
  breakdownBasis: "confirmed" | "non_voided";
}

export interface MerchantDrillAnalytics {
  merchantName: string;
  currency: string;
  totalCount: number;
  confirmedCount: number;
  pendingCount: number;
  confirmedTotalMinor: number;
  avgMinor: number | null;
  recent30Minor: number;
  prev30Minor: number;
  deltaMinor: number;
  deltaRatio: number | null;
  medianIntervalDays: number | null;
  cadenceLabel: string;
  series: MerchantTrendPoint[];
  rows: EntryRow[];
  primaryCategoryId: string | null;
  primaryCategoryName: string;
}

const UNKNOWN_MERCHANT_LABEL = "未填写商户";
const UNCATEGORIZED_KEY = "__uncategorized__";

function normalizeMerchant(name: string | null | undefined): string {
  return (name ?? "").trim();
}

function resolveCategoryLabel(row: Pick<EntryRow, "category_id" | "category_name">): string {
  const explicit = (row.category_name ?? "").trim();
  if (explicit) return explicit;
  return categoryNameById(row.category_id);
}

function sumMinor(rows: readonly EntryRow[]): number {
  let total = 0;
  for (const row of rows) {
    total += Math.trunc(row.amount_minor);
  }
  return total;
}

function compareChronologicalAsc(a: EntryRow, b: EntryRow): number {
  if (a.business_date !== b.business_date) {
    return a.business_date < b.business_date ? -1 : 1;
  }
  if (a.occurred_at !== b.occurred_at) {
    return a.occurred_at < b.occurred_at ? -1 : 1;
  }
  return a.entry_id < b.entry_id ? -1 : a.entry_id > b.entry_id ? 1 : 0;
}

function compareNewestFirst(a: EntryRow, b: EntryRow): number {
  return compareChronologicalAsc(b, a);
}

function computeMedianIntervalDays(rows: readonly EntryRow[]): number | null {
  const uniqueDates = Array.from(new Set(rows.map((r) => r.business_date).filter(Boolean))).sort();
  if (uniqueDates.length < 2) return null;

  const gaps: number[] = [];
  for (let i = 1; i < uniqueDates.length; i++) {
    const prev = uniqueDates[i - 1];
    const curr = uniqueDates[i];
    if (!prev || !curr) continue;
    const gap = daysBetween(prev, curr);
    if (gap > 0) gaps.push(gap);
  }
  if (gaps.length === 0) return null;

  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  if (gaps.length % 2 === 1) {
    return gaps[mid] ?? null;
  }
  const low = gaps[mid - 1];
  const high = gaps[mid];
  if (low == null || high == null) return null;
  return Math.round((low + high) / 2);
}

function formatCadenceLabel(
  totalCount: number,
  monthCount: number,
  medianIntervalDays: number | null,
): string {
  if (totalCount <= 1) return "首次记录";
  if (medianIntervalDays != null && totalCount >= 3) {
    return `平均每 ${medianIntervalDays} 天 1 次`;
  }
  if (monthCount >= 2) {
    return `本月第 ${monthCount} 次`;
  }
  if (medianIntervalDays != null) {
    return `平均每 ${medianIntervalDays} 天 1 次`;
  }
  return `累计 ${totalCount} 次`;
}

function withCurrentEntry(allRows: readonly EntryRow[], entry: EntryRow): EntryRow[] {
  let replaced = false;
  const out = allRows.map((row) => {
    if (row.entry_id === entry.entry_id) {
      replaced = true;
      return entry;
    }
    return row;
  });
  if (!replaced) {
    out.push(entry);
  }
  return out;
}

function buildSeriesWithCurrent(
  candidates: readonly EntryRow[],
  current: EntryRow,
  maxPoints: number,
): MerchantTrendPoint[] {
  const map = new Map<string, EntryRow>();
  for (const row of candidates) {
    map.set(row.entry_id, row);
  }
  map.set(current.entry_id, current);

  const sorted = [...map.values()].sort(compareChronologicalAsc);
  let selected = sorted.slice(-maxPoints);
  if (!selected.some((r) => r.entry_id === current.entry_id)) {
    const recentOthers = sorted
      .filter((r) => r.entry_id !== current.entry_id)
      .slice(-(maxPoints - 1));
    selected = [...recentOthers, current].sort(compareChronologicalAsc);
  }

  return selected.map((row) => ({
    entryId: row.entry_id,
    date: row.business_date,
    amountMinor: Math.trunc(row.amount_minor),
    isCurrent: row.entry_id === current.entry_id,
    status: row.status,
  }));
}

/**
 * 推导单笔账目在商户历史、月度分类与整月支出中的上下文分析与事实信号。
 */
export function deriveEntryAnalytics(entry: EntryRow, allRows: EntryRow[]): EntryAnalytics {
  const normalizedRows = withCurrentEntry(allRows, entry);
  const nonVoidedRows = normalizedRows.filter((r) => r.status !== "voided");
  const countableRows = nonVoidedRows.filter((r) => r.status !== "excluded");
  const confirmedRows = countableRows.filter((r) => r.status === "confirmed");

  const entryMonth = entry.business_date.slice(0, 7);
  const rawMerchant = normalizeMerchant(entry.merchant_name);
  const merchantDisplayName = rawMerchant || UNKNOWN_MERCHANT_LABEL;

  // 1. 商户维度分析（未填写商户时不与其他空白商户合并）
  let merchant: MerchantAnalytics;
  if (!rawMerchant) {
    const isVoided = entry.status === "voided";
    const isConfirmed = entry.status === "confirmed";
    merchant = {
      name: merchantDisplayName,
      totalCount: isVoided ? 0 : 1,
      confirmedCount: isConfirmed ? 1 : 0,
      confirmedTotalMinor: isConfirmed ? Math.trunc(entry.amount_minor) : 0,
      avgMinor: null,
      deltaVsAvgRatio: null,
      monthCount: isVoided ? 0 : 1,
      medianIntervalDays: null,
      cadenceLabel: "未填写商户",
      series: [
        {
          entryId: entry.entry_id,
          date: entry.business_date,
          amountMinor: Math.trunc(entry.amount_minor),
          isCurrent: true,
          status: entry.status,
        },
      ],
      recentPeers: [],
    };
  } else {
    const sameMerchantNonVoided = nonVoidedRows.filter(
      (r) =>
        normalizeMerchant(r.merchant_name) === rawMerchant &&
        r.direction === entry.direction &&
        r.currency === entry.currency,
    );
    const sameMerchantCountable = sameMerchantNonVoided.filter((r) => r.status !== "excluded");
    const sameMerchantConfirmed = sameMerchantCountable.filter((r) => r.status === "confirmed");

    const totalCount = sameMerchantNonVoided.length;
    const confirmedCount = sameMerchantConfirmed.length;
    const confirmedTotalMinor = sumMinor(sameMerchantConfirmed);

    const avgMinor =
      sameMerchantCountable.length >= 2
        ? Math.round(sumMinor(sameMerchantCountable) / sameMerchantCountable.length)
        : null;
    const deltaVsAvgRatio =
      avgMinor != null && avgMinor > 0
        ? (Math.trunc(entry.amount_minor) - avgMinor) / avgMinor
        : null;

    const monthCount = sameMerchantNonVoided.filter(
      (r) => r.business_date.slice(0, 7) === entryMonth,
    ).length;
    const medianIntervalDays = computeMedianIntervalDays(sameMerchantCountable);
    const cadenceLabel = formatCadenceLabel(totalCount, monthCount, medianIntervalDays);

    const series = buildSeriesWithCurrent(sameMerchantCountable, entry, 6);
    const recentPeers = sameMerchantNonVoided
      .filter((r) => r.entry_id !== entry.entry_id)
      .sort(compareNewestFirst)
      .slice(0, 4);

    merchant = {
      name: merchantDisplayName,
      totalCount,
      confirmedCount,
      confirmedTotalMinor,
      avgMinor,
      deltaVsAvgRatio,
      monthCount,
      medianIntervalDays,
      cadenceLabel,
      series,
      recentPeers,
    };
  }

  // 2. 分类维度分析
  const categoryId = entry.category_id ?? null;
  const categoryName = resolveCategoryLabel(entry);
  const monthConfirmedSameDir = confirmedRows.filter(
    (r) =>
      r.business_date.slice(0, 7) === entryMonth &&
      r.direction === entry.direction &&
      r.currency === entry.currency,
  );
  const sameCategoryMonthConfirmed = monthConfirmedSameDir.filter(
    (r) => (r.category_id ?? null) === categoryId,
  );

  const monthConfirmedTotalMinor = sumMinor(sameCategoryMonthConfirmed);
  const monthConfirmedCount = sameCategoryMonthConfirmed.length;

  let shareRatio: number | null = null;
  let isProjected = false;
  if (entry.status === "confirmed") {
    isProjected = false;
    shareRatio =
      monthConfirmedTotalMinor > 0
        ? Math.trunc(entry.amount_minor) / monthConfirmedTotalMinor
        : null;
  } else if (entry.status === "pending") {
    isProjected = true;
    const projectedCatTotal = monthConfirmedTotalMinor + Math.trunc(entry.amount_minor);
    shareRatio = projectedCatTotal > 0 ? Math.trunc(entry.amount_minor) / projectedCatTotal : null;
  }

  // 当月支出分类排名（1-based，仅统计已确认支出）
  const monthConfirmedExpenseRows = confirmedRows.filter(
    (r) =>
      r.business_date.slice(0, 7) === entryMonth &&
      r.direction === "expense" &&
      r.currency === entry.currency,
  );
  const categoryTotalsMap = new Map<string, number>();
  for (const row of monthConfirmedExpenseRows) {
    const key = row.category_id ?? UNCATEGORIZED_KEY;
    categoryTotalsMap.set(key, (categoryTotalsMap.get(key) ?? 0) + Math.trunc(row.amount_minor));
  }
  const rankedCategories = [...categoryTotalsMap.entries()]
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])));
  const totalCategoriesInMonth = rankedCategories.length;
  let categoryRankInMonth: number | null = null;
  if (entry.direction === "expense" && rankedCategories.length > 0) {
    const targetKey = categoryId ?? UNCATEGORIZED_KEY;
    const rankIdx = rankedCategories.findIndex(([key]) => key === targetKey);
    categoryRankInMonth = rankIdx >= 0 ? rankIdx + 1 : null;
  }

  // 同类非作废单笔金额分位（样本 >= 3 才计算）
  const sameCategorySample = countableRows.filter(
    (r) =>
      (r.category_id ?? null) === categoryId &&
      r.direction === entry.direction &&
      r.currency === entry.currency,
  );
  let percentileHigherThan: number | null = null;
  if (sameCategorySample.length >= 3) {
    const lowerCount = sameCategorySample.filter(
      (r) => Math.trunc(r.amount_minor) < Math.trunc(entry.amount_minor),
    ).length;
    percentileHigherThan = Math.round((lowerCount / sameCategorySample.length) * 100);
  }

  // 本月该分类 Top 3 商户（待确认态纳入本笔以对齐预计占比）
  const topMerchantPool =
    isProjected && entry.status === "pending"
      ? [...sameCategoryMonthConfirmed, entry]
      : sameCategoryMonthConfirmed;
  const catMerchantTotals = new Map<string, number>();
  for (const row of topMerchantPool) {
    const mName = normalizeMerchant(row.merchant_name) || UNKNOWN_MERCHANT_LABEL;
    catMerchantTotals.set(mName, (catMerchantTotals.get(mName) ?? 0) + Math.trunc(row.amount_minor));
  }
  const catMerchantPoolTotal = [...catMerchantTotals.values()].reduce((acc, v) => acc + v, 0);
  const topMerchantsInCategory: CategoryTopMerchant[] = [...catMerchantTotals.entries()]
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0], "zh-CN")))
    .slice(0, 3)
    .map(([name, amountMinor]) => ({
      name,
      amountMinor,
      ratio: catMerchantPoolTotal > 0 ? amountMinor / catMerchantPoolTotal : 0,
      isCurrentMerchant: rawMerchant !== "" && name === rawMerchant,
    }));

  const category: CategoryAnalytics = {
    id: categoryId,
    name: categoryName,
    month: entryMonth,
    monthConfirmedTotalMinor,
    monthConfirmedCount,
    shareRatio,
    isProjected,
    categoryRankInMonth,
    totalCategoriesInMonth,
    percentileHigherThan,
    topMerchantsInCategory,
  };

  // 3. 本月与当日影响
  const monthConfirmedExpenseMinor = sumMinor(monthConfirmedExpenseRows);
  const projectedMonthExpenseMinor =
    entry.status === "pending" && entry.direction === "expense"
      ? monthConfirmedExpenseMinor + Math.trunc(entry.amount_minor)
      : null;

  let shareOfMonthRatio: number | null = null;
  if (entry.direction === "expense") {
    if (entry.status === "confirmed" && monthConfirmedExpenseMinor > 0) {
      shareOfMonthRatio = Math.trunc(entry.amount_minor) / monthConfirmedExpenseMinor;
    } else if (
      entry.status === "pending" &&
      projectedMonthExpenseMinor != null &&
      projectedMonthExpenseMinor > 0
    ) {
      shareOfMonthRatio = Math.trunc(entry.amount_minor) / projectedMonthExpenseMinor;
    }
  }

  const sameDayRows = countableRows.filter(
    (r) =>
      r.business_date === entry.business_date &&
      r.direction === entry.direction &&
      r.currency === entry.currency,
  );
  const monthImpact: MonthImpactAnalytics = {
    month: entryMonth,
    monthConfirmedExpenseMinor,
    projectedMonthExpenseMinor,
    shareOfMonthRatio,
    sameDayCount: sameDayRows.length,
    sameDayTotalMinor: sumMinor(sameDayRows),
  };

  // 4. 确定性事实核对信号（最多展示前 3 条高优先级信号）
  const signals: EntrySignal[] = [];

  // 4.1 疑似重复（非作废记录含 excluded，±7 天内同商户同金额同方向）
  if (rawMerchant) {
    const duplicatePeers = nonVoidedRows
      .filter(
        (r) =>
          r.entry_id !== entry.entry_id &&
          normalizeMerchant(r.merchant_name) === rawMerchant &&
          Math.trunc(r.amount_minor) === Math.trunc(entry.amount_minor) &&
          r.currency === entry.currency &&
          r.direction === entry.direction &&
          Math.abs(daysBetween(r.business_date, entry.business_date)) <= 7,
      )
      .sort(
        (a, b) =>
          Math.abs(daysBetween(a.business_date, entry.business_date)) -
          Math.abs(daysBetween(b.business_date, entry.business_date)),
      );
    const closest = duplicatePeers[0];
    if (closest) {
      signals.push({
        id: "duplicate-watch",
        tone: "warning",
        icon: "copy",
        title: "存在同额邻近记录",
        detail: `前后 7 天内另有 ${duplicatePeers.length} 笔同商户同金额记录（最近为 ${closest.business_date}，${money(closest.amount_minor, closest.currency)}），建议核对是否重复`,
      });
    }
  }

  // 4.2 待确认影响
  if (entry.status === "pending") {
    const detail =
      entry.direction === "expense" && projectedMonthExpenseMinor != null
        ? `确认后将使 ${monthLabel(entryMonth)}已确认支出增加 ${money(entry.amount_minor, entry.currency)}，合计 ${money(projectedMonthExpenseMinor, entry.currency)}`
        : `确认后将正式计入账本汇总，影响金额 ${money(entry.amount_minor, entry.currency)}`;
    signals.push({
      id: "pending-impact",
      tone: "warning",
      icon: "clock",
      title: "待确认 · 尚未计入已确认总额",
      detail,
    });
  }

  // 4.3 金额偏离商户均值
  if (merchant.deltaVsAvgRatio != null && merchant.avgMinor != null) {
    if (merchant.deltaVsAvgRatio >= 0.4) {
      signals.push({
        id: "amount-outlier-high",
        tone: "warning",
        icon: "trending-up",
        title: "高于该商户历史均价",
        detail: `本笔 ${money(entry.amount_minor, entry.currency)}，较历史均值 ${money(merchant.avgMinor, entry.currency)} 高出 ${percent(merchant.deltaVsAvgRatio, 0)}`,
      });
    } else if (merchant.deltaVsAvgRatio <= -0.35) {
      signals.push({
        id: "amount-outlier-low",
        tone: "positive",
        icon: "trending-down",
        title: "低于该商户历史均价",
        detail: `本笔 ${money(entry.amount_minor, entry.currency)}，较历史均值 ${money(merchant.avgMinor, entry.currency)} 低 ${percent(Math.abs(merchant.deltaVsAvgRatio), 0)}`,
      });
    }
  }

  // 4.4 未归类提醒
  if (!entry.category_id) {
    signals.push({
      id: "uncategorized",
      tone: "warning",
      icon: "tag",
      title: "尚未归类",
      detail: "补充分类后将纳入月度分类占比与排名统计",
    });
  }

  // 4.5 月度周期规律
  if (
    rawMerchant &&
    merchant.totalCount >= 3 &&
    merchant.medianIntervalDays != null &&
    merchant.medianIntervalDays >= 24 &&
    merchant.medianIntervalDays <= 35
  ) {
    signals.push({
      id: "recurring-pattern",
      tone: "info",
      icon: "repeat",
      title: "呈现按月周期规律",
      detail: `已记录 ${merchant.totalCount} 笔，中位间隔约 ${merchant.medianIntervalDays} 天，接近固定月度周期`,
    });
  }

  // 4.6 首次出现商户
  if (rawMerchant && merchant.totalCount <= 1) {
    signals.push({
      id: "first-time-merchant",
      tone: "info",
      icon: "store",
      title: "首次出现商户",
      detail: "当前账本暂无该商户历史对照，累积 2 笔以上自动生成均值与走势",
    });
  }

  const topSignals = signals.slice(0, 3);

  // 4.7 无异常时的克制正常态兜底
  if (topSignals.length === 0) {
    const detail =
      merchant.avgMinor != null && merchant.deltaVsAvgRatio != null
        ? `较该商户历史均值 ${money(merchant.avgMinor, entry.currency)} 波动 ${percent(merchant.deltaVsAvgRatio, 1, true)}，未见重复或缺失项`
        : "当前账目要素完整，未发现同额重复或归类缺失";
    topSignals.push({
      id: "normal-range",
      tone: "positive",
      icon: "check",
      title: "金额与消费频次处于该商户常规区间",
      detail,
    });
  }

  return {
    merchant,
    category,
    monthImpact,
    signals: topSignals,
  };
}

/**
 * 推导单日下钻视图统计：保留当日全部记录（作废置底不隐藏），分离已确认与待确认汇总及分类构成。
 */
export function deriveDayAnalytics(
  date: string,
  allRows: EntryRow[],
  dailyAvgMinor?: number | null,
): DayAnalytics {
  const dayAll = allRows.filter((r) => r.business_date === date);
  const activeDay = dayAll.filter((r) => r.status !== "voided").sort(compareNewestFirst);
  const voidedDay = dayAll.filter((r) => r.status === "voided").sort(compareNewestFirst);
  const rows = [...activeDay, ...voidedDay];

  const confirmedExpenses = activeDay.filter(
    (r) => r.status === "confirmed" && r.direction === "expense",
  );
  const pendingExpenses = activeDay.filter(
    (r) => r.status === "pending" && r.direction === "expense",
  );
  const countableExpenses = activeDay.filter(
    (r) => r.status !== "excluded" && r.direction === "expense",
  );

  const confirmedTotalMinor = sumMinor(confirmedExpenses);
  const pendingTotalMinor = sumMinor(pendingExpenses);
  const confirmedCount = confirmedExpenses.length;
  const pendingCount = pendingExpenses.length;

  const deltaVsDailyAvgRatio =
    dailyAvgMinor != null && dailyAvgMinor > 0 && confirmedCount > 0
      ? (confirmedTotalMinor - dailyAvgMinor) / dailyAvgMinor
      : null;

  const maxCandidatePool =
    confirmedExpenses.length > 0
      ? confirmedExpenses
      : countableExpenses.length > 0
        ? countableExpenses
        : activeDay;
  let maxEntry: EntryRow | null = null;
  for (const row of maxCandidatePool) {
    if (!maxEntry || Math.trunc(row.amount_minor) > Math.trunc(maxEntry.amount_minor)) {
      maxEntry = row;
    }
  }

  const breakdownBasis: "confirmed" | "non_voided" =
    confirmedExpenses.length > 0 ? "confirmed" : "non_voided";
  const breakdownPool = breakdownBasis === "confirmed" ? confirmedExpenses : countableExpenses;

  const groupMap = new Map<
    string,
    { categoryId: string | null; categoryName: string; amountMinor: number; count: number }
  >();
  for (const row of breakdownPool) {
    const key = row.category_id ?? UNCATEGORIZED_KEY;
    const existing = groupMap.get(key);
    if (existing) {
      existing.amountMinor += Math.trunc(row.amount_minor);
      existing.count += 1;
    } else {
      groupMap.set(key, {
        categoryId: row.category_id ?? null,
        categoryName: resolveCategoryLabel(row),
        amountMinor: Math.trunc(row.amount_minor),
        count: 1,
      });
    }
  }

  const poolTotalMinor = [...groupMap.values()].reduce((acc, item) => acc + item.amountMinor, 0);
  const categoryBreakdown: DayCategoryBreakdownItem[] = [...groupMap.values()]
    .sort((a, b) => {
      if (b.amountMinor !== a.amountMinor) return b.amountMinor - a.amountMinor;
      if (b.count !== a.count) return b.count - a.count;
      return a.categoryName.localeCompare(b.categoryName, "zh-CN");
    })
    .map((item) => ({
      ...item,
      ratio: poolTotalMinor > 0 ? item.amountMinor / poolTotalMinor : 0,
    }));

  return {
    date,
    rows,
    confirmedTotalMinor,
    pendingTotalMinor,
    confirmedCount,
    pendingCount,
    deltaVsDailyAvgRatio,
    maxEntry,
    categoryBreakdown,
    breakdownBasis,
  };
}

/**
 * 推导商户下钻视图统计（近 30 天 vs 前 30 天对照、频率、走势、主分类与近期记录）。
 */
export function deriveMerchantDrillAnalytics(
  merchantName: string,
  allRows: EntryRow[],
  asOf: string,
): MerchantDrillAnalytics {
  const target = normalizeMerchant(merchantName);
  const matchingNonVoided = target
    ? allRows.filter(
        (r) => r.status !== "voided" && normalizeMerchant(r.merchant_name) === target,
      )
    : [];

  const expenseOnly = matchingNonVoided.filter((r) => r.direction === "expense");
  const scopedRows = expenseOnly.length > 0 ? expenseOnly : matchingNonVoided;
  const countableRows = scopedRows.filter((r) => r.status !== "excluded");
  const confirmedRows = countableRows.filter((r) => r.status === "confirmed");
  const pendingRows = countableRows.filter((r) => r.status === "pending");

  const currency = scopedRows[0]?.currency || "CNY";
  const totalCount = scopedRows.length;
  const confirmedCount = confirmedRows.length;
  const pendingCount = pendingRows.length;
  const confirmedTotalMinor = sumMinor(confirmedRows);

  const avgMinor =
    countableRows.length >= 2
      ? Math.round(sumMinor(countableRows) / countableRows.length)
      : null;

  const recentStart = addDays(asOf, -29);
  const prevEnd = addDays(recentStart, -1);
  const prevStart = addDays(recentStart, -30);

  let recent30Minor = 0;
  let prev30Minor = 0;
  for (const row of confirmedRows) {
    if (row.business_date >= recentStart && row.business_date <= asOf) {
      recent30Minor += Math.trunc(row.amount_minor);
    } else if (row.business_date >= prevStart && row.business_date <= prevEnd) {
      prev30Minor += Math.trunc(row.amount_minor);
    }
  }

  const deltaMinor = recent30Minor - prev30Minor;
  const deltaRatio = prev30Minor > 0 ? deltaMinor / prev30Minor : null;

  const asOfMonth = asOf.slice(0, 7);
  const monthCount = scopedRows.filter((r) => r.business_date.slice(0, 7) === asOfMonth).length;
  const medianIntervalDays = computeMedianIntervalDays(countableRows);
  const cadenceLabel = formatCadenceLabel(totalCount, monthCount, medianIntervalDays);

  const series: MerchantTrendPoint[] = [...countableRows]
    .sort(compareChronologicalAsc)
    .slice(-8)
    .map((row) => ({
      entryId: row.entry_id,
      date: row.business_date,
      amountMinor: Math.trunc(row.amount_minor),
      isCurrent: false,
      status: row.status,
    }));

  const rows = [...scopedRows].sort(compareNewestFirst).slice(0, 12);

  // 主分类：按出现次数最多优先，同次数按金额高者优先
  const catStats = new Map<
    string,
    { id: string | null; name: string; count: number; amountMinor: number }
  >();
  for (const row of countableRows) {
    const key = row.category_id ?? UNCATEGORIZED_KEY;
    const prev = catStats.get(key);
    if (prev) {
      prev.count += 1;
      prev.amountMinor += Math.trunc(row.amount_minor);
    } else {
      catStats.set(key, {
        id: row.category_id ?? null,
        name: resolveCategoryLabel(row),
        count: 1,
        amountMinor: Math.trunc(row.amount_minor),
      });
    }
  }
  const primaryCat = [...catStats.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (b.amountMinor !== a.amountMinor) return b.amountMinor - a.amountMinor;
    return a.name.localeCompare(b.name, "zh-CN");
  })[0];

  return {
    merchantName: target || UNKNOWN_MERCHANT_LABEL,
    currency,
    totalCount,
    confirmedCount,
    pendingCount,
    confirmedTotalMinor,
    avgMinor,
    recent30Minor,
    prev30Minor,
    deltaMinor,
    deltaRatio,
    medianIntervalDays,
    cadenceLabel,
    series,
    rows,
    primaryCategoryId: primaryCat?.id ?? null,
    primaryCategoryName: primaryCat?.name ?? categoryNameById(null),
  };
}
