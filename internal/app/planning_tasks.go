package app

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

// PlanningSubtask represents a checklist item under a PlanningTask.
type PlanningSubtask struct {
	SubtaskID string `json:"subtask_id"`
	TaskID    string `json:"task_id"`
	Title     string `json:"title"`
	Done      bool   `json:"done"`
	Status    string `json:"status"`
	SortOrder int    `json:"sort_order"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

// PlanningTask represents a cross-module planning task or standalone milestone.
type PlanningTask struct {
	TaskID            string            `json:"task_id"`
	SubjectKind       string            `json:"subject_kind"`
	SubjectID         string            `json:"subject_id"`
	Title             string            `json:"title"`
	Notes             string            `json:"notes"`
	DueDate           *string           `json:"due_date"`
	Priority          string            `json:"priority"`
	Starred           bool              `json:"starred"`
	Done              bool              `json:"done"`
	CompletedAt       *string           `json:"completed_at"`
	TargetAmountMinor *int64            `json:"target_amount_minor"`
	Status            string            `json:"status"`
	SortOrder         int               `json:"sort_order"`
	CreatedAt         string            `json:"created_at"`
	UpdatedAt         string            `json:"updated_at"`
	Subtasks          []PlanningSubtask `json:"subtasks"`
}

// ListPlanningTasksQuery filters planning tasks by subject and archive visibility.
type ListPlanningTasksQuery struct {
	SubjectKind     string `json:"subject_kind,omitempty"`
	SubjectID       string `json:"subject_id,omitempty"`
	IncludeArchived bool   `json:"include_archived,omitempty"`
}

// PlanningTaskCreateRequest creates a new planning task.
type PlanningTaskCreateRequest struct {
	SubjectKind       string  `json:"subject_kind"`
	SubjectID         string  `json:"subject_id,omitempty"`
	Title             string  `json:"title"`
	Notes             string  `json:"notes,omitempty"`
	DueDate           *string `json:"due_date,omitempty"`
	Priority          string  `json:"priority,omitempty"`
	Starred           bool    `json:"starred,omitempty"`
	TargetAmountMinor *int64  `json:"target_amount_minor,omitempty"`
}

// PlanningTaskUpdateRequest patches mutable fields of an active planning task.
type PlanningTaskUpdateRequest struct {
	SubjectKind       *string `json:"subject_kind,omitempty"`
	SubjectID         *string `json:"subject_id,omitempty"`
	Title             *string `json:"title,omitempty"`
	Notes             *string `json:"notes,omitempty"`
	DueDate           *string `json:"due_date,omitempty"`
	ClearDueDate      bool    `json:"clear_due_date,omitempty"`
	Priority          *string `json:"priority,omitempty"`
	Starred           *bool   `json:"starred,omitempty"`
	Done              *bool   `json:"done,omitempty"`
	TargetAmountMinor *int64  `json:"target_amount_minor,omitempty"`
	ClearTarget       bool    `json:"clear_target,omitempty"`
}

// PlanningSubtaskCreateRequest creates a new subtask under an active planning task.
type PlanningSubtaskCreateRequest struct {
	Title string `json:"title"`
}

func toAppPlanningSubtask(s store.PlanningSubtask) PlanningSubtask {
	return PlanningSubtask{
		SubtaskID: s.SubtaskID,
		TaskID:    s.TaskID,
		Title:     s.Title,
		Done:      s.Done,
		Status:    s.Status,
		SortOrder: s.SortOrder,
		CreatedAt: s.CreatedAt,
		UpdatedAt: s.UpdatedAt,
	}
}

func toAppPlanningTask(t store.PlanningTask) PlanningTask {
	subs := make([]PlanningSubtask, len(t.Subtasks))
	for i, s := range t.Subtasks {
		subs[i] = toAppPlanningSubtask(s)
	}
	return PlanningTask{
		TaskID:            t.TaskID,
		SubjectKind:       t.SubjectKind,
		SubjectID:         t.SubjectID,
		Title:             t.Title,
		Notes:             t.Notes,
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

func validateTaskTitle(raw string) (string, error) {
	title := strings.TrimSpace(raw)
	if title == "" {
		return "", NewError(CodeInvalidArgument, false, "任务标题不能为空").WithDetail("field", "title")
	}
	if utf8.RuneCountInString(title) > store.MaxPlanningTaskTitleRunes {
		return "", NewError(CodeInvalidArgument, false, fmt.Sprintf("任务标题不能超过 %d 个字符", store.MaxPlanningTaskTitleRunes)).WithDetail("field", "title")
	}
	return title, nil
}

func validateTaskDueDate(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	s := strings.TrimSpace(*raw)
	if s == "" {
		return nil, nil
	}
	if len(s) != 10 {
		return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("due_date 日期格式无效（需 YYYY-MM-DD）: %q", *raw)).WithDetail("field", "due_date")
	}
	valid, err := validateDateOnly("due_date", s)
	if err != nil {
		return nil, err
	}
	return &valid, nil
}

// GetTask returns a single planning task and its subtasks.
func (a *App) GetTask(ctx context.Context, taskID string, includeArchived bool) (PlanningTask, error) {
	if err := a.requireStore(); err != nil {
		return PlanningTask{}, err
	}
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return PlanningTask{}, NewError(CodeInvalidArgument, false, "task_id 必填").WithDetail("field", "task_id")
	}
	var task store.PlanningTask
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		task, err = store.GetPlanningTaskTx(ctx, tx, taskID, includeArchived)
		if err != nil {
			return err
		}
		if !includeArchived && task.Status != "active" {
			return store.ErrPlanningTaskNotFound
		}
		return nil
	})
	if err != nil {
		return PlanningTask{}, MapError(err)
	}
	return toAppPlanningTask(task), nil
}

// ListTasks queries persisted planning tasks and their nested subtasks.
func (a *App) ListTasks(ctx context.Context, q ListPlanningTasksQuery) ([]PlanningTask, error) {
	if err := a.requireStore(); err != nil {
		return []PlanningTask{}, err
	}
	kind := strings.ToLower(strings.TrimSpace(q.SubjectKind))
	if kind != "" && !store.ValidPlanningSubjectKind(kind) {
		return []PlanningTask{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 subject_kind: %q", q.SubjectKind)).WithDetail("field", "subject_kind")
	}
	var items []store.PlanningTask
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		items, err = store.ListPlanningTasksTx(ctx, tx, store.ListPlanningTasksQuery{
			SubjectKind:     kind,
			SubjectID:       strings.TrimSpace(q.SubjectID),
			IncludeArchived: q.IncludeArchived,
		})
		return err
	})
	if err != nil {
		return []PlanningTask{}, MapError(err)
	}
	out := make([]PlanningTask, len(items))
	for i, item := range items {
		out[i] = toAppPlanningTask(item)
	}
	return out, nil
}

// CreateTask validates and persists a new planning task with audit and changelog.
func (a *App) CreateTask(ctx context.Context, req PlanningTaskCreateRequest) (PlanningTask, error) {
	if err := a.requireStore(); err != nil {
		return PlanningTask{}, err
	}
	kind := strings.ToLower(strings.TrimSpace(req.SubjectKind))
	if !store.ValidPlanningSubjectKind(kind) {
		return PlanningTask{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 subject_kind: %q", req.SubjectKind)).WithDetail("field", "subject_kind")
	}
	title, err := validateTaskTitle(req.Title)
	if err != nil {
		return PlanningTask{}, err
	}
	priority := strings.ToLower(strings.TrimSpace(req.Priority))
	if priority == "" {
		priority = "normal"
	}
	if !store.ValidPlanningPriority(priority) {
		return PlanningTask{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 priority: %q", req.Priority)).WithDetail("field", "priority")
	}
	dueDate, err := validateTaskDueDate(req.DueDate)
	if err != nil {
		return PlanningTask{}, err
	}
	if req.TargetAmountMinor != nil && *req.TargetAmountMinor < 0 {
		return PlanningTask{}, NewError(CodeInvalidArgument, false, "目标金额不能为负数").WithDetail("field", "target_amount_minor")
	}

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339)
	var saved PlanningTask
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		created, err := store.CreatePlanningTaskTx(ctx, tx, store.PlanningTaskCreateRequest{
			SubjectKind:       kind,
			SubjectID:         strings.TrimSpace(req.SubjectID),
			Title:             title,
			Notes:             strings.TrimSpace(req.Notes),
			DueDate:           dueDate,
			Priority:          priority,
			Starred:           req.Starred,
			TargetAmountMinor: req.TargetAmountMinor,
		}, nowStr)
		if err != nil {
			return err
		}
		saved = toAppPlanningTask(created)
		return a.recordPlanningChange(ctx, tx, "planning_task.create", "planning_task", saved.TaskID, "", saved, nowStr)
	})
	if err != nil {
		return PlanningTask{}, MapError(err)
	}
	return saved, nil
}

// UpdateTask updates mutable fields of an active planning task with audit and changelog.
func (a *App) UpdateTask(ctx context.Context, taskID string, req PlanningTaskUpdateRequest) (PlanningTask, error) {
	if err := a.requireStore(); err != nil {
		return PlanningTask{}, err
	}
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return PlanningTask{}, NewError(CodeInvalidArgument, false, "task_id 必填").WithDetail("field", "task_id")
	}
	var storeReq store.PlanningTaskUpdateRequest
	if req.SubjectKind != nil {
		kind := strings.ToLower(strings.TrimSpace(*req.SubjectKind))
		if !store.ValidPlanningSubjectKind(kind) {
			return PlanningTask{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 subject_kind: %q", *req.SubjectKind)).WithDetail("field", "subject_kind")
		}
		storeReq.SubjectKind = &kind
	}
	if req.SubjectID != nil {
		sid := strings.TrimSpace(*req.SubjectID)
		storeReq.SubjectID = &sid
	}
	if req.Title != nil {
		title, err := validateTaskTitle(*req.Title)
		if err != nil {
			return PlanningTask{}, err
		}
		storeReq.Title = &title
	}
	if req.Notes != nil {
		notes := strings.TrimSpace(*req.Notes)
		storeReq.Notes = &notes
	}
	storeReq.ClearDueDate = req.ClearDueDate
	if !req.ClearDueDate && req.DueDate != nil {
		dueDate, err := validateTaskDueDate(req.DueDate)
		if err != nil {
			return PlanningTask{}, err
		}
		if dueDate == nil {
			storeReq.ClearDueDate = true
		} else {
			storeReq.DueDate = dueDate
		}
	}
	if req.Priority != nil {
		p := strings.ToLower(strings.TrimSpace(*req.Priority))
		if !store.ValidPlanningPriority(p) {
			return PlanningTask{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 priority: %q", *req.Priority)).WithDetail("field", "priority")
		}
		storeReq.Priority = &p
	}
	storeReq.Starred = req.Starred
	storeReq.Done = req.Done
	storeReq.ClearTarget = req.ClearTarget
	if !req.ClearTarget && req.TargetAmountMinor != nil {
		if *req.TargetAmountMinor < 0 {
			return PlanningTask{}, NewError(CodeInvalidArgument, false, "目标金额不能为负数").WithDetail("field", "target_amount_minor")
		}
		v := *req.TargetAmountMinor
		storeReq.TargetAmountMinor = &v
	}

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339)
	var saved PlanningTask
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		beforeRaw, err := store.GetPlanningTaskTx(ctx, tx, taskID, false)
		if err != nil {
			return err
		}
		before := toAppPlanningTask(beforeRaw)
		afterRaw, err := store.UpdatePlanningTaskTx(ctx, tx, taskID, storeReq, nowStr)
		if err != nil {
			return err
		}
		saved = toAppPlanningTask(afterRaw)
		action := "planning_task.update"
		if saved.SubjectKind != before.SubjectKind || saved.SubjectID != before.SubjectID {
			action = "planning_task.relink"
		}
		return a.recordPlanningChange(ctx, tx, action, "planning_task", saved.TaskID, HashSnapshot(before), saved, nowStr)
	})
	if err != nil {
		return PlanningTask{}, MapError(err)
	}
	return saved, nil
}

// ArchiveTask soft-archives a planning task (never deletes).
func (a *App) ArchiveTask(ctx context.Context, taskID string) error {
	if err := a.requireStore(); err != nil {
		return err
	}
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return NewError(CodeInvalidArgument, false, "task_id 必填").WithDetail("field", "task_id")
	}
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339)
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		beforeRaw, err := store.GetPlanningTaskTx(ctx, tx, taskID, true)
		if err != nil {
			return err
		}
		if beforeRaw.Status == "archived" {
			return nil
		}
		before := toAppPlanningTask(beforeRaw)
		afterRaw, err := store.ArchivePlanningTaskTx(ctx, tx, taskID, nowStr)
		if err != nil {
			return err
		}
		after := toAppPlanningTask(afterRaw)
		return a.recordPlanningChange(ctx, tx, "planning_task.archive", "planning_task", after.TaskID, HashSnapshot(before), after, nowStr)
	})
	if err != nil {
		return MapError(err)
	}
	return nil
}

// ClearCompletedTasks soft-archives all done=true active tasks in the requested scope.
func (a *App) ClearCompletedTasks(ctx context.Context, subjectKind, subjectID string) (int, error) {
	if err := a.requireStore(); err != nil {
		return 0, err
	}
	kind := strings.ToLower(strings.TrimSpace(subjectKind))
	if kind != "" && !store.ValidPlanningSubjectKind(kind) {
		return 0, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 subject_kind: %q", subjectKind)).WithDetail("field", "subject_kind")
	}
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339)
	var count int
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		archived, err := store.ClearCompletedPlanningTasksTx(ctx, tx, kind, strings.TrimSpace(subjectID), nowStr)
		if err != nil {
			return err
		}
		for _, item := range archived {
			after := toAppPlanningTask(item)
			before := after
			before.Status = "active"
			if err := a.recordPlanningChange(ctx, tx, "planning_task.archive", "planning_task", after.TaskID, HashSnapshot(before), after, nowStr); err != nil {
				return err
			}
		}
		count = len(archived)
		return nil
	})
	if err != nil {
		return 0, MapError(err)
	}
	return count, nil
}

// AddSubtask creates an active subtask under taskID.
func (a *App) AddSubtask(ctx context.Context, taskID string, req PlanningSubtaskCreateRequest) (PlanningSubtask, error) {
	if err := a.requireStore(); err != nil {
		return PlanningSubtask{}, err
	}
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return PlanningSubtask{}, NewError(CodeInvalidArgument, false, "task_id 必填").WithDetail("field", "task_id")
	}
	title, err := validateTaskTitle(req.Title)
	if err != nil {
		return PlanningSubtask{}, err
	}
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339)
	var saved PlanningSubtask
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		created, err := store.AddPlanningSubtaskTx(ctx, tx, taskID, store.PlanningSubtaskCreateRequest{Title: title}, nowStr)
		if err != nil {
			return err
		}
		saved = toAppPlanningSubtask(created)
		return a.recordPlanningChange(ctx, tx, "planning_subtask.create", "planning_subtask", saved.SubtaskID, "", saved, nowStr)
	})
	if err != nil {
		return PlanningSubtask{}, MapError(err)
	}
	return saved, nil
}

// ToggleSubtask flips the done state of a subtask belonging to taskID.
func (a *App) ToggleSubtask(ctx context.Context, taskID, subtaskID string) (PlanningSubtask, error) {
	if err := a.requireStore(); err != nil {
		return PlanningSubtask{}, err
	}
	taskID = strings.TrimSpace(taskID)
	subtaskID = strings.TrimSpace(subtaskID)
	if taskID == "" || subtaskID == "" {
		return PlanningSubtask{}, NewError(CodeInvalidArgument, false, "task_id 和 subtask_id 必填").WithDetail("field", "subtask_id")
	}
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339)
	var saved PlanningSubtask
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		afterRaw, err := store.TogglePlanningSubtaskTx(ctx, tx, taskID, subtaskID, nowStr)
		if err != nil {
			return err
		}
		saved = toAppPlanningSubtask(afterRaw)
		before := saved
		before.Done = !saved.Done
		return a.recordPlanningChange(ctx, tx, "planning_subtask.toggle", "planning_subtask", saved.SubtaskID, HashSnapshot(before), saved, nowStr)
	})
	if err != nil {
		return PlanningSubtask{}, MapError(err)
	}
	return saved, nil
}

// ArchiveSubtask soft-archives a subtask belonging to taskID.
func (a *App) ArchiveSubtask(ctx context.Context, taskID, subtaskID string) error {
	if err := a.requireStore(); err != nil {
		return err
	}
	taskID = strings.TrimSpace(taskID)
	subtaskID = strings.TrimSpace(subtaskID)
	if taskID == "" || subtaskID == "" {
		return NewError(CodeInvalidArgument, false, "task_id 和 subtask_id 必填").WithDetail("field", "subtask_id")
	}
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339)
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		var curStatus string
		if err := tx.QueryRowContext(ctx, `SELECT status FROM planning_subtasks WHERE subtask_id = ? AND task_id = ?`, subtaskID, taskID).Scan(&curStatus); err == nil && curStatus == "archived" {
			return nil
		} else if err != nil && err != sql.ErrNoRows {
			return err
		}
		afterRaw, err := store.ArchivePlanningSubtaskTx(ctx, tx, taskID, subtaskID, nowStr)
		if err != nil {
			return err
		}
		after := toAppPlanningSubtask(afterRaw)
		before := after
		before.Status = "active"
		return a.recordPlanningChange(ctx, tx, "planning_subtask.archive", "planning_subtask", after.SubtaskID, HashSnapshot(before), after, nowStr)
	})
	if err != nil {
		return MapError(err)
	}
	return nil
}

func (a *App) recordPlanningChange(ctx context.Context, tx *sql.Tx, action, entityType, entityID, beforeHash string, after any, nowStr string) error {
	actor, err := a.resolveActor(WriteRequest{})
	if err != nil {
		return err
	}
	key := defaultIdempotencyKey(action, "")
	op, rev := "create", 1
	if beforeHash != "" {
		op = "update"
		if strings.HasSuffix(action, ".archive") {
			op = "status_change"
		}
		prevRev, _, err := entityRevisionAndUpdated(ctx, tx, entityType, entityID)
		if err != nil {
			return err
		}
		rev = prevRev + 1
	}
	audit, err := a.auditWriter.Append(ctx, tx, AuditRecord{
		Action:         action,
		ActorID:        actor.ID,
		ActorType:      actor.Type,
		Entrypoint:     actor.Entrypoint,
		ResourceRefs:   []string{entityType + ":" + entityID},
		PermissionUsed: "C",
		IdempotencyKey: key,
		BeforeHash:     beforeHash,
		AfterHash:      HashSnapshot(after),
		OccurredAt:     nowStr,
	})
	if err != nil {
		return err
	}
	_, _, err = appendChangelog(ctx, tx, entityType, entityID, op, rev, after, audit.AuditID, key, actor, nowStr)
	return err
}
