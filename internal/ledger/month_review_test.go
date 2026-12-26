package ledger

import (
	"testing"
	"time"

	"yunshu/internal/model"
)

func TestMonthReviewSeparateStatusesAndUnknownDays(t *testing.T) {
	var entries []model.LedgerEntry
	for _, row := range [][3]string{
		{"expense", "confirmed", "AUD"}, {"transfer", "confirmed", "USD"},
		{"expense", "excluded", "CNY"}, {"expense", "pending", "CNY"}, {"expense", "voided", "CNY"},
	} {
		entries = append(entries, model.LedgerEntry{OccurredAt: "2024-02-08T09:00:00+08:00", Status: row[1], Currency: row[2], Direction: row[0], AmountMinor: 50})
	}
	source := model.Source{CoverageStart: strp("2024-02-02"), CoverageEnd: strp("2024-02-08")}
	d, err := NewSnapshot(time.Date(2024, 2, 22, 0, 0, 0, 0, model.Shanghai), entries, []model.Source{source}, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := d.MonthReview()
	if r.Totals != (model.ReviewTotals{MissingFXCount: 1, TransferCount: 1, PendingCount: 1, ExcludedCount: 1}) || r.Comparison.State != "unavailable" {
		t.Fatalf("unknown and excluded totals %+v comparison %+v", r.Totals, r.Comparison)
	}
	if len(r.Days) != 29 || r.Days[0].State != "unavailable" || r.Days[1].State != "no_record" || r.Days[7].State != "observed" || r.Days[22].State != "future" {
		t.Fatalf("unexpected calendar %v", r.Days)
	}
}

func TestMonthReviewReconcilesRefundsAcrossNewYear(t *testing.T) {
	cutoff := time.Date(2027, 1, 3, 10, 0, 0, 0, model.Shanghai)
	entry := func(when, direction string, n int64) model.LedgerEntry {
		return model.LedgerEntry{OccurredAt: when, Direction: direction, AmountMinor: n,
			Status: "confirmed", Currency: "CNY", CategoryID: strp("cat_food")}
	}
	entries := []model.LedgerEntry{
		entry("2026-12-02T09:00:00+08:00", "expense", 600),
		entry("2026-12-31T15:59:59.999999999Z", "expense", 900),
		entry("2026-12-31T16:00:00Z", "refund", 900),
		entry("2027-01-03T10:00:00+08:00", "expense", 150),
		entry("2027-01-03T10:00:00.000000001+08:00", "expense", 99),
	}
	sources := []model.Source{
		{SourceID: "feed", CoverageStart: strp("2026-12-01"), CoverageEnd: strp("2027-01-03")},
		{SourceID: "future", CoverageStart: strp("2027-02-01"), CoverageEnd: strp("2027-02-05")},
		{SourceID: "prior", SourceType: "manual", CoverageStart: strp("2026-12-02"), CoverageEnd: strp("2026-12-02")},
	}
	d, err := NewSnapshot(cutoff, entries, sources, nil)
	if err != nil {
		t.Fatal(err)
	}
	r := d.MonthReview()
	if r.Month != "2027-01" || r.Totals.NetExpenseMinor != -750 || r.Totals.BalanceMinor != 750 || r.Totals.EntryCount != 2 {
		t.Fatalf("refund and cutoff mismatch: %+v", r.Totals)
	}
	if r.Comparison.PreviousMinor == nil || *r.Comparison.PreviousMinor != 600 || r.Comparison.CurrentMinor == nil || *r.Comparison.CurrentMinor != -750 {
		t.Fatalf("wrong same-period comparison: %+v", r.Comparison)
	}
	var categories, days int64
	for _, category := range r.Categories {
		categories += category.AmountMinor
	}
	for _, day := range r.Days {
		days += day.Totals.NetExpenseMinor
	}
	if categories != r.Totals.NetExpenseMinor || days != categories {
		t.Fatalf("categories %d, days %d, total %d", categories, days, r.Totals.NetExpenseMinor)
	}
	if len(r.Coverage.Sources) != 1 || r.Coverage.Sources[0].SourceID != "feed" || r.Coverage.CoveredDays != 3 {
		t.Fatalf("coverage outside month: %+v", r.Coverage)
	}
}
