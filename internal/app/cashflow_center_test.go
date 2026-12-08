package app_test

import (
	"context"
	"testing"
	"yunshu/internal/app"
)

func TestCashflowMonthlyCenter(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()
	acct := unified(t, a, "cash", "cash_account", "CNY", int64p(40000))
	post := func(date, dir, cat string, amount int64) {
		t.Helper()
		r, err := a.RecordEntry(ctx, app.WriteRequest{AccountID: acct.AccountID, IdempotencyKey: date + cat, OccurredAt: date, Direction: dir, CategoryID: &cat, AmountMinor: amount})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := a.ConfirmEntries(ctx, []string{r.EntryID}, app.WriteRequest{IdempotencyKey: "ok-" + date + cat}); err != nil {
			t.Fatal(err)
		}
	}
	for _, date := range []string{"2026-07-01", "2026-08-01", "2026-09-01"} {
		post(date, "expense", "cat_food", 100)
	}
	post("2026-10-02", "expense", "cat_food", 150)
	post("2026-10-03", "refund", "cat_food", 20)
	post("2026-10-03", "expense", "cat_housing", 500)
	entryForBalance(t, a, acct.AccountID, "income", "income", "2026-10-05", 1000, true)
	entryForBalance(t, a, acct.AccountID, "pending", "expense", "2026-10-06", 999, false)
	to := unified(t, a, "savings", "cash_account", "CNY", nil)
	if _, err := a.CreateTransfer(ctx, app.TransferCreateRequest{IdempotencyKey: "move", FromAccountID: acct.AccountID, ToAccountID: to.AccountID, BusinessDate: "2026-10-02", Currency: "CNY", AmountMinor: 300}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.UpsertBudget(ctx, app.BudgetUpsertRequest{Scope: "category", CategoryID: "cat_food", Month: "default", LimitMinor: 120, RolloverMode: "carry_surplus"}); err != nil {
		t.Fatal(err)
	}
	got, err := a.CashflowMonthlyCenter(ctx, "2026-10")
	if err != nil {
		t.Fatal(err)
	}
	checkMinor(t, got.TotalIncomeMinor, 1000)
	checkMinor(t, got.FixedExpenseMinor, 500)
	checkMinor(t, got.DiscretionaryExpenseMinor, 130)
	checkMinor(t, got.NetSavingsMinor, 370)
	if got.SavingsRate == nil || *got.SavingsRate != 0.37 || len(got.Waterfall) != 4 {
		t.Fatal(got)
	}
	checkMinor(t, got.Waterfall[1].AmountMinor, -500)
	if len(got.CategoryBudgets) != 1 || got.CategoryBudgets[0].CarryoverMinor != 20 || got.CategoryBudgets[0].RemainingMinor != 10 {
		t.Fatal(got.CategoryBudgets)
	}
	if len(got.Anomalies) != 1 || got.Anomalies[0].CategoryID != "cat_food" || got.Anomalies[0].AverageMinor != 100 {
		t.Fatal(got.Anomalies)
	}
	for _, month := range []string{"2026-09", "2025-01"} {
		got, err := a.CashflowMonthlyCenter(ctx, month)
		if err != nil || got.SavingsRate != nil {
			t.Fatal(got, err)
		}
	}
}
