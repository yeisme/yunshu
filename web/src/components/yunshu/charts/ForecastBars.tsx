import { PaperBar } from "./PaperPlot";
import { useId, useState } from "react";
import type { ForecastDay } from "@/lib/derive/subscriptions";
import { money, mmdd } from "@/lib/format";
import { formatList } from "@/lib/format-list";
import {
  ChartFloatingTooltip,
  ChartSparseSummary,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  GapLegendSwatch,
  GapPatternDef,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

/** 达到 3 个及以上预计扣费日时才绘制 30 天柱图及对应图例 */
export function hasForecastBarChart(days: readonly ForecastDay[]): boolean {
  return days.filter((d) => d.items.length > 0).length >= 3;
}

const KIND_TEXT: Record<string, string> = {
  renewal: "预计",
  trial_convert: "试用转正",
  after_cancel: "若不处理还会扣",
  manual: "需手动续",
  variable: "金额不定",
};

/**
 * 未来 30 天预计扣费（纯原生 SVG：柱高 = 预计金额，每一根都不进合计；背后虚框 = 往前 30 天同位置实际扣费对照）。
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
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const hatchId = useId();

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
  const scaleMax = scale.domain[1] || 100;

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
      source: "账本流水推导（预计不计入合计）",
      status: onlyVariable ? "unavailable" : d.items.length ? "open" : "no_record",
      statusLabel: onlyVariable
        ? "金额不定 · 暂不估算"
        : d.items.length
          ? `${d.items.length} 笔预计扣费`
          : "当日无预计扣费",
      note:
        d.prev_items.length > 0
          ? `往前 30 天同位置（${mmdd(d.prev_date)}）实际扣费 ${money(d.prev_actual)}`
          : `往前 30 天同位置（${mmdd(d.prev_date)}）无扣费记录`,
      breakdown: [
        ...d.items.map((it) => ({
          label: `${it.name}${it.price_up ? " · 涨价" : ""}`,
          value:
            it.amount_minor == null
              ? "—（金额不定）"
              : `${KIND_TEXT[it.kind] ?? "预计"} ${money(it.amount_minor)}`,
          tone: (it.kind === "after_cancel"
            ? "negative"
            : it.kind === "manual"
              ? "warning"
              : "default") as "negative" | "warning" | "default",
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

  const drill = useChartDrilldown<ForecastDay>(days.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const d = days[idx];
      return d ? buildPayload(d) : null;
    },
    insideButton,
    ariaLabel: "未来 30 天预计扣费",
  });

  const prevActualTotal = days.reduce((sum, d) => sum + d.prev_actual, 0);

  if (populatedDays.length === 0) {
    return (
      <div
        ref={wrapRef}
        role="status"
        aria-live="polite"
        data-sparse-tier="empty"
        className="flex flex-wrap items-center justify-between gap-2 border-y border-border/70 py-3 text-xs text-muted-foreground"
      >
        <span className="num">
          未来 30 天暂无预计扣费
          {prevActualTotal > 0 ? ` · 往期 30 天实付 ${money(prevActualTotal)}` : ""}
        </span>
        {prevActualTotal === 0 && <span>记满两期扣费后自动推算</span>}
      </div>
    );
  }

  if (populatedDays.length < 3) {
    const summaryItems = populatedDays.map((d) => {
      const total = d.renewal + d.trial_convert + d.after_cancel + d.manual;
      return {
        key: d.date,
        title: formatList(d.items.map((i) => i.name), { max: 3 }),
        label: mmdd(d.date),
        valueText: d.variable.length && total === 0 ? "金额不定" : money(total),
        payload: buildPayload(d),
      };
    });
    return (
      <div ref={wrapRef} data-sparse-tier="too_sparse">
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="未来 30 天预计扣费摘要"
          insideButton={insideButton}
          summaryText={prevActualTotal > 0 ? `往期 30 天实付 ${money(prevActualTotal)}` : undefined}
          onSelect={(_, pl) => {
            const idx = days.findIndex((x) => x.date === pl.raw.date);
            drill.triggerAt(idx >= 0 ? idx : 0, pl);
          }}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const width = measuredW > 120 ? measuredW : 600;
  const xInterval = computeTickInterval(days.length, width, 46, 68);
  const focusedDayIdx = hoveredIdx ?? (keyboardFocused && drill.activeIndex >= 0 ? drill.activeIndex : null);
  const focusedDay = focusedDayIdx != null ? days[focusedDayIdx] ?? null : null;
  const focusedDayTotal = focusedDay
    ? focusedDay.renewal + focusedDay.trial_convert + focusedDay.after_cancel + focusedDay.manual
    : 0;

  const padL = 58;
  const padR = 16;
  const padT = 12;
  const padB = 26;
  const plotW = Math.max(60, width - padL - padR);
  const plotH = Math.max(60, height - padT - padB);
  const yAt = (yuan: number) => padT + plotH - (yuan / scaleMax) * plotH;
  const baseY = padT + plotH;
  const slotW = plotW / days.length;
  const barW = Math.max(4, Math.min(20, slotW * 0.72));
  const focusedAnchorX = focusedDayIdx != null ? padL + focusedDayIdx * slotW + slotW / 2 : 0;
  const focusedAnchorY = focusedDay
    ? yAt(
        Math.max(
          focusedDayTotal / 100,
          focusedDay.prev_actual / 100,
          focusedDay.variable.length > 0 ? scaleMax * 0.5 : 0,
        ),
      )
    : baseY;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive={insideButton ? undefined : "true"}
      className={
        insideButton
          ? "flex flex-col gap-2"
          : "flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      }
      onFocus={() => setKeyboardFocused(true)}
      onBlur={() => setKeyboardFocused(false)}
      onClick={(e) => {
        if (insideButton) e.stopPropagation();
      }}
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <ChartUnitBar unit={unit} right={<span>点击单日柱查看明细</span>} />

      <div className="relative">
        {focusedDay && (focusedDay.items.length > 0 || focusedDay.prev_items.length > 0) && (
          <ChartFloatingTooltip
            x={focusedAnchorX}
            y={focusedAnchorY}
            containerWidth={width}
            containerHeight={height}
            placement="top"
            estimatedWidth={236}
            estimatedHeight={124}
            data-testid="forecast-live-readout"
          >
            <ChartTooltipCard
              title={mmdd(focusedDay.date)}
              value={
                focusedDay.items.length > 0 && focusedDay.items.every((it) => it.amount_minor == null)
                  ? "金额不定"
                  : money(focusedDayTotal)
              }
              subtitle={`对照 ${mmdd(focusedDay.prev_date)} 实扣 ${money(focusedDay.prev_actual)}`}
            >
              {focusedDay.items.slice(0, 4).map((it, i) => (
                <ChartTooltipRow
                  key={`${it.name}-${i}`}
                  label={it.price_up ? `${it.name} · 涨价` : it.name}
                  badge={KIND_TEXT[it.kind] ?? "预计"}
                  value={it.amount_minor == null ? "金额不定" : money(it.amount_minor)}
                  color={
                    it.kind === "after_cancel"
                      ? t.negativeSafe
                      : it.kind === "manual" || it.kind === "variable"
                        ? t.warningSafe
                        : it.kind === "trial_convert"
                          ? t.referenceSafe
                          : t.accentSafe
                  }
                  swatch="dot"
                />
              ))}
              {focusedDay.items.length > 4 && (
                <ChartTooltipRow label="其余项目" value={`共 ${focusedDay.items.length} 笔`} />
              )}
              {focusedDay.items.length === 0 && (
                <ChartTooltipRow label="预计扣费" value="当日无预计" />
              )}
            </ChartTooltipCard>
          </ChartFloatingTooltip>
        )}

        <svg
          role="img"
          aria-label="未来 30 天预计扣费柱状图"
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full overflow-visible"
        >
        <defs>
          <GapPatternDef id={hatchId} />
        </defs>

        {scale.ticks.map((tickVal, idx) => {
          const y = yAt(tickVal);
          return (
            <g key={idx}>
              <line
                x1={padL}
                x2={width - padR}
                y1={Number(y.toFixed(1))}
                y2={Number(y.toFixed(1))}
                stroke={t.grid}
                strokeDasharray={tickVal === 0 ? undefined : "3 3"}
              />
              <text
                x={padL - 8}
                y={Number((y + 3.5).toFixed(1))}
                textAnchor="end"
                fill={t.muted}
                fontSize={11}
                className="num"
              >
                {formatChartMoneyAxis(Math.round(tickVal * 100))}
              </text>
            </g>
          );
        })}

        {days.map((d, idx) => {
          const slotX = padL + idx * slotW;
          const barX = slotX + (slotW - barW) / 2;
          const prevY = yAt(d.prev_actual / 100);
          const prevH = Math.max(0, baseY - prevY);
          const isFocused = focusedDayIdx === idx;
          const step = xInterval + 1;
          const isLast = idx === days.length - 1;
          const showTick = isLast || (idx % step === 0 && days.length - 1 - idx >= Math.max(2, Math.ceil(step * 0.7)));

          const stacks: Array<{ val: number; fill: string }> = [
            { val: d.renewal / 100, fill: t.accentSafe },
            { val: d.trial_convert / 100, fill: t.referenceSafe },
            { val: d.after_cancel / 100, fill: t.negativeSafe },
            { val: d.manual / 100, fill: t.warningSafe },
          ].filter((s) => s.val > 0);

          let runningYuan = 0;

          return (
            <g
              key={d.date}
              className="cursor-pointer"
              onMouseEnter={() => setHoveredIdx(idx)}
              onClick={(e) => {
                if (insideButton) e.stopPropagation();
                drill.triggerAt(idx);
              }}
            >
              {/* 悬停背景热区 */}
              <rect
                x={Number(slotX.toFixed(1))}
                y={padT}
                width={Number(slotW.toFixed(1))}
                height={plotH}
                fill={isFocused ? "var(--muted)" : "transparent"}
                fillOpacity={isFocused ? 0.55 : 0}
              />

              {/* 金额不定斜线柱 */}
              {d.variable.length > 0 && (
                <rect
                  x={Number(barX.toFixed(1))}
                  y={Number(yAt(scaleMax * 0.5).toFixed(1))}
                  width={Number(barW.toFixed(1))}
                  height={Number((baseY - yAt(scaleMax * 0.5)).toFixed(1))}
                  rx={2}
                  fill={`url(#${hatchId})`}
                  stroke={t.warningSafe}
                  strokeOpacity={0.72}
                  strokeDasharray="3 2"
                />
              )}

              {/* 往前 30 天同位置实际扣费虚线框 */}
              {d.prev_actual > 0 && prevH > 0 && (
                <rect
                  x={Number(barX.toFixed(1))}
                  y={Number(prevY.toFixed(1))}
                  width={Number(barW.toFixed(1))}
                  height={Number(Math.max(2, prevH).toFixed(1))}
                  rx={3}
                  fill="transparent"
                  stroke={t.neutralSafe}
                  strokeOpacity={0.85}
                  strokeDasharray="3 2"
                />
              )}

              {/* 未来预计扣费堆叠柱 */}
              {stacks.map((seg, sIdx) => {
                const yBottom = yAt(runningYuan);
                runningYuan += seg.val;
                const yTop = yAt(runningYuan);
                const h = Math.max(1.5, yBottom - yTop);
                return (
                  <PaperBar
                    forecast key={sIdx}
                    x={Number(barX.toFixed(1))}
                    y={Number(yTop.toFixed(1))}
                    width={Number(barW.toFixed(1))}
                    height={Number(h.toFixed(1))}
                    rx={sIdx === stacks.length - 1 ? 3 : 0}
                    fill={seg.fill}
                  />
                );
              })}

              {showTick && (
                <text
                  x={Number((slotX + slotW / 2).toFixed(1))}
                  y={height - 6}
                  textAnchor="middle"
                  fill={t.muted}
                  fontSize={11}
                  className="num"
                >
                  {mmdd(d.date)}
                </text>
              )}
            </g>
          );
        })}
        </svg>
      </div>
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
        金额不定
      </span>
    </div>
  );
}
