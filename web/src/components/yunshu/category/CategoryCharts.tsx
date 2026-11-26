import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  Scatter,
  ScatterChart,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { CategoryShare, EntryRow } from "@/mygo";
import { resolveCategoryIcon } from "@/lib/categories";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryBreakdownItem,
  type CategoryMonthPoint,
  type CategoryScatterPoint,
  type WeekdayHeatmapCell,
  type WeekdayHeatmapRow,
} from "@/lib/derive/category-analytics";
import { money, moneyCompact, moneyLabel, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import { CategoryTreemap } from "@/components/yunshu/charts/EchartsPanels";
import {
  ChartEmptyState,
  ChartSparseSummary,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  GAP_PATTERN,
  GapLegendSwatch,
  GapPatternDef,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
} from "@/components/yunshu/charts/shared";

// ===========================================================================
// 1. 分类结构视图：排行与环比条 / 增减归因发散条 / 面积树图 / 环形构成
// ===========================================================================

export type StructureViewMode = "bars" | "delta" | "treemap" | "donut";
type BarSortKey = "amount" | "delta" | "count" | "avg";

export function CategoryStructureChart({
  suite,
  mode,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  mode: StructureViewMode;
  onSelectCategory: (categoryId: string) => void;
}) {
  const t = useAccessibleChartTheme();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [barSort, setBarSort] = useState<BarSortKey>("amount");

  const activeItems = useMemo(
    () => suite.breakdown.filter((item) => item.amountMinor > 0),
    [suite.breakdown],
  );

  // 未归类置顶提醒，其余支持按金额 / 增量 / 笔数 / 均价排序
  const orderedForBars = useMemo(() => {
    const uncat = activeItems.filter((i) => i.categoryId === UNCATEGORIZED_ID);
    const rest = [...activeItems.filter((i) => i.categoryId !== UNCATEGORIZED_ID)];
    rest.sort((a, b) => {
      if (barSort === "delta") {
        const da = a.deltaMinor ?? Number.NEGATIVE_INFINITY;
        const db = b.deltaMinor ?? Number.NEGATIVE_INFINITY;
        if (db !== da) return db - da;
      } else if (barSort === "count") {
        if (b.entryCount !== a.entryCount) return b.entryCount - a.entryCount;
      } else if (barSort === "avg") {
        const aa = a.avgTicketMinor ?? 0;
        const ab = b.avgTicketMinor ?? 0;
        if (ab !== aa) return ab - aa;
      }
      return b.amountMinor - a.amountMinor;
    });
    return [...uncat, ...rest];
  }, [activeItems, barSort]);

  // 增幅最大的正常分类（用于系统蓝单点强调），无上期对照时标第一大分类
  const { topAccentId, accentReason } = useMemo(() => {
    const candidates = activeItems.filter(
      (i) => i.categoryId !== UNCATEGORIZED_ID && i.deltaMinor != null && i.deltaMinor > 0,
    );
    if (candidates.length > 0) {
      candidates.sort((a, b) => (b.deltaMinor ?? 0) - (a.deltaMinor ?? 0));
      return { topAccentId: candidates[0]?.categoryId ?? null, accentReason: "蓝条 = 本期增量最大" };
    }
    const first = activeItems.find((i) => i.categoryId !== UNCATEGORIZED_ID);
    return { topAccentId: first?.categoryId ?? null, accentReason: "蓝条 = 占比最高" };
  }, [activeItems]);

  if (suite.totalConfirmedMinor === 0 || activeItems.length === 0) {
    return (
      <ChartEmptyState
        variant="zero"
        reason="当前区间暂无已确认记录"
        detail={
          suite.pendingCount > 0
            ? `另有 ${suite.pendingCount} 笔待确认（${money(suite.pendingMinor)}），确认入账后会出现在分类构成中。`
            : "来源已覆盖，本区间没有已确认分类消费。"
        }
      />
    );
  }

  // ---- 模式 D：同期增减归因（居中零轴发散条形图） ----
  if (mode === "delta") {
    const { comparable, netDeltaMinor, totalIncreaseMinor, totalDecreaseMinor, items: deltaItems } =
      suite.deltaBreakdown;
    if (!comparable) {
      return (
        <ChartEmptyState
          variant="unavailable"
          reason="上期来源未完全覆盖，无法计算增减归因"
          detail="切换到「本月」「近 3 月」或「近 6 月」等具备同期可比来源的区间，即可查看各分类增量与减量拆解。"
        />
      );
    }
    if (deltaItems.length === 0) {
      return (
        <ChartEmptyState
          variant="zero"
          reason="本期与上期各分类金额完全持平"
          detail="区间内没有发生正负差额变动。"
        />
      );
    }
    const maxAbsDelta = Math.max(100, ...deltaItems.map((d) => Math.abs(d.deltaMinor)));
    const isExpense = suite.direction === "expense";

    return (
      <div className="flex flex-col gap-3" data-testid="category-delta-view">
        {/* 净变动三栏摘要条 */}
        <div className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border bg-muted/20">
          <div className="flex flex-col gap-0.5 px-3 py-2">
            <span className="text-[11px] text-muted-foreground">区间净变动</span>
            <span
              className={cn(
                "num text-sm font-semibold max-md:whitespace-nowrap",
                netDeltaMinor == null
                  ? "text-muted-foreground"
                  : netDeltaMinor > 0
                    ? isExpense
                      ? "text-negative"
                      : "text-positive"
                    : netDeltaMinor < 0
                      ? isExpense
                        ? "text-positive"
                        : "text-negative"
                      : "text-foreground",
              )}
            >
              {netDeltaMinor != null ? money(netDeltaMinor, suite.currency, { sign: true }) : "—"}
            </span>
          </div>
          <div className="flex flex-col gap-0.5 px-3 py-2">
            <span className="text-[11px] text-muted-foreground">增项合计</span>
            <span className={cn("num text-sm font-semibold max-md:whitespace-nowrap", isExpense ? "text-negative" : "text-positive")}>
              +{moneyLabel(totalIncreaseMinor, suite.currency)}
            </span>
          </div>
          <div className="flex flex-col gap-0.5 px-3 py-2">
            <span className="text-[11px] text-muted-foreground">降项合计</span>
            <span className={cn("num text-sm font-semibold max-md:whitespace-nowrap", isExpense ? "text-positive" : "text-negative")}>
              {totalDecreaseMinor < 0 ? `−${moneyLabel(Math.abs(totalDecreaseMinor), suite.currency)}` : "—"}
            </span>
          </div>
        </div>

        <ChartUnitBar
          unit="元（较上期差额）"
          right={
            <span>
              对比上期 {suite.prevFrom?.slice(0, 7)} 至 {suite.prevTo?.slice(0, 7)} · 按变动幅度降序
            </span>
          }
        />

        <ul className="flex flex-col divide-y divide-border/70" aria-label="分类较上期增减归因">
          {deltaItems.slice(0, 10).map((item) => {
            const Icon = resolveCategoryIcon(item.categoryId, item.iconKey);
            const isUp = item.deltaMinor > 0;
            const pct = Math.max(4, Math.min(100, (Math.abs(item.deltaMinor) / maxAbsDelta) * 100));
            const barColor = isUp
              ? isExpense
                ? "var(--state-negative)"
                : "var(--state-positive)"
              : isExpense
                ? "var(--state-positive)"
                : "var(--state-negative)";
            const textCls = isUp
              ? isExpense
                ? "text-negative"
                : "text-positive"
              : isExpense
                ? "text-positive"
                : "text-negative";

            return (
              <li key={item.categoryId}>
                <button
                  type="button"
                  onClick={() => onSelectCategory(item.categoryId)}
                  className="grid min-h-11 w-full grid-cols-[minmax(0,6.5rem)_1fr_auto] items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50 max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-1.5 max-md:py-2.5"
                  aria-label={`${item.name}，较上期${isUp ? "增加" : "减少"} ${money(Math.abs(item.deltaMinor), suite.currency)}，点击查看分类分析`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
                  </span>

                  {/* 居中零轴左右发散条（窄屏：order-3 + 跨两列 = 第二行整宽，上期/本期标签不再被挤成两行） */}
                  <span className="flex flex-col gap-1 max-md:order-3 max-md:col-span-2">
                    <span className="grid h-2.5 w-full grid-cols-2 items-center" aria-hidden="true">
                      <span className="flex h-full justify-end border-r border-border pr-0.5">
                        {!isUp && (
                          <span
                            className="block h-full rounded-l-sm"
                            style={{ width: `${pct}%`, backgroundColor: barColor }}
                          />
                        )}
                      </span>
                      <span className="flex h-full justify-start pl-0.5">
                        {isUp && (
                          <span
                            className="block h-full rounded-r-sm"
                            style={{ width: `${pct}%`, backgroundColor: barColor }}
                          />
                        )}
                      </span>
                    </span>
                    <span className="num flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>上期 {moneyCompact(item.prevMinor)}</span>
                      <span>本期 {moneyCompact(item.currentMinor)}</span>
                    </span>
                  </span>

                  <span className="flex min-w-24 flex-col items-end max-md:order-2">
                    <span className={cn("num text-sm font-medium", textCls)}>
                      {isUp ? "+" : "−"}
                      {moneyLabel(Math.abs(item.deltaMinor), suite.currency)}
                    </span>
                    <span className="num text-[11px] text-muted-foreground">
                      {item.deltaRatio != null ? percent(item.deltaRatio, 1, true) : "新增发生"}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  // ---- 模式 B：面积树图（复用深浅双态校准后的 ECharts CategoryTreemap） ----
  if (mode === "treemap") {
    const asShares: CategoryShare[] = activeItems.map((i) => ({
      category_id: i.categoryId,
      name: i.name,
      amount_minor: i.amountMinor,
      share: i.share,
      delta_minor: i.deltaMinor,
      direction: i.deltaDirection,
      entry_count: i.entryCount,
    }));
    return (
      <CategoryTreemap
        rows={asShares}
        height={280}
        onPointSelect={(_, payload) => onSelectCategory(payload.raw.category_id)}
      />
    );
  }

  // ---- 模式 C：交互式多分类环形构成 ----
  if (mode === "donut") {
    const topSlices = activeItems.slice(0, 7);
    const tailItems = activeItems.slice(7);
    const tailMinor = tailItems.reduce((s, i) => s + i.amountMinor, 0);
    const tailCount = tailItems.reduce((s, i) => s + i.entryCount, 0);

    const slices: Array<{
      id: string;
      name: string;
      amountMinor: number;
      share: number;
      entryCount: number;
      iconKey: string;
      isOtherGroup: boolean;
    }> = [
      ...topSlices.map((i) => ({
        id: i.categoryId,
        name: i.name,
        amountMinor: i.amountMinor,
        share: i.share ?? 0,
        entryCount: i.entryCount,
        iconKey: i.iconKey,
        isOtherGroup: false,
      })),
      ...(tailMinor > 0
        ? [
            {
              id: "__tail_other__",
              name: `其余 ${tailItems.length} 类`,
              amountMinor: tailMinor,
              share: suite.totalConfirmedMinor > 0 ? tailMinor / suite.totalConfirmedMinor : 0,
              entryCount: tailCount,
              iconKey: "other",
              isOtherGroup: true,
            },
          ]
        : []),
    ];

    const tonalPalette = [
      t.accentSafe,
      t.series1Safe,
      t.series2Safe,
      t.series3Safe,
      t.chart[2] ?? t.series2Safe,
      t.chart[1] ?? t.series3Safe,
      t.chart[0] ?? t.series3Safe,
      t.neutralSafe,
    ];

    const sliceColor = (s: (typeof slices)[number], idx: number) => {
      if (s.id === UNCATEGORIZED_ID) return t.warningSafe;
      if (hoveredId === s.id) return t.accentSafe;
      return tonalPalette[idx % tonalPalette.length] ?? t.series2Safe;
    };

    const focusedSlice = slices.find((s) => s.id === hoveredId) ?? null;

    return (
      <div className="flex flex-col gap-3" data-testid="category-donut-view">
        <ChartUnitBar
          unit="元 / %"
          right={<span>悬停或点按分类查看深度明细</span>}
        />
        <div className="grid grid-cols-1 items-center gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
          <div data-slot="chart" className="relative mx-auto flex size-[200px] items-center justify-center">
            <PieChart width={200} height={200}>
              <Pie
                data={slices}
                dataKey="amountMinor"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={62}
                outerRadius={92}
                paddingAngle={2}
                startAngle={90}
                endAngle={-270}
                stroke="var(--card)"
                strokeWidth={2}
                isAnimationActive={false}
                onClick={(_, idx) => {
                  const s = slices[idx];
                  if (s && !s.isOtherGroup) onSelectCategory(s.id);
                }}
              >
                {slices.map((s, idx) => (
                  <Cell
                    key={s.id}
                    fill={sliceColor(s, idx)}
                    fillOpacity={hoveredId && hoveredId !== s.id ? 0.45 : 1}
                    cursor={s.isOtherGroup ? "default" : "pointer"}
                    onMouseEnter={() => setHoveredId(s.id)}
                    onMouseLeave={() => setHoveredId(null)}
                  />
                ))}
              </Pie>
            </PieChart>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
              <span className="max-w-full truncate text-[11px] text-muted-foreground">
                {focusedSlice ? focusedSlice.name : "已确认合计"}
              </span>
              <span className="num mt-0.5 text-base font-semibold text-foreground">
                {focusedSlice
                  ? moneyCompact(focusedSlice.amountMinor)
                  : moneyCompact(suite.totalConfirmedMinor)}
              </span>
              <span className="num text-[11px] text-muted-foreground">
                {focusedSlice
                  ? percent(focusedSlice.share, 1)
                  : `${suite.activeCategoryCount} 类活跃`}
              </span>
            </div>
          </div>

          <ul className="flex flex-col divide-y divide-border/70">
            {slices.map((s, idx) => {
              const Icon = resolveCategoryIcon(s.isOtherGroup ? null : s.id, s.iconKey);
              const active = hoveredId === s.id;
              const inner = (
                <>
                  <span
                    className="size-2.5 shrink-0 rounded-[2px]"
                    style={{ backgroundColor: sliceColor(s, idx) }}
                    aria-hidden="true"
                  />
                  <Icon className="size-3.5 shrink-0 text-muted-foreground max-md:hidden" strokeWidth={1.75} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                    {s.name}
                  </span>
                  <span className="num shrink-0 text-xs text-muted-foreground">{s.entryCount} 笔</span>
                  <span className="num min-w-20 shrink-0 text-right text-sm font-medium text-foreground max-md:min-w-0">
                    {moneyLabel(s.amountMinor, suite.currency)}
                  </span>
                  <span className="num min-w-11 shrink-0 text-right text-xs text-muted-foreground">
                    {percent(s.share, 1)}
                  </span>
                </>
              );

              return (
                <li key={s.id}>
                  {s.isOtherGroup ? (
                    <div
                      onMouseEnter={() => setHoveredId(s.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      className="flex min-h-9 items-center gap-2 px-1.5 py-1.5"
                    >
                      {inner}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onMouseEnter={() => setHoveredId(s.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onFocus={() => setHoveredId(s.id)}
                      onBlur={() => setHoveredId(null)}
                      onClick={() => onSelectCategory(s.id)}
                      className={cn(
                        "flex min-h-9 w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-muted/50",
                        active && "bg-muted/50",
                      )}
                      aria-label={`${s.name}，${money(s.amountMinor, suite.currency)}，占比 ${percent(s.share, 1)}，点击查看分类分析`}
                    >
                      {inner}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    );
  }

  // ---- 模式 A（默认）：分类排行与环比水平条（支持排序维度切换 + 预算状态指示） ----
  const maxMetricVal = Math.max(
    1,
    ...orderedForBars.map((r) =>
      barSort === "count"
        ? r.entryCount
        : barSort === "avg"
          ? (r.avgTicketMinor ?? 0)
          : r.amountMinor,
    ),
  );
  const sortOptions: readonly { key: BarSortKey; label: string }[] = [
    { key: "amount", label: "金额" },
    ...(suite.prevComparable ? [{ key: "delta" as const, label: "增量" }] : []),
    { key: "count", label: "笔数" },
    { key: "avg", label: "均价" },
  ];

  return (
    <div className="flex flex-col gap-2.5" data-testid="category-bars-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartUnitBar
          className="flex-1 max-md:basis-full"
          unit={barSort === "count" ? "笔" : "元"}
          right={
            <span className="inline-flex items-center gap-1.5">
              <i
                className="inline-block size-2 rounded-full"
                style={{ backgroundColor: "var(--series-accent)" }}
                aria-hidden="true"
              />
              {accentReason}
            </span>
          }
        />
        <div className="flex items-center gap-1.5 max-md:ml-auto">
          <span className="text-[11px] text-muted-foreground" aria-hidden="true">
            排序
          </span>
          {/* 迷你分段控件：与顶栏 / 视图切换同一 macOS 轨道语言（灰轨 + 凸起白片），字重不随选中变化 */}
          <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="排行排序维度">
            {sortOptions.map((opt) => {
              const active = barSort === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  data-testid={`bars-sort-${opt.key}`}
                  onClick={() => setBarSort(opt.key)}
                  className={cn(
                    "rounded-sm px-1.5 py-0.5 text-[11px] font-medium transition-colors max-md:min-h-8 max-md:px-2.5",
                    active
                      ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
                      : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <ul className="flex flex-col gap-1" aria-label="分类消费排行">
        {orderedForBars.map((item) => {
          const Icon = resolveCategoryIcon(item.categoryId, item.iconKey);
          const metricVal =
            barSort === "count"
              ? item.entryCount
              : barSort === "avg"
                ? (item.avgTicketMinor ?? 0)
                : item.amountMinor;
          const barPct = Math.max(2, Math.min(100, (metricVal / maxMetricVal) * 100));
          const isUncat = item.categoryId === UNCATEGORIZED_ID;
          const isAccent = !isUncat && item.categoryId === topAccentId;
          const barColor = isUncat
            ? "var(--state-warning)"
            : isAccent
              ? "var(--series-accent)"
              : "var(--series-1)";

          const deltaText =
            item.deltaMinor == null
              ? "—"
              : item.deltaMinor === 0
                ? "持平"
                : `${item.deltaMinor > 0 ? "+" : "−"}${moneyLabel(Math.abs(item.deltaMinor), suite.currency)}`;

          const budgetOver = item.budgetUsageRatio != null && item.budgetUsageRatio > 1;
          const budgetNear = item.budgetUsageRatio != null && item.budgetUsageRatio >= 0.85 && item.budgetUsageRatio <= 1;

          return (
            <li key={item.categoryId}>
              <button
                type="button"
                data-testid={`category-bar-row-${item.categoryId}`}
                onClick={() => onSelectCategory(item.categoryId)}
                aria-label={`${item.name}，${money(item.amountMinor, suite.currency)}，占比 ${percent(item.share, 1)}，${item.entryCount} 笔，点击查看明细`}
                className="grid min-h-11 w-full grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/50 max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-1.5 max-md:py-2.5"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      "grid size-6 shrink-0 place-items-center rounded-md border",
                      isUncat
                        ? "border-warning/40 bg-warning-bg text-warning"
                        : "border-border bg-muted/40 text-muted-foreground",
                    )}
                  >
                    <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span
                      className={cn(
                        "truncate text-sm font-medium",
                        isUncat ? "text-warning" : "text-foreground",
                      )}
                    >
                      {item.name}
                    </span>
                    <span className="num text-[11px] text-muted-foreground">
                      {item.entryCount} 笔
                      {item.pendingCount > 0 ? ` · +${item.pendingCount} 待确认` : ""}
                    </span>
                  </span>
                </span>

                {/* 窄屏：数值（金额 / 较上期）留在第一行右侧，进度条挪到第二行整宽（order-3 + 跨两列），条形才读得出差距 */}
                <span className="flex flex-col gap-1 max-md:order-3 max-md:col-span-2">
                  <span className="h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    <span
                      className="block h-full rounded-full"
                      style={{ width: `${barPct}%`, backgroundColor: barColor }}
                    />
                  </span>
                  <span className="num flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span>
                      占 {percent(item.share, 1)}
                      {item.monthlyBudgetMinor != null && (
                        <span
                          className={cn(
                            "ml-1.5",
                            budgetOver ? "font-medium text-negative" : budgetNear ? "text-warning" : "",
                          )}
                        >
                          · 本月限 {percent(item.budgetUsageRatio, 0)}
                        </span>
                      )}
                    </span>
                    {item.avgTicketMinor != null && (
                      <span className="hidden sm:inline">均 {moneyCompact(item.avgTicketMinor)}/笔</span>
                    )}
                  </span>
                </span>

                <span className="flex min-w-24 flex-col items-end max-md:order-2">
                  <span className="num text-sm font-medium text-foreground">
                    {money(item.amountMinor, suite.currency)}
                  </span>
                  <span
                    className={cn(
                      "num text-[11px]",
                      item.deltaDirection === "up"
                        ? "text-negative"
                        : item.deltaDirection === "down"
                          ? "text-positive"
                          : "text-muted-foreground",
                    )}
                  >
                    {deltaText}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ===========================================================================
// 2. 帕累托集中度曲线（单类金额柱 + 累计占比折线 + 80% 参考线）
// ===========================================================================

const paretoConfig = {
  amount: { label: "分类金额", color: "var(--series-1)" },
  cumPct: { label: "累计占比", color: "var(--series-accent)" },
} satisfies ChartConfig;

export function CategoryParetoChart({
  suite,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  onSelectCategory: (categoryId: string) => void;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const isMobile = useIsMobile();

  const items = useMemo(
    () => suite.breakdown.filter((i) => i.amountMinor > 0).slice(0, 10),
    [suite.breakdown],
  );

  const data = useMemo(
    () =>
      items.map((item) => ({
        ...item,
        shortName: item.name.length > 4 ? `${item.name.slice(0, 4)}…` : item.name,
        yuan: item.amountMinor / 100,
        cumPct: Math.round((item.cumulativeShare ?? 0) * 1000) / 10,
      })),
    [items],
  );

  const drill = useChartDrilldown<CategoryBreakdownItem>(data.length, {
    legacySelect: (raw) => onSelectCategory(raw.categoryId),
    buildPayload: (idx) => {
      const r = items[idx];
      if (!r) return null;
      return {
        chartId: "category-pareto",
        title: `分类 · ${r.name}`,
        time: suite.rangeLabel,
        value: money(r.amountMinor, suite.currency),
        rawValue: r.amountMinor,
        unit: "元",
        source: "Ledger.Entries · category",
        status: r.categoryId === UNCATEGORIZED_ID ? "partial" : "observed",
        statusLabel: `累计占比 ${percent(r.cumulativeShare, 1)}`,
        raw: r,
      };
    },
    insideButton,
    ariaLabel: "分类帕累托集中度图",
  });

  if (items.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="zero"
          reason="当前区间暂无可排序分类"
          detail="有已确认分类记录后，这里自动计算帕累托累计占比曲线。"
        />
      </div>
    );
  }

  if (items.length < 3) {
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={items.map((r) => ({
            key: r.categoryId,
            label: `累计 ${percent(r.cumulativeShare, 1)}`,
            valueText: money(r.amountMinor, suite.currency),
            note: r.name,
            payload: {
              chartId: "category-pareto",
              title: r.name,
              time: suite.rangeLabel,
              value: money(r.amountMinor, suite.currency),
              source: "Ledger.Entries",
              status: "observed",
              statusLabel: `${r.entryCount} 笔`,
              raw: r,
            },
          }))}
          ariaLabel="分类帕累托稀疏摘要"
          insideButton={insideButton}
          summaryText={`本区间仅 ${items.length} 个分类有记录，少于 3 类时收紧为摘要视图。`}
          onSelect={(idx) => {
            const target = items[idx];
            if (target) onSelectCategory(target.categoryId);
          }}
        />
      </div>
    );
  }

  const maxYuan = Math.max(100, ...data.map((d) => d.yuan));
  const yScale = computeNiceScale(0, maxYuan, { tickCount: 4, includeZero: true });

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      data-testid="category-pareto-chart"
      className="flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {/* 「80% 线」图例不放右上角：那里是累计曲线的 100% 终点和右轴「100%」刻度，三者挤在一起。
          图例挪到图下结论行（虚线样例 + 「前 N 类达到 80%」），右上角只留曲线与刻度。 */}
      <ChartUnitBar unit="左轴：元 / 右轴：累计%" />

      <ChartContainer config={paretoConfig} className="aspect-auto h-[250px] w-full max-md:h-[280px]">
        <ComposedChart
          data={data}
          accessibilityLayer={false}
          margin={{ top: 18, right: 8, left: 0, bottom: 4 }}
          barCategoryGap="26%"
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, data, "shortName", event, {
              leftAxisPx: 54,
              rightPadPx: 42,
            });
            if (idx != null) drill.triggerAt(idx);
          }}
        >
          <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
          {/* 窄屏：绘图区只剩 ~200px / 10 根柱，横排类名必然互相覆盖 → 斜放 40° 并留出 50px 轴高；桌面保持原样 */}
          <XAxis
            dataKey="shortName"
            tickLine={false}
            axisLine={false}
            interval={0}
            tickMargin={6}
            tick={{ fontSize: 11, fill: t.muted }}
            {...(isMobile ? { angle: -40, textAnchor: "end" as const, height: 50, tickMargin: 4 } : {})}
          />
          <YAxis
            yAxisId="left"
            tickLine={false}
            axisLine={false}
            width={52}
            domain={yScale.domain}
            ticks={yScale.ticks}
            tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
          />
          <YAxis
            yAxisId="right"
            orientation="right"
            tickLine={false}
            axisLine={false}
            width={38}
            domain={[0, 100]}
            ticks={[0, 50, 80, 100]}
            tickFormatter={(v: number) => `${v}%`}
          />
          <ReferenceLine yAxisId="right" y={80} stroke={t.referenceSafe} strokeDasharray="4 4" />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.55 }}
            content={({ active, payload }) => {
              const r = active && payload?.[0] ? (payload[0].payload as (typeof data)[number]) : null;
              if (!r) return null;
              return (
                <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="font-medium text-foreground">
                    {r.name} · {r.entryCount} 笔
                  </div>
                  <div className="num mt-0.5 text-foreground">
                    金额 {money(r.amountMinor, suite.currency)}（占 {percent(r.share, 1)}）
                  </div>
                  <div className="num text-info-text">累计占比 {r.cumPct.toFixed(1)}%</div>
                </div>
              );
            }}
          />
          <Bar
            yAxisId="left"
            dataKey="yuan"
            radius={[3, 3, 0, 0]}
            maxBarSize={26}
            isAnimationActive={false}
            cursor="pointer"
            onClick={(item, idx, e) => {
              e?.stopPropagation?.();
              const targetIdx = typeof item?.originalDataIndex === "number" ? item.originalDataIndex : idx;
              drill.triggerAt(targetIdx);
            }}
          >
            {data.map((r, idx) => (
              <Cell
                key={r.categoryId}
                fill={
                  r.categoryId === UNCATEGORIZED_ID
                    ? t.warningSafe
                    : suite.pareto80Count != null && idx < suite.pareto80Count
                      ? t.series1Safe
                      : t.series3Safe
                }
              />
            ))}
          </Bar>
          <Line
            yAxisId="right"
            type="monotone"
            dataKey="cumPct"
            stroke={t.accentSafe}
            strokeWidth={2}
            isAnimationActive={false}
            dot={{ r: 3, fill: t.accentSafe, stroke: "var(--card)", strokeWidth: 1.5 }}
            activeDot={{ r: 4.5, fill: t.accentSafe }}
          />
        </ComposedChart>
      </ChartContainer>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2 text-xs text-muted-foreground">
        <span className="num">
          <i
            className="mr-1.5 inline-block w-3 border-t border-dashed border-[var(--series-reference)] align-middle"
            aria-hidden="true"
          />
          <span className="text-[var(--series-reference)]">80% 线</span>
          {" · "}
          {suite.pareto80Count != null
            ? `前 ${suite.pareto80Count} 类达到 80% 累计支出${suite.top3Names.length > 0 ? ` · Top 3：${suite.top3Names.join("、")}（${percent(suite.top3Share, 1)}）` : ""}`
            : "—"}
        </span>
        {suite.concentrationIndex != null && (
          <span className="num text-[11px]">
            集中度 HHI {suite.concentrationIndex}
          </span>
        )}
      </div>

      {/* 关键结构特征速览：与左侧分类排行平衡纵向密度，每行可点按直达分类下钻 */}
      {(() => {
        const biggestUp = [...items]
          .filter((i) => i.deltaMinor != null && i.deltaMinor > 0)
          .sort((a, b) => (b.deltaMinor ?? 0) - (a.deltaMinor ?? 0))[0];
        const biggestDown = [...items]
          .filter((i) => i.deltaMinor != null && i.deltaMinor < 0)
          .sort((a, b) => (a.deltaMinor ?? 0) - (b.deltaMinor ?? 0))[0];
        const highestAvg = [...items]
          .filter((i) => i.avgTicketMinor != null && i.avgTicketMinor > 0)
          .sort((a, b) => (b.avgTicketMinor ?? 0) - (a.avgTicketMinor ?? 0))[0];
        const highestFreq = [...items].sort((a, b) => b.entryCount - a.entryCount)[0];

        const highlights: Array<{
          key: string;
          label: string;
          cat: CategoryBreakdownItem;
          metric: string;
          tone: "negative" | "positive" | "default";
        }> = [];
        if (biggestUp) {
          highlights.push({
            key: "up",
            label: "本期增量最大",
            cat: biggestUp,
            metric: `+${moneyLabel(biggestUp.deltaMinor ?? 0, suite.currency)}`,
            tone: "negative",
          });
        }
        if (biggestDown) {
          highlights.push({
            key: "down",
            label: "本期降幅最大",
            cat: biggestDown,
            metric: `−${moneyLabel(Math.abs(biggestDown.deltaMinor ?? 0), suite.currency)}`,
            tone: "positive",
          });
        }
        if (highestAvg) {
          highlights.push({
            key: "avg",
            label: "单笔均价最高",
            cat: highestAvg,
            metric: `${moneyLabel(highestAvg.avgTicketMinor ?? 0, suite.currency)}/笔`,
            tone: "default",
          });
        }
        if (highestFreq && highlights.length < 4) {
          highlights.push({
            key: "freq",
            label: "消费频次最高",
            cat: highestFreq,
            metric: `${highestFreq.entryCount} 笔`,
            tone: "default",
          });
        }
        if (highlights.length === 0) return null;

        return (
          <ul className="mt-1 divide-y divide-border/70 rounded-lg border border-border bg-muted/20">
            {highlights.slice(0, 4).map((h) => {
              const Icon = resolveCategoryIcon(h.cat.categoryId, h.cat.iconKey);
              return (
                <li key={h.key}>
                  <button
                    type="button"
                    onClick={() => onSelectCategory(h.cat.categoryId)}
                    className="flex min-h-10 w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/50 max-md:min-h-11"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      <span className="shrink-0 text-muted-foreground">{h.label}</span>
                      <span className="truncate font-medium text-foreground">{h.cat.name}</span>
                    </span>
                    <span
                      className={cn(
                        "num shrink-0 font-medium",
                        h.tone === "negative"
                          ? "text-negative"
                          : h.tone === "positive"
                            ? "text-positive"
                            : "text-foreground",
                      )}
                    >
                      {h.metric}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        );
      })()}
    </div>
  );
}

// ===========================================================================
// 3. 多月分类趋势（堆叠金额 / 100% 占比漂移 / 多类折线对比 / 月度热力矩阵）
// ===========================================================================

export type TrendViewMode = "stacked" | "share" | "compare" | "matrix";

const OTHER_BUCKET_KEY = "__other_bucket__";

export function CategoryMonthlyTrendChart({
  suite,
  mode,
  onSelectMonth,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  mode: TrendViewMode;
  onSelectMonth?: (month: CategoryMonthPoint) => void;
  onSelectCategory?: (categoryId: string) => void;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const isMobile = useIsMobile();

  const {
    months,
    topCategoryIds,
    topCategoryNames,
    allActiveCategoryIds,
    allActiveCategoryNames,
    coveredMonthAvgMinor,
    hasOtherBucket,
    hasUncategorized,
    hasGapMonth,
  } = suite.monthlyTrend;

  const comparePoolIds = useMemo(
    () => (allActiveCategoryIds.length > 0 ? allActiveCategoryIds : topCategoryIds),
    [allActiveCategoryIds, topCategoryIds],
  );
  const compareNames = allActiveCategoryIds.length > 0 ? allActiveCategoryNames : topCategoryNames;

  // 折线对比模式下默认选中前 3 大分类，支持自由切换任意 1–3 个活跃分类，并提供「排除最大类」快捷切换
  const defaultCompareIds = useMemo(() => comparePoolIds.slice(0, 3), [comparePoolIds]);
  const [selectedCompareIds, setSelectedCompareIds] = useState<string[] | null>(null);
  const compareIds = useMemo(() => {
    const base = selectedCompareIds ?? defaultCompareIds;
    const valid = base.filter((id) => comparePoolIds.includes(id));
    return valid.length > 0 ? valid : defaultCompareIds;
  }, [selectedCompareIds, defaultCompareIds, comparePoolIds]);

  const toggleCompareCategory = (catId: string) => {
    setSelectedCompareIds((prev) => {
      const cur = (prev ?? defaultCompareIds).filter((id) => comparePoolIds.includes(id));
      if (cur.includes(catId)) {
        return cur.length > 1 ? cur.filter((id) => id !== catId) : cur;
      }
      if (cur.length >= 3) {
        return [...cur.slice(1), catId];
      }
      return [...cur, catId];
    });
  };

  const topOneId = comparePoolIds[0] ?? null;
  const isExcludingTopOne = Boolean(topOneId && !compareIds.includes(topOneId));
  const toggleExcludeTopOne = () => {
    if (!topOneId || comparePoolIds.length < 2) return;
    if (isExcludingTopOne) {
      setSelectedCompareIds(comparePoolIds.slice(0, 3));
    } else {
      setSelectedCompareIds(comparePoolIds.slice(1, 4));
    }
  };

  const seriesKeys = useMemo(() => {
    const list: Array<{ key: string; label: string; color: string }> = [];
    const palette = [
      t.series1Safe,
      t.accentSafe,
      t.series2Safe,
      t.series3Safe,
      t.chart[1] ?? t.neutralSafe,
    ];
    topCategoryIds.forEach((cid, idx) => {
      list.push({
        key: cid,
        label: topCategoryNames[cid] ?? cid,
        color: palette[idx % palette.length] ?? t.series2Safe,
      });
    });
    if (hasOtherBucket) {
      list.push({ key: OTHER_BUCKET_KEY, label: "其余分类", color: t.chart[0] ?? t.muted });
    }
    if (hasUncategorized) {
      list.push({ key: UNCATEGORIZED_ID, label: "未归类", color: t.warningSafe });
    }
    return list;
  }, [topCategoryIds, topCategoryNames, hasOtherBucket, hasUncategorized, t]);

  const coveredMonths = useMemo(() => months.filter((m) => m.covered && (m.totalMinor ?? 0) > 0), [months]);

  const chartData = useMemo(() => {
    const topSet = new Set(topCategoryIds);
    const maxTotalYuan = Math.max(
      100,
      ...months.map((m) => (m.totalMinor != null ? m.totalMinor / 100 : 0)),
    );
    const yScale = computeNiceScale(0, maxTotalYuan, { tickCount: 5, includeZero: true });
    const gapHeight = mode === "share" ? 95 : yScale.domain[1] * 0.92;

    const rows = months.map((m) => {
      const rec: Record<string, string | number | boolean | null> = {
        month: m.month,
        label: m.label,
        covered: m.covered,
        totalMinor: m.totalMinor,
        entryCount: m.entryCount,
        gap: m.covered ? 0 : gapHeight,
      };
      if (!m.covered) {
        for (const s of seriesKeys) rec[s.key] = null;
        return rec;
      }

      let otherMinor = 0;
      for (const [cid, amt] of Object.entries(m.byCategory)) {
        if (cid === UNCATEGORIZED_ID || topSet.has(cid)) continue;
        otherMinor += amt;
      }

      const denom = m.totalMinor && m.totalMinor > 0 ? m.totalMinor : 0;
      for (const s of seriesKeys) {
        const rawMinor = s.key === OTHER_BUCKET_KEY ? otherMinor : (m.byCategory[s.key] ?? 0);
        if (mode === "share") {
          rec[s.key] = denom > 0 ? Math.round((rawMinor / denom) * 1000) / 10 : 0;
        } else {
          rec[s.key] = rawMinor / 100;
        }
      }
      // 折线对比支持全部活跃分类（不限于 Top 5）
      for (const cid of comparePoolIds) {
        if (rec[cid] === undefined) {
          rec[cid] = (m.byCategory[cid] ?? 0) / 100;
        }
      }
      return rec;
    });

    return { rows, yScale };
  }, [months, topCategoryIds, comparePoolIds, seriesKeys, mode]);

  const chartConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    for (const s of seriesKeys) {
      cfg[s.key] = { label: s.label, color: s.color };
    }
    return cfg;
  }, [seriesKeys]);

  const primaryCompareId = compareIds[0] ?? null;
  const primaryCompareAvgYuan = useMemo(() => {
    if (mode !== "compare" || !primaryCompareId) return null;
    const vals = months
      .filter((m) => m.covered)
      .map((m) => (m.byCategory[primaryCompareId] ?? 0) / 100);
    if (vals.length === 0) return null;
    return vals.reduce((s, v) => s + v, 0) / vals.length;
  }, [mode, primaryCompareId, months]);

  const compareYScale = useMemo(() => {
    if (mode !== "compare") return chartData.yScale;
    let peak = 100;
    for (const m of months) {
      if (!m.covered) continue;
      for (const cid of compareIds) {
        const v = (m.byCategory[cid] ?? 0) / 100;
        if (v > peak) peak = v;
      }
    }
    return computeNiceScale(0, peak, { tickCount: 5, includeZero: true });
  }, [mode, months, compareIds, chartData.yScale]);

  const drill = useChartDrilldown<CategoryMonthPoint>(months.length, {
    legacySelect: onSelectMonth ? (raw) => onSelectMonth(raw) : undefined,
    buildPayload: (idx) => {
      const m = months[idx];
      if (!m) return null;
      return {
        chartId: "category-monthly-trend",
        title: `${m.month} 分类构成`,
        time: m.month,
        value: m.covered ? money(m.totalMinor, suite.currency) : "—",
        rawValue: m.totalMinor,
        unit: "元",
        source: "Ledger.Entries · 按月已确认",
        status: m.covered ? "observed" : "gap",
        statusLabel: m.covered ? `${m.entryCount} 笔已确认` : "缺口（来源未覆盖）",
        raw: m,
      };
    },
    insideButton,
    ariaLabel: "多月分类趋势图",
  });

  if (coveredMonths.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant={hasGapMonth ? "gap" : "zero"}
          reason={hasGapMonth ? "趋势区间来源未覆盖" : "趋势区间暂无已确认记录"}
          detail={hasGapMonth ? "缺失来源的月份画斜线缺口，不补 0。" : "确认账目后自动生成多月分类趋势。"}
        />
      </div>
    );
  }

  // ---- 模式 D：分类 × 月份 演变矩阵（含行内热力、缺口斜线、迷你趋势线与近月偏离） ----
  if (mode === "matrix") {
    const matrixRows = suite.stability.items.slice(0, 8);
    return (
      <div ref={wrapRef} className="flex flex-col gap-2.5" data-testid="category-month-matrix">
        <ChartUnitBar
          unit="元 / 月（每行按该类峰值着色）"
          right={
            <div className="flex flex-wrap items-center gap-3">
              {hasGapMonth && (
                <span className="inline-flex items-center gap-1.5">
                  <GapLegendSwatch />
                  {GAP_PATTERN.label}
                </span>
              )}
              <span>
                {isMobile ? "点按月份看当月构成、点按分类看深度分析 · 可左右滑动" : "点击月份列头看当月构成，点击分类名看深度分析"}
              </span>
            </div>
          }
        />

        {/* 窄屏：分类 × 月份是真二维热力（12 个月放不进 360px，转成列表就丢了矩阵语义）→ 设计过的横滑条：
            首列「分类」吸附在左，月份格 / 月均 / 近月较均随手指滑动；表格取内容宽度（w-max）不压缩列 */}
        <div
          className="overflow-x-auto max-md:overscroll-x-contain max-md:[scrollbar-width:none]"
          {...(isMobile ? { "data-mobile-scroll": "trend-matrix" } : {})}
        >
          <table className="w-full border-collapse text-xs max-md:w-max max-md:whitespace-nowrap">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th
                  scope="col"
                  className="py-2 pr-2 text-left font-medium max-md:sticky max-md:left-0 max-md:z-10 max-md:bg-card max-md:pr-3 max-md:shadow-[1px_0_0_var(--border)]"
                >
                  分类
                </th>
                {months.map((m) => (
                  <th key={m.month} scope="col" className="px-1 py-2 text-center font-medium">
                    <button
                      type="button"
                      onClick={() => onSelectMonth?.(m)}
                      className="rounded px-1 py-0.5 transition-colors hover:bg-muted hover:text-foreground max-md:min-h-8 max-md:min-w-8"
                      aria-label={`查看 ${m.month} 分类构成`}
                    >
                      {m.label.replace("月", "")}
                    </button>
                  </th>
                ))}
                <th scope="col" className="px-2 py-2 text-right font-medium">
                  月均
                </th>
                <th scope="col" className="hidden px-2 py-2 text-center font-medium sm:table-cell">
                  趋势
                </th>
                <th scope="col" className="py-2 pl-2 text-right font-medium">
                  近月较均
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {matrixRows.map((row) => {
                const Icon = resolveCategoryIcon(row.categoryId, row.iconKey);
                const rowMax = Math.max(100, row.maxMinor ?? 0);
                const devRatio =
                  row.latestCovered && row.latestMinor != null && row.avgMinor != null && row.avgMinor > 0
                    ? (row.latestMinor - row.avgMinor) / row.avgMinor
                    : null;

                // 行内迷你 SVG 趋势折线点（未覆盖月份断线）
                const sparkW = 56;
                const sparkH = 20;
                const stepX = row.series.length > 1 ? (sparkW - 4) / (row.series.length - 1) : 0;
                const sparkSegments: string[] = [];
                let curSeg: string[] = [];
                row.series.forEach((pt, idx) => {
                  if (!pt.covered || pt.amountMinor == null) {
                    if (curSeg.length > 0) {
                      sparkSegments.push(curSeg.join(" "));
                      curSeg = [];
                    }
                    return;
                  }
                  const x = 2 + idx * stepX;
                  const y = sparkH - 2 - Math.round((pt.amountMinor / rowMax) * (sparkH - 5));
                  curSeg.push(`${x.toFixed(1)},${y.toFixed(1)}`);
                });
                if (curSeg.length > 0) sparkSegments.push(curSeg.join(" "));

                return (
                  <tr key={row.categoryId} className="transition-colors hover:bg-muted/25">
                    <th
                      scope="row"
                      className="py-1.5 pr-2 text-left font-normal max-md:sticky max-md:left-0 max-md:z-10 max-md:bg-card max-md:pr-3 max-md:shadow-[1px_0_0_var(--border)]"
                    >
                      <button
                        type="button"
                        onClick={() => onSelectCategory?.(row.categoryId)}
                        className="flex min-h-8 max-w-28 items-center gap-1.5 rounded px-1 text-left transition-colors hover:bg-muted/50 max-md:min-h-9 max-md:max-w-20"
                      >
                        <Icon className="size-3.5 shrink-0 text-muted-foreground max-md:hidden" strokeWidth={1.75} aria-hidden="true" />
                        <span className="truncate font-medium text-foreground">{row.name}</span>
                      </button>
                    </th>
                    {row.series.map((pt, mIdx) => {
                      const monthObj = months[mIdx];
                      if (!pt.covered) {
                        return (
                          <td key={pt.month} className="p-0.5 text-center">
                            <span
                              className="flex min-h-8 w-full items-center justify-center rounded border border-dashed border-warning/50 text-[11px] text-warning"
                              style={GAP_PATTERN.htmlStyle}
                              title={`${pt.month} 来源未覆盖（不补 0）`}
                            >
                              —
                            </span>
                          </td>
                        );
                      }
                      const amt = pt.amountMinor ?? 0;
                      const ratio = rowMax > 0 ? amt / rowMax : 0;
                      const level: 0 | 1 | 2 | 3 | 4 =
                        amt <= 0 ? 0 : ratio <= 0.22 ? 1 : ratio <= 0.48 ? 2 : ratio <= 0.78 ? 3 : 4;
                      return (
                        <td key={pt.month} className="p-0.5 text-center">
                          <button
                            type="button"
                            onClick={() => monthObj && onSelectMonth?.(monthObj)}
                            style={heatCellStyle(level)}
                            aria-label={`${row.name} ${pt.month}，${amt > 0 ? money(amt, suite.currency) : "无消费"}`}
                            className={cn(
                              "num flex min-h-8 w-full items-center justify-center rounded px-1 text-[11px] font-medium transition-opacity hover:opacity-85 max-md:min-h-9 max-md:min-w-10",
                              level >= 4 ? "text-primary-foreground" : amt > 0 ? "text-foreground" : "text-muted-foreground/60",
                            )}
                          >
                            {amt > 0 ? moneyCompact(amt).replace(/^¥/, "") : "—"}
                          </button>
                        </td>
                      );
                    })}
                    <td className="num px-2 py-1.5 text-right font-medium text-foreground">
                      {row.avgMinor != null ? moneyCompact(row.avgMinor) : "—"}
                    </td>
                    <td className="hidden px-2 py-1.5 text-center sm:table-cell">
                      <svg
                        aria-hidden="true"
                        width={sparkW}
                        height={sparkH}
                        viewBox={`0 0 ${sparkW} ${sparkH}`}
                        className="mx-auto block"
                      >
                        {sparkSegments.map((pts, i) => (
                          <polyline
                            key={i}
                            points={pts}
                            fill="none"
                            stroke="var(--series-accent)"
                            strokeWidth={1.5}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        ))}
                      </svg>
                    </td>
                    <td
                      className={cn(
                        "num py-1.5 pl-2 text-right font-medium",
                        devRatio == null
                          ? "text-muted-foreground"
                          : devRatio > 0.1
                            ? "text-negative"
                            : devRatio < -0.1
                              ? "text-positive"
                              : "text-muted-foreground",
                      )}
                    >
                      {devRatio != null ? percent(devRatio, 0, true) : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const xInterval = computeTickInterval(months.length, width, 44, 68);
  const compareColors = [t.accentSafe, t.series1Safe, t.series2Safe];
  const stackedAvgYuan = coveredMonthAvgMinor != null && coveredMonthAvgMinor > 0 ? coveredMonthAvgMinor / 100 : null;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      data-testid="category-monthly-trend"
      className="flex flex-col gap-2.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <ChartUnitBar
        unit={mode === "share" ? "占比 %" : "元"}
        right={
          <div className="flex flex-wrap items-center gap-3">
            {mode === "stacked" && stackedAvgYuan != null && (
              <span className="num inline-flex items-center gap-1.5 text-[var(--series-reference)]">
                <i
                  className="inline-block w-3 border-t border-dashed border-[var(--series-reference)]"
                  aria-hidden="true"
                />
                覆盖月均 {moneyCompact(coveredMonthAvgMinor!)}
              </span>
            )}
            {mode === "compare" && primaryCompareAvgYuan != null && primaryCompareId && (
              <span className="num inline-flex items-center gap-1.5 text-[var(--series-reference)]">
                <i
                  className="inline-block w-3 border-t border-dashed border-[var(--series-reference)]"
                  aria-hidden="true"
                />
                {compareNames[primaryCompareId]} 月均 {moneyCompact(Math.round(primaryCompareAvgYuan * 100))}
              </span>
            )}
            {hasGapMonth && (
              <span className="inline-flex items-center gap-1.5">
                <GapLegendSwatch />
                {GAP_PATTERN.label}
              </span>
            )}
            <span>点击任意月份查当月分类构成</span>
          </div>
        }
      />

      {mode === "compare" && comparePoolIds.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="选择折线对比分类（最多 3 项）">
            <span className="text-[11px] text-muted-foreground">对比分类（1–3 项）：</span>
            {comparePoolIds.slice(0, 8).map((cid) => {
              const active = compareIds.includes(cid);
              const activeIdx = compareIds.indexOf(cid);
              return (
                <button
                  key={cid}
                  type="button"
                  aria-pressed={active}
                  data-testid={`trend-compare-chip-${cid}`}
                  onClick={() => toggleCompareCategory(cid)}
                  className={cn(
                    "inline-flex min-h-7 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors max-md:min-h-9 max-md:px-2.5",
                    active
                      ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: active
                        ? (compareColors[activeIdx] ?? t.accentSafe)
                        : "var(--border)",
                    }}
                    aria-hidden="true"
                  />
                  {compareNames[cid]}
                </button>
              );
            })}
          </div>
          {topOneId && comparePoolIds.length >= 2 && (
            <button
              type="button"
              aria-pressed={isExcludingTopOne}
              data-testid="trend-compare-exclude-top"
              onClick={toggleExcludeTopOne}
              className={cn(
                "shrink-0 rounded-md border px-2 py-1 text-[11px] transition-colors max-md:min-h-9 max-md:px-2.5",
                isExcludingTopOne
                  ? "border-primary/50 bg-primary/10 font-medium text-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {isExcludingTopOne ? `恢复含「${compareNames[topOneId]}」` : `排除最大类「${compareNames[topOneId]}」`}
            </button>
          )}
        </div>
      )}

      <ChartContainer config={chartConfig} className="aspect-auto h-[250px] w-full">
        {mode === "compare" ? (
          <LineChart
            data={chartData.rows}
            accessibilityLayer={false}
            margin={{ top: 10, right: 16, left: 4, bottom: 2 }}
            onClick={(state, event) => {
              if (insideButton) event?.stopPropagation?.();
              const idx = resolveRechartsClickIndex(state, chartData.rows, "label", event, {
                leftAxisPx: 60,
                rightPadPx: 16,
              });
              if (idx != null) drill.triggerAt(idx);
            }}
          >
            <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              interval={xInterval}
              tickMargin={8}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              domain={compareYScale.domain}
              ticks={compareYScale.ticks}
              tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
            />
            <ChartTooltip
              cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const row = active && payload?.[0] ? (payload[0].payload as Record<string, unknown>) : null;
                if (!row) return null;
                const covered = Boolean(row.covered);
                return (
                  <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                    <div className="mb-1 font-medium text-foreground">
                      {String(row.month)} · {covered ? "已确认" : "缺口（来源未覆盖，不补 0）"}
                    </div>
                    {covered && (
                      <ul className="flex flex-col gap-0.5">
                        {compareIds.map((cid, i) => {
                          const valYuan = Number(row[cid] ?? 0);
                          return (
                            <li key={cid} className="num flex items-center justify-between gap-4">
                              <span className="flex items-center gap-1.5 text-muted-foreground">
                                <span
                                  className="size-2 rounded-full"
                                  style={{ backgroundColor: compareColors[i % compareColors.length] }}
                                  aria-hidden="true"
                                />
                                {compareNames[cid]}
                              </span>
                              <span className="font-medium text-foreground">
                                {money(Math.round(valYuan * 100), suite.currency)}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              }}
            />
            {primaryCompareAvgYuan != null && primaryCompareAvgYuan > 0 && (
              <ReferenceLine
                y={primaryCompareAvgYuan}
                stroke={t.referenceSafe}
                strokeDasharray="4 4"
              />
            )}
            {compareIds.map((cid, idx) => (
              <Line
                key={cid}
                type="linear"
                dataKey={cid}
                stroke={compareColors[idx % compareColors.length]}
                strokeWidth={idx === 0 ? 2.25 : 1.75}
                connectNulls={false}
                isAnimationActive={false}
                dot={{ r: idx === 0 ? 3.5 : 2.5, fill: compareColors[idx % compareColors.length], stroke: "var(--card)", strokeWidth: 1.5 }}
                activeDot={{ r: 5 }}
              />
            ))}
          </LineChart>
        ) : (
          <BarChart
            data={chartData.rows}
            accessibilityLayer={false}
            margin={{ top: 10, right: 16, left: 4, bottom: 2 }}
            barCategoryGap="24%"
            onClick={(state, event) => {
              if (insideButton) event?.stopPropagation?.();
              const idx = resolveRechartsClickIndex(state, chartData.rows, "label", event, {
                leftAxisPx: 60,
                rightPadPx: 16,
              });
              if (idx != null) drill.triggerAt(idx);
            }}
          >
            <defs>
              <GapPatternDef id="hatch-cat-trend" />
            </defs>
            <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
            {mode === "stacked" && stackedAvgYuan != null && (
              <ReferenceLine y={stackedAvgYuan} stroke={t.referenceSafe} strokeDasharray="4 4" />
            )}
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              interval={xInterval}
              tickMargin={8}
              tick={{ fontSize: 11, fill: t.muted }}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={56}
              domain={mode === "share" ? [0, 100] : chartData.yScale.domain}
              ticks={mode === "share" ? [0, 25, 50, 75, 100] : chartData.yScale.ticks}
              tickFormatter={(v: number) => (mode === "share" ? `${v}%` : formatChartMoneyAxis(v * 100))}
            />
            <ChartTooltip
              cursor={{ fill: "var(--muted)", opacity: 0.55 }}
              content={({ active, payload }) => {
                const row = active && payload?.[0] ? (payload[0].payload as Record<string, unknown>) : null;
                if (!row) return null;
                const covered = Boolean(row.covered);
                const totalMinor = row.totalMinor as number | null;
                return (
                  <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                    <div className="mb-1 flex items-center justify-between gap-4 font-medium text-foreground">
                      <span>{String(row.month)}</span>
                      <span className="num">
                        {covered ? money(totalMinor, suite.currency) : "缺口（非 0）"}
                      </span>
                    </div>
                    {covered ? (
                      <ul className="flex flex-col gap-0.5">
                        {seriesKeys.map((s) => {
                          const val = Number(row[s.key] ?? 0);
                          if (val <= 0) return null;
                          return (
                            <li key={s.key} className="num flex items-center justify-between gap-4">
                              <span className="flex items-center gap-1.5 text-muted-foreground">
                                <span
                                  className="size-2 rounded-[2px]"
                                  style={{ backgroundColor: s.color }}
                                  aria-hidden="true"
                                />
                                {s.label}
                              </span>
                              <span className="font-medium text-foreground">
                                {mode === "share"
                                  ? `${val.toFixed(1)}%`
                                  : money(Math.round(val * 100), suite.currency)}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="text-warning">该月无账单来源覆盖，不补 0</p>
                    )}
                  </div>
                );
              }}
            />
            <Bar
              dataKey="gap"
              stackId="cat"
              fill="url(#hatch-cat-trend)"
              maxBarSize={28}
              isAnimationActive={false}
              shape={(props: unknown) => {
                const p = props as { x: number; y: number; width: number; height: number; payload: { covered?: boolean } };
                if (p.payload.covered || p.height <= 0) return <g />;
                return (
                  <rect
                    x={p.x}
                    y={p.y}
                    width={Math.max(4, p.width)}
                    height={p.height}
                    rx={3}
                    fill="url(#hatch-cat-trend)"
                    stroke={t.warningSafe}
                    strokeOpacity={0.7}
                    strokeDasharray="3 2"
                  />
                );
              }}
            />
            {seriesKeys.map((s, idx) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                stackId="cat"
                fill={s.color}
                stroke="var(--card)"
                strokeWidth={1}
                maxBarSize={28}
                radius={idx === seriesKeys.length - 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                isAnimationActive={false}
                cursor="pointer"
              />
            ))}
          </BarChart>
        )}
      </ChartContainer>

      {/* 图例行（折线模式已由上方对比芯片承担图例，此处仅在堆叠/占比模式展示） */}
      {mode !== "compare" && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          {seriesKeys.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span
                className="size-2.5 shrink-0 rounded-[2px]"
                style={{ backgroundColor: s.color }}
                aria-hidden="true"
              />
              <span>{s.label}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// 4. 分类 × 星期消费热力矩阵
// ===========================================================================

/** 手机热力格里的金额：< 1 万取整元且不带千分位（4 位数字 ≈ 27px），≥ 1 万缩成「2.4万」，保证 11px 字号也放得进 ~32px 宽的格子 */
function phoneCellAmount(minor: number): string {
  const yuan = Math.abs(minor) / 100;
  return yuan >= 10000 ? `${(yuan / 10000).toFixed(1)}万` : String(Math.round(yuan));
}

function heatCellStyle(level: WeekdayHeatmapCell["heatLevel"]) {
  if (level === 0) return { backgroundColor: "var(--muted)", opacity: 0.45 };
  if (level === 1) return { backgroundColor: "color-mix(in oklab, var(--series-accent) 18%, transparent)" };
  if (level === 2) return { backgroundColor: "color-mix(in oklab, var(--series-accent) 36%, transparent)" };
  if (level === 3) return { backgroundColor: "color-mix(in oklab, var(--series-accent) 62%, transparent)" };
  return { backgroundColor: "var(--series-accent)" };
}

type HeatmapNormMode = "row" | "global";

export function CategoryWeekdayHeatmap({
  suite,
  onSelectCell,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  onSelectCell: (row: WeekdayHeatmapRow, cell: WeekdayHeatmapCell) => void;
  onSelectCategory: (categoryId: string) => void;
}) {
  const { rows, weekdayLabels, weekdayTotals } = suite.weekdayHeatmap;
  const [hovered, setHovered] = useState<{ catName: string; cell: WeekdayHeatmapCell } | null>(null);
  // 默认按行内分布着色，避免房租等单项大类把餐饮/交通的周内规律全压成淡蓝
  const [normMode, setNormMode] = useState<HeatmapNormMode>("row");
  const isMobile = useIsMobile();

  if (rows.length === 0) {
    return (
      <ChartEmptyState
        variant="zero"
        reason="当前区间暂无星期分布数据"
        detail="确认流水后自动统计各分类在周一至周日的消费密度。"
      />
    );
  }

  // 合计行的周末占比：桌面放在末列，手机并进首列副行
  const totalAll = weekdayTotals.reduce((sum, v) => sum + v, 0);
  const weekendAll = (weekdayTotals[5] ?? 0) + (weekdayTotals[6] ?? 0);
  const weekendAllText = totalAll > 0 ? percent(weekendAll / totalAll, 0) : "—";

  return (
    <div className="flex flex-col gap-2.5" data-testid="category-weekday-heatmap">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartUnitBar
          className="flex-1 max-md:basis-full"
          unit="元 / 格"
          right={
            <span className="num">
              {hovered
                ? `${hovered.catName} · ${hovered.cell.weekdayLabel}：${money(hovered.cell.amountMinor, suite.currency)}（${hovered.cell.count} 笔 · 占该类 ${percent(hovered.cell.rowRatio, 0)}）`
                : normMode === "row"
                  ? "每行按自身峰值着色 · 识别周内习惯"
                  : "按全矩阵峰值着色 · 对比绝对金额"}
            </span>
          }
        />

        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={normMode}
          onValueChange={(v) => v && setNormMode(v as HeatmapNormMode)}
          aria-label="切换热力色阶归一化方式"
        >
          <ToggleGroupItem value="row" className="px-2 text-xs max-md:h-9" data-testid="heatmap-norm-row">
            行内分布
          </ToggleGroupItem>
          <ToggleGroupItem value="global" className="px-2 text-xs max-md:h-9" data-testid="heatmap-norm-global">
            全局金额
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {/* 窄屏：table-fixed + 首列 3.5rem + 7 个等宽日列（≈32px），「周末占比」并进首列副行 → 360px 内完整放下，无需横滑 */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs max-md:table-fixed">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="py-2 pr-2 text-left font-medium max-md:w-14 max-md:pr-1">
                分类
              </th>
              {weekdayLabels.map((day, idx) => (
                <th
                  key={day}
                  scope="col"
                  className={cn(
                    "px-1 py-2 text-center font-medium max-md:px-0",
                    idx >= 5 && "text-foreground",
                  )}
                >
                  {day.replace("周", "")}
                </th>
              ))}
              {!isMobile && (
                <th scope="col" className="py-2 pl-2 text-right font-medium">
                  周末占比
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border/60">
            {rows.map((row) => {
              const Icon = resolveCategoryIcon(row.categoryId, row.iconKey);
              return (
                <tr key={row.categoryId}>
                  <th scope="row" className="py-1.5 pr-2 text-left font-normal max-md:pr-1">
                    <button
                      type="button"
                      onClick={() => onSelectCategory(row.categoryId)}
                      className="flex min-h-8 max-w-28 items-center gap-1.5 rounded px-1 text-left transition-colors hover:bg-muted/50 max-md:min-h-9 max-md:w-full max-md:max-w-full max-md:flex-col max-md:items-start max-md:justify-center max-md:gap-0 max-md:px-0"
                      aria-label={`查看「${row.name}」分类详情`}
                    >
                      {!isMobile && (
                        <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span className="truncate font-medium text-foreground max-md:max-w-full">{row.name}</span>
                      {isMobile && (
                        <span className="num text-[11px] leading-4 whitespace-nowrap text-muted-foreground">
                          周末 {row.weekendRatio != null ? percent(row.weekendRatio, 0) : "—"}
                        </span>
                      )}
                    </button>
                  </th>
                  {row.cells.map((cell) => {
                    const hasSpend = cell.amountMinor > 0;
                    const activeLevel = normMode === "row" ? cell.rowHeatLevel : cell.heatLevel;
                    const highContrastText = activeLevel >= 4;
                    return (
                      <td key={cell.weekdayIndex} className="p-0.5 text-center max-md:p-px">
                        {hasSpend ? (
                          <button
                            type="button"
                            onMouseEnter={() => setHovered({ catName: row.name, cell })}
                            onMouseLeave={() => setHovered(null)}
                            onFocus={() => setHovered({ catName: row.name, cell })}
                            onBlur={() => setHovered(null)}
                            onClick={() => onSelectCell(row, cell)}
                            style={heatCellStyle(activeLevel)}
                            aria-label={`${row.name} ${cell.weekdayLabel}，${money(cell.amountMinor, suite.currency)}，${cell.count} 笔，点击查看明细`}
                            className={cn(
                              "num flex min-h-9 w-full items-center justify-center rounded-md px-1 text-[11px] font-medium transition-opacity hover:opacity-90 max-md:rounded max-md:px-0",
                              highContrastText ? "text-primary-foreground" : "text-foreground",
                            )}
                          >
                            {isMobile
                              ? phoneCellAmount(cell.amountMinor)
                              : moneyCompact(cell.amountMinor).replace(/^¥/, "")}
                          </button>
                        ) : (
                          <span
                            className="flex min-h-9 w-full items-center justify-center rounded-md text-[11px] text-muted-foreground/60 max-md:rounded"
                            style={heatCellStyle(0)}
                            aria-label={`${row.name} ${cell.weekdayLabel}，无消费`}
                          >
                            —
                          </span>
                        )}
                      </td>
                    );
                  })}
                  {!isMobile && (
                    <td className="num py-1.5 pl-2 text-right font-medium text-foreground">
                      {row.weekendRatio != null ? percent(row.weekendRatio, 0) : "—"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-border text-[11px] text-muted-foreground">
              <th scope="row" className="py-2 pr-2 text-left font-medium max-md:pr-1">
                合计
                {isMobile && (
                  <span className="num block text-[11px] leading-4 font-normal whitespace-nowrap">周末 {weekendAllText}</span>
                )}
              </th>
              {weekdayTotals.map((amt, idx) => (
                <td key={idx} className="num px-1 py-2 text-center font-medium text-foreground max-md:px-0">
                  {amt > 0 ? (isMobile ? phoneCellAmount(amt) : moneyCompact(amt).replace(/^¥/, "")) : "—"}
                </td>
              ))}
              {!isMobile && (
                <td className="num py-2 pl-2 text-right font-medium text-muted-foreground">{weekendAllText}</td>
              )}
            </tr>
          </tfoot>
        </table>
      </div>

      {/* 4 阶色阶图例 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2 text-[11px] text-muted-foreground">
        <span>点按有数格展开该日流水明细</span>
        <span className="inline-flex items-center gap-1.5">
          <span>低</span>
          {([1, 2, 3, 4] as const).map((lv) => (
            <span
              key={lv}
              className="inline-block h-2.5 w-4 rounded-[3px]"
              style={heatCellStyle(lv)}
              aria-hidden="true"
            />
          ))}
          <span>高</span>
        </span>
      </div>
    </div>
  );
}

// ===========================================================================
// 5. 消费特征四象限散点（消费频次 × 单笔均价 × 总金额气泡）
// ===========================================================================

const scatterConfig = {
  avgYuan: { label: "单笔均价", color: "var(--series-accent)" },
} satisfies ChartConfig;

type ScatterScaleMode = "log" | "linear";

const LOG_TICKS_YUAN = [10, 30, 100, 300, 1000, 3000, 10000, 30000] as const;

/** 标签相对气泡圆心的偏移（dy 是文字基线）；渲染时叠加 recharts 给的真实 cx / cy，估算几何的误差不会带进画面 */
interface ScatterLabelSlot {
  dx: number;
  dy: number;
  anchor: "start" | "end" | "middle";
}

/**
 * 窄屏散点标签避让（纯函数）：气泡按总额从大到小，依次在「右 / 左 / 上 / 下」里找第一个
 * 不压已放标签、不压任何气泡、不出绘图区的位置；四个都撞就返回 null（该气泡不写名字，
 * 点按气泡仍会下钻，下方芯片也能直达）。360px 宽里 10 个气泡挤在 ~200px 内，不避让就是一团字。
 */
function layoutScatterLabels(
  pts: ReadonlyArray<{ id: string; name: string; cx: number; cy: number; r: number }>,
  plot: { x0: number; x1: number; y0: number; y1: number },
): Map<string, ScatterLabelSlot | null> {
  type Box = { l: number; r: number; t: number; b: number };
  const PAD = 2;
  const hit = (a: Box, b: Box) => a.l < b.r + PAD && a.r + PAD > b.l && a.t < b.b + PAD && a.b + PAD > b.t;
  const textW = (name: string) => [...name].reduce((w, ch) => w + (ch.charCodeAt(0) > 0xff ? 11 : 6.5), 0);
  const circles: Box[] = pts.map((p) => ({ l: p.cx - p.r, r: p.cx + p.r, t: p.cy - p.r, b: p.cy + p.r }));
  const placed: Box[] = [];
  const out = new Map<string, ScatterLabelSlot | null>();
  for (const p of pts) {
    const w = textW(p.name);
    const mk = (anchor: ScatterLabelSlot["anchor"], x: number, baseline: number): [ScatterLabelSlot, Box] => {
      const l = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
      return [{ dx: x - p.cx, dy: baseline - p.cy, anchor }, { l, r: l + w, t: baseline - 10, b: baseline + 3 }];
    };
    const cands = [
      mk("start", p.cx + p.r + 4, p.cy + 3.5),
      mk("end", p.cx - p.r - 4, p.cy + 3.5),
      mk("middle", p.cx, p.cy - p.r - 4),
      mk("middle", p.cx, p.cy + p.r + 13),
      // 四个斜角：正右 / 正左 / 正上 / 正下都被占时再试
      mk("start", p.cx + p.r * 0.7 + 3, p.cy - p.r * 0.7 - 3),
      mk("start", p.cx + p.r * 0.7 + 3, p.cy + p.r * 0.7 + 12),
      mk("end", p.cx - p.r * 0.7 - 3, p.cy - p.r * 0.7 - 3),
      mk("end", p.cx - p.r * 0.7 - 3, p.cy + p.r * 0.7 + 12),
    ];
    // 标签框到某气泡圆心的最短距离：标签必须离「自己的」气泡最近，否则读者会把名字读到邻居头上
    const gap = (box: Box, q: { cx: number; cy: number }) =>
      Math.hypot(Math.max(box.l - q.cx, 0, q.cx - box.r), Math.max(box.t - q.cy, 0, q.cy - box.b));
    const pick = cands.find(([, box]) => {
      if (box.l < plot.x0 || box.r > plot.x1 + 8 || box.t < plot.y0 - 12 || box.b > plot.y1 + 4) return false;
      if (placed.some((o) => hit(box, o))) return false;
      if (circles.some((c, i) => pts[i]!.id !== p.id && hit(box, c))) return false;
      const own = gap(box, p);
      return !pts.some((q) => q.id !== p.id && gap(box, q) < own);
    });
    if (pick) placed.push(pick[1]);
    out.set(p.id, pick ? pick[0] : null);
  }
  return out;
}

export function CategoryQuadrantScatter({
  suite,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  onSelectCategory: (categoryId: string) => void;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef, wrapWidth] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const isMobile = useIsMobile();

  const { points: allPoints } = suite.scatter;
  // 检测极端大额离群项（如房租均价远高于中位数），默认启用对数 Y 轴防气泡挤在 X 轴底部
  const hasStrongSkew = useMemo(() => {
    const med = suite.scatter.medianAvgTicketMinor;
    if (!med || med <= 0) return false;
    const maxAvg = Math.max(0, ...allPoints.map((p) => p.avgTicketMinor));
    return maxAvg / med >= 4;
  }, [allPoints, suite.scatter.medianAvgTicketMinor]);

  const [scaleChoice, setScaleChoice] = useState<ScatterScaleMode | null>(null);
  const [excludeTop, setExcludeTop] = useState(false);

  const topAvgPoint = useMemo(() => {
    if (allPoints.length < 4) return null;
    return [...allPoints].sort((a, b) => b.avgTicketMinor - a.avgTicketMinor)[0] ?? null;
  }, [allPoints]);

  const points = useMemo(() => {
    if (!excludeTop || !topAvgPoint) return allPoints;
    return allPoints.filter((p) => p.categoryId !== topAvgPoint.categoryId);
  }, [allPoints, excludeTop, topAvgPoint]);

  const scaleMode: ScatterScaleMode = scaleChoice ?? (hasStrongSkew && !excludeTop ? "log" : "linear");

  const { medianCount, medianAvgTicketMinor } = useMemo(() => {
    if (points.length < 3) return { medianCount: null, medianAvgTicketMinor: null };
    const sc = points.map((p) => p.entryCount).sort((a, b) => a - b);
    const sa = points.map((p) => p.avgTicketMinor).sort((a, b) => a - b);
    const med = (arr: number[]) => {
      const m = Math.floor(arr.length / 2);
      return arr.length % 2 === 1 ? arr[m]! : Math.round((arr[m - 1]! + arr[m]!) / 2);
    };
    return { medianCount: med(sc), medianAvgTicketMinor: med(sa) };
  }, [points]);

  const data = useMemo(
    () =>
      points.map((p) => {
        const avgYuan = Math.max(1, Math.round(p.avgTicketMinor) / 100);
        const totalYuan = Math.round(p.totalMinor) / 100;
        const plotY = scaleMode === "log" ? Math.log10(Math.max(10, avgYuan)) : avgYuan;
        return {
          ...p,
          avgYuan,
          totalYuan,
          plotY,
        };
      }),
    [points, scaleMode],
  );

  const drill = useChartDrilldown<CategoryScatterPoint>(points.length, {
    legacySelect: (raw) => onSelectCategory(raw.categoryId),
    buildPayload: (idx) => {
      const p = points[idx];
      if (!p) return null;
      return {
        chartId: "category-quadrant",
        title: `分类 · ${p.name}`,
        time: suite.rangeLabel,
        value: money(p.totalMinor, suite.currency),
        rawValue: p.totalMinor,
        unit: "元",
        source: "Ledger.Entries · 频次与客单价",
        status: "observed",
        statusLabel: p.quadrantLabel,
        raw: p,
      };
    },
    insideButton,
    ariaLabel: "分类消费频次与客单价四象限图",
  });

  if (allPoints.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="zero"
          reason="暂无消费特征样本"
          detail="本区间没有已确认分类消费记录。"
        />
      </div>
    );
  }

  if (allPoints.length < 3) {
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={allPoints.map((p) => ({
            key: p.categoryId,
            label: `${p.entryCount} 笔`,
            valueText: `均 ${money(p.avgTicketMinor, suite.currency)}`,
            note: `${p.name} · 共 ${money(p.totalMinor, suite.currency)}`,
            payload: {
              chartId: "category-quadrant",
              title: p.name,
              time: suite.rangeLabel,
              value: money(p.totalMinor, suite.currency),
              source: "Ledger.Entries",
              status: "observed",
              statusLabel: `${p.entryCount} 笔`,
              raw: p,
            },
          }))}
          ariaLabel="分类消费特征稀疏摘要"
          insideButton={insideButton}
          summaryText={`仅 ${allPoints.length} 个分类有记录，至少 3 类时生成频次-均价四象限图。`}
          onSelect={(idx) => {
            const target = allPoints[idx];
            if (target) onSelectCategory(target.categoryId);
          }}
        />
      </div>
    );
  }

  const maxCount = Math.max(5, ...data.map((d) => d.entryCount));
  const maxAvgYuan = Math.max(100, ...data.map((d) => d.avgYuan));
  const minAvgYuan = Math.min(...data.map((d) => d.avgYuan));
  const linearYScale = computeNiceScale(0, maxAvgYuan * 1.1, { tickCount: 4, includeZero: true });

  const logMinTick = LOG_TICKS_YUAN.reduce((acc, v) => (v <= Math.max(10, minAvgYuan * 0.7) ? v : acc), 10);
  const logMaxTick = LOG_TICKS_YUAN.find((v) => v >= maxAvgYuan * 1.25) ?? 30000;
  const logDomain: [number, number] = [Math.log10(logMinTick), Math.log10(logMaxTick)];
  const logTicks = LOG_TICKS_YUAN.filter((v) => v >= logMinTick && v <= logMaxTick).map((v) => Math.log10(v));

  const yDomain: [number, number] = scaleMode === "log" ? logDomain : linearYScale.domain;
  const yTicks = scaleMode === "log" ? logTicks : linearYScale.ticks;
  const medianPlotY =
    medianAvgTicketMinor != null
      ? scaleMode === "log"
        ? Math.log10(Math.max(10, medianAvgTicketMinor / 100))
        : medianAvgTicketMinor / 100
      : null;

  const xMax = Math.ceil(maxCount * 1.18);

  // 窄屏标签避让：用与下方 <ScatterChart margin / 轴宽> 一致的几何估出每个气泡的像素位置（估算误差由 PAD 吸收）
  let labelLayout: Map<string, ScatterLabelSlot | null> | null = null;
  if (isMobile && wrapWidth > 0) {
    const plot = { x0: 4 + 56, x1: wrapWidth - 24, y0: 22, y1: 265 - 10 - 30 };
    const maxTotal = Math.max(1, ...data.map((d) => d.totalYuan));
    const yLo = yDomain[0];
    const ySpan = Math.max(1e-6, yDomain[1] - yDomain[0]);
    labelLayout = layoutScatterLabels(
      [...data]
        .sort((a, b) => b.totalYuan - a.totalYuan)
        .map((d) => ({
          id: d.categoryId,
          name: d.name,
          cx: plot.x0 + (d.entryCount / xMax) * (plot.x1 - plot.x0),
          cy: plot.y1 - ((d.plotY - yLo) / ySpan) * (plot.y1 - plot.y0),
          r: Math.max(5.5, Math.min(13, Math.sqrt((90 + (420 - 90) * (d.totalYuan / maxTotal)) / Math.PI))),
        })),
      plot,
    );
  }

  const quadrantColor = (q: CategoryScatterPoint["quadrant"]) => {
    if (q === "high_freq_high_ticket") return t.accentSafe;
    if (q === "low_freq_high_ticket") return t.series1Safe;
    if (q === "high_freq_low_ticket") return t.series2Safe;
    return t.series3Safe;
  };

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      data-testid="category-quadrant-scatter"
      className="flex flex-col gap-2.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartUnitBar
          className="flex-1 max-md:basis-full"
          unit={scaleMode === "log" ? "X：笔数 / Y：均价（对数元）" : "X：笔数 / Y：均价（元）"}
          right={
            <span className="num">
              中位 {medianCount ?? "—"} 笔 / {medianAvgTicketMinor != null ? moneyCompact(medianAvgTicketMinor) : "—"}
            </span>
          }
        />

        <div className="flex flex-wrap items-center gap-1.5">
          {topAvgPoint && hasStrongSkew && (
            <button
              type="button"
              aria-pressed={excludeTop}
              data-testid="scatter-exclude-top"
              onClick={() => setExcludeTop((v) => !v)}
              className={cn(
                "rounded-md border px-2 py-1 text-[11px] transition-colors max-md:min-h-9 max-md:px-2.5",
                excludeTop
                  ? "border-primary/50 bg-primary/10 font-medium text-foreground"
                  : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {excludeTop ? `恢复「${topAvgPoint.name}」` : `排除「${topAvgPoint.name}」`}
            </button>
          )}
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={scaleMode}
            onValueChange={(v) => v && setScaleChoice(v as ScatterScaleMode)}
            aria-label="切换散点图 Y 轴刻度"
          >
            <ToggleGroupItem value="log" className="px-2 text-xs max-md:h-9" data-testid="scatter-scale-log">
              对数
            </ToggleGroupItem>
            <ToggleGroupItem value="linear" className="px-2 text-xs max-md:h-9" data-testid="scatter-scale-linear">
              线性
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>

      {/* 象限语义微标（4 角结构一目了然） */}
      <div className="relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-14 top-2 z-10 flex justify-between text-[11px] text-muted-foreground/75"
        >
          <span>{isMobile ? "刚性" : "低频大额 · 刚性"}</span>
          <span>{isMobile ? "重点关注" : "高频大额 · 重点关注"}</span>
        </div>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-14 bottom-9 z-10 flex justify-between text-[11px] text-muted-foreground/75"
        >
          <span>{isMobile ? "偶发" : "低频小额 · 偶发"}</span>
          <span>{isMobile ? "习惯" : "高频小额 · 习惯"}</span>
        </div>

        <ChartContainer config={scatterConfig} className="aspect-auto h-[265px] w-full">
          <ScatterChart accessibilityLayer={false} margin={{ top: 22, right: 24, left: 4, bottom: 10 }}>
            <CartesianGrid stroke={t.grid} strokeDasharray="3 3" />
            <XAxis
              type="number"
              dataKey="entryCount"
              name="笔数"
              domain={[0, xMax]}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: t.muted }}
              tickFormatter={(v: number) => `${v}笔`}
            />
            <YAxis
              type="number"
              dataKey="plotY"
              name="单笔均价"
              width={56}
              domain={yDomain}
              ticks={yTicks}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11, fill: t.muted }}
              tickFormatter={(v: number) => {
                const yuan = scaleMode === "log" ? Math.round(10 ** v) : v;
                return formatChartMoneyAxis(yuan * 100);
              }}
            />
            <ZAxis type="number" dataKey="totalYuan" range={[90, 420]} name="总金额" />
            {medianCount != null && (
              <ReferenceLine x={medianCount} stroke={t.referenceSafe} strokeDasharray="4 4" />
            )}
            {medianPlotY != null && (
              <ReferenceLine y={medianPlotY} stroke={t.referenceSafe} strokeDasharray="4 4" />
            )}
            <ChartTooltip
              cursor={{ strokeDasharray: "3 3", stroke: t.grid }}
              content={({ active, payload }) => {
                const p = active && payload?.[0] ? (payload[0].payload as (typeof data)[number]) : null;
                if (!p) return null;
                return (
                  <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                    <div className="font-medium text-foreground">{p.name}</div>
                    <div className="mt-0.5 text-[11px] text-info-text">{p.quadrantLabel}</div>
                    <div className="num mt-1 text-foreground">
                      {p.entryCount} 笔 · 均价 {money(p.avgTicketMinor, suite.currency)}
                    </div>
                    <div className="num text-muted-foreground">
                      合计 {money(p.totalMinor, suite.currency)}（占 {percent(p.share, 1)}）
                    </div>
                  </div>
                );
              }}
            />
            <Scatter
              data={data}
              isAnimationActive={false}
              cursor="pointer"
              onClick={(_, idx) => {
                const p = data[idx];
                if (p) onSelectCategory(p.categoryId);
              }}
              shape={(props: unknown) => {
                const s = props as {
                  cx?: number;
                  cy?: number;
                  size?: number;
                  payload?: (typeof data)[number];
                };
                if (s.cx == null || s.cy == null || !s.payload) return <g />;
                const r = Math.max(5.5, Math.min(13, Math.sqrt((s.size ?? 120) / Math.PI)));
                const fill =
                  s.payload.categoryId === UNCATEGORIZED_ID
                    ? t.warningSafe
                    : quadrantColor(s.payload.quadrant);
                const placeLeft = s.payload.entryCount > xMax * 0.72;
                // 窄屏：用避让布局给的偏移，找不到位置的气泡不写名字；桌面沿用原来的左 / 右二选一
                const label: ScatterLabelSlot | null = labelLayout
                  ? (labelLayout.get(s.payload.categoryId) ?? null)
                  : { dx: placeLeft ? -r - 4 : r + 4, dy: 3.5, anchor: placeLeft ? "end" : "start" };
                return (
                  <g>
                    <circle
                      cx={s.cx}
                      cy={s.cy}
                      r={r}
                      fill={fill}
                      fillOpacity={0.86}
                      stroke="var(--card)"
                      strokeWidth={1.5}
                    />
                    {label && (
                      <text
                        x={s.cx + label.dx}
                        y={s.cy + label.dy}
                        textAnchor={label.anchor}
                        fontSize={11}
                        fontWeight={500}
                        fill="var(--foreground)"
                      >
                        {s.payload.name}
                      </text>
                    )}
                  </g>
                );
              }}
            >
              {data.map((p) => (
                <Cell
                  key={p.categoryId}
                  fill={p.categoryId === UNCATEGORIZED_ID ? t.warningSafe : quadrantColor(p.quadrant)}
                />
              ))}
            </Scatter>
          </ScatterChart>
        </ChartContainer>
      </div>

      {/* 四象限标签速览（点击气泡名也可下钻，兼顾键盘直达） */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2">
        {points.slice(0, 6).map((p) => (
          <button
            key={p.categoryId}
            type="button"
            onClick={() => onSelectCategory(p.categoryId)}
            className="inline-flex min-h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[11px] text-foreground transition-colors hover:bg-muted/60 max-md:min-h-9 max-md:px-2.5"
            aria-label={`${p.name}，${p.quadrantLabel}，点击查看明细`}
          >
            <span
              className="size-2 shrink-0 rounded-full"
              style={{
                backgroundColor:
                  p.categoryId === UNCATEGORIZED_ID ? t.warningSafe : quadrantColor(p.quadrant),
              }}
              aria-hidden="true"
            />
            <span className="font-medium">{p.name}</span>
            <span className="num text-muted-foreground">
              {p.entryCount}笔·均{moneyCompact(p.avgTicketMinor)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** 单元格下钻流水列表（供热力矩阵点按格使用） */
export function WeekdayCellDrillList({
  row,
  cell,
  currency,
  onSelectEntry,
}: {
  row: WeekdayHeatmapRow;
  cell: WeekdayHeatmapCell;
  currency: string;
  onSelectEntry: (entry: EntryRow) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border bg-card">
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-[11px] text-muted-foreground">金额</span>
          <span className="num text-base font-semibold text-foreground">
            {moneyCompact(cell.amountMinor)}
          </span>
        </div>
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-[11px] text-muted-foreground">笔数</span>
          <span className="num text-base font-semibold text-foreground">{cell.count} 笔</span>
        </div>
        <div className="flex flex-col gap-0.5 px-3 py-2.5">
          <span className="text-[11px] text-muted-foreground">占「{row.name}」</span>
          <span className="num text-base font-semibold text-foreground">
            {percent(cell.rowRatio, 1)}
          </span>
        </div>
      </div>

      <ul className="divide-y divide-border rounded-lg border border-border bg-card">
        {cell.entries.map((entry) => (
          <li key={entry.entry_id}>
            <button
              type="button"
              onClick={() => onSelectEntry(entry)}
              className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/50"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">
                  {entry.merchant_name ?? "未知商户"}
                </p>
                <p className="num text-xs text-muted-foreground">
                  {entry.business_date} · {entry.account_name}
                </p>
              </div>
              <span className="num text-sm font-medium text-foreground">
                {money(entry.amount_minor, currency)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
