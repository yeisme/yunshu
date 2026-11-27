package planning

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"yunshu/internal/model"
)

// The planning screens return the snapshot exported from the design engine (design/visual-v10/src),
// which reproduces the acceptance vectors in design/plan-v10-goals.md §11 (V1–V16).
// Simulate (G3/G4/G5) is computed here in Go, so the goals page's slider calls real Go code.

// Service evaluates the existing demo snapshot, not a live planning repository.
type Service struct {
	mu                   sync.RWMutex
	plan                 planFixture
	err                  error
	shockLiveUnavailable bool
}

func NewDemo(snapshot []byte) *Service {
	s := new(Service)
	if s.err = json.Unmarshal(snapshot, &s.plan); s.err == nil {
		if _, err := time.Parse(time.RFC3339, s.plan.AsOf); err != nil {
			s.err = fmt.Errorf("invalid planning snapshot as_of: %w", err)
		}
	}
	return s
}

func planMeta(id string, asOf string) model.Meta {
	return model.Meta{
		RequestID: model.NewRequestID(), AsOf: asOf, Timezone: "Asia/Shanghai", DataScope: "plan",
		CoverageState: "partial", FormulaID: id, FormulaVersion: "v10.1",
		SourceRefs: []string{"design/visual-v10/src/engine-data.js"},
		Warnings:   []string{"演示数据：目标与资产负债来自 v10 规划引擎的验收向量，不是你的真实账户"},
	}
}

// Goals returns every active goal with its progress (G2), required monthly saving (G4),
// projection (G5), urgency (G12) and feasibility tier with levers (G11).
func (s *Service) Goals() (GoalsScreen, error) {
	if s.err != nil {
		return GoalsScreen{}, s.err
	}
	p := &s.plan
	return GoalsScreen{Meta: planMeta("plan.goals", p.AsOf), AssumptionSetID: p.AssumptionSetID, DataNote: p.DataNote,
		Profile: p.Profile, Goals: p.Goals, Achieved: p.Achieved}, nil
}

// Simulate recomputes one goal for a what-if monthly pace (minor units) and planning return
// (annual, 0 by default). It is pure: nothing is stored.
func (s *Service) Simulate(goalID string, paceMinor int64, annualRate float64) (SimulateResult, error) {
	if s.err != nil {
		return SimulateResult{}, s.err
	}
	p := &s.plan
	var g *Goal
	for i := range p.Goals {
		if p.Goals[i].GoalID == goalID {
			g = &p.Goals[i]
		}
	}
	if g == nil {
		return SimulateResult{}, fmt.Errorf("unknown goal %q", goalID)
	}
	if paceMinor < 0 || math.IsNaN(annualRate) || annualRate < 0 || annualRate > 3 {
		return SimulateResult{}, fmt.Errorf("pace must be >= 0 and annual rate within [0, 300%%]")
	}
	asOf, _ := time.ParseInLocation(time.DateOnly, p.AsOf[:10], model.Shanghai)
	needBy, err := time.ParseInLocation(time.DateOnly, g.FundsNeededBy, model.Shanghai)
	if err != nil {
		return SimulateResult{}, fmt.Errorf("invalid planning deadline: %w", err)
	}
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
	d := time.Date(asOf.Year(), asOf.Month(), 10, 0, 0, 0, 0, model.Shanghai)
	if !d.After(asOf) {
		d = d.AddDate(0, 1, 0)
	}
	out := make([]time.Time, 0, max)
	for k := 0; k < max; k++ {
		out = append(out, d.AddDate(0, k, 0))
	}
	return out
}

// Snapshot returns assets, liabilities, net worth history and health indicators.
func (s *Service) Snapshot() (BalanceSheetScreen, error) {
	if s.err != nil {
		return BalanceSheetScreen{}, s.err
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	p := &s.plan
	assets := append([]AssetValuation(nil), p.Assets...)
	series := append([]NetWorthPoint(nil), p.NetWorthSeries...)
	health := append([]HealthPoint(nil), p.Health...)
	return BalanceSheetScreen{Meta: planMeta("plan.balance_sheet", p.AsOf), AssumptionSetID: p.AssumptionSetID, DataNote: p.DataNote,
		Thresholds: p.Thresholds, Assets: assets, Liabilities: p.Liabilities, NetWorthSeries: series,
		NetWorthChange: p.NetWorthChange, Health: health}, nil
}

// RecordValuation updates one asset's market_value_minor and valuation freshness in memory,
// recomputing latest NetWorthSeries & Health metrics totals in integer minor units.
func (s *Service) RecordValuation(assetID string, marketValueMinor int64, valuationAt string, source string) (AssetValuation, error) {
	if s.err != nil {
		return AssetValuation{}, s.err
	}
	if strings.TrimSpace(assetID) == "" || marketValueMinor < 0 {
		return AssetValuation{}, fmt.Errorf("invalid asset valuation arguments")
	}
	valDate := strings.TrimSpace(valuationAt)
	if len(valDate) < 10 {
		valDate = s.plan.AsOf[:10]
	}
	if _, err := time.Parse(time.DateOnly, valDate[:10]); err != nil {
		return AssetValuation{}, fmt.Errorf("invalid valuation_at date: %w", err)
	}
	valDate = valDate[:10]

	s.mu.Lock()
	defer s.mu.Unlock()

	foundIdx := -1
	for i := range s.plan.Assets {
		if s.plan.Assets[i].AssetID == assetID {
			foundIdx = i
			break
		}
	}
	if foundIdx < 0 {
		return AssetValuation{}, fmt.Errorf("unknown asset %q", assetID)
	}

	deltaMinor := marketValueMinor - s.plan.Assets[foundIdx].MarketValueMinor
	s.plan.Assets[foundIdx].MarketValueMinor = marketValueMinor
	s.plan.Assets[foundIdx].ValuationAt = &valDate
	s.plan.Assets[foundIdx].ValuationStatus = "observed"
	zero := 0
	s.plan.Assets[foundIdx].StaleDays = &zero
	if trimmedSource := strings.TrimSpace(source); trimmedSource != "" {
		s.plan.Assets[foundIdx].ValuationSource = trimmedSource
	}

	var totalAssets, cashMinor, fixedMinor, equityMinor, lockedMinor, selfUseMinor int64
	for _, a := range s.plan.Assets {
		totalAssets += a.MarketValueMinor
		switch a.AssetClass {
		case "cash":
			cashMinor += a.MarketValueMinor
		case "fixed_income":
			fixedMinor += a.MarketValueMinor
		case "equity", "mixed":
			equityMinor += a.MarketValueMinor
		case "locked":
			lockedMinor += a.MarketValueMinor
		case "self_use":
			selfUseMinor += a.MarketValueMinor
		}
	}
	if n := len(s.plan.NetWorthSeries); n > 0 {
		last := &s.plan.NetWorthSeries[n-1]
		last.AssetsMinor = totalAssets
		last.CashMinor = cashMinor
		last.FixedMinor = fixedMinor
		last.EquityMinor = equityMinor
		last.LockedMinor = lockedMinor
		last.SelfUseMinor = selfUseMinor
		last.NwMinor = totalAssets - last.LiabilitiesMinor
	}
	if len(s.plan.Health) > 0 {
		m := &s.plan.Health[0].Metrics
		m.AssetsMinor = totalAssets
		m.NetWorthMinor = totalAssets - m.LiabilitiesMinor
	}
	s.plan.NetWorthChange.DeltaMinor += deltaMinor
	s.plan.NetWorthChange.MarketMinor += deltaMinor

	return s.plan.Assets[foundIdx], nil
}
