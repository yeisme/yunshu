import { Bar, CartesianGrid, ComposedChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { useChartTheme } from "@/lib/chart-theme";
import { money, moneyAxis, monthLabel } from "@/lib/format";
import type { MonthlyPnlPoint } from "@/lib/ventures";

const config = {
  revenue: { label: "收入（按比例计入）", color: "var(--state-positive)" },
  cost: { label: "成本（按比例计入）", color: "var(--state-negative)" },
} satisfies ChartConfig;

export interface VenturePnlChartProps {
  points: MonthlyPnlPoint[];
  outputUnit?: string | null;
  height?: number;
}

/**
 * 月度损益柱状图（spec/venture-pnl.md §4.1）：
 * 收入为正（绿，向上），成本为负（红，向下），对称 Y 轴使零轴严格居中。
 */
export function VenturePnlChart({ points, outputUnit, height = 220 }: VenturePnlChartProps) {
  const theme = useChartTheme();
  const hasAny = points.some((p) => p.revenue_minor > 0 || p.cost_minor > 0);
  if (!hasAny) {
    return (
      <EmptyState
        variant="zero"
        layout="compact"
        title="暂无月度收支"
        description="挂入至少一笔成本或收入后，这里会按月展示收入与成本对照。"
      />
    );
  }

  const data = points.map((p) => ({
    ...p,
    label: monthLabel(p.month),
    revenue: p.revenue_minor / 100,
    cost: -p.cost_minor / 100,
  }));

  const maxYuan = Math.max(
    ...data.map((d) => Math.max(Math.abs(d.revenue), Math.abs(d.cost))),
    100,
  );
  // 留出 15% 呼吸空间并取 100 的偶数倍，保证对称 5 档刻度必含 ¥0 且零轴严格居中
  const bound = Math.ceil((maxYuan * 1.15) / 200) * 200;
  const ticks = [-bound, -bound / 2, 0, bound / 2, bound];

  return (
    <div className="flex flex-col gap-2">
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart data={data} stackOffset="sign" margin={{ top: 10, right: 8, left: 4, bottom: 0 }} barCategoryGap="28%">
          <CartesianGrid vertical={false} stroke={theme.grid} strokeDasharray="3 3" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
          <YAxis
            domain={[-bound, bound]}
            ticks={ticks}
            tickLine={false}
            axisLine={false}
            width={56}
            tickFormatter={(v: number) => (v === 0 ? "¥0" : moneyAxis(v * 100))}
          />
          <ReferenceLine y={0} stroke={theme.fg} strokeOpacity={0.35} strokeWidth={1.25} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.55 }}
            content={({ active, payload }) => {
              const p = active && payload?.[0] ? (payload[0].payload as MonthlyPnlPoint) : null;
              if (!p) return null;
              return (
                <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="mb-1 font-medium">{p.month}</div>
                  <div className="num flex items-center justify-between gap-4 text-positive">
                    <span>收入</span>
                    <span>+{money(p.revenue_minor)}</span>
                  </div>
                  <div className="num flex items-center justify-between gap-4 text-negative">
                    <span>成本</span>
                    <span>−{money(p.cost_minor)}</span>
                  </div>
                  <div className="num mt-1 flex items-center justify-between gap-4 border-t pt-1 font-medium">
                    <span>当月净收益</span>
                    <span className={p.net_minor >= 0 ? "text-positive" : "text-negative"}>
                      {money(p.net_minor, "CNY", { sign: true })}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {p.output_count != null && p.output_count > 0
                      ? `产出 ${p.output_count} ${outputUnit ?? "期"} · 单期成本 ${money(Math.round(p.cost_minor / p.output_count))}`
                      : "未记录产出数，无法计算单期成本"}
                  </div>
                </div>
              );
            }}
          />
          <Bar dataKey="revenue" stackId="pnl" fill="var(--color-revenue)" radius={[3, 3, 0, 0]} maxBarSize={26} isAnimationActive={false} />
          <Bar dataKey="cost" stackId="pnl" fill="var(--color-cost)" radius={[3, 3, 0, 0]} maxBarSize={26} isAnimationActive={false} />
        </ComposedChart>
      </ChartContainer>
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-[var(--state-positive)]" aria-hidden />
          收入（正轴向上）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2.5 rounded-xs bg-[var(--state-negative)]" aria-hidden />
          成本（负轴向下，已按 share_bp 折算）
        </span>
        <span className="ml-auto">零轴居中 · 单位：元</span>
      </div>
    </div>
  );
}
