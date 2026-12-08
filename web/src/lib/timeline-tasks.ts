import { useCallback, useEffect, useRef, useState } from "react";
import {
  Tasks,
  type PlanningSubtask,
  type PlanningTask,
  type PlanningTaskCreateRequest,
  type PlanningTaskUpdateRequest,
} from "@/mygo";
import { addDays } from "@/lib/format";

export type TaskSubjectKind = "goal" | "venture" | "subscription" | "budget" | "standalone";
export type TaskPriority = "high" | "normal" | "low";
export type QuickDuePreset = "today" | "tomorrow" | "week";

export interface TaskStats {
  total: number;
  done: number;
  open: number;
  starred: number;
  overdue: number;
  highPriorityOpen: number;
  completionPct: number;
}

const PRIORITY_RANK: Record<string, number> = { high: 0, normal: 1, low: 2 };
const PRIORITY_CYCLE: Record<TaskPriority, TaskPriority> = {
  normal: "high",
  high: "low",
  low: "normal",
};

function filterActiveTasks(tasks: readonly PlanningTask[]): PlanningTask[] {
  return tasks
    .filter((t) => t.status !== "archived")
    .map((t) => ({
      ...t,
      subtasks: (t.subtasks ?? []).filter((s) => s.status !== "archived"),
    }));
}

function normalizeValidYmd(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return trimmed;
}

// ---- Pure Helpers ----

export function isTaskOverdue(task: Pick<PlanningTask, "done" | "due_date">, asOfYmd: string): boolean {
  if (task.done) return false;
  const due = normalizeValidYmd(task.due_date);
  const asOf = normalizeValidYmd(asOfYmd);
  if (!due || !asOf) return false;
  return due < asOf;
}

export function sortOpenTasks(tasks: readonly PlanningTask[], asOfYmd: string): PlanningTask[] {
  return tasks
    .filter((task) => task.status !== "archived" && !task.done)
    .slice()
    .sort((a, b) => {
      if (a.starred !== b.starred) return a.starred ? -1 : 1;
      const aOverdue = isTaskOverdue(a, asOfYmd);
      const bOverdue = isTaskOverdue(b, asOfYmd);
      if (aOverdue !== bOverdue) return aOverdue ? -1 : 1;
      const aRank = PRIORITY_RANK[a.priority] ?? 1;
      const bRank = PRIORITY_RANK[b.priority] ?? 1;
      if (aRank !== bRank) return aRank - bRank;
      const aDue = a.due_date ?? "";
      const bDue = b.due_date ?? "";
      if (aDue !== bDue) {
        if (!aDue) return 1;
        if (!bDue) return -1;
        return aDue < bDue ? -1 : 1;
      }
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
      return a.task_id < b.task_id ? -1 : a.task_id > b.task_id ? 1 : 0;
    });
}

export function computeTaskStats(tasks: readonly PlanningTask[], asOfYmd: string): TaskStats {
  const active = tasks.filter((t) => t.status !== "archived");
  const total = active.length;
  let done = 0;
  let open = 0;
  let starred = 0;
  let overdue = 0;
  let highPriorityOpen = 0;

  for (const task of active) {
    if (task.starred) starred += 1;
    if (task.done) {
      done += 1;
    } else {
      open += 1;
      if (isTaskOverdue(task, asOfYmd)) overdue += 1;
      if (task.priority === "high") highPriorityOpen += 1;
    }
  }

  return {
    total,
    done,
    open,
    starred,
    overdue,
    highPriorityOpen,
    completionPct: total > 0 ? Math.round((done / total) * 100) : 0,
  };
}

export function computeQuickDueDate(preset: QuickDuePreset, asOfYmd: string): string {
  const safeYmd = normalizeValidYmd(asOfYmd) ?? "2026-01-01";
  if (preset === "today") return safeYmd;
  if (preset === "tomorrow") return addDays(safeYmd, 1);
  const dt = new Date(Date.UTC(+safeYmd.slice(0, 4), +safeYmd.slice(5, 7) - 1, +safeYmd.slice(8, 10)));
  const dow = dt.getUTCDay();
  const daysUntilSunday = dow === 0 ? 0 : 7 - dow;
  return addDays(safeYmd, daysUntilSunday);
}

export function cycleTaskPriority(current: string): TaskPriority {
  if (current === "high") return PRIORITY_CYCLE.high;
  if (current === "low") return PRIORITY_CYCLE.low;
  return PRIORITY_CYCLE.normal;
}

export async function executeRemoteSetSubtaskDone(
  tasksRef: { current: PlanningTask[] },
  taskId: string,
  subtaskId: string,
  done: boolean,
  toggleRemote: (taskId: string, subtaskId: string) => Promise<PlanningSubtask>,
  commitRemote: (nextTasks: PlanningTask[]) => void,
): Promise<PlanningSubtask> {
  const latestTask = tasksRef.current.find((t) => t.task_id === taskId && t.status !== "archived");
  const latestSub = latestTask?.subtasks?.find(
    (s) => s.subtask_id === subtaskId && s.status !== "archived",
  );
  if (latestSub && latestSub.done === done) {
    return { ...latestSub };
  }
  const updated = await toggleRemote(taskId, subtaskId);
  const nextRemote = tasksRef.current.map((t) =>
    t.task_id === taskId
      ? { ...t, subtasks: (t.subtasks ?? []).map((s) => (s.subtask_id === subtaskId ? updated : s)) }
      : t,
  );
  tasksRef.current = nextRemote;
  commitRemote(nextRemote);
  return updated;
}

export interface TimelineTasksController {
  tasks: PlanningTask[];
  loading: boolean;
  error: Error | null;

  reload: () => void;
  createTask: (req: PlanningTaskCreateRequest) => Promise<PlanningTask>;
  updateTask: (taskId: string, req: PlanningTaskUpdateRequest) => Promise<PlanningTask>;
  archiveTask: (taskId: string) => Promise<void>;
  clearCompleted: (subjectKind: string, subjectId: string) => Promise<number>;
  addSubtask: (taskId: string, title: string) => Promise<PlanningSubtask>;
  toggleSubtask: (taskId: string, subtaskId: string) => Promise<PlanningSubtask>;
  setSubtaskDone: (taskId: string, subtaskId: string, done: boolean) => Promise<PlanningSubtask>;
  archiveSubtask: (taskId: string, subtaskId: string) => Promise<void>;
}

export function useTimelineTasks(
  dataset: string,
  _asOfYmd: string,
  reloadVersion = 0,
): TimelineTasksController {
  const [remoteTasks, setRemoteTasks] = useState<PlanningTask[]>([]);
  const [remoteLoading, setRemoteLoading] = useState<boolean>(true);
  const [remoteError, setRemoteError] = useState<Error | null>(null);
  const [manualTick, setManualTick] = useState(0);

  const activeTasks = remoteTasks;
  const tasksRef = useRef<PlanningTask[]>(activeTasks);
  tasksRef.current = activeTasks;

  const commitRemoteTasks = useCallback((updater: (prev: PlanningTask[]) => PlanningTask[]) => {
    setRemoteTasks((prev) => {
      const next = updater(prev);
      tasksRef.current = next;
      return next;
    });
  }, []);

  const reload = useCallback(() => {
    setManualTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let alive = true;
    setRemoteLoading(true);
    setRemoteError(null);
    Tasks.listTasks({ include_archived: false }).then(
      (rows) => {
        if (!alive) return;
        const filtered = filterActiveTasks(rows ?? []);
        tasksRef.current = filtered;
        setRemoteTasks(filtered);
        setRemoteLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        setRemoteError(err instanceof Error ? err : new Error(String(err)));
        setRemoteLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [dataset, reloadVersion, manualTick]);

  const createTask = useCallback(
    async (req: PlanningTaskCreateRequest): Promise<PlanningTask> => {
      const created = await Tasks.createTask(req);
      commitRemoteTasks((prev) => [...prev, created]);
      return created;
    },
    [commitRemoteTasks],
  );

  const updateTask = useCallback(
    async (taskId: string, req: PlanningTaskUpdateRequest): Promise<PlanningTask> => {
      const updated = await Tasks.updateTask(taskId, req);
      commitRemoteTasks((prev) => prev.map((t) => (t.task_id === taskId ? updated : t)));
      return updated;
    },
    [commitRemoteTasks],
  );

  const archiveTask = useCallback(
    async (taskId: string): Promise<void> => {
      await Tasks.archiveTask(taskId);
      commitRemoteTasks((prev) => prev.filter((t) => t.task_id !== taskId));
    },
    [commitRemoteTasks],
  );

  const clearCompleted = useCallback(
    async (subjectKind: string, subjectId: string): Promise<number> => {
      const count = await Tasks.clearCompletedTasks(subjectKind, subjectId);
      commitRemoteTasks((prev) =>
        prev.filter(
          (t) =>
            !(
              t.done &&
              (!subjectKind || t.subject_kind === subjectKind) &&
              (!subjectId || t.subject_id === subjectId)
            ),
        ),
      );
      return count;
    },
    [commitRemoteTasks],
  );

  const addSubtask = useCallback(
    async (taskId: string, title: string): Promise<PlanningSubtask> => {
      const sub = await Tasks.addSubtask(taskId, { title });
      commitRemoteTasks((prev) =>
        prev.map((t) => (t.task_id === taskId ? { ...t, subtasks: [...(t.subtasks ?? []), sub] } : t)),
      );
      return sub;
    },
    [commitRemoteTasks],
  );

  const toggleSubtask = useCallback(
    async (taskId: string, subtaskId: string): Promise<PlanningSubtask> => {
      const updated = await Tasks.toggleSubtask(taskId, subtaskId);
      commitRemoteTasks((prev) =>
        prev.map((t) =>
          t.task_id === taskId
            ? { ...t, subtasks: (t.subtasks ?? []).map((s) => (s.subtask_id === subtaskId ? updated : s)) }
            : t,
        ),
      );
      return updated;
    },
    [commitRemoteTasks],
  );

  const setSubtaskDone = useCallback(
    async (taskId: string, subtaskId: string, done: boolean): Promise<PlanningSubtask> => {
      return executeRemoteSetSubtaskDone(
        tasksRef,
        taskId,
        subtaskId,
        done,
        Tasks.toggleSubtask,
        setRemoteTasks,
      );
    },
    [],
  );

  const archiveSubtask = useCallback(
    async (taskId: string, subtaskId: string): Promise<void> => {
      await Tasks.archiveSubtask(taskId, subtaskId);
      commitRemoteTasks((prev) =>
        prev.map((t) =>
          t.task_id === taskId
            ? { ...t, subtasks: (t.subtasks ?? []).filter((s) => s.subtask_id !== subtaskId) }
            : t,
        ),
      );
    },
    [commitRemoteTasks],
  );

  return {
    tasks: activeTasks,
    loading: remoteLoading,
    error: remoteError,

    reload,
    createTask,
    updateTask,
    archiveTask,
    clearCompleted,
    addSubtask,
    toggleSubtask,
    setSubtaskDone,
    archiveSubtask,
  };
}
