package desktop

import (
	"context"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

const fxFormula = "fx-v1"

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
	a, err := s.ReadApp()
	if err != nil {
		return model.FXDateRateResult{}, err
	}
	return a.LookupDateRate(context.Background(), base, quote, dateStr)
}

// RecordFXSnapshot appends a confirmed immutable snapshot in the real dataset.
func (s *Service) RecordFXSnapshot(req app.FXSnapshotWriteRequest) (app.FXSnapshotWriteResult, error) {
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

// ListDefaultFXRates returns all configurable default fixed FX rates to CNY.
func (s *Service) ListDefaultFXRates() ([]model.FXDefaultRate, error) {
	a, err := s.ReadApp()
	if err != nil {
		return []model.FXDefaultRate{}, err
	}
	return a.ListDefaultFXRates(context.Background())
}

// UpsertDefaultFXRate creates or updates a default fixed FX rate to CNY in the real dataset.
func (s *Service) UpsertDefaultFXRate(req app.FXDefaultRateUpsertRequest) (model.FXDefaultRate, error) {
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
	scope := fmt.Sprintf("fx.convert_current_month; dataset=%s; period=%s; confirmed_only", DatasetReal, monthStart.Format("2006-01"))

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
