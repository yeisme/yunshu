package main

import (
	"fmt"
	"os"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// Keep the legacy Ledger namespace stable even when the new service is enabled.
func envelopeBindingEnabled() bool {
	return os.Getenv("YUNSHU_LEDGER_ENVELOPE") == "1" || os.Getenv("MYGO_GENERATE") != ""
}

type envelopeLedger struct{}

func ledgerClock() time.Time {
	mu.RLock()
	now := realClock
	mu.RUnlock()
	return now()
}

func (envelopeLedger) Today() model.Envelope[model.LedgerTodayPayload] {
	d, err := active()
	if err != nil {
		return ledger.ReadError[model.LedgerTodayPayload](ledgerClock(), "confirmed_only; currency=CNY", ledger.Formula, err)
	}
	return d.ContractToday()
}

func (envelopeLedger) MonthlyTrend() model.Envelope[[]model.MonthPoint] {
	d, err := active()
	if err != nil {
		return ledger.ReadError[[]model.MonthPoint](ledgerClock(), "confirmed_only; currency=CNY", ledger.Formula, err)
	}
	return d.ContractMonthlyTrend()
}

func (envelopeLedger) Compare() model.Envelope[model.Comparison] {
	return queryLedger((*ledger.Dataset).ContractComparison)
}
func (envelopeLedger) DailyExpense() model.Envelope[[]model.DailyPoint] {
	return queryLedger((*ledger.Dataset).ContractDaily)
}
func (envelopeLedger) WeeklyExpense() model.Envelope[[]model.WeekPoint] {
	return queryLedger((*ledger.Dataset).ContractWeekly)
}
func (envelopeLedger) CategoryBreakdown() model.Envelope[[]model.CategoryShare] {
	return queryLedger((*ledger.Dataset).ContractCategories)
}
func (envelopeLedger) PendingQueue() model.Envelope[model.ReviewPayload] {
	return queryLedger((*ledger.Dataset).ContractPending)
}
func (envelopeLedger) Entries(from, to, status string, limit int) model.Envelope[model.LedgerEntriesPayload] {
	return queryLedger(func(d *ledger.Dataset) model.Envelope[model.LedgerEntriesPayload] {
		return d.ContractEntries(from, to, status, limit)
	})
}

func queryLedger[T any](query func(*ledger.Dataset) model.Envelope[T]) model.Envelope[T] {
	d, err := active()
	if err != nil {
		return ledger.ReadError[T](ledgerClock(), "ledger", ledger.Formula, err)
	}
	return query(d)
}

func invalidArgument[T any](asOf time.Time, scope, formula string, err error) model.Envelope[T] {
	return ledger.ReadError[T](asOf, scope, formula, fmt.Errorf("%w: %v", ledger.ErrInvalidArgument, err))
}

func (envelopeLedger) MonthSpend() model.Envelope[model.MtdPayload] {
	d, err := active()
	if err != nil {
		return ledger.ReadError[model.MtdPayload](ledgerClock(), "confirmed_only; currency=CNY", ledger.Formula, err)
	}
	return d.ContractMonthSpend()
}
