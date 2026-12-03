package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/netproxy"
)

const (
	toolTasksList           = "yunshu.tasks.list"
	toolTasksCreate         = "yunshu.tasks.create"
	toolTasksUpdate         = "yunshu.tasks.update"
	toolTasksRelink         = "yunshu.tasks.relink"
	toolTasksArchive        = "yunshu.tasks.archive"
	toolTasksClearCompleted = "yunshu.tasks.clear_completed"
	toolTasksSubtaskAdd     = "yunshu.tasks.subtask_add"
	toolTasksSubtaskToggle  = "yunshu.tasks.subtask_toggle"
	toolTasksSubtaskArchive = "yunshu.tasks.subtask_archive"

	toolProxyStatus   = "yunshu.proxy.status"
	toolProxySave     = "yunshu.proxy.save"
	toolProxyDelete   = "yunshu.proxy.delete"
	toolProxySettings = "yunshu.proxy.settings"
	toolProxyTest     = "yunshu.proxy.test"
)

func writeDAnnotations(title string, openWorld bool) ToolAnnotations {
	return ToolAnnotations{
		Title:             title,
		ReadOnlyHint:      false,
		DestructiveHint:   false,
		IdempotentHint:    false,
		OpenWorldHint:     openWorld,
		PermissionLevel:   "D",
		HumanConfirmation: true,
	}
}

func v12PlanningProxyTools() []registeredTool {
	subjectKinds := []string{"goal", "venture", "subscription", "budget", "standalone"}
	priorities := []string{"high", "normal", "low"}
	proxyTypes := []string{"direct", "socks5", "http", "https"}

	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolTasksList,
				Description: "List planning tasks and nested subtasks filtered by subject_kind, subject_id, status (active|archived|all), and include_done. Task titles, notes, and subtask titles are marked as untrusted_text. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"subject_kind": map[string]any{"type": "string", "enum": subjectKinds},
					"subject_id":   map[string]any{"type": "string"},
					"include_done": map[string]any{"type": "boolean"},
					"status":       map[string]any{"type": "string", "enum": []string{"active", "archived", "all"}},
				}),
				Annotations: readAnnotations("List Planning Tasks"),
			},
			handler: handleTasksList,
		},
		{
			def: ToolDefinition{
				Name:        toolTasksCreate,
				Description: "Create a planning task linked to a goal/venture/subscription/budget or standalone milestone. Task title and notes are marked as untrusted_text. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"title":               map[string]any{"type": "string", "minLength": 1, "maxLength": 160},
					"subject_kind":        map[string]any{"type": "string", "enum": subjectKinds},
					"subject_id":          map[string]any{"type": "string"},
					"notes":               map[string]any{"type": "string", "maxLength": 4096},
					"due_date":            map[string]any{"type": "string", "description": "Optional YYYY-MM-DD"},
					"priority":            map[string]any{"type": "string", "enum": priorities},
					"starred":             map[string]any{"type": "boolean"},
					"target_amount_minor": map[string]any{"type": "integer", "minimum": 0},
				}, "title"),
				Annotations: writeDAnnotations("Create Planning Task", false),
			},
			handler: handleTasksCreate,
		},
		{
			def: ToolDefinition{
				Name:        toolTasksUpdate,
				Description: "Patch mutable fields of an active planning task. Rejects conflicting due_date+clear_due_date or target_amount_minor+clear_target. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"task_id":             map[string]any{"type": "string", "minLength": 1},
					"title":               map[string]any{"type": "string", "minLength": 1, "maxLength": 160},
					"notes":               map[string]any{"type": "string", "maxLength": 4096},
					"due_date":            map[string]any{"type": "string", "description": "Optional YYYY-MM-DD"},
					"clear_due_date":      map[string]any{"type": "boolean"},
					"priority":            map[string]any{"type": "string", "enum": priorities},
					"starred":             map[string]any{"type": "boolean"},
					"done":                map[string]any{"type": "boolean"},
					"target_amount_minor": map[string]any{"type": "integer", "minimum": 0},
					"clear_target":        map[string]any{"type": "boolean"},
					"subject_kind":        map[string]any{"type": "string", "enum": subjectKinds},
					"subject_id":          map[string]any{"type": "string"},
				}, "task_id"),
				Annotations: writeDAnnotations("Update Planning Task", false),
			},
			handler: handleTasksUpdate,
		},
		{
			def: ToolDefinition{
				Name:        toolTasksRelink,
				Description: "Relink an active planning task to a different subject_kind and subject_id (or standalone). [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"task_id":      map[string]any{"type": "string", "minLength": 1},
					"subject_kind": map[string]any{"type": "string", "enum": subjectKinds},
					"subject_id":   map[string]any{"type": "string"},
				}, "task_id", "subject_kind"),
				Annotations: writeDAnnotations("Relink Planning Task", false),
			},
			handler: handleTasksRelink,
		},
		{
			def: ToolDefinition{
				Name:        toolTasksArchive,
				Description: "Soft-archive a planning task and return the archived task record. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"task_id": map[string]any{"type": "string", "minLength": 1},
				}, "task_id"),
				Annotations: writeDAnnotations("Archive Planning Task", false),
			},
			handler: handleTasksArchive,
		},
		{
			def: ToolDefinition{
				Name:        toolTasksClearCompleted,
				Description: "Soft-archive all completed active tasks matching optional subject_kind and subject_id. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"subject_kind": map[string]any{"type": "string", "enum": subjectKinds},
					"subject_id":   map[string]any{"type": "string"},
				}),
				Annotations: writeDAnnotations("Clear Completed Planning Tasks", false),
			},
			handler: handleTasksClearCompleted,
		},
		{
			def: ToolDefinition{
				Name:        toolTasksSubtaskAdd,
				Description: "Add an active subtask under a planning task and return the updated parent task. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"task_id": map[string]any{"type": "string", "minLength": 1},
					"title":   map[string]any{"type": "string", "minLength": 1, "maxLength": 160},
				}, "task_id", "title"),
				Annotations: writeDAnnotations("Add Planning Subtask", false),
			},
			handler: handleTasksSubtaskAdd,
		},
		{
			def: ToolDefinition{
				Name:        toolTasksSubtaskToggle,
				Description: "Toggle the done status of an active subtask and return the updated parent task. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"task_id":    map[string]any{"type": "string", "minLength": 1},
					"subtask_id": map[string]any{"type": "string", "minLength": 1},
				}, "task_id", "subtask_id"),
				Annotations: writeDAnnotations("Toggle Planning Subtask", false),
			},
			handler: handleTasksSubtaskToggle,
		},
		{
			def: ToolDefinition{
				Name:        toolTasksSubtaskArchive,
				Description: "Soft-archive a subtask under a planning task and return the updated parent task. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"task_id":    map[string]any{"type": "string", "minLength": 1},
					"subtask_id": map[string]any{"type": "string", "minLength": 1},
				}, "task_id", "subtask_id"),
				Annotations: writeDAnnotations("Archive Planning Subtask", false),
			},
			handler: handleTasksSubtaskArchive,
		},
		{
			def: ToolDefinition{
				Name:        toolProxyStatus,
				Description: "Read machine-scoped native sync proxy configuration (passwords redacted, has_password boolean only). Denied for account-scoped tokens. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{}),
				Annotations: readAnnotations("Get Sync Proxy Status"),
			},
			handler: handleProxyStatus,
		},
		{
			def: ToolDefinition{
				Name:        toolProxySave,
				Description: "Create or update a machine-scoped native sync proxy profile in 0600 storage without returning plaintext passwords. Denied for account-scoped tokens. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"id":             map[string]any{"type": "string"},
					"name":           map[string]any{"type": "string", "minLength": 1, "maxLength": 64},
					"type":           map[string]any{"type": "string", "enum": proxyTypes},
					"host":           map[string]any{"type": "string"},
					"port":           map[string]any{"type": "integer", "minimum": 0, "maximum": 65535},
					"username":       map[string]any{"type": "string"},
					"password":       map[string]any{"type": "string"},
					"clear_password": map[string]any{"type": "boolean"},
					"activate":       map[string]any{"type": "boolean"},
				}, "name", "type"),
				Annotations: writeDAnnotations("Save Sync Proxy Profile", false),
			},
			handler: handleProxySave,
		},
		{
			def: ToolDefinition{
				Name:        toolProxyDelete,
				Description: "Delete a machine-scoped native sync proxy profile by profile_id. Denied for account-scoped tokens. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"profile_id": map[string]any{"type": "string", "minLength": 1},
				}, "profile_id"),
				Annotations: writeDAnnotations("Delete Sync Proxy Profile", false),
			},
			handler: handleProxyDelete,
		},
		{
			def: ToolDefinition{
				Name:        toolProxySettings,
				Description: "Update machine-scoped proxy routing toggles and active profile selection, preserving omitted fields. Denied for account-scoped tokens. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"enabled":            map[string]any{"type": "boolean"},
					"active_profile_id":  map[string]any{"type": "string"},
					"bypass_private_lan": map[string]any{"type": "boolean"},
					"bypass_hosts":       map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					"proxy_for_lan_hub":  map[string]any{"type": "boolean"},
				}),
				Annotations: writeDAnnotations("Update Sync Proxy Settings", false),
			},
			handler: handleProxySettings,
		},
		{
			def: ToolDefinition{
				Name:        toolProxyTest,
				Description: "Probe outbound connectivity through a saved or ephemeral in-memory proxy profile without following HTTP redirects (SSRF-safe). Requires D-level permission and is denied for account-scoped tokens. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"profile_id":  map[string]any{"type": "string"},
					"type":        map[string]any{"type": "string", "enum": proxyTypes},
					"host":        map[string]any{"type": "string"},
					"port":        map[string]any{"type": "integer", "minimum": 0, "maximum": 65535},
					"username":    map[string]any{"type": "string"},
					"password":    map[string]any{"type": "string"},
					"target_url":  map[string]any{"type": "string"},
					"for_lan_hub": map[string]any{"type": "boolean"},
				}),
				Annotations: writeDAnnotations("Test Sync Proxy Connectivity", true),
			},
			handler: handleProxyTest,
		},
	}
}

// --- Planning Tasks projections & handlers ---

type mcpPlanningSubtask struct {
	SubtaskID string        `json:"subtask_id"`
	TaskID    string        `json:"task_id"`
	Title     UntrustedText `json:"title"`
	Done      bool          `json:"done"`
	Status    string        `json:"status"`
	SortOrder int           `json:"sort_order"`
	CreatedAt string        `json:"created_at"`
	UpdatedAt string        `json:"updated_at"`
}

type mcpPlanningTask struct {
	TaskID            string               `json:"task_id"`
	SubjectKind       string               `json:"subject_kind"`
	SubjectID         string               `json:"subject_id"`
	Title             UntrustedText        `json:"title"`
	Notes             UntrustedText        `json:"notes"`
	DueDate           *string              `json:"due_date"`
	Priority          string               `json:"priority"`
	Starred           bool                 `json:"starred"`
	Done              bool                 `json:"done"`
	CompletedAt       *string              `json:"completed_at"`
	TargetAmountMinor *int64               `json:"target_amount_minor"`
	Status            string               `json:"status"`
	SortOrder         int                  `json:"sort_order"`
	CreatedAt         string               `json:"created_at"`
	UpdatedAt         string               `json:"updated_at"`
	Subtasks          []mcpPlanningSubtask `json:"subtasks"`
}

func projectPlanningTask(t app.PlanningTask) mcpPlanningTask {
	subs := make([]mcpPlanningSubtask, 0, len(t.Subtasks))
	for _, s := range t.Subtasks {
		subs = append(subs, mcpPlanningSubtask{
			SubtaskID: s.SubtaskID,
			TaskID:    s.TaskID,
			Title:     markUntrusted("subtask_title", s.Title),
			Done:      s.Done,
			Status:    s.Status,
			SortOrder: s.SortOrder,
			CreatedAt: s.CreatedAt,
			UpdatedAt: s.UpdatedAt,
		})
	}
	return mcpPlanningTask{
		TaskID:            t.TaskID,
		SubjectKind:       t.SubjectKind,
		SubjectID:         t.SubjectID,
		Title:             markUntrusted("task_title", t.Title),
		Notes:             markUntrusted("task_notes", t.Notes),
		DueDate:           t.DueDate,
		Priority:          t.Priority,
		Starred:           t.Starred,
		Done:              t.Done,
		CompletedAt:       t.CompletedAt,
		TargetAmountMinor: t.TargetAmountMinor,
		Status:            t.Status,
		SortOrder:         t.SortOrder,
		CreatedAt:         t.CreatedAt,
		UpdatedAt:         t.UpdatedAt,
		Subtasks:          subs,
	}
}

type tasksListArgs struct {
	SubjectKind string `json:"subject_kind,omitempty"`
	SubjectID   string `json:"subject_id,omitempty"`
	IncludeDone bool   `json:"include_done,omitempty"`
	Status      string `json:"status,omitempty"`
}

type tasksListData struct {
	Items []mcpPlanningTask `json:"items"`
	Total int               `json:"total"`
}

func handleTasksList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.list", "tasks-v1"
	now := s.now()
	var args tasksListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	status := strings.ToLower(strings.TrimSpace(args.Status))
	if status == "" {
		status = "active"
	}
	switch status {
	case "active", "archived", "all":
	default:
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("不支持的 status: %q", args.Status)))
	}
	items, err := s.app.ListTasks(ctx, app.ListPlanningTasksQuery{
		SubjectKind:     args.SubjectKind,
		SubjectID:       args.SubjectID,
		IncludeArchived: status != "active",
	})
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	out := make([]mcpPlanningTask, 0, len(items))
	refs := make([]string, 0, len(items))
	for _, it := range items {
		if status == "active" && it.Status != "active" {
			continue
		}
		if status == "archived" && it.Status != "archived" {
			continue
		}
		if !args.IncludeDone && it.Done {
			continue
		}
		out = append(out, projectPlanningTask(it))
		refs = append(refs, it.TaskID)
	}
	state := model.StateComplete
	if len(out) == 0 {
		state = model.StateEmpty
	}
	data := tasksListData{Items: out, Total: len(out)}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, state, scope, formula, model.EmptyCoverage(), &data, refs, nil), false)
}

type tasksCreateArgs struct {
	SubjectKind       string  `json:"subject_kind,omitempty"`
	SubjectID         string  `json:"subject_id,omitempty"`
	Title             string  `json:"title"`
	Notes             string  `json:"notes,omitempty"`
	DueDate           *string `json:"due_date,omitempty"`
	Priority          string  `json:"priority,omitempty"`
	Starred           bool    `json:"starred,omitempty"`
	TargetAmountMinor *int64  `json:"target_amount_minor,omitempty"`
}

func handleTasksCreate(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.create", "tasks-v1"
	now := s.now()
	if err := validateStrictInt64Keys(rawArgs, "target_amount_minor"); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	var args tasksCreateArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	kind := strings.TrimSpace(args.SubjectKind)
	if kind == "" {
		kind = "standalone"
	}
	created, err := s.app.CreateTask(ctx, app.PlanningTaskCreateRequest{
		SubjectKind:       kind,
		SubjectID:         args.SubjectID,
		Title:             args.Title,
		Notes:             args.Notes,
		DueDate:           args.DueDate,
		Priority:          args.Priority,
		Starred:           args.Starred,
		TargetAmountMinor: args.TargetAmountMinor,
	})
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := projectPlanningTask(created)
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{created.TaskID}, nil), false)
}

type tasksUpdateArgs struct {
	TaskID            string  `json:"task_id"`
	Title             *string `json:"title,omitempty"`
	Notes             *string `json:"notes,omitempty"`
	DueDate           *string `json:"due_date,omitempty"`
	ClearDueDate      bool    `json:"clear_due_date,omitempty"`
	Priority          *string `json:"priority,omitempty"`
	Starred           *bool   `json:"starred,omitempty"`
	Done              *bool   `json:"done,omitempty"`
	TargetAmountMinor *int64  `json:"target_amount_minor,omitempty"`
	ClearTarget       bool    `json:"clear_target,omitempty"`
	SubjectKind       *string `json:"subject_kind,omitempty"`
	SubjectID         *string `json:"subject_id,omitempty"`
}

func handleTasksUpdate(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.update", "tasks-v1"
	now := s.now()
	if err := validateStrictInt64Keys(rawArgs, "target_amount_minor"); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	var args tasksUpdateArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	if args.ClearDueDate && args.DueDate != nil {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "due_date 与 clear_due_date 不能同时使用"))
	}
	if args.ClearTarget && args.TargetAmountMinor != nil {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "target_amount_minor 与 clear_target 不能同时使用"))
	}
	updated, err := s.app.UpdateTask(ctx, args.TaskID, app.PlanningTaskUpdateRequest{
		SubjectKind:       args.SubjectKind,
		SubjectID:         args.SubjectID,
		Title:             args.Title,
		Notes:             args.Notes,
		DueDate:           args.DueDate,
		ClearDueDate:      args.ClearDueDate,
		Priority:          args.Priority,
		Starred:           args.Starred,
		Done:              args.Done,
		TargetAmountMinor: args.TargetAmountMinor,
		ClearTarget:       args.ClearTarget,
	})
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := projectPlanningTask(updated)
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{updated.TaskID}, nil), false)
}

type tasksRelinkArgs struct {
	TaskID      string `json:"task_id"`
	SubjectKind string `json:"subject_kind"`
	SubjectID   string `json:"subject_id,omitempty"`
}

func handleTasksRelink(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.relink", "tasks-v1"
	now := s.now()
	var args tasksRelinkArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	kind := strings.ToLower(strings.TrimSpace(args.SubjectKind))
	if kind == "" {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "subject_kind 必填"))
	}
	sid := strings.TrimSpace(args.SubjectID)
	if kind == "standalone" {
		sid = ""
	} else if sid == "" {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "非 standalone 任务的 subject_id 必填"))
	}
	updated, err := s.app.UpdateTask(ctx, args.TaskID, app.PlanningTaskUpdateRequest{
		SubjectKind: &kind,
		SubjectID:   &sid,
	})
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := projectPlanningTask(updated)
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{updated.TaskID}, nil), false)
}

type tasksArchiveArgs struct {
	TaskID string `json:"task_id"`
}

func handleTasksArchive(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.archive", "tasks-v1"
	now := s.now()
	var args tasksArchiveArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	if err := s.app.ArchiveTask(ctx, args.TaskID); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	task, err := s.app.GetTask(ctx, args.TaskID, true)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := projectPlanningTask(task)
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{task.TaskID}, nil), false)
}

type tasksClearCompletedArgs struct {
	SubjectKind string `json:"subject_kind,omitempty"`
	SubjectID   string `json:"subject_id,omitempty"`
}

func handleTasksClearCompleted(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.clear_completed", "tasks-v1"
	now := s.now()
	var args tasksClearCompletedArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	count, err := s.app.ClearCompletedTasks(ctx, args.SubjectKind, args.SubjectID)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := map[string]any{"archived_count": count}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, nil, nil), false)
}

type tasksSubtaskAddArgs struct {
	TaskID string `json:"task_id"`
	Title  string `json:"title"`
}

func handleTasksSubtaskAdd(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.subtask_add", "tasks-v1"
	now := s.now()
	var args tasksSubtaskAddArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	sub, err := s.app.AddSubtask(ctx, args.TaskID, app.PlanningSubtaskCreateRequest{Title: args.Title})
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	task, err := s.app.GetTask(ctx, args.TaskID, false)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := projectPlanningTask(task)
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{task.TaskID, sub.SubtaskID}, nil), false)
}

type tasksSubtaskRefArgs struct {
	TaskID    string `json:"task_id"`
	SubtaskID string `json:"subtask_id"`
}

func handleTasksSubtaskToggle(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.subtask_toggle", "tasks-v1"
	now := s.now()
	var args tasksSubtaskRefArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	sub, err := s.app.ToggleSubtask(ctx, args.TaskID, args.SubtaskID)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	task, err := s.app.GetTask(ctx, args.TaskID, false)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := projectPlanningTask(task)
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{task.TaskID, sub.SubtaskID}, nil), false)
}

func handleTasksSubtaskArchive(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "tasks.subtask_archive", "tasks-v1"
	now := s.now()
	var args tasksSubtaskRefArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	if err := s.app.ArchiveSubtask(ctx, args.TaskID, args.SubtaskID); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	task, err := s.app.GetTask(ctx, args.TaskID, false)
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	data := projectPlanningTask(task)
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{task.TaskID, args.SubtaskID}, nil), false)
}

// --- Native Proxy projections & handlers ---

type mcpProxyProfileView struct {
	ID          string             `json:"id"`
	Name        UntrustedText      `json:"name"`
	Type        netproxy.ProxyType `json:"type"`
	Host        UntrustedText      `json:"host"`
	Port        int                `json:"port"`
	Username    UntrustedText      `json:"username"`
	HasPassword bool               `json:"has_password"`
	CreatedAt   string             `json:"created_at"`
	UpdatedAt   string             `json:"updated_at"`
}

type mcpProxyConfigView struct {
	Enabled          bool                  `json:"enabled"`
	ActiveProfileID  string                `json:"active_profile_id"`
	BypassPrivateLAN bool                  `json:"bypass_private_lan"`
	BypassHosts      []UntrustedText       `json:"bypass_hosts"`
	ProxyForLANHub   bool                  `json:"proxy_for_lan_hub"`
	Profiles         []mcpProxyProfileView `json:"profiles"`
	UpdatedAt        string                `json:"updated_at"`
}

func projectProxyConfigView(v netproxy.ProxyConfigView) mcpProxyConfigView {
	bypass := make([]UntrustedText, 0, len(v.BypassHosts))
	for _, h := range v.BypassHosts {
		bypass = append(bypass, markUntrusted("bypass_hosts", h))
	}
	profiles := make([]mcpProxyProfileView, 0, len(v.Profiles))
	for _, p := range v.Profiles {
		profiles = append(profiles, mcpProxyProfileView{
			ID:          p.ID,
			Name:        markUntrusted("proxy_name", p.Name),
			Type:        p.Type,
			Host:        markUntrusted("proxy_host", p.Host),
			Port:        p.Port,
			Username:    markUntrusted("proxy_username", p.Username),
			HasPassword: p.HasPassword,
			CreatedAt:   p.CreatedAt,
			UpdatedAt:   p.UpdatedAt,
		})
	}
	return mcpProxyConfigView{
		Enabled:          v.Enabled,
		ActiveProfileID:  v.ActiveProfileID,
		BypassPrivateLAN: v.BypassPrivateLAN,
		BypassHosts:      bypass,
		ProxyForLANHub:   v.ProxyForLANHub,
		Profiles:         profiles,
		UpdatedAt:        v.UpdatedAt,
	}
}

func (s *Server) openProxyStoreMCP() (*netproxy.Store, error) {
	if len(s.policy.ResourceScope.AccountIDs) > 0 {
		return nil, app.NewError(app.CodePermissionDenied, false, "此工具需要完整账本的访问权限")
	}
	dir, err := s.resolveProxyDir()
	if err != nil {
		return nil, err
	}
	return netproxy.NewStore(dir, s.clock), nil
}

func handleProxyStatus(_ context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "proxy.status", "proxy-v1"
	now := s.now()
	if err := decodeStrictArgs(rawArgs, &struct{}{}); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	st, err := s.openProxyStoreMCP()
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	cfg, err := st.Load()
	if err != nil {
		return s.errorToolResult(now, scope, formula, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	data := projectProxyConfigView(cfg.View())
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, nil, nil), false)
}

type proxySaveArgs struct {
	ID            string `json:"id,omitempty"`
	Name          string `json:"name"`
	Type          string `json:"type"`
	Host          string `json:"host,omitempty"`
	Port          int    `json:"port,omitempty"`
	Username      string `json:"username,omitempty"`
	Password      string `json:"password,omitempty"`
	ClearPassword bool   `json:"clear_password,omitempty"`
	Activate      bool   `json:"activate,omitempty"`
}

func handleProxySave(_ context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "proxy.save", "proxy-v1"
	now := s.now()
	if err := validateStrictInt64Keys(rawArgs, "port"); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	var args proxySaveArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	if args.Password != "" && args.ClearPassword {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "password 与 clear_password 不能同时使用"))
	}
	st, err := s.openProxyStoreMCP()
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	cfg, saved, err := st.SaveProfile(netproxy.SaveProxyProfileRequest{
		ID:            args.ID,
		Name:          args.Name,
		Type:          netproxy.ProxyType(args.Type),
		Host:          args.Host,
		Port:          args.Port,
		Username:      args.Username,
		Password:      args.Password,
		ClearPassword: args.ClearPassword,
		SetActive:     args.Activate,
	})
	if err != nil {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err)))
	}
	data := projectProxyConfigView(cfg.View())
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{saved.ID}, nil), false)
}

type proxyDeleteArgs struct {
	ProfileID string `json:"profile_id"`
}

func handleProxyDelete(_ context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "proxy.delete", "proxy-v1"
	now := s.now()
	var args proxyDeleteArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	if strings.TrimSpace(args.ProfileID) == "" {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "profile_id 必填"))
	}
	st, err := s.openProxyStoreMCP()
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	cfg, err := st.DeleteProfile(args.ProfileID)
	if err != nil {
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			return s.errorToolResult(now, scope, formula, app.NewError(app.CodeNotFound, false, err.Error()))
		}
		return s.errorToolResult(now, scope, formula, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	data := projectProxyConfigView(cfg.View())
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, []string{strings.TrimSpace(args.ProfileID)}, nil), false)
}

type proxySettingsArgs struct {
	Enabled          *bool     `json:"enabled,omitempty"`
	ActiveProfileID  *string   `json:"active_profile_id,omitempty"`
	BypassPrivateLAN *bool     `json:"bypass_private_lan,omitempty"`
	BypassHosts      *[]string `json:"bypass_hosts,omitempty"`
	ProxyForLANHub   *bool     `json:"proxy_for_lan_hub,omitempty"`
}

func handleProxySettings(_ context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "proxy.settings", "proxy-v1"
	now := s.now()
	var args proxySettingsArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	st, err := s.openProxyStoreMCP()
	if err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	cfg, err := st.Load()
	if err != nil {
		return s.errorToolResult(now, scope, formula, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
	}
	req := netproxy.UpdateProxySettingsRequest{
		Enabled:          cfg.Enabled,
		ActiveProfileID:  cfg.ActiveProfileID,
		BypassPrivateLAN: cfg.BypassPrivateLAN,
		BypassHosts:      cfg.BypassHosts,
		ProxyForLANHub:   cfg.ProxyForLANHub,
	}
	if args.Enabled != nil {
		req.Enabled = *args.Enabled
	}
	if args.ActiveProfileID != nil {
		req.ActiveProfileID = *args.ActiveProfileID
	}
	if args.BypassPrivateLAN != nil {
		req.BypassPrivateLAN = *args.BypassPrivateLAN
	}
	if args.BypassHosts != nil {
		req.BypassHosts = *args.BypassHosts
	}
	if args.ProxyForLANHub != nil {
		req.ProxyForLANHub = *args.ProxyForLANHub
	}
	updated, err := st.UpdateSettings(req)
	if err != nil {
		code := app.CodeInvalidArgument
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			code = app.CodeNotFound
		}
		return s.errorToolResult(now, scope, formula, app.NewError(code, false, netproxy.SanitizeError(err, cfg.Profiles...)))
	}
	data := projectProxyConfigView(updated.View())
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &data, nil, nil), false)
}

type proxyTestArgs struct {
	ProfileID string `json:"profile_id,omitempty"`
	Type      string `json:"type,omitempty"`
	Host      string `json:"host,omitempty"`
	Port      int    `json:"port,omitempty"`
	Username  string `json:"username,omitempty"`
	Password  string `json:"password,omitempty"`
	TargetURL string `json:"target_url,omitempty"`
	ForLANHub bool   `json:"for_lan_hub,omitempty"`
}

func handleProxyTest(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	const scope, formula = "proxy.test", "proxy-v1"
	now := s.now()
	if err := validateStrictInt64Keys(rawArgs, "port"); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	var args proxyTestArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(now, scope, formula, err)
	}
	if len(s.policy.ResourceScope.AccountIDs) > 0 {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodePermissionDenied, false, "此工具需要完整账本的访问权限"))
	}

	isAdhoc := args.Type != "" || args.Host != "" || args.Port != 0 || args.Username != "" || args.Password != ""
	if isAdhoc && strings.TrimSpace(args.ProfileID) != "" {
		return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, "profile_id 不能与临时代理参数同时使用"))
	}

	var cfg netproxy.ProxyConfig
	if isAdhoc {
		prof := netproxy.ProxyProfile{
			ID:       "__adhoc__",
			Name:     "adhoc",
			Type:     netproxy.ProxyType(args.Type),
			Host:     args.Host,
			Port:     args.Port,
			Username: args.Username,
			Password: args.Password,
		}
		validated, err := netproxy.NormalizeAndValidateProfile(prof)
		if err != nil {
			return s.errorToolResult(now, scope, formula, app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err, prof)))
		}
		cfg = netproxy.DefaultConfig()
		cfg.Enabled = true
		cfg.ActiveProfileID = "__adhoc__"
		cfg.Profiles = []netproxy.ProxyProfile{validated}
	} else {
		st, err := s.openProxyStoreMCP()
		if err != nil {
			return s.errorToolResult(now, scope, formula, err)
		}
		cfg, err = st.Load()
		if err != nil {
			return s.errorToolResult(now, scope, formula, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err), err))
		}
	}

	res, err := netproxy.ProbeProxy(ctx, cfg, netproxy.TestProxyRequest{
		ProfileID: strings.TrimSpace(args.ProfileID),
		TargetURL: args.TargetURL,
		ForLANHub: args.ForLANHub,
	}, s.clock)
	if err != nil {
		code := app.CodeInvalidArgument
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			code = app.CodeNotFound
		}
		return s.errorToolResult(now, scope, formula, app.NewError(code, false, netproxy.SanitizeError(err, cfg.Profiles...)))
	}
	return s.packEnvelopeResult(makeSuccessEnvelope(now, model.StateComplete, scope, formula, model.EmptyCoverage(), &res, nil, nil), false)
}
