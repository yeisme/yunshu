package desktop

import (
	"testing"

	"yunshu/internal/app"
)

func TestDesktopFastQueriesDemoAndReal(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)

	// 1. Demo mode runs over the isolated in-memory seeded demo SQLite DB.
	rt.setDataset(DatasetDemo)
	demoSearch, err := svc.SearchFast(app.FastSearchRequest{Limit: 10})
	if err != nil || demoSearch.TotalCount == 0 || len(demoSearch.Rows) == 0 {
		t.Fatalf("demo SearchFast = %+v err=%v", demoSearch, err)
	}
	demoCal, err := svc.CalendarMonth("")
	if err != nil || demoCal.Month == "" {
		t.Fatalf("demo CalendarMonth = %+v err=%v", demoCal, err)
	}
	demoCat, err := svc.CategoriesMonthlySummaryFast("")
	if err != nil || demoCat.Month == "" {
		t.Fatalf("demo CategoriesMonthlySummaryFast = %+v err=%v", demoCat, err)
	}
	demoSub, err := svc.SubscriptionsForecastFast("")
	if err != nil || demoSub.AsOf == "" {
		t.Fatalf("demo SubscriptionsForecastFast = %+v err=%v", demoSub, err)
	}

	// 2. Real mode reads live SQLite mutations immediately via FTS5 triggers.
	rt.setDataset(DatasetReal)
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
}
