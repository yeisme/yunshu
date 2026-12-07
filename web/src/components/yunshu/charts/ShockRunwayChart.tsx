import { useState } from "react";
import type { ShockResult } from "@/mygo";
import { money } from "@/lib/format";
import { buildSvgPolylinePath } from "./NativeSvgCharts";
import {
  ChartEmptyState,
  ChartInteractiveLegend,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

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
 * 依据后端 ShockResult 生成最多 24 个月的可动用资产走势点。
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
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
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
      { label: "固定月支出", value: `${money(result.rigid_monthly_minor)}/月`, tone: "muted" },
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
          reason="缺少可动用资产或固定月支出数据"
          detail="请先配置流动资产估值与账本支出覆盖，再运行现金流压力测试。"
        />
      </div>
    );
  }

  const width = measuredW > 120 ? measuredW : 600;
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
  const narrow = width < 430;
  const padL = narrow ? 48 : 62;
  const padR = narrow ? 10 : 20;
  const padT = 22;
  const padB = 26;
  const innerW = Math.max(60, width - padL - padR);
  const innerH = Math.max(60, height - padT - padB);
  const [domMin, domMax] = scale.domain;
  const domSpan = domMax - domMin || 1;
  const xAt = (idx: number) => padL + (idx / Math.max(1, data.length - 1)) * innerW;
  const yAt = (yuan: number) => padT + ((domMax - yuan) / domSpan) * innerH;
  const zeroY = yAt(0);
  const xInterval = computeTickInterval(data.length, width, 46, padL + 10);
  const hitW = Math.max(10, innerW / Math.max(1, data.length));

  const liquidPts = data.map((d, i) => ({ x: xAt(i), y: yAt(d.liquid) }));
  const liquidLine = buildSvgPolylinePath(liquidPts, false);
  const liquidArea =
    liquidPts.length >= 2
      ? `${liquidLine} L ${liquidPts[liquidPts.length - 1]!.x.toFixed(1)} ${zeroY.toFixed(1)} L ${liquidPts[0]!.x.toFixed(1)} ${zeroY.toFixed(1)} Z`
      : "";

  const basePts = showBaseline
    ? data
        .map((d, i) => (d.baselineLiquid != null ? { x: xAt(i), y: yAt(d.baselineLiquid) } : null))
        .filter((p): p is { x: number; y: number } => p !== null)
    : [];
  const baseLine = buildSvgPolylinePath(basePts, false);

  const focusedIdx = hoveredIdx ?? (drill.activeIndex >= 0 ? drill.activeIndex : null);
  const hoveredPt = hoveredIdx != null ? data[hoveredIdx] ?? null : null;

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
            { key: "liquid", label: "模拟走势", color: "var(--series-accent)" },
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

      {hoveredPt && (
        <ChartTooltipCard
          title={hoveredPt.month === 0 ? "冲击起始点" : `第 ${hoveredPt.month} 个月末`}
          value={money(hoveredPt.liquid_minor, "CNY", { whole: true })}
          subtitle={PHASE_TEXT[hoveredPt.phase]}
        >
          {showBaseline && hoveredPt.baseline_minor != null && (
            <ChartTooltipRow label="基准方案" value={money(hoveredPt.baseline_minor, "CNY", { whole: true })} />
          )}
        </ChartTooltipCard>
      )}

      <svg
        role="img"
        aria-label="未来 24 个月可动用资产走势图"
        viewBox={`0 0 ${width} ${height}`}
        className="block h-auto w-full overflow-visible"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {scale.ticks.map((tickVal, idx) => {
          const y = yAt(tickVal);
          return (
            <g key={idx}>
              <line
                x1={padL}
                x2={width - padR}
                y1={Number(y.toFixed(1))}
                y2={Number(y.toFixed(1))}
                stroke={theme.grid}
                strokeDasharray="3 3"
              />
              <text
                x={padL - 8}
                y={Number((y + 3.5).toFixed(1))}
                textAnchor="end"
                fill={theme.muted}
                fontSize={11}
                className="num"
              >
                {formatChartMoneyAxis(Math.round(tickVal * 100))}
              </text>
            </g>
          );
        })}

        <line
          x1={padL}
          x2={width - padR}
          y1={Number(zeroY.toFixed(1))}
          y2={Number(zeroY.toFixed(1))}
          stroke={theme.fg}
          strokeOpacity={0.35}
          strokeWidth={1.25}
        />

        {incomeStopMonths > 0 && incomeStopMonths <= 24 && (
          <g>
            <line
              x1={Number(xAt(incomeStopMonths).toFixed(1))}
              x2={Number(xAt(incomeStopMonths).toFixed(1))}
              y1={padT}
              y2={padT + innerH}
              stroke={theme.warningSafe}
              strokeDasharray="4 4"
            />
            <text
              x={Number((xAt(incomeStopMonths) + (incomeStopMonths >= 17 ? -4 : 4)).toFixed(1))}
              y={padT + 12}
              textAnchor={incomeStopMonths >= 17 ? "end" : "start"}
              fill={theme.warningSafe}
              fontSize={11}
            >
              中断结束 ({incomeStopMonths}月)
            </text>
          </g>
        )}

        {depletedMonth != null && depletedMonth <= 24 && (
          <g>
            <line
              x1={Number(xAt(depletedMonth).toFixed(1))}
              x2={Number(xAt(depletedMonth).toFixed(1))}
              y1={padT}
              y2={padT + innerH}
              stroke={theme.negativeSafe}
              strokeDasharray="3 3"
            />
            <text
              x={Number((xAt(depletedMonth) + (depletedMonth >= 17 ? -4 : 4)).toFixed(1))}
              y={padT + 26}
              textAnchor={depletedMonth >= 17 ? "end" : "start"}
              fill={theme.negativeSafe}
              fontSize={11}
            >
              见底 {result.depletion_date ?? ""}
            </text>
          </g>
        )}

        {showBaseline && baseLine && (
          <path
            d={baseLine}
            fill="none"
            stroke={theme.series3Safe}
            strokeWidth={1.75}
            strokeDasharray="5 4"
          />
        )}

        {!hiddenSeries.has("liquid") && (
          <>
            {liquidArea && (
              <path
                d={liquidArea}
                fill={strokeColor}
                fillOpacity={theme.dark ? 0.16 : 0.12}
              />
            )}
            {liquidLine && (
              <path
                d={liquidLine}
                fill="none"
                stroke={strokeColor}
                strokeWidth={2.25}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </>
        )}

        {focusedIdx != null && (
          <>
            <line
              x1={Number(xAt(focusedIdx).toFixed(1))}
              x2={Number(xAt(focusedIdx).toFixed(1))}
              y1={padT}
              y2={padT + innerH}
              stroke={theme.accentSafe}
              strokeOpacity={0.35}
              strokeDasharray="3 3"
            />
            {!hiddenSeries.has("liquid") && (
              <circle
                cx={Number(xAt(focusedIdx).toFixed(1))}
                cy={Number(yAt(data[focusedIdx]!.liquid).toFixed(1))}
                r={4.5}
                fill="var(--card)"
                stroke={strokeColor}
                strokeWidth={2}
              />
            )}
          </>
        )}

        {data.map((d, idx) => {
          const cx = xAt(idx);
          const showTick = idx % (xInterval + 1) === 0 || idx === data.length - 1;
          const rx = Math.max(padL, cx - hitW / 2);
          const rw = Math.min(width - padR - rx, hitW);
          return (
            <g key={d.month}>
              {showTick && (
                <text
                  x={Number(cx.toFixed(1))}
                  y={height - 6}
                  textAnchor="middle"
                  fill={theme.muted}
                  fontSize={11}
                  className="num"
                >
                  {d.label}
                </text>
              )}
              <rect
                x={Number(rx.toFixed(1))}
                y={padT}
                width={Number(Math.max(4, rw).toFixed(1))}
                height={innerH}
                fill="transparent"
                role="button"
                tabIndex={insideButton ? -1 : 0}
                aria-label={`${d.label} 可动用资产 ${money(d.liquid_minor, "CNY", { whole: true })}`}
                className="cursor-pointer outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                onMouseEnter={() => setHoveredIdx(idx)}
                onFocus={() => setHoveredIdx(idx)}
                onBlur={() => setHoveredIdx((cur) => (cur === idx ? null : cur))}
                onClick={(e) => {
                  if (insideButton) e.stopPropagation();
                  drill.triggerAt(idx);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    drill.triggerAt(idx);
                  }
                }}
              />
            </g>
          );
        })}
      </svg>

      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span>横轴：未来 24 个月</span>
        <span>纵轴：可动用流动资产余额（{unit}）</span>
        <span className="ml-auto max-md:ml-0">点击曲线任意点查看逐月现金流明细与公式证据</span>
      </div>
      {drill.sheetElement}
    </div>
  );
}
