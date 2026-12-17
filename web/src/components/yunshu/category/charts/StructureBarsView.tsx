import { useMemo, useRef, useState } from "react";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryBreakdownItem,
} from "@/lib/derive/category-analytics";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { resolveCategoryTokens } from "@/lib/category-palette";
import { money, moneyCompact, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChartEmptyState, ChartTooltipRow, ChartUnitBar } from "@/components/yunshu/charts/shared";
import { deltaTone } from "./chart-math";
import { CategoryFloatingTooltip, DELTA_TEXT_CLASS } from "./primitives";

export type BarSortKey = "amount" | "delta" | "count" | "avg";

const metricOf = (item: CategoryBreakdownItem, sort: BarSortKey) =>
  sort === "count" ? item.entryCount : sort === "avg" ? (item.avgTicketMinor ?? 0) : item.amountMinor;

/** 模式 A（默认）：分类排行与环比水平条，可切换排序维度，并标出月度参考上限的使用情况。 */
export function StructureBarsView({
  suite,
  items,
  sort,
  onSortChange,
  selectedCategoryId,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  /** 本区间金额 > 0 的分类 */
  items: CategoryBreakdownItem[];
  sort: BarSortKey;
  onSortChange: (next: BarSortKey) => void;
  selectedCategoryId?: string | null;
  onSelectCategory: (categoryId: string) => void;
}) {
  // 未归类置顶提醒，其余按金额 / 增量 / 笔数 / 均价排序
  const ordered = useMemo(() => {
    const uncat = items.filter((i) => i.categoryId === UNCATEGORIZED_ID);
    const rest = items.filter((i) => i.categoryId !== UNCATEGORIZED_ID);
    rest.sort((a, b) => {
      if (sort === "delta") {
        const da = a.deltaMinor ?? Number.NEGATIVE_INFINITY;
        const db = b.deltaMinor ?? Number.NEGATIVE_INFINITY;
        if (db !== da) return db - da;
      } else if (sort === "count") {
        if (b.entryCount !== a.entryCount) return b.entryCount - a.entryCount;
      } else if (sort === "avg") {
        const aa = a.avgTicketMinor ?? 0;
        const ab = b.avgTicketMinor ?? 0;
        if (ab !== aa) return ab - aa;
      }
      return b.amountMinor - a.amountMinor;
    });
    return [...uncat, ...rest];
  }, [items, sort]);

  // 增幅最大的正常分类用强调色单点标出；没有上期对照时标第一大分类
  const { topAccentId, accentReason } = useMemo(() => {
    const candidates = items.filter(
      (i) => i.categoryId !== UNCATEGORIZED_ID && i.deltaMinor != null && i.deltaMinor > 0,
    );
    if (candidates.length > 0) {
      candidates.sort((a, b) => (b.deltaMinor ?? 0) - (a.deltaMinor ?? 0));
      return { topAccentId: candidates[0]?.categoryId ?? null, accentReason: "高亮 = 本期增量最高" };
    }
    const first = items.find((i) => i.categoryId !== UNCATEGORIZED_ID);
    return { topAccentId: first?.categoryId ?? null, accentReason: "按分类语义配色" };
  }, [items]);

  const maxMetric = Math.max(1, ...ordered.map((r) => metricOf(r, sort)));
  const sortOptions: readonly { key: BarSortKey; label: string }[] = [
    { key: "amount", label: "金额" },
    ...(suite.prevComparable ? [{ key: "delta" as const, label: "增量" }] : []),
    { key: "count", label: "笔数" },
    { key: "avg", label: "均价" },
  ];

  const wrapRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<{
    item: CategoryBreakdownItem;
    isAccent: boolean;
    deltaText: string;
    x: number;
    y: number;
    offsetY: number;
    containerWidth: number;
    containerHeight: number;
  } | null>(null);

  const activateRowTooltip = (
    el: HTMLElement,
    item: CategoryBreakdownItem,
    isAccent: boolean,
    deltaText: string,
    clientX?: number,
  ) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const wrapRect = wrap.getBoundingClientRect();
    const rowRect = el.getBoundingClientRect();
    const anchorX =
      clientX != null && Number.isFinite(clientX)
        ? Math.min(wrapRect.width - 12, Math.max(12, clientX - wrapRect.left))
        : rowRect.left - wrapRect.left + rowRect.width * 0.55;
    setHovered({
      item,
      isAccent,
      deltaText,
      x: anchorX,
      y: rowRect.top - wrapRect.top + rowRect.height / 2,
      offsetY: Math.round(rowRect.height / 2) + 6,
      containerWidth: wrapRect.width || 560,
      containerHeight: wrapRect.height || 260,
    });
  };

  if (ordered.length === 0) {
    return (
      <ChartEmptyState
        variant="zero"
        reason="当前区间暂无分类数据"
        detail="有已确认分类流水后，这里展示分类构成排行。"
      />
    );
  }

  return (
    <div ref={wrapRef} className="relative flex flex-col gap-2.5" data-testid="category-bars-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartUnitBar
          className="flex-1 max-md:basis-full"
          unit={sort === "count" ? "笔" : "元"}
          right={
            <span className="inline-flex items-center gap-1.5">
              <i className="inline-block size-2 rounded-full" style={{ backgroundColor: "var(--series-accent)" }} aria-hidden="true" />
              {accentReason}
            </span>
          }
        />
        <div className="flex items-center gap-1.5 max-md:ml-auto">
          <span className="text-[11px] text-muted-foreground" aria-hidden="true">
            排序
          </span>
          {/* 迷你分段控件：与顶栏 / 视图切换同一轨道语言（灰轨 + 凸起白片），字重不随选中变化 */}
          <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="排行排序维度">
            {sortOptions.map((opt) => {
              const active = sort === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  data-testid={`bars-sort-${opt.key}`}
                  onClick={() => onSortChange(opt.key)}
                  className={cn(
                    "h-6 rounded-sm px-1.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9 max-md:px-2.5",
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
      <ul className="flex flex-col gap-1" aria-label="分类消费排行" onMouseLeave={() => setHovered(null)}>
        {ordered.map((item) => {
          const barPct = Math.max(2, Math.min(100, (metricOf(item, sort) / maxMetric) * 100));
          const isUncat = item.categoryId === UNCATEGORIZED_ID;
          const isAccent = !isUncat && item.categoryId === topAccentId;
          const catTokens = resolveCategoryTokens(item.categoryId, item.iconKey);
          const barColor = catTokens.color;
          const deltaText =
            item.deltaMinor == null
              ? "—"
              : item.deltaMinor === 0
                ? "持平"
                : `${item.deltaMinor > 0 ? "+" : "−"}${money(Math.abs(item.deltaMinor), suite.currency)}`;
          const budgetOver = item.budgetUsageRatio != null && item.budgetUsageRatio > 1;
          const budgetNear = item.budgetUsageRatio != null && item.budgetUsageRatio >= 0.85 && item.budgetUsageRatio <= 1;
          const isSelected = selectedCategoryId != null && selectedCategoryId === item.categoryId;

          return (
            <li key={item.categoryId}>
              <button
                type="button"
                data-testid={`category-bar-row-${item.categoryId}`}
                data-selected={isSelected ? "true" : undefined}
                aria-current={isSelected ? "true" : undefined}
                onMouseEnter={(e) => activateRowTooltip(e.currentTarget, item, isAccent, deltaText, e.clientX)}
                onMouseLeave={() => setHovered((cur) => (cur?.item.categoryId === item.categoryId ? null : cur))}
                onFocus={(e) => activateRowTooltip(e.currentTarget, item, isAccent, deltaText)}
                onBlur={() => setHovered((cur) => (cur?.item.categoryId === item.categoryId ? null : cur))}
                onClick={() => onSelectCategory(item.categoryId)}
                aria-label={`${item.name}，${money(item.amountMinor, suite.currency)}，占比 ${percent(item.share, 1)}，${item.entryCount} 笔，点击查看明细`}
                className={cn(
                  "grid min-h-11 w-full grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-all hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-1.5 max-md:py-2.5",
                  isSelected && "ys-selected-row",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <CategoryIconBadge categoryId={item.categoryId} iconKey={item.iconKey} size="sm" />
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1.5">
                      <span className={cn("truncate text-sm font-medium", isUncat ? "text-warning" : isSelected ? "text-primary font-semibold" : "text-foreground")}>
                        {item.name}
                      </span>
                      {isSelected ? (
                        <span className="shrink-0 rounded-full border border-primary/40 bg-primary/12 px-1.5 py-0 text-[10px] leading-4 font-semibold text-primary">
                          检视中
                        </span>
                      ) : isAccent ? (
                        <span className="hidden shrink-0 rounded border border-border bg-muted/60 px-1 py-0 text-[11px] leading-4 text-muted-foreground sm:inline">
                          主项
                        </span>
                      ) : null}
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
                      className="block h-full rounded-full transition-[width] duration-200"
                      style={{ width: `${barPct}%`, backgroundColor: barColor }}
                    />
                  </span>
                  <span className="num flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span>
                      占 {percent(item.share, 1)}
                      {item.monthlyBudgetMinor != null && (
                        <span className={cn("ml-1.5", budgetOver ? "font-medium text-negative" : budgetNear ? "text-warning" : "")}>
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
                  <span className="num text-sm font-medium text-foreground">{money(item.amountMinor, suite.currency)}</span>
                  <span className={cn("num text-[11px]", DELTA_TEXT_CLASS[deltaTone(item.deltaMinor, suite.direction)])}>
                    {deltaText}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {hovered && (
        <CategoryFloatingTooltip
          x={hovered.x}
          y={hovered.y}
          containerWidth={hovered.containerWidth}
          containerHeight={hovered.containerHeight}
          offsetX={14}
          offsetY={hovered.offsetY}
          estimatedHeight={128}
          categoryId={hovered.item.categoryId}
          iconKey={hovered.item.iconKey}
          title={hovered.item.name}
          badge={hovered.isAccent ? "增量最高" : undefined}
          value={money(hovered.item.amountMinor, suite.currency)}
          testId="structure-bars-floating-tooltip"
        >
          <ChartTooltipRow
            label="占比 / 笔数"
            value={`${percent(hovered.item.share, 1)} · ${hovered.item.entryCount} 笔`}
          />
          {hovered.item.avgTicketMinor != null && (
            <ChartTooltipRow label="单笔均价" value={money(hovered.item.avgTicketMinor, suite.currency)} />
          )}
          {hovered.item.monthlyBudgetMinor != null && (
            <ChartTooltipRow label="月度参考预算" value={percent(hovered.item.budgetUsageRatio, 0)} />
          )}
          {hovered.item.deltaMinor != null && (
            <ChartTooltipRow
              label="较上期"
              value={hovered.deltaText}
              valueClassName={DELTA_TEXT_CLASS[deltaTone(hovered.item.deltaMinor, suite.direction)]}
            />
          )}
        </CategoryFloatingTooltip>
      )}
    </div>
  );
}
