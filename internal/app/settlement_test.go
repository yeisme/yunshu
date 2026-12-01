package app_test

import (
	"context"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func strPtr(s string) *string { return &s }

func TestRecordEntryWithInlineSettlementAndReportsCNY(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// 1. Atomic RecordEntry + actual_billed settlement ($99.00 USD -> ¥718.24 CNY).
	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "stl-rec-1",
		OccurredAt:     "2026-11-24T10:00:00+08:00",
		AmountMinor:    9900,
		Currency:       "USD",
		Direction:      "expense",
		MerchantName:   strPtr("OpenAI"),
		Settlement: &app.EntrySettlementInput{
			SettlementMode:        "actual_billed",
			SettlementCurrency:    "CNY",
			SettlementAmountMinor: 71824,
			SettlementDate:        "2026-11-24",
			RateRef:               strPtr("cmb-visa-20261124"),
			SourceRef:             strPtr("stmt-row-99"),
		},
	})
	if err != nil {
		t.Fatalf("RecordEntry with settlement failed: %v", err)
	}
	// Original entry amount/currency remain immutable; settlement projection carries CNY.
	if rec.Entry.AmountMinor != 9900 || rec.Entry.Currency != "USD" {
		t.Fatalf("original entry mutated: %+v", rec.Entry)
	}
	if rec.Entry.SettlementCurrency == nil || *rec.Entry.SettlementCurrency != "CNY" ||
		rec.Entry.SettlementAmountMinor == nil || *rec.Entry.SettlementAmountMinor != 71824 ||
		rec.Entry.EffectiveRateNum == nil || *rec.Entry.EffectiveRateNum != 17956 ||
		rec.Entry.EffectiveRateDen == nil || *rec.Entry.EffectiveRateDen != 2475 {
		t.Fatalf("unexpected settlement projection on WriteResult: %+v", rec.Entry)
	}

	// Confirm the entry so reports & Dataset include it.
	if _, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{
		IdempotencyKey: "stl-rec-1-confirm",
	}); err != nil {
		t.Fatal(err)
	}

	// Dataset Today / MonthSpend / Categories / Trends include settled USD as ¥718.24 CNY.
	ds, err := s.Dataset(fixedClock)
	if err != nil {
		t.Fatal(err)
	}
	today := ds.ContractToday()
	if today.State == model.StateError || today.Data == nil || today.Data.Mtd.TotalMinor == nil || *today.Data.Mtd.TotalMinor != 71824 {
		t.Fatalf("ContractToday with settled USD = %+v, want 71824", today)
	}

	// DailyCheck & MonthlyReview legacy CNY reports accept settled USD without YUNSHU_CURRENCY_MIXED.
	daily, err := a.GenerateReport(ctx, app.ReportQuery{Report: "daily_check", Period: "2026-11-24"})
	if err != nil {
		t.Fatalf("daily_check report error: %v", err)
	}
	if daily.ConfirmedExpense == nil || *daily.ConfirmedExpense != 71824 {
		t.Fatalf("daily_check ConfirmedExpense = %v, want 71824", daily.ConfirmedExpense)
	}
	monthly, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11"})
	if err != nil {
		t.Fatalf("monthly_review report error: %v", err)
	}
	if monthly.ConfirmedExpense == nil || *monthly.ConfirmedExpense != 71824 {
		t.Fatalf("monthly_review ConfirmedExpense = %v, want 71824", monthly.ConfirmedExpense)
	}

	// QueryEntries exposes active settlement on EntrySnapshot.
	qr, err := a.QueryEntries(ctx, app.EntryQuery{Status: "confirmed"})
	if err != nil || len(qr.Items) != 1 || qr.Items[0].SettlementAmountMinor == nil || *qr.Items[0].SettlementAmountMinor != 71824 {
		t.Fatalf("QueryEntries = %+v, err=%v", qr, err)
	}

	// Invalid inline settlement rolls back the entire RecordEntry atomically.
	beforeCount := countQuery(t, s, `SELECT count(*) FROM ledger_entries`)
	if _, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "stl-rec-bad",
		OccurredAt:     "2026-11-24T11:00:00+08:00",
		AmountMinor:    5000,
		Currency:       "USD",
		Settlement: &app.EntrySettlementInput{
			SettlementMode:     "fx_snapshot",
			SettlementCurrency: "CNY",
			// No snapshot exists for 2026-11-24 -> rollback!
		},
	}); app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("expected CodeNotFound rollback, got %v", err)
	}
	if afterCount := countQuery(t, s, `SELECT count(*) FROM ledger_entries`); afterCount != beforeCount {
		t.Fatalf("failed inline settlement leaked entry row: before=%d after=%d", beforeCount, afterCount)
	}
}

func TestRecordEntrySettlementSupersedeAndFXModes(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Record an unsettled USD entry ($20.00 on 2026-11-05) and confirm it.
	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "stl-entry-usd",
		OccurredAt:     "2026-11-05T14:00:00+08:00",
		AmountMinor:    2000,
		Currency:       "USD",
		Direction:      "expense",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{IdempotencyKey: "stl-entry-usd-cfm"}); err != nil {
		t.Fatal(err)
	}

	// Unsettled foreign entry still fails closed with YUNSHU_CURRENCY_MIXED.
	if _, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11"}); app.ErrorCode(err) != app.CodeCurrencyMixed {
		t.Fatalf("expected YUNSHU_CURRENCY_MIXED for unsettled USD, got %v", err)
	}

	// 1. Settle via fx_snapshot with inline RateNum/RateDen (7.1234 -> 14247).
	r1, err := a.RecordEntrySettlement(ctx, rec.EntryID, app.EntrySettlementWriteRequest{
		IdempotencyKey: "stl-1",
		Reason:         "首版按当日汇率折算",
		EntrySettlementInput: app.EntrySettlementInput{
			SettlementMode:     "fx_snapshot",
			SettlementCurrency: "CNY",
			SettlementDate:     "2026-11-05",
			RateNum:            71234,
			RateDen:            10000,
			RateRef:            strPtr("boc:2026-11-05"),
		},
	})
	if err != nil {
		t.Fatalf("RecordEntrySettlement inline fx_snapshot failed: %v", err)
	}
	if r1.Settlement.SettlementAmountMinor != 14247 || r1.Snapshot == nil || r1.Settlement.FXSnapshotID == nil ||
		r1.Settlement.EffectiveRateNum != 35617 || r1.Settlement.EffectiveRateDen != 5000 {
		t.Fatalf("unexpected fx_snapshot settlement result: %+v", r1)
	}

	// Idempotent replay returns same receipt without creating a duplicate row.
	r1Replay, err := a.RecordEntrySettlement(ctx, rec.EntryID, app.EntrySettlementWriteRequest{
		IdempotencyKey: "stl-1",
		Reason:         "首版按当日汇率折算",
		EntrySettlementInput: app.EntrySettlementInput{
			SettlementMode:     "fx_snapshot",
			SettlementCurrency: "CNY",
			SettlementDate:     "2026-11-05",
			RateNum:            71234,
			RateDen:            10000,
			RateRef:            strPtr("boc:2026-11-05"),
		},
	})
	if err != nil || !r1Replay.IdempotentReplay || r1Replay.SettlementID != r1.SettlementID {
		t.Fatalf("expected idempotent replay, got %+v err=%v", r1Replay, err)
	}
	// Conflict with same key + different payload is rejected.
	if _, err := a.RecordEntrySettlement(ctx, rec.EntryID, app.EntrySettlementWriteRequest{
		IdempotencyKey: "stl-1",
		EntrySettlementInput: app.EntrySettlementInput{
			SettlementMode:        "actual_billed",
			SettlementCurrency:    "CNY",
			SettlementAmountMinor: 14500,
		},
	}); app.ErrorCode(err) != app.CodeIdempotencyConflict {
		t.Fatalf("expected CodeIdempotencyConflict, got %v", err)
	}

	// 2. Supersede with actual_billed (¥145.00 = 14500 fen).
	r2, err := a.RecordEntrySettlement(ctx, rec.EntryID, app.EntrySettlementWriteRequest{
		IdempotencyKey: "stl-2",
		Reason:         "银行账单入账实扣",
		EntrySettlementInput: app.EntrySettlementInput{
			SettlementMode:        "actual_billed",
			SettlementCurrency:    "CNY",
			SettlementAmountMinor: 14500,
			SettlementDate:        "2026-11-07",
			RateRef:               strPtr("cmb-stmt-1107"),
		},
	})
	if err != nil {
		t.Fatalf("supersede settlement failed: %v", err)
	}
	if r2.BeforeHash == "" || r2.Settlement.SettlementAmountMinor != 14500 || r2.Settlement.EffectiveRateNum != 29 || r2.Settlement.EffectiveRateDen != 4 {
		t.Fatalf("unexpected superseded settlement receipt: %+v", r2)
	}

	// History retains both records with superseded_by linkage.
	history, err := a.ListEntrySettlements(ctx, rec.EntryID)
	if err != nil || len(history) != 2 {
		t.Fatalf("ListEntrySettlements = %+v err=%v", history, err)
	}
	if history[0].SettlementID != r2.SettlementID || history[0].SupersededAt != nil ||
		history[1].SettlementID != r1.SettlementID || history[1].SupersededBy == nil || *history[1].SupersededBy != r2.SettlementID {
		t.Fatalf("unexpected settlement history chain: %+v", history)
	}

	// GetEntry and monthly_review reflect the new active amount (14500).
	snap, err := a.GetEntry(ctx, rec.EntryID)
	if err != nil || snap.SettlementAmountMinor == nil || *snap.SettlementAmountMinor != 14500 {
		t.Fatalf("GetEntry settlement = %+v err=%v", snap, err)
	}
	monthly, err := a.GenerateReport(ctx, app.ReportQuery{Report: "monthly_review", Period: "2026-11"})
	if err != nil || monthly.ConfirmedExpense == nil || *monthly.ConfirmedExpense != 14500 {
		t.Fatalf("monthly_review = %+v err=%v", monthly, err)
	}

	// 3. Record second entry and test fx_snapshot auto-lookup by BusinessDate (picks the inline 2026-11-05 snapshot!).
	rec2, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "stl-entry-usd-2",
		OccurredAt:     "2026-11-05T18:00:00+08:00",
		AmountMinor:    1000,
		Currency:       "USD",
		Direction:      "expense",
		Settlement: &app.EntrySettlementInput{
			SettlementMode:     "fx_snapshot",
			SettlementCurrency: "CNY",
			BusinessDate:       "2026-11-05",
		},
	})
	if err != nil {
		t.Fatalf("auto-lookup fx_snapshot RecordEntry failed: %v", err)
	}
	if rec2.Entry.FXSnapshotID == nil || *rec2.Entry.FXSnapshotID != r1.Snapshot.SnapshotID || *rec2.Entry.SettlementAmountMinor != 7123 {
		t.Fatalf("auto-lookup settlement mismatch: %+v", rec2.Entry)
	}

	// Audit chain must stay 100% valid across all settlement & inline snapshot writes.
	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid {
		t.Fatalf("audit chain broken: %+v err=%v", chain, err)
	}
	if n := countQuery(t, s, `SELECT count(*) FROM entry_settlement WHERE entry_id = ? AND superseded_at IS NULL`, rec.EntryID); n != 1 {
		t.Fatalf("active settlement count = %d, want 1", n)
	}
}
