package main

import "yunshu/internal/model"

// Ledger is the 口径 service: every number on the today page is computed here from ledger entries,
// following spec/aggregation.md §1–§9 (confirmed-only, Asia/Shanghai business days, refunds as
// negative, pending/excluded never in totals, unknown ≠ 0).
type Ledger struct{}

func newRequestID() string { return model.NewRequestID() }

// MonthSpend is aggregation §2 (mtd_expense) for the month containing as_of.
func (Ledger) MonthSpend() (MtdExpense, error) {
	d, err := active()
	if err != nil {
		return MtdExpense{}, err
	}
	return d.MonthSpend(), nil
}

// Compare is aggregation §3: this month to date vs the same span last month. No records last month
// means not comparable — no percentage is ever produced against nothing.
func (Ledger) Compare() (Comparison, error) {
	d, err := active()
	if err != nil {
		return Comparison{}, err
	}
	return d.Compare(), nil
}

// DailyExpense is aggregation §4: every day of the month as observed|no_record|future|unavailable.
func (Ledger) DailyExpense() ([]DailyPoint, error) {
	d, err := active()
	if err != nil {
		return nil, err
	}
	return d.DailyExpense(), nil
}

// WeeklyExpense is aggregation §5 for every Monday-based week touching the current month.
func (Ledger) WeeklyExpense() ([]WeekPoint, error) {
	d, err := active()
	if err != nil {
		return nil, err
	}
	return d.WeeklyExpense(), nil
}

// MonthlyTrend is aggregation §6: six months including the current one. A month with no source
// coverage is missing_coverage (null), which must never be drawn like a zero month.
func (Ledger) MonthlyTrend() ([]MonthPoint, error) {
	d, err := active()
	if err != nil {
		return nil, err
	}
	return d.MonthlyTrend(), nil
}

// CategoryBreakdown is aggregation §7 for the current month to date, with deltas against the
// same span last month only when that span is comparable.
func (Ledger) CategoryBreakdown() ([]CategoryShare, error) {
	d, err := active()
	if err != nil {
		return nil, err
	}
	return d.CategoryBreakdown(), nil
}

// PendingQueue is aggregation §8: pending entries are listed separately and never counted.
func (Ledger) PendingQueue() (PendingQueue, error) {
	d, err := active()
	if err != nil {
		return PendingQueue{}, err
	}
	return d.PendingQueue(), nil
}

// Entries lists ledger rows (ui-contract §3), newest first. status: all|pending|confirmed|excluded;
// from/to are business dates (inclusive); limit <= 0 means no limit.
func (Ledger) Entries(from, to, status string, limit int) (EntriesPage, error) {
	logCall("Ledger.Entries")
	d, err := active()
	if err != nil {
		return EntriesPage{}, err
	}
	return d.Entries(from, to, status, limit), nil
}

// Today is GET /ui/today (ui-contract §2): one call for everything the today page shows.
func (Ledger) Today() (TodayScreen, error) {
	logCall("Ledger.Today")
	d, err := active()
	if err != nil {
		return TodayScreen{}, err
	}
	return d.Today(), nil
}
