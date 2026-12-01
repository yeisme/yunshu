import { useMemo, useState } from "react";
import { BarChart3, ChevronRight, Layers, PieChart, ReceiptText, Store, Wallet } from "lucide-react";
import type { EntryRow } from "@/mygo";
import type { ManagedCategory } from "@/lib/categories";
import {
  UNCATEGORIZED_ID,
  type CategoryDirectionFilter,
  type CategoryMonthPoint,
} from "@/lib/derive/category-analytics";
import { resolveCategoryTokens } from "@/lib/category-palette";
import { money, moneyCompact, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { YunshuIcon } from "@/components/yunshu/YunshuIcon";
import { SidebarMetricStrip, type SidebarMetricItem } from "./SidebarAnalyticsWidgets";

export interface MonthCategoryRowItem {
  categoryId: string;
  name: string;
  iconKey?: string;
  amountMinor: number;
  count: number;
  share: number;
  prevMinor: number | null;
  deltaMinor: number | null;
  deltaRatio: number | null;
}

export interface MonthTopMerchantItem {
  merchant: string;
  amountMinor: number;
  count: number;
  share: number;
  primaryCategoryId: string | null;
  primaryCategoryName: string;
  primaryIconKey?: string;
}

export interface MonthMiniBarItem {
  month: string;
  label: string;
  covered: boolean;
  totalMinor: number | null;
  isCurrent: boolean;
}

export interface MonthCategoryDetailData {
  month: string;
  covered: boolean;
  totalMinor: number;
  entryCount: number;
  avgTicketMinor: number | null;
  prevMonth: string | null;
  prevTotalMinor: number | null;
  momDeltaMinor: number | null;
  momDeltaRatio: number | null;
  topCategory: MonthCategoryRowItem | null;
  categories: MonthCategoryRowItem[];
  topMerchants: MonthTopMerchantItem[];
  recentMonths: MonthMiniBarItem[];
}

function findPreviousCoveredMonth(
  months: readonly CategoryMonthPoint[],
  currentIdx: number,
): CategoryMonthPoint | null {
  if (currentIdx <= 0) return null;
  for (let i = currentIdx - 1; i >= 0; i--) {
    const candidate = months[i];
    if (candidate && candidate.covered && candidate.totalMinor != null) {
      return candidate;
    }
  }
  return null;
}

function pickMiniBarWindow(
  months: readonly CategoryMonthPoint[],
  activeMonth: string,
): MonthMiniBarItem[] {
  if (months.length === 0) return [];
  const idx = months.findIndex((m) => m.month === activeMonth);
  let slice = months;
  if (months.length > 6) {
    const end = idx >= 0 ? Math.min(months.length, Math.max(6, idx + 1)) : months.length;
    const start = Math.max(0, end - 6);
    slice = months.slice(start, end);
  }
  return slice.map((m) => ({
    month: m.month,
    label: m.label,
    covered: m.covered,
    totalMinor: m.totalMinor != null ? Math.trunc(m.totalMinor) : null,
    isCurrent: m.month === activeMonth,
  }));
}

/**
 * 纯函数派生单月分类下钻数据：
 * - 严格按整数分（minor）计算当月汇总、较上个已覆盖月环比、全分类排行（含未归类）与当月 Top 3 商户
 * - 供 MonthCategoryDetailPanel 与单元测试共用
 */
export function deriveMonthCategoryDetail(params: {
  month: CategoryMonthPoint;
  months: readonly CategoryMonthPoint[];
  allRows: readonly EntryRow[];
  categories: readonly Pick<ManagedCategory, "category_id" | "name" | "icon_key">[];
  direction: CategoryDirectionFilter;
}): MonthCategoryDetailData {
  const { month, months, allRows, categories, direction } = params;
  const catMetaMap = new Map(categories.map((c) => [c.category_id, c]));

  const currentIdx = months.findIndex((m) => m.month === month.month);
  const prevCovered = findPreviousCoveredMonth(months, currentIdx);
  const recentMonths = pickMiniBarWindow(months, month.month);

  if (!month.covered) {
    return {
      month: month.month,
      covered: false,
      totalMinor: 0,
      entryCount: 0,
      avgTicketMinor: null,
      prevMonth: prevCovered?.month ?? null,
      prevTotalMinor: prevCovered?.totalMinor != null ? Math.trunc(prevCovered.totalMinor) : null,
      momDeltaMinor: null,
      momDeltaRatio: null,
      topCategory: null,
      categories: [],
      topMerchants: [],
      recentMonths,
    };
  }

  const monthRows = allRows.filter(
    (r) =>
      r.status === "confirmed" &&
      r.direction === direction &&
      r.business_date.slice(0, 7) === month.month,
  );

  const catAcc = new Map<string, { amountMinor: number; count: number; fallbackName?: string }>();
  const merchantAcc = new Map<
    string,
    { amountMinor: number; count: number; byCategory: Map<string, { amountMinor: number; name: string }> }
  >();

  let rowsTotalMinor = 0;
  for (const r of monthRows) {
    const amt = Math.trunc(r.amount_minor);
    if (amt <= 0) continue;
    rowsTotalMinor += amt;
    const cid = r.category_id ?? UNCATEGORIZED_ID;
    const prevCat = catAcc.get(cid) ?? {
      amountMinor: 0,
      count: 0,
      fallbackName: r.category_name || undefined,
    };
    prevCat.amountMinor += amt;
    prevCat.count += 1;
    catAcc.set(cid, prevCat);

    const merchant = (r.merchant_name ?? "").trim() || "未知商户";
    let mEntry = merchantAcc.get(merchant);
    if (!mEntry) {
      mEntry = { amountMinor: 0, count: 0, byCategory: new Map() };
      merchantAcc.set(merchant, mEntry);
    }
    mEntry.amountMinor += amt;
    mEntry.count += 1;
    const prevMCat = mEntry.byCategory.get(cid) ?? {
      amountMinor: 0,
      name: cid === UNCATEGORIZED_ID ? "未归类" : (catMetaMap.get(cid)?.name ?? r.category_name ?? cid),
    };
    prevMCat.amountMinor += amt;
    mEntry.byCategory.set(cid, prevMCat);
  }

  // 若未传原始流水行，回退至 month.byCategory，确保精简测试或摘要场景同样可用
  if (catAcc.size === 0) {
    for (const [cid, rawAmt] of Object.entries(month.byCategory)) {
      const amt = Math.trunc(rawAmt);
      if (amt <= 0) continue;
      catAcc.set(cid, { amountMinor: amt, count: 0 });
    }
  }

  const totalMinor =
    monthRows.length > 0
      ? rowsTotalMinor
      : Math.trunc(month.totalMinor ?? [...catAcc.values()].reduce((s, x) => s + x.amountMinor, 0));
  const entryCount = monthRows.length > 0 ? monthRows.length : month.entryCount;
  const avgTicketMinor = entryCount > 0 ? Math.round(totalMinor / entryCount) : null;

  const prevTotalMinor = prevCovered?.totalMinor != null ? Math.trunc(prevCovered.totalMinor) : null;
  const momDeltaMinor = prevTotalMinor != null ? totalMinor - prevTotalMinor : null;
  const momDeltaRatio =
    prevTotalMinor != null && prevTotalMinor > 0 && momDeltaMinor != null
      ? momDeltaMinor / prevTotalMinor
      : null;

  const categoryItems: MonthCategoryRowItem[] = [...catAcc.entries()]
    .filter(([, v]) => v.amountMinor > 0)
    .sort((a, b) => b[1].amountMinor - a[1].amountMinor)
    .map(([cid, v]) => {
      const meta = catMetaMap.get(cid);
      const name = cid === UNCATEGORIZED_ID ? "未归类" : (meta?.name ?? v.fallbackName ?? cid);
      const iconKey = cid === UNCATEGORIZED_ID ? "uncategorized" : meta?.icon_key;
      const share = totalMinor > 0 ? v.amountMinor / totalMinor : 0;
      const prevMinor = prevCovered ? Math.trunc(prevCovered.byCategory[cid] ?? 0) : null;
      const deltaMinor = prevMinor != null ? v.amountMinor - prevMinor : null;
      const deltaRatio =
        prevMinor != null && prevMinor > 0 && deltaMinor != null ? deltaMinor / prevMinor : null;
      return {
        categoryId: cid,
        name,
        iconKey,
        amountMinor: v.amountMinor,
        count: v.count,
        share,
        prevMinor,
        deltaMinor,
        deltaRatio,
      };
    });

  const topMerchants: MonthTopMerchantItem[] = [...merchantAcc.entries()]
    .sort((a, b) => b[1].amountMinor - a[1].amountMinor)
    .slice(0, 3)
    .map(([merchant, m]) => {
      const primaryEntry = [...m.byCategory.entries()].sort((a, b) => b[1].amountMinor - a[1].amountMinor)[0];
      const primaryCid = primaryEntry?.[0] ?? null;
      const primaryMeta = primaryCid ? catMetaMap.get(primaryCid) : undefined;
      return {
        merchant,
        amountMinor: m.amountMinor,
        count: m.count,
        share: totalMinor > 0 ? m.amountMinor / totalMinor : 0,
        primaryCategoryId: primaryCid,
        primaryCategoryName: primaryEntry?.[1].name ?? "未归类",
        primaryIconKey: primaryCid === UNCATEGORIZED_ID ? "uncategorized" : primaryMeta?.icon_key,
      };
    });

  return {
    month: month.month,
    covered: true,
    totalMinor,
    entryCount,
    avgTicketMinor,
    prevMonth: prevCovered?.month ?? null,
    prevTotalMinor,
    momDeltaMinor,
    momDeltaRatio,
    topCategory: categoryItems[0] ?? null,
    categories: categoryItems,
    topMerchants,
    recentMonths,
  };
}

function formatShortMonth(ym: string): string {
  const m = Number(ym.slice(5, 7));
  return Number.isFinite(m) && m > 0 ? `${m}月` : ym;
}

interface DonutSlice {
  key: string;
  categoryId: string;
  iconKey?: string;
  name: string;
  amountMinor: number;
  share: number;
  color: string;
  dashArray: string;
  dashOffset: number;
  interactive: boolean;
}

const DONUT_R = 46;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_R;

function buildDonutSlices(categories: readonly MonthCategoryRowItem[], totalMinor: number): DonutSlice[] {
  if (totalMinor <= 0 || categories.length === 0) return [];
  const head = categories.slice(0, 5);
  const tail = categories.slice(5);
  const rawItems: Array<{
    key: string;
    categoryId: string;
    iconKey?: string;
    name: string;
    amountMinor: number;
    color: string;
    interactive: boolean;
  }> = head.map((cat) => ({
    key: cat.categoryId,
    categoryId: cat.categoryId,
    iconKey: cat.iconKey,
    name: cat.name,
    amountMinor: cat.amountMinor,
    color: resolveCategoryTokens(cat.categoryId, cat.iconKey).color,
    interactive: true,
  }));

  if (tail.length > 0) {
    const tailMinor = tail.reduce((s, c) => s + c.amountMinor, 0);
    if (tailMinor > 0) {
      rawItems.push({
        key: "__other__",
        categoryId: tail[0]!.categoryId,
        iconKey: "other",
        name: `其余 ${tail.length} 类`,
        amountMinor: tailMinor,
        color: "var(--series-3)",
        interactive: false,
      });
    }
  }

  let accOffset = 0;
  return rawItems.map((item) => {
    const share = item.amountMinor / totalMinor;
    const len = share * DONUT_CIRCUMFERENCE;
    const gap = rawItems.length > 1 ? Math.min(2.2, len * 0.16) : 0;
    const visibleLen = Math.max(1.5, len - gap);
    const slice: DonutSlice = {
      ...item,
      share,
      dashArray: `${visibleLen.toFixed(2)} ${(DONUT_CIRCUMFERENCE - visibleLen).toFixed(2)}`,
      dashOffset: -accOffset,
    };
    accOffset += len;
    return slice;
  });
}

export interface MonthCategoryDetailPanelProps {
  month: CategoryMonthPoint;
  months: readonly CategoryMonthPoint[];
  allRows: readonly EntryRow[];
  categories: readonly ManagedCategory[];
  direction: CategoryDirectionFilter;
  currency?: string;
  onSelectCategory?: (categoryId: string) => void;
  onSelectMonth?: (monthKey: string) => void;
}

/**
 * 旗舰级单月分类构成面板（例如 2026-09 分类构成）：
 * 1) 3 格 Soft Duotone 指标条（本月总额 + 环比、笔数/笔均、第一大分类）
 * 2) 响应式双图卡片块（窄抽屉单栏、>=660px 或浮窗态左右双栏：交互 Donut + 6 月切换柱条）
 * 3) 带 Soft Duotone 徽章、环比徽标与着色进度条的分类排行（悬停与 Donut 联动，点按进分类深析）
 * 4) 当月 Top 3 商户（BrandIcon + 分类徽标）
 */
export function MonthCategoryDetailPanel({
  month,
  months,
  allRows,
  categories,
  direction,
  currency = "CNY",
  onSelectCategory,
  onSelectMonth,
}: MonthCategoryDetailPanelProps) {
  const [hoveredCategoryId, setHoveredCategoryId] = useState<string | null>(null);

  const detail = useMemo(
    () =>
      deriveMonthCategoryDetail({
        month,
        months,
        allRows,
        categories,
        direction,
      }),
    [month, months, allRows, categories, direction],
  );

  const metricItems = useMemo<SidebarMetricItem[]>(() => {
    const momLabel =
      detail.momDeltaRatio != null && detail.prevMonth
        ? `较 ${formatShortMonth(detail.prevMonth)} ${percent(detail.momDeltaRatio, 0, true)}`
        : detail.prevMonth && detail.momDeltaMinor === 0
          ? `较 ${formatShortMonth(detail.prevMonth)} 持平`
          : "暂无上月对比";

    const momSubTone: SidebarMetricItem["sublabelTone"] =
      detail.momDeltaMinor == null
        ? "muted"
        : direction === "expense"
          ? detail.momDeltaMinor > 0
            ? "warning"
            : detail.momDeltaMinor < 0
              ? "positive"
              : "muted"
          : detail.momDeltaMinor > 0
            ? "positive"
            : detail.momDeltaMinor < 0
              ? "warning"
              : "muted";

    return [
      {
        id: "month-total",
        icon: Wallet,
        iconTone: "accent",
        label: direction === "expense" ? "本月支出" : "本月收入",
        value: detail.covered && detail.totalMinor > 0 ? money(detail.totalMinor, currency) : "—",
        sublabel: momLabel,
        sublabelTone: momSubTone,
      },
      {
        id: "month-count-avg",
        icon: ReceiptText,
        iconTone: "info",
        label: "笔数 / 笔均",
        value: detail.covered ? `${detail.entryCount} 笔` : "—",
        sublabel: detail.avgTicketMinor != null ? `笔均 ${moneyCompact(detail.avgTicketMinor)}` : "暂无已确认笔均",
      },
      {
        id: "month-top-cat",
        icon: PieChart,
        iconTone: "positive",
        label: "第一大分类",
        value: detail.topCategory ? detail.topCategory.name : "—",
        sublabel: detail.topCategory ? `占 ${percent(detail.topCategory.share, 1)}` : "暂无分类记录",
      },
    ];
  }, [currency, detail, direction]);

  const donutSlices = useMemo(
    () => buildDonutSlices(detail.categories, detail.totalMinor),
    [detail.categories, detail.totalMinor],
  );

  const focusedCategory = useMemo(() => {
    if (hoveredCategoryId) {
      return detail.categories.find((c) => c.categoryId === hoveredCategoryId) ?? detail.topCategory;
    }
    return detail.topCategory;
  }, [detail.categories, detail.topCategory, hoveredCategoryId]);

  const maxRecentMinor = useMemo(
    () =>
      Math.max(
        1,
        ...detail.recentMonths.map((m) => (m.covered && m.totalMinor != null ? m.totalMinor : 0)),
      ),
    [detail.recentMonths],
  );

  const monthSwitcherCard =
    detail.recentMonths.length > 0 ? (
      <div className="flex flex-col justify-between rounded-xl border border-border bg-card/70 p-3.5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <YunshuIcon icon={BarChart3} size="xs" plate="tinted" tone="info" decorative />
            近 {detail.recentMonths.length} 月切换
          </span>
          <span className="num text-[11px] text-muted-foreground">{detail.month}</span>
        </div>
        <div
          className="flex h-28 items-end gap-1.5 pt-2"
          role="group"
          aria-label="近 6 个月快速切换"
        >
          {detail.recentMonths.map((m) => {
            const barPct =
              m.covered && m.totalMinor != null && m.totalMinor > 0
                ? Math.max(12, Math.round((m.totalMinor / maxRecentMinor) * 100))
                : 12;
            const amountHint =
              m.covered && m.totalMinor != null ? moneyCompact(m.totalMinor) : "未覆盖";
            return (
              <button
                key={m.month}
                type="button"
                onClick={() => onSelectMonth?.(m.month)}
                aria-pressed={m.isCurrent}
                aria-label={`${m.month} ${amountHint}`}
                title={`${m.month} · ${amountHint}`}
                className={cn(
                  "group/bar flex h-full min-w-8 flex-1 flex-col items-center justify-end gap-1.5 rounded-lg px-1 py-1 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  m.isCurrent ? "bg-primary/10" : "hover:bg-muted/60",
                )}
              >
                <div className="flex w-full flex-1 items-end justify-center">
                  {m.covered ? (
                    <span
                      className={cn(
                        "w-full max-w-6 rounded-t-md transition-all duration-150",
                        m.isCurrent
                          ? "bg-[var(--series-accent)]"
                          : "bg-muted-foreground/30 group-hover/bar:bg-muted-foreground/55",
                      )}
                      style={{ height: `${barPct}%` }}
                      aria-hidden="true"
                    />
                  ) : (
                    <span
                      className="hatch h-2.5 w-full max-w-6 rounded-sm border border-dashed border-border"
                      aria-hidden="true"
                    />
                  )}
                </div>
                <span
                  className={cn(
                    "num text-[11px] leading-none",
                    m.isCurrent ? "font-semibold text-primary" : "text-muted-foreground",
                  )}
                >
                  {formatShortMonth(m.month)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    ) : null;

  if (!detail.covered) {
    return (
      <div className="@container flex flex-col gap-4" data-testid="month-category-detail-panel">
        <EmptyState
          variant="no_data"
          layout="compact"
          title="该月无来源覆盖 · 非零支出"
          description="请前往设置或账本导入该月份账单 CSV 以补齐覆盖区间，或点按下方月份切换。"
        />
        {monthSwitcherCard}
      </div>
    );
  }

  if (detail.categories.length === 0) {
    return (
      <div className="@container flex flex-col gap-4" data-testid="month-category-detail-panel">
        <SidebarMetricStrip items={metricItems} ariaLabel={`${detail.month} 月度摘要`} />
        {monthSwitcherCard}
        <EmptyState
          variant="zero"
          layout="compact"
          title="该月无已确认记录"
          description="来源已覆盖该月，区间内无已确认记录（真 0）。"
        />
      </div>
    );
  }

  return (
    <div className="@container flex flex-col gap-4" data-testid="month-category-detail-panel">
      {/* 1. 3-cell SidebarMetricStrip */}
      <SidebarMetricStrip items={metricItems} ariaLabel={`${detail.month} 分类构成核心摘要`} />

      {/* 2. 响应式 Visual Card Block（窄抽屉单栏，>=660px 或浮窗态 2 栏并排） */}
      <div className="grid grid-cols-1 gap-3 @[560px]:grid-cols-2">
        {/* Left: Interactive SVG Mini Donut + 中心 CategoryIconBadge */}
        <div className="flex items-center gap-3.5 rounded-xl border border-border bg-card/70 p-3.5">
          <div
            role="img"
            aria-label={`${detail.month} 分类构成环形图，共 ${detail.categories.length} 个分类`}
            className="relative size-28 shrink-0"
          >
            <svg
              viewBox="0 0 116 116"
              className="size-full -rotate-90"
              aria-hidden="true"
              focusable="false"
            >
              <circle
                cx="58"
                cy="58"
                r={DONUT_R}
                fill="none"
                stroke="var(--muted)"
                strokeWidth={12}
              />
              {donutSlices.map((slice) => {
                const isActive =
                  hoveredCategoryId != null
                    ? slice.interactive && slice.categoryId === hoveredCategoryId
                    : slice.interactive && slice.categoryId === detail.topCategory?.categoryId;
                return (
                  <circle
                    key={slice.key}
                    cx="58"
                    cy="58"
                    r={DONUT_R}
                    fill="none"
                    stroke={slice.color}
                    strokeWidth={isActive ? 14.5 : 11.5}
                    strokeLinecap="round"
                    strokeDasharray={slice.dashArray}
                    strokeDashoffset={slice.dashOffset}
                    opacity={hoveredCategoryId && !isActive ? 0.42 : 0.94}
                    className={cn(
                      "transition-all duration-150",
                      slice.interactive && "cursor-pointer",
                    )}
                    onMouseEnter={() => {
                      if (slice.interactive) setHoveredCategoryId(slice.categoryId);
                    }}
                    onMouseLeave={() => setHoveredCategoryId(null)}
                    onClick={() => {
                      if (slice.interactive) onSelectCategory?.(slice.categoryId);
                    }}
                  />
                );
              })}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              {focusedCategory ? (
                <>
                  <CategoryIconBadge
                    categoryId={focusedCategory.categoryId}
                    iconKey={focusedCategory.iconKey}
                    size="sm"
                  />
                  <span className="mt-1 max-w-14 truncate text-[11px] font-medium text-foreground">
                    {focusedCategory.name}
                  </span>
                  <span className="num text-[11px] text-muted-foreground">
                    {percent(focusedCategory.share, 0)}
                  </span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">核心构成（前 {Math.min(4, detail.categories.length)} 类）</span>
            <ul className="flex flex-col gap-1">
              {detail.categories.slice(0, 4).map((cat) => {
                const tokens = resolveCategoryTokens(cat.categoryId, cat.iconKey);
                const isActive = hoveredCategoryId === cat.categoryId;
                return (
                  <li key={cat.categoryId}>
                    <button
                      type="button"
                      onMouseEnter={() => setHoveredCategoryId(cat.categoryId)}
                      onMouseLeave={() => setHoveredCategoryId(null)}
                      onClick={() => onSelectCategory?.(cat.categoryId)}
                      className={cn(
                        "flex min-h-6 max-md:min-h-8 w-full items-center justify-between gap-2 rounded px-1 text-left text-xs transition-colors",
                        isActive ? "bg-muted/70 text-foreground" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: tokens.color }}
                          aria-hidden="true"
                        />
                        <span className="truncate font-medium text-foreground">{cat.name}</span>
                      </span>
                      <span className="num shrink-0 text-[11px]">{percent(cat.share, 0)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>

        {/* Right: 6-Month Mini Bar Switcher */}
        {monthSwitcherCard}
      </div>

      {/* 3. Ranked Category List */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <YunshuIcon icon={Layers} size="xs" plate="tinted" tone="accent" decorative />
            <span>分类构成排行（{detail.categories.length} 类）</span>
          </h3>
          {onSelectCategory && (
            <span className="text-[11px] text-muted-foreground">点按分类看深度分析</span>
          )}
        </div>
        <ul className="divide-y divide-border rounded-xl border border-border bg-card">
          {detail.categories.map((cat) => {
            const tokens = resolveCategoryTokens(cat.categoryId, cat.iconKey);
            const barPct = Math.max(4, Math.min(100, Math.round(cat.share * 100)));
            const isHovered = hoveredCategoryId === cat.categoryId;
            const deltaText =
              cat.deltaRatio != null
                ? percent(cat.deltaRatio, 0, true)
                : cat.prevMinor === 0 && cat.amountMinor > 0
                  ? "本月新增"
                  : null;
            const deltaToneCls =
              cat.deltaMinor == null
                ? "border-border bg-muted/60 text-muted-foreground"
                : direction === "expense"
                  ? cat.deltaMinor > 0
                    ? "border-warning/30 bg-warning-bg text-warning"
                    : cat.deltaMinor < 0
                      ? "border-positive/25 bg-positive-bg text-positive"
                      : "border-border bg-muted/60 text-muted-foreground"
                  : cat.deltaMinor > 0
                    ? "border-positive/25 bg-positive-bg text-positive"
                    : cat.deltaMinor < 0
                      ? "border-warning/30 bg-warning-bg text-warning"
                      : "border-border bg-muted/60 text-muted-foreground";

            return (
              <li key={cat.categoryId}>
                <button
                  type="button"
                  onMouseEnter={() => setHoveredCategoryId(cat.categoryId)}
                  onMouseLeave={() => setHoveredCategoryId(null)}
                  onFocus={() => setHoveredCategoryId(cat.categoryId)}
                  onBlur={() => setHoveredCategoryId(null)}
                  onClick={() => onSelectCategory?.(cat.categoryId)}
                  data-testid={`month-cat-row-${cat.categoryId}`}
                  className={cn(
                    "flex min-h-11 w-full flex-col gap-1.5 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
                    isHovered && "bg-muted/40",
                  )}
                >
                  <div className="flex items-center justify-between gap-2.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <CategoryIconBadge categoryId={cat.categoryId} iconKey={cat.iconKey} size="sm" />
                      <span className="truncate text-sm font-medium text-foreground">{cat.name}</span>
                      {cat.count > 0 && (
                        <span className="num shrink-0 text-[11px] text-muted-foreground">
                          {cat.count} 笔
                        </span>
                      )}
                      {deltaText && (
                        <span
                          className={cn(
                            "num shrink-0 rounded-full border px-1.5 py-0 text-[11px] font-medium",
                            deltaToneCls,
                          )}
                        >
                          {deltaText}
                        </span>
                      )}
                    </span>
                    <span className="num flex shrink-0 items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">
                        {money(cat.amountMinor, currency)}
                      </span>
                      <span className="text-xs text-muted-foreground">{percent(cat.share, 1)}</span>
                      {onSelectCategory && (
                        <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                      )}
                    </span>
                  </div>
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                    aria-hidden="true"
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-200"
                      style={{
                        width: `${barPct}%`,
                        backgroundColor: tokens.color,
                      }}
                    />
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      </div>

      {/* 4. Top 3 Merchants of that month */}
      {detail.topMerchants.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <YunshuIcon icon={Store} size="xs" plate="tinted" tone="accent" decorative />
              <span>本月主要商户</span>
            </h3>
            <span className="num text-[11px] text-muted-foreground">
              前 {detail.topMerchants.length} 名
            </span>
          </div>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {detail.topMerchants.map((item) => (
              <li
                key={item.merchant}
                className="flex min-h-11 items-center justify-between gap-2.5 px-3.5 py-2"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <BrandIcon
                    merchant={item.merchant}
                    categoryId={item.primaryCategoryId}
                    size="sm"
                    decorative
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium text-foreground">
                      {item.merchant}
                    </span>
                    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <CategoryIconBadge
                        categoryId={item.primaryCategoryId}
                        iconKey={item.primaryIconKey}
                        size="xs"
                      />
                      <span className="truncate">{item.primaryCategoryName}</span>
                      <span className="num shrink-0">· {item.count} 笔</span>
                    </span>
                  </span>
                </span>
                <span className="num flex shrink-0 items-baseline gap-1.5">
                  <span className="text-sm font-medium text-foreground">
                    {money(item.amountMinor, currency)}
                  </span>
                  <span className="text-xs text-muted-foreground">{percent(item.share, 1)}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
