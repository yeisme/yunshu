package app_test

import (
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestMonthReviewBusinessWindowAndFX(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := t.Context()
	food := strp("cat_food")
	budgetEntry(t, a, "oct-usd", "2026-10-12T11:00:00+08:00", "USD", "expense", 100, food, true)
	budgetEntry(t, a, "oct-refund", "2026-10-31T15:59:59Z", "CNY", "refund", 100, food, true)
	budgetEntry(t, a, "nov-expense", "2026-10-31T16:00:00Z", "CNY", "expense", 900, food, true)
	budgetEntry(t, a, "nov-pending", "2026-11-18T15:00:00+08:00", "CNY", "expense", 1300, food, false)
	budgetEntry(t, a, "nov-income", "2026-11-08T08:00:00+08:00", "CNY", "income", 2000, nil, true)
	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{IdempotencyKey: "review-rate", BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: 650, RateDen: 100, RateRef: "bank", RateTimestamp: "2026-11-12T09:00:00+08:00", StaleAfterSeconds: 86400}); err != nil {
		t.Fatal(err)
	}
	// The October view uses the default rate, not November's newer snapshot.
	for _, month := range []string{"2026-10", "2026-11", "2026-10"} {
		r, err := a.MonthReview(ctx, month)
		if err != nil {
			t.Fatal(err)
		}
		if r.Month != month || len(r.Days) < 30 {
			t.Fatalf("unexpected period %s with %d days", r.Month, len(r.Days))
		}
		if month == "2026-10" {
			if len(r.Days) != 31 || r.Days[30].Totals.RefundMinor != 100 || r.Totals != (model.ReviewTotals{ExpenseMinor: 720, RefundMinor: 100, NetExpenseMinor: 620, BalanceMinor: -620, EntryCount: 2}) {
				t.Fatalf("October totals %+v, last day %+v", r.Totals, r.Days[30])
			}
		} else if r.Totals != (model.ReviewTotals{ExpenseMinor: 900, NetExpenseMinor: 900, IncomeMinor: 2000, BalanceMinor: 1100, EntryCount: 1, IncomeCount: 1, PendingCount: 1}) || r.Days[24].State != "future" || r.Days[17].Totals.PendingCount != 1 {
			t.Fatalf("November %+v", r.Totals)
		}
	}
	for _, bad := range []string{"2026-12", "2026-2", "bad", "2026-13", "1899-12"} {
		if _, err := a.MonthReview(ctx, bad); err == nil {
			t.Errorf("accepted bad month %s", bad)
		}
	}
}
