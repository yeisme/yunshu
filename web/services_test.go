package main

import "testing"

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
	if d.Pending.Count != 1 || d.Pending.AmountMinor != 2150 {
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
