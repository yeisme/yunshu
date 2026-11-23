import { useEffect, useState, type ReactNode } from "react";
import { CalendarClock, CalendarRange, Car, ChevronDown, CircleHelp, Coins, Globe, House, Target, Timer, TrendingUp, Trophy } from "lucide-react";
import { Planner, type Goal, type SimulateResult } from "@/mygo";
import { useGo } from "@/lib/go";
import { daysBetween, money, percent } from "@/lib/format";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { GoalProgressRing, type RingTone } from "@/components/yunshu/GoalProgressRing";
import { LoadError } from "@/components/yunshu/EmptyState";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { Section } from "@/components/yunshu/Section";
import { RequiredVsPace, DeadlineTimeline } from "@/components/yunshu/charts/GoalCharts";
import { cn } from "@/lib/utils";
import { DemoDataBanner } from "@/components/yunshu/DemoDataBanner";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";

const TIER: Record<string, { label: string; tone: RingTone; cls: string }> = {
  easy: { label: "轻松达成", tone: "positive", cls: "bg-positive-bg text-positive" },
  adjust: { label: "需调整", tone: "warning", cls: "bg-[var(--state-warning-bg)] text-warning" },
  unreal: { label: "不现实", tone: "negative", cls: "bg-negative-bg text-negative" },
  insufficient_data: { label: "数据不足", tone: "neutral", cls: "bg-muted text-muted-foreground" },
};
const CAT_ICON = { housing: House, vehicle: Car, travel: Globe } as const;
const lateText = (m: number | null | undefined) => (m == null ? "达不成" : m <= 0 ? `早 ${Math.max(1, Math.round(-m * 30.4375))} 天` : `晚 ${m.toFixed(1)} 个月`);

function useSimulate(goalId: string, pace: number) {
  const [res, setRes] = useState<SimulateResult | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      Planner.simulate(goalId, pace, 0).then(setRes, () => setRes(null));
    }, 120);
    return () => clearTimeout(t);
  }, [goalId, pace]);
  return res;
}

function GoalCard({ g, asOf }: { g: Goal; asOf: string }) {
  const tier = TIER[g.feasibility.tier] ?? TIER.insufficient_data!;
  const Icon = CAT_ICON[g.category as keyof typeof CAT_ICON] ?? Target;
  const p = g.progress;
  const daysLeft = daysBetween(asOf, g.funds_needed_by);
  const top = Math.max(g.required_monthly.pmt_minor * 2, g.pace.v_minor * 2, 100000);
  const [pace, setPace] = useState(g.pace.v_minor);
  const sim = useSimulate(g.goal_id, pace);
  const [open, setOpen] = useState(false);
  const monthlyLoan = g.loan_plan.reduce((s, l) => s + l.payment_minor, 0);
  return (
    <Card className="gap-5">
      <CardHeader className="gap-2">
        <div className="flex items-start justify-between gap-3">
          <CardTitle className="flex items-center gap-2.5 text-base font-semibold">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted">
              <Icon className="size-4" strokeWidth={1.75} aria-hidden />
            </span>
            <span className="flex flex-col">
              {g.name}
              <span className="text-xs font-normal text-muted-foreground">优先级 #{g.priority_rank} · {g.date_flexibility === "fixed" ? "死线不能动" : `最多可晚 ${g.max_delay_months} 个月`}</span>
            </span>
          </CardTitle>
          <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-xs font-medium", tier.cls)}>{tier.label}</span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <GoalProgressRing pct={p.pct} paidPct={p.need_minor ? p.paid_minor / p.need_minor : 0} tone={tier.tone} sublabel="已完成" />
          <div className="grid flex-1 grid-cols-2 gap-x-3 gap-y-1 text-sm">
            <span className="text-muted-foreground">资金需求</span>
            <MoneyCell minor={p.need_minor} whole className="font-medium" />
            <span className="text-muted-foreground">已存 + 已付</span>
            <MoneyCell minor={p.total_minor} whole />
            <span className="text-muted-foreground">还差</span>
            <MoneyCell minor={p.remain_minor} whole className="font-medium" />
            {p.auto_inflow_minor > 0 && (
              <>
                <span className="text-muted-foreground">公积金自动</span>
                <span className="num text-right">{money(p.auto_inflow_minor, "CNY", { whole: true })}/月</span>
              </>
            )}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 rounded-lg border p-3 text-center">
          <div>
            <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground"><Timer className="size-3.5" strokeWidth={1.75} aria-hidden />还剩</div>
            <div className="num text-base font-semibold">{daysLeft} 天</div>
            <div className="num text-xs text-muted-foreground">到位 {g.funds_needed_by}</div>
          </div>
          <div>
            <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground"><Target className="size-3.5" strokeWidth={1.75} aria-hidden />每月需存</div>
            <div className="num text-base font-semibold">{money(g.required_monthly.pmt_minor, "CNY", { whole: true })}</div>
            <div className="text-xs text-muted-foreground">{g.required_monthly.n} 期 · 不假设收益</div>
          </div>
          <div>
            <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground"><CalendarClock className="size-3.5" strokeWidth={1.75} aria-hidden />按现在速度</div>
            <div className="num text-base font-semibold">{g.projected_date ?? "—"}</div>
            <div className={cn("text-xs", (g.late_months ?? 1) > 0 ? "text-negative" : "text-positive")}>{lateText(g.late_months)}</div>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between text-sm">
            <span className="flex items-center gap-1.5 text-muted-foreground"><TrendingUp className="size-4" strokeWidth={1.75} aria-hidden />试算：每月存</span>
            <span className="num font-medium">{money(pace, "CNY", { whole: true })}</span>
          </div>
          <Slider value={[pace]} min={0} max={top} step={5000} onValueChange={(v) => setPace(v[0] ?? 0)} aria-label={`${g.short_name}每月存入试算`} />
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">
              {g.pace.source === "observed" ? "近 3 个月实际" : "你的计划"} {money(g.pace.v_minor, "CNY", { whole: true })}/月 · Go 实时计算，不落库
            </span>
            {sim && (
              <span className={cn("num font-medium", sim.on_time ? "text-positive" : "text-negative")}>
                {sim.never ? "存不够" : `${sim.projected_date} · ${sim.on_time ? "按期" : lateText(sim.late_months)}`}
              </span>
            )}
          </div>
        </div>
        {g.loan_plan.length > 0 && (
          <p className="text-xs text-muted-foreground">
            买入后月供 <span className="num font-medium text-foreground">{money(monthlyLoan)}</span>（{g.loan_plan.map((l) => `${l.name} ${percent(l.annual_rate, 2)} ${l.term_months} 期`).join("，")}；利率为假设）
          </p>
        )}
        <Separator />
        <button type="button" className="-mx-1 flex items-center justify-between gap-2 rounded-md px-1 py-1 text-left text-sm font-medium hover:bg-muted/60" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <span className="flex items-center gap-2">
            <CircleHelp className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            为什么是「{tier.label}」{g.feasibility.levers.length > 0 && `· ${g.feasibility.levers.length} 个可调杠杆`}
          </span>
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
        {open && (
          <div className="flex flex-col gap-2 text-sm">
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              {g.feasibility.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
            {g.feasibility.levers.map((l) => (
              <div key={l.key} className="rounded-md border px-3 py-2">
                <div className="font-medium">{l.title}</div>
                <div className="text-xs text-muted-foreground">{l.detail}</div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function GoalsPage() {
  const goals = useGo(() => Planner.goals(), []);
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  if (goals.loading && !goals.data) return <div className="grid gap-4 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[520px]" />)}</div>;
  if (goals.error || !goals.data) return <LoadError error={goals.error} onRetry={goals.reload} />;
  const s = goals.data;
  const sorted = [...s.goals].sort((a, b) => a.priority_rank - b.priority_rank);
  return (
    <div className="flex flex-col gap-4">
      <DemoDataBanner marker="演示数据 · 非真实" />
      <Card className="flex-row flex-wrap items-center justify-between gap-4 p-6">
        <div className="flex flex-col gap-1">
          <span className="text-sm text-muted-foreground">每月可支配结余（按优先级分给目标）</span>
          <span className="num text-3xl leading-tight font-semibold tracking-tight">{money(s.profile.surplus_minor)}</span>
          <span className="num text-xs text-muted-foreground">
            收入 {money(s.profile.income_minor, "CNY", { whole: true })} − 支出 {money(s.profile.expense_minor, "CNY", { whole: true })} − 月供 {money(s.profile.debt_service_minor)} · {s.profile.income_basis}
          </span>
        </div>
        <div className="flex flex-col items-end gap-2">
          <Badge variant="outline">{s.data_note}</Badge>
          {s.achieved.map((a) => (
            <span key={a.goal_id} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Trophy className="size-3.5 text-positive" strokeWidth={1.75} aria-hidden />已达成：{a.name} {money(a.amount_minor, "CNY", { whole: true })} · {a.achieved_at} · 转成设备资产
            </span>
          ))}
        </div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="每月需存 vs 现在速度" icon={Coins} description="深条 = 按期达成每月要存（不假设收益），蓝条 = 现在的速度；下面把三个目标加总，对照每月可支配结余">
          <button type="button" className="block w-full text-left" onClick={() => setDrill({ title: "每月需存 vs 现在速度", subtitle: "收入、支出与月供构成", body: <div className="grid gap-2 text-sm">{sorted.map((g) => <div key={g.goal_id} className="flex justify-between gap-4"><span>{g.short_name}</span><span className="num">需存 {money(g.required_monthly.pmt_minor)} · 速度 {money(g.pace.v_minor + g.progress.auto_inflow_minor)}</span></div>)}</div>, evidence: <p className="text-xs text-muted-foreground">Planner.Goals.profile · {s.profile.income_basis} · {s.profile.expense_basis}</p> })}><RequiredVsPace goals={sorted} surplus={s.profile.surplus_minor} /></button>
        </Section>
        <Section title="到位日 vs 预计达成" icon={CalendarRange} description="按现在速度推算的达成日，对照资金必须到位的那天；连线越长偏得越多">
          <button type="button" className="block w-full text-left" onClick={() => setDrill({ title: "到位日 vs 预计达成", subtitle: "目标资金到位计划与里程碑", body: <div className="divide-y">{sorted.map((g) => <div key={g.goal_id} className="grid gap-1 py-2 text-sm"><div className="flex justify-between"><span>{g.short_name}</span><span className="num">{g.projected_date ?? "达不成"}</span></div><span className="text-xs text-muted-foreground">到位日 {g.funds_needed_by} · {g.required_monthly.n} 期 · {g.feasibility.label}</span></div>)}</div>, evidence: <p className="text-xs text-muted-foreground">Planner.Simulate · 当前速度来自 {sorted[0]?.pace.source ?? "未知"}</p> })}><DeadlineTimeline goals={sorted} asOf={s.meta.as_of.slice(0, 10)} /></button>
        </Section>
      </div>
      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        {sorted.map((g) => <GoalCard key={g.goal_id} g={g} asOf={s.meta.as_of.slice(0, 10)} />)}
      </div>
      <p className="text-xs text-muted-foreground">
        结论按你现在的优先级（旅行 → 买房 → 买车）计算；换优先级会改变下游目标的结论。规划收益只是假设，所需年化 &gt; 8% 一律不靠收益救。
      </p>
      <ChartDetailSheet open={drill != null} onClose={() => setDrill(null)} title={drill?.title ?? ""} subtitle={drill?.subtitle} evidence={drill?.evidence}>{drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}</ChartDetailSheet>
    </div>
  );
}
