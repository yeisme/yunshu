package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/cli"
)

func (r *completeRunner) cmdTasks(ctx context.Context, args []string) int {
	if hasCompleteHelp(args) {
		r.usage("tasks")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.tasksList(ctx, args[1:])
	case "create":
		return r.tasksCreate(ctx, args[1:])
	case "update":
		return r.tasksUpdate(ctx, args[1:])
	case "relink":
		return r.tasksRelink(ctx, args[1:])
	case "archive":
		return r.tasksArchive(ctx, args[1:])
	case "clear-completed":
		return r.tasksClearCompleted(ctx, args[1:])
	case "subtask":
		return r.tasksSubtask(ctx, args[1:])
	default:
		r.usage("tasks")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 tasks 子命令"))
	}
}

func normalizeSpaceBoolFlags(args []string, names map[string]bool) []string {
	if len(args) == 0 || len(names) == 0 {
		return args
	}
	out := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			out = append(out, args[i:]...)
			break
		}
		if strings.HasPrefix(a, "-") && !strings.Contains(a, "=") {
			name := strings.TrimLeft(a, "-")
			if names[name] && i+1 < len(args) {
				next := strings.ToLower(strings.TrimSpace(args[i+1]))
				if next == "true" || next == "false" {
					out = append(out, a+"="+next)
					i++
					continue
				}
			}
		}
		out = append(out, a)
	}
	return out
}

func resolveTaskIDFlagOrArg(taskID string, fs *flag.FlagSet) (string, error) {
	id := strings.TrimSpace(taskID)
	if id != "" {
		if fs.NArg() > 0 {
			return "", app.NewError(app.CodeInvalidArgument, false, "指定 --task-id 时不能再提供位置参数")
		}
		return id, nil
	}
	if fs.NArg() == 1 {
		argID := strings.TrimSpace(fs.Arg(0))
		if argID != "" {
			return argID, nil
		}
	}
	if fs.NArg() > 1 {
		return "", app.NewError(app.CodeInvalidArgument, false, "最多只接受一个 task_id 位置参数")
	}
	return "", app.NewError(app.CodeInvalidArgument, false, "task_id 必填")
}

func (r *completeRunner) tasksList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("tasks list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var subjectKind, subjectID, status string
	var includeDone bool
	fs.StringVar(&subjectKind, "subject-kind", "", "subject kind")
	fs.StringVar(&subjectID, "subject-id", "", "subject id")
	fs.BoolVar(&includeDone, "include-done", false, "include completed tasks")
	fs.StringVar(&status, "status", "active", "active|archived|all")
	bools := map[string]bool{"include-done": true}
	if handled, code := r.parseCompleteFlags(fs, normalizeSpaceBoolFlags(args, bools), bools, func() { r.usage("tasks") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "tasks list 不接受位置参数"))
	}
	statusNorm := strings.ToLower(strings.TrimSpace(status))
	if statusNorm == "" {
		statusNorm = "active"
	}
	switch statusNorm {
	case "active", "archived", "all":
	default:
		return r.fail(app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的 status: %q（仅支持 active|archived|all）", status)))
	}

	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	items, err := a.ListTasks(ctx, app.ListPlanningTasksQuery{
		SubjectKind:     subjectKind,
		SubjectID:       subjectID,
		IncludeArchived: statusNorm != "active",
	})
	if err != nil {
		return r.fail(err)
	}

	filtered := make([]app.PlanningTask, 0, len(items))
	refs := make([]string, 0, len(items))
	for _, item := range items {
		if statusNorm == "active" && item.Status != "active" {
			continue
		}
		if statusNorm == "archived" && item.Status != "archived" {
			continue
		}
		if !includeDone && item.Done {
			continue
		}
		filtered = append(filtered, item)
		refs = append(refs, item.TaskID)
	}
	if r.json {
		return r.emit(map[string]any{"items": filtered, "total": len(filtered)}, "tasks.list", refs...)
	}
	for _, t := range filtered {
		r.printTask(t)
	}
	fmt.Fprintf(r.stdout, "共 %d 条\n", len(filtered))
	return cli.ExitOK
}

func (r *completeRunner) tasksCreate(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("tasks create", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var title, subjectKind, subjectID, notes, dueDate, priority string
	var starred bool
	var targetAmountMinor int64
	fs.StringVar(&title, "title", "", "task title")
	fs.StringVar(&subjectKind, "subject-kind", "standalone", "goal|venture|subscription|budget|standalone")
	fs.StringVar(&subjectID, "subject-id", "", "subject id")
	fs.StringVar(&notes, "notes", "", "notes")
	fs.StringVar(&dueDate, "due-date", "", "YYYY-MM-DD")
	fs.StringVar(&priority, "priority", "normal", "high|normal|low")
	fs.BoolVar(&starred, "starred", false, "starred")
	fs.Int64Var(&targetAmountMinor, "target-amount-minor", 0, "target amount minor")
	bools := map[string]bool{"starred": true}
	if handled, code := r.parseCompleteFlags(fs, normalizeSpaceBoolFlags(args, bools), bools, func() { r.usage("tasks") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "tasks create 不接受位置参数"))
	}
	seen := map[string]bool{}
	fs.Visit(func(f *flag.Flag) {
		seen[f.Name] = true
	})

	kind := strings.TrimSpace(subjectKind)
	if kind == "" {
		kind = "standalone"
	}
	req := app.PlanningTaskCreateRequest{
		SubjectKind: kind,
		SubjectID:   subjectID,
		Title:       title,
		Notes:       notes,
		Priority:    priority,
		Starred:     starred,
	}
	if seen["due-date"] {
		d := dueDate
		req.DueDate = &d
	}
	if seen["target-amount-minor"] {
		v := targetAmountMinor
		req.TargetAmountMinor = &v
	}

	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	created, err := a.CreateTask(ctx, req)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(created, "tasks.create", created.TaskID)
	}
	r.printTask(created)
	return cli.ExitOK
}

func (r *completeRunner) tasksUpdate(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("tasks update", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var taskID, title, notes, dueDate, priority, subjectKind, subjectID string
	var clearDueDate, starred, done, clearTarget bool
	var targetAmountMinor int64
	fs.StringVar(&taskID, "task-id", "", "task id")
	fs.StringVar(&title, "title", "", "task title")
	fs.StringVar(&notes, "notes", "", "notes")
	fs.StringVar(&dueDate, "due-date", "", "YYYY-MM-DD")
	fs.BoolVar(&clearDueDate, "clear-due-date", false, "clear due date")
	fs.StringVar(&priority, "priority", "", "high|normal|low")
	fs.BoolVar(&starred, "starred", false, "starred")
	fs.BoolVar(&done, "done", false, "done")
	fs.Int64Var(&targetAmountMinor, "target-amount-minor", 0, "target amount minor")
	fs.BoolVar(&clearTarget, "clear-target", false, "clear target amount")
	fs.StringVar(&subjectKind, "subject-kind", "", "goal|venture|subscription|budget|standalone")
	fs.StringVar(&subjectID, "subject-id", "", "subject id")
	bools := map[string]bool{
		"clear-due-date": true,
		"starred":        true,
		"done":           true,
		"clear-target":   true,
	}
	if handled, code := r.parseCompleteFlags(fs, normalizeSpaceBoolFlags(args, bools), bools, func() { r.usage("tasks") }); handled {
		return code
	}

	resolvedID, err := resolveTaskIDFlagOrArg(taskID, fs)
	if err != nil {
		return r.fail(err)
	}

	seen := map[string]bool{}
	fs.Visit(func(f *flag.Flag) {
		seen[f.Name] = true
	})

	if seen["due-date"] && clearDueDate {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--due-date 与 --clear-due-date 不能同时使用"))
	}
	if seen["target-amount-minor"] && clearTarget {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--target-amount-minor 与 --clear-target 不能同时使用"))
	}

	var req app.PlanningTaskUpdateRequest
	if seen["title"] {
		v := title
		req.Title = &v
	}
	if seen["notes"] {
		v := notes
		req.Notes = &v
	}
	if seen["due-date"] {
		v := dueDate
		req.DueDate = &v
	}
	if clearDueDate {
		req.ClearDueDate = true
	}
	if seen["priority"] {
		v := priority
		req.Priority = &v
	}
	if seen["starred"] {
		v := starred
		req.Starred = &v
	}
	if seen["done"] {
		v := done
		req.Done = &v
	}
	if seen["target-amount-minor"] {
		v := targetAmountMinor
		req.TargetAmountMinor = &v
	}
	if clearTarget {
		req.ClearTarget = true
	}
	if seen["subject-kind"] {
		v := subjectKind
		req.SubjectKind = &v
	}
	if seen["subject-id"] {
		v := subjectID
		req.SubjectID = &v
	}

	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	updated, err := a.UpdateTask(ctx, resolvedID, req)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(updated, "tasks.update", updated.TaskID)
	}
	r.printTask(updated)
	return cli.ExitOK
}

func (r *completeRunner) tasksRelink(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("tasks relink", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var taskID, subjectKind, subjectID string
	fs.StringVar(&taskID, "task-id", "", "task id")
	fs.StringVar(&subjectKind, "subject-kind", "", "goal|venture|subscription|budget|standalone")
	fs.StringVar(&subjectID, "subject-id", "", "subject id")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("tasks") }); handled {
		return code
	}

	resolvedID, err := resolveTaskIDFlagOrArg(taskID, fs)
	if err != nil {
		return r.fail(err)
	}
	kind := strings.ToLower(strings.TrimSpace(subjectKind))
	if kind == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--subject-kind 必填"))
	}
	sid := strings.TrimSpace(subjectID)
	if kind == "standalone" {
		sid = ""
	} else if sid == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "非 standalone 任务的 --subject-id 必填"))
	}

	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	updated, err := a.UpdateTask(ctx, resolvedID, app.PlanningTaskUpdateRequest{
		SubjectKind: &kind,
		SubjectID:   &sid,
	})
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(updated, "tasks.relink", updated.TaskID)
	}
	r.printTask(updated)
	return cli.ExitOK
}

func (r *completeRunner) tasksArchive(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("tasks archive", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var taskID string
	fs.StringVar(&taskID, "task-id", "", "task id")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("tasks") }); handled {
		return code
	}

	resolvedID, err := resolveTaskIDFlagOrArg(taskID, fs)
	if err != nil {
		return r.fail(err)
	}

	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	if err := a.ArchiveTask(ctx, resolvedID); err != nil {
		return r.fail(err)
	}
	task, err := a.GetTask(ctx, resolvedID, true)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(task, "tasks.archive", task.TaskID)
	}
	r.printTask(task)
	return cli.ExitOK
}

func (r *completeRunner) tasksClearCompleted(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("tasks clear-completed", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var subjectKind, subjectID string
	fs.StringVar(&subjectKind, "subject-kind", "", "subject kind")
	fs.StringVar(&subjectID, "subject-id", "", "subject id")
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("tasks") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "tasks clear-completed 不接受位置参数"))
	}

	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	count, err := a.ClearCompletedTasks(ctx, subjectKind, subjectID)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(map[string]any{"archived_count": count}, "tasks.clear_completed")
	}
	fmt.Fprintf(r.stdout, "已归档 %d 条已完成任务\n", count)
	return cli.ExitOK
}

func (r *completeRunner) tasksSubtask(ctx context.Context, args []string) int {
	if len(args) == 0 || hasCompleteHelp(args) {
		r.usage("tasks")
		if len(args) == 0 {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "subtask 需要 add|toggle|archive 子命令"))
		}
		return cli.ExitOK
	}
	sub := args[0]
	fs := flag.NewFlagSet("tasks subtask "+sub, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var taskID, subtaskID, title string
	switch sub {
	case "add":
		fs.StringVar(&taskID, "task-id", "", "task id")
		fs.StringVar(&title, "title", "", "subtask title")
	case "toggle", "archive":
		fs.StringVar(&taskID, "task-id", "", "task id")
		fs.StringVar(&subtaskID, "subtask-id", "", "subtask id")
	default:
		r.usage("tasks")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 tasks subtask 子命令"))
	}
	if handled, code := r.parseCompleteFlags(fs, args[1:], nil, func() { r.usage("tasks") }); handled {
		return code
	}
	if fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "tasks subtask 不接受位置参数"))
	}
	taskID = strings.TrimSpace(taskID)
	subtaskID = strings.TrimSpace(subtaskID)
	if taskID == "" {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--task-id 必填"))
	}

	a, closeFn, err := r.open()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	var scope string
	var refs []string
	switch sub {
	case "add":
		created, err := a.AddSubtask(ctx, taskID, app.PlanningSubtaskCreateRequest{Title: title})
		if err != nil {
			return r.fail(err)
		}
		scope = "tasks.subtask_add"
		refs = []string{taskID, created.SubtaskID}
	case "toggle":
		if subtaskID == "" {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "--subtask-id 必填"))
		}
		toggled, err := a.ToggleSubtask(ctx, taskID, subtaskID)
		if err != nil {
			return r.fail(err)
		}
		scope = "tasks.subtask_toggle"
		refs = []string{taskID, toggled.SubtaskID}
	case "archive":
		if subtaskID == "" {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, "--subtask-id 必填"))
		}
		if err := a.ArchiveSubtask(ctx, taskID, subtaskID); err != nil {
			return r.fail(err)
		}
		scope = "tasks.subtask_archive"
		refs = []string{taskID, subtaskID}
	}

	task, err := a.GetTask(ctx, taskID, false)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(task, scope, refs...)
	}
	r.printTask(task)
	return cli.ExitOK
}

func (r *completeRunner) printTask(t app.PlanningTask) {
	due := "—"
	if t.DueDate != nil && *t.DueDate != "" {
		due = *t.DueDate
	}
	subj := t.SubjectKind
	if t.SubjectID != "" {
		subj += ":" + t.SubjectID
	}
	fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\tdone=%t\t%s\t%s\n", t.TaskID, subj, t.Priority, t.Status, t.Done, due, t.Title)
}
