import { useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { sparseBarShape, type SparseState } from "@/components/yunshu/SparseChart";
import type { DailyPoint } from "@/mygo";
import { money, moneyLabel, mmdd } from "@/lib/format";
import {
  ChartEmptyState,
  ChartFocusBar,
  ChartInteractiveLegend,
  ChartSparseSummary,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  GapPatternDef,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const config = {
  amount: { label: "日支出", color: "var(--series-1)" },
  cum: { label: "本月累计", color: "var(--series-accent)" },
} satisfies ChartConfig;

const STATE: Record<string, SparseState> = { observed: "observed", no_record: "no_record", future: "future", unavailable: "gap" };
const STATE_TEXT: Record<SparseState, string> = {
  observed: "有记录",
  open: "进行中",
  no_record: "无记录（来源已覆盖）",
  future: "未到",
  gap: "无数据（来源未覆盖）",
};

interface Row {
  d: string;
  date: string;
  state: SparseState;
  amount: number;
  cum: number | null;
  count: number;
  highlight: boolean;
  raw: DailyPoint;
}

/** 日支出柱 + 本月累计面积（双轴）。柱用 SparseChart 的同一套稀疏语法；超大单日画断口并标实际金额（refs/02 §1）。 */
export function DailySpendChart({
  points,
  today,
  previous,
  height = 260,
  unit = "元",
  sourceLabel = "Ledger.Entries · 已确认",
  onPointSelect,
}: {
  points: DailyPoint[];
  today: string;
  /** 上月同期累计（已确认）：画成右轴上的对照虚线；上月不可比时不画 */
  previous?: { minor: number; label: string } | null;
  height?: number;
  unit?: string;
  sourceLabel?: string;
  onPointSelect?: ChartPointSelectHandler<DailyPoint>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(() => new Set());
  const toggleSeries = (key: string) =>
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const showAmount = !hiddenSeries.has("amount");
  const showCum = !hiddenSeries.has("cum");

  const observed = points.filter((p) => p.state === "observed");
  const hasGap = points.some((p) => p.state === "unavailable");

  const rows: Row[] = points.map((p) => ({
    d: String(Number(p.business_date.slice(8))),
    date: p.business_date,
    state: STATE[p.state] ?? "gap",
    amount: p.state === "observed" && p.amount_minor != null ? p.amount_minor / 100 : 0,
    cum: p.cumulative_minor != null ? p.cumulative_minor / 100 : null,
    count: p.entry_count,
    highlight: p.business_date === today,
    raw: p,
  }));

  const buildPayload = (r: Row): ChartDrilldownPayload<DailyPoint> => ({
    chartId: "daily-spend",
    title: `日支出 · ${mmdd(r.date)}`,
    time: r.date,
    value: r.state === "observed" ? money(Math.round(r.amount * 100)) : "—",
    rawValue: r.raw.amount_minor,
    unit,
    source: sourceLabel,
    status: r.state,
    statusLabel: STATE_TEXT[r.state],
    note: r.state === "gap" ? "来源未覆盖该日，不补 0" : r.count > 0 ? `当日 ${r.count} 笔已确认` : undefined,
    breakdown: [
      ...(r.state === "observed" ? [{ label: "当日支出", value: money(Math.round(r.amount * 100)) }] : []),
      ...(r.cum != null ? [{ label: "本月累计", value: money(Math.round(r.cum * 100)), tone: "muted" as const }] : []),
    ],
    formula: "agg-v1",
    raw: r.raw,
  });

  const drill = useChartDrilldown<DailyPoint>(rows.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const r = rows[idx];
      return r ? buildPayload(r) : null;
    },
    insideButton,
    ariaLabel: "本月每日支出趋势",
  });

  if (observed.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant={hasGap ? "gap" : "zero"}
          reason={hasGap ? "来源未覆盖本月业务日" : "本月暂无已确认支出"}
          detail={hasGap ? "存在来源覆盖缺口，缺口日不补 0。" : "来源已覆盖，当前还没有已确认消费。"}
        />
      </div>
    );
  }

  if (observed.length < 3) {
    const summaryItems = observed.map((p) => {
      const r = rows.find((x) => x.date === p.business_date)!;
      return {
        key: p.business_date,
        label: mmdd(p.business_date),
        valueText: money(p.amount_minor),
        note: `${p.entry_count} 笔已确认`,
        payload: buildPayload(r),
      };
    });
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="本月日支出稀疏摘要"
          insideButton={insideButton}
          summaryText={`仅 ${observed.length} 个业务日有已确认支出，少于 3 个点暂不绘制趋势图（不补 0）。`}
          onSelect={(_, pl) => {
            const idx = rows.findIndex((x) => x.date === pl.raw.business_date);
            drill.triggerAt(idx >= 0 ? idx : 0, pl);
          }}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const vals = rows.filter((r) => r.state === "observed").map((r) => r.amount).sort((a, b) => b - a);
  const [top = 0, second = 0] = vals;
  // 断口：最大单日超过第二名 4 倍时，柱轴封顶在第二名的 1.6 倍，最大那根画断口。
  const cap = vals.length > 1 && top > second * 4 ? Math.ceil((second * 1.6) / 10) * 10 : undefined;
  const maxDay = cap ?? Math.max(100, ...vals);
  const dayScale = computeNiceScale(0, maxDay, { tickCount: 4, includeZero: true });
  const prevYuan = previous ? previous.minor / 100 : null;
  const maxCum = Math.max(100, prevYuan ?? 0, ...rows.map((r) => r.cum ?? 0));
  const cumScale = computeNiceScale(0, maxCum * 1.05, { tickCount: 4, includeZero: true });
  const todayLabel = String(Number(today.slice(8)));
  const xInterval = computeTickInterval(rows.length, width, 42, 112);

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      className="flex flex-col gap-1.5 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ChartInteractiveLegend
          items={[
            { key: "amount", label: "日支出", color: "var(--series-1)" },
            { key: "cum", label: "本月累计", color: "var(--series-accent)" },
          ]}
          hiddenKeys={hiddenSeries}
          onToggle={toggleSeries}
        />
      </div>
      <ChartUnitBar
        unit={`左轴 日支出 (${unit}) · 右轴 累计 (${unit})`}
        right={<span className="text-[11px] text-muted-foreground">点击或 ←→ + Enter 查看当日明细</span>}
      />
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart
          data={rows}
          accessibilityLayer={false}
          margin={{ top: 22, right: 8, left: 4, bottom: 0 }}
          barCategoryGap="22%"
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, rows, "d", event, { leftAxisPx: 62, rightPadPx: 66 });
            if (idx != null) drill.triggerAt(idx);
          }}
        >
          <defs>
            <GapPatternDef id="hatch-daily" />
          </defs>
          <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
          <XAxis dataKey="d" tickLine={false} axisLine={false} tickMargin={8} interval={xInterval} minTickGap={16} />
          <YAxis
            yAxisId="day"
            tickLine={false}
            axisLine={false}
            width={58}
            domain={dayScale.domain}
            ticks={dayScale.ticks}
            allowDataOverflow={!!cap}
            tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
          />
          <YAxis
            yAxisId="cum"
            orientation="right"
            tickLine={false}
            axisLine={false}
            width={58}
            domain={cumScale.domain}
            ticks={cumScale.ticks}
            tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
          />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.6 }}
            content={({ active, payload }) => {
              const r = active && payload?.[0] ? (payload[0].payload as Row) : null;
              if (!r) return null;
              return (
                <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="mb-1 font-medium">
                    {mmdd(r.date)} · {STATE_TEXT[r.state]}
                  </div>
                  {r.state === "observed" && (
                    <div className="num">
                      当日 {money(Math.round(r.amount * 100))} · {r.count} 笔
                    </div>
                  )}
                  {r.cum != null && (
                    <div className="num text-muted-foreground">累计 {money(Math.round(r.cum * 100))}</div>
                  )}
                </div>
              );
            }}
          />
          {showCum && (
            <Area
              yAxisId="cum"
              dataKey="cum"
              type="linear"
              stroke={t.accentSafe}
              strokeWidth={2}
              fill={t.accentSafe}
              fillOpacity={t.dark ? 0.16 : 0.12}
              connectNulls={false}
              dot={false}
              isAnimationActive={false}
            />
          )}
          {showAmount && (
            <Bar
              yAxisId="day"
              dataKey="amount"
            maxBarSize={22}
            background={{ fill: "transparent" }}
            isAnimationActive={false}
            shape={sparseBarShape(
              "hatch-daily",
              { solid: t.series1Safe, accent: t.accentSafe, muted: t.neutralSafe, warning: t.warningSafe },
              { surface: t.surface, fg: t.fg, format: (v) => moneyLabel(Math.round(v * 100)) },
            )}
          />
          )}
          <ReferenceLine
            yAxisId="day"
            x={todayLabel}
            stroke={t.accentSafe}
            strokeDasharray="3 3"
            label={{ value: "今天", position: "top", fill: t.accentSafe, fontSize: 11 }}
          />
          {prevYuan != null && (
            <ReferenceLine
              yAxisId="cum"
              y={prevYuan}
              stroke={t.referenceSafe}
              strokeDasharray="5 4"
              ifOverflow="extendDomain"
              label={{
                value: `上月同期累计 ${moneyLabel(previous!.minor)}`,
                position: "insideTopLeft",
                fill: t.referenceSafe,
                fontSize: 11,
              }}
            />
          )}
        </ComposedChart>
      </ChartContainer>
      {drill.activePayload && (
        <ChartFocusBar
          label={drill.activePayload.title}
          value={drill.activePayload.value}
          index={drill.activeIndex}
          total={rows.length}
          onPrev={() => drill.setActiveIndex(Math.max(0, drill.activeIndex - 1))}
          onNext={() => drill.setActiveIndex(Math.min(rows.length - 1, drill.activeIndex + 1))}
          onInspect={() => drill.triggerAt(drill.activeIndex)}
        />
      )}
      {drill.sheetElement}
    </div>
  );
}
