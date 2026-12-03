import { useState } from "react";
import { Bar, CartesianGrid, ComposedChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { ForecastDay } from "@/lib/derive/subscriptions";
import { money, mmdd } from "@/lib/format";
import {
  ChartEmptyState,
  ChartSparseSummary,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  GapLegendSwatch,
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
  renewal: { label: "预计扣费", color: "var(--series-accent)" },
  trial: { label: "试用转正", color: "var(--state-info)" },
  cancel: { label: "若不处理还会扣", color: "var(--state-negative)" },
  manual: { label: "需手动续", color: "var(--state-warning)" },
  prev: { label: "往前 30 天同位置实际", color: "var(--muted-foreground)" },
} satisfies ChartConfig;

const KIND_TEXT: Record<string, string> = {
  renewal: "预计",
  trial_convert: "试用转正",
  after_cancel: "若不处理还会扣",
  manual: "需手动续",
  variable: "金额不定",
};

/**
 * 未来 30 天预计扣费（柱高 = 预计金额，每一根都不进合计），背后虚框是往前 30 天同一位置的实际扣费，做真对照。
 * 只接收按天聚合好的序列（lib/derive/subscriptions.forecastSummary）。
 */
export function ForecastBars({
  days,
  height = 232,
  unit = "元",
  onPointSelect,
}: {
  days: ForecastDay[];
  height?: number;
  unit?: string;
  onPointSelect?: ChartPointSelectHandler<ForecastDay>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const populatedDays = days.filter((d) => d.items.length);
  const maxYuan = Math.max(
    100,
    ...days.map((d) =>
      Math.max(
        (d.renewal + d.trial_convert + d.after_cancel + d.manual) / 100,
        d.prev_actual / 100,
      ),
    ),
  );
  const scale = computeNiceScale(0, maxYuan, { tickCount: 5, includeZero: true });
  const scaleMax = scale.domain[1];

  const data = days.map((d) => ({
    ...d,
    label: mmdd(d.date),
    renewal: d.renewal / 100,
    trial: d.trial_convert / 100,
    cancel: d.after_cancel / 100,
    manual: d.manual / 100,
    prev: d.prev_actual / 100,
    unknownGap: d.variable.length > 0 ? scaleMax * 0.5 : 0,
  }));

  const buildPayload = (d: ForecastDay): ChartDrilldownPayload<ForecastDay> => {
    const dayTotal = d.renewal + d.trial_convert + d.after_cancel + d.manual;
    const onlyVariable = d.items.length > 0 && d.items.every((it) => it.amount_minor == null);
    return {
      chartId: "forecast-bars",
      title: `未来扣费 · ${d.date}`,
      time: `${d.date}（对照 ${d.prev_date}）`,
      value: onlyVariable ? "—" : d.items.length ? money(dayTotal) : "¥0.00",
      rawValue: onlyVariable ? null : dayTotal,
      unit,
      source: "Ledger.Entries 周期推导（预计不计入合计）",
      status: onlyVariable ? "unavailable" : d.items.length ? "open" : "no_record",
      statusLabel: onlyVariable ? "金额不定 · 暂不估算" : d.items.length ? `${d.items.length} 笔预计扣费` : "当日无预计扣费",
      note:
        d.prev_items.length > 0
          ? `往前 30 天同位置（${mmdd(d.prev_date)}）实际扣费 ${money(d.prev_actual)}`
          : `往前 30 天同位置（${mmdd(d.prev_date)}）无扣费记录`,
      breakdown: [
        ...d.items.map((it) => ({
          label: `${it.name}${it.price_up ? " · 涨价" : ""}`,
          value: it.amount_minor == null ? "—（金额不定）" : `${KIND_TEXT[it.kind] ?? "预计"} ${money(it.amount_minor)}`,
          tone: (it.kind === "after_cancel" ? "negative" : it.kind === "manual" ? "warning" : "default") as
            | "negative"
            | "warning"
            | "default",
        })),
        ...d.prev_items.map((it) => ({
          label: `对照 ${mmdd(d.prev_date)} · ${it.name}`,
          value: money(it.amount_minor),
          tone: "muted" as const,
        })),
      ],
      formula: "subs-forecast-v1",
      raw: d,
    };
  };

  const drill = useChartDrilldown<ForecastDay>(data.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const d = days[idx];
      return d ? buildPayload(d) : null;
    },
    insideButton,
    ariaLabel: "未来 30 天预计扣费",
  });

  if (!days.some((d) => d.items.length || d.prev_items.length)) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="zero"
          reason="未来 30 天没有可预计的扣费"
          detail="周期未知的订阅不预计：至少要两期相邻扣费才能给出周期（aggregation §11）。"
        />
      </div>
    );
  }

  if (populatedDays.length < 3) {
    const summaryItems = populatedDays.map((d) => {
      const total = d.renewal + d.trial_convert + d.after_cancel + d.manual;
      return {
        key: d.date,
        label: mmdd(d.date),
        valueText: d.variable.length && total === 0 ? "金额不定" : money(total),
        note: d.items.map((i) => i.name).join("、"),
        payload: buildPayload(d),
      };
    });
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="未来 30 天扣费稀疏摘要"
          insideButton={insideButton}
          summaryText={`只有 ${populatedDays.length} 天有预计扣费，少于 3 个点暂不绘制 30 天柱图。`}
          onSelect={(_, pl) => {
            const idx = days.findIndex((x) => x.date === pl.raw.date);
            drill.triggerAt(idx >= 0 ? idx : 0, pl);
          }}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const xInterval = computeTickInterval(data.length, width, 46, 68);
  const activeDayLabel = data[drill.activeIndex]?.label;
  const focusedDayIdx = hoveredIdx ?? (drill.activeIndex >= 0 ? drill.activeIndex : null);
  const focusedDay = focusedDayIdx != null ? days[focusedDayIdx] ?? null : null;
  const focusedDayTotal = focusedDay
    ? focusedDay.renewal + focusedDay.trial_convert + focusedDay.after_cancel + focusedDay.manual
    : 0;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive={insideButton ? undefined : "true"}
      className={insideButton ? "flex flex-col gap-2" : "flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"}
      onClick={(e) => {
        // 若被外层 button（如 Subs.tsx）包裹，阻断点击冒泡避免外层始终硬编码打开第一个有数据的日子
        if (insideButton) e.stopPropagation();
      }}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <ChartUnitBar unit={unit} right={<span>点击任意日期柱查看当日预计与往期对照</span>} />
      {focusedDay && (focusedDay.items.length > 0 || focusedDay.prev_items.length > 0) && (
        <div
          role="status"
          aria-live="polite"
          data-testid="forecast-live-readout"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-1.5 text-xs"
        >
          <span className="num font-medium text-foreground">
            {mmdd(focusedDay.date)} ·{" "}
            {focusedDay.items.length > 0
              ? focusedDay.items.map((it) => it.name).join("、")
              : "当日无预计扣费"}
          </span>
          <span className="num text-muted-foreground">
            预计{" "}
            <strong className="font-semibold text-foreground">
              {focusedDay.items.length > 0 && focusedDay.items.every((it) => it.amount_minor == null)
                ? "金额不定"
                : money(focusedDayTotal)}
            </strong>{" "}
            · 对照 {mmdd(focusedDay.prev_date)} 实扣 {money(focusedDay.prev_actual)}
          </span>
        </div>
      )}
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart
          data={data}
          accessibilityLayer={false}
          margin={{ top: 12, right: 16, left: 4, bottom: 0 }}
          barCategoryGap="20%"
          onMouseMove={(state) => {
            const rawIdx = (state as { activeTooltipIndex?: unknown } | undefined)?.activeTooltipIndex;
            const idx = typeof rawIdx === "number" ? rawIdx : Number(rawIdx);
            if (Number.isInteger(idx) && idx >= 0 && idx < days.length) {
              setHoveredIdx(idx);
            }
          }}
          onMouseLeave={() => setHoveredIdx(null)}
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, data, "label", event, { leftAxisPx: 62, rightPadPx: 16 });
            if (idx != null) {
              drill.triggerAt(idx);
            } else if (insideButton) {
              const fallbackIdx = days.findIndex((d) => d.items.length || d.prev_items.length);
              if (fallbackIdx >= 0) drill.triggerAt(fallbackIdx);
            }
          }}
        >
          <defs>
            <GapPatternDef id="hatch-forecast" />
          </defs>
          <CartesianGrid vertical={false} stroke={t.grid} strokeDasharray="3 3" />
          <XAxis xAxisId="now" dataKey="label" tickLine={false} axisLine={false} interval={xInterval} minTickGap={18} tickMargin={8} />
          {/* 两条隐藏轴只用来把三组柱叠在同一列上。Recharts 按轴 id 排序给每条轴（含隐藏的）叠 30px 高度，
              「gap」排在「now」前面，会把日期标签推到 SVG 下沿之外被裁掉（1440 实测：标签 577–592px，SVG 下沿 566px）。
              隐藏轴高度一律置 0，日期标签落回图内——窄屏、桌面同一口径。 */}
          <XAxis xAxisId="prev" dataKey="label" hide height={0} />
          <XAxis xAxisId="gap" dataKey="label" hide height={0} />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={58}
            domain={scale.domain}
            ticks={scale.ticks}
            tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
          />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.6 }}
            content={({ active, payload }) => {
              const d = active && payload?.[0] ? (payload[0].payload as ForecastDay) : null;
              if (!d) return null;
              return (
                <div className="min-w-48 rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="mb-1 font-medium">{mmdd(d.date)} · 预计（不计入合计）</div>
                  {d.items.length === 0 && <div className="text-muted-foreground">没有预计扣费</div>}
                  {d.items.map((it) => (
                    <div key={it.name} className="num flex justify-between gap-4">
                      <span>
                        {it.name}
                        {it.price_up ? " · 涨价" : ""}
                      </span>
                      <span>{it.amount_minor == null ? KIND_TEXT.variable : `${KIND_TEXT[it.kind]} ${money(it.amount_minor)}`}</span>
                    </div>
                  ))}
                  <div className="mt-1.5 border-t pt-1.5 text-muted-foreground">对照 {mmdd(d.prev_date)} 实际</div>
                  {d.prev_items.length === 0 && <div className="text-muted-foreground">没有扣费</div>}
                  {d.prev_items.map((it) => (
                    <div key={it.name} className="num flex justify-between gap-4 text-muted-foreground">
                      <span>{it.name}</span>
                      <span>{money(it.amount_minor)}</span>
                    </div>
                  ))}
                </div>
              );
            }}
          />
          <Bar
            xAxisId="gap"
            dataKey="unknownGap"
            maxBarSize={20}
            isAnimationActive={false}
            shape={(props: unknown) => {
              const p = props as { x: number; y: number; width: number; height: number; payload: ForecastDay };
              if (p.payload.variable.length === 0 || p.height <= 0) return <g />;
              return (
                <rect
                  x={p.x}
                  y={p.y}
                  width={Math.max(2, p.width)}
                  height={p.height}
                  rx={2}
                  fill="url(#hatch-forecast)"
                  stroke={t.warningSafe}
                  strokeOpacity={0.72}
                  strokeDasharray="3 2"
                />
              );
            }}
          />
          <Bar
            xAxisId="prev"
            dataKey="prev"
            fill="transparent"
            stroke={t.neutralSafe}
            strokeOpacity={0.85}
            strokeDasharray="3 2"
            radius={[3, 3, 0, 0]}
            maxBarSize={20}
            isAnimationActive={false}
          />
          <Bar xAxisId="now" dataKey="renewal" stackId="f" fill={t.accentSafe} maxBarSize={20} isAnimationActive={false} />
          <Bar xAxisId="now" dataKey="trial" stackId="f" fill={t.referenceSafe} maxBarSize={20} isAnimationActive={false} />
          <Bar xAxisId="now" dataKey="cancel" stackId="f" fill={t.negativeSafe} maxBarSize={20} isAnimationActive={false} />
          <Bar
            xAxisId="now"
            dataKey="manual"
            stackId="f"
            fill={t.warningSafe}
            radius={[3, 3, 0, 0]}
            maxBarSize={20}
            isAnimationActive={false}
          />
          {activeDayLabel && (
            <ReferenceLine xAxisId="now" x={activeDayLabel} stroke={t.accentSafe} strokeOpacity={0.25} strokeWidth={1} />
          )}
        </ComposedChart>
      </ChartContainer>
      {drill.sheetElement}
    </div>
  );
}

export function ForecastLegend() {
  const item = (cls: string, text: string) => (
    <span className="inline-flex items-center gap-1.5">
      <i className={`inline-block h-2.5 w-3 rounded-[2px] ${cls}`} aria-hidden="true" />
      {text}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {item("bg-[var(--series-accent)]", "预计扣费")}
      {item("bg-[var(--series-reference)]", "试用转正")}
      {item("bg-negative", "若不处理还会扣")}
      {item("bg-warning", "需手动续")}
      {item("border border-dashed border-muted-foreground", "往前 30 天同位置实际（对照）")}
      <span className="inline-flex items-center gap-1.5">
        <GapLegendSwatch />
        金额不定（不补 0）
      </span>
    </div>
  );
}
