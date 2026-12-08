package planning

import (
	"fmt"
	"math"
	"time"

	"yunshu/internal/model"
)

// Service evaluates a projection of the persisted planning facts.
type Service struct {
	plan planSnapshot
	err  error

	shockLive *LiveShockInput
}

// NewLive constructs a planning Service backed by persisted real SQLite facts.
func NewLive(asOf string, profile Profile, goals []Goal, achieved []AchievedGoal, assets []AssetValuation, dataNote string) *Service {
	s := &Service{}
	if _, err := time.Parse(time.RFC3339Nano, asOf); err != nil {
		s.err = fmt.Errorf("invalid planning as_of: %w", err)
		return s
	}
	if goals == nil {
		goals = []Goal{}
	}
	if achieved == nil {
		achieved = []AchievedGoal{}
	}
	if assets == nil {
		assets = []AssetValuation{}
	}
	s.plan = planSnapshot{
		AsOf:            asOf,
		AssumptionSetID: "asm_real_sqlite",
		DataNote:        dataNote,
		Profile:         profile,
		Goals:           goals,
		Achieved:        achieved,
		Assets:          assets,
	}
	return s
}

func (s *Service) meta(id string, asOf string) model.Meta {
	refs := make([]string, 0, len(s.plan.Goals)+len(s.plan.Assets))
	for _, g := range s.plan.Goals {
		refs = append(refs, g.GoalID)
	}
	for _, a := range s.plan.Assets {
		refs = append(refs, a.AssetID)
	}
	warnings := []string{}
	hasFXMissing := false
	for _, g := range s.plan.Goals {
		if g.FXMissing {
			hasFXMissing = true
			break
		}
	}
	if hasFXMissing {
		warnings = append(warnings, "部分关联外币资产缺少有效汇率快照，未计入目标已存金额")
	}
	if s.plan.Profile.BaselineSource == "insufficient_data" && len(s.plan.Goals) > 0 {
		warnings = append(warnings, "缺少足够的收入记录或手动基线，暂无法分配月度储蓄额度")
	}
	coverageState := model.StateComplete
	if len(s.plan.Goals) == 0 && len(s.plan.Achieved) == 0 {
		coverageState = model.StateEmpty
	} else if len(warnings) > 0 {
		coverageState = model.StatePartial
	}
	return model.Meta{
		RequestID:      model.NewRequestID(),
		AsOf:           asOf,
		Timezone:       "Asia/Shanghai",
		DataScope:      "plan; dataset=real",
		CoverageState:  coverageState,
		FormulaID:      id,
		FormulaVersion: "v14.0",
		SourceRefs:     refs,
		Warnings:       warnings,
	}
}

// Goals returns every active goal with its progress (G2), required monthly saving (G4),
// projection (G5), urgency (G12) and feasibility tier with levers (G11).
func (s *Service) Goals() (GoalsScreen, error) {
	if s.err != nil {
		return GoalsScreen{}, s.err
	}
	p := &s.plan
	return GoalsScreen{Meta: s.meta("plan.goals", p.AsOf), AssumptionSetID: p.AssumptionSetID, DataNote: p.DataNote,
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
	res.RequiredMonthlyMinor = requiredMonthlyForRate(n, pr.NeedMinor, pr.PaidMinor, pr.SavedMinor, pr.AutoInflowMinor, annualRate)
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

// RequiredMonthlyG4 computes G3 contribution count and G4 required monthly savings
// at 0% and 2% annual return, rounded up to whole yuan (100 minor units).
func RequiredMonthlyG4(asOf, needBy time.Time, needMinor, paidMinor, savedMinor, autoInflowMinor int64) RequiredMonthly {
	dates := contributionDates(asOf, 720)
	n := 0
	for _, d := range dates {
		if !d.After(needBy) {
			n++
		}
	}
	return RequiredMonthly{
		N:          n,
		PmtMinor:   requiredMonthlyForRate(n, needMinor, paidMinor, savedMinor, autoInflowMinor, 0),
		PmtR2Minor: requiredMonthlyForRate(n, needMinor, paidMinor, savedMinor, autoInflowMinor, 0.02),
	}
}

func requiredMonthlyForRate(n int, needMinor, paidMinor, savedMinor, autoInflowMinor int64, annualRate float64) int64 {
	if n <= 0 {
		return 0
	}
	i := math.Pow(1+annualRate, 1.0/12) - 1
	gap := float64(needMinor - paidMinor)
	var pmt float64
	if i == 0 {
		pmt = (gap - float64(savedMinor) - float64(autoInflowMinor)*float64(n)) / float64(n)
	} else {
		f := math.Pow(1+i, float64(n))
		a := (f - 1) / i
		pmt = (gap - float64(savedMinor)*f - float64(autoInflowMinor)*a) / a
	}
	if pmt > 0 {
		return int64(math.Ceil(pmt/100)) * 100
	}
	return 0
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
