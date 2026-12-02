package app_test

import (
	"context"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/planning"
)

func i64(v int64) *int64 { return &v }

func TestAppGoalsPlannerEmptyObservedManualFXAndAudit(t *testing.T) {
	ctx := context.Background()
	a, _ := openTestApp(t)

	// 1. Empty real DB returns 0 goals, non-nil slices, and insufficient_data baseline.
	emptyScreen, err := a.BuildGoalsScreen(ctx)
	if err != nil {
		t.Fatalf("empty BuildGoalsScreen: %v", err)
	}
	if emptyScreen.Goals == nil || len(emptyScreen.Goals) != 0 || emptyScreen.Achieved == nil || len(emptyScreen.Achieved) != 0 {
		t.Fatalf("expected empty non-nil slices, got goals=%#v achieved=%#v", emptyScreen.Goals, emptyScreen.Achieved)
	}
	if emptyScreen.Profile.BaselineSource != "insufficient_data" || emptyScreen.Profile.SurplusMinor != 0 || emptyScreen.Profile.HasManualBaseline {
		t.Fatalf("expected insufficient_data baseline, got %+v", emptyScreen.Profile)
	}
	if emptyScreen.Meta.DataScope != "plan; dataset=real" {
		t.Fatalf("expected real DataScope, got %q", emptyScreen.Meta.DataScope)
	}

	// 2. Negative baseline validation cases.
	if _, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("nil income must fail with invalid argument, got %v", err)
	}
	if _, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{MonthlyIncomeMinor: i64(0)}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("zero income must fail with invalid argument, got %v", err)
	}
	if _, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{MonthlyIncomeMinor: i64(-100)}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("negative income must fail with invalid argument, got %v", err)
	}
	if _, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{
		MonthlyIncomeMinor:  i64(2000000),
		MonthlyExpenseMinor: i64(-1),
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("negative expense must fail with invalid argument, got %v", err)
	}
	if _, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{
		MonthlyIncomeMinor:      i64(2000000),
		MonthlyDebtServiceMinor: i64(-1),
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("negative debt_service must fail with invalid argument, got %v", err)
	}

	// 3. Create 2 active goals (one known target, one unknown target) + 1 achieved goal.
	g1, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "gp-goal-1",
		Name:              "应急备用金",
		TargetDate:        "2027-05-20",
		TargetAmountMinor: i64(1000000), // 10,000 CNY
	})
	if err != nil {
		t.Fatalf("CreateGoal 1: %v", err)
	}
	gUnknown, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey: "gp-goal-unknown",
		Name:           "待定预算目标",
		TargetDate:     "2028-01-01",
	})
	if err != nil {
		t.Fatalf("CreateGoal unknown: %v", err)
	}
	gDone, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "gp-goal-done",
		Name:              "已达成目标",
		TargetDate:        "2026-10-01",
		TargetAmountMinor: i64(500000),
	})
	if err != nil {
		t.Fatalf("CreateGoal done: %v", err)
	}
	if _, err := a.ArchiveGoal(ctx, gDone.GoalID, app.GoalWriteRequest{
		IdempotencyKey:   "gp-goal-done-ach",
		ExpectedRevision: 1,
		Status:           "achieved",
	}); err != nil {
		t.Fatalf("ArchiveGoal achieved: %v", err)
	}

	// 4. Link CNY asset and USD asset (without FX snapshot yet):
	//    - With default USD=7.20 enabled, SavedMinor = 200,000 + 72,000 = 272,000 and FXMissing=false.
	//    - After disabling USD default rate, FXMissing=true and CNY-only SavedMinor=200,000.
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "gp-ast-cny",
		Name:             "活期储蓄",
		AssetClass:       "cash",
		MarketValueMinor: 200000, // 2,000 CNY
		Currency:         "CNY",
		GoalID:           &g1.GoalID,
		AutoInflowMinor:  i64(50000), // 500 CNY/mo
	}); err != nil {
		t.Fatalf("CreateAsset CNY: %v", err)
	}
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "gp-ast-usd",
		Name:             "美元存款",
		AssetClass:       "cash",
		MarketValueMinor: 10000, // 100 USD
		Currency:         "USD",
		GoalID:           &g1.GoalID,
	}); err != nil {
		t.Fatalf("CreateAsset USD: %v", err)
	}

	defaultFXScreen, err := a.BuildGoalsScreen(ctx)
	if err != nil {
		t.Fatalf("BuildGoalsScreen default FX: %v", err)
	}
	if defaultFXScreen.Goals[0].FXMissing || defaultFXScreen.Goals[0].Progress.SavedMinor != 272000 {
		t.Fatalf("expected default USD=7.20 SavedMinor=272000 FXMissing=false, got %+v", defaultFXScreen.Goals[0])
	}

	if _, err := a.SetDefaultFXRateEnabled(ctx, "USD", false); err != nil {
		t.Fatalf("disable USD default rate: %v", err)
	}

	missingFXScreen, err := a.BuildGoalsScreen(ctx)
	if err != nil {
		t.Fatalf("BuildGoalsScreen missing FX: %v", err)
	}
	if len(missingFXScreen.Goals) != 2 || len(missingFXScreen.Achieved) != 1 {
		t.Fatalf("goals=%d achieved=%d", len(missingFXScreen.Goals), len(missingFXScreen.Achieved))
	}
	if !missingFXScreen.Goals[0].FXMissing || missingFXScreen.Goals[0].Progress.SavedMinor != 200000 {
		t.Fatalf("expected FXMissing=true and CNY-only saved=200000, got %+v", missingFXScreen.Goals[0])
	}
	if missingFXScreen.Goals[1].GoalID != gUnknown.GoalID || missingFXScreen.Goals[1].TargetAmountMinor != nil || missingFXScreen.Goals[1].Feasibility.Tier != "insufficient_data" {
		t.Fatalf("unknown target goal should stay nil + insufficient_data, got %+v", missingFXScreen.Goals[1])
	}

	// 5. Record USD/CNY FX snapshot (7.00) -> fx_missing clears and USD converts into SavedMinor.
	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "gp-fx-usd-cny",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           7,
		RateDen:           1,
		RateRef:           "manual:usd_cny",
		RateTimestamp:     "2026-11-20T10:00:00+08:00",
		StaleAfterSeconds: 30 * 86400,
	}); err != nil {
		t.Fatalf("RecordFXSnapshot: %v", err)
	}

	// 6. Save manual baseline -> baseline_source="manual", pace allocated, simulation & coordinate work!
	savedBase, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{
		IdempotencyKey:          "gp-base-1",
		MonthlyIncomeMinor:      i64(2500000), // 25,000 CNY
		MonthlyExpenseMinor:     i64(1000000), // 10,000 CNY
		MonthlyDebtServiceMinor: i64(200000),  // 2,000 CNY
		Note:                    "税后固定薪资基线",
	})
	if err != nil || savedBase.BaselineID != "default" {
		t.Fatalf("SavePlanningBaseline: %+v err=%v", savedBase, err)
	}
	liveSvc, err := a.BuildLivePlanningService(ctx)
	if err != nil {
		t.Fatalf("BuildLivePlanningService: %v", err)
	}
	screen, err := liveSvc.Goals()
	if err != nil {
		t.Fatalf("liveSvc.Goals: %v", err)
	}
	if screen.Profile.BaselineSource != "manual" || !screen.Profile.HasManualBaseline || screen.Profile.SurplusMinor != 1300000 || screen.Profile.BaselineNote != "税后固定薪资基线" {
		t.Fatalf("manual profile mismatch: %+v", screen.Profile)
	}
	goal1 := screen.Goals[0]
	// 200,000 CNY + 100 USD * 7 = 270,000 CNY
	if goal1.FXMissing || goal1.Progress.SavedMinor != 270000 || goal1.Progress.AutoInflowMinor != 50000 {
		t.Fatalf("goal1 FX/progress mismatch: %+v", goal1)
	}
	if goal1.Pace.VMinor <= 0 || goal1.ProjectedDate == nil || goal1.Feasibility.Tier != "easy" {
		t.Fatalf("goal1 pace/projection/feasibility mismatch: %+v", goal1)
	}
	sim, err := liveSvc.Simulate(g1.GoalID, 200000, 0)
	if err != nil || sim.ProjectedDate == nil {
		t.Fatalf("liveSvc.Simulate: %+v err=%v", sim, err)
	}
	coord, err := liveSvc.Coordinate(planningCoordInput(g1.GoalID, screen.Profile))
	if err != nil || coord.State != model.StateComplete || len(coord.Allocation) != 1 {
		t.Fatalf("liveSvc.Coordinate: %+v err=%v", coord, err)
	}

	// 7. ClearPlanningBaseline reverts to insufficient_data (no confirmed income entries yet).
	if err := a.ClearPlanningBaseline(ctx); err != nil {
		t.Fatalf("ClearPlanningBaseline: %v", err)
	}
	gotBase, err := a.GetPlanningBaseline(ctx)
	if err != nil || gotBase.BaselineID != "" || gotBase.MonthlyIncomeMinor != nil {
		t.Fatalf("GetPlanningBaseline after clear: %+v err=%v", gotBase, err)
	}
	revertedScreen, err := a.BuildGoalsScreen(ctx)
	if err != nil {
		t.Fatalf("BuildGoalsScreen after clear: %v", err)
	}
	if revertedScreen.Profile.BaselineSource != "insufficient_data" || revertedScreen.Profile.HasManualBaseline {
		t.Fatalf("expected revert to insufficient_data, got %+v", revertedScreen.Profile)
	}

	// 8. Confirmed ledger income entry switches BaselineSource to "observed".
	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "gp-inc-record-1",
		OccurredAt:     "2026-11-10T10:00:00+08:00",
		AmountMinor:    1800000,
		Currency:       "CNY",
		Direction:      "income",
		MerchantName:   strp("公司发薪"),
	})
	if err != nil {
		t.Fatalf("RecordEntry income: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{
		IdempotencyKey: "gp-inc-confirm-1",
	}); err != nil {
		t.Fatalf("ConfirmEntries income: %v", err)
	}
	obsScreen, err := a.BuildGoalsScreen(ctx)
	if err != nil {
		t.Fatalf("BuildGoalsScreen observed: %v", err)
	}
	if obsScreen.Profile.BaselineSource != "observed" || obsScreen.Profile.IncomeMinor != 1800000 {
		t.Fatalf("expected observed income=1800000, got %+v", obsScreen.Profile)
	}

	// 9. Verify full audit chain integrity including goal.baseline.update / clear.
	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid {
		t.Fatalf("VerifyAuditChain failed: %+v err=%v", chain, err)
	}
}

func planningCoordInput(goalID string, profile planning.Profile) planning.CoordinateInput {
	return planning.CoordinateInput{
		Goals: []planning.CoordinateGoalInput{
			{GoalID: goalID, Enabled: true, Priority: 1, TargetDate: "2027-05-20", PaceMinor: 200000},
		},
		IncomeMinor:      profile.IncomeMinor,
		OutflowMinor:     profile.ExpenseMinor,
		DebtServiceMinor: profile.DebtServiceMinor,
		Investment:       planning.CoordinateInvestment{AllocationRatio: 1, AnnualRate: 0},
	}
}
