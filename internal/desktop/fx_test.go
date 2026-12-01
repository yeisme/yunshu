package desktop

import (
	"context"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestDesktopFXDemoListRecordAndConversion(t *testing.T) {
	rt := &fakeRuntime{dataset: DatasetDemo, clock: func() time.Time { return testAsOf }}
	svc := New(rt)
	snapshots, err := svc.ListFXSnapshots("USD", "CNY")
	if err != nil || len(snapshots) != 1 || snapshots[0].RateNum != 725 || snapshots[0].RateDen != 100 || snapshots[0].RateRef != "演示参考汇率" {
		t.Fatalf("demo snapshots=%+v err=%v", snapshots, err)
	}
	if filtered, err := svc.ListFXSnapshots("EUR", "CNY"); err != nil || len(filtered) != 0 {
		t.Fatalf("demo filtered snapshots=%+v err=%v", filtered, err)
	}
	if _, err := svc.RecordFXSnapshot(app.FXSnapshotWriteRequest{BaseCurrency: "USD", QuoteCurrency: "CNY"}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo record error=%v", err)
	}
	env, err := svc.ConvertCurrentMonth("CNY")
	if err != nil || env.State != model.StateComplete || env.Data == nil || env.Data.TotalMinor == nil || env.Refs == nil || env.Warnings == nil {
		t.Fatalf("demo conversion=%+v err=%v", env, err)
	}
}

func TestDesktopFXRealRecordAndConversion(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	result, err := svc.RecordFXSnapshot(app.FXSnapshotWriteRequest{
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "desktop-test",
		StaleAfterSeconds: 86400,
	})
	if err != nil || result.SnapshotID == "" || result.Snapshot.RateTimestamp == "" {
		t.Fatalf("record result=%+v err=%v", result, err)
	}
	list, err := svc.ListFXSnapshots("USD", "CNY")
	if err != nil || len(list) != 1 || list[0].SnapshotID != result.SnapshotID {
		t.Fatalf("real snapshots=%+v err=%v", list, err)
	}
	a, err := svc.WriteApp()
	if err != nil {
		t.Fatal(err)
	}
	entry, err := a.RecordEntry(context.Background(), app.WriteRequest{IdempotencyKey: "desktop-fx-entry", OccurredAt: rt.Clock()().Format(time.RFC3339), AmountMinor: 200, Currency: "USD", Direction: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(context.Background(), []string{entry.EntryID}, app.WriteRequest{IdempotencyKey: "desktop-fx-entry-confirm"}); err != nil {
		t.Fatal(err)
	}
	env, err := svc.ConvertCurrentMonth("CNY")
	if err != nil || env.State != model.StateComplete || env.Data == nil || env.Data.TotalMinor == nil || *env.Data.TotalMinor != 1450 {
		t.Fatalf("real conversion=%+v err=%v", env, err)
	}
	invalid, err := svc.ConvertCurrentMonth("bad")
	if err != nil || invalid.State != model.StateError || invalid.Error == nil || invalid.Error.Code != app.CodeInvalidArgument {
		t.Fatalf("invalid currency envelope=%+v err=%v", invalid, err)
	}
}
