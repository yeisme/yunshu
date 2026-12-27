import { RingPaper } from "../../charts/PaperPlot";
import { RowPrint } from "../../RowPrint";
import { useMemo, useRef, useState } from "react";
import { Layers } from "@/lib/ink-icons";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryBreakdownItem,
} from "@/lib/derive/category-analytics";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { resolveCategoryColorIndex } from "@/lib/category-palette";
import { currencyUnit, money, moneyCompact, percent } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import {
  ChartTooltipRow,
  ChartUnitBar,
  MobileChartReadoutBar,
  useAccessibleChartTheme,
} from "@/components/yunshu/charts/shared";
import { CategoryFloatingTooltip } from "./primitives";

interface DonutSlice {
  id: string;
  name: string;
  amountMinor: number;
  share: number;
  entryCount: number;
  iconKey: string;
  isOtherGroup: boolean;
}

/** 前 7 类各占一片，其余合并成「其余 N 类」（不可下钻，只做合计）。 */
function toSlices(items: CategoryBreakdownItem[], totalMinor: number): DonutSlice[] {
  const tail = items.slice(7);
  const tailMinor = tail.reduce((s, i) => s + i.amountMinor, 0);
  const slices: DonutSlice[] = items.slice(0, 7).map((i) => ({
    id: i.categoryId,
    name: i.name,
    amountMinor: i.amountMinor,
    share: i.share ?? 0,
    entryCount: i.entryCount,
    iconKey: i.iconKey,
    isOtherGroup: false,
  }));
  if (tailMinor > 0) {
    slices.push({
      id: "__tail_other__",
      name: `其余 ${tail.length} 类`,
      amountMinor: tailMinor,
      share: totalMinor > 0 ? tailMinor / totalMinor : 0,
      entryCount: tail.reduce((s, i) => s + i.entryCount, 0),
      iconKey: "other",
      isOtherGroup: true,
    });
  }
  return slices;
}

/** 模式 C：交互式多分类环形构成（环与右侧图例双向联动高亮）。 */
export function StructureDonutView({
  suite,
  items,
  selectedCategoryId,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  /** 本区间金额 > 0 的分类 */
  items: CategoryBreakdownItem[];
  selectedCategoryId?: string | null;
  onSelectCategory: (categoryId: string) => void;
}) {
  const t = useAccessibleChartTheme();
  const isMobile = useIsMobile();
  const gridRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tappedId, setTappedId] = useState<string | null>(null);
  const [gridMetrics, setGridMetrics] = useState({ svgLeft: 0, svgTop: 0, width: 560, height: 220 });
  const slices = useMemo(() => toSlices(items, suite.totalConfirmedMinor), [items, suite.totalConfirmedMinor]);

  const sliceArcs = useMemo(() => {
    const total = slices.reduce((sum, item) => sum + Math.max(0, item.amountMinor), 0) || 1;
    const radius = 77;
    const circumference = 2 * Math.PI * radius;
    let accLen = 0;
    let accFrac = 0;
    return slices.map((s) => {
      const frac = Math.max(0, s.amountMinor) / total;
      const arcLen = Math.max(0, frac * circumference - (slices.length > 1 ? 2.5 : 0));
      const offset = -accLen;
      const midAngle = -Math.PI / 2 + (accFrac + frac / 2) * 2 * Math.PI;
      const midX = 100 + Math.cos(midAngle) * radius;
      const midY = 100 + Math.sin(midAngle) * radius;
      accLen += frac * circumference;
      accFrac += frac;
      return { slice: s, radius, circumference, arcLen, offset, midX, midY };
    });
  }, [slices]);

  const hoverSlice = (id: string) => {
    const grid = gridRef.current;
    const svg = svgRef.current;
    if (grid && svg) {
      const gr = grid.getBoundingClientRect();
      const sr = svg.getBoundingClientRect();
      setGridMetrics({
        svgLeft: sr.left - gr.left,
        svgTop: sr.top - gr.top,
        width: gr.width || 560,
        height: gr.height || 220,
      });
    }
    setHoveredId(id);
  };

  const sliceColor = (s: DonutSlice, _idx: number) => {
    if (s.id === UNCATEGORIZED_ID) return t.warningSafe;
    if (s.isOtherGroup) return t.neutralSafe;
    const toneIdx = resolveCategoryColorIndex(s.id, s.iconKey);
    return t.categories[toneIdx] ?? t.series2Safe;
  };
  const activeId = hoveredId ?? tappedId ?? selectedCategoryId ?? null;
  const focused = slices.find((s) => s.id === activeId) ?? null;
  const focusedArc = activeId ? sliceArcs.find((a) => a.slice.id === activeId) ?? null : null;
  const tappedSlice = isMobile && tappedId ? slices.find((s) => s.id === tappedId) ?? null : null;

  return (
    <div className="flex flex-col gap-3" data-testid="category-donut-view">
      <ChartUnitBar unit={currencyUnit(suite.currency) + " / %"} right={<span>悬停或点按分类查看深度明细</span>} />
      {isMobile && (
        <MobileChartReadoutBar
          activeItem={
            tappedSlice
              ? {
                  title: tappedSlice.name,
                  value: money(tappedSlice.amountMinor, suite.currency),
                  subtitle: `占比 ${percent(tappedSlice.share, 1)} · ${tappedSlice.entryCount} 笔`,
                  categoryId: tappedSlice.isOtherGroup ? null : tappedSlice.id,
                  iconKey: tappedSlice.iconKey,
                  icon: tappedSlice.isOtherGroup ? Layers : undefined,
                }
              : null
          }
          onInspect={
            tappedSlice && !tappedSlice.isOtherGroup ? () => onSelectCategory(tappedSlice.id) : undefined
          }
          onDismiss={() => setTappedId(null)}
        />
      )}
      <div ref={gridRef} className="relative grid grid-cols-1 items-center gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
        <div data-slot="chart" className="relative mx-auto flex size-[200px] items-center justify-center">
          <svg
            ref={svgRef}
            role="img"
            aria-label="分类消费环形构成图"
            viewBox="0 0 200 200"
            width={200}
            height={200}
            className="block size-[200px]"
            onMouseLeave={() => setHoveredId(null)}
          >
            <circle cx={100} cy={100} r={77} fill="none" stroke="var(--muted)" strokeWidth={28} />
            <RingPaper x={100} y={100} radius={77} thickness={28} />
            {sliceArcs.map(({ slice: s, radius, circumference, arcLen, offset, midX, midY }, idx) => {
              const isActive = activeId === s.id;
              const isDimmed = activeId != null && !isActive;
              return (
                <circle
                  key={s.id}
                  cx={100}
                  cy={100}
                  r={radius}
                  fill="none"
                  stroke={sliceColor(s, idx)}
                  strokeWidth={isActive ? 31 : 28}
                  strokeDasharray={`${arcLen.toFixed(2)} ${circumference.toFixed(2)}`}
                  strokeDashoffset={offset.toFixed(2)}
                  data-raised={isActive || undefined}
                  transform={`translate(${isActive ? (midX - 100) / 16 : 0} ${isActive ? (midY - 100) / 16 : 0}) rotate(-90 100 100)`}
                  opacity={isDimmed ? 0.28 : 1}
                  role={s.isOtherGroup ? undefined : "button"}
                  tabIndex={s.isOtherGroup ? undefined : 0}
                  aria-label={`${s.name}：${money(s.amountMinor, suite.currency)}，占比 ${percent(s.share, 1)}`}
                  className={cn(
                    "ys-ring-arc outline-none transition-[stroke-width,opacity] duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
                    s.isOtherGroup ? "cursor-default" : "cursor-pointer",
                  )}
                  onMouseEnter={() => hoverSlice(s.id)}
                  onFocus={() => hoverSlice(s.id)}
                  onBlur={() => setHoveredId((cur) => (cur === s.id ? null : cur))}
                  onClick={() => {
                    if (isMobile) {
                      if (tappedId === s.id && !s.isOtherGroup) {
                        onSelectCategory(s.id);
                      } else {
                        setTappedId(s.id);
                      }
                      return;
                    }
                    if (!s.isOtherGroup) onSelectCategory(s.id);
                  }}
                  onKeyDown={(e) => {
                    if (!s.isOtherGroup && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      onSelectCategory(s.id);
                    }
                  }}
                />
              );
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
            {focused && (
              focused.isOtherGroup ? (
                <span className="mb-1 grid size-5 place-items-center rounded-[6px] border border-border/60 bg-muted/50 text-muted-foreground" aria-hidden="true">
                  <Layers className="size-3" strokeWidth={1.85} />
                </span>
              ) : (
                <CategoryIconBadge
                  categoryId={focused.id}
                  iconKey={focused.iconKey}
                  size="xs"
                  className="mb-1"
                />
              )
            )}
            <span className="max-w-full truncate text-2xs text-muted-foreground">
              {focused ? focused.name : "已确认合计"}
            </span>
            <span className="num mt-0.5 text-base font-semibold text-foreground">
              {moneyCompact(focused ? focused.amountMinor : suite.totalConfirmedMinor, suite.currency)}
            </span>
            <span className="num text-2xs text-muted-foreground">
              {focused ? percent(focused.share, 1) : `${suite.activeCategoryCount} 类活跃`}
            </span>
          </div>
        </div>

        <ul className="flex flex-col divide-y divide-border/70">
          {slices.map((s) => {
            const isDimmed = activeId != null && activeId !== s.id;
            const inner = (
              <>
                <span className="min-w-0 truncate text-sm font-medium text-foreground">{s.name}</span>
                <RowPrint categoryId={s.id} merchant={s.name} />
                <span className="num shrink-0 text-xs text-muted-foreground max-sm:hidden">{s.entryCount} 笔</span>
                <span className="num min-w-20 shrink-0 text-right text-sm font-medium text-foreground max-md:min-w-0">
                  {money(s.amountMinor, suite.currency)}
                </span>
                <span className="num min-w-11 shrink-0 text-right text-xs text-muted-foreground">{percent(s.share, 1)}</span>
              </>
            );
            return (
              <li key={s.id}>
                {s.isOtherGroup ? (
                  <div
                    onMouseEnter={() => hoverSlice(s.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    className={cn(
                      "flex min-h-9 items-center gap-2 rounded-md px-1.5 py-1.5 transition-opacity",
                      isDimmed && "opacity-50",
                    )}
                  >
                    {inner}
                  </div>
                ) : (
                  <button
                    type="button"
                    data-selected={selectedCategoryId === s.id ? "true" : undefined}
                    aria-current={selectedCategoryId === s.id ? "true" : undefined}
                    onMouseEnter={() => hoverSlice(s.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onFocus={() => hoverSlice(s.id)}
                    onBlur={() => setHoveredId(null)}
                    onClick={() => onSelectCategory(s.id)}
                    className={cn(
                      "flex min-h-9 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      selectedCategoryId === s.id && "ys-selected-row",
                      activeId === s.id && selectedCategoryId !== s.id && "bg-muted/50",
                      isDimmed && "opacity-50",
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
        {focused && focusedArc && !isMobile && (
          <CategoryFloatingTooltip
            x={gridMetrics.svgLeft + focusedArc.midX}
            y={gridMetrics.svgTop + focusedArc.midY}
            containerWidth={gridMetrics.width}
            containerHeight={gridMetrics.height}
            offsetX={16}
            offsetY={14}
            preferHorizontal={focusedArc.midX < 100 ? "left" : "right"}
            estimatedHeight={96}
            title={focused.name}
            value={money(focused.amountMinor, suite.currency)}
            categoryId={focused.isOtherGroup ? null : focused.id}
            iconKey={focused.iconKey}
            icon={focused.isOtherGroup ? Layers : undefined}
            testId="donut-floating-tooltip"
          >
            <ChartTooltipRow label="占区间总额" value={percent(focused.share, 1)} />
            <ChartTooltipRow label="已确认笔数" value={`${focused.entryCount} 笔`} />
          </CategoryFloatingTooltip>
        )}
      </div>
    </div>
  );
}
