package planning

import (
	"fmt"
	"math"
	"sort"
	"time"

	"yunshu/internal/model"
)

const coordinateFormula = "plan-coordinate-v1"

// CoordinateInput is a read-only what-if. It is deliberately separate from
// the persisted plan so an unconfirmed scenario never changes the snapshot.
type CoordinateInput struct {
	Goals              []CoordinateGoalInput    `json:"goals"`
	LoanOverrides      []CoordinateLoanOverride `json:"loan_overrides"`
	Investment         CoordinateInvestment     `json:"investment"`
	IncomeMinor        int64                    `json:"income_minor"`
	OutflowMinor       int64                    `json:"outflow_minor"`
	DebtServiceMinor   int64                    `json:"debt_service_minor"`
	EmergencyFundMinor int64                    `json:"emergency_fund_minor"`
	AsOf               string                   `json:"as_of,omitempty"`
}

type CoordinateGoalInput struct {
	GoalID     string `json:"goal_id"`
	Enabled    bool   `json:"enabled"`
	Priority   int    `json:"priority"`
	TargetDate string `json:"target_date"`
	PaceMinor  int64  `json:"pace_minor"`
}

type CoordinateLoanOverride struct {
	GoalID                      string   `json:"goal_id"`
	DownPaymentMinor            *int64   `json:"down_payment_minor,omitempty"`
	ProvidentFundPrincipalMinor *int64   `json:"provident_fund_principal_minor,omitempty"`
	CommercialPrincipalMinor    *int64   `json:"commercial_principal_minor,omitempty"`
	ProvidentFundAnnualRate     *float64 `json:"provident_fund_annual_rate,omitempty"`
	CommercialAnnualRate        *float64 `json:"commercial_annual_rate,omitempty"`
	ProvidentFundTermMonths     *int     `json:"provident_fund_term_months,omitempty"`
	CommercialTermMonths        *int     `json:"commercial_term_months,omitempty"`
}

type CoordinateInvestment struct {
	AllocationRatio float64 `json:"allocation_ratio"`
	AnnualRate      float64 `json:"annual_rate"`
}

type CoordinateAllocation struct {
	GoalID         string   `json:"goal_id"`
	Priority       int      `json:"priority"`
	RequestedMinor int64    `json:"requested_minor"`
	AllocatedMinor int64    `json:"allocated_minor"`
	ShortfallMinor int64    `json:"shortfall_minor"`
	ProjectedDate  *string  `json:"projected_date"`
	TargetDate     *string  `json:"target_date"`
	DelayMonths    *float64 `json:"delay_months"`
}

type CoordinateConflict struct {
	SourceGoalID          string   `json:"source_goal_id"`
	TargetGoalID          string   `json:"target_goal_id"`
	SourceAllocationMinor int64    `json:"source_allocation_minor"`
	TargetShortfallMinor  int64    `json:"target_shortfall_minor"`
	DelayMonths           *float64 `json:"delay_months"`
	Reason                string   `json:"reason"`
}

type CoordinateLoanImpactItem struct {
	GoalID             string  `json:"goal_id"`
	Name               string  `json:"name"`
	LoanName           string  `json:"loan_name"`
	PrincipalMinor     int64   `json:"principal_minor"`
	AnnualRate         float64 `json:"annual_rate"`
	TermMonths         int     `json:"term_months"`
	PaymentMinor       int64   `json:"payment_minor"`
	TotalInterestMinor int64   `json:"total_interest_minor"`
	RateSource         string  `json:"rate_source"`
}

type CoordinateLoanImpact struct {
	Loans              []CoordinateLoanImpactItem `json:"loans"`
	TotalPaymentMinor  int64                      `json:"total_payment_minor"`
	TotalInterestMinor int64                      `json:"total_interest_minor"`
	Dti                *float64                   `json:"dti"`
	EmergencyMonths    *float64                   `json:"emergency_months"`
}

type CoordinateFeasibility struct {
	Tier    string   `json:"tier"` // easy|adjust|unreal|insufficient_data
	Reasons []string `json:"reasons"`
}

type CoordinateResult struct {
	State       string                 `json:"state"`
	Allocation  []CoordinateAllocation `json:"allocation"`
	Conflicts   []CoordinateConflict   `json:"conflicts"`
	LoanImpact  CoordinateLoanImpact   `json:"loan_impact"`
	Feasibility CoordinateFeasibility  `json:"feasibility"`
	Assumptions []string               `json:"assumptions"`
	Coverage    model.Coverage         `json:"coverage"`
	AsOf        string                 `json:"as_of"`
}

// Coordinate computes one deterministic allocation from one shared monthly
// pool. It does not persist drafts, tickets, or accepted plans.
func (s *Service) Coordinate(in CoordinateInput) (CoordinateResult, error) {
	if s.err != nil {
		return CoordinateResult{}, s.err
	}
	res := CoordinateResult{State: model.StateComplete, Allocation: []CoordinateAllocation{}, Conflicts: []CoordinateConflict{}, Assumptions: []string{}, Coverage: model.EmptyCoverage(), AsOf: s.plan.AsOf}
	if in.IncomeMinor <= 0 || in.OutflowMinor < 0 {
		return coordinateUnavailable(res, "缺少收入或支出数据"), nil
	}
	if in.Investment.AnnualRate < 0 || in.Investment.AnnualRate > 3 || math.IsNaN(in.Investment.AnnualRate) {
		return CoordinateResult{}, fmt.Errorf("investment annual rate must be within [0, 300%%]")
	}
	ratio := in.Investment.AllocationRatio
	if ratio <= 0 {
		ratio = 1
	}
	debtService := in.DebtServiceMinor
	if debtService == 0 {
		debtService = s.plan.Profile.DebtServiceMinor
	}
	if in.EmergencyFundMinor == 0 {
		in.EmergencyFundMinor = liquidMinor(s.plan)
	}

	enabledGoals := make(map[string]bool, len(in.Goals))
	for _, gi := range in.Goals {
		if gi.Enabled {
			enabledGoals[gi.GoalID] = true
		}
	}
	loanImpact, err := coordinateLoans(s.plan.Goals, enabledGoals, in.LoanOverrides)
	if err != nil {
		return CoordinateResult{}, err
	}
	res.LoanImpact = loanImpact
	if in.IncomeMinor > 0 {
		dti := float64(debtService+loanImpact.TotalPaymentMinor) / float64(in.IncomeMinor)
		res.LoanImpact.Dti = &dti
	}
	monthlyBurn := in.OutflowMinor + debtService + loanImpact.TotalPaymentMinor
	if monthlyBurn > 0 {
		emergencyMonths := float64(in.EmergencyFundMinor) / float64(monthlyBurn)
		res.LoanImpact.EmergencyMonths = &emergencyMonths
	}
	capacity := in.IncomeMinor - in.OutflowMinor - debtService - loanImpact.TotalPaymentMinor
	res.Assumptions = append(res.Assumptions, fmt.Sprintf("资金池=收入-支出-既有债务服务-新贷款月供=%d", capacity))
	res.Assumptions = append(res.Assumptions, fmt.Sprintf("投资年化假设=%.4f,投入比例=%.4f", in.Investment.AnnualRate, ratio))

	inputs := append([]CoordinateGoalInput(nil), in.Goals...)
	type planned struct {
		input     CoordinateGoalInput
		goal      *Goal
		priority  int
		requested int64
		missing   bool
	}
	plans := make([]planned, 0, len(inputs))
	for _, gi := range inputs {
		if !gi.Enabled {
			continue
		}
		var g *Goal
		for i := range s.plan.Goals {
			if s.plan.Goals[i].GoalID == gi.GoalID {
				g = &s.plan.Goals[i]
				break
			}
		}
		if g == nil {
			res.State = model.StatePartial
			res.Coverage.MissingRanges = append(res.Coverage.MissingRanges, model.DateRange{Reason: "unknown goal " + gi.GoalID})
			continue
		}
		priority := gi.Priority
		if priority <= 0 {
			priority = g.PriorityRank
		}
		gCopy := *g
		if override, ok := loanOverrideFor(gi.GoalID, in.LoanOverrides); ok && override.DownPaymentMinor != nil {
			gCopy.Progress.NeedMinor = gCopy.Progress.PaidMinor + *override.DownPaymentMinor
			g = &gCopy
		}
		missing := gi.TargetDate == ""
		requested := gi.PaceMinor
		if requested < 0 {
			return CoordinateResult{}, fmt.Errorf("goal %q pace must be >= 0", gi.GoalID)
		}
		if requested == 0 && !missing {
			deadline, parseErr := time.ParseInLocation(time.DateOnly, gi.TargetDate, model.Shanghai)
			if parseErr != nil {
				return CoordinateResult{}, fmt.Errorf("goal %q target date: %w", gi.GoalID, parseErr)
			}
			months := monthsUntil(asOfDate(s.plan.AsOf), deadline)
			requested = requiredMonthlyForGoal(*g, months, in.Investment.AnnualRate)
		}
		requested = int64(math.Round(float64(requested) * ratio))
		plans = append(plans, planned{input: gi, goal: g, priority: priority, requested: requested, missing: missing})
	}
	if len(plans) == 0 {
		return coordinateUnavailable(res, "没有启用目标"), nil
	}
	sort.SliceStable(plans, func(i, j int) bool {
		if plans[i].priority != plans[j].priority {
			return plans[i].priority < plans[j].priority
		}
		return plans[i].goal.GoalID < plans[j].goal.GoalID
	})
	remaining := capacity
	if remaining < 0 {
		remaining = 0
	}
	for _, p := range plans {
		allocated := p.requested
		if allocated > remaining {
			allocated = remaining
		}
		if allocated < 0 {
			allocated = 0
		}
		remaining -= allocated
		shortfall := p.requested - allocated
		a := CoordinateAllocation{GoalID: p.goal.GoalID, Priority: p.priority, RequestedMinor: p.requested, AllocatedMinor: allocated, ShortfallMinor: shortfall}
		if p.input.TargetDate != "" {
			td := p.input.TargetDate
			a.TargetDate = &td
		}
		if !p.missing {
			a.ProjectedDate = coordinateProjectedDate(*p.goal, allocated, in.Investment.AnnualRate, s.plan.AsOf)
			if a.ProjectedDate != nil && p.input.TargetDate != "" {
				d, _ := time.ParseInLocation(time.DateOnly, *a.ProjectedDate, model.Shanghai)
				target, _ := time.ParseInLocation(time.DateOnly, p.input.TargetDate, model.Shanghai)
				delay := 0.0
				if d.After(target) {
					delay = math.Round(d.Sub(target).Hours()/24/30.4375*100) / 100
				}
				a.DelayMonths = &delay
			}
		}
		if p.missing {
			res.State = model.StatePartial
			res.Coverage.MissingRanges = append(res.Coverage.MissingRanges, model.DateRange{Reason: "goal " + p.goal.GoalID + " missing target_date"})
		}
		res.Allocation = append(res.Allocation, a)
	}
	for i := range res.Allocation {
		if res.Allocation[i].ShortfallMinor <= 0 {
			continue
		}
		for j := 0; j < i; j++ {
			if res.Allocation[j].AllocatedMinor <= 0 {
				continue
			}
			conflict := CoordinateConflict{SourceGoalID: res.Allocation[j].GoalID, TargetGoalID: res.Allocation[i].GoalID, SourceAllocationMinor: res.Allocation[j].AllocatedMinor, TargetShortfallMinor: res.Allocation[i].ShortfallMinor, DelayMonths: res.Allocation[i].DelayMonths, Reason: "优先级目标占用同一资金池"}
			res.Conflicts = append(res.Conflicts, conflict)
			break
		}
	}
	res.Feasibility = coordinateFeasibility(res, capacity, in.EmergencyFundMinor, in.OutflowMinor+debtService+loanImpact.TotalPaymentMinor)
	if len(res.Coverage.MissingRanges) > 0 && res.State == model.StateComplete {
		res.State = model.StatePartial
	}
	return res, nil
}

func coordinateUnavailable(res CoordinateResult, reason string) CoordinateResult {
	res.State = model.StateEmpty
	res.Feasibility = CoordinateFeasibility{Tier: "insufficient_data", Reasons: []string{reason}}
	res.Coverage.MissingRanges = append(res.Coverage.MissingRanges, model.DateRange{Reason: reason})
	return res
}

func coordinateFeasibility(res CoordinateResult, capacity, emergency, monthlyBurn int64) CoordinateFeasibility {
	reasons := []string{}
	if capacity < 0 {
		reasons = append(reasons, "贷款与固定支出超过月收入")
	}
	if len(res.Conflicts) > 0 {
		reasons = append(reasons, "目标请求总额超过可支配资金池")
	}
	if res.LoanImpact.Dti != nil && *res.LoanImpact.Dti > 0.5 {
		reasons = append(reasons, "DTI 超过 50%")
	}
	if monthlyBurn > 0 && emergency >= 0 && float64(emergency)/float64(monthlyBurn) < 3 {
		reasons = append(reasons, "应急金覆盖不足 3 个月")
	}
	if len(reasons) == 0 {
		return CoordinateFeasibility{Tier: "easy", Reasons: []string{"资金池覆盖启用目标"}}
	}
	if capacity <= 0 || (res.LoanImpact.Dti != nil && *res.LoanImpact.Dti > 0.7) {
		return CoordinateFeasibility{Tier: "unreal", Reasons: reasons}
	}
	return CoordinateFeasibility{Tier: "adjust", Reasons: reasons}
}

func coordinateLoans(goals []Goal, enabled map[string]bool, overrides []CoordinateLoanOverride) (CoordinateLoanImpact, error) {
	res := CoordinateLoanImpact{Loans: []CoordinateLoanImpactItem{}}
	for _, g := range goals {
		if !enabled[g.GoalID] {
			continue
		}
		o := CoordinateLoanOverride{}
		for _, candidate := range overrides {
			if candidate.GoalID == g.GoalID {
				o = candidate
				break
			}
		}
		for _, lp := range g.LoanPlan {
			principal, rate, term := lp.PrincipalMinor, lp.AnnualRate, lp.TermMonths
			changed := false
			if lp.Name == "公积金贷款" {
				if o.ProvidentFundPrincipalMinor != nil {
					principal = *o.ProvidentFundPrincipalMinor
					changed = true
				}
				if o.ProvidentFundAnnualRate != nil {
					rate = *o.ProvidentFundAnnualRate
					changed = true
				}
				if o.ProvidentFundTermMonths != nil {
					term = *o.ProvidentFundTermMonths
					changed = true
				}
			}
			if lp.Name == "商业贷款" {
				if o.CommercialPrincipalMinor != nil {
					principal = *o.CommercialPrincipalMinor
					changed = true
				}
				if o.CommercialAnnualRate != nil {
					rate = *o.CommercialAnnualRate
					changed = true
				}
				if o.CommercialTermMonths != nil {
					term = *o.CommercialTermMonths
					changed = true
				}
			}
			if principal < 0 || rate < 0 || term <= 0 || rate > 3 {
				return CoordinateLoanImpact{}, fmt.Errorf("invalid loan override for %s", g.GoalID)
			}
			payment := loanPayment(principal, rate, term, lp.Method)
			interest := payment*int64(term) - principal
			source := lp.RateSource
			if source == "" {
				source = "fixture"
			}
			if changed {
				source = "user_estimate"
			}
			item := CoordinateLoanImpactItem{GoalID: g.GoalID, Name: g.Name, LoanName: lp.Name, PrincipalMinor: principal, AnnualRate: rate, TermMonths: term, PaymentMinor: payment, TotalInterestMinor: interest, RateSource: source}
			res.Loans = append(res.Loans, item)
			res.TotalPaymentMinor += payment
			res.TotalInterestMinor += interest
		}
	}
	return res, nil
}

func loanOverrideFor(goalID string, overrides []CoordinateLoanOverride) (CoordinateLoanOverride, bool) {
	for _, override := range overrides {
		if override.GoalID == goalID {
			return override, true
		}
	}
	return CoordinateLoanOverride{}, false
}

func loanPayment(principal int64, annualRate float64, term int, method string) int64 {
	if principal <= 0 {
		return 0
	}
	if annualRate == 0 {
		return int64(math.Ceil(float64(principal) / float64(term)))
	}
	monthly := annualRate / 12
	if method == "equal_principal" {
		return int64(math.Round(float64(principal)/float64(term) + float64(principal)*monthly))
	}
	factor := math.Pow(1+monthly, float64(term))
	return int64(math.Round(float64(principal) * monthly * factor / (factor - 1)))
}

func requiredMonthlyForGoal(g Goal, months int, annualRate float64) int64 {
	if months <= 0 {
		return 0
	}
	target := float64(g.Progress.NeedMinor - g.Progress.PaidMinor - g.Progress.SavedMinor)
	if target <= 0 {
		return 0
	}
	i := math.Pow(1+annualRate, 1.0/12) - 1
	var p float64
	if i == 0 {
		p = target / float64(months)
	} else {
		f := math.Pow(1+i, float64(months))
		p = target * i / (f - 1)
	}
	return int64(math.Ceil(p/100) * 100)
}

func coordinateProjectedDate(g Goal, monthly int64, annualRate float64, asOf string) *string {
	start := float64(g.Progress.SavedMinor)
	target := float64(g.Progress.NeedMinor - g.Progress.PaidMinor)
	date := asOfDate(asOf)
	if start >= target {
		d := date.Format(time.DateOnly)
		return &d
	}
	if monthly <= 0 && annualRate <= 0 {
		return nil
	}
	i := math.Pow(1+annualRate, 1.0/12) - 1
	for n := 1; n <= 720; n++ {
		start = start*(1+i) + float64(monthly) + float64(g.Progress.AutoInflowMinor)
		if start >= target {
			d := date.AddDate(0, n, 0).Format(time.DateOnly)
			return &d
		}
	}
	return nil
}

func asOfDate(asOf string) time.Time {
	d, err := time.ParseInLocation(time.RFC3339, asOf, model.Shanghai)
	if err != nil {
		return time.Date(1970, 1, 1, 0, 0, 0, 0, model.Shanghai)
	}
	return d
}

func monthsUntil(from, to time.Time) int {
	months := (to.Year()-from.Year())*12 + int(to.Month()-from.Month())
	if to.Day() > from.Day() {
		months++
	}
	if months < 1 {
		return 1
	}
	return months
}

func liquidMinor(s planSnapshot) int64 {
	var total int64
	for _, a := range s.Assets {
		if a.Liquidity == "liquid" || a.AssetClass == "cash" {
			total += a.MarketValueMinor
		}
	}
	return total
}
