package desktop

import (
	"testing"

	"yunshu/internal/app"
)

func TestDesktopFastQueries(t *testing.T) {
	st := openTestStore(t)
	svc, _, _ := newTestService(t, st)

	merchant := "腾讯云对象存储"
	created, err := Command(svc, (*app.App).RecordEntry, app.WriteRequest{
		IdempotencyKey: "desk-fast-1",
		OccurredAt:     "2026-11-18T11:00:00+08:00",
		AmountMinor:    42000,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merchant,
	})
	if err != nil {
		t.Fatal(err)
	}
	found, err := svc.SearchFast(app.FastSearchRequest{Query: "腾讯云"})
	if err != nil || !found.UsedFTS || found.TotalCount != 1 || found.Rows[0].EntryID != created.EntryID {
		t.Fatalf("real SearchFast(腾讯云) = %+v err=%v", found, err)
	}
	cal, err := svc.CalendarMonth("2026-11")
	if err != nil || cal.TotalPendingCount != 1 {
		t.Fatalf("real CalendarMonth = %+v err=%v", cal, err)
	}
	review, err := svc.MonthReview("2026-11")
	if err != nil || review.Totals.PendingCount != 1 || review.Totals.NetExpenseMinor != 0 || len(review.Days) != 30 {
		t.Fatalf("MonthReview = %+v err=%v", review.Totals, err)
	}
}
