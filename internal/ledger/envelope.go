package ledger

import (
	"errors"
	"fmt"
	"time"

	"yunshu/internal/model"
)

// Reader is the snapshot boundary shared by desktop clients.
type Reader interface {
	Dataset(asOf time.Time) (*Dataset, error)
}

const todayScope = "confirmed_only; currency=CNY"

// TodayEnvelope reads a fresh snapshot and returns the same Today contract as
// the webview's Dataset.ContractToday binding, without legacy nested Meta.
func TodayEnvelope(reader Reader, asOf time.Time) model.Envelope[model.LedgerTodayPayload] {
	d, err := reader.Dataset(asOf)
	if err != nil {
		return TodayError(asOf, err)
	}
	return d.ContractToday()
}

const Formula = "agg-v1"

var ErrCurrencyMixed = errors.New("aggregate would mix currencies")
var ErrInvalidArgument = errors.New("invalid query argument")

func emptyCoverage() model.Coverage {
	return model.Coverage{MissingRanges: []model.DateRange{}, Sources: []model.CoverageSource{}}
}

func TodayError(asOf time.Time, err error) model.Envelope[model.LedgerTodayPayload] {
	return ReadError[model.LedgerTodayPayload](asOf, todayScope, Formula, err)
}

func ReadError[T any](asOf time.Time, scope, formula string, err error) model.Envelope[T] {
	problem := &model.Error{Code: "YUNSHU_STORAGE_UNAVAILABLE", Message: "读取本地账本失败", Retryable: true}
	if errors.Is(err, ErrCurrencyMixed) {
		problem = &model.Error{Code: "YUNSHU_CURRENCY_MIXED", Message: "账期含其他币种，不能按 CNY 合计", Retryable: false}
	}
	if errors.Is(err, ErrInvalidArgument) {
		problem = &model.Error{Code: "YUNSHU_INVALID_ARGUMENT", Message: "查询参数无效", Retryable: false}
	}
	var sqliteErr interface{ Code() int }
	if errors.As(err, &sqliteErr) {
		switch sqliteErr.Code() & 0xff {
		case 5, 6: // SQLITE_BUSY, SQLITE_LOCKED, including extended result codes.
			problem.Code, problem.Message = "YUNSHU_STORAGE_BUSY", "本地账本暂时被占用"
		case 11, 26: // SQLITE_CORRUPT, SQLITE_NOTADB.
			problem.Retryable = false
		}
	}
	return model.Envelope[T]{RequestID: model.NewRequestID(), State: model.StateError,
		AsOf: asOf.In(model.Shanghai).Format(time.RFC3339Nano), Timezone: model.Shanghai.String(), DataScope: scope, Formula: formula,
		Coverage: emptyCoverage(), Refs: []string{}, Warnings: []string{}, Error: problem}
}

func (d *Dataset) todayEnvelope() model.Envelope[model.TodayPayload] {
	screen := d.Today()
	data := model.TodayPayloadFromLegacy(screen.Data)
	envelope := model.Envelope[model.TodayPayload]{RequestID: screen.Meta.RequestID, State: model.StateComplete,
		Data: &data, AsOf: screen.Meta.AsOf, Timezone: model.Shanghai.String(), DataScope: d.scope(todayScope), Coverage: d.todayCoverage(), Formula: Formula,
		Refs: screen.Meta.SourceRefs, Warnings: screen.Meta.Warnings}
	switch {
	case len(d.sources) == 0:
		envelope.State = model.StateEmpty
		data.Pending.AmountMinor = nil
		data.Daily, data.Weekly, data.MonthlyTrend = []model.DailyPoint{}, []model.WeekPoint{}, []model.MonthPoint{}
		data.Categories, data.RecentEntries = []model.CategoryShare{}, []model.EntryRow{}
	case len(envelope.Coverage.MissingRanges) > 0:
		envelope.State = model.StatePartial
		first := envelope.Coverage.MissingRanges[0]
		envelope.Warnings = append([]string{fmt.Sprintf("来源覆盖有缺口：%s 至 %s", first.From, first.To)}, envelope.Warnings...)
		// When there is neither coverage nor a confirmed entry in this window,
		// the legacy zero does not represent an observed amount.
		if envelope.Coverage.CoveredDays == 0 && data.Mtd.EntryCount == 0 {
			data.Mtd.TotalMinor, data.Comparison.CurrentMinor = nil, nil
			data.Comparison = model.Comparison{State: "not_comparable", Reason: "本月来源尚未覆盖，暂不可比"}
			data.Categories = []model.CategoryShare{}
		}
	}
	return envelope
}

func (d *Dataset) scope(filter string) string {
	return fmt.Sprintf("%s..%s; dataset=%s; %s", monthStart(d.asOf).Format(time.DateOnly), d.asOf.Format(time.DateOnly), d.Key(), filter)
}

// ContractToday is the v21 payload, with no legacy source_coverage or budget.
func (d *Dataset) ContractToday() model.Envelope[model.LedgerTodayPayload] {
	if d.hasNonCNY(monthStart(d.asOf).AddDate(0, -5, 0), d.asOf.Add(time.Nanosecond)) {
		return ReadError[model.LedgerTodayPayload](d.asOf, d.scope(todayScope), Formula, ErrCurrencyMixed)
	}
	env := d.todayEnvelope()
	data := env.Data
	if env.State != model.StateEmpty && data.Comparison.State == "not_comparable" {
		env.Warnings = append(env.Warnings, data.Comparison.Reason)
		// Missing comparison coverage is a real historical gap, not an error.
		// Keep a fully covered zero-month distinct even if comparison is absent.
		if data.Mtd.EntryCount > 0 {
			from, to := d.previousWindow()
			comparison := d.coverageBetween(from, to.Add(-time.Nanosecond))
			if len(comparison.MissingRanges) > 0 {
				env.State = model.StatePartial
				env.Coverage.CoveredDays += comparison.CoveredDays
				env.Coverage.MissingRanges = append(comparison.MissingRanges, env.Coverage.MissingRanges...)
				env.DataScope += "; comparison=" + from.Format(time.DateOnly) + ".." + to.Add(-time.Nanosecond).Format(time.DateOnly)
			}
		}
	}
	review := d.contractPending()
	if env.State != model.StateEmpty && review.AmountMinor == nil {
		env.Warnings = append(env.Warnings, "待确认账目包含多种币种，不合计金额")
	}
	return project(env, &model.LedgerTodayPayload{PeriodLabel: data.PeriodLabel, Mtd: data.Mtd,
		Comparison: data.Comparison, Pending: review, ConfirmedCount: data.ConfirmedCount,
		Daily: data.Daily, Weekly: data.Weekly, MonthlyTrend: data.MonthlyTrend, Categories: data.Categories, RecentEntries: data.RecentEntries})
}

func (d *Dataset) contractPending() model.ReviewPayload {
	out := model.ReviewPayload{Cleared: true, Items: []model.EntryRow{}}
	if len(d.sources) == 0 {
		return out
	}
	var amount int64
	sameCurrency := true
	currency := ""
	for i, e := range d.entries {
		if e.Status != "pending" || e.OccurredAtEpochMS > d.asOf.UnixMilli() || d.times[i].After(d.asOf) {
			continue
		}
		if currency == "" {
			currency = e.Currency
		}
		if e.Currency != currency {
			sameCurrency = false
		}
		out.Items = append(out.Items, d.row(i))
		amount += e.AmountMinor
	}
	out.Count = len(out.Items)
	out.Cleared = out.Count == 0
	if sameCurrency {
		out.AmountMinor = &amount
	}
	return out
}

// ContractMonthSpend keeps the same coverage and filter as the current-month KPI.
func (d *Dataset) ContractMonthSpend() model.Envelope[model.MtdPayload] {
	if d.hasNonCNY(monthStart(d.asOf), d.asOf.Add(time.Nanosecond)) {
		return ReadError[model.MtdPayload](d.asOf, d.scope("confirmed_only; currency=CNY"), Formula, ErrCurrencyMixed)
	}
	env := d.todayEnvelope()
	return project(env, &env.Data.Mtd)
}

// ContractMonthlyTrend reports the actual six-month query window and its gaps.
func (d *Dataset) ContractMonthlyTrend() model.Envelope[[]model.MonthPoint] {
	from := monthStart(d.asOf).AddDate(0, -5, 0)
	scope := fmt.Sprintf("%s..%s; dataset=%s; confirmed_only; currency=CNY", from.Format(time.DateOnly), d.asOf.Format(time.DateOnly), d.Key())
	if d.hasNonCNY(from, d.asOf.Add(time.Nanosecond)) {
		return ReadError[[]model.MonthPoint](d.asOf, scope, Formula, ErrCurrencyMixed)
	}
	data := d.MonthlyTrend()
	coverage := d.coverageBetween(from, d.asOf)
	_, _, refs := d.Sum(from, d.asOf.Add(time.Nanosecond), nil)
	if refs == nil {
		refs = []string{}
	}
	env := model.Envelope[[]model.MonthPoint]{RequestID: model.NewRequestID(), State: model.StateComplete, Data: &data, AsOf: d.asOf.Format(time.RFC3339Nano), Timezone: model.Shanghai.String(), DataScope: scope, Coverage: coverage, Formula: Formula, Refs: refs, Warnings: []string{}}
	if len(d.sources) == 0 {
		env.State = model.StateEmpty
		data = []model.MonthPoint{}
	} else if len(coverage.MissingRanges) > 0 {
		env.State = model.StatePartial
		env.Warnings = append(env.Warnings, "过去六个月的来源覆盖有缺口")
	}
	return env
}

// contractLedgerWindow wraps a single aggregation using its own observation window.
func contractLedgerWindow[T any](d *Dataset, from, to time.Time, filter string, refs []string, data T, empty T) model.Envelope[T] {
	if refs == nil {
		refs = []string{}
	}
	coverage := d.coverageBetween(from, to)
	env := model.Envelope[T]{RequestID: model.NewRequestID(), State: model.StateComplete, Data: &data, AsOf: d.asOf.Format(time.RFC3339Nano), Timezone: model.Shanghai.String(), DataScope: fmt.Sprintf("%s..%s; dataset=%s; %s", from.Format(time.DateOnly), to.Format(time.DateOnly), d.Key(), filter), Coverage: coverage, Formula: Formula, Refs: refs, Warnings: []string{}}
	if len(d.sources) == 0 {
		env.State = model.StateEmpty
		env.Data = &empty
		env.Refs = []string{}
	} else if len(coverage.MissingRanges) > 0 {
		env.State = model.StatePartial
		env.Warnings = append(env.Warnings, "查询账期的来源覆盖有缺口")
	}
	return env
}

func project[A, B any](env model.Envelope[A], data *B) model.Envelope[B] {
	return model.Envelope[B]{RequestID: env.RequestID, State: env.State, Data: data, AsOf: env.AsOf, Timezone: env.Timezone, DataScope: env.DataScope, Coverage: env.Coverage, Formula: env.Formula, Refs: env.Refs, Warnings: env.Warnings, Error: env.Error}
}

// The ring measures the union of covered business days through as_of, not the
// number of bills or the sum of coverage across distinct CSV sources.
func (d *Dataset) todayCoverage() model.Coverage {
	return d.coverageBetween(monthStart(d.asOf), d.asOf)
}

func (d *Dataset) coverageBetween(from, to time.Time) model.Coverage {
	coverage := emptyCoverage()
	if len(d.sources) == 0 {
		return coverage
	}
	for _, s := range d.sources {
		coverage.Sources = append(coverage.Sources, model.CoverageSource{SourceID: s.SourceID, Name: s.Name,
			Status: s.Status, CoverageStart: s.CoverageStart, CoverageEnd: s.CoverageEnd, LastSuccessAt: s.LastSuccessAt})
	}
	inGap := false
	for day, end := day0(from), day0(to); !day.After(end); day = day.AddDate(0, 0, 1) {
		if d.covered(day) {
			coverage.CoveredDays++
			inGap = false
			continue
		}
		date := day.Format("2006-01-02")
		if !inGap {
			coverage.MissingRanges = append(coverage.MissingRanges, model.DateRange{From: date, To: date, Reason: "source_lag"})
			inGap = true
		} else {
			coverage.MissingRanges[len(coverage.MissingRanges)-1].To = date
		}
	}
	return coverage
}
