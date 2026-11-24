import { Bar, CartesianGrid, ComposedChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import type { LedgerDay, MerchantCompare } from "@/lib/derive/ledger";
import { money, moneyAxis, moneyCompact, mmdd } from "@/lib/format";
import { useChartTheme } from "@/lib/chart-theme";
import { cn } from "@/lib/utils";

const config = {
  confirmed: { label: "已确认", color: "var(--series-1)" },
  pending: { label: "待确认（不计入）", color: "var(--state-warning)" },
} satisfies ChartConfig;

/** 近 30 天每日：已确认实心、待确认琥珀描边叠在上面（不计入）；缺口日画斜线底；虚线是覆盖日的日均。 */
export function LedgerDailyChart({ days, average, height = 220, onDayClick }: { days: LedgerDay[]; average: number | null; height?: number; onDayClick?: (day: LedgerDay) => void }) {
  const t = useChartTheme();
  if (!days.some((d) => d.state === "observed" || d.pending_minor > 0)) {
    return <EmptyState variant={days.every((d) => d.state === "gap") ? "partial" : "zero"} layout="compact" />;
  }
  const max = Math.max(...days.map((d) => (d.confirmed_minor + d.pending_minor) / 100), 1);
  const data = days.map((d) => ({ ...d, label: mmdd(d.date), confirmed: d.confirmed_minor / 100, pending: d.pending_minor / 100, gap: d.state === "gap" ? max : 0 }));
  return (
    <div className="flex flex-col gap-1.5">
      {average != null && average > 0 && (
        <div className="flex items-center justify-end text-xs">
          <span className="num inline-flex items-center gap-1.5 text-[var(--series-reference)]">
            <i className="inline-block w-3.5 border-t border-dashed border-[var(--series-reference)]" aria-hidden />
            覆盖日均 {moneyCompact(average)}
          </span>
        </div>
      )}
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart data={data} margin={{ top: 10, right: 8, left: 4, bottom: 0 }} barCategoryGap="22%" onClick={(state) => { const day = (state as { activePayload?: Array<{ payload?: LedgerDay }> } | null)?.activePayload?.[0]?.payload; if (day) onDayClick?.(day); }}>
          <defs>
            <pattern id="hatch-ledger" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="6" stroke={t.chartGap} strokeOpacity="0.7" strokeWidth="1.5" />
            </pattern>
          </defs>
          <CartesianGrid vertical={false} />
          <XAxis xAxisId="d" dataKey="label" tickLine={false} axisLine={false} interval={4} tickMargin={8} />
          <XAxis xAxisId="gap" dataKey="label" hide />
          <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={(v: number) => moneyAxis(v * 100)} />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.6 }}
            content={({ active, payload }) => {
              const d = active && payload?.[0] ? (payload[0].payload as LedgerDay) : null;
              if (!d) return null;
              return (
                <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
                  <div className="mb-1 font-medium">{mmdd(d.date)} · {d.state === "gap" ? "缺口（来源没覆盖）" : d.state === "no_record" ? "无记录（来源已覆盖）" : `${d.count} 笔已确认`}</div>
                  {d.state === "observed" && <div className="num">已确认 {money(d.confirmed_minor)}</div>}
                  {d.pending_minor > 0 && <div className="num text-warning">待确认 {money(d.pending_minor)}（不计入）</div>}
                </div>
              );
            }}
          />
          <Bar xAxisId="gap" dataKey="gap" fill="url(#hatch-ledger)" maxBarSize={18} isAnimationActive={false} />
          <Bar xAxisId="d" dataKey="confirmed" stackId="s" fill="var(--color-confirmed)" maxBarSize={18} isAnimationActive={false} />
          <Bar xAxisId="d" dataKey="pending" stackId="s" fill="transparent" stroke="var(--color-pending)" strokeDasharray="3 2" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
          {average != null && average > 0 && (
            <ReferenceLine xAxisId="d" y={average / 100} stroke={t.reference} strokeDasharray="5 4" />
          )}
        </ComposedChart>
      </ChartContainer>
    </div>
  );
}

/** 商户 Top：本期实心条，上期细灰条在下面做对照；前一段没覆盖就只画本期并写明。 */
export function MerchantCompareBars({ rows, prevCovered, onMerchantClick }: { rows: MerchantCompare[]; prevCovered: boolean; onMerchantClick?: (row: MerchantCompare) => void }) {
  if (rows.length === 0) return <EmptyState variant="zero" layout="compact" title="这 30 天没有已确认支出" />;
  if (rows.length < 3) {
    return (
      <div className="grid gap-2" data-sparse-tier="too_sparse" aria-label="本期商户紧凑列表">
        {rows.map((r) => <button type="button" key={r.merchant} onClick={() => onMerchantClick?.(r)} className="flex w-full items-center justify-between gap-3 border-b border-border/70 py-2 text-left last:border-0">
          <span className="flex min-w-0 items-center gap-2"><BrandIcon merchant={r.merchant} categoryId={r.category_id} size="sm" /><span className="truncate text-sm">{r.merchant}</span></span>
          <span className="num shrink-0 text-sm font-medium">{money(r.now_minor)}</span>
        </button>)}
        <p className="text-xs text-muted-foreground">本期只有 {rows.length} 个商户，已收紧为列表。至少有 3 个商户时再显示对比条。</p>
      </div>
    );
  }
  const max = Math.max(...rows.map((r) => Math.max(r.now_minor, r.prev_minor ?? 0)), 1);
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r) => {
        const delta = r.prev_minor == null ? null : r.now_minor - r.prev_minor;
        return (
          <li key={r.merchant} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3">
            <button type="button" className="col-span-3 grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-3 text-left" onClick={() => onMerchantClick?.(r)}>
            <span className="flex min-w-0 items-center gap-2">
              <BrandIcon merchant={r.merchant} categoryId={r.category_id} size="sm" />
              <span className="truncate text-sm">{r.merchant}</span>
            </span>
            <span className="flex flex-col gap-1" title={`本期 ${money(r.now_minor)}${r.prev_minor == null ? "" : ` · 上期 ${money(r.prev_minor)}`}`}>
              <span className="h-2.5 rounded-full bg-[var(--series-1)]" style={{ width: `${Math.max(1.5, (r.now_minor / max) * 100)}%` }} />
              {r.prev_minor != null && <span className="h-1 rounded-full bg-muted-foreground/40" style={{ width: `${Math.max(r.prev_minor ? 1.5 : 0, (r.prev_minor / max) * 100)}%` }} />}
            </span>
            <span className="flex min-w-24 flex-col items-end">
              <span className="num text-sm font-medium">{money(r.now_minor)}</span>
              <span className={cn("num text-xs", delta == null ? "text-muted-foreground" : delta > 0 ? "text-negative" : delta < 0 ? "text-positive" : "text-muted-foreground")}>
                {delta == null ? (prevCovered ? "—" : "上期无覆盖") : delta === 0 ? "持平" : `${delta > 0 ? "多" : "少"} ${money(Math.abs(delta))}`}
              </span>
            </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

