package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// The use cases behind the yunshu.* MCP workflow tools (spec/agent-api.md)
// are split by domain:
//
//	mcp_workflows_ledger.go        ledger.confirm, ledger.reverse
//	mcp_workflows_subscription.go  subscriptions.draft_change, confirm_change
//	mcp_workflows_anomaly.go       anomalies.list, triage_draft, confirm_triage
//	mcp_workflows_amortization.go  amortization.preview, draft_apply, confirm_apply
//	mcp_workflows_investment.go    investments.positions, reconcile_draft, confirm_reconcile
//	mcp_workflows_v06.go           reimbursement.confirm_settlement, fx.confirm_snapshot
//
// This file holds the audit action names and the helpers the workflows share.

const (
	ActionEntryReverse               = "entry.reverse"
	ActionSubscriptionDraftChange    = "subscription.draft_change"
	ActionSubscriptionConfirmChange  = "subscription.confirm_change"
	ActionAnomalyTriageDraft         = "anomaly.triage_draft"
	ActionAnomalyConfirmTriage       = "anomaly.confirm_triage"
	ActionAmortizationDraftApply     = "amortization.draft_apply"
	ActionAmortizationConfirmApply   = "amortization.confirm_apply"
	ActionInvestmentReconcileDraft   = "investment.reconcile_draft"
	ActionInvestmentConfirmReconcile = "investment.confirm_reconcile"
)

// checkTokenNotReusedOrInvalidTx rejects consumed/expired/unknown/mismatched
// tokens up front before business-state errors could mask token reuse.
func checkTokenNotReusedOrInvalidTx(ctx context.Context, tx *sql.Tx, plainToken, action, targetID string, expectedRevision int, now time.Time) error {
	tok := strings.TrimSpace(plainToken)
	if tok == "" {
		return requireConfirmationError(action, targetID, expectedRevision)
	}
	computedHash := hashSecretToken(tok)
	var tokenID, storedAction, storedTarget string
	var expiresAtMS int64
	var consumedAt sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT token_id, action, target_id, expires_at_ms, consumed_at
		FROM app_confirmation_tokens
		WHERE token_hash = ?`, computedHash,
	).Scan(&tokenID, &storedAction, &storedTarget, &expiresAtMS, &consumedAt)
	if errors.Is(err, sql.ErrNoRows) {
		info := BuildConfirmationEntryInfo(action, targetID, expectedRevision)
		return NewError(CodeAuthInvalidToken, false, fmt.Sprintf("confirmation_token 无效，请重新前往 %s 获取一次性确认令牌", info.UIURI)).
			WithDetail("confirm_ui_uri", info.UIURI).
			WithDetail("confirm_cli", info.CLICommand)
	}
	if err != nil {
		return err
	}
	if consumedAt.Valid {
		info := BuildConfirmationEntryInfo(action, targetID, expectedRevision)
		return NewError(CodeAuthInvalidToken, false, fmt.Sprintf("confirmation_token 已被使用（一次性令牌用后即废），请重新前往 %s 获取新令牌", info.UIURI)).
			WithDetail("token_id", tokenID).
			WithDetail("confirm_ui_uri", info.UIURI)
	}
	if now.UnixMilli() >= expiresAtMS {
		info := BuildConfirmationEntryInfo(action, targetID, expectedRevision)
		return NewError(CodeAuthInvalidToken, false, fmt.Sprintf("confirmation_token 已过期，请重新前往 %s 获取新令牌", info.UIURI)).
			WithDetail("token_id", tokenID).
			WithDetail("confirm_ui_uri", info.UIURI)
	}
	if storedAction != action || storedTarget != targetID {
		return NewError(CodeAuthInvalidToken, false, fmt.Sprintf("confirmation_token 绑定对象不匹配（令牌绑定 %s/%s，请求 %s/%s）", storedAction, storedTarget, action, targetID)).
			WithDetail("token_id", tokenID)
	}
	return nil
}

// GetWorkflowDraftTarget returns the target entity ID and kind for a staged workflow draft
// (used by MCP policy enforcement to verify ResourceScope before dispatch).
func (a *App) GetWorkflowDraftTarget(ctx context.Context, draftID, expectedKind string) (string, error) {
	if err := a.requireStore(); err != nil {
		return "", err
	}
	var targetID string
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='app_workflow_drafts')`).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到草稿 %s", draftID)).WithDetail("draft_id", draftID)
		}
		r, err := loadWorkflowDraftTx(ctx, tx, draftID, expectedKind)
		if err != nil {
			return err
		}
		targetID = r.TargetID
		return nil
	})
	if err != nil {
		return "", MapError(err)
	}
	return targetID, nil
}
