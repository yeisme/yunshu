package main

import (
	"testing"

	"yunshu/internal/app"
)

func intPtr(v int) *int       { return &v }
func int64Ptr(v int64) *int64 { return &v }
func strPtr(v string) *string { return &v }

func TestS3BindingsEndToEndAndDemoIsolation(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)

	// 1. Demo mode rejects all S3 write bindings with YUNSHU_PERMISSION_DENIED.
	useDataset(t, "demo")
	if _, err := (Subscriptions{}).CreateSubscription(app.SubscriptionWriteRequest{
		IdempotencyKey: "demo-sub-1",
		MerchantName:   "DemoSub",
	}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo CreateSubscription: got %v", err)
	}
	if _, err := (Goals{}).CreateGoal(app.GoalWriteRequest{
		IdempotencyKey: "demo-goal-1",
		Name:           "DemoGoal",
		TargetDate:     "2027-01-01",
	}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo CreateGoal: got %v", err)
	}
	if _, err := (Ventures{}).CreateVentureRecord(app.VentureWriteRequest{
		IdempotencyKey: "demo-vn-1",
		Name:           "DemoVenture",
		Kind:           "content",
		StartedOn:      "2026-11-01",
	}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo CreateVentureRecord: got %v", err)
	}
	if _, err := (Accounts{}).CreateAccount(app.AccountWriteRequest{
		IdempotencyKey: "demo-acct-1",
		Name:           "DemoAccount",
		AccountType:    "bank",
	}); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo CreateAccount: got %v", err)
	}

	// 2. Real mode executes full CRUD + status changes across all 4 domain bindings.
	useDataset(t, "real")

	// Account create -> edit -> disable
	acct, err := (Accounts{}).CreateAccount(app.AccountWriteRequest{
		IdempotencyKey: "web-acct-1",
		Name:           "招商银行储蓄卡",
		AccountType:    "bank",
		Last4:          strPtr("1234"),
	})
	if err != nil || acct.Revision != 1 {
		t.Fatalf("Accounts.CreateAccount: %+v err=%v", acct, err)
	}
	acctUpd, err := (Accounts{}).UpdateAccount(acct.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "web-acct-2",
		ExpectedRevision: 1,
		Institution:      strPtr("招商银行"),
	})
	if err != nil || acctUpd.Revision != 2 {
		t.Fatalf("Accounts.UpdateAccount: %+v err=%v", acctUpd, err)
	}

	// Subscription create -> pause -> cancel (row preserved)
	sub, err := (Subscriptions{}).CreateSubscription(app.SubscriptionWriteRequest{
		IdempotencyKey: "web-sub-1",
		AccountID:      strPtr(acct.AccountID),
		MerchantName:   "B站大会员",
		PriceMinor:     int64Ptr(2500),
		BillingPeriod:  "monthly",
	})
	if err != nil || sub.Revision != 1 {
		t.Fatalf("Subscriptions.CreateSubscription: %+v err=%v", sub, err)
	}
	subPaused, err := (Subscriptions{}).PauseSubscription(sub.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "web-sub-pause",
		ExpectedRevision: 1,
	})
	if err != nil || subPaused.LifecycleStatus != "suspected_stopped" || subPaused.Revision != 2 {
		t.Fatalf("Subscriptions.PauseSubscription: %+v err=%v", subPaused, err)
	}
	subCancelled, err := (Subscriptions{}).CancelSubscription(sub.SubscriptionID, app.SubscriptionWriteRequest{
		IdempotencyKey:   "web-sub-cancel",
		ExpectedRevision: 2,
	})
	if err != nil || subCancelled.LifecycleStatus != "ended" || subCancelled.Revision != 3 {
		t.Fatalf("Subscriptions.CancelSubscription: %+v err=%v", subCancelled, err)
	}
	subList, err := (Subscriptions{}).ListSubscriptions(app.ListSubscriptionsQuery{LifecycleStatus: "all"})
	if err != nil || subList.Total != 1 || subList.Items[0].LifecycleStatus != "ended" {
		t.Fatalf("Subscriptions.ListSubscriptions: %+v err=%v", subList, err)
	}

	// Goal create -> edit -> archive
	goal, err := (Goals{}).CreateGoal(app.GoalWriteRequest{
		IdempotencyKey:    "web-goal-1",
		Name:              "旅行目标",
		TargetDate:        "2027-05-01",
		TargetAmountMinor: int64Ptr(1500000),
	})
	if err != nil || goal.Revision != 1 {
		t.Fatalf("Goals.CreateGoal: %+v err=%v", goal, err)
	}
	goalArch, err := (Goals{}).ArchiveGoal(goal.GoalID, app.GoalWriteRequest{
		IdempotencyKey:   "web-goal-arch",
		ExpectedRevision: 1,
	})
	if err != nil || goalArch.Status != "cancelled" || goalArch.Revision != 2 {
		t.Fatalf("Goals.ArchiveGoal: %+v err=%v", goalArch, err)
	}

	// Venture create -> link -> share cap reject -> unlink -> archive
	v1, err := (Ventures{}).CreateVentureRecord(app.VentureWriteRequest{
		IdempotencyKey: "web-vn-1",
		Name:           "视频事业",
		Kind:           "content",
		StartedOn:      "2026-06-01",
	})
	if err != nil || v1.Revision != 1 {
		t.Fatalf("Ventures.CreateVentureRecord v1: %+v err=%v", v1, err)
	}
	v2, err := (Ventures{}).CreateVentureRecord(app.VentureWriteRequest{
		IdempotencyKey: "web-vn-2",
		Name:           "写作事业",
		Kind:           "content",
		StartedOn:      "2026-07-01",
	})
	if err != nil || v2.Revision != 1 {
		t.Fatalf("Ventures.CreateVentureRecord v2: %+v err=%v", v2, err)
	}
	linked, err := (Ventures{}).LinkVentureSubject(v1.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "web-vn-link-1",
		ExpectedRevision: 1,
		SubjectKind:      "subscription",
		SubjectID:        sub.SubscriptionID,
		Role:             "cost",
		ShareBp:          intPtr(7000),
	})
	if err != nil || linked.Revision != 2 {
		t.Fatalf("Ventures.LinkVentureSubject: %+v err=%v", linked, err)
	}
	if _, err := (Ventures{}).LinkVentureSubject(v2.VentureID, app.VentureLinkRequest{
		IdempotencyKey:   "web-vn-link-exceed",
		ExpectedRevision: 1,
		SubjectKind:      "subscription",
		SubjectID:        sub.SubscriptionID,
		Role:             "cost",
		ShareBp:          intPtr(4000),
	}); app.ErrorCode(err) != app.CodeVentureShareExceeded {
		t.Fatalf("expected YUNSHU_VENTURE_SHARE_EXCEEDED, got %v", err)
	}
	if _, err := (Ventures{}).UnlinkVentureSubject(v1.VentureID, "subscription", sub.SubscriptionID, app.VentureUnlinkRequest{
		IdempotencyKey:   "web-vn-unlink-1",
		ExpectedRevision: 2,
	}); err != nil {
		t.Fatalf("Ventures.UnlinkVentureSubject: %v", err)
	}
	if _, err := (Ventures{}).ArchiveVentureRecord(v1.VentureID, app.VentureWriteRequest{
		IdempotencyKey:   "web-vn-arch-1",
		ExpectedRevision: 3,
	}); err != nil {
		t.Fatalf("Ventures.ArchiveVentureRecord: %v", err)
	}

	// Disable account last
	acctDis, err := (Accounts{}).DisableAccount(acct.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "web-acct-disable",
		ExpectedRevision: 2,
	})
	if err != nil || acctDis.Status != "archived" || acctDis.Revision != 3 {
		t.Fatalf("Accounts.DisableAccount: %+v err=%v", acctDis, err)
	}
}
