import { computeQuickDueDate } from "./timeline-tasks";

import {

  type PlanningSubtask,
  type PlanningTask,
  type PlanningTaskCreateRequest,
  type PlanningTaskUpdateRequest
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

export interface DemoTaskSeedContext {
  goalIds?: readonly { id: string; name: string; targetDate?: string | null }[];
  ventureIds?: readonly { id: string; name: string }[];
  subscriptionIds?: readonly { id: string; name: string; renewalDate?: string | null }[];
  budgetMonth?: string;
  hasPendingLedger?: boolean;
}

const STORAGE_PREFIX = "yunshu.timeline.tasks.v1:";
const EMPTY_TASKS: PlanningTask[] = [];
const localSnapshots = new Map<string, PlanningTask[]>();
const activeSnapshots = new Map<string, PlanningTask[]>();
const listenersByDataset = new Map<string, Set<() => void>>();
let localSeq = 0;

function storageKey(dataset: string): string {
  return `${STORAGE_PREFIX}${dataset || "demo"}`;
}

function getLocalStorageSafe(): Storage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return null;
}

function cloneTask(task: PlanningTask): PlanningTask {
  return {
    ...task,
    subtasks: (task.subtasks ?? []).map((sub) => ({ ...sub })),
  };
}

function cloneTaskList(tasks: readonly PlanningTask[]): PlanningTask[] {
  return tasks.map(cloneTask);
}

function emitDataset(dataset: string): void {
  const listeners = listenersByDataset.get(dataset);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

function readLocalTasksRaw(dataset: string): PlanningTask[] | null {
  const cached = localSnapshots.get(dataset);
  if (cached) return cached;
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(storageKey(dataset));
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const normalized = parsed.map((item) => normalizeStoredTask(item)).filter((t): t is PlanningTask => t !== null);
    localSnapshots.set(dataset, normalized);
    activeSnapshots.set(dataset, filterActiveTasks(normalized));
    return normalized;
  } catch {
    return [];
  }
}

function normalizeStoredTask(raw: unknown): PlanningTask | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<PlanningTask>;
  if (typeof r.task_id !== "string" || typeof r.title !== "string" || !r.title.trim()) return null;
  const subtasks = Array.isArray(r.subtasks)
    ? r.subtasks
        .filter((s): s is PlanningSubtask => Boolean(s && typeof s.subtask_id === "string" && typeof s.title === "string"))
        .map((s) => ({
          subtask_id: s.subtask_id,
          task_id: s.task_id || r.task_id!,
          title: s.title,
          done: Boolean(s.done),
          status: s.status === "archived" ? "archived" : "active",
          sort_order: Number.isFinite(s.sort_order) ? s.sort_order : 0,
          created_at: typeof s.created_at === "string" ? s.created_at : "",
          updated_at: typeof s.updated_at === "string" ? s.updated_at : "",
        }))
    : [];
  return {
    task_id: r.task_id,
    subject_kind: typeof r.subject_kind === "string" ? r.subject_kind : "standalone",
    subject_id: typeof r.subject_id === "string" ? r.subject_id : "",
    title: r.title,
    notes: typeof r.notes === "string" ? r.notes : "",
    due_date: typeof r.due_date === "string" ? normalizeValidYmd(r.due_date) : null,
    priority: r.priority === "high" || r.priority === "low" ? r.priority : "normal",
    starred: Boolean(r.starred),
    done: Boolean(r.done),
    completed_at: typeof r.completed_at === "string" && r.completed_at ? r.completed_at : null,
    target_amount_minor:
      typeof r.target_amount_minor === "number" && Number.isSafeInteger(r.target_amount_minor) && r.target_amount_minor >= 0
        ? r.target_amount_minor
        : null,
    status: r.status === "archived" ? "archived" : "active",
    sort_order: Number.isFinite(r.sort_order) ? Number(r.sort_order) : 0,
    created_at: typeof r.created_at === "string" ? r.created_at : "",
    updated_at: typeof r.updated_at === "string" ? r.updated_at : "",
    subtasks,
  };
}

function writeLocalTasks(dataset: string, next: PlanningTask[]): void {
  const snapshot = cloneTaskList(next);
  localSnapshots.set(dataset, snapshot);
  activeSnapshots.set(dataset, filterActiveTasks(snapshot));
  const storage = getLocalStorageSafe();
  if (storage) {
    try {
      storage.setItem(storageKey(dataset), JSON.stringify(snapshot));
    } catch {
      // Ignore quota errors
    }
  }
  emitDataset(dataset);
}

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

function deterministicTimestamp(asOfYmd: string, offsetMinutes = 0): string {
  const safeYmd = normalizeValidYmd(asOfYmd) ?? "2026-01-01";
  const hours = String(9 + Math.floor(offsetMinutes / 60)).padStart(2, "0");
  const mins = String(offsetMinutes % 60).padStart(2, "0");
  return `${safeYmd}T${hours}:${mins}:00+08:00`;
}

export function listLocalTasks(dataset: string, includeArchived = false): PlanningTask[] {
  const existing = readLocalTasksRaw(dataset) ?? EMPTY_TASKS;
  return includeArchived ? cloneTaskList(existing) : filterActiveTasks(existing);
}

export function seedDemoTimelineTasksIfEmpty(
  dataset: string,
  context: DemoTaskSeedContext,
  asOfYmd: string,
): PlanningTask[] {
  const existing = readLocalTasksRaw(dataset);
  if (existing !== null) {
    return filterActiveTasks(existing);
  }
  const ts = deterministicTimestamp(asOfYmd, 0);
  const seeded: PlanningTask[] = [];
  let sort = 0;

  const firstGoal = context.goalIds?.[0];
  if (firstGoal) {
    seeded.push({
      task_id: `tsk_seed_goal_1`,
      subject_kind: "goal",
      subject_id: firstGoal.id,
      title: `核对「${firstGoal.name}」本月自动定投金额`,
      notes: "确认工资日后自动划转是否到账",
      due_date: computeQuickDueDate("week", asOfYmd),
      priority: "high",
      starred: true,
      done: false,
      completed_at: null,
      target_amount_minor: null,
      status: "active",
      sort_order: sort++,
      created_at: ts,
      updated_at: ts,
      subtasks: [
        {
          subtask_id: "subt_seed_1",
          task_id: "tsk_seed_goal_1",
          title: "查看上月结余分配记录",
          done: true,
          status: "active",
          sort_order: 0,
          created_at: ts,
          updated_at: ts,
        },
        {
          subtask_id: "subt_seed_2",
          task_id: "tsk_seed_goal_1",
          title: "核实目标专用账户余额",
          done: false,
          status: "active",
          sort_order: 1,
          created_at: ts,
          updated_at: ts,
        },
      ],
    });
  }

  const firstVenture = context.ventureIds?.[0];
  if (firstVenture) {
    seeded.push({
      task_id: `tsk_seed_venture_1`,
      subject_kind: "venture",
      subject_id: firstVenture.id,
      title: `登记「${firstVenture.name}」本月产出与分摊成本`,
      notes: "",
      due_date: computeQuickDueDate("tomorrow", asOfYmd),
      priority: "normal",
      starred: false,
      done: false,
      completed_at: null,
      target_amount_minor: null,
      status: "active",
      sort_order: sort++,
      created_at: ts,
      updated_at: ts,
      subtasks: [],
    });
  }

  const firstSub = context.subscriptionIds?.[0];
  if (firstSub) {
    seeded.push({
      task_id: `tsk_seed_sub_1`,
      subject_kind: "subscription",
      subject_id: firstSub.id,
      title: `评估「${firstSub.name}」续费前是否需要降档`,
      notes: "",
      due_date: firstSub.renewalDate ?? computeQuickDueDate("week", asOfYmd),
      priority: "normal",
      starred: false,
      done: false,
      completed_at: null,
      target_amount_minor: null,
      status: "active",
      sort_order: sort++,
      created_at: ts,
      updated_at: ts,
      subtasks: [],
    });
  }

  if (context.hasPendingLedger) {
    seeded.push({
      task_id: "tsk_seed_pending_1",
      subject_kind: "budget",
      subject_id: "pending-ledger",
      title: "清理待确认流水并补齐归类",
      notes: "优先处理缺失凭据或归类冲突条目",
      due_date: asOfYmd,
      priority: "high",
      starred: true,
      done: false,
      completed_at: null,
      target_amount_minor: null,
      status: "active",
      sort_order: sort++,
      created_at: ts,
      updated_at: ts,
      subtasks: [],
    });
  } else if (context.budgetMonth) {
    seeded.push({
      task_id: "tsk_seed_budget_1",
      subject_kind: "budget",
      subject_id: `budget:${context.budgetMonth}`,
      title: "复盘本月分类预算执行节奏",
      notes: "",
      due_date: computeQuickDueDate("week", asOfYmd),
      priority: "normal",
      starred: false,
      done: false,
      completed_at: null,
      target_amount_minor: null,
      status: "active",
      sort_order: sort++,
      created_at: ts,
      updated_at: ts,
      subtasks: [],
    });
  }

  seeded.push({
    task_id: "tsk_seed_standalone_1",
    subject_kind: "standalone",
    subject_id: "ms_quarterly_checkup",
    title: "季度财务体检与资产盘点",
    notes: "核对现金储备、负债比与年度储蓄里程碑",
    due_date: addDays(asOfYmd, 10),
    priority: "normal",
    starred: false,
    done: false,
    completed_at: null,
    target_amount_minor: 500000,
    status: "active",
    sort_order: sort++,
    created_at: ts,
    updated_at: ts,
    subtasks: [],
  });

  writeLocalTasks(dataset, seeded);
  return filterActiveTasks(seeded);
}

export function createLocalTask(
  dataset: string,
  req: PlanningTaskCreateRequest,
  asOfYmd: string,
): PlanningTask {
  const title = req.title.trim();
  if (!title || Array.from(title).length > 160) {
    throw new Error("任务标题须为 1 到 160 个字符");
  }
  const priority: TaskPriority = req.priority === "high" || req.priority === "low" ? req.priority : "normal";
  const current = readLocalTasksRaw(dataset) ?? [];
  const subjectKind = req.subject_kind || "standalone";
  const subjectId = (req.subject_id ?? "").trim();
  const maxOrder = current
    .filter((t) => t.status !== "archived" && t.subject_kind === subjectKind && t.subject_id === subjectId)
    .reduce((acc, t) => Math.max(acc, t.sort_order), -1);
  const ts = deterministicTimestamp(asOfYmd, (++localSeq) % 60);
  const taskId = `tsk_loc_${Date.now().toString(36)}_${localSeq}`;
  const target =
    req.target_amount_minor != null && Number.isSafeInteger(req.target_amount_minor) && req.target_amount_minor >= 0
      ? req.target_amount_minor
      : null;

  const created: PlanningTask = {
    task_id: taskId,
    subject_kind: subjectKind,
    subject_id: subjectId,
    title,
    notes: (req.notes ?? "").trim(),
    due_date: normalizeValidYmd(req.due_date),
    priority,
    starred: Boolean(req.starred),
    done: false,
    completed_at: null,
    target_amount_minor: target,
    status: "active",
    sort_order: maxOrder + 1,
    created_at: ts,
    updated_at: ts,
    subtasks: [],
  };

  writeLocalTasks(dataset, [...current, created]);
  return cloneTask(created);
}

export function updateLocalTask(
  dataset: string,
  taskId: string,
  req: PlanningTaskUpdateRequest,
  asOfYmd: string,
): PlanningTask {
  const current = readLocalTasksRaw(dataset) ?? [];
  const idx = current.findIndex((t) => t.task_id === taskId);
  if (idx === -1) throw new Error(`找不到任务: ${taskId}`);
  const prev = current[idx]!;
  if (prev.status === "archived") throw new Error("已归档的任务不可编辑");

  const nextTitle = req.title !== undefined ? req.title.trim() : prev.title;
  if (!nextTitle || Array.from(nextTitle).length > 160) {
    throw new Error("任务标题须为 1 到 160 个字符");
  }
  const ts = deterministicTimestamp(asOfYmd, (++localSeq) % 60);

  const nextDone = req.done !== undefined ? Boolean(req.done) : prev.done;
  const nextCompletedAt =
    req.done !== undefined ? (nextDone ? prev.completed_at ?? ts : null) : prev.completed_at;

  const nextDueDate = req.clear_due_date
    ? null
    : req.due_date !== undefined
      ? normalizeValidYmd(req.due_date)
      : prev.due_date;

  const nextTarget = req.clear_target
    ? null
    : req.target_amount_minor !== undefined
      ? Number.isSafeInteger(req.target_amount_minor) && req.target_amount_minor >= 0
        ? req.target_amount_minor
        : prev.target_amount_minor
      : prev.target_amount_minor;

  const updated: PlanningTask = {
    ...prev,
    title: nextTitle,
    notes: req.notes !== undefined ? req.notes.trim() : prev.notes,
    due_date: nextDueDate,
    priority:
      req.priority === "high" || req.priority === "normal" || req.priority === "low" ? req.priority : prev.priority,
    starred: req.starred !== undefined ? Boolean(req.starred) : prev.starred,
    done: nextDone,
    completed_at: nextCompletedAt,
    target_amount_minor: nextTarget,
    updated_at: ts,
    subtasks: prev.subtasks.map((s) => ({ ...s })),
  };

  const next = current.slice();
  next[idx] = updated;
  writeLocalTasks(dataset, next);
  return cloneTask(updated);
}

export function archiveLocalTask(dataset: string, taskId: string, asOfYmd: string): void {
  const current = readLocalTasksRaw(dataset) ?? [];
  const idx = current.findIndex((t) => t.task_id === taskId);
  if (idx === -1) return;
  const ts = deterministicTimestamp(asOfYmd, (++localSeq) % 60);
  const next = current.slice();
  next[idx] = { ...current[idx]!, status: "archived", updated_at: ts };
  writeLocalTasks(dataset, next);
}

export function clearCompletedLocalTasks(
  dataset: string,
  subjectKind: string,
  subjectId: string,
  asOfYmd: string,
): number {
  const current = readLocalTasksRaw(dataset) ?? [];
  const ts = deterministicTimestamp(asOfYmd, (++localSeq) % 60);
  let cleared = 0;
  const next = current.map((task) => {
    if (
      task.status === "active" &&
      task.done &&
      (!subjectKind || task.subject_kind === subjectKind) &&
      (!subjectId || task.subject_id === subjectId)
    ) {
      cleared += 1;
      return { ...task, status: "archived", updated_at: ts };
    }
    return task;
  });
  if (cleared > 0) writeLocalTasks(dataset, next);
  return cleared;
}

export function addLocalSubtask(
  dataset: string,
  taskId: string,
  title: string,
  asOfYmd: string,
): PlanningSubtask {
  const trimmed = title.trim();
  if (!trimmed || Array.from(trimmed).length > 160) {
    throw new Error("子任务标题须为 1 到 160 个字符");
  }
  const current = readLocalTasksRaw(dataset) ?? [];
  const idx = current.findIndex((t) => t.task_id === taskId);
  if (idx === -1) throw new Error(`找不到任务: ${taskId}`);
  const prev = current[idx]!;
  if (prev.status === "archived") throw new Error("已归档的任务不可新增子任务");

  const ts = deterministicTimestamp(asOfYmd, (++localSeq) % 60);
  const maxOrder = prev.subtasks
    .filter((s) => s.status !== "archived")
    .reduce((acc, s) => Math.max(acc, s.sort_order), -1);
  const sub: PlanningSubtask = {
    subtask_id: `subt_loc_${Date.now().toString(36)}_${localSeq}`,
    task_id: taskId,
    title: trimmed,
    done: false,
    status: "active",
    sort_order: maxOrder + 1,
    created_at: ts,
    updated_at: ts,
  };
  const next = current.slice();
  next[idx] = { ...prev, updated_at: ts, subtasks: [...prev.subtasks, sub] };
  writeLocalTasks(dataset, next);
  return { ...sub };
}

export function toggleLocalSubtask(
  dataset: string,
  taskId: string,
  subtaskId: string,
  asOfYmd: string,
): PlanningSubtask {
  const current = readLocalTasksRaw(dataset) ?? [];
  const idx = current.findIndex((t) => t.task_id === taskId);
  if (idx === -1) throw new Error(`找不到任务: ${taskId}`);
  const prev = current[idx]!;
  if (prev.status === "archived") throw new Error("已归档的任务不可切换子任务");
  const subIdx = prev.subtasks.findIndex((s) => s.subtask_id === subtaskId);
  if (subIdx === -1) throw new Error(`找不到子任务: ${subtaskId}`);
  const sub = prev.subtasks[subIdx]!;
  if (sub.status === "archived") throw new Error("已归档的子任务不可切换");

  const ts = deterministicTimestamp(asOfYmd, (++localSeq) % 60);
  const updatedSub: PlanningSubtask = { ...sub, done: !sub.done, updated_at: ts };
  const nextSubs = prev.subtasks.slice();
  nextSubs[subIdx] = updatedSub;
  const next = current.slice();
  next[idx] = { ...prev, updated_at: ts, subtasks: nextSubs };
  writeLocalTasks(dataset, next);
  return { ...updatedSub };
}

export function setLocalSubtaskDone(
  dataset: string,
  taskId: string,
  subtaskId: string,
  done: boolean,
  asOfYmd: string,
): PlanningSubtask {
  const current = readLocalTasksRaw(dataset) ?? [];
  const task = current.find((t) => t.task_id === taskId);
  if (!task) throw new Error(`找不到任务: ${taskId}`);
  if (task.status === "archived") throw new Error("已归档的任务不可切换子任务");
  const sub = task.subtasks.find((s) => s.subtask_id === subtaskId);
  if (!sub) throw new Error(`找不到子任务: ${subtaskId}`);
  if (sub.status === "archived") throw new Error("已归档的子任务不可切换");
  if (sub.done === done) {
    return { ...sub };
  }
  return toggleLocalSubtask(dataset, taskId, subtaskId, asOfYmd);
}

export function archiveLocalSubtask(
  dataset: string,
  taskId: string,
  subtaskId: string,
  asOfYmd: string,
): void {
  const current = readLocalTasksRaw(dataset) ?? [];
  const idx = current.findIndex((t) => t.task_id === taskId);
  if (idx === -1) return;
  const prev = current[idx]!;
  const subIdx = prev.subtasks.findIndex((s) => s.subtask_id === subtaskId);
  if (subIdx === -1) return;

  const ts = deterministicTimestamp(asOfYmd, (++localSeq) % 60);
  const nextSubs = prev.subtasks.slice();
  nextSubs[subIdx] = { ...prev.subtasks[subIdx]!, status: "archived", updated_at: ts };
  const next = current.slice();
  next[idx] = { ...prev, updated_at: ts, subtasks: nextSubs };
  writeLocalTasks(dataset, next);
}

export function clearLocalTaskStore(dataset?: string): void {
  const storage = getLocalStorageSafe();
  if (dataset) {
    localSnapshots.delete(dataset);
    activeSnapshots.delete(dataset);
    storage?.removeItem(storageKey(dataset));
    emitDataset(dataset);
    return;
  }
  for (const key of Array.from(localSnapshots.keys())) {
    localSnapshots.delete(key);
    activeSnapshots.delete(key);
    storage?.removeItem(storageKey(key));
    emitDataset(key);
  }
}
