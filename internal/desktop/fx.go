package desktop

import (
	"context"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

const fxFormula = "fx-v1"

func demoFXSnapshot(asOf time.Time) model.FXRateSnapshot {
	return model.FXRateSnapshot{
		SnapshotID:        "fx_demo_usd_cny",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "演示参考汇率",
		RateTimestamp:     asOf.In(model.Shanghai).Format(time.RFC3339),
		StaleAfterSeconds: 86400,
		RoundingMode:      "half_away_from_zero",
		ConfirmedBy:       "demo",
		CreatedAt:         asOf.In(model.Shanghai).Format(time.RFC3339),
	}
}

func fxCurrency(field, raw string) (string, error) {
	code := strings.TrimSpace(raw)
	if _, ok := model.CurrencyExponent(code); !ok {
		return "", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("%s 无效或不支持的币种 %q（需大写 ISO 4217）", field, raw))
	}
	return code, nil
}

// ListFXSnapshots lists immutable confirmed snapshots for the active dataset.
func (s *Service) ListFXSnapshots(baseCurrency, quoteCurrency string) ([]model.FXRateSnapshot, error) {
	base, err := optionalFXCurrency("base_currency", baseCurrency)
	if err != nil {
		return []model.FXRateSnapshot{}, err
	}
	quote, err := optionalFXCurrency("quote_currency", quoteCurrency)
	if err != nil {
		return []model.FXRateSnapshot{}, err
	}
	if s.rt.Dataset() == DatasetDemo {
		snapshot := demoFXSnapshot(s.now())
		if base != "" && snapshot.BaseCurrency != base || quote != "" && snapshot.QuoteCurrency != quote {
			return []model.FXRateSnapshot{}, nil
		}
		return []model.FXRateSnapshot{snapshot}, nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return []model.FXRateSnapshot{}, err
	}
	return a.ListFXSnapshots(context.Background(), base, quote)
}

func optionalFXCurrency(field, raw string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return "", nil
	}
	return fxCurrency(field, raw)
}

// LookupDateRate resolves the latest confirmed snapshot for (baseCurrency, quoteCurrency)
// on or before endOfBusinessDate(businessDate) in Asia/Shanghai, with explicit stale info.
func (s *Service) LookupDateRate(baseCurrency, quoteCurrency, businessDate string) (model.FXDateRateResult, error) {
	base, err := fxCurrency("base_currency", baseCurrency)
	if err != nil {
		return model.FXDateRateResult{}, err
	}
	quote, err := fxCurrency("quote_currency", quoteCurrency)
	if err != nil {
		return model.FXDateRateResult{}, err
	}
	if base == quote {
		return model.FXDateRateResult{}, app.NewError(app.CodeInvalidArgument, false, "base_currency 与 quote_currency 不能相同")
	}
	dateStr := strings.TrimSpace(businessDate)
	if dateStr == "" {
		return model.FXDateRateResult{}, app.NewError(app.CodeInvalidArgument, false, "business_date 必填")
	}
	day, parseErr := time.ParseInLocation(time.DateOnly, dateStr, model.Shanghai)
	if parseErr != nil || day.Format(time.DateOnly) != dateStr {
		return model.FXDateRateResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("business_date 必须是 YYYY-MM-DD 日期: %q", businessDate))
	}
	if s.rt.Dataset() == DatasetDemo {
		snap := demoFXSnapshot(s.now())
		if base == snap.BaseCurrency && quote == snap.QuoteCurrency {
			return model.FXDateRateResult{
				Found:        true,
				Stale:        false,
				BusinessDate: dateStr,
				Snapshot:     &snap,
			}, nil
		}
		w := "fx_missing:" + base + "/" + quote
		return model.FXDateRateResult{
			Found:        false,
			Stale:        false,
			Warning:      &w,
			BusinessDate: dateStr,
		}, nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return model.FXDateRateResult{}, err
	}
	return a.LookupDateRate(context.Background(), base, quote, dateStr)
}

// RecordFXSnapshot appends a confirmed immutable snapshot in the real dataset.
func (s *Service) RecordFXSnapshot(req app.FXSnapshotWriteRequest) (app.FXSnapshotWriteResult, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.FXSnapshotWriteResult{}, app.NewError(app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再录入汇率快照")
	}
	clock := s.rt.Clock()()
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	if strings.TrimSpace(req.IdempotencyKey) == "" {
		req.IdempotencyKey = fmt.Sprintf("desktop-fx-%s-%s-%d", req.BaseCurrency, req.QuoteCurrency, clock.UnixNano())
	}
	if strings.TrimSpace(req.RateTimestamp) == "" {
		req.RateTimestamp = clock.UTC().Format(time.RFC3339)
	}
	return Command(s, (*app.App).RecordFXSnapshot, req)
}

func demoDefaultFXRates(asOf time.Time) []model.FXDefaultRate {
	ts := asOf.In(model.Shanghai).Format(time.RFC3339)
	return []model.FXDefaultRate{
		{BaseCurrency: "AUD", QuoteCurrency: "CNY", RateNum: 470, RateDen: 100, Enabled: true, UpdatedAt: ts},
		{BaseCurrency: "CAD", QuoteCurrency: "CNY", RateNum: 520, RateDen: 100, Enabled: true, UpdatedAt: ts},
		{BaseCurrency: "EUR", QuoteCurrency: "CNY", RateNum: 780, RateDen: 100, Enabled: true, UpdatedAt: ts},
		{BaseCurrency: "GBP", QuoteCurrency: "CNY", RateNum: 910, RateDen: 100, Enabled: true, UpdatedAt: ts},
		{BaseCurrency: "HKD", QuoteCurrency: "CNY", RateNum: 92, RateDen: 100, Enabled: true, UpdatedAt: ts},
		{BaseCurrency: "JPY", QuoteCurrency: "CNY", RateNum: 48, RateDen: 1000, Enabled: true, UpdatedAt: ts},
		{BaseCurrency: "SGD", QuoteCurrency: "CNY", RateNum: 535, RateDen: 100, Enabled: true, UpdatedAt: ts},
		{BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: 720, RateDen: 100, Enabled: true, UpdatedAt: ts},
	}
}

// ListDefaultFXRates returns all configurable default fixed FX rates to CNY.
func (s *Service) ListDefaultFXRates() ([]model.FXDefaultRate, error) {
	if s.rt.Dataset() == DatasetDemo {
		return demoDefaultFXRates(s.now()), nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return []model.FXDefaultRate{}, err
	}
	return a.ListDefaultFXRates(context.Background())
}

// UpsertDefaultFXRate creates or updates a default fixed FX rate to CNY in the real dataset.
func (s *Service) UpsertDefaultFXRate(req app.FXDefaultRateUpsertRequest) (model.FXDefaultRate, error) {
	if s.rt.Dataset() == DatasetDemo {
		return model.FXDefaultRate{}, app.NewError(app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再修改预设固定汇率")
	}
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).UpsertDefaultFXRate, req)
}

// SetDefaultFXRateEnabled toggles an existing default fixed FX rate in the real dataset.
func (s *Service) SetDefaultFXRateEnabled(baseCurrency string, enabled bool) (model.FXDefaultRate, error) {
	if s.rt.Dataset() == DatasetDemo {
		return model.FXDefaultRate{}, app.NewError(app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再修改预设固定汇率")
	}
	return CommandOn(s, (*app.App).SetDefaultFXRateEnabled, baseCurrency, enabled)
}

// ConvertCurrentMonth converts confirmed expense and refund entries in the
// active dataset using the injected desktop clock as both query and conversion cutoff.
func (s *Service) ConvertCurrentMonth(reportingCurrency string) (model.Envelope[model.FXConversionReport], error) {
	asOf := s.now().In(model.Shanghai)
	reportingCurrency = strings.TrimSpace(reportingCurrency)
	if reportingCurrency == "" {
		reportingCurrency = "CNY"
	}
	if _, err := fxCurrency("reporting_currency", reportingCurrency); err != nil {
		return model.ErrorEnvelope[model.FXConversionReport](asOf, "fx.convert_current_month", fxFormula, errorModel(err)), nil
	}
	monthStart := time.Date(asOf.Year(), asOf.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	scope := fmt.Sprintf("fx.convert_current_month; dataset=%s; period=%s; confirmed_only", s.rt.Dataset(), monthStart.Format("2006-01"))

	if s.rt.Dataset() == DatasetDemo {
		items := make([]model.FXConversionInput, 0)
		rows := ledger.Demo().Entries(monthStart.Format(time.DateOnly), asOf.Format(time.DateOnly), "confirmed", 0).Rows
		for _, row := range rows {
			if row.Direction != "expense" && row.Direction != "refund" {
				continue
			}
			amount := row.AmountMinor
			if row.Direction == "refund" {
				amount = -amount
			}
			in := model.FXConversionInput{
				Ref:          row.EntryID,
				AmountMinor:  amount,
				Currency:     row.Currency,
				BusinessDate: row.BusinessDate,
			}
			if eff, ok := model.EffectiveMinorIn(reportingCurrency, row.Currency, row.AmountMinor, row.SettlementCurrency, row.SettlementAmountMinor); ok && row.Currency != reportingCurrency {
				sign := int64(1)
				if amount < 0 {
					sign = -1
				}
				in.AmountMinor = sign * eff
				in.Currency = reportingCurrency
				in.BusinessDate = ""
			}
			items = append(items, in)
		}
		report := convertDemoFX(items, reportingCurrency, demoFXSnapshot(asOf), asOf)
		return fxEnvelope(asOf, scope, report), nil
	}

	a, err := s.ReadApp()
	if err != nil {
		return model.ErrorEnvelope[model.FXConversionReport](asOf, scope, fxFormula, errorModel(err)), nil
	}
	items := make([]model.FXConversionInput, 0)
	query := app.EntryQuery{From: monthStart.Format(time.DateOnly), To: asOf.Format(time.DateOnly), Status: "confirmed", PageSize: app.MaxPageSize}
	var coverage model.Coverage
	for {
		result, queryErr := a.QueryEntries(context.Background(), query)
		if queryErr != nil {
			return model.ErrorEnvelope[model.FXConversionReport](asOf, scope, fxFormula, errorModel(queryErr)), nil
		}
		coverage = result.Coverage
		for _, row := range result.Items {
			if row.Direction != "expense" && row.Direction != "refund" {
				continue
			}
			amount := row.AmountMinor
			if row.Direction == "refund" {
				amount = -amount
			}
			in := model.FXConversionInput{
				Ref:          row.EntryID,
				AmountMinor:  amount,
				Currency:     row.Currency,
				BusinessDate: row.BusinessDate,
			}
			if eff, ok := row.EffectiveMinorIn(reportingCurrency); ok && row.Currency != reportingCurrency {
				sign := int64(1)
				if amount < 0 {
					sign = -1
				}
				in.AmountMinor = sign * eff
				in.Currency = reportingCurrency
				in.BusinessDate = ""
			}
			items = append(items, in)
		}
		if result.NextCursor == nil || strings.TrimSpace(*result.NextCursor) == "" {
			break
		}
		query.Cursor = *result.NextCursor
	}
	report, err := a.ConvertAmounts(context.Background(), app.FXConvertRequest{
		AsOf:              asOf.Format(time.RFC3339Nano),
		ConversionAsOf:    asOf.Format(time.RFC3339Nano),
		ReportingCurrency: reportingCurrency,
		UseDefaultRates:   true,
		Items:             items,
	})
	if err != nil {
		return model.ErrorEnvelope[model.FXConversionReport](asOf, scope, fxFormula, errorModel(err)), nil
	}
	env := fxEnvelope(asOf, scope, report)
	env.Coverage = coverage
	return env, nil
}

func convertDemoFX(items []model.FXConversionInput, reportingCurrency string, snapshot model.FXRateSnapshot, asOf time.Time) model.FXConversionReport {
	report := model.FXConversionReport{
		State:             model.StateComplete,
		ReportingCurrency: reportingCurrency,
		ConversionAsOf:    asOf.Format(time.RFC3339Nano),
		Items:             []model.FXConversionItem{},
		Refs:              []string{},
		Warnings:          []string{},
	}
	var sum int64
	for _, input := range items {
		item := model.FXConversionItem{Ref: input.Ref, SourceMinor: input.AmountMinor, SourceCurrency: input.Currency, TargetCurrency: reportingCurrency}
		var target int64
		var err error
		if input.Currency == reportingCurrency {
			target = input.AmountMinor
		} else if input.Currency == snapshot.BaseCurrency && reportingCurrency == snapshot.QuoteCurrency {
			target, err = model.ConvertMinor(input.AmountMinor, input.Currency, reportingCurrency, snapshot.RateNum, snapshot.RateDen)
			if err == nil {
				snapshotID, rateRef := snapshot.SnapshotID, snapshot.RateRef
				item.SnapshotID = &snapshotID
				item.RateRef = &rateRef
				report.Refs = appendUniqueFX(report.Refs, snapshot.SnapshotID)
				report.Refs = appendUniqueFX(report.Refs, "rate_ref:"+snapshot.RateRef)
			}
		} else {
			warning := "fx_missing:" + input.Currency + "/" + reportingCurrency
			item.Warning = &warning
			report.Warnings = appendUniqueFX(report.Warnings, warning)
			report.UnconvertedCount++
			report.Items = append(report.Items, item)
			continue
		}
		if err != nil {
			warning := err.Error()
			item.Warning = &warning
			report.Warnings = appendUniqueFX(report.Warnings, warning)
			report.UnconvertedCount++
			report.Items = append(report.Items, item)
			continue
		}
		if (target > 0 && sum > int64(^uint64(0)>>1)-target) || (target < 0 && sum < -int64(^uint64(0)>>1)-1-target) {
			warning := model.CodeAmountOverflow
			item.Warning = &warning
			report.Warnings = appendUniqueFX(report.Warnings, warning)
			report.UnconvertedCount++
			report.Items = append(report.Items, item)
			continue
		}
		sum += target
		item.TargetMinor = &target
		item.Converted = true
		report.ConvertedCount++
		report.Items = append(report.Items, item)
	}
	switch {
	case report.UnconvertedCount == 0:
		report.TotalMinor = &sum
	case report.ConvertedCount > 0:
		report.State = model.StatePartial
	default:
		report.State = model.StateError
	}
	return report
}

func appendUniqueFX(values []string, want string) []string {
	for _, value := range values {
		if value == want {
			return values
		}
	}
	return append(values, want)
}

func errorModel(err error) model.Error {
	ae := app.MapError(err)
	if ae == nil {
		return model.Error{Code: model.CodeStorageUnavailable, Message: err.Error(), Retryable: true}
	}
	return model.Error{Code: ae.Code, Message: ae.Message, Retryable: ae.Retryable}
}

func fxEnvelope(asOf time.Time, scope string, report model.FXConversionReport) model.Envelope[model.FXConversionReport] {
	data := report
	refs := report.Refs
	warnings := report.Warnings
	if refs == nil {
		refs = []string{}
	}
	if warnings == nil {
		warnings = []string{}
	}
	return model.Envelope[model.FXConversionReport]{
		RequestID: model.NewRequestID(), State: report.State, Data: &data,
		AsOf: asOf.In(model.Shanghai).Format(time.RFC3339Nano), Timezone: model.Shanghai.String(),
		DataScope: scope, Coverage: model.EmptyCoverage(), Formula: fxFormula,
		Refs: refs, Warnings: warnings,
	}
}
