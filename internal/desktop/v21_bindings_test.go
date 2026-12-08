package desktop

import (
	"testing"
	"yunshu/internal/app"
)

func TestV21BindingsEndToEnd(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	day := "2026-11-01"
	amount := int64(10000)
	create := func(name string) string {
		t.Helper()
		r, err := svc.CreateUnifiedAccount(app.UnifiedAccountCreateRequest{Kind: "cash_account", AccountWriteRequest: app.AccountWriteRequest{IdempotencyKey: name, Name: name, OpeningBalanceDate: &day, OpeningBalanceMinor: &amount}})
		if err != nil {
			t.Fatal(err)
		}
		return r.AccountID
	}
	from, to := create("wallet"), create("savings")
	tr := app.TransferCreateRequest{FromAccountID: from, ToAccountID: to, Currency: "CNY", BusinessDate: day, AmountMinor: 200, IdempotencyKey: "transfer"}
	transfer, err := svc.CreateTransfer(tr)
	if err != nil {
		t.Fatal(err)
	}
	list, err := svc.ListTransfers(app.TransferListQuery{})
	if err != nil || list.Total != 1 || list.Items[0].TransferGroupID != transfer.TransferGroupID {
		t.Fatal(list, err)
	}
	if _, err := svc.VoidTransfer(transfer.TransferGroupID, app.WriteRequest{IdempotencyKey: "void"}); err != nil {
		t.Fatal(err)
	}
	sub, err := Command(svc, (*app.App).CreateSubscription, app.SubscriptionWriteRequest{IdempotencyKey: "sub", MerchantName: "music", AccountID: &from, BillingPeriod: "monthly"})
	if err != nil {
		t.Fatal(err)
	}
	fee := int64(250)
	book, err := svc.BookCharge(app.SubscriptionBookChargeRequest{IdempotencyKey: "charge", AccountID: from, SubscriptionID: sub.SubscriptionID, BillingCycleKey: "2026-11", AmountMinor: &fee, BusinessDate: day})
	if err != nil {
		t.Fatal(err)
	}
	links, err := svc.ListChargeLinks(sub.SubscriptionID)
	if err != nil || len(links) != 1 || links[0] != book.Link {
		t.Fatal(links, err)
	}
	center, err := svc.MonthlyCenter("2026-11")
	if err != nil || center.FixedExpenseMinor == nil || *center.FixedExpenseMinor != 250 {
		t.Fatal(center, err)
	}
	balances, err := svc.ListAccountBalances(day)
	if err != nil || balances.NetWorthMinor == nil || *balances.NetWorthMinor != 19750 {
		t.Fatal(balances, err)
	}
	rec, err := svc.ReconcileBalance(app.AccountReconcileRequest{AccountID: from, Mode: "snapshot_only", ActualBalanceMinor: 1234, AsOfDate: day, IdempotencyKey: "reconcile"})
	if err != nil || *rec.Account.ComputedBalanceMinor != 1234 {
		t.Fatal(rec, err)
	}
	rt.setDataset(DatasetDemo)
	if _, err := svc.CreateTransfer(tr); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatal(err)
	}
	if list, err := svc.ListTransfers(app.TransferListQuery{}); err != nil || len(list.Items) != 0 {
		t.Fatal(list, err)
	}
	zero := int64(0)
	schedule, err := svc.PreviewLoanSchedule(app.LoanScheduleRequest{Method: "equal_principal", PrincipalMinor: 100, AnnualRateBps: &zero, TotalMonths: 2, StartDate: day})
	if err != nil || len(schedule.Schedule) != 2 {
		t.Fatal(schedule, err)
	}
	bps := int64(345)
	zeroPrepaySchedule, err := svc.PreviewLoanSchedule(app.LoanScheduleRequest{
		Method:          "equal_installment",
		PrincipalMinor:  100_000_000,
		AnnualRateBps:   &bps,
		TotalMonths:     360,
		StartDate:       "2026-11-30",
		PrepaymentMinor: 0,
		PrepaymentMode:  "shorten_term",
	})
	if err != nil || len(zeroPrepaySchedule.Schedule) != 360 {
		t.Fatalf("demo PreviewLoanSchedule(prepayment_minor=0, shorten_term) = len %d err=%v", len(zeroPrepaySchedule.Schedule), err)
	}
	demoCenter, err := svc.MonthlyCenter("2026-11")
	if err != nil {
		t.Fatalf("demo MonthlyCenter(2026-11): %v", err)
	}
	if demoCenter.TotalIncomeMinor == nil || *demoCenter.TotalIncomeMinor != 2_400_000 {
		t.Fatalf("demo MonthlyCenter income = %v, want 2400000", demoCenter.TotalIncomeMinor)
	}
	if demoCenter.FixedExpenseMinor == nil || *demoCenter.FixedExpenseMinor <= 0 || demoCenter.DiscretionaryExpenseMinor == nil || *demoCenter.DiscretionaryExpenseMinor <= 0 {
		t.Fatalf("demo MonthlyCenter expenses should be positive: fixed=%v disc=%v", demoCenter.FixedExpenseMinor, demoCenter.DiscretionaryExpenseMinor)
	}
	if demoCenter.NetSavingsMinor == nil || demoCenter.SavingsRate == nil || len(demoCenter.Waterfall) != 4 {
		t.Fatalf("demo MonthlyCenter missing savings/waterfall: %+v", demoCenter)
	}
}
