package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

const (
	ActionAssetCreate      = "balance.asset.create"
	ActionAssetUpdate      = "balance.asset.update"
	ActionAssetArchive     = "balance.asset.archive"
	ActionAssetValuation   = "balance.asset.valuation"
	ActionLiabilityCreate  = "balance.liability.create"
	ActionLiabilityUpdate  = "balance.liability.update"
	ActionLiabilityArchive = "balance.liability.archive"
)

// AssetCreateRequest creates a persisted asset row and initial valuation check-in.
type AssetCreateRequest struct {
	IdempotencyKey   string  `json:"idempotency_key,omitempty"`
	ActorType        string  `json:"actor_type,omitempty"`
	ActorID          string  `json:"actor_id,omitempty"`
	Entrypoint       string  `json:"entrypoint,omitempty"`
	TraceID          string  `json:"trace_id,omitempty"`
	Name             string  `json:"name"`
	AssetType        string  `json:"asset_type,omitempty"`
	AccountID        string  `json:"account_id,omitempty"`
	AssetClass       string  `json:"asset_class"`
	Liquidity        string  `json:"liquidity,omitempty"`
	MarketValueMinor int64   `json:"market_value_minor"`
	CostMinor        *int64  `json:"cost_minor,omitempty"`
	Currency         string  `json:"currency,omitempty"`
	ValuationSource  string  `json:"valuation_source,omitempty"`
	ValuationAt      string  `json:"valuation_at,omitempty"`
	StaleAfterDays   *int    `json:"stale_after_days,omitempty"`
	GoalID           *string `json:"goal_id,omitempty"`
	AutoInflowMinor  *int64  `json:"auto_inflow_minor,omitempty"`
	QuantityDecimal  *string `json:"quantity_decimal,omitempty"`
	Note             string  `json:"note,omitempty"`
}

// AssetUpdateRequest updates mutable fields of an active asset.
type AssetUpdateRequest struct {
	AssetID          string   `json:"asset_id"`
	IdempotencyKey   string   `json:"idempotency_key,omitempty"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Name             *string  `json:"name,omitempty"`
	AssetType        *string  `json:"asset_type,omitempty"`
	AccountID        *string  `json:"account_id,omitempty"`
	AssetClass       *string  `json:"asset_class,omitempty"`
	Liquidity        *string  `json:"liquidity,omitempty"`
	MarketValueMinor *int64   `json:"market_value_minor,omitempty"`
	CostMinor        *int64   `json:"cost_minor,omitempty"`
	Currency         *string  `json:"currency,omitempty"`
	ValuationSource  *string  `json:"valuation_source,omitempty"`
	ValuationAt      *string  `json:"valuation_at,omitempty"`
	StaleAfterDays   *int     `json:"stale_after_days,omitempty"`
	ClearStaleDays   bool     `json:"clear_stale_days,omitempty"`
	GoalID           *string  `json:"goal_id,omitempty"`
	ClearGoalID      bool     `json:"clear_goal_id,omitempty"`
	AutoInflowMinor  *int64   `json:"auto_inflow_minor,omitempty"`
	ClearAutoInflow  bool     `json:"clear_auto_inflow,omitempty"`
	ClearFields      []string `json:"clear_fields,omitempty"`
	QuantityDecimal  *string  `json:"quantity_decimal,omitempty"`
	Note             *string  `json:"note,omitempty"`
}

// AssetWriteResult is returned by CreateAsset, UpdateAsset, and ArchiveAsset.
type AssetWriteResult struct {
	Asset            planning.AssetValuation `json:"asset"`
	ValuationID      string                  `json:"valuation_id,omitempty"`
	AuditID          string                  `json:"audit_id"`
	ChangeID         string                  `json:"change_id"`
	IdempotentReplay bool                    `json:"idempotent_replay,omitempty"`
}

// ValuationCheckinRequest records an immutable valuation history entry and updates the asset's current valuation.
type ValuationCheckinRequest struct {
	AssetID          string `json:"asset_id"`
	MarketValueMinor int64  `json:"market_value_minor"`
	ValuationAt      string `json:"valuation_at,omitempty"`
	ValuationSource  string `json:"valuation_source,omitempty"`
	Note             string `json:"note,omitempty"`
	IdempotencyKey   string `json:"idempotency_key,omitempty"`
	ActorType        string `json:"actor_type,omitempty"`
	ActorID          string `json:"actor_id,omitempty"`
	Entrypoint       string `json:"entrypoint,omitempty"`
	TraceID          string `json:"trace_id,omitempty"`
}

// ValuationCheckinResult is returned by RecordValuationCheckin.
type ValuationCheckinResult struct {
	Asset            planning.AssetValuation `json:"asset"`
	ValuationID      string                  `json:"valuation_id"`
	AuditID          string                  `json:"audit_id,omitempty"`
	IdempotentReplay bool                    `json:"idempotent_replay,omitempty"`
}

// ValuationHistoryItem represents one immutable entry in asset_valuation_history.
type ValuationHistoryItem struct {
	ValuationID        string `json:"valuation_id"`
	AssetID            string `json:"asset_id"`
	MarketValueMinor   int64  `json:"market_value_minor"`
	Currency           string `json:"currency"`
	CNYEquivalentMinor *int64 `json:"cny_equivalent_minor,omitempty"`
	FXRateNum          *int64 `json:"fx_rate_num,omitempty"`
	FXRateDen          *int64 `json:"fx_rate_den,omitempty"`
	ValuationAt        string `json:"valuation_at"`
	ValuationSource    string `json:"valuation_source"`
	Note               string `json:"note"`
	RecordedAt         string `json:"recorded_at"`
}

// LiabilityCreateRequest creates a persisted liability row.
type LiabilityCreateRequest struct {
	IdempotencyKey string                `json:"idempotency_key,omitempty"`
	ActorType      string                `json:"actor_type,omitempty"`
	ActorID        string                `json:"actor_id,omitempty"`
	Entrypoint     string                `json:"entrypoint,omitempty"`
	TraceID        string                `json:"trace_id,omitempty"`
	Name           string                `json:"name"`
	Type           string                `json:"type"`
	LinkStatus     string                `json:"link_status,omitempty"`
	AccountID      *string               `json:"account_id,omitempty"`
	BalanceMinor   *int64                `json:"balance_minor,omitempty"`
	PrincipalMinor *int64                `json:"principal_minor,omitempty"`
	BilledMinor    *int64                `json:"billed_minor,omitempty"`
	UnbilledMinor  *int64                `json:"unbilled_minor,omitempty"`
	UnbilledKnown  *bool                 `json:"unbilled_known,omitempty"`
	ShortTermMinor *int64                `json:"short_term_minor,omitempty"`
	AnnualRateBps  *int64                `json:"annual_rate_bps,omitempty"`
	AprBps         *int64                `json:"apr_bps,omitempty"`
	AnnualRate     *float64              `json:"annual_rate,omitempty"`
	Apr            *float64              `json:"apr,omitempty"`
	Installment    *planning.Installment `json:"installment,omitempty"`
	Currency       string                `json:"currency,omitempty"`
	DueOn          *string               `json:"due_on,omitempty"`
	Note           string                `json:"note,omitempty"`
}

// LiabilityUpdateRequest updates mutable fields of an active liability.
type LiabilityUpdateRequest struct {
	LiabilityID    string                `json:"liability_id"`
	IdempotencyKey string                `json:"idempotency_key,omitempty"`
	ActorType      string                `json:"actor_type,omitempty"`
	ActorID        string                `json:"actor_id,omitempty"`
	Entrypoint     string                `json:"entrypoint,omitempty"`
	TraceID        string                `json:"trace_id,omitempty"`
	Name           *string               `json:"name,omitempty"`
	Type           *string               `json:"type,omitempty"`
	LinkStatus     *string               `json:"link_status,omitempty"`
	AccountID      *string               `json:"account_id,omitempty"`
	BalanceMinor   *int64                `json:"balance_minor,omitempty"`
	PrincipalMinor *int64                `json:"principal_minor,omitempty"`
	BilledMinor    *int64                `json:"billed_minor,omitempty"`
	UnbilledMinor  *int64                `json:"unbilled_minor,omitempty"`
	UnbilledKnown  *bool                 `json:"unbilled_known,omitempty"`
	ShortTermMinor *int64                `json:"short_term_minor,omitempty"`
	AnnualRateBps  *int64                `json:"annual_rate_bps,omitempty"`
	AprBps         *int64                `json:"apr_bps,omitempty"`
	AnnualRate     *float64              `json:"annual_rate,omitempty"`
	Apr            *float64              `json:"apr,omitempty"`
	Installment    *planning.Installment `json:"installment,omitempty"`
	Currency       *string               `json:"currency,omitempty"`
	DueOn          *string               `json:"due_on,omitempty"`
	ClearDueOn     bool                  `json:"clear_due_on,omitempty"`
	ClearFields    []string              `json:"clear_fields,omitempty"`
	Note           *string               `json:"note,omitempty"`
}

// LiabilityWriteResult is returned by CreateLiability, UpdateLiability, and ArchiveLiability.
type LiabilityWriteResult struct {
	Liability        planning.Liability `json:"liability"`
	AuditID          string             `json:"audit_id"`
	ChangeID         string             `json:"change_id"`
	IdempotentReplay bool               `json:"idempotent_replay,omitempty"`
}

func normalizeBalanceEntrypoint(ep string) string {
	if strings.TrimSpace(ep) == "desktop" {
		return "native"
	}
	return ep
}

func defaultIdempotencyKey(prefix, raw string) string {
	if trimmed := strings.TrimSpace(raw); trimmed != "" {
		return trimmed
	}
	return prefix + "-" + model.NewRequestID()
}

func (a *App) prepareBalanceWrite(prefix, rawKey, actorType, actorID, entrypoint, traceID string) (preparedWrite, error) {
	if err := a.requireStore(); err != nil {
		return preparedWrite{}, err
	}
	actor, err := a.resolveActorFields(actorType, actorID, normalizeBalanceEntrypoint(entrypoint), traceID)
	if err != nil {
		return preparedWrite{}, err
	}
	now := a.now().In(model.Shanghai)
	return preparedWrite{
		key:    defaultIdempotencyKey(prefix, rawKey),
		actor:  actor,
		now:    now,
		nowStr: now.Format(time.RFC3339Nano),
	}, nil
}

func (a *App) resolveBalanceActors(actors []store.AuditActor) (resolvedActor, error) {
	if len(actors) > 0 {
		return a.resolveActorFields(actors[0].ActorType, actors[0].ActorID, normalizeBalanceEntrypoint(actors[0].Entrypoint), actors[0].TraceID)
	}
	return a.resolveActorFields("", "", "", "")
}

func validateBalanceName(raw, entityLabel string) (string, error) {
	name := strings.TrimSpace(raw)
	if n := utf8.RuneCountInString(name); n < 1 || n > 120 {
		return "", NewError(CodeInvalidArgument, false, entityLabel+"名称长度必须在 1 到 120 个字符之间").WithDetail("field", "name")
	}
	return name, nil
}

func checkNonNegInt64(field string, v *int64) error {
	if v != nil && *v < 0 {
		return NewError(CodeInvalidArgument, false, field+" 不能为负数").WithDetail("field", field)
	}
	return nil
}

func cloneInt64Ptr(p *int64) *int64 {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func validAssetClass(c string) bool {
	return slices.Contains([]string{"cash", "fixed_income", "equity", "mixed", "locked", "self_use"}, c)
}

func validAssetType(t string) bool {
	return slices.Contains([]string{"security", "cash", "property", "other"}, t)
}

func defaultAssetTypeForClass(c string) string {
	switch c {
	case "cash":
		return "cash"
	case "equity", "fixed_income", "mixed":
		return "security"
	case "self_use":
		return "property"
	default:
		return "other"
	}
}

func validLiabilityType(t string) bool {
	return slices.Contains([]string{"mortgage", "auto_loan", "credit_card", "consumer_loan", "bnpl", "other"}, t)
}

func validLinkStatus(s string) bool {
	return slices.Contains([]string{"linked", "manual", "unlinked"}, s)
}

func normalizeValuationDate(raw string, fallback time.Time) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return fallback.In(model.Shanghai).Format(time.DateOnly), nil
	}
	candidate := trimmed
	if len(candidate) > 10 {
		if t, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
			return t.In(model.Shanghai).Format(time.DateOnly), nil
		}
		candidate = trimmed[:10]
	}
	day, err := time.ParseInLocation(time.DateOnly, candidate, model.Shanghai)
	if err != nil || day.Format(time.DateOnly) != candidate {
		return "", NewError(CodeInvalidArgument, false, fmt.Sprintf("valuation_at 日期格式无效: %q", raw)).WithDetail("field", "valuation_at")
	}
	return candidate, nil
}

func requireLedgerAccountTx(ctx context.Context, tx *sql.Tx, accountID string) error {
	exists, err := store.AccountExistsInLedgerTx(ctx, tx, accountID)
	if err != nil {
		return err
	}
	if !exists {
		return NewError(CodeNotFound, false, fmt.Sprintf("找不到账户 %s", accountID)).WithDetail("account_id", accountID)
	}
	return nil
}

func loadActiveAssetTx(ctx context.Context, tx *sql.Tx, assetID, archivedMsg string) (store.AssetRow, error) {
	row, err := store.GetAssetRowTx(ctx, tx, assetID)
	if err != nil {
		return store.AssetRow{}, mapNotFoundErr(err, fmt.Sprintf("找不到资产 %s", assetID), "asset_id", assetID)
	}
	if row.ArchivedAt != nil {
		return store.AssetRow{}, NewError(CodeInvalidArgument, false, archivedMsg).WithDetail("asset_id", assetID)
	}
	return row, nil
}

func loadActiveLiabilityTx(ctx context.Context, tx *sql.Tx, liabilityID, archivedMsg string) (store.LiabilityRow, error) {
	row, err := store.GetLiabilityRowTx(ctx, tx, liabilityID)
	if err != nil {
		return store.LiabilityRow{}, mapNotFoundErr(err, fmt.Sprintf("找不到负债 %s", liabilityID), "liability_id", liabilityID)
	}
	if row.ArchivedAt != nil {
		return store.LiabilityRow{}, NewError(CodeInvalidArgument, false, archivedMsg).WithDetail("liability_id", liabilityID)
	}
	return row, nil
}

func resolveFXForDateTx(ctx context.Context, tx *sql.Tx, currency, dateStr string) (cnyRateNum, cnyRateDen *int64, snap *model.FXRateSnapshot, stale bool, err error) {
	if currency == "CNY" {
		return nil, nil, nil, false, nil
	}
	_, endOfDay, parseErr := parseBusinessDate("valuation_at", dateStr)
	if parseErr != nil {
		return nil, nil, nil, false, parseErr
	}
	found, isStale, err := lookupSnapshotAtCutoffTx(ctx, tx, currency, "CNY", endOfDay)
	if err != nil {
		return nil, nil, nil, false, err
	}
	if found == nil {
		def, err := store.FindEnabledDefaultFXRateTx(ctx, tx, currency)
		if err != nil || def == nil {
			return nil, nil, nil, false, err
		}
		num, den := def.RateNum, def.RateDen
		return &num, &den, defaultRateAsSnapshot(*def), false, nil
	}
	if isStale {
		return nil, nil, found, true, nil
	}
	num, den := found.RateNum, found.RateDen
	return &num, &den, found, false, nil
}

func computeAssetCNYMinorTx(ctx context.Context, tx *sql.Tx, minor int64, currency, dateStr string) (rateNum, rateDen, cnyMinor *int64, err error) {
	if currency == "CNY" {
		v := minor
		return nil, nil, &v, nil
	}
	num, den, snap, stale, err := resolveFXForDateTx(ctx, tx, currency, dateStr)
	if err != nil || snap == nil || stale || num == nil || den == nil {
		return nil, nil, nil, err
	}
	converted, err := model.ConvertMinor(minor, currency, "CNY", *num, *den)
	if err != nil {
		return nil, nil, nil, err
	}
	return num, den, &converted, nil
}

func insertValuationHistoryRowTx(ctx context.Context, tx *sql.Tx, assetID string, mv int64, currency string, cnyMinor, fxNum, fxDen *int64, valDate, source, note, nowStr string) (string, error) {
	valuationID := "val_" + model.NewRequestID()
	err := store.InsertValuationHistoryTx(ctx, tx, store.ValuationHistoryRow{
		ValuationID:        valuationID,
		AssetID:            assetID,
		MarketValueMinor:   mv,
		Currency:           currency,
		CNYEquivalentMinor: cnyMinor,
		FXRateNum:          fxNum,
		FXRateDen:          fxDen,
		ValuationAt:        valDate,
		ValuationSource:    source,
		Note:               note,
		RecordedAt:         nowStr,
	})
	return valuationID, err
}

func convertLiabilityCNYTx(ctx context.Context, tx *sql.Tx, row store.LiabilityRow, dateStr string) (cnyBal, cnyShort, fxNum, fxDen *int64, err error) {
	if bal := rawLiabilityBalance(row); bal != nil {
		fxNum, fxDen, cnyBal, err = computeAssetCNYMinorTx(ctx, tx, *bal, row.Currency, dateStr)
		if err != nil {
			return nil, nil, nil, nil, err
		}
	}
	if row.ShortTermMinor != nil {
		_, _, cnyShort, err = computeAssetCNYMinorTx(ctx, tx, *row.ShortTermMinor, row.Currency, dateStr)
		if err != nil {
			return nil, nil, nil, nil, err
		}
	}
	return cnyBal, cnyShort, fxNum, fxDen, nil
}

func toPlanningAsset(row store.AssetRow, asOf time.Time, cnyValueMinor *int64, fxNum, fxDen *int64) planning.AssetValuation {
	orig := int64(0)
	if row.MarketValueMinor != nil {
		orig = *row.MarketValueMinor
	}
	mv := orig
	if cnyValueMinor != nil {
		mv = *cnyValueMinor
	}
	valStatus := row.ValuationStatus
	var staleDaysPtr *int
	if row.ValuationAt != nil && len(*row.ValuationAt) >= 10 {
		if valDay, err := time.ParseInLocation(time.DateOnly, (*row.ValuationAt)[:10], model.Shanghai); err == nil {
			sh := asOf.In(model.Shanghai)
			asOfDay := time.Date(sh.Year(), sh.Month(), sh.Day(), 0, 0, 0, 0, model.Shanghai)
			days := max(0, int(asOfDay.Sub(valDay).Hours()/24))
			staleDaysPtr = &days
			if row.StaleAfterDays != nil && days > *row.StaleAfterDays && valStatus == "observed" {
				valStatus = "stale"
			}
		}
	}
	name := row.Name
	if strings.TrimSpace(name) == "" {
		name = row.AssetID
	}
	origCostMinor := cloneInt64Ptr(row.CostMinor)
	var costMinor *int64
	if row.CostMinor != nil {
		if row.Currency == "" || row.Currency == "CNY" {
			costMinor = cloneInt64Ptr(row.CostMinor)
		} else if fxNum != nil && fxDen != nil {
			if converted, err := model.ConvertMinor(*row.CostMinor, row.Currency, "CNY", *fxNum, *fxDen); err == nil {
				costMinor = &converted
			}
		}
	}
	return planning.AssetValuation{
		AssetID:            row.AssetID,
		Name:               name,
		AssetType:          row.AssetType,
		AccountID:          row.AccountID,
		AssetClass:         row.AssetClass,
		Liquidity:          row.Liquidity,
		MarketValueMinor:   mv,
		CostMinor:          costMinor,
		OriginalCostMinor:  origCostMinor,
		ValuationSource:    row.ValuationSource,
		ValuationAt:        row.ValuationAt,
		StaleAfterDays:     row.StaleAfterDays,
		StaleDays:          staleDaysPtr,
		ValuationStatus:    valStatus,
		GoalID:             row.GoalID,
		AutoInflowMinor:    row.AutoInflowMinor,
		Currency:           row.Currency,
		OriginalValueMinor: cloneInt64Ptr(row.MarketValueMinor),
		FXRateNum:          fxNum,
		FXRateDen:          fxDen,
		Note:               row.Note,
	}
}

func rawLiabilityBalance(row store.LiabilityRow) *int64 {
	if row.LinkStatus == "unlinked" {
		return nil
	}
	if row.PrincipalMinor != nil {
		return cloneInt64Ptr(row.PrincipalMinor)
	}
	if row.BilledMinor != nil || row.UnbilledMinor != nil {
		var sum int64
		if row.BilledMinor != nil {
			sum += *row.BilledMinor
		}
		if row.UnbilledMinor != nil {
			sum += *row.UnbilledMinor
		}
		return &sum
	}
	return nil
}

func bpsToRatePtr(bps *int64) *float64 {
	if bps == nil {
		return nil
	}
	v := float64(*bps) / 10000.0
	return &v
}

func rateToBpsPtr(bps *int64, rate *float64, field string) (*int64, error) {
	if bps != nil {
		if *bps < 0 {
			return nil, NewError(CodeInvalidArgument, false, field+" 不能为负").WithDetail("field", field)
		}
		return cloneInt64Ptr(bps), nil
	}
	if rate != nil {
		if math.IsNaN(*rate) || math.IsInf(*rate, 0) || *rate < 0 {
			return nil, NewError(CodeInvalidArgument, false, field+" 格式无效").WithDetail("field", field)
		}
		v := int64(math.Round(*rate * 10000.0))
		return &v, nil
	}
	return nil, nil
}

func marshalInstallmentJSON(inst *planning.Installment) (*string, error) {
	if inst == nil {
		return nil, nil
	}
	raw, err := json.Marshal(inst)
	if err != nil {
		return nil, err
	}
	s := string(raw)
	return &s, nil
}

func toPlanningLiability(row store.LiabilityRow, cnyBal, cnyShort *int64, fxNum, fxDen *int64) planning.Liability {
	origBal := rawLiabilityBalance(row)
	var origShort, bal, shortTerm *int64
	var fxMissing bool
	if row.LinkStatus != "unlinked" {
		origShort = cloneInt64Ptr(row.ShortTermMinor)
		if row.Currency == "" || row.Currency == "CNY" {
			bal = origBal
			if cnyBal != nil {
				bal = cloneInt64Ptr(cnyBal)
			}
			shortTerm = origShort
			if cnyShort != nil {
				shortTerm = cloneInt64Ptr(cnyShort)
			}
		} else if cnyBal == nil {
			fxMissing = origBal != nil || origShort != nil
		} else {
			bal = cloneInt64Ptr(cnyBal)
			shortTerm = cloneInt64Ptr(cnyShort)
		}
	}
	var inst *planning.Installment
	if row.RepaymentJSON != nil && strings.TrimSpace(*row.RepaymentJSON) != "" {
		var parsed planning.Installment
		if err := json.Unmarshal([]byte(*row.RepaymentJSON), &parsed); err == nil && parsed.What != "" {
			inst = &parsed
		}
	}
	name := row.Name
	if strings.TrimSpace(name) == "" {
		name = row.LiabilityID
	}
	return planning.Liability{
		LiabilityID:            row.LiabilityID,
		AccountID:              row.AccountID,
		Name:                   name,
		Type:                   row.LiabilityType,
		LinkStatus:             row.LinkStatus,
		BalanceMinor:           bal,
		BilledMinor:            row.BilledMinor,
		UnbilledMinor:          row.UnbilledMinor,
		UnbilledKnown:          row.UnbilledKnown,
		ShortTermMinor:         shortTerm,
		OriginalShortTermMinor: origShort,
		AnnualRate:             bpsToRatePtr(row.AnnualRateBps),
		Apr:                    bpsToRatePtr(row.AprBps),
		Installment:            inst,
		DueOn:                  row.DueOn,
		Note:                   row.Note,
		Currency:               row.Currency,
		OriginalBalanceMinor:   origBal,
		FXRateNum:              fxNum,
		FXRateDen:              fxDen,
		FXMissing:              fxMissing,
	}
}

// CreateAsset persists a new asset in SQLite (auto-resolving/creating an active account if account_id is omitted),
// appends an initial asset_valuation_history row, and records immutable audit + changelog rows.
func (a *App) CreateAsset(ctx context.Context, req AssetCreateRequest) (AssetWriteResult, error) {
	w, err := a.prepareBalanceWrite("asset-create", req.IdempotencyKey, req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AssetWriteResult{}, err
	}
	name, err := validateBalanceName(req.Name, "资产")
	if err != nil {
		return AssetWriteResult{}, err
	}
	assetClass := strings.ToLower(strings.TrimSpace(req.AssetClass))
	if !validAssetClass(assetClass) {
		return AssetWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的资产类别 asset_class: %q", req.AssetClass)).WithDetail("field", "asset_class")
	}
	assetType := strings.ToLower(strings.TrimSpace(req.AssetType))
	if assetType == "" {
		assetType = defaultAssetTypeForClass(assetClass)
	}
	if !validAssetType(assetType) {
		return AssetWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的资产类型 asset_type: %q", req.AssetType)).WithDetail("field", "asset_type")
	}
	if req.MarketValueMinor < 0 {
		return AssetWriteResult{}, NewError(CodeInvalidArgument, false, "market_value_minor 不能为负数").WithDetail("field", "market_value_minor")
	}
	if err := checkNonNegInt64("cost_minor", req.CostMinor); err != nil {
		return AssetWriteResult{}, err
	}
	if req.StaleAfterDays != nil && *req.StaleAfterDays < 0 {
		return AssetWriteResult{}, NewError(CodeInvalidArgument, false, "stale_after_days 不能为负数").WithDetail("field", "stale_after_days")
	}
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	if _, err := validateSupportedCurrency("currency", currency); err != nil {
		return AssetWriteResult{}, err
	}
	valDate, err := normalizeValuationDate(req.ValuationAt, w.now)
	if err != nil {
		return AssetWriteResult{}, err
	}
	valSource := strings.TrimSpace(req.ValuationSource)
	if valSource == "" {
		valSource = "statement"
	}
	liquidity := strings.TrimSpace(req.Liquidity)
	if liquidity == "" {
		liquidity = "T+1"
	}
	note := strings.TrimSpace(req.Note)
	goalID, qtyDec := trimOptionalString(req.GoalID), trimOptionalString(req.QuantityDecimal)
	reqAccountID := strings.TrimSpace(req.AccountID)

	inputHash := HashSnapshot(struct {
		Action           string `json:"action"`
		Name             string `json:"name"`
		AssetType        string `json:"asset_type"`
		AccountID        string `json:"account_id"`
		AssetClass       string `json:"asset_class"`
		Liquidity        string `json:"liquidity"`
		MarketValueMinor int64  `json:"market_value_minor"`
		CostMinor        *int64 `json:"cost_minor,omitempty"`
		Currency         string `json:"currency"`
		ValuationSource  string `json:"valuation_source"`
		ValuationAt      string `json:"valuation_at"`
		Note             string `json:"note"`
	}{
		Action: ActionAssetCreate, Name: name, AssetType: assetType, AccountID: reqAccountID,
		AssetClass: assetClass, Liquidity: liquidity, MarketValueMinor: req.MarketValueMinor,
		CostMinor: req.CostMinor, Currency: currency, ValuationSource: valSource,
		ValuationAt: valDate, Note: note,
	})

	return runIdempotentTx(ctx, a, ActionAssetCreate, w.key, w.actor, inputHash, w.nowStr,
		func(r *AssetWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (AssetWriteResult, error) {
			accountID := reqAccountID
			if accountID != "" {
				if err := requireLedgerAccountTx(ctx, tx, accountID); err != nil {
					return AssetWriteResult{}, err
				}
			} else if accountID, err = store.EnsureDefaultAssetAccountTx(ctx, tx, currency); err != nil {
				return AssetWriteResult{}, err
			}

			assetID := "ast_" + model.NewRequestID()
			mv := req.MarketValueMinor
			row := store.AssetRow{
				AssetID: assetID, AssetType: assetType, AccountID: accountID, AssetClass: assetClass,
				QuantityDecimal: qtyDec, MarketValueMinor: &mv, Currency: currency, ValuationStatus: "observed",
				ValuationAt: &valDate, Name: name, Liquidity: liquidity, CostMinor: req.CostMinor,
				ValuationSource: valSource, StaleAfterDays: req.StaleAfterDays, GoalID: goalID,
				AutoInflowMinor: req.AutoInflowMinor, Note: note,
			}
			if err := store.InsertAssetRowTx(ctx, tx, row); err != nil {
				return AssetWriteResult{}, err
			}
			fxNum, fxDen, cnyMinor, err := computeAssetCNYMinorTx(ctx, tx, mv, currency, valDate)
			if err != nil {
				return AssetWriteResult{}, err
			}
			valuationID, err := insertValuationHistoryRowTx(ctx, tx, assetID, mv, currency, cnyMinor, fxNum, fxDen, valDate, valSource, note, w.nowStr)
			if err != nil {
				return AssetWriteResult{}, err
			}
			committed, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: ActionAssetCreate, Permission: "C", EntityType: "asset", EntityID: assetID,
				Op: "create", Revision: 1, ResourceRefs: []string{assetID, valuationID},
				AfterHash: HashSnapshot(row),
				ChangePayload: struct {
					After store.AssetRow `json:"after"`
				}{After: row},
			})
			if err != nil {
				return AssetWriteResult{}, err
			}
			return AssetWriteResult{
				Asset:       toPlanningAsset(row, w.now, cnyMinor, fxNum, fxDen),
				ValuationID: valuationID,
				AuditID:     committed.Audit.AuditID,
				ChangeID:    committed.ChangeID,
			}, nil
		})
}

// UpdateAsset updates mutable fields of an active asset and appends a valuation history row if valuation changed.
func (a *App) UpdateAsset(ctx context.Context, req AssetUpdateRequest) (AssetWriteResult, error) {
	assetID, err := requireEntityID("asset_id", req.AssetID)
	if err != nil {
		return AssetWriteResult{}, err
	}
	w, err := a.prepareBalanceWrite("asset-update", req.IdempotencyKey, req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AssetWriteResult{}, err
	}
	inputHash := HashSnapshot(req)

	return runIdempotentTx(ctx, a, ActionAssetUpdate, w.key, w.actor, inputHash, w.nowStr,
		func(r *AssetWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (AssetWriteResult, error) {
			before, err := loadActiveAssetTx(ctx, tx, assetID, "已归档的资产不可修改")
			if err != nil {
				return AssetWriteResult{}, err
			}
			updated := before
			valChanged := false
			if req.Name != nil {
				name, err := validateBalanceName(*req.Name, "资产")
				if err != nil {
					return AssetWriteResult{}, err
				}
				updated.Name = name
			}
			if req.AssetClass != nil {
				cls := strings.ToLower(strings.TrimSpace(*req.AssetClass))
				if !validAssetClass(cls) {
					return AssetWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的资产类别 asset_class: %q", *req.AssetClass)).WithDetail("field", "asset_class")
				}
				updated.AssetClass = cls
			}
			if req.AssetType != nil {
				typ := strings.ToLower(strings.TrimSpace(*req.AssetType))
				if !validAssetType(typ) {
					return AssetWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的资产类型 asset_type: %q", *req.AssetType)).WithDetail("field", "asset_type")
				}
				updated.AssetType = typ
			}
			if req.AccountID != nil && strings.TrimSpace(*req.AccountID) != "" {
				aid := strings.TrimSpace(*req.AccountID)
				if err := requireLedgerAccountTx(ctx, tx, aid); err != nil {
					return AssetWriteResult{}, err
				}
				updated.AccountID = aid
			}
			if req.Liquidity != nil {
				if liq := strings.TrimSpace(*req.Liquidity); liq != "" {
					updated.Liquidity = liq
				}
			}
			if req.Currency != nil {
				cur := strings.ToUpper(strings.TrimSpace(*req.Currency))
				if _, err := validateSupportedCurrency("currency", cur); err != nil {
					return AssetWriteResult{}, err
				}
				valChanged = valChanged || cur != updated.Currency
				updated.Currency = cur
			}
			if req.MarketValueMinor != nil {
				if err := checkNonNegInt64("market_value_minor", req.MarketValueMinor); err != nil {
					return AssetWriteResult{}, err
				}
				mv := *req.MarketValueMinor
				valChanged = valChanged || updated.MarketValueMinor == nil || *updated.MarketValueMinor != mv
				updated.MarketValueMinor = &mv
				updated.ValuationStatus = "observed"
			}
			if slices.Contains(req.ClearFields, "cost_minor") {
				updated.CostMinor = nil
			} else if req.CostMinor != nil {
				if err := checkNonNegInt64("cost_minor", req.CostMinor); err != nil {
					return AssetWriteResult{}, err
				}
				updated.CostMinor = cloneInt64Ptr(req.CostMinor)
			}
			if req.ValuationSource != nil {
				if vs := strings.TrimSpace(*req.ValuationSource); vs != "" {
					updated.ValuationSource = vs
				}
			}
			if req.ValuationAt != nil {
				vd, err := normalizeValuationDate(*req.ValuationAt, w.now)
				if err != nil {
					return AssetWriteResult{}, err
				}
				updated.ValuationAt = &vd
				valChanged = true
			} else if valChanged && updated.ValuationAt == nil {
				vd := w.now.Format(time.DateOnly)
				updated.ValuationAt = &vd
			}
			if req.ClearStaleDays || slices.Contains(req.ClearFields, "stale_after_days") {
				updated.StaleAfterDays = nil
			} else if req.StaleAfterDays != nil {
				if *req.StaleAfterDays < 0 {
					return AssetWriteResult{}, NewError(CodeInvalidArgument, false, "stale_after_days 不能为负数").WithDetail("field", "stale_after_days")
				}
				d := *req.StaleAfterDays
				updated.StaleAfterDays = &d
			}
			if req.ClearGoalID || slices.Contains(req.ClearFields, "goal_id") {
				updated.GoalID = nil
			} else if req.GoalID != nil {
				updated.GoalID = trimOptionalString(req.GoalID)
			}
			if req.ClearAutoInflow || slices.Contains(req.ClearFields, "auto_inflow_minor") {
				updated.AutoInflowMinor = nil
			} else if req.AutoInflowMinor != nil {
				updated.AutoInflowMinor = cloneInt64Ptr(req.AutoInflowMinor)
			}
			if req.QuantityDecimal != nil {
				updated.QuantityDecimal = trimOptionalString(req.QuantityDecimal)
			}
			if req.Note != nil {
				updated.Note = strings.TrimSpace(*req.Note)
			}

			if err := store.UpdateAssetRowTx(ctx, tx, updated); err != nil {
				return AssetWriteResult{}, err
			}
			valDate := w.now.Format(time.DateOnly)
			if updated.ValuationAt != nil {
				valDate = *updated.ValuationAt
			}
			var fxNum, fxDen, cnyMinor *int64
			if updated.MarketValueMinor != nil {
				if fxNum, fxDen, cnyMinor, err = computeAssetCNYMinorTx(ctx, tx, *updated.MarketValueMinor, updated.Currency, valDate); err != nil {
					return AssetWriteResult{}, err
				}
			}
			valuationID := ""
			resourceRefs := []string{assetID}
			if valChanged && updated.MarketValueMinor != nil {
				valuationID, err = insertValuationHistoryRowTx(ctx, tx, assetID, *updated.MarketValueMinor, updated.Currency, cnyMinor, fxNum, fxDen, valDate, updated.ValuationSource, updated.Note, w.nowStr)
				if err != nil {
					return AssetWriteResult{}, err
				}
				resourceRefs = append(resourceRefs, valuationID)
			}
			rev, _, err := entityRevisionAndUpdated(ctx, tx, "asset", assetID)
			if err != nil {
				return AssetWriteResult{}, err
			}
			committed, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: ActionAssetUpdate, Permission: "C", EntityType: "asset", EntityID: assetID,
				Op: "update", Revision: rev + 1, ResourceRefs: resourceRefs,
				BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(updated),
				ChangePayload: struct {
					Before store.AssetRow `json:"before"`
					After  store.AssetRow `json:"after"`
				}{Before: before, After: updated},
			})
			if err != nil {
				return AssetWriteResult{}, err
			}
			return AssetWriteResult{
				Asset:       toPlanningAsset(updated, w.now, cnyMinor, fxNum, fxDen),
				ValuationID: valuationID,
				AuditID:     committed.Audit.AuditID,
				ChangeID:    committed.ChangeID,
			}, nil
		})
}

// ArchiveAsset soft-archives an active asset by setting archived_at (never physical delete).
func (a *App) ArchiveAsset(ctx context.Context, assetID string, actors ...store.AuditActor) (AssetWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return AssetWriteResult{}, err
	}
	trimmedID, err := requireEntityID("asset_id", assetID)
	if err != nil {
		return AssetWriteResult{}, err
	}
	actor, err := a.resolveBalanceActors(actors)
	if err != nil {
		return AssetWriteResult{}, err
	}
	now := a.now().In(model.Shanghai)
	w := preparedWrite{key: defaultIdempotencyKey("asset-archive", ""), actor: actor, now: now, nowStr: now.Format(time.RFC3339Nano)}

	var result AssetWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		before, err := loadActiveAssetTx(ctx, tx, trimmedID, "资产已归档")
		if err != nil {
			return err
		}
		if err := store.ArchiveAssetRowTx(ctx, tx, trimmedID, w.nowStr); err != nil {
			return err
		}
		after := before
		after.ArchivedAt = &w.nowStr
		rev, _, err := entityRevisionAndUpdated(ctx, tx, "asset", trimmedID)
		if err != nil {
			return err
		}
		committed, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionAssetArchive, Permission: "C", EntityType: "asset", EntityID: trimmedID,
			Op: "status_change", Revision: rev + 1,
			BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Before store.AssetRow `json:"before"`
				After  store.AssetRow `json:"after"`
			}{Before: before, After: after},
		})
		if err != nil {
			return err
		}
		result = AssetWriteResult{Asset: toPlanningAsset(after, w.now, nil, nil, nil), AuditID: committed.Audit.AuditID, ChangeID: committed.ChangeID}
		return nil
	})
	if err != nil {
		return AssetWriteResult{}, MapError(err)
	}
	return result, nil
}

// RecordValuationCheckin updates an active asset's current valuation, appends an immutable
// asset_valuation_history row with CNY equivalent & FX metadata, and writes audit + changelog.
func (a *App) RecordValuationCheckin(ctx context.Context, req ValuationCheckinRequest) (ValuationCheckinResult, error) {
	assetID, err := requireEntityID("asset_id", req.AssetID)
	if err != nil {
		return ValuationCheckinResult{}, err
	}
	if req.MarketValueMinor < 0 {
		return ValuationCheckinResult{}, NewError(CodeInvalidArgument, false, "market_value_minor 不能为负数").WithDetail("field", "market_value_minor")
	}
	w, err := a.prepareBalanceWrite("asset-val", req.IdempotencyKey, req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ValuationCheckinResult{}, err
	}
	valDate, err := normalizeValuationDate(req.ValuationAt, w.now)
	if err != nil {
		return ValuationCheckinResult{}, err
	}
	source := strings.TrimSpace(req.ValuationSource)
	if source == "" {
		source = "manual_checkin"
	}
	note := strings.TrimSpace(req.Note)
	inputHash := HashSnapshot(struct {
		Action           string `json:"action"`
		AssetID          string `json:"asset_id"`
		MarketValueMinor int64  `json:"market_value_minor"`
		ValuationAt      string `json:"valuation_at"`
		ValuationSource  string `json:"valuation_source"`
		Note             string `json:"note"`
	}{
		Action: ActionAssetValuation, AssetID: assetID, MarketValueMinor: req.MarketValueMinor,
		ValuationAt: valDate, ValuationSource: source, Note: note,
	})

	return runIdempotentTx(ctx, a, ActionAssetValuation, w.key, w.actor, inputHash, w.nowStr,
		func(r *ValuationCheckinResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (ValuationCheckinResult, error) {
			before, err := loadActiveAssetTx(ctx, tx, assetID, "已归档资产无法录入估值")
			if err != nil {
				return ValuationCheckinResult{}, err
			}
			updated := before
			mv := req.MarketValueMinor
			updated.MarketValueMinor, updated.ValuationAt = &mv, &valDate
			updated.ValuationStatus, updated.ValuationSource = "observed", source
			if err := store.UpdateAssetRowTx(ctx, tx, updated); err != nil {
				return ValuationCheckinResult{}, err
			}
			fxNum, fxDen, cnyMinor, err := computeAssetCNYMinorTx(ctx, tx, mv, updated.Currency, valDate)
			if err != nil {
				return ValuationCheckinResult{}, err
			}
			valuationID, err := insertValuationHistoryRowTx(ctx, tx, assetID, mv, updated.Currency, cnyMinor, fxNum, fxDen, valDate, source, note, w.nowStr)
			if err != nil {
				return ValuationCheckinResult{}, err
			}
			rev, _, err := entityRevisionAndUpdated(ctx, tx, "asset", assetID)
			if err != nil {
				return ValuationCheckinResult{}, err
			}
			committed, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: ActionAssetValuation, Permission: "C", EntityType: "asset", EntityID: assetID,
				Op: "update", Revision: rev + 1, ResourceRefs: []string{assetID, valuationID},
				BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(updated),
				ChangePayload: struct {
					ValuationID string         `json:"valuation_id"`
					After       store.AssetRow `json:"after"`
				}{ValuationID: valuationID, After: updated},
			})
			if err != nil {
				return ValuationCheckinResult{}, err
			}
			return ValuationCheckinResult{
				Asset:       toPlanningAsset(updated, w.now, cnyMinor, fxNum, fxDen),
				ValuationID: valuationID,
				AuditID:     committed.Audit.AuditID,
			}, nil
		})
}

// ListValuationHistory returns immutable valuation check-in rows (filtered by assetID if non-empty).
func (a *App) ListValuationHistory(ctx context.Context, assetID string) ([]ValuationHistoryItem, error) {
	if err := a.requireStore(); err != nil {
		return []ValuationHistoryItem{}, err
	}
	var rows []store.ValuationHistoryRow
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		rows, err = store.ListValuationHistoryTx(ctx, tx, assetID)
		return err
	})
	if err != nil {
		return []ValuationHistoryItem{}, MapError(err)
	}
	out := make([]ValuationHistoryItem, 0, len(rows))
	for _, r := range rows {
		out = append(out, ValuationHistoryItem(r))
	}
	return out, nil
}

// CreateLiability persists a new liability row with audit + changelog.
func (a *App) CreateLiability(ctx context.Context, req LiabilityCreateRequest) (LiabilityWriteResult, error) {
	w, err := a.prepareBalanceWrite("liab-create", req.IdempotencyKey, req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	name, err := validateBalanceName(req.Name, "负债")
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	lType := strings.ToLower(strings.TrimSpace(req.Type))
	if !validLiabilityType(lType) {
		return LiabilityWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的负债类型 type: %q", req.Type)).WithDetail("field", "type")
	}
	linkStatus := strings.ToLower(strings.TrimSpace(req.LinkStatus))
	if linkStatus == "" {
		linkStatus = "manual"
	}
	if !validLinkStatus(linkStatus) {
		return LiabilityWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的接入状态 link_status: %q", req.LinkStatus)).WithDetail("field", "link_status")
	}
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	if _, err := validateSupportedCurrency("currency", currency); err != nil {
		return LiabilityWriteResult{}, err
	}
	dueOn, err := parseOptionalDateOnly("due_on", req.DueOn)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	annualBps, err := rateToBpsPtr(req.AnnualRateBps, req.AnnualRate, "annual_rate_bps")
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	aprBps, err := rateToBpsPtr(req.AprBps, req.Apr, "apr_bps")
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	repayJSON, err := marshalInstallmentJSON(req.Installment)
	if err != nil {
		return LiabilityWriteResult{}, err
	}

	principal := req.PrincipalMinor
	if principal == nil && req.BalanceMinor != nil && req.BilledMinor == nil && linkStatus != "unlinked" {
		principal = cloneInt64Ptr(req.BalanceMinor)
	}
	billed, unbilled, shortTerm := req.BilledMinor, req.UnbilledMinor, req.ShortTermMinor
	unbilledKnown := unbilled != nil
	if req.UnbilledKnown != nil {
		unbilledKnown = *req.UnbilledKnown
	}
	if linkStatus == "unlinked" {
		principal, billed, unbilled, shortTerm, unbilledKnown = nil, nil, nil, nil, false
	} else {
		for _, p := range []struct {
			name string
			val  *int64
		}{{"principal_minor", principal}, {"billed_minor", billed}, {"unbilled_minor", unbilled}, {"short_term_minor", shortTerm}} {
			if err := checkNonNegInt64(p.name, p.val); err != nil {
				return LiabilityWriteResult{}, err
			}
		}
		if unbilledKnown && unbilled == nil {
			z := int64(0)
			unbilled = &z
		} else if !unbilledKnown {
			unbilled = nil
		}
		if shortTerm == nil && lType != "mortgage" {
			shortTerm = rawLiabilityBalance(store.LiabilityRow{LinkStatus: linkStatus, PrincipalMinor: principal, BilledMinor: billed, UnbilledMinor: unbilled})
		}
	}

	note, acctID, inputHash := strings.TrimSpace(req.Note), trimOptionalString(req.AccountID), HashSnapshot(req)
	return runIdempotentTx(ctx, a, ActionLiabilityCreate, w.key, w.actor, inputHash, w.nowStr,
		func(r *LiabilityWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (LiabilityWriteResult, error) {
			if acctID != nil {
				if err := requireLedgerAccountTx(ctx, tx, *acctID); err != nil {
					return LiabilityWriteResult{}, err
				}
			}
			liabilityID := "lia_" + model.NewRequestID()
			row := store.LiabilityRow{
				LiabilityID: liabilityID, AccountID: acctID, LiabilityType: lType, PrincipalMinor: principal,
				BilledMinor: billed, UnbilledMinor: unbilled, UnbilledKnown: unbilledKnown,
				RepaymentJSON: repayJSON, Currency: currency, LinkStatus: linkStatus, DueOn: dueOn,
				Name: name, ShortTermMinor: shortTerm, AnnualRateBps: annualBps, AprBps: aprBps, Note: note,
			}
			if err := store.InsertLiabilityRowTx(ctx, tx, row); err != nil {
				return LiabilityWriteResult{}, err
			}
			cnyBal, cnyShort, fxNum, fxDen, err := convertLiabilityCNYTx(ctx, tx, row, w.now.Format(time.DateOnly))
			if err != nil {
				return LiabilityWriteResult{}, err
			}
			committed, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: ActionLiabilityCreate, Permission: "C", EntityType: "liability", EntityID: liabilityID,
				Op: "create", Revision: 1, AfterHash: HashSnapshot(row),
				ChangePayload: struct {
					After store.LiabilityRow `json:"after"`
				}{After: row},
			})
			if err != nil {
				return LiabilityWriteResult{}, err
			}
			return LiabilityWriteResult{
				Liability: toPlanningLiability(row, cnyBal, cnyShort, fxNum, fxDen),
				AuditID:   committed.Audit.AuditID,
				ChangeID:  committed.ChangeID,
			}, nil
		})
}

// UpdateLiability updates mutable fields of an active liability row.
func (a *App) UpdateLiability(ctx context.Context, req LiabilityUpdateRequest) (LiabilityWriteResult, error) {
	liabilityID, err := requireEntityID("liability_id", req.LiabilityID)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	w, err := a.prepareBalanceWrite("liab-update", req.IdempotencyKey, req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	inputHash := HashSnapshot(req)

	return runIdempotentTx(ctx, a, ActionLiabilityUpdate, w.key, w.actor, inputHash, w.nowStr,
		func(r *LiabilityWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (LiabilityWriteResult, error) {
			before, err := loadActiveLiabilityTx(ctx, tx, liabilityID, "已归档负债不可修改")
			if err != nil {
				return LiabilityWriteResult{}, err
			}
			oldBal := rawLiabilityBalance(before)
			updated := before
			if req.Name != nil {
				name, err := validateBalanceName(*req.Name, "负债")
				if err != nil {
					return LiabilityWriteResult{}, err
				}
				updated.Name = name
			}
			if req.Type != nil {
				typ := strings.ToLower(strings.TrimSpace(*req.Type))
				if !validLiabilityType(typ) {
					return LiabilityWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的负债类型 type: %q", *req.Type)).WithDetail("field", "type")
				}
				updated.LiabilityType = typ
			}
			if req.LinkStatus != nil {
				ls := strings.ToLower(strings.TrimSpace(*req.LinkStatus))
				if !validLinkStatus(ls) {
					return LiabilityWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的接入状态 link_status: %q", *req.LinkStatus)).WithDetail("field", "link_status")
				}
				updated.LinkStatus = ls
			}
			if req.Currency != nil {
				cur := strings.ToUpper(strings.TrimSpace(*req.Currency))
				if _, err := validateSupportedCurrency("currency", cur); err != nil {
					return LiabilityWriteResult{}, err
				}
				updated.Currency = cur
			}
			if req.AccountID != nil {
				acct := trimOptionalString(req.AccountID)
				if acct != nil {
					if err := requireLedgerAccountTx(ctx, tx, *acct); err != nil {
						return LiabilityWriteResult{}, err
					}
				}
				updated.AccountID = acct
			}
			clearShortTerm := slices.Contains(req.ClearFields, "short_term_minor")
			if slices.Contains(req.ClearFields, "principal_minor") {
				updated.PrincipalMinor = nil
			} else if req.PrincipalMinor != nil {
				if err := checkNonNegInt64("principal_minor", req.PrincipalMinor); err != nil {
					return LiabilityWriteResult{}, err
				}
				updated.PrincipalMinor = cloneInt64Ptr(req.PrincipalMinor)
			} else if req.BalanceMinor != nil && req.BilledMinor == nil {
				if err := checkNonNegInt64("balance_minor", req.BalanceMinor); err != nil {
					return LiabilityWriteResult{}, err
				}
				updated.PrincipalMinor = cloneInt64Ptr(req.BalanceMinor)
			}
			if slices.Contains(req.ClearFields, "billed_minor") {
				updated.BilledMinor = nil
			} else if req.BilledMinor != nil {
				if err := checkNonNegInt64("billed_minor", req.BilledMinor); err != nil {
					return LiabilityWriteResult{}, err
				}
				updated.BilledMinor = cloneInt64Ptr(req.BilledMinor)
				if req.PrincipalMinor == nil {
					updated.PrincipalMinor = nil
				}
			}
			if req.UnbilledKnown != nil {
				updated.UnbilledKnown = *req.UnbilledKnown
			}
			if req.UnbilledMinor != nil {
				if err := checkNonNegInt64("unbilled_minor", req.UnbilledMinor); err != nil {
					return LiabilityWriteResult{}, err
				}
				updated.UnbilledMinor = cloneInt64Ptr(req.UnbilledMinor)
				if req.UnbilledKnown == nil {
					updated.UnbilledKnown = true
				}
			}
			if clearShortTerm {
				updated.ShortTermMinor = nil
			} else if req.ShortTermMinor != nil {
				if err := checkNonNegInt64("short_term_minor", req.ShortTermMinor); err != nil {
					return LiabilityWriteResult{}, err
				}
				updated.ShortTermMinor = cloneInt64Ptr(req.ShortTermMinor)
			}
			if updated.LinkStatus == "unlinked" {
				updated.PrincipalMinor, updated.BilledMinor, updated.UnbilledMinor, updated.ShortTermMinor = nil, nil, nil, nil
				updated.UnbilledKnown = false
			} else {
				if updated.UnbilledKnown && updated.UnbilledMinor == nil {
					z := int64(0)
					updated.UnbilledMinor = &z
				} else if !updated.UnbilledKnown {
					updated.UnbilledMinor = nil
				}
				if req.ShortTermMinor == nil && !clearShortTerm && (updated.LiabilityType == "credit_card" || updated.LiabilityType == "bnpl") {
					newBal := rawLiabilityBalance(updated)
					if (oldBal == nil) != (newBal == nil) || (oldBal != nil && newBal != nil && *oldBal != *newBal) {
						updated.ShortTermMinor = cloneInt64Ptr(newBal)
					}
				}
			}
			if slices.Contains(req.ClearFields, "annual_rate_bps") {
				updated.AnnualRateBps = nil
			} else if req.AnnualRateBps != nil || req.AnnualRate != nil {
				if updated.AnnualRateBps, err = rateToBpsPtr(req.AnnualRateBps, req.AnnualRate, "annual_rate_bps"); err != nil {
					return LiabilityWriteResult{}, err
				}
			}
			if slices.Contains(req.ClearFields, "apr_bps") {
				updated.AprBps = nil
			} else if req.AprBps != nil || req.Apr != nil {
				if updated.AprBps, err = rateToBpsPtr(req.AprBps, req.Apr, "apr_bps"); err != nil {
					return LiabilityWriteResult{}, err
				}
			}
			if req.Installment != nil {
				if updated.RepaymentJSON, err = marshalInstallmentJSON(req.Installment); err != nil {
					return LiabilityWriteResult{}, err
				}
			}
			if req.ClearDueOn || slices.Contains(req.ClearFields, "due_on") {
				updated.DueOn = nil
			} else if req.DueOn != nil {
				if updated.DueOn, err = parseOptionalDateOnly("due_on", req.DueOn); err != nil {
					return LiabilityWriteResult{}, err
				}
			}
			if req.Note != nil {
				updated.Note = strings.TrimSpace(*req.Note)
			}

			if err := store.UpdateLiabilityRowTx(ctx, tx, updated); err != nil {
				return LiabilityWriteResult{}, err
			}
			cnyBal, cnyShort, fxNum, fxDen, err := convertLiabilityCNYTx(ctx, tx, updated, w.now.Format(time.DateOnly))
			if err != nil {
				return LiabilityWriteResult{}, err
			}
			rev, _, err := entityRevisionAndUpdated(ctx, tx, "liability", liabilityID)
			if err != nil {
				return LiabilityWriteResult{}, err
			}
			committed, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: ActionLiabilityUpdate, Permission: "C", EntityType: "liability", EntityID: liabilityID,
				Op: "update", Revision: rev + 1,
				BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(updated),
				ChangePayload: struct {
					Before store.LiabilityRow `json:"before"`
					After  store.LiabilityRow `json:"after"`
				}{Before: before, After: updated},
			})
			if err != nil {
				return LiabilityWriteResult{}, err
			}
			return LiabilityWriteResult{
				Liability: toPlanningLiability(updated, cnyBal, cnyShort, fxNum, fxDen),
				AuditID:   committed.Audit.AuditID,
				ChangeID:  committed.ChangeID,
			}, nil
		})
}

// ArchiveLiability soft-archives an active liability by setting archived_at.
func (a *App) ArchiveLiability(ctx context.Context, liabilityID string, actors ...store.AuditActor) (LiabilityWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return LiabilityWriteResult{}, err
	}
	trimmedID, err := requireEntityID("liability_id", liabilityID)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	actor, err := a.resolveBalanceActors(actors)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	now := a.now().In(model.Shanghai)
	w := preparedWrite{key: defaultIdempotencyKey("liab-archive", ""), actor: actor, now: now, nowStr: now.Format(time.RFC3339Nano)}

	var result LiabilityWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		before, err := loadActiveLiabilityTx(ctx, tx, trimmedID, "负债已归档")
		if err != nil {
			return err
		}
		if err := store.ArchiveLiabilityRowTx(ctx, tx, trimmedID, w.nowStr); err != nil {
			return err
		}
		after := before
		after.ArchivedAt = &w.nowStr
		rev, _, err := entityRevisionAndUpdated(ctx, tx, "liability", trimmedID)
		if err != nil {
			return err
		}
		committed, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionLiabilityArchive, Permission: "C", EntityType: "liability", EntityID: trimmedID,
			Op: "status_change", Revision: rev + 1,
			BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Before store.LiabilityRow `json:"before"`
				After  store.LiabilityRow `json:"after"`
			}{Before: before, After: after},
		})
		if err != nil {
			return err
		}
		result = LiabilityWriteResult{Liability: toPlanningLiability(after, nil, nil, nil, nil), AuditID: committed.Audit.AuditID, ChangeID: committed.ChangeID}
		return nil
	})
	if err != nil {
		return LiabilityWriteResult{}, MapError(err)
	}
	return result, nil
}

func standardPlanningThresholds() planning.Thresholds {
	greenDebt, redDebt := 0.5, 0.7
	greenDti, redDti := 0.3, 0.5
	greenEmg, redEmg := 6.0, 3.0
	greenLiq, redLiq := 2.0, 1.0
	return planning.Thresholds{
		DebtRatio:       planning.Threshold{GreenBelow: &greenDebt, RedFrom: &redDebt},
		Dti:             planning.Threshold{GreenBelow: &greenDti, RedFrom: &redDti},
		EmergencyMonths: planning.Threshold{GreenFrom: &greenEmg, RedBelow: &redEmg},
		LiquidityRatio:  planning.Threshold{GreenFrom: &greenLiq, RedBelow: &redLiq},
	}
}

func tierWorse(a, b string) string {
	rank := func(t string) int {
		switch t {
		case "red":
			return 2
		case "yellow":
			return 1
		default:
			return 0
		}
	}
	if rank(b) > rank(a) {
		return b
	}
	return a
}

func ratioIndicator(num, den int64, greenBound, redBound float64, lowerIsBetter bool) planning.Indicator {
	if den <= 0 {
		if lowerIsBetter {
			if num > 0 {
				return planning.Indicator{Tier: "red"}
			}
			z := 0.0
			return planning.Indicator{Value: &z, Tier: "green"}
		}
		return planning.Indicator{Tier: "green"}
	}
	v := float64(num) / float64(den)
	tier := "yellow"
	if lowerIsBetter {
		if v < greenBound {
			tier = "green"
		} else if v >= redBound {
			tier = "red"
		}
	} else {
		if v >= greenBound {
			tier = "green"
		} else if v < redBound {
			tier = "red"
		}
	}
	return planning.Indicator{Value: &v, Tier: tier}
}

func buildRealHealthMetrics(assetsMinor, liabilitiesMinor, liquidMinor, shortTermMinor, incomeMinor, expenseMinor, debtServiceMinor int64) planning.HealthMetrics {
	outflowMinor := expenseMinor + debtServiceMinor
	debtInd := ratioIndicator(liabilitiesMinor, assetsMinor, 0.5, 0.7, true)
	dtiInd := ratioIndicator(debtServiceMinor, incomeMinor, 0.3, 0.5, true)
	emgInd := ratioIndicator(liquidMinor, outflowMinor, 6.0, 3.0, false)
	liqInd := ratioIndicator(liquidMinor, shortTermMinor, 2.0, 1.0, false)
	return planning.HealthMetrics{
		NetWorthMinor:    assetsMinor - liabilitiesMinor,
		AssetsMinor:      assetsMinor,
		LiabilitiesMinor: liabilitiesMinor,
		DebtServiceMinor: debtServiceMinor,
		IncomeMinor:      incomeMinor,
		OutflowMinor:     outflowMinor,
		LiquidMinor:      liquidMinor,
		ShortTermMinor:   shortTermMinor,
		DebtRatio:        debtInd,
		Dti:              dtiInd,
		EmergencyMonths:  emgInd,
		LiquidityRatio:   liqInd,
		Worst:            tierWorse(debtInd.Tier, tierWorse(dtiInd.Tier, tierWorse(emgInd.Tier, liqInd.Tier))),
	}
}

// BuildBalanceSheetSnapshot constructs the live SQLite BalanceSheetScreen for dataset == "real",
// converting multi-currency assets/liabilities to CNY via LookupSnapshotForDate + ConvertAmounts
// using exact integer/big.Int math and returning empty slices + complete HealthMetrics when empty.
func (a *App) BuildBalanceSheetSnapshot(ctx context.Context) (planning.BalanceSheetScreen, error) {
	if err := a.requireStore(); err != nil {
		return planning.BalanceSheetScreen{}, err
	}
	asOf := a.now().In(model.Shanghai)
	asOfStr, asOfDate := asOf.Format(time.RFC3339), asOf.Format(time.DateOnly)

	var assetRows []store.AssetRow
	var liabRows []store.LiabilityRow
	var historyRows []store.ValuationHistoryRow
	var incomeMinor, expenseMinor int64

	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		if assetRows, err = store.ListActiveAssetRowsTx(ctx, tx); err != nil {
			return err
		}
		if liabRows, err = store.ListActiveLiabilityRowsTx(ctx, tx); err != nil {
			return err
		}
		if historyRows, err = store.ListActiveAssetValuationHistoryTx(ctx, tx); err != nil {
			return err
		}
		incomeMinor, expenseMinor, err = store.LoadBalanceSheetCashflowFactsTx(ctx, tx, asOf)
		return err
	}); err != nil {
		return planning.BalanceSheetScreen{}, MapError(err)
	}

	fxItems := make([]model.FXConversionInput, 0, len(assetRows)+len(liabRows)*2)
	for _, ast := range assetRows {
		if ast.MarketValueMinor != nil {
			fxItems = append(fxItems, model.FXConversionInput{Ref: "asset:" + ast.AssetID, AmountMinor: *ast.MarketValueMinor, Currency: ast.Currency})
		}
	}
	for _, lia := range liabRows {
		if bal := rawLiabilityBalance(lia); bal != nil {
			fxItems = append(fxItems, model.FXConversionInput{Ref: "liab:" + lia.LiabilityID, AmountMinor: *bal, Currency: lia.Currency})
		}
		if lia.LinkStatus != "unlinked" && lia.ShortTermMinor != nil {
			fxItems = append(fxItems, model.FXConversionInput{Ref: "liab_short:" + lia.LiabilityID, AmountMinor: *lia.ShortTermMinor, Currency: lia.Currency})
		}
	}
	report, err := a.ConvertAmounts(ctx, FXConvertRequest{
		AsOf: asOf.Format(time.RFC3339Nano), ConversionAsOf: asOf.Format(time.RFC3339Nano),
		ReportingCurrency: "CNY", UseDefaultRates: true, Items: fxItems,
	})
	if err != nil {
		return planning.BalanceSheetScreen{}, err
	}
	convByRef := make(map[string]model.FXConversionItem, len(report.Items))
	for _, it := range report.Items {
		convByRef[it.Ref] = it
	}

	expMap := map[string]*planning.CurrencyExposureItem{}
	ensureExp := func(cur string) (*planning.CurrencyExposureItem, error) {
		if e, ok := expMap[cur]; ok {
			return e, nil
		}
		e := &planning.CurrencyExposureItem{Currency: cur}
		if cur != "CNY" {
			snap, err := a.LookupSnapshotForDate(ctx, cur, "CNY", asOfDate)
			if err != nil {
				return nil, err
			}
			if snap != nil {
				num, den, sid := snap.RateNum, snap.RateDen, snap.SnapshotID
				e.FXRateNum, e.FXRateDen, e.FXSnapshotID = &num, &den, &sid
			} else {
				rateRes, err := a.LookupDateRate(ctx, cur, "CNY", asOfDate)
				if err != nil {
					return nil, err
				}
				e.FXStale, e.FXMissing = rateRes.Stale, !rateRes.Found
				if rateRes.Snapshot != nil {
					sid := rateRes.Snapshot.SnapshotID
					e.FXSnapshotID = &sid
				}
			}
		}
		expMap[cur] = e
		return e, nil
	}

	warnings := append([]string{}, report.Warnings...)
	appendWarning := func(w *string) {
		if w != nil && !slices.Contains(warnings, *w) {
			warnings = append(warnings, *w)
		}
	}

	assets := make([]planning.AssetValuation, 0, len(assetRows))
	var totalAssetsMinor, liquidMinor int64
	var staleCount, unpricedFXCount int
	for _, ast := range assetRows {
		exp, err := ensureExp(ast.Currency)
		if err != nil {
			return planning.BalanceSheetScreen{}, err
		}
		exp.AssetCount++
		if ast.MarketValueMinor != nil {
			exp.OriginalAssetsMinor += *ast.MarketValueMinor
		}
		var cnyPtr, fxNum, fxDen *int64
		if ast.Currency == "CNY" && ast.MarketValueMinor != nil {
			cnyPtr = cloneInt64Ptr(ast.MarketValueMinor)
		} else if ci, ok := convByRef["asset:"+ast.AssetID]; ok && ci.Converted && ci.TargetMinor != nil {
			cnyPtr, fxNum, fxDen = cloneInt64Ptr(ci.TargetMinor), exp.FXRateNum, exp.FXRateDen
		} else if ast.MarketValueMinor != nil {
			z := int64(0)
			cnyPtr = &z
			unpricedFXCount++
			appendWarning(convByRef["asset:"+ast.AssetID].Warning)
		}
		pa := toPlanningAsset(ast, asOf, cnyPtr, fxNum, fxDen)
		if ast.Currency != "CNY" && (cnyPtr == nil || fxNum == nil) && ast.MarketValueMinor != nil {
			pa.ValuationStatus = "unavailable"
		}
		if pa.ValuationStatus == "stale" {
			staleCount++
		}
		assets = append(assets, pa)
		if cnyPtr != nil && pa.ValuationStatus != "unavailable" {
			totalAssetsMinor += *cnyPtr
			exp.CnyAssetsMinor += *cnyPtr
			if pa.AssetClass == "cash" && (pa.GoalID == nil || *pa.GoalID == "goal_emergency") {
				liquidMinor += *cnyPtr
			}
		}
	}

	liabilities := make([]planning.Liability, 0, len(liabRows))
	var totalLiabilitiesMinor, shortTermMinor int64
	var unlinkedCount int
	for _, lia := range liabRows {
		exp, err := ensureExp(lia.Currency)
		if err != nil {
			return planning.BalanceSheetScreen{}, err
		}
		exp.LiabilityCount++
		var cnyBal, cnyShort, fxNum, fxDen *int64
		if lia.LinkStatus == "unlinked" {
			unlinkedCount++
		} else {
			if orig := rawLiabilityBalance(lia); orig != nil {
				exp.OriginalLiabMinor += *orig
				if lia.Currency == "CNY" {
					cnyBal = cloneInt64Ptr(orig)
				} else if ci, ok := convByRef["liab:"+lia.LiabilityID]; ok && ci.Converted && ci.TargetMinor != nil {
					cnyBal, fxNum, fxDen = cloneInt64Ptr(ci.TargetMinor), exp.FXRateNum, exp.FXRateDen
				} else {
					unpricedFXCount++
					appendWarning(convByRef["liab:"+lia.LiabilityID].Warning)
				}
			}
			if lia.ShortTermMinor != nil {
				if lia.Currency == "CNY" {
					cnyShort = cloneInt64Ptr(lia.ShortTermMinor)
				} else if ci, ok := convByRef["liab_short:"+lia.LiabilityID]; ok && ci.Converted && ci.TargetMinor != nil {
					cnyShort = cloneInt64Ptr(ci.TargetMinor)
				}
			}
		}
		liabilities = append(liabilities, toPlanningLiability(lia, cnyBal, cnyShort, fxNum, fxDen))
		if cnyBal != nil {
			totalLiabilitiesMinor += *cnyBal
			exp.CnyLiabilitiesMinor += *cnyBal
		}
		if cnyShort != nil {
			shortTermMinor += *cnyShort
		}
	}

	exposure := make([]planning.CurrencyExposureItem, 0, len(expMap))
	for _, item := range expMap {
		item.CnyNetMinor = item.CnyAssetsMinor - item.CnyLiabilitiesMinor
		if totalAssetsMinor > 0 && !item.FXMissing && !item.FXStale {
			ratio := float64(item.CnyAssetsMinor) / float64(totalAssetsMinor)
			item.ShareRatio = &ratio
		}
		exposure = append(exposure, *item)
	}
	sort.Slice(exposure, func(i, j int) bool {
		if exposure[i].Currency == "CNY" || exposure[j].Currency == "CNY" {
			return exposure[i].Currency == "CNY"
		}
		return exposure[i].Currency < exposure[j].Currency
	})

	series, err := a.buildRealNetWorthSeries(ctx, asOfDate, assets, assetRows, historyRows, totalLiabilitiesMinor, unlinkedCount)
	if err != nil {
		return planning.BalanceSheetScreen{}, err
	}

	var nwChange planning.NetWorthChange
	var bridge *planning.WealthBridge
	if len(series) >= 2 {
		first, last := series[0], series[len(series)-1]
		delta := last.NwMinor - first.NwMinor
		cashDelta := last.CashMinor - first.CashMinor
		marketDelta := (last.AssetsMinor - first.AssetsMinor) - cashDelta
		nwChange = planning.NetWorthChange{DeltaMinor: delta, SavingsMinor: cashDelta, MarketMinor: marketDelta}
		bridge = &planning.WealthBridge{
			StartDate: first.D, EndDate: last.D, OpeningMinor: first.NwMinor,
			SavingsMinor: cashDelta, MarketDeltaMinor: marketDelta,
			LiabilitiesDeltaMinor: last.LiabilitiesMinor - first.LiabilitiesMinor,
			ClosingMinor:          last.NwMinor, DeltaMinor: delta,
			BasisNote: "基于真实估值历史快照与当前负债计算的净值变化归因",
		}
	} else if len(series) == 1 {
		p := series[0]
		bridge = &planning.WealthBridge{StartDate: p.D, EndDate: p.D, OpeningMinor: p.NwMinor, ClosingMinor: p.NwMinor, BasisNote: "首期真实估值快照基准"}
	}

	coverageState := model.StateComplete
	if len(assets) == 0 && len(liabilities) == 0 {
		coverageState = model.StateEmpty
	} else if staleCount > 0 || unlinkedCount > 0 || unpricedFXCount > 0 {
		coverageState = model.StatePartial
	}
	refs := make([]string, 0, len(assets)+len(liabilities))
	for _, ast := range assets {
		refs = append(refs, ast.AssetID)
	}
	for _, lia := range liabilities {
		refs = append(refs, lia.LiabilityID)
	}

	return planning.BalanceSheetScreen{
		Meta: model.Meta{
			RequestID: model.NewRequestID(), AsOf: asOfStr, Timezone: "Asia/Shanghai",
			DataScope: "plan.balance_sheet; dataset=real", CoverageState: coverageState,
			FormulaID: "plan.balance_sheet", FormulaVersion: "v13.0", SourceRefs: refs, Warnings: warnings,
		},
		AssumptionSetID: "asm_real_sqlite",
		DataNote:        buildRealBalanceDataNote(len(assets), len(liabilities), staleCount, unlinkedCount, unpricedFXCount, len(exposure)),
		Thresholds:      standardPlanningThresholds(),
		Assets:          assets,
		Liabilities:     liabilities,
		NetWorthSeries:  series,
		NetWorthChange:  nwChange,
		Health: []planning.HealthPoint{{
			Key: "now", Label: "当前", D: asOfDate,
			Metrics: buildRealHealthMetrics(totalAssetsMinor, totalLiabilitiesMinor, liquidMinor, shortTermMinor, incomeMinor, expenseMinor, 0),
		}},
		CurrencyExposure: exposure,
		WealthBridge:     bridge,
	}, nil
}

func accumulateAssetClassMinor(class string, val int64, p *planning.NetWorthPoint) {
	p.AssetsMinor += val
	switch class {
	case "cash":
		p.CashMinor += val
	case "fixed_income":
		p.FixedMinor += val
	case "equity", "mixed":
		p.EquityMinor += val
	case "locked":
		p.LockedMinor += val
	case "self_use":
		p.SelfUseMinor += val
	}
}

func (a *App) buildRealNetWorthSeries(
	ctx context.Context,
	asOfDate string,
	currentAssets []planning.AssetValuation,
	assetRows []store.AssetRow,
	historyRows []store.ValuationHistoryRow,
	currentLiabMinor int64,
	unlinkedCount int,
) ([]planning.NetWorthPoint, error) {
	if len(currentAssets) == 0 && len(historyRows) == 0 {
		return []planning.NetWorthPoint{}, nil
	}
	classByAsset := make(map[string]string, len(assetRows))
	for _, r := range assetRows {
		classByAsset[r.AssetID] = r.AssetClass
	}
	byDate := map[string][]store.ValuationHistoryRow{}
	dates := []string{}
	for _, h := range historyRows {
		d := h.ValuationAt
		if len(d) >= 10 {
			d = d[:10]
		}
		if _, exists := byDate[d]; !exists {
			dates = append(dates, d)
		}
		byDate[d] = append(byDate[d], h)
	}
	sort.Strings(dates)
	if len(dates) == 0 && len(currentAssets) > 0 {
		dates = append(dates, asOfDate)
	}

	series := make([]planning.NetWorthPoint, 0, len(dates))
	latestByAsset := map[string]store.ValuationHistoryRow{}
	for _, d := range dates {
		pt := planning.NetWorthPoint{D: d, LiabilitiesMinor: currentLiabMinor, Flags: []string{}, CheckinIDs: []string{}}
		for _, h := range byDate[d] {
			latestByAsset[h.AssetID] = h
			pt.CheckinIDs = append(pt.CheckinIDs, h.ValuationID)
		}
		if len(byDate[d]) > 0 {
			for assetID, h := range latestByAsset {
				var cnyVal int64
				switch {
				case h.Currency == "CNY":
					cnyVal = h.MarketValueMinor
				case h.CNYEquivalentMinor != nil:
					cnyVal = *h.CNYEquivalentMinor
				default:
					snap, err := a.LookupSnapshotForDate(ctx, h.Currency, "CNY", d)
					if err != nil {
						return nil, err
					}
					if snap == nil {
						flag := "fx_missing:" + h.Currency + "/CNY"
						if !slices.Contains(pt.Flags, flag) {
							pt.Flags = append(pt.Flags, flag)
						}
						continue
					}
					if converted, convErr := model.ConvertMinor(h.MarketValueMinor, h.Currency, "CNY", snap.RateNum, snap.RateDen); convErr == nil {
						cnyVal = converted
					}
				}
				accumulateAssetClassMinor(classByAsset[assetID], cnyVal, &pt)
			}
			if d == dates[len(dates)-1] {
				for _, ca := range currentAssets {
					if _, seen := latestByAsset[ca.AssetID]; !seen && ca.ValuationStatus != "unavailable" {
						accumulateAssetClassMinor(ca.AssetClass, ca.MarketValueMinor, &pt)
					}
				}
			}
		} else {
			for _, ca := range currentAssets {
				if ca.ValuationStatus != "unavailable" {
					accumulateAssetClassMinor(ca.AssetClass, ca.MarketValueMinor, &pt)
				}
			}
		}
		if unlinkedCount > 0 {
			pt.Flags = append(pt.Flags, "存在未接入负债（不知道 ≠ 0）")
		}
		pt.NwMinor = pt.AssetsMinor - currentLiabMinor
		series = append(series, pt)
	}
	return series, nil
}

func buildRealBalanceDataNote(assetCount, liabCount, staleCount, unlinkedCount, unpricedFXCount, currencyCount int) string {
	if assetCount == 0 && liabCount == 0 {
		return "真实数据（SQLite）：暂无资产与负债记录，添加后将自动追踪净值与健康指标"
	}
	parts := []string{fmt.Sprintf("真实数据（SQLite）：%d 项资产 · %d 项负债", assetCount, liabCount)}
	if currencyCount > 1 {
		parts = append(parts, fmt.Sprintf("含 %d 种币种按确认汇率折算 CNY", currencyCount))
	}
	if staleCount > 0 {
		parts = append(parts, fmt.Sprintf("%d 项估值过期", staleCount))
	}
	if unlinkedCount > 0 {
		parts = append(parts, fmt.Sprintf("%d 项负债未接入", unlinkedCount))
	}
	if unpricedFXCount > 0 {
		parts = append(parts, fmt.Sprintf("%d 项外币资产缺少有效汇率快照", unpricedFXCount))
	}
	return strings.Join(parts, "；")
}
