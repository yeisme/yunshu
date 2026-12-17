import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  CalendarRange,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  Coins,
  Ellipsis,
  Landmark,
  Layers,
  PenLine,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Compass,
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
  type EnvelopeCoordinateResult,
  type Goal,
  type GoalSnapshot,
  type Profile,
  type SimulateResult,
} from "@/mygo";
import { invalidateQueryCache, useGo, useWorkspace } from "@/lib/go";
import { useIsMobile } from "@/lib/use-mobile";
import { ICONS } from "@/lib/icons";
import { daysBetween, money, percent } from "@/lib/format";
import { usePageAnchors, type PageAnchorItem } from "@/lib/page-anchors";
import {
  EVENT_OPEN_GOALS_TIMELINE,
  GOALS_TAB_STORAGE_KEY,
  TIMELINE_BUCKET_META,
  TIMELINE_BUCKET_ORDER,
  type TimelineBucketId,
} from "@/lib/timeline-events";
import { EVENT_OPEN_CREATE_GOAL } from "@/components/yunshu/FloatingQuickDock";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { GoalProgressRing, type RingTone } from "@/components/yunshu/GoalProgressRing";
import { clampWithRubber, estimateVelocity, projectRelease } from "@/lib/motion/physics";
import { readMotionMode } from "@/lib/motion/use-motion";
import { formatUserError, LoadError } from "@/components/yunshu/EmptyState";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { RubberStamp } from "@/components/yunshu/motion/MotionPrimitives";
import { Section } from "@/components/yunshu/Section";
import { RequiredVsPace, DeadlineTimeline } from "@/components/yunshu/charts/GoalCharts";
import { SvgPaceCurve } from "@/components/yunshu/charts/InteractiveSvgPrimitives";
import { PlanningTimelineView } from "@/components/yunshu/timeline";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { YunshuIcon } from "@/components/yunshu/YunshuIcon";
import {
  GoalArchiveDialog,
  GoalFormDialog,
  PlanningBaselineDialog,
  goalStatusLabel,
  isGoalArchivedStatus,
  useGoalSnapshots,
} from "@/components/yunshu/goal";
import { GoalVisionCover, useGoalVision } from "@/components/yunshu/goal/GoalVisionCover";
import { cn } from "@/lib/utils";

type GoalsTab = "planner" | "timeline";

const GOALS_TABS: readonly { id: GoalsTab; label: string }[] = [
  { id: "planner", label: "目标规划" },
  { id: "timeline", label: "推进时间轴" },
];

function todayShanghaiYmd(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  }
}

const TIER: Record<string, { label: string; tone: RingTone; cls: string }> = {
  easy: { label: "轻松达成", tone: "positive", cls: "bg-positive-bg text-positive" },
  adjust: { label: "需调整", tone: "warning", cls: "bg-[var(--state-warning-bg)] text-warning" },
  unreal: { label: "不现实", tone: "negative", cls: "bg-negative-bg text-negative" },
  insufficient_data: { label: "数据不足", tone: "neutral", cls: "bg-muted text-muted-foreground" },
};
const CAT_ICON = {
  emergency: ICONS.goal.emergency,
  travel: ICONS.goal.travel,
  housing: ICONS.goal.home,
  home: ICONS.goal.home,
  education: ICONS.goal.education,
  retirement: ICONS.goal.retirement,
  gadget: ICONS.goal.gadget,
  vehicle: ICONS.goal.car,
  car: ICONS.goal.car,
  health: ICONS.goal.health,
  wedding: ICONS.goal.wedding,
  investment: ICONS.goal.investment,
  career: ICONS.goal.career,
} as const;

/** 手机（< md）滑杆：根容器 40px 高（整条都能按住拖），拇指 24px；桌面沿用 16px 拇指 */
const SLIDER_TOUCH = "max-md:h-10 max-md:[&_[data-slot=slider-thumb]]:size-6";

/**
 * 手机上「三栏统计」改成「左 标签+注脚 / 右 数值」的行（iOS 设置列表式）：
 * 窄栏三等分后日期被拆成 2027-01-/10、注脚被拆成「不假设收/益」；一行一项后全部完整可读。桌面仍是 3 列居中。
 */
const STAT_ROW = "max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-center max-md:gap-x-3 max-md:gap-y-0.5 max-md:py-2.5";
const STAT_LABEL = "max-md:col-start-1 max-md:row-start-1 max-md:justify-start";
const STAT_VALUE = "max-md:col-start-2 max-md:row-span-2 max-md:row-start-1 max-md:text-right max-md:whitespace-nowrap";
const STAT_NOTE = "max-md:col-start-1 max-md:row-start-2";

const lateText = (m: number | null | undefined) =>
  m == null ? "达不成" : m <= 0 ? `早 ${Math.max(1, Math.round(-m * 30.4375))} 天` : `晚 ${m.toFixed(1)} 个月`;

function plannerGoalToSnapshot(g: Goal, persisted?: GoalSnapshot): GoalSnapshot {
  if (persisted) return persisted;
  return {
    goal_id: g.goal_id,
    name: g.name,
    currency: g.currency || "CNY",
    target_date: g.target_date,
    funds_needed_by: g.funds_needed_by,
    funds_needed_reason: g.lead_reason || null,
    target_amount_minor: g.target_amount_minor ?? g.progress.need_minor ?? null,
    priority_rank: g.priority_rank,
    status: g.status || "active",
    source_id: null,
    revision: g.revision ?? 1,
    updated_at: null,
  };
}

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

export type CoordinateSummaryViewState =
  | { status: "ready"; data: CoordinateResult }
  | { status: "empty"; reason: string }
  | { status: "error"; error: string };

const DEFAULT_COORDINATE_EMPTY_REASON =
  "当前暂缺足够的月度收支基线或可分配结余，向右拖动月结余试算滑杆或补充收支基线后即可查看贷款月供与多目标冲突推演。";

/** 将 PlannerEnvelope.coordinate 响应映射为可稳定渲染的三态视图，杜绝 state:"empty" 卡在无限骨架屏。 */
export function resolveCoordinateEnvelopeState(
  env: EnvelopeCoordinateResult | null | undefined,
): CoordinateSummaryViewState {
  if (!env) {
    return { status: "empty", reason: DEFAULT_COORDINATE_EMPTY_REASON };
  }
  if (env.error) {
    return {
      status: "error",
      error: formatUserError(env.error.message, "多目标统筹试算").inlineText,
    };
  }
  if (env.state === "empty" || !env.data || env.data.state === "empty") {
    const reasons = env.data?.feasibility?.reasons?.filter((r) => r.trim().length > 0) ?? [];
    const warnings = (env.warnings ?? []).filter((w) => /[\u4e00-\u9fff]/.test(w));
    const reason =
      reasons.join("；") ||
      warnings.join("；") ||
      DEFAULT_COORDINATE_EMPTY_REASON;
    return { status: "empty", reason };
  }
  return { status: "ready", data: env.data };
}

/**
 * 多目标共享资金池统筹面板（接入 PlannerEnvelope.coordinate，只读试算）：
 * 支持优先级上移/下移、启用开关、可支配结余试算，实时展示买房/买车月供联动、DTI、应急金与目标冲突延迟。
 */
function CoordinatePanel({ goals, profile }: { goals: Goal[]; profile: Profile }) {
  const goalSignature = useMemo(
    () =>
      goals
        .map((g) => `${g.goal_id}:${g.target_amount_minor ?? g.progress.need_minor}:${g.progress.saved_minor}`)
        .join("|"),
    [goals],
  );
  const initialOrder = useMemo(
    () => [...goals].sort((a, b) => a.priority_rank - b.priority_rank).map((g) => g.goal_id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [goalSignature],
  );
  const [order, setOrder] = useState<string[]>(initialOrder);
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(goals.map((g) => [g.goal_id, true])),
  );
  const [surplusDeltaYuan, setSurplusDeltaYuan] = useState(0);
  const [coordState, setCoordState] = useState<
    { status: "loading" } | CoordinateSummaryViewState
  >({ status: "loading" });

  useEffect(() => {
    setOrder(initialOrder);
    setEnabled(Object.fromEntries(initialOrder.map((id) => [id, true])));
    setSurplusDeltaYuan(0);
  }, [goalSignature, initialOrder]);

  const goalById = useMemo(() => new Map(goals.map((g) => [g.goal_id, g])), [goals]);
  const effectiveIncomeMinor = Math.max(0, profile.income_minor + Math.round(surplusDeltaYuan * 100));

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
          pace_minor: 0,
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
          setCoordState(resolveCoordinateEnvelopeState(env));
        },
        (e: unknown) => {
          if (!alive) return;
          setCoordState({
            status: "error",
            error: formatUserError(e, "多目标统筹试算").inlineText,
          });
        },
      );
    }, 80);

    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [order, enabled, effectiveIncomeMinor, goalById, profile.expense_minor, profile.debt_service_minor]);

  const result = coordState.status === "ready" ? coordState.data : null;
  const coordErr = coordState.status === "error" ? coordState.error : null;
  const coordEmptyReason = coordState.status === "empty" ? coordState.reason : null;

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
      anchorId="goals-coordinate"
      title="多目标统筹"
      icon={Layers}
      description="按优先级规划每月结余的去向；试着调整顺位、启停某项计划，或改变月结余，看看买房、买车与远行各自何时水到渠成。"
      action={
        <div className="flex items-center gap-2">
          {tier && (
            <span className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium", tier.cls)}>
              {tier.label}
            </span>
          )}
          <Button size="sm" variant="ghost" className="max-md:h-10" onClick={reset} aria-label="重置多目标统筹试算">
            <RotateCcw className="size-3.5" aria-hidden="true" />
            重置
          </Button>
        </div>
      }
      contentClassName="flex flex-col gap-4"
    >
      <div className="grid gap-4 lg:grid-cols-5" data-testid="coordinate-panel">
        <div className="flex flex-col gap-3 lg:col-span-3">
          {/* 左栏是「可调的输入」：不再套框，滑杆 + 发丝线列表直接落在卡片面上 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <label htmlFor="coord-surplus-slider" className="font-medium text-foreground">
                月可支配结余试算调整
              </label>
              <span className="num font-semibold" data-testid="coord-surplus-val">
                {surplusDeltaYuan === 0
                  ? profile.baseline_source === "insufficient_data"
                    ? "当前未设置收入基线（向右滑动试算）"
                    : `当前基准（池余 ${money(poolAfterLoans, "CNY", { whole: true })}/月）`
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
              className={SLIDER_TOUCH}
            />
            <div className="num flex justify-between text-[11px] text-muted-foreground">
              <span>−¥5,000/月</span>
              <span>基准 ¥0</span>
              <span>+¥15,000/月</span>
            </div>
          </div>

          <ul className="divide-y divide-border border-y border-border" data-testid="coord-priority-list">
            {order.map((id, idx) => {
              const g = goalById.get(id);
              if (!g) return null;
              const isOn = enabled[id] !== false;
              const alloc = allocById.get(id);
              const delay = alloc?.delay_months;
              return (
                <li
                  key={id}
                  className={cn(
                    "flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm",
                    // 手机：A/B 两个分组用 display:contents 摊平成同一张网格，勾选、序号、名称、↑↓ 在首行，需求与预计日期缩进在下面
                    "max-md:grid max-md:grid-cols-[auto_auto_minmax(0,1fr)_auto] max-md:items-center max-md:gap-x-2.5 max-md:gap-y-0.5 max-md:py-3",
                    !isOn && "opacity-60",
                  )}
                >
                  <div className="flex min-w-0 items-center gap-2.5 max-md:contents">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isOn}
                      aria-label={`启用目标 ${g.short_name}`}
                      onClick={() => setEnabled((prev) => ({ ...prev, [id]: !isOn }))}
                      className={cn(
                        "grid size-4 shrink-0 place-items-center rounded border transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        // 手机：16px 视觉框不变，触控热区用伪元素外扩到 40×40（WCAG 2.5.8 ≥24px，拇指好按）
                        "max-md:relative max-md:after:absolute max-md:after:-inset-3 max-md:after:content-['']",
                        isOn ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40 bg-background",
                      )}
                    >
                      {isOn && <Check className="size-3" strokeWidth={2.5} aria-hidden="true" />}
                    </button>
                    <span className="num grid size-5 shrink-0 place-items-center rounded bg-muted text-xs font-semibold">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 max-md:contents">
                      <div className="truncate font-medium max-md:col-start-3 max-md:row-start-1">{g.name}</div>
                      <div className="num text-xs text-muted-foreground max-md:col-span-2 max-md:col-start-3 max-md:row-start-2">
                        {isOn && alloc ? (
                          <>
                            需求 {money(alloc.requested_minor, "CNY", { whole: true })}/月 · 分得{" "}
                            <strong className="font-medium text-foreground">
                              {money(alloc.allocated_minor, "CNY", { whole: true })}
                            </strong>
                            /月
                            {alloc.shortfall_minor > 0 && (
                              <span className="ml-1.5 text-negative max-md:ml-0 max-md:block">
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
                  <div className="flex shrink-0 items-center gap-2 max-md:contents">
                    {isOn && alloc && (
                      <div className="num text-right text-xs max-md:col-span-2 max-md:col-start-3 max-md:row-start-3 max-md:flex max-md:flex-wrap max-md:gap-x-2 max-md:text-left">
                        <div className="font-medium">{alloc.projected_date ?? "暂达不成"}</div>
                        <div className={cn(delay != null && delay > 0 ? "text-negative" : "text-positive")}>
                          {delay == null ? "缺口过大" : delay === 0 ? "按期" : `延后 ${delay.toFixed(1)} 月`}
                        </div>
                      </div>
                    )}
                    <div className="flex items-center gap-1 max-md:col-start-4 max-md:row-start-1 max-md:gap-1.5">
                      <Button
                        size="icon-xs"
                        variant="outline"
                        className="max-md:size-9"
                        disabled={idx === 0}
                        aria-label={`将 ${g.short_name} 优先级上移`}
                        data-testid={`coord-up-${id}`}
                        onClick={() => move(idx, -1)}
                      >
                        <ArrowUp className="size-3.5 max-md:size-4" aria-hidden="true" />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="outline"
                        className="max-md:size-9"
                        disabled={idx === order.length - 1}
                        aria-label={`将 ${g.short_name} 优先级下移`}
                        data-testid={`coord-down-${id}`}
                        onClick={() => move(idx, 1)}
                      >
                        <ArrowDown className="size-3.5 max-md:size-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        <div
          className="flex flex-col gap-3 rounded-lg bg-muted p-4 lg:col-span-2"
          aria-live="polite"
          aria-atomic="false"
          data-testid="coordinate-summary"
        >
          {coordErr ? (
            <p className="text-xs text-negative" role="alert">
              {coordErr}
            </p>
          ) : coordEmptyReason ? (
            <div
              role="status"
              data-testid="coordinate-empty-state"
              className="flex flex-col gap-2.5"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <SlidersHorizontal className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                <span>暂缺多目标统筹基线</span>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{coordEmptyReason}</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2.5 text-[11px] text-muted-foreground">
                <span className="num">已勾选 {order.filter((id) => enabled[id] !== false).length} / {order.length} 项目标</span>
                <span className="num">当前试算池余 {money(poolAfterLoans, "CNY", { whole: true })}/月</span>
              </div>
            </div>
          ) : !result ? (
            <Skeleton className="h-36 bg-background/70" />
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 max-md:flex-wrap max-md:gap-y-1">
                <span className="flex items-center gap-1.5 text-sm font-semibold max-md:whitespace-nowrap">
                  <Landmark className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  贷款月供与健康联动
                </span>
                <span className="num text-xs text-muted-foreground">
                  新增月供 <strong className="font-semibold text-foreground">{money(result.loan_impact.total_payment_minor)}</strong>
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 border-t border-border pt-3 text-xs">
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
                <div className="border-l border-border pl-3">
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
                <ul className="divide-y divide-border border-y border-border text-xs">
                  {result.loan_impact.loans.map((loan) => (
                    <li key={`${loan.goal_id}-${loan.loan_name}`} className="flex items-center justify-between gap-2 py-2">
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
                <div className="flex flex-col gap-1.5 rounded-md bg-[var(--state-warning-bg)] px-3 py-2.5 text-xs text-warning">
                  <span className="flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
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

function GoalCard({
  g,
  asOf,
  achievedAt,
  dataset,
  highlighted = false,
  onSelect,
  onEdit,
  onArchive,
}: {
  g: Goal;
  asOf: string;
  achievedAt?: string;
  dataset?: string;
  highlighted?: boolean;
  onSelect?: () => void;
  onEdit: () => void;
  onArchive: () => void;
}) {
  const tier = TIER[g.feasibility.tier] ?? TIER.insufficient_data!;
  const Icon = CAT_ICON[g.category as keyof typeof CAT_ICON] ?? Target;
  const p = g.progress;
  const achieved = p.pct >= 1;
  const [seenIncomplete, setSeenIncomplete] = useState(p.pct < 1);
  useEffect(() => {
    if (p.pct < 1) setSeenIncomplete(true);
  }, [p.pct]);
  const goalCurrency = g.currency || "CNY";
  const hasTargetAmount = g.target_amount_minor != null;
  const daysLeft = daysBetween(asOf, g.funds_needed_by);
  const initialTop = Math.max(g.required_monthly.pmt_minor * 2, g.pace.v_minor * 2, 100000);
  const [pace, setPace] = useState(g.pace.v_minor);
  useEffect(() => {
    setPace(g.pace.v_minor);
  }, [g.pace.v_minor]);
  const top = Math.max(initialTop, pace);
  const sim = useSimulate(g.goal_id, pace);
  const [open, setOpen] = useState(false);
  const monthlyLoan = g.loan_plan.reduce((s, l) => s + l.payment_minor, 0);
  const vision = useGoalVision(dataset, g.goal_id);

  const targetMinorForCurve = hasTargetAmount
    ? (g.target_amount_minor ?? p.need_minor)
    : 0;
  const monthsRemainingForCurve =
    hasTargetAmount && g.required_monthly.n > 0 && daysLeft > 0
      ? g.required_monthly.n
      : 0;
  const matchRequiredPace = Math.max(0, g.required_monthly.pmt_minor - p.auto_inflow_minor);
  const safePace = Number.isSafeInteger(pace) ? pace : 0;
  const safeBaselinePace = Number.isSafeInteger(g.pace.v_minor) ? g.pace.v_minor : 0;
  const safeSimulatedTotal = Number.isSafeInteger(safePace + p.auto_inflow_minor)
    ? safePace + p.auto_inflow_minor
    : safePace;

  return (
    <article
      onClick={() => onSelect?.()}
      data-selected={highlighted ? "true" : undefined}
      className={cn(
        "ys-goal-stage-card flex flex-col gap-4 p-6 transition-all max-md:p-4",
        onSelect && "cursor-pointer",
        highlighted && "ys-selected-row ring-2 ring-primary/50",
      )}
      data-testid={`goal-card-${g.goal_id}`}
    >
      <GoalVisionCover dataset={dataset} goalId={g.goal_id} goalName={g.name} category={g.category} />
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5 text-base font-semibold">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted">
            <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <span className="flex min-w-0 flex-col">
            {/* 手机：目标名宁可折成两行也不截断成「春节前出游 · 2 人 7…」 */}
            <span className="truncate max-md:line-clamp-2 max-md:whitespace-normal">{g.name}</span>
            {vision.motto && (
              <span
                className="truncate text-xs font-normal text-foreground/80 max-md:whitespace-normal"
                data-testid={`goal-card-motto-${g.goal_id}`}
              >
                {vision.motto}
              </span>
            )}
            <span className="text-xs font-normal text-muted-foreground">
              {!achieved && <span className="md:hidden">优先级 #{g.priority_rank} · </span>}
              {g.date_flexibility === "fixed" ? "时间固定" : `最多可顺延 ${g.max_delay_months} 个月`}
            </span>
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {g.status && g.status !== "active" && (
            <Badge variant="outline" className="h-6 rounded-full px-2 text-xs font-normal text-muted-foreground">
              {goalStatusLabel(g.status)}
            </Badge>
          )}
          <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-xs font-medium", tier.cls)}>
            {tier.label}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="max-md:size-10 max-md:px-0"
                aria-label={`操作目标 ${g.name}`}
                data-testid={`goal-card-actions-${g.goal_id}`}
              >
                <Ellipsis className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                data-testid={`goal-card-edit-${g.goal_id}`}
                onSelect={onEdit}
              >
                <PenLine className="size-3.5" aria-hidden="true" />
                编辑目标
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                data-testid={`goal-card-archive-${g.goal_id}`}
                onSelect={onArchive}
              >
                <Archive className="size-3.5" aria-hidden="true" />
                归档目标
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <GoalProgressRing pct={p.pct} paidPct={p.need_minor ? p.paid_minor / p.need_minor : 0} tone={tier.tone} sublabel="已完成" />
          <div className="grid flex-1 grid-cols-2 gap-x-3 gap-y-1 text-sm">
            <span className="text-muted-foreground">资金需求</span>
            <MoneyCell minor={hasTargetAmount ? p.need_minor : null} currency={goalCurrency} whole className="font-medium" />
            <span className="text-muted-foreground">已存 + 已付</span>
            <MoneyCell minor={p.total_minor} currency={goalCurrency} whole />
            <span className="text-muted-foreground">还差</span>
            <MoneyCell minor={hasTargetAmount ? p.remain_minor : null} currency={goalCurrency} whole className="font-medium" />
            {p.auto_inflow_minor > 0 && (
              <>
                <span className="text-muted-foreground">公积金自动</span>
                <span className="num text-right">{money(p.auto_inflow_minor, goalCurrency, { whole: true })}/月</span>
              </>
            )}
          </div>
        </div>
        {g.fx_missing && (
          <p className="rounded-md bg-warning-bg px-2.5 py-1.5 text-xs text-warning">
            部分关联外币资产缺少有效汇率快照，暂未计入已存进度。
          </p>
        )}
        <div
          data-testid={`goal-pass-${g.goal_id}`}
          style={{ "--split-at": `${Math.min(1, Math.max(0, p.pct)) * 100}%` } as CSSProperties}
          className="ys-pass grid grid-cols-1 items-center divide-y divide-border px-3.5 py-1 md:grid-cols-[repeat(3,minmax(0,1fr))_4.5rem] md:divide-y-0 md:px-0 md:py-3 md:text-center"
        >
          <div className={cn(STAT_ROW, "md:px-2")}>
            <div className={cn("flex items-center justify-center gap-1 text-xs text-muted-foreground", STAT_LABEL)}>
              <Timer className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              还剩
            </div>
            <div className={cn("num text-base font-semibold", STAT_VALUE)}>{daysLeft} 天</div>
            <div className={cn("num text-xs text-muted-foreground", STAT_NOTE)}>到位 {g.funds_needed_by}</div>
          </div>
          <div className={cn(STAT_ROW, "relative md:px-2")}>
            <span aria-hidden="true" className="ys-perf-v absolute inset-y-0 left-0 hidden md:block" />
            <div className={cn("flex items-center justify-center gap-1 text-xs text-muted-foreground", STAT_LABEL)}>
              <Target className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              每月需存
            </div>
            <div className={cn("num text-base font-semibold", STAT_VALUE)}>
              {hasTargetAmount ? money(g.required_monthly.pmt_minor, goalCurrency, { whole: true }) : "—"}
            </div>
            <div className={cn("text-xs text-muted-foreground", STAT_NOTE)}>
              {hasTargetAmount ? `${g.required_monthly.n} 期 · 不假设收益` : "待设定目标金额"}
            </div>
          </div>
          <div className={cn(STAT_ROW, "relative md:px-2")}>
            <span aria-hidden="true" className="ys-perf-v absolute inset-y-0 left-0 hidden md:block" />
            <div className={cn("flex items-center justify-center gap-1 text-xs text-muted-foreground", STAT_LABEL)}>
              <CalendarClock className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              按现在速度
            </div>
            <div className={cn("num text-base font-semibold", STAT_VALUE)}>{g.projected_date ?? "—"}</div>
            <div className={cn("text-xs", STAT_NOTE, (g.late_months ?? 1) > 0 ? "text-negative" : "text-positive")}>
              {hasTargetAmount ? lateText(g.late_months) : "金额待定"}
            </div>
          </div>
          <div className={cn("relative flex items-center justify-between gap-1 md:flex-col md:justify-center md:self-stretch", !achieved && "max-md:hidden")}>
            <span aria-hidden="true" className="ys-perf-v absolute inset-y-0 left-0 hidden md:block" />
            <div className="text-xs text-muted-foreground">
              优先级 <span className="num text-xl font-semibold text-foreground md:block">#{g.priority_rank}</span>
            </div>
            {achieved && (
              <RubberStamp
                label="已达成"
                arc={achievedAt?.slice(0, 10)}
                size={64}
                animate={seenIncomplete}
                data-testid={`goal-achieved-stamp-${g.goal_id}`}
              />
            )}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between text-sm">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <TrendingUp className="size-4" strokeWidth={1.75} aria-hidden="true" />
              试算：每月存
            </span>
            <span className="num font-medium">{money(safePace, goalCurrency, { whole: true })}</span>
          </div>
          <Slider
            value={[safePace]}
            min={0}
            max={top}
            step={5000}
            onValueChange={(v) => setPace(v[0] ?? 0)}
            aria-label={`${g.short_name}每月存入试算`}
            className={SLIDER_TOUCH}
          />
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`${g.short_name}快捷试算`}>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="max-md:min-h-9"
              disabled={!hasTargetAmount}
              data-testid={`goal-preset-match-${g.goal_id}`}
              onClick={() => setPace(matchRequiredPace)}
            >
              按需补齐
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="max-md:min-h-9"
              data-testid={`goal-preset-plus500-${g.goal_id}`}
              onClick={() => setPace((prev) => prev + 50000)}
            >
              +¥500
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="max-md:min-h-9"
              data-testid={`goal-preset-plus1000-${g.goal_id}`}
              onClick={() => setPace((prev) => prev + 100000)}
            >
              +¥1,000
            </Button>
          </div>
          <div className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:justify-between" aria-live="polite">
            <span className="text-muted-foreground">
              {g.pace.source === "observed" ? "真实流水分配" : "你的计划"}{" "}
              {money(safeBaselinePace, goalCurrency, { whole: true })}/月
            </span>
            {sim && (
              <span className={cn("num font-medium", sim.on_time ? "text-positive" : "text-negative")}>
                {sim.never ? "存不够" : `${sim.projected_date} · ${sim.on_time ? "按期" : lateText(sim.late_months)}`}
              </span>
            )}
          </div>
          <SvgPaceCurve
            targetMinor={targetMinorForCurve}
            savedMinor={Number.isSafeInteger(p.total_minor) ? p.total_minor : 0}
            requiredMonthlyMinor={Number.isSafeInteger(g.required_monthly.pmt_minor) ? g.required_monthly.pmt_minor : 0}
            simulatedMonthlyMinor={safeSimulatedTotal}
            monthsRemaining={monthsRemainingForCurve}
            deadlineLabel={g.funds_needed_by}
            formatAmount={(minor) => (Number.isSafeInteger(minor) ? money(minor, goalCurrency, { whole: true }) : "—")}
            ariaLabel={`${g.short_name} 储蓄节奏对比轨迹`}
            className="pt-1"
          />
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
          className="-mx-1 flex min-h-9 items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-sm font-medium transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          <span className="flex items-center gap-2">
            <CircleHelp className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            为什么是「{tier.label}」{g.feasibility.levers.length > 0 && `· ${g.feasibility.levers.length} 个可调杠杆`}
          </span>
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden="true" />
        </button>
        {open && (
          <div className="flex flex-col gap-2 text-sm">
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              {g.feasibility.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            {g.feasibility.levers.map((l) => (
              <div key={l.key} className="rounded-md bg-muted px-3 py-2">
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

export interface GoalStageCardPose {
  tx: number;
  ty: number;
  tz: number;
  rotY: number;
  scale: number;
  opacity: number;
  blurPx: number;
  zIndex: number;
}

/** 计算目标愿景舞台单卡 3D 姿态：桌面端扇形叠放，移动端 88% 宽卡 + 两侧露边横滑。 */
export function computeGoalStageCardPose(
  offset: number,
  isMobile: boolean,
  stageWidth = 360,
): GoalStageCardPose {
  const abs = Math.abs(offset);
  if (isMobile) {
    const clamped = Math.min(abs, 2.2);
    const step = Math.round(Math.max(244, Math.min(330, stageWidth * 0.86)));
    const tx = offset === 0 ? 0 : Number((offset * step).toFixed(1));
    const ty = clamped === 0 ? 0 : Number((Math.min(abs, 1.8) * 8).toFixed(1));
    const tz = clamped === 0 ? 0 : -Math.round(clamped * 44);
    const rotY = offset === 0 ? 0 : Number(Math.max(-12, Math.min(12, -offset * 9)).toFixed(2));
    const scale = Number(Math.max(0.86, 1 - Math.min(abs, 1.8) * 0.08).toFixed(4));
    const opacity = Number((abs <= 0.05 ? 1 : Math.max(0.28, 1 - Math.min(abs, 2) * 0.34)).toFixed(3));
    const blurPx = abs <= 0.65 ? 0 : Number(Math.min(1.4, (abs - 0.65) * 1.1).toFixed(2));
    return { tx, ty, tz, rotY, scale, opacity, blurPx, zIndex: 30 - Math.round(abs * 8) };
  }
  const tx = offset === 0 ? 0 : Number((offset * 124).toFixed(1));
  const ty = abs === 0 ? 0 : Number((abs * 8).toFixed(1));
  const tz = abs === 0 ? 0 : -Math.round(abs * 68);
  const rotY = offset === 0 ? 0 : Number((-offset * 7).toFixed(2));
  const scale = Number(Math.max(0.82, 1 - abs * 0.085).toFixed(4));
  const opacity = Number(Math.max(0.35, 1 - abs * 0.28).toFixed(3));
  const blurPx = abs <= 0.15 ? 0 : abs <= 1.2 ? 0.8 : 1.8;
  return { tx, ty, tz, rotY, scale, opacity, blurPx, zIndex: 30 - Math.round(abs * 8) };
}

/** 结合水平拖拽位移与末速度投射目标落点索引（单次手势按 ±1 翻页夹紧，避免宽卡快滑误过冲）。 */
export function resolveGoalSwipeTarget(
  startIdx: number,
  count: number,
  dragDeltaPx: number,
  velocityIndexPerSec: number,
  stepPx = 300,
): number {
  if (count <= 1) return 0;
  const safeStep = Math.max(120, stepPx);
  const rawIdx = startIdx - dragDeltaPx / safeStep;
  const projected = projectRelease(rawIdx, velocityIndexPerSec, 0.16);
  let target = Math.round(projected);
  if (Math.abs(dragDeltaPx) >= 42 || Math.abs(velocityIndexPerSec) >= 0.85) {
    const dir = Math.sign(Math.abs(dragDeltaPx) >= 42 ? -dragDeltaPx : velocityIndexPerSec);
    const next = startIdx + dir;
    target = dir > 0 ? Math.max(next, target) : Math.min(next, target);
  }
  const paged = Math.max(startIdx - 1, Math.min(startIdx + 1, target));
  return Math.max(0, Math.min(count - 1, paged));
}

/**
 * 目标悬浮 3D 愿景舞台（v2.4）：
 * 桌面端放大呈现当前聚焦目标并支持两侧露边点击/箭头/方向键切换；
 * 移动端升级为 88% 宽卡 3D 露边手势滑切（含橡皮筋阻尼与惯性落位）。
 */
export function GoalFloatingStage({
  goals,
  asOf,
  dataset,
  focusedGoalId,
  onFocusGoal,
  onEditGoal,
}: {
  goals: readonly Goal[];
  asOf: string;
  dataset?: string;
  focusedGoalId?: string | null;
  onFocusGoal: (goalId: string) => void;
  onEditGoal: (goal: Goal) => void;
}) {
  const isMobile = useIsMobile();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState(360);
  const [activeIdx, setActiveIdx] = useState(0);
  const [switchDir, setSwitchDir] = useState<"next" | "prev" | null>(null);
  const [switchSeq, setSwitchSeq] = useState(0);
  const [dragOffsetIdx, setDragOffsetIdx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    id: number;
    startX: number;
    startY: number;
    startIdx: number;
    stepPx: number;
    captured: boolean;
    samples: { t: number; x: number }[];
  } | null>(null);
  const suppressClickRef = useRef(false);
  const safeIdx = Math.min(activeIdx, Math.max(0, goals.length - 1));

  useEffect(() => {
    if (activeIdx >= goals.length && goals.length > 0) {
      setActiveIdx(goals.length - 1);
    }
  }, [activeIdx, goals.length]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const sync = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 0) setStageWidth(w);
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!focusedGoalId) return;
    const found = goals.findIndex((g) => g.goal_id === focusedGoalId);
    if (found >= 0 && found !== activeIdx) {
      setSwitchDir(found > activeIdx ? "next" : "prev");
      setSwitchSeq((s) => s + 1);
      setActiveIdx(found);
      setDragOffsetIdx(0);
    }
  }, [focusedGoalId, goals, activeIdx]);

  const activeGoal = goals[safeIdx];
  if (!activeGoal || goals.length < 2) return null;

  const goTo = (next: number) => {
    const clamped = Math.max(0, Math.min(goals.length - 1, next));
    if (clamped !== safeIdx) {
      setSwitchDir(clamped > safeIdx ? "next" : "prev");
      setSwitchSeq((s) => s + 1);
    }
    setActiveIdx(clamped);
    setDragOffsetIdx(0);
    const target = goals[clamped];
    if (target) onFocusGoal(target.goal_id);
  };

  const handleStageKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      goTo(safeIdx - 1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      goTo(safeIdx + 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      goTo(0);
    } else if (e.key === "End") {
      e.preventDefault();
      goTo(goals.length - 1);
    }
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea")) return;
    const stepPx = isMobile ? Math.max(244, Math.min(330, stageWidth * 0.86)) : 240;
    dragRef.current = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startIdx: safeIdx,
      stepPx,
      captured: false,
      samples: [{ t: e.timeStamp, x: safeIdx }],
    };
    suppressClickRef.current = false;
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.captured) {
      if (Math.abs(dx) <= 8 || Math.abs(dx) <= 1.2 * Math.abs(dy)) return;
      d.captured = true;
      suppressClickRef.current = true;
      setDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events in tests may not hold active capture
      }
    }
    const rawIdx = d.startIdx - dx / d.stepPx;
    const bounded =
      readMotionMode() === "reduced"
        ? Math.max(0, Math.min(goals.length - 1, rawIdx))
        : clampWithRubber(rawIdx, 0, goals.length - 1, 0.35);
    d.samples = d.samples.filter((s) => e.timeStamp - s.t <= 80);
    d.samples.push({ t: e.timeStamp, x: bounded });
    setDragOffsetIdx(bounded - d.startIdx);
  };

  const finishDrag = (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    dragRef.current = null;
    if (d.captured) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore capture release errors on detached pointers
      }
    }
    setDragging(false);
    if (!d.captured || cancelled) {
      setDragOffsetIdx(0);
      return;
    }
    const dx = e.clientX - d.startX;
    const velocity = estimateVelocity(d.samples, 80);
    const next = resolveGoalSwipeTarget(d.startIdx, goals.length, dx, velocity, d.stepPx);
    goTo(next);
  };

  const visualIndex = safeIdx + dragOffsetIdx;

  return (
    <section
      aria-label="核心目标悬浮舞台"
      data-testid="goals-floating-stage"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-foreground">愿景聚焦卡组</span>
          <span
            data-testid="goals-stage-counter"
            className="num rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
          >
            {safeIdx + 1} / {goals.length}
          </span>
        </div>
        <span className="text-xs text-muted-foreground">
          {isMobile ? "左右滑动切换目标，轻点按钮展开试算" : "点击两侧悬浮卡片或左右箭头切换，快速检视目标达成节奏"}
        </span>
      </div>

      <div
        ref={stageRef}
        role="region"
        aria-roledescription="carousel"
        aria-label="目标愿景轮播"
        tabIndex={0}
        data-mobile-scroll="goals-floating-stage"
        data-dragging={dragging ? "true" : undefined}
        onKeyDown={handleStageKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishDrag(e, false)}
        onPointerCancel={(e) => finishDrag(e, true)}
        className="ys-goal-stage relative min-h-[16.5rem] overflow-x-clip rounded-2xl py-2 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-[17.5rem]"
      >
        {goals.map((g, idx) => {
          const offset = idx - visualIndex;
          const abs = Math.abs(offset);
          if (abs > 2.2) return null;
          const isActive = idx === safeIdx;
          const isPeek = !isActive && abs <= 2.2;
          const tier = TIER[g.feasibility.tier] ?? TIER.insufficient_data!;
          const Icon = CAT_ICON[g.category as keyof typeof CAT_ICON] ?? Target;
          const p = g.progress;
          const currency = g.currency || "CNY";
          const hasTarget = g.target_amount_minor != null;
          const daysLeft = daysBetween(asOf, g.funds_needed_by);
          const pose = computeGoalStageCardPose(offset, isMobile, stageWidth);

          return (
            <div
              key={`${dataset ?? "real"}:stage:${g.goal_id}`}
              data-active={isActive ? "true" : "false"}
              data-peek={isPeek ? "true" : "false"}
              data-testid={isActive ? "goals-stage-active" : `goals-stage-peek-${g.goal_id}`}
              onClick={
                !isActive
                  ? () => {
                      if (suppressClickRef.current) {
                        suppressClickRef.current = false;
                        return;
                      }
                      goTo(idx);
                    }
                  : undefined
              }
              aria-hidden={!isActive || undefined}
              style={{
                transform: `translate3d(calc(-50% + ${pose.tx}px), ${pose.ty}px, ${pose.tz}px) rotateY(${pose.rotY}deg) scale(${pose.scale})`,
                opacity: pose.opacity,
                zIndex: pose.zIndex,
                filter: pose.blurPx > 0 ? `blur(${pose.blurPx}px)` : undefined,
              }}
              className={cn(
                "ys-goal-deck-card overflow-hidden p-6 max-md:p-4",
                isActive && switchDir === "next" && "ys-goal-arrive-next",
                isActive && switchDir === "prev" && "ys-goal-arrive-prev",
              )}
              data-switch-seq={isActive ? switchSeq : undefined}
            >
              {isActive && <span key={`gloss-${g.goal_id}`} className="ys-ticket-specular" aria-hidden="true" />}
              <div className="relative z-[1] flex h-full flex-col justify-between gap-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted">
                      <Icon className="size-5 text-foreground" strokeWidth={1.75} aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-base font-semibold tracking-tight text-foreground">{g.name}</div>
                      <div className="num mt-0.5 text-xs text-muted-foreground">
                        优先级 #{g.priority_rank} · 到位 {g.funds_needed_by} · 还剩 {daysLeft} 天
                      </div>
                    </div>
                  </div>
                  <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-xs font-medium", tier.cls)}>
                    {tier.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <GoalProgressRing
                      pct={p.pct}
                      paidPct={p.need_minor ? p.paid_minor / p.need_minor : 0}
                      tone={tier.tone}
                      sublabel="已达成"
                    />
                    <div className="grid grid-cols-2 gap-x-5 gap-y-1.5 text-sm">
                      <span className="text-muted-foreground">目标总额</span>
                      <MoneyCell minor={hasTarget ? p.need_minor : null} currency={currency} whole className="font-semibold" />
                      <span className="text-muted-foreground">累计已存</span>
                      <MoneyCell minor={p.total_minor} currency={currency} whole />
                      <span className="text-muted-foreground">每月需存</span>
                      <span className="num text-right font-medium text-foreground">
                        {hasTarget ? `${money(g.required_monthly.pmt_minor, currency, { whole: true })}/月` : "—"}
                      </span>
                    </div>
                  </div>

                  {isActive && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="goals-stage-locate"
                        onClick={() => {
                          onFocusGoal(g.goal_id);
                          const el = document.querySelector(`[data-testid="goal-card-${g.goal_id}"]`);
                          el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                        }}
                      >
                        展开试算卡片
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => onEditGoal(g)}
                      >
                        <PenLine className="size-3.5" aria-hidden="true" />
                        编辑
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        <button
          type="button"
          data-testid="goals-stage-prev"
          disabled={safeIdx <= 0}
          onClick={() => goTo(safeIdx - 1)}
          aria-label="上一张目标卡片"
          className="ys-deck-nav-btn left-1 sm:left-2"
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="goals-stage-next"
          disabled={safeIdx >= goals.length - 1}
          onClick={() => goTo(safeIdx + 1)}
          aria-label="下一张目标卡片"
          className="ys-deck-nav-btn right-1 sm:right-2"
        >
          <ChevronRight className="size-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex items-center justify-center gap-0.5" role="tablist" aria-label="切换聚焦目标">
        {goals.map((g, idx) => (
          <button
            key={g.goal_id}
            type="button"
            role="tab"
            aria-selected={idx === safeIdx}
            aria-label={`聚焦目标 ${g.name}`}
            onClick={() => goTo(idx)}
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-full px-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 max-md:min-w-10"
          >
            <span
              aria-hidden="true"
              className={cn(
                "block h-2 rounded-full transition-all",
                idx === safeIdx ? "w-6 bg-primary" : "w-2 bg-foreground/35 hover:bg-foreground/60",
              )}
            />
          </button>
        ))}
      </div>
    </section>
  );
}

function baselineSourceMeta(source: string | undefined): { label: string; cls: string } {
  switch (source) {
    case "manual":
      return { label: "手动规划基线", cls: "bg-info-bg text-info-text" };
    case "observed":
      return { label: "近 6 月真实流水", cls: "bg-positive-bg text-positive" };
    default:
      return { label: "待补充收入或设置基线", cls: "bg-muted text-muted-foreground" };
  }
}

export default function GoalsPage() {
  const { info, version } = useWorkspace();
  const [activeTab, setActiveTab] = useState<GoalsTab>(() => {
    try {
      if (typeof sessionStorage !== "undefined") {
        const req = sessionStorage.getItem(GOALS_TAB_STORAGE_KEY);
        if (req === "timeline" || req === "planner") return req;
      }
    } catch {
      // Ignore storage read errors
    }
    return "planner";
  });
  useEffect(() => {
    try {
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.removeItem(GOALS_TAB_STORAGE_KEY);
      }
    } catch {
      // Ignore storage cleanup errors
    }
  }, []);
  useEffect(() => {
    const onOpenTimeline = () => {
      setActiveTab("timeline");
      try {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.removeItem(GOALS_TAB_STORAGE_KEY);
        }
      } catch {
        // Ignore storage cleanup errors
      }
    };
    window.addEventListener(EVENT_OPEN_GOALS_TIMELINE, onOpenTimeline);
    return () => window.removeEventListener(EVENT_OPEN_GOALS_TIMELINE, onOpenTimeline);
  }, []);

  const tabRefs = useRef<Record<GoalsTab, HTMLButtonElement | null>>({
    planner: null,
    timeline: null,
  });

  const goals = useGo(() => Planner.goals(), [version], { cacheKey: "planner.goals" });
  const persisted = useGoalSnapshots(info?.dataset, version);
  const [drill, setDrill] = useState<{
    title: string;
    subtitle: string;
    headerLeading?: ReactNode;
    body: ReactNode;
    evidence?: ReactNode;
  } | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [editingGoal, setEditingGoal] = useState<GoalSnapshot | null>(null);
  const [archivingGoal, setArchivingGoal] = useState<GoalSnapshot | null>(null);
  const [baselineDialogOpen, setBaselineDialogOpen] = useState(false);
  const [liveMsg, setLiveMsg] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [highlightedGoalId, setHighlightedGoalId] = useState<string | null>(null);
  const [visibleTimelineBuckets, setVisibleTimelineBuckets] = useState<readonly TimelineBucketId[]>([]);

  useEffect(() => {
    const onOpenCreate = () => {
      setActiveTab("planner");
      setFormMode("create");
      setEditingGoal(null);
      setFormOpen(true);
    };
    window.addEventListener(EVENT_OPEN_CREATE_GOAL, onOpenCreate);
    return () => window.removeEventListener(EVENT_OPEN_CREATE_GOAL, onOpenCreate);
  }, []);

  useEffect(() => {
    const focusTimelineInput = (attemptsLeft: number) => {
      const input =
        document.querySelector<HTMLInputElement>('[data-testid="timeline-milestone-title-input"]') ??
        document.querySelector<HTMLInputElement>('[data-testid="timeline-task-add-input"]');
      if (input) {
        const reduced =
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        input.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
        input.focus();
        return;
      }
      if (attemptsLeft > 0 && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => focusTimelineInput(attemptsLeft - 1));
      }
    };
    const onOpenCreateTimelineTask = () => {
      setActiveTab("timeline");
      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => focusTimelineInput(3));
      }
    };
    window.addEventListener("yunshu:open-create-timeline-task", onOpenCreateTimelineTask);
    return () =>
      window.removeEventListener("yunshu:open-create-timeline-task", onOpenCreateTimelineTask);
  }, []);


  const persistedById = useMemo(
    () => new Map(persisted.items.map((g) => [g.goal_id, g])),
    [persisted.items],
  );

  const plannerGoals = goals.data?.goals ?? [];

  const allSnapshots = useMemo<GoalSnapshot[]>(() => {
    const out: GoalSnapshot[] = [];
    const seen = new Set<string>();
    for (const pg of plannerGoals) {
      const snap = plannerGoalToSnapshot(pg, persistedById.get(pg.goal_id));
      out.push(snap);
      seen.add(pg.goal_id);
    }
    for (const extra of persisted.items) {
      if (!seen.has(extra.goal_id)) out.push(extra);
    }
    return out;
  }, [plannerGoals, persistedById, persisted.items]);

  const effectiveGoals = plannerGoals;

  const hasGoalAnchorsData = Boolean(
    goals.data && !(goals.data.goals.length === 0 && goals.data.achieved.length === 0),
  );
  const hasActivePlannerGoals = useMemo(
    () =>
      (goals.data?.goals ?? []).some((g) => {
        return !isGoalArchivedStatus(g.status || "active");
      }),
    [goals.data?.goals],
  );
  const hasArchivedGoals = useMemo(
    () => allSnapshots.some((g) => isGoalArchivedStatus(g.status)),
    [allSnapshots],
  );

  const goalAnchors = useMemo<readonly PageAnchorItem[]>(() => {
    if (!hasGoalAnchorsData) return [];
    const list: PageAnchorItem[] = [{ id: "goals-surplus", label: "结余基线", icon: Coins }];
    if (hasActivePlannerGoals) {
      list.push({ id: "goals-coordinate", label: "多目标统筹", icon: Layers });
      list.push({ id: "goals-active", label: "进行中", icon: Target });
    }
    if (hasArchivedGoals) {
      list.push({ id: "goals-achieved", label: "已达成", icon: Trophy });
    }
    return list;
  }, [hasGoalAnchorsData, hasActivePlannerGoals, hasArchivedGoals]);

  const timelineAnchors = useMemo<readonly PageAnchorItem[]>(() => {
    if (visibleTimelineBuckets.length === 0) return [];
    const visibleSet = new Set(visibleTimelineBuckets);
    const list: PageAnchorItem[] = [{ id: "timeline-dashboard", label: "概览", icon: Compass }];
    const bucketIcons: Record<TimelineBucketId, typeof AlertTriangle> = {
      overdue: AlertTriangle,
      today_week: Timer,
      month: CalendarRange,
      upcoming: CalendarClock,
      archive: Archive,
    };
    for (const bucketId of TIMELINE_BUCKET_ORDER) {
      if (!visibleSet.has(bucketId)) continue;
      list.push({
        id: `timeline-bucket-${bucketId}`,
        label: TIMELINE_BUCKET_META[bucketId].shortLabel,
        icon: bucketIcons[bucketId],
      });
    }
    return list;
  }, [visibleTimelineBuckets]);

  usePageAnchors(activeTab === "planner" ? goalAnchors : timelineAnchors, `goals-${activeTab}`);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % GOALS_TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + GOALS_TABS.length) % GOALS_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = GOALS_TABS.length - 1;
    else return;
    e.preventDefault();
    const nextTab = GOALS_TABS[nextIdx]!.id;
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  const s = goals.data;
  const asOf = s?.meta.as_of.slice(0, 10) ?? info?.as_of?.slice(0, 10) ?? todayShanghaiYmd();
  const isRealEmpty = Boolean(s && s.goals.length === 0 && s.achieved.length === 0);
  const isInsufficientBaseline = Boolean(s && s.profile.baseline_source === "insufficient_data");
  const sourcePill = baselineSourceMeta(s?.profile.baseline_source);

  // 真实模式下 Planner.goals() 已直接返回 SQLite 中的全量目标与进度计算结果；
  const activePlannerGoals = useMemo(
    () =>
      effectiveGoals
        .filter((g) => !isGoalArchivedStatus(g.status || "active"))
        .sort((a, b) => a.priority_rank - b.priority_rank),
    [effectiveGoals],
  );

  const archivedPersistedGoals = useMemo(
    () => allSnapshots.filter((g) => isGoalArchivedStatus(g.status)),
    [allSnapshots],
  );

  const handleRefreshAll = () => {
    if (refreshing) return;
    setRefreshing(true);
    invalidateQueryCache();
    goals.reload();
    persisted.reload();
  };

  useEffect(() => {
    if (!refreshing || goals.loading) return;
    const timer = window.setTimeout(() => setRefreshing(false), 240);
    return () => window.clearTimeout(timer);
  }, [goals.loading, refreshing]);

  const openCreate = () => {
    setFormMode("create");
    setEditingGoal(null);
    setFormOpen(true);
  };

  const openEditSnapshot = (snap: GoalSnapshot) => {
    setFormMode("edit");
    setEditingGoal(snap);
    setFormOpen(true);
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-4 pb-[calc(5rem+env(safe-area-inset-bottom))]"
      data-testid="goals-page"
    >
      {/* 顶部发丝线 Tab 栏：挂载于 planner 专属 loading/error/empty 判断之上，确保跨模块直达推进时间轴始终可用 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border max-md:border-b-0 max-md:gap-0">
        <div
          role="tablist"
          aria-label="目标分区"
          data-testid="goals-tablist"
          className="-mb-px flex items-center gap-1 max-md:mb-0 max-md:w-full max-md:border-b max-md:border-border"
        >
          {GOALS_TABS.map((tab, idx) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                type="button"
                role="tab"
                id={`goals-tab-${tab.id}`}
                aria-selected={active}
                aria-controls={`goals-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                data-testid={`goals-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={cn(
                  "relative inline-flex min-h-10 items-center gap-2 border-b-2 px-3.5 text-sm transition-colors first:pl-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:-mb-px max-md:min-h-11",
                  active
                    ? "border-ring font-semibold text-foreground"
                    : "border-transparent font-medium text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {activeTab === "planner" && s && !isRealEmpty && (
          <div className="flex items-center gap-2 pb-1.5 max-md:pt-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 gap-1.5 text-xs text-muted-foreground transition-[color,opacity] duration-200 ease-out hover:text-foreground max-md:h-9"
              onClick={handleRefreshAll}
              disabled={refreshing}
              aria-busy={refreshing}
              data-testid="goals-refresh-btn"
            >
              <RotateCcw className={cn("size-3.5", refreshing && "ys-refreshing-icon")} strokeWidth={1.75} aria-hidden="true" />
              {refreshing ? "正在更新" : "刷新数据"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 text-xs text-muted-foreground hover:text-foreground max-md:h-9"
              onClick={() => setBaselineDialogOpen(true)}
              data-testid="goals-toolbar-baseline-btn"
            >
              <SlidersHorizontal className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              {isInsufficientBaseline ? "设置规划基线" : "调整基线"}
            </Button>
          </div>
        )}
      </div>

      {activeTab === "timeline" ? (
        <div
          role="tabpanel"
          id="goals-panel-timeline"
          aria-labelledby="goals-tab-timeline"
          data-testid="goals-panel-timeline"
          className="min-w-0"
        >
          <PlanningTimelineView
            goals={effectiveGoals}
            asOfYmd={asOf}
            dataset={info?.dataset}
            version={version}
            onVisibleBucketsChange={setVisibleTimelineBuckets}
          />
        </div>
      ) : (
        <div
          role="tabpanel"
          id="goals-panel-planner"
          aria-labelledby="goals-tab-planner"
          data-testid="goals-panel-planner"
          className="flex min-w-0 flex-col gap-4"
        >
          {goals.loading && !goals.data ? (
            <div className="grid gap-4 lg:grid-cols-3" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-[520px]" />
              ))}
            </div>
          ) : goals.error || !s ? (
            <LoadError error={goals.error} onRetry={goals.reload} />
          ) : (
            <>
              {/* 常驻 aria-live 行内播报区 */}
              <div aria-live="polite" aria-atomic="true" className={liveMsg ? undefined : "sr-only"}>
                {liveMsg && (
                  <div
                    role="status"
                    data-testid="goals-live-feedback"
                    className="flex items-center gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
                  >
                    <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
                    <span>{liveMsg}</span>
                  </div>
                )}
              </div>

              {isRealEmpty ? (
                <section
                  data-testid="goals-empty-state"
                  className="flex flex-col items-start justify-between gap-6 rounded-xl border border-border bg-card p-8 max-md:p-6"
                >
                  <div className="flex max-w-xl flex-col gap-2.5">
                    <span className={cn("inline-flex w-fit items-center rounded-full px-2.5 py-0.5 text-xs font-medium", sourcePill.cls)}>
                      {sourcePill.label}
                    </span>
                    <h2 className="text-xl font-semibold tracking-tight text-foreground">还没有设定人生目标</h2>
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      把心里的几件大事落成具体的金额与到位日——应急储备、一次远行或安顿一个家。添加目标后，云枢会结合近 6 个月真实流水或你设定的规划基线自动推算达成节奏。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      type="button"
                      size="sm"
                      className="max-md:h-10"
                      onClick={openCreate}
                      data-testid="goals-empty-create-btn"
                    >
                      <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      新建目标
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="max-md:h-10"
                      onClick={() => setBaselineDialogOpen(true)}
                      data-testid="goals-empty-baseline-btn"
                    >
                      <SlidersHorizontal className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      {s.profile.baseline_source === "manual" ? "调整基线" : "设置规划基线"}
                    </Button>
                  </div>
                </section>
              ) : (
                <>
                  {/* 结余摘要条：上边界复用工具行发丝线，只画底线 */}
                  <section id="goals-surplus" className="flex scroll-mt-28 flex-wrap items-end justify-between gap-4 border-b border-border pb-4 max-md:scroll-mt-24" data-testid="goals-surplus-strip">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm text-muted-foreground">每月可支配结余（用于奔赴各项生活目标）</span>
                        {(
                          <span
                            data-testid="goals-baseline-source-pill"
                            className={cn("inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium", sourcePill.cls)}
                          >
                            {sourcePill.label}
                          </span>
                        )}
                      </div>
                      {isInsufficientBaseline ? (
                        <div className="flex flex-wrap items-baseline gap-3">
                          <span className="num text-3xl leading-tight font-semibold tracking-tight text-muted-foreground" data-testid="goals-surplus-value">
                            —
                          </span>
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            className="max-md:min-h-9"
                            onClick={() => setBaselineDialogOpen(true)}
                            data-testid="goals-baseline-btn"
                          >
                            <SlidersHorizontal className="size-3" aria-hidden="true" />
                            设置规划基线
                          </Button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-baseline gap-3">
                          <span className="num text-3xl leading-tight font-semibold tracking-tight" data-testid="goals-surplus-value">
                            {money(s.profile.surplus_minor)}
                          </span>
                          {(
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              className="px-2 text-xs text-muted-foreground hover:text-foreground max-md:min-h-9"
                              onClick={() => setBaselineDialogOpen(true)}
                              data-testid="goals-baseline-btn"
                            >
                              <SlidersHorizontal className="size-3" aria-hidden="true" />
                              调整基线
                            </Button>
                          )}
                        </div>
                      )}
                      <span className="num text-xs text-muted-foreground">
                        {isInsufficientBaseline ? (
                          <>
                            待补充收入或设置基线 · {s.profile.income_basis} · {s.profile.expense_basis}
                            {s.profile.debt_service_minor > 0 ? ` · 月供 ${money(s.profile.debt_service_minor)}` : ""}
                          </>
                        ) : (
                          <>
                            收入 {money(s.profile.income_minor, "CNY", { whole: true })} − 支出 {money(s.profile.expense_minor, "CNY", { whole: true })} − 月供{" "}
                            {money(s.profile.debt_service_minor)} · {s.profile.income_basis}
                            {s.profile.baseline_note ? ` · ${s.profile.baseline_note}` : ""}
                          </>
                        )}
                      </span>
                    </div>
                    <div className="flex flex-col items-start gap-1.5 sm:items-end">
                      {s.achieved.map((a) => (
                        <span key={a.goal_id} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Trophy className="size-3.5 text-positive" strokeWidth={1.75} aria-hidden="true" />
                          已达成：{a.name} {money(a.amount_minor, "CNY", { whole: true })} · {a.achieved_at}
                          {a.note ? ` · ${a.note}` : a.converted_asset_id ? " · 已转入资产" : ""}
                        </span>
                      ))}
                    </div>
                  </section>

                  {activePlannerGoals.length > 0 ? (
                    <>
                      {/* 多目标统筹：只读本地试算 */}
                      <CoordinatePanel goals={activePlannerGoals} profile={s.profile} />

                      <div className="grid gap-4 lg:grid-cols-2">
                        <Section
                          title="每月需存 vs 现在速度"
                          icon={Coins}
                          description="深条为按期达成每月需存，蓝条为当前速度；下方合计对照每月可支配结余"
                          action={
                            <Button
                              size="sm"
                              variant="ghost"
                              className="max-md:h-10"
                              onClick={() =>
                                setDrill({
                                  title: "每月需存 vs 现在速度",
                                  subtitle: "收入、支出与月供构成",
                                  headerLeading: <YunshuIcon icon={Coins} tone="accent" size="lg" decorative />,
                                  body: (
                                    <div className="grid gap-2 text-sm">
                                      {activePlannerGoals.map((g) => (
                                        <div key={g.goal_id} className="flex justify-between gap-4">
                                          <span>{g.short_name}</span>
                                          <span className="num">
                                            需存 {money(g.required_monthly.pmt_minor, g.currency || "CNY")} · 速度{" "}
                                            {money(g.pace.v_minor + g.progress.auto_inflow_minor, g.currency || "CNY")}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  ),
                                  evidence: (
                                    <p className="text-xs text-muted-foreground">
                                      规划收支口径 · {s.profile.income_basis} · {s.profile.expense_basis}
                                    </p>
                                  ),
                                })
                              }
                            >
                              看明细
                            </Button>
                          }
                        >
                          <RequiredVsPace
                            goals={activePlannerGoals}
                            surplus={s.profile.surplus_minor}
                            highlightedGoalId={highlightedGoalId}
                            onHoverGoal={setHighlightedGoalId}
                          />
                        </Section>
                        <Section
                          title="到位日 vs 预计达成"
                          icon={CalendarRange}
                          description="按当前速度推算的达成日，对照资金到位日；连线越长偏差越大"
                          action={
                            <Button
                              size="sm"
                              variant="ghost"
                              className="max-md:h-10"
                              onClick={() =>
                                setDrill({
                                  title: "到位日 vs 预计达成",
                                  subtitle: "目标资金到位计划与里程碑",
                                  headerLeading: <YunshuIcon icon={CalendarRange} tone="info" size="lg" decorative />,
                                  body: (
                                    <div className="divide-y">
                                      {activePlannerGoals.map((g) => (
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
                                      储蓄进度测算 · 当前速度来自{" "}
                                      {activePlannerGoals[0]?.pace.source === "observed" ? "真实流水分配" : "手动计划"}
                                    </p>
                                  ),
                                })
                              }
                            >
                              看明细
                            </Button>
                          }
                        >
                          <DeadlineTimeline
                            goals={activePlannerGoals}
                            asOf={asOf}
                            highlightedGoalId={highlightedGoalId}
                            onHoverGoal={setHighlightedGoalId}
                          />
                        </Section>
                      </div>

                      <GoalFloatingStage
                        goals={activePlannerGoals}
                        asOf={asOf}
                        dataset={info?.dataset}
                        focusedGoalId={highlightedGoalId}
                        onFocusGoal={setHighlightedGoalId}
                        onEditGoal={(g) => openEditSnapshot(plannerGoalToSnapshot(g, persistedById.get(g.goal_id)))}
                      />

                      <div id="goals-active" className="scroll-mt-28 max-md:scroll-mt-24" data-testid="goals-grid">
                        <div data-bento-grid="true" className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
                          {activePlannerGoals.map((g) => {
                            const snap = plannerGoalToSnapshot(g, persistedById.get(g.goal_id));
                            return (
                              <GoalCard
                                key={`${info?.dataset}:${g.goal_id}`}
                                g={g}
                                asOf={asOf}
                                achievedAt={s.achieved.find((a) => a.goal_id === g.goal_id)?.achieved_at}
                                dataset={info?.dataset}
                                highlighted={highlightedGoalId === g.goal_id}
                                onSelect={() => setHighlightedGoalId(g.goal_id)}
                                onEdit={() => openEditSnapshot(snap)}
                                onArchive={() => setArchivingGoal(snap)}
                              />
                            );
                          })}
                        </div>
                      </div>
                    </>
                  ) : (
                    <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card p-6">
                      <div className="flex flex-col gap-1">
                        <h2 className="text-base font-semibold text-foreground">当前没有进行中的储蓄目标</h2>
                        <p className="text-xs text-muted-foreground">上方记录了已达成的目标里程碑；你可以随时新建下一个心愿。</p>
                      </div>
                      <Button type="button" size="sm" onClick={openCreate}>
                        <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        新建目标
                      </Button>
                    </section>
                  )}
                </>
              )}

              {/* 已归档目标保留区（状态变更，记录保留） */}
              {archivedPersistedGoals.length > 0 && (
                <section id="goals-achieved" className="flex scroll-mt-28 flex-col gap-2 border-t border-border pt-4 max-md:scroll-mt-24" data-testid="goals-archived-section">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="flex items-center gap-1.5 text-sm font-semibold text-muted-foreground">
                      <Archive className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      已归档目标
                    </h2>
                    <span className="num text-xs text-muted-foreground">{archivedPersistedGoals.length} 项</span>
                  </div>
                  <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {archivedPersistedGoals.map((g) => (
                      <li
                        key={g.goal_id}
                        data-testid={`goal-archived-row-${g.goal_id}`}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate font-medium text-muted-foreground line-through">{g.name}</span>
                          <Badge variant="outline" className="h-5 px-1.5 text-[11px] text-muted-foreground">
                            {goalStatusLabel(g.status)}
                          </Badge>
                        </div>
                        <span className="num text-muted-foreground">
                          {g.target_amount_minor != null ? money(g.target_amount_minor, g.currency) : "—"} · 死线 {g.target_date} · 第 {g.revision} 版
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <p className="text-xs text-muted-foreground">
                拖动滑杆即可实时推演，不会改动你的账本记录；规划基于保守储蓄测算，不依赖激进收益假设。
              </p>
            </>
          )}
        </div>
      )}

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        headerLeading={drill?.headerLeading}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>

      <GoalFormDialog
        mode={formMode}
        open={formOpen}
        goal={editingGoal}
        existingGoals={allSnapshots}
        onClose={() => setFormOpen(false)}
        onSuccess={(_res, summary) => {
          setLiveMsg(summary);
          handleRefreshAll();
        }}
        onVisionUpdated={(summary) => {
          setLiveMsg(summary);
          handleRefreshAll();
        }}
        onRefreshRequested={handleRefreshAll}
      />

      <GoalArchiveDialog
        open={archivingGoal != null}
        goal={archivingGoal}
        allGoals={allSnapshots}
        onClose={() => setArchivingGoal(null)}
        onArchived={(_res, summary) => {
          setLiveMsg(summary);
          handleRefreshAll();
        }}
        onRefreshRequested={handleRefreshAll}
      />

      <PlanningBaselineDialog
        open={baselineDialogOpen}
        profile={s?.profile ?? null}
        onClose={() => setBaselineDialogOpen(false)}
        onSaved={(summary) => {
          setLiveMsg(summary);
          handleRefreshAll();
        }}
      />
    </div>
  );
}
