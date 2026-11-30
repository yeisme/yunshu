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
