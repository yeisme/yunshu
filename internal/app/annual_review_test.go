package app_test

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestAnnualReviewPopulated(t *testing.T) {
	ctx := context.Background()
	clock := fixedClock
	a, _ := openTestApp(t, app.WithClock(func() time.Time { return clock }))
	cat, err := a.CreateCategory(ctx, app.CategoryWriteRequest{IdempotencyKey: "ar-cat", Name: "工作室", Kind: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = a.UpsertDefaultFXRate(ctx, app.FXDefaultRateUpsertRequest{IdempotencyKey: "ar-fx", BaseCurrency: "USD", RateNum: 7, RateDen: 1})
	if err != nil {
		t.Fatal(err)
	}
	_, err = a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{IdempotencyKey: "ar-snap", BaseCurrency: "USD", QuoteCurrency: "CNY", RateNum: 8, RateDen: 1, RateRef: "manual:test", RateTimestamp: "2026-02-01T09:00:00+08:00", StaleAfterSeconds: 30 * 86400})
	if err != nil {
		t.Fatal(err)
	}
	income := recordConfirmedEntry(t, a, "ar-income", "2026-01-01T00:00:00+08:00", "income", "CNY", 10000, "稿费")
	expense := func(key, day, dir, currency string, minor int64, settlement *app.EntrySettlementInput) string {
		t.Helper()
		e, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: key, OccurredAt: day + "T10:00:00+08:00", Direction: dir, Currency: currency, AmountMinor: minor, CategoryID: &cat.CategoryID, MerchantName: strp("画材店"), Settlement: settlement})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = a.ConfirmEntries(ctx, []string{e.EntryID}, app.WriteRequest{IdempotencyKey: key + "-confirm"}); err != nil {
			t.Fatal(err)
		}
		return e.EntryID
	}
	// The January snapshot is absent, February has both a snapshot and a default.
	expense("ar-default", "2026-01-31", "expense", "USD", 100, nil)
	expense("ar-snapshot", "2026-02-01", "expense", "USD", 100, nil)
	settled := expense("ar-settled", "2026-02-02", "expense", "USD", 100, &app.EntrySettlementInput{SettlementMode: "actual_billed", SettlementCurrency: "CNY", SettlementAmountMinor: 755, SettlementDate: "2026-02-02", SourceRef: strp("statement:1")})
	expense("ar-refund", "2026-03-01", "refund", "CNY", 55, nil)
	expense("ar-outside", "2025-12-31", "expense", "CNY", 98765, nil)
	_, err = a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "ar-pending", AmountMinor: 1000000, Direction: "expense"})
	if err != nil {
		t.Fatal(err)
	}
	recordConfirmedEntry(t, a, "ar-transfer", "2026-06-01T10:00:00+08:00", "transfer", "CNY", 88888, "内部转账")
	vn, err := a.CreateVenture(ctx, app.VentureWriteRequest{IdempotencyKey: "ar-venture", Name: "插画工作室", Kind: "content", StartedOn: "2026-01-01"})
	if err != nil {
		t.Fatal(err)
	}
	shareBp := 10000
	link, err := a.LinkVentureSubject(ctx, vn.VentureID, app.VentureLinkRequest{IdempotencyKey: "ar-revenue", ExpectedRevision: vn.Revision, SubjectKind: "entry", SubjectID: income, ShareBp: &shareBp, Role: "revenue"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = a.LinkVentureSubject(ctx, vn.VentureID, app.VentureLinkRequest{IdempotencyKey: "ar-cost", ExpectedRevision: link.Revision, SubjectKind: "entry", SubjectID: settled, ShareBp: &shareBp, Role: "cost"})
	if err != nil {
		t.Fatal(err)
	}
	goal, err := a.CreateGoal(ctx, app.GoalWriteRequest{IdempotencyKey: "ar-goal", Name: "应急金", TargetDate: "2027-05-01"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = a.ArchiveGoal(ctx, goal.GoalID, app.GoalWriteRequest{IdempotencyKey: "ar-achieved", Status: "achieved", ExpectedRevision: goal.Revision})
	if err != nil {
		t.Fatal(err)
	}
	clock = time.Date(2027, 2, 1, 14, 0, 0, 0, model.Shanghai)
	_, err = a.CreateLiability(ctx, app.LiabilityCreateRequest{IdempotencyKey: "ar-liability", Name: "当前欠款", Type: "credit_card", BalanceMinor: int64p(9500), Currency: "CNY"})
	if err != nil {
		t.Fatal(err)
	}
	r, err := a.BuildAnnualReview(ctx, 2026)
	if err != nil {
		t.Fatal(err)
	}
	if r.Year != 2026 || r.AsOf != clock.Format(time.RFC3339) || r.TotalIncomeMinor != 10000 || r.TotalExpenseMinor != 2200 || r.NetSavingsMinor != 7800 || r.SavingsRateBp != 7800 || r.EstimatedFXCount != 1 || r.ActiveMonths != 3 || r.NetWorthMinor != -9500 {
		t.Fatalf("annual totals: %+v", r)
	}
	if r.ReimbursedMinor != 0 || r.NetExpenseAfterReimbMinor != 2200 || r.SideVentureTaxRateBp != 1000 || r.EstimatedSideTaxMinor != 924 {
		t.Fatalf("annual net and estimated tax: %+v", r)
	}
	if len(r.MonthlySeries) != 12 || r.MonthlySeries[0] != (app.AnnualMonthPoint{Month: "2026-01", IncomeMinor: 10000, ExpenseMinor: 700, NetMinor: 9300, SavingsRateBp: 9300}) || r.MonthlySeries[1].ExpenseMinor != 1555 || r.MonthlySeries[2].ExpenseMinor != -55 || r.MonthlySeries[11].NetMinor != 0 {
		t.Fatalf("monthly series: %+v", r.MonthlySeries)
	}
	if len(r.TopCategories) != 1 || r.TopCategories[0] != (app.AnnualCategoryRank{CategoryID: cat.CategoryID, CategoryName: "工作室", ExpenseMinor: 2200, ShareBp: 10000, EntryCount: 4}) || len(r.TopMerchants) != 1 || r.TopMerchants[0] != (app.AnnualMerchantRank{Merchant: "画材店", ExpenseMinor: 2200, EntryCount: 4}) {
		t.Fatalf("category=%+v merchant=%+v", r.TopCategories, r.TopMerchants)
	}
	if r.Ventures != (app.AnnualVentureSummary{VentureCount: 1, TotalRevenueMinor: 10000, TotalCostMinor: 755, TotalNetMinor: 9245, TopVentureName: "插画工作室", TopVentureRevenueMinor: 10000}) || len(r.AchievedGoals) != 1 || r.AchievedGoals[0] != "应急金" {
		t.Fatalf("ventures=%+v goals=%v", r.Ventures, r.AchievedGoals)
	}
	for _, text := range []string{"2026 年度财务年鉴", "¥100.00", "¥22.00", "78.00%", "应急金", "默认汇率", "¥-95.00", "10.00%", "参考税额为 ¥9.24"} {
		if !strings.Contains(r.Markdown, text) {
			t.Errorf("missing %q in %s", text, r.Markdown)
		}
	}
	next, err := a.BuildAnnualReview(ctx, 2027)
	if err != nil || len(next.AchievedGoals) != 0 {
		t.Fatalf("goal leaked into target year: %v, %v", next.AchievedGoals, err)
	}
}

func TestAnnualReviewEmpty(t *testing.T) {
	a, _ := openTestApp(t)
	r, err := a.BuildAnnualReview(context.Background(), 2020)
	if err != nil {
		t.Fatal(err)
	}
	if r.ActiveMonths != 0 || r.TotalIncomeMinor != 0 || r.TotalExpenseMinor != 0 || r.NetWorthMinor != 0 || r.TopCategories == nil || r.TopMerchants == nil || r.AchievedGoals == nil || len(r.MonthlySeries) != 12 || !strings.Contains(r.Markdown, "暂无已确认收支记录") {
		t.Fatalf("empty report: %+v", r)
	}
	for i, p := range r.MonthlySeries {
		if p != (app.AnnualMonthPoint{Month: fmt.Sprintf("2020-%02d", i+1)}) {
			t.Fatalf("month %d: %+v", i+1, p)
		}
	}
}

func TestAnnualReviewDisabledFX(t *testing.T) {
	ctx := context.Background()
	a, _ := openTestApp(t)
	recordConfirmedEntry(t, a, "ar-missing", "2026-08-01T10:00:00+08:00", "expense", "USD", 120, "商户")
	if _, err := a.SetDefaultFXRateEnabled(ctx, "USD", false); err != nil {
		t.Fatal(err)
	}
	if _, err := a.BuildAnnualReview(ctx, 2026); app.ErrorCode(err) != app.CodeCurrencyMixed {
		t.Fatalf("missing FX: %v", err)
	}
}

func TestAnnualReviewConfirmedSettlementRecoveries(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := t.Context()
	expense := recordConfirmedEntry(t, a, "travel", "2025-11-01T12:00:00+08:00", "expense", "USD", 200, "Trip")
	claim, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{IdempotencyKey: "trip", Title: "Trip", Currency: "USD"})
	if err != nil {
		t.Fatal(err)
	}
	claim, err = a.AddReimbursementItem(ctx, claim.ClaimID, app.ReimbursementItemAddRequest{IdempotencyKey: "trip-item", ExpectedRevision: claim.Revision, EntryID: expense, ClaimedMinor: 200})
	if err != nil {
		t.Fatal(err)
	}
	claim, err = a.TransitionReimbursementClaim(ctx, claim.ClaimID, app.ReimbursementTransitionRequest{IdempotencyKey: "trip-submit", ExpectedRevision: claim.Revision, TargetStatus: "submitted"})
	if err != nil {
		t.Fatal(err)
	}
	transfer := recordConfirmedEntry(t, a, "payment", "2025-12-31T12:00:00+08:00", "transfer", "USD", 200, "Bank")
	if _, err := a.RecordEntrySettlement(ctx, transfer, app.EntrySettlementWriteRequest{IdempotencyKey: "payment-fx", Reason: "statement", EntrySettlementInput: app.EntrySettlementInput{SettlementCurrency: "CNY", SettlementAmountMinor: 1500, SettlementMode: "actual_billed", SettlementDate: "2025-12-31"}}); err != nil {
		t.Fatal(err)
	}
	pending := budgetEntry(t, a, "pending-payment", "2026-11-01T12:00:00+08:00", "USD", "income", 50, nil, false)
	for _, tc := range []struct {
		id, day      string
		settledMinor int64
	}{{transfer, "2025-12-31", 20}, {transfer, "2026-01-01", 100}, {pending, "2026-11-01", 50}} {
		claim, err = a.RecordReimbursementSettlement(ctx, claim.ClaimID, app.ReimbursementSettlementRequest{IdempotencyKey: "settle-" + tc.day, ExpectedRevision: claim.Revision, EntryID: tc.id, SettledOn: tc.day, SettledMinor: tc.settledMinor})
		if err != nil {
			t.Fatal(err)
		}
	}
	r, err := a.BuildAnnualReview(ctx, 2025)
	if err != nil || r.ReimbursedMinor != 150 || r.TotalExpenseMinor != 1440 || r.NetExpenseAfterReimbMinor != 1290 {
		t.Fatalf("2025: %+v %v", r, err)
	}
	r, err = a.BuildAnnualReview(ctx, 2026)
	if err != nil || r.ReimbursedMinor != 750 || r.NetExpenseAfterReimbMinor != 0 || r.SideVentureTaxRateBp != 0 || r.EstimatedSideTaxMinor != 0 || !strings.Contains(r.Markdown, "已收回报销款 ¥7.50，扣除报销后支出 ¥0.00") || strings.Contains(r.Markdown, "参考税额为") {
		t.Fatalf("2026: %+v %v", r, err)
	}
}
