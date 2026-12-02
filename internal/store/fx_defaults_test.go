package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"yunshu/internal/model"
)

func TestDefaultFXRatesSeedCRUDDatasetAndArchive(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "fx-defaults.db")
	s, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	// 1. Verify all 8 seeded default rates.
	wantSeed := map[string][2]int64{
		"USD": {720, 100},
		"HKD": {92, 100},
		"EUR": {780, 100},
		"GBP": {910, 100},
		"JPY": {48, 1000},
		"SGD": {535, 100},
		"AUD": {470, 100},
		"CAD": {520, 100},
	}
	var listed []model.FXDefaultRate
	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		listed, err = ListDefaultFXRatesTx(ctx, tx)
		return err
	}); err != nil {
		t.Fatalf("ListDefaultFXRatesTx: %v", err)
	}
	if len(listed) != len(wantSeed) {
		t.Fatalf("seeded default FX count = %d, want %d: %+v", len(listed), len(wantSeed), listed)
	}
	for _, r := range listed {
		want, ok := wantSeed[r.BaseCurrency]
		if !ok || r.QuoteCurrency != "CNY" || r.RateNum != want[0] || r.RateDen != want[1] || !r.Enabled {
			t.Fatalf("unexpected seeded default rate: %+v", r)
		}
	}

	// 2. Verify FindEnabledDefaultFXRateTx, UpsertDefaultFXRateTx, SetDefaultFXRateEnabledTx.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		usd, err := FindEnabledDefaultFXRateTx(ctx, tx, "USD")
		if err != nil || usd == nil || usd.RateNum != 720 || usd.RateDen != 100 {
			t.Fatalf("FindEnabledDefaultFXRateTx(USD) = %+v err=%v", usd, err)
		}
		if _, err := SetDefaultFXRateEnabledTx(ctx, tx, "USD", false, "2026-11-24T10:00:00+08:00"); err != nil {
			return err
		}
		if got, err := FindEnabledDefaultFXRateTx(ctx, tx, "USD"); err != nil || got != nil {
			t.Fatalf("expected nil for disabled USD, got %+v err=%v", got, err)
		}
		if _, err := SetDefaultFXRateEnabledTx(ctx, tx, "CHF", false, "2026-11-24T10:00:00+08:00"); !errors.Is(err, sql.ErrNoRows) {
			t.Fatalf("expected sql.ErrNoRows for missing CHF, got %v", err)
		}
		up, err := UpsertDefaultFXRateTx(ctx, tx, model.FXDefaultRate{
			BaseCurrency:  "USD",
			QuoteCurrency: "CNY",
			RateNum:       730,
			RateDen:       100,
			Enabled:       true,
			UpdatedAt:     "2026-11-24T10:05:00+08:00",
		})
		if err != nil || up.RateNum != 730 || !up.Enabled {
			t.Fatalf("UpsertDefaultFXRateTx = %+v err=%v", up, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// 3. Verify Store.Dataset(asOf) uses enabled default fixed rate for unsettled USD ($99 -> 72270 minor at 7.30).
	asOf := time.Date(2026, 11, 24, 15, 0, 0, 0, model.Shanghai)
	occ := time.Date(2026, 11, 20, 12, 0, 0, 0, model.Shanghai)
	catSub := "cat_subscription"
	covStart, covEnd := "2026-11-01", "2026-11-30"
	if err := s.Seed(model.LedgerSeed{
		At: asOf,
		Accounts: map[string]model.Account{
			"acct_usd": {AccountID: "acct_usd", Name: "USD Card", AccountType: "card", Currency: "USD", Status: "active"},
		},
		Categories: []model.Category{{CategoryID: catSub, Name: "订阅", Kind: "expense", Status: "active"}},
		Sources: []model.Source{
			{SourceID: "src_usd", Name: "USD CSV", SourceType: "csv", CoverageStart: &covStart, CoverageEnd: &covEnd, Status: "active"},
		},
		Entries: []model.LedgerEntry{
			{
				EntryID: "led_google_one", OccurredAt: occ.Format(time.RFC3339), BusinessDate: "2026-11-20",
				OccurredAtEpochMS: occ.UnixMilli(), AmountMinor: 9900, Currency: "USD", Direction: "expense",
				AccountID: "acct_usd", CategoryID: &catSub, Status: "confirmed", ConfirmedAt: strPtr(occ.Format(time.RFC3339)),
				DedupeKey: "usd-google-one", ImportBatchID: strPtr("imp_usd_1"), LineageID: "lin_usd_1",
				Revision: 1, SourceRefs: []string{"src_usd"},
			},
		},
	}); err != nil {
		t.Fatalf("Seed USD entry: %v", err)
	}

	ds1, err := s.Dataset(asOf)
	if err != nil {
		t.Fatal(err)
	}
	today1 := ds1.ContractToday()
	if today1.State == model.StateError || today1.Data == nil || today1.Data.Mtd.TotalMinor == nil || *today1.Data.Mtd.TotalMinor != 72270 {
		t.Fatalf("Dataset ContractToday with USD=7.30 = %+v, want 72270", today1)
	}

	// Disable USD -> Dataset ContractToday fails closed with YUNSHU_CURRENCY_MIXED.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := SetDefaultFXRateEnabledTx(ctx, tx, "USD", false, "2026-11-24T11:00:00+08:00")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	ds2, err := s.Dataset(asOf)
	if err != nil {
		t.Fatal(err)
	}
	today2 := ds2.ContractToday()
	if today2.State != model.StateError || today2.Error == nil || today2.Error.Code != model.CodeCurrencyMixed {
		t.Fatalf("Dataset ContractToday with disabled USD = %+v, want YUNSHU_CURRENCY_MIXED", today2)
	}

	// 4. Verify archive export / verify / restore includes fx_default_rates in RowCounts and preserves state.
	archDir := DefaultArchiveDir(dbPath)
	m, err := s.ExportArchiveBundle(ctx, archDir)
	if err != nil {
		t.Fatalf("ExportArchiveBundle: %v", err)
	}
	if m.RowCounts["fx_default_rates"] != 8 {
		t.Fatalf("archive manifest fx_default_rates row count = %d, want 8", m.RowCounts["fx_default_rates"])
	}
	rep, err := VerifyArchiveBundle(ctx, m.Path)
	if err != nil || !rep.OK || rep.RowCounts["fx_default_rates"] != 8 {
		t.Fatalf("VerifyArchiveBundle = %+v err=%v", rep, err)
	}
	// Mutate live DB (re-enable USD=7.50), then restore archive and verify USD=7.30 disabled is restored.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := UpsertDefaultFXRateTx(ctx, tx, model.FXDefaultRate{
			BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: 750, RateDen: 100, Enabled: true, UpdatedAt: "2026-11-24T12:00:00+08:00",
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RestoreArchiveBundle(ctx, m.Path); err != nil {
		t.Fatalf("RestoreArchiveBundle: %v", err)
	}
	var restoredUSD *model.FXDefaultRate
	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		restoredUSD, err = GetDefaultFXRateTx(ctx, tx, "USD")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if restoredUSD == nil || restoredUSD.RateNum != 730 || restoredUSD.Enabled {
		t.Fatalf("restored USD default rate = %+v, want 730/100 disabled", restoredUSD)
	}
}

func strPtr(s string) *string { return &s }
