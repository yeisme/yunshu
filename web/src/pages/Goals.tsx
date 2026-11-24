import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  CalendarRange,
  Car,
  Check,
  ChevronDown,
  CircleHelp,
  Coins,
  Globe,
  House,
  Landmark,
  Layers,
  RotateCcw,
  Target,
  Timer,
  TrendingUp,
  Trophy,
} from "lucide-react";
import {
  Planner,
  PlannerEnvelope,
  type CoordinateGoalInput,
  type CoordinateResult,
  type Goal,
  type Profile,
  type SimulateResult,
} from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { daysBetween, money, percent } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { GoalProgressRing, type RingTone } from "@/components/yunshu/GoalProgressRing";
import { formatUserError, LoadError } from "@/components/yunshu/EmptyState";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { Section } from "@/components/yunshu/Section";
import { RequiredVsPace, DeadlineTimeline } from "@/components/yunshu/charts/GoalCharts";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { cn } from "@/lib/utils";

const TIER: Record<string, { label: string; tone: RingTone; cls: string }> = {
  easy: { label: "轻松达成", tone: "positive", cls: "bg-positive-bg text-positive" },
  adjust: { label: "需调整", tone: "warning", cls: "bg-[var(--state-warning-bg)] text-warning" },
  unreal: { label: "不现实", tone: "negative", cls: "bg-negative-bg text-negative" },
  insufficient_data: { label: "数据不足", tone: "neutral", cls: "bg-muted text-muted-foreground" },
};
const CAT_ICON = { housing: House, vehicle: Car, travel: Globe } as const;
const lateText = (m: number | null | undefined) =>
  m == null ? "达不成" : m <= 0 ? `早 ${Math.max(1, Math.round(-m * 30.4375))} 天` : `晚 ${m.toFixed(1)} 个月`;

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

/**
 * 多目标共享资金池统筹面板（接入 PlannerEnvelope.coordinate，只读试算）：
 * 支持优先级上移/下移、启用开关、可支配结余试算，实时展示买房/买车月供联动、DTI、应急金与目标冲突延迟。
 */
function CoordinatePanel({ goals, profile }: { goals: Goal[]; profile: Profile }) {
  const initialOrder = useMemo(() => [...goals].sort((a, b) => a.priority_rank - b.priority_rank).map((g) => g.goal_id), [goals]);
  const [order, setOrder] = useState<string[]>(initialOrder);
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(goals.map((g) => [g.goal_id, true])),
  );
  const [surplusDeltaYuan, setSurplusDeltaYuan] = useState(0);
  const [result, setResult] = useState<CoordinateResult | null>(null);
  const [coordErr, setCoordErr] = useState<string | null>(null);

  useEffect(() => {
    setOrder(initialOrder);
    setEnabled(Object.fromEntries(goals.map((g) => [g.goal_id, true])));
    setSurplusDeltaYuan(0);
  }, [initialOrder, goals]);

  const goalById = useMemo(() => new Map(goals.map((g) => [g.goal_id, g])), [goals]);
  const effectiveIncomeMinor = Math.max(100000, profile.income_minor + Math.round(surplusDeltaYuan * 100));

  useEffect(() => {
    let alive = true;
    const goalInputs: CoordinateGoalInput[] = order
      .map((id, idx) => {
        const g = goalById.get(id);
        if (!g) return null;
        return {
          goal_id: g.goal_id,
          enabled: enabled[g.goal_id] !== false,
          priority: idx + 1,
          target_date: g.funds_needed_by,
          pace_minor: 0, // 0 = 由后端按目标日期自动推导月需求
        };
      })
      .filter((x): x is CoordinateGoalInput => x != null);

    const timer = setTimeout(() => {
      PlannerEnvelope.coordinate({
        goals: goalInputs,
        loan_overrides: [],
        investment: { allocation_ratio: 1, annual_rate: 0 },
        income_minor: effectiveIncomeMinor,
        outflow_minor: profile.expense_minor,
        debt_service_minor: profile.debt_service_minor,
        emergency_fund_minor: 0,
      }).then(
        (env) => {
          if (!alive) return;
          if (env.error || !env.data) {
            setCoordErr(formatUserError(env.error?.message, "多目标统筹试算").inlineText);
            setResult(null);
          } else {
            setCoordErr(null);
            setResult(env.data);
          }
        },
        (e: unknown) => {
          if (!alive) return;
          setCoordErr(formatUserError(e, "多目标统筹试算").inlineText);
          setResult(null);
        },
      );
    }, 80);

    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [order, enabled, effectiveIncomeMinor, goalById, profile.expense_minor, profile.debt_service_minor]);

  const move = (idx: number, dir: -1 | 1) => {
    const next = idx + dir;
    if (next < 0 || next >= order.length) return;
    setOrder((prev) => {
      const copy = [...prev];
      const tmp = copy[idx]!;
      copy[idx] = copy[next]!;
      copy[next] = tmp;
      return copy;
    });
  };

  const reset = () => {
    setOrder(initialOrder);
    setEnabled(Object.fromEntries(goals.map((g) => [g.goal_id, true])));
    setSurplusDeltaYuan(0);
  };

  const allocById = useMemo(() => new Map((result?.allocation ?? []).map((a) => [a.goal_id, a])), [result]);
  const tier = result ? (TIER[result.feasibility.tier] ?? TIER.insufficient_data!) : null;
  const poolAfterLoans =
    effectiveIncomeMinor - profile.expense_minor - profile.debt_service_minor - (result?.loan_impact.total_payment_minor ?? 0);

  return (
    <Section
      title="多目标统筹（共享资金池与贷款联动）"
      icon={Layers}
      description="按优先级从同一月度资金池分配；调整顺序、启停目标或结余增量，实时看买房/买车月供挤占与下游延迟（plan-coordinate-v1）"
      action={
        <div className="flex items-center gap-2">
          {tier && (
            <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium", tier.cls)}>
              {tier.label}
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={reset} aria-label="重置多目标统筹试算">
            <RotateCcw className="size-3.5" aria-hidden />
            重置
          </Button>
        </div>
      }
      contentClassName="flex flex-col gap-4"
    >
      <div className="grid gap-4 lg:grid-cols-5" data-testid="coordinate-panel">
        {/* 左：优先级排序 + 结余试算滑杆 */}
        <div className="flex flex-col gap-3 lg:col-span-3">
          <div className="flex flex-col gap-2 rounded-lg border p-3">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <label htmlFor="coord-surplus-slider" className="font-medium text-foreground">
                月可支配结余试算调整
              </label>
              <span className="num font-semibold" data-testid="coord-surplus-val">
                {surplusDeltaYuan === 0
                  ? `当前基准（池余 ${money(poolAfterLoans, "CNY", { whole: true })}/月）`
                  : `${surplusDeltaYuan > 0 ? "+" : ""}${money(surplusDeltaYuan * 100, "CNY", { whole: true })}/月 → 池余 ${money(poolAfterLoans, "CNY", { whole: true })}/月`}
              </span>
            </div>
            <Slider
              id="coord-surplus-slider"
              value={[surplusDeltaYuan]}
              min={-5000}
              max={15000}
              step={500}
              onValueChange={(v) => setSurplusDeltaYuan(v[0] ?? 0)}
              aria-label="月可支配结余增减试算"
            />
            <div className="num flex justify-between text-[11px] text-muted-foreground">
              <span>−¥5,000/月</span>
              <span>基准 ¥0</span>
              <span>+¥15,000/月</span>
            </div>
          </div>

          <ul className="divide-y rounded-lg border" data-testid="coord-priority-list">
            {order.map((id, idx) => {
              const g = goalById.get(id);
              if (!g) return null;
              const isOn = enabled[id] !== false;
              const alloc = allocById.get(id);
              const delay = alloc?.delay_months;
              return (
                <li
                  key={id}
                  className={cn("flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm", !isOn && "opacity-60")}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isOn}
                      aria-label={`启用目标 ${g.short_name}`}
                      onClick={() => setEnabled((prev) => ({ ...prev, [id]: !isOn }))}
                      className={cn(
                        "grid size-4 shrink-0 place-items-center rounded border transition-colors",
                        isOn ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40 bg-background",
                      )}
                    >
                      {isOn && <Check className="size-3" strokeWidth={2.5} aria-hidden />}
                    </button>
                    <span className="num grid size-5 shrink-0 place-items-center rounded bg-muted text-xs font-semibold">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate font-medium">{g.name}</div>
                      <div className="num text-xs text-muted-foreground">
                        {isOn && alloc ? (
                          <>
                            需求 {money(alloc.requested_minor, "CNY", { whole: true })}/月 · 分得{" "}
                            <strong className="font-medium text-foreground">
                              {money(alloc.allocated_minor, "CNY", { whole: true })}
                            </strong>
                            /月
                            {alloc.shortfall_minor > 0 && (
                              <span className="ml-1.5 text-negative">
                                缺口 {money(alloc.shortfall_minor, "CNY", { whole: true })}
                              </span>
                            )}
                          </>
                        ) : (
                          "已停用（不占用资金池与贷款月供）"
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {isOn && alloc && (
                      <div className="num text-right text-xs">
                        <div className="font-medium">{alloc.projected_date ?? "暂达不成"}</div>
                        <div className={cn(delay != null && delay > 0 ? "text-negative" : "text-positive")}>
                          {delay == null ? "缺口过大" : delay === 0 ? "按期" : `延后 ${delay.toFixed(1)} 月`}
                        </div>
                      </div>
                    )}
                    <div className="flex items-center gap-1">
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={idx === 0}
                        aria-label={`将 ${g.short_name} 优先级上移`}
                        data-testid={`coord-up-${id}`}
                        onClick={() => move(idx, -1)}
                      >
                        <ArrowUp className="size-3.5" aria-hidden />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="outline"
                        disabled={idx === order.length - 1}
                        aria-label={`将 ${g.short_name} 优先级下移`}
                        data-testid={`coord-down-${id}`}
                        onClick={() => move(idx, 1)}
                      >
                        <ArrowDown className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        {/* 右：买房/买车贷款联动 + 冲突摘要（aria-live 实时播报） */}
        <div
          className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-4 lg:col-span-2"
          aria-live="polite"
          aria-atomic="false"
          data-testid="coordinate-summary"
        >
          {coordErr ? (
            <p className="text-xs text-negative" role="alert">
              {coordErr}
            </p>
          ) : !result ? (
            <Skeleton className="h-36" />
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <Landmark className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
                  贷款月供与健康联动
                </span>
                <span className="num text-xs text-muted-foreground">
                  新增月供 <strong className="font-semibold text-foreground">{money(result.loan_impact.total_payment_minor)}</strong>
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-md border bg-card p-2.5 text-xs">
                <div>
                  <span className="text-muted-foreground">合并月供收入比 (DTI)</span>
                  <div
                    className={cn(
                      "num mt-0.5 text-base font-semibold",
                      (result.loan_impact.dti ?? 0) > 0.5 ? "text-negative" : "text-foreground",
                    )}
                  >
                    {result.loan_impact.dti != null ? percent(result.loan_impact.dti, 1) : "—"}
                  </div>
                </div>
                <div className="border-l pl-2.5">
                  <span className="text-muted-foreground">联动后应急金</span>
                  <div
                    className={cn(
                      "num mt-0.5 text-base font-semibold",
                      (result.loan_impact.emergency_months ?? 99) < 3 ? "text-warning" : "text-foreground",
                    )}
                  >
                    {result.loan_impact.emergency_months != null
                      ? `${result.loan_impact.emergency_months.toFixed(1)} 个月`
                      : "—"}
                  </div>
                </div>
              </div>

              {result.loan_impact.loans.length > 0 && (
                <ul className="divide-y rounded-md border bg-card text-xs">
                  {result.loan_impact.loans.map((loan) => (
                    <li key={`${loan.goal_id}-${loan.loan_name}`} className="flex items-center justify-between gap-2 px-2.5 py-2">
                      <span className="min-w-0 truncate">
                        <span className="font-medium">{loan.loan_name}</span>
                        <span className="ml-1 text-muted-foreground">({percent(loan.annual_rate, 2)} · {loan.term_months}期)</span>
                      </span>
                      <span className="num shrink-0 font-medium">{money(loan.payment_minor)}/月</span>
                    </li>
                  ))}
                </ul>
              )}

              {result.conflicts.length > 0 ? (
                <div className="flex flex-col gap-1.5 rounded-md border border-warning/40 bg-[var(--state-warning-bg)] p-2.5 text-xs text-warning">
                  <span className="flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                    检测到 {result.conflicts.length} 处资金池冲突
                  </span>
                  {result.conflicts.map((c) => {
                    const srcName = goalById.get(c.source_goal_id)?.short_name ?? c.source_goal_id;
                    const dstName = goalById.get(c.target_goal_id)?.short_name ?? c.target_goal_id;
                    return (
                      <p key={`${c.source_goal_id}-${c.target_goal_id}`} className="num leading-5 text-foreground/90">
                        · 「{srcName}」占用 {money(c.source_allocation_minor, "CNY", { whole: true })}/月，致「{dstName}」缺口{" "}
                        {money(c.target_shortfall_minor, "CNY", { whole: true })}/月
                        {c.delay_months != null && c.delay_months > 0 ? `（预计延后 ${c.delay_months.toFixed(1)} 月）` : ""}
                      </p>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-positive">当前优先级与结余下无资金池冲突。</p>
              )}

              {result.feasibility.reasons.length > 0 && (
                <p className="text-[11px] leading-5 text-muted-foreground">
                  结论：{result.feasibility.reasons.join("；")}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Section>
  );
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
    <article className="flex flex-col gap-4 border-r border-b border-border p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5 text-base font-semibold">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted">
            <Icon className="size-4" strokeWidth={1.75} aria-hidden />
          </span>
          <span className="flex flex-col">
            {g.name}
            <span className="text-xs font-normal text-muted-foreground">
              优先级 #{g.priority_rank} · {g.date_flexibility === "fixed" ? "死线不能动" : `最多可晚 ${g.max_delay_months} 个月`}
            </span>
          </span>
        </div>
        <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-xs font-medium", tier.cls)}>
          {tier.label}
        </span>
      </div>
      <div className="flex flex-col gap-4">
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
            <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
              <Timer className="size-3.5" strokeWidth={1.75} aria-hidden />
              还剩
            </div>
            <div className="num text-base font-semibold">{daysLeft} 天</div>
            <div className="num text-xs text-muted-foreground">到位 {g.funds_needed_by}</div>
          </div>
          <div>
            <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
              <Target className="size-3.5" strokeWidth={1.75} aria-hidden />
              每月需存
            </div>
            <div className="num text-base font-semibold">{money(g.required_monthly.pmt_minor, "CNY", { whole: true })}</div>
            <div className="text-xs text-muted-foreground">{g.required_monthly.n} 期 · 不假设收益</div>
          </div>
          <div>
            <div className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
              <CalendarClock className="size-3.5" strokeWidth={1.75} aria-hidden />
              按现在速度
            </div>
            <div className="num text-base font-semibold">{g.projected_date ?? "—"}</div>
            <div className={cn("text-xs", (g.late_months ?? 1) > 0 ? "text-negative" : "text-positive")}>
              {lateText(g.late_months)}
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between text-sm">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <TrendingUp className="size-4" strokeWidth={1.75} aria-hidden />
              试算：每月存
            </span>
            <span className="num font-medium">{money(pace, "CNY", { whole: true })}</span>
          </div>
          <Slider value={[pace]} min={0} max={top} step={5000} onValueChange={(v) => setPace(v[0] ?? 0)} aria-label={`${g.short_name}每月存入试算`} />
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between" aria-live="polite">
            <span className="text-muted-foreground">
              {g.pace.source === "observed" ? "近 3 个月实际" : "你的计划"} {money(g.pace.v_minor, "CNY", { whole: true })}/月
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
            买入后月供 <span className="num font-medium text-foreground">{money(monthlyLoan)}</span>（
            {g.loan_plan.map((l) => `${l.name} ${percent(l.annual_rate, 2)} ${l.term_months} 期`).join("，")}；利率为假设）
          </p>
        )}
        <Separator />
        <button
          type="button"
          className="-mx-1 flex min-h-9 items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-sm font-medium transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          <span className="flex items-center gap-2">
            <CircleHelp className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            为什么是「{tier.label}」{g.feasibility.levers.length > 0 && `· ${g.feasibility.levers.length} 个可调杠杆`}
          </span>
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
        {open && (
          <div className="flex flex-col gap-2 text-sm">
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              {g.feasibility.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            {g.feasibility.levers.map((l) => (
              <div key={l.key} className="rounded-md border px-3 py-2">
                <div className="font-medium">{l.title}</div>
                <div className="text-xs text-muted-foreground">{l.detail}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

export default function GoalsPage() {
  const { version } = useWorkspace();
  const goals = useGo(() => Planner.goals(), [version]);
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);

  if (goals.loading && !goals.data) {
    return (
      <div className="grid gap-4 lg:grid-cols-3" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[520px]" />
        ))}
      </div>
    );
  }
  if (goals.error || !goals.data) return <LoadError error={goals.error} onRetry={goals.reload} />;

  const s = goals.data;
  const sorted = [...s.goals].sort((a, b) => a.priority_rank - b.priority_rank);

  return (
    <div className="flex flex-col gap-4" data-testid="goals-page">
      <section className="flex flex-wrap items-center justify-between gap-4 border-y border-border py-4" data-testid="goals-surplus-strip">
        <div className="flex flex-col gap-1">
          <span className="text-sm text-muted-foreground">每月可支配结余（按优先级分给目标）</span>
          <span className="num text-3xl leading-tight font-semibold tracking-tight">{money(s.profile.surplus_minor)}</span>
          <span className="num text-xs text-muted-foreground">
            收入 {money(s.profile.income_minor, "CNY", { whole: true })} − 支出 {money(s.profile.expense_minor, "CNY", { whole: true })} − 月供{" "}
            {money(s.profile.debt_service_minor)} · {s.profile.income_basis}
          </span>
        </div>
        <div className="flex flex-col items-start gap-1.5 sm:items-end">
          {s.achieved.map((a) => (
            <span key={a.goal_id} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Trophy className="size-3.5 text-positive" strokeWidth={1.75} aria-hidden />
              已达成：{a.name} {money(a.amount_minor, "CNY", { whole: true })} · {a.achieved_at} · 转成设备资产
            </span>
          ))}
        </div>
      </section>

      {/* 多目标统筹（Coordinate）：直接调用 PlannerEnvelope.coordinate */}
      <CoordinatePanel goals={sorted} profile={s.profile} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Section
          title="每月需存 vs 现在速度"
          icon={Coins}
          description="深条 = 按期达成每月要存（不假设收益），蓝条 = 现在的速度；下方合计对照每月可支配结余"
          action={
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setDrill({
                  title: "每月需存 vs 现在速度",
                  subtitle: "收入、支出与月供构成",
                  body: (
                    <div className="grid gap-2 text-sm">
                      {sorted.map((g) => (
                        <div key={g.goal_id} className="flex justify-between gap-4">
                          <span>{g.short_name}</span>
                          <span className="num">
                            需存 {money(g.required_monthly.pmt_minor)} · 速度 {money(g.pace.v_minor + g.progress.auto_inflow_minor)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ),
                  evidence: (
                    <p className="text-xs text-muted-foreground">
                      Planner.Goals.profile · {s.profile.income_basis} · {s.profile.expense_basis}
                    </p>
                  ),
                })
              }
            >
              看明细
            </Button>
          }
        >
          <RequiredVsPace goals={sorted} surplus={s.profile.surplus_minor} />
        </Section>
        <Section
          title="到位日 vs 预计达成"
          icon={CalendarRange}
          description="按现在速度推算的达成日，对照资金必须到位的那天；连线越长偏得越多"
          action={
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setDrill({
                  title: "到位日 vs 预计达成",
                  subtitle: "目标资金到位计划与里程碑",
                  body: (
                    <div className="divide-y">
                      {sorted.map((g) => (
                        <div key={g.goal_id} className="grid gap-1 py-2 text-sm">
                          <div className="flex justify-between">
                            <span>{g.short_name}</span>
                            <span className="num">{g.projected_date ?? "达不成"}</span>
                          </div>
                          <span className="text-xs text-muted-foreground">
                            到位日 {g.funds_needed_by} · {g.required_monthly.n} 期 · {g.feasibility.label}
                          </span>
                        </div>
                      ))}
                    </div>
                  ),
                  evidence: (
                    <p className="text-xs text-muted-foreground">
                      Planner.Simulate · 当前速度来自 {sorted[0]?.pace.source ?? "未知"}
                    </p>
                  ),
                })
              }
            >
              看明细
            </Button>
          }
        >
          <DeadlineTimeline goals={sorted} asOf={s.meta.as_of.slice(0, 10)} />
        </Section>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card" data-testid="goals-grid">
        <div className="-mr-px -mb-px grid lg:grid-cols-2 2xl:grid-cols-3">
          {sorted.map((g) => (
            <GoalCard key={g.goal_id} g={g} asOf={s.meta.as_of.slice(0, 10)} />
          ))}
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        单目标试算与多目标统筹均为 Go 实时只读计算，不落库；规划收益只是假设，所需年化 &gt; 8% 一律不靠收益救。
      </p>

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>
    </div>
  );
}
