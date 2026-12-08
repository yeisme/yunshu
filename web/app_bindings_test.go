package main

import (
	"reflect"
	"testing"

	"yunshu/internal/app"
)

func int64Ptr(v int64) *int64 { return &v }
func strPtr(v string) *string { return &v }

func TestS3BindingsEndToEnd(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)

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

	// Disable account last
	acctDis, err := (Accounts{}).DisableAccount(acct.AccountID, app.AccountWriteRequest{
		IdempotencyKey:   "web-acct-disable",
		ExpectedRevision: 2,
	})
	if err != nil || acctDis.Status != "archived" || acctDis.Revision != 3 {
		t.Fatalf("Accounts.DisableAccount: %+v err=%v", acctDis, err)
	}
}

// The desktop category editor must persist its optional fields with the same
// idempotency and revision checks as the category itself.
func TestCategoryBindingPersistsEditorFields(t *testing.T) {
	st := testStore(t)
	installTestStore(t, st)
	limit := int64(12500)
	details := &app.CategoryDetails{IconKey: "coffee", GroupTag: "flexible", MonthlyBudgetMinor: &limit, Note: "每月核对"}
	req := app.CategoryWriteRequest{IdempotencyKey: "category-editor-create", Name: "咖啡豆", Kind: "expense", Details: details}
	c := Category{}
	created, err := c.Create(req)
	if err != nil {
		t.Fatal(err)
	}
	replay, err := c.Create(req)
	if err != nil || !replay.IdempotentReplay || replay.CategoryID != created.CategoryID {
		t.Fatal(replay, err)
	}
	other := *details
	other.Note = "不同请求"
	req.Details = &other
	if _, err = c.Create(req); app.ErrorCode(err) != app.CodeIdempotencyConflict {
		t.Fatal(err)
	}
	reopened, err := OpenStore(st.Path())
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	installTestStore(t, reopened)
	list, err := c.List(app.ListCategoriesQuery{})
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range list.Items {
		if item.CategoryID == created.CategoryID {
			found = reflect.DeepEqual(item.Details, details)
		}
	}
	if !found {
		t.Fatal("category details missing after reopen")
	}
	updated, err := c.Update(created.CategoryID, app.CategoryWriteRequest{IdempotencyKey: "category-rename", ExpectedRevision: 1, Name: "咖啡"})
	if err != nil || !reflect.DeepEqual(updated.Category.Details, details) {
		t.Fatal(updated, err)
	}
	onlyDetails := app.CategoryWriteRequest{IdempotencyKey: "category-details", ExpectedRevision: updated.Revision, Details: &other}
	changed, err := c.Update(created.CategoryID, onlyDetails)
	if err != nil || !reflect.DeepEqual(changed.Category.Details, &other) || changed.Category.Name != updated.Category.Name {
		t.Fatalf("details-only edit = %+v, %v", changed, err)
	}
	onlyDetails.IdempotencyKey = "category-unchanged"
	onlyDetails.ExpectedRevision = changed.Revision
	if _, err := c.Update(created.CategoryID, onlyDetails); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("unchanged details = %v", err)
	}
}
