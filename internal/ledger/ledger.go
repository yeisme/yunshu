package ledger

import (
	"fmt"
	"regexp"
	"sort"
	"time"
	"yunshu/internal/model"
)

const formulaVersion = "2026-11.1"

func (d *Dataset) meta(formula, scope, coverage string, refs []string, warnings ...string) model.Meta {
	if refs == nil {
		refs = []string{}
	}
	if warnings == nil {
		warnings = []string{}
	}
	return model.Meta{RequestID: model.NewRequestID(), AsOf: d.asOf.Format(time.RFC3339Nano), Timezone: "Asia/Shanghai", DataScope: scope,
		CoverageState: coverage, FormulaID: formula, FormulaVersion: formulaVersion, SourceRefs: refs, Warnings: warnings}
}

func signed(e *model.LedgerEntry) int64 { return signedMinor(e, e.AmountMinor) }

func signedMinor(e *model.LedgerEntry, amount int64) int64 {
	switch e.Direction {
	case "expense":
		return amount
	case "refund":
		return -amount
	}
	return 0
}

// effectiveCNYMinor applies priority:
//  1. CNY entry or active CNY settlement_amount_minor,
//  2. Configured CNY fallback rate (latest confirmed FX snapshot or enabled default fixed rate).
//
// An unsettled foreign entry without any fallback rate returns ok=false (callers keep YUNSHU_CURRENCY_MIXED).
func (d *Dataset) effectiveCNYMinor(e *model.LedgerEntry) (int64, bool) {
	if amt, ok := e.EffectiveCNYMinor(); ok {
		return amt, true
	}
	if d != nil && len(d.fxFallback) > 0 {
		if r, ok := d.fxFallback[e.Currency]; ok && r.RateNum > 0 && r.RateDen > 0 {
			if conv, err := model.ConvertMinor(e.AmountMinor, e.Currency, "CNY", r.RateNum, r.RateDen); err == nil {
				return conv, true
			}
		}
	}
	return 0, false
}

// finish sorts times by instant, so exact bounds also select the correct
// Beijing business-date window for entries recorded with other offsets.
func (d *Dataset) visitConfirmed(from, to time.Time, visit func(*model.LedgerEntry) bool) {
	first := sort.Search(len(d.times), func(i int) bool { return !d.times[i].Before(from) })
	for i := first; i < len(d.times); i++ {
		if !d.times[i].Before(to) || d.times[i].After(d.asOf) {
			break
		}
		e := &d.entries[i]
		if e.Status == "confirmed" && (e.Direction == "expense" || e.Direction == "refund") && !visit(e) {
			return
		}
	}
}

func (d *Dataset) hasNonCNY(from, to time.Time) (found bool) {
	d.visitConfirmed(from, to, func(e *model.LedgerEntry) bool { _, ok := d.effectiveCNYMinor(e); found = !ok; return !found })
	return found
}

func (d *Dataset) Sum(from, to time.Time, pred func(*model.LedgerEntry) bool) (total int64, n int, ids []string) {
	d.visitConfirmed(from, to, func(e *model.LedgerEntry) bool {
		if amt, ok := d.effectiveCNYMinor(e); ok && (pred == nil || pred(e)) {
			total += signedMinor(e, amt)
			n++
			ids = append(ids, e.EntryID)
		}
		return true
	})
	return
}

func day0(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, model.Shanghai)
}
func monthStart(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, model.Shanghai)
}
func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// covered reports whether at least one source covers the whole local day.
func (d *Dataset) covered(day time.Time) bool {
	ds := day.Format("2006-01-02")
	for _, s := range d.sources {
		if s.CoverageStart != nil && s.CoverageEnd != nil && *s.CoverageStart <= ds && ds <= *s.CoverageEnd {
			return true
		}
	}
	return false
}

// Auto-generated per-day bookkeeping sources, one row per day (see app/entry.go:453 and
// app/mcp_workflows_ledger.go:334). They are collapsed for display only (R5).
var (
	manualDailySourcePattern   = regexp.MustCompile(`^src_manual_\d{4}-\d{2}-\d{2}$`)
	reversalDailySourcePattern = regexp.MustCompile(`^src_reversal_\d{4}-\d{2}-\d{2}$`)
)

// isEventSource reports whether the source records bookkeeping events rather than an external
// data feed. An event source (source_type "manual") says "the user wrote something down on that
// day"; it never claims how far a feed reaches, so it can never be lagging (R1).
func isEventSource(s model.Source) bool { return s.SourceType == "manual" }

// displaySources collapses the auto-generated per-day event sources into one display row each
// (R5). Every other source keeps its own row and its original order; merged rows come last.
func displaySources(sources []model.Source) []model.Source {
	out := make([]model.Source, 0, len(sources)+2)
	var manual, reversal *model.Source
	for _, s := range sources {
		switch {
		case manualDailySourcePattern.MatchString(s.SourceID):
			mergeDailySource(&manual, s, "src_manual", "手工记账")
		case reversalDailySourcePattern.MatchString(s.SourceID):
			mergeDailySource(&reversal, s, "src_reversal", "账目冲销")
		default:
			out = append(out, s)
		}
	}
	for _, merged := range []*model.Source{manual, reversal} {
		if merged != nil {
			out = append(out, *merged)
		}
	}
	return out
}

func mergeDailySource(acc **model.Source, s model.Source, id, name string) {
	if *acc == nil {
		m := model.Source{SourceID: id, Name: name, SourceType: s.SourceType, Status: "active"}
		if m.SourceType == "" {
			m.SourceType = "manual"
		}
		*acc = &m
	}
	m := *acc
	m.CoverageStart = earlierTime(m.CoverageStart, s.CoverageStart)
	m.CoverageEnd = laterTime(m.CoverageEnd, s.CoverageEnd)
	m.LastSuccessAt = laterTime(m.LastSuccessAt, s.LastSuccessAt)
}

func earlierTime(current, candidate *string) *string {
	if candidate == nil || (current != nil && *current <= *candidate) {
		return current
	}
	v := *candidate
	return &v
}

func laterTime(current, candidate *string) *string {
	if candidate == nil || (current != nil && *current >= *candidate) {
		return current
	}
	v := *candidate
	return &v
}

func (d *Dataset) coveredRange(from, to time.Time) bool {
	for day := day0(from); day.Before(to); day = day.AddDate(0, 0, 1) {
		if d.covered(day) {
			return true
		}
	}
	return false
}

// MonthSpend is aggregation §2 (mtd_expense) for the month containing as_of.
func (d *Dataset) MonthSpend() model.MtdExpense {
	start := monthStart(d.asOf)
	end := minTime(d.asOf, start.AddDate(0, 1, 0))
	out := model.MtdExpense{PeriodLabel: start.Format("2006-01"), MonthStart: start.Format(time.RFC3339), PeriodEnd: end.Format(time.RFC3339Nano), Currency: "CNY"}
	if len(d.sources) == 0 {
		out.Meta = d.meta("mtd_expense", "confirmed_only", "empty", nil, "还没有账单，导入第一份")
		return out
	}
	total, n, ids := d.Sum(start, end.Add(time.Nanosecond), nil)
	out.TotalMinor, out.EntryCount = &total, n
	coverage := "complete"
	var warn []string
	for _, s := range d.sources {
		if isEventSource(s) {
			continue // R1: 手工记账是事件，不存在覆盖滞后
		}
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
func (d *Dataset) Compare() model.Comparison {
	if len(d.sources) == 0 {
		return model.Comparison{State: "not_comparable", Reason: "还没有账单，导入第一份"}
	}
	start := monthStart(d.asOf)
	cur, _, _ := d.Sum(start, d.asOf.Add(time.Nanosecond), nil)
	prevStart, prevEnd := d.previousWindow()
	truncated := d.asOf.Day() > start.AddDate(0, 0, -1).Day()
	label := fmt.Sprintf("%s 至 %s", prevStart.Format("01-02"), prevEnd.Add(-time.Nanosecond).Format("01-02"))
	prev, n, _ := d.Sum(prevStart, prevEnd, nil)
	c := model.Comparison{CurrentMinor: &cur, Truncated: truncated, PreviousLabel: label}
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

// previousWindow returns the same local span last month with an exclusive end.
func (d *Dataset) previousWindow() (time.Time, time.Time) {
	start := monthStart(d.asOf)
	previous := start.AddDate(0, -1, 0)
	if d.asOf.Day() > start.AddDate(0, 0, -1).Day() {
		return previous, start
	}
	end := previous.Add(d.asOf.Sub(start)).Add(time.Nanosecond)
	return previous, end
}

// DailyExpense is aggregation §4: every day of the month as observed|no_record|future|unavailable.
func (d *Dataset) DailyExpense() []model.DailyPoint {
	start := monthStart(d.asOf)
	today := day0(d.asOf)
	var running int64
	out := []model.DailyPoint{}
	for day := start; day.Before(start.AddDate(0, 1, 0)); day = day.AddDate(0, 0, 1) {
		p := model.DailyPoint{BusinessDate: day.Format("2006-01-02")}
		switch {
		case day.After(today):
			p.State = "future"
		case !d.covered(day):
			p.State = "unavailable"
		default:
			total, n, _ := d.Sum(day, day.AddDate(0, 0, 1), nil)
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
func (d *Dataset) WeeklyExpense() []model.WeekPoint {
	start := monthStart(d.asOf)
	next := start.AddDate(0, 1, 0)
	w := start.AddDate(0, 0, -((int(start.Weekday()) + 6) % 7))
	out := []model.WeekPoint{}
	for ; w.Before(next); w = w.AddDate(0, 0, 7) {
		end := w.AddDate(0, 0, 7)
		p := model.WeekPoint{WeekStart: w.Format("2006-01-02"), WeekEnd: end.AddDate(0, 0, -1).Format("2006-01-02"), MonthOverlap: w.Before(start) || end.After(next)}
		switch {
		case w.After(d.asOf):
			p.State = "future"
		case !d.coveredRange(w, minTime(end, d.asOf.Add(time.Nanosecond))):
			p.State = "unavailable"
		default:
			total, n, _ := d.Sum(w, minTime(end, d.asOf.Add(time.Nanosecond)), nil)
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
func (d *Dataset) MonthlyTrend() []model.MonthPoint {
	cur := monthStart(d.asOf)
	out := []model.MonthPoint{}
	for k := 5; k >= 0; k-- {
		m := cur.AddDate(0, -k, 0)
		end := minTime(m.AddDate(0, 1, 0), d.asOf.Add(time.Nanosecond))
		p := model.MonthPoint{Month: m.Format("2006-01"), IsCurrent: k == 0}
		if !d.coveredRange(m, end) {
			p.State = "missing_coverage"
		} else {
			total, n, _ := d.Sum(m, end, nil)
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
func (d *Dataset) CategoryBreakdown() []model.CategoryShare {
	start := monthStart(d.asOf)
	type subtotal struct {
		amountMinor int64
		count       int
	}
	group := func(from, to time.Time) (map[string]subtotal, int64, int) {
		byID := make(map[string]subtotal)
		var total int64
		count := 0
		d.visitConfirmed(from, to, func(e *model.LedgerEntry) bool {
			amount, ok := d.effectiveCNYMinor(e)
			if !ok {
				return true
			}
			id := "uncategorized"
			if e.CategoryID != nil {
				id = *e.CategoryID
			}
			amount = signedMinor(e, amount)
			v := byID[id]
			v.amountMinor += amount
			v.count++
			byID[id] = v
			total += amount
			count++
			return true
		})
		return byID, total, count
	}
	current, total, _ := group(start, d.asOf.Add(time.Nanosecond))
	previous, _, previousCount := group(d.previousWindow())
	rows := []model.CategoryShare{}
	add := func(id, name string) {
		v := current[id]
		if v.count == 0 && id != "uncategorized" {
			return
		}
		row := model.CategoryShare{CategoryID: id, Name: name, AmountMinor: v.amountMinor, Direction: "unknown", EntryCount: v.count}
		if total != 0 {
			share := float64(v.amountMinor) / float64(total)
			row.Share = &share
		}
		if len(d.sources) > 0 && previousCount > 0 {
			delta := v.amountMinor - previous[id].amountMinor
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
		rows = append(rows, row)
	}
	add("uncategorized", "未归类")
	for _, c := range d.categories {
		add(c.CategoryID, c.Name)
	}
	orders := make(map[string]int, len(d.categories)+1)
	orders["uncategorized"] = len(d.categories) + 1
	for _, category := range d.categories {
		orders[category.CategoryID] = category.SortOrder
	}
	sort.SliceStable(rows, func(a, b int) bool {
		if rows[a].AmountMinor != rows[b].AmountMinor {
			return rows[a].AmountMinor > rows[b].AmountMinor
		}
		if x, y := orders[rows[a].CategoryID], orders[rows[b].CategoryID]; x != y {
			return x < y
		}
		return rows[a].Name < rows[b].Name
	})
	return rows
}

type pendingSummaryResult struct {
	amountMinor *int64
	groups      []model.PendingGroup
	warnings    []string
}

func summarizePendingEntries(entries []model.LedgerEntry) pendingSummaryResult {
	if len(entries) == 0 {
		zero := int64(0)
		return pendingSummaryResult{amountMinor: &zero}
	}
	type groupKey struct{ direction, currency string }
	grouped := make(map[groupKey]*model.PendingGroup)
	directions := make(map[string]struct{})
	currencies := make(map[string]struct{})
	var total int64
	for i := range entries {
		e := &entries[i]
		total += e.AmountMinor
		directions[e.Direction] = struct{}{}
		currencies[e.Currency] = struct{}{}
		k := groupKey{direction: e.Direction, currency: e.Currency}
		g := grouped[k]
		if g == nil {
			g = &model.PendingGroup{Direction: e.Direction, Currency: e.Currency}
			grouped[k] = g
		}
		g.Count++
		g.AmountMinor += e.AmountMinor
	}
	groups := make([]model.PendingGroup, 0, len(grouped))
	for _, g := range grouped {
		groups = append(groups, *g)
	}
	sort.Slice(groups, func(i, j int) bool {
		if groups[i].Direction != groups[j].Direction {
			return groups[i].Direction < groups[j].Direction
		}
		return groups[i].Currency < groups[j].Currency
	})
	var warnings []string
	if len(directions) > 1 {
		warnings = append(warnings, "pending_mixed_directions")
	}
	if len(currencies) > 1 {
		warnings = append(warnings, "pending_mixed_currencies")
	}
	var amountMinor *int64
	if len(warnings) == 0 {
		amountMinor = &total
	}
	return pendingSummaryResult{
		amountMinor: amountMinor,
		groups:      groups,
		warnings:    warnings,
	}
}

func appendUniqueWarnings(dst []string, extra ...string) []string {
	for _, w := range extra {
		if w == "" {
			continue
		}
		seen := false
		for _, existing := range dst {
			if existing == w {
				seen = true
				break
			}
		}
		if !seen {
			dst = append(dst, w)
		}
	}
	return dst
}

// model.PendingQueue is aggregation §8: pending entries are listed separately and never counted.
func (d *Dataset) PendingQueue() model.PendingQueue {
	q := model.PendingQueue{Items: []model.PendingItem{}}
	var pending []model.LedgerEntry
	for i := range d.entries {
		e := &d.entries[i]
		if e.Status != "pending" {
			continue
		}
		pending = append(pending, *e)
		q.Items = append(q.Items, model.PendingItem{EntryID: e.EntryID, BusinessDate: e.BusinessDate, MerchantName: e.MerchantName, AmountMinor: e.AmountMinor, Currency: e.Currency, Direction: e.Direction, PendingReason: deref(e.PendingReason)})
	}
	q.Count = len(q.Items)
	q.Cleared = q.Count == 0
	summary := summarizePendingEntries(pending)
	q.AmountMinor = summary.amountMinor
	q.Groups = summary.groups
	q.Warnings = summary.warnings
	return q
}

func (d *Dataset) categoryName(id *string) string {
	if id == nil {
		return "未归类"
	}
	if name, ok := d.categoryNames[*id]; ok {
		return name
	}
	return "未归类"
}

func (d *Dataset) row(i int) model.EntryRow {
	e := &d.entries[i]
	return model.EntryRow{EntryID: e.EntryID, BusinessDate: e.BusinessDate, OccurredAt: e.OccurredAt, MerchantName: e.MerchantName,
		CategoryID: e.CategoryID, CategoryName: d.categoryName(e.CategoryID), AccountName: d.accounts[e.AccountID].Name,
		AmountMinor: e.AmountMinor, Currency: e.Currency, Direction: e.Direction, Status: e.Status, PendingReason: e.PendingReason,
		SourceRefCount: len(e.SourceRefs), Revision: e.Revision,
		SettlementCurrency: e.SettlementCurrency, SettlementAmountMinor: e.SettlementAmountMinor, SettlementMode: e.SettlementMode,
		SettlementDate: e.SettlementDate, EffectiveRateNum: e.EffectiveRateNum, EffectiveRateDen: e.EffectiveRateDen,
		FXSnapshotID: e.FXSnapshotID, SettlementRateRef: e.SettlementRateRef, AttachmentCount: e.AttachmentCount}
}

// Entries lists ledger rows (ui-contract §3), newest first. status: all|pending|confirmed|excluded;
// from/to are business dates (inclusive); limit <= 0 means no limit.
func (d *Dataset) Entries(from, to, status string, limit int) model.EntriesPage {
	rows := []model.EntryRow{}
	refs := []string{}
	for i := len(d.entries) - 1; i >= 0; i-- {
		e := &d.entries[i]
		if e.OccurredAtEpochMS > d.asOf.UnixMilli() || d.times[i].After(d.asOf) || (status != "" && status != "all" && e.Status != status) {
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
	return model.EntriesPage{Meta: d.meta("ledger_rows", "all_statuses", coverage, refs), Rows: rows}
}

func (d *Dataset) coverage() model.SourceCoverage {
	sc := model.SourceCoverage{Sources: displaySources(d.sources)}
	asOf := d.asOf.Format("2006-01-02")
	for _, s := range d.sources {
		if isEventSource(s) {
			continue // R4: 只统计馈送型来源
		}
		sc.Required++
		if s.CoverageEnd != nil && *s.CoverageEnd >= asOf {
			sc.Covered++
		}
	}
	switch {
	case len(d.sources) == 0:
		sc.State = "empty"
	case sc.Covered == sc.Required:
		// R3、R4: 只有手工源（Required == Covered == 0）也是 complete
		sc.State = "complete"
	default:
		sc.State = "partial"
	}
	return sc
}

// disposableNotPositive explains why no ratio exists when debt service uses up the income basis.
const disposableNotPositive = "工资入账扣除月供后可支配额为零或负数，算不出支出占比"

func (d *Dataset) budget(spent int64) model.Budget {
	if d.incomeMinor == nil {
		return model.Budget{State: "unavailable", Basis: d.incomeBasis, UnavailableCause: "没有工资类入账，算不出可支配额"}
	}
	disposable := *d.incomeMinor - d.debtServiceMinor
	// A share of a zero or negative amount is undefined: dividing yields ±Inf/NaN, which
	// encoding/json rejects, or a sign-inverted ratio (spec/money-and-currency.md §3, §5).
	if disposable <= 0 {
		return model.Budget{State: "unavailable", DisposableMinor: &disposable, SpentMinor: &spent, Basis: d.incomeBasis, UnavailableCause: disposableNotPositive}
	}
	ratio := float64(spent) / float64(disposable)
	return model.Budget{State: "observed", DisposableMinor: &disposable, SpentMinor: &spent, Ratio: &ratio, Basis: d.incomeBasis}
}

// Today is GET /ui/today (ui-contract §2): one call for everything the today page shows.
func (d *Dataset) Today() model.TodayScreen {
	m := d.MonthSpend()
	confirmed := 0
	for i := range d.entries {
		if d.entries[i].Status == "confirmed" && !d.times[i].After(d.asOf) {
			confirmed++
		}
	}
	recent := d.Entries("", "", "all", 8)
	var spent int64
	if m.TotalMinor != nil {
		spent = *m.TotalMinor
	}
	data := model.TodayData{PeriodLabel: m.PeriodLabel, Mtd: m, Comparison: d.Compare(), Pending: d.PendingQueue(), ConfirmedCount: confirmed,
		Daily: d.DailyExpense(), Weekly: d.WeeklyExpense(), MonthlyTrend: d.MonthlyTrend(), Categories: d.CategoryBreakdown(), RecentEntries: recent.Rows,
		SourceCoverage: d.coverage(), Budget: d.budget(spent)}
	return model.TodayScreen{Meta: d.meta("ui.today", "confirmed_only", m.Meta.CoverageState, m.Meta.SourceRefs, m.Meta.Warnings...), Data: data}
}
