import { Area, Bar, CartesianGrid, ComposedChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { sparseBarShape, type SparseState } from "@/components/yunshu/SparseChart";
import { EmptyState } from "@/components/yunshu/EmptyState";
import type { DailyPoint } from "@/mygo";
import { money, moneyAxis, moneyLabel, mmdd } from "@/lib/format";
import { useChartTheme } from "@/lib/chart-theme";

const config = {
  amount: { label: "日支出", color: "var(--series-1)" },
  cum: { label: "本月累计", color: "var(--series-accent)" },
} satisfies ChartConfig;

const STATE: Record<string, SparseState> = { observed: "observed", no_record: "no_record", future: "future", unavailable: "gap" };
const STATE_TEXT: Record<SparseState, string> = { observed: "有记录", open: "进行中", no_record: "无记录（来源已覆盖）", future: "未到", gap: "无数据（来源未覆盖）" };

interface Row {
  d: string;
  date: string;
  state: SparseState;
  amount: number;
  cum: number | null;
  count: number;
  highlight: boolean;
}

/** 日支出柱 + 本月累计面积（双轴）。柱用 SparseChart 的同一套稀疏语法；超大单日画断口并标实际金额（refs/02 §1）。 */
export function DailySpendChart({ points, today, previous, height = 260 }: {
  points: DailyPoint[];
  today: string;
  /** 上月同期累计（已确认）：画成右轴上的对照虚线；上月不可比时不画 */
  previous?: { minor: number; label: string } | null;
  height?: number;
}) {
  const t = useChartTheme();
  if (!points.some((p) => p.state === "observed")) {
    return <EmptyState variant={points.some((p) => p.state === "unavailable") ? "partial" : "zero"} layout="compact" />;
  }
  const rows: Row[] = points.map((p) => ({
    d: String(Number(p.business_date.slice(8))),
    date: p.business_date,
    state: STATE[p.state] ?? "gap",
    amount: p.state === "observed" && p.amount_minor != null ? p.amount_minor / 100 : 0,
    cum: p.cumulative_minor != null ? p.cumulative_minor / 100 : null,
    count: p.entry_count,
    highlight: p.business_date === today,
  }));
  const vals = rows.filter((r) => r.state === "observed").map((r) => r.amount).sort((a, b) => b - a);
  const [top = 0, second = 0] = vals;
  // 断口：最大单日超过第二名 4 倍时，柱轴封顶在第二名的 1.6 倍，最大那根画断口。
  const cap = vals.length > 1 && top > second * 4 ? Math.ceil((second * 1.6) / 10) * 10 : undefined;
  const todayLabel = String(Number(today.slice(8)));
  const prevYuan = previous ? previous.minor / 100 : null;
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
      <ComposedChart data={rows} margin={{ top: 22, right: 4, left: 4, bottom: 0 }} barCategoryGap="22%">
        <defs>
          <pattern id="hatch-daily" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke={t.muted} strokeOpacity="0.45" strokeWidth="1.5" />
          </pattern>
          <linearGradient id="cum-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={t.accent} stopOpacity={0.25} />
            <stop offset="100%" stopColor={t.accent} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="d" tickLine={false} axisLine={false} tickMargin={8} interval={4} />
        <YAxis yAxisId="day" tickLine={false} axisLine={false} width={52} domain={cap ? [0, cap] : [0, "auto"]} allowDataOverflow={!!cap} tickFormatter={(v: number) => moneyAxis(v * 100)} />
        <YAxis
          yAxisId="cum"
          orientation="right"
          tickLine={false}
          axisLine={false}
          width={52}
          domain={[0, (dataMax: number) => Math.max(dataMax, prevYuan ?? 0) * 1.05]}
          tickFormatter={(v: number) => moneyAxis(v * 100)}
        />
        <ChartTooltip
          cursor={{ fill: "var(--muted)", opacity: 0.6 }}
          content={({ active, payload }) => {
            const r = active && payload?.[0] ? (payload[0].payload as Row) : null;
            if (!r) return null;
            return (
              <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                <div className="mb-1 font-medium">{mmdd(r.date)} · {STATE_TEXT[r.state]}</div>
                {r.state === "observed" && <div className="num">当日 {money(Math.round(r.amount * 100))} · {r.count} 笔</div>}
                {r.cum != null && <div className="num text-muted-foreground">累计 {money(Math.round(r.cum * 100))}</div>}
              </div>
            );
          }}
        />
        <Area yAxisId="cum" dataKey="cum" type="linear" stroke="var(--color-cum)" strokeWidth={2} fill="url(#cum-fill)" connectNulls={false} dot={false} isAnimationActive={false} />
        <Bar
          yAxisId="day"
          dataKey="amount"
          maxBarSize={22}
          background={{ fill: "transparent" }}
          isAnimationActive={false}
          shape={sparseBarShape("hatch-daily", { solid: t.series1, accent: t.accent, muted: t.muted }, { surface: t.surface, fg: t.fg, format: (v) => moneyLabel(Math.round(v * 100)) })}
        />
        <ReferenceLine yAxisId="day" x={todayLabel} stroke={t.accent} strokeDasharray="3 3" label={{ value: "今天", position: "top", fill: t.accent, fontSize: 11 }} />
        {prevYuan != null && (
          <ReferenceLine
            yAxisId="cum"
            y={prevYuan}
            stroke={t.reference}
            strokeDasharray="5 4"
            ifOverflow="extendDomain"
            label={{ value: `上月同期累计 ${moneyLabel(previous!.minor)}`, position: "insideTopLeft", fill: t.reference, fontSize: 11 }}
          />
        )}
      </ComposedChart>
    </ChartContainer>
  );
}
