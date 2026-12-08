import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Goal } from "@/mygo";
import { resolveAnchorScrollBehavior } from "@/lib/page-anchors";
import { ThemeProvider } from "@/lib/theme";
import { useTimelineTasks } from "@/lib/timeline-tasks";
import { listLocalTasks, clearLocalTaskStore, createLocalTask, updateLocalTask } from "@/lib/timeline-tasks.test-support";
import {
  PlanningTimelineContent,
  type PlanningTimelineViewProps,
  TIMELINE_LAYOUT_STORAGE_KEY,
} from "./PlanningTimelineView";
import {
  createUndoCountdownState,
  getUndoRemainingMs,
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
} from "./TimelineTaskUndoToast";

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    goal_id: overrides.goal_id ?? "g_1",
    name: overrides.name ?? "应急储备金",
    short_name: overrides.short_name ?? "应急",
    kind: "savings",
    category: "emergency",
    currency: "CNY",
    priority_rank: overrides.priority_rank ?? 1,
    target_date: overrides.target_date ?? "2026-12-24",
    funds_needed_by: overrides.funds_needed_by ?? overrides.target_date ?? "2026-12-24",
    lead_reason: overrides.lead_reason ?? "年底前补足",
    date_flexibility: "fixed",
    max_delay_months: 0,
    target_amount_minor: overrides.target_amount_minor ?? 3000000,
    price_minor: null,
    down_ratio: null,
    extra_costs: [],
    loan_plan: [],
    pace: { v_minor: 200000, source: "manual" },
    progress: overrides.progress ?? {
      saved_minor: 1500000,
      paid_minor: 0,
      total_minor: 1500000,
      need_minor: 3000000,
      remain_minor: 1500000,
      pct: 0.5,
      auto_inflow_minor: 0,
    },
    required_monthly: { pmt_minor: 200000, feasible: true, note: "" } as unknown as Goal["required_monthly"],
    projected_date: null,
    late_months: null,
    required_return: null,
    urgency: null,
    feasibility: overrides.feasibility ?? ({ tier: "easy", reasons: [] } as unknown as Goal["feasibility"]),
    post_purchase_health: null,
    status: overrides.status ?? "active",
  };
}

function PlanningTimelineView(props: PlanningTimelineViewProps) {
  const ctrl = useTimelineTasks(props.dataset ?? "real", props.asOfYmd);
  return <PlanningTimelineContent {...props} tasksCtrl={{ ...ctrl, loading:false, tasks:listLocalTasks(props.dataset ?? "real") }} />;
}

describe("PlanningTimelineView", () => {
  const dataset = "demo-timeline-view-test";
  const asOf = "2026-12-10";

  test("stamps goals only at their unrounded funding threshold", () => {
    const goal = makeGoal();
    for (const pct of [0.999, 1, 1.05]) {
      const html = renderToStaticMarkup(
        <ThemeProvider>
          <PlanningTimelineView goals={[{ ...goal, progress: { ...goal.progress, pct } }]} asOfYmd={asOf} dataset="stamp-test" />
        </ThemeProvider>,
      );
      expect(html.includes('aria-valuenow="100"')).toBe(true);
      expect(html.includes('aria-label="已达成"')).toBe(pct >= 1);
      expect(html.includes('--stamp-size:40px')).toBe(pct >= 1);
      expect(html.includes('<textPath')).toBe(false);
      expect(html.includes('data-animate="true"')).toBe(false);
    }
  });

  test("renders semantic dual-column mode with dashboard, milestone card, and checklist", () => {
    clearLocalTaskStore(dataset);

    createLocalTask(
      dataset,
      {
        subject_kind: "goal",
        subject_id: "g_1",
        title: "确认定投转入",
        priority: "high",
        starred: true,
        due_date: "2026-12-12",
      },
      asOf,
    );
    createLocalTask(
      dataset,
      {
        subject_kind: "standalone",
        subject_id: "ms_custom_1",
        title: "年度保险续保核对",
        due_date: "2026-12-18",
        target_amount_minor: 650000,
      },
      asOf,
    );

    const html = renderToStaticMarkup(
      <PlanningTimelineView goals={[makeGoal()]} asOfYmd={asOf} dataset={dataset} version={1} />,
    );

    expect(html.includes('data-planning-timeline="true"')).toBe(true);
    expect(html.includes('data-timeline-layout="semantic"')).toBe(true);
    expect(html.includes('data-timeline-dashboard="true"')).toBe(true);
    expect(html.includes("推进总览")).toBe(true);
    expect(html.includes("语义双栏")).toBe(true);
    expect(html.includes("左右交错")).toBe(true);
    expect(html.includes("新建里程碑")).toBe(true);
    expect(html.includes("+ 新建里程碑")).toBe(false);
    expect(html.includes('data-timeline-side="semantic"')).toBe(true);
    expect(html.includes('data-timeline-card="goal:g_1"')).toBe(true);
    expect(html.includes('data-checklist-subject="goal:g_1"')).toBe(true);
    expect(html.includes('data-timeline-card="standalone:ms_custom_1"')).toBe(true);
    expect(html.includes("年度保险续保核对")).toBe(true);
    expect(html.includes("0/2 已完成")).toBe(true);
    expect(html.includes('data-slot="card"')).toBe(false);
  });

  test("supports alternating layout mode when persisted in localStorage", () => {
    clearLocalTaskStore(dataset);
    const store = new Map<string, string>([[TIMELINE_LAYOUT_STORAGE_KEY, "alternating"]]);
    const prevStorage = globalThis.localStorage;
    (globalThis as Record<string, unknown>).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };

    try {
      const html = renderToStaticMarkup(
        <ThemeProvider>
          <PlanningTimelineView
            goals={[
              makeGoal({
                goal_id: "g_a", name: "目标 A", funds_needed_by: "2026-12-15",
                progress: { ...makeGoal().progress, pct: 1 },
              }),
              makeGoal({ goal_id: "g_b", name: "目标 B", funds_needed_by: "2026-12-20" }),
            ]}
            asOfYmd={asOf}
            dataset={dataset}
          />
        </ThemeProvider>,
      );

      expect(html.includes('data-timeline-layout="alternating"')).toBe(true);
      expect(html.includes('data-timeline-side="left"')).toBe(true);
      expect(html.includes('data-timeline-side="right"')).toBe(true);
      expect(html.match(/aria-label="已达成"/g)?.length).toBe(1);
    } finally {
      (globalThis as Record<string, unknown>).localStorage = prevStorage;
    }
  });

  test("renders honest empty state when there are zero goals and zero tasks", () => {
    clearLocalTaskStore(dataset);
    const html = renderToStaticMarkup(
      <PlanningTimelineView goals={[]} asOfYmd={asOf} dataset={dataset} />,
    );

    expect(html.includes('id="timeline-dashboard"')).toBe(true);
    expect(html.includes("scroll-mt-24")).toBe(true);
    expect(html.includes('data-timeline-empty="true"')).toBe(true);
    expect(html.includes("暂无可展示的规划里程碑")).toBe(true);
    expect(html.includes("新建里程碑")).toBe(true);
    expect(html.includes('id="timeline-bucket-')).toBe(false);
  });

  test("renders matching timeline section IDs, scroll-mt-24, and unique timeline-task-add-input", () => {
    clearLocalTaskStore(dataset);

    createLocalTask(
      dataset,
      {
        subject_kind: "standalone",
        subject_id: "ms_overdue",
        title: "逾期里程碑",
        due_date: "2026-12-05",
      },
      asOf,
    );
    createLocalTask(
      dataset,
      {
        subject_kind: "standalone",
        subject_id: "ms_week",
        title: "本周里程碑",
        due_date: "2026-12-12",
      },
      asOf,
    );
    createLocalTask(
      dataset,
      {
        subject_kind: "standalone",
        subject_id: "ms_month",
        title: "本月里程碑",
        due_date: "2026-12-25",
      },
      asOf,
    );
    createLocalTask(
      dataset,
      {
        subject_kind: "standalone",
        subject_id: "ms_upcoming",
        title: "未来里程碑",
        due_date: "2027-02-01",
      },
      asOf,
    );
    const doneTask = createLocalTask(
      dataset,
      {
        subject_kind: "standalone",
        subject_id: "ms_done",
        title: "已完成里程碑",
        due_date: "2026-12-01",
      },
      asOf,
    );
    updateLocalTask(dataset, doneTask.task_id, { done: true }, asOf);

    const html = renderToStaticMarkup(
      <PlanningTimelineView goals={[]} asOfYmd={asOf} dataset={dataset} />,
    );

    expect(html.includes('id="timeline-dashboard"')).toBe(true);
    for (const bucketId of ["overdue", "today_week", "month", "upcoming", "archive"]) {
      expect(html.includes(`id="timeline-bucket-${bucketId}"`)).toBe(true);
    }
    expect((html.match(/data-testid="timeline-task-add-input"/g) ?? []).length).toBe(1);

    // Empty buckets are dynamically omitted
    clearLocalTaskStore(dataset);
    createLocalTask(
      dataset,
      {
        subject_kind: "standalone",
        subject_id: "ms_only_week",
        title: "唯一本周里程碑",
        due_date: "2026-12-12",
      },
      asOf,
    );
    const partialHtml = renderToStaticMarkup(
      <PlanningTimelineView goals={[]} asOfYmd={asOf} dataset={dataset} />,
    );
    expect(partialHtml.includes('id="timeline-bucket-today_week"')).toBe(true);
    expect(partialHtml.includes('id="timeline-bucket-overdue"')).toBe(false);
    expect(partialHtml.includes('id="timeline-bucket-archive"')).toBe(false);
  });

  test("TimelineTaskUndoToast renders accessible toast, countdown scaleX, mobile/desktop stacking, and live region", () => {
    const emptyHtml = renderToStaticMarkup(
      <TimelineTaskUndoToast
        items={[]}
        liveAnnouncement="已撤销完成「核对定投」"
        onUndo={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(emptyHtml.includes('data-testid="timeline-task-undo-toast"')).toBe(false);
    expect(emptyHtml.includes('data-testid="timeline-task-undo-live"')).toBe(true);
    expect(emptyHtml.includes("已撤销完成「核对定投」")).toBe(true);

    const items: UndoCompletionItem[] = [
      {
        key: makeTaskUndoKey("t_1"),
        kind: "task",
        taskId: "t_1",
        title: "核对银行账单",
        completedAt: 1000,
      },
      {
        key: makeSubtaskUndoKey("t_2", "s_1"),
        kind: "subtask",
        taskId: "t_2",
        subtaskId: "s_1",
        parentTitle: "年度规划",
        title: "确认保费扣款",
        completedAt: 2000,
      },
    ];

    const toastHtml = renderToStaticMarkup(
      <TimelineTaskUndoToast
        items={items}
        ttlMs={5000}
        remainingMs={2000}
        paused={true}
        onUndo={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(toastHtml.includes('data-testid="timeline-task-undo-toast"')).toBe(true);
    expect(toastHtml.includes('role="status"')).toBe(true);
    expect(toastHtml.includes('aria-live="polite"')).toBe(true);
    expect(toastHtml.includes('data-testid="timeline-task-undo-btn"')).toBe(true);
    expect(toastHtml.includes("撤销")).toBe(true);
    expect(toastHtml.includes("年度规划 · 确认保费扣款")).toBe(true);
    expect(toastHtml.includes("可连续撤销 2 项")).toBe(true);
    expect(toastHtml.includes('data-undo-paused="true"')).toBe(true);
    expect(toastHtml.includes("ys-toast-enter")).toBe(true);
    expect(toastHtml.includes("ys-undo-progress")).toBe(true);
    expect(toastHtml.includes("scaleX(0.4)")).toBe(true);
    expect(toastHtml.includes("max-md:bottom-[calc(8.25rem+env(safe-area-inset-bottom))]")).toBe(true);
    expect(toastHtml.includes("md:bottom-6 md:left-6 md:max-w-sm")).toBe(true);
  });

  test("undo stack enforces LIFO order, key deduplication, max 5 cap, and archive/clear pruning", () => {
    let stack: UndoCompletionItem[] = [];
    for (let i = 1; i <= 6; i += 1) {
      stack = pushUndoItem(stack, {
        key: makeTaskUndoKey(`t_${i}`),
        kind: "task",
        taskId: `t_${i}`,
        title: `任务 ${i}`,
        completedAt: i * 100,
      });
    }
    expect(stack.length).toBe(MAX_UNDO_ITEMS);
    expect(stack.map((x) => x.taskId)).toEqual(["t_2", "t_3", "t_4", "t_5", "t_6"]);

    // Completing t_3 again moves it to the top without duplicating
    stack = pushUndoItem(stack, {
      key: makeTaskUndoKey("t_3"),
      kind: "task",
      taskId: "t_3",
      title: "任务 3",
      completedAt: 900,
    });
    expect(stack.length).toBe(5);
    expect(stack.map((x) => x.taskId)).toEqual(["t_2", "t_4", "t_5", "t_6", "t_3"]);

    // Add a subtask under t_4 and prune by subtask vs task vs cleared set
    stack = pushUndoItem(stack, {
      key: makeSubtaskUndoKey("t_4", "sub_a"),
      kind: "subtask",
      taskId: "t_4",
      subtaskId: "sub_a",
      parentTitle: "任务 4",
      title: "子步骤 A",
      completedAt: 1000,
    });
    expect(stack.length).toBe(5);
    expect(stack.map((x) => x.key)).toEqual([
      "task:t_4",
      "task:t_5",
      "task:t_6",
      "task:t_3",
      "subtask:t_4:sub_a",
    ]);

    // LIFO pop returns top item first
    const pop1 = popUndoItem(stack);
    expect(pop1.item?.key).toBe("subtask:t_4:sub_a");
    stack = pop1.rest;

    // Prune subtask only
    const withSub = pushUndoItem(stack, {
      key: makeSubtaskUndoKey("t_5", "sub_b"),
      kind: "subtask",
      taskId: "t_5",
      subtaskId: "sub_b",
      parentTitle: "任务 5",
      title: "子步骤 B",
      completedAt: 1100,
    });
    expect(pruneUndoForSubtask(withSub, "t_5", "sub_b").some((x) => x.key === "subtask:t_5:sub_b")).toBe(false);
    expect(pruneUndoForTask(withSub, "t_5").some((x) => x.taskId === "t_5")).toBe(false);

    // clearCompleted prunes cleared task IDs
    const prunedClear = pruneUndoForTaskIds(withSub, new Set(["t_4", "t_6"]));
    expect(prunedClear.map((x) => x.taskId)).toEqual(["t_5", "t_3", "t_5"]);
  });

  test("keyboard shortcut guard handles Cmd/Ctrl+Z only outside editable fields and open dialogs", () => {
    const cmdZ = { metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, key: "z" };
    const ctrlZ = { metaKey: false, ctrlKey: true, shiftKey: false, altKey: false, key: "Z" };
    const cmdShiftZ = { metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, key: "z" };

    expect(shouldHandleUndoShortcut(cmdZ, 0, null)).toBe(false);
    expect(shouldHandleUndoShortcut(cmdShiftZ, 1, null)).toBe(false);
    expect(
      shouldHandleUndoShortcut(cmdZ, 1, {
        activeElement: { tagName: "BODY", isContentEditable: false },
        querySelector: () => null,
      }),
    ).toBe(true);
    expect(
      shouldHandleUndoShortcut(ctrlZ, 2, {
        activeElement: { tagName: "BUTTON", isContentEditable: false },
        querySelector: () => null,
      }),
    ).toBe(true);

    // Ignored inside INPUT, TEXTAREA, SELECT, or contenteditable
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      expect(
        shouldHandleUndoShortcut(cmdZ, 1, {
          activeElement: { tagName, isContentEditable: false },
          querySelector: () => null,
        }),
      ).toBe(false);
    }
    expect(
      shouldHandleUndoShortcut(cmdZ, 1, {
        activeElement: { tagName: "DIV", isContentEditable: true },
        querySelector: () => null,
      }),
    ).toBe(false);

    // Ignored when a dialog/alertdialog is open
    expect(
      shouldHandleUndoShortcut(cmdZ, 1, {
        activeElement: { tagName: "BODY", isContentEditable: false },
        querySelector: (selector) => (selector.includes('[role="dialog"]') ? {} : null),
      }),
    ).toBe(false);
  });

  test("countdown timer honors 5000ms TTL and pauses/resumes cleanly on hover or focus", () => {
    let cd = createUndoCountdownState(1000, UNDO_TTL_MS, false);
    expect(getUndoRemainingMs(cd, 3000)).toBe(3000);

    // Hover/focus pause at t=3000 freezes remaining at 3000ms
    cd = pauseUndoCountdown(cd, 3000);
    expect(getUndoRemainingMs(cd, 9000)).toBe(3000);

    // Blur/mouse-leave resume at t=9000 continues countdown from 3000ms -> expires at t=12000
    cd = resumeUndoCountdown(cd, 9000);
    expect(getUndoRemainingMs(cd, 10500)).toBe(1500);
    expect(getUndoRemainingMs(cd, 12000)).toBe(0);
  });

  test("resolveAnchorScrollBehavior respects prefers-reduced-motion", () => {
    const g = globalThis as Record<string, unknown>;
    const hadWindow = "window" in g;
    const prevWindow = g.window;

    try {
      g.window = {
        matchMedia: () => ({ matches: true }),
      };
      expect(resolveAnchorScrollBehavior()).toBe("auto");

      g.window = {
        matchMedia: () => ({ matches: false }),
      };
      expect(resolveAnchorScrollBehavior()).toBe("smooth");
    } finally {
      if (hadWindow) g.window = prevWindow;
      else delete g.window;
    }
  });

  test("M3 touched files obey visual & accessibility gate invariants", async () => {
    const files = [
      "TimelineTaskUndoToast.tsx",
      "GoogleTaskChecklist.tsx",
      "PlanningTimelineView.tsx",
    ];
    for (const name of files) {
      const src = await (await fetch(new URL(name, import.meta.url))).text();
      expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
      expect(src.includes("animate-" + "spin") || src.includes("Loader" + "2")).toBe(false);
      expect(src.includes("sm:" + "max-w-")).toBe(false);
      expect(src.includes("linear-" + "gradient")).toBe(false);
      expect(src.includes("bg-" + "gradient-")).toBe(false);
    }
  });
});
