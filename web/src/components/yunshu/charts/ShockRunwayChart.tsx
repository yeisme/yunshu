import { useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { ShockResult } from "@/mygo";
import { money } from "@/lib/format";
import {
  ChartEmptyState,
  ChartInteractiveLegend,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const config = {
  liquid: { label: "当前推演剩余资产", color: "var(--series-accent)" },
  baseline: { label: "锁定基准剩余资产", color: "var(--series-3)" },
} satisfies ChartConfig;

export interface ShockBaselineSnapshot {
  label: string;
  points: TrajectoryPoint[];
  runwayMonths: number | null;
  liquidMinor: number;
}

export interface TrajectoryPoint {
  month: number;
  label: string;
  liquid_minor: number;
  phase: "initial" | "stop" | "post_burn" | "post_hold" | "depleted";
}

/**
 * 依据后端 ShockResult 生成最多 24 个月的可动用资产走势点：
 * - 中断期内（1..incomeStopMonths）每月消耗 rigid_monthly_minor
 * - 恢复后：若后端算出有限 runway_months > N，则按精确余额斜率消耗至见底；
 *   若后端返回 runway_months == null（恢复后不净消耗），则保持水平线并标明「恢复后不再净消耗」，不编造结余增长。
 */
export function buildShockTrajectory(result: ShockResult, incomeStopMonths: number): TrajectoryPoint[] {
  const horizon = 24;
  const liquid0 = result.liquid_minor;
  const rigid = result.rigid_monthly_minor;
  const runway = result.runway_months;

  const afterStop = Math.max(0, liquid0 - incomeStopMonths * rigid);
  const postBurnPerMonth =
    runway != null && runway > incomeStopMonths && afterStop > 0
      ? afterStop / (runway - incomeStopMonths)
      : 0;

  const points: TrajectoryPoint[] = [];
  for (let m = 0; m <= horizon; m++) {
    let cur = liquid0;
    let phase: TrajectoryPoint["phase"] = "initial";
    if (m === 0) {
      cur = liquid0;
      phase = liquid0 === 0 ? "depleted" : "initial";
    } else if (m <= incomeStopMonths) {
      cur = Math.max(0, liquid0 - m * rigid);
      phase = cur === 0 ? "depleted" : "stop";
    } else if (afterStop === 0) {
      cur = 0;
      phase = "depleted";
    } else if (postBurnPerMonth > 0) {
      cur = Math.max(0, Math.round(afterStop - (m - incomeStopMonths) * postBurnPerMonth));
      phase = cur === 0 ? "depleted" : "post_burn";
    } else {
      cur = afterStop;
      phase = "post_hold";
    }
    points.push({ month: m, label: m === 0 ? "现在" : `${m}月`, liquid_minor: cur, phase });
  }
  return points;
}

const PHASE_TEXT: Record<TrajectoryPoint["phase"], string> = {
  initial: "扣除一次性冲击后的起始可动用资产",
  stop: "收入中断期 · 按刚性月支出消耗",
  post_burn: "收入恢复后仍存在月缺口",
  post_hold: "收入恢复后不再净消耗（保守持平，不假设结余增长）",
  depleted: "可动用资产已见底",
};

export function ShockRunwayChart({
  result,
  incomeStopMonths,
  baseline,
  height = 230,
  unit = "元",
  onSelectPoint,
  onPointSelect,
}: {
  result: ShockResult;
  incomeStopMonths: number;
  baseline?: ShockBaselineSnapshot | null;
  height?: number;
  unit?: string;
  onSelectPoint?: (point: TrajectoryPoint) => void;
  onPointSelect?: ChartPointSelectHandler<TrajectoryPoint>;
}) {
  const theme = useAccessibleChartTheme();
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
  const showBaseline = Boolean(baseline) && !hiddenSeries.has("baseline");

  const points = buildShockTrajectory(result, incomeStopMonths);
  const data = points.map((p, idx) => ({
    ...p,
    liquid: p.liquid_minor / 100,
    baseline_minor: baseline?.points[idx]?.liquid_minor ?? null,
    baselineLiquid: baseline?.points[idx] ? baseline.points[idx].liquid_minor / 100 : null,
  }));

  const buildPayload = (pt: TrajectoryPoint): ChartDrilldownPayload<TrajectoryPoint> => ({
    chartId: "shock-runway",
    title: `压力推演 · ${pt.month === 0 ? "起始点（M0）" : `第 ${pt.month} 个月末`}`,
    time: pt.month === 0 ? "现在（M0）" : `第 ${pt.month} 个月末`,
    value: money(pt.liquid_minor, "CNY", { whole: true }),
    rawValue: pt.liquid_minor,
    unit,
    source: "PlannerEnvelope.PreviewShockRunway",
    status: pt.phase === "depleted" ? "partial" : "observed",
    statusLabel: PHASE_TEXT[pt.phase],
    note: `刚性月支出 ${money(result.rigid_monthly_minor)}/月 · 收入中断 ${incomeStopMonths} 个月`,
    breakdown: [
      {
        label: "预计剩余可动用资产",
        value: money(pt.liquid_minor, "CNY", { whole: true }),
        tone: pt.liquid_minor === 0 ? "negative" : "default",
      },
      { label: "刚性月支出基线", value: `${money(result.rigid_monthly_minor)}/月`, tone: "muted" },
      ...(result.runway_months != null
        ? [{ label: "预计可撑", value: `${result.runway_months.toFixed(1)} 个月`, tone: "warning" as const }]
        : [{ label: "预计可撑", value: "24 个月内不会见底", tone: "positive" as const }]),
    ],
    formula: "plan-shock-v1",
    raw: pt,
  });

  const drill = useChartDrilldown<TrajectoryPoint>(data.length, {
    onPointSelect,
    legacySelect: onSelectPoint ? (raw) => onSelectPoint(raw) : undefined,
    buildPayload: (idx) => {
      const pt = points[idx];
      return pt ? buildPayload(pt) : null;
    },
    insideButton,
    ariaLabel: "未来 24 个月可动用资产走势",
  });

  if (result.liquid_minor <= 0 && result.rigid_monthly_minor <= 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="unavailable"
          reason="缺少可动用资产或刚性支出基线"
          detail="请先配置流动资产估值与账本支出覆盖，再运行现金流压力测试。"
        />
      </div>
    );
  }

  const maxYuan = Math.max(
    100,
    ...data.map((d) => Math.max(d.liquid, showBaseline && d.baselineLiquid != null ? d.baselineLiquid : 0)),
  );
  const minYuan = Math.min(0, ...data.map((d) => d.liquid));
  const scale = computeNiceScale(minYuan, maxYuan, { tickCount: 5, includeZero: true });
  const depletedMonth =
    result.runway_months != null && result.runway_months <= 24 ? Math.ceil(result.runway_months) : null;
  const strokeColor =
    result.runway_months != null && result.runway_months < 6 ? theme.negativeSafe : theme.accentSafe;
  const labelsClose = depletedMonth != null && incomeStopMonths > 0 && Math.abs(depletedMonth - incomeStopMonths) <= 7;
  // 窄容器（手机）：Y 轴刻度只需 ~44px，右侧留白 8px，把宽度还给绘图区（62px 轴宽在 310px 容器里要吃掉 1/5）
  const narrow = width > 0 && width < 430;
  const yAxisW = narrow ? 46 : 62;
  const rightPad = narrow ? 8 : 20;
  const xInterval = computeTickInterval(data.length, width, 46, yAxisW + 10);
  const activePoint = points[drill.activeIndex];

  const stopPosition = labelsClose
    ? incomeStopMonths >= 17
      ? "insideBottomLeft"
      : incomeStopMonths <= 2
        ? "insideBottomRight"
        : "insideBottomLeft"
    : incomeStopMonths >= 17
      ? "insideTopLeft"
      : "insideTopRight";

  const depletedPosition =
    depletedMonth != null && depletedMonth >= 17
      ? "insideTopLeft"
      : "insideTopRight";

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      className="flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {baseline && (
        <ChartInteractiveLegend
          items={[
            { key: "liquid", label: "当前推演", color: "var(--series-accent)" },
            { key: "baseline", label: `锁定基准（${baseline.label}）`, color: "var(--series-3)", dashed: true },
          ]}
          hiddenKeys={hiddenSeries}
          onToggle={toggleSeries}
        />
      )}
      <ChartUnitBar
        unit={unit}
        right={<span>{narrow ? "点按曲线查看单月" : "横轴：未来 24 个月 · 点击或 ←→ + Enter 查单月"}</span>}
      />
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart
          data={data}
          accessibilityLayer={false}
          margin={{ top: 20, right: rightPad, left: 4, bottom: 0 }}
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, data, "label", event, { leftAxisPx: yAxisW + 4, rightPadPx: rightPad });
            if (idx != null) drill.triggerAt(idx);
          }}
        >
          <CartesianGrid vertical={false} stroke={theme.grid} strokeDasharray="3 3" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} interval={xInterval} minTickGap={16} tickMargin={8} />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={yAxisW}
            domain={scale.domain}
            ticks={scale.ticks}
            tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
          />
          <ReferenceLine y={0} stroke={theme.fg} strokeOpacity={0.35} strokeWidth={1.25} />
          {activePoint && (
            <ReferenceLine x={activePoint.label} stroke={theme.accentSafe} strokeOpacity={0.28} strokeWidth={1} />
          )}
          <ChartTooltip
            cursor={{ stroke: theme.neutralSafe, strokeDasharray: "3 3" }}
            content={({ active, payload }) => {
              const pt = active && payload?.[0] ? (payload[0].payload as TrajectoryPoint & { baseline_minor: number | null }) : null;
              if (!pt) return null;
              return (
                <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="mb-1 font-medium">{pt.month === 0 ? "冲击起始点" : `第 ${pt.month} 个月末`}</div>
                  <div className="num flex items-center justify-between gap-4">
                    <span className="text-muted-foreground">当前可动用资产</span>
                    <span className="font-semibold">{money(pt.liquid_minor, "CNY", { whole: true })}</span>
                  </div>
                  {showBaseline && pt.baseline_minor != null && (
                    <div className="num mt-0.5 flex items-center justify-between gap-4 text-muted-foreground">
                      <span>基准方案</span>
                      <span>{money(pt.baseline_minor, "CNY", { whole: true })}</span>
                    </div>
                  )}
                  <p className="mt-1 max-w-56 text-[11px] text-muted-foreground">{PHASE_TEXT[pt.phase]}</p>
                </div>
              );
            }}
          />
          {incomeStopMonths > 0 && (
            <ReferenceLine
              x={`${incomeStopMonths}月`}
              stroke={theme.warningSafe}
              strokeDasharray="4 4"
              label={{
                value: `中断结束 (${incomeStopMonths}月)`,
                position: stopPosition,
                dy: labelsClose ? -10 : 4,
                dx: incomeStopMonths >= 17 ? -4 : 4,
                fill: theme.warningSafe,
                fontSize: 11,
              }}
            />
          )}
          {depletedMonth != null && depletedMonth <= 24 && (
            <ReferenceLine
              x={depletedMonth === 0 ? "现在" : `${depletedMonth}月`}
              stroke={theme.negativeSafe}
              strokeDasharray="3 3"
              label={{
                value: `见底 ${result.depletion_date ?? ""}`,
                position: depletedPosition,
                dy: 4,
                dx: depletedMonth >= 17 ? -4 : 4,
                fill: theme.negativeSafe,
                fontSize: 11,
              }}
            />
          )}
          {showBaseline && (
            <Line
              type="linear"
              dataKey="baselineLiquid"
              stroke={theme.series3Safe}
              strokeWidth={1.75}
              strokeDasharray="5 4"
              dot={false}
              isAnimationActive={false}
            />
          )}
          {!hiddenSeries.has("liquid") && (
            <Area
              type="linear"
              dataKey="liquid"
              stroke={strokeColor}
              strokeWidth={2.25}
              fill={strokeColor}
              fillOpacity={theme.dark ? 0.16 : 0.12}
              isAnimationActive={false}
            />
          )}
        </ComposedChart>
      </ChartContainer>
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span>横轴：未来 24 个月</span>
        <span>纵轴：可动用流动资产余额（{unit}）</span>
        <span className="ml-auto max-md:ml-0">点击曲线任意点查看逐月现金流明细与公式证据</span>
      </div>
      {drill.sheetElement}
    </div>
  );
}
