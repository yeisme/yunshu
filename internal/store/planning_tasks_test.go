package store

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func assertV19Objects(t *testing.T, s *Store) {
	t.Helper()
	if len(v19Objects) != 4 {
		t.Fatalf("parsed %d v19 objects %v, want 4", len(v19Objects), v19Objects)
	}
	for _, name := range v19Objects {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name=?`, name).Scan(&n); err != nil || n != 1 {
			t.Fatalf("v19 object %s: count=%d err=%v", name, n, err)
		}
	}
}

func TestMigrateFreshDatabaseInstallsV19(t *testing.T) {
	s, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	assertV19Objects(t, s)
}

func TestMigrateV18ToV19AndRepairAtVersion(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v18 (v1->2->...->18 = 17 steps).
	for range 17 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("upgrade to v18: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 18 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	execSQL(t, s.db, `INSERT INTO category_budgets(budget_id,scope,limit_minor,updated_at) VALUES('bdg_v18_keep','overall',50000,'2026-11-21T15:00:00+08:00')`)
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name IN ('planning_tasks','planning_subtasks')`, 0)
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("migrated version=%d, want %d: %v", v, schemaVersion, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v19 migration changed ledger rows")
	}
	checkCount(t, s, `SELECT count(*) FROM category_budgets WHERE budget_id='bdg_v18_keep'`, 1)
	assertV19Objects(t, s)
	assertFKClean(t, s.db)

	files := migrationFiles(t, s, 18)
	if len(files) != 1 {
		t.Fatalf("v18 backups: %v", files)
	}
	if err := Verify(files[0]); err != nil {
		t.Fatal(err)
	}

	// Verify CHECK constraints on planning_tasks and planning_subtasks.
	if _, err := s.db.Exec(`INSERT INTO planning_tasks(task_id,subject_kind,title,created_at,updated_at) VALUES('bad_id','goal','Test','2026-11-21T15:00:00+08:00','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected task_id GLOB CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO planning_tasks(task_id,subject_kind,title,created_at,updated_at) VALUES('tsk_badkind','invalid','Test','2026-11-21T15:00:00+08:00','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected subject_kind CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO planning_tasks(task_id,subject_kind,title,target_amount_minor,created_at,updated_at) VALUES('tsk_neg','standalone','Test',-1,'2026-11-21T15:00:00+08:00','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected negative target_amount_minor CHECK failure")
	}

	// Verify v == schemaVersion repair path restores dropped v19 tables.
	execSQL(t, s.db, `DROP TABLE planning_subtasks; DROP TABLE planning_tasks;`)
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name IN ('planning_tasks','planning_subtasks')`, 0)
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	assertV19Objects(t, s)
	checkCount(t, s, `SELECT count(*) FROM schema_version WHERE version=19`, 1)
}

func TestPlanningTasksCRUDSubtasksPersistenceAndSoftArchive(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "tasks.db")
	s, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { return testAsOf }

	due := "2026-12-15"
	target := int64(500000)
	t1, err := s.CreateTask(ctx, PlanningTaskCreateRequest{
		SubjectKind:       "goal",
		SubjectID:         "goal_emergency",
		Title:             "攒够应急金首期",
		Notes:             "先存 5000 元",
		DueDate:           &due,
		Priority:          "high",
		Starred:           true,
		TargetAmountMinor: &target,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(t1.TaskID, "tsk_") || t1.Status != "active" || t1.Priority != "high" || !t1.Starred || t1.Done || t1.DueDate == nil || *t1.DueDate != due || t1.TargetAmountMinor == nil || *t1.TargetAmountMinor != target {
		t.Fatalf("unexpected created task: %+v", t1)
	}

	// Subtask CRUD
	sub1, err := s.AddSubtask(ctx, t1.TaskID, PlanningSubtaskCreateRequest{Title: "核对活期余额"})
	if err != nil {
		t.Fatal(err)
	}
	sub2, err := s.AddSubtask(ctx, t1.TaskID, PlanningSubtaskCreateRequest{Title: "转入专户"})
	if err != nil {
		t.Fatal(err)
	}
	toggled, err := s.ToggleSubtask(ctx, t1.TaskID, sub1.SubtaskID)
	if err != nil || !toggled.Done {
		t.Fatalf("ToggleSubtask = %+v, err = %v", toggled, err)
	}
	if err := s.ArchiveSubtask(ctx, t1.TaskID, sub2.SubtaskID); err != nil {
		t.Fatal(err)
	}

	// UpdateTask including ClearDueDate, ClearTarget, Done=true
	newTitle := "攒够应急金首期（已调整）"
	doneTrue := true
	updated, err := s.UpdateTask(ctx, t1.TaskID, PlanningTaskUpdateRequest{
		Title:        &newTitle,
		ClearDueDate: true,
		ClearTarget:  true,
		Done:         &doneTrue,
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.Title != newTitle || updated.DueDate != nil || updated.TargetAmountMinor != nil || !updated.Done || updated.CompletedAt == nil {
		t.Fatalf("unexpected updated task: %+v", updated)
	}

	// Reopen store and verify persistence and archived filtering.
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.now = func() time.Time { return testAsOf }

	activeList, err := s.ListTasks(ctx, ListPlanningTasksQuery{SubjectKind: "goal", SubjectID: "goal_emergency"})
	if err != nil || len(activeList) != 1 {
		t.Fatalf("active list = %+v err = %v", activeList, err)
	}
	if len(activeList[0].Subtasks) != 1 || activeList[0].Subtasks[0].SubtaskID != sub1.SubtaskID || !activeList[0].Subtasks[0].Done {
		t.Fatalf("expected only active subtask sub1, got %+v", activeList[0].Subtasks)
	}

	allList, err := s.ListTasks(ctx, ListPlanningTasksQuery{IncludeArchived: true})
	if err != nil || len(allList) != 1 || len(allList[0].Subtasks) != 2 {
		t.Fatalf("IncludeArchived list = %+v err = %v", allList, err)
	}

	// Create an open task in same scope and verify ClearCompletedTasks only archives done=true tasks.
	openTask, err := s.CreateTask(ctx, PlanningTaskCreateRequest{
		SubjectKind: "goal",
		SubjectID:   "goal_emergency",
		Title:       "继续保持储蓄习惯",
	})
	if err != nil {
		t.Fatal(err)
	}
	cleared, err := s.ClearCompletedTasks(ctx, "goal", "goal_emergency")
	if err != nil || cleared != 1 {
		t.Fatalf("ClearCompletedTasks = %d, err = %v", cleared, err)
	}

	afterClear, err := s.ListTasks(ctx, ListPlanningTasksQuery{SubjectKind: "goal", SubjectID: "goal_emergency"})
	if err != nil || len(afterClear) != 1 || afterClear[0].TaskID != openTask.TaskID {
		t.Fatalf("after clear active tasks = %+v, err = %v", afterClear, err)
	}

	// ArchiveTask hides openTask unless IncludeArchived=true
	if err := s.ArchiveTask(ctx, openTask.TaskID); err != nil {
		t.Fatal(err)
	}
	emptyActive, err := s.ListTasks(ctx, ListPlanningTasksQuery{})
	if err != nil || len(emptyActive) != 0 {
		t.Fatalf("expected 0 active tasks, got %+v, err=%v", emptyActive, err)
	}
	archivedVisible, err := s.ListTasks(ctx, ListPlanningTasksQuery{IncludeArchived: true})
	if err != nil || len(archivedVisible) != 2 {
		t.Fatalf("expected 2 archived tasks with IncludeArchived, got %+v, err=%v", archivedVisible, err)
	}
}

func TestPlanningTasksStoreNegativeCases(t *testing.T) {
	ctx := context.Background()
	s, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.now = func() time.Time { return testAsOf }

	negTarget := int64(-100)
	badDue := "2026-02-30"
	for _, req := range []PlanningTaskCreateRequest{
		{SubjectKind: "bad_kind", Title: "Test"},
		{SubjectKind: "", Title: "Test"},
		{SubjectKind: "goal", Title: "   "},
		{SubjectKind: "goal", Title: strings.Repeat("字", 161)},
		{SubjectKind: "goal", Title: "Test", Priority: "urgent"},
		{SubjectKind: "goal", Title: "Test", DueDate: &badDue},
		{SubjectKind: "goal", Title: "Test", TargetAmountMinor: &negTarget},
	} {
		if _, err := s.CreateTask(ctx, req); !errors.Is(err, ErrPlanningTaskInvalid) {
			t.Fatalf("CreateTask(%+v) = %v, want ErrPlanningTaskInvalid", req, err)
		}
	}

	if _, err := s.UpdateTask(ctx, "tsk_missing", PlanningTaskUpdateRequest{}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("UpdateTask missing = %v, want sql.ErrNoRows", err)
	}
	if err := s.ArchiveTask(ctx, "tsk_missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("ArchiveTask missing = %v, want sql.ErrNoRows", err)
	}
	if _, err := s.AddSubtask(ctx, "tsk_missing", PlanningSubtaskCreateRequest{Title: "Sub"}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("AddSubtask missing task = %v, want sql.ErrNoRows", err)
	}
	if _, err := s.ToggleSubtask(ctx, "tsk_missing", "subt_missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("ToggleSubtask missing = %v, want sql.ErrNoRows", err)
	}
	if err := s.ArchiveSubtask(ctx, "tsk_missing", "subt_missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("ArchiveSubtask missing = %v, want sql.ErrNoRows", err)
	}
}

func TestPlanningTasksBoundaryRunesDatesMoneyConcurrencyAndArchivedSubtask(t *testing.T) {
	ctx := context.Background()
	s, err := OpenStore(filepath.Join(t.TempDir(), "boundary.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.now = func() time.Time { return testAsOf }

	// 1. Exact 160 UTF-8 multi-byte Chinese runes (with surrounding whitespace) succeeds; 161 fails.
	title160 := strings.Repeat("中", 160)
	zero := int64(0)
	leapDue := "2024-02-29"
	t160, err := s.CreateTask(ctx, PlanningTaskCreateRequest{
		SubjectKind:       "standalone",
		Title:             "  " + title160 + "  ",
		Notes:             "   \t\n  ",
		DueDate:           &leapDue,
		TargetAmountMinor: &zero,
	})
	if err != nil {
		t.Fatalf("CreateTask(160 Chinese runes, target=0, 2024-02-29) failed: %v", err)
	}
	if t160.Title != title160 || t160.Notes != "" || t160.DueDate == nil || *t160.DueDate != leapDue || t160.TargetAmountMinor == nil || *t160.TargetAmountMinor != 0 {
		t.Fatalf("unexpected boundary task: %+v", t160)
	}

	if _, err := s.CreateTask(ctx, PlanningTaskCreateRequest{
		SubjectKind: "standalone",
		Title:       strings.Repeat("中", 161),
	}); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("CreateTask(161 Chinese runes) = %v, want ErrPlanningTaskInvalid", err)
	}

	// 2. TargetAmountMinor: MaxInt64 succeeds; -1 fails.
	maxTarget := int64(math.MaxInt64)
	tMax, err := s.CreateTask(ctx, PlanningTaskCreateRequest{
		SubjectKind:       "standalone",
		Title:             "大额目标边界",
		TargetAmountMinor: &maxTarget,
	})
	if err != nil {
		t.Fatalf("CreateTask(MaxInt64) failed: %v", err)
	}
	if tMax.TargetAmountMinor == nil || *tMax.TargetAmountMinor != maxTarget {
		t.Fatalf("MaxInt64 target = %v, want %d", tMax.TargetAmountMinor, maxTarget)
	}
	negOne := int64(-1)
	if _, err := s.CreateTask(ctx, PlanningTaskCreateRequest{
		SubjectKind:       "standalone",
		Title:             "负目标",
		TargetAmountMinor: &negOne,
	}); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("CreateTask(-1) = %v, want ErrPlanningTaskInvalid", err)
	}

	// 3. Invalid non-leap calendar date 2026-02-29 fails.
	badLeap := "2026-02-29"
	if _, err := s.CreateTask(ctx, PlanningTaskCreateRequest{
		SubjectKind: "standalone",
		Title:       "非闰年日期",
		DueDate:     &badLeap,
	}); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("CreateTask(2026-02-29) = %v, want ErrPlanningTaskInvalid", err)
	}

	// 4. Concurrent subtask toggles (21 toggles -> final Done must be true, zero lock errors).
	sub, err := s.AddSubtask(ctx, t160.TaskID, PlanningSubtaskCreateRequest{Title: "并发切换子任务"})
	if err != nil {
		t.Fatal(err)
	}
	const toggles = 21
	var wg sync.WaitGroup
	errs := make(chan error, toggles)
	for range toggles {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.ToggleSubtask(ctx, t160.TaskID, sub.SubtaskID); err != nil {
				errs <- err
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent ToggleSubtask error: %v", err)
	}
	loaded, err := s.ListTasks(ctx, ListPlanningTasksQuery{SubjectKind: "standalone"})
	if err != nil {
		t.Fatal(err)
	}
	var gotSub *PlanningSubtask
	for i := range loaded {
		if loaded[i].TaskID == t160.TaskID && len(loaded[i].Subtasks) == 1 {
			gotSub = &loaded[i].Subtasks[0]
		}
	}
	if gotSub == nil || !gotSub.Done {
		t.Fatalf("after %d toggles expected Done=true, got %+v", toggles, gotSub)
	}

	// 5. Archiving a task with active subtasks: UpdateTask & AddSubtask & ToggleSubtask must reject on archived parent.
	if err := s.ArchiveTask(ctx, t160.TaskID); err != nil {
		t.Fatal(err)
	}
	activeAfterArchive, err := s.ListTasks(ctx, ListPlanningTasksQuery{})
	if err != nil {
		t.Fatal(err)
	}
	for _, task := range activeAfterArchive {
		if task.TaskID == t160.TaskID {
			t.Fatalf("archived task leaked into active ListTasks: %+v", task)
		}
	}
	if _, err := s.AddSubtask(ctx, t160.TaskID, PlanningSubtaskCreateRequest{Title: "归档后新增"}); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("AddSubtask on archived task = %v, want ErrPlanningTaskInvalid", err)
	}
	if _, err := s.ToggleSubtask(ctx, t160.TaskID, sub.SubtaskID); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("ToggleSubtask on archived parent task = %v, want ErrPlanningTaskInvalid", err)
	}
}

func TestPlanningTasksRelinkAndGetTx(t *testing.T) {
	ctx := context.Background()
	s, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.now = func() time.Time { return testAsOf }

	task, err := s.CreateTask(ctx, PlanningTaskCreateRequest{
		SubjectKind: "goal",
		SubjectID:   "goal_1",
		Title:       "关联调整测试任务",
	})
	if err != nil {
		t.Fatal(err)
	}
	subActive, err := s.AddSubtask(ctx, task.TaskID, PlanningSubtaskCreateRequest{Title: "有效子任务"})
	if err != nil {
		t.Fatal(err)
	}
	subArch, err := s.AddSubtask(ctx, task.TaskID, PlanningSubtaskCreateRequest{Title: "归档子任务"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.ArchiveSubtask(ctx, task.TaskID, subArch.SubtaskID); err != nil {
		t.Fatal(err)
	}

	// Relink goal -> venture
	ventureKind := "  VENTURE  "
	ventureID := "  vn_42  "
	relinked, err := s.UpdateTask(ctx, task.TaskID, PlanningTaskUpdateRequest{
		SubjectKind: &ventureKind,
		SubjectID:   &ventureID,
	})
	if err != nil {
		t.Fatalf("relink goal->venture: %v", err)
	}
	if relinked.SubjectKind != "venture" || relinked.SubjectID != "vn_42" {
		t.Fatalf("unexpected relinked task: %+v", relinked)
	}

	// Relink to standalone clears SubjectID even if non-empty SubjectID passed.
	standaloneKind := "standalone"
	leftoverID := "should_be_cleared"
	standaloneTask, err := s.UpdateTask(ctx, task.TaskID, PlanningTaskUpdateRequest{
		SubjectKind: &standaloneKind,
		SubjectID:   &leftoverID,
	})
	if err != nil {
		t.Fatalf("relink -> standalone: %v", err)
	}
	if standaloneTask.SubjectKind != "standalone" || standaloneTask.SubjectID != "" {
		t.Fatalf("standalone relink did not clear SubjectID: %+v", standaloneTask)
	}

	// Reject relink from standalone -> goal without SubjectID.
	goalKind := "goal"
	if _, err := s.UpdateTask(ctx, task.TaskID, PlanningTaskUpdateRequest{
		SubjectKind: &goalKind,
	}); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("relink standalone->goal without SubjectID = %v, want ErrPlanningTaskInvalid", err)
	}

	// Relink standalone -> budget with valid SubjectID.
	budgetKind := "budget"
	budgetID := "bdg_1"
	budgetTask, err := s.UpdateTask(ctx, task.TaskID, PlanningTaskUpdateRequest{
		SubjectKind: &budgetKind,
		SubjectID:   &budgetID,
	})
	if err != nil || budgetTask.SubjectKind != "budget" || budgetTask.SubjectID != "bdg_1" {
		t.Fatalf("relink -> budget = %+v, err=%v", budgetTask, err)
	}

	// Reject invalid subject_kind and empty subject_id on non-standalone.
	badKind := "invalid_kind"
	if _, err := s.UpdateTask(ctx, task.TaskID, PlanningTaskUpdateRequest{SubjectKind: &badKind}); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("invalid subject_kind = %v, want ErrPlanningTaskInvalid", err)
	}
	emptyID := "   "
	if _, err := s.UpdateTask(ctx, task.TaskID, PlanningTaskUpdateRequest{SubjectID: &emptyID}); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("empty subject_id = %v, want ErrPlanningTaskInvalid", err)
	}

	// GetPlanningTaskTx active vs archived subtasks.
	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		gotActiveSubs, err := GetPlanningTaskTx(ctx, tx, task.TaskID, false)
		if err != nil {
			return err
		}
		if len(gotActiveSubs.Subtasks) != 1 || gotActiveSubs.Subtasks[0].SubtaskID != subActive.SubtaskID {
			t.Fatalf("GetPlanningTaskTx(false) subtasks = %+v", gotActiveSubs.Subtasks)
		}
		gotAllSubs, err := GetPlanningTaskTx(ctx, tx, task.TaskID, true)
		if err != nil {
			return err
		}
		if len(gotAllSubs.Subtasks) != 2 {
			t.Fatalf("GetPlanningTaskTx(true) subtasks = %+v", gotAllSubs.Subtasks)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Reject relink on archived task.
	if err := s.ArchiveTask(ctx, task.TaskID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateTask(ctx, task.TaskID, PlanningTaskUpdateRequest{SubjectKind: &standaloneKind}); !errors.Is(err, ErrPlanningTaskInvalid) {
		t.Fatalf("relink archived task = %v, want ErrPlanningTaskInvalid", err)
	}
}
