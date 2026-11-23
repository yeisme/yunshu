package main

import (
	"os"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// The frontend now uses Envelope by default. Keep the old explicit opt-out,
// and always register both namespaces for binding generation.
func envelopeBindingEnabled() bool {
	return os.Getenv("MYGO_GENERATE") != "" || os.Getenv("YUNSHU_LEDGER_ENVELOPE") != "0"
}

func legacyLedgerEnabled() bool { return os.Getenv("YUNSHU_LEGACY_LEDGER") == "1" }

type envelopeLedger struct{}

func (envelopeLedger) Today() model.Envelope[model.LedgerTodayPayload] {
	if legacyLedgerEnabled() {
		return legacyRead(ledger.ConfirmedScope, (*ledger.Dataset).ContractToday)
	}
	reader, asOf := activeReader()
	return ledger.TodayEnvelope(reader, asOf)
}

func (envelopeLedger) MonthSpend() model.Envelope[model.MtdPayload] {
	return queryLedger(ledger.ConfirmedScope, (*ledger.Dataset).ContractMonthSpend)
}
func (envelopeLedger) MonthlyTrend() model.Envelope[[]model.MonthPoint] {
	return queryLedger(ledger.ConfirmedScope, (*ledger.Dataset).ContractMonthlyTrend)
}
func (envelopeLedger) Compare() model.Envelope[model.Comparison] {
	return queryLedger("ledger", (*ledger.Dataset).ContractComparison)
}
func (envelopeLedger) DailyExpense() model.Envelope[[]model.DailyPoint] {
	return queryLedger("ledger", (*ledger.Dataset).ContractDaily)
}
func (envelopeLedger) WeeklyExpense() model.Envelope[[]model.WeekPoint] {
	return queryLedger("ledger", (*ledger.Dataset).ContractWeekly)
}
func (envelopeLedger) CategoryBreakdown() model.Envelope[[]model.CategoryShare] {
	return queryLedger("ledger", (*ledger.Dataset).ContractCategories)
}
func (envelopeLedger) PendingQueue() model.Envelope[model.ReviewPayload] {
	return queryLedger("ledger", (*ledger.Dataset).ContractPending)
}
func (envelopeLedger) Entries(from, to, status string, limit int) model.Envelope[model.LedgerEntriesPayload] {
	return queryLedger("ledger", func(d *ledger.Dataset) model.Envelope[model.LedgerEntriesPayload] {
		return d.ContractEntries(from, to, status, limit)
	})
}

func queryLedger[T any](scope string, project func(*ledger.Dataset) model.Envelope[T]) model.Envelope[T] {
	if legacyLedgerEnabled() {
		return legacyRead(scope, project)
	}
	reader, asOf := activeReader()
	return ledger.Query(reader, asOf, scope, project)
}

// Rollback to pre-service binding orchestration (read then project). This is
// the old Web path, not a second aggregation implementation or a wire change.
func legacyRead[T any](scope string, project func(*ledger.Dataset) model.Envelope[T]) model.Envelope[T] {
	reader, asOf := activeReader()
	d, err := reader.Dataset(asOf)
	if err != nil {
		return ledger.ReadError[T](asOf, scope, ledger.Formula, err)
	}
	return project(d)
}

func ledgerClock() time.Time {
	mu.RLock()
	now := realClock
	mu.RUnlock()
	return now()
}
