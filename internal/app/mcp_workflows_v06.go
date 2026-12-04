package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	v06DraftKindSettlement = "reimbursement_settlement"
	v06DraftKindFX         = "fx_snapshot"

	ActionReimbursementConfirmSettlement = "reimbursement.confirm_settlement"
	ActionFXConfirmSnapshot              = "fx.confirm_snapshot"
)

// EnsureV06WorkflowDraftsTx ensures the shared v06_workflow_drafts table exists
// for reimbursement settlement and FX snapshot drafts (compatible with cmd/yunshu/settlement.go).
func EnsureV06WorkflowDraftsTx(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS v06_workflow_drafts (
			draft_id        TEXT PRIMARY KEY NOT NULL,
			kind            TEXT NOT NULL,
			target_id       TEXT NOT NULL,
			base_revision   INTEGER NOT NULL DEFAULT 1,
			state           TEXT NOT NULL CHECK (state IN ('pending','applied','rejected','expired')),
			idempotency_key TEXT NOT NULL,
			input_hash      TEXT NOT NULL,
			payload_json    TEXT NOT NULL CHECK (json_valid(payload_json)),
			result_json     TEXT NOT NULL CHECK (json_valid(result_json)),
			audit_id        TEXT NOT NULL REFERENCES audit_events(audit_id),
			applied_audit_id TEXT,
			created_at      TEXT NOT NULL,
			updated_at      TEXT NOT NULL,
			UNIQUE(kind, idempotency_key)
		)`)
	return err
}

type v06WorkflowDraftRow struct {
	DraftID        string
	Kind           string
	TargetID       string
	BaseRevision   int
	State          string
	IdempotencyKey string
	InputHash      string
	PayloadJSON    string
	ResultJSON     string
	AuditID        string
	AppliedAuditID string
	CreatedAt      string
	UpdatedAt      string
}

func loadV06WorkflowDraftTx(ctx context.Context, tx *sql.Tx, draftID, expectedKind string) (v06WorkflowDraftRow, error) {
	var r v06WorkflowDraftRow
	var applied sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT draft_id, kind, target_id, base_revision, state, idempotency_key,
		       input_hash, payload_json, result_json, audit_id, applied_audit_id,
		       created_at, updated_at
		FROM v06_workflow_drafts
		WHERE draft_id = ?`, draftID,
	).Scan(
		&r.DraftID, &r.Kind, &r.TargetID, &r.BaseRevision, &r.State, &r.IdempotencyKey,
		&r.InputHash, &r.PayloadJSON, &r.ResultJSON, &r.AuditID, &applied,
		&r.CreatedAt, &r.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return v06WorkflowDraftRow{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到草稿 %s", draftID)).WithDetail("draft_id", draftID)
	}
	if err != nil {
		return v06WorkflowDraftRow{}, err
	}
	if applied.Valid {
		r.AppliedAuditID = applied.String
	}
	if expectedKind != "" && r.Kind != expectedKind {
		return v06WorkflowDraftRow{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("草稿 %s 类型为 %s，期望 %s", draftID, r.Kind, expectedKind)).WithDetail("draft_id", draftID)
	}
	return r, nil
}

type v06SettlementDraftPayload struct {
	ClaimID          string  `json:"claim_id"`
	EntryID          string  `json:"entry_id"`
	SettledMinor     int64   `json:"settled_minor"`
	SettledOn        string  `json:"settled_on"`
	FXSnapshotID     *string `json:"fx_snapshot_id,omitempty"`
	ExpectedRevision int     `json:"expected_revision"`
	Reason           string  `json:"reason,omitempty"`
}

type v06FXDraftPayload struct {
	BaseCurrency      string `json:"base_currency"`
	QuoteCurrency     string `json:"quote_currency"`
	RateNum           int64  `json:"rate_num"`
	RateDen           int64  `json:"rate_den"`
	RateRef           string `json:"rate_ref"`
	RateTimestamp     string `json:"rate_timestamp"`
	StaleAfterSeconds int64  `json:"stale_after_seconds"`
	Reason            string `json:"reason,omitempty"`
}

// GetV06WorkflowDraftTarget returns the target_id (and entry_id for settlement drafts if present)
// for a v06_workflow_drafts record so MCP policy checks can verify ResourceScope.
func (a *App) GetV06WorkflowDraftTarget(ctx context.Context, draftID, expectedKind string) (targetID string, entryID string, err error) {
	if err := a.requireStore(); err != nil {
		return "", "", err
	}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='v06_workflow_drafts')`).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到草稿 %s", draftID)).WithDetail("draft_id", draftID)
		}
		r, err := loadV06WorkflowDraftTx(ctx, tx, draftID, expectedKind)
		if err != nil {
			return err
		}
		targetID = r.TargetID
		if expectedKind == v06DraftKindSettlement {
			var p v06SettlementDraftPayload
			if json.Unmarshal([]byte(r.PayloadJSON), &p) == nil {
				entryID = p.EntryID
			}
		}
		return nil
	})
	if err != nil {
		return "", "", MapError(err)
	}
	return targetID, entryID, nil
}

// --- C-level: yunshu.reimbursement.confirm_settlement ---

// ConfirmReimbursementSettlementRequest applies a staged v06 reimbursement
// settlement draft using a single-use confirmation_token and expected_revision.
type ConfirmReimbursementSettlementRequest struct {
	SettlementDraftID string `json:"settlement_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
	ActorType         string `json:"actor_type,omitempty"`
	ActorID           string `json:"actor_id,omitempty"`
	Entrypoint        string `json:"entrypoint,omitempty"`
	TraceID           string `json:"trace_id,omitempty"`
}

// ConfirmReimbursementSettlementResult is returned by ConfirmReimbursementSettlement.
type ConfirmReimbursementSettlementResult struct {
	SettlementDraftID string                     `json:"settlement_draft_id"`
	SettlementID      string                     `json:"settlement_id"`
	ClaimID           string                     `json:"claim_id"`
	Status            string                     `json:"status"`
	Revision          int                        `json:"revision"`
	Claim             ReimbursementClaimSnapshot `json:"claim"`
	TokenID           string                     `json:"token_id"`
	ConfirmedBy       string                     `json:"confirmed_by"`
	AuditID           string                     `json:"audit_id"`
	BeforeHash        string                     `json:"before_hash"`
	AfterHash         string                     `json:"after_hash"`
	PrevEventHash     string                     `json:"prev_event_hash,omitempty"`
	EventHash         string                     `json:"event_hash"`
	ChangeID          string                     `json:"change_id"`
	ChangeSeq         int64                      `json:"change_seq"`
	OccurredAt        string                     `json:"occurred_at"`
}

// ConfirmReimbursementSettlement executes a staged reimbursement settlement draft
// after verifying and burning a single-use human confirmation_token.
func (a *App) ConfirmReimbursementSettlement(ctx context.Context, req ConfirmReimbursementSettlementRequest) (ConfirmReimbursementSettlementResult, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmReimbursementSettlementResult{}, err
	}
	draftID := strings.TrimSpace(req.SettlementDraftID)
	if strings.TrimSpace(req.ConfirmationToken) == "" {
		return ConfirmReimbursementSettlementResult{}, requireConfirmationError(ActionConfirmReimbursementSettlement, draftID, req.ExpectedRevision)
	}
	if draftID == "" {
		return ConfirmReimbursementSettlementResult{}, NewError(CodeInvalidArgument, false, "settlement_draft_id 必填").WithDetail("field", "settlement_draft_id")
	}
	if req.ExpectedRevision <= 0 {
		return ConfirmReimbursementSettlementResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ConfirmReimbursementSettlementResult{}, err
	}
	reqReason := strings.TrimSpace(req.Reason)

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out ConfirmReimbursementSettlementResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if err := EnsureV06WorkflowDraftsTx(ctx, tx); err != nil {
			return err
		}
		if err := checkTokenNotReusedOrInvalidTx(ctx, tx, req.ConfirmationToken, ActionConfirmReimbursementSettlement, draftID, req.ExpectedRevision, now); err != nil {
			return err
		}

		draft, err := loadV06WorkflowDraftTx(ctx, tx, draftID, v06DraftKindSettlement)
		if err != nil {
			return err
		}
		if draft.State != "pending" {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("报销结清草稿 %s 当前状态为 %s，无法确认", draftID, draft.State)).WithDetail("settlement_draft_id", draftID)
		}

		var payload v06SettlementDraftPayload
		if err := json.Unmarshal([]byte(draft.PayloadJSON), &payload); err != nil {
			return err
		}
		claimID := strings.TrimSpace(payload.ClaimID)
		if claimID == "" {
			claimID = draft.TargetID
		}
		before, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		if before.Revision != draft.BaseRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("报销单 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", claimID, draft.BaseRevision, before.Revision)).
				WithDetail("claim_id", claimID)
		}

		summaryHash := HashSnapshot(struct {
			DraftID     string                     `json:"draft_id"`
			TargetID    string                     `json:"target_id"`
			PayloadJSON string                     `json:"payload_json"`
			Claim       ReimbursementClaimSnapshot `json:"claim"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, Claim: before})

		tok, err := verifyConfirmationTokenTx(ctx, tx, req.ConfirmationToken, ActionConfirmReimbursementSettlement, draftID, req.ExpectedRevision, before.Revision, summaryHash, now)
		if err != nil {
			return err
		}

		if !isInTransitStatus(before.Status) {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("仅 submitted / partially_settled 状态允许登记结清，当前状态为 %s", before.Status))
		}
		entryID := strings.TrimSpace(payload.EntryID)
		if entryID == "" || payload.SettledMinor <= 0 {
			return NewError(CodeInvalidArgument, false, "结清草稿载荷无效").WithDetail("settlement_draft_id", draftID)
		}
		settledOn := strings.TrimSpace(payload.SettledOn)
		if settledOn == "" {
			settledOn = now.Format(time.DateOnly)
		}
		if settledOn, err = validateDateOnly("settled_on", settledOn); err != nil {
			return err
		}
		fxID := trimOptionalString(payload.FXSnapshotID)

		var entryDirection, entryCurrency, entryStatus string
		var entryAmount int64
		err = tx.QueryRowContext(ctx, `
			SELECT direction, currency, status, amount_minor
			FROM ledger_entries
			WHERE entry_id = ?`, entryID,
		).Scan(&entryDirection, &entryCurrency, &entryStatus, &entryAmount)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到回款账目 %s", entryID)).WithDetail("entry_id", entryID)
		}
		if err != nil {
			return err
		}
		if entryStatus == "voided" {
			return NewError(CodeInvalidArgument, false, "已作废账目不能用于报销结清").WithDetail("entry_id", entryID)
		}
		if entryDirection != "income" && entryDirection != "transfer" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("结清回款仅支持 income 或 transfer，当前 direction=%s", entryDirection)).WithDetail("entry_id", entryID)
		}

		entryCap, err := resolveReimbursementEntryCap(ctx, tx, entryID, entryCurrency, before.Currency, entryAmount, fxID)
		if err != nil {
			return err
		}
		var alreadyUsedByEntry int64
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(SUM(settled_minor), 0)
			FROM reimbursement_settlement
			WHERE entry_id = ?`, entryID,
		).Scan(&alreadyUsedByEntry); err != nil {
			return err
		}
		nextUsedByEntry, err := checkedAddInt64(alreadyUsedByEntry, payload.SettledMinor)
		if err != nil {
			return err
		}
		if nextUsedByEntry > entryCap {
			return NewError(CodeReimbursementExceeded, false,
				fmt.Sprintf("回款账目 %s 累计核销 %d 分超出原账可核销上限 %d 分", entryID, nextUsedByEntry, entryCap),
			).WithDetail("entry_id", entryID)
		}

		nextSettledTotal, err := checkedAddInt64(before.SettledMinor, payload.SettledMinor)
		if err != nil {
			return err
		}
		if nextSettledTotal > before.ClaimedMinor {
			return NewError(CodeReimbursementExceeded, false,
				fmt.Sprintf("申领单 %s 累计结清 %d 分超出有效申领 %d 分", claimID, nextSettledTotal, before.ClaimedMinor),
			).WithDetail("claim_id", claimID)
		}

		nextStatus := "partially_settled"
		if nextSettledTotal == before.ClaimedMinor {
			nextStatus = "settled"
		}
		nextRev := before.Revision + 1
		settlementID := "rs_" + model.NewRequestID()
		beforeHash := HashSnapshot(before)
		auditKey := "confirm:" + tok.TokenID
		reason := reqReason
		if reason == "" {
			reason = strings.TrimSpace(payload.Reason)
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionReimbursementConfirmSettlement,
			PermissionUsed:   "C",
			ResourceRefs:     []string{claimID, settlementID, entryID, draftID},
			EvidenceRefs:     []string{draft.AuditID, tok.TokenID},
			IdempotencyKey:   auditKey,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reimbursement_settlement(
				settlement_id, claim_id, entry_id, settled_minor, fx_snapshot_id, settled_on, audit_id, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			settlementID, claimID, entryID, payload.SettledMinor, nullableStr(fxID), settledOn, auditEntry.AuditID, nowStr,
		); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE reimbursement_claim
			SET status = ?, revision = ?, updated_at = ?
			WHERE claim_id = ? AND revision = ?`,
			nextStatus, nextRev, nowStr, claimID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发变更报销单导致版本冲突").WithDetail("claim_id", claimID)
		}

		after, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		afterHash := HashSnapshot(after)
		changePayload := struct {
			SettlementDraftID string                     `json:"settlement_draft_id"`
			SettlementID      string                     `json:"settlement_id"`
			Before            ReimbursementClaimSnapshot `json:"before"`
			After             ReimbursementClaimSnapshot `json:"after"`
			Reason            string                     `json:"reason,omitempty"`
			TokenID           string                     `json:"token_id"`
			ConfirmedBy       string                     `json:"confirmed_by"`
		}{
			SettlementDraftID: draftID,
			SettlementID:      settlementID,
			Before:            before,
			After:             after,
			Reason:            reason,
			TokenID:           tok.TokenID,
			ConfirmedBy:       tok.IssuedBy,
		}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "reimbursement_claim", claimID, "status_change", nextRev, changePayload, auditEntry.AuditID, auditKey, actor, nowStr)
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE v06_workflow_drafts
			SET state = 'applied', applied_audit_id = ?, updated_at = ?
			WHERE draft_id = ? AND state = 'pending'`,
			auditEntry.AuditID, nowStr, draftID,
		); err != nil {
			return err
		}

		if err := consumeConfirmationTokenTx(ctx, tx, tok.TokenID, auditEntry.AuditID, nowStr); err != nil {
			return err
		}

		out = ConfirmReimbursementSettlementResult{
			SettlementDraftID: draftID,
			SettlementID:      settlementID,
			ClaimID:           claimID,
			Status:            after.Status,
			Revision:          after.Revision,
			Claim:             after,
			TokenID:           tok.TokenID,
			ConfirmedBy:       tok.IssuedBy,
			AuditID:           auditEntry.AuditID,
			BeforeHash:        beforeHash,
			AfterHash:         afterHash,
			PrevEventHash:     auditEntry.PrevEventHash,
			EventHash:         auditEntry.EventHash,
			ChangeID:          changeID,
			ChangeSeq:         changeSeq,
			OccurredAt:        nowStr,
		}
		return nil
	})
	if err != nil {
		return ConfirmReimbursementSettlementResult{}, MapError(err)
	}
	return out, nil
}

// --- C-level: yunshu.fx.confirm_snapshot ---

// ConfirmFXSnapshotRequest persists an immutable fx_rate_snapshot from a staged
// v06 FX draft after verifying and burning a single-use confirmation_token.
type ConfirmFXSnapshotRequest struct {
	FXDraftID         string `json:"fx_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
	ActorType         string `json:"actor_type,omitempty"`
	ActorID           string `json:"actor_id,omitempty"`
	Entrypoint        string `json:"entrypoint,omitempty"`
	TraceID           string `json:"trace_id,omitempty"`
}

// ConfirmFXSnapshotResult is returned by ConfirmFXSnapshot.
type ConfirmFXSnapshotResult struct {
	FXDraftID     string               `json:"fx_draft_id"`
	SnapshotID    string               `json:"snapshot_id"`
	Snapshot      model.FXRateSnapshot `json:"snapshot"`
	TokenID       string               `json:"token_id"`
	ConfirmedBy   string               `json:"confirmed_by"`
	AuditID       string               `json:"audit_id"`
	BeforeHash    string               `json:"before_hash,omitempty"`
	AfterHash     string               `json:"after_hash"`
	PrevEventHash string               `json:"prev_event_hash,omitempty"`
	EventHash     string               `json:"event_hash"`
	ChangeID      string               `json:"change_id"`
	ChangeSeq     int64                `json:"change_seq"`
	OccurredAt    string               `json:"occurred_at"`
}

// ConfirmFXSnapshot inserts an immutable fx_rate_snapshot from a staged fx_snapshot
// draft after verifying and burning a single-use human confirmation_token.
func (a *App) ConfirmFXSnapshot(ctx context.Context, req ConfirmFXSnapshotRequest) (ConfirmFXSnapshotResult, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmFXSnapshotResult{}, err
	}
	draftID := strings.TrimSpace(req.FXDraftID)
	if strings.TrimSpace(req.ConfirmationToken) == "" {
		return ConfirmFXSnapshotResult{}, requireConfirmationError(ActionConfirmFXSnapshot, draftID, req.ExpectedRevision)
	}
	if draftID == "" {
		return ConfirmFXSnapshotResult{}, NewError(CodeInvalidArgument, false, "fx_draft_id 必填").WithDetail("field", "fx_draft_id")
	}
	if req.ExpectedRevision <= 0 {
		return ConfirmFXSnapshotResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ConfirmFXSnapshotResult{}, err
	}
	reqReason := strings.TrimSpace(req.Reason)

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out ConfirmFXSnapshotResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if err := EnsureV06WorkflowDraftsTx(ctx, tx); err != nil {
			return err
		}
		if err := checkTokenNotReusedOrInvalidTx(ctx, tx, req.ConfirmationToken, ActionConfirmFXSnapshot, draftID, req.ExpectedRevision, now); err != nil {
			return err
		}

		draft, err := loadV06WorkflowDraftTx(ctx, tx, draftID, v06DraftKindFX)
		if err != nil {
			return err
		}
		if draft.State != "pending" {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("汇率快照草稿 %s 当前状态为 %s，无法确认", draftID, draft.State)).WithDetail("fx_draft_id", draftID)
		}

		summaryHash := HashSnapshot(struct {
			DraftID     string `json:"draft_id"`
			TargetID    string `json:"target_id"`
			PayloadJSON string `json:"payload_json"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON})

		tok, err := verifyConfirmationTokenTx(ctx, tx, req.ConfirmationToken, ActionConfirmFXSnapshot, draftID, req.ExpectedRevision, draft.BaseRevision, summaryHash, now)
		if err != nil {
			return err
		}

		var payload v06FXDraftPayload
		if err := json.Unmarshal([]byte(draft.PayloadJSON), &payload); err != nil {
			return err
		}
		baseCurrency, err := validateSupportedCurrency("base_currency", payload.BaseCurrency)
		if err != nil {
			return err
		}
		quoteCurrency, err := validateSupportedCurrency("quote_currency", payload.QuoteCurrency)
		if err != nil {
			return err
		}
		if baseCurrency == quoteCurrency {
			return NewError(CodeInvalidArgument, false, "base_currency 与 quote_currency 不能相同").WithDetail("field", "quote_currency")
		}
		if payload.RateNum <= 0 || payload.RateDen <= 0 || payload.StaleAfterSeconds <= 0 || strings.TrimSpace(payload.RateRef) == "" {
			return NewError(CodeInvalidArgument, false, "汇率草稿载荷无效").WithDetail("fx_draft_id", draftID)
		}
		rateTSRaw := strings.TrimSpace(payload.RateTimestamp)
		parsedRateTS, err := time.Parse(time.RFC3339Nano, rateTSRaw)
		if err != nil {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("rate_timestamp 必须是 RFC3339 时间: %q", payload.RateTimestamp)).WithDetail("field", "rate_timestamp")
		}

		reason := reqReason
		if reason == "" {
			reason = strings.TrimSpace(payload.Reason)
		}

		snapshotID := "fx_" + model.NewRequestID()
		snap := model.FXRateSnapshot{
			SnapshotID:           snapshotID,
			BaseCurrency:         baseCurrency,
			QuoteCurrency:        quoteCurrency,
			RateNum:              payload.RateNum,
			RateDen:              payload.RateDen,
			RateRef:              strings.TrimSpace(payload.RateRef),
			RateTimestamp:        rateTSRaw,
			RateTimestampEpochMS: parsedRateTS.UnixMilli(),
			StaleAfterSeconds:    payload.StaleAfterSeconds,
			RoundingMode:         "half_away_from_zero",
			ConfirmedBy:          tok.IssuedBy,
			CreatedAt:            nowStr,
		}

		auditKey := "confirm:" + tok.TokenID
		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionFXConfirmSnapshot,
			PermissionUsed:   "C",
			ResourceRefs:     []string{snapshotID, draftID, baseCurrency + "/" + quoteCurrency},
			EvidenceRefs:     []string{draft.AuditID, tok.TokenID},
			IdempotencyKey:   auditKey,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       "",
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		snap.AuditID = auditEntry.AuditID
		if err := store.InsertFXSnapshotTx(ctx, tx, snap); err != nil {
			return err
		}

		changePayload := struct {
			FXDraftID   string               `json:"fx_draft_id"`
			After       model.FXRateSnapshot `json:"after"`
			Reason      string               `json:"reason,omitempty"`
			TokenID     string               `json:"token_id"`
			ConfirmedBy string               `json:"confirmed_by"`
		}{FXDraftID: draftID, After: snap, Reason: reason, TokenID: tok.TokenID, ConfirmedBy: tok.IssuedBy}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "fx_rate_snapshot", snapshotID, "create", 1, changePayload, auditEntry.AuditID, auditKey, actor, nowStr)
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE v06_workflow_drafts
			SET state = 'applied', applied_audit_id = ?, updated_at = ?
			WHERE draft_id = ? AND state = 'pending'`,
			auditEntry.AuditID, nowStr, draftID,
		); err != nil {
			return err
		}

		if err := consumeConfirmationTokenTx(ctx, tx, tok.TokenID, auditEntry.AuditID, nowStr); err != nil {
			return err
		}

		out = ConfirmFXSnapshotResult{
			FXDraftID:     draftID,
			SnapshotID:    snapshotID,
			Snapshot:      snap,
			TokenID:       tok.TokenID,
			ConfirmedBy:   tok.IssuedBy,
			AuditID:       auditEntry.AuditID,
			BeforeHash:    auditEntry.BeforeHash,
			AfterHash:     auditEntry.AfterHash,
			PrevEventHash: auditEntry.PrevEventHash,
			EventHash:     auditEntry.EventHash,
			ChangeID:      changeID,
			ChangeSeq:     changeSeq,
			OccurredAt:    nowStr,
		}
		return nil
	})
	if err != nil {
		return ConfirmFXSnapshotResult{}, MapError(err)
	}
	return out, nil
}
