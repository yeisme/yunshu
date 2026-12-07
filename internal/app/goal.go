package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"yunshu/internal/model"
)

const (
	ActionGoalCreate  = "goal.create"
	ActionGoalEdit    = "goal.edit"
	ActionGoalArchive = "goal.archive"
)

// GoalWriteRequest carries idempotency, optimistic lock, actor metadata, and
// goal payload fields for CreateGoal, EditGoal, and ArchiveGoal.
type GoalWriteRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision,omitempty"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	Name              string  `json:"name,omitempty"`
	Currency          string  `json:"currency,omitempty"`
	TargetDate        string  `json:"target_date,omitempty"`
	FundsNeededBy     string  `json:"funds_needed_by,omitempty"`
	FundsNeededReason *string `json:"funds_needed_reason,omitempty"`
	TargetAmountMinor *int64  `json:"target_amount_minor,omitempty"`
	PriorityRank      *int    `json:"priority_rank,omitempty"`
	Status            string  `json:"status,omitempty"`
	SourceID          *string `json:"source_id,omitempty"`

	ClearTargetAmount      bool `json:"clear_target_amount,omitempty"`
	ClearFundsNeededReason bool `json:"clear_funds_needed_reason,omitempty"`
	ClearSourceID          bool `json:"clear_source_id,omitempty"`
}

func (r GoalWriteRequest) writeMeta() writeActorFields {
	return writeActorFields{r.IdempotencyKey, r.ExpectedRevision, r.ActorType, r.ActorID, r.Entrypoint, r.TraceID}
}

// GoalSnapshot is the authoritative persisted state of a goal row plus its
// changelog-backed optimistic-locking revision.
type GoalSnapshot struct {
	GoalID            string  `json:"goal_id"`
	Name              string  `json:"name"`
	Currency          string  `json:"currency"`
	TargetDate        string  `json:"target_date"`
	FundsNeededBy     string  `json:"funds_needed_by"`
	FundsNeededReason *string `json:"funds_needed_reason"`
	TargetAmountMinor *int64  `json:"target_amount_minor"`
	PriorityRank      int     `json:"priority_rank"`
	Status            string  `json:"status"`
	SourceID          *string `json:"source_id"`
	Revision          int     `json:"revision"`
	UpdatedAt         *string `json:"updated_at"`
}

// GoalWriteResult is the durable receipt returned by goal write use cases.
type GoalWriteResult struct {
	GoalID           string       `json:"goal_id"`
	Status           string       `json:"status"`
	Revision         int          `json:"revision"`
	AuditID          string       `json:"audit_id"`
	BeforeHash       string       `json:"before_hash,omitempty"`
	AfterHash        string       `json:"after_hash"`
	PrevEventHash    string       `json:"prev_event_hash,omitempty"`
	EventHash        string       `json:"event_hash"`
	ChangeID         string       `json:"change_id"`
	ChangeSeq        int64        `json:"change_seq"`
	OccurredAt       string       `json:"occurred_at"`
	IdempotentReplay bool         `json:"idempotent_replay"`
	Goal             GoalSnapshot `json:"goal"`
}

func buildGoalWriteResult(snap GoalSnapshot, ca committedAudit, nowStr string) GoalWriteResult {
	return GoalWriteResult{
		GoalID: snap.GoalID, Status: snap.Status, Revision: snap.Revision,
		AuditID: ca.Audit.AuditID, BeforeHash: ca.Audit.BeforeHash, AfterHash: ca.Audit.AfterHash,
		PrevEventHash: ca.Audit.PrevEventHash, EventHash: ca.Audit.EventHash,
		ChangeID: ca.ChangeID, ChangeSeq: ca.ChangeSeq, OccurredAt: nowStr, Goal: snap,
	}
}

// ListGoalsQuery filters persisted goals.
type ListGoalsQuery struct {
	Status string `json:"status,omitempty"`
	Limit  int    `json:"limit,omitempty"`
}

// ListGoalsPayload is returned by App.ListGoals.
type ListGoalsPayload struct {
	Items []GoalSnapshot `json:"items"`
	Total int            `json:"total"`
}

func validGoalStatus(s string) bool {
	switch s {
	case "draft", "active", "paused", "achieved", "converted", "overdue", "cancelled":
		return true
	default:
		return false
	}
}

func goalUsesActivePriority(status string) bool { return status == "active" || status == "overdue" }

const goalSelectCols = `goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason, target_amount_minor, priority_rank, status, source_id`

func scanGoal(row interface{ Scan(...any) error }) (GoalSnapshot, error) {
	var g GoalSnapshot
	err := row.Scan(&g.GoalID, &g.Name, &g.Currency, &g.TargetDate, &g.FundsNeededBy,
		&g.FundsNeededReason, &g.TargetAmountMinor, &g.PriorityRank, &g.Status, &g.SourceID)
	return g, err
}

func loadGoalSnapshot(ctx context.Context, tx *sql.Tx, goalID string) (GoalSnapshot, error) {
	g, err := scanGoal(tx.QueryRowContext(ctx, `SELECT `+goalSelectCols+` FROM goals WHERE goal_id = ?`, goalID))
	if err != nil {
		return GoalSnapshot{}, mapNotFoundErr(err, fmt.Sprintf("找不到目标 %s", goalID), "goal_id", goalID)
	}
	if g.Revision, g.UpdatedAt, err = entityRevisionAndUpdated(ctx, tx, "goal", goalID); err != nil {
		return GoalSnapshot{}, err
	}
	return g, nil
}

func checkGoalFundsWindow(targetDate, fundsNeededBy string, reason *string) error {
	if fundsNeededBy > targetDate && (reason == nil || strings.TrimSpace(*reason) == "") {
		return NewError(CodeInvalidArgument, false, "funds_needed_by 晚于 target_date 时必须填写 funds_needed_reason").WithDetail("field", "funds_needed_reason")
	}
	return nil
}

func checkGoalActivePriority(ctx context.Context, tx *sql.Tx, rank int, status, excludeID string) error {
	if !goalUsesActivePriority(status) {
		return nil
	}
	var conflictID string
	err := tx.QueryRowContext(ctx, `SELECT goal_id FROM goals WHERE status IN ('active','overdue') AND priority_rank = ? AND goal_id <> ? LIMIT 1`, rank, excludeID).Scan(&conflictID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return NewError(CodeDuplicate, false, fmt.Sprintf("优先级 %d 已被进行中目标 %s 占用", rank, conflictID)).
		WithDetail("field", "priority_rank").WithDetail("conflict_goal_id", conflictID)
}

func markGoalReplay(r *GoalWriteResult) { r.IdempotentReplay = true }

// CreateGoal creates a new financial goal with idempotency, audit hash chain,
// and changelog in one SQLite transaction. Unknown target_amount_minor stays nil.
func (a *App) CreateGoal(ctx context.Context, req GoalWriteRequest) (GoalWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), false, "")
	if err != nil {
		return GoalWriteResult{}, err
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "目标名称 name 必填").WithDetail("field", "name")
	}
	currency, err := normalizeCurrencyOrDefault(req.Currency, a.config.DefaultCurrency)
	if err != nil {
		return GoalWriteResult{}, err
	}
	targetDate, err := validateDateOnly("target_date", req.TargetDate)
	if err != nil {
		return GoalWriteResult{}, err
	}
	if targetDate == "" {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "target_date 必填（YYYY-MM-DD）").WithDetail("field", "target_date")
	}
	fundsNeededBy, err := validateDateOnly("funds_needed_by", req.FundsNeededBy)
	if err != nil {
		return GoalWriteResult{}, err
	}
	if fundsNeededBy == "" {
		fundsNeededBy = targetDate
	}
	fundsReason := trimOptionalString(req.FundsNeededReason)
	if err := checkGoalFundsWindow(targetDate, fundsNeededBy, fundsReason); err != nil {
		return GoalWriteResult{}, err
	}
	if req.TargetAmountMinor != nil && *req.TargetAmountMinor < 0 {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "目标金额不能为负数（未知请留空 null）").WithDetail("field", "target_amount_minor")
	}
	if req.PriorityRank != nil && *req.PriorityRank < 0 {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "priority_rank 不能为负数").WithDetail("field", "priority_rank")
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status == "" {
		status = "active"
	}
	if status != "draft" && status != "active" && status != "paused" {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("新增目标初始状态仅允许 draft|active|paused，收到: %q", req.Status)).WithDetail("field", "status")
	}
	sourceID := trimOptionalString(req.SourceID)
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action            string   `json:"action"`
		ActorType         string   `json:"actor_type"`
		ActorID           string   `json:"actor_id"`
		Entrypoint        string   `json:"entrypoint"`
		Name              string   `json:"name"`
		Currency          string   `json:"currency"`
		TargetDate        string   `json:"target_date"`
		FundsNeededBy     string   `json:"funds_needed_by"`
		FundsNeededReason *string  `json:"funds_needed_reason"`
		TargetAmountMinor *int64   `json:"target_amount_minor"`
		PriorityRank      *int     `json:"priority_rank"`
		Status            string   `json:"status"`
		SourceID          *string  `json:"source_id"`
		Reason            string   `json:"reason"`
		EvidenceRefs      []string `json:"evidence_refs"`
	}{ActionGoalCreate, w.actor.Type, w.actor.ID, w.actor.Entrypoint, name, currency, targetDate, fundsNeededBy, fundsReason, req.TargetAmountMinor, req.PriorityRank, status, sourceID, reason, req.EvidenceRefs})

	return runIdempotentTx(ctx, a, ActionGoalCreate, w.key, w.actor, inputHash, w.nowStr, markGoalReplay, func(tx *sql.Tx) (GoalWriteResult, error) {
		if sourceID != nil {
			if err := requireRowExists(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, *sourceID, fmt.Sprintf("来源不存在: %s", *sourceID), "source_id"); err != nil {
				return GoalWriteResult{}, err
			}
		}
		var priorityRank int
		if req.PriorityRank != nil {
			priorityRank = *req.PriorityRank
			if err := checkGoalActivePriority(ctx, tx, priorityRank, status, ""); err != nil {
				return GoalWriteResult{}, err
			}
		} else if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(priority_rank), 0) + 1 FROM goals WHERE status IN ('active','overdue')`).Scan(&priorityRank); err != nil {
			return GoalWriteResult{}, err
		}

		snap := GoalSnapshot{
			GoalID: "goal_" + model.NewRequestID(), Name: name, Currency: currency,
			TargetDate: targetDate, FundsNeededBy: fundsNeededBy, FundsNeededReason: fundsReason,
			TargetAmountMinor: req.TargetAmountMinor, PriorityRank: priorityRank,
			Status: status, SourceID: sourceID, Revision: 1, UpdatedAt: &w.nowStr,
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO goals(`+goalSelectCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			snap.GoalID, snap.Name, snap.Currency, snap.TargetDate, snap.FundsNeededBy, nullableStr(snap.FundsNeededReason),
			nullableInt64(snap.TargetAmountMinor), snap.PriorityRank, snap.Status, nullableStr(snap.SourceID),
		); err != nil {
			return GoalWriteResult{}, err
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionGoalCreate, Permission: "D", EntityType: "goal", EntityID: snap.GoalID, Op: "create", Revision: 1,
			EvidenceRefs: req.EvidenceRefs, AfterHash: HashSnapshot(snap),
			ChangePayload: struct {
				After  GoalSnapshot `json:"after"`
				Reason string       `json:"reason,omitempty"`
			}{After: snap, Reason: reason},
		})
		if err != nil {
			return GoalWriteResult{}, err
		}
		return buildGoalWriteResult(snap, ca, w.nowStr), nil
	})
}

// EditGoal updates mutable fields of a non-cancelled goal with optimistic
// revision locking, audit chain, and changelog in one transaction.
func (a *App) EditGoal(ctx context.Context, goalID string, req GoalWriteRequest) (GoalWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "编辑目标必须提供正整数 expected_revision")
	if err != nil {
		return GoalWriteResult{}, err
	}
	if goalID, err = requireEntityID("goal_id", goalID); err != nil {
		return GoalWriteResult{}, err
	}
	name := strings.TrimSpace(req.Name)
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency != "" && !validCurrency(currency) {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}
	targetDate, err := validateDateOnly("target_date", req.TargetDate)
	if err != nil {
		return GoalWriteResult{}, err
	}
	fundsNeededBy, err := validateDateOnly("funds_needed_by", req.FundsNeededBy)
	if err != nil {
		return GoalWriteResult{}, err
	}
	if req.TargetAmountMinor != nil && *req.TargetAmountMinor < 0 {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "目标金额不能为负数").WithDetail("field", "target_amount_minor")
	}
	if req.PriorityRank != nil && *req.PriorityRank < 0 {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "priority_rank 不能为负数").WithDetail("field", "priority_rank")
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status != "" && !validGoalStatus(status) {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的目标状态: %q", req.Status)).WithDetail("field", "status")
	}
	if name == "" && currency == "" && targetDate == "" && fundsNeededBy == "" && status == "" &&
		req.TargetAmountMinor == nil && !req.ClearTargetAmount &&
		req.FundsNeededReason == nil && !req.ClearFundsNeededReason &&
		req.PriorityRank == nil && req.SourceID == nil && !req.ClearSourceID {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段").WithDetail("field", "name")
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action                 string   `json:"action"`
		GoalID                 string   `json:"goal_id"`
		ExpectedRevision       int      `json:"expected_revision"`
		ActorType              string   `json:"actor_type"`
		ActorID                string   `json:"actor_id"`
		Entrypoint             string   `json:"entrypoint"`
		Name                   string   `json:"name"`
		Currency               string   `json:"currency"`
		TargetDate             string   `json:"target_date"`
		FundsNeededBy          string   `json:"funds_needed_by"`
		FundsNeededReason      *string  `json:"funds_needed_reason"`
		TargetAmountMinor      *int64   `json:"target_amount_minor"`
		PriorityRank           *int     `json:"priority_rank"`
		Status                 string   `json:"status"`
		SourceID               *string  `json:"source_id"`
		ClearTargetAmount      bool     `json:"clear_target_amount"`
		ClearFundsNeededReason bool     `json:"clear_funds_needed_reason"`
		ClearSourceID          bool     `json:"clear_source_id"`
		Reason                 string   `json:"reason"`
		EvidenceRefs           []string `json:"evidence_refs"`
	}{ActionGoalEdit, goalID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, name, currency, targetDate, fundsNeededBy, trimOptionalString(req.FundsNeededReason), req.TargetAmountMinor, req.PriorityRank, status, trimOptionalString(req.SourceID), req.ClearTargetAmount, req.ClearFundsNeededReason, req.ClearSourceID, reason, req.EvidenceRefs})

	return runIdempotentTx(ctx, a, ActionGoalEdit, w.key, w.actor, inputHash, w.nowStr, markGoalReplay, func(tx *sql.Tx) (GoalWriteResult, error) {
		before, err := loadGoalSnapshot(ctx, tx, goalID)
		if err != nil {
			return GoalWriteResult{}, err
		}
		if err := checkExpectedRevision("goal_id", goalID, before.Revision, req.ExpectedRevision); err != nil {
			return GoalWriteResult{}, err
		}
		if before.Status == "cancelled" {
			return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "已归档取消的目标不可编辑").WithDetail("goal_id", goalID)
		}
		after := before
		if name != "" {
			after.Name = name
		}
		if currency != "" {
			after.Currency = currency
		}
		if targetDate != "" {
			after.TargetDate = targetDate
		}
		if fundsNeededBy != "" {
			after.FundsNeededBy = fundsNeededBy
		}
		if req.ClearFundsNeededReason {
			after.FundsNeededReason = nil
		} else if req.FundsNeededReason != nil {
			after.FundsNeededReason = trimOptionalString(req.FundsNeededReason)
		}
		if req.ClearTargetAmount {
			after.TargetAmountMinor = nil
		} else if req.TargetAmountMinor != nil {
			v := *req.TargetAmountMinor
			after.TargetAmountMinor = &v
		}
		if req.PriorityRank != nil {
			after.PriorityRank = *req.PriorityRank
		}
		if status != "" {
			after.Status = status
		}
		if req.ClearSourceID {
			after.SourceID = nil
		} else if req.SourceID != nil {
			after.SourceID = trimOptionalString(req.SourceID)
		}
		if err := checkGoalFundsWindow(after.TargetDate, after.FundsNeededBy, after.FundsNeededReason); err != nil {
			return GoalWriteResult{}, err
		}
		if after.SourceID != nil {
			if err := requireRowExists(ctx, tx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, *after.SourceID, fmt.Sprintf("来源不存在: %s", *after.SourceID), "source_id"); err != nil {
				return GoalWriteResult{}, err
			}
		}
		if err := checkGoalActivePriority(ctx, tx, after.PriorityRank, after.Status, goalID); err != nil {
			return GoalWriteResult{}, err
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &w.nowStr
		if _, err := tx.ExecContext(ctx, `
			UPDATE goals SET name=?, currency=?, target_date=?, funds_needed_by=?, funds_needed_reason=?,
			       target_amount_minor=?, priority_rank=?, status=?, source_id=? WHERE goal_id=?`,
			after.Name, after.Currency, after.TargetDate, after.FundsNeededBy, nullableStr(after.FundsNeededReason),
			nullableInt64(after.TargetAmountMinor), after.PriorityRank, after.Status, nullableStr(after.SourceID), goalID,
		); err != nil {
			return GoalWriteResult{}, err
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionGoalEdit, Permission: "C", EntityType: "goal", EntityID: goalID, Op: "update",
			Revision: after.Revision, ExpectedRevision: req.ExpectedRevision, EvidenceRefs: req.EvidenceRefs,
			BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Before GoalSnapshot `json:"before"`
				After  GoalSnapshot `json:"after"`
				Reason string       `json:"reason,omitempty"`
			}{Before: before, After: after, Reason: reason},
		})
		if err != nil {
			return GoalWriteResult{}, err
		}
		return buildGoalWriteResult(after, ca, w.nowStr), nil
	})
}

// ArchiveGoal transitions a goal to a terminal non-active status (default "cancelled";
// also accepts "achieved" or "converted"). Never deletes the row.
func (a *App) ArchiveGoal(ctx context.Context, goalID string, req GoalWriteRequest) (GoalWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "归档目标必须提供正整数 expected_revision")
	if err != nil {
		return GoalWriteResult{}, err
	}
	if goalID, err = requireEntityID("goal_id", goalID); err != nil {
		return GoalWriteResult{}, err
	}
	targetStatus := strings.ToLower(strings.TrimSpace(req.Status))
	if targetStatus == "" {
		targetStatus = "cancelled"
	}
	if targetStatus != "cancelled" && targetStatus != "achieved" && targetStatus != "converted" {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("目标归档状态仅允许 cancelled|achieved|converted，收到: %q", req.Status)).WithDetail("field", "status")
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		GoalID           string   `json:"goal_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		TargetStatus     string   `json:"target_status"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{ActionGoalArchive, goalID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, targetStatus, reason, req.EvidenceRefs})

	return runIdempotentTx(ctx, a, ActionGoalArchive, w.key, w.actor, inputHash, w.nowStr, markGoalReplay, func(tx *sql.Tx) (GoalWriteResult, error) {
		before, err := loadGoalSnapshot(ctx, tx, goalID)
		if err != nil {
			return GoalWriteResult{}, err
		}
		if err := checkExpectedRevision("goal_id", goalID, before.Revision, req.ExpectedRevision); err != nil {
			return GoalWriteResult{}, err
		}
		if before.Status == targetStatus || before.Status == "cancelled" {
			return GoalWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("目标当前已处于归档状态 %s", before.Status)).WithDetail("goal_id", goalID)
		}
		after := before
		after.Status = targetStatus
		after.Revision = before.Revision + 1
		after.UpdatedAt = &w.nowStr
		if _, err := tx.ExecContext(ctx, `UPDATE goals SET status = ? WHERE goal_id = ?`, after.Status, goalID); err != nil {
			return GoalWriteResult{}, err
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionGoalArchive, Permission: "C", EntityType: "goal", EntityID: goalID, Op: "status_change",
			Revision: after.Revision, ExpectedRevision: req.ExpectedRevision, EvidenceRefs: req.EvidenceRefs,
			BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Intent string       `json:"intent"`
				Before GoalSnapshot `json:"before"`
				After  GoalSnapshot `json:"after"`
				Reason string       `json:"reason,omitempty"`
			}{Intent: "archive", Before: before, After: after, Reason: reason},
		})
		if err != nil {
			return GoalWriteResult{}, err
		}
		return buildGoalWriteResult(after, ca, w.nowStr), nil
	})
}

// GetGoal returns the current persisted snapshot of a goal.
func (a *App) GetGoal(ctx context.Context, goalID string) (GoalSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return GoalSnapshot{}, err
	}
	var err error
	if goalID, err = requireEntityID("goal_id", goalID); err != nil {
		return GoalSnapshot{}, err
	}
	var snap GoalSnapshot
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		snap, err = loadGoalSnapshot(ctx, tx, goalID)
		return err
	}); err != nil {
		return GoalSnapshot{}, MapError(err)
	}
	return snap, nil
}

// ListGoals queries persisted goals (including archived/cancelled rows) through a read-only snapshot.
func (a *App) ListGoals(ctx context.Context, q ListGoalsQuery) (ListGoalsPayload, error) {
	if err := a.requireStore(); err != nil {
		return ListGoalsPayload{}, err
	}
	status := strings.ToLower(strings.TrimSpace(q.Status))
	if status != "" && status != "all" && !validGoalStatus(status) {
		return ListGoalsPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的目标状态过滤: %q", q.Status)).WithDetail("field", "status")
	}
	limit, err := normalizeListLimit(q.Limit)
	if err != nil {
		return ListGoalsPayload{}, err
	}
	var args []any
	whereClause := ""
	if status != "" && status != "all" {
		whereClause = " WHERE status = ?"
		args = append(args, status)
	}
	out := ListGoalsPayload{Items: []GoalSnapshot{}}
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM goals`+whereClause, args...).Scan(&out.Total); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT `+goalSelectCols+` FROM goals`+whereClause+` ORDER BY priority_rank ASC, target_date ASC, goal_id ASC LIMIT ?`, append(append([]any{}, args...), limit)...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			g, err := scanGoal(rows)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, g)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for i := range out.Items {
			if out.Items[i].Revision, out.Items[i].UpdatedAt, err = entityRevisionAndUpdated(ctx, tx, "goal", out.Items[i].GoalID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return ListGoalsPayload{}, MapError(err)
	}
	return out, nil
}
