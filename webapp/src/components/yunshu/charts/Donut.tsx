import { Cell, Pie, PieChart } from "recharts";

/** KPI 卡里的环形进度（refs/05 C7）：直径 56、环宽 8，中心写百分比；value=null 画虚线空环（未知 ≠ 0）。 */
export function Donut({ value, size = 56, color = "var(--series-accent)", label }: { value: number | null; size?: number; color?: string; label?: string }) {
  const v = value == null ? 0 : Math.min(1, Math.max(0, value));
  return (
    <div className="relative" style={{ width: size, height: size }} role="img" aria-label={label ?? (value == null ? "未知" : `${Math.round(v * 100)}%`)}>
      {value == null ? (
        <svg width={size} height={size}>
          <circle cx={size / 2} cy={size / 2} r={size / 2 - 5} fill="none" stroke="var(--muted-foreground)" strokeOpacity={0.5} strokeDasharray="3 3" strokeWidth={1.5} />
        </svg>
      ) : (
        <PieChart width={size} height={size}>
          <Pie data={[{ v }, { v: 1 - v }]} dataKey="v" innerRadius={size / 2 - 8} outerRadius={size / 2} startAngle={90} endAngle={-270} stroke="none" isAnimationActive={false}>
            <Cell fill={color} />
            <Cell fill="var(--muted)" />
          </Pie>
        </PieChart>
      )}
      <span className="num absolute inset-0 grid place-items-center text-[13px] font-semibold">{label ?? (value == null ? "—" : `${Math.round(v * 100)}%`)}</span>
    </div>
  );
}
