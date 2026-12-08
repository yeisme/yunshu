package desktop

import (
	"testing"

	"yunshu/internal/app"
)

func TestTasksServiceRoundTrip(t *testing.T) {
	svc, _, _ := newTestService(t, openTestStore(t))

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

}
