package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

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
	TargetDate        string  `json:"target_date,omitempty"`        // YYYY-MM-DD
	FundsNeededBy     string  `json:"funds_needed_by,omitempty"`    // YYYY-MM-DD; defaults to target_date on create
	FundsNeededReason *string `json:"funds_needed_reason,omitempty"`
	TargetAmountMinor *int64  `json:"target_amount_minor,omitempty"` // nil = unknown (never coerced to 0)
	PriorityRank      *int    `json:"priority_rank,omitempty"`       // >= 0; auto-assigned on create when omitted
	Status            string  `json:"status,omitempty"`              // draft|active|paused|achieved|converted|overdue|cancelled
	SourceID          *string `json:"source_id,omitempty"`

	ClearTargetAmount      bool `json:"clear_target_amount,omitempty"`
	ClearFundsNeededReason bool `json:"clear_funds_needed_reason,omitempty"`
	ClearSourceID          bool `json:"clear_source_id,omitempty"`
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

// ListGoalsQuery filters persisted goals.
type ListGoalsQuery struct {
	Status string `json:"status,omitempty"` // ""|all|draft|active|paused|achieved|converted|overdue|cancelled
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

func goalUsesActivePriority(status string) bool {
	return status == "active" || status == "overdue"
}

func loadGoalSnapshot(ctx context.Context, tx *sql.Tx, goalID string) (GoalSnapshot, error) {
	var g GoalSnapshot
	var reason, sourceID sql.NullString
	var targetAmt sql.NullInt64
	err := tx.QueryRowContext(ctx, `
		SELECT goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason,
		       target_amount_minor, priority_rank, status, source_id
		FROM goals
		WHERE goal_id = ?`, goalID,
	).Scan(
		&g.GoalID, &g.Name, &g.Currency, &g.TargetDate, &g.FundsNeededBy, &reason,
		&targetAmt, &g.PriorityRank, &g.Status, &sourceID,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return GoalSnapshot{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到目标 %s", goalID)).WithDetail("goal_id", goalID)
	}
	if err != nil {
		return GoalSnapshot{}, err
	}
	if reason.Valid {
		v := reason.String
		g.FundsNeededReason = &v
	}
	if targetAmt.Valid {
		v := targetAmt.Int64
		g.TargetAmountMinor = &v
	}
	if sourceID.Valid {
		v := sourceID.String
		g.SourceID = &v
	}
	rev, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "goal", goalID)
	if err != nil {
		return GoalSnapshot{}, err
	}
	g.Revision = rev
	g.UpdatedAt = updatedAt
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
	err := tx.QueryRowContext(ctx, `
		SELECT goal_id FROM goals
		WHERE status IN ('active', 'overdue') AND priority_rank = ? AND goal_id <> ?
		LIMIT 1`, rank, excludeID,
	).Scan(&conflictID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return NewError(CodeDuplicate, false, fmt.Sprintf("优先级 %d 已被进行中目标 %s 占用", rank, conflictID)).
		WithDetail("field", "priority_rank").
		WithDetail("conflict_goal_id", conflictID)
}

// CreateGoal creates a new financial goal with idempotency, audit hash chain,
// and changelog in one SQLite transaction. Unknown target_amount_minor stays nil.
func (a *App) CreateGoal(ctx context.Context, req GoalWriteRequest) (GoalWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return GoalWriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return GoalWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return GoalWriteResult{}, err
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "目标名称 name 必填").WithDetail("field", "name")
	}
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	if !validCurrency(currency) {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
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
	switch status {
	case "draft", "active", "paused":
	default:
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
	}{
		Action:            ActionGoalCreate,
		ActorType:         actor.Type,
		ActorID:           actor.ID,
		Entrypoint:        actor.Entrypoint,
		Name:              name,
		Currency:          currency,
		TargetDate:        targetDate,
		FundsNeededBy:     fundsNeededBy,
		FundsNeededReason: fundsReason,
		TargetAmountMinor: req.TargetAmountMinor,
		PriorityRank:      req.PriorityRank,
		Status:            status,
		SourceID:          sourceID,
		Reason:            reason,
		EvidenceRefs:      req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result GoalWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[GoalWriteResult](ctx, tx, ActionGoalCreate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		if sourceID != nil {
			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, *sourceID).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return NewError(CodeNotFound, false, fmt.Sprintf("来源不存在: %s", *sourceID)).WithDetail("source_id", *sourceID)
			}
		}

		var priorityRank int
		if req.PriorityRank != nil {
			priorityRank = *req.PriorityRank
			if err := checkGoalActivePriority(ctx, tx, priorityRank, status, ""); err != nil {
				return err
			}
		} else {
			if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(priority_rank), 0) + 1 FROM goals WHERE status IN ('active', 'overdue')`).Scan(&priorityRank); err != nil {
				return err
			}
		}

		goalID := "goal_" + model.NewRequestID()
		snap := GoalSnapshot{
			GoalID:            goalID,
			Name:              name,
			Currency:          currency,
			TargetDate:        targetDate,
			FundsNeededBy:     fundsNeededBy,
			FundsNeededReason: fundsReason,
			TargetAmountMinor: req.TargetAmountMinor,
			PriorityRank:      priorityRank,
			Status:            status,
			SourceID:          sourceID,
			Revision:          1,
			UpdatedAt:         &nowStr,
		}

		// 1. Business write.
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO goals(
				goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason,
				target_amount_minor, priority_rank, status, source_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			snap.GoalID, snap.Name, snap.Currency, snap.TargetDate, snap.FundsNeededBy, nullableStr(snap.FundsNeededReason),
			nullableInt64(snap.TargetAmountMinor), snap.PriorityRank, snap.Status, nullableStr(snap.SourceID),
		); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionGoalCreate,
			PermissionUsed: "D",
			ResourceRefs:   []string{goalID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx; also persists revision=1).
		changePayload := struct {
			After  GoalSnapshot `json:"after"`
			Reason string       `json:"reason,omitempty"`
		}{After: snap, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "goal", goalID, "create", 1, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = GoalWriteResult{
			GoalID:           goalID,
			Status:           snap.Status,
			Revision:         snap.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Goal:             snap,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionGoalCreate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return GoalWriteResult{}, MapError(err)
	}
	return result, nil
}

// EditGoal updates mutable fields of a non-cancelled goal with optimistic
// revision locking, audit chain, and changelog in one transaction.
func (a *App) EditGoal(ctx context.Context, goalID string, req GoalWriteRequest) (GoalWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return GoalWriteResult{}, err
	}
	goalID = strings.TrimSpace(goalID)
	if goalID == "" {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "goal_id 必填").WithDetail("field", "goal_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return GoalWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "编辑目标必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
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

	hasMutation := name != "" || currency != "" || targetDate != "" || fundsNeededBy != "" || status != "" ||
		req.TargetAmountMinor != nil || req.ClearTargetAmount ||
		req.FundsNeededReason != nil || req.ClearFundsNeededReason ||
		req.PriorityRank != nil ||
		req.SourceID != nil || req.ClearSourceID
	if !hasMutation {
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
	}{
		Action:                 ActionGoalEdit,
		GoalID:                 goalID,
		ExpectedRevision:       req.ExpectedRevision,
		ActorType:              actor.Type,
		ActorID:                actor.ID,
		Entrypoint:             actor.Entrypoint,
		Name:                   name,
		Currency:               currency,
		TargetDate:             targetDate,
		FundsNeededBy:          fundsNeededBy,
		FundsNeededReason:      trimOptionalString(req.FundsNeededReason),
		TargetAmountMinor:      req.TargetAmountMinor,
		PriorityRank:           req.PriorityRank,
		Status:                 status,
		SourceID:               trimOptionalString(req.SourceID),
		ClearTargetAmount:      req.ClearTargetAmount,
		ClearFundsNeededReason: req.ClearFundsNeededReason,
		ClearSourceID:          req.ClearSourceID,
		Reason:                 reason,
		EvidenceRefs:           req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result GoalWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[GoalWriteResult](ctx, tx, ActionGoalEdit, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadGoalSnapshot(ctx, tx, goalID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("goal_id", goalID)
		}
		if before.Status == "cancelled" {
			return NewError(CodeInvalidArgument, false, "已归档取消的目标不可编辑").WithDetail("goal_id", goalID)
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
			return err
		}
		if after.SourceID != nil {
			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_sources WHERE source_id = ?)`, *after.SourceID).Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return NewError(CodeNotFound, false, fmt.Sprintf("来源不存在: %s", *after.SourceID)).WithDetail("source_id", *after.SourceID)
			}
		}
		if err := checkGoalActivePriority(ctx, tx, after.PriorityRank, after.Status, goalID); err != nil {
			return err
		}

		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. Business write.
		if _, err := tx.ExecContext(ctx, `
			UPDATE goals
			SET name = ?, currency = ?, target_date = ?, funds_needed_by = ?, funds_needed_reason = ?,
			    target_amount_minor = ?, priority_rank = ?, status = ?, source_id = ?
			WHERE goal_id = ?`,
			after.Name, after.Currency, after.TargetDate, after.FundsNeededBy, nullableStr(after.FundsNeededReason),
			nullableInt64(after.TargetAmountMinor), after.PriorityRank, after.Status, nullableStr(after.SourceID),
			goalID,
		); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionGoalEdit,
			PermissionUsed:   "C",
			ResourceRefs:     []string{goalID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx; advances goal revision).
		changePayload := struct {
			Before GoalSnapshot `json:"before"`
			After  GoalSnapshot `json:"after"`
			Reason string       `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "goal", goalID, "update", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = GoalWriteResult{
			GoalID:           goalID,
			Status:           after.Status,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Goal:             after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionGoalEdit, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return GoalWriteResult{}, MapError(err)
	}
	return result, nil
}

// ArchiveGoal transitions a goal to a terminal non-active status (default
// "cancelled"; also accepts "achieved" or "converted" per P0 ruling C08).
// Never deletes the row, and immediately releases its active priority_rank.
func (a *App) ArchiveGoal(ctx context.Context, goalID string, req GoalWriteRequest) (GoalWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return GoalWriteResult{}, err
	}
	goalID = strings.TrimSpace(goalID)
	if goalID == "" {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "goal_id 必填").WithDetail("field", "goal_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return GoalWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return GoalWriteResult{}, NewError(CodeInvalidArgument, false, "归档目标必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return GoalWriteResult{}, err
	}
	targetStatus := strings.ToLower(strings.TrimSpace(req.Status))
	if targetStatus == "" {
		targetStatus = "cancelled"
	}
	switch targetStatus {
	case "cancelled", "achieved", "converted":
	default:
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
	}{
		Action:           ActionGoalArchive,
		GoalID:           goalID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		TargetStatus:     targetStatus,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result GoalWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[GoalWriteResult](ctx, tx, ActionGoalArchive, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadGoalSnapshot(ctx, tx, goalID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("goal_id", goalID)
		}
		if before.Status == targetStatus || before.Status == "cancelled" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("目标当前已处于归档状态 %s", before.Status)).WithDetail("goal_id", goalID)
		}

		after := before
		after.Status = targetStatus
		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. State change (NO DELETE; frees goals_active_priority index slot).
		if _, err := tx.ExecContext(ctx, `UPDATE goals SET status = ? WHERE goal_id = ?`, after.Status, goalID); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionGoalArchive,
			PermissionUsed:   "C",
			ResourceRefs:     []string{goalID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Intent string       `json:"intent"`
			Before GoalSnapshot `json:"before"`
			After  GoalSnapshot `json:"after"`
			Reason string       `json:"reason,omitempty"`
		}{Intent: "archive", Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "goal", goalID, "status_change", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = GoalWriteResult{
			GoalID:           goalID,
			Status:           after.Status,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Goal:             after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionGoalArchive, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return GoalWriteResult{}, MapError(err)
	}
	return result, nil
}

// GetGoal returns the current persisted snapshot of a goal.
func (a *App) GetGoal(ctx context.Context, goalID string) (GoalSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return GoalSnapshot{}, err
	}
	goalID = strings.TrimSpace(goalID)
	if goalID == "" {
		return GoalSnapshot{}, NewError(CodeInvalidArgument, false, "goal_id 必填").WithDetail("field", "goal_id")
	}
	var snap GoalSnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snap, err = loadGoalSnapshot(ctx, tx, goalID)
		return err
	})
	if err != nil {
		return GoalSnapshot{}, MapError(err)
	}
	return snap, nil
}

// ListGoals queries persisted goals (including archived/cancelled rows) through
// a read-only snapshot.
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
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM goals`+whereClause, args...).Scan(&out.Total); err != nil {
			return err
		}
		queryArgs := append(append([]any{}, args...), limit)
		rows, err := tx.QueryContext(ctx, `
			SELECT goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason,
			       target_amount_minor, priority_rank, status, source_id
			FROM goals`+whereClause+`
			ORDER BY priority_rank ASC, target_date ASC, goal_id ASC
			LIMIT ?`, queryArgs...,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var g GoalSnapshot
			var reason, sourceID sql.NullString
			var targetAmt sql.NullInt64
			if err := rows.Scan(
				&g.GoalID, &g.Name, &g.Currency, &g.TargetDate, &g.FundsNeededBy, &reason,
				&targetAmt, &g.PriorityRank, &g.Status, &sourceID,
			); err != nil {
				return err
			}
			if reason.Valid {
				v := reason.String
				g.FundsNeededReason = &v
			}
			if targetAmt.Valid {
				v := targetAmt.Int64
				g.TargetAmountMinor = &v
			}
			if sourceID.Valid {
				v := sourceID.String
				g.SourceID = &v
			}
			out.Items = append(out.Items, g)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for i := range out.Items {
			rev, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "goal", out.Items[i].GoalID)
			if err != nil {
				return err
			}
			out.Items[i].Revision = rev
			out.Items[i].UpdatedAt = updatedAt
		}
		return nil
	})
	if err != nil {
		return ListGoalsPayload{}, MapError(err)
	}
	return out, nil
}
