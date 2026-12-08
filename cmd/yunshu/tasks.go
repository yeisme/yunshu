package main

import (
	"context"
	"flag"
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/cli"
)

func (r *completeRunner) cmdTasks(ctx context.Context, args []string) int {
	return r.subDispatch(ctx, "tasks", args, map[string]subHandler{
		"list": r.tasksList, "create": r.tasksCreate, "update": r.tasksUpdate,
		"relink": r.tasksRelink, "archive": r.tasksArchive, "clear-completed": r.tasksClearCompleted, "subtask": r.tasksSubtask,
	})
}

func normalizeSpaceBoolFlags(args []string, names map[string]bool) []string {
	if len(args) == 0 || len(names) == 0 {
		return args
	}
	out := make([]string, 0, len(args))
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			return append(out, args[i:]...)
		}
		if strings.HasPrefix(a, "-") && !strings.Contains(a, "=") && names[strings.TrimLeft(a, "-")] && i+1 < len(args) {
			if next := strings.ToLower(strings.TrimSpace(args[i+1])); next == "true" || next == "false" {
				out = append(out, a+"="+next)
				i++
				continue
			}
		}
		out = append(out, a)
	}
	return out
}

func resolveIDFlagOrArg(val, flagName string, fs *flag.FlagSet) (string, error) {
	if id := strings.TrimSpace(val); id != "" {
		if fs.NArg() > 0 {
			return "", app.NewError(app.CodeInvalidArgument, false, "指定 --"+flagName+" 时不能再提供位置参数")
		}
		return id, nil
	}
	if fs.NArg() == 1 {
		if id := strings.TrimSpace(fs.Arg(0)); id != "" {
			return id, nil
		}
	}
	return "", app.NewError(app.CodeInvalidArgument, false, "--"+flagName+" 必填")
}

func optPtr[T any](seen map[string]bool, key string, v *T) *T {
	if seen[key] {
		return v
	}
	return nil
}

func visitedFlags(fs *flag.FlagSet) map[string]bool {
	seen := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { seen[f.Name] = true })
	return seen
}

func (r *completeRunner) tasksList(ctx context.Context, args []string) int {
	var kind, sid, status string
	var includeDone bool
	bools := map[string]bool{"include-done": true}
	return r.runFlags("tasks", "tasks list", normalizeSpaceBoolFlags(args, bools), bools, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&kind, "subject-kind", "", "kind")
		fs.StringVar(&sid, "subject-id", "", "id")
		fs.BoolVar(&includeDone, "include-done", false, "done")
		fs.StringVar(&status, "status", "active", "status")
	}, func(*flag.FlagSet) int {
		stNorm := strings.ToLower(strings.TrimSpace(status))
		if stNorm == "" {
			stNorm = "active"
		}
		if stNorm != "active" && stNorm != "archived" && stNorm != "all" {
			return r.invalid(fmt.Sprintf("不支持的 status: %q", status))
		}
		return r.withApp(func(a *app.App) int {
			items, err := a.ListTasks(ctx, app.ListPlanningTasksQuery{SubjectKind: kind, SubjectID: sid, IncludeArchived: stNorm != "active"})
			if err != nil {
				return r.fail(err)
			}
			filtered, refs := make([]app.PlanningTask, 0, len(items)), make([]string, 0, len(items))
			for _, it := range items {
				if (stNorm == "active" && it.Status != "active") || (stNorm == "archived" && it.Status != "archived") || (!includeDone && it.Done) {
					continue
				}
				filtered = append(filtered, it)
				refs = append(refs, it.TaskID)
			}
			return r.emitOrPrint(map[string]any{"items": filtered, "total": len(filtered)}, "tasks.list", func() {
				for _, t := range filtered {
					r.printTask(t)
				}
				fmt.Fprintf(r.stdout, "共 %d 条\n", len(filtered))
			}, refs...)
		})
	})
}

func (r *completeRunner) tasksCreate(ctx context.Context, args []string) int {
	var req app.PlanningTaskCreateRequest
	var dueDate string
	var targetMinor int64
	bools := map[string]bool{"starred": true}
	return r.runFlags("tasks", "tasks create", normalizeSpaceBoolFlags(args, bools), bools, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&req.Title, "title", "", "title")
		fs.StringVar(&req.SubjectKind, "subject-kind", "standalone", "kind")
		fs.StringVar(&req.SubjectID, "subject-id", "", "id")
		fs.StringVar(&req.Notes, "notes", "", "notes")
		fs.StringVar(&dueDate, "due-date", "", "due")
		fs.StringVar(&req.Priority, "priority", "normal", "priority")
		fs.BoolVar(&req.Starred, "starred", false, "starred")
		fs.Int64Var(&targetMinor, "target-amount-minor", 0, "target")
	}, func(fs *flag.FlagSet) int {
		seen := visitedFlags(fs)
		if strings.TrimSpace(req.SubjectKind) == "" {
			req.SubjectKind = "standalone"
		}
		req.DueDate, req.TargetAmountMinor = optPtr(seen, "due-date", &dueDate), optPtr(seen, "target-amount-minor", &targetMinor)
		return r.withApp(func(a *app.App) int {
			created, err := a.CreateTask(ctx, req)
			return r.reply(created, err, "tasks.create", func() { r.printTask(created) }, created.TaskID)
		})
	})
}

func (r *completeRunner) tasksUpdate(ctx context.Context, args []string) int {
	var taskID, title, notes, dueDate, priority, kind, sid string
	var clearDue, starred, doneFlag, clearTarget bool
	var targetMinor int64
	bools := map[string]bool{"clear-due-date": true, "starred": true, "done": true, "clear-target": true}
	return r.runFlags("tasks", "tasks update", normalizeSpaceBoolFlags(args, bools), bools, -1, func(fs *flag.FlagSet) {
		fs.StringVar(&taskID, "task-id", "", "id")
		fs.StringVar(&title, "title", "", "title")
		fs.StringVar(&notes, "notes", "", "notes")
		fs.StringVar(&dueDate, "due-date", "", "due")
		fs.BoolVar(&clearDue, "clear-due-date", false, "clear due")
		fs.StringVar(&priority, "priority", "", "priority")
		fs.BoolVar(&starred, "starred", false, "starred")
		fs.BoolVar(&doneFlag, "done", false, "done")
		fs.Int64Var(&targetMinor, "target-amount-minor", 0, "target")
		fs.BoolVar(&clearTarget, "clear-target", false, "clear target")
		fs.StringVar(&kind, "subject-kind", "", "kind")
		fs.StringVar(&sid, "subject-id", "", "sid")
	}, func(fs *flag.FlagSet) int {
		id, err := resolveIDFlagOrArg(taskID, "task-id", fs)
		if err != nil {
			return r.fail(err)
		}
		seen := visitedFlags(fs)
		if (seen["due-date"] && clearDue) || (seen["target-amount-minor"] && clearTarget) {
			return r.invalid("冲突的更新与清除参数")
		}
		req := app.PlanningTaskUpdateRequest{
			ClearDueDate: clearDue, ClearTarget: clearTarget,
			Title: optPtr(seen, "title", &title), Notes: optPtr(seen, "notes", &notes), DueDate: optPtr(seen, "due-date", &dueDate),
			Priority: optPtr(seen, "priority", &priority), Starred: optPtr(seen, "starred", &starred), Done: optPtr(seen, "done", &doneFlag),
			TargetAmountMinor: optPtr(seen, "target-amount-minor", &targetMinor), SubjectKind: optPtr(seen, "subject-kind", &kind), SubjectID: optPtr(seen, "subject-id", &sid),
		}
		return r.withApp(func(a *app.App) int {
			updated, err := a.UpdateTask(ctx, id, req)
			return r.reply(updated, err, "tasks.update", func() { r.printTask(updated) }, updated.TaskID)
		})
	})
}

func (r *completeRunner) tasksRelink(ctx context.Context, args []string) int {
	var taskID, kind, sid string
	return r.runFlags("tasks", "tasks relink", args, nil, -1, func(fs *flag.FlagSet) {
		fs.StringVar(&taskID, "task-id", "", "id")
		fs.StringVar(&kind, "subject-kind", "", "kind")
		fs.StringVar(&sid, "subject-id", "", "sid")
	}, func(fs *flag.FlagSet) int {
		id, err := resolveIDFlagOrArg(taskID, "task-id", fs)
		if err != nil {
			return r.fail(err)
		}
		kind, sid = strings.ToLower(strings.TrimSpace(kind)), strings.TrimSpace(sid)
		if kind == "" || (kind != "standalone" && sid == "") {
			return r.invalid("--subject-kind 及对应 --subject-id 必填")
		}
		if kind == "standalone" {
			sid = ""
		}
		return r.withApp(func(a *app.App) int {
			updated, err := a.UpdateTask(ctx, id, app.PlanningTaskUpdateRequest{SubjectKind: &kind, SubjectID: &sid})
			return r.reply(updated, err, "tasks.relink", func() { r.printTask(updated) }, updated.TaskID)
		})
	})
}

func (r *completeRunner) tasksArchive(ctx context.Context, args []string) int {
	var taskID string
	return r.runFlags("tasks", "tasks archive", args, nil, -1, func(fs *flag.FlagSet) { fs.StringVar(&taskID, "task-id", "", "id") }, func(fs *flag.FlagSet) int {
		id, err := resolveIDFlagOrArg(taskID, "task-id", fs)
		if err != nil {
			return r.fail(err)
		}
		return r.withApp(func(a *app.App) int {
			if err := a.ArchiveTask(ctx, id); err != nil {
				return r.fail(err)
			}
			task, err := a.GetTask(ctx, id, true)
			return r.reply(task, err, "tasks.archive", func() { r.printTask(task) }, task.TaskID)
		})
	})
}

func (r *completeRunner) tasksClearCompleted(ctx context.Context, args []string) int {
	var kind, sid string
	return r.runFlags("tasks", "tasks clear-completed", args, nil, 0, func(fs *flag.FlagSet) {
		fs.StringVar(&kind, "subject-kind", "", "kind")
		fs.StringVar(&sid, "subject-id", "", "sid")
	}, func(*flag.FlagSet) int {
		return r.withApp(func(a *app.App) int {
			n, err := a.ClearCompletedTasks(ctx, kind, sid)
			return r.reply(map[string]any{"archived_count": n}, err, "tasks.clear_completed", func() { fmt.Fprintf(r.stdout, "已归档 %d 条已完成任务\n", n) })
		})
	})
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
	if sub != "add" && sub != "toggle" && sub != "archive" {
		r.usage("tasks")
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 tasks subtask 子命令"))
	}
	var taskID, subID, title string
	fs, done, c := r.parse("tasks", "tasks subtask "+sub, args[1:], nil, func(fs *flag.FlagSet) {
		fs.StringVar(&taskID, "task-id", "", "task id")
		if sub == "add" {
			fs.StringVar(&title, "title", "", "title")
		} else {
			fs.StringVar(&subID, "subtask-id", "", "subtask id")
		}
	})
	if done {
		return c
	}
	taskID, subID = strings.TrimSpace(taskID), strings.TrimSpace(subID)
	if fs.NArg() != 0 || taskID == "" || ((sub == "toggle" || sub == "archive") && subID == "") {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "tasks subtask 参数无效"))
	}
	return r.withApp(func(a *app.App) int {
		var scope string
		var refs []string
		switch sub {
		case "add":
			c, err := a.AddSubtask(ctx, taskID, app.PlanningSubtaskCreateRequest{Title: title})
			if err != nil {
				return r.fail(err)
			}
			scope, refs = "tasks.subtask_add", []string{taskID, c.SubtaskID}
		case "toggle":
			t, err := a.ToggleSubtask(ctx, taskID, subID)
			if err != nil {
				return r.fail(err)
			}
			scope, refs = "tasks.subtask_toggle", []string{taskID, t.SubtaskID}
		case "archive":
			if err := a.ArchiveSubtask(ctx, taskID, subID); err != nil {
				return r.fail(err)
			}
			scope, refs = "tasks.subtask_archive", []string{taskID, subID}
		}
		task, err := a.GetTask(ctx, taskID, false)
		return r.reply(task, err, scope, func() { r.printTask(task) }, refs...)
	})
}

func (r *completeRunner) printTask(t app.PlanningTask) {
	subj := t.SubjectKind
	if t.SubjectID != "" {
		subj += ":" + t.SubjectID
	}
	fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\tdone=%t\t%s\t%s\n", t.TaskID, subj, t.Priority, t.Status, t.Done, derefString(t.DueDate), t.Title)
}
