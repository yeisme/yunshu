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

/** KPI 卡里的迷你走势：无轴、单色、末点实心；null 断开不连。独立大图或传入回调时支持坐标轴与下钻。 */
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
  const stroke =
    color === "var(--series-accent)" ? t.accentSafe : color === "var(--series-2)" ? t.series2Safe : color;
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

  const observedVals = values.filter((v): v is number => v != null && Number.isFinite(v));
  const minVal = observedVals.length ? Math.min(...observedVals) : 0;
  const maxVal = observedVals.length ? Math.max(...observedVals) : 1;
  const scale = computeNiceScale(minVal, maxVal, { tickCount: 3, includeZero: minVal < 0 });
  const [domMin, domMax] = scale.domain;
  const span = domMax - domMin || 1;

  const axisW = showAxis ? 46 : 0;
  const totalW = width + axisW;
  const padL = axisW + 4;
  const padR = 4;
  const padT = 4;
  const padB = 4;
  const plotW = Math.max(4, totalW - padL - padR);
  const plotH = Math.max(4, height - padT - padB);

  const xAt = (idx: number) =>
    data.length <= 1 ? padL + plotW / 2 : padL + (idx / (data.length - 1)) * plotW;
  const yAt = (val: number) => padT + plotH - ((val - domMin) / span) * plotH;

  // 按 null 切分为多段折线（不跨缺口连线）
  const segments: string[] = [];
  let segParts: string[] = [];
  data.forEach((d, idx) => {
    if (d.value != null && Number.isFinite(d.value)) {
      const x = Number(xAt(idx).toFixed(2));
      const y = Number(yAt(d.value).toFixed(2));
      segParts.push(`${segParts.length === 0 ? "M" : "L"} ${x} ${y}`);
    } else if (segParts.length > 0) {
      segments.push(segParts.join(" "));
      segParts = [];
    }
  });
  if (segParts.length > 0) segments.push(segParts.join(" "));

  const zeroY = minVal < 0 && domMin <= 0 && domMax >= 0 ? yAt(0) : null;

  return (
    <div
      ref={wrapRef}
      style={{ width: totalW, height }}
      className={
        interactive
          ? "inline-flex items-center rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          : undefined
      }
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
      <svg
        width={totalW}
        height={height}
        viewBox={`0 0 ${totalW} ${height}`}
        className="block overflow-visible"
        aria-hidden="true"
      >
        {showAxis &&
          scale.ticks.map((tickVal, idx) => (
            <text
              key={idx}
              x={axisW - 4}
              y={Number((yAt(tickVal) + 3.5).toFixed(2))}
              textAnchor="end"
              fill={t.muted}
              fontSize={11}
              className="num"
            >
              {unit === "元" ? formatChartMoneyAxis(tickVal) : String(tickVal)}
            </text>
          ))}

        {zeroY != null && (
          <line
            x1={padL}
            x2={totalW - padR}
            y1={Number(zeroY.toFixed(2))}
            y2={Number(zeroY.toFixed(2))}
            stroke={t.grid}
          />
        )}

        {segments.map((d, idx) => (
          <path
            key={idx}
            d={d}
            fill="none"
            stroke={stroke}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}

        {data.map((d, idx) => {
          if (d.value == null || !Number.isFinite(d.value)) return null;
          if (idx !== last && idx !== highlightIndex) return null;
          return (
            <circle
              key={idx}
              cx={Number(xAt(idx).toFixed(2))}
              cy={Number(yAt(d.value).toFixed(2))}
              r={idx === highlightIndex ? 3 : 2.5}
              fill={idx === highlightIndex ? t.info : stroke}
            />
          );
        })}
      </svg>
      {interactive ? drill.sheetElement : null}
    </div>
  );
}
