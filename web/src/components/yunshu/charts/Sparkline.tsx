import { Line, LineChart } from "recharts";

/** KPI 卡里的迷你走势（refs/05 C6）：无轴、单色、末点实心；null 断开不连。 */
export function Sparkline({ values, width = 112, height = 36, color = "var(--series-accent)", highlightIndex }: { values: (number | null)[]; width?: number; height?: number; color?: string; highlightIndex?: number }) {
  const data = values.map((v, i) => ({ i, v }));
  const last = data.reduce((k, p) => (p.v != null ? p.i : k), -1);
  return (
    <div style={{ width, height }} aria-hidden>
      <LineChart width={width} height={height} data={data} margin={{ top: 4, right: 4, left: 4, bottom: 4 }}>
          <Line
            dataKey="v"
            type="linear"
            stroke={color}
            strokeWidth={1.75}
            connectNulls={false}
            isAnimationActive={false}
            dot={(p: { cx?: number; cy?: number; index?: number }) =>
              p.cx != null && p.cy != null && (p.index === last || p.index === highlightIndex) ? <circle key={p.index} cx={p.cx} cy={p.cy} r={p.index === highlightIndex ? 3 : 2.5} fill={p.index === highlightIndex ? "var(--state-info)" : color} /> : <g key={p.index} />
            }
          />
      </LineChart>
    </div>
  );
}
