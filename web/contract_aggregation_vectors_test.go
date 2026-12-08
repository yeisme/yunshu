package main

import (
	"testing"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// Shared deliberately adversarial dataset: refunds, exact time cutoffs,
// one uncovered day, cross-month weeks, and non-confirmed entries.
func aggregationVectors(t *testing.T) map[string]bool {
	t.Helper()
	const nov = "2026-11-"
	const oct = "2026-10-"
	row := func(id, dateAndTime, direction, status, category string, n int64) model.LedgerEntry {
		et := model.LedgerEntry{EntryID: id, OccurredAt: dateAndTime + ":00+08:00", AmountMinor: n, Currency: "CNY", Direction: direction, Status: status}
		if category != "" {
			et.CategoryID = &category
		}
		return et
	}
	expense := func(id, at, category string, n int64) model.LedgerEntry {
		return row(id, at, "expense", "confirmed", category, n)
	}
	sources := func(b ...string) []model.Source {
		var ss []model.Source
		for i := 0; i < len(b); i += 2 {
			ss = append(ss, model.Source{CoverageStart: &b[i], CoverageEnd: &b[i+1]})
		}
		return ss
	}
	snap := func(asOf time.Time, rows []model.LedgerEntry, ss []model.Source) *ledger.Dataset {
		d, err := ledger.NewSnapshot(asOf, append([]model.LedgerEntry(nil), rows...), ss, nil)
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	coverage := sources(oct+"01", nov+"02", nov+"04", nov+"21")
	entries := []model.LedgerEntry{
		expense("old", oct+"21T15:00", "cat_cloud", 800),
		expense("oldTooLate", oct+"21T15:01", "cat_cloud", 900),
		row("priorPending", oct+"22T12:00", "expense", "pending", "cat_cloud", 500),
		expense("week", oct+"31T12:00", "cat_cloud", 450),
		expense("begin", nov+"01T10:00", "cat_cloud", 3000),
		row("refund", nov+"01T10:01", "refund", "confirmed", "cat_cloud", 200),
		expense("tie", nov+"01T10:02", "cat_housing", 2800),
		expense("exact", nov+"21T15:00", "cat_food", 900),
		row("pending", nov+"21T13:00", "expense", "pending", "cat_food", 99999),
		row("excluded", nov+"21T13:01", "expense", "excluded", "cat_food", 99999),
		expense("future", nov+"21T15:01", "cat_food", 99999),
	}
	d := snap(testAsOf, entries, coverage)
	mtd, cmp, daily, weekly, months, categories := d.MonthSpend(), d.Compare(), d.DailyExpense(), d.WeeklyExpense(), d.MonthlyTrend(), d.CategoryBreakdown()
	all, pending, confirmed, limited := d.Entries("", "", "all", 0), d.Entries("", "", "pending", 0), d.Entries("", "", "confirmed", 0), d.Entries("", "", "all", 1)
	zero := snap(testAsOf, nil, coverage)
	zeroBase := snap(testAsOf, []model.LedgerEntry{expense("last", oct+"02T10:00", "", 100), row("last-refund", oct+"02T10:01", "refund", "confirmed", "", 100)}, coverage).Compare()
	march := time.Date(2026, 3, 31, 15, 0, 0, 0, cst)
	shorter := snap(march, []model.LedgerEntry{expense("endFeb", "2026-02-28T23:59", "", 100), expense("march", "2026-03-01T00:00", "", 20)}, sources("2026-02-01", "2026-03-31")).Compare()
	noFirstWeek := snap(testAsOf, nil, sources(nov+"05", nov+"21")).WeeklyExpense()
	var categoryTotal int64
	for _, c := range categories {
		categoryTotal += c.AmountMinor
	}
	has := func(ls []model.EntryRow, id string) bool {
		for _, r := range ls {
			if r.EntryID == id {
				return true
			}
		}
		return false
	}
	today := d.ContractToday()
	return map[string]bool{
		"V004": amount(mtd.TotalMinor, 6500) && mtd.EntryCount == 4,
		"V005": amount(mtd.TotalMinor, 6500) && !containsRef(mtd.Meta.SourceRefs, "future"),
		"V007": !containsRef(mtd.Meta.SourceRefs, "excluded") && mtd.EntryCount == 4,
		"V010": zeroBase.State == "zero_base" && amount(zeroBase.PreviousMinor, 0) && zeroBase.Ratio == nil,
		"V011": shorter.Truncated && amount(shorter.PreviousMinor, 100),
		"V013": cmp.State == "comparable" && amount(cmp.PreviousMinor, 800),
		"V014": amount(cmp.CurrentMinor, 6500) && amount(cmp.PreviousMinor, 800),
		"V018": daily[2].State == "unavailable",
		"V020": daily[2].AmountMinor == nil && daily[2].CumulativeMinor == nil,
		"V021": amount(daily[1].CumulativeMinor, 5600) && daily[2].CumulativeMinor == nil && amount(daily[3].CumulativeMinor, 5600),
		"V022": amount(daily[0].AmountMinor, 5600) && daily[0].EntryCount == 3,
		"V025": weekly[3].State == "open" && amount(weekly[3].AmountMinor, 900),
		"V026": weekly[0].State == "closed",
		"V027": weekly[4].State == "future" && weekly[4].AmountMinor == nil,
		"V028": noFirstWeek[0].State == "unavailable" && noFirstWeek[0].AmountMinor == nil,
		"V029": weekly[0].MonthOverlap && amount(weekly[0].AmountMinor, 6050),
		"V032": zero.MonthlyTrend()[5].State == "zero" && amount(zero.MonthlyTrend()[5].TotalMinor, 0),
		"V034": amount(months[5].TotalMinor, 6500),
		"V035": amount(months[4].TotalMinor, 2150),
		"V040": len(zero.CategoryBreakdown()) == 1 && zero.CategoryBreakdown()[0].Share == nil,
		"V041": len(categories) == 4 && categories[0].AmountMinor >= categories[1].AmountMinor && categories[1].AmountMinor > categories[2].AmountMinor && categories[2].AmountMinor > categories[3].AmountMinor,
		"V042": categories[0].CategoryID == "cat_housing" && categories[1].CategoryID == "cat_cloud",
		"V044": categories[1].AmountMinor == 2800 && categories[1].EntryCount == 2,
		"V045": categories[2].AmountMinor == 900 && categories[2].EntryCount == 1,
		"V046": categoryTotal == 6500 && amount(mtd.TotalMinor, categoryTotal),
		"V052": d.PendingQueue().Count == 2 && amount(d.PendingQueue().AmountMinor, 100499) && d.PendingQueue().Items[0].BusinessDate == oct+"22",
		"V054": !has(all.Rows, "future") && has(all.Rows, "exact"),
		"V055": len(pending.Rows) == 2 && has(pending.Rows, "pending") && has(pending.Rows, "priorPending"),
		"V056": len(confirmed.Rows) == 7 && !has(confirmed.Rows, "excluded") && !has(confirmed.Rows, "pending"),
		"V057": len(limited.Rows) == 1 && limited.Rows[0].EntryID == "exact",
		"V063": today.Data != nil && amount(today.Data.Mtd.TotalMinor, 6500) && today.Data.Comparison.State == "comparable" && today.Data.Pending.Count == 2 && len(today.Data.Daily) == 30 && len(today.Data.Weekly) > 0 && len(today.Data.MonthlyTrend) == 6 && len(today.Data.Categories) == 4 && len(today.Data.RecentEntries) == 8,
	}
}

func containsRef(refs []string, id string) bool {
	for _, ref := range refs {
		if ref == id {
			return true
		}
	}
	return false
}
