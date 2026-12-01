package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"
)

func TestBalanceSheetStoreCRUDAndValuationHistory(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	var acctID string
	err := s.WithTx(ctx, func(tx *sql.Tx) error {
		var err error
		acctID, err = EnsureDefaultAssetAccountTx(ctx, tx, "CNY")
		if err != nil {
			return err
		}
		mv := int64(500000)
		valAt := "2026-11-01"
		err = InsertAssetRowTx(ctx, tx, AssetRow{
			AssetID:          "ast_store_1",
			AssetType:        "cash",
			AccountID:        acctID,
			AssetClass:       "cash",
			MarketValueMinor: &mv,
			Currency:         "CNY",
			ValuationStatus:  "observed",
			ValuationAt:      &valAt,
			Name:             "招行活期",
			Liquidity:        "T+0",
			ValuationSource:  "statement",
			Note:             "测试账户",
		})
		if err != nil {
			return err
		}
		cny := int64(500000)
		if err := InsertValuationHistoryTx(ctx, tx, ValuationHistoryRow{
			ValuationID:        "val_store_1",
			AssetID:            "ast_store_1",
			MarketValueMinor:   500000,
			Currency:           "CNY",
			CNYEquivalentMinor: &cny,
			ValuationAt:        "2026-11-01",
			ValuationSource:    "statement",
			Note:               "初始余额",
			RecordedAt:         "2026-11-01T10:00:00+08:00",
		}); err != nil {
			return err
		}
		bal := int64(120000)
		return InsertLiabilityRowTx(ctx, tx, LiabilityRow{
			LiabilityID:    "lia_store_1",
			AccountID:      &acctID,
			LiabilityType:  "credit_card",
			PrincipalMinor: &bal,
			UnbilledKnown:  false,
			Currency:       "CNY",
			LinkStatus:     "manual",
			Name:           "测试信用卡",
			ShortTermMinor: &bal,
			Note:           "每月还款",
		})
	})
	if err != nil {
		t.Fatalf("insert balance sheet rows: %v", err)
	}
	if acctID == "" {
		t.Fatal("expected non-empty default account ID")
	}

	// Verify read + archive excludes archived rows.
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		assets, err := ListActiveAssetRowsTx(ctx, tx)
		if err != nil || len(assets) != 1 || assets[0].Name != "招行活期" {
			t.Fatalf("ListActiveAssetRowsTx=%+v err=%v", assets, err)
		}
		liabs, err := ListActiveLiabilityRowsTx(ctx, tx)
		if err != nil || len(liabs) != 1 || liabs[0].Name != "测试信用卡" {
			t.Fatalf("ListActiveLiabilityRowsTx=%+v err=%v", liabs, err)
		}
		hist, err := ListValuationHistoryTx(ctx, tx, "ast_store_1")
		if err != nil || len(hist) != 1 || hist[0].ValuationID != "val_store_1" {
			t.Fatalf("ListValuationHistoryTx=%+v err=%v", hist, err)
		}
		if err := ArchiveAssetRowTx(ctx, tx, "ast_store_1", "2026-11-21T15:00:00+08:00"); err != nil {
			return err
		}
		if err := ArchiveLiabilityRowTx(ctx, tx, "lia_store_1", "2026-11-21T15:00:00+08:00"); err != nil {
			return err
		}
		assetsAfter, err := ListActiveAssetRowsTx(ctx, tx)
		if err != nil || len(assetsAfter) != 0 {
			t.Fatalf("expected 0 active assets after archive, got %+v (%v)", assetsAfter, err)
		}
		liabsAfter, err := ListActiveLiabilityRowsTx(ctx, tx)
		if err != nil || len(liabsAfter) != 0 {
			t.Fatalf("expected 0 active liabilities after archive, got %+v (%v)", liabsAfter, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// Verify append-only protection on asset_valuation_history.
	if _, err := s.db.Exec(`UPDATE asset_valuation_history SET note='tamper' WHERE valuation_id='val_store_1'`); err == nil || !strings.Contains(err.Error(), "append-only") {
		t.Fatalf("expected append-only update abort, got %v", err)
	}
	if _, err := s.db.Exec(`DELETE FROM asset_valuation_history WHERE valuation_id='val_store_1'`); err == nil || !strings.Contains(err.Error(), "append-only") {
		t.Fatalf("expected append-only delete abort, got %v", err)
	}
}
