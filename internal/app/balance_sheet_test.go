package app_test

import (
	"context"
	"database/sql"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/planning"
	"yunshu/internal/store"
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

	// 5. Disable HKD default fixed rate and create an HKD asset WITHOUT an HKD/CNY FX snapshot
	// to verify unconverted foreign assets are never coerced to CNY.
	if _, err := a.SetDefaultFXRateEnabled(ctx, "HKD", false); err != nil {
		t.Fatalf("disable HKD default rate: %v", err)
	}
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

func TestBalanceSheetHardeningMultiCurrencyNullAssetClassUpdateLiabilityAndActors(t *testing.T) {
	ctx := context.Background()
	a, st := openTestApp(t)

	// 1. Legacy NULL asset_class rows map safely according to asset_type so UpdateAsset never hits CHECK constraint.
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		acctID, err := store.EnsureDefaultAssetAccountTx(ctx, tx, "CNY")
		if err != nil {
			return err
		}
		for _, tc := range []struct {
			id  string
			typ string
		}{
			{"ast_legacy_sec", "security"},
			{"ast_legacy_prop", "property"},
			{"ast_legacy_cash", "cash"},
			{"ast_legacy_other", "other"},
		} {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO assets(asset_id, asset_type, account_id, asset_class, market_value_minor, currency, valuation_status, name)
				VALUES (?, ?, ?, NULL, 10000, 'CNY', 'observed', ?)`,
				tc.id, tc.typ, acctID, tc.id); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("seed legacy NULL asset_class: %v", err)
	}

	wantClass := map[string]string{
		"ast_legacy_sec":   "mixed",
		"ast_legacy_prop":  "self_use",
		"ast_legacy_cash":  "cash",
		"ast_legacy_other": "cash",
	}
	for id, want := range wantClass {
		newNote := "updated-ok"
		res, err := a.UpdateAsset(ctx, app.AssetUpdateRequest{AssetID: id, Note: &newNote})
		if err != nil {
			t.Fatalf("UpdateAsset(%s) failed on legacy NULL asset_class: %v", id, err)
		}
		if res.Asset.AssetClass != want || res.Asset.AssetType == "" || res.Asset.AccountID == "" {
			t.Fatalf("UpdateAsset(%s) got %+v, want asset_class=%s", id, res.Asset, want)
		}
	}

	// 2. FX snapshot for USD/CNY = 7.25 (fixedClock is 2026-11-24).
	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-mc-usd",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "manual:usd",
		RateTimestamp:     "2026-11-24T09:00:00+08:00",
		StaleAfterSeconds: 30 * 86400,
	}); err != nil {
		t.Fatalf("RecordFXSnapshot: %v", err)
	}

	// Foreign asset WITH FX: CostMinor converted to CNY, OriginalCostMinor preserved, AssetType & AccountID set.
	usdCost := int64(80000) // $800.00 -> 5800.00 CNY = 580000
	usdAsset, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		Name:             "美股持仓",
		AssetClass:       "equity",
		MarketValueMinor: 100000,
		CostMinor:        &usdCost,
		Currency:         "USD",
		ValuationAt:      "2026-11-24",
	})
	if err != nil {
		t.Fatalf("CreateAsset USD: %v", err)
	}
	if usdAsset.Asset.AssetType != "security" || usdAsset.Asset.AccountID == "" {
		t.Fatalf("missing AssetType/AccountID: %+v", usdAsset.Asset)
	}
	if usdAsset.Asset.CostMinor == nil || *usdAsset.Asset.CostMinor != 580000 ||
		usdAsset.Asset.OriginalCostMinor == nil || *usdAsset.Asset.OriginalCostMinor != 80000 {
		t.Fatalf("USD asset cost conversion mismatch: %+v", usdAsset.Asset)
	}

	// Foreign asset WITHOUT FX (HKD with default fixed rate disabled): OriginalCostMinor kept, CostMinor == nil.
	if _, err := a.SetDefaultFXRateEnabled(ctx, "HKD", false); err != nil {
		t.Fatalf("disable HKD default rate: %v", err)
	}
	hkdCost := int64(50000)
	hkdAsset, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		Name:             "港股持仓",
		AssetClass:       "equity",
		MarketValueMinor: 60000,
		CostMinor:        &hkdCost,
		Currency:         "HKD",
		ValuationAt:      "2026-11-24",
	})
	if err != nil {
		t.Fatalf("CreateAsset HKD: %v", err)
	}
	if hkdAsset.Asset.CostMinor != nil || hkdAsset.Asset.OriginalCostMinor == nil || *hkdAsset.Asset.OriginalCostMinor != 50000 {
		t.Fatalf("HKD missing-FX asset cost should have CostMinor=nil and OriginalCostMinor=50000, got %+v", hkdAsset.Asset)
	}

	// 3. Foreign-currency liabilities: USD (with FX) vs HKD (missing FX) vs unlinked HKD.
	usdBal := int64(20000)   // $200 -> 1450.00 CNY = 145000
	usdShort := int64(10000) // $100 -> 725.00 CNY = 72500
	usdLiab, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		Name:           "USD Card",
		Type:           "credit_card",
		LinkStatus:     "manual",
		Currency:       "USD",
		BalanceMinor:   &usdBal,
		ShortTermMinor: &usdShort,
	})
	if err != nil {
		t.Fatalf("CreateLiability USD: %v", err)
	}
	if usdLiab.Liability.BalanceMinor == nil || *usdLiab.Liability.BalanceMinor != 145000 ||
		usdLiab.Liability.ShortTermMinor == nil || *usdLiab.Liability.ShortTermMinor != 72500 ||
		usdLiab.Liability.OriginalBalanceMinor == nil || *usdLiab.Liability.OriginalBalanceMinor != 20000 ||
		usdLiab.Liability.OriginalShortTermMinor == nil || *usdLiab.Liability.OriginalShortTermMinor != 10000 ||
		usdLiab.Liability.FXMissing {
		t.Fatalf("USD liability mismatch: %+v", usdLiab.Liability)
	}

	hkdBal := int64(30000)
	hkdShort := int64(15000)
	hkdLiab, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		Name:           "HKD Card Missing FX",
		Type:           "credit_card",
		LinkStatus:     "manual",
		Currency:       "HKD",
		BalanceMinor:   &hkdBal,
		ShortTermMinor: &hkdShort,
	})
	if err != nil {
		t.Fatalf("CreateLiability HKD: %v", err)
	}
	if hkdLiab.Liability.BalanceMinor != nil || hkdLiab.Liability.ShortTermMinor != nil || !hkdLiab.Liability.FXMissing ||
		hkdLiab.Liability.OriginalBalanceMinor == nil || *hkdLiab.Liability.OriginalBalanceMinor != 30000 ||
		hkdLiab.Liability.OriginalShortTermMinor == nil || *hkdLiab.Liability.OriginalShortTermMinor != 15000 {
		t.Fatalf("HKD missing-FX liability must nil CNY fields and set FXMissing=true: %+v", hkdLiab.Liability)
	}

	if _, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		Name:       "HKD Unlinked",
		Type:       "bnpl",
		LinkStatus: "unlinked",
		Currency:   "HKD",
	}); err != nil {
		t.Fatalf("CreateLiability unlinked HKD: %v", err)
	}

	snap, err := a.BuildBalanceSheetSnapshot(ctx)
	if err != nil {
		t.Fatalf("BuildBalanceSheetSnapshot: %v", err)
	}
	findAsset := func(id string) planning.AssetValuation {
		for _, it := range snap.Assets {
			if it.AssetID == id {
				return it
			}
		}
		t.Fatalf("asset %s missing from snapshot", id)
		return planning.AssetValuation{}
	}
	findLiab := func(id string) planning.Liability {
		for _, it := range snap.Liabilities {
			if it.LiabilityID == id {
				return it
			}
		}
		t.Fatalf("liability %s missing from snapshot", id)
		return planning.Liability{}
	}
	if sa := findAsset(usdAsset.Asset.AssetID); sa.CostMinor == nil || *sa.CostMinor != 580000 || sa.OriginalCostMinor == nil || *sa.OriginalCostMinor != 80000 {
		t.Fatalf("snapshot USD asset cost mismatch: %+v", sa)
	}
	if sa := findAsset(hkdAsset.Asset.AssetID); sa.CostMinor != nil || sa.OriginalCostMinor == nil || *sa.OriginalCostMinor != 50000 {
		t.Fatalf("snapshot HKD asset cost mismatch: %+v", sa)
	}
	if sl := findLiab(hkdLiab.Liability.LiabilityID); sl.BalanceMinor != nil || sl.ShortTermMinor != nil || !sl.FXMissing ||
		sl.OriginalBalanceMinor == nil || *sl.OriginalBalanceMinor != 30000 ||
		sl.OriginalShortTermMinor == nil || *sl.OriginalShortTermMinor != 15000 {
		t.Fatalf("snapshot HKD liability leaked or lost fields: %+v", sl)
	}

	// 4. UpdateLiability: billed_minor clears principal_minor, credit_card/bnpl recomputes short_term_minor, ClearFields clears fields.
	initBal := int64(50000)
	rateBps := int64(1800)
	aprBps := int64(1950)
	cc, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		Name:          "招行卡",
		Type:          "credit_card",
		LinkStatus:    "manual",
		BalanceMinor:  &initBal,
		AnnualRateBps: &rateBps,
		AprBps:        &aprBps,
	})
	if err != nil {
		t.Fatalf("CreateLiability CC: %v", err)
	}
	if cc.Liability.ShortTermMinor == nil || *cc.Liability.ShortTermMinor != 50000 {
		t.Fatalf("expected initial short_term_minor=50000, got %+v", cc.Liability.ShortTermMinor)
	}

	// Switching to billed_minor (without principal_minor) clears principal_minor and recomputes short_term_minor.
	billed := int64(24000)
	unbilled := int64(6000)
	ccBilled, err := a.UpdateLiability(ctx, app.LiabilityUpdateRequest{
		LiabilityID:   cc.Liability.LiabilityID,
		BilledMinor:   &billed,
		UnbilledMinor: &unbilled,
	})
	if err != nil {
		t.Fatalf("UpdateLiability billed: %v", err)
	}
	if ccBilled.Liability.BalanceMinor == nil || *ccBilled.Liability.BalanceMinor != 30000 ||
		ccBilled.Liability.ShortTermMinor == nil || *ccBilled.Liability.ShortTermMinor != 30000 {
		t.Fatalf("expected BalanceMinor=30000 and recomputed ShortTermMinor=30000, got %+v", ccBilled.Liability)
	}

	// ClearFields clears annual_rate_bps, apr_bps, short_term_minor, billed_minor, principal_minor.
	ccCleared, err := a.UpdateLiability(ctx, app.LiabilityUpdateRequest{
		LiabilityID: cc.Liability.LiabilityID,
		ClearFields: []string{"annual_rate_bps", "apr_bps", "short_term_minor", "billed_minor", "principal_minor"},
	})
	if err != nil {
		t.Fatalf("UpdateLiability ClearFields: %v", err)
	}
	if ccCleared.Liability.AnnualRate != nil || ccCleared.Liability.Apr != nil ||
		ccCleared.Liability.ShortTermMinor != nil || ccCleared.Liability.BilledMinor != nil {
		t.Fatalf("ClearFields did not clear expected fields: %+v", ccCleared.Liability)
	}

	// 5. ArchiveAsset & ArchiveLiability accept optional AuditActor and normalize "desktop" -> "native".
	archAssetRes, err := a.ArchiveAsset(ctx, usdAsset.Asset.AssetID, store.AuditActor{
		ActorType: "user", ActorID: "desktop-user", Entrypoint: "desktop",
	})
	if err != nil {
		t.Fatalf("ArchiveAsset with actor: %v", err)
	}
	archLiabRes, err := a.ArchiveLiability(ctx, cc.Liability.LiabilityID, store.AuditActor{
		ActorType: "user", ActorID: "desktop-user", Entrypoint: "desktop",
	})
	if err != nil {
		t.Fatalf("ArchiveLiability with actor: %v", err)
	}
	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	checkedActors := 0
	for _, ev := range events {
		if ev.AuditID == archAssetRes.AuditID || ev.AuditID == archLiabRes.AuditID {
			if ev.ActorID != "desktop-user" || ev.Entrypoint != "native" {
				t.Fatalf("expected actor_id=desktop-user entrypoint=native, got %+v", ev)
			}
			checkedActors++
		}
	}
	if checkedActors != 2 {
		t.Fatalf("expected 2 archive audit events checked, got %d", checkedActors)
	}

	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid {
		t.Fatalf("VerifyAuditChain: %+v err=%v", chain, err)
	}
}
