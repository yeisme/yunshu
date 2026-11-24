import { Area, CartesianGrid, ComposedChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { ShockResult } from "@/mygo";
import { useChartTheme } from "@/lib/chart-theme";
import { money, moneyAxis } from "@/lib/format";

const config = {
  liquid: { label: "预计剩余可动用资产", color: "var(--series-accent)" },
} satisfies ChartConfig;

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
  height = 230,
  onSelectPoint,
}: {
  result: ShockResult;
  incomeStopMonths: number;
  height?: number;
  onSelectPoint?: (point: TrajectoryPoint) => void;
}) {
  const theme = useChartTheme();
  const points = buildShockTrajectory(result, incomeStopMonths);
  const data = points.map((p) => ({ ...p, liquid: p.liquid_minor / 100 }));
  const depletedMonth =
    result.runway_months != null && result.runway_months <= 24 ? Math.ceil(result.runway_months) : null;
  const strokeColor =
    result.runway_months != null && result.runway_months < 6 ? theme.negative : theme.accent;
  const labelsClose = depletedMonth != null && incomeStopMonths > 0 && Math.abs(depletedMonth - incomeStopMonths) <= 6;

  return (
    <div className="flex flex-col gap-2">
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart
          data={data}
          margin={{ top: 20, right: 16, left: 4, bottom: 0 }}
          onClick={(state) => {
            const pt = (state as { activePayload?: Array<{ payload?: TrajectoryPoint }> } | null)?.activePayload?.[0]?.payload;
            if (pt) onSelectPoint?.(pt);
          }}
        >
          <CartesianGrid vertical={false} stroke={theme.grid} strokeDasharray="3 3" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} interval={2} tickMargin={8} />
          <YAxis tickLine={false} axisLine={false} width={58} tickFormatter={(v: number) => moneyAxis(v * 100)} />
          <ChartTooltip
            cursor={{ stroke: theme.muted, strokeDasharray: "3 3" }}
            content={({ active, payload }) => {
              const pt = active && payload?.[0] ? (payload[0].payload as TrajectoryPoint) : null;
              if (!pt) return null;
              return (
                <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="mb-1 font-medium">{pt.month === 0 ? "冲击起始点" : `第 ${pt.month} 个月末`}</div>
                  <div className="num flex items-center justify-between gap-4">
                    <span className="text-muted-foreground">预计可动用资产</span>
                    <span className="font-semibold">{money(pt.liquid_minor, "CNY", { whole: true })}</span>
                  </div>
                  <p className="mt-1 max-w-56 text-[11px] text-muted-foreground">{PHASE_TEXT[pt.phase]}</p>
                </div>
              );
            }}
          />
          {incomeStopMonths > 0 && (
            <ReferenceLine
              x={`${incomeStopMonths}月`}
              stroke={theme.warning}
              strokeDasharray="4 4"
              label={{
                value: `中断结束 (${incomeStopMonths}月)`,
                position: labelsClose
                  ? (incomeStopMonths >= 18 ? "insideBottomRight" : "insideBottomLeft")
                  : (incomeStopMonths >= 18 ? "insideTopRight" : "insideTopLeft"),
                dy: labelsClose ? -8 : 2,
                fill: theme.warning,
                fontSize: 11,
              }}
            />
          )}
          {depletedMonth != null && depletedMonth <= 24 && (
            <ReferenceLine
              x={depletedMonth === 0 ? "现在" : `${depletedMonth}月`}
              stroke={theme.negative}
              strokeDasharray="3 3"
              label={{
                value: `见底 ${result.depletion_date ?? ""}`,
                position: depletedMonth >= 18 ? "insideTopRight" : "insideTopLeft",
                dy: 2,
                fill: theme.negative,
                fontSize: 11,
              }}
            />
          )}
          <Area
            type="linear"
            dataKey="liquid"
            stroke={strokeColor}
            strokeWidth={2}
            fill={strokeColor}
            fillOpacity={0.12}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ChartContainer>
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span>横轴：未来 24 个月</span>
        <span>纵轴：可动用流动资产余额</span>
        <span className="ml-auto">点击曲线任意点查看逐月现金流明细与公式证据</span>
      </div>
    </div>
  );
}
