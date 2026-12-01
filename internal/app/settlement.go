package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

// ActionEntrySettle audits recording (or superseding) a per-entry settlement.
const ActionEntrySettle = "entry.settlement_record"

// EntrySettlementInput describes a per-entry settlement attached during RecordEntry
// or recorded later via RecordEntrySettlement (spec/money-and-currency.md §4.2).
type EntrySettlementInput struct {
	SettlementMode        string  `json:"settlement_mode"`                   // actual_billed|fx_snapshot
	SettlementCurrency    string  `json:"settlement_currency,omitempty"`     // defaults to DefaultCurrency ("CNY")
	SettlementAmountMinor int64   `json:"settlement_amount_minor,omitempty"` // required (>0) in actual_billed mode
	SettlementDate        string  `json:"settlement_date,omitempty"`         // YYYY-MM-DD; defaults to entry business_date
	FXSnapshotID          *string `json:"fx_snapshot_id,omitempty"`          // optional in fx_snapshot mode
	BusinessDate          string  `json:"business_date,omitempty"`           // YYYY-MM-DD for fx_snapshot lookup; defaults to settlement_date
	RateRef               *string `json:"rate_ref,omitempty"`
	SourceRef             *string `json:"source_ref,omitempty"`

	// Optional inline FX snapshot fields for fx_snapshot mode when FXSnapshotID is omitted
	// and caller confirms an explicit rational rate atomically with the settlement.
	RateNum           int64  `json:"rate_num,omitempty"`
	RateDen           int64  `json:"rate_den,omitempty"`
	RateTimestamp     string `json:"rate_timestamp,omitempty"`
	StaleAfterSeconds int64  `json:"stale_after_seconds,omitempty"`
}

// EntrySettlementWriteRequest records or supersedes a per-entry settlement with
// idempotency, audit trail, and changelog.
type EntrySettlementWriteRequest struct {
	IdempotencyKey string   `json:"idempotency_key"`
	ActorType      string   `json:"actor_type,omitempty"`
	ActorID        string   `json:"actor_id,omitempty"`
	Entrypoint     string   `json:"entrypoint,omitempty"`
	TraceID        string   `json:"trace_id,omitempty"`
	Reason         string   `json:"reason,omitempty"`
	EvidenceRefs   []string `json:"evidence_refs,omitempty"`

	EntrySettlementInput
}

// EntrySettlementWriteResult is the durable receipt returned by RecordEntrySettlement.
type EntrySettlementWriteResult struct {
	SettlementID     string                `json:"settlement_id"`
	EntryID          string                `json:"entry_id"`
	AuditID          string                `json:"audit_id"`
	BeforeHash       string                `json:"before_hash,omitempty"`
	AfterHash        string                `json:"after_hash"`
	PrevEventHash    string                `json:"prev_event_hash,omitempty"`
	EventHash        string                `json:"event_hash"`
	ChangeID         string                `json:"change_id"`
	ChangeSeq        int64                 `json:"change_seq"`
	OccurredAt       string                `json:"occurred_at"`
	IdempotentReplay bool                  `json:"idempotent_replay"`
	Settlement       model.EntrySettlement `json:"settlement"`
	Snapshot         *model.FXRateSnapshot `json:"snapshot,omitempty"`
}

func (a *App) resolveSettlementActor(actorType, actorID, entrypoint, traceID string) (resolvedActor, error) {
	ep := strings.TrimSpace(entrypoint)
	if ep == "desktop" {
		ep = "native"
	}
	return a.resolveActorFields(actorType, actorID, ep, traceID)
}

func normalizeEntrySettlementInput(in EntrySettlementInput, defaultCurrency string) (EntrySettlementInput, error) {
	mode := strings.ToLower(strings.TrimSpace(in.SettlementMode))
	if mode != "actual_billed" && mode != "fx_snapshot" {
		return EntrySettlementInput{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 settlement_mode: %q（仅支持 actual_billed 或 fx_snapshot）", in.SettlementMode)).WithDetail("field", "settlement_mode")
	}
	cur := strings.ToUpper(strings.TrimSpace(in.SettlementCurrency))
	if cur == "" {
		cur = defaultCurrency
	}
	cur, err := validateSupportedCurrency("settlement_currency", cur)
	if err != nil {
		return EntrySettlementInput{}, err
	}
	if in.SettlementAmountMinor < 0 {
		return EntrySettlementInput{}, NewError(CodeInvalidArgument, false, "settlement_amount_minor 不能为负数").WithDetail("field", "settlement_amount_minor")
	}
	if mode == "actual_billed" && in.SettlementAmountMinor <= 0 {
		return EntrySettlementInput{}, NewError(CodeInvalidArgument, false, "actual_billed 模式必须提供正整数 settlement_amount_minor").WithDetail("field", "settlement_amount_minor")
	}
	if strings.TrimSpace(in.SettlementDate) != "" {
		d, _, err := parseBusinessDate("settlement_date", in.SettlementDate)
		if err != nil {
			return EntrySettlementInput{}, err
		}
		in.SettlementDate = d
	} else {
		in.SettlementDate = ""
	}
	if strings.TrimSpace(in.BusinessDate) != "" {
		d, _, err := parseBusinessDate("business_date", in.BusinessDate)
		if err != nil {
			return EntrySettlementInput{}, err
		}
		in.BusinessDate = d
	} else {
		in.BusinessDate = ""
	}
	in.FXSnapshotID = trimOptionalString(in.FXSnapshotID)
	in.RateRef = trimOptionalString(in.RateRef)
	in.SourceRef = trimOptionalString(in.SourceRef)
	in.RateTimestamp = strings.TrimSpace(in.RateTimestamp)

	if mode == "fx_snapshot" && in.FXSnapshotID == nil && (in.RateNum != 0 || in.RateDen != 0) {
		if in.RateNum <= 0 || in.RateDen <= 0 {
			return EntrySettlementInput{}, NewError(CodeInvalidArgument, false, "rate_num 与 rate_den 必须同为正整数").WithDetail("field", "rate_num")
		}
		if in.RateRef == nil {
			return EntrySettlementInput{}, NewError(CodeInvalidArgument, false, "内联汇率快照必须提供 rate_ref").WithDetail("field", "rate_ref")
		}
		if in.RateTimestamp != "" {
			if _, err := time.Parse(time.RFC3339Nano, in.RateTimestamp); err != nil {
				return EntrySettlementInput{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("rate_timestamp 必须是 RFC3339 时间: %q", in.RateTimestamp)).WithDetail("field", "rate_timestamp")
			}
		}
		if in.StaleAfterSeconds < 0 {
			return EntrySettlementInput{}, NewError(CodeInvalidArgument, false, "stale_after_seconds 不能为负数").WithDetail("field", "stale_after_seconds")
		}
	}

	in.SettlementMode = mode
	in.SettlementCurrency = cur
	return in, nil
}

func reducePositiveRational(num, den int64) (int64, int64, error) {
	if num <= 0 || den <= 0 {
		return 0, 0, NewError(CodeInvalidArgument, false, "汇率分子和分母必须为正整数")
	}
	bn := big.NewInt(num)
	bd := big.NewInt(den)
	g := new(big.Int).GCD(nil, nil, bn, bd)
	bn.Quo(bn, g)
	bd.Quo(bd, g)
	if !bn.IsInt64() || !bd.IsInt64() {
		return 0, 0, NewError(model.CodeAmountOverflow, false, "有效汇率超出 int64 范围")
	}
	return bn.Int64(), bd.Int64(), nil
}

func loadFXSnapshotByIDTx(ctx context.Context, tx *sql.Tx, snapshotID string) (*model.FXRateSnapshot, error) {
	var snap model.FXRateSnapshot
	err := tx.QueryRowContext(ctx, `
		SELECT snapshot_id, base_currency, quote_currency, rate_num, rate_den,
		       rate_ref, rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds,
		       rounding_mode, confirmed_by, audit_id, created_at
		FROM fx_rate_snapshot
		WHERE snapshot_id = ?`, snapshotID,
	).Scan(
		&snap.SnapshotID, &snap.BaseCurrency, &snap.QuoteCurrency, &snap.RateNum, &snap.RateDen,
		&snap.RateRef, &snap.RateTimestamp, &snap.RateTimestampEpochMS, &snap.StaleAfterSeconds,
		&snap.RoundingMode, &snap.ConfirmedBy, &snap.AuditID, &snap.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, NewError(CodeNotFound, false, fmt.Sprintf("找不到汇率快照 %s", snapshotID)).WithDetail("fx_snapshot_id", snapshotID)
	}
	if err != nil {
		return nil, err
	}
	return &snap, nil
}

// applyEntrySettlementTx validates, resolves FX snapshots (by ID, inline creation, or business-date lookup),
// writes audit_events + optional fx_rate_snapshot + entry_settlement (superseding any prior active
// settlement for (entry_id, settlement_currency)) + changelog inside the caller's transaction.
func (a *App) applyEntrySettlementTx(
	ctx context.Context,
	tx *sql.Tx,
	actor resolvedActor,
	auditIdemKey string,
	changelogIdemKey string,
	nowStr string,
	entryID string,
	entryCurrency string,
	entryAmountMinor int64,
	entryBusinessDate string,
	entryStatus string,
	lineageID string,
	in EntrySettlementInput,
	reason string,
	evidenceRefs []string,
) (EntrySettlementWriteResult, error) {
	if entryStatus == "voided" {
		return EntrySettlementWriteResult{}, NewError(CodeInvalidArgument, false, "已作废账目不能登记结算").WithDetail("entry_id", entryID)
	}
	if entryAmountMinor <= 0 {
		return EntrySettlementWriteResult{}, NewError(CodeInvalidArgument, false, "原始账目金额必须为正整数").WithDetail("entry_id", entryID)
	}

	settlementDate := in.SettlementDate
	if settlementDate == "" {
		settlementDate = entryBusinessDate
	}
	lookupDate := in.BusinessDate
	if lookupDate == "" {
		lookupDate = settlementDate
	}

	settlementID := "stl_" + model.NewRequestID()
	var settledAmount, effNum, effDen int64
	var fxSnapID, rateRef *string
	var createdSnap *model.FXRateSnapshot

	rateRef = in.RateRef

	switch in.SettlementMode {
	case "actual_billed":
		settledAmount = in.SettlementAmountMinor
		var err error
		effNum, effDen, err = model.ComputeEffectiveRational(entryAmountMinor, entryCurrency, settledAmount, in.SettlementCurrency)
		if err != nil {
			var fxErr *model.FXError
			if errors.As(err, &fxErr) {
				return EntrySettlementWriteResult{}, NewError(fxErr.Code, false, fxErr.Message)
			}
			return EntrySettlementWriteResult{}, err
		}
		if in.FXSnapshotID != nil {
			snap, err := loadFXSnapshotByIDTx(ctx, tx, *in.FXSnapshotID)
			if err != nil {
				return EntrySettlementWriteResult{}, err
			}
			if snap.BaseCurrency != entryCurrency || snap.QuoteCurrency != in.SettlementCurrency {
				return EntrySettlementWriteResult{}, NewError(CodeCurrencyMixed, false,
					fmt.Sprintf("汇率快照 %s 币种对 (%s->%s) 与结算币种 (%s->%s) 不匹配", snap.SnapshotID, snap.BaseCurrency, snap.QuoteCurrency, entryCurrency, in.SettlementCurrency),
				).WithDetail("fx_snapshot_id", snap.SnapshotID)
			}
			fxSnapID = &snap.SnapshotID
			if rateRef == nil {
				r := snap.RateRef
				rateRef = &r
			}
		}

	case "fx_snapshot":
		if entryCurrency == in.SettlementCurrency {
			return EntrySettlementWriteResult{}, NewError(CodeInvalidArgument, false, "fx_snapshot 模式要求结算币种与原账目币种不同").WithDetail("field", "settlement_currency")
		}
		var snap *model.FXRateSnapshot
		switch {
		case in.FXSnapshotID != nil:
			var err error
			snap, err = loadFXSnapshotByIDTx(ctx, tx, *in.FXSnapshotID)
			if err != nil {
				return EntrySettlementWriteResult{}, err
			}
			if snap.BaseCurrency != entryCurrency || snap.QuoteCurrency != in.SettlementCurrency {
				return EntrySettlementWriteResult{}, NewError(CodeCurrencyMixed, false,
					fmt.Sprintf("汇率快照 %s 币种对 (%s->%s) 与结算币种 (%s->%s) 不匹配", snap.SnapshotID, snap.BaseCurrency, snap.QuoteCurrency, entryCurrency, in.SettlementCurrency),
				).WithDetail("fx_snapshot_id", snap.SnapshotID)
			}

		case in.RateNum > 0 && in.RateDen > 0:
			rateTSRaw := in.RateTimestamp
			if rateTSRaw == "" {
				rateTSRaw = lookupDate + "T12:00:00+08:00"
			}
			parsedTS, err := time.Parse(time.RFC3339Nano, rateTSRaw)
			if err != nil {
				return EntrySettlementWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("rate_timestamp 格式无效: %q", rateTSRaw)).WithDetail("field", "rate_timestamp")
			}
			staleAfter := in.StaleAfterSeconds
			if staleAfter <= 0 {
				staleAfter = 86400
			}
			snap = &model.FXRateSnapshot{
				SnapshotID:           "fx_" + model.NewRequestID(),
				BaseCurrency:         entryCurrency,
				QuoteCurrency:        in.SettlementCurrency,
				RateNum:              in.RateNum,
				RateDen:              in.RateDen,
				RateRef:              *in.RateRef,
				RateTimestamp:        rateTSRaw,
				RateTimestampEpochMS: parsedTS.UnixMilli(),
				StaleAfterSeconds:    staleAfter,
				RoundingMode:         "half_away_from_zero",
				ConfirmedBy:          actor.ID,
				CreatedAt:            nowStr,
			}
			createdSnap = snap

		default:
			_, endOfDay, err := parseBusinessDate("business_date", lookupDate)
			if err != nil {
				return EntrySettlementWriteResult{}, err
			}
			var stale bool
			snap, stale, err = lookupSnapshotAtCutoffTx(ctx, tx, entryCurrency, in.SettlementCurrency, endOfDay)
			if err != nil {
				return EntrySettlementWriteResult{}, err
			}
			if snap == nil {
				return EntrySettlementWriteResult{}, NewError(CodeNotFound, false,
					fmt.Sprintf("未找到 %s 当日或之前的 %s/%s 汇率快照 (fx_missing:%s/%s)", lookupDate, entryCurrency, in.SettlementCurrency, entryCurrency, in.SettlementCurrency),
				).WithDetail("business_date", lookupDate)
			}
			if stale {
				return EntrySettlementWriteResult{}, NewError(CodeInvalidArgument, false,
					fmt.Sprintf("汇率快照 %s 相对于 %s 已过期 (fx_stale:%s)", snap.SnapshotID, lookupDate, snap.SnapshotID),
				).WithDetail("fx_snapshot_id", snap.SnapshotID)
			}
		}

		conv, err := model.ConvertMinor(entryAmountMinor, entryCurrency, in.SettlementCurrency, snap.RateNum, snap.RateDen)
		if err != nil {
			var fxErr *model.FXError
			if errors.As(err, &fxErr) {
				return EntrySettlementWriteResult{}, NewError(fxErr.Code, false, fxErr.Message)
			}
			return EntrySettlementWriteResult{}, err
		}
		if in.SettlementAmountMinor > 0 && in.SettlementAmountMinor != conv {
			return EntrySettlementWriteResult{}, NewError(CodeInvalidArgument, false,
				fmt.Sprintf("fx_snapshot 模式下 settlement_amount_minor (%d) 与快照折算结果 (%d) 不一致", in.SettlementAmountMinor, conv),
			).WithDetail("field", "settlement_amount_minor")
		}
		effNum, effDen, err = reducePositiveRational(snap.RateNum, snap.RateDen)
		if err != nil {
			return EntrySettlementWriteResult{}, err
		}
		settledAmount = conv
		snapID := snap.SnapshotID
		fxSnapID = &snapID
		if rateRef == nil {
			r := snap.RateRef
			rateRef = &r
		}
	}

	prev, err := store.FindActiveEntrySettlementTx(ctx, tx, entryID, in.SettlementCurrency)
	if err != nil {
		return EntrySettlementWriteResult{}, err
	}
	beforeHash := ""
	if prev != nil {
		beforeHash = HashSnapshot(*prev)
	}

	settlement := model.EntrySettlement{
		SettlementID:          settlementID,
		EntryID:               entryID,
		SettlementCurrency:    in.SettlementCurrency,
		SettlementAmountMinor: settledAmount,
		SettlementMode:        in.SettlementMode,
		SettlementDate:        settlementDate,
		FXSnapshotID:          fxSnapID,
		EffectiveRateNum:      effNum,
		EffectiveRateDen:      effDen,
		RateRef:               rateRef,
		SourceRef:             in.SourceRef,
		CreatedAt:             nowStr,
	}

	perm := "D"
	if entryStatus == "confirmed" {
		perm = "C"
	}
	resRefs := []string{entryID, settlementID}
	if createdSnap != nil {
		resRefs = append(resRefs, createdSnap.SnapshotID)
	}
	evidence := append([]string{lineageID}, evidenceRefs...)
	afterHash := HashSnapshot(settlement)

	auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
		TraceID:        actor.TraceID,
		ActorID:        actor.ID,
		ActorType:      actor.Type,
		Entrypoint:     actor.Entrypoint,
		Action:         ActionEntrySettle,
		PermissionUsed: perm,
		ResourceRefs:   resRefs,
		EvidenceRefs:   evidence,
		IdempotencyKey: auditIdemKey,
		BeforeHash:     beforeHash,
		AfterHash:      afterHash,
		OccurredAt:     nowStr,
	})
	if err != nil {
		return EntrySettlementWriteResult{}, err
	}

	if createdSnap != nil {
		createdSnap.AuditID = auditEntry.AuditID
		if err := store.InsertFXSnapshotTx(ctx, tx, *createdSnap); err != nil {
			return EntrySettlementWriteResult{}, err
		}
		snapPayload := struct {
			After  model.FXRateSnapshot `json:"after"`
			Reason string               `json:"reason,omitempty"`
		}{After: *createdSnap, Reason: reason}
		if _, _, err := appendChangelog(ctx, tx, "fx_rate_snapshot", createdSnap.SnapshotID, "create", 1, snapPayload, auditEntry.AuditID, changelogIdemKey, actor, nowStr); err != nil {
			return EntrySettlementWriteResult{}, err
		}
	}

	settlement.AuditID = auditEntry.AuditID
	superseded, err := store.InsertEntrySettlementTx(ctx, tx, settlement)
	if err != nil {
		return EntrySettlementWriteResult{}, err
	}

	changePayload := struct {
		Before *model.EntrySettlement `json:"before,omitempty"`
		After  model.EntrySettlement  `json:"after"`
		Reason string                 `json:"reason,omitempty"`
	}{Before: superseded, After: settlement, Reason: reason}
	changeID, changeSeq, err := appendChangelog(ctx, tx, "entry_settlement", settlementID, "create", 1, changePayload, auditEntry.AuditID, changelogIdemKey, actor, nowStr)
	if err != nil {
		return EntrySettlementWriteResult{}, err
	}

	return EntrySettlementWriteResult{
		SettlementID:     settlementID,
		EntryID:          entryID,
		AuditID:          auditEntry.AuditID,
		BeforeHash:       auditEntry.BeforeHash,
		AfterHash:        auditEntry.AfterHash,
		PrevEventHash:    auditEntry.PrevEventHash,
		EventHash:        auditEntry.EventHash,
		ChangeID:         changeID,
		ChangeSeq:        changeSeq,
		OccurredAt:       nowStr,
		IdempotentReplay: false,
		Settlement:       settlement,
		Snapshot:         createdSnap,
	}, nil
}

// RecordEntrySettlement records an immutable per-entry settlement (actual_billed or fx_snapshot),
// superseding any prior active settlement for (entryID, settlementCurrency) while preserving full
// audit and changelog history.
func (a *App) RecordEntrySettlement(ctx context.Context, entryID string, req EntrySettlementWriteRequest) (EntrySettlementWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return EntrySettlementWriteResult{}, err
	}
	entryID = strings.TrimSpace(entryID)
	if entryID == "" {
		return EntrySettlementWriteResult{}, NewError(CodeInvalidArgument, false, "entry_id 必填").WithDetail("field", "entry_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return EntrySettlementWriteResult{}, err
	}
	actor, err := a.resolveSettlementActor(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return EntrySettlementWriteResult{}, err
	}
	normIn, err := normalizeEntrySettlementInput(req.EntrySettlementInput, a.config.DefaultCurrency)
	if err != nil {
		return EntrySettlementWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action       string               `json:"action"`
		EntryID      string               `json:"entry_id"`
		ActorType    string               `json:"actor_type"`
		ActorID      string               `json:"actor_id"`
		Entrypoint   string               `json:"entrypoint"`
		Settlement   EntrySettlementInput `json:"settlement"`
		Reason       string               `json:"reason"`
		EvidenceRefs []string             `json:"evidence_refs"`
	}{
		Action:       ActionEntrySettle,
		EntryID:      entryID,
		ActorType:    actor.Type,
		ActorID:      actor.ID,
		Entrypoint:   actor.Entrypoint,
		Settlement:   normIn,
		Reason:       reason,
		EvidenceRefs: req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result EntrySettlementWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[EntrySettlementWriteResult](ctx, tx, ActionEntrySettle, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		var entryCurrency, entryBusinessDate, entryStatus, lineageID string
		var entryAmount int64
		err := tx.QueryRowContext(ctx, `
			SELECT currency, amount_minor, business_date, status, lineage_id
			FROM ledger_entries
			WHERE entry_id = ?`, entryID,
		).Scan(&entryCurrency, &entryAmount, &entryBusinessDate, &entryStatus, &lineageID)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到账目 %s", entryID)).WithDetail("entry_id", entryID)
		}
		if err != nil {
			return err
		}

		res, err := a.applyEntrySettlementTx(
			ctx, tx, actor, key, key, nowStr,
			entryID, entryCurrency, entryAmount, entryBusinessDate, entryStatus, lineageID,
			normIn, reason, req.EvidenceRefs,
		)
		if err != nil {
			return err
		}
		result = res
		return saveIdempotency(ctx, tx, ActionEntrySettle, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return EntrySettlementWriteResult{}, MapError(err)
	}
	return result, nil
}

// ListEntrySettlements returns all settlement rows (active and superseded) for entryID.
func (a *App) ListEntrySettlements(ctx context.Context, entryID string) ([]model.EntrySettlement, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	entryID = strings.TrimSpace(entryID)
	if entryID == "" {
		return nil, NewError(CodeInvalidArgument, false, "entry_id 必填").WithDetail("field", "entry_id")
	}
	var out []model.EntrySettlement
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = ?)`, entryID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到账目 %s", entryID)).WithDetail("entry_id", entryID)
		}
		var err error
		out, err = store.ListEntrySettlementsTx(ctx, tx, entryID)
		return err
	})
	if err != nil {
		return nil, MapError(err)
	}
	return out, nil
}
