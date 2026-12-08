package app_test

import (
	"context"
	"database/sql"
	"math"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
)

func TestPlanningTasksValidationErrors(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := t.Context()

	neg := int64(-1)
	badDates := []string{"2026-13-45", "2026-1-5", "not-a-date"}
	for _, req := range []app.PlanningTaskCreateRequest{
		{SubjectKind: "goal", Title: ""},
		{SubjectKind: "goal", Title: "   "},
		{SubjectKind: "goal", Title: strings.Repeat("润", 161)},
		{SubjectKind: "unknown", Title: "Valid"},
		{SubjectKind: "", Title: "Valid"},
		{SubjectKind: "goal", Title: "Valid", Priority: "critical"},
		{SubjectKind: "goal", Title: "Valid", TargetAmountMinor: &neg},
	} {
		if _, err := a.CreateTask(ctx, req); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("CreateTask(%+v) code = %q, want %q (err=%v)", req, app.ErrorCode(err), app.CodeInvalidArgument, err)
		}
	}
	for _, badDate := range badDates {
		d := badDate
		if _, err := a.CreateTask(ctx, app.PlanningTaskCreateRequest{
			SubjectKind: "standalone",
			Title:       "Bad Date",
			DueDate:     &d,
		}); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("CreateTask(due_date=%q) code = %q, want %q", badDate, app.ErrorCode(err), app.CodeInvalidArgument)
		}
	}

	if _, err := a.ListTasks(ctx, app.ListPlanningTasksQuery{SubjectKind: "invalid"}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("ListTasks(invalid kind) code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}
	if _, err := a.UpdateTask(ctx, "tsk_missing", app.PlanningTaskUpdateRequest{}); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("UpdateTask(missing) code = %q, want %q", app.ErrorCode(err), app.CodeNotFound)
	}
}

func TestPlanningTasksLifecycleClearCompletedAndAuditRollback(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()

	due := "2026-12-01"
	target := int64(250000)
	tDone, err := a.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind:       "venture",
		SubjectID:         "vn_1",
		Title:             "完成首期内容选题",
		DueDate:           &due,
		Priority:          "high",
		Starred:           true,
		TargetAmountMinor: &target,
	})
	if err != nil {
		t.Fatal(err)
	}
	tOpen, err := a.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind: "venture",
		SubjectID:   "vn_1",
		Title:       "联系赞助方",
	})
	if err != nil {
		t.Fatal(err)
	}
	tOtherDone, err := a.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind: "goal",
		SubjectID:   "goal_1",
		Title:       "其他模块已完成任务",
	})
	if err != nil {
		t.Fatal(err)
	}

	doneTrue := true
	if _, err := a.UpdateTask(ctx, tDone.TaskID, app.PlanningTaskUpdateRequest{Done: &doneTrue}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.UpdateTask(ctx, tOtherDone.TaskID, app.PlanningTaskUpdateRequest{Done: &doneTrue}); err != nil {
		t.Fatal(err)
	}

	sub, err := a.AddSubtask(ctx, tOpen.TaskID, app.PlanningSubtaskCreateRequest{Title: "起草合作邮件"})
	if err != nil {
		t.Fatal(err)
	}
	if toggled, err := a.ToggleSubtask(ctx, tOpen.TaskID, sub.SubtaskID); err != nil || !toggled.Done {
		t.Fatalf("ToggleSubtask = %+v, err=%v", toggled, err)
	}

	// ClearCompletedTasks only archives done=true active tasks in scope (venture/vn_1).
	cleared, err := a.ClearCompletedTasks(ctx, "venture", "vn_1")
	if err != nil || cleared != 1 {
		t.Fatalf("ClearCompletedTasks = %d, err=%v", cleared, err)
	}

	vnTasks, err := a.ListTasks(ctx, app.ListPlanningTasksQuery{SubjectKind: "venture", SubjectID: "vn_1"})
	if err != nil || len(vnTasks) != 1 || vnTasks[0].TaskID != tOpen.TaskID {
		t.Fatalf("expected only tOpen active in venture/vn_1, got %+v, err=%v", vnTasks, err)
	}
	goalTasks, err := a.ListTasks(ctx, app.ListPlanningTasksQuery{SubjectKind: "goal", SubjectID: "goal_1"})
	if err != nil || len(goalTasks) != 1 || goalTasks[0].TaskID != tOtherDone.TaskID {
		t.Fatalf("expected tOtherDone unaffected in goal/goal_1, got %+v, err=%v", goalTasks, err)
	}

	// Soft-archive row remains in DB (no DELETE FROM) and is visible via IncludeArchived.
	if got := countQuery(t, s, `SELECT count(*) FROM planning_tasks WHERE task_id = ? AND status = 'archived'`, tDone.TaskID); got != 1 {
		t.Fatalf("archived row count = %d, want 1", got)
	}
	allVn, err := a.ListTasks(ctx, app.ListPlanningTasksQuery{SubjectKind: "venture", SubjectID: "vn_1", IncludeArchived: true})
	if err != nil || len(allVn) != 2 {
		t.Fatalf("IncludeArchived count = %d, want 2", len(allVn))
	}

	// Audit failure rolls back task write cleanly.
	failing := app.New(s, app.WithClock(func() time.Time { return fixedClock }), app.WithAuditWriter(app.AuditWriterFunc(func(context.Context, *sql.Tx, app.AuditRecord) (app.AuditEntry, error) {
		return app.AuditEntry{}, app.ErrAuditWriteFailed
	})))
	if _, err := failing.CreateTask(ctx, app.PlanningTaskCreateRequest{SubjectKind: "standalone", Title: "Should rollback"}); app.ErrorCode(err) != app.CodeAuditWriteFailed {
		t.Fatalf("expected audit failure rollback, got %v", err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM planning_tasks WHERE title = 'Should rollback'`); got != 0 {
		t.Fatalf("rolled-back task leaked into DB: count=%d", got)
	}

	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid {
		t.Fatalf("VerifyAuditChain = %+v, err=%v", chain, err)
	}
}

func TestPlanningTasksAppBoundaryDatesMoneyRunesAndArchivedSubtask(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()

	title160 := strings.Repeat("语", 160)
	zero := int64(0)
	leapDue := "2024-02-29"
	tZero, err := a.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind:       "standalone",
		Title:             " " + title160 + " ",
		Notes:             "   ",
		DueDate:           &leapDue,
		TargetAmountMinor: &zero,
	})
	if err != nil {
		t.Fatalf("CreateTask(160 runes, 2024-02-29, target=0) failed: %v", err)
	}
	if tZero.Title != title160 || tZero.Notes != "" || tZero.DueDate == nil || *tZero.DueDate != leapDue || tZero.TargetAmountMinor == nil || *tZero.TargetAmountMinor != 0 {
		t.Fatalf("unexpected task: %+v", tZero)
	}

	maxTarget := int64(math.MaxInt64)
	tMax, err := a.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind:       "standalone",
		Title:             "最大金额",
		TargetAmountMinor: &maxTarget,
	})
	if err != nil || tMax.TargetAmountMinor == nil || *tMax.TargetAmountMinor != maxTarget {
		t.Fatalf("CreateTask(MaxInt64) = %+v, err=%v", tMax, err)
	}

	badLeap := "2026-02-29"
	if _, err := a.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind: "standalone",
		Title:       "非闰年",
		DueDate:     &badLeap,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("CreateTask(2026-02-29) code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}

	sub, err := a.AddSubtask(ctx, tZero.TaskID, app.PlanningSubtaskCreateRequest{Title: "待切换子步骤"})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.ArchiveTask(ctx, tZero.TaskID); err != nil {
		t.Fatal(err)
	}
	if _, err := a.UpdateTask(ctx, tZero.TaskID, app.PlanningTaskUpdateRequest{}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("UpdateTask on archived task code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}
	if _, err := a.AddSubtask(ctx, tZero.TaskID, app.PlanningSubtaskCreateRequest{Title: "归档后新增"}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("AddSubtask on archived task code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}
	if _, err := a.ToggleSubtask(ctx, tZero.TaskID, sub.SubtaskID); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("ToggleSubtask on archived parent task code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}

	// ArchiveSubtask is idempotent and does not append duplicate audit/changelog entries on repeat calls.
	if err := a.ArchiveSubtask(ctx, tZero.TaskID, sub.SubtaskID); err != nil {
		t.Fatalf("first ArchiveSubtask failed: %v", err)
	}
	auditAfterFirst := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action = 'planning_subtask.archive'`)
	changelogAfterFirst := countQuery(t, s, `SELECT count(*) FROM changelog WHERE entity_type = 'planning_subtask' AND op = 'status_change'`)
	if auditAfterFirst != 1 || changelogAfterFirst != 1 {
		t.Fatalf("after first ArchiveSubtask: audit=%d changelog=%d, want 1/1", auditAfterFirst, changelogAfterFirst)
	}
	if err := a.ArchiveSubtask(ctx, tZero.TaskID, sub.SubtaskID); err != nil {
		t.Fatalf("second ArchiveSubtask failed: %v", err)
	}
	auditAfterSecond := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action = 'planning_subtask.archive'`)
	changelogAfterSecond := countQuery(t, s, `SELECT count(*) FROM changelog WHERE entity_type = 'planning_subtask' AND op = 'status_change'`)
	if auditAfterSecond != 1 || changelogAfterSecond != 1 {
		t.Fatalf("after second ArchiveSubtask: audit=%d changelog=%d, want 1/1 (duplicate entry)", auditAfterSecond, changelogAfterSecond)
	}
}

func TestPlanningTasksRelinkAndGetTask(t *testing.T) {
	a, s := openTestApp(t)
	ctx := t.Context()

	created, err := a.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind: "goal",
		SubjectID:   "goal_emergency",
		Title:       "跨模块迁移任务",
	})
	if err != nil {
		t.Fatal(err)
	}
	sub1, err := a.AddSubtask(ctx, created.TaskID, app.PlanningSubtaskCreateRequest{Title: "子步骤A"})
	if err != nil {
		t.Fatal(err)
	}
	sub2, err := a.AddSubtask(ctx, created.TaskID, app.PlanningSubtaskCreateRequest{Title: "子步骤B"})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.ArchiveSubtask(ctx, created.TaskID, sub2.SubtaskID); err != nil {
		t.Fatal(err)
	}

	// Non-subject update records planning_task.update.
	newTitle := "跨模块迁移任务（改名）"
	if _, err := a.UpdateTask(ctx, created.TaskID, app.PlanningTaskUpdateRequest{Title: &newTitle}); err != nil {
		t.Fatal(err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action = 'planning_task.update'`); got != 1 {
		t.Fatalf("planning_task.update audit count = %d, want 1", got)
	}

	// Relink goal -> venture records planning_task.relink.
	vnKind := "venture"
	vnID := "vn_99"
	relinked, err := a.UpdateTask(ctx, created.TaskID, app.PlanningTaskUpdateRequest{
		SubjectKind: &vnKind,
		SubjectID:   &vnID,
	})
	if err != nil {
		t.Fatalf("UpdateTask relink: %v", err)
	}
	if relinked.SubjectKind != "venture" || relinked.SubjectID != "vn_99" {
		t.Fatalf("unexpected relinked task: %+v", relinked)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action = 'planning_task.relink'`); got != 1 {
		t.Fatalf("planning_task.relink audit count = %d, want 1", got)
	}

	// Relink -> standalone clears subject_id and records planning_task.relink.
	stKind := "standalone"
	stTask, err := a.UpdateTask(ctx, created.TaskID, app.PlanningTaskUpdateRequest{
		SubjectKind: &stKind,
	})
	if err != nil {
		t.Fatalf("UpdateTask relink standalone: %v", err)
	}
	if stTask.SubjectKind != "standalone" || stTask.SubjectID != "" {
		t.Fatalf("expected standalone with empty subject_id, got %+v", stTask)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action = 'planning_task.relink'`); got != 2 {
		t.Fatalf("planning_task.relink audit count = %d, want 2", got)
	}

	// Negative relink cases.
	badKind := "bogus"
	if _, err := a.UpdateTask(ctx, created.TaskID, app.PlanningTaskUpdateRequest{SubjectKind: &badKind}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("invalid subject_kind code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}
	goalKind := "goal"
	if _, err := a.UpdateTask(ctx, created.TaskID, app.PlanningTaskUpdateRequest{SubjectKind: &goalKind}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("relink standalone->goal without subject_id code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}

	// GetTask active vs archived subtasks.
	gotActive, err := a.GetTask(ctx, created.TaskID, false)
	if err != nil {
		t.Fatalf("GetTask(active): %v", err)
	}
	if len(gotActive.Subtasks) != 1 || gotActive.Subtasks[0].SubtaskID != sub1.SubtaskID {
		t.Fatalf("GetTask(false) subtasks = %+v", gotActive.Subtasks)
	}
	gotAllSubs, err := a.GetTask(ctx, created.TaskID, true)
	if err != nil {
		t.Fatalf("GetTask(includeArchived=true): %v", err)
	}
	if len(gotAllSubs.Subtasks) != 2 {
		t.Fatalf("GetTask(true) subtasks = %+v", gotAllSubs.Subtasks)
	}

	// GetTask validation & not found.
	if _, err := a.GetTask(ctx, "  ", false); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("GetTask(empty) code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}
	if _, err := a.GetTask(ctx, "tsk_missing", false); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("GetTask(missing) code = %q, want %q", app.ErrorCode(err), app.CodeNotFound)
	}

	// Archive task: GetTask(false) -> CodeNotFound, GetTask(true) -> archived task; relink -> CodeInvalidArgument.
	if err := a.ArchiveTask(ctx, created.TaskID); err != nil {
		t.Fatal(err)
	}
	if _, err := a.GetTask(ctx, created.TaskID, false); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("GetTask(archived, includeArchived=false) code = %q, want %q", app.ErrorCode(err), app.CodeNotFound)
	}
	gotArchived, err := a.GetTask(ctx, created.TaskID, true)
	if err != nil || gotArchived.Status != "archived" || len(gotArchived.Subtasks) != 2 {
		t.Fatalf("GetTask(archived, includeArchived=true) = %+v, err=%v", gotArchived, err)
	}
	if _, err := a.UpdateTask(ctx, created.TaskID, app.PlanningTaskUpdateRequest{SubjectKind: &vnKind, SubjectID: &vnID}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("relink on archived task code = %q, want %q", app.ErrorCode(err), app.CodeInvalidArgument)
	}

	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid {
		t.Fatalf("VerifyAuditChain = %+v, err=%v", chain, err)
	}
}
