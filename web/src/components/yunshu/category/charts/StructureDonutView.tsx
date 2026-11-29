import { useState } from "react";
import { Cell, Pie, PieChart } from "recharts";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryBreakdownItem,
} from "@/lib/derive/category-analytics";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { resolveCategoryColorIndex, resolveCategoryTokens } from "@/lib/category-palette";
import { money, moneyCompact, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChartUnitBar, useAccessibleChartTheme } from "@/components/yunshu/charts/shared";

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
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  /** 本区间金额 > 0 的分类 */
  items: CategoryBreakdownItem[];
  onSelectCategory: (categoryId: string) => void;
}) {
  const t = useAccessibleChartTheme();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const slices = toSlices(items, suite.totalConfirmedMinor);

  const sliceColor = (s: DonutSlice, _idx: number) => {
    if (s.id === UNCATEGORIZED_ID) return t.warningSafe;
    if (s.isOtherGroup) return t.neutralSafe;
    const toneIdx = resolveCategoryColorIndex(s.id, s.iconKey);
    return t.categories[toneIdx] ?? t.series2Safe;
  };
  const sliceDomColor = (s: DonutSlice) => {
    if (s.id === UNCATEGORIZED_ID) return "var(--state-warning)";
    if (s.isOtherGroup) return "var(--state-neutral)";
    return resolveCategoryTokens(s.id, s.iconKey).color;
  };
  const focused = slices.find((s) => s.id === hoveredId) ?? null;

  return (
    <div className="flex flex-col gap-3" data-testid="category-donut-view">
      <ChartUnitBar unit="元 / %" right={<span>悬停或点按分类查看深度明细</span>} />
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
            {focused && (
              <CategoryIconBadge
                categoryId={focused.isOtherGroup ? null : focused.id}
                iconKey={focused.iconKey}
                size="xs"
                className="mb-1"
              />
            )}
            <span className="max-w-full truncate text-[11px] text-muted-foreground">
              {focused ? focused.name : "已确认合计"}
            </span>
            <span className="num mt-0.5 text-base font-semibold text-foreground">
              {moneyCompact(focused ? focused.amountMinor : suite.totalConfirmedMinor)}
            </span>
            <span className="num text-[11px] text-muted-foreground">
              {focused ? percent(focused.share, 1) : `${suite.activeCategoryCount} 类活跃`}
            </span>
          </div>
        </div>

        <ul className="flex flex-col divide-y divide-border/70">
          {slices.map((s) => {
            const inner = (
              <>
                <span className="size-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: sliceDomColor(s) }} aria-hidden="true" />
                <CategoryIconBadge categoryId={s.isOtherGroup ? null : s.id} iconKey={s.iconKey} size="xs" className="max-md:hidden" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{s.name}</span>
                <span className="num shrink-0 text-xs text-muted-foreground">{s.entryCount} 笔</span>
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
                      hoveredId === s.id && "bg-muted/50",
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
