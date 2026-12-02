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

func TestDesktopLookupDateRateSettlementAndPerDateConversion(t *testing.T) {
	// Demo mode checks.
	demoSvc := New(&fakeRuntime{dataset: DatasetDemo, clock: func() time.Time { return testAsOf }})
	demoRate, err := demoSvc.LookupDateRate("USD", "CNY", "2026-11-24")
	if err != nil || !demoRate.Found || demoRate.Stale || demoRate.Snapshot == nil || demoRate.Snapshot.RateNum != 725 {
		t.Fatalf("demo LookupDateRate = %+v err=%v", demoRate, err)
	}
	if _, err := demoSvc.RecordEntrySettlement("led_demo", app.EntrySettlementWriteRequest{
		EntrySettlementInput: app.EntrySettlementInput{SettlementMode: "actual_billed", SettlementCurrency: "CNY", SettlementAmountMinor: 100},
	}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo RecordEntrySettlement err=%v, want permission denied", err)
	}

	// Real mode: two unsettled USD entries on 2026-11-05 and 2026-11-27 + one settled USD entry.
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	rt.clock = func() time.Time { return time.Date(2026, 11, 30, 15, 0, 0, 0, model.Shanghai) }
	a, err := svc.WriteApp()
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	if _, err := svc.RecordFXSnapshot(app.FXSnapshotWriteRequest{
		IdempotencyKey:    "desk-fx-nov5",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           710,
		RateDen:           100,
		RateRef:           "boc:nov5",
		RateTimestamp:     "2026-11-05T10:00:00+08:00",
		StaleAfterSeconds: 86400 * 30,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.RecordFXSnapshot(app.FXSnapshotWriteRequest{
		IdempotencyKey:    "desk-fx-nov27",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "boc:nov27",
		RateTimestamp:     "2026-11-27T10:00:00+08:00",
		StaleAfterSeconds: 86400 * 30,
	}); err != nil {
		t.Fatal(err)
	}

	r5, err := svc.LookupDateRate("USD", "CNY", "2026-11-05")
	if err != nil || !r5.Found || r5.Snapshot == nil || r5.Snapshot.RateNum != 710 {
		t.Fatalf("LookupDateRate(2026-11-05) = %+v err=%v", r5, err)
	}
	r27, err := svc.LookupDateRate("USD", "CNY", "2026-11-27")
	if err != nil || !r27.Found || r27.Snapshot == nil || r27.Snapshot.RateNum != 725 {
		t.Fatalf("LookupDateRate(2026-11-27) = %+v err=%v", r27, err)
	}

	e5, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "desk-e5", OccurredAt: "2026-11-05T12:00:00+08:00", AmountMinor: 1000, Currency: "USD", Direction: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	e27, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "desk-e27", OccurredAt: "2026-11-27T12:00:00+08:00", AmountMinor: 1000, Currency: "USD", Direction: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	eSettled, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "desk-estl", OccurredAt: "2026-11-27T14:00:00+08:00", AmountMinor: 9900, Currency: "USD", Direction: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{e5.EntryID, e27.EntryID, eSettled.EntryID}, app.WriteRequest{IdempotencyKey: "desk-cfm"}); err != nil {
		t.Fatal(err)
	}
	ref := "cmb-visa"
	stlRes, err := svc.RecordEntrySettlement(eSettled.EntryID, app.EntrySettlementWriteRequest{
		EntrySettlementInput: app.EntrySettlementInput{
			SettlementMode:        "actual_billed",
			SettlementCurrency:    "CNY",
			SettlementAmountMinor: 71824,
			SettlementDate:        "2026-11-27",
			RateRef:               &ref,
		},
	})
	if err != nil || stlRes.Settlement.SettlementAmountMinor != 71824 {
		t.Fatalf("RecordEntrySettlement failed: %+v err=%v", stlRes, err)
	}

	// ConvertCurrentMonth converts e5 at 7.10 (7100), e27 at 7.25 (7250), and uses settled 71824 for eSettled -> 86174.
	env, err := svc.ConvertCurrentMonth("CNY")
	if err != nil || env.State != model.StateComplete || env.Data == nil || env.Data.TotalMinor == nil || *env.Data.TotalMinor != 86174 {
		t.Fatalf("ConvertCurrentMonth = %+v err=%v, want 86174", env, err)
	}
}

func TestDesktopDefaultFXRatesDemoAndReal(t *testing.T) {
	demoSvc := New(&fakeRuntime{dataset: DatasetDemo, clock: func() time.Time { return testAsOf }})
	demoRates, err := demoSvc.ListDefaultFXRates()
	if err != nil || len(demoRates) != 8 {
		t.Fatalf("demo ListDefaultFXRates = len %d err=%v", len(demoRates), err)
	}
	if _, err := demoSvc.UpsertDefaultFXRate(app.FXDefaultRateUpsertRequest{BaseCurrency: "USD", RateNum: 730, RateDen: 100}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo UpsertDefaultFXRate err=%v, want permission denied", err)
	}
	if _, err := demoSvc.SetDefaultFXRateEnabled("USD", false); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo SetDefaultFXRateEnabled err=%v, want permission denied", err)
	}

	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	a, err := svc.WriteApp()
	if err != nil {
		t.Fatal(err)
	}
	entry, err := a.RecordEntry(context.Background(), app.WriteRequest{
		IdempotencyKey: "desk-def-usd-99",
		OccurredAt:     rt.Clock()().Format(time.RFC3339),
		AmountMinor:    9900,
		Currency:       "USD",
		Direction:      "expense",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(context.Background(), []string{entry.EntryID}, app.WriteRequest{IdempotencyKey: "desk-def-usd-99-cfm"}); err != nil {
		t.Fatal(err)
	}
	env1, err := svc.ConvertCurrentMonth("CNY")
	if err != nil || env1.State != model.StateComplete || env1.Data == nil || env1.Data.TotalMinor == nil || *env1.Data.TotalMinor != 71280 {
		t.Fatalf("ConvertCurrentMonth default USD=7.20 = %+v err=%v, want 71280", env1, err)
	}
	if _, err := svc.UpsertDefaultFXRate(app.FXDefaultRateUpsertRequest{BaseCurrency: "USD", RateNum: 730, RateDen: 100}); err != nil {
		t.Fatalf("UpsertDefaultFXRate: %v", err)
	}
	env2, err := svc.ConvertCurrentMonth("CNY")
	if err != nil || env2.State != model.StateComplete || env2.Data == nil || env2.Data.TotalMinor == nil || *env2.Data.TotalMinor != 72270 {
		t.Fatalf("ConvertCurrentMonth updated USD=7.30 = %+v err=%v, want 72270", env2, err)
	}
	if _, err := svc.SetDefaultFXRateEnabled("USD", false); err != nil {
		t.Fatalf("SetDefaultFXRateEnabled(false): %v", err)
	}
	env3, err := svc.ConvertCurrentMonth("CNY")
	if err != nil || env3.State != model.StateError {
		t.Fatalf("ConvertCurrentMonth disabled USD = %+v err=%v, want StateError", env3, err)
	}
}
