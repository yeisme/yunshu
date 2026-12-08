import { describe, expect, test } from "bun:test";
import type { PlanningTask } from "@/mygo";
import { computeQuickDueDate, computeTaskStats, cycleTaskPriority, executeRemoteSetSubtaskDone, isTaskOverdue, sortOpenTasks } from "./timeline-tasks";
import { addLocalSubtask, archiveLocalSubtask, archiveLocalTask, clearCompletedLocalTasks, clearLocalTaskStore, createLocalTask, listLocalTasks, seedDemoTimelineTasksIfEmpty, setLocalSubtaskDone, toggleLocalSubtask, updateLocalTask } from "./timeline-tasks.test-support";

function makeTask(overrides: Partial<PlanningTask> = {}): PlanningTask {
  return {
    task_id: overrides.task_id ?? "tsk_1",
    subject_kind: overrides.subject_kind ?? "goal",
    subject_id: overrides.subject_id ?? "g_1",
    title: overrides.title ?? "测试待办",
    notes: overrides.notes ?? "",
    due_date: overrides.due_date ?? null,
    priority: overrides.priority ?? "normal",
    starred: overrides.starred ?? false,
    done: overrides.done ?? false,
    completed_at: overrides.completed_at ?? null,
    target_amount_minor: overrides.target_amount_minor ?? null,
    status: overrides.status ?? "active",
    sort_order: overrides.sort_order ?? 0,
    created_at: overrides.created_at ?? "2026-12-01T09:00:00+08:00",
    updated_at: overrides.updated_at ?? "2026-12-01T09:00:00+08:00",
    subtasks: overrides.subtasks ?? [],
  };
}

describe("timeline-tasks pure helpers", () => {
  test("isTaskOverdue detects past open tasks only", () => {
    const asOf = "2026-12-10";
    expect(isTaskOverdue(makeTask({ due_date: "2026-12-09", done: false }), asOf)).toBe(true);
    expect(isTaskOverdue(makeTask({ due_date: "2026-12-10", done: false }), asOf)).toBe(false);
    expect(isTaskOverdue(makeTask({ due_date: "2026-12-11", done: false }), asOf)).toBe(false);
    expect(isTaskOverdue(makeTask({ due_date: "2026-12-09", done: true }), asOf)).toBe(false);
    expect(isTaskOverdue(makeTask({ due_date: null, done: false }), asOf)).toBe(false);
  });

  test("sortOpenTasks orders by starred -> overdue -> priority -> dueDate -> createdAt", () => {
    const asOf = "2026-12-10";
    const tasks: PlanningTask[] = [
      makeTask({
        task_id: "t_low_later",
        priority: "low",
        due_date: "2026-12-20",
        created_at: "2026-12-01T08:00:00+08:00",
      }),
      makeTask({
        task_id: "t_high_future",
        priority: "high",
        due_date: "2026-12-15",
        created_at: "2026-12-01T08:00:00+08:00",
      }),
      makeTask({
        task_id: "t_normal_overdue",
        priority: "normal",
        due_date: "2026-12-05",
        created_at: "2026-12-01T10:00:00+08:00",
      }),
      makeTask({
        task_id: "t_starred_low",
        starred: true,
        priority: "low",
        due_date: null,
        created_at: "2026-12-02T08:00:00+08:00",
      }),
      makeTask({
        task_id: "t_starred_overdue",
        starred: true,
        priority: "normal",
        due_date: "2026-12-08",
        created_at: "2026-12-03T08:00:00+08:00",
      }),
      makeTask({
        task_id: "t_normal_nodate_old",
        priority: "normal",
        due_date: null,
        created_at: "2026-12-01T07:00:00+08:00",
      }),
      makeTask({
        task_id: "t_normal_nodate_new",
        priority: "normal",
        due_date: null,
        created_at: "2026-12-01T09:00:00+08:00",
      }),
      makeTask({
        task_id: "t_done_ignored",
        starred: true,
        done: true,
      }),
    ];

    const sorted = sortOpenTasks(tasks, asOf).map((t) => t.task_id);
    expect(sorted).toEqual([
      "t_starred_overdue",
      "t_starred_low",
      "t_normal_overdue",
      "t_high_future",
      "t_normal_nodate_old",
      "t_normal_nodate_new",
      "t_low_later",
    ]);
  });

  test("computeTaskStats handles zero-task boundary and active counts", () => {
    const empty = computeTaskStats([], "2026-12-10");
    expect(empty).toEqual({
      total: 0,
      done: 0,
      open: 0,
      starred: 0,
      overdue: 0,
      highPriorityOpen: 0,
      completionPct: 0,
    });

    const stats = computeTaskStats(
      [
        makeTask({ task_id: "1", done: true, starred: true }),
        makeTask({ task_id: "2", done: false, starred: true, priority: "high", due_date: "2026-12-09" }),
        makeTask({ task_id: "3", done: false, priority: "normal", due_date: "2026-12-15" }),
        makeTask({ task_id: "4", status: "archived", done: false, priority: "high" }),
      ],
      "2026-12-10",
    );
    expect(stats).toEqual({
      total: 3,
      done: 1,
      open: 2,
      starred: 2,
      overdue: 1,
      highPriorityOpen: 1,
      completionPct: 33,
    });
  });

  test("computeQuickDueDate handles month and year boundaries accurately", () => {
    // 2026-01-31 is Saturday (month-end rollover into February)
    expect(computeQuickDueDate("today", "2026-01-31")).toBe("2026-01-31");
    expect(computeQuickDueDate("tomorrow", "2026-01-31")).toBe("2026-02-01");
    expect(computeQuickDueDate("week", "2026-01-31")).toBe("2026-02-01");

    // 2026-12-31 is Thursday
    expect(computeQuickDueDate("today", "2026-12-31")).toBe("2026-12-31");
    expect(computeQuickDueDate("tomorrow", "2026-12-31")).toBe("2027-01-01");
    expect(computeQuickDueDate("week", "2026-12-31")).toBe("2027-01-03");

    // 2026-02-28 is Saturday (non-leap year)
    expect(computeQuickDueDate("tomorrow", "2026-02-28")).toBe("2026-03-01");
    expect(computeQuickDueDate("week", "2026-02-28")).toBe("2026-03-01");

    // Sunday stays on the same Sunday for "week"
    expect(computeQuickDueDate("week", "2026-12-06")).toBe("2026-12-06");
  });

  test("cycleTaskPriority rotates normal -> high -> low -> normal", () => {
    expect(cycleTaskPriority("normal")).toBe("high");
    expect(cycleTaskPriority("high")).toBe("low");
    expect(cycleTaskPriority("low")).toBe("normal");
  });
});

describe("timeline-tasks local store CRUD & lifecycle", () => {
  const dataset = "demo-test";
  const asOf = "2026-12-10";

  test("create, update, toggle, subtask, clearCompleted, and archive work end-to-end", () => {
    clearLocalTaskStore(dataset);

    const created = createLocalTask(
      dataset,
      {
        subject_kind: "goal",
        subject_id: "g_house",
        title: "  核对首付理财收益  ",
        priority: "high",
        starred: true,
        due_date: "2026-12-12",
      },
      asOf,
    );
    expect(created.title).toBe("核对首付理财收益");
    expect(created.starred).toBe(true);
    expect(created.priority).toBe("high");
    expect(listLocalTasks(dataset).length).toBe(1);

    // Add & toggle & archive subtask
    const sub1 = addLocalSubtask(dataset, created.task_id, "导出银行流水", asOf);
    const sub2 = addLocalSubtask(dataset, created.task_id, "核对利息", asOf);
    expect(listLocalTasks(dataset)[0]?.subtasks.length).toBe(2);

    const toggledSub = toggleLocalSubtask(dataset, created.task_id, sub1.subtask_id, asOf);
    expect(toggledSub.done).toBe(true);

    archiveLocalSubtask(dataset, created.task_id, sub2.subtask_id, asOf);
    expect(listLocalTasks(dataset)[0]?.subtasks.length).toBe(1);

    // Update & mark done
    const updated = updateLocalTask(
      dataset,
      created.task_id,
      { done: true, notes: "已完成核对", clear_due_date: true },
      asOf,
    );
    expect(updated.done).toBe(true);
    expect(updated.due_date).toBe(null);
    expect(updated.notes).toBe("已完成核对");
    expect(updated.completed_at !== null).toBe(true);

    // Create another open task and clear completed
    const openTask = createLocalTask(
      dataset,
      { subject_kind: "goal", subject_id: "g_house", title: "准备月度转入" },
      asOf,
    );
    const clearedCount = clearCompletedLocalTasks(dataset, "goal", "g_house", asOf);
    expect(clearedCount).toBe(1);
    const activeAfterClear = listLocalTasks(dataset);
    expect(activeAfterClear.map((t) => t.task_id)).toEqual([openTask.task_id]);

    // Soft-archive keeps row when includeArchived = true
    archiveLocalTask(dataset, openTask.task_id, asOf);
    expect(listLocalTasks(dataset).length).toBe(0);
    expect(listLocalTasks(dataset, true).length).toBe(2);
  });

  test("rejects blank titles and seeds deterministically once", () => {
    clearLocalTaskStore(dataset);

    let threw = false;
    try {
      createLocalTask(dataset, { subject_kind: "standalone", title: "   " }, asOf);
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);

    const firstSeed = seedDemoTimelineTasksIfEmpty(
      dataset,
      {
        goalIds: [{ id: "g_1", name: "应急基金" }],
        ventureIds: [{ id: "v_1", name: "独立专栏" }],
        subscriptionIds: [{ id: "s_1", name: "Figma" }],
        hasPendingLedger: true,
      },
      asOf,
    );
    expect(firstSeed.length >= 4).toBe(true);

    // Calling seed again does not duplicate
    const secondSeed = seedDemoTimelineTasksIfEmpty(
      dataset,
      { goalIds: [{ id: "g_2", name: "另一个目标" }] },
      asOf,
    );
    expect(secondSeed.length).toBe(firstSeed.length);
  });

  test("recovers safely from corrupt JSON in demo localStorage and blocks subtask toggle on archived task", () => {
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;
    const mem = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => mem.set(k, v),
      removeItem: (k: string) => mem.delete(k),
    };

    try {
      clearLocalTaskStore("demo");
      mem.set("yunshu.timeline.tasks.v1:demo", "{corrupt_json");
      expect(listLocalTasks("demo")).toEqual([]);
      let seedThrew = false;
      try {
        seedDemoTimelineTasksIfEmpty("demo", { goalIds: [{ id: "g_1", name: "测试" }] }, asOf);
      } catch {
        seedThrew = true;
      }
      expect(seedThrew).toBe(false);

      // Creating a task after corrupt storage works and overwrites cleanly
      const task = createLocalTask("demo", { subject_kind: "standalone", title: "恢复任务" }, asOf);
      const sub = addLocalSubtask("demo", task.task_id, "子步骤", asOf);
      expect(listLocalTasks("demo").length).toBe(1);

      // Archiving the parent task must forbid toggling its subtasks
      archiveLocalTask("demo", task.task_id, asOf);
      let toggleThrew = false;
      try {
        toggleLocalSubtask("demo", task.task_id, sub.subtask_id, asOf);
      } catch {
        toggleThrew = true;
      }
      expect(toggleThrew).toBe(true);
    } finally {
      clearLocalTaskStore("demo");
      (globalThis as Record<string, unknown>).localStorage = prevStorage;
    }
  });

  test("setLocalSubtaskDone is idempotent and prevents double-toggle corruption", () => {
    clearLocalTaskStore(dataset);
    const task = createLocalTask(
      dataset,
      { subject_kind: "goal", subject_id: "g_1", title: "测试子任务幂等" },
      asOf,
    );
    const sub = addLocalSubtask(dataset, task.task_id, "核对账户", asOf);
    expect(sub.done).toBe(false);

    // Setting done=false when already false is a no-op
    const unchanged = setLocalSubtaskDone(dataset, task.task_id, sub.subtask_id, false, asOf);
    expect(unchanged.done).toBe(false);
    expect(unchanged.updated_at).toBe(sub.updated_at);

    // Setting done=true transitions once; calling done=true again does not flip back
    const doneFirst = setLocalSubtaskDone(dataset, task.task_id, sub.subtask_id, true, asOf);
    expect(doneFirst.done).toBe(true);
    const doneSecond = setLocalSubtaskDone(dataset, task.task_id, sub.subtask_id, true, asOf);
    expect(doneSecond.done).toBe(true);
    expect(doneSecond.updated_at).toBe(doneFirst.updated_at);

    // Reverting to done=false transitions once; calling done=false again stays false
    const undoneFirst = setLocalSubtaskDone(dataset, task.task_id, sub.subtask_id, false, asOf);
    expect(undoneFirst.done).toBe(false);
    const undoneSecond = setLocalSubtaskDone(dataset, task.task_id, sub.subtask_id, false, asOf);
    expect(undoneSecond.done).toBe(false);
    expect(undoneSecond.updated_at).toBe(undoneFirst.updated_at);
  });

  test("executeRemoteSetSubtaskDone reads tasksRef.current and avoids stale double-toggle", async () => {
    const initialSub = {
      subtask_id: "sub_1",
      task_id: "tsk_1",
      title: "远程子步骤",
      done: false,
      status: "active",
      sort_order: 0,
      created_at: "2026-12-01T09:00:00+08:00",
      updated_at: "2026-12-01T09:00:00+08:00",
    };
    const tasksRef = {
      current: [
        makeTask({
          task_id: "tsk_1",
          subtasks: [initialSub],
        }),
      ],
    };
    let committed: PlanningTask[] = tasksRef.current;
    let remoteCalls = 0;

    const toggleRemote = async (taskId: string, subtaskId: string) => {
      remoteCalls += 1;
      const cur = tasksRef.current
        .find((t) => t.task_id === taskId)!
        .subtasks.find((s) => s.subtask_id === subtaskId)!;
      return { ...cur, done: !cur.done };
    };

    // Already false -> no remote toggle
    const r0 = await executeRemoteSetSubtaskDone(
      tasksRef,
      "tsk_1",
      "sub_1",
      false,
      toggleRemote,
      (next) => {
        committed = next;
      },
    );
    expect(r0.done).toBe(false);
    expect(remoteCalls).toBe(0);

    // Complete -> toggles once and updates tasksRef.current immediately
    const r1 = await executeRemoteSetSubtaskDone(
      tasksRef,
      "tsk_1",
      "sub_1",
      true,
      toggleRemote,
      (next) => {
        committed = next;
      },
    );
    expect(r1.done).toBe(true);
    expect(remoteCalls).toBe(1);
    expect(committed[0]?.subtasks[0]?.done).toBe(true);

    // Repeat done=true -> reads updated tasksRef.current, skips remote call
    const r2 = await executeRemoteSetSubtaskDone(
      tasksRef,
      "tsk_1",
      "sub_1",
      true,
      toggleRemote,
      (next) => {
        committed = next;
      },
    );
    expect(r2.done).toBe(true);
    expect(remoteCalls).toBe(1);

    // Undo back to false -> toggles once; repeat undo -> skipped
    const r3 = await executeRemoteSetSubtaskDone(
      tasksRef,
      "tsk_1",
      "sub_1",
      false,
      toggleRemote,
      (next) => {
        committed = next;
      },
    );
    expect(r3.done).toBe(false);
    expect(remoteCalls).toBe(2);

    const r4 = await executeRemoteSetSubtaskDone(
      tasksRef,
      "tsk_1",
      "sub_1",
      false,
      toggleRemote,
      (next) => {
        committed = next;
      },
    );
    expect(r4.done).toBe(false);
    expect(remoteCalls).toBe(2);
  });
});
