package main

import (
	"bytes"
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
)

func runTasksCLI(t *testing.T, dbPath string, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := runYunshu(context.Background(), append([]string{"--db", dbPath}, args...), cli.Options{
		Stdout: &stdout,
		Stderr: &stderr,
		Clock:  func() time.Time { return time.Date(2026, 11, 25, 12, 0, 0, 0, model.Shanghai) },
		AppConfig: app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "cli",
			DefaultActorType:  "user",
			DefaultActorID:    "cli-tasks-test",
		},
	})
	return code, stdout.String(), stderr.String()
}

func decodeTasksEnvelope[T any](t *testing.T, raw string, wantScope string) T {
	t.Helper()
	var env model.Envelope[T]
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		t.Fatalf("unmarshal tasks envelope: %v\nraw=%s", err, raw)
	}
	if env.Error != nil || env.Data == nil {
		t.Fatalf("expected success envelope, got err=%+v raw=%s", env.Error, raw)
	}
	if env.Timezone != "Asia/Shanghai" {
		t.Fatalf("timezone = %q, want Asia/Shanghai", env.Timezone)
	}
	if env.DataScope != wantScope {
		t.Fatalf("data_scope = %q, want %q", env.DataScope, wantScope)
	}
	return *env.Data
}

func TestTasksCLILifecycleAndSubtasks(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "tasks.db")

	// 1. Create standalone task with arbitrary flag order.
	code, out, errOut := runTasksCLI(t, dbPath, "tasks", "create", "--title", "核对年终奖", "--priority", "high", "--starred", "--due-date", "2026-12-31", "--target-amount-minor", "500000", "--notes", "包含绩效", "--json")
	if code != cli.ExitOK || errOut != "" {
		t.Fatalf("tasks create failed: code=%d stderr=%q out=%q", code, errOut, out)
	}
	t1 := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.create")
	if t1.SubjectKind != "standalone" || t1.Priority != "high" || !t1.Starred || t1.DueDate == nil || *t1.DueDate != "2026-12-31" || t1.TargetAmountMinor == nil || *t1.TargetAmountMinor != 500000 {
		t.Fatalf("unexpected created task: %+v", t1)
	}

	// 2. Create goal-linked task and verify list filters.
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "create", "--subject-kind", "goal", "--subject-id", "goal_1", "--title", "每月定投", "--json")
	if code != cli.ExitOK {
		t.Fatalf("create goal task failed: code=%d out=%s", code, out)
	}
	t2 := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.create")

	type taskListData struct {
		Items []app.PlanningTask `json:"items"`
		Total int                `json:"total"`
	}
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "list", "--subject-kind", "goal", "--subject-id", "goal_1", "--json")
	if code != cli.ExitOK {
		t.Fatalf("list goal tasks failed: code=%d", code)
	}
	listed := decodeTasksEnvelope[taskListData](t, out, "tasks.list")
	if listed.Total != 1 || len(listed.Items) != 1 || listed.Items[0].TaskID != t2.TaskID {
		t.Fatalf("unexpected filtered task list: %+v", listed)
	}

	// 3. Update task: clear flags + explicit `=` bools, then space-separated bool flags.
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "update", t1.TaskID, "--clear-due-date", "--clear-target", "--starred=false", "--done=true", "--json")
	if code != cli.ExitOK {
		t.Fatalf("tasks update failed: code=%d out=%s", code, out)
	}
	updated := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.update")
	if updated.DueDate != nil || updated.TargetAmountMinor != nil || updated.Starred || !updated.Done || updated.Priority != "high" {
		t.Fatalf("unexpected updated task: %+v", updated)
	}

	// Space-separated bool forms (`--done false`, `--starred true`, `--starred false`, `--done true`) work cleanly.
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "update", "--task-id", t1.TaskID, "--done", "false", "--starred", "true", "--json")
	if code != cli.ExitOK {
		t.Fatalf("tasks update space bools (false/true) failed: code=%d out=%s", code, out)
	}
	spaceToggled := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.update")
	if spaceToggled.Done || !spaceToggled.Starred {
		t.Fatalf("expected done=false starred=true after space bools, got %+v", spaceToggled)
	}
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "update", t1.TaskID, "--starred", "false", "--done", "true", "--json")
	if code != cli.ExitOK {
		t.Fatalf("tasks update space bools (false/true with positional id) failed: code=%d out=%s", code, out)
	}
	spaceReverted := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.update")
	if !spaceReverted.Done || spaceReverted.Starred {
		t.Fatalf("expected done=true starred=false after space bools, got %+v", spaceReverted)
	}

	// Default list excludes done=true; --include-done includes it.
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "list", "--json")
	if code != cli.ExitOK {
		t.Fatalf("list active failed: %d", code)
	}
	activeUndone := decodeTasksEnvelope[taskListData](t, out, "tasks.list")
	if activeUndone.Total != 1 || activeUndone.Items[0].TaskID != t2.TaskID {
		t.Fatalf("expected only undone task t2, got %+v", activeUndone)
	}
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "list", "--include-done", "--json")
	if code != cli.ExitOK {
		t.Fatalf("list include-done failed: %d", code)
	}
	withDone := decodeTasksEnvelope[taskListData](t, out, "tasks.list")
	if withDone.Total != 2 {
		t.Fatalf("expected 2 tasks with --include-done, got %+v", withDone)
	}

	// 4. Relink task from goal to venture, then back to standalone.
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "relink", "--task-id", t2.TaskID, "--subject-kind", "venture", "--subject-id", "ven_9", "--json")
	if code != cli.ExitOK {
		t.Fatalf("relink to venture failed: code=%d out=%s", code, out)
	}
	relinked := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.relink")
	if relinked.SubjectKind != "venture" || relinked.SubjectID != "ven_9" {
		t.Fatalf("unexpected relinked task: %+v", relinked)
	}
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "relink", "--task-id", t2.TaskID, "--subject-kind", "standalone", "--json")
	if code != cli.ExitOK {
		t.Fatalf("relink to standalone failed: code=%d out=%s", code, out)
	}
	relinkedStandalone := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.relink")
	if relinkedStandalone.SubjectKind != "standalone" || relinkedStandalone.SubjectID != "" {
		t.Fatalf("expected cleared subject_id on standalone relink, got %+v", relinkedStandalone)
	}

	// 5. Subtask add / toggle / archive return full parent PlanningTask.
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "subtask", "add", "--task-id", t2.TaskID, "--title", "准备银行卡", "--json")
	if code != cli.ExitOK {
		t.Fatalf("subtask add failed: code=%d out=%s", code, out)
	}
	withSub := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.subtask_add")
	if len(withSub.Subtasks) != 1 || withSub.Subtasks[0].Title != "准备银行卡" || withSub.Subtasks[0].Done {
		t.Fatalf("unexpected subtask_add task: %+v", withSub)
	}
	subID := withSub.Subtasks[0].SubtaskID

	code, out, _ = runTasksCLI(t, dbPath, "tasks", "subtask", "toggle", "--task-id", t2.TaskID, "--subtask-id", subID, "--json")
	if code != cli.ExitOK {
		t.Fatalf("subtask toggle failed: code=%d out=%s", code, out)
	}
	toggledSub := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.subtask_toggle")
	if len(toggledSub.Subtasks) != 1 || !toggledSub.Subtasks[0].Done {
		t.Fatalf("expected toggled subtask done=true, got %+v", toggledSub)
	}

	code, out, _ = runTasksCLI(t, dbPath, "tasks", "subtask", "archive", "--task-id", t2.TaskID, "--subtask-id", subID, "--json")
	if code != cli.ExitOK {
		t.Fatalf("subtask archive failed: code=%d out=%s", code, out)
	}
	archivedSub := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.subtask_archive")
	if len(archivedSub.Subtasks) != 0 {
		t.Fatalf("expected active subtasks empty after archive, got %+v", archivedSub.Subtasks)
	}

	// 6. clear-completed archives t1 (done=true), leaving t2 active.
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "clear-completed", "--json")
	if code != cli.ExitOK {
		t.Fatalf("clear-completed failed: code=%d out=%s", code, out)
	}
	cleared := decodeTasksEnvelope[struct {
		ArchivedCount int `json:"archived_count"`
	}](t, out, "tasks.clear_completed")
	if cleared.ArchivedCount != 1 {
		t.Fatalf("archived_count = %d, want 1", cleared.ArchivedCount)
	}

	// 7. archive t2 and query --status archived / --status all.
	code, out, _ = runTasksCLI(t, dbPath, "tasks", "archive", "--task-id", t2.TaskID, "--json")
	if code != cli.ExitOK {
		t.Fatalf("tasks archive failed: code=%d out=%s", code, out)
	}
	archivedTask := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.archive")
	if archivedTask.Status != "archived" || archivedTask.TaskID != t2.TaskID {
		t.Fatalf("unexpected archived task: %+v", archivedTask)
	}

	code, out, _ = runTasksCLI(t, dbPath, "tasks", "list", "--status", "archived", "--include-done", "--json")
	if code != cli.ExitOK {
		t.Fatalf("list archived failed: %d", code)
	}
	archList := decodeTasksEnvelope[taskListData](t, out, "tasks.list")
	if archList.Total != 2 {
		t.Fatalf("expected 2 archived tasks, got %+v", archList)
	}

	// Help output works cleanly.
	if code, helpOut, _ := runTasksCLI(t, dbPath, "tasks", "--help"); code != cli.ExitOK || !strings.Contains(helpOut, "subtask") {
		t.Fatalf("tasks --help code=%d out=%q", code, helpOut)
	}
}

func TestTasksCLIValidationAndRejections(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "tasks-neg.db")

	// Seed one active task and one archived task.
	code, out, _ := runTasksCLI(t, dbPath, "tasks", "create", "--title", "校验任务", "--json")
	if code != cli.ExitOK {
		t.Fatalf("seed create failed: %d %s", code, out)
	}
	task := decodeTasksEnvelope[app.PlanningTask](t, out, "tasks.create")

	badCases := [][]string{
		{"tasks", "create"},
		{"tasks", "create", "--title", "bad", "--due-date", "2026-13-01"},
		{"tasks", "create", "--title", "bad", "--target-amount-minor", "-10"},
		{"tasks", "create", "--title", "bad", "--target-amount-minor", "12.5"},
		{"tasks", "list", "--status", "deleted"},
		{"tasks", "update", "--task-id", task.TaskID, "--due-date", "2026-12-01", "--clear-due-date"},
		{"tasks", "update", "--task-id", task.TaskID, "--target-amount-minor", "100", "--clear-target"},
		{"tasks", "relink", "--task-id", task.TaskID, "--subject-kind", "goal"},
		{"tasks", "relink", "--task-id", task.TaskID, "--subject-kind", "unknown", "--subject-id", "x"},
		{"tasks", "subtask", "unknown"},
		{"tasks", "subtask", "add", "--task-id", task.TaskID},
		{"tasks", "unknown-subcmd"},
	}
	for _, args := range badCases {
		if c, stdout, stderr := runTasksCLI(t, dbPath, append(args, "--json")...); c != cli.ExitInvalidInput {
			t.Fatalf("%v: exit=%d, want %d; stdout=%s stderr=%s", args, c, cli.ExitInvalidInput, stdout, stderr)
		}
	}

	// Archiving prevents subsequent edits.
	if c, _, _ := runTasksCLI(t, dbPath, "tasks", "archive", task.TaskID); c != cli.ExitOK {
		t.Fatalf("archive failed: %d", c)
	}
	if c, out, _ := runTasksCLI(t, dbPath, "tasks", "update", "--task-id", task.TaskID, "--title", "新标题", "--json"); c != cli.ExitInvalidInput {
		t.Fatalf("updating archived task exit=%d, want %d; out=%s", c, cli.ExitInvalidInput, out)
	}
}
