package main

import (
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/planning"
)

func useDataset(t *testing.T, key string) {
	t.Helper()
	if _, err := (Workspace{}).SetDataset(key); err != nil {
		t.Fatal(err)
	}
}

func TestRealSnapshotFollowsAggregationSpec(t *testing.T) {
	store := testStore(t)
	if err := store.Seed(buildReal()); err != nil {
		t.Fatal(err)
	}
	installTestStore(t, store)
	useDataset(t, "real")
	s, err := Ledger{}.Today()
	if err != nil {
		t.Fatal(err)
	}
	d := s.Data
	if d.Mtd.TotalMinor == nil || *d.Mtd.TotalMinor != 119750 {
		t.Fatalf("mtd = %v, want 119750 (pending ¥21.50 must not count)", d.Mtd.TotalMinor)
	}
	if d.Comparison.State != "not_comparable" || d.Comparison.Ratio != nil || d.Comparison.DeltaMinor != nil {
		t.Fatalf("comparison = %+v, want not_comparable with no delta or ratio", d.Comparison)
	}
	if d.Pending.Count != 1 || d.Pending.AmountMinor == nil || *d.Pending.AmountMinor != 2150 {
		t.Fatalf("pending = %+v", d.Pending)
	}
	states := map[string]string{}
	for _, p := range d.Daily {
		states[p.BusinessDate] = p.State
	}
	for day, want := range map[string]string{"2026-11-01": "observed", "2026-11-02": "no_record", "2026-11-21": "no_record", "2026-11-22": "future"} {
		if states[day] != want {
			t.Errorf("%s = %s, want %s", day, states[day], want)
		}
	}
	if m := d.MonthlyTrend[4]; m.State != "missing_coverage" || m.TotalMinor != nil {
		t.Errorf("October = %+v, want missing_coverage with null total", m)
	}
	if d.Budget.State != "unavailable" || d.Budget.Ratio != nil {
		t.Errorf("budget = %+v, want unavailable without income", d.Budget)
	}
}

func TestDemoIsComparable(t *testing.T) {
	installTestStore(t, testStore(t))
	useDataset(t, "demo")
	defer useDataset(t, "real")
	c, _ := Ledger{}.Compare()
	if c.State != "comparable" || c.Ratio == nil || c.DeltaMinor == nil {
		t.Fatalf("demo comparison = %+v, want comparable", c)
	}
	cats, _ := Ledger{}.CategoryBreakdown()
	var sum int64
	for _, r := range cats {
		sum += r.AmountMinor
	}
	m, _ := Ledger{}.MonthSpend()
	if sum != *m.TotalMinor {
		t.Fatalf("categories sum %d != mtd %d", sum, *m.TotalMinor)
	}
}

func TestSimulateReproducesPlanVectors(t *testing.T) {
	installTestStore(t, testStore(t))
	useDataset(t, "demo")
	defer useDataset(t, "real")
	for _, c := range []struct {
		goal      string
		pace      int64
		required  int64
		projected string
	}{
		{"goal_trip", 200000, 127000, "2027-01-10"},   // V2, V3
		{"goal_house", 900000, 1033200, "2030-03-10"}, // V4, V5
		{"goal_car", 150000, 371700, "2029-05-10"},    // V6
	} {
		r, err := Planner{}.Simulate(c.goal, c.pace, 0)
		if err != nil {
			t.Fatal(err)
		}
		if r.RequiredMonthlyMinor != c.required || r.ProjectedDate == nil || *r.ProjectedDate != c.projected {
			t.Errorf("%s: got required %d projected %v, want %d %s", c.goal, r.RequiredMonthlyMinor, r.ProjectedDate, c.required, c.projected)
		}
	}
	bs, _ := BalanceSheet{}.Snapshot()
	if bs.Health[0].Metrics.NetWorthMinor != 46347635 { // V13
		t.Errorf("net worth = %d, want 46347635", bs.Health[0].Metrics.NetWorthMinor)
	}
}

func TestRealGoalsPlannerEndToEndAndNegativeCases(t *testing.T) {
	installTestStore(t, testStore(t))

	// 1. Empty real DB returns 0 goals & baseline_source == "insufficient_data" (zero demo leak).
	useDataset(t, "real")
	emptyGoals, err := Planner{}.Goals()
	if err != nil {
		t.Fatalf("real empty Planner.Goals: %v", err)
	}
	if len(emptyGoals.Goals) != 0 || len(emptyGoals.Achieved) != 0 || emptyGoals.Profile.BaselineSource != "insufficient_data" {
		t.Fatalf("expected 0 goals & insufficient_data on empty real DB, got %+v", emptyGoals)
	}
	emptyEnv := envelopePlanner{}.Goals()
	if emptyEnv.Error != nil || emptyEnv.DataScope != "plan; dataset=real" || emptyEnv.Data == nil || len(emptyEnv.Data.Goals) != 0 {
		t.Fatalf("real empty envelopePlanner.Goals = %+v", emptyEnv)
	}

	// 2. Demo writes rejected, negative baseline rejected.
	useDataset(t, "demo")
	posIncome := int64(2000000)
	if _, err := (Planner{}).SavePlanningBaseline(app.SavePlanningBaselineRequest{MonthlyIncomeMinor: &posIncome}); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo SavePlanningBaseline err = %v", err)
	}
	if err := (Planner{}).ClearPlanningBaseline(); app.ErrorCode(err) != model.CodePermissionDenied {
		t.Fatalf("demo ClearPlanningBaseline err = %v", err)
	}

	useDataset(t, "real")
	neg := int64(-100)
	if _, err := (Planner{}).SavePlanningBaseline(app.SavePlanningBaselineRequest{MonthlyIncomeMinor: &neg}); app.ErrorCode(err) != model.CodeInvalidArgument {
		t.Fatalf("negative income SavePlanningBaseline err = %v", err)
	}
	if _, err := (Planner{}).SavePlanningBaseline(app.SavePlanningBaselineRequest{
		MonthlyIncomeMinor:  &posIncome,
		MonthlyExpenseMinor: &neg,
	}); app.ErrorCode(err) != model.CodeInvalidArgument {
		t.Fatalf("negative expense SavePlanningBaseline err = %v", err)
	}

	// 3. Goal + linked USD asset uses default fixed USD=7.20 when enabled, and sets fx_missing=true when disabled.
	target := int64(1500000)
	g, err := (Goals{}).CreateGoal(app.GoalWriteRequest{
		IdempotencyKey:    "web-real-goal-1",
		Name:              "真实目标",
		TargetDate:        "2027-08-01",
		TargetAmountMinor: &target,
	})
	if err != nil {
		t.Fatalf("Goals.CreateGoal: %v", err)
	}
	if _, err := (BalanceSheet{}).CreateAsset(app.AssetCreateRequest{
		IdempotencyKey:   "web-real-ast-usd",
		Name:             "美元资产",
		AssetClass:       "cash",
		MarketValueMinor: 50000,
		Currency:         "USD",
		GoalID:           &g.GoalID,
	}); err != nil {
		t.Fatalf("BalanceSheet.CreateAsset USD: %v", err)
	}
	defaultFX, err := (Planner{}).Goals()
	if err != nil || len(defaultFX.Goals) != 1 || defaultFX.Goals[0].FXMissing || defaultFX.Goals[0].Progress.SavedMinor != 360000 {
		t.Fatalf("expected default USD=7.20 SavedMinor=360000 FXMissing=false, got %+v err=%v", defaultFX, err)
	}
	if _, err := (FX{}).SetDefaultRateEnabled("USD", false); err != nil {
		t.Fatalf("FX.SetDefaultRateEnabled(USD, false): %v", err)
	}
	missingFX, err := (Planner{}).Goals()
	if err != nil || len(missingFX.Goals) != 1 || !missingFX.Goals[0].FXMissing {
		t.Fatalf("expected fx_missing=true, got %+v err=%v", missingFX, err)
	}

	// 4. Add FX snapshot + SavePlanningBaseline -> Goals(), Simulate(), Coordinate() + valid audit chain.
	if _, err := (FX{}).RecordSnapshot(app.FXSnapshotWriteRequest{
		IdempotencyKey:    "web-real-fx-1",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           7,
		RateDen:           1,
		RateRef:           "manual:usd_cny",
		RateTimestamp:     "2026-11-20T10:00:00+08:00",
		StaleAfterSeconds: 30 * 86400,
	}); err != nil {
		t.Fatalf("FX.RecordSnapshot: %v", err)
	}
	exp := int64(800000)
	if _, err := (Planner{}).SavePlanningBaseline(app.SavePlanningBaselineRequest{
		MonthlyIncomeMinor:  &posIncome,
		MonthlyExpenseMinor: &exp,
		Note:                "真实基线",
	}); err != nil {
		t.Fatalf("Planner.SavePlanningBaseline: %v", err)
	}

	realGoals, err := (Planner{}).Goals()
	if err != nil || len(realGoals.Goals) != 1 || realGoals.Goals[0].FXMissing || realGoals.Goals[0].Progress.SavedMinor != 350000 {
		t.Fatalf("real Goals after FX+baseline = %+v err=%v", realGoals, err)
	}
	if realGoals.Profile.BaselineSource != "manual" || realGoals.Goals[0].Pace.VMinor <= 0 {
		t.Fatalf("expected manual baseline and positive pace, got %+v", realGoals)
	}
	sim, err := (Planner{}).Simulate(g.GoalID, 200000, 0)
	if err != nil || sim.ProjectedDate == nil {
		t.Fatalf("real Simulate = %+v err=%v", sim, err)
	}
	coord, err := (Planner{}).Coordinate(planning.CoordinateInput{
		Goals:        []planning.CoordinateGoalInput{{GoalID: g.GoalID, Enabled: true, Priority: 1, TargetDate: "2027-08-01", PaceMinor: 200000}},
		IncomeMinor:  posIncome,
		OutflowMinor: exp,
	})
	if err != nil || coord.State != model.StateComplete || len(coord.Allocation) != 1 {
		t.Fatalf("real Coordinate = %+v err=%v", coord, err)
	}

	// 5. ClearPlanningBaseline reverts to insufficient_data and audit chain stays valid.
	if err := (Planner{}).ClearPlanningBaseline(); err != nil {
		t.Fatalf("Planner.ClearPlanningBaseline: %v", err)
	}
	reverted, err := (Planner{}).Goals()
	if err != nil || reverted.Profile.BaselineSource != "insufficient_data" {
		t.Fatalf("expected insufficient_data after clear, got %+v err=%v", reverted.Profile, err)
	}
	chain, err := (Audit{}).VerifyChain()
	if err != nil || !chain.Valid {
		t.Fatalf("Audit.VerifyChain = %+v err=%v", chain, err)
	}
}
