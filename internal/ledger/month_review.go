package ledger

import (
	"sort"
	"time"

	"yunshu/internal/model"
)

// MonthReview uses a single snapshot. In particular the rates used for daily
// amounts, the category table and the comparison have the same cutoff.
func (d *Dataset) MonthReview() model.MonthReview {
	start := monthStart(d.asOf)
	end := start.AddDate(0, 1, 0)
	r := model.MonthReview{
		Month: start.Format("2006-01"), AsOf: d.asOf.Format(time.RFC3339Nano),
		Comparison: d.Compare(), Categories: d.CategoryBreakdown(),
		Coverage: d.coverageBetween(start, d.asOf),
	}
	// A new source added later does not belong to a historical report.
	sources := r.Coverage.Sources[:0]
	for _, src := range r.Coverage.Sources {
		if src.CoverageStart != nil && *src.CoverageStart > d.asOf.Format(time.DateOnly) {
			continue
		}
		if (src.SourceType == "manual" || src.SourceID == "src_manual") && src.CoverageEnd != nil && *src.CoverageEnd < start.Format(time.DateOnly) {
			continue
		}
		sources = append(sources, src)
	}
	r.Coverage.Sources = sources
	for day := start; day.Before(end); day = day.AddDate(0, 0, 1) {
		point := model.ReviewDay{Date: day.Format(time.DateOnly), State: "future"}
		if !day.After(d.asOf) {
			point.Covered = d.covered(day)
			point.State = "unavailable"
			if point.Covered {
				point.State = "no_record"
			}
		}
		r.Days = append(r.Days, point)
	}
	first := sort.Search(len(d.times), func(i int) bool { return !d.times[i].Before(start) })
	for i := first; i < len(d.times) && !d.times[i].After(d.asOf); i++ {
		e := &d.entries[i]
		if e.Status == "voided" {
			continue
		}
		point := &r.Days[d.times[i].In(model.Shanghai).Day()-1]
		point.State = "observed"
		amount, priced := d.effectiveCNYMinor(e)
		addReviewEntry(&point.Totals, e, amount, priced)
		addReviewEntry(&r.Totals, e, amount, priced)
	}
	if from, to := d.previousWindow(); d.hasNonCNY(start, d.asOf.Add(time.Nanosecond)) || d.hasNonCNY(from, to) {
		r.Comparison = model.Comparison{State: "unavailable", Reason: "部分支出缺少汇率，暂不比较"}
		for i := range r.Categories {
			r.Categories[i].DeltaMinor = nil
			r.Categories[i].Direction = "unknown"
		}
	}
	return r
}

func addReviewEntry(t *model.ReviewTotals, e *model.LedgerEntry, amount int64, priced bool) {
	switch {
	case e.Status == "pending":
		t.PendingCount++
	case e.Status != "confirmed":
		t.ExcludedCount++
	case e.Direction == "transfer":
		t.TransferCount++
	case !priced:
		t.MissingFXCount++
	case e.Direction == "income":
		t.IncomeMinor += amount
		t.IncomeCount++
	case e.Direction == "expense":
		t.ExpenseMinor += amount
		t.EntryCount++
	case e.Direction == "refund":
		t.RefundMinor += amount
		t.EntryCount++
	}
	t.NetExpenseMinor = t.ExpenseMinor - t.RefundMinor
	t.BalanceMinor = t.IncomeMinor - t.NetExpenseMinor
}
