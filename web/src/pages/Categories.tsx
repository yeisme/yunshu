import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  Activity,
  AlertCircle,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  Compass,
  Layers,
  PieChart,
  Plus,
  ShieldCheck,
  Store,
  Tags,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import { Ledger, type EntryRow, type WriteResult } from "@/mygo";
import { invalidateQueryCache, useGo, useWorkspace } from "@/lib/go";
import { detailQueries, EMPTY_LEDGER_ROWS, mergeLedgerRows, readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { isPreview } from "@/lib/mygo-preview";
import { useSessionImportedEntries } from "@/lib/import-preview";
import {
  syncCategoriesFromBackend,
  useCategories,
  type CategoryKind,
  type CategoryQuickPreset,
  type ManagedCategory,
} from "@/lib/categories";
import {
  CATEGORY_RANGE_OPTIONS,
  deriveCategoryAnalyticsSuite,
  type CategoryDirectionFilter,
  type CategoryMonthPoint,
  type CategoryRangeKey,
  type WeekdayHeatmapCell,
  type WeekdayHeatmapRow,
} from "@/lib/derive/category-analytics";
import { addMonths, money, percent, moneyCompact } from "@/lib/format";
import { usePageAnchors, type PageAnchorItem } from "@/lib/page-anchors";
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
const EMPTY_PAGE_ANCHORS: readonly PageAnchorItem[] = [];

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
 * 分类分析与分类管理工作台：
 * - 统一承载多维分类图表分析（结构 3 视图 / 帕累托 / 多月趋势 3 模式 / 星期热力 / 频次-均价象限）
 * - 完整分类生命周期管理（新建 / 编辑 / 排序 / 归档与恢复 / 合并迁移 + 审计轨迹）
 * - 未归类快速清理与商户规则闭环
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
  const [rangeKey, setRangeKey] = useState<CategoryRangeKey>("6m");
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

  const pageAnchors = useMemo<readonly PageAnchorItem[]>(
    () =>
      activeTab === "analytics"
        ? [
            { id: "cat-overview", label: "总览", icon: Wallet },
            { id: "cat-structure", label: "分类构成", icon: PieChart },
            { id: "cat-trend", label: "近月变化", icon: BarChart3 },
            { id: "cat-heatmap", label: "星期热力", icon: CalendarDays },
            { id: "cat-flow", label: "资金流向", icon: Layers },
          ]
        : activeTab === "manage" ? [
            { id: "cat-budgets", label: "月度预算", icon: Wallet },
            { id: "cat-management", label: "分类管理", icon: Tags },
          ] : [],
    [activeTab],
  );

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
  const formHistory = useLedgerRead(!fullHistory && (createEntryOpen || editEntryTarget || voidEntryTarget) ? readKey("form-history") : null,
    signal => readLedgerMatches({ as_of: cutoff }, signal));
  const sessionImported = useSessionImportedEntries(info?.dataset);

  useEffect(() => {
    void syncCategoriesFromBackend(info?.dataset);
  }, [info?.dataset, version]);

  const { categories, auditLog } = useCategories(info?.dataset);

  const rawRows = rowsRes.data;
  const importedCombined = useMemo(() => {
    const base = rawRows ?? EMPTY_LEDGER_ROWS;
    if (!isPreview() || sessionImported.length === 0) return base;
    const seen = new Set(base.map((r) => r.entry_id));
    return [...sessionImported.filter((r) => !seen.has(r.entry_id)), ...base];
  }, [rawRows, sessionImported]);

  const allRows = useMergedEntryRows(importedCombined, info?.dataset);
  const categoryRows = useMemo(() => categoryDetail.data ? mergeLedgerRows(allRows, categoryDetail.data) : allRows, [allRows, categoryDetail.data]);
  const formRows = fullHistory ? (rowsRes.data ? allRows : undefined) : formHistory.data;
  usePageAnchors(rowsRes.data ? pageAnchors : EMPTY_PAGE_ANCHORS, `categories-${activeTab}`);

  const sources = todayRes.data?.data.source_coverage.sources ?? [];
  const loadedFrom =
    isPreview() && (info?.datasets.find(d => d.key === info.dataset)?.entry_count ?? Infinity) <= 60
      ? (allRows.map((r) => r.business_date).sort()[0] ?? null)
      : null;

  const suite = useMemo(
    () =>
      deriveCategoryAnalyticsSuite({
        rows: allRows,
        categories,
        sources,
        asOf,
        rangeKey,
        direction,
        loadedFrom,
      }),
    [allRows, categories, sources, asOf, rangeKey, direction, loadedFrom],
  );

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
  const uncategorizedCount = fullHistory && rowsRes.data ? suite.uncategorizedEntries.length
    : (uncategorized.data?.status_counts.confirmed ?? 0) + (uncategorized.data?.status_counts.pending ?? 0);

  const topCategory = suite.breakdown.find((b) => b.amountMinor > 0) ?? null;

  return (
    <div className="flex flex-col gap-4" data-testid="categories-page">
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="categories-live-region">
        {liveAnnouncement}
      </div>

      {/* 1. 顶部分区发丝线 Tab 栏（嵌入 PlanningHub 时由顶栏单行导航接管，仅保留精简筛选操作条） */}
      {(!embeddedInHub || activeTab !== "manage") && (
      <div
        className={cn(
          "flex flex-wrap items-center gap-3",
          embeddedInHub
            ? "justify-end"
            : "justify-between border-b border-border max-md:border-b-0 max-md:gap-0",
        )}
      >
        {!embeddedInHub && (
        <div
          role="tablist"
          aria-label="分类工作台分区"
          data-testid="categories-tablist"
          className="-mb-px flex items-center gap-1 max-md:mb-0 max-md:w-full max-md:border-b max-md:border-border"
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
                    className="num rounded-full border border-warning/40 bg-warning-bg px-1.5 py-0 text-[11px] font-medium text-warning"
                    aria-label={`${uncategorizedCount} 笔未归类`}
                  >
                    {uncategorizedCount}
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
            "flex flex-wrap items-center gap-2 max-md:w-full max-md:empty:hidden",
            embeddedInHub ? "pb-0" : "pb-2 max-md:pt-2.5",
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
              className="max-md:order-2 max-md:ml-auto max-md:h-9"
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
      {needsOptIn ? <div role="tabpanel" id="categories-panel-analytics" aria-labelledby="categories-tab-analytics" data-testid="categories-panel-analytics" className="flex flex-wrap items-center gap-3 text-sm">
        <span>统计与对照区间共有 {activeCount} 笔已确认或待确认流水</span>
        <Button size="sm" variant="outline" onClick={() => setRequestedPeriod(periodKey)}>加载完整分类图表</Button>
      </div> : !rowsRes.data && <div aria-busy="true"><Skeleton className="h-28 w-full" /></div>}
      {activeTab === "analytics" && rowsRes.data && (
        <div
          role="tabpanel"
          id="categories-panel-analytics"
          aria-labelledby="categories-tab-analytics"
          data-testid="categories-panel-analytics"
          className="flex flex-col gap-4"
        >
          {/* 顶部 4 格发丝线 KPI 条 */}
          <div id="cat-overview" className="scroll-mt-28 max-md:scroll-mt-24">
            <KpiStrip columns={4} data-testid="category-kpi-strip">
            <KpiCell
              className="border-b sm:border-r xl:border-b-0"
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
              footnote={`${suite.rangeLabel} · 待确认不计入`}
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
                topCategory
                  ? `${money(topCategory.amountMinor, suite.currency)} · ${topCategory.entryCount} 笔`
                  : "暂无活跃分类"
              }
              footnote={
                topCategory ? (
                  <button
                    type="button"
                    onClick={() => setDrillCategoryId(topCategory.categoryId)}
                    className="rounded-sm font-medium text-info-text hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:inline-flex max-md:min-h-9 max-md:items-center"
                  >
                    均价 {topCategory.avgTicketMinor != null ? moneyCompact(topCategory.avgTicketMinor) : "—"} · 查看深度分析 →
                  </button>
                ) : (
                  "确认账目后自动计算"
                )
              }
            />

            <KpiCell
              className="border-b sm:border-r sm:border-b-0"
              label="归类覆盖率"
              icon={<ShieldCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />}
              compactValue
              value={suite.categorizedRatio != null ? percent(suite.categorizedRatio, 1) : "—"}
              unknown={suite.categorizedRatio == null}
              conclusion={
                suite.uncategorizedCount > 0
                  ? `未归类 ${money(suite.uncategorizedMinor, suite.currency)}（${suite.uncategorizedCount} 笔）`
                  : suite.totalConfirmedMinor > 0
                    ? `全部已确认${direction === "expense" ? "支出" : "收入"}均已归类`
                    : "暂无待覆盖记录"
              }
              footnote={
                uncategorizedCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab("rules")}
                    className="rounded-sm font-medium text-warning hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:inline-flex max-md:min-h-9 max-md:items-center"
                  >
                    {suite.uncategorizedCount > 0
                      ? `去清理 ${uncategorizedCount} 笔未归类 →`
                      : `另有 ${uncategorizedCount} 笔${direction === "expense" ? "收入/待确认" : "支出/待确认"}待归类 →`}
                  </button>
                ) : (
                  "归类覆盖完整 · 统计无盲区"
                )
              }
            />

            <KpiCell
              label="集中度与活跃类"
              icon={<Layers className="size-4" strokeWidth={1.75} aria-hidden="true" />}
              compactValue
              value={suite.top3Share != null ? percent(suite.top3Share, 1) : "—"}
              unknown={suite.top3Share == null}
              unit={suite.top3Share != null ? "Top 3" : undefined}
              conclusion={
                suite.activeCategoryCount > 0
                  ? `${suite.activeCategoryCount} / ${Math.max(suite.activeCategoryCount, suite.totalManagedCount)} 个分类有发生`
                  : "暂无发生分类"
              }
              footnote={
                suite.pareto80Count != null
                  ? `前 ${suite.pareto80Count} 类构成 80% 总额`
                  : "按已确认金额计算帕累托集中度"
              }
            />
          </KpiStrip>
          </div>

          {/* 第一排双图（3:2）：结构 4 视图（排行条/增减归因/树图/环形） + 帕累托集中度 */}
          <div className="grid gap-4 xl:grid-cols-5">
            <Section
              anchorId="cat-structure"
              className="xl:col-span-3"
              title="分类构成与同期对比"
              icon={PieChart}
              description="从排行、较上期增减、树图与环形四种视角查看消费构成，点按分类即可下钻明细"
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
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>

            <Section
              className="xl:col-span-2"
              title="核心支出集中度"
              icon={TrendingUp}
              description="柱条为单类金额，折线为累计占比，虚线标出 80% 核心支出分界"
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
              description="查看各月金额堆叠、占比变化、多类走势与月度矩阵，未覆盖月份留白不补 0"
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
                    月度矩阵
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

          {/* 第三排双图（1:1）：星期热力矩阵 + 频次×均价四象限散点 */}
          <div className="grid gap-4 xl:grid-cols-2">
            <Section
              anchorId="cat-heatmap"
              title="分类 × 星期消费热力"
              icon={CalendarDays}
              description="默认按每类行内峰值着色识别周内节奏，可切全局金额视角；点按有数格查明细"
            >
              <CategoryWeekdayHeatmap
                suite={suite}
                onSelectCell={openHeatmapCellSheet}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>

            <Section
              title="消费频次 × 单笔均价象限"
              icon={Compass}
              description="支持对数/线性刻度与排除离群大类，气泡面积 = 总金额，直接定位高频习惯与低频刚性支出"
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
              description="区分刚性固定与高度弹性支出；横条标示最小–最大极差、竖线为月均、蓝点为最新月，支持配置月度参考上限"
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
              description="识别每一类支出究竟高度依赖单一商户（如房租/平台）还是分散在多家商户，助力排查刚性锁死项"
            >
              <CategoryMerchantConcentrationChart
                suite={suite}
                onSelectCategory={(cid) => setDrillCategoryId(cid)}
              />
            </Section>
          </div>

          {/* 第四排通栏（独立 div 包裹防止卡片墙）：资金流向桑基图 */}
          <div className="grid gap-4">
            <Section
              anchorId="cat-flow"
              title="资金流向（来源 → 账户 → 支出分类）"
              icon={Layers}
              description="仅汇总已确认账目流向；当所选区间无收入记录时，诚实展示「账户 → 支出分类」去向，不编造收入"
            >
              <CashFlowSankeyChart
                entries={allRows.filter(
                  (r) => (!suite.from || r.business_date >= suite.from) && (!suite.to || r.business_date <= suite.to),
                )}
                onSelectCategoryId={(cid) => setDrillCategoryId(cid)}
              />
            </Section>
          </div>
        </div>
      )}

      {/* 3. Tab 2：分类管理 */}
      {activeTab === "manage" && rowsRes.data && (
        <div
          role="tabpanel"
          id="categories-panel-manage"
          aria-labelledby="categories-tab-manage"
          data-testid="categories-panel-manage"
          className="grid min-w-0 gap-4"
        >
          {info && <BudgetManagementSection key={version} month={asOf.slice(0, 7)} categories={categories} dataset={info.dataset} />}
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
        categories={categories}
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
        open={activeMonthPoint != null}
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
            allRows={allRows}
            categories={categories}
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
        open={customSheet != null}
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
