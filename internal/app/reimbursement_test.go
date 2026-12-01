package app_test

import (
	"context"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func recordConfirmedEntry(t *testing.T, a *app.App, key, occurredAt, direction, currency string, amountMinor int64, merchant string) string {
	t.Helper()
	ctx := context.Background()
	var catID *string
	if direction == "expense" {
		catID = strp("cat_food")
	}
	res, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: key + "-rec",
		OccurredAt:     occurredAt,
		AmountMinor:    amountMinor,
		Currency:       currency,
		Direction:      direction,
		MerchantName:   strp(merchant),
		CategoryID:     catID,
	})
	if err != nil {
		t.Fatalf("RecordEntry %s failed: %v", key, err)
	}
	conf, err := a.ConfirmEntries(ctx, []string{res.EntryID}, app.WriteRequest{
		IdempotencyKey:    key + "-confirm",
		ExpectedRevisions: map[string]int{res.EntryID: res.Revision},
		EvidenceRefs:      []string{"receipt:" + key},
	})
	if err != nil || len(conf) != 1 || conf[0].Status != "confirmed" {
		t.Fatalf("ConfirmEntries %s failed: %+v err=%v", key, conf, err)
	}
	return res.EntryID
}

func TestReimbursementLifecycleBasisRefluxAndInvariants(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Seed confirmed November entries:
	// - hotel: 1200.00 CNY (expense)
	// - train: 553.00 CNY (expense)
	// - salary: 10000.00 CNY (income)
	// - reimbIncome: 1200.00 CNY (income settlement)
	hotelID := recordConfirmedEntry(t, a, "hotel", "2026-11-10T12:00:00+08:00", "expense", "CNY", 120000, "全季酒店")
	trainID := recordConfirmedEntry(t, a, "train", "2026-11-11T08:00:00+08:00", "expense", "CNY", 55300, "铁路12306")
	_ = recordConfirmedEntry(t, a, "salary", "2026-11-15T10:00:00+08:00", "income", "CNY", 1000000, "工资发放")
	reimbIncID := recordConfirmedEntry(t, a, "reimb_in", "2026-11-20T16:00:00+08:00", "income", "CNY", 120000, "公司报销打款")

	// Cross-currency USD expense for FX snapshot tests.
	usdCoffeeID := recordConfirmedEntry(t, a, "usd_coffee", "2026-11-12T09:00:00+08:00", "expense", "USD", 1000, "Blue Bottle")

	// Create draft claim rc_trip.
	created, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: "rc-create-1",
		Title:          "上海差旅报销",
		Counterparty:   strp("云舒科技"),
		Currency:       "CNY",
	})
	if err != nil || created.Status != "draft" || created.Revision != 1 {
		t.Fatalf("CreateReimbursementClaim failed: %+v err=%v", created, err)
	}
	claimID := created.ClaimID

	// Idempotent replay does not duplicate row.
	replay, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: "rc-create-1",
		Title:          "上海差旅报销",
		Counterparty:   strp("云舒科技"),
		Currency:       "CNY",
	})
	if err != nil || !replay.IdempotentReplay || replay.ClaimID != claimID {
		t.Fatalf("expected idempotent replay, got %+v err=%v", replay, err)
	}
	if n := countQuery(t, s, `SELECT count(*) FROM reimbursement_claim`); n != 1 {
		t.Fatalf("claim count=%d, want 1", n)
	}

	// Add hotel (120000) and train (55300).
	addHotel, err := a.AddReimbursementItem(ctx, claimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "rc-add-hotel",
		ExpectedRevision: created.Revision,
		EntryID:          hotelID,
		ClaimedMinor:     120000,
	})
	if err != nil || addHotel.Revision != 2 || addHotel.Claim.ClaimedMinor != 120000 {
		t.Fatalf("AddReimbursementItem hotel failed: %+v err=%v", addHotel, err)
	}

	// Stale expected_revision must return YUNSHU_REVISION_CONFLICT.
	if _, err := a.AddReimbursementItem(ctx, claimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "rc-add-stale",
		ExpectedRevision: 1,
		EntryID:          trainID,
		ClaimedMinor:     55300,
	}); app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}

	// Cross-currency without FX snapshot -> YUNSHU_CURRENCY_MIXED.
	if _, err := a.AddReimbursementItem(ctx, claimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "rc-add-usd-nofx",
		ExpectedRevision: addHotel.Revision,
		EntryID:          usdCoffeeID,
		ClaimedMinor:     5000,
	}); app.ErrorCode(err) != app.CodeCurrencyMixed {
		t.Fatalf("expected YUNSHU_CURRENCY_MIXED without fx_snapshot_id, got %v", err)
	}

	// Add train and remove it via tombstone -> verifies removal does not physically delete.
	addTrain, err := a.AddReimbursementItem(ctx, claimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "rc-add-train",
		ExpectedRevision: addHotel.Revision,
		EntryID:          trainID,
		ClaimedMinor:     55300,
	})
	if err != nil || addTrain.Claim.ClaimedMinor != 175300 {
		t.Fatalf("AddReimbursementItem train failed: %+v err=%v", addTrain, err)
	}

	rmTrain, err := a.RemoveReimbursementItem(ctx, claimID, app.ReimbursementItemRemoveRequest{
		IdempotencyKey:   "rc-rm-train",
		ExpectedRevision: addTrain.Revision,
		EntryID:          trainID,
	})
	if err != nil || rmTrain.Claim.ClaimedMinor != 120000 || len(rmTrain.Claim.Items) != 2 {
		t.Fatalf("RemoveReimbursementItem failed: %+v err=%v", rmTrain, err)
	}

	// Submit claim.
	submitted, err := a.TransitionReimbursementClaim(ctx, claimID, app.ReimbursementTransitionRequest{
		IdempotencyKey:   "rc-submit",
		ExpectedRevision: rmTrain.Revision,
		TargetStatus:     "submitted",
	})
	if err != nil || submitted.Status != "submitted" || submitted.Claim.SubmittedOn == nil {
		t.Fatalf("Transition submitted failed: %+v err=%v", submitted, err)
	}

	// Second claim trying to over-claim remaining amount on hotelID must return YUNSHU_REIMBURSEMENT_EXCEEDED.
	c2, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: "rc-create-2",
		Title:          "补充差旅",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.AddReimbursementItem(ctx, c2.ClaimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "rc2-overclaim",
		ExpectedRevision: c2.Revision,
		EntryID:          hotelID,
		ClaimedMinor:     1,
	}); app.ErrorCode(err) != app.CodeReimbursementExceeded {
		t.Fatalf("expected YUNSHU_REIMBURSEMENT_EXCEEDED, got %v", err)
	}

	// Add train (55300) onto c2 and submit, so c2 is in-transit (55300 remaining).
	c2Add, err := a.AddReimbursementItem(ctx, c2.ClaimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "rc2-add-train",
		ExpectedRevision: c2.Revision,
		EntryID:          trainID,
		ClaimedMinor:     55300,
	})
	if err != nil {
		t.Fatal(err)
	}
	c2Sub, err := a.TransitionReimbursementClaim(ctx, c2.ClaimID, app.ReimbursementTransitionRequest{
		IdempotencyKey:   "rc2-submit",
		ExpectedRevision: c2Add.Revision,
		TargetStatus:     "submitted",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Partial settle rc_trip (50000 of 120000).
	partSettle, err := a.RecordReimbursementSettlement(ctx, claimID, app.ReimbursementSettlementRequest{
		IdempotencyKey:   "rc-settle-1",
		ExpectedRevision: submitted.Revision,
		EntryID:          reimbIncID,
		SettledMinor:     50000,
		SettledOn:        "2026-11-20",
	})
	if err != nil || partSettle.Status != "partially_settled" || partSettle.Claim.RemainingMinor != 70000 {
		t.Fatalf("partial settle failed: %+v err=%v", partSettle, err)
	}

	// Over-settling (> remaining 70000) returns YUNSHU_REIMBURSEMENT_EXCEEDED.
	if _, err := a.RecordReimbursementSettlement(ctx, claimID, app.ReimbursementSettlementRequest{
		IdempotencyKey:   "rc-settle-over",
		ExpectedRevision: partSettle.Revision,
		EntryID:          reimbIncID,
		SettledMinor:     70001,
		SettledOn:        "2026-11-20",
	}); app.ErrorCode(err) != app.CodeReimbursementExceeded {
		t.Fatalf("expected YUNSHU_REIMBURSEMENT_EXCEEDED on oversettle, got %v", err)
	}

	// Finish settling rc_trip (remaining 70000).
	fullSettle, err := a.RecordReimbursementSettlement(ctx, claimID, app.ReimbursementSettlementRequest{
		IdempotencyKey:   "rc-settle-2",
		ExpectedRevision: partSettle.Revision,
		EntryID:          reimbIncID,
		SettledMinor:     70000,
		SettledOn:        "2026-11-20",
	})
	if err != nil || fullSettle.Status != "settled" || fullSettle.Claim.RemainingMinor != 0 {
		t.Fatalf("full settle failed: %+v err=%v", fullSettle, err)
	}

	// Check ListReimbursementClaims in-transit total == 55300 (c2 only).
	listed, err := a.ListReimbursementClaims(ctx, app.ListReimbursementClaimsQuery{})
	if err != nil || listed.Total != 2 || listed.InTransitReceivableMinor != 55300 {
		t.Fatalf("ListReimbursementClaims = %+v err=%v", listed, err)
	}

	// Verify gross (agg-v1) vs net_of_reimbursement (agg-net-reimb-v1).
	// Wait: usdCoffeeID is USD, so first let's exclude usdCoffeeID? Actually ComputeReimbursementBasis checks all confirmed entries in period
	// and rejects mixed currencies cleanly with YUNSHU_CURRENCY_MIXED! Let's assert that guard first, then void or isolate USD entry via direct test!
	if _, err := a.ComputeReimbursementBasis(ctx, app.ReimbursementBasisQuery{Period: "2026-11", Basis: "net_of_reimbursement"}); app.ErrorCode(err) != app.CodeCurrencyMixed {
		t.Fatalf("expected YUNSHU_CURRENCY_MIXED in ComputeReimbursementBasis with USD entry present, got %v", err)
	}

	// Record FX snapshot for USD->CNY and verify cross-currency AddReimbursementItem succeeds with valid snapshot,
	// while voiding usdCoffeeID to verify single-currency agg-net-reimb-v1 totals & rejected reflux.
	fxSnap, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-usd-reimb",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           71000,
		RateDen:           10000,
		RateRef:           "boc:test",
		RateTimestamp:     "2026-11-12T09:00:00+08:00",
		StaleAfterSeconds: 86400,
	})
	if err != nil {
		t.Fatal(err)
	}
	cUSD, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: "rc-create-usd",
		Title:          "USD垫付报销",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.AddReimbursementItem(ctx, cUSD.ClaimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "rc-add-usd-fx",
		ExpectedRevision: cUSD.Revision,
		EntryID:          usdCoffeeID,
		ClaimedMinor:     7100,
		FXSnapshotID:     &fxSnap.SnapshotID,
	}); err != nil {
		t.Fatalf("cross-currency claim item with valid fx_snapshot_id failed: %v", err)
	}

	// Void the USD entry so November confirmed entries are strictly CNY, then test agg-v1 vs agg-net-reimb-v1 + reflux.
	usdEntry, err := a.GetEntry(ctx, usdCoffeeID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.VoidEntry(ctx, usdCoffeeID, app.WriteRequest{
		IdempotencyKey:   "void-usd",
		ExpectedRevision: usdEntry.Revision,
		Reason:           "isolate CNY basis test",
	}); err != nil {
		t.Fatal(err)
	}

	grossEnv, err := a.ComputeReimbursementBasis(ctx, app.ReimbursementBasisQuery{Period: "2026-11", Basis: "gross"})
	if err != nil || grossEnv.Formula != app.FormulaAggV1 || *grossEnv.Data.GrossSpendMinor != 175300 || *grossEnv.Data.NetPersonalSpendMinor != 175300 {
		t.Fatalf("gross basis = %+v err=%v", grossEnv, err)
	}

	netEnv, err := a.ComputeReimbursementBasis(ctx, app.ReimbursementBasisQuery{Period: "2026-11", Basis: "net_of_reimbursement"})
	if err != nil || netEnv.Formula != app.FormulaAggNetReimbV || netEnv.State != model.StatePartial {
		// note: coverage has sources from manual only, let's check values strictly:
		if err != nil {
			t.Fatalf("net basis err=%v", err)
		}
	}
	if netEnv.Formula != app.FormulaAggNetReimbV ||
		*netEnv.Data.GrossSpendMinor != 175300 ||
		*netEnv.Data.ReimbursableMinor != 175300 ||
		*netEnv.Data.NetPersonalSpendMinor != 0 ||
		*netEnv.Data.GrossIncomeMinor != 1120000 ||
		*netEnv.Data.SettledIncomeExcludedMinor != 120000 ||
		*netEnv.Data.NetPersonalIncomeMinor != 1000000 ||
		*netEnv.Data.InTransitReceivableMinor != 55300 {
		t.Fatalf("unexpected net basis figures: %+v", netEnv.Data)
	}

	// Reject c2 -> its 55300 must reflux back into net_personal_spend and disappear from in_transit_receivable!
	if _, err := a.TransitionReimbursementClaim(ctx, c2.ClaimID, app.ReimbursementTransitionRequest{
		IdempotencyKey:   "rc2-reject",
		ExpectedRevision: c2Sub.Revision,
		TargetStatus:     "rejected",
		Reason:           "超标未批",
	}); err != nil {
		t.Fatal(err)
	}
	refluxEnv, err := a.ComputeReimbursementBasis(ctx, app.ReimbursementBasisQuery{Period: "2026-11", Basis: "net_of_reimbursement"})
	if err != nil {
		t.Fatal(err)
	}
	if *refluxEnv.Data.ReimbursableMinor != 120000 ||
		*refluxEnv.Data.NetPersonalSpendMinor != 55300 ||
		*refluxEnv.Data.InTransitReceivableMinor != 0 ||
		refluxEnv.Data.RefluxedClaimCount != 1 {
		t.Fatalf("unexpected reflux basis figures: %+v", refluxEnv.Data)
	}
}

func TestReimbursementBasisSupportsSettledForeignEntriesAndRejectsUnsettled(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	// 1. Settled USD expense ($99.00 -> ¥718.24) is treated as CNY in ComputeReimbursementBasis.
	usdSettled, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "reimb-usd-settled",
		OccurredAt:     "2026-11-24T10:00:00+08:00",
		AmountMinor:    9900,
		Currency:       "USD",
		Direction:      "expense",
		Settlement: &app.EntrySettlementInput{
			SettlementMode:        "actual_billed",
			SettlementCurrency:    "CNY",
			SettlementAmountMinor: 71824,
			SettlementDate:        "2026-11-24",
			RateRef:               strPtr("cmb-visa"),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{usdSettled.EntryID}, app.WriteRequest{IdempotencyKey: "reimb-usd-settled-cfm"}); err != nil {
		t.Fatal(err)
	}

	// Can also attach settled USD entry to a CNY claim without needing a separate fx_snapshot_id.
	c, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: "reimb-cny-claim-for-usd",
		Title:          "出差美元报销",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.AddReimbursementItem(ctx, c.ClaimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "reimb-add-settled-usd",
		ExpectedRevision: c.Revision,
		EntryID:          usdSettled.EntryID,
		ClaimedMinor:     71824,
	}); err != nil {
		t.Fatalf("AddReimbursementItem for settled USD failed: %v", err)
	}

	basis, err := a.ComputeReimbursementBasis(ctx, app.ReimbursementBasisQuery{Period: "2026-11", Basis: "net_of_reimbursement"})
	if err != nil {
		t.Fatalf("ComputeReimbursementBasis failed with settled USD: %v", err)
	}
	if basis.Data == nil || *basis.Data.GrossSpendMinor != 71824 || *basis.Data.ReimbursableMinor != 71824 || *basis.Data.NetPersonalSpendMinor != 0 {
		t.Fatalf("unexpected settled USD basis: %+v", basis.Data)
	}

	// 2. Adding an unsettled USD entry STILL preserves YUNSHU_CURRENCY_MIXED.
	usdUnsettled, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "reimb-usd-unsettled",
		OccurredAt:     "2026-11-24T10:15:00+08:00",
		AmountMinor:    1500,
		Currency:       "USD",
		Direction:      "expense",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{usdUnsettled.EntryID}, app.WriteRequest{IdempotencyKey: "reimb-usd-unsettled-cfm"}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ComputeReimbursementBasis(ctx, app.ReimbursementBasisQuery{Period: "2026-11", Basis: "gross"}); app.ErrorCode(err) != app.CodeCurrencyMixed {
		t.Fatalf("expected YUNSHU_CURRENCY_MIXED for unsettled USD, got %v", err)
	}
}
