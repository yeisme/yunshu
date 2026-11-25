// 分类图表分析纯整数分推导层：
// - 所有金额严格以整数分（minor）计算，绝不出现浮点金额误差
// - 只将 status === "confirmed" 计入已确认总额；pending 单列不计入；voided / excluded 永远不计入
// - 来源未覆盖的月份或对照区间严格标记为 gap / null（显示「—」与斜线纹理），绝不补 0 伪造趋势
import type { EntryRow, Source } from "@/mygo";
import type { CategoryKind, ManagedCategory } from "@/lib/categories";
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
  /** 占全矩阵单格最大金额的比例（用于视觉密度阶梯） */
  heatLevel: 0 | 1 | 2 | 3 | 4;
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
  monthlyTrend: {
    months: CategoryMonthPoint[];
    topCategoryIds: string[];
    topCategoryNames: Record<string, string>;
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
  uncategorizedEntries: EntryRow[];
}

export interface CategoryDrilldownAnalytics {
  categoryId: string;
  name: string;
  iconKey: string;
  kind: CategoryKind;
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

/**
 * 一次派生完整分类分析工作台所需的全部指标与 6 类图表数据。
 */
export function deriveCategoryAnalyticsSuite(params: {
  rows: EntryRow[];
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

  // 生成已排序分类明细
  const rawItems: CategoryBreakdownItem[] = [];
  for (const acc of accMap.values()) {
    if (acc.confirmedMinor === 0 && acc.pendingMinor === 0 && acc.categoryId !== UNCATEGORIZED_ID) continue;
    if (acc.categoryId === UNCATEGORIZED_ID && acc.confirmedMinor === 0 && acc.pendingMinor === 0) continue;

    const meta = catMap.get(acc.categoryId);
    const isUncat = acc.categoryId === UNCATEGORIZED_ID;
    const share = totalConfirmedMinor > 0 ? acc.confirmedMinor / totalConfirmedMinor : null;
    const prevVal = prevComparable ? acc.prevMinor : null;
    const deltaMinor = prevVal != null ? acc.confirmedMinor - prevVal : null;
    const deltaRatio = prevVal != null && prevVal > 0 ? (acc.confirmedMinor - prevVal) / prevVal : null;
    const deltaDirection: CategoryBreakdownItem["deltaDirection"] =
      deltaMinor == null ? "unknown" : deltaMinor > 0 ? "up" : deltaMinor < 0 ? "down" : "flat";

    const topMerchants: CategoryMerchantItem[] = [...acc.merchants.entries()]
      .sort((a, b) => (b[1].amountMinor !== a[1].amountMinor ? b[1].amountMinor - a[1].amountMinor : a[0].localeCompare(b[0], "zh-CN")))
      .slice(0, 5)
      .map(([merchant, stats]) => ({
        merchant,
        amountMinor: stats.amountMinor,
        count: stats.count,
        share: acc.confirmedMinor > 0 ? stats.amountMinor / acc.confirmedMinor : 0,
      }));

    rawItems.push({
      categoryId: acc.categoryId,
      name: isUncat ? "未归类" : (meta?.name ?? acc.categoryId),
      kind: isUncat ? direction : (meta?.kind ?? direction),
      isSystem: isUncat ? false : (meta?.is_system ?? false),
      status: isUncat ? "active" : (meta?.status ?? "active"),
      iconKey: isUncat ? "uncategorized" : (meta?.icon_key ?? "other"),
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
      topMerchants,
    });
  }

  rawItems.sort((a, b) => {
    if (b.amountMinor !== a.amountMinor) return b.amountMinor - a.amountMinor;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.name.localeCompare(b.name, "zh-CN");
  });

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

  // ---- 多月趋势矩阵（严格识别来源缺口月，缺口月为 null，不补 0） ----
  const trendMonthKeys = listMonthsBack(asOf, bounds.trendMonths);
  const topCategoryIds = activeWithSpend
    .filter((x) => x.categoryId !== UNCATEGORIZED_ID)
    .slice(0, 5)
    .map((x) => x.categoryId);
  const topSet = new Set(topCategoryIds);
  const topCategoryNames: Record<string, string> = {};
  for (const cid of topCategoryIds) {
    topCategoryNames[cid] = catMap.get(cid)?.name ?? cid;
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

  // ---- 分类 × 星期消费热力矩阵（Top 8 活跃分类） ----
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
    const cells: WeekdayHeatmapCell[] = WEEKDAY_LABELS.map((label, idx) => {
      const amountMinor = cellAmounts[idx] ?? 0;
      const count = cellCounts[idx] ?? 0;
      const ratioOfMax = maxCellMinor > 0 ? amountMinor / maxCellMinor : 0;
      const heatLevel: 0 | 1 | 2 | 3 | 4 =
        amountMinor <= 0 ? 0 : ratioOfMax <= 0.2 ? 1 : ratioOfMax <= 0.45 ? 2 : ratioOfMax <= 0.75 ? 3 : 4;
      return {
        weekdayIndex: idx,
        weekdayLabel: label,
        amountMinor,
        count,
        rowRatio: cat.amountMinor > 0 ? amountMinor / cat.amountMinor : 0,
        heatLevel,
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
    currency: confirmedInRange[0]?.currency || "CNY",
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
    monthlyTrend: {
      months: monthlyPoints,
      topCategoryIds,
      topCategoryNames,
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

  // 确定性事实信号（去 AI 味：只陈述真实数据因果）
  const signals: CategoryDrilldownAnalytics["signals"] = [];
  if (isUncat && confirmedSum > 0) {
    signals.push({
      id: "uncat-alert",
      tone: "warning",
      title: `存在 ${confirmedInRange.length} 笔未归类已确认记录`,
      detail: `合计 ${money(confirmedSum)}，归类后将自动并入对应分类趋势与帕累托统计`,
    });
  }
  if (item?.deltaRatio != null && Math.abs(item.deltaRatio) >= 0.15) {
    signals.push({
      id: "period-delta",
      tone: item.deltaRatio > 0 ? "warning" : "positive",
      title: item.deltaRatio > 0 ? `较上一周期增加 ${percent(item.deltaRatio, 1)}` : `较上一周期减少 ${percent(Math.abs(item.deltaRatio), 1)}`,
      detail: `本期 ${money(item.amountMinor)}，上期 ${money(item.prevMinor)}（差额 ${money(item.deltaMinor, suite.currency, { sign: true })}）`,
    });
  }
  if (item && item.topMerchants.length > 0 && item.topMerchants[0]!.share >= 0.65 && item.entryCount >= 2) {
    const top1 = item.topMerchants[0]!;
    signals.push({
      id: "merchant-concentration",
      tone: "info",
      title: `消费高度集中于「${top1.merchant}」`,
      detail: `单一商户占该分类 ${percent(top1.share, 0)}（${top1.count} 笔 · ${money(top1.amountMinor)}）`,
    });
  }
  if (item && item.pendingCount > 0) {
    signals.push({
      id: "pending-excluded",
      tone: "warning",
      title: `另有 ${item.pendingCount} 笔待确认未计入`,
      detail: `待确认合计 ${money(item.pendingMinor)}，确认入账后将自动计入该分类汇总`,
    });
  }
  if (signals.length === 0 && confirmedSum > 0) {
    signals.push({
      id: "steady",
      tone: "positive",
      title: "本区间支出结构平稳",
      detail: monthlyAvgMinor != null
        ? `覆盖月均 ${money(monthlyAvgMinor)}，当前区间共 ${confirmedInRange.length} 笔已确认`
        : `当前区间共 ${confirmedInRange.length} 笔已确认记录`,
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
    monthlySeries,
    monthlyAvgMinor,
    topMerchants: item?.topMerchants ?? [],
    weekdayShares,
    weekendRatio,
    recentEntries,
    signals: signals.slice(0, 3),
  };
}
