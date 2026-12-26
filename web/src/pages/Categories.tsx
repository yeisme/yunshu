import { usePrivacy } from "@/lib/privacy";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  CalendarDays,
  CheckCircle2,
  Compass,
  Layers,
  PieChart,
  Plus,
  ShieldCheck,
  TrendingUp,
  Wallet,
  X,
  AlertCircle,
  BarChart3,
  Tags,
} from "@/lib/ink-icons";
import { Activity, Store } from "lucide-react";
import { Categories, Ledger, type EntryRow, type WriteResult } from "@/mygo";
import { invalidateQueryCache, useGo, useWorkspace } from "@/lib/go";
import { detailQueries, EMPTY_LEDGER_ROWS, mergeLedgerRows, readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import {
  useCategories,
  type CategoryKind,
  type CategoryQuickPreset,
  type ManagedCategory,
} from "@/lib/categories";
import {
  CATEGORY_RANGE_OPTIONS,
  deriveCategoryAnalyticsSuite,
  categoryCurrencyScope,
  type CategoryDirectionFilter,
  type CategoryMonthPoint,
  type CategoryRangeKey,
  type WeekdayHeatmapCell,
  type WeekdayHeatmapRow,
} from "@/lib/derive/category-analytics";
import { addMonths, money, moneyCompact, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { Section } from "@/components/yunshu/Section";
import { BudgetManagementSection } from "@/components/yunshu/budget/BudgetManagementSection";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { LoadError } from "@/components/yunshu/EmptyState";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { YunshuIcon } from "@/components/yunshu/YunshuIcon";
import { flowCurrency } from "@/lib/cashflow-sankey";
import { CashFlowSankeyChart } from "@/components/yunshu/charts/CashFlowSankeyChart";
import { WeekdayCellDetailPanel } from "@/components/yunshu/sidebar/DrilldownAnalyticsPanels";
import { MonthCategoryDetailPanel } from "@/components/yunshu/sidebar/MonthCategoryDetailPanel";
import {
  EntryDetailDrawer,
  EntryFormDialog,
  EntryVoidDialog,
  useMergedEntryRows,
} from "@/components/yunshu/entry";
import {
  CategoryArchiveDialog,
  CategoryDetailDrawer,
  CategoryFormDialog,
  CategoryManagementPanel,
  CategoryMerchantConcentrationChart,
  CategoryMergeDialog,
  CategoryMonthlyTrendChart,
  CategoryParetoChart,
  CategoryQuadrantScatter,
  CategoryRulesPanel,
  CategoryStabilityChart,
  CategoryStructureChart,
  CategoryWeekdayHeatmap,
  type StructureViewMode,
  type TrendViewMode,
} from "@/components/yunshu/category";

export type CategoriesTab = "analytics" | "manage" | "rules";

export interface CategoriesPageProps {
  /** 由 PlanningHub 顶栏单行导航统一控制当前分区，避免双重 Tab 栏。 */
  controlledTab?: CategoriesTab;
  onTabChange?: (next: CategoriesTab) => void;
  embeddedInHub?: boolean;
}

const AUTO_ANALYTICS_ROW_LIMIT = 2000;

const TABS: readonly { id: CategoriesTab; label: string; hint: string }[] = [
  { id: "analytics", label: "图表分析", hint: "占比、帕累托、多月趋势、星期热力与频次象限" },
  { id: "manage", label: "分类管理", hint: "新建、编辑、排序、合并迁移、归档与审计轨迹" },
  { id: "rules", label: "归类与规则", hint: "归类覆盖、未归类清理与商户映射规则" },
] as const;

interface FeedbackState {
  tone: "success" | "error";
  text: string;
}

/**
 * 分类分析与管理：
 * - 统一承载多维分类图表分析（结构 3 视图 / 帕累托 / 多月趋势 3 模式 / 星期热力 / 频次-均价象限）
 * - 完整分类生命周期管理（新建 / 编辑 / 排序 / 归档与恢复 / 合并迁移 + 审计轨迹）
 * - 未归类账目与商户规则
 */
export default function CategoriesPage({
  controlledTab,
  onTabChange,
  embeddedInHub = false,
}: CategoriesPageProps = {}) {
  const { info, version, scopeKey } = useWorkspace();
  const [internalTab, setInternalTab] = useState<CategoriesTab>(() => {
    const req = sessionStorage.getItem("yunshu.categoriesTab");
    if (req === "manage" || req === "rules" || req === "analytics") {
      return req;
    }
    return "analytics";
  });
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = (next: CategoriesTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  useEffect(() => {
    if (!embeddedInHub) {
      sessionStorage.removeItem("yunshu.categoriesTab");
    }
  }, [embeddedInHub]);
  const { masked } = usePrivacy();
  const [preferredCurrency, setPreferredCurrency] = useState("");
  const [rangeKey, setRangeKey] = useState<CategoryRangeKey>("mtd");
  const [direction, setDirection] = useState<CategoryDirectionFilter>("expense");
  const [structureMode, setStructureMode] = useState<StructureViewMode>("bars");
  const [trendMode, setTrendMode] = useState<TrendViewMode>("stacked");

  // 弹窗与右侧抽屉状态
  const [drillCategoryId, setDrillCategoryId] = useState<string | null>(null);
  const [inspectEntry, setInspectEntry] = useState<EntryRow | null>(null);
  const [editEntryTarget, setEditEntryTarget] = useState<EntryRow | null>(null);
  const [voidEntryTarget, setVoidEntryTarget] = useState<EntryRow | null>(null);
  const [createEntryOpen, setCreateEntryOpen] = useState(false);
  const [createEntryCategoryId, setCreateEntryCategoryId] = useState<string | null | undefined>(undefined);

  const [createCatOpen, setCreateCatOpen] = useState(false);
  const [createCatKind, setCreateCatKind] = useState<CategoryKind>("expense");
  const [createCatPreset, setCreateCatPreset] = useState<CategoryQuickPreset | null>(null);
  const [editCatTarget, setEditCatTarget] = useState<ManagedCategory | null>(null);
  const [mergeCatTarget, setMergeCatTarget] = useState<ManagedCategory | null>(null);
  const [archiveCatTarget, setArchiveCatTarget] = useState<ManagedCategory | null>(null);

  const openCreateCategory = (kind: CategoryKind = "expense") => {
    setCreateCatPreset(null);
    setCreateCatKind(kind);
    setCreateCatOpen(true);
  };

  useEffect(() => {
    const onOpenCreateCategory = (ev: Event) => {
      const detail = (ev as CustomEvent<{ kind?: CategoryKind }> | undefined)?.detail;
      const nextKind: CategoryKind =
        detail?.kind === "income" || detail?.kind === "expense" ? detail.kind : "expense";
      setCreateCatPreset(null);
      setCreateCatKind(nextKind);
      setCreateCatOpen(true);
    };
    window.addEventListener("yunshu:open-create-category", onOpenCreateCategory);
    return () => window.removeEventListener("yunshu:open-create-category", onOpenCreateCategory);
  }, []);

  const openCreateFromPreset = (preset: CategoryQuickPreset) => {
    setCreateCatPreset(preset);
    setCreateCatKind(preset.kind);
    setCreateCatOpen(true);
  };

  const [monthSheetKey, setMonthSheetKey] = useState<string | null>(null);
  const [customSheet, setCustomSheet] = useState<{
    title: string;
    subtitle: string;
    headerLeading?: ReactNode;
    body: ReactNode;
    evidenceSummary?: string;
    evidence?: ReactNode;
  } | null>(null);

  // A custom sheet can contain a preformatted amount captured at click time.
  // Close read-only analytics when masking, without discarding any edit form.
  useEffect(() => {
    if (!masked) return;
    setMonthSheetKey(null);
    setCustomSheet(null);
    setDrillCategoryId(null);
  }, [masked]);

  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const tabRefs = useRef<Record<CategoriesTab, HTMLButtonElement | null>>({
    analytics: null,
    manage: null,
    rules: null,
  });

  const todayRes = useGo(() => Ledger.today(), [version], { cacheKey: "ledger.today" });
  const cutoff = todayRes.data?.meta.as_of;
  const asOf = cutoff?.slice(0, 10) ?? "2026-11-30";
  const activeMonth = asOf.slice(0, 7);
  const fastMonthlySummary = useGo(
    () => (cutoff ? Categories.monthlySummaryFast(activeMonth) : Promise.resolve(null)),
    [version, activeMonth, cutoff],
    { cacheKey: "categories.monthly-fast" },
  );
  // Include the comparison period and the six-month trend even for the MTD tab.
  const months = rangeKey === "12m" ? 24 : rangeKey === "6m" ? 12 : 6;
  const from = rangeKey === "all" ? undefined : addMonths(asOf, 1 - months, 1);
  const readKey = (query: unknown) => cutoff ? JSON.stringify([scopeKey, cutoff, query]) : null;
  const period = useLedgerRead(readKey([from, asOf]), () => Ledger.entriesSummary({ from, to: asOf, as_of: cutoff }));
  const uncategorized = useLedgerRead(readKey("uncategorized"), () => Ledger.entriesSummary({ category_id: "uncategorized", as_of: cutoff }));
  const counts = period.data?.status_counts;
  const activeCount = (counts?.confirmed ?? 0) + (counts?.pending ?? 0);
  const [requestedPeriod, setRequestedPeriod] = useState<string | null>(null);
  const periodKey = readKey(from);
  const fullHistory = activeTab !== "analytics" || rangeKey === "all";
  // Large periods still show their exact count. Transfer detailed analytics only on demand.
  const needsOptIn = !fullHistory && activeCount > AUTO_ANALYTICS_ROW_LIMIT && requestedPeriod !== periodKey;
  const rowsRes = useLedgerRead(period.data && !needsOptIn ? readKey([from, fullHistory, activeCount]) : null, async signal => {
    if (fullHistory) return readLedgerMatches({ as_of: cutoff }, signal);
    const queries = ["confirmed", "pending"].filter(status => counts?.[status]).map(status => ({ from, to: asOf, status, as_of: cutoff }));
    const pages = await Promise.all(queries.map(q => readLedgerMatches(q, signal)));
    return pages.flat();
  });
  const categoryDetail = useLedgerRead(!fullHistory && drillCategoryId ? readKey([drillCategoryId, from]) : null,
    signal => readLedgerMatches({ category_id: drillCategoryId!, from, to: asOf, as_of: cutoff }, signal));
  const entryDetail = useLedgerRead(!fullHistory && inspectEntry ? readKey(inspectEntry.entry_id) : null, async signal => {
    const pages = await Promise.all(detailQueries(inspectEntry!).map(q => readLedgerMatches({ ...q, as_of: cutoff }, signal)));
    return mergeLedgerRows(...pages);
  });
  const formHistory = useLedgerRead(
    !fullHistory && (createEntryOpen || editEntryTarget || voidEntryTarget) ? readKey("form-history") : null,
    async () => (await Ledger.queryEntriesPage({ page_size: 200, as_of: cutoff })).rows,
  );

  const { categories, auditLog } = useCategories(info?.dataset);

  const rawRows = rowsRes.data;
  const allRows = useMergedEntryRows(rawRows ?? EMPTY_LEDGER_ROWS, info?.dataset);
  const formRows = fullHistory ? (rowsRes.data ? allRows : undefined) : formHistory.data;

  const sources = todayRes.data?.data.source_coverage.sources ?? [];
  const loadedFrom: string | null = null;

  const scope = useMemo(() => activeTab === "analytics"
    ? categoryCurrencyScope(allRows, categories, rangeKey, asOf, preferredCurrency)
    : { inRange: EMPTY_LEDGER_ROWS, rows: allRows, categories, currency: undefined },
  [activeTab, allRows, categories, rangeKey, asOf, preferredCurrency]);
  const categoryRows = useMemo(() => {
    if (!categoryDetail.data) return scope.rows;
    const matches = categoryDetail.data.filter(row => !scope.currency || flowCurrency(row) === scope.currency);
    return mergeLedgerRows(scope.rows, matches);
  }, [scope, categoryDetail.data]);

  const suite = useMemo(() => deriveCategoryAnalyticsSuite({
    rows: scope.rows, categories: scope.categories, sources, asOf, rangeKey, direction, loadedFrom,
    currency: scope.currency,
  }), [scope, sources, asOf, rangeKey, direction, loadedFrom]);

  const topCategory = suite.breakdown.find((b) => b.amountMinor > 0) ?? null;

  const announce = (tone: "success" | "error", text: string) => {
    setFeedback({ tone, text });
    setLiveAnnouncement(text);
  };

  const reloadAll = () => {
    invalidateQueryCache();
    period.reload();
    uncategorized.reload();
    rowsRes.reload();
    categoryDetail.reload();
    entryDetail.reload();
    formHistory.reload();
    todayRes.reload();
  };

  const handleEntryMutated = (_res: WriteResult, message: string) => {
    announce("success", message);
    reloadAll();
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TABS.length - 1;
    else return;
    e.preventDefault();
    const nextTab = TABS[nextIdx]!.id;
    setActiveTab(nextTab);
    setLiveAnnouncement(`已切换到${TABS[nextIdx]!.label}`);
    tabRefs.current[nextTab]?.focus();
  };

  const openMonthSheet = (month: CategoryMonthPoint) => {
    setCustomSheet(null);
    setMonthSheetKey(month.month);
  };

  const coveredMonths = useMemo(
    () => suite.monthlyTrend.months.filter((m) => m.covered),
    [suite.monthlyTrend.months],
  );
  const activeMonthPoint = useMemo(
    () =>
      monthSheetKey
        ? (suite.monthlyTrend.months.find((m) => m.month === monthSheetKey) ?? null)
        : null,
    [monthSheetKey, suite.monthlyTrend.months],
  );
  const activeCoveredIdx = activeMonthPoint
    ? coveredMonths.findIndex((m) => m.month === activeMonthPoint.month)
    : -1;

  const openHeatmapCellSheet = (row: WeekdayHeatmapRow, cell: WeekdayHeatmapCell) => {
    setMonthSheetKey(null);
    setCustomSheet({
      title: `${row.name} · ${cell.weekdayLabel}`,
      subtitle: `${suite.rangeLabel} · ${cell.count} 笔已确认`,
      headerLeading: <CategoryIconBadge categoryId={row.categoryId} iconKey={row.iconKey} size="md" />,
      evidenceSummary: `星期分布下钻 · 占「${row.name}」${percent(cell.rowRatio, 1)}`,
      evidence: (
        <p className="text-xs text-muted-foreground">
          仅统计区间内业务日落在{cell.weekdayLabel}的已确认记录，按北京时间计算星期归属。
        </p>
      ),
      body: (
        <WeekdayCellDetailPanel
          row={row}
          cell={cell}
          weekdayTotalMinor={suite.weekdayHeatmap.weekdayTotals[cell.weekdayIndex] ?? null}
          currency={suite.currency}
          onSelectEntry={(entry) => {
            setCustomSheet(null);
            setInspectEntry(entry);
          }}
        />
      ),
    });
  };

  if (!todayRes.data && !todayRes.error) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    );
  }
  const readError = todayRes.error ?? period.error ?? uncategorized.error ?? rowsRes.error ?? categoryDetail.error ?? entryDetail.error ?? formHistory.error;
  if (readError) return <LoadError error={readError} onRetry={reloadAll} />;
  const uncategorizedCount = activeTab !== "analytics" && fullHistory && rowsRes.data ? suite.uncategorizedEntries.length
    : (uncategorized.data?.status_counts.confirmed ?? 0) + (uncategorized.data?.status_counts.pending ?? 0);

  const switchCurrency = (code: string) => {
    setPreferredCurrency(code);
    setMonthSheetKey(null);
    setCustomSheet(null);
    setDrillCategoryId(null);
  };

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="categories-page">
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="categories-live-region">
        {liveAnnouncement}
      </div>

      {/* 1. 顶部分区发丝线 Tab 栏（嵌入 PlanningHub 时由顶栏单行导航接管，仅保留精简筛选操作条） */}
      {(!embeddedInHub || activeTab !== "manage") && (
      <div
        className={cn(
          "flex flex-wrap items-center gap-3",
          !embeddedInHub && "justify-between border-b border-border max-md:border-b-0 max-md:gap-0",
        )}
      >
        {!embeddedInHub && (
        <div
          role="tablist"
          aria-label="分类分区"
          data-testid="categories-tablist"
          className="-mb-px flex min-w-0 items-center gap-1 overflow-x-auto max-md:mb-0 max-md:w-full max-md:border-b max-md:border-border"
        >
          {TABS.map((tab, idx) => {
            const active = activeTab === tab.id;
            const showUncatDot = tab.id === "rules" && uncategorizedCount > 0;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                type="button"
                role="tab"
                id={`categories-tab-${tab.id}`}
                aria-selected={active}
                aria-controls={`categories-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                data-testid={`categories-tab-${tab.id}`}
                onClick={() => {
                  setActiveTab(tab.id);
                  setLiveAnnouncement(`已切换到${tab.label}`);
                }}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={cn(
                  "relative inline-flex min-h-10 items-center gap-2 border-b-2 px-3.5 text-sm transition-colors first:pl-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:-mb-px max-md:min-h-11",
                  active
                    ? "border-ring font-semibold text-foreground"
                    : "border-transparent font-medium text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
                {showUncatDot && (
                  <span
                    className="num rounded-full border border-warning/40 bg-warning-bg px-1.5 py-0 text-2xs font-medium text-warning"
                    aria-label={`${uncategorizedCount} 笔未归类`}
                  >
                    全账本 {uncategorizedCount} 笔待归类
                  </span>
                )}
              </button>
            );
          })}
        </div>
        )}

        {/* 窄屏：操作区独占一整行；第一行 = 方向切换 + 新建分类（靠右），第二行 = 时间区间分段控件铺满（order 只改视觉，DOM/键盘序仍是 方向 → 区间 → 新建） */}
        <div
          className={cn(
            "flex w-full min-w-0 flex-wrap items-center gap-2 empty:hidden",
            !embeddedInHub && "pb-2 max-md:pt-2.5",
          )}
        >
          {activeTab === "analytics" && (
            <>
              <ToggleGroup
                type="single"
                size="sm"
                variant="segmented"
                value={direction}
                onValueChange={(v) => v && setDirection(v as CategoryDirectionFilter)}
                aria-label="切换分析方向"
                className="max-md:order-1"
              >
                <ToggleGroupItem
                  value="expense"
                  className="px-2.5 text-xs max-md:data-[variant=segmented]:h-9 max-md:data-[variant=segmented]:min-w-14"
                  data-testid="cat-dir-expense"
                >
                  支出
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="income"
                  className="px-2.5 text-xs max-md:data-[variant=segmented]:h-9 max-md:data-[variant=segmented]:min-w-14"
                  data-testid="cat-dir-income"
                >
                  收入
                </ToggleGroupItem>
              </ToggleGroup>

              <ToggleGroup
                type="single"
                size="sm"
                variant="segmented"
                value={rangeKey}
                onValueChange={(v) => v && setRangeKey(v as CategoryRangeKey)}
                aria-label="选择分析时间区间"
                className="max-md:order-3 max-md:w-full"
              >
                {CATEGORY_RANGE_OPTIONS.map((opt) => (
                  <ToggleGroupItem
                    key={opt.key}
                    value={opt.key}
                    className="px-2.5 text-xs max-md:data-[variant=segmented]:h-9 max-md:flex-1 max-md:px-1"
                    data-testid={`cat-range-${opt.key}`}
                  >
                    {opt.shortLabel}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </>
          )}

          {activeTab !== "manage" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => openCreateCategory("expense")}
              data-testid="categories-toolbar-new-cat-btn"
              className="ml-auto max-md:order-2 max-md:ml-auto max-md:h-9"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              新建分类
            </Button>
          )}
        </div>
      </div>
      )}

      {/* 行内异步写反馈条 */}
      {feedback && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          aria-live={feedback.tone === "error" ? "assertive" : "polite"}
          data-testid="categories-feedback-banner"
          className={cn(
            "flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs",
            feedback.tone === "success"
              ? "border-positive/35 bg-positive-bg text-positive"
              : "border-negative/40 bg-negative-bg text-negative",
          )}
        >
          <span className="flex min-w-0 items-center gap-2 text-foreground">
            {feedback.tone === "success" ? (
              <CheckCircle2 className="size-4 shrink-0 text-positive" aria-hidden="true" />
            ) : (
              <AlertCircle className="size-4 shrink-0 text-negative" aria-hidden="true" />
            )}
            <span className="truncate">{feedback.text}</span>
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="max-md:min-h-9 max-md:min-w-9"
            aria-label="关闭提示"
            onClick={() => setFeedback(null)}
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}

      {/* 2. Tab 1：分类多维图表分析 */}
      {needsOptIn ? <div role="tabpanel" id="categories-panel-analytics" aria-labelledby="categories-tab-analytics" data-testid="categories-panel-analytics" className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm">
        <span className="min-w-0 text-muted-foreground">
          所选时段和对比时段共 <span className="num font-medium text-foreground">{activeCount}</span> 笔账目
          {fastMonthlySummary.data && !masked
            ? `（本月共 ${fastMonthlySummary.data.total_count} 笔 · 支出 ${money(fastMonthlySummary.data.total_expense_minor)} · ${fastMonthlySummary.data.items.length} 个分类）`
            : ""}
        </span>
        <Button size="sm" variant="outline" className="max-md:h-9" onClick={() => setRequestedPeriod(periodKey)}>加载完整分类图表</Button>
      </div> : !rowsRes.data && <div aria-busy="true"><Skeleton className="h-28 w-full" /></div>}
      {activeTab === "analytics" && rowsRes.data && (
        <div
          role="tabpanel"
          id="categories-panel-analytics"
          aria-labelledby="categories-tab-analytics"
          data-testid="categories-panel-analytics"
          className="flex min-w-0 flex-col gap-4"
        >
          {/* 顶部 4 格暖纸分类副单条（衔接规划顶卡与资金流向沙盘） */}
          <div id="cat-overview" className="scroll-mt-28 max-md:scroll-mt-24">
            <KpiStrip
              columns={4}
              data-testid="category-kpi-strip"
              className="border-border bg-[color-mix(in_oklab,var(--paper)_60%,var(--card))] shadow-xs"
            >
              <KpiCell
                className="border-b bg-[color-mix(in_oklab,var(--primary)_4%,transparent)] sm:border-r xl:border-b-0"
                label={direction === "expense" ? "区间已确认支出" : "区间已确认收入"}
                icon={<Wallet className="size-4" strokeWidth={1.75} aria-hidden="true" />}
                value={suite.totalConfirmedMinor > 0 ? money(suite.totalConfirmedMinor, suite.currency) : "—"}
                unknown={suite.totalConfirmedMinor === 0}
                badge={
                  suite.totalDeltaRatio != null && suite.totalDeltaMinor != null ? (
                    <DeltaBadge
                      state={
                        suite.totalDeltaMinor > 0
                          ? "up"
                          : suite.totalDeltaMinor < 0
                            ? "down"
                            : "flat"
                      }
                      ratio={suite.totalDeltaRatio}
                      className={cn(
                        "font-semibold [&_.opacity-80]:opacity-100",
                        suite.totalDeltaMinor > 0 &&
                          "text-[color-mix(in_oklab,var(--state-negative)_74%,var(--foreground))]",
                        suite.totalDeltaMinor < 0 &&
                          "text-[color-mix(in_oklab,var(--state-positive)_74%,var(--foreground))]",
                      )}
                    />
                  ) : (
                    <DeltaBadge state="not_comparable" reason="不可比" />
                  )
                }
                conclusion={
                  suite.confirmedCount > 0
                    ? `${suite.confirmedCount} 笔已确认${suite.pendingCount > 0 ? ` · 另有 ${suite.pendingCount} 笔待确认` : ""}`
                    : "本区间暂无已确认记录"
                }
                footnote={
                  <span className="inline-flex flex-wrap items-center gap-x-1.5">
                    <span className="num whitespace-nowrap">
                      {suite.rangeLabel} · {suite.currency ?? "CNY"}
                    </span>
                    <span className="whitespace-nowrap">不含待确认</span>
                  </span>
                }
              />

              <KpiCell
                className="border-b xl:border-r xl:border-b-0"
                label={direction === "expense" ? "第一大支出分类" : "第一大收入分类"}
                icon={<BarChart3 className="size-4" strokeWidth={1.75} aria-hidden="true" />}
                compactValue
                value={topCategory ? topCategory.name : "—"}
                unknown={!topCategory}
                unit={topCategory ? percent(topCategory.share, 1) : undefined}
                conclusion={
                  topCategory ? (
                    <div className="flex flex-col gap-1.5">
                      <span className="num">
                        {masked ? "••••" : money(topCategory.amountMinor, suite.currency)} · {topCategory.entryCount} 笔
                      </span>
                      <div
                        aria-hidden="true"
                        className="ys-pencil-track h-2 w-full"
                        data-testid="category-top1-meter"
                      >
                        <div
                          className="ys-pencil-fill bg-primary/85 transition-all"
                          style={{
                            width: masked || topCategory.share == null
                              ? "0%"
                              : `${Math.min(100, Math.max(0, topCategory.share * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  ) : (
                    "暂无活跃分类"
                  )
                }
                footnote={
                  topCategory ? (
                    <button
                      type="button"
                      onClick={() => setDrillCategoryId(topCategory.categoryId)}
                      className="rounded-sm font-medium text-info-text hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:inline-flex max-md:min-h-9 max-md:items-center"
                    >
                      笔均 {masked ? "••••" : topCategory.avgTicketMinor != null ? moneyCompact(topCategory.avgTicketMinor) : "—"} · 查看明细 →
                    </button>
                  ) : (
                    "确认账目后自动计算"
                  )
                }
              />

              <KpiCell
                className="border-b sm:border-r sm:border-b-0"
                label={direction === "expense" ? "已确认支出覆盖率" : "已确认收入覆盖率"}
                icon={<ShieldCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />}
                compactValue
                value={suite.categorizedRatio != null ? percent(suite.categorizedRatio, 1) : "—"}
                unknown={suite.categorizedRatio == null}
                conclusion={
                  suite.uncategorizedCount > 0
                    ? `未归类 ${masked ? "••••" : money(suite.uncategorizedMinor, suite.currency)}（${suite.uncategorizedCount} 笔）`
                    : suite.totalConfirmedMinor > 0
                      ? `本区间已确认${direction === "expense" ? "支出" : "收入"}全覆盖`
                      : "暂无待覆盖记录"
                }
                footnote={
                  uncategorizedCount > 0 ? (
                    <button
                      type="button"
                      onClick={() => setActiveTab("rules")}
                      className="inline-flex items-center rounded-sm font-medium text-[color-mix(in_oklab,var(--state-warning)_62%,var(--foreground))] hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9"
                    >
                      {suite.uncategorizedCount > 0
                        ? `去清理 ${uncategorizedCount} 笔未归类 →`
                        : `全账本另有 ${uncategorizedCount} 笔待归类 →`}
                    </button>
                  ) : (
                    "归类覆盖完整 · 统计无盲区"
                  )
                }
              />

              <KpiCell
                label="前三类占比"
                icon={<Layers className="size-4" strokeWidth={1.75} aria-hidden="true" />}
                compactValue
                value={suite.top3Share != null ? percent(suite.top3Share, 1) : "—"}
                unknown={suite.top3Share == null}
                conclusion={
                  suite.activeCategoryCount > 0 ? (
                    <div className="flex flex-col gap-1.5">
                      <span className="num">
                        {suite.activeCategoryCount} / {Math.max(suite.activeCategoryCount, suite.totalManagedCount)} 个分类有记录
                      </span>
                      {suite.top3Share != null && (
                        <div
                          aria-hidden="true"
                          className="ys-pencil-track h-2 w-full"
                          data-testid="category-top3-meter"
                        >
                          <div
                            className="ys-pencil-fill bg-chart-2/85 transition-all"
                            style={{
                              width: masked
                                ? "0%"
                                : `${Math.min(100, Math.max(0, suite.top3Share * 100))}%`,
                            }}
                          />
                        </div>
                      )}
                    </div>
                  ) : (
                    "暂无记录分类"
                  )
                }
                footnote={
                  suite.pareto80Count != null
                    ? `前 ${suite.pareto80Count} 类构成 80% 总额`
                    : "按已确认金额计算集中度"
                }
              />
            </KpiStrip>
          </div>

          <section id="cat-flow" aria-label="资金流向" className="scroll-mt-28 max-md:scroll-mt-24">
            <CashFlowSankeyChart
              entries={scope.inRange}
              currency={scope.currency}
              onCurrencyChange={switchCurrency}
              period={`${suite.from} 至 ${suite.to}`}
              onSelectCategoryId={(id, side) => { setDirection(side); setDrillCategoryId(id); }}
              onSelectEntry={setInspectEntry}
            />
          </section>

          {!masked && scope.rows.length > 0 && <>
          {/* 第一排双图（3:2）：结构 4 视图（排行条/增减归因/树图/环形） + 帕累托集中度 */}
          <div className="grid gap-4 xl:grid-cols-5">
            <Section
              anchorId="cat-structure"
              className="xl:col-span-3"
              title="分类构成与同期对比"
              icon={PieChart}
              description="点选分类查看明细，切换图表可比较上期变化"
              action={
                <ToggleGroup
                  type="single"
                  size="sm"
                  variant="segmented"
                  value={structureMode}
                  onValueChange={(v) => v && setStructureMode(v as StructureViewMode)}
                  aria-label="切换分类构成视图"
                >
                  <ToggleGroupItem value="bars" className="px-2 text-xs max-md:h-9" data-testid="struct-mode-bars">
                    排行条
                  </ToggleGroupItem>
                  <ToggleGroupItem value="delta" className="px-2 text-xs max-md:h-9" data-testid="struct-mode-delta">
                    增减归因
                  </ToggleGroupItem>
                  <ToggleGroupItem value="treemap" className="px-2 text-xs max-md:h-9" data-testid="struct-mode-treemap">
                    树图
                  </ToggleGroupItem>
                  <ToggleGroupItem value="donut" className="px-2 text-xs max-md:h-9" data-testid="struct-mode-donut">
                    环形
                  </ToggleGroupItem>
                </ToggleGroup>
              }
            >
              <CategoryStructureChart
                suite={suite}
                mode={structureMode}
                selectedCategoryId={drillCategoryId}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>

            <Section
              className="xl:col-span-2"
              title={direction === "expense" ? "核心支出集中度" : "核心收入集中度"}
              icon={TrendingUp}
              description="柱条为单类金额，折线为累计占比，虚线标出累计 80% 的分界"
            >
              <CategoryParetoChart
                suite={suite}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>
          </div>

          {/* 第二排通栏（独立 div 包裹防止卡片墙）：多月分类演变趋势（4 模式） */}
          <div className="grid gap-4">
            <Section
              anchorId="cat-trend"
              title="近几个月分类变化"
              icon={BarChart3}
              description="按月查看金额、占比和分类走势。缺少账单的月份留白。"
              action={
                <ToggleGroup
                  type="single"
                  size="sm"
                  variant="segmented"
                  value={trendMode}
                  onValueChange={(v) => v && setTrendMode(v as TrendViewMode)}
                  aria-label="切换多月趋势视图"
                >
                  <ToggleGroupItem value="stacked" className="px-2 text-xs max-md:h-9" data-testid="trend-mode-stacked">
                    堆叠金额
                  </ToggleGroupItem>
                  <ToggleGroupItem value="share" className="px-2 text-xs max-md:h-9" data-testid="trend-mode-share">
                    占比漂移
                  </ToggleGroupItem>
                  <ToggleGroupItem value="compare" className="px-2 text-xs max-md:h-9" data-testid="trend-mode-compare">
                    多类折线
                  </ToggleGroupItem>
                  <ToggleGroupItem value="matrix" className="px-2 text-xs max-md:h-9" data-testid="trend-mode-matrix">
                    月度热力表
                  </ToggleGroupItem>
                </ToggleGroup>
              }
            >
              <CategoryMonthlyTrendChart
                suite={suite}
                mode={trendMode}
                onSelectMonth={openMonthSheet}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>
          </div>

          {/* 第三排双图（1:1）：星期热力图 + 频次×均价四象限散点 */}
          <div className="grid gap-4 xl:grid-cols-2">
            <Section
              anchorId="cat-heatmap"
              title={direction === "expense" ? "分类 × 星期消费热力" : "分类 × 星期收入热力"}
              icon={CalendarDays}
              description="按星期查看每一类的收支，点选有金额的日期查看明细"
            >
              <CategoryWeekdayHeatmap
                suite={suite}
                onSelectCell={openHeatmapCellSheet}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>

            <Section
              title={direction === "expense" ? "消费频次 × 单笔均价象限" : "收入频次 × 单笔均额象限"}
              icon={Compass}
              description="横轴是笔数，纵轴是笔均金额。圆越大，合计越高。"
            >
              <CategoryQuadrantScatter
                suite={suite}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>
          </div>

          {/* 第四排双图（1:1）：月度稳定性与预算参照 + 分类×商户集中度剖析 */}
          <div className="grid gap-4 xl:grid-cols-2">
            <Section
              title="分类月度稳定性与预算参照"
              icon={Activity}
              description="横条表示各月金额的范围，竖线是月均，圆点是最近一个月。"
            >
              <CategoryStabilityChart
                suite={suite}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
                onConfigureBudget={(cid) => {
                  const target = categories.find((c) => c.category_id === cid);
                  if (target) setEditCatTarget(target);
                }}
              />
            </Section>

            <Section
              title="分类 × 商户集中度剖析"
              icon={Store}
              description="查看各分类里金额最高的商户及其占比。"
            >
              <CategoryMerchantConcentrationChart
                suite={suite}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>
          </div>
          </>}
        </div>
      )}

      {/* 3. Tab 2：分类管理（V4 器物主角：黄铜扣预算信封 + 安静台面分类目录） */}
      {activeTab === "manage" && rowsRes.data && (
        <div
          role="tabpanel"
          id="categories-panel-manage"
          aria-labelledby="categories-tab-manage"
          data-testid="categories-panel-manage"
          className="grid min-w-0 gap-5"
        >
          {info && (
            <BudgetManagementSection
              key={version}
              month={asOf.slice(0, 7)}
              categories={categories}
              dataset={info.dataset}
              onSelectCategory={(cid) => setDrillCategoryId(cid)}
            />
          )}
          <div id="cat-management" className="min-w-0 scroll-mt-28 max-md:scroll-mt-24">
            <CategoryManagementPanel
              categories={categories}
              auditLog={auditLog}
              allRows={allRows}
              asOfMonth={asOf.slice(0, 7)}
              dataset={info?.dataset}
              onCreateClick={() => openCreateCategory("expense")}
              onCreateFromPreset={(preset) => openCreateFromPreset(preset)}
              onEditClick={(cat) => setEditCatTarget(cat)}
              onMergeClick={(cat) => setMergeCatTarget(cat)}
              onArchiveClick={(cat) => setArchiveCatTarget(cat)}
              onAnalyzeClick={(cid) => setDrillCategoryId(cid)}
              onCreateEntryForCategory={(catId) => {
                setCreateEntryCategoryId(catId);
                setCreateEntryOpen(true);
              }}
              onActionSuccess={(_receipt, msg) => announce("success", msg)}
              onActionError={(msg) => announce("error", msg)}
            />
          </div>
        </div>
      )}

      {/* 4. Tab 3：归类覆盖、未归类清理与规则 */}
      {activeTab === "rules" && rowsRes.data && (
        <div
          role="tabpanel"
          id="categories-panel-rules"
          aria-labelledby="categories-tab-rules"
          data-testid="categories-panel-rules"
          className="min-w-0"
        >
          <CategoryRulesPanel
            suite={suite}
            allRows={allRows}
            categories={categories}
            dataset={info?.dataset}
            workspaceVersion={version}
            onEntryMutated={handleEntryMutated}
            onRulesApplied={reloadAll}
            onActionSuccess={(msg) => announce("success", msg)}
            onActionError={(msg) => announce("error", msg)}
            onSelectCategory={(cid) => setDrillCategoryId(cid)}
            onCreateCategoryWithKind={(k) => openCreateCategory(k)}
          />
        </div>
      )}

      {/* 分类深度分析侧边栏 */}
      <CategoryDetailDrawer
        categoryId={fullHistory || categoryDetail.data ? drillCategoryId : null}
        suite={suite}
        rows={categoryRows}
        categories={scope.categories}
        sources={sources}
        asOf={asOf}
        loadedFrom={loadedFrom}
        onClose={() => setDrillCategoryId(null)}
        onSelectEntry={(entry) => {
          setDrillCategoryId(null);
          setInspectEntry(entry);
        }}
        onCreateEntryForCategory={(catId) => {
          setCreateEntryCategoryId(catId);
          setCreateEntryOpen(true);
        }}
        onEditCategory={(cat) => setEditCatTarget(cat)}
      />

      {/* 月度分类构成旗舰下钻 / 星期单元格下钻侧边栏 */}
      <ChartDetailSheet
        open={!masked && activeMonthPoint != null}
        onClose={() => setMonthSheetKey(null)}
        size="md"
        headerLeading={<YunshuIcon icon={CalendarDays} tone="accent" size="md" decorative />}
        title={activeMonthPoint ? `${activeMonthPoint.month} 分类构成` : ""}
        subtitle={
          activeMonthPoint
            ? activeMonthPoint.covered
              ? `${activeMonthPoint.entryCount} 笔已确认 · 合计 ${money(activeMonthPoint.totalMinor, suite.currency)}`
              : "该月无来源覆盖（无数据，非 0）"
            : undefined
        }
        evidenceSummary={
          activeMonthPoint?.covered ? "口径核验 · 来源覆盖完整" : "口径核验 · 该月存在覆盖缺口"
        }
        evidence={
          activeMonthPoint ? (
            <p className="text-xs text-muted-foreground">
              {activeMonthPoint.covered
                ? `按 ${activeMonthPoint.month} 业务日汇总已确认${direction === "expense" ? "支出" : "收入"}；待确认与作废不计入。`
                : `账单来源未覆盖 ${activeMonthPoint.month}，图表以斜线纹理标示缺口，不按 0 参与趋势或月均计算。`}
            </p>
          ) : undefined
        }
        navigation={
          coveredMonths.length > 1 && activeCoveredIdx >= 0
            ? {
                index: activeCoveredIdx,
                total: coveredMonths.length,
                prevLabel: "上一月",
                nextLabel: "下一月",
                onPrev: () => {
                  const prev = coveredMonths[Math.max(0, activeCoveredIdx - 1)];
                  if (prev) setMonthSheetKey(prev.month);
                },
                onNext: () => {
                  const next = coveredMonths[Math.min(coveredMonths.length - 1, activeCoveredIdx + 1)];
                  if (next) setMonthSheetKey(next.month);
                },
              }
            : undefined
        }
      >
        {activeMonthPoint ? (
          <MonthCategoryDetailPanel
            month={activeMonthPoint}
            months={suite.monthlyTrend.months}
            allRows={scope.rows}
            categories={scope.categories}
            direction={direction}
            currency={suite.currency}
            onSelectCategory={(cid) => {
              setMonthSheetKey(null);
              setDrillCategoryId(cid);
            }}
            onSelectMonth={(mKey) => setMonthSheetKey(mKey)}
          />
        ) : null}
      </ChartDetailSheet>

      <ChartDetailSheet
        open={!masked && customSheet != null}
        onClose={() => setCustomSheet(null)}
        headerLeading={customSheet?.headerLeading}
        title={customSheet?.title ?? ""}
        subtitle={customSheet?.subtitle}
        evidenceSummary={customSheet?.evidenceSummary}
        evidence={customSheet?.evidence}
      >
        {customSheet?.body}
      </ChartDetailSheet>

      {/* 单笔账目详情抽屉（支持从分类抽屉/热力格无缝切入） */}
      <EntryDetailDrawer
        row={fullHistory || entryDetail.data ? inspectEntry : null}
        allRows={entryDetail.data ?? allRows}
        onClose={() => setInspectEntry(null)}
        onSelectEntry={(next) => setInspectEntry(next)}
        onEdit={(row) => setEditEntryTarget(row)}
        onVoid={(row) => setVoidEntryTarget(row)}
        onMutated={handleEntryMutated}
      />

      {/* 记一笔（从分类下钻预填该分类） */}
      <EntryFormDialog
        mode="create"
        open={createEntryOpen && !!formRows}
        onClose={() => {
          setCreateEntryOpen(false);
          setCreateEntryCategoryId(undefined);
        }}
        existingRows={formRows ?? EMPTY_LEDGER_ROWS}
        initialCategoryId={createEntryCategoryId}
        onSuccess={handleEntryMutated}
      />

      {/* 编辑账目 */}
      <EntryFormDialog
        mode="edit"
        open={editEntryTarget != null && !!formRows}
        entry={editEntryTarget}
        onClose={() => setEditEntryTarget(null)}
        existingRows={formRows ?? EMPTY_LEDGER_ROWS}
        onSuccess={handleEntryMutated}
        onRefreshRequested={reloadAll}
      />

      {/* 作废账目 */}
      <EntryVoidDialog
        open={voidEntryTarget != null && !!formRows}
        entry={voidEntryTarget}
        allRows={formRows ?? EMPTY_LEDGER_ROWS}
        onClose={() => setVoidEntryTarget(null)}
        onVoided={handleEntryMutated}
        onRefreshRequested={reloadAll}
      />

      {/* 新建分类弹窗 */}
      <CategoryFormDialog
        mode="create"
        open={createCatOpen}
        initialKind={createCatKind}
        preset={createCatPreset}
        existingCategories={categories}
        dataset={info?.dataset}
        onClose={() => {
          setCreateCatOpen(false);
          setCreateCatPreset(null);
        }}
        onSaved={(_res, msg) => announce("success", msg)}
      />

      {/* 编辑分类弹窗 */}
      <CategoryFormDialog
        mode="edit"
        open={editCatTarget != null}
        category={editCatTarget}
        existingCategories={categories}
        dataset={info?.dataset}
        onClose={() => setEditCatTarget(null)}
        onSaved={(_res, msg) => announce("success", msg)}
      />

      {/* 分类停用并归档二次确认弹窗 */}
      <CategoryArchiveDialog
        open={archiveCatTarget != null}
        category={archiveCatTarget}
        allRows={allRows}
        dataset={info?.dataset}
        onClose={() => setArchiveCatTarget(null)}
        onArchived={(_res, msg) => announce("success", msg)}
      />

      {/* 分类合并与账目迁移弹窗 */}
      <CategoryMergeDialog
        open={mergeCatTarget != null}
        source={mergeCatTarget}
        categories={categories}
        allRows={allRows}
        dataset={info?.dataset}
        onClose={() => setMergeCatTarget(null)}
        onMerged={(_res, msg) => {
          announce("success", msg);
          reloadAll();
        }}
      />
    </div>
  );
}

export { Tags };
