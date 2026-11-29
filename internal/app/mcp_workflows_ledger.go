package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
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
