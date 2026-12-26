import { useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { PenLine, Target } from "@/lib/ink-icons";
import type { Goal } from "@/mygo";
import { Button } from "@/components/ui/button";
import {
  GhostDeck,
  ObjectDeck,
  ObjectSurface,
  Stamp,
  createScrubChannel,
  type LinenCoverTone,
} from "@/components/yunshu/objects";
import { useGoalVision } from "@/components/yunshu/goal/GoalVisionCover";
import { daysBetween, money } from "@/lib/format";
import { ICONS } from "@/lib/icons";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { ThemeProvider, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const CAT_ICON = {
  emergency: ICONS.goal.emergency,
  travel: ICONS.goal.travel,
  housing: ICONS.goal.home,
  home: ICONS.goal.home,
  house: ICONS.goal.home,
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

const CAT_LABEL: Record<string, string> = {
  emergency: "应急储备",
  travel: "远行旅金",
  housing: "安家置业",
  home: "安家置业",
  house: "安家置业",
  education: "教育深造",
  retirement: "退休储备",
  gadget: "器物添置",
  vehicle: "出行购车",
  car: "出行购车",
  health: "健康保障",
  wedding: "人生礼程",
  investment: "长期积累",
  career: "事业转型",
};

const TIER_META: Record<string, { label: string; seal: string; barCls: string }> = {
  easy: { label: "轻松达成", seal: "顺行", barCls: "bg-positive" },
  on_track: { label: "按期推进", seal: "蓄势", barCls: "bg-positive" },
  adjust: { label: "需调整", seal: "待调", barCls: "bg-warning" },
  unreal: { label: "不现实", seal: "偏紧", barCls: "bg-negative" },
  insufficient_data: { label: "数据不足", seal: "待定", barCls: "bg-primary/60" },
};

const COVER_CYCLE: readonly LinenCoverTone[] = ["pine", "indigo", "hemp"];

/** 为每项目标分配稳定的麻布裱框色调（松墨 / 青黛 / 原麻）。 */
export function resolveGoalCoverTone(category?: string | null, index = 0): LinenCoverTone {
  switch (category) {
    case "travel":
    case "health":
    case "retirement":
      return "pine";
    case "housing":
    case "home":
    case "house":
    case "education":
    case "investment":
    case "career":
      return "indigo";
    case "emergency":
    case "wedding":
    case "gadget":
    case "vehicle":
    case "car":
      return "hemp";
    default:
      return COVER_CYCLE[Math.abs(index) % COVER_CYCLE.length] ?? "pine";
  }
}

function useHasThemeProvider(): boolean {
  try {
    useTheme();
    return true;
  } catch {
    return false;
  }
}

function formatVisionAmount(
  minor: number | null | undefined,
  currency: string,
  masked: boolean,
): string {
  if (minor == null || !Number.isSafeInteger(minor)) return "—";
  if (masked) return PRIVACY_MASK_TEXT;
  return money(minor, currency, { whole: true });
}

interface GoalVisionCardFaceProps {
  goal: Goal;
  index: number;
  center: boolean;
  asOf: string;
  dataset?: string;
  achievedAt?: string | null;
  masked: boolean;
}

/**
 * 单张麻布精装裱框愿景卡（`.ys-vision-frame` + `ObjectSurface material="paper"` + `.ys-double-frame` + 朱砂「已达成」印）。
 * 严禁内部嵌套 `<button>` 或 `<a>`（外层由 ObjectDeck 主卡按钮承载点击与键盘焦点）。
 */
function GoalVisionCardFace({
  goal,
  index,
  center,
  asOf,
  dataset,
  achievedAt,
  masked,
}: GoalVisionCardFaceProps) {
  const vision = useGoalVision(dataset, goal.goal_id);
  const coverTone = resolveGoalCoverTone(goal.category, index);
  const Icon = CAT_ICON[goal.category as keyof typeof CAT_ICON] ?? Target;
  const categoryLabel = CAT_LABEL[goal.category] ?? "长期储蓄";
  const tier = TIER_META[goal.feasibility?.tier ?? ""] ?? TIER_META.insufficient_data!;
  const p = goal.progress;
  const pct = Number.isFinite(p?.pct) ? Math.max(0, p.pct) : 0;
  const pctDisplay = Math.min(999, Math.round(pct * 100));
  const barWidthPct = Math.min(100, Math.max(0, pct * 100));
  const achieved = pct >= 1;
  const currency = goal.currency || "CNY";
  const hasTarget = goal.target_amount_minor != null;
  const targetMinor = hasTarget ? (goal.target_amount_minor ?? p.need_minor) : null;
  const daysLeft = daysBetween(asOf, goal.funds_needed_by);
  const savedText = formatVisionAmount(p.total_minor, currency, masked);
  const targetText = hasTarget ? formatVisionAmount(targetMinor, currency, masked) : "金额待定";
  const monthlyReqText = hasTarget
    ? `${formatVisionAmount(goal.required_monthly?.pmt_minor, currency, masked)}/月`
    : "—";

  return (
    <div
      className="ys-vision-frame flex size-full flex-col text-left"
      data-cover={coverTone}
      data-achieved={achieved ? "true" : undefined}
      data-testid={center ? "goal-vision-frame-center" : `goal-vision-frame-${goal.goal_id}`}
    >
      <ObjectSurface
        material="paper"
        className="relative flex min-h-0 flex-1 flex-col rounded-lg p-1.5 shadow-none"
      >
        <div className="ys-double-frame relative z-1 min-h-0 flex-1">
          <div className="ys-double-frame-inner min-h-0 justify-between gap-2 !px-3 !py-3">
            {/* 顶行：编号 + 分类 + 朱砂小印 */}
            <div className="flex items-center justify-between gap-1.5 border-b border-[var(--folio-rule)] pb-2">
              <span className="flex min-w-0 items-center gap-1 text-2xs tracking-wide text-muted-foreground">
                <Icon className="size-3 shrink-0 text-foreground/75" strokeWidth={1.75} aria-hidden="true" />
                <span className="num shrink-0 font-medium">
                  NO.{String(goal.priority_rank).padStart(2, "0")}
                </span>
                <span className="truncate">· {categoryLabel}</span>
              </span>
              <span
                className="ys-ed-seal-square !px-1.5 !py-0.5 !text-2xs"
                aria-hidden="true"
              >
                {achieved ? "达成" : tier.seal}
              </span>
            </div>

            {/* 中上部：宋体愿景标题 + 寄语 / 到位倒计时 */}
            <div className="flex min-w-0 flex-col gap-1">
              <div className="line-clamp-2 font-[family-name:var(--font-folio-serif)] text-base leading-snug font-semibold text-foreground">
                {goal.name}
              </div>
              {vision.motto ? (
                <p className="line-clamp-1 text-2xs text-muted-foreground">{vision.motto}</p>
              ) : (
                <p className="num text-2xs text-muted-foreground">
                  到位 {goal.funds_needed_by} · {daysLeft >= 0 ? `还剩 ${daysLeft} 天` : `已过 ${Math.abs(daysLeft)} 天`}
                </p>
              )}
            </div>

            {/* 中下部：主金额 + 达成刻度条 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <span className="num text-xl leading-tight font-semibold tracking-tight text-foreground">
                  {savedText}
                </span>
                <span className="num text-2xs text-muted-foreground">/ {targetText}</span>
              </div>
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/10"
                role="progressbar"
                aria-label={`${goal.name} 完成进度`}
                aria-valuenow={Math.min(100, pctDisplay)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={cn("h-full rounded-full transition-all", achieved ? "bg-positive" : tier.barCls)}
                  style={{ width: `${barWidthPct}%` }}
                />
              </div>
              <div className="num flex items-center justify-between text-2xs text-muted-foreground">
                <span>{tier.label}</span>
                <span className="font-medium text-foreground">{pctDisplay}%</span>
              </div>
            </div>

            {/* 底栏：每月需存 + 预计达成日 */}
            <div className="num flex items-center justify-between gap-2 border-t border-[var(--folio-rule)] pt-2 text-2xs text-muted-foreground">
              <span className="truncate">月需 {monthlyReqText}</span>
              <span className="shrink-0 font-medium text-foreground">
                {achieved ? "目标已成" : goal.projected_date ?? "待推演"}
              </span>
            </div>
          </div>
        </div>

        {/* 达成朱砂印 */}
        {achieved && (
          <span
            className="pointer-events-none absolute right-2.5 bottom-8 z-10"
            data-testid={`goal-vision-achieved-stamp-${goal.goal_id}`}
          >
            <Stamp
              label="已达成"
              arc={achievedAt?.slice(0, 10) ?? null}
              size={56}
            />
          </span>
        )}
      </ObjectSurface>
    </div>
  );
}

export interface GoalVisionDeckProps {
  goals: readonly Goal[];
  asOf: string;
  dataset?: string;
  focusedGoalId?: string | null;
  achievedByGoalId?: ReadonlyMap<string, string>;
  onFocusGoal?: (goalId: string) => void;
  onEditGoal?: (goal: Goal) => void;
  emptyTitle?: ReactNode;
  emptyDescription?: ReactNode;
  emptyActions?: ReactNode;
  emptySize?: "default" | "compact";
  emptyTestId?: string;
  /** 可选覆盖隐私遮罩状态（单测用；默认读取 usePrivacy()） */
  masked?: boolean;
  className?: string;
}

function GoalVisionDeckInner({
  goals,
  asOf,
  dataset,
  focusedGoalId,
  achievedByGoalId,
  onFocusGoal,
  onEditGoal,
  emptyTitle = "还没有设定人生目标",
  emptyDescription = "把心里的几件大事落成具体的金额与到位日，这里会装裱成可翻阅的麻布精装愿景卡组。",
  emptyActions,
  emptySize = "default",
  emptyTestId = "goals-vision-empty",
  masked: maskedProp,
  className,
}: GoalVisionDeckProps) {
  const { masked: privacyMasked } = usePrivacy();
  const masked = maskedProp ?? privacyMasked;
  const [selectedIdx, setSelectedIdx] = useState(0);

  const safeIdx = useMemo(() => {
    if (goals.length === 0) return 0;
    if (focusedGoalId) {
      const found = goals.findIndex((g) => g.goal_id === focusedGoalId);
      if (found >= 0) return found;
    }
    return Math.max(0, Math.min(selectedIdx, goals.length - 1));
  }, [goals, focusedGoalId, selectedIdx]);

  const channel = useMemo(
    () => createScrubChannel(goals.map((_, idx) => idx)),
    [goals],
  );

  useLayoutEffect(() => {
    channel.index(safeIdx, true);
    return () => channel.stop();
  }, [channel, safeIdx]);

  useEffect(() => {
    if (selectedIdx >= goals.length && goals.length > 0) {
      setSelectedIdx(goals.length - 1);
    }
  }, [selectedIdx, goals.length]);

  // 空态：竖幅幽灵愿景卡组
  if (goals.length === 0) {
    return (
      <div className={cn("flex min-w-0 flex-col", className)} data-testid="goals-vision-deck-shell">
        <GhostDeck
          shape="portrait"
          size={emptySize}
          icon={Target}
          objectLabel="精装愿景卡"
          title={emptyTitle}
          description={emptyDescription}
          actions={emptyActions}
          testId={emptyTestId}
        />
      </div>
    );
  }

  const activeGoal = goals[safeIdx]!;

  const handleCommit = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(nextIdx, goals.length - 1));
    setSelectedIdx(clamped);
    const target = goals[clamped];
    if (target) onFocusGoal?.(target.goal_id);
  };

  const locateGoalCard = (goal: Goal) => {
    onFocusGoal?.(goal.goal_id);
    if (typeof document !== "undefined") {
      const el = document.querySelector(`[data-testid="goal-card-${goal.goal_id}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  return (
    <section
      aria-label="核心目标悬浮舞台"
      data-testid="goals-floating-stage"
      data-goal-count={goals.length}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-[family-name:var(--font-folio-serif)] text-sm font-semibold text-foreground">
            精装愿景卡组
          </span>
          <span
            data-testid="goals-stage-counter"
            className="num rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
          >
            {safeIdx + 1} / {goals.length}
          </span>
        </div>
        <span className="text-xs text-muted-foreground">
          {goals.length > 1
            ? "拖拽、点击侧卡或左右箭头翻阅愿景卡，点按主卡定位下方试算"
            : "点按精装愿景卡定位下方试算与节奏推演"}
        </span>
      </div>

      <div
        role="region"
        aria-roledescription="carousel"
        aria-label="目标愿景轮播"
        className="min-w-0"
      >
        <ObjectDeck
          items={goals}
          getKey={(g) => g.goal_id}
          selected={safeIdx}
          channel={channel}
          onCommit={handleCommit}
          shape="portrait"
          maxSwipeStep={1}
          centerLabel={(g) =>
            `${g.name}，优先级第 ${g.priority_rank}，已完成 ${Math.round(Math.max(0, g.progress.pct) * 100)}%，点按定位试算卡片`
          }
          onOpen={(g) => locateGoalCard(g)}
          testIds={{
            deck: "goals-vision-deck",
            center: "goals-stage-active",
            prev: "goals-stage-prev",
            next: "goals-stage-next",
          }}
          navLabels={{ prev: "上一张目标卡片", next: "下一张目标卡片" }}
          mobileScrollId="goals-floating-stage"
          renderFace={(g, ctx) => (
            <GoalVisionCardFace
              goal={g}
              index={ctx.index}
              center={ctx.center}
              asOf={asOf}
              dataset={dataset}
              achievedAt={achievedByGoalId?.get(g.goal_id) ?? null}
              masked={masked}
            />
          )}
        />
      </div>

      <div className="flex flex-col items-center gap-2.5">
        {goals.length > 1 && (
          <div className="flex items-center justify-center gap-0.5" role="tablist" aria-label="切换聚焦目标">
            {goals.map((g, idx) => (
              <button
                key={g.goal_id}
                type="button"
                role="tab"
                aria-selected={idx === safeIdx}
                aria-label={`聚焦目标 ${g.name}`}
                onClick={() => channel.animateTo(idx, { onComplete: handleCommit })}
                className="inline-flex min-h-8 min-w-8 cursor-pointer items-center justify-center rounded-full px-1.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11 max-md:min-w-10"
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
        )}

        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="goals-stage-locate"
            onClick={() => locateGoalCard(activeGoal)}
          >
            展开试算卡片
          </Button>
          {onEditGoal && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="goals-stage-edit"
              onClick={() => onEditGoal(activeGoal)}
            >
              <PenLine className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              编辑
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * UI-SYSTEM-V4 Wave 2 目标主角器物：「麻布精装裱框愿景卡组」。
 * 统一接入 `ObjectDeck`（竖幅）与 `GhostDeck`（空态），1 个目标亦完整展示舞台。
 */
export function GoalVisionDeck(props: GoalVisionDeckProps) {
  const hasTheme = useHasThemeProvider();
  if (hasTheme) return <GoalVisionDeckInner {...props} />;
  return (
    <ThemeProvider>
      <GoalVisionDeckInner {...props} />
    </ThemeProvider>
  );
}
