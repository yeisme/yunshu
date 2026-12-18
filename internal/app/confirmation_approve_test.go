package app_test

import (
	"context"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestApprovePendingConfirmationWorkflowAndLedgerDrafts(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 11, 30, 14, 0, 0, 0, model.Shanghai)
	a, st := openTestApp(t, app.WithClock(func() time.Time { return now }))

	// 1. Create account & pending ledger entry as an agent, then approve via ApproveLedgerEntryDirect.
	acc, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "acc-approve-1",
		Name:           "招商储蓄卡",
		AccountType:    "bank",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "ent-approve-1",
		ActorType:      "agent",
		ActorID:        "yunshu-agent",
		Entrypoint:     "native",
		OccurredAt:     "2026-11-30T10:30:00+08:00",
		Direction:      "expense",
		AmountMinor:    4200,
		Currency:       "CNY",
		AccountID:      acc.Account.AccountID,
		MerchantName:   strp("星巴克"),
		Status:         "pending",
	})
	if err != nil {
		t.Fatal(err)
	}

	approved, err := a.ApproveLedgerEntryDirect(ctx, rec.EntryID, "核对无误")
	if err != nil {
		t.Fatalf("ApproveLedgerEntryDirect failed: %v", err)
	}
	if approved.Status != "confirmed" || approved.AuditID == "" || approved.ResultID != rec.EntryID {
		t.Fatalf("unexpected approve result: %+v", approved)
	}

	// Second approval must fail with conflict (idempotency/single-use safety).
	if _, err := a.ApproveLedgerEntryDirect(ctx, rec.EntryID, "重复确认"); err == nil {
		t.Fatal("expected second approval of confirmed entry to fail")
	}

	// 2. Draft a subscription change, verify it appears in ListPendingConfirmations, and approve it via ApprovePendingConfirmation.
	price := int64(2100)
	nextRen := "2026-12-15"
	sub, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "sub-approve-1",
		MerchantName:   "iCloud+",
		PriceMinor:     &price,
		Currency:       "CNY",
		BillingPeriod:  "monthly",
		NextRenewalAt:  &nextRen,
	})
	if err != nil {
		t.Fatal(err)
	}
	draft, err := a.DraftSubscriptionChange(ctx, app.SubscriptionChangeDraftRequest{
		SubscriptionID: sub.SubscriptionID,
		Operation:      "pause",
		EffectiveAt:    "2026-12-01",
		Reason:         "暂时停用",
		IdempotencyKey: "sub-chg-1",
		ActorType:      "agent",
		ActorID:        "yunshu-agent",
		Entrypoint:     "native",
	})
	if err != nil {
		t.Fatal(err)
	}
	items, err := a.ListPendingConfirmations(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var targetTokenID string
	for _, it := range items {
		if it.TargetID == draft.ChangeDraftID {
			targetTokenID = it.TokenID
			break
		}
	}
	if targetTokenID == "" {
		t.Fatalf("expected subscription change draft %s in pending inbox, got %+v", draft.ChangeDraftID, items)
	}
	subApproved, err := a.ApprovePendingConfirmation(ctx, targetTokenID, "确认暂停")
	if err != nil {
		t.Fatalf("ApprovePendingConfirmation failed: %v", err)
	}
	if subApproved.Status != "suspected_stopped" || subApproved.AuditID == "" {
		t.Fatalf("unexpected subscription approval result: %+v", subApproved)
	}

	// Verify audit chain integrity after full D→C approvals.
	report, err := a.VerifyAuditChain(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !report.Valid {
		t.Fatalf("audit chain broken: %+v", report)
	}

	// 3. Negative test: non-user actor app cannot call ApprovePendingConfirmation.
	agentApp := app.New(st, app.WithClock(func() time.Time { return now }), app.WithConfig(app.Config{
		DefaultActorType: "agent",
		DefaultActorID:   "mcp-bot",
	}))
	if _, err := agentApp.ApprovePendingConfirmation(ctx, targetTokenID, "unauthorized"); err == nil {
		t.Fatal("expected agent actor to be rejected by ApprovePendingConfirmation")
	}
}
