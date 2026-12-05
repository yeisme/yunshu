import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Briefcase,
  CalendarClock,
  Flag,
  Layers,
  Plus,
  Repeat,
  Target,
  Wallet,
  X,
} from "lucide-react";
import {
  Budgets,
  Ledger,
  Subscriptions,
  Ventures,
  type Goal,
  type PlanningSubtask,
  type PlanningTask,
} from "@/mygo";
import { Button } from "@/components/ui/button";
import { RubberStamp } from "@/components/yunshu/motion/MotionPrimitives";
import { mmdd, money } from "@/lib/format";
import { useGo } from "@/lib/go";
import {
  bucketTimelineNodes,
  buildTimelineNodes,
  TIMELINE_MODULE_META,
  type TimelineBucketId,
  type TimelineModuleKind,
  type TimelineNavigateRoute,
  type TimelineNode,
  type TimelineStatusTone,
} from "@/lib/timeline-events";
import {
  computeTaskStats,
  seedDemoTimelineTasksIfEmpty,
  useTimelineTasks,
  type TaskSubjectKind,
} from "@/lib/timeline-tasks";
import { cn } from "@/lib/utils";
import { GoogleTaskChecklist } from "./GoogleTaskChecklist";
import {
  TimelineAnalyticsDashboard,
  type TimelineFocusFilter,
  type TimelineStatusFilter,
} from "./TimelineAnalyticsDashboard";
import {
  createUndoCountdownState,
  formatUndoItemLabel,
  makeSubtaskUndoKey,
  makeTaskUndoKey,
  MAX_UNDO_ITEMS,
  pauseUndoCountdown,
  popUndoItem,
  pruneUndoForSubtask,
  pruneUndoForTask,
  pruneUndoForTaskIds,
  pushUndoItem,
  resumeUndoCountdown,
  shouldHandleUndoShortcut,
  TimelineTaskUndoToast,
  UNDO_TTL_MS,
  type UndoCompletionItem,
  type UndoCountdownState,
} from "./TimelineTaskUndoToast";

export const TIMELINE_LAYOUT_STORAGE_KEY = "yunshu.timeline.layout.v1";

export type TimelineLayoutMode = "semantic" | "alternating";

export interface PlanningTimelineViewProps {
  goals: readonly Goal[];
  asOfYmd: string;
  dataset?: string;
  version?: number;
  onVisibleBucketsChange?: (bucketIds: readonly TimelineBucketId[]) => void;
}

function readStoredLayout(): TimelineLayoutMode {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(TIMELINE_LAYOUT_STORAGE_KEY);
      if (raw === "alternating" || raw === "semantic") return raw;
    }
  } catch {
    // Ignore storage read failure
  }
  return "semantic";
}

function writeStoredLayout(mode: TimelineLayoutMode): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TIMELINE_LAYOUT_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage write failure
  }
}

const STATUS_BADGE_CLS: Record<TimelineStatusTone, string> = {
  positive: "bg-positive-bg text-positive",
  warning: "bg-warning-bg text-warning",
  negative: "bg-negative-bg text-negative",
  info: "bg-info-bg text-info-text",
  neutral: "bg-muted text-muted-foreground",
};

function ModuleIcon({ module }: { module: TimelineModuleKind }) {
  switch (module) {
    case "goal":
      return <Target aria-hidden="true" className="size-3.5" />;
    case "venture":
      return <Briefcase aria-hidden="true" className="size-3.5" />;
    case "subscription":
      return <Repeat aria-hidden="true" className="size-3.5" />;
    case "budget":
      return <Wallet aria-hidden="true" className="size-3.5" />;
    default:
      return <Flag aria-hidden="true" className="size-3.5" />;
  }
}

function navigateToRoute(route: TimelineNavigateRoute): void {
  if (typeof location !== "undefined") {
    location.hash = `/${route}`;
  }
}

const ROUTE_LABEL: Record<TimelineNavigateRoute, string> = {
  goals: "目标详情",
  ventures: "事业详情",
  subs: "订阅详情",
  categories: "预算分析",
  ledger: "前往账本",
};

export function PlanningTimelineView({
  goals,
  asOfYmd,
  dataset = "demo",
  version = 0,
  onVisibleBucketsChange,
}: PlanningTimelineViewProps) {
  const safeAsOf = /^\d{4}-\d{2}-\d{2}$/.test(asOfYmd) ? asOfYmd : "2026-12-10";
  const activeMonth = safeAsOf.slice(0, 7);
  // Completing the last task can move its whole checklist to a different bucket.
  const clickedChecks = useMemo(() => new Set<string>(), [dataset]);

  const [layoutMode, setLayoutModeState] = useState<TimelineLayoutMode>(readStoredLayout);
  const [statusFilter, setStatusFilter] = useState<TimelineStatusFilter>("all");
  const [moduleFilter, setModuleFilter] = useState<TimelineModuleKind | null>(null);
  const [bucketFilter, setBucketFilter] = useState<TimelineBucketId | null>(null);
  const [focusFilter, setFocusFilter] = useState<TimelineFocusFilter>(null);

  const [creatorOpen, setCreatorOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDueDate, setNewDueDate] = useState("");
  const [newTargetYuan, setNewTargetYuan] = useState("");
  const [creatorError, setCreatorError] = useState<string | null>(null);
  const milestoneTitleInputRef = useRef<HTMLInputElement | null>(null);

  const setLayoutMode = (mode: TimelineLayoutMode) => {
    setLayoutModeState(mode);
    writeStoredLayout(mode);
  };

  // Cross-module Go feeds scoped inside PlanningTimelineView
  const venturesState = useGo(() => Ventures.listVentures(), [dataset, version]);
  const subsState = useGo(() => Subscriptions.listSubscriptions({}), [dataset, version]);
  const budgetsState = useGo(() => Budgets.listBudgets(), [dataset, version]);
  const budgetStatusState = useGo(() => Budgets.budgetStatus(activeMonth), [dataset, version, activeMonth]);
  const pendingState = useGo(() => Ledger.pendingQueue(), [dataset, version]);

  const tasksCtrl = useTimelineTasks(dataset, safeAsOf, version);

  const ventures = venturesState.data ?? [];
  const subscriptions = subsState.data?.items ?? [];
  const budgets = budgetsState.data ?? [];
  const budgetStatus = budgetStatusState.data ?? null;
  const pendingQueue = pendingState.data ?? null;

  useEffect(() => {
    if (!tasksCtrl.isLocalMode) return;
    if (venturesState.loading || subsState.loading) return;
    seedDemoTimelineTasksIfEmpty(
      dataset,
      {
        goalIds: goals.map((g) => ({
          id: g.goal_id,
          name: g.name,
          targetDate: g.funds_needed_by || g.target_date,
        })),
        ventureIds: ventures.map((v) => ({ id: v.venture_id, name: v.name })),
        subscriptionIds: subscriptions.map((s) => ({
          id: s.subscription_id,
          name: s.merchant_name,
          renewalDate: s.next_renewal_at,
        })),
        budgetMonth: activeMonth,
        hasPendingLedger: Boolean(pendingQueue && pendingQueue.count > 0),
      },
      safeAsOf,
    );
  }, [
    tasksCtrl.isLocalMode,
    dataset,
    safeAsOf,
    activeMonth,
    goals,
    ventures,
    subscriptions,
    pendingQueue,
    venturesState.loading,
    subsState.loading,
  ]);

  // TimelineNode.progressPct is rounded for display and can reach 100 before the goal does.
  const achievedGoalIds = useMemo(
    () => new Set(goals.filter((g) => g.progress.pct >= 1).map((g) => g.goal_id)),
    [goals],
  );
  const allNodes = useMemo(
    () =>
      buildTimelineNodes({
        goals,
        ventures,
        subscriptions,
        budgets,
        budgetStatus,
        pendingQueue,
        tasks: tasksCtrl.tasks,
        asOfYmd: safeAsOf,
      }),
    [goals, ventures, subscriptions, budgets, budgetStatus, pendingQueue, tasksCtrl.tasks, safeAsOf],
  );

  const overallTaskStats = useMemo(
    () => computeTaskStats(tasksCtrl.tasks, safeAsOf),
    [tasksCtrl.tasks, safeAsOf],
  );

  const statusCounts = useMemo(() => {
    let withOpen = 0;
    let allDone = 0;
    for (const node of allNodes) {
      if (node.taskStats.open > 0) withOpen += 1;
      if (node.taskStats.total > 0 && node.taskStats.open === 0) allDone += 1;
    }
    return { all: allNodes.length, open: withOpen, done: allDone };
  }, [allNodes]);

  const filteredNodes = useMemo(() => {
    return allNodes.filter((node) => {
      if (statusFilter === "open" && node.taskStats.open === 0) return false;
      if (statusFilter === "done" && !(node.taskStats.total > 0 && node.taskStats.open === 0)) return false;
      if (moduleFilter && node.module !== moduleFilter) return false;
      if (bucketFilter && node.bucketId !== bucketFilter) return false;
      if (focusFilter === "starred" && node.taskStats.starred === 0) return false;
      if (focusFilter === "overdue" && node.taskStats.overdue === 0 && node.bucketId !== "overdue") return false;
      if (focusFilter === "high" && node.taskStats.highPriorityOpen === 0) return false;
      return true;
    });
  }, [allNodes, statusFilter, moduleFilter, bucketFilter, focusFilter]);

  const buckets = useMemo(
    () => bucketTimelineNodes(filteredNodes, safeAsOf),
    [filteredNodes, safeAsOf],
  );

  const lastBucketSigRef = useRef<string>("");
  useEffect(() => {
    if (!onVisibleBucketsChange) return;
    const ids = buckets.map((b) => b.id);
    const sig = ids.join(",");
    if (sig !== lastBucketSigRef.current) {
      lastBucketSigRef.current = sig;
      onVisibleBucketsChange(ids);
    }
  }, [buckets, onVisibleBucketsChange]);

  // Bounded LIFO Undo Stack for task/subtask completions
  const [undoStack, setUndoStack] = useState<UndoCompletionItem[]>([]);
  const undoStackRef = useRef<UndoCompletionItem[]>([]);
  const [toastPaused, setToastPaused] = useState(false);
  const toastPausedRef = useRef(false);
  const [countdown, setCountdown] = useState<UndoCountdownState>(() =>
    createUndoCountdownState(Date.now(), UNDO_TTL_MS, false),
  );
  const countdownRef = useRef<UndoCountdownState>(countdown);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const expireTimerRef = useRef<number | null>(null);

  const clearExpireTimer = useCallback(() => {
    if (expireTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(expireTimerRef.current);
      expireTimerRef.current = null;
    }
  }, []);

  const scheduleExpiry = useCallback(
    (ms: number) => {
      clearExpireTimer();
      if (typeof window === "undefined") return;
      const delay = Math.max(0, ms);
      expireTimerRef.current = window.setTimeout(() => {
        expireTimerRef.current = null;
        undoStackRef.current = [];
        setUndoStack([]);
        toastPausedRef.current = false;
        setToastPaused(false);
      }, delay);
    },
    [clearExpireTimer],
  );

  const resetUndoState = useCallback(() => {
    clearExpireTimer();
    undoStackRef.current = [];
    setUndoStack([]);
    toastPausedRef.current = false;
    setToastPaused(false);
  }, [clearExpireTimer]);

  const applyPrunedStack = useCallback(
    (updater: (prev: readonly UndoCompletionItem[]) => UndoCompletionItem[]) => {
      const next = updater(undoStackRef.current);
      if (next.length === undoStackRef.current.length) return;
      undoStackRef.current = next;
      setUndoStack(next);
      if (next.length === 0) {
        clearExpireTimer();
        toastPausedRef.current = false;
        setToastPaused(false);
      }
    },
    [clearExpireTimer],
  );

  const enqueueUndoItem = useCallback(
    (item: UndoCompletionItem) => {
      const next = pushUndoItem(undoStackRef.current, item, MAX_UNDO_ITEMS);
      undoStackRef.current = next;
      setUndoStack(next);
      const nextCd = createUndoCountdownState(Date.now(), UNDO_TTL_MS, toastPausedRef.current);
      countdownRef.current = nextCd;
      setCountdown(nextCd);
      if (!toastPausedRef.current) {
        scheduleExpiry(UNDO_TTL_MS);
      }
    },
    [scheduleExpiry],
  );

  const handleTaskCompleted = useCallback(
    (task: PlanningTask) => {
      enqueueUndoItem({
        key: makeTaskUndoKey(task.task_id),
        kind: "task",
        taskId: task.task_id,
        title: task.title,
        completedAt: Date.now(),
      });
    },
    [enqueueUndoItem],
  );

  const handleSubtaskCompleted = useCallback(
    (task: PlanningTask, subtask: PlanningSubtask) => {
      enqueueUndoItem({
        key: makeSubtaskUndoKey(task.task_id, subtask.subtask_id),
        kind: "subtask",
        taskId: task.task_id,
        subtaskId: subtask.subtask_id,
        parentTitle: task.title,
        title: subtask.title,
        completedAt: Date.now(),
      });
    },
    [enqueueUndoItem],
  );

  const handleTaskReopened = useCallback(
    (taskId: string) => {
      const key = makeTaskUndoKey(taskId);
      applyPrunedStack((prev) => prev.filter((item) => item.key !== key));
    },
    [applyPrunedStack],
  );

  const handleSubtaskReopened = useCallback(
    (taskId: string, subtaskId: string) => {
      applyPrunedStack((prev) => pruneUndoForSubtask(prev, taskId, subtaskId));
    },
    [applyPrunedStack],
  );

  const handleArchiveTask = useCallback(
    async (taskId: string) => {
      await tasksCtrl.archiveTask(taskId);
      applyPrunedStack((prev) => pruneUndoForTask(prev, taskId));
    },
    [tasksCtrl, applyPrunedStack],
  );

  const handleArchiveSubtask = useCallback(
    async (taskId: string, subtaskId: string) => {
      await tasksCtrl.archiveSubtask(taskId, subtaskId);
      applyPrunedStack((prev) => pruneUndoForSubtask(prev, taskId, subtaskId));
    },
    [tasksCtrl, applyPrunedStack],
  );

  const handleClearCompleted = useCallback(
    async (subjectKind: string, subjectId: string) => {
      const clearedIds = new Set(
        tasksCtrl.tasks
          .filter(
            (t) =>
              t.status !== "archived" &&
              t.done &&
              (!subjectKind || t.subject_kind === subjectKind) &&
              (!subjectId || t.subject_id === subjectId),
          )
          .map((t) => t.task_id),
      );
      const count = await tasksCtrl.clearCompleted(subjectKind, subjectId);
      if (clearedIds.size > 0) {
        applyPrunedStack((prev) => pruneUndoForTaskIds(prev, clearedIds));
      }
      return count;
    },
    [tasksCtrl, applyPrunedStack],
  );

  const handleUndoPauseChange = useCallback(
    (paused: boolean) => {
      if (undoStackRef.current.length === 0) return;
      if (toastPausedRef.current === paused) return;
      toastPausedRef.current = paused;
      setToastPaused(paused);
      const now = Date.now();
      if (paused) {
        clearExpireTimer();
        const nextCd = pauseUndoCountdown(countdownRef.current, now);
        countdownRef.current = nextCd;
        setCountdown(nextCd);
      } else {
        const nextCd = resumeUndoCountdown(countdownRef.current, now);
        countdownRef.current = nextCd;
        setCountdown(nextCd);
        scheduleExpiry(nextCd.remainingMs);
      }
    },
    [clearExpireTimer, scheduleExpiry],
  );

  const handleUndoLatest = useCallback(async () => {
    const { item, rest } = popUndoItem(undoStackRef.current);
    if (!item) return;

    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    const toastEl =
      typeof document !== "undefined"
        ? document.querySelector('[data-testid="timeline-task-undo-toast"]')
        : null;
    const shouldRestoreFocus =
      rest.length === 0 &&
      (activeEl == null ||
        activeEl === document.body ||
        (toastEl != null && toastEl.contains(activeEl)));

    undoStackRef.current = rest;
    setUndoStack(rest);

    if (rest.length === 0) {
      clearExpireTimer();
      toastPausedRef.current = false;
      setToastPaused(false);
    } else {
      const nextCd = createUndoCountdownState(Date.now(), UNDO_TTL_MS, toastPausedRef.current);
      countdownRef.current = nextCd;
      setCountdown(nextCd);
      if (!toastPausedRef.current) {
        scheduleExpiry(UNDO_TTL_MS);
      }
    }

    if (item.kind === "task") {
      await tasksCtrl.updateTask(item.taskId, { done: false });
    } else {
      await tasksCtrl.setSubtaskDone(item.taskId, item.subtaskId, false);
    }

    setLiveAnnouncement(`已撤销完成「${formatUndoItemLabel(item)}」`);

    if (
      shouldRestoreFocus &&
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      window.requestAnimationFrame(() => {
        const selector =
          item.kind === "subtask"
            ? `[data-subtask-checkbox="${item.taskId}:${item.subtaskId}"]`
            : `[data-task-checkbox="${item.taskId}"]`;
        const target =
          document.querySelector<HTMLElement>(selector) ??
          document.querySelector<HTMLElement>(`[data-task-checkbox="${item.taskId}"]`);
        target?.focus();
      });
    }
  }, [clearExpireTimer, scheduleExpiry, tasksCtrl]);

  useEffect(() => {
    resetUndoState();
    setLiveAnnouncement("");
  }, [dataset, resetUndoState]);

  useEffect(() => {
    return () => {
      clearExpireTimer();
    };
  }, [clearExpireTimer]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldHandleUndoShortcut(event, undoStackRef.current.length, document)) {
        return;
      }
      event.preventDefault();
      void handleUndoLatest();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndoLatest]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOpenQuickAdd = () => {
      setCreatorOpen(true);
      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => {
          milestoneTitleInputRef.current?.focus();
        });
      }
    };
    window.addEventListener("yunshu:open-create-timeline-task", onOpenQuickAdd);
    return () => window.removeEventListener("yunshu:open-create-timeline-task", onOpenQuickAdd);
  }, []);

  const hasActiveFilters =
    statusFilter !== "all" || moduleFilter !== null || bucketFilter !== null || focusFilter !== null;

  const resetAllFilters = () => {
    setStatusFilter("all");
    setModuleFilter(null);
    setBucketFilter(null);
    setFocusFilter(null);
  };

  const handleCreateMilestone = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = newTitle.trim();
    if (!trimmed) {
      setCreatorError("请输入里程碑名称");
      return;
    }
    let targetMinor: number | undefined;
    if (newTargetYuan.trim() !== "") {
      const parsed = Number(newTargetYuan.trim());
      if (!Number.isFinite(parsed) || parsed < 0) {
        setCreatorError("目标金额须为非负数字");
        return;
      }
      const cents = Math.round(parsed * 100);
      if (!Number.isSafeInteger(cents)) {
        setCreatorError("目标金额超出安全范围");
        return;
      }
      targetMinor = cents;
    }
    setCreatorError(null);
    const subjectId = `ms_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    await tasksCtrl.createTask({
      subject_kind: "standalone",
      subject_id: subjectId,
      title: trimmed,
      due_date: newDueDate ? newDueDate : undefined,
      priority: "normal",
      target_amount_minor: targetMinor,
    });
    setNewTitle("");
    setNewDueDate("");
    setNewTargetYuan("");
    setCreatorOpen(false);
  };

  let runningRowIndex = 0;

  return (
    <div
      data-planning-timeline="true"
      data-timeline-layout={layoutMode}
      className="min-w-0 space-y-4"
    >
      {/* Top Analytics Dashboard */}
      <div id="timeline-dashboard" className="scroll-mt-24">
        <TimelineAnalyticsDashboard
          nodes={allNodes}
          overallTaskStats={overallTaskStats}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          moduleFilter={moduleFilter}
          onModuleFilterChange={setModuleFilter}
          bucketFilter={bucketFilter}
          onBucketFilterChange={setBucketFilter}
          focusFilter={focusFilter}
          onFocusFilterChange={setFocusFilter}
        />
      </div>

      <h2 className="sr-only">跨模块推进时间轴</h2>

      {/* Control Bar */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3.5">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {/* Layout Mode Toggle */}
          <div
            role="group"
            aria-label="时间轴排布模式"
            className="inline-flex rounded-lg border border-border bg-muted/60 p-0.5"
          >
            {(
              [
                { id: "semantic", label: "语义双栏" },
                { id: "alternating", label: "左右交错" },
              ] as const
            ).map((opt) => {
              const active = layoutMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLayoutMode(opt.id)}
                  className={cn(
                    "min-h-6 max-md:min-h-9 rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    active
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Task Status Filter Pills */}
          <div
            role="group"
            aria-label="按待办状态筛选"
            className="flex flex-wrap items-center gap-1.5"
          >
            {(
              [
                { id: "all", label: "全部", count: statusCounts.all },
                { id: "open", label: "有待办", count: statusCounts.open },
                { id: "done", label: "已完成", count: statusCounts.done },
              ] as const
            ).map((opt) => {
              const active = statusFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStatusFilter(opt.id)}
                  className={cn(
                    "inline-flex min-h-6 max-md:min-h-9 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    active
                      ? "border-primary/40 bg-info-bg text-info-text"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{opt.label}</span>
                  <span className="num text-[11px] opacity-80">{opt.count}</span>
                </button>
              );
            })}
          </div>

          {hasActiveFilters && buckets.length > 0 ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="timeline-clear-filters-btn"
              className="max-md:min-h-9"
              onClick={resetAllFilters}
            >
              <X aria-hidden="true" className="size-3" />
              <span>清除筛选</span>
            </Button>
          ) : null}
        </div>

        {/* Progress Counter + New Milestone Trigger */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <div
              role="progressbar"
              aria-label="全部待办完成进度"
              aria-valuenow={overallTaskStats.completionPct}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-2 w-24 overflow-hidden rounded-full bg-muted"
            >
              <div
                className={cn(
                  "ys-svg-transition h-full rounded-full",
                  overallTaskStats.completionPct === 100 ? "bg-positive" : "bg-primary",
                )}
                style={{ width: `${overallTaskStats.completionPct}%` }}
              />
            </div>
            <span className="num text-xs font-medium text-muted-foreground">
              {overallTaskStats.done}/{overallTaskStats.total} 已完成
            </span>
          </div>

          <Button
            type="button"
            size="sm"
            variant={creatorOpen ? "outline" : "default"}
            className="max-md:h-10"
            onClick={() => setCreatorOpen((v) => !v)}
          >
            {creatorOpen ? <X aria-hidden="true" className="size-3.5" /> : <Plus aria-hidden="true" className="size-3.5" />}
            <span>{creatorOpen ? "收起新建" : "新建里程碑"}</span>
          </Button>
        </div>
      </div>

      {/* Inline Standalone Milestone Creator */}
      {creatorOpen ? (
        <form
          data-milestone-creator="true"
          onSubmit={handleCreateMilestone}
          className="min-w-0 space-y-3 rounded-xl border border-primary/30 bg-card p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
              <Flag aria-hidden="true" className="size-4 text-primary" />
              <span>新建独立里程碑</span>
            </h3>
            <span className="text-[11px] text-muted-foreground">
              {tasksCtrl.isLocalMode ? "保存在本机演示进度" : "写入本地加密账本"}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block text-xs font-medium text-muted-foreground sm:col-span-1">
              里程碑名称
              <input
                ref={milestoneTitleInputRef}
                type="text"
                data-testid="timeline-milestone-title-input"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="例如：年度税前清缴核对"
                className="mt-1 h-9 max-md:h-10 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-xs max-md:text-base text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              />
            </label>
            <label className="block text-xs font-medium text-muted-foreground">
              目标日期（可选）
              <input
                type="date"
                value={newDueDate}
                onChange={(e) => setNewDueDate(e.target.value)}
                className="mt-1 h-9 max-md:h-10 w-full min-w-0 max-w-full rounded-md border border-input bg-background px-2.5 text-xs max-md:text-base text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              />
            </label>
            <label className="block text-xs font-medium text-muted-foreground">
              目标金额 / 元（可选）
              <input
                type="number"
                min="0"
                step="0.01"
                value={newTargetYuan}
                onChange={(e) => setNewTargetYuan(e.target.value)}
                placeholder="0.00"
                className="mt-1 h-9 max-md:h-10 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-xs max-md:text-base text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              />
            </label>
          </div>

          {creatorError ? (
            <p role="alert" className="text-xs text-negative">
              {creatorError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-md:h-10"
              onClick={() => {
                setCreatorOpen(false);
                setCreatorError(null);
              }}
            >
              取消
            </Button>
            <Button type="submit" size="sm" className="max-md:h-10">
              创建里程碑
            </Button>
          </div>
        </form>
      ) : null}

      {/* Semantic Column Headers (Desktop >= md) */}
      {layoutMode === "semantic" && buckets.length > 0 ? (
        <div
          aria-hidden="true"
          className="hidden md:grid md:grid-cols-[minmax(0,1fr)_68px_minmax(0,1fr)] md:items-center md:gap-4"
        >
          <div className="flex items-center justify-end gap-1.5 pr-1 text-xs font-semibold text-muted-foreground">
            <Layers aria-hidden="true" className="size-3.5" />
            <span>财务里程碑与节点状态</span>
          </div>
          <div />
          <div className="flex items-center gap-1.5 pl-1 text-xs font-semibold text-muted-foreground">
            <span>推进清单（Google Tasks 风格）</span>
          </div>
        </div>
      ) : null}

      {/* Timeline Spine or Empty State */}
      {buckets.length === 0 ? (
        <div
          data-timeline-empty="true"
          className="rounded-xl border border-dashed border-border bg-card px-4 py-8 text-center"
        >
          <p className="text-sm font-semibold text-foreground">
            {hasActiveFilters ? "当前筛选条件下没有匹配的时间轴节点" : "暂无可展示的规划里程碑"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {hasActiveFilters
              ? "可清除筛选条件查看全部目标、事业、订阅、预算与里程碑。"
              : "可点击右上角「新建里程碑」创建你的第一个时间轴推进节点。"}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {hasActiveFilters ? (
              <Button type="button" size="sm" variant="outline" onClick={resetAllFilters}>
                重置筛选
              </Button>
            ) : (
              <Button type="button" size="sm" onClick={() => setCreatorOpen(true)}>
                <Plus aria-hidden="true" className="size-3.5" />
                <span>新建里程碑</span>
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="relative min-w-0 pb-6">
          {/* Halo + Vertical Center Spine */}
          <div
            aria-hidden="true"
            className="ys-timeline-spine-halo pointer-events-none absolute top-0 bottom-0 left-[13px] w-[6px] md:left-1/2 md:-translate-x-1/2"
          />
          <div
            aria-hidden="true"
            className="ys-timeline-spine pointer-events-none absolute top-0 bottom-0 left-4 w-[2px] rounded-full md:left-1/2 md:-translate-x-1/2"
          />

          <div className="space-y-6">
            {buckets.map((bucket) => (
              <section
                key={bucket.id}
                id={`timeline-bucket-${bucket.id}`}
                aria-label={bucket.label}
                data-timeline-bucket={bucket.id}
                className="relative scroll-mt-24 space-y-4"
              >
                {/* Bucket Pill Anchor */}
                <div className="relative z-10 flex items-center pl-10 md:justify-center md:pl-0">
                  <div className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-card/95 px-3.5 text-xs font-semibold text-foreground shadow-xs backdrop-blur-sm">
                    {bucket.id === "overdue" ? (
                      <span aria-hidden="true" className="relative flex size-2 items-center justify-center">
                        <span className="ys-timeline-node-pulse absolute inline-flex size-full rounded-full bg-negative" />
                        <span className="relative inline-flex size-2 rounded-full bg-negative" />
                      </span>
                    ) : bucket.id === "today_week" ? (
                      <span aria-hidden="true" className="relative flex size-2 items-center justify-center">
                        <span className="ys-timeline-node-pulse absolute inline-flex size-full rounded-full bg-primary" />
                        <span className="relative inline-flex size-2 rounded-full bg-primary" />
                      </span>
                    ) : (
                      <CalendarClock aria-hidden="true" className="size-3.5 text-primary" />
                    )}
                    <span>{bucket.label}</span>
                    <span className="num rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {bucket.nodes.length} 项
                    </span>
                  </div>
                </div>

                <div className="space-y-4">
                  {bucket.nodes.map((node) => {
                    const rowIndex = runningRowIndex++;
                    const side: "left" | "right" = rowIndex % 2 === 0 ? "left" : "right";
                    const isUrgentNode =
                      bucket.id === "overdue" || node.date === safeAsOf;
                    const subjectKind = node.module as TaskSubjectKind;
                    const achieved = node.module === "goal" && achievedGoalIds.has(node.subjectId);

                    const checklistProps = {
                      subjectKind,
                      subjectId: node.subjectId,
                      subjectLabel: node.title,
                      tasks: node.tasks,
                      clickedChecks,
                      asOfYmd: safeAsOf,
                      onCreateTask: tasksCtrl.createTask,
                      onUpdateTask: tasksCtrl.updateTask,
                      onArchiveTask: handleArchiveTask,
                      onClearCompleted: handleClearCompleted,
                      onAddSubtask: tasksCtrl.addSubtask,
                      onToggleSubtask: tasksCtrl.toggleSubtask,
                      onArchiveSubtask: handleArchiveSubtask,
                      onTaskCompleted: handleTaskCompleted,
                      onTaskReopened: handleTaskReopened,
                      onSubtaskCompleted: handleSubtaskCompleted,
                      onSubtaskReopened: handleSubtaskReopened,
                      addInputTestId: rowIndex === 0 ? "timeline-task-add-input" : undefined,
                    };

                    if (layoutMode === "semantic") {
                      return (
                        <div
                          key={node.nodeId}
                          data-timeline-row={node.nodeId}
                          data-timeline-side="semantic"
                          className="relative grid grid-cols-1 gap-3 pl-10 md:grid-cols-[minmax(0,1fr)_68px_minmax(0,1fr)] md:items-start md:gap-4 md:pl-0"
                        >
                          <div className="min-w-0 md:col-start-1">
                            <MilestoneCard node={node} asOfYmd={safeAsOf} achieved={achieved} />
                          </div>

                          <SpineNode
                            node={node}
                            asOfYmd={safeAsOf}
                            connector="both"
                            pulse={isUrgentNode}
                          />

                          <section
                            aria-label={`${node.title} 的推进清单`}
                            className="min-w-0 rounded-xl border border-border bg-card p-4 md:col-start-3"
                          >
                            <GoogleTaskChecklist {...checklistProps} />
                          </section>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={node.nodeId}
                        data-timeline-row={node.nodeId}
                        data-timeline-side={side}
                        className="relative grid grid-cols-1 gap-3 pl-10 md:grid-cols-[minmax(0,1fr)_68px_minmax(0,1fr)] md:items-start md:gap-4 md:pl-0"
                      >
                        <div
                          className={cn(
                            "min-w-0",
                            side === "left"
                              ? "md:col-start-1 md:row-start-1"
                              : "md:col-start-3 md:row-start-1",
                          )}
                        >
                          <MilestoneCard
                            node={node}
                            asOfYmd={safeAsOf}
                            achieved={achieved}
                            embeddedChecklist={
                              <div className="mt-3 border-t border-border/70 pt-3">
                                <GoogleTaskChecklist {...checklistProps} compact />
                              </div>
                            }
                          />
                        </div>

                        <SpineNode
                          node={node}
                          asOfYmd={safeAsOf}
                          connector={side}
                          pulse={isUrgentNode}
                        />
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}

      <TimelineTaskUndoToast
        items={undoStack}
        ttlMs={UNDO_TTL_MS}
        remainingMs={countdown.remainingMs}
        paused={toastPaused}
        liveAnnouncement={liveAnnouncement}
        onUndo={() => void handleUndoLatest()}
        onDismiss={resetUndoState}
        onPauseChange={handleUndoPauseChange}
      />
    </div>
  );
}

function SpineNode({
  node,
  asOfYmd,
  connector,
  pulse,
}: {
  node: TimelineNode;
  asOfYmd: string;
  connector: "left" | "right" | "both";
  pulse: boolean;
}) {
  const tickText = !node.date ? "待定" : node.date === asOfYmd ? "今天" : mmdd(node.date);
  const dotCls =
    node.statusTone === "negative"
      ? "bg-negative ring-4 ring-negative-bg"
      : node.statusTone === "warning"
        ? "bg-warning ring-4 ring-warning-bg"
        : node.statusTone === "positive"
          ? "bg-positive ring-4 ring-positive-bg"
          : node.statusTone === "neutral"
            ? "bg-muted-foreground ring-4 ring-muted"
            : "bg-primary ring-4 ring-info-bg";

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute top-5 left-[9px] z-10 flex flex-col items-center gap-1 md:static md:col-start-2 md:row-start-1 md:mt-4 md:w-full"
    >
      <div className="flex w-full items-center justify-center">
        {connector === "left" || connector === "both" ? (
          <span className="hidden flex-1 items-center md:flex">
            <span className="ys-timeline-arm-left flex-1" />
          </span>
        ) : (
          <span className="hidden flex-1 md:block" />
        )}

        <span className="relative flex size-4 shrink-0 items-center justify-center">
          {pulse ? (
            <span
              data-spine-pulse="true"
              className={cn(
                "ys-timeline-node-pulse absolute inline-flex size-5 rounded-full",
                node.statusTone === "negative" ? "bg-negative/40" : "bg-primary/35",
              )}
            />
          ) : null}
          <span className={cn("relative size-3 shrink-0 rounded-full", dotCls)} />
        </span>

        {connector === "right" || connector === "both" ? (
          <span className="hidden flex-1 items-center md:flex">
            <span className="ys-timeline-arm-right flex-1" />
          </span>
        ) : (
          <span className="hidden flex-1 md:block" />
        )}
      </div>

      <span className="num hidden rounded-full border border-border bg-card px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground md:inline-block">
        {tickText}
      </span>
    </div>
  );
}

function MilestoneCard({
  node,
  asOfYmd,
  achieved,
  embeddedChecklist,
}: {
  node: TimelineNode;
  asOfYmd: string;
  achieved: boolean;
  embeddedChecklist?: React.ReactNode;
}) {
  const safePrimary =
    node.amountMinor != null && Number.isSafeInteger(node.amountMinor)
      ? node.amountMinor
      : null;
  const safeSecondary =
    node.secondaryAmountMinor != null && Number.isSafeInteger(node.secondaryAmountMinor)
      ? node.secondaryAmountMinor
      : null;

  const dateText = !node.date
    ? "未设期限"
    : node.date === asOfYmd
      ? `今天 (${node.date})`
      : node.date;

  return (
    <article
      data-timeline-card={node.nodeId}
      data-timeline-module={node.module}
      className="relative min-w-0 rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary/35"
    >
      {/* Header Row */}
      {achieved && <RubberStamp label="已达成" size={40} className="pointer-events-none absolute! top-3 right-4" />}
      <div className={cn("flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5", achieved && "min-h-10 pr-12")}>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground">
            <ModuleIcon module={node.module} />
            <span>{TIMELINE_MODULE_META[node.module].label}</span>
          </span>
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium",
              STATUS_BADGE_CLS[node.statusTone],
            )}
          >
            {node.statusLabel}
          </span>
        </div>

        <button
          type="button"
          onClick={() => navigateToRoute(node.navigateRoute)}
          className="inline-flex min-h-6 max-md:min-h-9 shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span>{ROUTE_LABEL[node.navigateRoute]}</span>
          <ArrowUpRight aria-hidden="true" className="size-3" />
        </button>
      </div>

      {/* Title & Subtitle */}
      <div className="mt-3 space-y-1">
        <h3 className="text-sm font-semibold text-foreground">{node.title}</h3>
        <p className="text-xs text-muted-foreground">{node.subtitle}</p>
      </div>

      {/* Money & Date Strip */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2">
          {safePrimary != null ? (
            <span className="num text-base font-semibold text-foreground">
              {money(safePrimary, "CNY", { whole: safePrimary % 100 === 0 })}
            </span>
          ) : null}
          {safeSecondary != null ? (
            <span className="num text-xs text-muted-foreground">
              已推进 {money(safeSecondary, "CNY", { whole: safeSecondary % 100 === 0 })}
            </span>
          ) : null}
        </div>
        <span className="num text-[11px] text-muted-foreground">{dateText}</span>
      </div>

      {/* Progress Bar */}
      {node.progressPct != null ? (
        <div className="mt-3 space-y-1">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>阶段完成度</span>
            <span className="num font-medium text-foreground">{node.progressPct}%</span>
          </div>
          <div
            role="progressbar"
            aria-label={`${node.title} 完成度`}
            aria-valuenow={node.progressPct}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className={cn(
                "ys-svg-transition h-full rounded-full",
                node.statusTone === "negative"
                  ? "bg-negative"
                  : node.statusTone === "warning"
                    ? "bg-warning"
                    : "bg-positive",
              )}
              style={{ width: `${node.progressPct}%` }}
            />
          </div>
        </div>
      ) : null}

      {embeddedChecklist}
    </article>
  );
}
