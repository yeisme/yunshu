package planning

import (
	"reflect"
	"testing"
)

func coordinateInput(goals ...CoordinateGoalInput) CoordinateInput {
	return CoordinateInput{
		Goals:              goals,
		IncomeMinor:        2_400_000,
		OutflowMinor:       960_000,
		DebtServiceMinor:   131_079,
		EmergencyFundMinor: 6_630_000,
		Investment:         CoordinateInvestment{AllocationRatio: 1, AnnualRate: 0},
	}
}

func coordinateGoals() []CoordinateGoalInput {
	return []CoordinateGoalInput{
		{GoalID: "goal_trip", Enabled: true, Priority: 1, TargetDate: "2027-01-23", PaceMinor: 200_000},
		{GoalID: "goal_house", Enabled: true, Priority: 2, TargetDate: "2029-11-30", PaceMinor: 900_000},
		{GoalID: "goal_car", Enabled: true, Priority: 3, TargetDate: "2027-11-30", PaceMinor: 150_000},
	}
}

func coordinateAllocationFor(res CoordinateResult, goalID string) CoordinateAllocation {
	for _, allocation := range res.Allocation {
		if allocation.GoalID == goalID {
			return allocation
		}
	}
	return CoordinateAllocation{GoalID: goalID}
}

func TestCoordinateThreeGoalsUseOnePool(t *testing.T) {
	svc := loadDemoPlanningService(t)
	res, err := svc.Coordinate(coordinateInput(coordinateGoals()...))
	if err != nil {
		t.Fatal(err)
	}
	var allocated int64
	for _, a := range res.Allocation {
		allocated += a.AllocatedMinor
	}
	capacity := int64(2_400_000 - 960_000 - 131_079 - 240_204 - 398_847 - 265_716)
	if allocated > capacity {
		t.Fatalf("allocated=%d exceeds capacity=%d", allocated, capacity)
	}
	if len(res.Conflicts) == 0 || res.Allocation[2].ShortfallMinor == 0 {
		t.Fatalf("expected car conflict, result=%+v", res)
	}
	trip := coordinateAllocationFor(res, "goal_trip")
	if trip.DelayMonths == nil || *trip.DelayMonths != 0 {
		t.Fatalf("on-time trip should have zero delay, got %v", trip.DelayMonths)
	}
	if res.State != "complete" {
		t.Fatalf("state=%s", res.State)
	}
}

func TestCoordinatePriorityChangesAllocation(t *testing.T) {
	svc := loadDemoPlanningService(t)
	first, err := svc.Coordinate(coordinateInput(coordinateGoals()...))
	if err != nil {
		t.Fatal(err)
	}
	goals := coordinateGoals()
	goals[2].Priority = 1
	goals[0].Priority = 3
	second, err := svc.Coordinate(coordinateInput(goals...))
	if err != nil {
		t.Fatal(err)
	}
	firstCar := coordinateAllocationFor(first, "goal_car")
	secondCar := coordinateAllocationFor(second, "goal_car")
	if firstCar.AllocatedMinor >= secondCar.AllocatedMinor {
		t.Fatalf("priority change did not increase car allocation: first=%d second=%d", firstCar.AllocatedMinor, secondCar.AllocatedMinor)
	}
}

func TestCoordinateMortgagePaymentDelaysCar(t *testing.T) {
	svc := loadDemoPlanningService(t)
	goals := []CoordinateGoalInput{
		{GoalID: "goal_house", Enabled: true, Priority: 1, TargetDate: "2029-11-30", PaceMinor: 100_000},
		{GoalID: "goal_car", Enabled: true, Priority: 2, TargetDate: "2027-11-30", PaceMinor: 100_000},
	}
	base, err := svc.Coordinate(coordinateInput(goals...))
	if err != nil {
		t.Fatal(err)
	}
	principal := int64(300_000_000)
	changed := coordinateInput(goals...)
	changed.LoanOverrides = []CoordinateLoanOverride{{GoalID: "goal_house", CommercialPrincipalMinor: &principal}}
	underStress, err := svc.Coordinate(changed)
	if err != nil {
		t.Fatal(err)
	}
	baseCar := coordinateAllocationFor(base, "goal_car")
	stressCar := coordinateAllocationFor(underStress, "goal_car")
	if baseCar.AllocatedMinor == 0 || stressCar.AllocatedMinor >= baseCar.AllocatedMinor {
		t.Fatalf("car was not delayed: base=%+v stress=%+v", baseCar, stressCar)
	}
}

func TestCoordinateProvidentCommercialRatioChangesPayment(t *testing.T) {
	svc := loadDemoPlanningService(t)
	goals := []CoordinateGoalInput{{GoalID: "goal_house", Enabled: true, Priority: 1, TargetDate: "2029-11-30", PaceMinor: 100_000}}
	base, err := svc.Coordinate(coordinateInput(goals...))
	if err != nil {
		t.Fatal(err)
	}
	provident := int64(80_000_000)
	commercial := int64(74_000_000)
	changed := coordinateInput(goals...)
	changed.LoanOverrides = []CoordinateLoanOverride{{GoalID: "goal_house", ProvidentFundPrincipalMinor: &provident, CommercialPrincipalMinor: &commercial}}
	res, err := svc.Coordinate(changed)
	if err != nil {
		t.Fatal(err)
	}
	if res.LoanImpact.TotalPaymentMinor == base.LoanImpact.TotalPaymentMinor {
		t.Fatal("loan ratio override did not change payment")
	}
	for _, loan := range res.LoanImpact.Loans {
		if loan.RateSource != "user_estimate" {
			t.Fatalf("override rate source=%q", loan.RateSource)
		}
	}
}

func TestCoordinateInvestmentAnnualRateChangesRequiredAmount(t *testing.T) {
	svc := loadDemoPlanningService(t)
	goal := CoordinateGoalInput{GoalID: "goal_trip", Enabled: true, Priority: 1, TargetDate: "2027-01-23"}
	zero := coordinateInput(goal)
	zero.Investment.AnnualRate = 0
	two := coordinateInput(goal)
	two.Investment.AnnualRate = .02
	four := coordinateInput(goal)
	four.Investment.AnnualRate = .04
	r0, err := svc.Coordinate(zero)
	if err != nil {
		t.Fatal(err)
	}
	r2, err := svc.Coordinate(two)
	if err != nil {
		t.Fatal(err)
	}
	r4, err := svc.Coordinate(four)
	if err != nil {
		t.Fatal(err)
	}
	if !(r0.Allocation[0].RequestedMinor > r2.Allocation[0].RequestedMinor && r2.Allocation[0].RequestedMinor > r4.Allocation[0].RequestedMinor) {
		t.Fatalf("annual return did not change required amount: %d %d %d", r0.Allocation[0].RequestedMinor, r2.Allocation[0].RequestedMinor, r4.Allocation[0].RequestedMinor)
	}
}

func TestCoordinateDTIAndEmergencyFund(t *testing.T) {
	svc := loadDemoPlanningService(t)
	in := coordinateInput(CoordinateGoalInput{GoalID: "goal_house", Enabled: true, Priority: 1, TargetDate: "2029-11-30", PaceMinor: 100_000})
	in.EmergencyFundMinor = 500_000
	res, err := svc.Coordinate(in)
	if err != nil {
		t.Fatal(err)
	}
	if res.LoanImpact.Dti == nil || *res.LoanImpact.Dti <= 0 {
		t.Fatalf("missing dti: %+v", res.LoanImpact)
	}
	if res.LoanImpact.EmergencyMonths == nil || *res.LoanImpact.EmergencyMonths >= 3 {
		t.Fatalf("emergency months should be below 3: %+v", res.LoanImpact)
	}
	if res.Feasibility.Tier != "adjust" && res.Feasibility.Tier != "unreal" {
		t.Fatalf("tier=%s reasons=%v", res.Feasibility.Tier, res.Feasibility.Reasons)
	}
}

func TestCoordinateMissingDataDoesNotInventDate(t *testing.T) {
	svc := loadDemoPlanningService(t)
	empty, err := svc.Coordinate(CoordinateInput{Goals: coordinateGoals()})
	if err != nil {
		t.Fatal(err)
	}
	if empty.State != "empty" || len(empty.Allocation) != 0 {
		t.Fatalf("missing cash flow should be empty: %+v", empty)
	}
	in := coordinateInput(CoordinateGoalInput{GoalID: "goal_trip", Enabled: true, Priority: 1, PaceMinor: 200_000})
	partial, err := svc.Coordinate(in)
	if err != nil {
		t.Fatal(err)
	}
	if partial.State != "partial" || partial.Allocation[0].ProjectedDate != nil {
		t.Fatalf("missing target date invented output: %+v", partial)
	}
}

func TestCoordinateFixedAsOfIsRepeatable(t *testing.T) {
	svc := loadDemoPlanningService(t)
	in := coordinateInput(coordinateGoals()...)
	a, err := svc.Coordinate(in)
	if err != nil {
		t.Fatal(err)
	}
	b, err := svc.Coordinate(in)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(a, b) {
		t.Fatalf("same input produced different result\na=%+v\nb=%+v", a, b)
	}
	if a.AsOf != "2026-11-21T15:00:00+08:00" {
		t.Fatalf("as_of=%q", a.AsOf)
	}
}
