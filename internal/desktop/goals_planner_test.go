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

const minimalDemoGoalsPlan = `{
  "as_of": "2026-11-21T15:00:00+08:00",
  "assumption_set_id": "asm_v10_demo",
  "data_note": "demo",
  "profile": {
    "income_minor": 2400000,
    "expense_minor": 960000,
    "debt_service_minor": 0,
    "surplus_minor": 1440000,
    "income_basis": "demo",
    "expense_basis": "demo"
  },
  "goals": [{
    "goal_id": "goal_demo_trip",
    "name": "Demo Trip",
    "short_name": "Trip",
    "kind": "one_time",
    "category": "travel",
    "currency": "CNY",
    "priority_rank": 1,
    "target_date": "2027-01-23",
    "funds_needed_by": "2027-01-15",
    "lead_reason": "",
    "date_flexibility": "fixed",
    "max_delay_months": 0,
    "target_amount_minor": 1600000,
    "extra_costs": [],
    "loan_plan": [],
    "pace": {"v_minor": 200000, "source": "planned"},
    "progress": {"saved_minor": 860000, "paid_minor": 486000, "total_minor": 1346000, "need_minor": 1600000, "remain_minor": 254000, "pct": 0.84125, "auto_inflow_minor": 0},
    "required_monthly": {"n": 2, "pmt_minor": 127000, "pmt_r2_minor": 125500},
    "feasibility": {"tier": "easy", "label": "轻松达成", "reasons": [], "levers": [], "bucket": "cash"}
  }],
  "achieved": [],
  "assets": [],
  "liabilities": [],
  "net_worth_series": [],
  "net_worth_change": {"delta_minor": 0, "savings_minor": 0, "market_minor": 0, "depreciation_minor": 0},
  "health": []
}`

func TestDesktopGoalsPlannerDemoIsolationAndRealBaselineLifecycle(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	demoSvc := planning.NewDemo([]byte(minimalDemoGoalsPlan))
	inc := int64(2200000)
	exp := int64(900000)

	// 1. Demo mode delegates reads to demoSvc and rejects baseline writes.
	rt.setDataset(DatasetDemo)
	demoGoals, err := svc.GoalsScreen(demoSvc)
	if err != nil || len(demoGoals.Goals) != 1 || demoGoals.Goals[0].GoalID != "goal_demo_trip" {
		t.Fatalf("demo GoalsScreen = %+v err=%v", demoGoals, err)
	}
	demoEnv := svc.GoalsEnvelope(demoSvc)
	if demoEnv.DataScope != "plan; dataset=demo" {
		t.Fatalf("demo GoalsEnvelope DataScope = %q", demoEnv.DataScope)
	}
	demoCoordDefault := svc.CoordinateEnvelope(demoSvc, planning.CoordinateInput{})
	if demoCoordDefault.State != model.StateComplete || demoCoordDefault.Data == nil || len(demoCoordDefault.Data.Allocation) != 1 {
		t.Fatalf("demo default CoordinateEnvelope = %+v", demoCoordDefault)
	}
	demoCoordMissingIncome := svc.CoordinateEnvelope(demoSvc, planning.CoordinateInput{
		Goals: []planning.CoordinateGoalInput{{GoalID: "goal_demo_trip", Enabled: true, Priority: 1, TargetDate: "2027-01-15"}},
	})
	if demoCoordMissingIncome.State != model.StateEmpty {
		t.Fatalf("explicit goals with zero income must remain empty, got %+v", demoCoordMissingIncome)
	}
	if base, err := svc.GetPlanningBaseline(); err != nil || base.BaselineID != "" {
		t.Fatalf("demo GetPlanningBaseline = %+v err=%v", base, err)
	}
	if _, err := svc.SavePlanningBaseline(app.SavePlanningBaselineRequest{MonthlyIncomeMinor: &inc}); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo SavePlanningBaseline err = %v", err)
	}
	if err := svc.ClearPlanningBaseline(); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo ClearPlanningBaseline err = %v", err)
	}

	// 2. Real mode starts empty (never leaks demo goals) and supports baseline + goal roundtrip.
	rt.setDataset(DatasetReal)
	realEmpty, err := svc.GoalsScreen(demoSvc)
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

	realEnv := svc.GoalsEnvelope(demoSvc)
	if realEnv.Error != nil || realEnv.DataScope != "plan; dataset=real" || realEnv.Data == nil || len(realEnv.Data.Goals) != 1 {
		t.Fatalf("real GoalsEnvelope = %+v", realEnv)
	}
	simEnv := svc.SimulateEnvelope(demoSvc, g.GoalID, 200000, 0)
	if simEnv.Error != nil || simEnv.DataScope != "plan; dataset=real" || simEnv.Data == nil {
		t.Fatalf("real SimulateEnvelope = %+v", simEnv)
	}
	coordEnv := svc.CoordinateEnvelope(demoSvc, planning.CoordinateInput{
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
	afterClear, err := svc.GoalsScreen(demoSvc)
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

func TestDesktopShockRunwayDemoIsolationAndRealSQLite(t *testing.T) {
	st := openTestStore(t)
	svc, rt, _ := newTestService(t, st)
	demoSvc := planning.DefaultDemo()

	// Demo mode delegates directly to demoSvc.
	rt.setDataset(DatasetDemo)
	demoRes, err := svc.ShockRunway(demoSvc, planning.ShockInput{})
	if err != nil || demoRes.LiquidMinor != 6630000 {
		t.Fatalf("demo ShockRunway = %+v err=%v", demoRes, err)
	}
	demoEnv := svc.ShockRunwayEnvelope(demoSvc, planning.ShockInput{})
	if demoEnv.DataScope != "plan; dataset=demo; currency=CNY" || demoEnv.Data == nil {
		t.Fatalf("demo ShockRunwayEnvelope = %+v", demoEnv)
	}

	// Real mode starts empty (never leaks demo data).
	rt.setDataset(DatasetReal)
	emptyEnv := svc.ShockRunwayEnvelope(demoSvc, planning.ShockInput{IncomeStopMonths: 6})
	if emptyEnv.State != model.StateEmpty || emptyEnv.DataScope != "plan; dataset=real; currency=CNY" || emptyEnv.Data == nil {
		t.Fatalf("real empty ShockRunwayEnvelope = %+v", emptyEnv)
	}
	if emptyEnv.Data.LiquidMinor != 0 || emptyEnv.Data.RunwayMonthsJSON != nil {
		t.Fatalf("expected zero liquid / nil runway on empty real DB, got %+v", emptyEnv.Data)
	}

	// Negative validation on invalid ShockInput.
	if _, err := svc.ShockRunway(demoSvc, planning.ShockInput{IncomeStopMonths: -1}); !errors.Is(err, ledger.ErrInvalidArgument) {
		t.Fatalf("invalid IncomeStopMonths err = %v, want ErrInvalidArgument", err)
	}
	badEnv := svc.ShockRunwayEnvelope(demoSvc, planning.ShockInput{OneOffMinor: -10})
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

	realRes, err := svc.ShockRunway(nil, planning.ShockInput{IncomeStopMonths: 0})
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

	realEnv := svc.ShockRunwayEnvelope(nil, planning.ShockInput{IncomeStopMonths: 6})
	if realEnv.Error != nil || realEnv.DataScope != "plan; dataset=real; currency=CNY" || realEnv.Data == nil {
		t.Fatalf("real ShockRunwayEnvelope = %+v", realEnv)
	}
}
