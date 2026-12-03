import { useMemo, useState } from "react";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import {
  UNCATEGORIZED_ID,
  type CategoryAnalyticsSuite,
  type CategoryBreakdownItem,
} from "@/lib/derive/category-analytics";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { resolveCategoryColorIndex } from "@/lib/category-palette";
import { money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/lib/use-mobile";
import {
  ChartEmptyState,
  ChartSparseSummary,
  ChartUnitBar,
  computeNiceScale,
  formatChartMoneyAxis,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
} from "@/components/yunshu/charts/shared";
import { deltaTone } from "./chart-math";
import { ChartTooltipCard, ChartTooltipRow, DELTA_TEXT_CLASS } from "./primitives";

const paretoConfig = {
  amount: { label: "分类金额", color: "var(--series-1)" },
  cumPct: { label: "累计占比", color: "var(--series-accent)" },
} satisfies ChartConfig;

/** 帕累托集中度曲线：单类金额柱 + 累计占比折线 + 80% 参考线，下方附结构特征速览。 */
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
  const [kbFocused, setKbFocused] = useState(false);

  const items = useMemo(() => suite.breakdown.filter((i) => i.amountMinor > 0).slice(0, 10), [suite.breakdown]);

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
  const kbItem = kbFocused ? data[drill.activeIndex] ?? null : null;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      onFocus={(e) => {
        if (e.target === e.currentTarget) setKbFocused(true);
      }}
      onBlur={(e) => {
        if (e.target === e.currentTarget) setKbFocused(false);
      }}
      data-chart-interactive="true"
      data-testid="category-pareto-chart"
      className="flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {/* 「80% 线」图例不放右上角：那里是累计曲线的 100% 终点和右轴「100%」刻度，三者挤在一起。
          图例挪到图下结论行（虚线样例 + 「前 N 类达到 80%」），右上角只留曲线与刻度。 */}
      <ChartUnitBar unit="左轴：元 / 右轴：累计%" />
      {kbItem && (
        <div
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1.5 text-xs"
        >
          <span className="num font-medium text-foreground">
            {kbItem.name}：{money(kbItem.amountMinor, suite.currency)} · 累计 {kbItem.cumPct.toFixed(1)}%
          </span>
          <span className="text-[11px] text-muted-foreground">左右键切换，回车查分类</span>
        </div>
      )}

      <ChartContainer config={paretoConfig} className="aspect-auto h-[250px] w-full max-md:h-[280px]">
        <ComposedChart
          data={data}
          accessibilityLayer={false}
          margin={{ top: 18, right: 8, left: 0, bottom: 4 }}
          barCategoryGap="26%"
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, data, "shortName", event, { leftAxisPx: 54, rightPadPx: 42 });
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
                <ChartTooltipCard title={r.name} value={money(r.amountMinor, suite.currency)}>
                  <ChartTooltipRow label="笔数" value={`${r.entryCount} 笔`} />
                  <ChartTooltipRow label="占比" value={percent(r.share, 1)} />
                  <ChartTooltipRow label="累计占比" value={`${r.cumPct.toFixed(1)}%`} color={t.accentSafe} swatch="dot" />
                </ChartTooltipCard>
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
            {data.map((r) => (
              <Cell
                key={r.categoryId}
                fill={
                  r.categoryId === UNCATEGORIZED_ID
                    ? t.warningSafe
                    : (t.categories[resolveCategoryColorIndex(r.categoryId, r.iconKey)] ?? t.series1Safe)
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
          <i className="mr-1.5 inline-block w-3 border-t border-dashed border-[var(--series-reference)] align-middle" aria-hidden="true" />
          <span className="text-[var(--series-reference)]">80% 线</span>
          {" · "}
          {suite.pareto80Count != null
            ? `前 ${suite.pareto80Count} 类达到 80% 累计支出${suite.top3Names.length > 0 ? ` · Top 3：${suite.top3Names.join("、")}（${percent(suite.top3Share, 1)}）` : ""}`
            : "—"}
        </span>
        {suite.concentrationIndex != null && <span className="num text-[11px]">集中度 HHI {suite.concentrationIndex}</span>}
      </div>

      <ParetoHighlights suite={suite} items={items} onSelectCategory={onSelectCategory} />
    </div>
  );
}

/** 关键结构特征速览：与左侧分类排行平衡纵向密度，每行可点按直达分类下钻。 */
function ParetoHighlights({
  suite,
  items,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  items: CategoryBreakdownItem[];
  onSelectCategory: (categoryId: string) => void;
}) {
  const biggestUp = items
    .filter((i) => i.deltaMinor != null && i.deltaMinor > 0)
    .sort((a, b) => (b.deltaMinor ?? 0) - (a.deltaMinor ?? 0))[0];
  const biggestDown = items
    .filter((i) => i.deltaMinor != null && i.deltaMinor < 0)
    .sort((a, b) => (a.deltaMinor ?? 0) - (b.deltaMinor ?? 0))[0];
  const highestAvg = items
    .filter((i) => i.avgTicketMinor != null && i.avgTicketMinor > 0)
    .sort((a, b) => (b.avgTicketMinor ?? 0) - (a.avgTicketMinor ?? 0))[0];
  const highestFreq = [...items].sort((a, b) => b.entryCount - a.entryCount)[0];

  const highlights: Array<{ key: string; label: string; cat: CategoryBreakdownItem; metric: string; cls: string }> = [];
  if (biggestUp) {
    highlights.push({
      key: "up",
      label: "本期增量最大",
      cat: biggestUp,
      metric: `+${money(biggestUp.deltaMinor ?? 0, suite.currency)}`,
      cls: DELTA_TEXT_CLASS[deltaTone(1, suite.direction)],
    });
  }
  if (biggestDown) {
    highlights.push({
      key: "down",
      label: "本期降幅最大",
      cat: biggestDown,
      metric: `−${money(Math.abs(biggestDown.deltaMinor ?? 0), suite.currency)}`,
      cls: DELTA_TEXT_CLASS[deltaTone(-1, suite.direction)],
    });
  }
  if (highestAvg) {
    highlights.push({
      key: "avg",
      label: "单笔均价最高",
      cat: highestAvg,
      metric: `${money(highestAvg.avgTicketMinor ?? 0, suite.currency)}/笔`,
      cls: "text-foreground",
    });
  }
  if (highestFreq && highlights.length < 4) {
    highlights.push({
      key: "freq",
      label: "消费频次最高",
      cat: highestFreq,
      metric: `${highestFreq.entryCount} 笔`,
      cls: "text-foreground",
    });
  }
  if (highlights.length === 0) return null;

  return (
    <ul className="mt-1 divide-y divide-border/70 rounded-lg border border-border bg-muted/20">
      {highlights.slice(0, 4).map((h) => (
          <li key={h.key}>
            <button
              type="button"
              onClick={() => onSelectCategory(h.cat.categoryId)}
              className="flex min-h-10 w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11"
            >
              <span className="flex min-w-0 items-center gap-2">
                <CategoryIconBadge categoryId={h.cat.categoryId} iconKey={h.cat.iconKey} size="xs" />
                <span className="shrink-0 text-muted-foreground">{h.label}</span>
                <span className="truncate font-medium text-foreground">{h.cat.name}</span>
              </span>
              <span className={cn("num shrink-0 font-medium", h.cls)}>{h.metric}</span>
            </button>
          </li>
      ))}
    </ul>
  );
}
