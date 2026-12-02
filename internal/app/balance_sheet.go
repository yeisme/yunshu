package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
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
	trimmed := strings.TrimSpace(raw)
	if trimmed != "" {
		return trimmed
	}
	return prefix + "-" + model.NewRequestID()
}

func validAssetClass(c string) bool {
	switch c {
	case "cash", "fixed_income", "equity", "mixed", "locked", "self_use":
		return true
	default:
		return false
	}
}

func validAssetType(t string) bool {
	switch t {
	case "security", "cash", "property", "other":
		return true
	default:
		return false
	}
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
	switch t {
	case "mortgage", "auto_loan", "credit_card", "consumer_loan", "bnpl", "other":
		return true
	default:
		return false
	}
}

func validLinkStatus(s string) bool {
	switch s {
	case "linked", "manual", "unlinked":
		return true
	default:
		return false
	}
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
	num := found.RateNum
	den := found.RateDen
	return &num, &den, found, false, nil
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
			asOfDay := time.Date(asOf.In(model.Shanghai).Year(), asOf.In(model.Shanghai).Month(), asOf.In(model.Shanghai).Day(), 0, 0, 0, 0, model.Shanghai)
			days := int(asOfDay.Sub(valDay).Hours() / 24)
			if days < 0 {
				days = 0
			}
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
	var origPtr *int64
	if row.MarketValueMinor != nil {
		v := *row.MarketValueMinor
		origPtr = &v
	}
	var costMinor, origCostMinor *int64
	if row.CostMinor != nil {
		oc := *row.CostMinor
		origCostMinor = &oc
		if row.Currency == "" || row.Currency == "CNY" {
			c := *row.CostMinor
			costMinor = &c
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
		OriginalValueMinor: origPtr,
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
		v := *row.PrincipalMinor
		return &v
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
		v := *bps
		return &v, nil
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

func toPlanningLiability(row store.LiabilityRow, cnyBal, cnyShort *int64, fxNum, fxDen *int64) planning.Liability {
	origBal := rawLiabilityBalance(row)
	var origShort *int64
	if row.LinkStatus != "unlinked" && row.ShortTermMinor != nil {
		v := *row.ShortTermMinor
		origShort = &v
	}
	var bal, shortTerm *int64
	var fxMissing bool
	if row.LinkStatus != "unlinked" {
		if row.Currency == "" || row.Currency == "CNY" {
			bal = origBal
			if cnyBal != nil {
				v := *cnyBal
				bal = &v
			}
			shortTerm = origShort
			if cnyShort != nil {
				v := *cnyShort
				shortTerm = &v
			}
		} else if cnyBal == nil {
			bal = nil
			shortTerm = nil
			if origBal != nil || origShort != nil {
				fxMissing = true
			}
		} else {
			v := *cnyBal
			bal = &v
			if cnyShort != nil {
				sv := *cnyShort
				shortTerm = &sv
			}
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
	if err := a.requireStore(); err != nil {
		return AssetWriteResult{}, err
	}
	name := strings.TrimSpace(req.Name)
	if n := utf8.RuneCountInString(name); n < 1 || n > 120 {
		return AssetWriteResult{}, NewError(CodeInvalidArgument, false, "资产名称长度必须在 1 到 120 个字符之间").WithDetail("field", "name")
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
	if req.CostMinor != nil && *req.CostMinor < 0 {
		return AssetWriteResult{}, NewError(CodeInvalidArgument, false, "cost_minor 不能为负数").WithDetail("field", "cost_minor")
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

	asOf := a.now().In(model.Shanghai)
	valDate, err := normalizeValuationDate(req.ValuationAt, asOf)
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
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, normalizeBalanceEntrypoint(req.Entrypoint), req.TraceID)
	if err != nil {
		return AssetWriteResult{}, err
	}
	key := defaultIdempotencyKey("asset-create", req.IdempotencyKey)
	nowStr := asOf.Format(time.RFC3339Nano)
	note := strings.TrimSpace(req.Note)
	goalID := trimOptionalString(req.GoalID)
	qtyDec := trimOptionalString(req.QuantityDecimal)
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

	var result AssetWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[AssetWriteResult](ctx, tx, ActionAssetCreate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		accountID := reqAccountID
		if accountID != "" {
			exists, err := store.AccountExistsInLedgerTx(ctx, tx, accountID)
			if err != nil {
				return err
			}
			if !exists {
				return NewError(CodeNotFound, false, fmt.Sprintf("找不到账户 %s", accountID)).WithDetail("account_id", accountID)
			}
		} else {
			accountID, err = store.EnsureDefaultAssetAccountTx(ctx, tx, currency)
			if err != nil {
				return err
			}
		}

		assetID := "ast_" + model.NewRequestID()
		mv := req.MarketValueMinor
		row := store.AssetRow{
			AssetID:          assetID,
			AssetType:        assetType,
			AccountID:        accountID,
			AssetClass:       assetClass,
			QuantityDecimal:  qtyDec,
			MarketValueMinor: &mv,
			Currency:         currency,
			ValuationStatus:  "observed",
			ValuationAt:      &valDate,
			Name:             name,
			Liquidity:        liquidity,
			CostMinor:        req.CostMinor,
			ValuationSource:  valSource,
			StaleAfterDays:   req.StaleAfterDays,
			GoalID:           goalID,
			AutoInflowMinor:  req.AutoInflowMinor,
			Note:             note,
		}
		if err := store.InsertAssetRowTx(ctx, tx, row); err != nil {
			return err
		}

		fxNum, fxDen, cnyMinor, err := computeAssetCNYMinorTx(ctx, tx, mv, currency, valDate)
		if err != nil {
			return err
		}
		valuationID := "val_" + model.NewRequestID()
		histRow := store.ValuationHistoryRow{
			ValuationID:        valuationID,
			AssetID:            assetID,
			MarketValueMinor:   mv,
			Currency:           currency,
			CNYEquivalentMinor: cnyMinor,
			FXRateNum:          fxNum,
			FXRateDen:          fxDen,
			ValuationAt:        valDate,
			ValuationSource:    valSource,
			Note:               note,
			RecordedAt:         nowStr,
		}
		if err := store.InsertValuationHistoryTx(ctx, tx, histRow); err != nil {
			return err
		}

		afterHash := HashSnapshot(row)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionAssetCreate,
			PermissionUsed: "C",
			ResourceRefs:   []string{assetID, valuationID},
			IdempotencyKey: key,
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		changeID, _, err := appendChangelog(ctx, tx, "asset", assetID, "create", 1, struct {
			After store.AssetRow `json:"after"`
		}{After: row}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = AssetWriteResult{
			Asset:       toPlanningAsset(row, asOf, cnyMinor, fxNum, fxDen),
			ValuationID: valuationID,
			AuditID:     auditEntry.AuditID,
			ChangeID:    changeID,
		}
		return saveIdempotency(ctx, tx, ActionAssetCreate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return AssetWriteResult{}, MapError(err)
	}
	return result, nil
}

// UpdateAsset updates mutable fields of an active asset and appends a valuation history row if valuation changed.
func (a *App) UpdateAsset(ctx context.Context, req AssetUpdateRequest) (AssetWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return AssetWriteResult{}, err
	}
	assetID := strings.TrimSpace(req.AssetID)
	if assetID == "" {
		return AssetWriteResult{}, NewError(CodeInvalidArgument, false, "asset_id 必填").WithDetail("field", "asset_id")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, normalizeBalanceEntrypoint(req.Entrypoint), req.TraceID)
	if err != nil {
		return AssetWriteResult{}, err
	}
	key := defaultIdempotencyKey("asset-update", req.IdempotencyKey)
	asOf := a.now().In(model.Shanghai)
	nowStr := asOf.Format(time.RFC3339Nano)
	inputHash := HashSnapshot(req)

	var result AssetWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[AssetWriteResult](ctx, tx, ActionAssetUpdate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := store.GetAssetRowTx(ctx, tx, assetID)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到资产 %s", assetID)).WithDetail("asset_id", assetID)
		}
		if err != nil {
			return err
		}
		if before.ArchivedAt != nil {
			return NewError(CodeInvalidArgument, false, "已归档的资产不可修改").WithDetail("asset_id", assetID)
		}

		updated := before
		valChanged := false
		if req.Name != nil {
			name := strings.TrimSpace(*req.Name)
			if n := utf8.RuneCountInString(name); n < 1 || n > 120 {
				return NewError(CodeInvalidArgument, false, "资产名称长度必须在 1 到 120 个字符之间").WithDetail("field", "name")
			}
			updated.Name = name
		}
		if req.AssetClass != nil {
			cls := strings.ToLower(strings.TrimSpace(*req.AssetClass))
			if !validAssetClass(cls) {
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的资产类别 asset_class: %q", *req.AssetClass)).WithDetail("field", "asset_class")
			}
			updated.AssetClass = cls
		}
		if req.AssetType != nil {
			typ := strings.ToLower(strings.TrimSpace(*req.AssetType))
			if !validAssetType(typ) {
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的资产类型 asset_type: %q", *req.AssetType)).WithDetail("field", "asset_type")
			}
			updated.AssetType = typ
		}
		if req.AccountID != nil && strings.TrimSpace(*req.AccountID) != "" {
			aid := strings.TrimSpace(*req.AccountID)
			exists, err := store.AccountExistsInLedgerTx(ctx, tx, aid)
			if err != nil {
				return err
			}
			if !exists {
				return NewError(CodeNotFound, false, fmt.Sprintf("找不到账户 %s", aid)).WithDetail("account_id", aid)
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
				return err
			}
			if cur != updated.Currency {
				valChanged = true
			}
			updated.Currency = cur
		}
		if req.MarketValueMinor != nil {
			if *req.MarketValueMinor < 0 {
				return NewError(CodeInvalidArgument, false, "market_value_minor 不能为负数").WithDetail("field", "market_value_minor")
			}
			mv := *req.MarketValueMinor
			if updated.MarketValueMinor == nil || *updated.MarketValueMinor != mv {
				valChanged = true
			}
			updated.MarketValueMinor = &mv
			updated.ValuationStatus = "observed"
		}
		if slices.Contains(req.ClearFields, "cost_minor") {
			updated.CostMinor = nil
		} else if req.CostMinor != nil {
			if *req.CostMinor < 0 {
				return NewError(CodeInvalidArgument, false, "cost_minor 不能为负数").WithDetail("field", "cost_minor")
			}
			c := *req.CostMinor
			updated.CostMinor = &c
		}
		if req.ValuationSource != nil {
			if vs := strings.TrimSpace(*req.ValuationSource); vs != "" {
				updated.ValuationSource = vs
			}
		}
		if req.ValuationAt != nil {
			vd, err := normalizeValuationDate(*req.ValuationAt, asOf)
			if err != nil {
				return err
			}
			updated.ValuationAt = &vd
			valChanged = true
		} else if valChanged && updated.ValuationAt == nil {
			vd := asOf.Format(time.DateOnly)
			updated.ValuationAt = &vd
		}
		if req.ClearStaleDays || slices.Contains(req.ClearFields, "stale_after_days") {
			updated.StaleAfterDays = nil
		} else if req.StaleAfterDays != nil {
			if *req.StaleAfterDays < 0 {
				return NewError(CodeInvalidArgument, false, "stale_after_days 不能为负数").WithDetail("field", "stale_after_days")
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
			v := *req.AutoInflowMinor
			updated.AutoInflowMinor = &v
		}
		if req.QuantityDecimal != nil {
			updated.QuantityDecimal = trimOptionalString(req.QuantityDecimal)
		}
		if req.Note != nil {
			updated.Note = strings.TrimSpace(*req.Note)
		}

		if err := store.UpdateAssetRowTx(ctx, tx, updated); err != nil {
			return err
		}

		valDate := asOf.Format(time.DateOnly)
		if updated.ValuationAt != nil {
			valDate = *updated.ValuationAt
		}
		var fxNum, fxDen, cnyMinor *int64
		if updated.MarketValueMinor != nil {
			fxNum, fxDen, cnyMinor, err = computeAssetCNYMinorTx(ctx, tx, *updated.MarketValueMinor, updated.Currency, valDate)
			if err != nil {
				return err
			}
		}

		valuationID := ""
		resourceRefs := []string{assetID}
		if valChanged && updated.MarketValueMinor != nil {
			valuationID = "val_" + model.NewRequestID()
			if err := store.InsertValuationHistoryTx(ctx, tx, store.ValuationHistoryRow{
				ValuationID:        valuationID,
				AssetID:            assetID,
				MarketValueMinor:   *updated.MarketValueMinor,
				Currency:           updated.Currency,
				CNYEquivalentMinor: cnyMinor,
				FXRateNum:          fxNum,
				FXRateDen:          fxDen,
				ValuationAt:        valDate,
				ValuationSource:    updated.ValuationSource,
				Note:               updated.Note,
				RecordedAt:         nowStr,
			}); err != nil {
				return err
			}
			resourceRefs = append(resourceRefs, valuationID)
		}

		rev, _, err := entityRevisionAndUpdated(ctx, tx, "asset", assetID)
		if err != nil {
			return err
		}
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionAssetUpdate,
			PermissionUsed: "C",
			ResourceRefs:   resourceRefs,
			IdempotencyKey: key,
			BeforeHash:     HashSnapshot(before),
			AfterHash:      HashSnapshot(updated),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		changeID, _, err := appendChangelog(ctx, tx, "asset", assetID, "update", rev+1, struct {
			Before store.AssetRow `json:"before"`
			After  store.AssetRow `json:"after"`
		}{Before: before, After: updated}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = AssetWriteResult{
			Asset:       toPlanningAsset(updated, asOf, cnyMinor, fxNum, fxDen),
			ValuationID: valuationID,
			AuditID:     auditEntry.AuditID,
			ChangeID:    changeID,
		}
		return saveIdempotency(ctx, tx, ActionAssetUpdate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return AssetWriteResult{}, MapError(err)
	}
	return result, nil
}

func (a *App) resolveBalanceActors(actors []store.AuditActor) (resolvedActor, error) {
	var actorType, actorID, entrypoint, traceID string
	if len(actors) > 0 {
		actorType = actors[0].ActorType
		actorID = actors[0].ActorID
		entrypoint = normalizeBalanceEntrypoint(actors[0].Entrypoint)
		traceID = actors[0].TraceID
	}
	return a.resolveActorFields(actorType, actorID, entrypoint, traceID)
}

// ArchiveAsset soft-archives an active asset by setting archived_at (never physical delete).
func (a *App) ArchiveAsset(ctx context.Context, assetID string, actors ...store.AuditActor) (AssetWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return AssetWriteResult{}, err
	}
	trimmedID := strings.TrimSpace(assetID)
	if trimmedID == "" {
		return AssetWriteResult{}, NewError(CodeInvalidArgument, false, "asset_id 必填").WithDetail("field", "asset_id")
	}
	actor, err := a.resolveBalanceActors(actors)
	if err != nil {
		return AssetWriteResult{}, err
	}
	key := defaultIdempotencyKey("asset-archive", "")
	asOf := a.now().In(model.Shanghai)
	nowStr := asOf.Format(time.RFC3339Nano)

	var result AssetWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		before, err := store.GetAssetRowTx(ctx, tx, trimmedID)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到资产 %s", trimmedID)).WithDetail("asset_id", trimmedID)
		}
		if err != nil {
			return err
		}
		if before.ArchivedAt != nil {
			return NewError(CodeInvalidArgument, false, "资产已归档").WithDetail("asset_id", trimmedID)
		}
		if err := store.ArchiveAssetRowTx(ctx, tx, trimmedID, nowStr); err != nil {
			return err
		}
		after := before
		after.ArchivedAt = &nowStr
		rev, _, err := entityRevisionAndUpdated(ctx, tx, "asset", trimmedID)
		if err != nil {
			return err
		}
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionAssetArchive,
			PermissionUsed: "C",
			ResourceRefs:   []string{trimmedID},
			IdempotencyKey: key,
			BeforeHash:     HashSnapshot(before),
			AfterHash:      HashSnapshot(after),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		changeID, _, err := appendChangelog(ctx, tx, "asset", trimmedID, "status_change", rev+1, struct {
			Before store.AssetRow `json:"before"`
			After  store.AssetRow `json:"after"`
		}{Before: before, After: after}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}
		result = AssetWriteResult{
			Asset:    toPlanningAsset(after, asOf, nil, nil, nil),
			AuditID:  auditEntry.AuditID,
			ChangeID: changeID,
		}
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
	if err := a.requireStore(); err != nil {
		return ValuationCheckinResult{}, err
	}
	assetID := strings.TrimSpace(req.AssetID)
	if assetID == "" {
		return ValuationCheckinResult{}, NewError(CodeInvalidArgument, false, "asset_id 必填").WithDetail("field", "asset_id")
	}
	if req.MarketValueMinor < 0 {
		return ValuationCheckinResult{}, NewError(CodeInvalidArgument, false, "market_value_minor 不能为负数").WithDetail("field", "market_value_minor")
	}
	asOf := a.now().In(model.Shanghai)
	valDate, err := normalizeValuationDate(req.ValuationAt, asOf)
	if err != nil {
		return ValuationCheckinResult{}, err
	}
	source := strings.TrimSpace(req.ValuationSource)
	if source == "" {
		source = "manual_checkin"
	}
	note := strings.TrimSpace(req.Note)
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, normalizeBalanceEntrypoint(req.Entrypoint), req.TraceID)
	if err != nil {
		return ValuationCheckinResult{}, err
	}
	key := defaultIdempotencyKey("asset-val", req.IdempotencyKey)
	nowStr := asOf.Format(time.RFC3339Nano)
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

	var result ValuationCheckinResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ValuationCheckinResult](ctx, tx, ActionAssetValuation, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := store.GetAssetRowTx(ctx, tx, assetID)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到资产 %s", assetID)).WithDetail("asset_id", assetID)
		}
		if err != nil {
			return err
		}
		if before.ArchivedAt != nil {
			return NewError(CodeInvalidArgument, false, "已归档资产无法录入估值").WithDetail("asset_id", assetID)
		}

		updated := before
		mv := req.MarketValueMinor
		updated.MarketValueMinor = &mv
		updated.ValuationAt = &valDate
		updated.ValuationStatus = "observed"
		updated.ValuationSource = source
		if err := store.UpdateAssetRowTx(ctx, tx, updated); err != nil {
			return err
		}

		fxNum, fxDen, cnyMinor, err := computeAssetCNYMinorTx(ctx, tx, mv, updated.Currency, valDate)
		if err != nil {
			return err
		}
		valuationID := "val_" + model.NewRequestID()
		if err := store.InsertValuationHistoryTx(ctx, tx, store.ValuationHistoryRow{
			ValuationID:        valuationID,
			AssetID:            assetID,
			MarketValueMinor:   mv,
			Currency:           updated.Currency,
			CNYEquivalentMinor: cnyMinor,
			FXRateNum:          fxNum,
			FXRateDen:          fxDen,
			ValuationAt:        valDate,
			ValuationSource:    source,
			Note:               note,
			RecordedAt:         nowStr,
		}); err != nil {
			return err
		}

		rev, _, err := entityRevisionAndUpdated(ctx, tx, "asset", assetID)
		if err != nil {
			return err
		}
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionAssetValuation,
			PermissionUsed: "C",
			ResourceRefs:   []string{assetID, valuationID},
			IdempotencyKey: key,
			BeforeHash:     HashSnapshot(before),
			AfterHash:      HashSnapshot(updated),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		if _, _, err := appendChangelog(ctx, tx, "asset", assetID, "update", rev+1, struct {
			ValuationID string         `json:"valuation_id"`
			After       store.AssetRow `json:"after"`
		}{ValuationID: valuationID, After: updated}, auditEntry.AuditID, key, actor, nowStr); err != nil {
			return err
		}

		result = ValuationCheckinResult{
			Asset:       toPlanningAsset(updated, asOf, cnyMinor, fxNum, fxDen),
			ValuationID: valuationID,
			AuditID:     auditEntry.AuditID,
		}
		return saveIdempotency(ctx, tx, ActionAssetValuation, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ValuationCheckinResult{}, MapError(err)
	}
	return result, nil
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
		out = append(out, ValuationHistoryItem{
			ValuationID:        r.ValuationID,
			AssetID:            r.AssetID,
			MarketValueMinor:   r.MarketValueMinor,
			Currency:           r.Currency,
			CNYEquivalentMinor: r.CNYEquivalentMinor,
			FXRateNum:          r.FXRateNum,
			FXRateDen:          r.FXRateDen,
			ValuationAt:        r.ValuationAt,
			ValuationSource:    r.ValuationSource,
			Note:               r.Note,
			RecordedAt:         r.RecordedAt,
		})
	}
	return out, nil
}

// CreateLiability persists a new liability row with audit + changelog.
func (a *App) CreateLiability(ctx context.Context, req LiabilityCreateRequest) (LiabilityWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return LiabilityWriteResult{}, err
	}
	name := strings.TrimSpace(req.Name)
	if n := utf8.RuneCountInString(name); n < 1 || n > 120 {
		return LiabilityWriteResult{}, NewError(CodeInvalidArgument, false, "负债名称长度必须在 1 到 120 个字符之间").WithDetail("field", "name")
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
	var repayJSON *string
	if req.Installment != nil {
		raw, err := json.Marshal(req.Installment)
		if err != nil {
			return LiabilityWriteResult{}, err
		}
		s := string(raw)
		repayJSON = &s
	}

	principal := req.PrincipalMinor
	if principal == nil && req.BalanceMinor != nil && req.BilledMinor == nil && linkStatus != "unlinked" {
		v := *req.BalanceMinor
		principal = &v
	}
	billed := req.BilledMinor
	unbilled := req.UnbilledMinor
	unbilledKnown := false
	if req.UnbilledKnown != nil {
		unbilledKnown = *req.UnbilledKnown
	} else if unbilled != nil {
		unbilledKnown = true
	}
	shortTerm := req.ShortTermMinor
	if linkStatus == "unlinked" {
		principal, billed, unbilled, shortTerm = nil, nil, nil, nil
		unbilledKnown = false
	} else {
		for _, p := range []struct {
			name string
			val  *int64
		}{{"principal_minor", principal}, {"billed_minor", billed}, {"unbilled_minor", unbilled}, {"short_term_minor", shortTerm}} {
			if p.val != nil && *p.val < 0 {
				return LiabilityWriteResult{}, NewError(CodeInvalidArgument, false, p.name+" 不能为负数").WithDetail("field", p.name)
			}
		}
		if unbilledKnown && unbilled == nil {
			z := int64(0)
			unbilled = &z
		}
		if !unbilledKnown {
			unbilled = nil
		}
		if shortTerm == nil && lType != "mortgage" {
			// Default short-term exposure for revolving/short loans equals total known balance if omitted.
			if principal != nil {
				v := *principal
				shortTerm = &v
			} else if billed != nil || unbilled != nil {
				var sum int64
				if billed != nil {
					sum += *billed
				}
				if unbilled != nil {
					sum += *unbilled
				}
				shortTerm = &sum
			}
		}
	}

	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, normalizeBalanceEntrypoint(req.Entrypoint), req.TraceID)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	key := defaultIdempotencyKey("liab-create", req.IdempotencyKey)
	asOf := a.now().In(model.Shanghai)
	nowStr := asOf.Format(time.RFC3339Nano)
	note := strings.TrimSpace(req.Note)
	acctID := trimOptionalString(req.AccountID)
	inputHash := HashSnapshot(req)

	var result LiabilityWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[LiabilityWriteResult](ctx, tx, ActionLiabilityCreate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}
		if acctID != nil {
			exists, err := store.AccountExistsInLedgerTx(ctx, tx, *acctID)
			if err != nil {
				return err
			}
			if !exists {
				return NewError(CodeNotFound, false, fmt.Sprintf("找不到账户 %s", *acctID)).WithDetail("account_id", *acctID)
			}
		}

		liabilityID := "lia_" + model.NewRequestID()
		row := store.LiabilityRow{
			LiabilityID:    liabilityID,
			AccountID:      acctID,
			LiabilityType:  lType,
			PrincipalMinor: principal,
			BilledMinor:    billed,
			UnbilledMinor:  unbilled,
			UnbilledKnown:  unbilledKnown,
			RepaymentJSON:  repayJSON,
			Currency:       currency,
			LinkStatus:     linkStatus,
			DueOn:          dueOn,
			Name:           name,
			ShortTermMinor: shortTerm,
			AnnualRateBps:  annualBps,
			AprBps:         aprBps,
			Note:           note,
		}
		if err := store.InsertLiabilityRowTx(ctx, tx, row); err != nil {
			return err
		}

		var cnyBal, cnyShort, fxNum, fxDen *int64
		if bal := rawLiabilityBalance(row); bal != nil {
			fxNum, fxDen, cnyBal, err = computeAssetCNYMinorTx(ctx, tx, *bal, row.Currency, asOf.Format(time.DateOnly))
			if err != nil {
				return err
			}
		}
		if row.ShortTermMinor != nil {
			_, _, cnyShort, err = computeAssetCNYMinorTx(ctx, tx, *row.ShortTermMinor, row.Currency, asOf.Format(time.DateOnly))
			if err != nil {
				return err
			}
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionLiabilityCreate,
			PermissionUsed: "C",
			ResourceRefs:   []string{liabilityID},
			IdempotencyKey: key,
			AfterHash:      HashSnapshot(row),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		changeID, _, err := appendChangelog(ctx, tx, "liability", liabilityID, "create", 1, struct {
			After store.LiabilityRow `json:"after"`
		}{After: row}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}
		result = LiabilityWriteResult{
			Liability: toPlanningLiability(row, cnyBal, cnyShort, fxNum, fxDen),
			AuditID:   auditEntry.AuditID,
			ChangeID:  changeID,
		}
		return saveIdempotency(ctx, tx, ActionLiabilityCreate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return LiabilityWriteResult{}, MapError(err)
	}
	return result, nil
}

// UpdateLiability updates mutable fields of an active liability row.
func (a *App) UpdateLiability(ctx context.Context, req LiabilityUpdateRequest) (LiabilityWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return LiabilityWriteResult{}, err
	}
	liabilityID := strings.TrimSpace(req.LiabilityID)
	if liabilityID == "" {
		return LiabilityWriteResult{}, NewError(CodeInvalidArgument, false, "liability_id 必填").WithDetail("field", "liability_id")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, normalizeBalanceEntrypoint(req.Entrypoint), req.TraceID)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	key := defaultIdempotencyKey("liab-update", req.IdempotencyKey)
	asOf := a.now().In(model.Shanghai)
	nowStr := asOf.Format(time.RFC3339Nano)
	inputHash := HashSnapshot(req)

	var result LiabilityWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[LiabilityWriteResult](ctx, tx, ActionLiabilityUpdate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := store.GetLiabilityRowTx(ctx, tx, liabilityID)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到负债 %s", liabilityID)).WithDetail("liability_id", liabilityID)
		}
		if err != nil {
			return err
		}
		if before.ArchivedAt != nil {
			return NewError(CodeInvalidArgument, false, "已归档负债不可修改").WithDetail("liability_id", liabilityID)
		}

		oldBal := rawLiabilityBalance(before)
		updated := before
		if req.Name != nil {
			name := strings.TrimSpace(*req.Name)
			if n := utf8.RuneCountInString(name); n < 1 || n > 120 {
				return NewError(CodeInvalidArgument, false, "负债名称长度必须在 1 到 120 个字符之间").WithDetail("field", "name")
			}
			updated.Name = name
		}
		if req.Type != nil {
			typ := strings.ToLower(strings.TrimSpace(*req.Type))
			if !validLiabilityType(typ) {
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的负债类型 type: %q", *req.Type)).WithDetail("field", "type")
			}
			updated.LiabilityType = typ
		}
		if req.LinkStatus != nil {
			ls := strings.ToLower(strings.TrimSpace(*req.LinkStatus))
			if !validLinkStatus(ls) {
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的接入状态 link_status: %q", *req.LinkStatus)).WithDetail("field", "link_status")
			}
			updated.LinkStatus = ls
		}
		if req.Currency != nil {
			cur := strings.ToUpper(strings.TrimSpace(*req.Currency))
			if _, err := validateSupportedCurrency("currency", cur); err != nil {
				return err
			}
			updated.Currency = cur
		}
		if req.AccountID != nil {
			acct := trimOptionalString(req.AccountID)
			if acct != nil {
				exists, err := store.AccountExistsInLedgerTx(ctx, tx, *acct)
				if err != nil {
					return err
				}
				if !exists {
					return NewError(CodeNotFound, false, fmt.Sprintf("找不到账户 %s", *acct)).WithDetail("account_id", *acct)
				}
			}
			updated.AccountID = acct
		}
		clearPrincipal := slices.Contains(req.ClearFields, "principal_minor")
		clearBilled := slices.Contains(req.ClearFields, "billed_minor")
		clearShortTerm := slices.Contains(req.ClearFields, "short_term_minor")
		clearAnnualRate := slices.Contains(req.ClearFields, "annual_rate_bps")
		clearApr := slices.Contains(req.ClearFields, "apr_bps")

		if clearPrincipal {
			updated.PrincipalMinor = nil
		} else if req.PrincipalMinor != nil {
			if *req.PrincipalMinor < 0 {
				return NewError(CodeInvalidArgument, false, "principal_minor 不能为负数").WithDetail("field", "principal_minor")
			}
			v := *req.PrincipalMinor
			updated.PrincipalMinor = &v
		} else if req.BalanceMinor != nil && req.BilledMinor == nil {
			if *req.BalanceMinor < 0 {
				return NewError(CodeInvalidArgument, false, "balance_minor 不能为负数").WithDetail("field", "balance_minor")
			}
			v := *req.BalanceMinor
			updated.PrincipalMinor = &v
		}
		if clearBilled {
			updated.BilledMinor = nil
		} else if req.BilledMinor != nil {
			if *req.BilledMinor < 0 {
				return NewError(CodeInvalidArgument, false, "billed_minor 不能为负数").WithDetail("field", "billed_minor")
			}
			v := *req.BilledMinor
			updated.BilledMinor = &v
			if req.PrincipalMinor == nil {
				updated.PrincipalMinor = nil
			}
		}
		if req.UnbilledKnown != nil {
			updated.UnbilledKnown = *req.UnbilledKnown
		}
		if req.UnbilledMinor != nil {
			if *req.UnbilledMinor < 0 {
				return NewError(CodeInvalidArgument, false, "unbilled_minor 不能为负数").WithDetail("field", "unbilled_minor")
			}
			v := *req.UnbilledMinor
			updated.UnbilledMinor = &v
			if req.UnbilledKnown == nil {
				updated.UnbilledKnown = true
			}
		}
		if clearShortTerm {
			updated.ShortTermMinor = nil
		} else if req.ShortTermMinor != nil {
			if *req.ShortTermMinor < 0 {
				return NewError(CodeInvalidArgument, false, "short_term_minor 不能为负数").WithDetail("field", "short_term_minor")
			}
			v := *req.ShortTermMinor
			updated.ShortTermMinor = &v
		}
		if updated.LinkStatus == "unlinked" {
			updated.PrincipalMinor, updated.BilledMinor, updated.UnbilledMinor, updated.ShortTermMinor = nil, nil, nil, nil
			updated.UnbilledKnown = false
		} else {
			if updated.UnbilledKnown && updated.UnbilledMinor == nil {
				z := int64(0)
				updated.UnbilledMinor = &z
			}
			if !updated.UnbilledKnown {
				updated.UnbilledMinor = nil
			}
			if req.ShortTermMinor == nil && !clearShortTerm && (updated.LiabilityType == "credit_card" || updated.LiabilityType == "bnpl") {
				newBal := rawLiabilityBalance(updated)
				balanceChanged := (oldBal == nil) != (newBal == nil) || (oldBal != nil && newBal != nil && *oldBal != *newBal)
				if balanceChanged {
					if newBal != nil {
						v := *newBal
						updated.ShortTermMinor = &v
					} else {
						updated.ShortTermMinor = nil
					}
				}
			}
		}
		if clearAnnualRate {
			updated.AnnualRateBps = nil
		} else if req.AnnualRateBps != nil || req.AnnualRate != nil {
			bps, err := rateToBpsPtr(req.AnnualRateBps, req.AnnualRate, "annual_rate_bps")
			if err != nil {
				return err
			}
			updated.AnnualRateBps = bps
		}
		if clearApr {
			updated.AprBps = nil
		} else if req.AprBps != nil || req.Apr != nil {
			bps, err := rateToBpsPtr(req.AprBps, req.Apr, "apr_bps")
			if err != nil {
				return err
			}
			updated.AprBps = bps
		}
		if req.Installment != nil {
			raw, err := json.Marshal(req.Installment)
			if err != nil {
				return err
			}
			s := string(raw)
			updated.RepaymentJSON = &s
		}
		if req.ClearDueOn || slices.Contains(req.ClearFields, "due_on") {
			updated.DueOn = nil
		} else if req.DueOn != nil {
			due, err := parseOptionalDateOnly("due_on", req.DueOn)
			if err != nil {
				return err
			}
			updated.DueOn = due
		}
		if req.Note != nil {
			updated.Note = strings.TrimSpace(*req.Note)
		}

		if err := store.UpdateLiabilityRowTx(ctx, tx, updated); err != nil {
			return err
		}

		var cnyBal, cnyShort, fxNum, fxDen *int64
		if bal := rawLiabilityBalance(updated); bal != nil {
			fxNum, fxDen, cnyBal, err = computeAssetCNYMinorTx(ctx, tx, *bal, updated.Currency, asOf.Format(time.DateOnly))
			if err != nil {
				return err
			}
		}
		if updated.ShortTermMinor != nil {
			_, _, cnyShort, err = computeAssetCNYMinorTx(ctx, tx, *updated.ShortTermMinor, updated.Currency, asOf.Format(time.DateOnly))
			if err != nil {
				return err
			}
		}

		rev, _, err := entityRevisionAndUpdated(ctx, tx, "liability", liabilityID)
		if err != nil {
			return err
		}
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionLiabilityUpdate,
			PermissionUsed: "C",
			ResourceRefs:   []string{liabilityID},
			IdempotencyKey: key,
			BeforeHash:     HashSnapshot(before),
			AfterHash:      HashSnapshot(updated),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		changeID, _, err := appendChangelog(ctx, tx, "liability", liabilityID, "update", rev+1, struct {
			Before store.LiabilityRow `json:"before"`
			After  store.LiabilityRow `json:"after"`
		}{Before: before, After: updated}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}
		result = LiabilityWriteResult{
			Liability: toPlanningLiability(updated, cnyBal, cnyShort, fxNum, fxDen),
			AuditID:   auditEntry.AuditID,
			ChangeID:  changeID,
		}
		return saveIdempotency(ctx, tx, ActionLiabilityUpdate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return LiabilityWriteResult{}, MapError(err)
	}
	return result, nil
}

// ArchiveLiability soft-archives an active liability by setting archived_at.
func (a *App) ArchiveLiability(ctx context.Context, liabilityID string, actors ...store.AuditActor) (LiabilityWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return LiabilityWriteResult{}, err
	}
	trimmedID := strings.TrimSpace(liabilityID)
	if trimmedID == "" {
		return LiabilityWriteResult{}, NewError(CodeInvalidArgument, false, "liability_id 必填").WithDetail("field", "liability_id")
	}
	actor, err := a.resolveBalanceActors(actors)
	if err != nil {
		return LiabilityWriteResult{}, err
	}
	key := defaultIdempotencyKey("liab-archive", "")
	asOf := a.now().In(model.Shanghai)
	nowStr := asOf.Format(time.RFC3339Nano)

	var result LiabilityWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		before, err := store.GetLiabilityRowTx(ctx, tx, trimmedID)
		if errors.Is(err, sql.ErrNoRows) {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到负债 %s", trimmedID)).WithDetail("liability_id", trimmedID)
		}
		if err != nil {
			return err
		}
		if before.ArchivedAt != nil {
			return NewError(CodeInvalidArgument, false, "负债已归档").WithDetail("liability_id", trimmedID)
		}
		if err := store.ArchiveLiabilityRowTx(ctx, tx, trimmedID, nowStr); err != nil {
			return err
		}
		after := before
		after.ArchivedAt = &nowStr
		rev, _, err := entityRevisionAndUpdated(ctx, tx, "liability", trimmedID)
		if err != nil {
			return err
		}
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionLiabilityArchive,
			PermissionUsed: "C",
			ResourceRefs:   []string{trimmedID},
			IdempotencyKey: key,
			BeforeHash:     HashSnapshot(before),
			AfterHash:      HashSnapshot(after),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		changeID, _, err := appendChangelog(ctx, tx, "liability", trimmedID, "status_change", rev+1, struct {
			Before store.LiabilityRow `json:"before"`
			After  store.LiabilityRow `json:"after"`
		}{Before: before, After: after}, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}
		result = LiabilityWriteResult{
			Liability: toPlanningLiability(after, nil, nil, nil, nil),
			AuditID:   auditEntry.AuditID,
			ChangeID:  changeID,
		}
		return nil
	})
	if err != nil {
		return LiabilityWriteResult{}, MapError(err)
	}
	return result, nil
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

func buildRealHealthMetrics(assetsMinor, liabilitiesMinor, liquidMinor, shortTermMinor, incomeMinor, expenseMinor, debtServiceMinor int64) planning.HealthMetrics {
	outflowMinor := expenseMinor + debtServiceMinor

	var debtInd planning.Indicator
	if assetsMinor > 0 {
		v := float64(liabilitiesMinor) / float64(assetsMinor)
		debtInd.Value = &v
		switch {
		case v < 0.5:
			debtInd.Tier = "green"
		case v >= 0.7:
			debtInd.Tier = "red"
		default:
			debtInd.Tier = "yellow"
		}
	} else if liabilitiesMinor > 0 {
		debtInd.Tier = "red"
	} else {
		z := 0.0
		debtInd.Value = &z
		debtInd.Tier = "green"
	}

	var dtiInd planning.Indicator
	if incomeMinor > 0 {
		v := float64(debtServiceMinor) / float64(incomeMinor)
		dtiInd.Value = &v
		switch {
		case v < 0.3:
			dtiInd.Tier = "green"
		case v >= 0.5:
			dtiInd.Tier = "red"
		default:
			dtiInd.Tier = "yellow"
		}
	} else if debtServiceMinor > 0 {
		dtiInd.Tier = "red"
	} else {
		z := 0.0
		dtiInd.Value = &z
		dtiInd.Tier = "green"
	}

	var emgInd planning.Indicator
	if outflowMinor > 0 {
		v := float64(liquidMinor) / float64(outflowMinor)
		emgInd.Value = &v
		switch {
		case v >= 6.0:
			emgInd.Tier = "green"
		case v < 3.0:
			emgInd.Tier = "red"
		default:
			emgInd.Tier = "yellow"
		}
	} else {
		emgInd.Tier = "green"
	}

	var liqInd planning.Indicator
	if shortTermMinor > 0 {
		v := float64(liquidMinor) / float64(shortTermMinor)
		liqInd.Value = &v
		switch {
		case v >= 2.0:
			liqInd.Tier = "green"
		case v < 1.0:
			liqInd.Tier = "red"
		default:
			liqInd.Tier = "yellow"
		}
	} else {
		liqInd.Tier = "green"
	}

	worst := tierWorse(debtInd.Tier, tierWorse(dtiInd.Tier, tierWorse(emgInd.Tier, liqInd.Tier)))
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
		Worst:            worst,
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
	asOfStr := asOf.Format(time.RFC3339)
	asOfDate := asOf.Format(time.DateOnly)

	var assetRows []store.AssetRow
	var liabRows []store.LiabilityRow
	var historyRows []store.ValuationHistoryRow
	var incomeMinor, expenseMinor int64

	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		assetRows, err = store.ListActiveAssetRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		liabRows, err = store.ListActiveLiabilityRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		historyRows, err = store.ListActiveAssetValuationHistoryTx(ctx, tx)
		if err != nil {
			return err
		}
		incomeMinor, expenseMinor, err = store.LoadBalanceSheetCashflowFactsTx(ctx, tx, asOf)
		return err
	})
	if err != nil {
		return planning.BalanceSheetScreen{}, MapError(err)
	}

	// Collect all foreign currencies present and resolve FX via ConvertAmounts + LookupSnapshotForDate.
	fxItems := make([]model.FXConversionInput, 0, len(assetRows)+len(liabRows)*2)
	for _, ast := range assetRows {
		if ast.MarketValueMinor != nil {
			fxItems = append(fxItems, model.FXConversionInput{
				Ref:         "asset:" + ast.AssetID,
				AmountMinor: *ast.MarketValueMinor,
				Currency:    ast.Currency,
			})
		}
	}
	for _, lia := range liabRows {
		if bal := rawLiabilityBalance(lia); bal != nil {
			fxItems = append(fxItems, model.FXConversionInput{
				Ref:         "liab:" + lia.LiabilityID,
				AmountMinor: *bal,
				Currency:    lia.Currency,
			})
		}
		if lia.LinkStatus != "unlinked" && lia.ShortTermMinor != nil {
			fxItems = append(fxItems, model.FXConversionInput{
				Ref:         "liab_short:" + lia.LiabilityID,
				AmountMinor: *lia.ShortTermMinor,
				Currency:    lia.Currency,
			})
		}
	}

	report, err := a.ConvertAmounts(ctx, FXConvertRequest{
		AsOf:              asOf.Format(time.RFC3339Nano),
		ConversionAsOf:    asOf.Format(time.RFC3339Nano),
		ReportingCurrency: "CNY",
		UseDefaultRates:   true,
		Items:             fxItems,
	})
	if err != nil {
		return planning.BalanceSheetScreen{}, err
	}

	convByRef := make(map[string]model.FXConversionItem, len(report.Items))
	for _, it := range report.Items {
		convByRef[it.Ref] = it
	}

	// Cache per-currency FX snapshot details via LookupSnapshotForDate / LookupDateRate.
	type fxMeta struct {
		rateNum *int64
		rateDen *int64
		snapID  *string
		stale   bool
		missing bool
	}
	fxMetaByCur := map[string]fxMeta{}
	getFXMeta := func(cur string) (fxMeta, error) {
		if cur == "CNY" {
			return fxMeta{}, nil
		}
		if m, ok := fxMetaByCur[cur]; ok {
			return m, nil
		}
		snap, err := a.LookupSnapshotForDate(ctx, cur, "CNY", asOfDate)
		if err != nil {
			return fxMeta{}, err
		}
		if snap != nil {
			num, den, sid := snap.RateNum, snap.RateDen, snap.SnapshotID
			m := fxMeta{rateNum: &num, rateDen: &den, snapID: &sid}
			fxMetaByCur[cur] = m
			return m, nil
		}
		rateRes, err := a.LookupDateRate(ctx, cur, "CNY", asOfDate)
		if err != nil {
			return fxMeta{}, err
		}
		m := fxMeta{stale: rateRes.Stale, missing: !rateRes.Found}
		if rateRes.Snapshot != nil {
			sid := rateRes.Snapshot.SnapshotID
			m.snapID = &sid
		}
		fxMetaByCur[cur] = m
		return m, nil
	}

	type expAcc struct {
		item planning.CurrencyExposureItem
	}
	expMap := map[string]*expAcc{}
	ensureExp := func(cur string) (*expAcc, error) {
		if e, ok := expMap[cur]; ok {
			return e, nil
		}
		meta, err := getFXMeta(cur)
		if err != nil {
			return nil, err
		}
		e := &expAcc{
			item: planning.CurrencyExposureItem{
				Currency:     cur,
				FXRateNum:    meta.rateNum,
				FXRateDen:    meta.rateDen,
				FXSnapshotID: meta.snapID,
				FXStale:      meta.stale,
				FXMissing:    meta.missing,
			},
		}
		expMap[cur] = e
		return e, nil
	}

	warnings := append([]string{}, report.Warnings...)
	assets := make([]planning.AssetValuation, 0, len(assetRows))
	var totalAssetsMinor, liquidMinor int64
	var staleCount, unpricedFXCount int

	for _, ast := range assetRows {
		exp, err := ensureExp(ast.Currency)
		if err != nil {
			return planning.BalanceSheetScreen{}, err
		}
		exp.item.AssetCount++
		if ast.MarketValueMinor != nil {
			exp.item.OriginalAssetsMinor += *ast.MarketValueMinor
		}

		var cnyPtr, fxNum, fxDen *int64
		if ast.Currency == "CNY" && ast.MarketValueMinor != nil {
			v := *ast.MarketValueMinor
			cnyPtr = &v
		} else if ci, ok := convByRef["asset:"+ast.AssetID]; ok && ci.Converted && ci.TargetMinor != nil {
			v := *ci.TargetMinor
			cnyPtr = &v
			fxNum = exp.item.FXRateNum
			fxDen = exp.item.FXRateDen
		} else if ast.MarketValueMinor != nil {
			z := int64(0)
			cnyPtr = &z
			unpricedFXCount++
			if ci.Warning != nil && !slices.Contains(warnings, *ci.Warning) {
				warnings = append(warnings, *ci.Warning)
			}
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
			exp.item.CnyAssetsMinor += *cnyPtr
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
		exp.item.LiabilityCount++

		var cnyBal, cnyShort, fxNum, fxDen *int64
		if lia.LinkStatus == "unlinked" {
			unlinkedCount++
		} else {
			if orig := rawLiabilityBalance(lia); orig != nil {
				exp.item.OriginalLiabMinor += *orig
				if lia.Currency == "CNY" {
					v := *orig
					cnyBal = &v
				} else if ci, ok := convByRef["liab:"+lia.LiabilityID]; ok && ci.Converted && ci.TargetMinor != nil {
					v := *ci.TargetMinor
					cnyBal = &v
					fxNum = exp.item.FXRateNum
					fxDen = exp.item.FXRateDen
				} else {
					unpricedFXCount++
					if ci, ok := convByRef["liab:"+lia.LiabilityID]; ok && ci.Warning != nil && !slices.Contains(warnings, *ci.Warning) {
						warnings = append(warnings, *ci.Warning)
					}
				}
			}
			if lia.ShortTermMinor != nil {
				if lia.Currency == "CNY" {
					v := *lia.ShortTermMinor
					cnyShort = &v
				} else if ci, ok := convByRef["liab_short:"+lia.LiabilityID]; ok && ci.Converted && ci.TargetMinor != nil {
					v := *ci.TargetMinor
					cnyShort = &v
				}
			}
		}

		pl := toPlanningLiability(lia, cnyBal, cnyShort, fxNum, fxDen)
		liabilities = append(liabilities, pl)
		if cnyBal != nil {
			totalLiabilitiesMinor += *cnyBal
			exp.item.CnyLiabilitiesMinor += *cnyBal
		}
		if cnyShort != nil {
			shortTermMinor += *cnyShort
		}
	}

	exposure := make([]planning.CurrencyExposureItem, 0, len(expMap))
	for _, acc := range expMap {
		acc.item.CnyNetMinor = acc.item.CnyAssetsMinor - acc.item.CnyLiabilitiesMinor
		if totalAssetsMinor > 0 && !acc.item.FXMissing && !acc.item.FXStale {
			ratio := float64(acc.item.CnyAssetsMinor) / float64(totalAssetsMinor)
			acc.item.ShareRatio = &ratio
		}
		exposure = append(exposure, acc.item)
	}
	sort.Slice(exposure, func(i, j int) bool {
		if exposure[i].Currency == "CNY" {
			return true
		}
		if exposure[j].Currency == "CNY" {
			return false
		}
		return exposure[i].Currency < exposure[j].Currency
	})

	// Build NetWorthSeries from asset_valuation_history + current liabilities.
	series, err := a.buildRealNetWorthSeries(ctx, asOfDate, assets, assetRows, historyRows, totalLiabilitiesMinor, unlinkedCount)
	if err != nil {
		return planning.BalanceSheetScreen{}, err
	}

	var nwChange planning.NetWorthChange
	var bridge *planning.WealthBridge
	if len(series) >= 2 {
		first := series[0]
		last := series[len(series)-1]
		delta := last.NwMinor - first.NwMinor
		assetsDelta := last.AssetsMinor - first.AssetsMinor
		liabDelta := last.LiabilitiesMinor - first.LiabilitiesMinor
		cashDelta := last.CashMinor - first.CashMinor
		marketDelta := assetsDelta - cashDelta
		nwChange = planning.NetWorthChange{
			DeltaMinor:   delta,
			SavingsMinor: cashDelta,
			MarketMinor:  marketDelta,
		}
		bridge = &planning.WealthBridge{
			StartDate:             first.D,
			EndDate:               last.D,
			OpeningMinor:          first.NwMinor,
			SavingsMinor:          cashDelta,
			MarketDeltaMinor:      marketDelta,
			LiabilitiesDeltaMinor: liabDelta,
			ClosingMinor:          last.NwMinor,
			DeltaMinor:            delta,
			BasisNote:             "基于真实估值历史快照与当前负债计算的净值变化归因",
		}
	} else if len(series) == 1 {
		p := series[0]
		bridge = &planning.WealthBridge{
			StartDate:    p.D,
			EndDate:      p.D,
			OpeningMinor: p.NwMinor,
			ClosingMinor: p.NwMinor,
			BasisNote:    "首期真实估值快照基准",
		}
	}

	healthMetrics := buildRealHealthMetrics(
		totalAssetsMinor,
		totalLiabilitiesMinor,
		liquidMinor,
		shortTermMinor,
		incomeMinor,
		expenseMinor,
		0,
	)
	health := []planning.HealthPoint{
		{
			Key:     "now",
			Label:   "当前",
			D:       asOfDate,
			Metrics: healthMetrics,
		},
	}

	coverageState := model.StateComplete
	if len(assets) == 0 && len(liabilities) == 0 {
		coverageState = model.StateEmpty
	} else if staleCount > 0 || unlinkedCount > 0 || unpricedFXCount > 0 {
		coverageState = model.StatePartial
	}

	dataNote := buildRealBalanceDataNote(len(assets), len(liabilities), staleCount, unlinkedCount, unpricedFXCount, len(exposure))
	refs := make([]string, 0, len(assets)+len(liabilities))
	for _, ast := range assets {
		refs = append(refs, ast.AssetID)
	}
	for _, lia := range liabilities {
		refs = append(refs, lia.LiabilityID)
	}

	return planning.BalanceSheetScreen{
		Meta: model.Meta{
			RequestID:      model.NewRequestID(),
			AsOf:           asOfStr,
			Timezone:       "Asia/Shanghai",
			DataScope:      "plan.balance_sheet; dataset=real",
			CoverageState:  coverageState,
			FormulaID:      "plan.balance_sheet",
			FormulaVersion: "v13.0",
			SourceRefs:     refs,
			Warnings:       warnings,
		},
		AssumptionSetID:  "asm_real_sqlite",
		DataNote:         dataNote,
		Thresholds:       standardPlanningThresholds(),
		Assets:           assets,
		Liabilities:      liabilities,
		NetWorthSeries:   series,
		NetWorthChange:   nwChange,
		Health:           health,
		CurrencyExposure: exposure,
		WealthBridge:     bridge,
	}, nil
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
	currentByID := make(map[string]planning.AssetValuation, len(currentAssets))
	for _, ca := range currentAssets {
		currentByID[ca.AssetID] = ca
	}

	// Group history check-ins by date (YYYY-MM-DD).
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

	// If active assets exist without history rows, ensure today's snapshot point appears.
	if len(dates) == 0 && len(currentAssets) > 0 {
		dates = append(dates, asOfDate)
	}

	series := make([]planning.NetWorthPoint, 0, len(dates))
	latestByAsset := map[string]store.ValuationHistoryRow{}

	for _, d := range dates {
		checkins := make([]string, 0)
		flags := make([]string, 0)
		for _, h := range byDate[d] {
			latestByAsset[h.AssetID] = h
			checkins = append(checkins, h.ValuationID)
		}

		var totalAssets, cashMinor, fixedMinor, equityMinor, lockedMinor, selfUseMinor int64
		// On dates with history, accumulate all assets valued on or before date d.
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
					if snap != nil {
						converted, convErr := model.ConvertMinor(h.MarketValueMinor, h.Currency, "CNY", snap.RateNum, snap.RateDen)
						if convErr == nil {
							cnyVal = converted
						}
					} else {
						flag := "fx_missing:" + h.Currency + "/CNY"
						if !slices.Contains(flags, flag) {
							flags = append(flags, flag)
						}
						continue
					}
				}
				totalAssets += cnyVal
				switch classByAsset[assetID] {
				case "cash":
					cashMinor += cnyVal
				case "fixed_income":
					fixedMinor += cnyVal
				case "equity", "mixed":
					equityMinor += cnyVal
				case "locked":
					lockedMinor += cnyVal
				case "self_use":
					selfUseMinor += cnyVal
				}
			}
		} else {
			// Fallback single current snapshot when assets exist without valuation history rows.
			for _, ca := range currentAssets {
				if ca.ValuationStatus == "unavailable" {
					continue
				}
				totalAssets += ca.MarketValueMinor
				switch ca.AssetClass {
				case "cash":
					cashMinor += ca.MarketValueMinor
				case "fixed_income":
					fixedMinor += ca.MarketValueMinor
				case "equity", "mixed":
					equityMinor += ca.MarketValueMinor
				case "locked":
					lockedMinor += ca.MarketValueMinor
				case "self_use":
					selfUseMinor += ca.MarketValueMinor
				}
			}
		}

		// If this is the final date and any active asset has no history yet, include it.
		if d == dates[len(dates)-1] && len(byDate[d]) > 0 {
			for _, ca := range currentAssets {
				if _, seen := latestByAsset[ca.AssetID]; seen || ca.ValuationStatus == "unavailable" {
					continue
				}
				totalAssets += ca.MarketValueMinor
				switch ca.AssetClass {
				case "cash":
					cashMinor += ca.MarketValueMinor
				case "fixed_income":
					fixedMinor += ca.MarketValueMinor
				case "equity", "mixed":
					equityMinor += ca.MarketValueMinor
				case "locked":
					lockedMinor += ca.MarketValueMinor
				case "self_use":
					selfUseMinor += ca.MarketValueMinor
				}
			}
		}

		if unlinkedCount > 0 {
			flags = append(flags, "存在未接入负债（不知道 ≠ 0）")
		}
		series = append(series, planning.NetWorthPoint{
			D:                d,
			NwMinor:          totalAssets - currentLiabMinor,
			AssetsMinor:      totalAssets,
			LiabilitiesMinor: currentLiabMinor,
			CashMinor:        cashMinor,
			FixedMinor:       fixedMinor,
			EquityMinor:      equityMinor,
			LockedMinor:      lockedMinor,
			SelfUseMinor:     selfUseMinor,
			Flags:            flags,
			CheckinIDs:       checkins,
		})
	}
	_ = currentByID
	return series, nil
}

func buildRealBalanceDataNote(assetCount, liabCount, staleCount, unlinkedCount, unpricedFXCount, currencyCount int) string {
	if assetCount == 0 && liabCount == 0 {
		return "真实数据（SQLite）：暂无资产与负债记录，添加后将自动追踪净值与健康指标"
	}
	parts := []string{
		fmt.Sprintf("真实数据（SQLite）：%d 项资产 · %d 项负债", assetCount, liabCount),
	}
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
