import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { NetWorthPoint } from "@/mygo";
import { money, moneyAxis } from "@/lib/format";
import { sparseTier } from "@/components/yunshu/SparseChart";

const config = {
  cash: { label: "现金类", color: "var(--series-accent)" },
  fixed: { label: "固收", color: "var(--series-2)" },
  equity: { label: "权益", color: "var(--series-1)" },
  locked: { label: "公积金（锁定）", color: "var(--series-3)" },
  use: { label: "自用资产", color: "var(--state-neutral)" },
  liab: { label: "负债", color: "var(--state-negative)" },
  nw: { label: "净值", color: "var(--foreground)" },
} satisfies ChartConfig;

/** 净值曲线：资产按类别堆叠在 0 上方、负债画在 0 下方、净值一条线；有缺项的月末快照画空心点并在悬停里写明（plan-v10 §6.1）。 */
export function NetWorthChart({ points, height = 300 }: { points: NetWorthPoint[]; height?: number }) {
  const tier = sparseTier(points.length);
  if (tier === "too_sparse") {
    return <div className="grid gap-2 border border-dashed border-border p-3" data-sparse-tier={tier} role="status"><p className="text-sm font-medium">净值曲线数据不足</p><p className="text-xs text-muted-foreground">只有 {points.length} 个估值点，暂不拉伸为空图。补充更多月末估值后再显示曲线。</p></div>;
  }
  const rows = points.map((p) => ({
    d: p.d.slice(2, 7).replace("-", "/"),
    date: p.d,
    cash: p.cash_minor / 100,
    fixed: p.fixed_minor / 100,
    equity: p.equity_minor / 100,
    locked: p.locked_minor / 100,
    use: p.self_use_minor / 100,
    liab: -p.liabilities_minor / 100,
    nw: p.nw_minor / 100,
    flags: p.flags,
  }));
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
      <ComposedChart data={rows} margin={{ top: 12, right: 8, left: 4, bottom: 0 }} stackOffset="sign">
        <CartesianGrid vertical={false} />
        <XAxis dataKey="d" tickLine={false} axisLine={false} tickMargin={8} />
        <YAxis tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => moneyAxis(v * 100)} />
        <ReferenceLine y={0} stroke="var(--border)" />
        <ChartTooltip
          content={({ active, payload }) => {
            const r = active && payload?.[0] ? (payload[0].payload as (typeof rows)[number]) : null;
            if (!r) return null;
            return (
              <div className="min-w-48 rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                <div className="mb-1 flex justify-between font-medium">
                  <span>{r.date}</span>
                  <span className="num">净值 {money(Math.round(r.nw * 100))}</span>
                </div>
                {(["cash", "fixed", "equity", "locked", "use"] as const).map((k) => (
                  <div key={k} className="num flex justify-between gap-4 text-muted-foreground">
                    <span>{config[k].label}</span>
                    <span>{money(Math.round(r[k] * 100))}</span>
                  </div>
                ))}
                <div className="num flex justify-between gap-4 text-negative">
                  <span>负债</span>
                  <span>{money(Math.round(r.liab * 100))}</span>
                </div>
                {r.flags.map((f) => (
                  <div key={f} className="mt-1 text-warning">◌ {f}</div>
                ))}
              </div>
            );
          }}
        />
        {(["use", "locked", "equity", "fixed", "cash"] as const).map((k) => (
          <Area key={k} dataKey={k} stackId="assets" type="monotone" stroke="none" fill={`var(--color-${k})`} fillOpacity={0.22} isAnimationActive={false} />
        ))}
        <Area dataKey="liab" stackId="liab" type="monotone" stroke="var(--color-liab)" strokeWidth={1} fill="var(--color-liab)" fillOpacity={0.18} isAnimationActive={false} />
        <Line
          dataKey="nw"
          type="monotone"
          stroke="var(--color-nw)"
          strokeWidth={2}
          isAnimationActive={false}
          dot={(p: { cx?: number; cy?: number; index?: number; payload?: { flags: string[] } }) =>
            p.cx == null || p.cy == null ? (
              <g key={p.index} />
            ) : (
              <circle key={p.index} cx={p.cx} cy={p.cy} r={p.payload?.flags.length ? 4 : 2.5} fill={p.payload?.flags.length ? "var(--card)" : "var(--foreground)"} stroke="var(--foreground)" strokeWidth={1.5} />
            )
          }
        />
      </ComposedChart>
    </ChartContainer>
  );
}
