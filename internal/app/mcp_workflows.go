package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	ActionEntryReverse              = "entry.reverse"
	ActionSubscriptionDraftChange   = "subscription.draft_change"
	ActionSubscriptionConfirmChange = "subscription.confirm_change"
	ActionAnomalyTriageDraft        = "anomaly.triage_draft"
	ActionAnomalyConfirmTriage      = "anomaly.confirm_triage"
	ActionAmortizationDraftApply    = "amortization.draft_apply"
	ActionInvestmentReconcileDraft  = "investment.reconcile_draft"

	defaultInvestmentStaleAfter = 24 * time.Hour
)

// ConfirmLedgerDraftRequest confirms a single pending ledger draft using a
// single-use human-issued confirmation_token and optimistic expected_revision.
type ConfirmLedgerDraftRequest struct {
	DraftID           string `json:"draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	Reason            string `json:"reason,omitempty"`
	ActorType         string `json:"actor_type,omitempty"`
	ActorID           string `json:"actor_id,omitempty"`
	Entrypoint        string `json:"entrypoint,omitempty"`
	TraceID           string `json:"trace_id,omitempty"`
}

// ConfirmLedgerDraftResult is the durable receipt returned by ConfirmLedgerDraft.
type ConfirmLedgerDraftResult struct {
	EntryID       string        `json:"entry_id"`
	Status        string        `json:"status"`
	Revision      int           `json:"revision"`
	TokenID       string        `json:"token_id"`
	ConfirmedBy   string        `json:"confirmed_by"`
	AuditID       string        `json:"audit_id"`
	BeforeHash    string        `json:"before_hash"`
	AfterHash     string        `json:"after_hash"`
	PrevEventHash string        `json:"prev_event_hash,omitempty"`
	EventHash     string        `json:"event_hash"`
	ChangeID      string        `json:"change_id"`
	ChangeSeq     int64         `json:"change_seq"`
	OccurredAt    string        `json:"occurred_at"`
	Entry         EntrySnapshot `json:"entry"`
}

// ConfirmLedgerDraft transitions a pending entry to confirmed in one SQLite
// transaction while verifying and burning the one-time confirmation token.
func (a *App) ConfirmLedgerDraft(ctx context.Context, req ConfirmLedgerDraftRequest) (ConfirmLedgerDraftResult, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmLedgerDraftResult{}, err
	}
	draftID := strings.TrimSpace(req.DraftID)
	if strings.TrimSpace(req.ConfirmationToken) == "" {
		return ConfirmLedgerDraftResult{}, requireConfirmationError(ActionConfirmLedger, draftID, req.ExpectedRevision)
	}
	if draftID == "" {
		return ConfirmLedgerDraftResult{}, NewError(CodeInvalidArgument, false, "draft_id 必填").WithDetail("field", "draft_id")
	}
	if req.ExpectedRevision <= 0 {
		return ConfirmLedgerDraftResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ConfirmLedgerDraftResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)
	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out ConfirmLedgerDraftResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}

		// Verify token existence / single-use state before touching business state,
		// so reusing a consumed token is ALWAYS rejected even after entry status changes.
		if err := checkTokenNotReusedOrInvalidTx(ctx, tx, req.ConfirmationToken, ActionConfirmLedger, draftID, req.ExpectedRevision, now); err != nil {
			return err
		}

		before, err := loadEntrySnapshot(ctx, tx, draftID)
		if err != nil {
			return err
		}
		if before.Status != "pending" {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 当前状态为 %s，无法确认", draftID, before.Status)).WithDetail("entry_id", draftID)
		}

		tok, err := verifyConfirmationTokenTx(ctx, tx, req.ConfirmationToken, ActionConfirmLedger, draftID, req.ExpectedRevision, before.Revision, HashSnapshot(before), now)
		if err != nil {
			return err
		}

		after := before
		after.Status = "confirmed"
		after.PendingReason = nil
		after.ConfirmedAt = &nowStr
		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		if _, err := tx.ExecContext(ctx, `
			UPDATE ledger_entries
			SET status = 'confirmed', pending_reason = NULL, confirmed_at = ?
			WHERE entry_id = ? AND status = 'pending'`,
			nowStr, draftID,
		); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE ledger_entry_metadata
			SET revision = revision + 1, updated_at = ?
			WHERE entry_id = ? AND revision = ?`,
			nowStr, draftID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发确认导致版本冲突").WithDetail("entry_id", draftID)
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE review_queue
			SET status = 'confirmed', revision = ?, updated_at = ?
			WHERE draft_id = ? AND status IN ('pending','approved')`,
			after.Revision, nowStr, draftID,
		); err != nil {
			return err
		}

		auditKey := "confirm:" + tok.TokenID
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionEntryConfirm,
			PermissionUsed:   "C",
			ResourceRefs:     []string{draftID},
			EvidenceRefs:     []string{before.LineageID, tok.TokenID},
			IdempotencyKey:   auditKey,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		changePayload := struct {
			Before      EntrySnapshot `json:"before"`
			After       EntrySnapshot `json:"after"`
			Reason      string        `json:"reason,omitempty"`
			TokenID     string        `json:"token_id"`
			ConfirmedBy string        `json:"confirmed_by"`
		}{Before: before, After: after, Reason: reason, TokenID: tok.TokenID, ConfirmedBy: tok.IssuedBy}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "ledger_entry", draftID, "confirm", after.Revision, changePayload, auditEntry.AuditID, auditKey, actor, nowStr)
		if err != nil {
			return err
		}

		if err := consumeConfirmationTokenTx(ctx, tx, tok.TokenID, auditEntry.AuditID, nowStr); err != nil {
			return err
		}

		out = ConfirmLedgerDraftResult{
			EntryID:       draftID,
			Status:        after.Status,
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
			Entry:         after,
		}
		return nil
	})
	if err != nil {
		return ConfirmLedgerDraftResult{}, MapError(err)
	}
	return out, nil
}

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

// --- C-level: ledger.reverse ---

// ReverseLedgerEntryRequest reverses a confirmed ledger entry by creating an
// immutable compensating reversal entry while preserving the original record.
type ReverseLedgerEntryRequest struct {
	EntryID           string `json:"entry_id"`
	IdempotencyKey    string `json:"idempotency_key"`
	Reason            string `json:"reason"`
	ExpectedRevision  int    `json:"expected_revision"`
	ConfirmationToken string `json:"confirmation_token"`
	ActorType         string `json:"actor_type,omitempty"`
	ActorID           string `json:"actor_id,omitempty"`
	Entrypoint        string `json:"entrypoint,omitempty"`
	TraceID           string `json:"trace_id,omitempty"`
}

// ReverseLedgerEntryResult holds both the intact original entry and the newly
// created compensating reversal entry plus audit/changelog receipts.
type ReverseLedgerEntryResult struct {
	OriginalEntryID string        `json:"original_entry_id"`
	ReversalEntryID string        `json:"reversal_entry_id"`
	OriginalEntry   EntrySnapshot `json:"original_entry"`
	ReversalEntry   EntrySnapshot `json:"reversal_entry"`
	TokenID         string        `json:"token_id"`
	ConfirmedBy     string        `json:"confirmed_by"`
	AuditID         string        `json:"audit_id"`
	BeforeHash      string        `json:"before_hash"`
	AfterHash       string        `json:"after_hash"`
	PrevEventHash   string        `json:"prev_event_hash,omitempty"`
	EventHash       string        `json:"event_hash"`
	ChangeID        string        `json:"change_id"`
	ChangeSeq       int64         `json:"change_seq"`
	OccurredAt      string        `json:"occurred_at"`
}

func reversalDirection(orig string) string {
	switch orig {
	case "expense":
		return "refund"
	case "refund":
		return "expense"
	case "income":
		return "refund"
	default:
		return "transfer"
	}
}

// ReverseLedgerEntry appends a compensating reversal entry without physically
// deleting or overwriting the original confirmed entry.
func (a *App) ReverseLedgerEntry(ctx context.Context, req ReverseLedgerEntryRequest) (ReverseLedgerEntryResult, error) {
	if err := a.requireStore(); err != nil {
		return ReverseLedgerEntryResult{}, err
	}
	entryID := strings.TrimSpace(req.EntryID)
	if strings.TrimSpace(req.ConfirmationToken) == "" {
		return ReverseLedgerEntryResult{}, requireConfirmationError(ActionReverseLedger, entryID, req.ExpectedRevision)
	}
	if entryID == "" {
		return ReverseLedgerEntryResult{}, NewError(CodeInvalidArgument, false, "entry_id 必填").WithDetail("field", "entry_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ReverseLedgerEntryResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		return ReverseLedgerEntryResult{}, NewError(CodeInvalidArgument, false, "冲销必须提供 reason").WithDetail("field", "reason")
	}
	if req.ExpectedRevision <= 0 {
		return ReverseLedgerEntryResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ReverseLedgerEntryResult{}, err
	}

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out ReverseLedgerEntryResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if err := checkTokenNotReusedOrInvalidTx(ctx, tx, req.ConfirmationToken, ActionReverseLedger, entryID, req.ExpectedRevision, now); err != nil {
			return err
		}

		// Prevent reusing an idempotency_key with a different request.
		var existingKey bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM app_idempotency WHERE action = ? AND idempotency_key = ?)`, ActionEntryReverse, key).Scan(&existingKey); err != nil {
			return err
		}
		if existingKey {
			return NewError(CodeIdempotencyConflict, false, "该 idempotency_key 已被使用，请使用新键与新确认令牌").WithDetail("idempotency_key", key)
		}

		orig, err := loadEntrySnapshot(ctx, tx, entryID)
		if err != nil {
			return err
		}
		if orig.Status != "confirmed" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("仅已确认账目允许冲销（当前状态: %s）", orig.Status)).WithDetail("entry_id", entryID)
		}

		tok, err := verifyConfirmationTokenTx(ctx, tx, req.ConfirmationToken, ActionReverseLedger, entryID, req.ExpectedRevision, orig.Revision, HashSnapshot(orig), now)
		if err != nil {
			return err
		}

		// Check if already reversed via prior entry.reverse audit on this original entry.
		var alreadyReversed bool
		if err := tx.QueryRowContext(ctx, `
			SELECT EXISTS(
				SELECT 1 FROM audit_events
				WHERE action = ? AND json_extract(resource_refs, '$[0]') = ?
			)`, ActionEntryReverse, entryID,
		).Scan(&alreadyReversed); err != nil {
			return err
		}
		if alreadyReversed {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 已存在反向冲销记录，不能重复冲销", entryID)).WithDetail("entry_id", entryID)
		}

		revDir := reversalDirection(orig.Direction)
		var revCatID *string
		if orig.CategoryID != nil {
			var catKind, catStatus string
			if err := tx.QueryRowContext(ctx, `SELECT kind, status FROM category WHERE category_id = ?`, *orig.CategoryID).Scan(&catKind, &catStatus); err == nil {
				if catStatus == "active" && categoryCompatibleWithDirection(catKind, revDir) {
					v := *orig.CategoryID
					revCatID = &v
				}
			}
		}

		businessDate := now.Format(time.DateOnly)
		sourceID := "src_reversal_" + businessDate
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_sources(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status)
			VALUES(?, '账目反向冲销', 'manual', ?, ?, ?, 'active')
			ON CONFLICT(source_id) DO UPDATE SET last_success_at = excluded.last_success_at`,
			sourceID, nowStr, businessDate, businessDate,
		); err != nil {
			return err
		}

		revToken := model.NewRequestID()
		revEntryID := "led_rev_" + revToken
		revLineageID := "lin_rev_" + revToken
		epochMS := now.UnixMilli()

		var revMerchant string
		if orig.MerchantName != nil && strings.TrimSpace(*orig.MerchantName) != "" {
			revMerchant = "[冲销] " + *orig.MerchantName
		} else {
			revMerchant = "[冲销] " + orig.EntryID
		}
		revNote := fmt.Sprintf("reversal_of=%s; reason=%s", orig.EntryID, reason)

		revSnap := EntrySnapshot{
			EntryID:      revEntryID,
			OccurredAt:   nowStr,
			BusinessDate: businessDate,
			AmountMinor:  orig.AmountMinor,
			Currency:     orig.Currency,
			Direction:    revDir,
			AccountID:    orig.AccountID,
			CategoryID:   revCatID,
			MerchantName: &revMerchant,
			Note:         &revNote,
			Status:       "confirmed",
			ConfirmedAt:  &nowStr,
			LineageID:    revLineageID,
			SourceID:     sourceID,
			Revision:     1,
			SourceRefs:   []string{sourceID, "reversal_of:" + orig.EntryID},
			UpdatedAt:    &nowStr,
		}
		revModel := revSnap.toModelEntry(epochMS)
		revSnap.DedupeKey = store.DedupeKey(sourceID, revModel)
		revModel.DedupeKey = revSnap.DedupeKey
		revMatchFP := store.MatchFingerprint(revModel)

		rawRow, err := json.Marshal(struct {
			ReversalOf string        `json:"reversal_of"`
			Reason     string        `json:"reason"`
			Entry      EntrySnapshot `json:"entry"`
		}{ReversalOf: orig.EntryID, Reason: reason, Entry: revSnap})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, raw_label, imported_at, raw_row)
			VALUES(?, ?, ?, ?, ?, ?, ?)`,
			revLineageID, sourceID, HashSnapshot(revSnap), revEntryID, revMerchant, nowStr, string(rawRow),
		); err != nil {
			return err
		}

		// 1. Insert compensating reversal entry (original ledger_entries row is untouched!).
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_entries(
				entry_id, occurred_at, business_date, amount_minor, currency, direction,
				account_id, category_id, merchant_name, note, status, pending_reason,
				confirmed_at, excluded_reason, dedupe_key, import_batch_id, lineage_id,
				external_ref, source_id, match_fingerprint, occurred_at_epoch_ms
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', NULL, ?, NULL, ?, NULL, ?, NULL, ?, ?, ?)`,
			revSnap.EntryID, revSnap.OccurredAt, revSnap.BusinessDate, revSnap.AmountMinor, revSnap.Currency, revSnap.Direction,
			revSnap.AccountID, nullableStr(revSnap.CategoryID), revMerchant, revNote, nowStr,
			revSnap.DedupeKey, revSnap.LineageID, sourceID, revMatchFP, epochMS,
		); err != nil {
			return err
		}

		revRefsJSON, err := json.Marshal(revSnap.SourceRefs)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, updated_at)
			VALUES(?, 1, ?, ?)`,
			revSnap.EntryID, string(revRefsJSON), nowStr,
		); err != nil {
			return err
		}

		// Bump original entry metadata revision via CAS without touching original entry data.
		res, err := tx.ExecContext(ctx, `
			UPDATE ledger_entry_metadata
			SET revision = revision + 1, updated_at = ?
			WHERE entry_id = ? AND revision = ?`,
			nowStr, orig.EntryID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发冲销导致版本冲突").WithDetail("entry_id", orig.EntryID)
		}

		origAfter := orig
		origAfter.Revision = orig.Revision + 1
		origAfter.UpdatedAt = &nowStr

		// 2. Hash-chained audit event linking both original & reversal entries.
		beforeHash := HashSnapshot(orig)
		afterHash := HashSnapshot(struct {
			Original EntrySnapshot `json:"original"`
			Reversal EntrySnapshot `json:"reversal"`
		}{Original: origAfter, Reversal: revSnap})
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionEntryReverse,
			PermissionUsed:   "C",
			ResourceRefs:     []string{orig.EntryID, revSnap.EntryID},
			EvidenceRefs:     []string{orig.LineageID, revSnap.LineageID, tok.TokenID},
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Append changelog rows for the new reversal entry and the original entry linkage.
		revChangePayload := struct {
			ReversalOf  string        `json:"reversal_of"`
			After       EntrySnapshot `json:"after"`
			Reason      string        `json:"reason"`
			TokenID     string        `json:"token_id"`
			ConfirmedBy string        `json:"confirmed_by"`
		}{ReversalOf: orig.EntryID, After: revSnap, Reason: reason, TokenID: tok.TokenID, ConfirmedBy: tok.IssuedBy}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "ledger_entry", revSnap.EntryID, "create", 1, revChangePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		origChangePayload := struct {
			ReversedBy  string        `json:"reversed_by"`
			Before      EntrySnapshot `json:"before"`
			After       EntrySnapshot `json:"after"`
			Reason      string        `json:"reason"`
			TokenID     string        `json:"token_id"`
			ConfirmedBy string        `json:"confirmed_by"`
		}{ReversedBy: revSnap.EntryID, Before: orig, After: origAfter, Reason: reason, TokenID: tok.TokenID, ConfirmedBy: tok.IssuedBy}
		if _, _, err := appendChangelog(ctx, tx, "ledger_entry", orig.EntryID, "update", origAfter.Revision, origChangePayload, auditEntry.AuditID, key+":orig", actor, nowStr); err != nil {
			return err
		}

		// 4. Burn confirmation token atomically in the same transaction.
		if err := consumeConfirmationTokenTx(ctx, tx, tok.TokenID, auditEntry.AuditID, nowStr); err != nil {
			return err
		}

		out = ReverseLedgerEntryResult{
			OriginalEntryID: orig.EntryID,
			ReversalEntryID: revSnap.EntryID,
			OriginalEntry:   origAfter,
			ReversalEntry:   revSnap,
			TokenID:         tok.TokenID,
			ConfirmedBy:     tok.IssuedBy,
			AuditID:         auditEntry.AuditID,
			BeforeHash:      auditEntry.BeforeHash,
			AfterHash:       auditEntry.AfterHash,
			PrevEventHash:   auditEntry.PrevEventHash,
			EventHash:       auditEntry.EventHash,
			ChangeID:        changeID,
			ChangeSeq:       changeSeq,
			OccurredAt:      nowStr,
		}
		return saveIdempotency(ctx, tx, ActionEntryReverse, key, actor, HashSnapshot(req), out, nowStr)
	})
	if err != nil {
		return ReverseLedgerEntryResult{}, MapError(err)
	}
	return out, nil
}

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

// --- R/D/C: anomalies.list / triage_draft / confirm_triage ---

// AnomalyQuery filters persisted event_cases (spec/agent-api.md §3).
type AnomalyQuery struct {
	Status   string `json:"status,omitempty"`
	Severity string `json:"severity,omitempty"`
	Kind     string `json:"kind,omitempty"`
	Since    string `json:"since,omitempty"`
	Cursor   string `json:"cursor,omitempty"`
	PageSize int    `json:"page_size,omitempty"`
}

// AnomalyQueryResult is returned by App.QueryAnomalies.
type AnomalyQueryResult struct {
	Items      []model.EventCase `json:"items"`
	Total      int               `json:"total"`
	NextCursor *string           `json:"next_cursor"`
	Coverage   model.Coverage    `json:"coverage"`
	AsOf       time.Time         `json:"-"`
}

type anomalyCursor struct {
	DetectedAt string `json:"d"`
	CaseID     string `json:"i"`
}

// QueryAnomalies queries event_cases newest-first with cursor pagination.
func (a *App) QueryAnomalies(ctx context.Context, q AnomalyQuery) (AnomalyQueryResult, error) {
	if err := a.requireStore(); err != nil {
		return AnomalyQueryResult{}, err
	}
	asOf := a.now().In(model.Shanghai)

	status := strings.ToLower(strings.TrimSpace(q.Status))
	switch status {
	case "", "all", "detected", "open", "resolved", "ignored", "observing", "archived":
	default:
		return AnomalyQueryResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的异常状态: %q", q.Status)).WithDetail("field", "status")
	}
	severity := strings.ToLower(strings.TrimSpace(q.Severity))
	switch severity {
	case "", "all", "urgent", "attention", "notice":
	default:
		return AnomalyQueryResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的异常级别: %q", q.Severity)).WithDetail("field", "severity")
	}
	kind := strings.ToLower(strings.TrimSpace(q.Kind))
	sinceT, hasSince, err := parseRangeBoundary("since", q.Since, false)
	if err != nil {
		return AnomalyQueryResult{}, err
	}
	pageSize, err := normalizePageSize(q.PageSize)
	if err != nil {
		return AnomalyQueryResult{}, err
	}

	var cur *anomalyCursor
	if strings.TrimSpace(q.Cursor) != "" {
		c, err := decodeCursor[anomalyCursor]("ecur_", strings.TrimSpace(q.Cursor))
		if err != nil || c.CaseID == "" {
			return AnomalyQueryResult{}, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
		}
		cur = &c
	}

	out := AnomalyQueryResult{Items: []model.EventCase{}, Coverage: model.EmptyCoverage(), AsOf: asOf}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		out.Coverage = computeCoverage(sources, earliestCoverageStart(sources, asOf), dayStartShanghai(asOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT case_id, kind, severity, status, resource_refs, dedupe_key, detected_at, revision
			FROM event_cases
			ORDER BY detected_at DESC, case_id DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		var matched []model.EventCase
		for rows.Next() {
			var c model.EventCase
			var refsRaw string
			if err := rows.Scan(&c.CaseID, &c.Kind, &c.Severity, &c.Status, &refsRaw, &c.DedupeKey, &c.DetectedAt, &c.Revision); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(refsRaw), &c.ResourceRefs); err != nil {
				return err
			}
			if c.ResourceRefs == nil {
				c.ResourceRefs = []string{}
			}
			if status != "" && status != "all" && c.Status != status {
				continue
			}
			if severity != "" && severity != "all" && c.Severity != severity {
				continue
			}
			if kind != "" && c.Kind != kind {
				continue
			}
			if hasSince {
				dt, ok, err := parseRangeBoundary("detected_at", c.DetectedAt, false)
				if err != nil || !ok || dt.Before(sinceT) {
					continue
				}
			}
			matched = append(matched, c)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		out.Total = len(matched)
		for _, item := range matched {
			if cur != nil {
				if item.DetectedAt > cur.DetectedAt || (item.DetectedAt == cur.DetectedAt && item.CaseID >= cur.CaseID) {
					continue
				}
			}
			if len(out.Items) == pageSize {
				last := out.Items[len(out.Items)-1]
				next := encodeCursor("ecur_", anomalyCursor{DetectedAt: last.DetectedAt, CaseID: last.CaseID})
				out.NextCursor = &next
				break
			}
			out.Items = append(out.Items, item)
		}
		return nil
	})
	if err != nil {
		return AnomalyQueryResult{}, MapError(err)
	}
	return out, nil
}

// AnomalyTriageDraftRequest creates a D-level staged triage proposal for an anomaly.
type AnomalyTriageDraftRequest struct {
	AnomalyID      string   `json:"anomaly_id"`
	Disposition    string   `json:"disposition"` // ignore|link|split|request_review
	Links          []string `json:"links,omitempty"`
	Note           string   `json:"note,omitempty"`
	IdempotencyKey string   `json:"idempotency_key"`
	ActorType      string   `json:"actor_type,omitempty"`
	ActorID        string   `json:"actor_id,omitempty"`
	Entrypoint     string   `json:"entrypoint,omitempty"`
	TraceID        string   `json:"trace_id,omitempty"`
}

// AnomalyTriageDraftResult is returned by DraftAnomalyTriage.
type AnomalyTriageDraftResult struct {
	TriageDraftID       string          `json:"triage_draft_id"`
	AnomalyID           string          `json:"anomaly_id"`
	ExpectedRevision    int             `json:"expected_revision"`
	ProposedDisposition string          `json:"proposed_disposition"`
	TargetStatus        string          `json:"target_status"`
	Links               []string        `json:"links"`
	Note                string          `json:"note"`
	Evidence            []string        `json:"evidence"`
	Before              model.EventCase `json:"before"`
	AuditID             string          `json:"audit_id"`
	AfterHash           string          `json:"after_hash"`
	EventHash           string          `json:"event_hash"`
	OccurredAt          string          `json:"occurred_at"`
	IdempotentReplay    bool            `json:"idempotent_replay"`
}

// ConfirmAnomalyTriageRequest confirms a staged anomaly triage draft using a
// single-use confirmation_token and expected_revision.
type ConfirmAnomalyTriageRequest struct {
	TriageDraftID     string `json:"triage_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	ActorType         string `json:"actor_type,omitempty"`
	ActorID           string `json:"actor_id,omitempty"`
	Entrypoint        string `json:"entrypoint,omitempty"`
	TraceID           string `json:"trace_id,omitempty"`
}

// ConfirmAnomalyTriageResult is returned by ConfirmAnomalyTriage.
type ConfirmAnomalyTriageResult struct {
	AnomalyID      string          `json:"anomaly_id"`
	TriageRecordID string          `json:"triage_record_id"`
	Disposition    string          `json:"disposition"`
	Status         string          `json:"status"`
	Revision       int             `json:"revision"`
	Anomaly        model.EventCase `json:"anomaly"`
	TokenID        string          `json:"token_id"`
	ConfirmedBy    string          `json:"confirmed_by"`
	AuditID        string          `json:"audit_id"`
	BeforeHash     string          `json:"before_hash"`
	AfterHash      string          `json:"after_hash"`
	PrevEventHash  string          `json:"prev_event_hash,omitempty"`
	EventHash      string          `json:"event_hash"`
	ChangeID       string          `json:"change_id"`
	ChangeSeq      int64           `json:"change_seq"`
	OccurredAt     string          `json:"occurred_at"`
}

type anomalyTriageStoredPayload struct {
	Disposition string   `json:"disposition"`
	Links       []string `json:"links"`
	Note        string   `json:"note"`
}

func targetStatusForDisposition(disposition string) (string, error) {
	switch disposition {
	case "ignore":
		return "ignored", nil
	case "link", "split":
		return "resolved", nil
	case "request_review":
		return "observing", nil
	default:
		return "", NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的异常处置方式: %q（可选 ignore|link|split|request_review）", disposition)).WithDetail("field", "disposition")
	}
}

// DraftAnomalyTriage creates a D-level triage proposal without modifying event_cases.
func (a *App) DraftAnomalyTriage(ctx context.Context, req AnomalyTriageDraftRequest) (AnomalyTriageDraftResult, error) {
	if err := a.requireStore(); err != nil {
		return AnomalyTriageDraftResult{}, err
	}
	anomalyID := strings.TrimSpace(req.AnomalyID)
	if anomalyID == "" {
		return AnomalyTriageDraftResult{}, NewError(CodeInvalidArgument, false, "anomaly_id 必填").WithDetail("field", "anomaly_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return AnomalyTriageDraftResult{}, err
	}
	disposition := strings.ToLower(strings.TrimSpace(req.Disposition))
	targetStatus, err := targetStatusForDisposition(disposition)
	if err != nil {
		return AnomalyTriageDraftResult{}, err
	}
	links, err := cleanIDFilter("links", req.Links)
	if err != nil {
		return AnomalyTriageDraftResult{}, err
	}
	if links == nil {
		links = []string{}
	}
	if (disposition == "link" || disposition == "split") && len(links) == 0 {
		return AnomalyTriageDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("disposition=%s 必须提供至少一个 links 引用", disposition)).WithDetail("field", "links")
	}
	note := strings.TrimSpace(req.Note)
	if len(note) > 4096 {
		return AnomalyTriageDraftResult{}, NewError(CodeInvalidArgument, false, "note 长度超过 4096 字节上限").WithDetail("field", "note")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AnomalyTriageDraftResult{}, err
	}

	payload := anomalyTriageStoredPayload{
		Disposition: disposition,
		Links:       links,
		Note:        note,
	}
	inputHash := HashSnapshot(struct {
		Action     string                     `json:"action"`
		AnomalyID  string                     `json:"anomaly_id"`
		ActorType  string                     `json:"actor_type"`
		ActorID    string                     `json:"actor_id"`
		Entrypoint string                     `json:"entrypoint"`
		Payload    anomalyTriageStoredPayload `json:"payload"`
	}{Action: ActionAnomalyTriageDraft, AnomalyID: anomalyID, ActorType: actor.Type, ActorID: actor.ID, Entrypoint: actor.Entrypoint, Payload: payload})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var out AnomalyTriageDraftResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if saved, hit, err := lookupIdempotency[AnomalyTriageDraftResult](ctx, tx, ActionAnomalyTriageDraft, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			out = saved
			return nil
		}

		before, err := loadAnomalyTx(ctx, tx, anomalyID)
		if err != nil {
			return err
		}
		if before.Status == "archived" {
			return NewError(CodeInvalidArgument, false, "已归档异常不可再分诊").WithDetail("anomaly_id", anomalyID)
		}

		draftID := "trgd_" + model.NewRequestID()
		evidence := append([]string{}, before.ResourceRefs...)
		seenEv := map[string]bool{}
		for _, r := range evidence {
			seenEv[r] = true
		}
		for _, l := range links {
			if !seenEv[l] {
				evidence = append(evidence, l)
				seenEv[l] = true
			}
		}

		payloadBytes, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		previewBytes, err := json.Marshal(struct {
			Before       model.EventCase `json:"before"`
			TargetStatus string          `json:"target_status"`
			Evidence     []string        `json:"evidence"`
		}{Before: before, TargetStatus: targetStatus, Evidence: evidence})
		if err != nil {
			return err
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionAnomalyTriageDraft,
			PermissionUsed:   "D",
			ResourceRefs:     []string{anomalyID, draftID},
			EvidenceRefs:     evidence,
			IdempotencyKey:   key,
			ExpectedRevision: before.Revision,
			BeforeHash:       HashSnapshot(before),
			AfterHash:        HashSnapshot(payload),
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
			) VALUES (?, 'anomaly_triage', ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
			draftID, anomalyID, before.Revision, key,
			actor.Type, actor.ID, actor.Entrypoint, string(payloadBytes), string(previewBytes),
			auditEntry.AuditID, nowStr, nowStr,
		); err != nil {
			return err
		}

		out = AnomalyTriageDraftResult{
			TriageDraftID:       draftID,
			AnomalyID:           anomalyID,
			ExpectedRevision:    before.Revision,
			ProposedDisposition: disposition,
			TargetStatus:        targetStatus,
			Links:               links,
			Note:                note,
			Evidence:            evidence,
			Before:              before,
			AuditID:             auditEntry.AuditID,
			AfterHash:           auditEntry.AfterHash,
			EventHash:           auditEntry.EventHash,
			OccurredAt:          nowStr,
			IdempotentReplay:    false,
		}
		return saveIdempotency(ctx, tx, ActionAnomalyTriageDraft, key, actor, inputHash, out, nowStr)
	})
	if err != nil {
		return AnomalyTriageDraftResult{}, MapError(err)
	}
	return out, nil
}

// ConfirmAnomalyTriage confirms a staged anomaly triage draft using a single-use
// confirmation_token and expected_revision without deleting or overwriting history.
func (a *App) ConfirmAnomalyTriage(ctx context.Context, req ConfirmAnomalyTriageRequest) (ConfirmAnomalyTriageResult, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmAnomalyTriageResult{}, err
	}
	draftID := strings.TrimSpace(req.TriageDraftID)
	if strings.TrimSpace(req.ConfirmationToken) == "" {
		return ConfirmAnomalyTriageResult{}, requireConfirmationError(ActionConfirmAnomalyTriage, draftID, req.ExpectedRevision)
	}
	if draftID == "" {
		return ConfirmAnomalyTriageResult{}, NewError(CodeInvalidArgument, false, "triage_draft_id 必填").WithDetail("field", "triage_draft_id")
	}
	if req.ExpectedRevision <= 0 {
		return ConfirmAnomalyTriageResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ConfirmAnomalyTriageResult{}, err
	}

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out ConfirmAnomalyTriageResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if err := checkTokenNotReusedOrInvalidTx(ctx, tx, req.ConfirmationToken, ActionConfirmAnomalyTriage, draftID, req.ExpectedRevision, now); err != nil {
			return err
		}

		draft, err := loadWorkflowDraftTx(ctx, tx, draftID, "anomaly_triage")
		if err != nil {
			return err
		}
		if draft.State != "pending" {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("异常分诊草稿 %s 当前状态为 %s，无法确认", draftID, draft.State)).WithDetail("triage_draft_id", draftID)
		}

		before, err := loadAnomalyTx(ctx, tx, draft.TargetID)
		if err != nil {
			return err
		}
		if before.Revision != draft.BaseRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("异常 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", draft.TargetID, draft.BaseRevision, before.Revision)).
				WithDetail("anomaly_id", draft.TargetID)
		}

		summaryHash := HashSnapshot(struct {
			DraftID     string          `json:"draft_id"`
			TargetID    string          `json:"target_id"`
			PayloadJSON string          `json:"payload_json"`
			Anomaly     model.EventCase `json:"anomaly"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, Anomaly: before})

		tok, err := verifyConfirmationTokenTx(ctx, tx, req.ConfirmationToken, ActionConfirmAnomalyTriage, draftID, req.ExpectedRevision, before.Revision, summaryHash, now)
		if err != nil {
			return err
		}

		var payload anomalyTriageStoredPayload
		if err := json.Unmarshal([]byte(draft.PayloadJSON), &payload); err != nil {
			return err
		}
		targetStatus, err := targetStatusForDisposition(payload.Disposition)
		if err != nil {
			return err
		}

		mergedRefs := append([]string{}, before.ResourceRefs...)
		seen := map[string]bool{}
		for _, r := range mergedRefs {
			seen[r] = true
		}
		for _, l := range payload.Links {
			if !seen[l] {
				mergedRefs = append(mergedRefs, l)
				seen[l] = true
			}
		}

		after := before
		after.Status = targetStatus
		after.ResourceRefs = mergedRefs
		after.Revision = before.Revision + 1

		mergedRefsJSON, err := json.Marshal(mergedRefs)
		if err != nil {
			return err
		}

		// 1. Update event_cases via CAS (NEVER DELETE).
		res, err := tx.ExecContext(ctx, `
			UPDATE event_cases
			SET status = ?, resource_refs = ?, revision = revision + 1
			WHERE case_id = ? AND revision = ?`,
			after.Status, string(mergedRefsJSON), before.CaseID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发处置异常导致版本冲突").WithDetail("anomaly_id", before.CaseID)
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
			Action:           ActionAnomalyConfirmTriage,
			PermissionUsed:   "C",
			ResourceRefs:     []string{before.CaseID, draftID},
			EvidenceRefs:     append([]string{draft.AuditID, tok.TokenID}, mergedRefs...),
			IdempotencyKey:   auditKey,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Append immutable triage history record.
		triageRecordID := "trgr_" + model.NewRequestID()
		linksJSON, err := json.Marshal(payload.Links)
		if err != nil {
			return err
		}
		beforeJSON, err := json.Marshal(before)
		if err != nil {
			return err
		}
		afterJSON, err := json.Marshal(after)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO anomaly_triage_records(
				triage_record_id, case_id, triage_draft_id, disposition, links_json, note,
				before_json, after_json, revision_before, revision_after, audit_id, occurred_at
			) VALUES (?, ?, ?, ?, ?, nullif(?, ''), ?, ?, ?, ?, ?, ?)`,
			triageRecordID, before.CaseID, draftID, payload.Disposition, string(linksJSON), payload.Note,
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

		changePayload := struct {
			TriageRecordID string          `json:"triage_record_id"`
			TriageDraftID  string          `json:"triage_draft_id"`
			Disposition    string          `json:"disposition"`
			Links          []string        `json:"links"`
			Note           string          `json:"note,omitempty"`
			Before         model.EventCase `json:"before"`
			After          model.EventCase `json:"after"`
			TokenID        string          `json:"token_id"`
			ConfirmedBy    string          `json:"confirmed_by"`
		}{
			TriageRecordID: triageRecordID, TriageDraftID: draftID, Disposition: payload.Disposition,
			Links: payload.Links, Note: payload.Note, Before: before, After: after,
			TokenID: tok.TokenID, ConfirmedBy: tok.IssuedBy,
		}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "anomaly", before.CaseID, "status_change", after.Revision, changePayload, auditEntry.AuditID, auditKey, actor, nowStr)
		if err != nil {
			return err
		}

		// 5. Burn confirmation token atomically.
		if err := consumeConfirmationTokenTx(ctx, tx, tok.TokenID, auditEntry.AuditID, nowStr); err != nil {
			return err
		}

		out = ConfirmAnomalyTriageResult{
			AnomalyID:      before.CaseID,
			TriageRecordID: triageRecordID,
			Disposition:    payload.Disposition,
			Status:         after.Status,
			Revision:       after.Revision,
			Anomaly:        after,
			TokenID:        tok.TokenID,
			ConfirmedBy:    tok.IssuedBy,
			AuditID:        auditEntry.AuditID,
			BeforeHash:     auditEntry.BeforeHash,
			AfterHash:      auditEntry.AfterHash,
			PrevEventHash:  auditEntry.PrevEventHash,
			EventHash:      auditEntry.EventHash,
			ChangeID:       changeID,
			ChangeSeq:      changeSeq,
			OccurredAt:     nowStr,
		}
		return nil
	})
	if err != nil {
		return ConfirmAnomalyTriageResult{}, MapError(err)
	}
	return out, nil
}

// --- R & D: amortization.preview / amortization.draft_apply ---

// AmortizationSlice represents one period slice in an amortization schedule.
type AmortizationSlice struct {
	SliceID        string `json:"slice_id,omitempty"`
	Index          int    `json:"index"`
	PeriodStart    string `json:"period_start"`
	PeriodEnd      string `json:"period_end"`
	AmountMinor    int64  `json:"amount_minor"`
	RemainderMinor int64  `json:"remainder_minor"`
	Currency       string `json:"currency"`
	Status         string `json:"status"`
}

// AmortizationPreviewRequest configures App.PreviewAmortization.
type AmortizationPreviewRequest struct {
	SourceEntryID string              `json:"source_entry_id"`
	Method        string              `json:"method"` // straight_line|custom
	StartDate     string              `json:"start_date"`
	EndDate       string              `json:"end_date"`
	Currency      string              `json:"currency,omitempty"`
	CustomSlices  []AmortizationSlice `json:"custom_slices,omitempty"`
	CustomWeights []int64             `json:"custom_weights,omitempty"`
}

// AmortizationPreviewResult is returned by App.PreviewAmortization (read-only).
type AmortizationPreviewResult struct {
	PreviewHash       string              `json:"preview_hash"`
	SourceEntryID     string              `json:"source_entry_id"`
	SourceRevision    int                 `json:"source_revision"`
	AccountID         string              `json:"account_id"`
	Method            string              `json:"method"`
	Currency          string              `json:"currency"`
	TotalAmountMinor  int64               `json:"total_amount_minor"`
	Schedule          []AmortizationSlice `json:"schedule"`
	RoundingRemainder int64               `json:"rounding_remainder"`
	RoundingMode      string              `json:"rounding_mode"`
	SourceRefs        []string            `json:"source_refs"`
	AsOf              time.Time           `json:"-"`
}

// AmortizationDraftApplyRequest stages an amortization schedule as a D-level draft.
type AmortizationDraftApplyRequest struct {
	PreviewHash    string              `json:"preview_hash"`
	SourceEntryID  string              `json:"source_entry_id"`
	Schedule       []AmortizationSlice `json:"schedule"`
	Method         string              `json:"method,omitempty"`
	IdempotencyKey string              `json:"idempotency_key"`
	ActorType      string              `json:"actor_type,omitempty"`
	ActorID        string              `json:"actor_id,omitempty"`
	Entrypoint     string              `json:"entrypoint,omitempty"`
	TraceID        string              `json:"trace_id,omitempty"`
}

// AmortizationDraftApplyResult is returned by App.DraftApplyAmortization.
type AmortizationDraftApplyResult struct {
	DraftID           string              `json:"draft_id"`
	SourceEntryID     string              `json:"source_entry_id"`
	SourceRevision    int                 `json:"source_revision"`
	PreviewHash       string              `json:"preview_hash"`
	Method            string              `json:"method"`
	RoundingRemainder int64               `json:"rounding_remainder"`
	CreatedSlices     []AmortizationSlice `json:"created_slices"`
	AuditID           string              `json:"audit_id"`
	AfterHash         string              `json:"after_hash"`
	EventHash         string              `json:"event_hash"`
	OccurredAt        string              `json:"occurred_at"`
	IdempotentReplay  bool                `json:"idempotent_replay"`
}

func buildMonthlyPeriods(startStr, endStr string) ([][2]string, error) {
	start, err := time.ParseInLocation(time.DateOnly, startStr, model.Shanghai)
	if err != nil {
		return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("start_date 格式无效（需 YYYY-MM-DD）: %q", startStr)).WithDetail("field", "start_date")
	}
	end, err := time.ParseInLocation(time.DateOnly, endStr, model.Shanghai)
	if err != nil {
		return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("end_date 格式无效（需 YYYY-MM-DD）: %q", endStr)).WithDetail("field", "end_date")
	}
	if start.After(end) {
		return nil, NewError(CodeInvalidRange, false, fmt.Sprintf("start_date %s 不能晚于 end_date %s", startStr, endStr))
	}
	periods := [][2]string{}
	cur := start
	for !cur.After(end) {
		monthEnd := time.Date(cur.Year(), cur.Month()+1, 0, 0, 0, 0, 0, model.Shanghai)
		pEnd := monthEnd
		if end.Before(pEnd) {
			pEnd = end
		}
		periods = append(periods, [2]string{cur.Format(time.DateOnly), pEnd.Format(time.DateOnly)})
		cur = monthEnd.AddDate(0, 0, 1)
		if len(periods) > 240 {
			return nil, NewError(CodeInvalidArgument, false, "摊销跨度超过 240 期上限").WithDetail("field", "end_date")
		}
	}
	return periods, nil
}

type canonicalAmortSlice struct {
	PeriodStart string `json:"period_start"`
	PeriodEnd   string `json:"period_end"`
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
}

func computeAmortizationPreviewHash(sourceEntryID string, sourceRevision int, currency string, schedule []AmortizationSlice) string {
	canon := make([]canonicalAmortSlice, len(schedule))
	for i, s := range schedule {
		c := s.Currency
		if c == "" {
			c = currency
		}
		canon[i] = canonicalAmortSlice{
			PeriodStart: s.PeriodStart,
			PeriodEnd:   s.PeriodEnd,
			AmountMinor: s.AmountMinor,
			Currency:    c,
		}
	}
	return HashSnapshot(struct {
		SourceEntryID  string                `json:"source_entry_id"`
		SourceRevision int                   `json:"source_revision"`
		Currency       string                `json:"currency"`
		Schedule       []canonicalAmortSlice `json:"schedule"`
	}{
		SourceEntryID:  sourceEntryID,
		SourceRevision: sourceRevision,
		Currency:       currency,
		Schedule:       canon,
	})
}

// PreviewAmortization generates a read-only integer-exact amortization schedule
// with explicit rounding_remainder and conservation check (spec/money-and-currency.md §3).
func (a *App) PreviewAmortization(ctx context.Context, req AmortizationPreviewRequest) (AmortizationPreviewResult, error) {
	if err := a.requireStore(); err != nil {
		return AmortizationPreviewResult{}, err
	}
	sourceID := strings.TrimSpace(req.SourceEntryID)
	if sourceID == "" {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "source_entry_id 必填").WithDetail("field", "source_entry_id")
	}
	method := strings.ToLower(strings.TrimSpace(req.Method))
	if method == "" {
		method = "straight_line"
	}
	if method != "straight_line" && method != "custom" {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的摊销方式: %q（可选 straight_line|custom）", req.Method)).WithDetail("field", "method")
	}
	periods, err := buildMonthlyPeriods(strings.TrimSpace(req.StartDate), strings.TrimSpace(req.EndDate))
	if err != nil {
		return AmortizationPreviewResult{}, err
	}
	reqCurrency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if reqCurrency != "" && !validCurrency(reqCurrency) {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", req.Currency)).WithDetail("field", "currency")
	}

	asOf := a.now().In(model.Shanghai)
	var src EntrySnapshot
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		src, err = loadEntrySnapshot(ctx, tx, sourceID)
		return err
	})
	if err != nil {
		return AmortizationPreviewResult{}, MapError(err)
	}
	if src.Status != "confirmed" {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销源账必须为已确认状态（当前状态: %s）", src.Status)).WithDetail("source_entry_id", sourceID)
	}
	if reqCurrency != "" && reqCurrency != src.Currency {
		return AmortizationPreviewResult{}, NewError(CodeCurrencyMixed, false, fmt.Sprintf("请求币种 %s 与源账币种 %s 不一致，禁止隐式换算", reqCurrency, src.Currency))
	}

	var schedule []AmortizationSlice
	var roundingRemainder int64
	roundingMode := "last_slice_remainder"

	switch method {
	case "straight_line":
		n := int64(len(periods))
		q := src.AmountMinor / n
		r := src.AmountMinor - q*n
		roundingRemainder = r
		schedule = make([]AmortizationSlice, len(periods))
		for i, p := range periods {
			amt := q
			rem := int64(0)
			if i == len(periods)-1 {
				amt = q + r
				rem = r
			}
			schedule[i] = AmortizationSlice{
				Index:          i,
				PeriodStart:    p[0],
				PeriodEnd:      p[1],
				AmountMinor:    amt,
				RemainderMinor: rem,
				Currency:       src.Currency,
				Status:         "preview",
			}
		}

	case "custom":
		if len(req.CustomSlices) > 0 {
			roundingMode = "custom_explicit"
			var sum int64
			schedule = make([]AmortizationSlice, len(req.CustomSlices))
			for i, cs := range req.CustomSlices {
				if _, err := buildMonthlyPeriods(strings.TrimSpace(cs.PeriodStart), strings.TrimSpace(cs.PeriodEnd)); err != nil {
					return AmortizationPreviewResult{}, err
				}
				if cs.AmountMinor < 0 {
					return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "自定义摊销切片金额不能为负数").WithDetail("field", "custom_slices")
				}
				c := strings.ToUpper(strings.TrimSpace(cs.Currency))
				if c != "" && c != src.Currency {
					return AmortizationPreviewResult{}, NewError(CodeCurrencyMixed, false, fmt.Sprintf("自定义切片币种 %s 与源账币种 %s 不一致", c, src.Currency))
				}
				sum, err = checkedAddInt64(sum, cs.AmountMinor)
				if err != nil {
					return AmortizationPreviewResult{}, err
				}
				schedule[i] = AmortizationSlice{
					Index:          i,
					PeriodStart:    strings.TrimSpace(cs.PeriodStart),
					PeriodEnd:      strings.TrimSpace(cs.PeriodEnd),
					AmountMinor:    cs.AmountMinor,
					RemainderMinor: cs.RemainderMinor,
					Currency:       src.Currency,
					Status:         "preview",
				}
			}
			if sum != src.AmountMinor {
				return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("自定义摊销切片总额 %d 与源账金额 %d 不守恒", sum, src.AmountMinor)).WithDetail("field", "custom_slices")
			}
		} else if len(req.CustomWeights) > 0 {
			roundingMode = "largest_remainder"
			if len(req.CustomWeights) != len(periods) {
				return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("custom_weights 长度 %d 必须等于分摊期数 %d", len(req.CustomWeights), len(periods))).WithDetail("field", "custom_weights")
			}
			totalWeight := big.NewInt(0)
			for _, w := range req.CustomWeights {
				if w <= 0 {
					return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "custom_weights 各项必须为正整数").WithDetail("field", "custom_weights")
				}
				totalWeight.Add(totalWeight, big.NewInt(w))
			}
			type remEntry struct {
				idx int
				rem *big.Int
			}
			floors := make([]int64, len(periods))
			rems := make([]remEntry, len(periods))
			var floorSum int64
			amtBig := big.NewInt(src.AmountMinor)
			for i, w := range req.CustomWeights {
				num := new(big.Int).Mul(amtBig, big.NewInt(w))
				q, r := new(big.Int).QuoRem(num, totalWeight, new(big.Int))
				if !q.IsInt64() {
					return AmortizationPreviewResult{}, NewError("YUNSHU_AMOUNT_OVERFLOW", false, "摊销中间计算溢出 int64")
				}
				floors[i] = q.Int64()
				floorSum += floors[i]
				rems[i] = remEntry{idx: i, rem: r}
			}
			leftover := src.AmountMinor - floorSum
			roundingRemainder = leftover
			sort.Slice(rems, func(i, j int) bool {
				cmp := rems[i].rem.Cmp(rems[j].rem)
				if cmp != 0 {
					return cmp > 0
				}
				return rems[i].idx < rems[j].idx
			})
			bonus := make([]int64, len(periods))
			for k := int64(0); k < leftover; k++ {
				bonus[rems[k].idx]++
			}
			schedule = make([]AmortizationSlice, len(periods))
			for i, p := range periods {
				schedule[i] = AmortizationSlice{
					Index:          i,
					PeriodStart:    p[0],
					PeriodEnd:      p[1],
					AmountMinor:    floors[i] + bonus[i],
					RemainderMinor: bonus[i],
					Currency:       src.Currency,
					Status:         "preview",
				}
			}
		} else {
			return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "method=custom 必须提供 custom_slices 或 custom_weights").WithDetail("field", "method")
		}
	}

	// Verify integer conservation invariant before returning.
	var checkSum int64
	for _, sl := range schedule {
		if checkSum, err = checkedAddInt64(checkSum, sl.AmountMinor); err != nil {
			return AmortizationPreviewResult{}, err
		}
	}
	if checkSum != src.AmountMinor {
		return AmortizationPreviewResult{}, NewError(CodeInvalidArgument, false, "摊销表守恒校验失败")
	}

	refs := append([]string{src.EntryID, src.LineageID}, src.SourceRefs...)
	return AmortizationPreviewResult{
		PreviewHash:       computeAmortizationPreviewHash(src.EntryID, src.Revision, src.Currency, schedule),
		SourceEntryID:     src.EntryID,
		SourceRevision:    src.Revision,
		AccountID:         src.AccountID,
		Method:            method,
		Currency:          src.Currency,
		TotalAmountMinor:  src.AmountMinor,
		Schedule:          schedule,
		RoundingRemainder: roundingRemainder,
		RoundingMode:      roundingMode,
		SourceRefs:        refs,
		AsOf:              asOf,
	}, nil
}

// DraftApplyAmortization persists a D-level staged amortization schedule in
// preview state without mutating confirmed cash-basis ledger totals.
func (a *App) DraftApplyAmortization(ctx context.Context, req AmortizationDraftApplyRequest) (AmortizationDraftApplyResult, error) {
	if err := a.requireStore(); err != nil {
		return AmortizationDraftApplyResult{}, err
	}
	sourceID := strings.TrimSpace(req.SourceEntryID)
	if sourceID == "" {
		return AmortizationDraftApplyResult{}, NewError(CodeInvalidArgument, false, "source_entry_id 必填").WithDetail("field", "source_entry_id")
	}
	previewHash := strings.TrimSpace(req.PreviewHash)
	if previewHash == "" {
		return AmortizationDraftApplyResult{}, NewError(CodeInvalidArgument, false, "preview_hash 必填").WithDetail("field", "preview_hash")
	}
	if len(req.Schedule) == 0 {
		return AmortizationDraftApplyResult{}, NewError(CodeInvalidArgument, false, "schedule 不能为空").WithDetail("field", "schedule")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return AmortizationDraftApplyResult{}, err
	}
	method := strings.ToLower(strings.TrimSpace(req.Method))
	if method == "" {
		method = "straight_line"
	}
	if method != "straight_line" && method != "custom" {
		return AmortizationDraftApplyResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的摊销方式: %q", req.Method)).WithDetail("field", "method")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AmortizationDraftApplyResult{}, err
	}

	inputHash := HashSnapshot(struct {
		Action        string              `json:"action"`
		PreviewHash   string              `json:"preview_hash"`
		SourceEntryID string              `json:"source_entry_id"`
		Method        string              `json:"method"`
		Schedule      []AmortizationSlice `json:"schedule"`
		ActorType     string              `json:"actor_type"`
		ActorID       string              `json:"actor_id"`
		Entrypoint    string              `json:"entrypoint"`
	}{
		Action: ActionAmortizationDraftApply, PreviewHash: previewHash, SourceEntryID: sourceID,
		Method: method, Schedule: req.Schedule, ActorType: actor.Type, ActorID: actor.ID, Entrypoint: actor.Entrypoint,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var out AmortizationDraftApplyResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if saved, hit, err := lookupIdempotency[AmortizationDraftApplyResult](ctx, tx, ActionAmortizationDraftApply, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			out = saved
			return nil
		}

		src, err := loadEntrySnapshot(ctx, tx, sourceID)
		if err != nil {
			return err
		}
		if src.Status != "confirmed" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销源账必须为已确认状态（当前状态: %s）", src.Status)).WithDetail("source_entry_id", sourceID)
		}

		var sum, totalRemainder int64
		norm := make([]AmortizationSlice, len(req.Schedule))
		for i, sl := range req.Schedule {
			ps := strings.TrimSpace(sl.PeriodStart)
			pe := strings.TrimSpace(sl.PeriodEnd)
			if _, err := buildMonthlyPeriods(ps, pe); err != nil {
				return err
			}
			if sl.AmountMinor < 0 || sl.RemainderMinor < 0 {
				return NewError(CodeInvalidArgument, false, "摊销切片金额与余数不能为负数").WithDetail("field", "schedule")
			}
			cur := strings.ToUpper(strings.TrimSpace(sl.Currency))
			if cur == "" {
				cur = src.Currency
			}
			if cur != src.Currency {
				return NewError(CodeCurrencyMixed, false, fmt.Sprintf("切片币种 %s 与源账币种 %s 不一致", cur, src.Currency))
			}
			sum, err = checkedAddInt64(sum, sl.AmountMinor)
			if err != nil {
				return err
			}
			totalRemainder, err = checkedAddInt64(totalRemainder, sl.RemainderMinor)
			if err != nil {
				return err
			}
			norm[i] = AmortizationSlice{
				SliceID:        "am_" + model.NewRequestID(),
				Index:          i,
				PeriodStart:    ps,
				PeriodEnd:      pe,
				AmountMinor:    sl.AmountMinor,
				RemainderMinor: sl.RemainderMinor,
				Currency:       cur,
				Status:         "preview",
			}
		}
		if sum != src.AmountMinor {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("摊销切片合计 %d 与源账金额 %d 不相等，拒绝建草稿", sum, src.AmountMinor)).WithDetail("field", "schedule")
		}

		expectedHash := computeAmortizationPreviewHash(src.EntryID, src.Revision, src.Currency, norm)
		if previewHash != expectedHash {
			// Check if preview_hash matched an earlier revision of the source entry.
			for rev := 1; rev < src.Revision; rev++ {
				if previewHash == computeAmortizationPreviewHash(src.EntryID, rev, src.Currency, norm) {
					return NewError(CodeRevisionConflict, false, "源账在预览后已发生版本变更，请重新运行 amortization.preview").WithDetail("source_entry_id", sourceID)
				}
			}
			return NewError(CodeRevisionConflict, false, "preview_hash 与当前源账快照或 schedule 不匹配，请重新运行 amortization.preview").WithDetail("preview_hash", previewHash)
		}

		draftID := "amdrf_" + model.NewRequestID()
		refsJSON, err := json.Marshal([]string{src.EntryID, src.LineageID, previewHash})
		if err != nil {
			return err
		}

		for _, sl := range norm {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO amortization_slices(
					slice_id, draft_id, source_entry_id, slice_index, period_start, period_end,
					amount_minor, currency, method, schedule_hash, remainder_minor, status, source_refs, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'preview', ?, ?)`,
				sl.SliceID, draftID, src.EntryID, sl.Index, sl.PeriodStart, sl.PeriodEnd,
				sl.AmountMinor, sl.Currency, method, previewHash, sl.RemainderMinor, string(refsJSON), nowStr,
			); err != nil {
				return err
			}
		}

		payloadBytes, err := json.Marshal(struct {
			PreviewHash string              `json:"preview_hash"`
			Method      string              `json:"method"`
			Schedule    []AmortizationSlice `json:"schedule"`
		}{PreviewHash: previewHash, Method: method, Schedule: norm})
		if err != nil {
			return err
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionAmortizationDraftApply,
			PermissionUsed:   "D",
			ResourceRefs:     []string{src.EntryID, draftID},
			EvidenceRefs:     []string{src.LineageID, previewHash},
			IdempotencyKey:   key,
			ExpectedRevision: src.Revision,
			BeforeHash:       HashSnapshot(src),
			AfterHash:        HashSnapshot(norm),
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
			) VALUES (?, 'amortization_apply', ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
			draftID, src.EntryID, src.Revision, key,
			actor.Type, actor.ID, actor.Entrypoint, string(payloadBytes), string(payloadBytes),
			auditEntry.AuditID, nowStr, nowStr,
		); err != nil {
			return err
		}

		out = AmortizationDraftApplyResult{
			DraftID:           draftID,
			SourceEntryID:     src.EntryID,
			SourceRevision:    src.Revision,
			PreviewHash:       previewHash,
			Method:            method,
			RoundingRemainder: totalRemainder,
			CreatedSlices:     norm,
			AuditID:           auditEntry.AuditID,
			AfterHash:         auditEntry.AfterHash,
			EventHash:         auditEntry.EventHash,
			OccurredAt:        nowStr,
			IdempotentReplay:  false,
		}
		return saveIdempotency(ctx, tx, ActionAmortizationDraftApply, key, actor, inputHash, out, nowStr)
	})
	if err != nil {
		return AmortizationDraftApplyResult{}, MapError(err)
	}
	return out, nil
}

// --- R & D: investments.positions / investments.reconcile_draft ---

// InvestmentPositionsQuery filters read-only security positions.
type InvestmentPositionsQuery struct {
	AsOf        string   `json:"as_of,omitempty"`
	AccountIDs  []string `json:"account_ids,omitempty"`
	Symbol      string   `json:"symbol,omitempty"`
	IncludeLots bool     `json:"include_lots,omitempty"`
}

// InvestmentLot represents a read-only holding lot snapshot.
type InvestmentLot struct {
	AssetID         string  `json:"asset_id"`
	QuantityDecimal *string `json:"quantity_decimal"`
	Currency        string  `json:"currency"`
	ValuationAt     *string `json:"valuation_at"`
}

// InvestmentPosition is the read-only projection of a security asset.
type InvestmentPosition struct {
	AssetID          string          `json:"asset_id"`
	AccountID        string          `json:"account_id"`
	Symbol           string          `json:"symbol"`
	AssetClass       *string         `json:"asset_class"`
	QuantityDecimal  *string         `json:"quantity_decimal"`
	CostMinor        *int64          `json:"cost_minor"`
	MarketValueMinor *int64          `json:"market_value_minor"`
	Currency         string          `json:"currency"`
	ValuationStatus  string          `json:"valuation_status"`
	PriceAsOf        *string         `json:"price_as_of"`
	PriceSource      *string         `json:"price_source"`
	Stale            bool            `json:"stale"`
	Lots             []InvestmentLot `json:"lots,omitempty"`
}

// InvestmentPositionsResult is returned by App.QueryInvestmentPositions (strictly read-only).
type InvestmentPositionsResult struct {
	Positions     []InvestmentPosition `json:"positions"`
	ValuationTime *string              `json:"valuation_time"`
	PriceSources  []string             `json:"price_sources"`
	StaleAfter    string               `json:"stale_after"`
	StaleCount    int                  `json:"stale_count"`
	Coverage      model.Coverage       `json:"coverage"`
	AsOf          time.Time            `json:"-"`
}

func deriveSymbolFromAssetID(assetID string) string {
	s := strings.TrimPrefix(assetID, "ast_")
	s = strings.TrimPrefix(s, "sec_")
	return strings.ToUpper(s)
}

// QueryInvestmentPositions reads security holdings strictly read-only, marking
// stale or missing valuations honestly (unknown stays nil, never 0).
func (a *App) QueryInvestmentPositions(ctx context.Context, q InvestmentPositionsQuery) (InvestmentPositionsResult, error) {
	if err := a.requireStore(); err != nil {
		return InvestmentPositionsResult{}, err
	}
	asOf := a.now().In(model.Shanghai)
	if strings.TrimSpace(q.AsOf) != "" {
		t, ok, err := parseRangeBoundary("as_of", q.AsOf, true)
		if err != nil || !ok {
			return InvestmentPositionsResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("as_of 时间格式无效: %q", q.AsOf)).WithDetail("field", "as_of")
		}
		asOf = t.In(model.Shanghai)
	}
	acctIDs, err := cleanIDFilter("account_ids", q.AccountIDs)
	if err != nil {
		return InvestmentPositionsResult{}, err
	}
	acctFilter := map[string]bool{}
	for _, id := range acctIDs {
		acctFilter[id] = true
	}
	symFilter := strings.ToUpper(strings.TrimSpace(q.Symbol))

	out := InvestmentPositionsResult{
		Positions:    []InvestmentPosition{},
		PriceSources: []string{},
		StaleAfter:   "PT24H",
		Coverage:     model.EmptyCoverage(),
		AsOf:         asOf,
	}

	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		out.Coverage = computeCoverage(sources, earliestCoverageStart(sources, asOf), dayStartShanghai(asOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT asset_id, account_id, asset_class, quantity_decimal,
			       market_value_minor, currency, valuation_status, valuation_at, valuation_source_id
			FROM assets
			WHERE asset_type = 'security'
			ORDER BY account_id ASC, asset_id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		seenSrc := map[string]bool{}
		var latestValTime time.Time
		hasValTime := false

		for rows.Next() {
			var assetID, accountID, currency, valStatus string
			var assetClass, qty, valAt, valSrc sql.NullString
			var mv sql.NullInt64
			if err := rows.Scan(&assetID, &accountID, &assetClass, &qty, &mv, &currency, &valStatus, &valAt, &valSrc); err != nil {
				return err
			}
			if len(acctFilter) > 0 && !acctFilter[accountID] {
				continue
			}
			sym := deriveSymbolFromAssetID(assetID)
			if symFilter != "" && sym != symFilter && strings.ToUpper(assetID) != symFilter {
				continue
			}

			pos := InvestmentPosition{
				AssetID:         assetID,
				AccountID:       accountID,
				Symbol:          sym,
				Currency:        currency,
				ValuationStatus: valStatus,
				Stale:           valStatus != "observed",
			}
			if assetClass.Valid {
				v := assetClass.String
				pos.AssetClass = &v
			}
			if qty.Valid {
				v := qty.String
				pos.QuantityDecimal = &v
			}
			if mv.Valid {
				v := mv.Int64
				pos.MarketValueMinor = &v
			} else {
				pos.Stale = true
			}
			if valAt.Valid {
				v := valAt.String
				pos.PriceAsOf = &v
				if vt, err := time.Parse(time.RFC3339Nano, v); err == nil {
					if asOf.Sub(vt) > defaultInvestmentStaleAfter || vt.After(asOf) {
						pos.Stale = true
					}
					if !hasValTime || vt.After(latestValTime) {
						latestValTime = vt
						hasValTime = true
					}
				} else {
					pos.Stale = true
				}
			} else {
				pos.Stale = true
			}
			if valSrc.Valid {
				v := valSrc.String
				pos.PriceSource = &v
				if !seenSrc[v] {
					seenSrc[v] = true
					out.PriceSources = append(out.PriceSources, v)
				}
			}
			if q.IncludeLots {
				pos.Lots = []InvestmentLot{{
					AssetID:         pos.AssetID,
					QuantityDecimal: pos.QuantityDecimal,
					Currency:        pos.Currency,
					ValuationAt:     pos.PriceAsOf,
				}}
			}
			if pos.Stale {
				out.StaleCount++
			}
			out.Positions = append(out.Positions, pos)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if hasValTime {
			s := latestValTime.In(model.Shanghai).Format(time.RFC3339)
			out.ValuationTime = &s
		}
		sort.Strings(out.PriceSources)
		return nil
	})
	if err != nil {
		return InvestmentPositionsResult{}, MapError(err)
	}
	return out, nil
}

// ObservedPosition is one broker/statement position supplied to investments.reconcile_draft.
type ObservedPosition struct {
	AssetID          string `json:"asset_id,omitempty"`
	Symbol           string `json:"symbol"`
	QuantityDecimal  string `json:"quantity_decimal"`
	MarketValueMinor *int64 `json:"market_value_minor,omitempty"`
	Currency         string `json:"currency"`
}

// InvestmentReconcileDraftRequest builds a D-level reconciliation diff draft ONLY.
// It NEVER executes orders, trades, transfers, or balance mutations.
type InvestmentReconcileDraftRequest struct {
	AccountID         string             `json:"account_id"`
	StatementRef      string             `json:"statement_ref"`
	ObservedPositions []ObservedPosition `json:"observed_positions"`
	IdempotencyKey    string             `json:"idempotency_key"`
	ActorType         string             `json:"actor_type,omitempty"`
	ActorID           string             `json:"actor_id,omitempty"`
	Entrypoint        string             `json:"entrypoint,omitempty"`
	TraceID           string             `json:"trace_id,omitempty"`
}

// InvestmentReconcileDiff describes a single position reconciliation discrepancy.
type InvestmentReconcileDiff struct {
	Kind                    string  `json:"kind"` // missing_in_ledger|missing_in_statement|quantity_mismatch|valuation_mismatch|currency_mismatch|matched
	AssetID                 string  `json:"asset_id,omitempty"`
	Symbol                  string  `json:"symbol"`
	LedgerQuantityDecimal   *string `json:"ledger_quantity_decimal"`
	ObservedQuantityDecimal *string `json:"observed_quantity_decimal"`
	LedgerValueMinor        *int64  `json:"ledger_market_value_minor"`
	ObservedValueMinor      *int64  `json:"observed_market_value_minor"`
	ValueDeltaMinor         *int64  `json:"market_value_delta_minor"`
	LedgerCurrency          string  `json:"ledger_currency,omitempty"`
	ObservedCurrency        string  `json:"observed_currency,omitempty"`
}

// InvestmentReconcileDraftResult is returned by App.DraftInvestmentReconcile.
type InvestmentReconcileDraftResult struct {
	DraftID               string                    `json:"draft_id"`
	AccountID             string                    `json:"account_id"`
	StatementRef          string                    `json:"statement_ref"`
	Differences           []InvestmentReconcileDiff `json:"differences"`
	Evidence              []string                  `json:"evidence"`
	TradeExecutionAllowed bool                      `json:"trade_execution_allowed"`
	AuditID               string                    `json:"audit_id"`
	AfterHash             string                    `json:"after_hash"`
	EventHash             string                    `json:"event_hash"`
	OccurredAt            string                    `json:"occurred_at"`
	IdempotentReplay      bool                      `json:"idempotent_replay"`
}

func parseExactDecimal(raw string) (*big.Rat, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, fmt.Errorf("empty decimal")
	}
	lower := strings.ToLower(s)
	if strings.ContainsAny(lower, "einfan+ ") || strings.Contains(lower, "nan") {
		return nil, fmt.Errorf("invalid decimal %q", raw)
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() < 0 {
		return nil, fmt.Errorf("decimal must be non-negative: %q", raw)
	}
	return r, nil
}

// DraftInvestmentReconcile compares observed statement positions against stored
// security assets and persists a D-level diff draft only (no trade execution).
func (a *App) DraftInvestmentReconcile(ctx context.Context, req InvestmentReconcileDraftRequest) (InvestmentReconcileDraftResult, error) {
	if err := a.requireStore(); err != nil {
		return InvestmentReconcileDraftResult{}, err
	}
	accountID := strings.TrimSpace(req.AccountID)
	if accountID == "" {
		return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "account_id 必填").WithDetail("field", "account_id")
	}
	statementRef := strings.TrimSpace(req.StatementRef)
	if statementRef == "" {
		return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "statement_ref 必填").WithDetail("field", "statement_ref")
	}
	if len(statementRef) > 512 {
		return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "statement_ref 长度超过 512 字节上限").WithDetail("field", "statement_ref")
	}
	if len(req.ObservedPositions) == 0 {
		return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "observed_positions 至少需要 1 项").WithDetail("field", "observed_positions")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return InvestmentReconcileDraftResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return InvestmentReconcileDraftResult{}, err
	}

	cleanedObs := make([]ObservedPosition, len(req.ObservedPositions))
	seenSym := map[string]bool{}
	for i, op := range req.ObservedPositions {
		sym := strings.ToUpper(strings.TrimSpace(op.Symbol))
		if sym == "" || len(sym) > 64 {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "observed_positions.symbol 必填且长度不超过 64").WithDetail("field", "observed_positions")
		}
		if seenSym[sym] {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("observed_positions 包含重复 symbol: %s", sym)).WithDetail("field", "observed_positions")
		}
		seenSym[sym] = true
		if _, err := parseExactDecimal(op.QuantityDecimal); err != nil {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("observed_positions[%d].quantity_decimal 无效: %v", i, err)).WithDetail("field", "observed_positions")
		}
		if op.MarketValueMinor != nil && *op.MarketValueMinor < 0 {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, "market_value_minor 不能为负数").WithDetail("field", "observed_positions")
		}
		cur := strings.ToUpper(strings.TrimSpace(op.Currency))
		if !validCurrency(cur) {
			return InvestmentReconcileDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("observed_positions[%d].currency 无效: %q", i, op.Currency)).WithDetail("field", "observed_positions")
		}
		cleanedObs[i] = ObservedPosition{
			AssetID:          strings.TrimSpace(op.AssetID),
			Symbol:           sym,
			QuantityDecimal:  strings.TrimSpace(op.QuantityDecimal),
			MarketValueMinor: op.MarketValueMinor,
			Currency:         cur,
		}
	}

	inputHash := HashSnapshot(struct {
		Action            string             `json:"action"`
		AccountID         string             `json:"account_id"`
		StatementRef      string             `json:"statement_ref"`
		ObservedPositions []ObservedPosition `json:"observed_positions"`
		ActorType         string             `json:"actor_type"`
		ActorID           string             `json:"actor_id"`
		Entrypoint        string             `json:"entrypoint"`
	}{
		Action: ActionInvestmentReconcileDraft, AccountID: accountID, StatementRef: statementRef,
		ObservedPositions: cleanedObs, ActorType: actor.Type, ActorID: actor.ID, Entrypoint: actor.Entrypoint,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var out InvestmentReconcileDraftResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if saved, hit, err := lookupIdempotency[InvestmentReconcileDraftResult](ctx, tx, ActionInvestmentReconcileDraft, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			out = saved
			return nil
		}

		// Verify account exists.
		var acctExists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account WHERE account_id = ?) OR EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, accountID, accountID).Scan(&acctExists); err != nil {
			return err
		}
		if !acctExists {
			return NewError(CodeNotFound, false, fmt.Sprintf("账户不存在: %s", accountID)).WithDetail("account_id", accountID)
		}

		type storedSec struct {
			assetID  string
			symbol   string
			qty      *string
			mv       *int64
			currency string
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT asset_id, quantity_decimal, market_value_minor, currency
			FROM assets
			WHERE asset_type = 'security' AND account_id = ?
			ORDER BY asset_id ASC`, accountID)
		if err != nil {
			return err
		}
		defer rows.Close()

		bySym := map[string]storedSec{}
		byID := map[string]storedSec{}
		evidence := []string{statementRef}
		for rows.Next() {
			var s storedSec
			var qty sql.NullString
			var mv sql.NullInt64
			if err := rows.Scan(&s.assetID, &qty, &mv, &s.currency); err != nil {
				return err
			}
			s.symbol = deriveSymbolFromAssetID(s.assetID)
			if qty.Valid {
				v := qty.String
				s.qty = &v
			}
			if mv.Valid {
				v := mv.Int64
				s.mv = &v
			}
			bySym[s.symbol] = s
			byID[s.assetID] = s
			evidence = append(evidence, s.assetID)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		matchedIDs := map[string]bool{}
		diffs := make([]InvestmentReconcileDiff, 0, len(cleanedObs))

		for _, obs := range cleanedObs {
			obsQty := obs.QuantityDecimal
			st, ok := byID[obs.AssetID]
			if !ok {
				st, ok = bySym[obs.Symbol]
			}
			if !ok {
				diffs = append(diffs, InvestmentReconcileDiff{
					Kind:                    "missing_in_ledger",
					AssetID:                 obs.AssetID,
					Symbol:                  obs.Symbol,
					ObservedQuantityDecimal: &obsQty,
					ObservedValueMinor:      obs.MarketValueMinor,
					ObservedCurrency:        obs.Currency,
				})
				continue
			}
			matchedIDs[st.assetID] = true

			var valDelta *int64
			if st.mv != nil && obs.MarketValueMinor != nil && st.currency == obs.Currency {
				d := *obs.MarketValueMinor - *st.mv
				valDelta = &d
			}

			diffKind := "matched"
			if st.currency != obs.Currency {
				diffKind = "currency_mismatch"
			} else {
				qtyMismatch := false
				if st.qty == nil {
					qtyMismatch = true
				} else {
					r1, err1 := parseExactDecimal(*st.qty)
					r2, err2 := parseExactDecimal(obs.QuantityDecimal)
					if err1 != nil || err2 != nil || r1.Cmp(r2) != 0 {
						qtyMismatch = true
					}
				}
				if qtyMismatch {
					diffKind = "quantity_mismatch"
				} else if (st.mv == nil) != (obs.MarketValueMinor == nil) || (valDelta != nil && *valDelta != 0) {
					diffKind = "valuation_mismatch"
				}
			}

			diffs = append(diffs, InvestmentReconcileDiff{
				Kind:                    diffKind,
				AssetID:                 st.assetID,
				Symbol:                  obs.Symbol,
				LedgerQuantityDecimal:   st.qty,
				ObservedQuantityDecimal: &obsQty,
				LedgerValueMinor:        st.mv,
				ObservedValueMinor:      obs.MarketValueMinor,
				ValueDeltaMinor:         valDelta,
				LedgerCurrency:          st.currency,
				ObservedCurrency:        obs.Currency,
			})
		}

		for _, st := range byID {
			if matchedIDs[st.assetID] {
				continue
			}
			diffs = append(diffs, InvestmentReconcileDiff{
				Kind:                  "missing_in_statement",
				AssetID:               st.assetID,
				Symbol:                st.symbol,
				LedgerQuantityDecimal: st.qty,
				LedgerValueMinor:      st.mv,
				LedgerCurrency:        st.currency,
			})
		}
		sort.Slice(diffs, func(i, j int) bool {
			if diffs[i].Symbol != diffs[j].Symbol {
				return diffs[i].Symbol < diffs[j].Symbol
			}
			return diffs[i].Kind < diffs[j].Kind
		})

		draftID := "invrec_" + model.NewRequestID()
		payloadBytes, err := json.Marshal(struct {
			AccountID         string             `json:"account_id"`
			StatementRef      string             `json:"statement_ref"`
			ObservedPositions []ObservedPosition `json:"observed_positions"`
		}{AccountID: accountID, StatementRef: statementRef, ObservedPositions: cleanedObs})
		if err != nil {
			return err
		}
		previewBytes, err := json.Marshal(struct {
			Differences           []InvestmentReconcileDiff `json:"differences"`
			TradeExecutionAllowed bool                      `json:"trade_execution_allowed"`
		}{Differences: diffs, TradeExecutionAllowed: false})
		if err != nil {
			return err
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionInvestmentReconcileDraft,
			PermissionUsed: "D",
			ResourceRefs:   []string{accountID, draftID},
			EvidenceRefs:   evidence,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      HashSnapshot(diffs),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_workflow_drafts(
				draft_id, kind, target_id, base_revision, state, idempotency_key,
				actor_type, actor_id, entrypoint, payload_json, preview_json,
				audit_id, applied_audit_id, created_at, updated_at
			) VALUES (?, 'investment_reconcile', ?, 1, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
			draftID, accountID, key,
			actor.Type, actor.ID, actor.Entrypoint, string(payloadBytes), string(previewBytes),
			auditEntry.AuditID, nowStr, nowStr,
		); err != nil {
			return err
		}

		out = InvestmentReconcileDraftResult{
			DraftID:               draftID,
			AccountID:             accountID,
			StatementRef:          statementRef,
			Differences:           diffs,
			Evidence:              evidence,
			TradeExecutionAllowed: false,
			AuditID:               auditEntry.AuditID,
			AfterHash:             auditEntry.AfterHash,
			EventHash:             auditEntry.EventHash,
			OccurredAt:            nowStr,
			IdempotentReplay:      false,
		}
		return saveIdempotency(ctx, tx, ActionInvestmentReconcileDraft, key, actor, inputHash, out, nowStr)
	})
	if err != nil {
		return InvestmentReconcileDraftResult{}, MapError(err)
	}
	return out, nil
}
