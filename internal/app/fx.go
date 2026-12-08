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
const (
	ActionFXSnapshotRecord    = "fx.snapshot_record"
	ActionFXDefaultRateUpsert = "fx.default_rate.upsert"
	ActionFXDefaultRateToggle = "fx.default_rate.toggle"
)

// FXDefaultRateUpsertRequest configures a default fixed FX rate to CNY.
type FXDefaultRateUpsertRequest struct {
	IdempotencyKey string `json:"idempotency_key,omitempty"`
	ActorType      string `json:"actor_type,omitempty"`
	ActorID        string `json:"actor_id,omitempty"`
	Entrypoint     string `json:"entrypoint,omitempty"`
	TraceID        string `json:"trace_id,omitempty"`
	BaseCurrency   string `json:"base_currency"`
	RateNum        int64  `json:"rate_num"`
	RateDen        int64  `json:"rate_den"`
	Enabled        *bool  `json:"enabled,omitempty"`
}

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
	UseDefaultRates   bool                      `json:"use_default_rates,omitempty"`
	Items             []model.FXConversionInput `json:"items"`
}

func validateSupportedCurrency(field, raw string) (string, error) {
	code := strings.TrimSpace(raw)
	if _, ok := model.CurrencyExponent(code); !ok {
		return "", NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 无效或不支持的币种 %q（需大写 ISO 4217）", field, raw)).WithDetail("field", field)
	}
	return code, nil
}

func validateCurrencyPair(baseRaw, quoteRaw string) (string, string, error) {
	base, err := validateSupportedCurrency("base_currency", baseRaw)
	if err != nil {
		return "", "", err
	}
	quote, err := validateSupportedCurrency("quote_currency", quoteRaw)
	if err != nil {
		return "", "", err
	}
	if base == quote {
		return "", "", NewError(CodeInvalidArgument, false, "base_currency 与 quote_currency 不能相同").WithDetail("field", "quote_currency")
	}
	return base, quote, nil
}

func convertMinorDomainErr(amountMinor int64, from, to string, num, den int64) (int64, error) {
	val, err := model.ConvertMinor(amountMinor, from, to, num, den)
	if err != nil {
		var fxErr *model.FXError
		if errors.As(err, &fxErr) {
			return 0, NewError(fxErr.Code, false, fxErr.Message)
		}
		return 0, err
	}
	return val, nil
}

// ListFXSnapshots returns immutable confirmed FX snapshots, optionally filtered
// by the exact base and quote currencies.
func (a *App) ListFXSnapshots(ctx context.Context, baseCurrency, quoteCurrency string) ([]model.FXRateSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return []model.FXRateSnapshot{}, err
	}
	base, quote := strings.TrimSpace(baseCurrency), strings.TrimSpace(quoteCurrency)
	var err error
	if base != "" {
		if base, err = validateSupportedCurrency("base_currency", base); err != nil {
			return []model.FXRateSnapshot{}, err
		}
	}
	if quote != "" {
		if quote, err = validateSupportedCurrency("quote_currency", quote); err != nil {
			return []model.FXRateSnapshot{}, err
		}
	}
	var snapshots []model.FXRateSnapshot
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		snapshots, err = store.ListFXSnapshotsTx(ctx, tx, base, quote)
		return err
	}); err != nil {
		return []model.FXRateSnapshot{}, MapError(err)
	}
	if snapshots == nil {
		return []model.FXRateSnapshot{}, nil
	}
	return snapshots, nil
}

// RecordFXSnapshot atomically records a human-confirmed FX snapshot alongside
// audit_events and changelog entries using the injected App clock.
func (a *App) RecordFXSnapshot(ctx context.Context, req FXSnapshotWriteRequest) (FXSnapshotWriteResult, error) {
	w, err := a.prepareWrite(writeActorFields{
		IdempotencyKey: req.IdempotencyKey, ActorType: req.ActorType, ActorID: req.ActorID,
		Entrypoint: normalizeBalanceEntrypoint(req.Entrypoint), TraceID: req.TraceID,
	}, false, "")
	if err != nil {
		return FXSnapshotWriteResult{}, err
	}
	baseCurrency, quoteCurrency, err := validateCurrencyPair(req.BaseCurrency, req.QuoteCurrency)
	if err != nil {
		return FXSnapshotWriteResult{}, err
	}
	if req.RateNum <= 0 || req.RateDen <= 0 {
		return FXSnapshotWriteResult{}, NewError(CodeInvalidArgument, false, "rate_num 与 rate_den 必须为正整数").WithDetail("field", "rate_num")
	}
	rateRef, err := requireEntityID("rate_ref", req.RateRef)
	if err != nil {
		return FXSnapshotWriteResult{}, err
	}
	if req.StaleAfterSeconds <= 0 {
		return FXSnapshotWriteResult{}, NewError(CodeInvalidArgument, false, "stale_after_seconds 必须大于 0").WithDetail("field", "stale_after_seconds")
	}
	rateTimestampRaw := strings.TrimSpace(req.RateTimestamp)
	parsedRateTS, err := time.Parse(time.RFC3339Nano, rateTimestampRaw)
	if err != nil {
		return FXSnapshotWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("rate_timestamp 必须是 RFC3339 时间: %q", req.RateTimestamp)).WithDetail("field", "rate_timestamp")
	}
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
		Action: ActionFXSnapshotRecord, ActorType: w.actor.Type, ActorID: w.actor.ID, Entrypoint: w.actor.Entrypoint,
		BaseCurrency: baseCurrency, QuoteCurrency: quoteCurrency, RateNum: req.RateNum, RateDen: req.RateDen,
		RateRef: rateRef, RateTimestamp: rateTimestampRaw, StaleAfterSeconds: req.StaleAfterSeconds,
		Reason: reason, EvidenceRefs: req.EvidenceRefs,
	})

	return runIdempotentTx(ctx, a, ActionFXSnapshotRecord, w.key, w.actor, inputHash, w.nowStr,
		func(r *FXSnapshotWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (FXSnapshotWriteResult, error) {
			snapshotID := "fx_" + model.NewRequestID()
			snap := model.FXRateSnapshot{
				SnapshotID: snapshotID, BaseCurrency: baseCurrency, QuoteCurrency: quoteCurrency,
				RateNum: req.RateNum, RateDen: req.RateDen, RateRef: rateRef,
				RateTimestamp: rateTimestampRaw, RateTimestampEpochMS: parsedRateTS.UnixMilli(),
				StaleAfterSeconds: req.StaleAfterSeconds, RoundingMode: "half_away_from_zero",
				ConfirmedBy: w.actor.ID, CreatedAt: w.nowStr,
			}
			auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
				TraceID: w.actor.TraceID, ActorID: w.actor.ID, ActorType: w.actor.Type, Entrypoint: w.actor.Entrypoint,
				Action: ActionFXSnapshotRecord, PermissionUsed: "C", ResourceRefs: []string{snapshotID},
				EvidenceRefs: req.EvidenceRefs, IdempotencyKey: w.key, AfterHash: HashSnapshot(snap), OccurredAt: w.nowStr,
			})
			if err != nil {
				return FXSnapshotWriteResult{}, err
			}
			snap.AuditID = auditEntry.AuditID
			if err := store.InsertFXSnapshotTx(ctx, tx, snap); err != nil {
				return FXSnapshotWriteResult{}, err
			}
			changeID, changeSeq, err := appendChangelog(ctx, tx, "fx_rate_snapshot", snapshotID, "create", 1, struct {
				After  model.FXRateSnapshot `json:"after"`
				Reason string               `json:"reason,omitempty"`
			}{After: snap, Reason: reason}, auditEntry.AuditID, w.key, w.actor, w.nowStr)
			if err != nil {
				return FXSnapshotWriteResult{}, err
			}
			return FXSnapshotWriteResult{
				SnapshotID: snapshotID, AuditID: auditEntry.AuditID, BeforeHash: auditEntry.BeforeHash,
				AfterHash: auditEntry.AfterHash, PrevEventHash: auditEntry.PrevEventHash, EventHash: auditEntry.EventHash,
				ChangeID: changeID, ChangeSeq: changeSeq, OccurredAt: w.nowStr, Snapshot: snap,
			}, nil
		})
}

// LookupSnapshotForDate returns the latest confirmed snapshot for (baseCurrency, quoteCurrency)
// with rate_timestamp <= endOfBusinessDate(businessDate) in Asia/Shanghai that is NOT stale
// relative to endOfBusinessDate. Returns (nil, nil) if missing or stale.
func (a *App) LookupSnapshotForDate(ctx context.Context, baseCurrency, quoteCurrency, businessDate string) (*model.FXRateSnapshot, error) {
	res, err := a.LookupDateRate(ctx, baseCurrency, quoteCurrency, businessDate)
	if err != nil || !res.Found || res.Stale {
		return nil, err
	}
	return res.Snapshot, nil
}

// LookupDateRate returns the latest confirmed snapshot for (baseCurrency, quoteCurrency) on
// or before endOfBusinessDate(businessDate) in Asia/Shanghai, together with explicit stale
// diagnostics so callers can distinguish fx_missing from fx_stale without silent fallback.
func (a *App) LookupDateRate(ctx context.Context, baseCurrency, quoteCurrency, businessDate string) (model.FXDateRateResult, error) {
	if err := a.requireStore(); err != nil {
		return model.FXDateRateResult{}, err
	}
	base, quote, err := validateCurrencyPair(baseCurrency, quoteCurrency)
	if err != nil {
		return model.FXDateRateResult{}, err
	}
	dateStr, endOfDay, err := parseBusinessDate("business_date", businessDate)
	if err != nil {
		return model.FXDateRateResult{}, err
	}

	out := model.FXDateRateResult{BusinessDate: dateStr}
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		snap, stale, err := lookupSnapshotAtCutoffTx(ctx, tx, base, quote, endOfDay)
		if err != nil {
			return err
		}
		if snap == nil {
			if quote == "CNY" {
				if def, err := store.FindEnabledDefaultFXRateTx(ctx, tx, base); err != nil {
					return err
				} else if def != nil {
					out.Found, out.IsDefault, out.Snapshot = true, true, defaultRateAsSnapshot(*def)
					return nil
				}
			}
			w := "fx_missing:" + base + "/" + quote
			out.Warning = &w
			return nil
		}
		out.Found, out.Stale, out.Snapshot = true, stale, snap
		if stale {
			w := "fx_stale:" + snap.SnapshotID
			out.Warning = &w
		}
		return nil
	}); err != nil {
		return model.FXDateRateResult{}, MapError(err)
	}
	return out, nil
}

func parseBusinessDate(field, raw string) (string, time.Time, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", time.Time{}, NewError(CodeInvalidArgument, false, field+" 必填").WithDetail("field", field)
	}
	day, err := time.ParseInLocation(time.DateOnly, s, model.Shanghai)
	if err != nil || day.Format(time.DateOnly) != s {
		return "", time.Time{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 必须是 YYYY-MM-DD 日期: %q", field, raw)).WithDetail("field", field)
	}
	return s, time.Date(day.Year(), day.Month(), day.Day(), 23, 59, 59, 999999999, model.Shanghai), nil
}

func lookupSnapshotAtCutoffTx(ctx context.Context, tx *sql.Tx, baseCurrency, quoteCurrency string, cutoff time.Time) (*model.FXRateSnapshot, bool, error) {
	snap, err := store.FindLatestFXSnapshotTx(ctx, tx, baseCurrency, quoteCurrency, cutoff.UnixMilli())
	if err != nil || snap == nil {
		return snap, false, err
	}
	rateTS, err := time.Parse(time.RFC3339Nano, snap.RateTimestamp)
	if err != nil {
		return nil, false, err
	}
	return snap, cutoff.Sub(rateTS) > time.Duration(snap.StaleAfterSeconds)*time.Second, nil
}

// ConvertAmounts applies RFC-4 multi-currency rules cleanly.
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
	convTime, convStr := asOfTime, asOfTime.Format(time.RFC3339Nano)
	if raw := strings.TrimSpace(req.ConversionAsOf); raw != "" {
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			return model.FXConversionReport{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("conversion_as_of 格式无效: %q", req.ConversionAsOf)).WithDetail("field", "conversion_as_of")
		}
		convTime, convStr = parsed.In(model.Shanghai), raw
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
		State: model.StateComplete, ReportingCurrency: reportingCurrency, ConversionAsOf: convStr,
		Items: make([]model.FXConversionItem, 0, len(req.Items)), Refs: []string{}, Warnings: []string{},
	}
	if len(req.Items) == 0 {
		zero := int64(0)
		report.TotalMinor = &zero
		return report, nil
	}

	seenRefs, seenWarnings := map[string]bool{}, map[string]bool{}
	appendUnique := func(dst *[]string, seen map[string]bool, val string) {
		if !seen[val] {
			seen[val] = true
			*dst = append(*dst, val)
		}
	}

	var runningSum int64
	applyConverted := func(item *model.FXConversionItem, amount int64, snapID, rateRef string, isDefault bool) error {
		nextSum, err := checkedAddInt64(runningSum, amount)
		if err != nil {
			return err
		}
		runningSum = nextSum
		item.TargetMinor, item.Converted, item.IsDefault = &amount, true, isDefault
		if snapID != "" {
			item.SnapshotID, item.RateRef = &snapID, &rateRef
			appendUnique(&report.Refs, seenRefs, snapID)
			appendUnique(&report.Refs, seenRefs, "rate_ref:"+rateRef)
		}
		report.ConvertedCount++
		report.Items = append(report.Items, *item)
		return nil
	}

	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		type fxLookupKey struct{ src, date string }
		type fxLookupVal struct {
			snap   *model.FXRateSnapshot
			cutoff time.Time
		}
		cache := map[fxLookupKey]fxLookupVal{}
		defaultCache := map[string]*model.FXDefaultRate{}
		defaultLoaded := map[string]bool{}

		for _, in := range req.Items {
			srcCurrency, err := validateSupportedCurrency("items.currency", in.Currency)
			if err != nil {
				return err
			}
			itemDate, itemCutoff := strings.TrimSpace(in.BusinessDate), convTime
			if itemDate != "" {
				var endOfDay time.Time
				if itemDate, endOfDay, err = parseBusinessDate("items.business_date", itemDate); err != nil {
					return err
				}
				if endOfDay.Before(convTime) {
					itemCutoff = endOfDay
				}
			}

			item := model.FXConversionItem{
				Ref: in.Ref, SourceMinor: in.AmountMinor, SourceCurrency: srcCurrency, TargetCurrency: reportingCurrency,
			}
			if srcCurrency == reportingCurrency {
				if err := applyConverted(&item, in.AmountMinor, "", "", false); err != nil {
					return err
				}
				continue
			}

			ck := fxLookupKey{src: srcCurrency, date: itemDate}
			cachedVal, cached := cache[ck]
			if !cached {
				found, err := store.FindLatestFXSnapshotTx(ctx, tx, srcCurrency, reportingCurrency, itemCutoff.UnixMilli())
				if err != nil {
					return err
				}
				cachedVal = fxLookupVal{snap: found, cutoff: itemCutoff}
				cache[ck] = cachedVal
			}
			snap := cachedVal.snap

			if snap == nil {
				if req.UseDefaultRates && reportingCurrency == "CNY" {
					if !defaultLoaded[srcCurrency] {
						if defaultCache[srcCurrency], err = store.FindEnabledDefaultFXRateTx(ctx, tx, srcCurrency); err != nil {
							return err
						}
						defaultLoaded[srcCurrency] = true
					}
					if def := defaultCache[srcCurrency]; def != nil {
						conv, err := convertMinorDomainErr(in.AmountMinor, srcCurrency, reportingCurrency, def.RateNum, def.RateDen)
						if err != nil {
							return err
						}
						if err := applyConverted(&item, conv, "fx_default_"+srcCurrency, "default_fixed:"+srcCurrency+"/CNY", true); err != nil {
							return err
						}
						continue
					}
				}
				w := "fx_missing:" + srcCurrency + "/" + reportingCurrency
				item.Warning = &w
				report.UnconvertedCount++
				appendUnique(&report.Warnings, seenWarnings, w)
				report.Items = append(report.Items, item)
				continue
			}

			rateTS, err := time.Parse(time.RFC3339Nano, snap.RateTimestamp)
			if err != nil {
				return err
			}
			if cachedVal.cutoff.Sub(rateTS) > time.Duration(snap.StaleAfterSeconds)*time.Second {
				w, sid, ref := "fx_stale:"+snap.SnapshotID, snap.SnapshotID, snap.RateRef
				item.SnapshotID, item.RateRef, item.Warning = &sid, &ref, &w
				report.UnconvertedCount++
				appendUnique(&report.Warnings, seenWarnings, w)
				report.Items = append(report.Items, item)
				continue
			}

			conv, err := convertMinorDomainErr(in.AmountMinor, srcCurrency, reportingCurrency, snap.RateNum, snap.RateDen)
			if err != nil {
				return err
			}
			if err := applyConverted(&item, conv, snap.SnapshotID, snap.RateRef, false); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return model.FXConversionReport{}, MapError(err)
	}

	switch {
	case report.UnconvertedCount == 0:
		report.State, report.TotalMinor = model.StateComplete, &runningSum
	case report.ConvertedCount > 0:
		report.State, report.TotalMinor = model.StatePartial, nil
	default:
		report.State, report.TotalMinor = model.StateError, nil
	}
	return report, nil
}

func convertSingleCurrencyOnly(items []model.FXConversionInput, convStr string) (model.FXConversionReport, error) {
	if len(items) == 0 {
		zero := int64(0)
		return model.FXConversionReport{
			State: model.StateComplete, ConversionAsOf: convStr, TotalMinor: &zero,
			Items: []model.FXConversionItem{}, Refs: []string{}, Warnings: []string{},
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
		if sum, err = checkedAddInt64(sum, in.AmountMinor); err != nil {
			return model.FXConversionReport{}, err
		}
		val := in.AmountMinor
		outItems = append(outItems, model.FXConversionItem{
			Ref: in.Ref, SourceMinor: in.AmountMinor, SourceCurrency: cur,
			TargetMinor: &val, TargetCurrency: firstCurrency, Converted: true,
		})
	}
	return model.FXConversionReport{
		State: model.StateComplete, ReportingCurrency: firstCurrency, ConversionAsOf: convStr,
		TotalMinor: &sum, ConvertedCount: len(outItems), Items: outItems, Refs: []string{}, Warnings: []string{},
	}, nil
}

func defaultRateAsSnapshot(def model.FXDefaultRate) *model.FXRateSnapshot {
	return &model.FXRateSnapshot{
		SnapshotID: "fx_default_" + def.BaseCurrency, BaseCurrency: def.BaseCurrency, QuoteCurrency: "CNY",
		RateNum: def.RateNum, RateDen: def.RateDen, RateRef: "default_fixed:" + def.BaseCurrency + "/CNY",
		RateTimestamp: def.UpdatedAt, RoundingMode: "half_away_from_zero", ConfirmedBy: "default_fixed", CreatedAt: def.UpdatedAt,
	}
}

// ListDefaultFXRates returns all configurable default fixed FX rates to CNY.
func (a *App) ListDefaultFXRates(ctx context.Context) ([]model.FXDefaultRate, error) {
	if err := a.requireStore(); err != nil {
		return []model.FXDefaultRate{}, err
	}
	var rates []model.FXDefaultRate
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		rates, err = store.ListDefaultFXRatesTx(ctx, tx)
		return err
	}); err != nil {
		return []model.FXDefaultRate{}, MapError(err)
	}
	if rates == nil {
		return []model.FXDefaultRate{}, nil
	}
	return rates, nil
}

func validateNonCNYBaseCurrency(raw string) (string, error) {
	base, err := validateSupportedCurrency("base_currency", raw)
	if err != nil {
		return "", err
	}
	if base == "CNY" {
		return "", NewError(CodeInvalidArgument, false, "base_currency 不能为 CNY").WithDetail("field", "base_currency")
	}
	return base, nil
}

// UpsertDefaultFXRate creates or updates a default fixed FX rate to CNY and writes
// an immutable fx.default_rate.upsert audit event + changelog entry.
func (a *App) UpsertDefaultFXRate(ctx context.Context, req FXDefaultRateUpsertRequest) (model.FXDefaultRate, error) {
	baseCurrency, err := validateNonCNYBaseCurrency(req.BaseCurrency)
	if err != nil {
		return model.FXDefaultRate{}, err
	}
	if req.RateNum <= 0 || req.RateDen <= 0 {
		return model.FXDefaultRate{}, NewError(CodeInvalidArgument, false, "rate_num 与 rate_den 必须为正整数").WithDetail("field", "rate_num")
	}
	w, err := a.prepareBalanceWrite("fx-default-upsert-"+baseCurrency, req.IdempotencyKey, req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return model.FXDefaultRate{}, err
	}
	enabled := req.Enabled == nil || *req.Enabled

	var saved model.FXDefaultRate
	if err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		before, err := store.GetDefaultFXRateTx(ctx, tx, baseCurrency)
		if err != nil {
			return err
		}
		beforeHash := ""
		if before != nil {
			beforeHash = HashSnapshot(*before)
		}
		saved, err = store.UpsertDefaultFXRateTx(ctx, tx, model.FXDefaultRate{
			BaseCurrency: baseCurrency, QuoteCurrency: "CNY", RateNum: req.RateNum, RateDen: req.RateDen, Enabled: enabled, UpdatedAt: w.nowStr,
		})
		if err != nil {
			return err
		}
		rev, prevUpdatedAt, err := entityRevisionAndUpdated(ctx, tx, "fx_default_rate", baseCurrency)
		if err != nil {
			return err
		}
		op, nextRev := "create", 1
		if prevUpdatedAt != nil || before != nil {
			op, nextRev = "update", rev+1
		}
		_, err = a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionFXDefaultRateUpsert, Permission: "C", EntityType: "fx_default_rate", EntityID: baseCurrency,
			Op: op, Revision: nextRev, ResourceRefs: []string{"fx_default_rate:" + baseCurrency},
			BeforeHash: beforeHash, AfterHash: HashSnapshot(saved),
			ChangePayload: struct {
				Before *model.FXDefaultRate `json:"before,omitempty"`
				After  model.FXDefaultRate  `json:"after"`
			}{Before: before, After: saved},
		})
		return err
	}); err != nil {
		return model.FXDefaultRate{}, MapError(err)
	}
	return saved, nil
}

// SetDefaultFXRateEnabled enables or disables an existing default fixed FX rate
// and writes an immutable fx.default_rate.toggle audit event + changelog entry.
func (a *App) SetDefaultFXRateEnabled(ctx context.Context, baseCurrency string, enabled bool) (model.FXDefaultRate, error) {
	base, err := validateNonCNYBaseCurrency(baseCurrency)
	if err != nil {
		return model.FXDefaultRate{}, err
	}
	w, err := a.prepareBalanceWrite("fx-default-toggle-"+base, "", "user", "local-user", "native", "")
	if err != nil {
		return model.FXDefaultRate{}, err
	}

	var saved model.FXDefaultRate
	if err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		before, err := store.GetDefaultFXRateTx(ctx, tx, base)
		if err != nil {
			return err
		}
		if before == nil {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到币种 %s 的预设固定汇率", base)).WithDetail("base_currency", base)
		}
		if saved, err = store.SetDefaultFXRateEnabledTx(ctx, tx, base, enabled, w.nowStr); err != nil {
			return err
		}
		rev, _, err := entityRevisionAndUpdated(ctx, tx, "fx_default_rate", base)
		if err != nil {
			return err
		}
		_, err = a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionFXDefaultRateToggle, Permission: "C", EntityType: "fx_default_rate", EntityID: base,
			Op: "update", Revision: rev + 1, ResourceRefs: []string{"fx_default_rate:" + base},
			BeforeHash: HashSnapshot(*before), AfterHash: HashSnapshot(saved),
			ChangePayload: struct {
				Before model.FXDefaultRate `json:"before"`
				After  model.FXDefaultRate `json:"after"`
			}{Before: *before, After: saved},
		})
		return err
	}); err != nil {
		return model.FXDefaultRate{}, MapError(err)
	}
	return saved, nil
}
