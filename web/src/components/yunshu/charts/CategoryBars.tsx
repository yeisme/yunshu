import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { CategoryShare } from "@/mygo";
import { money, moneyLabel, percent } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import {
  ChartBarGradientDef,
  ChartEmptyState,
  ChartSparseSummary,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  formatChartMoneyAxis,
  MobileChartReadoutBar,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const config = { amount: { label: "金额", color: "var(--series-2)" } } satisfies ChartConfig;
const ARROW: Record<string, string> = { up: "↑", down: "↓", flat: "→", unknown: "" };

/** 分类构成横向条（refs/02 §4）：按金额降序，「未归类」永远置顶且标琥珀；环比箭头只在可比时出现。 */
export function CategoryBars({
  rows,
  unit = "元",
  onPointSelect,
}: {
  rows: CategoryShare[];
  unit?: string;
  onPointSelect?: ChartPointSelectHandler<CategoryShare>;
}) {
  const theme = useAccessibleChartTheme();
  const isMobile = useIsMobile();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [touchedIdx, setTouchedIdx] = useState<number | null>(null);

  const sorted = [
    ...rows.filter((r) => r.category_id === "uncategorized" && r.amount_minor > 0),
    ...rows.filter((r) => r.category_id !== "uncategorized" && r.amount_minor > 0),
  ];
  const topUp = sorted
    .filter((r) => r.direction === "up")
    .sort((a, b) => (b.delta_minor ?? 0) - (a.delta_minor ?? 0))[0]?.category_id;
  const data = sorted.map((r) => ({
    ...r,
    yuan: r.amount_minor / 100,
    tag: `${moneyLabel(r.amount_minor)} · ${percent(r.share, 0)} ${ARROW[r.direction] ?? ""}`.trim(),
  }));

  const buildPayload = (r: CategoryShare): ChartDrilldownPayload<CategoryShare> => ({
    chartId: "category-bars",
    title: `分类 · ${r.name}`,
    time: "本期已确认",
    value: money(r.amount_minor),
    rawValue: r.amount_minor,
    unit,
    source: "Ledger.Entries · category",
    status: r.category_id === "uncategorized" ? "partial" : "observed",
    statusLabel: r.category_id === "uncategorized" ? "未归类（建议确认分类）" : `${r.entry_count} 笔已确认`,
    note: r.delta_minor == null ? "上月无对照覆盖" : `比上月同期 ${money(r.delta_minor, "CNY", { sign: true })}`,
    breakdown: [
      { label: "本期金额", value: money(r.amount_minor) },
      { label: "占总支出比例", value: percent(r.share) },
      { label: "账目笔数", value: `${r.entry_count} 笔`, tone: "muted" },
    ],
    formula: "agg-category-v1",
    raw: r,
  });

  const drill = useChartDrilldown<CategoryShare>(data.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const r = sorted[idx];
      return r ? buildPayload(r) : null;
    },
    insideButton,
    ariaLabel: "分类构成横向条图",
  });

  const total = rows.reduce((s, r) => s + r.amount_minor, 0);
  if (total === 0 || sorted.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="zero"
          reason="当前区间暂无分类支出"
          detail="来源已覆盖，这段时间没有已确认分类消费。"
        />
      </div>
    );
  }

  if (sorted.length < 3) {
    const summaryItems = sorted.map((r) => ({
      key: r.category_id,
      label: `${r.name} · ${percent(r.share, 0)}`,
      valueText: money(r.amount_minor),
      note: `${r.entry_count} 笔`,
      categoryId: r.category_id,
      payload: buildPayload(r),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="分类构成稀疏摘要"
          insideButton={insideButton}
          summaryText={`仅 ${sorted.length} 个分类有支出，少于 3 类时收紧为摘要视图。`}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const maxYuan = Math.max(100, ...data.map((d) => d.yuan));
  const scale = computeNiceScale(0, maxYuan, { tickCount: 4, includeZero: true });
  const rightMargin = width > 0 && width < 440 ? 96 : 128;
  const touchedItem = isMobile && touchedIdx != null ? data[touchedIdx] ?? null : null;
  const handleSelectIdx = (idx: number) => {
    if (isMobile) {
      if (touchedIdx === idx) {
        drill.triggerAt(idx);
      } else {
        setTouchedIdx(idx);
      }
      return;
    }
    drill.triggerAt(idx);
  };

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      className="flex flex-col gap-1.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <ChartUnitBar unit={unit} right={<span>点击或 ↑↓ + Enter 查看分类明细</span>} />
      {isMobile && (
        <MobileChartReadoutBar
          activeItem={
            touchedItem
              ? {
                  title: touchedItem.name,
                  value: money(touchedItem.amount_minor),
                  subtitle: `占比 ${percent(touchedItem.share, 1)} · ${touchedItem.entry_count} 笔`,
                  categoryId: touchedItem.category_id,
                }
              : null
          }
          onInspect={() => touchedIdx != null && drill.triggerAt(touchedIdx)}
          onDismiss={() => setTouchedIdx(null)}
        />
      )}
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height: Math.max(140, data.length * 34 + 24) }}>
        <BarChart
          data={data}
          layout="vertical"
          accessibilityLayer={false}
          margin={{ top: 4, right: rightMargin, left: 0, bottom: 4 }}
          barSize={12}
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, data, "name");
            if (idx != null) handleSelectIdx(idx);
          }}
        >
          <defs>
            <ChartBarGradientDef id="cat-bar-warn" color={theme.warningSafe} direction="horizontal" topOpacity={0.96} bottomOpacity={0.7} />
            <ChartBarGradientDef id="cat-bar-accent" color={theme.accentSafe} direction="horizontal" topOpacity={0.96} bottomOpacity={0.7} />
            <ChartBarGradientDef id="cat-bar-base" color={theme.series2Safe} direction="horizontal" topOpacity={0.94} bottomOpacity={0.68} />
          </defs>
          <CartesianGrid horizontal={false} stroke={theme.grid} strokeDasharray="3 3" />
          <XAxis
            type="number"
            domain={scale.domain}
            ticks={scale.ticks}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
          />
          <YAxis type="category" dataKey="name" tickLine={false} axisLine={false} width={58} />
          <ReferenceLine x={0} stroke={theme.grid} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", fillOpacity: 0.45 }}
            content={({ active, payload }) => {
              const r = active && payload?.[0] ? (payload[0].payload as (typeof data)[number]) : null;
              if (!r) return null;
              return (
                <ChartTooltipCard
                  title={r.name}
                  value={money(r.amount_minor)}
                  categoryId={r.category_id}
                  subtitle={`${r.entry_count} 笔 · 占总支出 ${percent(r.share)}`}
                >
                  <ChartTooltipRow
                    categoryId={r.category_id}
                    label="较上月同期"
                    value={r.delta_minor == null ? "上月无对照" : money(r.delta_minor, "CNY", { sign: true })}
                    badge={r.category_id === topUp ? "增量最高" : undefined}
                  />
                </ChartTooltipCard>
              );
            }}
          />
          <Bar
            dataKey="yuan"
            radius={[0, 6, 6, 0]}
            isAnimationActive={false}
            cursor="pointer"
            onClick={(item, idx, e) => {
              e?.stopPropagation?.();
              const targetIdx = typeof item?.originalDataIndex === "number" ? item.originalDataIndex : idx;
              handleSelectIdx(targetIdx);
            }}
          >
            {data.map((r) => (
              <Cell
                key={r.category_id}
                fill={
                  r.category_id === "uncategorized"
                    ? "url(#cat-bar-warn)"
                    : r.category_id === topUp
                      ? "url(#cat-bar-accent)"
                      : "url(#cat-bar-base)"
                }
              />
            ))}
            <LabelList dataKey="tag" position="right" className="num fill-muted-foreground" fontSize={11} />
          </Bar>
        </BarChart>
      </ChartContainer>
      {drill.sheetElement}
    </div>
  );
}
