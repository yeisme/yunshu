package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

// ActionFXSnapshotRecord audits human confirmation of an immutable FX rate snapshot.
const ActionFXSnapshotRecord = "fx.snapshot_record"

// FXSnapshotWriteRequest records a validated, immutable FX snapshot with audit & changelog.
type FXSnapshotWriteRequest struct {
	IdempotencyKey    string   `json:"idempotency_key"`
	ActorType         string   `json:"actor_type,omitempty"`
	ActorID           string   `json:"actor_id,omitempty"`
	Entrypoint        string   `json:"entrypoint,omitempty"`
	TraceID           string   `json:"trace_id,omitempty"`
	Reason            string   `json:"reason,omitempty"`
	EvidenceRefs      []string `json:"evidence_refs,omitempty"`
	BaseCurrency      string   `json:"base_currency"`
	QuoteCurrency     string   `json:"quote_currency"`
	RateNum           int64    `json:"rate_num"`
	RateDen           int64    `json:"rate_den"`
	RateRef           string   `json:"rate_ref"`
	RateTimestamp     string   `json:"rate_timestamp"`
	StaleAfterSeconds int64    `json:"stale_after_seconds"`
}

// FXSnapshotWriteResult is the durable receipt returned by RecordFXSnapshot.
type FXSnapshotWriteResult struct {
	SnapshotID       string               `json:"snapshot_id"`
	AuditID          string               `json:"audit_id"`
	BeforeHash       string               `json:"before_hash,omitempty"`
	AfterHash        string               `json:"after_hash"`
	PrevEventHash    string               `json:"prev_event_hash,omitempty"`
	EventHash        string               `json:"event_hash"`
	ChangeID         string               `json:"change_id"`
	ChangeSeq        int64                `json:"change_seq"`
	OccurredAt       string               `json:"occurred_at"`
	IdempotentReplay bool                 `json:"idempotent_replay"`
	Snapshot         model.FXRateSnapshot `json:"snapshot"`
}

// FXConvertRequest evaluates RFC-4 multi-currency lookup and conversion rules.
type FXConvertRequest struct {
	AsOf              string                    `json:"as_of,omitempty"`
	ConversionAsOf    string                    `json:"conversion_as_of,omitempty"`
	ReportingCurrency string                    `json:"reporting_currency,omitempty"`
	Items             []model.FXConversionInput `json:"items"`
}

// ListFXSnapshots returns immutable confirmed FX snapshots, optionally filtered
// by the exact base and quote currencies.
func (a *App) ListFXSnapshots(ctx context.Context, baseCurrency, quoteCurrency string) ([]model.FXRateSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return []model.FXRateSnapshot{}, err
	}
	base := strings.TrimSpace(baseCurrency)
	if base != "" {
		var err error
		base, err = validateSupportedCurrency("base_currency", base)
		if err != nil {
			return []model.FXRateSnapshot{}, err
		}
	}
	quote := strings.TrimSpace(quoteCurrency)
	if quote != "" {
		var err error
		quote, err = validateSupportedCurrency("quote_currency", quote)
		if err != nil {
			return []model.FXRateSnapshot{}, err
		}
	}
	var snapshots []model.FXRateSnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snapshots, err = store.ListFXSnapshotsTx(ctx, tx, base, quote)
		return err
	})
	if err != nil {
		return []model.FXRateSnapshot{}, MapError(err)
	}
	if snapshots == nil {
		snapshots = []model.FXRateSnapshot{}
	}
	return snapshots, nil
}

func validateSupportedCurrency(field, raw string) (string, error) {
	code := strings.TrimSpace(raw)
	if _, ok := model.CurrencyExponent(code); !ok {
		return "", NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 无效或不支持的币种 %q（需大写 ISO 4217）", field, raw)).WithDetail("field", field)
	}
	return code, nil
}

// RecordFXSnapshot atomically records a human-confirmed FX snapshot alongside
// audit_events and changelog entries using the injected App clock.
func (a *App) RecordFXSnapshot(ctx context.Context, req FXSnapshotWriteRequest) (FXSnapshotWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return FXSnapshotWriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return FXSnapshotWriteResult{}, err
	}
	entrypointForValidation := req.Entrypoint
	if strings.TrimSpace(entrypointForValidation) == "desktop" {
		// Desktop is a shared binding entrypoint. Use the existing native audit
		// vocabulary for compatibility with the deployed SQLite schema.
		entrypointForValidation = "native"
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, entrypointForValidation, req.TraceID)
	if err != nil {
		return FXSnapshotWriteResult{}, err
	}
	baseCurrency, err := validateSupportedCurrency("base_currency", req.BaseCurrency)
	if err != nil {
		return FXSnapshotWriteResult{}, err
	}
	quoteCurrency, err := validateSupportedCurrency("quote_currency", req.QuoteCurrency)
	if err != nil {
		return FXSnapshotWriteResult{}, err
	}
	if baseCurrency == quoteCurrency {
		return FXSnapshotWriteResult{}, NewError(CodeInvalidArgument, false, "base_currency 与 quote_currency 不能相同").WithDetail("field", "quote_currency")
	}
	if req.RateNum <= 0 || req.RateDen <= 0 {
		return FXSnapshotWriteResult{}, NewError(CodeInvalidArgument, false, "rate_num 与 rate_den 必须为正整数").WithDetail("field", "rate_num")
	}
	rateRef := strings.TrimSpace(req.RateRef)
	if rateRef == "" {
		return FXSnapshotWriteResult{}, NewError(CodeInvalidArgument, false, "rate_ref 必填").WithDetail("field", "rate_ref")
	}
	if req.StaleAfterSeconds <= 0 {
		return FXSnapshotWriteResult{}, NewError(CodeInvalidArgument, false, "stale_after_seconds 必须大于 0").WithDetail("field", "stale_after_seconds")
	}
	rateTimestampRaw := strings.TrimSpace(req.RateTimestamp)
	parsedRateTS, err := time.Parse(time.RFC3339Nano, rateTimestampRaw)
	if err != nil {
		return FXSnapshotWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("rate_timestamp 必须是 RFC3339 时间: %q", req.RateTimestamp)).WithDetail("field", "rate_timestamp")
	}
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action            string   `json:"action"`
		ActorType         string   `json:"actor_type"`
		ActorID           string   `json:"actor_id"`
		Entrypoint        string   `json:"entrypoint"`
		BaseCurrency      string   `json:"base_currency"`
		QuoteCurrency     string   `json:"quote_currency"`
		RateNum           int64    `json:"rate_num"`
		RateDen           int64    `json:"rate_den"`
		RateRef           string   `json:"rate_ref"`
		RateTimestamp     string   `json:"rate_timestamp"`
		StaleAfterSeconds int64    `json:"stale_after_seconds"`
		Reason            string   `json:"reason"`
		EvidenceRefs      []string `json:"evidence_refs"`
	}{
		Action:            ActionFXSnapshotRecord,
		ActorType:         actor.Type,
		ActorID:           actor.ID,
		Entrypoint:        actor.Entrypoint,
		BaseCurrency:      baseCurrency,
		QuoteCurrency:     quoteCurrency,
		RateNum:           req.RateNum,
		RateDen:           req.RateDen,
		RateRef:           rateRef,
		RateTimestamp:     rateTimestampRaw,
		StaleAfterSeconds: req.StaleAfterSeconds,
		Reason:            reason,
		EvidenceRefs:      req.EvidenceRefs,
	})

	var result FXSnapshotWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[FXSnapshotWriteResult](ctx, tx, ActionFXSnapshotRecord, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		snapshotID := "fx_" + model.NewRequestID()
		snap := model.FXRateSnapshot{
			SnapshotID:           snapshotID,
			BaseCurrency:         baseCurrency,
			QuoteCurrency:        quoteCurrency,
			RateNum:              req.RateNum,
			RateDen:              req.RateDen,
			RateRef:              rateRef,
			RateTimestamp:        rateTimestampRaw,
			RateTimestampEpochMS: parsedRateTS.UnixMilli(),
			StaleAfterSeconds:    req.StaleAfterSeconds,
			RoundingMode:         "half_away_from_zero",
			ConfirmedBy:          actor.ID,
			CreatedAt:            nowStr,
		}

		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionFXSnapshotRecord,
			PermissionUsed: "C",
			ResourceRefs:   []string{snapshotID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		snap.AuditID = auditEntry.AuditID
		if err := store.InsertFXSnapshotTx(ctx, tx, snap); err != nil {
			return err
		}

		changePayload := struct {
			After  model.FXRateSnapshot `json:"after"`
			Reason string               `json:"reason,omitempty"`
		}{After: snap, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "fx_rate_snapshot", snapshotID, "create", 1, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = FXSnapshotWriteResult{
			SnapshotID:       snapshotID,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Snapshot:         snap,
		}
		return saveIdempotency(ctx, tx, ActionFXSnapshotRecord, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return FXSnapshotWriteResult{}, MapError(err)
	}
	return result, nil
}

// ConvertAmounts applies RFC-4 multi-currency rules cleanly:
//   - conversion_as_of > as_of -> YUNSHU_INVALID_ARGUMENT
//   - omitted reporting_currency -> preserves single-currency YUNSHU_CURRENCY_MIXED contract
//   - explicit reporting_currency -> looks up confirmed snapshots without inverse/triangulation,
//     rejecting stale snapshots and reporting partial/error without dropping unconverted items.
func (a *App) ConvertAmounts(ctx context.Context, req FXConvertRequest) (model.FXConversionReport, error) {
	if err := a.requireStore(); err != nil {
		return model.FXConversionReport{}, err
	}

	asOfTime := a.now().In(model.Shanghai)
	if raw := strings.TrimSpace(req.AsOf); raw != "" {
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			return model.FXConversionReport{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("as_of 格式无效: %q", req.AsOf)).WithDetail("field", "as_of")
		}
		asOfTime = parsed.In(model.Shanghai)
	}

	convTime := asOfTime
	convStr := asOfTime.Format(time.RFC3339Nano)
	if raw := strings.TrimSpace(req.ConversionAsOf); raw != "" {
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			return model.FXConversionReport{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("conversion_as_of 格式无效: %q", req.ConversionAsOf)).WithDetail("field", "conversion_as_of")
		}
		convTime = parsed.In(model.Shanghai)
		convStr = raw
	}
	if convTime.After(asOfTime) {
		return model.FXConversionReport{}, NewError(CodeInvalidArgument, false, "conversion_as_of 不能晚于查询 as_of").WithDetail("field", "conversion_as_of")
	}

	reporting := strings.TrimSpace(req.ReportingCurrency)
	if reporting == "" {
		return convertSingleCurrencyOnly(req.Items, convStr)
	}
	reportingCurrency, err := validateSupportedCurrency("reporting_currency", reporting)
	if err != nil {
		return model.FXConversionReport{}, err
	}

	report := model.FXConversionReport{
		State:             model.StateComplete,
		ReportingCurrency: reportingCurrency,
		ConversionAsOf:    convStr,
		Items:             make([]model.FXConversionItem, 0, len(req.Items)),
		Refs:              []string{},
		Warnings:          []string{},
	}

	if len(req.Items) == 0 {
		zero := int64(0)
		report.TotalMinor = &zero
		return report, nil
	}

	seenRefs := map[string]bool{}
	seenWarnings := map[string]bool{}
	appendUnique := func(dst *[]string, seen map[string]bool, val string) {
		if !seen[val] {
			seen[val] = true
			*dst = append(*dst, val)
		}
	}

	var runningSum int64
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		cache := map[string]*model.FXRateSnapshot{}
		convEpochMS := convTime.UnixMilli()

		for _, in := range req.Items {
			srcCurrency, err := validateSupportedCurrency("items.currency", in.Currency)
			if err != nil {
				return err
			}
			item := model.FXConversionItem{
				Ref:            in.Ref,
				SourceMinor:    in.AmountMinor,
				SourceCurrency: srcCurrency,
				TargetCurrency: reportingCurrency,
			}

			if srcCurrency == reportingCurrency {
				val := in.AmountMinor
				nextSum, err := checkedAddInt64(runningSum, val)
				if err != nil {
					return err
				}
				runningSum = nextSum
				item.TargetMinor = &val
				item.Converted = true
				report.ConvertedCount++
				report.Items = append(report.Items, item)
				continue
			}

			snap, cached := cache[srcCurrency]
			if !cached {
				var err error
				snap, err = store.FindLatestFXSnapshotTx(ctx, tx, srcCurrency, reportingCurrency, convEpochMS)
				if err != nil {
					return err
				}
				cache[srcCurrency] = snap
			}

			if snap == nil {
				w := "fx_missing:" + srcCurrency + "/" + reportingCurrency
				item.Warning = &w
				item.Converted = false
				report.UnconvertedCount++
				appendUnique(&report.Warnings, seenWarnings, w)
				report.Items = append(report.Items, item)
				continue
			}

			rateTS, err := time.Parse(time.RFC3339Nano, snap.RateTimestamp)
			if err != nil {
				return err
			}
			if convTime.Sub(rateTS) > time.Duration(snap.StaleAfterSeconds)*time.Second {
				w := "fx_stale:" + snap.SnapshotID
				snapID := snap.SnapshotID
				rateRef := snap.RateRef
				item.SnapshotID = &snapID
				item.RateRef = &rateRef
				item.Warning = &w
				item.Converted = false
				report.UnconvertedCount++
				appendUnique(&report.Warnings, seenWarnings, w)
				report.Items = append(report.Items, item)
				continue
			}

			convertedVal, err := model.ConvertMinor(in.AmountMinor, srcCurrency, reportingCurrency, snap.RateNum, snap.RateDen)
			if err != nil {
				var fxErr *model.FXError
				if errors.As(err, &fxErr) {
					return NewError(fxErr.Code, false, fxErr.Message)
				}
				return err
			}
			nextSum, err := checkedAddInt64(runningSum, convertedVal)
			if err != nil {
				return err
			}
			runningSum = nextSum
			snapID := snap.SnapshotID
			rateRef := snap.RateRef
			item.TargetMinor = &convertedVal
			item.SnapshotID = &snapID
			item.RateRef = &rateRef
			item.Converted = true
			report.ConvertedCount++
			appendUnique(&report.Refs, seenRefs, snap.SnapshotID)
			appendUnique(&report.Refs, seenRefs, "rate_ref:"+snap.RateRef)
			report.Items = append(report.Items, item)
		}
		return nil
	})
	if err != nil {
		return model.FXConversionReport{}, MapError(err)
	}

	switch {
	case report.UnconvertedCount == 0:
		report.State = model.StateComplete
		report.TotalMinor = &runningSum
	case report.ConvertedCount > 0:
		report.State = model.StatePartial
		report.TotalMinor = nil
	default:
		report.State = model.StateError
		report.TotalMinor = nil
	}
	return report, nil
}

func convertSingleCurrencyOnly(items []model.FXConversionInput, convStr string) (model.FXConversionReport, error) {
	if len(items) == 0 {
		zero := int64(0)
		return model.FXConversionReport{
			State:          model.StateComplete,
			ConversionAsOf: convStr,
			TotalMinor:     &zero,
			Items:          []model.FXConversionItem{},
			Refs:           []string{},
			Warnings:       []string{},
		}, nil
	}
	firstCurrency, err := validateSupportedCurrency("items.currency", items[0].Currency)
	if err != nil {
		return model.FXConversionReport{}, err
	}
	var sum int64
	outItems := make([]model.FXConversionItem, 0, len(items))
	for _, in := range items {
		cur, err := validateSupportedCurrency("items.currency", in.Currency)
		if err != nil {
			return model.FXConversionReport{}, err
		}
		if cur != firstCurrency {
			return model.FXConversionReport{}, NewError(CodeCurrencyMixed, false, fmt.Sprintf("查询包含多个币种（%s 与 %s），请指定 reporting_currency 或单币种查询", firstCurrency, cur))
		}
		next, err := checkedAddInt64(sum, in.AmountMinor)
		if err != nil {
			return model.FXConversionReport{}, err
		}
		sum = next
		val := in.AmountMinor
		outItems = append(outItems, model.FXConversionItem{
			Ref:            in.Ref,
			SourceMinor:    in.AmountMinor,
			SourceCurrency: cur,
			TargetMinor:    &val,
			TargetCurrency: firstCurrency,
			Converted:      true,
		})
	}
	return model.FXConversionReport{
		State:             model.StateComplete,
		ReportingCurrency: firstCurrency,
		ConversionAsOf:    convStr,
		TotalMinor:        &sum,
		ConvertedCount:    len(outItems),
		Items:             outItems,
		Refs:              []string{},
		Warnings:          []string{},
	}, nil
}
