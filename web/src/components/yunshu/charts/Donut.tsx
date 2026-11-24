import { Cell, Pie, PieChart } from "recharts";
import {
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

export interface DonutDatum {
  value: number | null;
  label: string;
}

/** KPI 卡里的环形进度（refs/05 C7）：直径 56、环宽 8，中心写百分比；value=null 画虚线空环（未知 ≠ 0）。 */
export function Donut({
  value,
  size = 56,
  color = "var(--series-accent)",
  label,
  unit = "%",
  onPointSelect,
}: {
  value: number | null;
  size?: number;
  color?: string;
  label?: string;
  unit?: string;
  onPointSelect?: ChartPointSelectHandler<DonutDatum>;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);

  const v = value == null ? 0 : Math.min(1, Math.max(0, value));
  const resolvedLabel = label ?? (value == null ? "—" : `${Math.round(v * 100)}%`);
  const activeFill = color === "var(--series-accent)" ? t.accentSafe : color;
  const interactive = Boolean(onPointSelect);

  const payload: ChartDrilldownPayload<DonutDatum> = {
    chartId: "donut",
    title: "覆盖与进度比例",
    time: "当前口径",
    value: value == null ? "—" : `${Math.round(v * 100)}%`,
    rawValue: value,
    unit,
    source: "Workspace Coverage",
    status: value == null ? "gap" : "observed",
    statusLabel: value == null ? "未知（不补 0）" : "已覆盖比例",
    raw: { value, label: resolvedLabel },
  };

  const drill = useChartDrilldown<DonutDatum>(1, {
    onPointSelect,
    buildPayload: () => payload,
    insideButton,
  });

  return (
    <div
      ref={wrapRef}
      className={
        interactive
          ? "relative cursor-pointer rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          : "relative"
      }
      style={{ width: size, height: size }}
      role={interactive && !insideButton ? "button" : "img"}
      tabIndex={interactive && !insideButton ? 0 : undefined}
      aria-label={label ?? (value == null ? "未知" : `${Math.round(v * 100)}%`)}
      onKeyDown={interactive ? drill.handleKeyDown : undefined}
      onClick={
        interactive
          ? (e) => {
              if (insideButton) e.stopPropagation();
              drill.triggerAt(0, payload);
            }
          : undefined
      }
    >
      {value == null ? (
        <svg width={size} height={size}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={size / 2 - 5}
            fill="none"
            stroke={t.warningSafe}
            strokeOpacity={0.65}
            strokeDasharray="3 3"
            strokeWidth={1.5}
          />
        </svg>
      ) : (
        <PieChart width={size} height={size}>
          <Pie
            data={[{ v }, { v: 1 - v }]}
            dataKey="v"
            innerRadius={size / 2 - 8}
            outerRadius={size / 2}
            startAngle={90}
            endAngle={-270}
            stroke="none"
            isAnimationActive={false}
          >
            <Cell fill={activeFill} />
            <Cell fill="var(--muted)" />
          </Pie>
        </PieChart>
      )}
      <span className="num absolute inset-0 grid place-items-center text-[13px] font-semibold">{resolvedLabel}</span>
      {interactive ? drill.sheetElement : null}
    </div>
  );
}
