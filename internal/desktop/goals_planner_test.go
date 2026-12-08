package desktop

import (
	"context"
	"errors"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/planning"
)

func TestDesktopGoalsPlannerBaselineLifecycle(t *testing.T) {
	st := openTestStore(t)
	svc, _, _ := newTestService(t, st)
	inc := int64(2200000)
	exp := int64(900000)

	realEmpty, err := svc.GoalsScreen()
	if err != nil {
		t.Fatalf("real empty GoalsScreen: %v", err)
	}
	if len(realEmpty.Goals) != 0 || realEmpty.Profile.BaselineSource != "insufficient_data" {
		t.Fatalf("expected empty real goals & insufficient_data, got %+v", realEmpty)
	}

	if _, err := svc.SavePlanningBaseline(app.SavePlanningBaselineRequest{
		MonthlyIncomeMinor:  &inc,
		MonthlyExpenseMinor: &exp,
		Note:                "桌面设置基线",
	}); err != nil {
		t.Fatalf("real SavePlanningBaseline: %v", err)
	}

	a, err := svc.WriteApp()
	if err != nil {
		t.Fatal(err)
	}
	target := int64(1200000)
	g, err := a.CreateGoal(context.Background(), app.GoalWriteRequest{
		IdempotencyKey:    "desk-goal-1",
		Name:              "桌面真实目标",
		TargetDate:        "2027-06-01",
		TargetAmountMinor: &target,
	})
	if err != nil {
		t.Fatalf("CreateGoal: %v", err)
	}

	realEnv := svc.GoalsEnvelope()
	if realEnv.Error != nil || realEnv.DataScope != "plan; dataset=real" || realEnv.Data == nil || len(realEnv.Data.Goals) != 1 {
		t.Fatalf("real GoalsEnvelope = %+v", realEnv)
	}
	simEnv := svc.SimulateEnvelope(g.GoalID, 200000, 0)
	if simEnv.Error != nil || simEnv.DataScope != "plan; dataset=real" || simEnv.Data == nil {
		t.Fatalf("real SimulateEnvelope = %+v", simEnv)
	}
	coordEnv := svc.CoordinateEnvelope(planning.CoordinateInput{
		Goals:        []planning.CoordinateGoalInput{{GoalID: g.GoalID, Enabled: true, Priority: 1, TargetDate: "2027-06-01", PaceMinor: 200000}},
		IncomeMinor:  inc,
		OutflowMinor: exp,
	})
	if coordEnv.Error != nil || coordEnv.DataScope != "plan; dataset=real" || coordEnv.Data == nil {
		t.Fatalf("real CoordinateEnvelope = %+v", coordEnv)
	}

	if err := svc.ClearPlanningBaseline(); err != nil {
		t.Fatalf("real ClearPlanningBaseline: %v", err)
	}
	afterClear, err := svc.GoalsScreen()
	if err != nil || afterClear.Profile.BaselineSource != "insufficient_data" {
		t.Fatalf("expected insufficient_data after clear, got %+v err=%v", afterClear.Profile, err)
	}

	// Verify desktop actor attribution on goal.baseline.* audit events.
	evs, err := a.ListAuditEvents(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	var baselineEvents int
	for _, ev := range evs {
		if ev.Action == app.ActionGoalBaselineUpdate || ev.Action == app.ActionGoalBaselineClear {
			if ev.ActorID != "desktop-user" || ev.Entrypoint != "native" {
				t.Fatalf("baseline audit attribution mismatch: %+v", ev)
			}
			baselineEvents++
		}
	}
	if baselineEvents != 2 {
		t.Fatalf("expected 2 baseline audit events, got %d", baselineEvents)
	}
}

func TestDesktopShockRunwaySQLite(t *testing.T) {
	st := openTestStore(t)
	svc, _, _ := newTestService(t, st)

	emptyEnv := svc.ShockRunwayEnvelope(planning.ShockInput{IncomeStopMonths: 6})
	if emptyEnv.State != model.StateEmpty || emptyEnv.DataScope != "plan; dataset=real; currency=CNY" || emptyEnv.Data == nil {
		t.Fatalf("real empty ShockRunwayEnvelope = %+v", emptyEnv)
	}
	if emptyEnv.Data.LiquidMinor != 0 || emptyEnv.Data.RunwayMonthsJSON != nil {
		t.Fatalf("expected zero liquid / nil runway on empty real DB, got %+v", emptyEnv.Data)
	}

	// Negative validation on invalid ShockInput.
	if _, err := svc.ShockRunway(planning.ShockInput{IncomeStopMonths: -1}); !errors.Is(err, ledger.ErrInvalidArgument) {
		t.Fatalf("invalid IncomeStopMonths err = %v, want ErrInvalidArgument", err)
	}
	badEnv := svc.ShockRunwayEnvelope(planning.ShockInput{OneOffMinor: -10})
	if badEnv.State != model.StateError || badEnv.Error == nil || badEnv.Error.Code != model.CodeInvalidArgument {
		t.Fatalf("invalid OneOffMinor envelope = %+v", badEnv)
	}

	// Populate cash asset, baseline, and goal in real SQLite.
	a, err := svc.WriteApp()
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "desk-shock-cash",
		Name:             "活期现金",
		AssetClass:       "cash",
		MarketValueMinor: 1200000,
		Currency:         "CNY",
	}); err != nil {
		t.Fatalf("CreateAsset: %v", err)
	}
	inc := int64(500000)
	exp := int64(700000)
	debt := int64(200000)
	if _, err := svc.SavePlanningBaseline(app.SavePlanningBaselineRequest{
		IdempotencyKey:          "desk-shock-base",
		MonthlyIncomeMinor:      &inc,
		MonthlyExpenseMinor:     &exp,
		MonthlyDebtServiceMinor: &debt,
	}); err != nil {
		t.Fatalf("SavePlanningBaseline: %v", err)
	}
	if _, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey: "desk-shock-goal",
		Name:           "桌面备选目标",
		TargetDate:     "2027-08-01",
	}); err != nil {
		t.Fatalf("CreateGoal: %v", err)
	}

	realRes, err := svc.ShockRunway(planning.ShockInput{IncomeStopMonths: 0})
	if err != nil {
		t.Fatalf("real ShockRunway: %v", err)
	}
	// Liquid = 1,200,000; Outflow = 700,000 + 200,000 = 900,000; Income = 500,000 => gap = 400,000 => runway = 3.0 months.
	if realRes.LiquidMinor != 1200000 || realRes.MonthlyGapMinor != 400000 || realRes.RunwayMonthsJSON == nil || *realRes.RunwayMonthsJSON != 3.0 {
		t.Fatalf("real ShockRunway = %+v, want liquid=1200000 gap=400000 runway=3.0", realRes)
	}
	if len(realRes.DeferrableGoals) != 1 || realRes.DeferrableGoals[0] != "桌面备选目标" {
		t.Fatalf("expected deferrable goal, got %+v", realRes.DeferrableGoals)
	}

	realEnv := svc.ShockRunwayEnvelope(planning.ShockInput{IncomeStopMonths: 6})
	if realEnv.Error != nil || realEnv.DataScope != "plan; dataset=real; currency=CNY" || realEnv.Data == nil {
		t.Fatalf("real ShockRunwayEnvelope = %+v", realEnv)
	}
}
