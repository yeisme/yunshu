package app_test

import (
	"context"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestFXRecordSnapshotAndRFC4ConversionRules(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	// Record USD->CNY (7.1234) and JPY->CNY (0.0475) confirmed snapshots.
	usdRec, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-usd-cny-1",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           71234,
		RateDen:           10000,
		RateRef:           "boc:2026-11-24T09:00",
		RateTimestamp:     "2026-11-24T09:00:00+08:00",
		StaleAfterSeconds: 86400,
		Reason:            "daily rate",
	})
	if err != nil || usdRec.SnapshotID == "" || usdRec.AuditID == "" || usdRec.IdempotentReplay {
		t.Fatalf("RecordFXSnapshot USD->CNY failed: %+v err=%v", usdRec, err)
	}

	// Idempotent replay returns identical receipt without writing duplicate row.
	usdReplay, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-usd-cny-1",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           71234,
		RateDen:           10000,
		RateRef:           "boc:2026-11-24T09:00",
		RateTimestamp:     "2026-11-24T09:00:00+08:00",
		StaleAfterSeconds: 86400,
		Reason:            "daily rate",
	})
	if err != nil || !usdReplay.IdempotentReplay || usdReplay.SnapshotID != usdRec.SnapshotID {
		t.Fatalf("expected idempotent replay, got %+v err=%v", usdReplay, err)
	}

	jpyRec, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-jpy-cny-1",
		BaseCurrency:      "JPY",
		QuoteCurrency:     "CNY",
		RateNum:           475,
		RateDen:           10000,
		RateRef:           "boc:2026-11-24T09:00-jpy",
		RateTimestamp:     "2026-11-24T09:00:00+08:00",
		StaleAfterSeconds: 3600, // expires after 1h (10:00:00+08:00)
	})
	if err != nil {
		t.Fatal(err)
	}

	// 1. Default single-currency mode rejects mixed currencies with YUNSHU_CURRENCY_MIXED.
	_, err = a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf: "2026-11-24T09:30:00+08:00",
		Items: []model.FXConversionInput{
			{Ref: "e1", AmountMinor: 2000, Currency: "USD"},
			{Ref: "e2", AmountMinor: 1000, Currency: "CNY"},
		},
	})
	if mapped := app.MapError(err); mapped == nil || mapped.Code != app.CodeCurrencyMixed {
		t.Fatalf("expected YUNSHU_CURRENCY_MIXED, got %v", err)
	}

	// 2. conversion_as_of > as_of -> YUNSHU_INVALID_ARGUMENT.
	_, err = a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf:              "2026-11-24T09:30:00+08:00",
		ConversionAsOf:    "2026-11-24T10:30:00+08:00",
		ReportingCurrency: "CNY",
		Items: []model.FXConversionInput{
			{Ref: "e1", AmountMinor: 2000, Currency: "USD"},
		},
	})
	if mapped := app.MapError(err); mapped == nil || mapped.Code != app.CodeInvalidArgument {
		t.Fatalf("expected YUNSHU_INVALID_ARGUMENT for future conversion_as_of, got %v", err)
	}

	// 3. Explicit reporting_currency=CNY when all snapshots fresh -> complete (USD=14247, JPY=4750, CNY=500 -> sum=19497).
	completeReport, err := a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf:              "2026-11-24T09:30:00+08:00",
		ConversionAsOf:    "2026-11-24T09:30:00+08:00",
		ReportingCurrency: "CNY",
		Items: []model.FXConversionInput{
			{Ref: "e_usd", AmountMinor: 2000, Currency: "USD"},
			{Ref: "e_jpy", AmountMinor: 1000, Currency: "JPY"},
			{Ref: "e_cny", AmountMinor: 500, Currency: "CNY"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if completeReport.State != model.StateComplete || completeReport.TotalMinor == nil || *completeReport.TotalMinor != 19497 || completeReport.ConvertedCount != 3 || completeReport.UnconvertedCount != 0 {
		t.Fatalf("unexpected completeReport: %+v", completeReport)
	}
	if len(completeReport.Refs) < 2 {
		t.Fatalf("expected snapshot refs recorded, got %+v", completeReport.Refs)
	}

	// 4. Stale JPY snapshot + missing EUR snapshot -> partial, never uses stale JPY, preserves unconverted items & warnings!
	partialReport, err := a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf:              "2026-11-24T12:00:00+08:00",
		ConversionAsOf:    "2026-11-24T11:00:00+08:00", // 2h after jpyRec (>3600s stale), still <86400s for usdRec
		ReportingCurrency: "CNY",
		Items: []model.FXConversionInput{
			{Ref: "e_usd", AmountMinor: 2000, Currency: "USD"},
			{Ref: "e_jpy", AmountMinor: 1000, Currency: "JPY"},
			{Ref: "e_eur", AmountMinor: 5000, Currency: "EUR"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if partialReport.State != model.StatePartial || partialReport.TotalMinor != nil || len(partialReport.Items) != 3 || partialReport.ConvertedCount != 1 || partialReport.UnconvertedCount != 2 {
		t.Fatalf("unexpected partialReport: %+v", partialReport)
	}
	if partialReport.Items[1].TargetMinor != nil || partialReport.Items[1].Warning == nil || *partialReport.Items[1].Warning != "fx_stale:"+jpyRec.SnapshotID {
		t.Fatalf("stale item = %+v", partialReport.Items[1])
	}
	if partialReport.Items[2].TargetMinor != nil || partialReport.Items[2].Warning == nil || *partialReport.Items[2].Warning != "fx_missing:EUR/CNY" {
		t.Fatalf("missing item = %+v", partialReport.Items[2])
	}

	// 5. No implicit inversion (CNY -> USD must report fx_missing:CNY/USD and state=error when none convert).
	invReport, err := a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf:              "2026-11-24T09:30:00+08:00",
		ConversionAsOf:    "2026-11-24T09:30:00+08:00",
		ReportingCurrency: "USD",
		Items: []model.FXConversionInput{
			{Ref: "e_cny", AmountMinor: 10000, Currency: "CNY"},
			{Ref: "e_jpy", AmountMinor: 1000, Currency: "JPY"}, // also no JPY->USD triangulation via CNY!
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if invReport.State != model.StateError || invReport.TotalMinor != nil || invReport.ConvertedCount != 0 || invReport.UnconvertedCount != 2 {
		t.Fatalf("expected error state with 0 converted, got %+v", invReport)
	}

	// Verify audit chain stays completely valid.
	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid || chain.Count != 2 {
		t.Fatalf("audit chain failed after FX snapshot writes: %+v err=%v", chain, err)
	}
}

func TestListFXSnapshotsFiltersAndRejectsInvalidCurrency(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()
	empty, err := a.ListFXSnapshots(ctx, "", "")
	if err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("empty FX snapshot list = %#v err=%v", empty, err)
	}
	created, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-list-usd-cny",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "test",
		RateTimestamp:     "2026-11-29T00:00:00+08:00",
		StaleAfterSeconds: 86400,
	})
	if err != nil {
		t.Fatal(err)
	}
	all, err := a.ListFXSnapshots(ctx, "", "")
	if err != nil || len(all) != 1 || all[0].SnapshotID != created.SnapshotID {
		t.Fatalf("all snapshots = %#v err=%v", all, err)
	}
	filtered, err := a.ListFXSnapshots(ctx, "USD", "CNY")
	if err != nil || len(filtered) != 1 || filtered[0].SnapshotID != created.SnapshotID {
		t.Fatalf("filtered snapshots = %#v err=%v", filtered, err)
	}
	if _, err := a.ListFXSnapshots(ctx, "bad", ""); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("invalid currency error = %v", err)
	}
}

func TestLookupSnapshotForDateAndPerEntryBusinessDateConversion(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	// Day 1: 2026-11-05 rate 7.10 (stale after 3 days = 259200s -> expires 2026-11-08).
	rNov5, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-nov5",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           710,
		RateDen:           100,
		RateRef:           "boc:2026-11-05",
		RateTimestamp:     "2026-11-05T10:00:00+08:00",
		StaleAfterSeconds: 259200,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Day 2: 2026-11-27 rate 7.25 (fresh for 2026-11-27).
	rNov27, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-nov27",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "boc:2026-11-27",
		RateTimestamp:     "2026-11-27T10:00:00+08:00",
		StaleAfterSeconds: 86400,
	})
	if err != nil {
		t.Fatal(err)
	}

	// LookupSnapshotForDate on 2026-11-05 picks rNov5 (ignores future 2026-11-27 snapshot).
	got5, err := a.LookupSnapshotForDate(ctx, "USD", "CNY", "2026-11-05")
	if err != nil || got5 == nil || got5.SnapshotID != rNov5.SnapshotID {
		t.Fatalf("LookupSnapshotForDate(2026-11-05) = %+v err=%v", got5, err)
	}
	// LookupSnapshotForDate on 2026-11-27 picks rNov27.
	got27, err := a.LookupSnapshotForDate(ctx, "USD", "CNY", "2026-11-27")
	if err != nil || got27 == nil || got27.SnapshotID != rNov27.SnapshotID {
		t.Fatalf("LookupSnapshotForDate(2026-11-27) = %+v err=%v", got27, err)
	}
	// LookupSnapshotForDate on 2026-11-04 (before any snapshot) falls back to enabled default USD=7.20.
	got4, err := a.LookupSnapshotForDate(ctx, "USD", "CNY", "2026-11-04")
	if err != nil || got4 == nil || got4.RateNum != 720 || got4.RateDen != 100 {
		t.Fatalf("LookupSnapshotForDate(2026-11-04) = %+v err=%v, want default 720/100", got4, err)
	}
	dr4, err := a.LookupDateRate(ctx, "USD", "CNY", "2026-11-04")
	if err != nil || !dr4.Found || dr4.Stale || !dr4.IsDefault || dr4.Snapshot == nil || dr4.Snapshot.RateNum != 720 {
		t.Fatalf("LookupDateRate(2026-11-04) = %+v err=%v", dr4, err)
	}
	// Unconfigured currency CHF (no snapshot, no default rate) -> nil, nil; LookupDateRate reports fx_missing.
	gotCHF, err := a.LookupSnapshotForDate(ctx, "CHF", "CNY", "2026-11-04")
	if err != nil || gotCHF != nil {
		t.Fatalf("LookupSnapshotForDate(CHF) = %+v err=%v, want nil", gotCHF, err)
	}
	drCHF, err := a.LookupDateRate(ctx, "CHF", "CNY", "2026-11-04")
	if err != nil || drCHF.Found || drCHF.Stale || drCHF.Warning == nil || *drCHF.Warning != "fx_missing:CHF/CNY" {
		t.Fatalf("LookupDateRate(CHF) = %+v err=%v", drCHF, err)
	}
	// LookupSnapshotForDate on 2026-11-15 (rNov5 is stale by 10d > 3d) -> nil, nil; LookupDateRate reports fx_stale.
	got15, err := a.LookupSnapshotForDate(ctx, "USD", "CNY", "2026-11-15")
	if err != nil || got15 != nil {
		t.Fatalf("LookupSnapshotForDate(2026-11-15) = %+v err=%v, want nil (stale)", got15, err)
	}
	dr15, err := a.LookupDateRate(ctx, "USD", "CNY", "2026-11-15")
	if err != nil || !dr15.Found || !dr15.Stale || dr15.Snapshot == nil || dr15.Snapshot.SnapshotID != rNov5.SnapshotID {
		t.Fatalf("LookupDateRate(2026-11-15) = %+v err=%v", dr15, err)
	}

	// ConvertAmounts with per-item BusinessDate: $100 on 2026-11-05 (¥710.00) + $100 on 2026-11-27 (¥725.00) = ¥1435.00.
	report, err := a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf:              "2026-11-30T12:00:00+08:00",
		ConversionAsOf:    "2026-11-30T12:00:00+08:00",
		ReportingCurrency: "CNY",
		Items: []model.FXConversionInput{
			{Ref: "e_nov5", AmountMinor: 10000, Currency: "USD", BusinessDate: "2026-11-05"},
			{Ref: "e_nov27", AmountMinor: 10000, Currency: "USD", BusinessDate: "2026-11-27"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if report.State != model.StateComplete || report.TotalMinor == nil || *report.TotalMinor != 143500 {
		t.Fatalf("per-date ConvertAmounts = %+v, want 143500", report)
	}
	if *report.Items[0].TargetMinor != 71000 || *report.Items[0].SnapshotID != rNov5.SnapshotID ||
		*report.Items[1].TargetMinor != 72500 || *report.Items[1].SnapshotID != rNov27.SnapshotID {
		t.Fatalf("per-date ConvertAmounts items = %+v", report.Items)
	}
}

func TestDefaultFXRatesCRUDConversionAndAuditChain(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	// 1. Seeded 8 default rates exist out of the box.
	rates, err := a.ListDefaultFXRates(ctx)
	if err != nil || len(rates) != 8 {
		t.Fatalf("ListDefaultFXRates = len %d err=%v, want 8", len(rates), err)
	}

	// 2. ConvertAmounts with UseDefaultRates converts $99 USD -> ¥712.80 (71280 minor) via 720/100.
	rep1, err := a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf:              "2026-11-24T10:00:00+08:00",
		ConversionAsOf:    "2026-11-24T10:00:00+08:00",
		ReportingCurrency: "CNY",
		UseDefaultRates:   true,
		Items:             []model.FXConversionInput{{Ref: "google-one", AmountMinor: 9900, Currency: "USD"}},
	})
	if err != nil || rep1.State != model.StateComplete || rep1.TotalMinor == nil || *rep1.TotalMinor != 71280 || !rep1.Items[0].IsDefault {
		t.Fatalf("default ConvertAmounts = %+v err=%v, want 71280", rep1, err)
	}

	// 3. Upsert USD -> 730/100 immediately yields ¥722.70 (72270 minor).
	updated, err := a.UpsertDefaultFXRate(ctx, app.FXDefaultRateUpsertRequest{
		BaseCurrency: "USD",
		RateNum:      730,
		RateDen:      100,
	})
	if err != nil || updated.RateNum != 730 || updated.RateDen != 100 || !updated.Enabled {
		t.Fatalf("UpsertDefaultFXRate = %+v err=%v", updated, err)
	}
	rep2, err := a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf:              "2026-11-24T10:00:00+08:00",
		ConversionAsOf:    "2026-11-24T10:00:00+08:00",
		ReportingCurrency: "CNY",
		UseDefaultRates:   true,
		Items:             []model.FXConversionInput{{Ref: "google-one", AmountMinor: 9900, Currency: "USD"}},
	})
	if err != nil || rep2.State != model.StateComplete || rep2.TotalMinor == nil || *rep2.TotalMinor != 72270 {
		t.Fatalf("updated ConvertAmounts = %+v err=%v, want 72270", rep2, err)
	}

	// 4. Disable USD -> falls back to fx_missing:USD/CNY.
	disabled, err := a.SetDefaultFXRateEnabled(ctx, "USD", false)
	if err != nil || disabled.Enabled {
		t.Fatalf("SetDefaultFXRateEnabled(false) = %+v err=%v", disabled, err)
	}
	rep3, err := a.ConvertAmounts(ctx, app.FXConvertRequest{
		AsOf:              "2026-11-24T10:00:00+08:00",
		ConversionAsOf:    "2026-11-24T10:00:00+08:00",
		ReportingCurrency: "CNY",
		UseDefaultRates:   true,
		Items:             []model.FXConversionInput{{Ref: "google-one", AmountMinor: 9900, Currency: "USD"}},
	})
	if err != nil || rep3.State != model.StateError || rep3.UnconvertedCount != 1 {
		t.Fatalf("disabled ConvertAmounts = %+v err=%v, want error/unconverted", rep3, err)
	}

	// 5. Validation guards: CNY rejected, non-positive ratio rejected, unknown currency toggle -> CodeNotFound.
	if _, err := a.UpsertDefaultFXRate(ctx, app.FXDefaultRateUpsertRequest{BaseCurrency: "CNY", RateNum: 100, RateDen: 100}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument for CNY, got %v", err)
	}
	if _, err := a.UpsertDefaultFXRate(ctx, app.FXDefaultRateUpsertRequest{BaseCurrency: "USD", RateNum: 0, RateDen: 100}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected CodeInvalidArgument for rate_num=0, got %v", err)
	}
	if _, err := a.SetDefaultFXRateEnabled(ctx, "CHF", false); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("expected CodeNotFound for unconfigured CHF toggle, got %v", err)
	}

	// 6. Audit chain remains completely valid after upsert & toggle events.
	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid || chain.Count != 2 {
		t.Fatalf("audit chain after default FX ops = %+v err=%v", chain, err)
	}
}
