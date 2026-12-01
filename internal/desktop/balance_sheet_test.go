package desktop

import (
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/planning"
)

const minimalDemoPlan = `{
  "as_of": "2026-11-21T15:00:00+08:00",
  "assumption_set_id": "asm_demo",
  "data_note": "demo",
  "thresholds": {
    "debt_ratio": {"green_below": 0.5, "red_from": 0.7},
    "dti": {"green_below": 0.3, "red_from": 0.5},
    "emergency_months": {"green_from": 6, "red_below": 3},
    "liquidity_ratio": {"green_from": 2, "red_below": 1}
  },
  "assets": [{
    "asset_id": "ast_demo_1",
    "name": "Demo Cash",
    "asset_class": "cash",
    "liquidity": "T+0",
    "market_value_minor": 100000,
    "valuation_source": "statement",
    "valuation_status": "observed"
  }],
  "liabilities": [],
  "net_worth_series": [{
    "d": "2026-11-21",
    "nw_minor": 100000,
    "assets_minor": 100000,
    "liabilities_minor": 0,
    "cash_minor": 100000,
    "flags": []
  }],
  "net_worth_change": {"delta_minor": 0, "savings_minor": 0, "market_minor": 0, "depreciation_minor": 0},
  "health": [{
    "key": "now",
    "label": "现在",
    "d": "2026-11-21",
    "metrics": {
      "net_worth_minor": 100000,
      "assets_minor": 100000,
      "liabilities_minor": 0,
      "debt_service_minor": 0,
      "income_minor": 0,
      "outflow_minor": 0,
      "liquid_minor": 100000,
      "short_term_minor": 0,
      "debt_ratio": {"value": 0, "tier": "green"},
      "dti": {"value": 0, "tier": "green"},
      "emergency_months": {"value": null, "tier": "green"},
      "liquidity_ratio": {"value": null, "tier": "green"},
      "worst": "green"
    }
  }]
}`

func TestDesktopBalanceSheetDemoIsolationAndRealCRUD(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	demoSvc := planning.NewDemo([]byte(minimalDemoPlan))

	// 1. Demo mode rejects real CRUD mutations and preserves in-memory demo RecordBalanceSheetValuation.
	rt.setDataset(DatasetDemo)
	if _, err := svc.CreateAsset(app.AssetCreateRequest{Name: "X", AssetClass: "cash", MarketValueMinor: 100}); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo CreateAsset err = %v", err)
	}
	if _, err := svc.CreateLiability(app.LiabilityCreateRequest{Name: "L", Type: "credit_card"}); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo CreateLiability err = %v", err)
	}
	if hist, err := svc.ListValuationHistory(""); err != nil || len(hist) != 0 {
		t.Fatalf("demo ListValuationHistory = %+v err=%v", hist, err)
	}
	demoUpdated, err := svc.RecordBalanceSheetValuation(demoSvc, "ast_demo_1", 150000, "2026-11-21", "manual_checkin")
	if err != nil || demoUpdated.MarketValueMinor != 150000 {
		t.Fatalf("demo RecordBalanceSheetValuation = %+v err=%v", demoUpdated, err)
	}

	// 2. Real mode starts empty (no demo bleed-through) and executes full persistence roundtrip.
	rt.setDataset(DatasetReal)
	realEmpty, err := svc.BalanceSheetSnapshot(demoSvc)
	if err != nil {
		t.Fatalf("real empty BalanceSheetSnapshot: %v", err)
	}
	if len(realEmpty.Assets) != 0 || len(realEmpty.Health) != 1 {
		t.Fatalf("expected empty real assets + complete health, got %+v", realEmpty)
	}

	created, err := svc.CreateAsset(app.AssetCreateRequest{
		Name:             "真实活期",
		AssetClass:       "cash",
		MarketValueMinor: 300000,
		Currency:         "CNY",
	})
	if err != nil {
		t.Fatalf("real CreateAsset: %v", err)
	}
	updated, err := svc.RecordBalanceSheetValuation(demoSvc, created.Asset.AssetID, 450000, "2026-11-21", "manual_checkin")
	if err != nil || updated.MarketValueMinor != 450000 {
		t.Fatalf("real RecordBalanceSheetValuation: %+v err=%v", updated, err)
	}
	snap, err := svc.BalanceSheetSnapshot(demoSvc)
	if err != nil || len(snap.Assets) != 1 || snap.Health[0].Metrics.AssetsMinor != 450000 {
		t.Fatalf("real BalanceSheetSnapshot after checkin: %+v err=%v", snap, err)
	}
	hist, err := svc.ListValuationHistory(created.Asset.AssetID)
	if err != nil || len(hist) != 2 {
		t.Fatalf("real ListValuationHistory: %+v err=%v", hist, err)
	}

	// 3. Desktop ArchiveAsset & ArchiveLiability attribute actor_id=desktop-user and normalize entrypoint=native.
	liab, err := svc.CreateLiability(app.LiabilityCreateRequest{Name: "桌面负债", Type: "credit_card"})
	if err != nil {
		t.Fatalf("CreateLiability: %v", err)
	}
	archAsset, err := svc.ArchiveAsset(created.Asset.AssetID)
	if err != nil {
		t.Fatalf("ArchiveAsset: %v", err)
	}
	archLiab, err := svc.ArchiveLiability(liab.Liability.LiabilityID)
	if err != nil {
		t.Fatalf("ArchiveLiability: %v", err)
	}
	a, err := svc.ReadApp()
	if err != nil {
		t.Fatal(err)
	}
	evs, err := a.ListAuditEvents(t.Context(), 0)
	if err != nil {
		t.Fatal(err)
	}
	matched := 0
	for _, ev := range evs {
		if ev.AuditID == archAsset.AuditID || ev.AuditID == archLiab.AuditID {
			if ev.ActorID != "desktop-user" || ev.Entrypoint != "native" {
				t.Fatalf("desktop archive audit attribution mismatch: %+v", ev)
			}
			matched++
		}
	}
	if matched != 2 {
		t.Fatalf("expected 2 desktop archive audit events, got %d", matched)
	}
}
