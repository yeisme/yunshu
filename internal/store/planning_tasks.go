package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
)

var (
	ErrPlanningTaskNotFound = fmt.Errorf("%w: planning task or subtask not found", sql.ErrNoRows)
	ErrPlanningTaskInvalid  = errors.New(model.CodeInvalidArgument)
)

const (
	MaxPlanningTaskTitleRunes = 160
	planningTaskColumns       = `task_id, subject_kind, subject_id, title, notes, due_date, priority, starred, done, completed_at, target_amount_minor, status, sort_order, created_at, updated_at`
	planningSubtaskColumns    = `subtask_id, task_id, title, done, status, sort_order, created_at, updated_at`
)

// PlanningSubtask represents a checklist item nested under a PlanningTask.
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

func ValidPlanningSubjectKind(kind string) bool {
	return slices.Contains([]string{"goal", "venture", "subscription", "budget", "standalone"}, kind)
}

func ValidPlanningPriority(priority string) bool {
	return slices.Contains([]string{"high", "normal", "low"}, priority)
}

func newPlanningID(prefix string) string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}

func validatePlanningTitle(raw string) (string, error) {
	title := strings.TrimSpace(raw)
	if title == "" {
		return "", fmt.Errorf("%w: 任务标题不能为空", ErrPlanningTaskInvalid)
	}
	if utf8.RuneCountInString(title) > MaxPlanningTaskTitleRunes {
		return "", fmt.Errorf("%w: 任务标题不能超过 %d 个字符", ErrPlanningTaskInvalid, MaxPlanningTaskTitleRunes)
	}
	return title, nil
}

func normalizePlanningDueDate(raw *string) (*string, error) {
	if raw == nil {
		return nil, nil
	}
	s := strings.TrimSpace(*raw)
	if s == "" {
		return nil, nil
	}
	if len(s) != 10 {
		return nil, fmt.Errorf("%w: due_date 日期格式无效（需 YYYY-MM-DD）: %q", ErrPlanningTaskInvalid, *raw)
	}
	if _, err := time.ParseInLocation(time.DateOnly, s, model.Shanghai); err != nil {
		return nil, fmt.Errorf("%w: due_date 日期格式无效（需 YYYY-MM-DD）: %q", ErrPlanningTaskInvalid, *raw)
	}
	return &s, nil
}

func scanPlanningTask(row interface{ Scan(...any) error }) (PlanningTask, error) {
	var t PlanningTask
	var starredInt, doneInt int
	if err := row.Scan(
		&t.TaskID, &t.SubjectKind, &t.SubjectID, &t.Title, &t.Notes,
		&t.DueDate, &t.Priority, &starredInt, &doneInt, &t.CompletedAt,
		&t.TargetAmountMinor, &t.Status, &t.SortOrder, &t.CreatedAt, &t.UpdatedAt,
	); err != nil {
		return PlanningTask{}, err
	}
	t.Starred, t.Done, t.Subtasks = starredInt != 0, doneInt != 0, []PlanningSubtask{}
	return t, nil
}

func scanPlanningSubtask(row interface{ Scan(...any) error }) (PlanningSubtask, error) {
	var s PlanningSubtask
	var doneInt int
	if err := row.Scan(&s.SubtaskID, &s.TaskID, &s.Title, &doneInt, &s.Status, &s.SortOrder, &s.CreatedAt, &s.UpdatedAt); err != nil {
		return PlanningSubtask{}, err
	}
	s.Done = doneInt != 0
	return s, nil
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func loadPlanningSubtaskTx(ctx context.Context, tx *sql.Tx, taskID, subtaskID string) (PlanningSubtask, error) {
	sub, err := scanPlanningSubtask(tx.QueryRowContext(ctx, `SELECT `+planningSubtaskColumns+` FROM planning_subtasks WHERE subtask_id = ? AND task_id = ?`, subtaskID, taskID))
	if errors.Is(err, sql.ErrNoRows) {
		return PlanningSubtask{}, ErrPlanningTaskNotFound
	}
	return sub, err
}

// GetPlanningTaskTx loads one planning task and its subtasks (active only unless includeArchivedSubtasks).
func GetPlanningTaskTx(ctx context.Context, tx *sql.Tx, taskID string, includeArchivedSubtasks bool) (PlanningTask, error) {
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return PlanningTask{}, fmt.Errorf("%w: task_id 必填", ErrPlanningTaskInvalid)
	}
	t, err := scanPlanningTask(tx.QueryRowContext(ctx, `SELECT `+planningTaskColumns+` FROM planning_tasks WHERE task_id = ?`, taskID))
	if errors.Is(err, sql.ErrNoRows) {
		return PlanningTask{}, ErrPlanningTaskNotFound
	}
	if err != nil {
		return PlanningTask{}, err
	}
	subQuery := `SELECT ` + planningSubtaskColumns + ` FROM planning_subtasks WHERE task_id = ?`
	if !includeArchivedSubtasks {
		subQuery += ` AND status = 'active'`
	}
	rows, err := tx.QueryContext(ctx, subQuery+` ORDER BY sort_order ASC, created_at ASC, subtask_id ASC`, taskID)
	if err != nil {
		return PlanningTask{}, err
	}
	defer rows.Close()
	for rows.Next() {
		sub, err := scanPlanningSubtask(rows)
		if err != nil {
			return PlanningTask{}, err
		}
		t.Subtasks = append(t.Subtasks, sub)
	}
	return t, rows.Err()
}

// ListPlanningTasksTx returns planning tasks matching q with nested subtasks inside tx.
func ListPlanningTasksTx(ctx context.Context, tx *sql.Tx, q ListPlanningTasksQuery) ([]PlanningTask, error) {
	kind := strings.ToLower(strings.TrimSpace(q.SubjectKind))
	if kind != "" && !ValidPlanningSubjectKind(kind) {
		return nil, fmt.Errorf("%w: 无效的 subject_kind %q", ErrPlanningTaskInvalid, q.SubjectKind)
	}
	var conds []string
	var args []any
	if !q.IncludeArchived {
		conds = append(conds, `status = 'active'`)
	}
	if kind != "" {
		conds = append(conds, `subject_kind = ?`)
		args = append(args, kind)
	}
	if subjectID := strings.TrimSpace(q.SubjectID); subjectID != "" {
		conds = append(conds, `subject_id = ?`)
		args = append(args, subjectID)
	}
	where := ""
	if len(conds) > 0 {
		where = " WHERE " + strings.Join(conds, " AND ")
	}
	rows, err := tx.QueryContext(ctx, `SELECT `+planningTaskColumns+` FROM planning_tasks`+where+` ORDER BY sort_order ASC, created_at ASC, task_id ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	tasks := []PlanningTask{}
	indexByID := make(map[string]int)
	for rows.Next() {
		t, err := scanPlanningTask(rows)
		if err != nil {
			return nil, err
		}
		indexByID[t.TaskID] = len(tasks)
		tasks = append(tasks, t)
	}
	if err := rows.Err(); err != nil || len(tasks) == 0 {
		return tasks, err
	}

	subQuery := `SELECT ` + planningSubtaskColumns + ` FROM planning_subtasks`
	if where != "" {
		subQuery += ` WHERE task_id IN (SELECT task_id FROM planning_tasks` + where + `)`
		if !q.IncludeArchived {
			subQuery += ` AND status = 'active'`
		}
	}
	subRows, err := tx.QueryContext(ctx, subQuery+` ORDER BY task_id, sort_order, created_at, subtask_id`, args...)
	if err != nil {
		return nil, err
	}
	defer subRows.Close()
	for subRows.Next() {
		sub, err := scanPlanningSubtask(subRows)
		if err != nil {
			return nil, err
		}
		if idx, ok := indexByID[sub.TaskID]; ok {
			tasks[idx].Subtasks = append(tasks[idx].Subtasks, sub)
		}
	}
	return tasks, subRows.Err()
}

// CreatePlanningTaskTx validates and inserts a new planning task inside tx.
func CreatePlanningTaskTx(ctx context.Context, tx *sql.Tx, req PlanningTaskCreateRequest, nowStr string) (PlanningTask, error) {
	kind := strings.ToLower(strings.TrimSpace(req.SubjectKind))
	if !ValidPlanningSubjectKind(kind) {
		return PlanningTask{}, fmt.Errorf("%w: 无效的 subject_kind %q", ErrPlanningTaskInvalid, req.SubjectKind)
	}
	title, err := validatePlanningTitle(req.Title)
	if err != nil {
		return PlanningTask{}, err
	}
	priority := strings.ToLower(strings.TrimSpace(req.Priority))
	if priority == "" {
		priority = "normal"
	}
	if !ValidPlanningPriority(priority) {
		return PlanningTask{}, fmt.Errorf("%w: 无效的 priority %q", ErrPlanningTaskInvalid, req.Priority)
	}
	dueDate, err := normalizePlanningDueDate(req.DueDate)
	if err != nil {
		return PlanningTask{}, err
	}
	var targetCopy *int64
	if req.TargetAmountMinor != nil {
		if *req.TargetAmountMinor < 0 {
			return PlanningTask{}, fmt.Errorf("%w: 目标金额不能为负数", ErrPlanningTaskInvalid)
		}
		v := *req.TargetAmountMinor
		targetCopy = &v
	}

	subjectID := strings.TrimSpace(req.SubjectID)
	var maxOrder int
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(sort_order), -1) FROM planning_tasks WHERE status = 'active' AND subject_kind = ? AND subject_id = ?`, kind, subjectID).Scan(&maxOrder); err != nil {
		return PlanningTask{}, err
	}
	task := PlanningTask{
		TaskID: newPlanningID("tsk_"), SubjectKind: kind, SubjectID: subjectID,
		Title: title, Notes: strings.TrimSpace(req.Notes), DueDate: dueDate, Priority: priority,
		Starred: req.Starred, TargetAmountMinor: targetCopy, Status: "active",
		SortOrder: maxOrder + 1, CreatedAt: nowStr, UpdatedAt: nowStr, Subtasks: []PlanningSubtask{},
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO planning_tasks (`+planningTaskColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		task.TaskID, task.SubjectKind, task.SubjectID, task.Title, task.Notes,
		nullable(task.DueDate), task.Priority, boolToInt(task.Starred), boolToInt(task.Done),
		nullable(task.CompletedAt), nullablePtr(task.TargetAmountMinor), task.Status,
		task.SortOrder, task.CreatedAt, task.UpdatedAt,
	); err != nil {
		return PlanningTask{}, err
	}
	return task, nil
}

// UpdatePlanningTaskTx patches an active planning task inside tx and returns the updated record.
func UpdatePlanningTaskTx(ctx context.Context, tx *sql.Tx, taskID string, req PlanningTaskUpdateRequest, nowStr string) (PlanningTask, error) {
	before, err := GetPlanningTaskTx(ctx, tx, taskID, false)
	if err != nil {
		return PlanningTask{}, err
	}
	if before.Status == "archived" {
		return PlanningTask{}, fmt.Errorf("%w: 已归档的任务不可编辑", ErrPlanningTaskInvalid)
	}
	after := before
	if req.SubjectKind != nil || req.SubjectID != nil {
		nextKind := before.SubjectKind
		if req.SubjectKind != nil {
			nextKind = strings.ToLower(strings.TrimSpace(*req.SubjectKind))
		}
		if !ValidPlanningSubjectKind(nextKind) {
			return PlanningTask{}, fmt.Errorf("%w: 无效的 subject_kind %q", ErrPlanningTaskInvalid, nextKind)
		}
		nextID := before.SubjectID
		if nextKind == "standalone" {
			nextID = ""
		} else {
			if req.SubjectID != nil {
				nextID = strings.TrimSpace(*req.SubjectID)
			}
			if nextID == "" {
				return PlanningTask{}, fmt.Errorf("%w: 非 standalone 任务的 subject_id 不能为空", ErrPlanningTaskInvalid)
			}
		}
		after.SubjectKind, after.SubjectID = nextKind, nextID
	}
	if req.Title != nil {
		if after.Title, err = validatePlanningTitle(*req.Title); err != nil {
			return PlanningTask{}, err
		}
	}
	if req.Notes != nil {
		after.Notes = strings.TrimSpace(*req.Notes)
	}
	if req.ClearDueDate {
		after.DueDate = nil
	} else if req.DueDate != nil {
		if after.DueDate, err = normalizePlanningDueDate(req.DueDate); err != nil {
			return PlanningTask{}, err
		}
	}
	if req.Priority != nil {
		priority := strings.ToLower(strings.TrimSpace(*req.Priority))
		if !ValidPlanningPriority(priority) {
			return PlanningTask{}, fmt.Errorf("%w: 无效的 priority %q", ErrPlanningTaskInvalid, *req.Priority)
		}
		after.Priority = priority
	}
	if req.Starred != nil {
		after.Starred = *req.Starred
	}
	if req.Done != nil {
		if *req.Done {
			if !after.Done || after.CompletedAt == nil {
				ts := nowStr
				after.CompletedAt = &ts
			}
			after.Done = true
		} else {
			after.Done, after.CompletedAt = false, nil
		}
	}
	if req.ClearTarget {
		after.TargetAmountMinor = nil
	} else if req.TargetAmountMinor != nil {
		if *req.TargetAmountMinor < 0 {
			return PlanningTask{}, fmt.Errorf("%w: 目标金额不能为负数", ErrPlanningTaskInvalid)
		}
		v := *req.TargetAmountMinor
		after.TargetAmountMinor = &v
	}
	after.UpdatedAt = nowStr

	if _, err := tx.ExecContext(ctx, `
		UPDATE planning_tasks
		SET subject_kind = ?, subject_id = ?, title = ?, notes = ?, due_date = ?, priority = ?, starred = ?, done = ?, completed_at = ?, target_amount_minor = ?, updated_at = ?
		WHERE task_id = ?`,
		after.SubjectKind, after.SubjectID, after.Title, after.Notes, nullable(after.DueDate), after.Priority,
		boolToInt(after.Starred), boolToInt(after.Done), nullable(after.CompletedAt),
		nullablePtr(after.TargetAmountMinor), after.UpdatedAt, after.TaskID,
	); err != nil {
		return PlanningTask{}, err
	}
	return after, nil
}

// ArchivePlanningTaskTx soft-archives a task (never physically deletes) inside tx.
func ArchivePlanningTaskTx(ctx context.Context, tx *sql.Tx, taskID, nowStr string) (PlanningTask, error) {
	before, err := GetPlanningTaskTx(ctx, tx, taskID, true)
	if err != nil || before.Status == "archived" {
		return before, err
	}
	after := before
	after.Status, after.UpdatedAt = "archived", nowStr
	_, err = tx.ExecContext(ctx, `UPDATE planning_tasks SET status = 'archived', updated_at = ? WHERE task_id = ?`, after.UpdatedAt, after.TaskID)
	return after, err
}

// ClearCompletedPlanningTasksTx soft-archives all done=1 active tasks in the requested scope inside tx.
func ClearCompletedPlanningTasksTx(ctx context.Context, tx *sql.Tx, subjectKind, subjectID, nowStr string) ([]PlanningTask, error) {
	kind := strings.ToLower(strings.TrimSpace(subjectKind))
	if kind != "" && !ValidPlanningSubjectKind(kind) {
		return nil, fmt.Errorf("%w: 无效的 subject_kind %q", ErrPlanningTaskInvalid, subjectKind)
	}
	conds := []string{`status = 'active'`, `done = 1`}
	var args []any
	if kind != "" {
		conds = append(conds, `subject_kind = ?`)
		args = append(args, kind)
	}
	if sid := strings.TrimSpace(subjectID); sid != "" {
		conds = append(conds, `subject_id = ?`)
		args = append(args, sid)
	}
	where := strings.Join(conds, " AND ")
	rows, err := tx.QueryContext(ctx, `SELECT `+planningTaskColumns+` FROM planning_tasks WHERE `+where+` ORDER BY sort_order ASC, created_at ASC, task_id ASC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	archived := []PlanningTask{}
	for rows.Next() {
		t, err := scanPlanningTask(rows)
		if err != nil {
			return nil, err
		}
		t.Status, t.UpdatedAt = "archived", nowStr
		archived = append(archived, t)
	}
	if err := rows.Err(); err != nil || len(archived) == 0 {
		return archived, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE planning_tasks SET status = 'archived', updated_at = ? WHERE `+where, append([]any{nowStr}, args...)...)
	return archived, err
}

// AddPlanningSubtaskTx creates a new active subtask under taskID inside tx.
func AddPlanningSubtaskTx(ctx context.Context, tx *sql.Tx, taskID string, req PlanningSubtaskCreateRequest, nowStr string) (PlanningSubtask, error) {
	task, err := GetPlanningTaskTx(ctx, tx, taskID, false)
	if err != nil {
		return PlanningSubtask{}, err
	}
	if task.Status == "archived" {
		return PlanningSubtask{}, fmt.Errorf("%w: 已归档的任务不能新增子任务", ErrPlanningTaskInvalid)
	}
	title, err := validatePlanningTitle(req.Title)
	if err != nil {
		return PlanningSubtask{}, err
	}
	var maxOrder int
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(sort_order), -1) FROM planning_subtasks WHERE task_id = ? AND status = 'active'`, task.TaskID).Scan(&maxOrder); err != nil {
		return PlanningSubtask{}, err
	}
	sub := PlanningSubtask{
		SubtaskID: newPlanningID("subt_"), TaskID: task.TaskID, Title: title,
		Status: "active", SortOrder: maxOrder + 1, CreatedAt: nowStr, UpdatedAt: nowStr,
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO planning_subtasks (`+planningSubtaskColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		sub.SubtaskID, sub.TaskID, sub.Title, 0, sub.Status, sub.SortOrder, sub.CreatedAt, sub.UpdatedAt)
	return sub, err
}

// TogglePlanningSubtaskTx flips done on an active subtask belonging to taskID inside tx.
func TogglePlanningSubtaskTx(ctx context.Context, tx *sql.Tx, taskID, subtaskID, nowStr string) (PlanningSubtask, error) {
	taskID, subtaskID = strings.TrimSpace(taskID), strings.TrimSpace(subtaskID)
	if taskID == "" || subtaskID == "" {
		return PlanningSubtask{}, fmt.Errorf("%w: task_id 和 subtask_id 必填", ErrPlanningTaskInvalid)
	}
	var parentStatus string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM planning_tasks WHERE task_id = ?`, taskID).Scan(&parentStatus); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return PlanningSubtask{}, ErrPlanningTaskNotFound
		}
		return PlanningSubtask{}, err
	}
	if parentStatus == "archived" {
		return PlanningSubtask{}, fmt.Errorf("%w: 已归档的任务不能切换子任务状态", ErrPlanningTaskInvalid)
	}
	before, err := loadPlanningSubtaskTx(ctx, tx, taskID, subtaskID)
	if err != nil {
		return PlanningSubtask{}, err
	}
	if before.Status == "archived" {
		return PlanningSubtask{}, fmt.Errorf("%w: 已归档的子任务不可切换状态", ErrPlanningTaskInvalid)
	}
	after := before
	after.Done, after.UpdatedAt = !before.Done, nowStr
	_, err = tx.ExecContext(ctx, `UPDATE planning_subtasks SET done = ?, updated_at = ? WHERE subtask_id = ? AND task_id = ?`, boolToInt(after.Done), after.UpdatedAt, subtaskID, taskID)
	return after, err
}

// ArchivePlanningSubtaskTx soft-archives a subtask belonging to taskID inside tx.
func ArchivePlanningSubtaskTx(ctx context.Context, tx *sql.Tx, taskID, subtaskID, nowStr string) (PlanningSubtask, error) {
	taskID, subtaskID = strings.TrimSpace(taskID), strings.TrimSpace(subtaskID)
	if taskID == "" || subtaskID == "" {
		return PlanningSubtask{}, fmt.Errorf("%w: task_id 和 subtask_id 必填", ErrPlanningTaskInvalid)
	}
	before, err := loadPlanningSubtaskTx(ctx, tx, taskID, subtaskID)
	if err != nil || before.Status == "archived" {
		return before, err
	}
	after := before
	after.Status, after.UpdatedAt = "archived", nowStr
	_, err = tx.ExecContext(ctx, `UPDATE planning_subtasks SET status = 'archived', updated_at = ? WHERE subtask_id = ? AND task_id = ?`, after.UpdatedAt, subtaskID, taskID)
	return after, err
}

func withTaskTx[R any](ctx context.Context, s *Store, fn func(tx *sql.Tx, nowStr string) (R, error)) (R, error) {
	nowStr := s.now().In(model.Shanghai).Format(time.RFC3339)
	var out R
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		var err error
		out, err = fn(tx, nowStr)
		return err
	})
	return out, err
}

func (s *Store) ListTasks(ctx context.Context, q ListPlanningTasksQuery) ([]PlanningTask, error) {
	var tasks []PlanningTask
	err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		tasks, err = ListPlanningTasksTx(ctx, tx, q)
		return err
	})
	return tasks, err
}

func (s *Store) CreateTask(ctx context.Context, req PlanningTaskCreateRequest) (PlanningTask, error) {
	return withTaskTx(ctx, s, func(tx *sql.Tx, nowStr string) (PlanningTask, error) {
		return CreatePlanningTaskTx(ctx, tx, req, nowStr)
	})
}

func (s *Store) UpdateTask(ctx context.Context, taskID string, req PlanningTaskUpdateRequest) (PlanningTask, error) {
	return withTaskTx(ctx, s, func(tx *sql.Tx, nowStr string) (PlanningTask, error) {
		return UpdatePlanningTaskTx(ctx, tx, taskID, req, nowStr)
	})
}

func (s *Store) ArchiveTask(ctx context.Context, taskID string) error {
	_, err := withTaskTx(ctx, s, func(tx *sql.Tx, nowStr string) (PlanningTask, error) {
		return ArchivePlanningTaskTx(ctx, tx, taskID, nowStr)
	})
	return err
}

func (s *Store) ClearCompletedTasks(ctx context.Context, subjectKind, subjectID string) (int, error) {
	archived, err := withTaskTx(ctx, s, func(tx *sql.Tx, nowStr string) ([]PlanningTask, error) {
		return ClearCompletedPlanningTasksTx(ctx, tx, subjectKind, subjectID, nowStr)
	})
	return len(archived), err
}

func (s *Store) AddSubtask(ctx context.Context, taskID string, req PlanningSubtaskCreateRequest) (PlanningSubtask, error) {
	return withTaskTx(ctx, s, func(tx *sql.Tx, nowStr string) (PlanningSubtask, error) {
		return AddPlanningSubtaskTx(ctx, tx, taskID, req, nowStr)
	})
}

func (s *Store) ToggleSubtask(ctx context.Context, taskID, subtaskID string) (PlanningSubtask, error) {
	return withTaskTx(ctx, s, func(tx *sql.Tx, nowStr string) (PlanningSubtask, error) {
		return TogglePlanningSubtaskTx(ctx, tx, taskID, subtaskID, nowStr)
	})
}

func (s *Store) ArchiveSubtask(ctx context.Context, taskID, subtaskID string) error {
	_, err := withTaskTx(ctx, s, func(tx *sql.Tx, nowStr string) (PlanningSubtask, error) {
		return ArchivePlanningSubtaskTx(ctx, tx, taskID, subtaskID, nowStr)
	})
	return err
}
