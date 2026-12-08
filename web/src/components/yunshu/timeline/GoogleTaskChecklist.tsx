import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  Archive,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Flag,
  Plus,
  Star,
  Trash2,
} from "lucide-react";
import type {
  PlanningSubtask,
  PlanningTask,
  PlanningTaskCreateRequest,
  PlanningTaskUpdateRequest,
} from "@/mygo";
import { Button } from "@/components/ui/button";
import { mmdd } from "@/lib/format";
import {
  computeQuickDueDate,
  computeTaskStats,
  cycleTaskPriority,
  isTaskOverdue,
  sortOpenTasks,
  type QuickDuePreset,
  type TaskPriority,
  type TaskSubjectKind,
} from "@/lib/timeline-tasks";
import { cn } from "@/lib/utils";
import { makeSubtaskUndoKey, makeTaskUndoKey } from "./TimelineTaskUndoToast";

// Completed tasks move to a different list. Keep a click armed across that remount.
export function checklistCheckProps(clicked: Set<string>, key: string, toggle: () => void) {
  return {
    "data-check-pop": clicked.has(key) ? "armed" : undefined,
    onClick: ({ currentTarget }: { currentTarget: Pick<HTMLButtonElement, "dataset"> }) => {
      clicked.add(key);
      currentTarget.dataset.checkPop = "armed";
      toggle();
    },
  };
}

export interface GoogleTaskChecklistProps {
  subjectKind: TaskSubjectKind;
  subjectId: string;
  subjectLabel: string;
  tasks: readonly PlanningTask[];
  clickedChecks?: Set<string>;
  asOfYmd: string;
  onCreateTask: (req: PlanningTaskCreateRequest) => Promise<unknown> | void;
  onUpdateTask: (taskId: string, req: PlanningTaskUpdateRequest) => Promise<unknown> | void;
  onArchiveTask: (taskId: string) => Promise<unknown> | void;
  onClearCompleted: (subjectKind: string, subjectId: string) => Promise<unknown> | void;
  onAddSubtask: (taskId: string, title: string) => Promise<unknown> | void;
  onToggleSubtask: (taskId: string, subtaskId: string) => Promise<unknown> | void;
  onArchiveSubtask: (taskId: string, subtaskId: string) => Promise<unknown> | void;
  onTaskCompleted?: (task: PlanningTask) => void;
  onTaskReopened?: (taskId: string) => void;
  onSubtaskCompleted?: (task: PlanningTask, subtask: PlanningSubtask) => void;
  onSubtaskReopened?: (taskId: string, subtaskId: string) => void;
  addInputTestId?: string;
  compact?: boolean;
  className?: string;
}

const PRIORITY_STYLE: Record<
  TaskPriority,
  { label: string; cls: string; dotCls: string }
> = {
  high: {
    label: "高",
    cls: "border-negative/30 bg-negative-bg text-negative",
    dotCls: "bg-negative",
  },
  normal: {
    label: "中",
    cls: "border-info/30 bg-info-bg text-info-text",
    dotCls: "bg-info",
  },
  low: {
    label: "低",
    cls: "border-border bg-muted text-muted-foreground",
    dotCls: "bg-muted-foreground",
  },
};

function priorityKey(priority: string): TaskPriority {
  if (priority === "high" || priority === "low") return priority;
  return "normal";
}

function formatDueBadge(dueDate: string | null, asOfYmd: string, overdue: boolean): string | null {
  if (!dueDate) return null;
  if (overdue) return `逾期 ${mmdd(dueDate)}`;
  if (dueDate === asOfYmd) return "今天";
  if (dueDate === computeQuickDueDate("tomorrow", asOfYmd)) return "明天";
  return mmdd(dueDate);
}

export function GoogleTaskChecklist({
  subjectKind,
  subjectId,
  subjectLabel,
  tasks,
  clickedChecks: sharedClickedChecks,
  asOfYmd,
  onCreateTask,
  onUpdateTask,
  onArchiveTask,
  onClearCompleted,
  onAddSubtask,
  onToggleSubtask,
  onArchiveSubtask,
  onTaskCompleted,
  onTaskReopened,
  onSubtaskCompleted,
  onSubtaskReopened,
  addInputTestId,
  compact = false,
  className,
}: GoogleTaskChecklistProps) {
  const [draftTitle, setDraftTitle] = useState("");
  const [draftToday, setDraftToday] = useState(false);
  const [draftStarred, setDraftStarred] = useState(false);
  const [draftHigh, setDraftHigh] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [showCompleted, setShowCompleted] = useState(false);
  const [subtaskDrafts, setSubtaskDrafts] = useState<Record<string, string>>({});
  const [notesDrafts, setNotesDrafts] = useState<Record<string, string>>({});
  const [titleDrafts, setTitleDrafts] = useState<Record<string, string>>({});
  const cancelledTitleRef = useRef<Record<string, boolean>>({});
  const localClickedChecks = useRef(new Set<string>());
  const clickedChecks = sharedClickedChecks ?? localClickedChecks.current;

  const activeTasks = tasks.filter((t) => t.status !== "archived");
  const openTasks = sortOpenTasks(activeTasks, asOfYmd);
  const completedTasks = activeTasks.filter((t) => t.done);
  const stats = computeTaskStats(activeTasks, asOfYmd);

  const toggleExpand = (task: PlanningTask) => {
    setExpandedIds((prev) => {
      const next = !prev[task.task_id];
      if (next) {
        setNotesDrafts((n) => ({ ...n, [task.task_id]: n[task.task_id] ?? task.notes }));
        setTitleDrafts((n) => ({ ...n, [task.task_id]: n[task.task_id] ?? task.title }));
      }
      return { ...prev, [task.task_id]: next };
    });
  };

  const handleQuickAdd = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = draftTitle.trim();
    if (!title) return;
    await onCreateTask({
      subject_kind: subjectKind,
      subject_id: subjectId,
      title,
      due_date: draftToday ? asOfYmd : undefined,
      priority: draftHigh ? "high" : "normal",
      starred: draftStarred,
    });
    setDraftTitle("");
    setDraftToday(false);
    setDraftStarred(false);
    setDraftHigh(false);
  };

  const handleCommitTitle = async (task: PlanningTask) => {
    if (cancelledTitleRef.current[task.task_id]) {
      delete cancelledTitleRef.current[task.task_id];
      return;
    }
    const next = (titleDrafts[task.task_id] ?? task.title).trim();
    if (next && next !== task.title) {
      await onUpdateTask(task.task_id, { title: next });
    } else if (!next) {
      setTitleDrafts((prev) => ({ ...prev, [task.task_id]: task.title }));
    }
  };

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>, task: PlanningTask) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void handleCommitTitle(task);
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelledTitleRef.current[task.task_id] = true;
      setTitleDrafts((prev) => ({ ...prev, [task.task_id]: task.title }));
      event.currentTarget.blur();
    }
  };

  const handleCommitNotes = async (task: PlanningTask) => {
    const next = (notesDrafts[task.task_id] ?? task.notes).trim();
    if (next !== task.notes) {
      await onUpdateTask(task.task_id, { notes: next });
    }
  };

  const handleAddSubtask = async (taskId: string) => {
    const raw = (subtaskDrafts[taskId] ?? "").trim();
    if (!raw) return;
    await onAddSubtask(taskId, raw);
    setSubtaskDrafts((prev) => ({ ...prev, [taskId]: "" }));
  };

  const handleSubtaskKeyDown = (event: KeyboardEvent<HTMLInputElement>, taskId: string) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void handleAddSubtask(taskId);
    }
  };

  const handleCompleteTask = async (task: PlanningTask) => {
    await onUpdateTask(task.task_id, { done: true });
    onTaskCompleted?.(task);
  };

  const handleReopenTask = async (task: PlanningTask) => {
    await onUpdateTask(task.task_id, { done: false });
    onTaskReopened?.(task.task_id);
  };

  const handleToggleSubtaskItem = async (task: PlanningTask, sub: PlanningSubtask) => {
    const wasDone = sub.done;
    await onToggleSubtask(task.task_id, sub.subtask_id);
    if (!wasDone) {
      onSubtaskCompleted?.(task, sub);
    } else {
      onSubtaskReopened?.(task.task_id, sub.subtask_id);
    }
  };

  return (
    <div
      data-checklist-subject={`${subjectKind}:${subjectId}`}
      className={cn("min-w-0 space-y-3", className)}
    >
      {/* Checklist Summary Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-xs font-semibold text-foreground">
            推进清单
          </span>
          <span className="num rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {stats.done}/{stats.total} 已完成
          </span>
          {stats.overdue > 0 ? (
            <span className="num rounded-full bg-negative-bg px-2 py-0.5 text-[11px] font-medium text-negative">
              {stats.overdue} 逾期
            </span>
          ) : null}
        </div>
        {stats.total > 0 ? (
          <div className="flex items-center gap-2">
            <div
              role="progressbar"
              aria-label={`${subjectLabel} 待办进度`}
              aria-valuenow={stats.completionPct}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 w-16 overflow-hidden rounded-full bg-muted"
            >
              <div
                className={cn(
                  "ys-svg-transition h-full rounded-full",
                  stats.completionPct === 100 ? "bg-positive" : "bg-primary",
                )}
                style={{ width: `${stats.completionPct}%` }}
              />
            </div>
            <span className="num text-[11px] text-muted-foreground">{stats.completionPct}%</span>
          </div>
        ) : null}
      </div>

      {/* Quick Add Form */}
      <form onSubmit={handleQuickAdd} className="space-y-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Plus
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <input
              type="text"
              data-testid={addInputTestId}
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              aria-label={`为 ${subjectLabel} 添加待办`}
              placeholder={compact ? "添加待办…" : `为「${subjectLabel}」添加推进待办…`}
              className="h-9 max-md:h-10 w-full min-w-0 rounded-lg border border-input bg-background pr-3 pl-8 text-xs max-md:text-base text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            />
          </div>
          <Button type="submit" size="sm" className="max-md:h-10 shrink-0">
            添加
          </Button>
        </div>

        <div
          role="group"
          aria-label={`${subjectLabel} 新待办快捷选项`}
          className="flex flex-wrap items-center gap-2"
        >
          <button
            type="button"
            aria-pressed={draftToday}
            onClick={() => setDraftToday((v) => !v)}
            className={cn(
              "inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              draftToday
                ? "border-primary/40 bg-info-bg text-info-text"
                : "border-border bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            <Calendar aria-hidden="true" className="size-3" />
            <span>今天</span>
          </button>
          <button
            type="button"
            aria-pressed={draftStarred}
            onClick={() => setDraftStarred((v) => !v)}
            className={cn(
              "inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              draftStarred
                ? "border-warning/40 bg-warning-bg text-warning"
                : "border-border bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            <Star aria-hidden="true" className={cn("size-3", draftStarred && "fill-current")} />
            <span>星标</span>
          </button>
          <button
            type="button"
            aria-pressed={draftHigh}
            onClick={() => setDraftHigh((v) => !v)}
            className={cn(
              "inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              draftHigh
                ? "border-negative/40 bg-negative-bg text-negative"
                : "border-border bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            <Flag aria-hidden="true" className="size-3" />
            <span>高优</span>
          </button>
        </div>
      </form>

      {/* Open Tasks List */}
      {openTasks.length > 0 ? (
        <ul className="space-y-1.5" aria-label={`${subjectLabel} 未完成待办`}>
          {openTasks.map((task) => {
            const pKey = priorityKey(task.priority);
            const pMeta = PRIORITY_STYLE[pKey];
            const overdue = isTaskOverdue(task, asOfYmd);
            const dueBadge = formatDueBadge(task.due_date, asOfYmd, overdue);
            const isExpanded = Boolean(expandedIds[task.task_id]);
            const activeSubtasks = (task.subtasks ?? []).filter((s) => s.status !== "archived");
            const doneSubCount = activeSubtasks.filter((s) => s.done).length;

            return (
              <li
                key={task.task_id}
                data-task-row={task.task_id}
                className="rounded-lg border border-border/80 bg-background/60 transition-colors hover:border-border"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2 px-2.5 py-2">
                  {/* Check Circle */}
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={task.done}
                    aria-label={`标记完成：${task.title}`}
                    data-task-checkbox={task.task_id}
                    {...checklistCheckProps(clickedChecks, makeTaskUndoKey(task.task_id), () => void handleCompleteTask(task))}
                    className="group/check relative grid size-4 shrink-0 place-items-center rounded-full border border-border bg-card transition-colors after:absolute after:-inset-1 max-md:after:-inset-2 after:content-[''] hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <Check
                      aria-hidden="true"
                      className="size-2.5 text-primary opacity-0 transition-opacity group-hover/check:opacity-40"
                      strokeWidth={2.5}
                    />
                  </button>

                  {/* Title + Subtask Counter */}
                  <div className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-foreground">
                      {task.title}
                    </span>
                    {activeSubtasks.length > 0 ? (
                      <span className="num block text-[11px] text-muted-foreground">
                        子步骤 {doneSubCount}/{activeSubtasks.length}
                      </span>
                    ) : null}
                  </div>

                  {/* Action Controls */}
                  <div className="flex flex-wrap items-center gap-1.5 max-md:gap-2">
                    {dueBadge ? (
                      <button
                        type="button"
                        onClick={() => toggleExpand(task)}
                        aria-label={`修改截止日期（当前：${dueBadge}）：${task.title}`}
                        className={cn(
                          "num inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          overdue
                            ? "border-negative/30 bg-negative-bg text-negative"
                            : task.due_date === asOfYmd
                              ? "border-warning/30 bg-warning-bg text-warning"
                              : "border-border bg-card text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <Calendar aria-hidden="true" className="size-3" />
                        <span>{dueBadge}</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateTask(task.task_id, { priority: cycleTaskPriority(task.priority) })
                      }
                      aria-label={`切换优先级（当前：${pMeta.label}）：${task.title}`}
                      className={cn(
                        "inline-flex min-h-6 min-w-6 max-md:min-h-9 max-md:min-w-9 items-center justify-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        pMeta.cls,
                      )}
                    >
                      <span aria-hidden="true" className={cn("size-1.5 rounded-full", pMeta.dotCls)} />
                      <span>{pMeta.label}</span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={task.starred}
                      aria-label={`${task.starred ? "取消星标" : "设为星标"}：${task.title}`}
                      onClick={() => void onUpdateTask(task.task_id, { starred: !task.starred })}
                      className={cn(
                        "grid min-h-6 min-w-6 max-md:min-h-9 max-md:min-w-9 place-items-center rounded-md border border-transparent transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        task.starred
                          ? "bg-warning-bg text-warning"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      <Star aria-hidden="true" className={cn("size-3.5", task.starred && "fill-current")} />
                    </button>

                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      aria-label={`${isExpanded ? "收起详情" : "展开详情"}：${task.title}`}
                      onClick={() => toggleExpand(task)}
                      className="grid min-h-6 min-w-6 max-md:min-h-9 max-md:min-w-9 place-items-center rounded-md border border-transparent text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <ChevronDown
                        aria-hidden="true"
                        className={cn("size-3.5 transition-transform", isExpanded && "rotate-180")}
                      />
                    </button>

                    <button
                      type="button"
                      aria-label={`归档待办：${task.title}`}
                      onClick={() => void onArchiveTask(task.task_id)}
                      className="grid min-h-6 min-w-6 max-md:min-h-9 max-md:min-w-9 place-items-center rounded-md border border-transparent text-muted-foreground transition-colors hover:bg-negative-bg hover:text-negative focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <Trash2 aria-hidden="true" className="size-3.5" />
                    </button>
                  </div>
                </div>

                {/* Expanded Task Panel */}
                {isExpanded ? (
                  <div
                    data-task-panel={task.task_id}
                    className="space-y-3 border-t border-border/70 bg-card/60 px-3 py-2.5"
                  >
                    <div className="space-y-2">
                      <label className="block text-[11px] font-medium text-muted-foreground">
                        待办标题
                        <input
                          type="text"
                          value={titleDrafts[task.task_id] ?? task.title}
                          onChange={(e) =>
                            setTitleDrafts((prev) => ({ ...prev, [task.task_id]: e.target.value }))
                          }
                          onKeyDown={(e) => handleTitleKeyDown(e, task)}
                          onBlur={() => void handleCommitTitle(task)}
                          className="mt-1 h-8 max-md:h-10 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-xs max-md:text-base text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        />
                      </label>

                      <label className="block text-[11px] font-medium text-muted-foreground">
                        推进备注
                        <textarea
                          rows={2}
                          value={notesDrafts[task.task_id] ?? task.notes}
                          onChange={(e) =>
                            setNotesDrafts((prev) => ({ ...prev, [task.task_id]: e.target.value }))
                          }
                          onBlur={() => void handleCommitNotes(task)}
                          placeholder="补充核对口径、前置条件或备注…"
                          className="mt-1 w-full min-w-0 rounded-md border border-input bg-background px-2.5 py-1.5 text-xs max-md:text-base text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        />
                      </label>
                    </div>

                    {/* Quick Due-Date Presets + Date Picker */}
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="text-[11px] text-muted-foreground">截止时间：</span>
                      {(
                        [
                          { id: "today", label: "今天" },
                          { id: "tomorrow", label: "明天" },
                          { id: "week", label: "本周" },
                        ] as const satisfies ReadonlyArray<{ id: QuickDuePreset; label: string }>
                      ).map((preset) => {
                        const targetYmd = computeQuickDueDate(preset.id, asOfYmd);
                        const active = task.due_date === targetYmd;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => void onUpdateTask(task.task_id, { due_date: targetYmd })}
                            className={cn(
                              "inline-flex min-h-6 max-md:min-h-9 items-center rounded-full border px-2 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                              active
                                ? "border-primary/40 bg-info-bg text-info-text"
                                : "border-border bg-background text-muted-foreground hover:text-foreground",
                            )}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                      {task.due_date ? (
                        <button
                          type="button"
                          onClick={() => void onUpdateTask(task.task_id, { clear_due_date: true })}
                          className="inline-flex min-h-6 max-md:min-h-9 items-center rounded-full border border-border bg-background px-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          清除
                        </button>
                      ) : null}
                      <input
                        type="date"
                        aria-label={`选择截止日期：${task.title}`}
                        value={task.due_date ?? ""}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v) void onUpdateTask(task.task_id, { due_date: v });
                          else void onUpdateTask(task.task_id, { clear_due_date: true });
                        }}
                        className="h-7 max-md:h-9 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-xs max-md:text-base text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      />
                    </div>

                    {/* Nested Subtasks */}
                    <div className="space-y-2 border-t border-border/60 pt-2">
                      <span className="block text-[11px] font-medium text-muted-foreground">
                        子步骤 ({doneSubCount}/{activeSubtasks.length})
                      </span>
                      {activeSubtasks.length > 0 ? (
                        <ul className="space-y-1">
                          {activeSubtasks.map((sub) => (
                            <li
                              key={sub.subtask_id}
                              data-subtask-row={sub.subtask_id}
                              className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted/50"
                            >
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={sub.done}
                                aria-label={`${sub.done ? "取消完成子步骤" : "完成子步骤"}：${sub.title}`}
                                data-subtask-checkbox={`${task.task_id}:${sub.subtask_id}`}
                                {...checklistCheckProps(clickedChecks, makeSubtaskUndoKey(task.task_id, sub.subtask_id), () => void handleToggleSubtaskItem(task, sub))}
                                className={cn(
                                  "relative grid size-4 shrink-0 place-items-center rounded-full border transition-colors after:absolute after:-inset-1 max-md:after:-inset-2 after:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                                  sub.done
                                    ? "border-positive bg-positive text-on-accent"
                                    : "border-border bg-background text-transparent hover:border-primary",
                                )}
                              >
                                <Check aria-hidden="true" className="size-2.5" strokeWidth={2.5} />
                              </button>
                              <span
                                className={cn(
                                  "min-w-0 flex-1 truncate text-xs",
                                  sub.done ? "text-muted-foreground line-through" : "text-foreground",
                                )}
                              >
                                {sub.title}
                              </span>
                              <button
                                type="button"
                                aria-label={`移除子步骤：${sub.title}`}
                                onClick={() => void onArchiveSubtask(task.task_id, sub.subtask_id)}
                                className="grid min-h-6 min-w-6 max-md:min-h-9 max-md:min-w-9 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-negative-bg hover:text-negative focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                              >
                                <Trash2 aria-hidden="true" className="size-3" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : null}

                      <div className="flex min-w-0 items-center gap-2">
                        <input
                          type="text"
                          value={subtaskDrafts[task.task_id] ?? ""}
                          onChange={(e) =>
                            setSubtaskDrafts((prev) => ({ ...prev, [task.task_id]: e.target.value }))
                          }
                          onKeyDown={(e) => handleSubtaskKeyDown(e, task.task_id)}
                          aria-label={`添加子步骤到 ${task.title}`}
                          placeholder="新增子步骤…"
                          className="h-8 max-md:h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs max-md:text-base text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        />
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="max-md:h-9 shrink-0"
                          onClick={() => void handleAddSubtask(task.task_id)}
                        >
                          添加子步骤
                        </Button>
                      </div>
                    </div>

                    <div className="flex justify-end border-t border-border/60 pt-2">
                      <button
                        type="button"
                        onClick={() => void onArchiveTask(task.task_id)}
                        className="inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-negative transition-colors hover:bg-negative-bg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <Archive aria-hidden="true" className="size-3" />
                        <span>归档此待办</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
          暂无未完成待办，可在上方快速添加。
        </p>
      )}

      {/* Collapsible Completed Tasks */}
      {completedTasks.length > 0 ? (
        <div className="border-t border-border/70 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={showCompleted}
              onClick={() => setShowCompleted((v) => !v)}
              className="inline-flex min-h-6 max-md:min-h-9 items-center gap-1.5 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {showCompleted ? (
                <ChevronDown aria-hidden="true" className="size-3.5" />
              ) : (
                <ChevronRight aria-hidden="true" className="size-3.5" />
              )}
              <span>已完成 ({completedTasks.length})</span>
            </button>
            <button
              type="button"
              onClick={() => void onClearCompleted(subjectKind, subjectId)}
              className="inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <Trash2 aria-hidden="true" className="size-3" />
              <span>清理已完成</span>
            </button>
          </div>

          {showCompleted ? (
            <ul className="mt-2 space-y-1">
              {completedTasks.map((task) => (
                <li
                  key={task.task_id}
                  data-completed-task={task.task_id}
                  className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/40"
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={true}
                    aria-label={`恢复为未完成：${task.title}`}
                    {...checklistCheckProps(clickedChecks, makeTaskUndoKey(task.task_id), () => void handleReopenTask(task))}
                    className="relative grid size-4 shrink-0 place-items-center rounded-full border border-positive bg-positive text-on-accent after:absolute after:-inset-1 max-md:after:-inset-2 after:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <Check aria-hidden="true" className="size-2.5" strokeWidth={2.5} />
                  </button>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground line-through">
                    {task.title}
                  </span>
                  <button
                    type="button"
                    aria-label={`归档已完成待办：${task.title}`}
                    onClick={() => void onArchiveTask(task.task_id)}
                    className="grid min-h-6 min-w-6 max-md:min-h-9 max-md:min-w-9 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-negative-bg hover:text-negative focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <Trash2 aria-hidden="true" className="size-3" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
