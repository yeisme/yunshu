import { Line, LineChart } from "recharts";

/** KPI 卡里的迷你走势（refs/05 C6）：无轴、单色、末点实心；null 断开不连。 */
export function Sparkline({ values, width = 112, height = 36, color = "var(--series-accent)" }: { values: (number | null)[]; width?: number; height?: number; color?: string }) {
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
              p.index === last && p.cx != null && p.cy != null ? <circle key="last" cx={p.cx} cy={p.cy} r={2.5} fill={color} /> : <g key={p.index} />
            }
          />
      </LineChart>
    </div>
  );
}
