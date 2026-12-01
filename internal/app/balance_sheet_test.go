package app_test

import (
	"context"
	"testing"

	"yunshu/internal/app"
)

func TestAppBalanceSheetCRUDFXAndAnalytics(t *testing.T) {
	ctx := context.Background()
	a, _ := openTestApp(t)

	// 1. Empty real snapshot returns empty slices + complete health metrics.
	emptySnap, err := a.BuildBalanceSheetSnapshot(ctx)
	if err != nil {
		t.Fatalf("empty BuildBalanceSheetSnapshot: %v", err)
	}
	if len(emptySnap.Assets) != 0 || len(emptySnap.Liabilities) != 0 || len(emptySnap.NetWorthSeries) != 0 {
		t.Fatalf("expected empty slices on fresh store, got assets=%d liab=%d series=%d",
			len(emptySnap.Assets), len(emptySnap.Liabilities), len(emptySnap.NetWorthSeries))
	}
	if len(emptySnap.Health) != 1 || emptySnap.Health[0].Key != "now" || emptySnap.Health[0].Metrics.Worst != "green" {
		t.Fatalf("expected complete health point on empty store, got %+v", emptySnap.Health)
	}

	// 2. Record confirmed USD/CNY FX snapshot (7.25) effective before 2026-11-01 and at 2026-11-24.
	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-bs-usd-1",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "manual:usd_cny",
		RateTimestamp:     "2026-11-01T09:00:00+08:00",
		StaleAfterSeconds: 60 * 86400,
	}); err != nil {
		t.Fatalf("RecordFXSnapshot: %v", err)
	}

	// 3. Create CNY cash asset (without account_id -> auto-resolves default account) & USD equity asset.
	cashRes, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "ast-create-cash",
		Name:             "招行活期",
		AssetClass:       "cash",
		MarketValueMinor: 5000000, // 50,000.00 CNY
		Currency:         "CNY",
		ValuationAt:      "2026-11-01",
		ValuationSource:  "statement",
		Note:             "初始备用金",
	})
	if err != nil {
		t.Fatalf("CreateAsset cash: %v", err)
	}
	// Replay with same idempotency key returns identical result without creating duplicate.
	cashReplay, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "ast-create-cash",
		Name:             "招行活期",
		AssetClass:       "cash",
		MarketValueMinor: 5000000,
		Currency:         "CNY",
		ValuationAt:      "2026-11-01",
		ValuationSource:  "statement",
		Note:             "初始备用金",
	})
	if err != nil || !cashReplay.IdempotentReplay || cashReplay.Asset.AssetID != cashRes.Asset.AssetID {
		t.Fatalf("idempotent replay failed: %+v err=%v", cashReplay, err)
	}

	usdRes, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		Name:             "美股指数 ETF",
		AssetClass:       "equity",
		MarketValueMinor: 1000000, // $10,000.00 -> 72,500.00 CNY = 7,250,000 minor
		Currency:         "USD",
		ValuationAt:      "2026-11-01",
		ValuationSource:  "market",
	})
	if err != nil {
		t.Fatalf("CreateAsset USD: %v", err)
	}
	if usdRes.Asset.MarketValueMinor != 7250000 || usdRes.Asset.OriginalValueMinor == nil || *usdRes.Asset.OriginalValueMinor != 1000000 {
		t.Fatalf("USD asset FX conversion mismatch: %+v", usdRes.Asset)
	}

	// 4. Record second valuation check-in on 2026-11-24 for USD asset ($11,000.00 -> 79,750.00 CNY = 7,975,000 minor).
	checkin, err := a.RecordValuationCheckin(ctx, app.ValuationCheckinRequest{
		AssetID:          usdRes.Asset.AssetID,
		MarketValueMinor: 1100000,
		ValuationAt:      "2026-11-24",
		ValuationSource:  "manual_checkin",
		Note:             "月底盘点上调",
	})
	if err != nil {
		t.Fatalf("RecordValuationCheckin: %v", err)
	}
	if checkin.Asset.MarketValueMinor != 7975000 || checkin.ValuationID == "" {
		t.Fatalf("unexpected checkin result: %+v", checkin)
	}

	hist, err := a.ListValuationHistory(ctx, usdRes.Asset.AssetID)
	if err != nil || len(hist) != 2 || hist[0].Note != "月底盘点上调" {
		t.Fatalf("ListValuationHistory=%+v err=%v", hist, err)
	}

	// 5. Create an HKD asset WITHOUT an HKD/CNY FX snapshot to verify unconverted foreign assets are never coerced to CNY.
	hkdRes, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		Name:             "港股账户",
		AssetClass:       "equity",
		MarketValueMinor: 200000,
		Currency:         "HKD",
		ValuationAt:      "2026-11-24",
	})
	if err != nil {
		t.Fatalf("CreateAsset HKD: %v", err)
	}

	// 6. Create liability (10,000.00 CNY = 1,000,000 minor) + unlinked liability.
	bal := int64(1000000)
	liabRes, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		Name:         "招行信用卡",
		Type:         "credit_card",
		LinkStatus:   "manual",
		BalanceMinor: &bal,
		Note:         "日常消费",
	})
	if err != nil {
		t.Fatalf("CreateLiability: %v", err)
	}
	if _, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		Name:       "未接入分期",
		Type:       "bnpl",
		LinkStatus: "unlinked",
	}); err != nil {
		t.Fatalf("CreateLiability unlinked: %v", err)
	}

	// 7. Snapshot reflects CNY + converted USD + excluded missing-FX HKD + liabilities + NetWorthSeries + WealthBridge.
	snap, err := a.BuildBalanceSheetSnapshot(ctx)
	if err != nil {
		t.Fatalf("BuildBalanceSheetSnapshot: %v", err)
	}
	wantAssets := int64(5000000 + 7975000)
	wantLiab := int64(1000000)
	if snap.Health[0].Metrics.AssetsMinor != wantAssets || snap.Health[0].Metrics.LiabilitiesMinor != wantLiab {
		t.Fatalf("metrics assets=%d liab=%d, want %d/%d", snap.Health[0].Metrics.AssetsMinor, snap.Health[0].Metrics.LiabilitiesMinor, wantAssets, wantLiab)
	}
	if snap.Health[0].Metrics.NetWorthMinor != wantAssets-wantLiab {
		t.Fatalf("net worth=%d, want %d", snap.Health[0].Metrics.NetWorthMinor, wantAssets-wantLiab)
	}
	if len(snap.NetWorthSeries) != 2 {
		t.Fatalf("expected 2 series points (2026-11-01, 2026-11-24), got %d: %+v", len(snap.NetWorthSeries), snap.NetWorthSeries)
	}
	if len(snap.CurrencyExposure) != 3 {
		t.Fatalf("expected 3 currency exposures (CNY, HKD, USD), got %+v", snap.CurrencyExposure)
	}
	if snap.WealthBridge == nil || snap.WealthBridge.DeltaMinor != 725000 {
		t.Fatalf("expected WealthBridge delta 725000, got %+v", snap.WealthBridge)
	}

	// 8. Update & archive assets/liabilities + verify audit chain integrity.
	newName := "招行活期（主）"
	if _, err := a.UpdateAsset(ctx, app.AssetUpdateRequest{AssetID: cashRes.Asset.AssetID, Name: &newName}); err != nil {
		t.Fatalf("UpdateAsset: %v", err)
	}
	newLiabBal := int64(800000)
	if _, err := a.UpdateLiability(ctx, app.LiabilityUpdateRequest{LiabilityID: liabRes.Liability.LiabilityID, BalanceMinor: &newLiabBal}); err != nil {
		t.Fatalf("UpdateLiability: %v", err)
	}
	if _, err := a.ArchiveAsset(ctx, hkdRes.Asset.AssetID); err != nil {
		t.Fatalf("ArchiveAsset: %v", err)
	}
	if _, err := a.ArchiveLiability(ctx, liabRes.Liability.LiabilityID); err != nil {
		t.Fatalf("ArchiveLiability: %v", err)
	}

	// Negative validation checks.
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{Name: "", AssetClass: "cash", MarketValueMinor: 100}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument for blank name, got %v", err)
	}
	if _, err := a.RecordValuationCheckin(ctx, app.ValuationCheckinRequest{AssetID: hkdRes.Asset.AssetID, MarketValueMinor: 100}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument for archived asset valuation, got %v", err)
	}

	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid {
		t.Fatalf("VerifyAuditChain failed: %+v err=%v", chain, err)
	}
}
