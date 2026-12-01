package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
)

const (
	ActionReimbursementCreate     = "reimbursement.claim_create"
	ActionReimbursementAddItem    = "reimbursement.claim_add_item"
	ActionReimbursementRemoveItem = "reimbursement.claim_remove_item"
	ActionReimbursementTransition = "reimbursement.claim_transition"
	ActionReimbursementSettle     = "reimbursement.settlement_record"

	FormulaAggV1        = "agg-v1"
	FormulaAggNetReimbV = "agg-net-reimb-v1"
)

// ReimbursementClaimCreateRequest creates a new draft reimbursement claim.
type ReimbursementClaimCreateRequest struct {
	IdempotencyKey string   `json:"idempotency_key"`
	ActorType      string   `json:"actor_type,omitempty"`
	ActorID        string   `json:"actor_id,omitempty"`
	Entrypoint     string   `json:"entrypoint,omitempty"`
	TraceID        string   `json:"trace_id,omitempty"`
	Reason         string   `json:"reason,omitempty"`
	EvidenceRefs   []string `json:"evidence_refs,omitempty"`

	Title        string  `json:"title"`
	Counterparty *string `json:"counterparty,omitempty"`
	Currency     string  `json:"currency,omitempty"`
}

// ReimbursementItemAddRequest attaches an expense entry slice to a draft claim.
type ReimbursementItemAddRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	EntryID      string  `json:"entry_id"`
	ClaimedMinor int64   `json:"claimed_minor"`
	FXSnapshotID *string `json:"fx_snapshot_id,omitempty"`
}

// ReimbursementItemRemoveRequest tombstones an active item on a draft claim (never physical delete).
type ReimbursementItemRemoveRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	EntryID string `json:"entry_id"`
	AddedAt string `json:"added_at,omitempty"`
}

// ReimbursementTransitionRequest moves a claim through its legal lifecycle states.
type ReimbursementTransitionRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	TargetStatus string  `json:"target_status"` // submitted|rejected|written_off
	SubmittedOn  *string `json:"submitted_on,omitempty"`
}

// ReimbursementSettlementRequest links an incoming settlement entry to an active claim.
type ReimbursementSettlementRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	EntryID      string  `json:"entry_id"`
	SettledMinor int64   `json:"settled_minor"`
	SettledOn    string  `json:"settled_on,omitempty"`
	FXSnapshotID *string `json:"fx_snapshot_id,omitempty"`
}

// ReimbursementClaimItemSnapshot represents a linked claim item (active or tombstoned).
type ReimbursementClaimItemSnapshot struct {
	ClaimID           string  `json:"claim_id"`
	EntryID           string  `json:"entry_id"`
	ClaimedMinor      int64   `json:"claimed_minor"`
	FXSnapshotID      *string `json:"fx_snapshot_id,omitempty"`
	AddedAt           string  `json:"added_at"`
	AuditID           string  `json:"audit_id"`
	RemovedAt         *string `json:"removed_at,omitempty"`
	RemovedAuditID    *string `json:"removed_audit_id,omitempty"`
	EntryCurrency     string  `json:"entry_currency,omitempty"`
	EntryMerchant     *string `json:"entry_merchant,omitempty"`
	EntryBusinessDate string  `json:"entry_business_date,omitempty"`
}

// ReimbursementSettlementSnapshot represents an immutable settlement link.
type ReimbursementSettlementSnapshot struct {
	SettlementID   string  `json:"settlement_id"`
	ClaimID        string  `json:"claim_id"`
	EntryID        string  `json:"entry_id"`
	SettledMinor   int64   `json:"settled_minor"`
	FXSnapshotID   *string `json:"fx_snapshot_id,omitempty"`
	SettledOn      string  `json:"settled_on"`
	AuditID        string  `json:"audit_id"`
	CreatedAt      string  `json:"created_at"`
	EntryDirection string  `json:"entry_direction,omitempty"`
	EntryCurrency  string  `json:"entry_currency,omitempty"`
}

// ReimbursementClaimSnapshot is the authoritative view of a reimbursement claim and its totals.
type ReimbursementClaimSnapshot struct {
	ClaimID        string                            `json:"claim_id"`
	Title          string                            `json:"title"`
	Counterparty   *string                           `json:"counterparty,omitempty"`
	Currency       string                            `json:"currency"`
	Status         string                            `json:"status"`
	SubmittedOn    *string                           `json:"submitted_on,omitempty"`
	Revision       int                               `json:"revision"`
	CreatedAt      string                            `json:"created_at"`
	UpdatedAt      string                            `json:"updated_at"`
	ClaimedMinor   int64                             `json:"claimed_minor"`
	SettledMinor   int64                             `json:"settled_minor"`
	RemainingMinor int64                             `json:"remaining_minor"`
	Items          []ReimbursementClaimItemSnapshot  `json:"items"`
	Settlements    []ReimbursementSettlementSnapshot `json:"settlements"`
}

// ReimbursementWriteResult is the audited, idempotent write receipt for claim mutations.
type ReimbursementWriteResult struct {
	ClaimID          string                     `json:"claim_id"`
	SettlementID     string                     `json:"settlement_id,omitempty"`
	Status           string                     `json:"status"`
	Revision         int                        `json:"revision"`
	AuditID          string                     `json:"audit_id"`
	BeforeHash       string                     `json:"before_hash,omitempty"`
	AfterHash        string                     `json:"after_hash"`
	PrevEventHash    string                     `json:"prev_event_hash,omitempty"`
	EventHash        string                     `json:"event_hash"`
	ChangeID         string                     `json:"change_id"`
	ChangeSeq        int64                      `json:"change_seq"`
	OccurredAt       string                     `json:"occurred_at"`
	IdempotentReplay bool                       `json:"idempotent_replay"`
	Claim            ReimbursementClaimSnapshot `json:"claim"`
}

// ListReimbursementClaimsQuery filters claims by lifecycle status or currency.
type ListReimbursementClaimsQuery struct {
	Status   string `json:"status,omitempty"` // ""|all|in_transit|draft|submitted|partially_settled|settled|rejected|written_off
	Currency string `json:"currency,omitempty"`
	Limit    int    `json:"limit,omitempty"`
}

// ListReimbursementClaimsPayload lists persisted claims and isolated in-transit receivables.
type ListReimbursementClaimsPayload struct {
	Items                    []ReimbursementClaimSnapshot `json:"items"`
	Total                    int                          `json:"total"`
	InTransitReceivableMinor int64                        `json:"in_transit_receivable_minor"`
	Currency                 string                       `json:"currency"`
}

// ReimbursementBasisQuery configures agg-v1 vs agg-net-reimb-v1 calculation.
type ReimbursementBasisQuery struct {
	Period   string `json:"period,omitempty"` // YYYY-MM (defaults to current Shanghai month)
	Basis    string `json:"basis,omitempty"`  // gross (default) | net_of_reimbursement
	Currency string `json:"currency,omitempty"`
}

// ReimbursementBasisResult reports gross vs net personal spend plus isolated in-transit receivables.
type ReimbursementBasisResult struct {
	Period                     string `json:"period"`
	Basis                      string `json:"basis"`
	Currency                   string `json:"currency"`
	GrossSpendMinor            *int64 `json:"gross_spend_minor"`
	ReimbursableMinor          *int64 `json:"reimbursable_minor"`
	NetPersonalSpendMinor      *int64 `json:"net_personal_spend_minor"`
	GrossIncomeMinor           *int64 `json:"gross_income_minor"`
	SettledIncomeExcludedMinor *int64 `json:"settled_income_excluded_minor"`
	NetPersonalIncomeMinor     *int64 `json:"net_personal_income_minor"`
	InTransitReceivableMinor   *int64 `json:"in_transit_receivable_minor"`
	ActiveClaimCount           int    `json:"active_claim_count"`
	SettledClaimCount          int    `json:"settled_claim_count"`
	RefluxedClaimCount         int    `json:"refluxed_claim_count"`
	ConfirmedExpenseCount      int    `json:"confirmed_expense_count"`
}

func validClaimStatus(status string) bool {
	switch status {
	case "draft", "submitted", "partially_settled", "settled", "rejected", "written_off":
		return true
	default:
		return false
	}
}

func isRefluxedStatus(status string) bool {
	return status == "rejected" || status == "written_off"
}

func isInTransitStatus(status string) bool {
	return status == "submitted" || status == "partially_settled"
}

func loadReimbursementClaimSnapshot(ctx context.Context, tx *sql.Tx, claimID string) (ReimbursementClaimSnapshot, error) {
	var c ReimbursementClaimSnapshot
	var counterparty, submittedOn sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT claim_id, title, counterparty, currency, status, submitted_on, revision, created_at, updated_at
		FROM reimbursement_claim
		WHERE claim_id = ?`, claimID,
	).Scan(&c.ClaimID, &c.Title, &counterparty, &c.Currency, &c.Status, &submittedOn, &c.Revision, &c.CreatedAt, &c.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ReimbursementClaimSnapshot{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到报销申领单 %s", claimID)).WithDetail("claim_id", claimID)
	}
	if err != nil {
		return ReimbursementClaimSnapshot{}, err
	}
	if counterparty.Valid {
		s := counterparty.String
		c.Counterparty = &s
	}
	if submittedOn.Valid {
		s := submittedOn.String
		c.SubmittedOn = &s
	}

	itemRows, err := tx.QueryContext(ctx, `
		SELECT i.claim_id, i.entry_id, i.claimed_minor, i.fx_snapshot_id, i.added_at, i.audit_id,
		       i.removed_at, i.removed_audit_id, e.currency, e.merchant_name, e.business_date
		FROM reimbursement_claim_item i
		JOIN ledger_entries e ON e.entry_id = i.entry_id
		WHERE i.claim_id = ?
		ORDER BY i.added_at ASC, i.entry_id ASC`, claimID)
	if err != nil {
		return ReimbursementClaimSnapshot{}, err
	}
	defer itemRows.Close()

	c.Items = []ReimbursementClaimItemSnapshot{}
	for itemRows.Next() {
		var item ReimbursementClaimItemSnapshot
		var fxID, rmAt, rmAudit, merchant sql.NullString
		if err := itemRows.Scan(
			&item.ClaimID, &item.EntryID, &item.ClaimedMinor, &fxID, &item.AddedAt, &item.AuditID,
			&rmAt, &rmAudit, &item.EntryCurrency, &merchant, &item.EntryBusinessDate,
		); err != nil {
			return ReimbursementClaimSnapshot{}, err
		}
		if fxID.Valid {
			s := fxID.String
			item.FXSnapshotID = &s
		}
		if rmAt.Valid {
			s := rmAt.String
			item.RemovedAt = &s
		}
		if rmAudit.Valid {
			s := rmAudit.String
			item.RemovedAuditID = &s
		}
		if merchant.Valid {
			s := merchant.String
			item.EntryMerchant = &s
		}
		if item.RemovedAt == nil {
			sum, err := checkedAddInt64(c.ClaimedMinor, item.ClaimedMinor)
			if err != nil {
				return ReimbursementClaimSnapshot{}, err
			}
			c.ClaimedMinor = sum
		}
		c.Items = append(c.Items, item)
	}
	if err := itemRows.Err(); err != nil {
		return ReimbursementClaimSnapshot{}, err
	}

	settleRows, err := tx.QueryContext(ctx, `
		SELECT s.settlement_id, s.claim_id, s.entry_id, s.settled_minor, s.fx_snapshot_id,
		       s.settled_on, s.audit_id, s.created_at, e.direction, e.currency
		FROM reimbursement_settlement s
		JOIN ledger_entries e ON e.entry_id = s.entry_id
		WHERE s.claim_id = ?
		ORDER BY s.settled_on ASC, s.created_at ASC, s.settlement_id ASC`, claimID)
	if err != nil {
		return ReimbursementClaimSnapshot{}, err
	}
	defer settleRows.Close()

	c.Settlements = []ReimbursementSettlementSnapshot{}
	for settleRows.Next() {
		var st ReimbursementSettlementSnapshot
		var fxID sql.NullString
		if err := settleRows.Scan(
			&st.SettlementID, &st.ClaimID, &st.EntryID, &st.SettledMinor, &fxID,
			&st.SettledOn, &st.AuditID, &st.CreatedAt, &st.EntryDirection, &st.EntryCurrency,
		); err != nil {
			return ReimbursementClaimSnapshot{}, err
		}
		if fxID.Valid {
			s := fxID.String
			st.FXSnapshotID = &s
		}
		sum, err := checkedAddInt64(c.SettledMinor, st.SettledMinor)
		if err != nil {
			return ReimbursementClaimSnapshot{}, err
		}
		c.SettledMinor = sum
		c.Settlements = append(c.Settlements, st)
	}
	if err := settleRows.Err(); err != nil {
		return ReimbursementClaimSnapshot{}, err
	}

	c.RemainingMinor = c.ClaimedMinor - c.SettledMinor
	if c.RemainingMinor < 0 {
		c.RemainingMinor = 0
	}
	return c, nil
}

// resolveReimbursementEntryCap validates cross-currency fx_snapshot_id rules and
// returns the maximum allowable claimable/settleable minor amount in claimCurrency.
func resolveReimbursementEntryCap(ctx context.Context, tx *sql.Tx, entryID, entryCurrency, claimCurrency string, entryAmountMinor int64, fxSnapshotID *string) (int64, error) {
	if entryCurrency == claimCurrency {
		return entryAmountMinor, nil
	}
	snapID := strings.TrimSpace(derefStr(fxSnapshotID))
	if snapID == "" {
		// RFC-6: if the foreign entry has an active per-entry settlement in claimCurrency,
		// use the authoritative settled amount as its cap without requiring a second FX snapshot.
		var settledMinor int64
		err := tx.QueryRowContext(ctx, `
			SELECT settlement_amount_minor
			FROM entry_settlement
			WHERE entry_id = ? AND settlement_currency = ? AND superseded_at IS NULL
			ORDER BY created_at DESC, rowid DESC
			LIMIT 1`,
			entryID, claimCurrency,
		).Scan(&settledMinor)
		if err == nil {
			return settledMinor, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, err
		}
		return 0, NewError(CodeCurrencyMixed, false,
			fmt.Sprintf("跨币种报销关联 (%s -> %s) 必须显式指定 fx_snapshot_id", entryCurrency, claimCurrency),
		).WithDetail("entry_id", entryID).WithDetail("entry_currency", entryCurrency).WithDetail("claim_currency", claimCurrency)
	}
	var base, quote string
	var rateNum, rateDen int64
	err := tx.QueryRowContext(ctx, `
		SELECT base_currency, quote_currency, rate_num, rate_den
		FROM fx_rate_snapshot
		WHERE snapshot_id = ?`, snapID,
	).Scan(&base, &quote, &rateNum, &rateDen)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, NewError(CodeNotFound, false, fmt.Sprintf("找不到汇率快照 %s", snapID)).WithDetail("fx_snapshot_id", snapID)
	}
	if err != nil {
		return 0, err
	}
	if base != entryCurrency || quote != claimCurrency {
		return 0, NewError(CodeCurrencyMixed, false,
			fmt.Sprintf("汇率快照 %s 币种对 (%s->%s) 与关联币种 (%s->%s) 不匹配", snapID, base, quote, entryCurrency, claimCurrency),
		).WithDetail("fx_snapshot_id", snapID)
	}
	conv, err := model.ConvertMinor(entryAmountMinor, base, quote, rateNum, rateDen)
	if err != nil {
		return 0, NewError(model.CodeAmountOverflow, false, "跨币种折算金额溢出").WithDetail("fx_snapshot_id", snapID)
	}
	return conv, nil
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// CreateReimbursementClaim opens a draft reimbursement claim with audit chain, changelog, and idempotency.
func (a *App) CreateReimbursementClaim(ctx context.Context, req ReimbursementClaimCreateRequest) (ReimbursementWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return ReimbursementWriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	title := strings.TrimSpace(req.Title)
	if n := utf8.RuneCountInString(title); n < 1 || n > 120 {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "报销标题长度必须在 1 到 120 个字符之间").WithDetail("field", "title")
	}
	counterparty := trimOptionalString(req.Counterparty)
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	if !validCurrency(currency) {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action       string   `json:"action"`
		ActorType    string   `json:"actor_type"`
		ActorID      string   `json:"actor_id"`
		Entrypoint   string   `json:"entrypoint"`
		Title        string   `json:"title"`
		Counterparty *string  `json:"counterparty"`
		Currency     string   `json:"currency"`
		Reason       string   `json:"reason"`
		EvidenceRefs []string `json:"evidence_refs"`
	}{
		Action:       ActionReimbursementCreate,
		ActorType:    actor.Type,
		ActorID:      actor.ID,
		Entrypoint:   actor.Entrypoint,
		Title:        title,
		Counterparty: counterparty,
		Currency:     currency,
		Reason:       reason,
		EvidenceRefs: req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result ReimbursementWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ReimbursementWriteResult](ctx, tx, ActionReimbursementCreate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		claimID := "rc_" + model.NewRequestID()
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reimbursement_claim(
				claim_id, title, counterparty, currency, status, submitted_on, revision, created_at, updated_at
			) VALUES (?, ?, ?, ?, 'draft', NULL, 1, ?, ?)`,
			claimID, title, nullableStr(counterparty), currency, nowStr, nowStr,
		); err != nil {
			return err
		}

		snap, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionReimbursementCreate,
			PermissionUsed: "D",
			ResourceRefs:   []string{claimID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "reimbursement_claim", claimID, "create", 1, struct {
			After  ReimbursementClaimSnapshot `json:"after"`
			Reason string                     `json:"reason,omitempty"`
		}{After: snap, Reason: reason}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = ReimbursementWriteResult{
			ClaimID:       claimID,
			Status:        snap.Status,
			Revision:      snap.Revision,
			AuditID:       auditEntry.AuditID,
			BeforeHash:    auditEntry.BeforeHash,
			AfterHash:     auditEntry.AfterHash,
			PrevEventHash: auditEntry.PrevEventHash,
			EventHash:     auditEntry.EventHash,
			ChangeID:      changeID,
			ChangeSeq:     changeSeq,
			OccurredAt:    nowStr,
			Claim:         snap,
		}
		return saveIdempotency(ctx, tx, ActionReimbursementCreate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ReimbursementWriteResult{}, MapError(err)
	}
	return result, nil
}

// AddReimbursementItem links an expense entry (or partial slice) onto a draft claim.
func (a *App) AddReimbursementItem(ctx context.Context, claimID string, req ReimbursementItemAddRequest) (ReimbursementWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return ReimbursementWriteResult{}, err
	}
	claimID = strings.TrimSpace(claimID)
	entryID := strings.TrimSpace(req.EntryID)
	if claimID == "" || entryID == "" {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "claim_id 与 entry_id 均必填")
	}
	if req.ClaimedMinor <= 0 {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "claimed_minor 必须大于 0").WithDetail("field", "claimed_minor")
	}
	if req.ExpectedRevision <= 0 {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须大于 0").WithDetail("field", "expected_revision")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	fxID := trimOptionalString(req.FXSnapshotID)
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		ClaimID          string   `json:"claim_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		EntryID          string   `json:"entry_id"`
		ClaimedMinor     int64    `json:"claimed_minor"`
		FXSnapshotID     *string  `json:"fx_snapshot_id"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionReimbursementAddItem,
		ClaimID:          claimID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		EntryID:          entryID,
		ClaimedMinor:     req.ClaimedMinor,
		FXSnapshotID:     fxID,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result ReimbursementWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ReimbursementWriteResult](ctx, tx, ActionReimbursementAddItem, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("报销单版本冲突: 期望 %d 实际 %d", req.ExpectedRevision, before.Revision))
		}
		if before.Status != "draft" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("仅草稿状态支持添加报销项，当前状态为 %s", before.Status))
		}

		var entryDirection, entryCurrency, entryStatus string
		var entryAmount int64
		err = tx.QueryRowContext(ctx, `
			SELECT direction, currency, status, amount_minor
			FROM ledger_entries
			WHERE entry_id = ?`, entryID,
		).Scan(&entryDirection, &entryCurrency, &entryStatus, &entryAmount)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到账目 %s", entryID)).WithDetail("entry_id", entryID)
		}
		if err != nil {
			return err
		}
		if entryStatus == "voided" {
			return NewError(CodeInvalidArgument, false, "已作废账目不能加入报销申领").WithDetail("entry_id", entryID)
		}
		if entryDirection != "expense" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("仅支出账目可加入报销单，当前 direction=%s", entryDirection)).WithDetail("entry_id", entryID)
		}

		entryCap, err := resolveReimbursementEntryCap(ctx, tx, entryID, entryCurrency, before.Currency, entryAmount, fxID)
		if err != nil {
			return err
		}

		var existingClaimed int64
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(SUM(i.claimed_minor), 0)
			FROM reimbursement_claim_item i
			JOIN reimbursement_claim c ON c.claim_id = i.claim_id
			WHERE i.entry_id = ? AND i.removed_at IS NULL AND c.status NOT IN ('rejected', 'written_off')`,
			entryID,
		).Scan(&existingClaimed); err != nil {
			return err
		}
		nextTotal, err := checkedAddInt64(existingClaimed, req.ClaimedMinor)
		if err != nil {
			return err
		}
		if nextTotal > entryCap {
			return NewError(CodeReimbursementExceeded, false,
				fmt.Sprintf("账目 %s 累计有效申领 %d 分超出原账可报上限 %d 分", entryID, nextTotal, entryCap),
			).WithDetail("entry_id", entryID)
		}

		beforeHash := HashSnapshot(before)
		nextRev := before.Revision + 1

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionReimbursementAddItem,
			PermissionUsed: "D",
			ResourceRefs:   []string{claimID, entryID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     beforeHash,
			AfterHash:      "",
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reimbursement_claim_item(
				claim_id, entry_id, claimed_minor, fx_snapshot_id, added_at, audit_id
			) VALUES (?, ?, ?, ?, ?, ?)`,
			claimID, entryID, req.ClaimedMinor, nullableStr(fxID), nowStr, auditEntry.AuditID,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE reimbursement_claim SET revision = ?, updated_at = ? WHERE claim_id = ?`,
			nextRev, nowStr, claimID,
		); err != nil {
			return err
		}

		after, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		afterHash := HashSnapshot(after)
		changeID, changeSeq, err := appendChangelog(ctx, tx, "reimbursement_claim", claimID, "update", nextRev, struct {
			Before ReimbursementClaimSnapshot `json:"before"`
			After  ReimbursementClaimSnapshot `json:"after"`
			Reason string                     `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = ReimbursementWriteResult{
			ClaimID:       claimID,
			Status:        after.Status,
			Revision:      after.Revision,
			AuditID:       auditEntry.AuditID,
			BeforeHash:    beforeHash,
			AfterHash:     afterHash,
			PrevEventHash: auditEntry.PrevEventHash,
			EventHash:     auditEntry.EventHash,
			ChangeID:      changeID,
			ChangeSeq:     changeSeq,
			OccurredAt:    nowStr,
			Claim:         after,
		}
		return saveIdempotency(ctx, tx, ActionReimbursementAddItem, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ReimbursementWriteResult{}, MapError(err)
	}
	return result, nil
}

// RemoveReimbursementItem soft-removes (tombstones) an active claim item without physical DELETE.
func (a *App) RemoveReimbursementItem(ctx context.Context, claimID string, req ReimbursementItemRemoveRequest) (ReimbursementWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return ReimbursementWriteResult{}, err
	}
	claimID = strings.TrimSpace(claimID)
	entryID := strings.TrimSpace(req.EntryID)
	addedAt := strings.TrimSpace(req.AddedAt)
	if claimID == "" || entryID == "" {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "claim_id 与 entry_id 均必填")
	}
	if req.ExpectedRevision <= 0 {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须大于 0").WithDetail("field", "expected_revision")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		ClaimID          string   `json:"claim_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		EntryID          string   `json:"entry_id"`
		AddedAt          string   `json:"added_at"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionReimbursementRemoveItem,
		ClaimID:          claimID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		EntryID:          entryID,
		AddedAt:          addedAt,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result ReimbursementWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ReimbursementWriteResult](ctx, tx, ActionReimbursementRemoveItem, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("报销单版本冲突: 期望 %d 实际 %d", req.ExpectedRevision, before.Revision))
		}
		if before.Status != "draft" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("仅草稿状态支持移除报销项，当前状态为 %s", before.Status))
		}

		targetAddedAt := addedAt
		if targetAddedAt == "" {
			for _, item := range before.Items {
				if item.EntryID == entryID && item.RemovedAt == nil {
					targetAddedAt = item.AddedAt
					break
				}
			}
		}
		if targetAddedAt == "" {
			return NewError(CodeNotFound, false, fmt.Sprintf("报销单 %s 中未找到生效账目 %s", claimID, entryID))
		}

		beforeHash := HashSnapshot(before)
		nextRev := before.Revision + 1

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionReimbursementRemoveItem,
			PermissionUsed: "D",
			ResourceRefs:   []string{claimID, entryID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     beforeHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		res, err := tx.ExecContext(ctx, `
			UPDATE reimbursement_claim_item
			SET removed_at = ?, removed_audit_id = ?
			WHERE claim_id = ? AND entry_id = ? AND added_at = ? AND removed_at IS NULL`,
			nowStr, auditEntry.AuditID, claimID, entryID, targetAddedAt,
		)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return NewError(CodeNotFound, false, fmt.Sprintf("报销单 %s 中未找到可移除项", claimID))
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE reimbursement_claim SET revision = ?, updated_at = ? WHERE claim_id = ?`,
			nextRev, nowStr, claimID,
		); err != nil {
			return err
		}

		after, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		afterHash := HashSnapshot(after)
		changeID, changeSeq, err := appendChangelog(ctx, tx, "reimbursement_claim", claimID, "update", nextRev, struct {
			Before ReimbursementClaimSnapshot `json:"before"`
			After  ReimbursementClaimSnapshot `json:"after"`
			Reason string                     `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = ReimbursementWriteResult{
			ClaimID:       claimID,
			Status:        after.Status,
			Revision:      after.Revision,
			AuditID:       auditEntry.AuditID,
			BeforeHash:    beforeHash,
			AfterHash:     afterHash,
			PrevEventHash: auditEntry.PrevEventHash,
			EventHash:     auditEntry.EventHash,
			ChangeID:      changeID,
			ChangeSeq:     changeSeq,
			OccurredAt:    nowStr,
			Claim:         after,
		}
		return saveIdempotency(ctx, tx, ActionReimbursementRemoveItem, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ReimbursementWriteResult{}, MapError(err)
	}
	return result, nil
}

// TransitionReimbursementClaim advances claim status along its legal state machine.
func (a *App) TransitionReimbursementClaim(ctx context.Context, claimID string, req ReimbursementTransitionRequest) (ReimbursementWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return ReimbursementWriteResult{}, err
	}
	claimID = strings.TrimSpace(claimID)
	targetStatus := strings.TrimSpace(req.TargetStatus)
	if claimID == "" {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "claim_id 必填")
	}
	if req.ExpectedRevision <= 0 {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须大于 0").WithDetail("field", "expected_revision")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	submittedOn, err := parseOptionalDateOnly("submitted_on", req.SubmittedOn)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		ClaimID          string   `json:"claim_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		TargetStatus     string   `json:"target_status"`
		SubmittedOn      *string  `json:"submitted_on"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionReimbursementTransition,
		ClaimID:          claimID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		TargetStatus:     targetStatus,
		SubmittedOn:      submittedOn,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)
	var result ReimbursementWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ReimbursementWriteResult](ctx, tx, ActionReimbursementTransition, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("报销单版本冲突: 期望 %d 实际 %d", req.ExpectedRevision, before.Revision))
		}

		validTransition := false
		switch targetStatus {
		case "submitted":
			validTransition = before.Status == "draft"
			if validTransition && before.ClaimedMinor <= 0 {
				return NewError(CodeInvalidArgument, false, "至少需要一条生效报销项才能提交申领")
			}
		case "rejected", "written_off":
			validTransition = before.Status == "submitted" || before.Status == "partially_settled"
		}
		if !validTransition {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("不允许从状态 %s 流转到 %s", before.Status, targetStatus))
		}

		nextSubmittedOn := before.SubmittedOn
		if targetStatus == "submitted" {
			if submittedOn != nil {
				nextSubmittedOn = submittedOn
			} else if nextSubmittedOn == nil {
				d := now.Format(time.DateOnly)
				nextSubmittedOn = &d
			}
		}

		nextRev := before.Revision + 1
		if _, err := tx.ExecContext(ctx, `
			UPDATE reimbursement_claim
			SET status = ?, submitted_on = ?, revision = ?, updated_at = ?
			WHERE claim_id = ?`,
			targetStatus, nullableStr(nextSubmittedOn), nextRev, nowStr, claimID,
		); err != nil {
			return err
		}

		after, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionReimbursementTransition,
			PermissionUsed: "D",
			ResourceRefs:   []string{claimID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     beforeHash,
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "reimbursement_claim", claimID, "status_change", nextRev, struct {
			Before ReimbursementClaimSnapshot `json:"before"`
			After  ReimbursementClaimSnapshot `json:"after"`
			Reason string                     `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = ReimbursementWriteResult{
			ClaimID:       claimID,
			Status:        after.Status,
			Revision:      after.Revision,
			AuditID:       auditEntry.AuditID,
			BeforeHash:    beforeHash,
			AfterHash:     afterHash,
			PrevEventHash: auditEntry.PrevEventHash,
			EventHash:     auditEntry.EventHash,
			ChangeID:      changeID,
			ChangeSeq:     changeSeq,
			OccurredAt:    nowStr,
			Claim:         after,
		}
		return saveIdempotency(ctx, tx, ActionReimbursementTransition, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ReimbursementWriteResult{}, MapError(err)
	}
	return result, nil
}

// RecordReimbursementSettlement records an immutable settlement link and updates claim status.
func (a *App) RecordReimbursementSettlement(ctx context.Context, claimID string, req ReimbursementSettlementRequest) (ReimbursementWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return ReimbursementWriteResult{}, err
	}
	claimID = strings.TrimSpace(claimID)
	entryID := strings.TrimSpace(req.EntryID)
	if claimID == "" || entryID == "" {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "claim_id 与 entry_id 均必填")
	}
	if req.SettledMinor <= 0 {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "settled_minor 必须大于 0").WithDetail("field", "settled_minor")
	}
	if req.ExpectedRevision <= 0 {
		return ReimbursementWriteResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须大于 0").WithDetail("field", "expected_revision")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ReimbursementWriteResult{}, err
	}
	now := a.now().In(model.Shanghai)
	settledOn := strings.TrimSpace(req.SettledOn)
	if settledOn == "" {
		settledOn = now.Format(time.DateOnly)
	}
	if settledOn, err = validateDateOnly("settled_on", settledOn); err != nil {
		return ReimbursementWriteResult{}, err
	}
	fxID := trimOptionalString(req.FXSnapshotID)
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		ClaimID          string   `json:"claim_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		EntryID          string   `json:"entry_id"`
		SettledMinor     int64    `json:"settled_minor"`
		SettledOn        string   `json:"settled_on"`
		FXSnapshotID     *string  `json:"fx_snapshot_id"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionReimbursementSettle,
		ClaimID:          claimID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		EntryID:          entryID,
		SettledMinor:     req.SettledMinor,
		SettledOn:        settledOn,
		FXSnapshotID:     fxID,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := now.Format(time.RFC3339Nano)
	var result ReimbursementWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ReimbursementWriteResult](ctx, tx, ActionReimbursementSettle, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("报销单版本冲突: 期望 %d 实际 %d", req.ExpectedRevision, before.Revision))
		}
		if !isInTransitStatus(before.Status) {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("仅 submitted / partially_settled 状态允许登记结清，当前状态为 %s", before.Status))
		}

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
		nextUsedByEntry, err := checkedAddInt64(alreadyUsedByEntry, req.SettledMinor)
		if err != nil {
			return err
		}
		if nextUsedByEntry > entryCap {
			return NewError(CodeReimbursementExceeded, false,
				fmt.Sprintf("回款账目 %s 累计核销 %d 分超出原账可核销上限 %d 分", entryID, nextUsedByEntry, entryCap),
			).WithDetail("entry_id", entryID)
		}

		nextSettledTotal, err := checkedAddInt64(before.SettledMinor, req.SettledMinor)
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

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionReimbursementSettle,
			PermissionUsed: "D",
			ResourceRefs:   []string{claimID, settlementID, entryID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     beforeHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reimbursement_settlement(
				settlement_id, claim_id, entry_id, settled_minor, fx_snapshot_id, settled_on, audit_id, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			settlementID, claimID, entryID, req.SettledMinor, nullableStr(fxID), settledOn, auditEntry.AuditID, nowStr,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE reimbursement_claim
			SET status = ?, revision = ?, updated_at = ?
			WHERE claim_id = ?`,
			nextStatus, nextRev, nowStr, claimID,
		); err != nil {
			return err
		}

		after, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		afterHash := HashSnapshot(after)
		changeID, changeSeq, err := appendChangelog(ctx, tx, "reimbursement_claim", claimID, "status_change", nextRev, struct {
			SettlementID string                     `json:"settlement_id"`
			Before       ReimbursementClaimSnapshot `json:"before"`
			After        ReimbursementClaimSnapshot `json:"after"`
			Reason       string                     `json:"reason,omitempty"`
		}{SettlementID: settlementID, Before: before, After: after, Reason: reason}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = ReimbursementWriteResult{
			ClaimID:       claimID,
			SettlementID:  settlementID,
			Status:        after.Status,
			Revision:      after.Revision,
			AuditID:       auditEntry.AuditID,
			BeforeHash:    beforeHash,
			AfterHash:     afterHash,
			PrevEventHash: auditEntry.PrevEventHash,
			EventHash:     auditEntry.EventHash,
			ChangeID:      changeID,
			ChangeSeq:     changeSeq,
			OccurredAt:    nowStr,
			Claim:         after,
		}
		return saveIdempotency(ctx, tx, ActionReimbursementSettle, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ReimbursementWriteResult{}, MapError(err)
	}
	return result, nil
}

// GetReimbursementClaim loads one persisted reimbursement claim with active/removed items and settlements.
func (a *App) GetReimbursementClaim(ctx context.Context, claimID string) (ReimbursementClaimSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return ReimbursementClaimSnapshot{}, err
	}
	claimID = strings.TrimSpace(claimID)
	if claimID == "" {
		return ReimbursementClaimSnapshot{}, NewError(CodeInvalidArgument, false, "claim_id 必填")
	}
	var out ReimbursementClaimSnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		c, err := loadReimbursementClaimSnapshot(ctx, tx, claimID)
		if err != nil {
			return err
		}
		out = c
		return nil
	})
	if err != nil {
		return ReimbursementClaimSnapshot{}, MapError(err)
	}
	return out, nil
}

// ListReimbursementClaims lists persisted claims and computes isolated in-transit receivables.
func (a *App) ListReimbursementClaims(ctx context.Context, q ListReimbursementClaimsQuery) (ListReimbursementClaimsPayload, error) {
	if err := a.requireStore(); err != nil {
		return ListReimbursementClaimsPayload{}, err
	}
	status := strings.TrimSpace(q.Status)
	if status == "" {
		status = "all"
	}
	if status != "all" && status != "in_transit" && !validClaimStatus(status) {
		return ListReimbursementClaimsPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的报销状态过滤: %q", q.Status)).WithDetail("field", "status")
	}
	currency := strings.ToUpper(strings.TrimSpace(q.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	limit := q.Limit
	if limit <= 0 || limit > MaxPageSize {
		limit = DefaultPageSize
	}

	out := ListReimbursementClaimsPayload{
		Items:    []ReimbursementClaimSnapshot{},
		Currency: currency,
	}
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT claim_id FROM reimbursement_claim
			ORDER BY updated_at DESC, claim_id DESC`)
		if err != nil {
			return err
		}
		var ids []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			ids = append(ids, id)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		for _, id := range ids {
			snap, err := loadReimbursementClaimSnapshot(ctx, tx, id)
			if err != nil {
				return err
			}
			if snap.Currency == currency && isInTransitStatus(snap.Status) {
				sum, err := checkedAddInt64(out.InTransitReceivableMinor, snap.RemainingMinor)
				if err != nil {
					return err
				}
				out.InTransitReceivableMinor = sum
			}
			if status == "in_transit" && !isInTransitStatus(snap.Status) {
				continue
			}
			if status != "all" && status != "in_transit" && snap.Status != status {
				continue
			}
			if q.Currency != "" && snap.Currency != currency {
				continue
			}
			if len(out.Items) < limit {
				out.Items = append(out.Items, snap)
			}
			out.Total++
		}
		return nil
	})
	if err != nil {
		return ListReimbursementClaimsPayload{}, MapError(err)
	}
	return out, nil
}

// ComputeReimbursementBasis evaluates agg-v1 (gross) or agg-net-reimb-v1 (net_of_reimbursement)
// over confirmed entries in the specified YYYY-MM period (spec/aggregation.md §18).
func (a *App) ComputeReimbursementBasis(ctx context.Context, q ReimbursementBasisQuery) (model.Envelope[ReimbursementBasisResult], error) {
	now := a.now().In(model.Shanghai)
	period := strings.TrimSpace(q.Period)
	if period == "" {
		period = now.Format("2006-01")
	}
	monthStart, err := time.ParseInLocation("2006-01", period, model.Shanghai)
	if err != nil {
		return model.Envelope[ReimbursementBasisResult]{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("period 必须为 YYYY-MM: %q", period)).WithDetail("field", "period")
	}
	monthEnd := monthStart.AddDate(0, 1, -1)
	fromDate := monthStart.Format(time.DateOnly)
	toDate := monthEnd.Format(time.DateOnly)

	basis := strings.TrimSpace(q.Basis)
	if basis == "" {
		basis = "gross"
	}
	var formula string
	switch basis {
	case "gross":
		formula = FormulaAggV1
	case "net_of_reimbursement":
		formula = FormulaAggNetReimbV
	default:
		return model.Envelope[ReimbursementBasisResult]{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的口径 basis: %q", q.Basis)).WithDetail("field", "basis")
	}

	currency := strings.ToUpper(strings.TrimSpace(q.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	scope := fmt.Sprintf("reimbursement; period=%s; basis=%s; confirmed_only; currency=%s", period, basis, currency)
	if err := a.requireStore(); err != nil {
		return model.Envelope[ReimbursementBasisResult]{}, err
	}

	env := model.Envelope[ReimbursementBasisResult]{
		RequestID: model.NewRequestID(),
		State:     model.StateComplete,
		AsOf:      now.Format(time.RFC3339),
		Timezone:  model.Shanghai.String(),
		DataScope: scope,
		Coverage:  model.Coverage{MissingRanges: []model.DateRange{}, Sources: []model.CoverageSource{}},
		Formula:   formula,
		Refs:      []string{},
		Warnings:  []string{},
	}

	res := ReimbursementBasisResult{
		Period:   period,
		Basis:    basis,
		Currency: currency,
	}

	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(sources) == 0 {
			env.State = model.StateEmpty
			env.Data = &res
			return nil
		}
		effectiveEnd := monthEnd
		today := dayStartShanghai(now)
		if today.Before(effectiveEnd) {
			effectiveEnd = today
		}
		env.Coverage = computeCoverage(sources, monthStart, effectiveEnd)

		entries, err := a.loadEntriesWindowTx(ctx, tx, fromDate, toDate)
		if err != nil {
			return err
		}

		var grossExp, grossInc, reimbursable, settledIncomeExcluded, inTransit int64
		for _, e := range entries {
			if occurredAfterAsOf(e.OccurredAt, now) || e.Status != "confirmed" {
				continue
			}
			effMinor, ok := e.EffectiveMinorIn(currency)
			if !ok {
				return NewError(CodeCurrencyMixed, false, fmt.Sprintf("账期 %s 存在非 %s 币种账目 %s", period, currency, e.Currency))
			}
			switch e.Direction {
			case "expense":
				if grossExp, err = checkedAddInt64(grossExp, effMinor); err != nil {
					return err
				}
				res.ConfirmedExpenseCount++
				env.Refs = append(env.Refs, e.EntryID)
			case "refund":
				if grossExp, err = checkedAddInt64(grossExp, -effMinor); err != nil {
					return err
				}
				res.ConfirmedExpenseCount++
				env.Refs = append(env.Refs, e.EntryID)
			case "income":
				if grossInc, err = checkedAddInt64(grossInc, effMinor); err != nil {
					return err
				}
				env.Refs = append(env.Refs, e.EntryID)
			}
		}

		// Sum reimbursable active claims over confirmed expense entries in period.
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(SUM(i.claimed_minor), 0)
			FROM reimbursement_claim_item i
			JOIN reimbursement_claim c ON c.claim_id = i.claim_id
			JOIN ledger_entries e ON e.entry_id = i.entry_id
			WHERE i.removed_at IS NULL
			  AND c.currency = ?
			  AND c.status NOT IN ('rejected', 'written_off')
			  AND e.status = 'confirmed'
			  AND e.direction = 'expense'
			  AND e.business_date >= ? AND e.business_date <= ?`,
			currency, fromDate, toDate,
		).Scan(&reimbursable); err != nil {
			return err
		}

		// In net_of_reimbursement basis, confirmed income entries linked to settlements are
		// excluded from personal income so reimbursed money is not counted twice.
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(SUM(s.settled_minor), 0)
			FROM reimbursement_settlement s
			JOIN reimbursement_claim c ON c.claim_id = s.claim_id
			JOIN ledger_entries e ON e.entry_id = s.entry_id
			WHERE c.currency = ?
			  AND e.status = 'confirmed'
			  AND e.direction = 'income'
			  AND e.business_date >= ? AND e.business_date <= ?`,
			currency, fromDate, toDate,
		).Scan(&settledIncomeExcluded); err != nil {
			return err
		}

		claimRows, err := tx.QueryContext(ctx, `
			SELECT claim_id, status
			FROM reimbursement_claim
			WHERE currency = ?`, currency)
		if err != nil {
			return err
		}
		var claimIDs []string
		for claimRows.Next() {
			var id, st string
			if err := claimRows.Scan(&id, &st); err != nil {
				claimRows.Close()
				return err
			}
			claimIDs = append(claimIDs, id)
			switch st {
			case "draft", "submitted", "partially_settled":
				res.ActiveClaimCount++
			case "settled":
				res.SettledClaimCount++
			case "rejected", "written_off":
				res.RefluxedClaimCount++
			}
		}
		claimRows.Close()
		if err := claimRows.Err(); err != nil {
			return err
		}

		for _, id := range claimIDs {
			snap, err := loadReimbursementClaimSnapshot(ctx, tx, id)
			if err != nil {
				return err
			}
			if isInTransitStatus(snap.Status) {
				if inTransit, err = checkedAddInt64(inTransit, snap.RemainingMinor); err != nil {
					return err
				}
			}
		}

		netSpend := grossExp - reimbursable
		if basis == "gross" {
			netSpend = grossExp
		}
		netIncome := grossInc
		if basis == "net_of_reimbursement" {
			netIncome = grossInc - settledIncomeExcluded
		}

		res.GrossSpendMinor = &grossExp
		res.ReimbursableMinor = &reimbursable
		res.NetPersonalSpendMinor = &netSpend
		res.GrossIncomeMinor = &grossInc
		res.SettledIncomeExcludedMinor = &settledIncomeExcluded
		res.NetPersonalIncomeMinor = &netIncome
		res.InTransitReceivableMinor = &inTransit

		if len(env.Coverage.MissingRanges) > 0 {
			env.State = model.StatePartial
		}
		env.Data = &res
		return nil
	})
	if err != nil {
		return model.Envelope[ReimbursementBasisResult]{}, MapError(err)
	}
	return env, nil
}
