import { useMemo, useState } from "react";
import { Scale } from "lucide-react";
import type { WealthBridge } from "@/mygo";
import { money } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import {
  ChartBarGradientDef,
  ChartEmptyState,
  ChartFloatingTooltip,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  formatChartMoneyAxis,
  MobileChartReadoutBar,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

export interface WealthBridgeStep {
  key: "opening" | "savings" | "market" | "depreciation" | "liabilities" | "closing";
  label: string;
  shortLabel: string;
  impactMinor: number;
  startMinor: number;
  endMinor: number;
  isTotal: boolean;
  tone: "opening" | "positive" | "negative" | "neutral" | "closing";
  note: string;
}

export function buildWealthBridgeSteps(bridge: WealthBridge): WealthBridgeStep[] {
  let cursor = BigInt(Math.trunc(bridge.opening_minor));
  const openNum = Number(cursor);

  const savingsImp = BigInt(Math.trunc(bridge.savings_minor));
  const savingsStart = Number(cursor);
  cursor += savingsImp;
  const savingsEnd = Number(cursor);

  const marketImp = BigInt(Math.trunc(bridge.market_delta_minor));
  const marketStart = Number(cursor);
  cursor += marketImp;
  const marketEnd = Number(cursor);

  // depreciation_minor 为折旧额（正值表示扣减净值）
  const depImp = -BigInt(Math.trunc(bridge.depreciation_minor));
  const depStart = Number(cursor);
  cursor += depImp;
  const depEnd = Number(cursor);

  // liabilities_delta_minor 为负债增量（负债增加扣减净值，负债减少推高净值）
  const liabImp = -BigInt(Math.trunc(bridge.liabilities_delta_minor));
  const liabStart = Number(cursor);
  cursor += liabImp;
  const liabEnd = Number(cursor);

  const closingNum = Math.trunc(bridge.closing_minor);

  return [
    {
      key: "opening",
      label: "期初净值",
      shortLabel: "期初",
      impactMinor: openNum,
      startMinor: 0,
      endMinor: openNum,
      isTotal: true,
      tone: "opening",
      note: bridge.start_date ? `${bridge.start_date} 期初基准净值` : "期初基准净值",
    },
    {
      key: "savings",
      label: "储蓄流入",
      shortLabel: "储蓄",
      impactMinor: Number(savingsImp),
      startMinor: savingsStart,
      endMinor: savingsEnd,
      isTotal: false,
      tone: savingsImp > 0n ? "positive" : savingsImp < 0n ? "negative" : "neutral",
      note: "现金结余与主动储蓄对净值的贡献",
    },
    {
      key: "market",
      label: "市场估值波动",
      shortLabel: "市值",
      impactMinor: Number(marketImp),
      startMinor: marketStart,
      endMinor: marketEnd,
      isTotal: false,
      tone: marketImp > 0n ? "positive" : marketImp < 0n ? "negative" : "neutral",
      note: "权益、固收等持仓市值变动",
    },
    {
      key: "depreciation",
      label: "资产折旧",
      shortLabel: "折旧",
      impactMinor: Number(depImp),
      startMinor: depStart,
      endMinor: depEnd,
      isTotal: false,
      tone: depImp > 0n ? "positive" : depImp < 0n ? "negative" : "neutral",
      note: "自用资产按期摊销折旧扣减",
    },
    {
      key: "liabilities",
      label: "负债变动",
      shortLabel: "负债",
      impactMinor: Number(liabImp),
      startMinor: liabStart,
      endMinor: liabEnd,
      isTotal: false,
      tone: liabImp > 0n ? "positive" : liabImp < 0n ? "negative" : "neutral",
      note: bridge.liabilities_delta_minor <= 0 ? "负债减少推高净值" : "负债增加抵减净值",
    },
    {
      key: "closing",
      label: "期末净值",
      shortLabel: "期末",
      impactMinor: closingNum,
      startMinor: 0,
      endMinor: closingNum,
      isTotal: true,
      tone: "closing",
      note: bridge.end_date ? `${bridge.end_date} 期末净值` : "期末净值",
    },
  ];
}

const STEP_FILL_VAR: Record<WealthBridgeStep["tone"], string> = {
  opening: "var(--series-1)",
  positive: "var(--state-positive)",
  negative: "var(--state-negative)",
  neutral: "var(--state-neutral)",
  closing: "var(--series-accent)",
};

const STEP_BADGE_CLS: Record<WealthBridgeStep["tone"], string> = {
  opening: "bg-muted text-foreground",
  positive: "bg-positive-bg text-positive",
  negative: "bg-negative-bg text-negative",
  neutral: "bg-muted text-muted-foreground",
  closing: "bg-info-bg text-info-text",
};

/** 财富归因瀑布图：期初净值 → 储蓄流入 → 市场估值波动 → 资产折旧 → 负债变动 → 期末净值。 */
export function NetWorthBridgeChart({
  bridge,
  unit = "元",
  onPointSelect,
}: {
  bridge: WealthBridge | null | undefined;
  unit?: string;
  onPointSelect?: ChartPointSelectHandler<WealthBridgeStep>;
}) {
  const isMobile = useIsMobile();
  const [wrapRef, containerWidth] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [touchedIdx, setTouchedIdx] = useState<number | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const steps = useMemo(() => (bridge ? buildWealthBridgeSteps(bridge) : []), [bridge]);

  const buildPayload = (step: WealthBridgeStep): ChartDrilldownPayload<WealthBridgeStep> => ({
    chartId: "net-worth-bridge",
    title: `财富桥 · ${step.label}`,
    time: bridge?.start_date && bridge?.end_date ? `${bridge.start_date} → ${bridge.end_date}` : "区间归因",
    value: money(step.impactMinor, "CNY", { sign: !step.isTotal }),
    rawValue: step.impactMinor,
    unit,
    source: "BalanceSheet.Snapshot · wealth_bridge",
    status: "observed",
    statusLabel: step.isTotal ? "净值存量" : "净值变动驱动项",
    note: bridge?.basis_note || step.note,
    breakdown: steps.map((s) => ({
      label: s.label,
      value: money(s.impactMinor, "CNY", { whole: true, sign: !s.isTotal }),
      tone:
        s.tone === "positive"
          ? "positive"
          : s.tone === "negative"
            ? "negative"
            : s.isTotal
              ? "default"
              : "muted",
    })),
    formula: "opening + savings + market_delta - depreciation - liabilities_delta = closing",
    raw: step,
  });

  const drill = useChartDrilldown<WealthBridgeStep>(steps.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const s = steps[idx];
      return s ? buildPayload(s) : null;
    },
    insideButton,
    ariaLabel: "净值变动归因瀑布图",
  });

  if (!bridge || steps.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="unavailable"
          reason="暂无净值变动归因瀑布"
          detail="至少需要两期估值记录后，才能分解期初到期末的储蓄、市值与负债变动贡献。"
        />
      </div>
    );
  }

  const allValues = steps.flatMap((s) => [0, s.startMinor, s.endMinor]);
  const minYuan = Math.min(...allValues) / 100;
  const maxYuan = Math.max(...allValues) / 100;
  const scale = computeNiceScale(minYuan, maxYuan, { tickCount: 5, includeZero: true });
  const domMin = scale.domain[0] * 100;
  const domMax = scale.domain[1] * 100;
  const span = Math.max(1, domMax - domMin);

  const svgWidth = Math.max(320, Math.round(containerWidth || 640));
  const compact = svgWidth < 460;
  const padLeft = compact ? 52 : 62;
  const padRight = 14;
  const padTop = 22;
  const padBottom = 30;
  const plotHeight = 168;
  const svgHeight = padTop + plotHeight + padBottom;
  const plotWidth = Math.max(180, svgWidth - padLeft - padRight);
  const slotW = plotWidth / steps.length;
  const barW = Math.min(48, Math.max(20, slotW * 0.52));

  const yOf = (minor: number) => padTop + ((domMax - minor) / span) * plotHeight;
  const zeroY = yOf(0);
  const touchedStep = isMobile && touchedIdx != null ? steps[touchedIdx] ?? null : null;
  const hoveredStep = !isMobile && hoveredIdx != null ? steps[hoveredIdx] ?? null : null;
  const hoveredCx = hoveredIdx != null ? padLeft + slotW * hoveredIdx + slotW / 2 : 0;
  const hoveredTopY = hoveredStep
    ? Math.min(yOf(hoveredStep.startMinor), yOf(hoveredStep.endMinor))
    : padTop;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      data-testid="net-worth-bridge-chart"
      className="flex flex-col gap-3 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="num text-muted-foreground">
          {bridge.start_date && bridge.end_date
            ? `${bridge.start_date} → ${bridge.end_date}`
            : "区间净值变动归因"}
        </span>
        <span
          className={cn(
            "num font-medium",
            bridge.delta_minor > 0
              ? "text-positive"
              : bridge.delta_minor < 0
                ? "text-negative"
                : "text-muted-foreground",
          )}
        >
          净值变化 {money(bridge.delta_minor, "CNY", { whole: true, sign: true })}
        </span>
      </div>

      <ChartUnitBar
        unit={unit}
        right={<span>{bridge.basis_note || "期初 + 储蓄 + 市值 − 折旧 − 负债增量 = 期末"}</span>}
      />

      {isMobile && (
        <MobileChartReadoutBar
          activeItem={
            touchedStep
              ? {
                  title: touchedStep.label,
                  value: money(touchedStep.impactMinor, "CNY", { whole: true, sign: !touchedStep.isTotal }),
                  subtitle: touchedStep.note,
                  icon: Scale,
                  color: STEP_FILL_VAR[touchedStep.tone],
                }
              : null
          }
          onInspect={() => touchedIdx != null && drill.triggerAt(touchedIdx)}
          onDismiss={() => setTouchedIdx(null)}
        />
      )}

      <figure data-slot="chart" className="relative m-0 w-full" aria-label="净值归因瀑布图">
        {hoveredStep && (
          <ChartFloatingTooltip
            x={hoveredCx}
            y={hoveredTopY}
            containerWidth={svgWidth}
            containerHeight={svgHeight}
            placement="top"
            estimatedWidth={224}
            estimatedHeight={112}
            data-testid="net-worth-bridge-floating-tooltip"
          >
            <ChartTooltipCard
              title={hoveredStep.label}
              value={money(hoveredStep.impactMinor, "CNY", { whole: true, sign: !hoveredStep.isTotal })}
              subtitle={hoveredStep.note}
              icon={Scale}
            >
              {!hoveredStep.isTotal && (
                <>
                  <ChartTooltipRow
                    label="变动前"
                    value={money(hoveredStep.startMinor, "CNY", { whole: true })}
                    color="var(--muted-foreground)"
                    swatch="dot"
                  />
                  <ChartTooltipRow
                    label="变动后"
                    value={money(hoveredStep.endMinor, "CNY", { whole: true })}
                    color={STEP_FILL_VAR[hoveredStep.tone]}
                    swatch="dot"
                  />
                </>
              )}
            </ChartTooltipCard>
          </ChartFloatingTooltip>
        )}
        <svg
          width="100%"
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="block overflow-visible"
          aria-hidden="true"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <defs>
            {(Object.keys(STEP_FILL_VAR) as Array<WealthBridgeStep["tone"]>).map((tone) => (
              <ChartBarGradientDef
                key={tone}
                id={`bridge-grad-${tone}`}
                color={STEP_FILL_VAR[tone]}
                topOpacity={0.95}
                bottomOpacity={0.68}
              />
            ))}
          </defs>
          {/* 水平网格线与 Y 轴刻度 */}
          {scale.ticks.map((tickYuan) => {
            const tickMinor = tickYuan * 100;
            const y = yOf(tickMinor);
            const isZero = tickYuan === 0;
            return (
              <g key={tickYuan}>
                <line
                  x1={padLeft}
                  x2={svgWidth - padRight}
                  y1={y}
                  y2={y}
                  stroke={isZero ? "var(--foreground)" : "var(--border)"}
                  strokeOpacity={isZero ? 0.35 : 0.7}
                  strokeDasharray={isZero ? undefined : "3 3"}
                  strokeWidth={isZero ? 1.25 : 1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="var(--muted-foreground)"
                  fontSize={11}
                  className="num"
                >
                  {formatChartMoneyAxis(tickMinor)}
                </text>
              </g>
            );
          })}

          {/* 瀑布连接虚线与柱条 */}
          {steps.map((step, idx) => {
            const cx = padLeft + slotW * idx + slotW / 2;
            const x = cx - barW / 2;
            const yStart = yOf(step.startMinor);
            const yEnd = yOf(step.endMinor);
            const topY = Math.min(yStart, yEnd);
            const barH = Math.max(3, Math.abs(yStart - yEnd));
            const nextStep = steps[idx + 1];
            const nextCx = nextStep ? padLeft + slotW * (idx + 1) + slotW / 2 : null;
            const isActive = idx === drill.activeIndex || idx === hoveredIdx;
            const valLabel = formatChartMoneyAxis(step.impactMinor);
            const labelText = !step.isTotal && step.impactMinor > 0 ? `+${valLabel}` : valLabel;
            const labelAbove = step.endMinor >= step.startMinor;
            const labelY = labelAbove ? topY - 6 : topY + barH + 13;

            return (
              <g
                key={step.key}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredIdx(idx)}
                onClick={() => {
                  if (isMobile) {
                    if (touchedIdx === idx) drill.triggerAt(idx);
                    else setTouchedIdx(idx);
                  } else {
                    drill.triggerAt(idx);
                  }
                }}
              >
                <rect
                  x={padLeft + slotW * idx}
                  y={padTop}
                  width={slotW}
                  height={plotHeight}
                  fill={idx === hoveredIdx ? "var(--muted)" : "transparent"}
                  fillOpacity={idx === hoveredIdx ? 0.35 : 0}
                />
                {nextStep && nextCx != null && !nextStep.isTotal && (
                  <line
                    x1={cx + barW / 2}
                    x2={nextCx - barW / 2}
                    y1={yEnd}
                    y2={yEnd}
                    stroke="var(--muted-foreground)"
                    strokeOpacity={0.45}
                    strokeDasharray="2 2"
                  />
                )}
                {nextStep && nextStep.isTotal && (
                  <line
                    x1={cx + barW / 2}
                    x2={nextCx! - barW / 2}
                    y1={yEnd}
                    y2={yEnd}
                    stroke="var(--muted-foreground)"
                    strokeOpacity={0.45}
                    strokeDasharray="2 2"
                  />
                )}
                <rect
                  x={x}
                  y={topY}
                  width={barW}
                  height={barH}
                  rx={5}
                  fill={`url(#bridge-grad-${step.tone})`}
                  fillOpacity={step.isTotal ? 0.96 : 0.9}
                  stroke={isActive ? "var(--foreground)" : "none"}
                  strokeWidth={isActive ? 1.5 : 0}
                />
                <text
                  x={cx}
                  y={Math.max(11, Math.min(svgHeight - 18, labelY))}
                  textAnchor="middle"
                  fill="var(--foreground)"
                  fontSize={11}
                  fontWeight={step.isTotal ? 600 : 500}
                  className="num"
                >
                  {labelText}
                </text>
                <text
                  x={cx}
                  y={zeroY > svgHeight - 24 ? svgHeight - 6 : svgHeight - 8}
                  textAnchor="middle"
                  fill="var(--muted-foreground)"
                  fontSize={11}
                >
                  {compact ? step.shortLabel : step.label}
                </text>
              </g>
            );
          })}
        </svg>
      </figure>

      {/* 无障碍可点击明细条：移动端与键盘用户可直接查看每一项精确数值与解释 */}
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
        {steps.map((step, idx) => (
          <button
            key={step.key}
            type="button"
            onClick={() => drill.triggerAt(idx, buildPayload(step))}
            data-testid={`bridge-step-${step.key}`}
            className={cn(
              "flex min-h-11 flex-col justify-center gap-0.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              idx === drill.activeIndex ? "border-primary/50 bg-muted/40" : "border-border/80 bg-card",
            )}
          >
            <span className="text-[11px] text-muted-foreground">{step.label}</span>
            <span className={cn("num inline-flex w-fit rounded px-1 py-0.5 text-xs font-semibold", STEP_BADGE_CLS[step.tone])}>
              {money(step.impactMinor, "CNY", { whole: true, sign: !step.isTotal })}
            </span>
          </button>
        ))}
      </div>

      {drill.sheetElement}
    </div>
  );
}
