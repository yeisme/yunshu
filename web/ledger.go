package main

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sort"
	"time"
)

// Ledger is the 口径 service: every number on the today page is computed here from ledger entries,
// following spec/aggregation.md §1–§9 (confirmed-only, Asia/Shanghai business days, refunds as
// negative, pending/excluded never in totals, unknown ≠ 0).
type Ledger struct{}

const formulaVersion = "2026-11.1"

func newRequestID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "req_" + hex.EncodeToString(b)
}

func (d *dataset) meta(formula, scope, coverage string, refs []string, warnings ...string) Meta {
	if refs == nil {
		refs = []string{}
	}
	if warnings == nil {
		warnings = []string{}
	}
	return Meta{RequestID: newRequestID(), AsOf: d.asOf.Format(time.RFC3339), Timezone: "Asia/Shanghai", DataScope: scope,
		CoverageState: coverage, FormulaID: formula, FormulaVersion: formulaVersion, SourceRefs: refs, Warnings: warnings}
}

func signed(e *LedgerEntry) int64 {
	switch e.Direction {
	case "expense":
		return e.AmountMinor
	case "refund":
		return -e.AmountMinor
	}
	return 0
}

// sum is the shared confirmed-expense filter (aggregation §1–§2) over [from, to) ∩ (−∞, asOf].
func (d *dataset) sum(from, to time.Time, pred func(*LedgerEntry) bool) (total int64, n int, ids []string) {
	for i := range d.entries {
		e, t := &d.entries[i], d.times[i]
		if e.Status != "confirmed" || e.Currency != "CNY" || (e.Direction != "expense" && e.Direction != "refund") {
			continue
		}
		if t.Before(from) || !t.Before(to) || t.After(d.asOf) {
			continue
		}
		if pred != nil && !pred(e) {
			continue
		}
		total += signed(e)
		n++
		ids = append(ids, e.EntryID)
	}
	return
}

func day0(t time.Time) time.Time       { return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, cst) }
func monthStart(t time.Time) time.Time { return time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, cst) }
func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// covered reports whether at least one source covers the whole local day.
func (d *dataset) covered(day time.Time) bool {
	ds := day.Format("2006-01-02")
	for _, s := range d.sources {
		if s.CoverageStart != nil && s.CoverageEnd != nil && *s.CoverageStart <= ds && ds <= *s.CoverageEnd {
			return true
		}
	}
	return false
}

func (d *dataset) coveredRange(from, to time.Time) bool {
	for day := day0(from); day.Before(to); day = day.AddDate(0, 0, 1) {
		if d.covered(day) {
			return true
		}
	}
	return false
}

// MonthSpend is aggregation §2 (mtd_expense) for the month containing as_of.
func (Ledger) MonthSpend() (MtdExpense, error) {
	d, err := active()
	if err != nil {
		return MtdExpense{}, err
	}
	return d.mtd(), nil
}

func (d *dataset) mtd() MtdExpense {
	start := monthStart(d.asOf)
	end := minTime(d.asOf, start.AddDate(0, 1, 0))
	out := MtdExpense{PeriodLabel: start.Format("2006-01"), MonthStart: start.Format(time.RFC3339), PeriodEnd: end.Format(time.RFC3339), Currency: "CNY"}
	if len(d.sources) == 0 {
		out.Meta = d.meta("mtd_expense", "confirmed_only", "empty", nil, "还没有账单，导入第一份")
		return out
	}
	total, n, ids := d.sum(start, end.Add(time.Nanosecond), nil)
	out.TotalMinor, out.EntryCount = &total, n
	coverage := "complete"
	var warn []string
	for _, s := range d.sources {
		if s.CoverageEnd == nil || *s.CoverageEnd < d.asOf.Format("2006-01-02") {
			coverage = "partial"
			warn = append(warn, s.Name+" 只覆盖到 "+deref(s.CoverageEnd))
		}
	}
	out.Meta = d.meta("mtd_expense", "confirmed_only", coverage, ids, warn...)
	return out
}

func deref(s *string) string {
	if s == nil {
		return "—"
	}
	return *s
}

// Compare is aggregation §3: this month to date vs the same span last month. No records last month
// means not comparable — no percentage is ever produced against nothing.
func (Ledger) Compare() (Comparison, error) {
	d, err := active()
	if err != nil {
		return Comparison{}, err
	}
	return d.compare(), nil
}

func (d *dataset) compare() Comparison {
	if len(d.sources) == 0 {
		return Comparison{State: "not_comparable", Reason: "还没有账单，导入第一份"}
	}
	start := monthStart(d.asOf)
	cur, _, _ := d.sum(start, d.asOf.Add(time.Nanosecond), nil)
	prevStart := start.AddDate(0, -1, 0)
	daysInPrev := start.AddDate(0, 0, -1).Day()
	var prevEnd time.Time
	truncated := false
	if d.asOf.Day() <= daysInPrev {
		prevEnd = time.Date(prevStart.Year(), prevStart.Month(), d.asOf.Day(), d.asOf.Hour(), d.asOf.Minute(), d.asOf.Second(), 0, cst)
	} else {
		prevEnd, truncated = start, true
	}
	label := fmt.Sprintf("%s 至 %s", prevStart.Format("01-02"), prevEnd.Add(-time.Nanosecond).Format("01-02"))
	prev, n, _ := d.sum(prevStart, prevEnd.Add(time.Nanosecond), nil)
	c := Comparison{CurrentMinor: &cur, Truncated: truncated, PreviousLabel: label}
	switch {
	case n == 0:
		c.State, c.Reason = "not_comparable", "上月无记录，暂不可比"
	case prev == 0:
		delta := cur
		c.State, c.PreviousMinor, c.DeltaMinor, c.Reason = "zero_base", &prev, &delta, "上月为 0，百分比不可用"
	default:
		delta := cur - prev
		ratio := float64(delta) / float64(prev)
		c.State, c.PreviousMinor, c.DeltaMinor, c.Ratio = "comparable", &prev, &delta, &ratio
	}
	return c
}

// DailyExpense is aggregation §4: every day of the month as observed|no_record|future|unavailable.
func (Ledger) DailyExpense() ([]DailyPoint, error) {
	d, err := active()
	if err != nil {
		return nil, err
	}
	return d.daily(), nil
}

func (d *dataset) daily() []DailyPoint {
	start := monthStart(d.asOf)
	today := day0(d.asOf)
	var running int64
	out := []DailyPoint{}
	for day := start; day.Before(start.AddDate(0, 1, 0)); day = day.AddDate(0, 0, 1) {
		p := DailyPoint{BusinessDate: day.Format("2006-01-02")}
		switch {
		case day.After(today):
			p.State = "future"
		case !d.covered(day):
			p.State = "unavailable"
		default:
			total, n, _ := d.sum(day, day.AddDate(0, 0, 1), nil)
			running += total
			cum := running
			p.CumulativeMinor = &cum
			if n == 0 {
				p.State = "no_record"
			} else {
				p.State, p.AmountMinor, p.EntryCount = "observed", &total, n
			}
		}
		out = append(out, p)
	}
	return out
}

// WeeklyExpense is aggregation §5 for every Monday-based week touching the current month.
func (Ledger) WeeklyExpense() ([]WeekPoint, error) {
	d, err := active()
	if err != nil {
		return nil, err
	}
	return d.weekly(), nil
}

func (d *dataset) weekly() []WeekPoint {
	start := monthStart(d.asOf)
	next := start.AddDate(0, 1, 0)
	w := start.AddDate(0, 0, -((int(start.Weekday()) + 6) % 7))
	out := []WeekPoint{}
	for ; w.Before(next); w = w.AddDate(0, 0, 7) {
		end := w.AddDate(0, 0, 7)
		p := WeekPoint{WeekStart: w.Format("2006-01-02"), WeekEnd: end.AddDate(0, 0, -1).Format("2006-01-02"), MonthOverlap: w.Before(start) || end.After(next)}
		switch {
		case w.After(d.asOf):
			p.State = "future"
		case !d.coveredRange(w, minTime(end, d.asOf)):
			p.State = "unavailable"
		default:
			total, n, _ := d.sum(w, minTime(end, d.asOf.Add(time.Nanosecond)), nil)
			p.EntryCount = n
			switch {
			case n == 0:
				p.State = "no_record"
			case end.After(d.asOf):
				p.State, p.AmountMinor = "open", &total
			default:
				p.State, p.AmountMinor = "closed", &total
			}
		}
		out = append(out, p)
	}
	return out
}

// MonthlyTrend is aggregation §6: six months including the current one. A month with no source
// coverage is missing_coverage (null), which must never be drawn like a zero month.
func (Ledger) MonthlyTrend() ([]MonthPoint, error) {
	d, err := active()
	if err != nil {
		return nil, err
	}
	return d.monthly(), nil
}

func (d *dataset) monthly() []MonthPoint {
	cur := monthStart(d.asOf)
	out := []MonthPoint{}
	for k := 5; k >= 0; k-- {
		m := cur.AddDate(0, -k, 0)
		end := minTime(m.AddDate(0, 1, 0), d.asOf.Add(time.Nanosecond))
		p := MonthPoint{Month: m.Format("2006-01"), IsCurrent: k == 0}
		if !d.coveredRange(m, end) {
			p.State = "missing_coverage"
		} else {
			total, n, _ := d.sum(m, end, nil)
			if n == 0 {
				p.State, p.TotalMinor = "zero", i64p(0)
			} else {
				p.State, p.TotalMinor = "observed", &total
			}
		}
		out = append(out, p)
	}
	return out
}

// CategoryBreakdown is aggregation §7 for the current month to date, with deltas against the
// same span last month only when that span is comparable.
func (Ledger) CategoryBreakdown() ([]CategoryShare, error) {
	d, err := active()
	if err != nil {
		return nil, err
	}
	return d.categoriesMTD(), nil
}

func (d *dataset) categoriesMTD() []CategoryShare {
	start := monthStart(d.asOf)
	cmp := d.compare()
	prevStart := start.AddDate(0, -1, 0)
	prevEnd := prevStart.Add(d.asOf.Sub(start))
	total, _, _ := d.sum(start, d.asOf.Add(time.Nanosecond), nil)
	rows := []CategoryShare{}
	add := func(id, name string, match func(*LedgerEntry) bool) {
		amt, n, _ := d.sum(start, d.asOf.Add(time.Nanosecond), match)
		row := CategoryShare{CategoryID: id, Name: name, AmountMinor: amt, Direction: "unknown", EntryCount: n}
		if total != 0 {
			s := float64(amt) / float64(total)
			row.Share = &s
		}
		if cmp.State == "comparable" || cmp.State == "zero_base" {
			prev, _, _ := d.sum(prevStart, prevEnd.Add(time.Nanosecond), match)
			delta := amt - prev
			row.DeltaMinor = &delta
			switch {
			case delta > 0:
				row.Direction = "up"
			case delta < 0:
				row.Direction = "down"
			default:
				row.Direction = "flat"
			}
		}
		if n > 0 || id == "uncategorized" {
			rows = append(rows, row)
		}
	}
	add("uncategorized", "未归类", func(e *LedgerEntry) bool { return e.CategoryID == nil })
	for _, c := range d.categories {
		id := c.CategoryID
		add(id, c.Name, func(e *LedgerEntry) bool { return e.CategoryID != nil && *e.CategoryID == id })
	}
	sort.SliceStable(rows, func(a, b int) bool {
		if rows[a].AmountMinor != rows[b].AmountMinor {
			return rows[a].AmountMinor > rows[b].AmountMinor
		}
		return rows[a].Name < rows[b].Name
	})
	return rows
}

// PendingQueue is aggregation §8: pending entries are listed separately and never counted.
func (Ledger) PendingQueue() (PendingQueue, error) {
	d, err := active()
	if err != nil {
		return PendingQueue{}, err
	}
	return d.pending(), nil
}

func (d *dataset) pending() PendingQueue {
	q := PendingQueue{Items: []PendingItem{}}
	for i := range d.entries {
		e := &d.entries[i]
		if e.Status != "pending" {
			continue
		}
		q.Count++
		q.AmountMinor += e.AmountMinor
		q.Items = append(q.Items, PendingItem{EntryID: e.EntryID, BusinessDate: e.BusinessDate, MerchantName: e.MerchantName, AmountMinor: e.AmountMinor, Currency: e.Currency, PendingReason: deref(e.PendingReason)})
	}
	q.Cleared = q.Count == 0
	return q
}

func (d *dataset) categoryName(id *string) string {
	if id == nil {
		return "未归类"
	}
	for _, c := range d.categories {
		if c.CategoryID == *id {
			return c.Name
		}
	}
	return "未归类"
}

func (d *dataset) row(i int) EntryRow {
	e := &d.entries[i]
	return EntryRow{EntryID: e.EntryID, BusinessDate: e.BusinessDate, OccurredAt: e.OccurredAt, MerchantName: e.MerchantName,
		CategoryID: e.CategoryID, CategoryName: d.categoryName(e.CategoryID), AccountName: d.accounts[e.AccountID].Name,
		AmountMinor: e.AmountMinor, Currency: e.Currency, Direction: e.Direction, Status: e.Status, PendingReason: e.PendingReason,
		SourceRefCount: len(e.SourceRefs), Revision: e.Revision}
}

// Entries lists ledger rows (ui-contract §3), newest first. status: all|pending|confirmed|excluded;
// from/to are business dates (inclusive); limit <= 0 means no limit.
func (Ledger) Entries(from, to, status string, limit int) (EntriesPage, error) {
	logCall("Ledger.Entries")
	d, err := active()
	if err != nil {
		return EntriesPage{}, err
	}
	return d.entriesPage(from, to, status, limit), nil
}

func (d *dataset) entriesPage(from, to, status string, limit int) EntriesPage {
	rows := []EntryRow{}
	refs := []string{}
	for i := len(d.entries) - 1; i >= 0; i-- {
		e := &d.entries[i]
		if d.times[i].After(d.asOf) || (status != "" && status != "all" && e.Status != status) {
			continue
		}
		if (from != "" && e.BusinessDate < from) || (to != "" && e.BusinessDate > to) {
			continue
		}
		rows = append(rows, d.row(i))
		refs = append(refs, e.EntryID)
		if limit > 0 && len(rows) >= limit {
			break
		}
	}
	coverage := "complete"
	if len(d.sources) == 0 {
		coverage = "empty"
	}
	return EntriesPage{Meta: d.meta("ledger_rows", "all_statuses", coverage, refs), Rows: rows}
}

func (d *dataset) coverage() SourceCoverage {
	sc := SourceCoverage{Sources: d.sources, Required: len(d.sources)}
	asOf := d.asOf.Format("2006-01-02")
	for _, s := range d.sources {
		if s.CoverageEnd != nil && *s.CoverageEnd >= asOf {
			sc.Covered++
		}
	}
	switch {
	case sc.Required == 0:
		sc.State = "empty"
	case sc.Covered == sc.Required:
		sc.State = "complete"
	default:
		sc.State = "partial"
	}
	return sc
}

func (d *dataset) budget(spent int64) Budget {
	if d.incomeMinor == nil {
		return Budget{State: "unavailable", Basis: d.incomeBasis, UnavailableCause: "没有工资类入账，算不出可支配额"}
	}
	disposable := *d.incomeMinor - d.debtServiceMinor
	ratio := float64(spent) / float64(disposable)
	return Budget{State: "observed", DisposableMinor: &disposable, SpentMinor: &spent, Ratio: &ratio, Basis: d.incomeBasis}
}

// Today is GET /ui/today (ui-contract §2): one call for everything the today page shows.
func (Ledger) Today() (TodayScreen, error) {
	logCall("Ledger.Today")
	d, err := active()
	if err != nil {
		return TodayScreen{}, err
	}
	m := d.mtd()
	confirmed := 0
	for i := range d.entries {
		if d.entries[i].Status == "confirmed" && !d.times[i].After(d.asOf) {
			confirmed++
		}
	}
	recent := d.entriesPage("", "", "all", 8)
	var spent int64
	if m.TotalMinor != nil {
		spent = *m.TotalMinor
	}
	data := TodayData{PeriodLabel: m.PeriodLabel, Mtd: m, Comparison: d.compare(), Pending: d.pending(), ConfirmedCount: confirmed,
		Daily: d.daily(), Weekly: d.weekly(), MonthlyTrend: d.monthly(), Categories: d.categoriesMTD(), RecentEntries: recent.Rows,
		SourceCoverage: d.coverage(), Budget: d.budget(spent)}
	return TodayScreen{Meta: d.meta("ui.today", "confirmed_only", m.Meta.CoverageState, m.Meta.SourceRefs, m.Meta.Warnings...), Data: data}, nil
}
