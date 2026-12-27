package app

import (
	"context"
	"database/sql"
	"strings"

	"yunshu/internal/model"
)

// ActionEntryRecordConfirm is only used as an idempotency namespace. The audit
// actions stay entry.record and entry.confirm (design §3.2.2).
const ActionEntryRecordConfirm = "entry.record_confirm"

// directConfirmPolicy is the machine-readable policy detail attached to every
// direct-confirm permission denial.
const directConfirmPolicy = "direct_confirm_user_only"

// directConfirmPendingReason is the transient pending_reason used for the
// intermediate pending revision inside the same transaction.
const directConfirmPendingReason = "missing_evidence"

// RecordConfirmResult is the durable receipt of 「保存并直接确认」.
type RecordConfirmResult struct {
	EntryID          string        `json:"entry_id"` // 与 WriteResult.entry_id 同名，便于前端复用
	Status           string        `json:"status"`   // 恒为 "confirmed"
	Revision         int           `json:"revision"` // 无结算时为 2
	IdempotentReplay bool          `json:"idempotent_replay"`
	TraceID          string        `json:"trace_id"` // 两条审计事件共享
	Entry            EntrySnapshot `json:"entry"`    // 最终确认态快照
	Record           WriteResult   `json:"record"`   // entry.record 回执（pending，rev 1）
	Confirm          WriteResult   `json:"confirm"`  // entry.confirm 回执（confirmed，rev 2）
}

// directConfirmAllowed is the domain-layer fallback gate (design §3.2.5): only a
// real user acting from a local or web entrypoint may skip the review queue.
// CSV/bank import, MCP, schedulers, and external agents must stay pending.
func directConfirmAllowed(act resolvedActor) bool {
	if act.Type != "user" {
		return false
	}
	switch act.Entrypoint {
	case "ui", "webview", "native", "cli":
		return true
	}
	return false // mcp / import / scheduler
}

func directConfirmDeniedError() error {
	return NewError(CodePermissionDenied, false,
		"外部 Agent / MCP / 导入渠道必须先入待确认队列，不可直接确认入账").
		WithDetail("field", "entrypoint").WithDetail("policy", directConfirmPolicy)
}

// recordConfirmInputHash mirrors RecordEntry's inputHash struct exactly but
// switches the action to the entry.record_confirm namespace and appends the
// always-true confirm flag (design §3.2.2).
func recordConfirmInputHash(n normalizedRecordInput) string {
	return HashSnapshot(struct {
		Action        string                `json:"action"`
		ActorType     string                `json:"actor_type"`
		ActorID       string                `json:"actor_id"`
		Entrypoint    string                `json:"entrypoint"`
		OccurredAt    string                `json:"occurred_at"`
		AmountMinor   int64                 `json:"amount_minor"`
		Currency      string                `json:"currency"`
		Direction     string                `json:"direction"`
		IsRefund      bool                  `json:"is_refund"`
		AccountID     string                `json:"account_id"`
		CategoryID    *string               `json:"category_id"`
		MerchantName  *string               `json:"merchant_name"`
		Note          *string               `json:"note"`
		PendingReason string                `json:"pending_reason"`
		ExternalRef   *string               `json:"external_ref"`
		Reason        string                `json:"reason"`
		EvidenceRefs  []string              `json:"evidence_refs"`
		Settlement    *EntrySettlementInput `json:"settlement,omitempty"`
		Confirm       bool                  `json:"confirm"`
	}{ActionEntryRecordConfirm, n.actor.Type, n.actor.ID, n.actor.Entrypoint, n.occurredAtRaw, n.amountMinor, n.currency, n.direction, n.isRefund, n.accountID, n.categoryID, n.merchantName, n.note, n.pendingReason, n.externalRef, n.reason, n.evidenceRefs, n.settlement, true})
}

// markRecordConfirmReplay flags the outer receipt and both inner receipts as
// idempotent replays (design §3.2.10 P3).
func markRecordConfirmReplay(r *RecordConfirmResult) {
	r.IdempotentReplay = true
	r.Record.IdempotentReplay = true
	r.Confirm.IdempotentReplay = true
}

// RecordAndConfirmEntry atomically performs entry.record → [entry.settlement_record] → entry.confirm
// inside a single SQLite transaction, so a 「保存并直接确认」 entry is confirmed
// immediately without ever violating the audit hash chain (design §3.2).
//
// Both audit events share one TraceID generated before the transaction starts.
// The idempotency namespace is ActionEntryRecordConfirm only; the inner record
// and confirm steps never write entry.record / entry.confirm idempotency rows.
//
// This API is for local user actions (desktop, native app, PWA, local CLI) and
// structured quick-capture with the capture:confirm token. MCP, imports, and
// external agents are rejected by the domain gate and must stay pending.
func (a *App) RecordAndConfirmEntry(ctx context.Context, req WriteRequest) (RecordConfirmResult, error) {
	if err := a.requireStore(); err != nil {
		return RecordConfirmResult{}, err
	}
	// Design §3.2.2 input validation: status may only be empty or "confirmed",
	// and pending_reason must be empty (the transient pending reason is fixed).
	if status := strings.TrimSpace(req.Status); status != "" && status != "confirmed" {
		return RecordConfirmResult{}, NewError(CodeInvalidArgument, false, "「保存并直接确认」的 status 只能为空或 confirmed").WithDetail("field", "status")
	}
	if pendingReason := strings.TrimSpace(req.PendingReason); pendingReason != "" {
		return RecordConfirmResult{}, NewError(CodeInvalidArgument, false, "「保存并直接确认」不支持 pending_reason，内部短暂待确认固定使用 missing_evidence").WithDetail("field", "pending_reason")
	}
	n, err := a.normalizeRecordInput(req, true)
	if err != nil {
		return RecordConfirmResult{}, err
	}
	if !directConfirmAllowed(n.actor) {
		return RecordConfirmResult{}, directConfirmDeniedError()
	}
	n.pendingReason = directConfirmPendingReason
	// One TraceID generated before the transaction so both audit events share it.
	if n.actor.TraceID == "" {
		n.actor.TraceID = "trace_" + model.NewRequestID()
	}
	inputHash := recordConfirmInputHash(n)

	return runIdempotentTx(ctx, a, ActionEntryRecordConfirm, n.key, n.actor, inputHash, n.nowStr,
		markRecordConfirmReplay,
		func(tx *sql.Tx) (RecordConfirmResult, error) {
			// Cross-namespace dedupe: the same key must not already own a plain
			// entry.record row (design §3.2.4).
			if err := rejectForeignIdempotencyKey(ctx, tx, n.key, ActionEntryRecord); err != nil {
				return RecordConfirmResult{}, err
			}
			record, err := a.recordEntryTx(ctx, tx, n)
			if err != nil {
				return RecordConfirmResult{}, err
			}
			// The freshly written entry is at revision 1; confirming it pins
			// expected_revision=1 exactly as the two-step flow would.
			confirm, err := a.confirmEntryTx(ctx, tx, n.preparedWrite, record.EntryID, n.key+"#confirm", nil, 1, n.reason, n.evidenceRefs)
			if err != nil {
				return RecordConfirmResult{}, err
			}
			entry, err := loadEntrySnapshot(ctx, tx, record.EntryID)
			if err != nil {
				return RecordConfirmResult{}, err
			}
			return RecordConfirmResult{
				EntryID:  entry.EntryID,
				Status:   entry.Status,
				Revision: entry.Revision,
				TraceID:  n.actor.TraceID,
				Entry:    entry,
				Record:   record,
				Confirm:  confirm,
			}, nil
		})
}
