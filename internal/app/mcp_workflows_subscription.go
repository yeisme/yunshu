package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

// --- D-level & C-level: subscriptions.draft_change / confirm_change ---

// SubscriptionChangeDraftRequest proposes a staged subscription change without
// mutating the active subscriptions table.
type SubscriptionChangeDraftRequest struct {
	SubscriptionID string `json:"subscription_id"`
	Operation      string `json:"operation"` // pause|cancel|change_plan|record_price
	EffectiveAt    string `json:"effective_at"`
	Reason         string `json:"reason"`
	IdempotencyKey string `json:"idempotency_key"`

	// Optional operation-specific fields.
	PlanName      *string `json:"plan_name,omitempty"`
	PriceMinor    *int64  `json:"price_minor,omitempty"`
	BillingPeriod string  `json:"billing_period,omitempty"`
	PendingEnd    *bool   `json:"pending_end,omitempty"`

	ActorType  string `json:"actor_type,omitempty"`
	ActorID    string `json:"actor_id,omitempty"`
	Entrypoint string `json:"entrypoint,omitempty"`
	TraceID    string `json:"trace_id,omitempty"`
}

// SubscriptionChangeImpact summarizes what will change when confirmed.
type SubscriptionChangeImpact struct {
	Operation        string `json:"operation"`
	EffectiveAt      string `json:"effective_at"`
	LifecycleBefore  string `json:"lifecycle_before"`
	LifecycleAfter   string `json:"lifecycle_after"`
	PriceBeforeMinor *int64 `json:"price_before_minor"`
	PriceAfterMinor  *int64 `json:"price_after_minor"`
	PriceDeltaMinor  *int64 `json:"price_delta_minor"`
	Currency         string `json:"currency"`
	HistoryPreserved bool   `json:"history_preserved"`
}

// SubscriptionChangeDraftResult is returned by DraftSubscriptionChange.
type SubscriptionChangeDraftResult struct {
	ChangeDraftID    string                   `json:"change_draft_id"`
	SubscriptionID   string                   `json:"subscription_id"`
	ExpectedRevision int                      `json:"expected_revision"`
	Before           SubscriptionSnapshot     `json:"before"`
	After            SubscriptionSnapshot     `json:"after"`
	Impact           SubscriptionChangeImpact `json:"impact"`
	AuditID          string                   `json:"audit_id"`
	AfterHash        string                   `json:"after_hash"`
	EventHash        string                   `json:"event_hash"`
	OccurredAt       string                   `json:"occurred_at"`
	IdempotentReplay bool                     `json:"idempotent_replay"`
}

// SubscriptionLifecycleEvent records an immutable historical subscription state transition.
type SubscriptionLifecycleEvent struct {
	EventID        string               `json:"event_id"`
	SubscriptionID string               `json:"subscription_id"`
	ChangeDraftID  string               `json:"change_draft_id"`
	Operation      string               `json:"operation"`
	EffectiveAt    string               `json:"effective_at"`
	Reason         string               `json:"reason"`
	Before         SubscriptionSnapshot `json:"before"`
	After          SubscriptionSnapshot `json:"after"`
	RevisionBefore int                  `json:"revision_before"`
	RevisionAfter  int                  `json:"revision_after"`
	AuditID        string               `json:"audit_id"`
	OccurredAt     string               `json:"occurred_at"`
}

// ConfirmSubscriptionChangeRequest applies a staged subscription change draft
// using a single-use confirmation_token and expected_revision.
type ConfirmSubscriptionChangeRequest struct {
	ChangeDraftID     string `json:"change_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	ActorType         string `json:"actor_type,omitempty"`
	ActorID           string `json:"actor_id,omitempty"`
	Entrypoint        string `json:"entrypoint,omitempty"`
	TraceID           string `json:"trace_id,omitempty"`
}

// ConfirmSubscriptionChangeResult is returned by ConfirmSubscriptionChange.
type ConfirmSubscriptionChangeResult struct {
	SubscriptionID string                     `json:"subscription_id"`
	LifecycleEvent SubscriptionLifecycleEvent `json:"lifecycle_event"`
	Revision       int                        `json:"revision"`
	TokenID        string                     `json:"token_id"`
	ConfirmedBy    string                     `json:"confirmed_by"`
	AuditID        string                     `json:"audit_id"`
	BeforeHash     string                     `json:"before_hash"`
	AfterHash      string                     `json:"after_hash"`
	PrevEventHash  string                     `json:"prev_event_hash,omitempty"`
	EventHash      string                     `json:"event_hash"`
	ChangeID       string                     `json:"change_id"`
	ChangeSeq      int64                      `json:"change_seq"`
	OccurredAt     string                     `json:"occurred_at"`
}

type subChangeStoredPayload struct {
	Operation     string  `json:"operation"`
	EffectiveAt   string  `json:"effective_at"`
	Reason        string  `json:"reason"`
	PlanName      *string `json:"plan_name,omitempty"`
	PriceMinor    *int64  `json:"price_minor,omitempty"`
	BillingPeriod string  `json:"billing_period,omitempty"`
	PendingEnd    *bool   `json:"pending_end,omitempty"`
}

func computeSubscriptionAfter(before SubscriptionSnapshot, p subChangeStoredPayload, now time.Time) (SubscriptionSnapshot, SubscriptionChangeImpact, error) {
	if before.LifecycleStatus == "ended" {
		return SubscriptionSnapshot{}, SubscriptionChangeImpact{}, NewError(CodeInvalidArgument, false, "已退订结束的订阅不可再发起变更").WithDetail("subscription_id", before.SubscriptionID)
	}
	after := before
	switch p.Operation {
	case "pause":
		if before.LifecycleStatus != "trial" && before.LifecycleStatus != "active" {
			return SubscriptionSnapshot{}, SubscriptionChangeImpact{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("当前状态 %s 不可暂停", before.LifecycleStatus)).WithDetail("subscription_id", before.SubscriptionID)
		}
		after.LifecycleStatus = "suspected_stopped"
		after.NextRenewalAt = nil
	case "cancel":
		pendingEnd := false
		if p.PendingEnd != nil {
			pendingEnd = *p.PendingEnd
		} else if effT, err := time.Parse(time.RFC3339Nano, p.EffectiveAt); err == nil && effT.After(now) {
			pendingEnd = true
		}
		if pendingEnd {
			if before.LifecycleStatus == "cancelled_pending_end" {
				return SubscriptionSnapshot{}, SubscriptionChangeImpact{}, NewError(CodeInvalidArgument, false, "订阅已处于待到期退订状态").WithDetail("subscription_id", before.SubscriptionID)
			}
			after.LifecycleStatus = "cancelled_pending_end"
			eff := p.EffectiveAt
			after.NextRenewalAt = &eff
		} else {
			after.LifecycleStatus = "ended"
			after.NextRenewalAt = nil
		}
	case "change_plan":
		if p.PlanName == nil && p.PriceMinor == nil && p.BillingPeriod == "" {
			return SubscriptionSnapshot{}, SubscriptionChangeImpact{}, NewError(CodeInvalidArgument, false, "change_plan 至少需提供 plan_name、price_minor 或 billing_period 之一").WithDetail("field", "plan_name")
		}
		if p.PlanName != nil {
			after.PlanName = trimOptionalString(p.PlanName)
		}
		if p.PriceMinor != nil {
			v := *p.PriceMinor
			after.PriceMinor = &v
		}
		if p.BillingPeriod != "" {
			after.BillingPeriod = p.BillingPeriod
		}
	case "record_price":
		if p.PriceMinor == nil {
			return SubscriptionSnapshot{}, SubscriptionChangeImpact{}, NewError(CodeInvalidArgument, false, "record_price 必须提供非负整数 price_minor（分）").WithDetail("field", "price_minor")
		}
		v := *p.PriceMinor
		after.PriceMinor = &v
	default:
		return SubscriptionSnapshot{}, SubscriptionChangeImpact{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的订阅变更操作: %q（可选 pause|cancel|change_plan|record_price）", p.Operation)).WithDetail("field", "operation")
	}

	var delta *int64
	if before.PriceMinor != nil && after.PriceMinor != nil {
		d := *after.PriceMinor - *before.PriceMinor
		delta = &d
	}
	impact := SubscriptionChangeImpact{
		Operation:        p.Operation,
		EffectiveAt:      p.EffectiveAt,
		LifecycleBefore:  before.LifecycleStatus,
		LifecycleAfter:   after.LifecycleStatus,
		PriceBeforeMinor: before.PriceMinor,
		PriceAfterMinor:  after.PriceMinor,
		PriceDeltaMinor:  delta,
		Currency:         before.Currency,
		HistoryPreserved: true,
	}
	return after, impact, nil
}

// DraftSubscriptionChange creates a D-level staged change draft for a subscription.
func (a *App) DraftSubscriptionChange(ctx context.Context, req SubscriptionChangeDraftRequest) (SubscriptionChangeDraftResult, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionChangeDraftResult{}, err
	}
	subID := strings.TrimSpace(req.SubscriptionID)
	if subID == "" {
		return SubscriptionChangeDraftResult{}, NewError(CodeInvalidArgument, false, "subscription_id 必填").WithDetail("field", "subscription_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return SubscriptionChangeDraftResult{}, err
	}
	op := strings.ToLower(strings.TrimSpace(req.Operation))
	switch op {
	case "pause", "cancel", "change_plan", "record_price":
	default:
		return SubscriptionChangeDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的订阅变更操作: %q（可选 pause|cancel|change_plan|record_price）", req.Operation)).WithDetail("field", "operation")
	}
	effRaw := strings.TrimSpace(req.EffectiveAt)
	if effRaw == "" {
		return SubscriptionChangeDraftResult{}, NewError(CodeInvalidArgument, false, "effective_at 必填（RFC 3339 或 YYYY-MM-DD）").WithDetail("field", "effective_at")
	}
	effPtr, err := parseOptionalTimestamp("effective_at", &effRaw)
	if err != nil || effPtr == nil {
		return SubscriptionChangeDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("effective_at 格式无效: %q", req.EffectiveAt)).WithDetail("field", "effective_at")
	}
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		return SubscriptionChangeDraftResult{}, NewError(CodeInvalidArgument, false, "订阅变更草稿必须提供 reason").WithDetail("field", "reason")
	}
	if req.PriceMinor != nil && *req.PriceMinor < 0 {
		return SubscriptionChangeDraftResult{}, NewError(CodeInvalidArgument, false, "price_minor 不能为负数").WithDetail("field", "price_minor")
	}
	period := strings.ToLower(strings.TrimSpace(req.BillingPeriod))
	if period != "" && !validBillingPeriod(period) {
		return SubscriptionChangeDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的计费周期: %q", req.BillingPeriod)).WithDetail("field", "billing_period")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return SubscriptionChangeDraftResult{}, err
	}

	payload := subChangeStoredPayload{
		Operation:     op,
		EffectiveAt:   *effPtr,
		Reason:        reason,
		PlanName:      trimOptionalString(req.PlanName),
		PriceMinor:    req.PriceMinor,
		BillingPeriod: period,
		PendingEnd:    req.PendingEnd,
	}
	inputHash := HashSnapshot(struct {
		Action         string                 `json:"action"`
		SubscriptionID string                 `json:"subscription_id"`
		ActorType      string                 `json:"actor_type"`
		ActorID        string                 `json:"actor_id"`
		Entrypoint     string                 `json:"entrypoint"`
		Payload        subChangeStoredPayload `json:"payload"`
	}{Action: ActionSubscriptionDraftChange, SubscriptionID: subID, ActorType: actor.Type, ActorID: actor.ID, Entrypoint: actor.Entrypoint, Payload: payload})

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out SubscriptionChangeDraftResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if saved, hit, err := lookupIdempotency[SubscriptionChangeDraftResult](ctx, tx, ActionSubscriptionDraftChange, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			out = saved
			return nil
		}

		before, err := loadSubscriptionSnapshot(ctx, tx, subID)
		if err != nil {
			return err
		}
		after, impact, err := computeSubscriptionAfter(before, payload, now)
		if err != nil {
			return err
		}
		if err := checkDuplicateSubscriptionPlan(ctx, tx, after.SourceID, after.MerchantName, after.PlanName, subID); err != nil {
			return err
		}

		draftID := "subchg_" + model.NewRequestID()
		payloadBytes, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		previewBytes, err := json.Marshal(struct {
			Before SubscriptionSnapshot     `json:"before"`
			After  SubscriptionSnapshot     `json:"after"`
			Impact SubscriptionChangeImpact `json:"impact"`
		}{Before: before, After: after, Impact: impact})
		if err != nil {
			return err
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionSubscriptionDraftChange,
			PermissionUsed:   "D",
			ResourceRefs:     []string{subID, draftID},
			EvidenceRefs:     []string{before.SourceID},
			IdempotencyKey:   key,
			ExpectedRevision: before.Revision,
			BeforeHash:       HashSnapshot(before),
			AfterHash:        HashSnapshot(after),
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_workflow_drafts(
				draft_id, kind, target_id, base_revision, state, idempotency_key,
				actor_type, actor_id, entrypoint, payload_json, preview_json,
				audit_id, applied_audit_id, created_at, updated_at
			) VALUES (?, 'subscription_change', ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
			draftID, subID, before.Revision, key,
			actor.Type, actor.ID, actor.Entrypoint, string(payloadBytes), string(previewBytes),
			auditEntry.AuditID, nowStr, nowStr,
		); err != nil {
			return err
		}

		out = SubscriptionChangeDraftResult{
			ChangeDraftID:    draftID,
			SubscriptionID:   subID,
			ExpectedRevision: before.Revision,
			Before:           before,
			After:            after,
			Impact:           impact,
			AuditID:          auditEntry.AuditID,
			AfterHash:        auditEntry.AfterHash,
			EventHash:        auditEntry.EventHash,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
		}
		return saveIdempotency(ctx, tx, ActionSubscriptionDraftChange, key, actor, inputHash, out, nowStr)
	})
	if err != nil {
		return SubscriptionChangeDraftResult{}, MapError(err)
	}
	return out, nil
}

// ConfirmSubscriptionChange executes a staged subscription change draft after
// verifying and burning a one-time human confirmation_token, appending an
// immutable lifecycle event without deleting or overwriting history.
func (a *App) ConfirmSubscriptionChange(ctx context.Context, req ConfirmSubscriptionChangeRequest) (ConfirmSubscriptionChangeResult, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmSubscriptionChangeResult{}, err
	}
	draftID := strings.TrimSpace(req.ChangeDraftID)
	if strings.TrimSpace(req.ConfirmationToken) == "" {
		return ConfirmSubscriptionChangeResult{}, requireConfirmationError(ActionConfirmSubscriptionChange, draftID, req.ExpectedRevision)
	}
	if draftID == "" {
		return ConfirmSubscriptionChangeResult{}, NewError(CodeInvalidArgument, false, "change_draft_id 必填").WithDetail("field", "change_draft_id")
	}
	if req.ExpectedRevision <= 0 {
		return ConfirmSubscriptionChangeResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ConfirmSubscriptionChangeResult{}, err
	}

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out ConfirmSubscriptionChangeResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if err := checkTokenNotReusedOrInvalidTx(ctx, tx, req.ConfirmationToken, ActionConfirmSubscriptionChange, draftID, req.ExpectedRevision, now); err != nil {
			return err
		}

		draft, err := loadWorkflowDraftTx(ctx, tx, draftID, "subscription_change")
		if err != nil {
			return err
		}
		if draft.State != "pending" {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("订阅变更草稿 %s 当前状态为 %s，无法确认", draftID, draft.State)).WithDetail("change_draft_id", draftID)
		}

		before, err := loadSubscriptionSnapshot(ctx, tx, draft.TargetID)
		if err != nil {
			return err
		}
		if before.Revision != draft.BaseRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("订阅 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", draft.TargetID, draft.BaseRevision, before.Revision)).
				WithDetail("subscription_id", draft.TargetID)
		}

		summaryHash := HashSnapshot(struct {
			DraftID      string               `json:"draft_id"`
			TargetID     string               `json:"target_id"`
			PayloadJSON  string               `json:"payload_json"`
			Subscription SubscriptionSnapshot `json:"subscription"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, Subscription: before})

		tok, err := verifyConfirmationTokenTx(ctx, tx, req.ConfirmationToken, ActionConfirmSubscriptionChange, draftID, req.ExpectedRevision, before.Revision, summaryHash, now)
		if err != nil {
			return err
		}

		var payload subChangeStoredPayload
		if err := json.Unmarshal([]byte(draft.PayloadJSON), &payload); err != nil {
			return err
		}
		after, _, err := computeSubscriptionAfter(before, payload, now)
		if err != nil {
			return err
		}
		if err := checkDuplicateSubscriptionPlan(ctx, tx, after.SourceID, after.MerchantName, after.PlanName, before.SubscriptionID); err != nil {
			return err
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. Apply state transition via CAS (NEVER DELETE).
		res, err := tx.ExecContext(ctx, `
			UPDATE subscriptions
			SET plan_name = ?, price_minor = ?, billing_period = ?, next_renewal_at = ?,
			    lifecycle_status = ?, revision = revision + 1
			WHERE subscription_id = ? AND revision = ?`,
			nullableStr(after.PlanName), nullableInt64(after.PriceMinor), after.BillingPeriod, nullableStr(after.NextRenewalAt),
			after.LifecycleStatus, before.SubscriptionID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发变更订阅导致版本冲突").WithDetail("subscription_id", before.SubscriptionID)
		}

		// 2. Hash-chained audit event.
		auditKey := "confirm:" + tok.TokenID
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionSubscriptionConfirmChange,
			PermissionUsed:   "C",
			ResourceRefs:     []string{before.SubscriptionID, draftID},
			EvidenceRefs:     []string{draft.AuditID, tok.TokenID},
			IdempotencyKey:   auditKey,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Append immutable lifecycle history event (history never overwritten or deleted).
		eventID := "subevt_" + model.NewRequestID()
		beforeJSON, err := json.Marshal(before)
		if err != nil {
			return err
		}
		afterJSON, err := json.Marshal(after)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO subscription_lifecycle_events(
				event_id, subscription_id, change_draft_id, operation, effective_at, reason,
				before_json, after_json, revision_before, revision_after, audit_id, occurred_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			eventID, before.SubscriptionID, draftID, payload.Operation, payload.EffectiveAt, payload.Reason,
			string(beforeJSON), string(afterJSON), before.Revision, after.Revision, auditEntry.AuditID, nowStr,
		); err != nil {
			return err
		}

		// 4. Mark draft applied & append changelog.
		if _, err := tx.ExecContext(ctx, `
			UPDATE app_workflow_drafts
			SET state = 'applied', applied_audit_id = ?, updated_at = ?
			WHERE draft_id = ? AND state = 'pending'`,
			auditEntry.AuditID, nowStr, draftID,
		); err != nil {
			return err
		}

		changelogOp := "status_change"
		if payload.Operation == "change_plan" || payload.Operation == "record_price" {
			changelogOp = "update"
		}
		changePayload := struct {
			EventID       string               `json:"event_id"`
			ChangeDraftID string               `json:"change_draft_id"`
			Operation     string               `json:"operation"`
			EffectiveAt   string               `json:"effective_at"`
			Before        SubscriptionSnapshot `json:"before"`
			After         SubscriptionSnapshot `json:"after"`
			Reason        string               `json:"reason"`
			TokenID       string               `json:"token_id"`
			ConfirmedBy   string               `json:"confirmed_by"`
		}{
			EventID: eventID, ChangeDraftID: draftID, Operation: payload.Operation,
			EffectiveAt: payload.EffectiveAt, Before: before, After: after,
			Reason: payload.Reason, TokenID: tok.TokenID, ConfirmedBy: tok.IssuedBy,
		}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "subscription", before.SubscriptionID, changelogOp, after.Revision, changePayload, auditEntry.AuditID, auditKey, actor, nowStr)
		if err != nil {
			return err
		}

		// 5. Burn confirmation token atomically.
		if err := consumeConfirmationTokenTx(ctx, tx, tok.TokenID, auditEntry.AuditID, nowStr); err != nil {
			return err
		}

		out = ConfirmSubscriptionChangeResult{
			SubscriptionID: before.SubscriptionID,
			LifecycleEvent: SubscriptionLifecycleEvent{
				EventID:        eventID,
				SubscriptionID: before.SubscriptionID,
				ChangeDraftID:  draftID,
				Operation:      payload.Operation,
				EffectiveAt:    payload.EffectiveAt,
				Reason:         payload.Reason,
				Before:         before,
				After:          after,
				RevisionBefore: before.Revision,
				RevisionAfter:  after.Revision,
				AuditID:        auditEntry.AuditID,
				OccurredAt:     nowStr,
			},
			Revision:      after.Revision,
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
		return ConfirmSubscriptionChangeResult{}, MapError(err)
	}
	return out, nil
}
