import { useState } from "react";
import { Layers } from "lucide-react";
import { Cell, Pie, PieChart, Tooltip } from "recharts";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryBreakdownItem,
} from "@/lib/derive/category-analytics";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { resolveCategoryColorIndex } from "@/lib/category-palette";
import { money, moneyCompact, percent } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import {
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  MobileChartReadoutBar,
  useAccessibleChartTheme,
} from "@/components/yunshu/charts/shared";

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
  const isMobile = useIsMobile();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tappedId, setTappedId] = useState<string | null>(null);
  const slices = toSlices(items, suite.totalConfirmedMinor);

  const sliceColor = (s: DonutSlice, _idx: number) => {
    if (s.id === UNCATEGORIZED_ID) return t.warningSafe;
    if (s.isOtherGroup) return t.neutralSafe;
    const toneIdx = resolveCategoryColorIndex(s.id, s.iconKey);
    return t.categories[toneIdx] ?? t.series2Safe;
  };
  const activeId = hoveredId ?? tappedId;
  const focused = slices.find((s) => s.id === activeId) ?? null;
  const tappedSlice = isMobile && tappedId ? slices.find((s) => s.id === tappedId) ?? null : null;

  return (
    <div className="flex flex-col gap-3" data-testid="category-donut-view">
      <ChartUnitBar unit="元 / %" right={<span>悬停或点按分类查看深度明细</span>} />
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
      <div className="grid grid-cols-1 items-center gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
        <div data-slot="chart" className="relative mx-auto flex size-[200px] items-center justify-center">
          <PieChart width={200} height={200}>
            <Tooltip
              wrapperStyle={{ zIndex: 30, pointerEvents: "none" }}
              content={({ active, payload }) => {
                const s = active && payload?.[0] ? (payload[0].payload as DonutSlice) : null;
                if (!s) return null;
                return (
                  <ChartTooltipCard
                    title={s.name}
                    value={money(s.amountMinor, suite.currency)}
                    categoryId={s.isOtherGroup ? null : s.id}
                    iconKey={s.iconKey}
                    icon={s.isOtherGroup ? Layers : undefined}
                  >
                    <ChartTooltipRow label="占区间总额" value={percent(s.share, 1)} />
                    <ChartTooltipRow label="已确认笔数" value={`${s.entryCount} 笔`} />
                  </ChartTooltipCard>
                );
              }}
            />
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
                if (!s) return;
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
            >
              {slices.map((s, idx) => (
                <Cell
                  key={s.id}
                  fill={sliceColor(s, idx)}
                  fillOpacity={activeId && activeId !== s.id ? 0.28 : 1}
                  cursor={s.isOtherGroup ? "default" : "pointer"}
                  onMouseEnter={() => setHoveredId(s.id)}
                  onMouseLeave={() => setHoveredId(null)}
                />
              ))}
            </Pie>
          </PieChart>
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
            const isDimmed = activeId != null && activeId !== s.id;
            const inner = (
              <>
                {s.isOtherGroup ? (
                  <span className="grid size-5 shrink-0 place-items-center rounded-[6px] border border-border/60 bg-muted/50 text-muted-foreground" aria-hidden="true">
                    <Layers className="size-3" strokeWidth={1.85} />
                  </span>
                ) : (
                  <CategoryIconBadge categoryId={s.id} iconKey={s.iconKey} size="xs" />
                )}
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{s.name}</span>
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
                    onMouseEnter={() => setHoveredId(s.id)}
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
                    onMouseEnter={() => setHoveredId(s.id)}
                    onMouseLeave={() => setHoveredId(null)}
                    onFocus={() => setHoveredId(s.id)}
                    onBlur={() => setHoveredId(null)}
                    onClick={() => onSelectCategory(s.id)}
                    className={cn(
                      "flex min-h-9 w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-all hover:bg-muted/50",
                      activeId === s.id && "bg-muted/50",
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
      </div>
    </div>
  );
}
