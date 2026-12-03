package desktop

import (
	"testing"

	"yunshu/internal/app"
)

func TestTasksServiceDemoIsolationAndRealRoundTrip(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))

	// Create a real-mode task first so we can verify demo mode does not leak it.
	due := "2026-12-01"
	target := int64(180000)
	created, err := svc.CreateTask(app.PlanningTaskCreateRequest{
		SubjectKind:       "goal",
		SubjectID:         "goal_laptop",
		Title:             "确定目标配置与预算",
		DueDate:           &due,
		Priority:          "high",
		Starred:           true,
		TargetAmountMinor: &target,
	})
	if err != nil {
		t.Fatal(err)
	}

	// DatasetDemo: ListTasks returns empty slice without leaking real SQLite records; writes return CodePermissionDenied.
	rt.setDataset(DatasetDemo)
	demoList, err := svc.ListTasks(app.ListPlanningTasksQuery{})
	if err != nil || demoList == nil || len(demoList) != 0 {
		t.Fatalf("demo ListTasks = %+v, err=%v", demoList, err)
	}
	if _, err := svc.CreateTask(app.PlanningTaskCreateRequest{SubjectKind: "standalone", Title: "Blocked"}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo CreateTask = %v, want CodePermissionDenied", err)
	}
	if _, err := svc.UpdateTask(created.TaskID, app.PlanningTaskUpdateRequest{ClearTarget: true}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo UpdateTask = %v, want CodePermissionDenied", err)
	}
	if err := svc.ArchiveTask(created.TaskID); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo ArchiveTask = %v, want CodePermissionDenied", err)
	}
	if _, err := svc.ClearCompletedTasks("goal", "goal_laptop"); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo ClearCompletedTasks = %v, want CodePermissionDenied", err)
	}
	if _, err := svc.AddSubtask(created.TaskID, app.PlanningSubtaskCreateRequest{Title: "Sub"}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo AddSubtask = %v, want CodePermissionDenied", err)
	}
	if _, err := svc.ToggleSubtask(created.TaskID, "subt_none"); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo ToggleSubtask = %v, want CodePermissionDenied", err)
	}
	if err := svc.ArchiveSubtask(created.TaskID, "subt_none"); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo ArchiveSubtask = %v, want CodePermissionDenied", err)
	}

	// DatasetReal: full round-trip CreateTask -> AddSubtask -> ToggleSubtask -> UpdateTask -> ClearCompletedTasks.
	rt.setDataset(DatasetReal)
	sub, err := svc.AddSubtask(created.TaskID, app.PlanningSubtaskCreateRequest{Title: "比价官方教育优惠"})
	if err != nil {
		t.Fatal(err)
	}
	toggled, err := svc.ToggleSubtask(created.TaskID, sub.SubtaskID)
	if err != nil || !toggled.Done {
		t.Fatalf("ToggleSubtask = %+v, err=%v", toggled, err)
	}
	doneTrue := true
	updated, err := svc.UpdateTask(created.TaskID, app.PlanningTaskUpdateRequest{
		Done:         &doneTrue,
		ClearDueDate: true,
		ClearTarget:  true,
	})
	if err != nil || !updated.Done || updated.DueDate != nil || updated.TargetAmountMinor != nil {
		t.Fatalf("UpdateTask = %+v, err=%v", updated, err)
	}
	realList, err := svc.ListTasks(app.ListPlanningTasksQuery{SubjectKind: "goal", SubjectID: "goal_laptop"})
	if err != nil || len(realList) != 1 || len(realList[0].Subtasks) != 1 || !realList[0].Subtasks[0].Done {
		t.Fatalf("real ListTasks = %+v, err=%v", realList, err)
	}
	if err := svc.ArchiveSubtask(created.TaskID, sub.SubtaskID); err != nil {
		t.Fatal(err)
	}
	cleared, err := svc.ClearCompletedTasks("goal", "goal_laptop")
	if err != nil || cleared != 1 {
		t.Fatalf("ClearCompletedTasks = %d, err=%v", cleared, err)
	}
	afterClear, err := svc.ListTasks(app.ListPlanningTasksQuery{})
	if err != nil || len(afterClear) != 0 {
		t.Fatalf("after ClearCompletedTasks = %+v, err=%v", afterClear, err)
	}

	// DatasetDemo isolation must also hold for IncludeArchived=true and scoped queries when real store has archived tasks.
	rt.setDataset(DatasetDemo)
	demoArchived, err := svc.ListTasks(app.ListPlanningTasksQuery{SubjectKind: "goal", SubjectID: "goal_laptop", IncludeArchived: true})
	if err != nil || demoArchived == nil || len(demoArchived) != 0 {
		t.Fatalf("demo ListTasks(IncludeArchived=true) = %+v, err=%v", demoArchived, err)
	}
}
