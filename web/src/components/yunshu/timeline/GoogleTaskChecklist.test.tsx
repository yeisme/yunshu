import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { PlanningTaskCreateRequest, PlanningTaskUpdateRequest } from "@/mygo";
import { computeQuickDueDate, cycleTaskPriority } from "@/lib/timeline-tasks";
import { addLocalSubtask, archiveLocalSubtask, archiveLocalTask, clearCompletedLocalTasks, clearLocalTaskStore, createLocalTask, listLocalTasks, setLocalSubtaskDone, toggleLocalSubtask, updateLocalTask } from "@/lib/timeline-tasks.test-support";
import { checklistCheckProps, GoogleTaskChecklist } from "./GoogleTaskChecklist";
import { makeSubtaskUndoKey, makeTaskUndoKey } from "./TimelineTaskUndoToast";

describe("GoogleTaskChecklist", () => {
  const dataset = "demo-checklist-test";
  const asOf = "2026-12-10";

  test("only a clicked task or subtask is armed, including after its checkbox remounts", () => {
    const clicked = new Set<string>();
    for (const key of [makeTaskUndoKey("t"), makeSubtaskUndoKey("t", "s")]) {
      let toggles = 0;
      const props = () => checklistCheckProps(clicked, key, () => { toggles++; });
      const currentTarget = { dataset: {} as DOMStringMap };
      expect(props()["data-check-pop"]).toBe(undefined);
      props().onClick({ currentTarget });
      expect(currentTarget.dataset.checkPop).toBe("armed");
      expect(props()["data-check-pop"]).toBe("armed");
      props().onClick({ currentTarget });
      expect(props()["data-check-pop"]).toBe("armed");
      expect(toggles).toBe(2);
    }
    expect(checklistCheckProps(clicked, makeSubtaskUndoKey("other", "s"), () => {})["data-check-pop"]).toBe(undefined);
  });

  function renderChecklist(subjectId = "g_1", clickedChecks?: Set<string>): string {
    const tasks = listLocalTasks(dataset).filter(
      (t) => t.subject_kind === "goal" && t.subject_id === subjectId,
    );
    return renderToStaticMarkup(
      <GoogleTaskChecklist
        subjectKind="goal"
        subjectId={subjectId}
        subjectLabel="购车基金"
        tasks={tasks}
        clickedChecks={clickedChecks}
        asOfYmd={asOf}
        onCreateTask={(req: PlanningTaskCreateRequest) => {
          createLocalTask(dataset, req, asOf);
        }}
        onUpdateTask={(id: string, req: PlanningTaskUpdateRequest) => {
          updateLocalTask(dataset, id, req, asOf);
        }}
        onArchiveTask={(id: string) => {
          archiveLocalTask(dataset, id, asOf);
        }}
        onClearCompleted={(kind: string, id: string) => {
          clearCompletedLocalTasks(dataset, kind, id, asOf);
        }}
        onAddSubtask={(id: string, title: string) => {
          addLocalSubtask(dataset, id, title, asOf);
        }}
        onToggleSubtask={(id: string, subId: string) => {
          toggleLocalSubtask(dataset, id, subId, asOf);
        }}
        onArchiveSubtask={(id: string, subId: string) => {
          archiveLocalSubtask(dataset, id, subId, asOf);
        }}
      />,
    );
  }

  test("renders empty checklist state with accessible quick-add form and mobile-safe input", () => {
    clearLocalTaskStore(dataset);
    const html = renderChecklist();
    expect(html.includes('data-checklist-subject="goal:g_1"')).toBe(true);
    expect(html.includes("0/0 已完成")).toBe(true);
    expect(html.includes("暂无未完成待办")).toBe(true);
    expect(html.includes('aria-label="为 购车基金 添加待办"')).toBe(true);
    expect(html.includes("max-md:text-base")).toBe(true);
    expect(html.includes("今天")).toBe(true);
    expect(html.includes("星标")).toBe(true);
    expect(html.includes("高优")).toBe(true);
  });

  test("renders open tasks, overdue badge, priority cycle, star toggle, subtasks, and completed clear flow", () => {
    clearLocalTaskStore(dataset);

    let threwBlank = false;
    try {
      createLocalTask(dataset, { subject_kind: "goal", subject_id: "g_1", title: "   " }, asOf);
    } catch {
      threwBlank = true;
    }
    expect(threwBlank).toBe(true);

    const t1 = createLocalTask(
      dataset,
      {
        subject_kind: "goal",
        subject_id: "g_1",
        title: "核对首付理财收益",
        priority: "normal",
        starred: false,
        due_date: "2026-12-08",
      },
      asOf,
    );

    let html = renderChecklist();
    expect(html.includes("核对首付理财收益")).toBe(true);
    expect(html.includes("逾期 12-08")).toBe(true);
    expect(html.includes("1 逾期")).toBe(true);
    expect(html.includes(">中<")).toBe(true);

    updateLocalTask(
      dataset,
      t1.task_id,
      {
        priority: cycleTaskPriority(t1.priority),
        starred: true,
        due_date: computeQuickDueDate("today", asOf),
      },
      asOf,
    );

    const s1 = addLocalSubtask(dataset, t1.task_id, "导出银行对账单", asOf);
    const s2 = addLocalSubtask(dataset, t1.task_id, "废弃草稿步骤", asOf);
    toggleLocalSubtask(dataset, t1.task_id, s1.subtask_id, asOf);
    archiveLocalSubtask(dataset, t1.task_id, s2.subtask_id, asOf);

    html = renderChecklist();
    expect(html.includes(">高<")).toBe(true);
    expect(html.includes('aria-pressed="true"')).toBe(true);
    expect(html.includes(">今天<")).toBe(true);
    expect(html.includes("子步骤 1/1")).toBe(true);

    const t2 = createLocalTask(
      dataset,
      { subject_kind: "goal", subject_id: "g_1", title: "预约看车" },
      asOf,
    );
    updateLocalTask(dataset, t1.task_id, { done: true }, asOf);

    html = renderChecklist();
    expect(html.includes("1/2 已完成")).toBe(true);
    expect(html.includes("已完成 (1)")).toBe(true);
    expect(html.includes("清理已完成")).toBe(true);

    updateLocalTask(dataset, t1.task_id, { done: false }, asOf);
    expect(renderChecklist().includes("0/2 已完成")).toBe(true);

    updateLocalTask(dataset, t1.task_id, { done: true }, asOf);
    clearCompletedLocalTasks(dataset, "goal", "g_1", asOf);
    html = renderChecklist();
    expect(html.includes("0/1 已完成")).toBe(true);
    expect(html.includes("清理已完成")).toBe(false);
    expect(html.includes("预约看车")).toBe(true);

    archiveLocalTask(dataset, t2.task_id, asOf);
    expect(renderChecklist().includes("暂无未完成待办")).toBe(true);
  });

  test("exposes deterministic addInputTestId and task checkbox targets for undo focus restoration", () => {
    clearLocalTaskStore(dataset);
    const t = createLocalTask(
      dataset,
      { subject_kind: "goal", subject_id: "g_focus", title: "恢复焦点测试待办" },
      asOf,
    );
    const sub = addLocalSubtask(dataset, t.task_id, "核对子项", asOf);

    const tasks = listLocalTasks(dataset).filter(
      (item) => item.subject_kind === "goal" && item.subject_id === "g_focus",
    );

    const withTestId = renderToStaticMarkup(
      <GoogleTaskChecklist
        subjectKind="goal"
        subjectId="g_focus"
        subjectLabel="测试目标"
        tasks={tasks}
        asOfYmd={asOf}
        addInputTestId="timeline-task-add-input"
        onCreateTask={() => {}}
        onUpdateTask={() => {}}
        onArchiveTask={() => {}}
        onClearCompleted={() => {}}
        onAddSubtask={() => {}}
        onToggleSubtask={() => {}}
        onArchiveSubtask={() => {}}
      />,
    );
    expect(withTestId.includes('data-testid="timeline-task-add-input"')).toBe(true);
    expect(withTestId.includes(`data-task-checkbox="${t.task_id}"`)).toBe(true);
    expect(withTestId.includes("data-check-pop")).toBe(false);
    const movedChecklist = renderChecklist("g_focus", new Set([makeTaskUndoKey(t.task_id)]));
    expect(movedChecklist.match(/data-check-pop="armed"/g)?.length).toBe(1);
    expect(withTestId.includes("group-hover/check:opacity-40")).toBe(true);

    // Without addInputTestId, secondary checklists do not duplicate the testid
    const withoutTestId = renderChecklist("g_focus");
    expect(withoutTestId.includes('data-testid="timeline-task-add-input"')).toBe(false);

    // Immediate completion + idempotent subtask revert works cleanly against local store
    updateLocalTask(dataset, t.task_id, { done: true }, asOf);
    expect(listLocalTasks(dataset).find((x) => x.task_id === t.task_id)?.done).toBe(true);
    updateLocalTask(dataset, t.task_id, { done: false }, asOf);
    expect(listLocalTasks(dataset).find((x) => x.task_id === t.task_id)?.done).toBe(false);

    setLocalSubtaskDone(dataset, t.task_id, sub.subtask_id, true, asOf);
    setLocalSubtaskDone(dataset, t.task_id, sub.subtask_id, true, asOf);
    expect(
      listLocalTasks(dataset)
        .find((x) => x.task_id === t.task_id)
        ?.subtasks.find((s) => s.subtask_id === sub.subtask_id)?.done,
    ).toBe(true);
    setLocalSubtaskDone(dataset, t.task_id, sub.subtask_id, false, asOf);
    expect(
      listLocalTasks(dataset)
        .find((x) => x.task_id === t.task_id)
        ?.subtasks.find((s) => s.subtask_id === sub.subtask_id)?.done,
    ).toBe(false);
  });
});
