import { Bar, CartesianGrid, ComposedChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { EmptyState } from "@/components/yunshu/EmptyState";
import type { ForecastDay } from "@/lib/derive/subscriptions";
import { money, moneyAxis, mmdd } from "@/lib/format";
import { useChartTheme } from "@/lib/chart-theme";

const config = {
  renewal: { label: "预计扣费", color: "var(--series-accent)" },
  trial: { label: "试用转正", color: "var(--state-info)" },
  cancel: { label: "若不处理还会扣", color: "var(--state-negative)" },
  manual: { label: "需手动续", color: "var(--state-warning)" },
  prev: { label: "往前 30 天同位置实际", color: "var(--muted-foreground)" },
} satisfies ChartConfig;

const KIND_TEXT: Record<string, string> = { renewal: "预计", trial_convert: "试用转正", after_cancel: "若不处理还会扣", manual: "需手动续", variable: "金额不定" };

/**
 * 未来 30 天预计扣费（柱高 = 预计金额，每一根都不进合计），背后虚框是往前 30 天同一位置的实际扣费，做真对照。
 * 只接收按天聚合好的序列（lib/derive/subscriptions.forecastSummary）。
 */
export function ForecastBars({ days, height = 232 }: { days: ForecastDay[]; height?: number }) {
  const t = useChartTheme();
  const populatedDays = days.filter((d) => d.items.length);
  if (!days.some((d) => d.items.length || d.prev_items.length)) {
    return <EmptyState variant="zero" layout="compact" title="未来 30 天没有可预计的扣费" description="周期未知的订阅不预计：至少要两期相邻扣费才能给出周期（aggregation §11）。" />;
  }
  if (populatedDays.length < 3) {
    return <div className="grid gap-2 border border-dashed border-border p-3" data-sparse-tier="too_sparse" role="status"><p className="text-sm font-medium">未来扣费数据不足，暂不画 30 天图</p><p className="text-xs text-muted-foreground">只有 {populatedDays.length} 天有预计扣费，其余日期没有足够数据形成趋势。</p></div>;
  }
  const data = days.map((d) => ({
    ...d,
    label: mmdd(d.date),
    renewal: d.renewal / 100,
    trial: d.trial_convert / 100,
    cancel: d.after_cancel / 100,
    manual: d.manual / 100,
    prev: d.prev_actual / 100,
  }));
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
      <ComposedChart data={data} margin={{ top: 12, right: 8, left: 4, bottom: 0 }} barCategoryGap="20%">
        <CartesianGrid vertical={false} />
        <XAxis xAxisId="now" dataKey="label" tickLine={false} axisLine={false} interval={4} tickMargin={8} />
        <XAxis xAxisId="prev" dataKey="label" hide />
        <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={(v: number) => moneyAxis(v * 100)} />
        <ChartTooltip
          cursor={{ fill: "var(--muted)", opacity: 0.6 }}
          content={({ active, payload }) => {
            const d = active && payload?.[0] ? (payload[0].payload as ForecastDay) : null;
            if (!d) return null;
            return (
              <div className="min-w-48 rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                <div className="mb-1 font-medium">{mmdd(d.date)} · 预计（不计入合计）</div>
                {d.items.length === 0 && <div className="text-muted-foreground">没有预计扣费</div>}
                {d.items.map((it) => (
                  <div key={it.name} className="num flex justify-between gap-4">
                    <span>{it.name}{it.price_up ? " · 涨价" : ""}</span>
                    <span>{it.amount_minor == null ? KIND_TEXT.variable : `${KIND_TEXT[it.kind]} ${money(it.amount_minor)}`}</span>
                  </div>
                ))}
                <div className="mt-1.5 border-t pt-1.5 text-muted-foreground">对照 {mmdd(d.prev_date)} 实际</div>
                {d.prev_items.length === 0 && <div className="text-muted-foreground">没有扣费</div>}
                {d.prev_items.map((it) => (
                  <div key={it.name} className="num flex justify-between gap-4 text-muted-foreground">
                    <span>{it.name}</span>
                    <span>{money(it.amount_minor)}</span>
                  </div>
                ))}
              </div>
            );
          }}
        />
        <Bar xAxisId="prev" dataKey="prev" fill="transparent" stroke={t.muted} strokeOpacity={0.8} strokeDasharray="3 2" radius={[3, 3, 0, 0]} maxBarSize={20} isAnimationActive={false} />
        <Bar xAxisId="now" dataKey="renewal" stackId="f" fill="var(--color-renewal)" maxBarSize={20} isAnimationActive={false} />
        <Bar xAxisId="now" dataKey="trial" stackId="f" fill="var(--color-trial)" maxBarSize={20} isAnimationActive={false} />
        <Bar xAxisId="now" dataKey="cancel" stackId="f" fill="var(--color-cancel)" maxBarSize={20} isAnimationActive={false} />
        <Bar xAxisId="now" dataKey="manual" stackId="f" fill="var(--color-manual)" radius={[3, 3, 0, 0]} maxBarSize={20} isAnimationActive={false} />
      </ComposedChart>
    </ChartContainer>
  );
}

export function ForecastLegend() {
  const item = (cls: string, text: string) => (
    <span className="inline-flex items-center gap-1.5">
      <i className={`inline-block h-2.5 w-3 rounded-[2px] ${cls}`} aria-hidden />
      {text}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {item("bg-[var(--series-accent)]", "预计扣费")}
      {item("bg-info", "试用转正")}
      {item("bg-negative", "若不处理还会扣")}
      {item("bg-warning", "需手动续")}
      {item("border border-dashed border-muted-foreground", "往前 30 天同位置实际（对照）")}
    </div>
  );
}
