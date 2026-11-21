import { Bar, BarChart, CartesianGrid, Cell, LabelList, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { CategoryShare } from "@/lib/api";
import { money, moneyLabel, percent } from "@/lib/format";
import { EmptyState } from "@/components/yunshu/EmptyState";

const config = { amount: { label: "金额", color: "var(--series-2)" } } satisfies ChartConfig;
const ARROW: Record<string, string> = { up: "↑", down: "↓", flat: "→", unknown: "" };

/** 分类构成横向条（refs/02 §4）：按金额降序，「未归类」永远置顶且标琥珀；环比箭头只在可比时出现。 */
export function CategoryBars({ rows }: { rows: CategoryShare[] }) {
  const total = rows.reduce((s, r) => s + r.amount_minor, 0);
  if (total === 0) return <EmptyState variant="empty_period" compact />;
  const sorted = [...rows.filter((r) => r.category_id === "uncategorized" && r.amount_minor > 0), ...rows.filter((r) => r.category_id !== "uncategorized" && r.amount_minor > 0)];
  const topUp = sorted.filter((r) => r.direction === "up").sort((a, b) => (b.delta_minor ?? 0) - (a.delta_minor ?? 0))[0]?.category_id;
  const data = sorted.map((r) => ({ ...r, yuan: r.amount_minor / 100, tag: `${moneyLabel(r.amount_minor)} · ${percent(r.share, 0)} ${ARROW[r.direction] ?? ""}`.trim() }));
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: Math.max(120, data.length * 34) }}>
      <BarChart data={data} layout="vertical" margin={{ top: 0, right: 132, left: 0, bottom: 0 }} barSize={10}>
        <CartesianGrid horizontal={false} vertical={false} />
        <XAxis type="number" hide />
        <YAxis type="category" dataKey="name" tickLine={false} axisLine={false} width={56} />
        <ChartTooltip
          cursor={{ fill: "var(--muted)", opacity: 0.6 }}
          content={({ active, payload }) => {
            const r = active && payload?.[0] ? (payload[0].payload as (typeof data)[number]) : null;
            if (!r) return null;
            return (
              <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                <div className="font-medium">{r.name} · {r.entry_count} 笔</div>
                <div className="num">{money(r.amount_minor)}（{percent(r.share)}）</div>
                <div className="num text-muted-foreground">{r.delta_minor == null ? "上月无对照" : `比上月同期 ${money(r.delta_minor, "CNY", { sign: true })}`}</div>
              </div>
            );
          }}
        />
        <Bar dataKey="yuan" radius={4} isAnimationActive={false}>
          {data.map((r) => (
            <Cell key={r.category_id} fill={r.category_id === "uncategorized" ? "var(--state-warning)" : r.category_id === topUp ? "var(--series-accent)" : "var(--series-2)"} />
          ))}
          <LabelList dataKey="tag" position="right" className="num fill-muted-foreground" fontSize={11} />
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}
