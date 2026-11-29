package desktop

import (
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestDesktopReimbursementDemoMode(t *testing.T) {
	fixed := time.Date(2026, 11, 29, 10, 0, 0, 0, model.Shanghai)
	svc := New(&fakeRuntime{dataset: DatasetDemo, clock: func() time.Time { return fixed }})

	claims, err := svc.ListReimbursementClaims(app.ListReimbursementClaimsQuery{})
	if err != nil || claims.Total != 2 || claims.InTransitReceivableMinor != 55300 {
		t.Fatalf("demo ListReimbursementClaims = %+v err=%v", claims, err)
	}
	netBasis, err := svc.ReimbursementBasisSummary(app.ReimbursementBasisQuery{Period: "2026-11", Basis: "net_of_reimbursement"})
	if err != nil || netBasis.Formula != app.FormulaAggNetReimbV || *netBasis.Data.InTransitReceivableMinor != 55300 {
		t.Fatalf("demo ReimbursementBasisSummary = %+v err=%v", netBasis, err)
	}
	// Mutations in demo mode must still reject or respect dataset read-only guard.
	if _, err := svc.CreateReimbursementClaim(app.ReimbursementClaimCreateRequest{IdempotencyKey: "k1", Title: "test"}); err == nil {
		t.Fatal("expected demo write rejection")
	}
}
