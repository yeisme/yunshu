package desktop

import (
	"testing"

	"yunshu/internal/app"
)

func TestDesktopBalanceSheetCRUD(t *testing.T) {
	st := openTestStore(t)
	svc, _, _ := newTestService(t, st)

	realEmpty, err := svc.BalanceSheetSnapshot()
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
	updated, err := svc.RecordBalanceSheetValuation(created.Asset.AssetID, 450000, "2026-11-21", "manual_checkin")
	if err != nil || updated.MarketValueMinor != 450000 {
		t.Fatalf("real RecordBalanceSheetValuation: %+v err=%v", updated, err)
	}
	snap, err := svc.BalanceSheetSnapshot()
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
