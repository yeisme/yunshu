import { Line, LineChart, ReferenceLine, YAxis } from "recharts";
import {
  computeNiceScale,
  formatChartMoneyAxis,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

export interface SparklinePointDatum {
  index: number;
  value: number | null;
}

/** KPI 卡里的迷你走势（refs/05 C6）：无轴、单色、末点实心；null 断开不连。独立大图或传入回调时支持坐标轴与下钻。 */
export function Sparkline({
  values,
  width = 112,
  height = 36,
  color = "var(--series-accent)",
  highlightIndex,
  unit = "元",
  showAxis = false,
  ariaLabel = "走势迷你图",
  onPointSelect,
}: {
  values: (number | null)[];
  width?: number;
  height?: number;
  color?: string;
  highlightIndex?: number;
  unit?: string;
  showAxis?: boolean;
  ariaLabel?: string;
  onPointSelect?: ChartPointSelectHandler<SparklinePointDatum>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);

  const data: SparklinePointDatum[] = values.map((v, i) => ({ index: i, value: v }));
  const last = data.reduce((k, p) => (p.value != null ? p.index : k), -1);
  const stroke = color === "var(--series-accent)" ? t.accentSafe : color === "var(--series-2)" ? t.series2Safe : color;
  const interactive = Boolean(onPointSelect) || showAxis;

  const buildPayload = (d: SparklinePointDatum): ChartDrilldownPayload<SparklinePointDatum> => ({
    chartId: "sparkline",
    title: `序列表现 · 第 ${d.index + 1} 期`,
    time: `第 ${d.index + 1} 期`,
    value: d.value == null ? "—" : unit === "元" ? formatChartMoneyAxis(d.value) : `${d.value} ${unit}`,
    rawValue: d.value,
    unit,
    source: "趋势序列",
    status: d.value == null ? "gap" : "observed",
    statusLabel: d.value == null ? "无数据（不补 0）" : "已观测",
    raw: d,
  });

  const drill = useChartDrilldown<SparklinePointDatum>(data.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const d = data[idx];
      return d ? buildPayload(d) : null;
    },
    insideButton,
  });

  const observedVals = values.filter((v): v is number => v != null);
  const minVal = observedVals.length ? Math.min(...observedVals) : 0;
  const maxVal = observedVals.length ? Math.max(...observedVals) : 1;
  const scale = computeNiceScale(minVal, maxVal, { tickCount: 3, includeZero: minVal < 0 });

  return (
    <div
      ref={wrapRef}
      style={{ width: showAxis ? width + 44 : width, height }}
      className={interactive ? "inline-flex items-center rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" : undefined}
      aria-hidden={!interactive || undefined}
      role={interactive && !insideButton ? "button" : undefined}
      tabIndex={interactive && !insideButton ? 0 : undefined}
      aria-label={interactive ? ariaLabel : undefined}
      onKeyDown={interactive ? drill.handleKeyDown : undefined}
      onClick={
        interactive
          ? (e) => {
              if (insideButton) e.stopPropagation();
              drill.triggerAt(last >= 0 ? last : 0);
            }
          : undefined
      }
    >
      <LineChart width={showAxis ? width + 44 : width} height={height} data={data} margin={{ top: 4, right: 4, left: showAxis ? 0 : 4, bottom: 4 }}>
        {showAxis && (
          <YAxis
            width={44}
            tickLine={false}
            axisLine={false}
            domain={scale.domain}
            ticks={scale.ticks}
            tick={{ fontSize: 10, fill: t.muted }}
            tickFormatter={(v: number) => (unit === "元" ? formatChartMoneyAxis(v) : String(v))}
          />
        )}
        {minVal < 0 && <ReferenceLine y={0} stroke={t.grid} />}
        <Line
          dataKey="value"
          type="linear"
          stroke={stroke}
          strokeWidth={1.75}
          connectNulls={false}
          isAnimationActive={false}
          dot={(p: { cx?: number; cy?: number; index?: number }) =>
            p.cx != null && p.cy != null && (p.index === last || p.index === highlightIndex) ? (
              <circle
                key={p.index}
                cx={p.cx}
                cy={p.cy}
                r={p.index === highlightIndex ? 3 : 2.5}
                fill={p.index === highlightIndex ? t.info : stroke}
              />
            ) : (
              <g key={p.index} />
            )
          }
        />
      </LineChart>
      {interactive ? drill.sheetElement : null}
    </div>
  );
}
