package planning

import (
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// Formula identifiers shared by the planning bindings.
const planFormula = "plan-v1"
const balanceFormula = "balance-v1"

type GoalsPayload struct {
	AssumptionSetID string         `json:"assumption_set_id"`
	DataNote        string         `json:"data_note"`
	Profile         Profile        `json:"profile"`
	Goals           []Goal         `json:"goals"`
	Achieved        []AchievedGoal `json:"achieved"`
}

type BalancePayload struct {
	AssumptionSetID  string                 `json:"assumption_set_id"`
	DataNote         string                 `json:"data_note"`
	Thresholds       Thresholds             `json:"thresholds"`
	Assets           []AssetValuation       `json:"assets"`
	Liabilities      []Liability            `json:"liabilities"`
	NetWorthSeries   []NetWorthPoint        `json:"net_worth_series"`
	NetWorthChange   NetWorthChange         `json:"net_worth_change"`
	Health           []HealthPoint          `json:"health"`
	CurrencyExposure []CurrencyExposureItem `json:"currency_exposure,omitempty"`
	WealthBridge     *WealthBridge          `json:"wealth_bridge,omitempty"`
}

func (s *Service) liveMissingRanges() []model.DateRange {
	var ranges []model.DateRange
	for _, g := range s.plan.Goals {
		if g.FXMissing {
			ranges = append(ranges, model.DateRange{Reason: "fx_missing:" + g.GoalID})
		}
	}
	if s.plan.Profile.BaselineSource == "insufficient_data" && len(s.plan.Goals) > 0 {
		ranges = append(ranges, model.DateRange{Reason: "missing_income_baseline"})
	}
	return ranges
}

func (s *Service) liveErrorTime() time.Time {
	if t, err := time.Parse(time.RFC3339Nano, s.plan.AsOf); err == nil {
		return t.In(model.Shanghai)
	}
	return time.Unix(0, 0).In(model.Shanghai)
}

func (s *Service) GoalsEnvelope() model.Envelope[GoalsPayload] {
	screen, err := s.Goals()
	if err != nil {
		return ledger.ReadError[GoalsPayload](s.liveErrorTime(), "plan; dataset=real", planFormula, err)
	}
	return serviceEnvelope(s, screen.Meta, planFormula, GoalsPayload{screen.AssumptionSetID, screen.DataNote, screen.Profile, screen.Goals, screen.Achieved})
}

// BalanceSheetEnvelope wraps any BalanceSheetScreen into the standard Envelope.
func BalanceSheetEnvelope(screen BalanceSheetScreen) model.Envelope[BalancePayload] {
	data := BalancePayload{
		AssumptionSetID:  screen.AssumptionSetID,
		DataNote:         screen.DataNote,
		Thresholds:       screen.Thresholds,
		Assets:           screen.Assets,
		Liabilities:      screen.Liabilities,
		NetWorthSeries:   screen.NetWorthSeries,
		NetWorthChange:   screen.NetWorthChange,
		Health:           screen.Health,
		CurrencyExposure: screen.CurrencyExposure,
		WealthBridge:     screen.WealthBridge,
	}
	state := screen.Meta.CoverageState
	if state == "" {
		state = model.StateComplete
	}
	refs := screen.Meta.SourceRefs
	if refs == nil {
		refs = []string{}
	}
	warnings := screen.Meta.Warnings
	if warnings == nil {
		warnings = []string{}
	}
	return model.Envelope[BalancePayload]{
		RequestID: screen.Meta.RequestID,
		State:     state,
		Data:      &data,
		AsOf:      screen.Meta.AsOf,
		Timezone:  screen.Meta.Timezone,
		DataScope: screen.Meta.DataScope,
		Coverage:  model.Coverage{MissingRanges: []model.DateRange{}, Sources: []model.CoverageSource{}},
		Formula:   balanceFormula,
		Refs:      refs,
		Warnings:  warnings,
	}
}

func (s *Service) SimulateEnvelope(goalID string, paceMinor int64, annualRate float64) model.Envelope[SimulateResult] {
	if s.err != nil {
		return ledger.ReadError[SimulateResult](s.liveErrorTime(), "plan; dataset=real", planFormula, s.err)
	}
	p := &s.plan
	data, err := s.Simulate(goalID, paceMinor, annualRate)
	if err != nil {
		at, _ := time.Parse(time.RFC3339, p.AsOf)
		return ledger.ReadError[SimulateResult](at, "plan; dataset=real", planFormula, ledger.ErrInvalidArgument)
	}
	meta := s.meta("plan.simulate", p.AsOf)
	meta.SourceRefs = []string{goalID}
	meta.CoverageState = model.StateComplete
	meta.Warnings = []string{}
	for _, g := range p.Goals {
		if g.GoalID == goalID && g.FXMissing {
			meta.CoverageState = model.StatePartial
			meta.Warnings = []string{"目标关联外币资产缺少汇率快照，试算起点未计入该外币资产"}
			break
		}
	}
	return serviceEnvelope(s, meta, planFormula, data)
}

func (s *Service) CoordinateEnvelope(in CoordinateInput) model.Envelope[CoordinateResult] {
	if s.err != nil {
		return ledger.ReadError[CoordinateResult](s.liveErrorTime(), "plan; dataset=real", coordinateFormula, s.err)
	}
	data, err := s.Coordinate(in)
	if err != nil {
		at, _ := time.Parse(time.RFC3339, s.plan.AsOf)
		return ledger.ReadError[CoordinateResult](at, "plan; dataset=real", coordinateFormula, ledger.ErrInvalidArgument)
	}
	meta := s.meta(coordinateFormula, s.plan.AsOf)
	state := data.State
	warnings := append([]string{}, meta.Warnings...)
	if state == model.StatePartial || state == model.StateEmpty {
		warnings = append(warnings, "统筹结果缺少输入或覆盖范围，不生成假目标日期")
	}
	refs := meta.SourceRefs
	if refs == nil {
		refs = []string{}
	}
	return model.Envelope[CoordinateResult]{RequestID: meta.RequestID, State: state, Data: &data, AsOf: meta.AsOf, Timezone: meta.Timezone,
		DataScope: "plan; dataset=real", Coverage: data.Coverage, Formula: coordinateFormula, Refs: refs, Warnings: warnings}
}

func serviceEnvelope[T any](s *Service, meta model.Meta, formula string, data T) model.Envelope[T] {
	state := meta.CoverageState
	if state == "" {
		state = model.StateComplete
	}
	cov := model.EmptyCoverage()
	if state == model.StatePartial {
		cov.MissingRanges = s.liveMissingRanges()
		if len(cov.MissingRanges) == 0 {
			cov.MissingRanges = []model.DateRange{{Reason: "partial_planning_inputs"}}
		}
	}
	refs := meta.SourceRefs
	if refs == nil {
		refs = []string{}
	}
	warnings := meta.Warnings
	if warnings == nil {
		warnings = []string{}
	}
	return model.Envelope[T]{
		RequestID: meta.RequestID,
		State:     state,
		Data:      &data,
		AsOf:      meta.AsOf,
		Timezone:  meta.Timezone,
		DataScope: "plan; dataset=real",
		Coverage:  cov,
		Formula:   formula,
		Refs:      refs,
		Warnings:  warnings,
	}
}
