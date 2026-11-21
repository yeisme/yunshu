package main

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"sync"
	"time"
)

// The planning screens return the snapshot exported from the design engine (design/visual-v10/src),
// which reproduces the acceptance vectors in design/plan-v10-goals.md §11 (V1–V16).
// Simulate (G3/G4/G5) is computed here in Go, so the goals page's slider calls real Go code.

//go:embed mock/plan.json
var planJSON []byte

var (
	planOnce sync.Once
	plan     planFixture
	planErr  error
)

func loadPlan() (*planFixture, error) {
	planOnce.Do(func() { planErr = json.Unmarshal(planJSON, &plan) })
	return &plan, planErr
}

func planMeta(id string, asOf string) Meta {
	return Meta{
		RequestID: newRequestID(), AsOf: asOf, Timezone: "Asia/Shanghai", DataScope: "plan",
		CoverageState: "partial", FormulaID: id, FormulaVersion: "v10.1",
		SourceRefs: []string{"design/visual-v10/src/engine-data.js"},
		Warnings:   []string{"演示数据：目标与资产负债来自 v10 规划引擎的验收向量，不是你的真实账户"},
	}
}

// Planner serves the goal-driven planning screen (plan-v10 §8: GET /ui/goals, POST /plan/simulate).
type Planner struct{}

// Goals returns every active goal with its progress (G2), required monthly saving (G4),
// projection (G5), urgency (G12) and feasibility tier with levers (G11).
func (Planner) Goals() (GoalsScreen, error) {
	logCall("Planner.Goals")
	p, err := loadPlan()
	if err != nil {
		return GoalsScreen{}, err
	}
	return GoalsScreen{Meta: planMeta("plan.goals", p.AsOf), AssumptionSetID: p.AssumptionSetID, DataNote: p.DataNote,
		Profile: p.Profile, Goals: p.Goals, Achieved: p.Achieved}, nil
}

// Simulate recomputes one goal for a what-if monthly pace (minor units) and planning return
// (annual, 0 by default). It is pure: nothing is stored.
func (Planner) Simulate(goalID string, paceMinor int64, annualRate float64) (SimulateResult, error) {
	logCall("Planner.Simulate")
	p, err := loadPlan()
	if err != nil {
		return SimulateResult{}, err
	}
	var g *Goal
	for i := range p.Goals {
		if p.Goals[i].GoalID == goalID {
			g = &p.Goals[i]
		}
	}
	if g == nil {
		return SimulateResult{}, fmt.Errorf("unknown goal %q", goalID)
	}
	if paceMinor < 0 || annualRate < 0 || annualRate > 3 {
		return SimulateResult{}, fmt.Errorf("pace must be >= 0 and annual rate within [0, 300%%]")
	}
	asOf, _ := time.ParseInLocation("2006-01-02", p.AsOf[:10], cst)
	needBy, _ := time.ParseInLocation("2006-01-02", g.FundsNeededBy, cst)
	dates := contributionDates(asOf, 720)
	n := 0
	for _, d := range dates {
		if !d.After(needBy) {
			n++
		}
	}
	pr := g.Progress
	res := SimulateResult{GoalID: goalID, PaceMinor: paceMinor, AnnualRate: annualRate, N: n, FormulaID: "plan.g4_g5"}
	i := math.Pow(1+annualRate, 1.0/12) - 1 // G4/G5: planning return, annual → monthly (compound equivalent)
	// G4 required monthly, rounded up to whole yuan.
	if n > 0 {
		gap := float64(pr.NeedMinor - pr.PaidMinor)
		var pmt float64
		if i == 0 {
			pmt = (gap - float64(pr.SavedMinor) - float64(pr.AutoInflowMinor)*float64(n)) / float64(n)
		} else {
			f := math.Pow(1+i, float64(n))
			a := (f - 1) / i
			pmt = (gap - float64(pr.SavedMinor)*f - float64(pr.AutoInflowMinor)*a) / a
		}
		if pmt > 0 {
			res.RequiredMonthlyMinor = int64(math.Ceil(pmt/100)) * 100
		}
	}
	// G5 projected date: bal_k = bal_{k-1}·(1+i) + pace + auto, first d_k with bal_k ≥ need − paid.
	target := float64(pr.NeedMinor - pr.PaidMinor)
	bal := float64(pr.SavedMinor)
	if bal >= target {
		d := asOf.Format("2006-01-02")
		res.ProjectedDate, res.OnTime = &d, true
	} else if paceMinor+pr.AutoInflowMinor <= 0 && i == 0 {
		res.Never = true
	} else {
		for _, d := range dates {
			bal = bal*(1+i) + float64(paceMinor+pr.AutoInflowMinor)
			if bal >= target {
				ds := d.Format("2006-01-02")
				late := math.Round(d.Sub(needBy).Hours()/24/30.4375*100) / 100
				res.ProjectedDate, res.LateMonths, res.OnTime = &ds, &late, !d.After(needBy)
				break
			}
		}
		res.Never = res.ProjectedDate == nil
	}
	return res, nil
}

// contributionDates is G3: the 10th of every month after as_of.
func contributionDates(asOf time.Time, max int) []time.Time {
	d := time.Date(asOf.Year(), asOf.Month(), 10, 0, 0, 0, 0, cst)
	if !d.After(asOf) {
		d = d.AddDate(0, 1, 0)
	}
	out := make([]time.Time, 0, max)
	for k := 0; k < max; k++ {
		out = append(out, d.AddDate(0, k, 0))
	}
	return out
}

// BalanceSheet serves GET /ui/balance-sheet (plan-v10 §6, §8): valuations with their sources,
// liabilities (unlinked = null, never 0), the net-worth series and the four health indicators
// now and after each planned purchase.
type BalanceSheet struct{}

// Snapshot returns assets, liabilities, net worth history and health indicators.
func (BalanceSheet) Snapshot() (BalanceSheetScreen, error) {
	logCall("BalanceSheet.Snapshot")
	p, err := loadPlan()
	if err != nil {
		return BalanceSheetScreen{}, err
	}
	return BalanceSheetScreen{Meta: planMeta("plan.balance_sheet", p.AsOf), AssumptionSetID: p.AssumptionSetID, DataNote: p.DataNote,
		Thresholds: p.Thresholds, Assets: p.Assets, Liabilities: p.Liabilities, NetWorthSeries: p.NetWorthSeries,
		NetWorthChange: p.NetWorthChange, Health: p.Health}, nil
}
