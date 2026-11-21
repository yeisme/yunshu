import { Car, Globe, House, Target } from "lucide-react";
import type { Goal } from "@/mygo";
import { addMonths, daysBetween, money, mmdd } from "@/lib/format";
import { cn } from "@/lib/utils";

const CAT_ICON = { housing: House, vehicle: Car, travel: Globe } as const;
const iconOf = (g: Goal) => CAT_ICON[g.category as keyof typeof CAT_ICON] ?? Target;

/**
 * 每月需存 vs 现在速度（含公积金自动划入），最后一行把各目标需存加总，对照每月可支配结余。
 * 只吃 Go 规划服务算好的 required_monthly / pace / progress，不在前端重算公式。
 */
export function RequiredVsPace({ goals, surplus }: { goals: Goal[]; surplus: number }) {
  const rows = goals.map((g) => ({ g, need: g.required_monthly.pmt_minor, pace: g.pace.v_minor + g.progress.auto_inflow_minor }));
  const totalNeed = rows.reduce((s, r) => s + r.need, 0);
  const max = Math.max(...rows.map((r) => Math.max(r.need, r.pace)), 1);
  const scaleTotal = Math.max(totalNeed, surplus, 1);
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-3.5">
        {rows.map(({ g, need, pace }) => {
          const Icon = iconOf(g);
          const short = need - pace;
          return (
            <li key={g.goal_id} className="grid grid-cols-[6.5rem_1fr_auto] items-center gap-3">
              <span className="flex items-center gap-2 text-sm font-medium">
                <Icon className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
                {g.short_name}
              </span>
              <span className="flex flex-col gap-1">
                <span className="h-2.5 rounded-full bg-[var(--series-1)]" style={{ width: `${(need / max) * 100}%` }} title={`每月需存 ${money(need)}`} />
                <span className="h-2.5 rounded-full bg-[var(--series-accent)]" style={{ width: `${Math.max(1, (pace / max) * 100)}%` }} title={`现在速度 ${money(pace)}`} />
              </span>
              <span className="flex min-w-28 flex-col items-end">
                <span className="num text-sm font-medium">{money(need, "CNY", { whole: true })}</span>
                <span className={cn("num text-xs", short > 0 ? "text-negative" : "text-positive")}>{short > 0 ? `每月差 ${money(short, "CNY", { whole: true })}` : `富余 ${money(-short, "CNY", { whole: true })}`}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-2 rounded-lg border p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="font-medium">各目标需存合计 vs 每月可支配结余</span>
          <span className={cn("num text-xs font-medium", totalNeed > surplus ? "text-negative" : "text-positive")}>
            {totalNeed > surplus ? `超出 ${money(totalNeed - surplus, "CNY", { whole: true })}/月` : `还剩 ${money(surplus - totalNeed, "CNY", { whole: true })}/月`}
          </span>
        </div>
        <div className="relative h-4 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={`需存合计 ${money(totalNeed)}，结余 ${money(surplus)}`}>
          {rows.reduce<{ left: number; els: React.ReactNode[] }>(
            (acc, { g, need }, i) => {
              const w = (need / scaleTotal) * 100;
              acc.els.push(<span key={g.goal_id} className="absolute inset-y-0 border-r border-card" style={{ left: `${acc.left}%`, width: `${w}%`, background: `color-mix(in oklab, var(--series-1) ${85 - i * 22}%, transparent)` }} title={`${g.short_name} ${money(need)}`} />);
              acc.left += w;
              return acc;
            },
            { left: 0, els: [] },
          ).els}
          <span className="absolute inset-y-0 w-0.5 bg-[var(--series-reference)]" style={{ left: `calc(${(surplus / scaleTotal) * 100}% - 1px)` }} />
        </div>
        <div className="num flex justify-between text-xs text-muted-foreground">
          <span>需存合计 {money(totalNeed, "CNY", { whole: true })}</span>
          <span className="text-[var(--series-reference)]">竖线 = 结余 {money(surplus, "CNY", { whole: true })}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-4 rounded-full bg-[var(--series-1)]" aria-hidden />每月需存（不假设收益）</span>
        <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-4 rounded-full bg-[var(--series-accent)]" aria-hidden />现在速度（含公积金自动）</span>
      </div>
    </div>
  );
}

/** 到位日 vs 预计达成：空心圈 = 资金到位死线，实心点 = 按现在速度预计；连线红 = 晚、绿 = 早。 */
export function DeadlineTimeline({ goals, asOf }: { goals: Goal[]; asOf: string }) {
  const dates = goals.flatMap((g) => [g.funds_needed_by, g.projected_date].filter((d): d is string => !!d));
  const end = addMonths(`${dates.sort().at(-1)?.slice(0, 4) ?? asOf.slice(0, 4)}-12-01`, 1, 1);
  const start = `${asOf.slice(0, 4)}-01-01`;
  const span = Math.max(1, daysBetween(start, end));
  const x = (d: string) => (daysBetween(start, d) / span) * 100;
  const years: string[] = [];
  for (let y = +start.slice(0, 4); y <= +end.slice(0, 4); y++) if (`${y}-01-01` <= end) years.push(`${y}-01-01`);
  return (
    <div className="flex flex-col gap-2">
      <div className="relative ml-[6.5rem] h-5 text-xs text-muted-foreground" aria-hidden>
        {years.map((y) => <span key={y} className="num absolute -translate-x-1/2" style={{ left: `${x(y)}%` }}>{y.slice(0, 4)}</span>)}
      </div>
      <div className="relative">
        <div className="pointer-events-none absolute inset-y-0 right-0 left-[6.5rem]" aria-hidden>
          {years.map((y) => <span key={y} className="absolute inset-y-0 border-l border-border/70" style={{ left: `${x(y)}%` }} />)}
          <span className="absolute inset-y-0 border-l border-dashed border-[var(--series-accent)]" style={{ left: `${x(asOf)}%` }} />
        </div>
        <ul className="relative flex flex-col">
          {goals.map((g) => {
            const Icon = iconOf(g);
            const p = g.projected_date;
            const late = p != null && p > g.funds_needed_by;
            const a = x(g.funds_needed_by);
            const b = p ? x(p) : null;
            return (
              <li key={g.goal_id} className="grid grid-cols-[6.5rem_1fr] items-center py-2.5">
                <span className="flex items-center gap-2 text-sm font-medium"><Icon className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />{g.short_name}</span>
                <span className="relative h-6" role="img" aria-label={`${g.short_name}：到位 ${g.funds_needed_by}，预计 ${p ?? "达不成"}`}>
                  {b != null && <span className={cn("absolute top-1/2 h-0.5 -translate-y-1/2", late ? "bg-negative" : "bg-positive")} style={{ left: `${Math.min(a, b)}%`, width: `${Math.abs(b - a)}%` }} />}
                  <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-foreground bg-card" style={{ left: `${a}%` }} title={`到位 ${g.funds_needed_by}`} />
                  {b != null && <span className={cn("absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full", late ? "bg-negative" : "bg-positive")} style={{ left: `${b}%` }} title={`预计 ${p}`} />}
                  <span className={cn("num absolute -top-1 text-xs whitespace-nowrap", late ? "text-negative" : "text-positive")} style={{ left: `${Math.max(a, b ?? a) + 1.2}%` }}>
                    {p == null ? "达不成" : late ? `晚 ${(g.late_months ?? 0).toFixed(1)} 个月` : `早 ${Math.max(1, daysBetween(p, g.funds_needed_by))} 天`}
                  </span>
                  <span className="num absolute top-4 text-xs text-muted-foreground" style={{ left: `${Math.max(a, b ?? a) + 1.2}%` }}>{mmdd(g.funds_needed_by)} → {p ? mmdd(p) : "—"}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><i className="size-3 rounded-full border-2 border-foreground bg-card" aria-hidden />资金到位死线</span>
        <span className="inline-flex items-center gap-1.5"><i className="size-3 rounded-full bg-positive" aria-hidden />预计（按期）</span>
        <span className="inline-flex items-center gap-1.5"><i className="size-3 rounded-full bg-negative" aria-hidden />预计（晚了）</span>
        <span className="inline-flex items-center gap-1.5"><i className="w-3 border-l border-dashed border-[var(--series-accent)]" aria-hidden />今天</span>
      </div>
    </div>
  );
}
