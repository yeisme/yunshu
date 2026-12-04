package ledger

import (
	"fmt"
	"time"

	"yunshu/internal/model"
)

// ConfirmedScope is the scope label for CNY expense intents.
const ConfirmedScope = "confirmed_only; currency=CNY"

func expenseWindow[T any](d *Dataset, from, end time.Time, data, empty T) model.Envelope[T] {
	if d.hasNonCNY(from, end) {
		return ReadError[T](d.asOf, d.scope(ConfirmedScope), Formula, ErrCurrencyMixed)
	}
	_, _, refs := d.Sum(from, end, nil)
	return contractLedgerWindow(d, from, end.Add(-time.Nanosecond), ConfirmedScope, refs, data, empty)
}

func (d *Dataset) ContractComparison() model.Envelope[model.Comparison] {
	from, _ := d.previousWindow()
	data := d.Compare()
	empty := model.Comparison{State: "not_comparable", Reason: "还没有账单"}
	out := expenseWindow(d, from, d.asOf.Add(time.Nanosecond), data, empty)
	if out.State == model.StatePartial || out.State == model.StateComplete {
		if data.State == "not_comparable" {
			out.Warnings = append(out.Warnings, data.Reason)
		}
	}
	return out
}

func (d *Dataset) ContractDaily() model.Envelope[[]model.DailyPoint] {
	return expenseWindow(d, monthStart(d.asOf), d.asOf.Add(time.Nanosecond), d.DailyExpense(), []model.DailyPoint{})
}

func (d *Dataset) ContractWeekly() model.Envelope[[]model.WeekPoint] {
	from := monthStart(d.asOf)
	from = from.AddDate(0, 0, -((int(from.Weekday()) + 6) % 7))
	return expenseWindow(d, from, d.asOf.Add(time.Nanosecond), d.WeeklyExpense(), []model.WeekPoint{})
}

func (d *Dataset) ContractCategories() model.Envelope[[]model.CategoryShare] {
	from := monthStart(d.asOf)
	if c := d.Compare(); c.State == "comparable" || c.State == "zero_base" {
		from, _ = d.previousWindow()
	}
	return expenseWindow(d, from, d.asOf.Add(time.Nanosecond), d.CategoryBreakdown(), []model.CategoryShare{})
}

func (d *Dataset) firstBusinessDay() time.Time {
	from := day0(d.asOf)
	for _, s := range d.sources {
		if s.CoverageStart == nil {
			continue
		}
		if day, err := time.ParseInLocation(time.DateOnly, *s.CoverageStart, model.Shanghai); err == nil && day.Before(from) {
			from = day
		}
	}
	if len(d.times) > 0 && d.times[0].Before(from) {
		from = day0(d.times[0].In(model.Shanghai))
	}
	return from
}

func (d *Dataset) ContractPending() model.Envelope[model.ReviewPayload] {
	data := d.contractPending()
	refs := make([]string, 0, len(data.Items))
	for _, item := range data.Items {
		refs = append(refs, item.EntryID)
	}
	out := contractLedgerWindow(d, d.firstBusinessDay(), d.asOf, "pending_only", refs, data, model.ReviewPayload{Cleared: true, Items: []model.EntryRow{}})
	if out.State != model.StateEmpty && len(data.Warnings) > 0 {
		out.Warnings = appendUniqueWarnings(out.Warnings, data.Warnings...)
		for _, w := range data.Warnings {
			if w == "pending_mixed_currencies" {
				out.Warnings = appendUniqueWarnings(out.Warnings, "待确认账目包含多种币种，不合计金额")
			}
		}
	}
	return out
}

func (d *Dataset) ContractEntries(from, to, status string, limit int) model.Envelope[model.LedgerEntriesPayload] {
	if status == "" {
		status = "all"
	}
	scope := fmt.Sprintf("dataset=%s; status=%s", d.Key(), status)
	invalid := func() model.Envelope[model.LedgerEntriesPayload] {
		return ReadError[model.LedgerEntriesPayload](d.asOf, scope, Formula, ErrInvalidArgument)
	}
	if limit < 0 || limit > 100 || (status != "all" && status != "pending" && status != "confirmed" && status != "excluded") {
		return invalid()
	}
	if limit == 0 {
		limit = 100
	}
	start, end := d.firstBusinessDay(), day0(d.asOf)
	var err error
	if from != "" {
		if start, err = time.ParseInLocation(time.DateOnly, from, model.Shanghai); err != nil {
			return invalid()
		}
	}
	if to != "" {
		if end, err = time.ParseInLocation(time.DateOnly, to, model.Shanghai); err != nil {
			return invalid()
		}
	}
	if from != "" && to != "" && end.Before(start) {
		return ReadError[model.LedgerEntriesPayload](d.asOf, scope, Formula, ErrInvalidRange)
	}
	page := d.Entries(from, to, status, limit)
	empty := model.LedgerEntriesPayload{Rows: []model.EntryRow{}}
	out := contractLedgerWindow(d, start, end, scope, page.Meta.SourceRefs, model.LedgerEntriesPayload{Rows: page.Rows}, empty)
	if out.State != model.StateEmpty && day0(d.asOf).Before(start) {
		out.State = model.StatePartial
		out.Data.State = "future_only"
		out.Warnings = []string{"查询账期尚未开始"}
		out.Coverage.CoveredDays = 0
		if end.Before(start) {
			end = start
		}
		out.Coverage.MissingRanges = []model.DateRange{{From: start.Format(time.DateOnly), To: end.Format(time.DateOnly), Reason: "future_only"}}
	}
	return out
}
