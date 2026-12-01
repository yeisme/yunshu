package planning

import (
	"strings"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// Explicit formula mappings keep the demo version (v10.1) out of the wire
// contract while preserving the old Planner and BalanceSheet shapes.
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

func (s *Service) GoalsEnvelope() model.Envelope[GoalsPayload] {
	screen, err := s.Goals()
	if err != nil {
		return ledger.ReadError[GoalsPayload](time.Now(), "plan; dataset=demo", planFormula, err)
	}
	return planEnvelope(screen.Meta, planFormula, GoalsPayload{screen.AssumptionSetID, screen.DataNote, screen.Profile, screen.Goals, screen.Achieved})
}

func (s *Service) SnapshotEnvelope() model.Envelope[BalancePayload] {
	screen, err := s.Snapshot()
	if err != nil {
		return ledger.ReadError[BalancePayload](time.Now(), "plan; dataset=demo", balanceFormula, err)
	}
	return BalanceSheetEnvelope(screen)
}

// BalanceSheetEnvelope wraps any BalanceSheetScreen (demo or real) into the standard Envelope.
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
	if strings.Contains(screen.Meta.DataScope, "dataset=real") {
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
	return planEnvelope(screen.Meta, balanceFormula, data)
}

func (s *Service) SimulateEnvelope(goalID string, paceMinor int64, annualRate float64) model.Envelope[SimulateResult] {
	if s.err != nil {
		return ledger.ReadError[SimulateResult](time.Now(), "plan; dataset=demo", planFormula, s.err)
	}
	p := &s.plan
	data, err := s.Simulate(goalID, paceMinor, annualRate)
	if err != nil {
		at, _ := time.Parse(time.RFC3339, p.AsOf)
		return ledger.ReadError[SimulateResult](at, "plan; dataset=demo", planFormula, ledger.ErrInvalidArgument)
	}
	return planEnvelope(planMeta("plan.simulate", p.AsOf), planFormula, data)
}

func (s *Service) CoordinateEnvelope(in CoordinateInput) model.Envelope[CoordinateResult] {
	if s.err != nil {
		return ledger.ReadError[CoordinateResult](time.Now(), "plan; dataset=demo", coordinateFormula, s.err)
	}
	data, err := s.Coordinate(in)
	if err != nil {
		at, _ := time.Parse(time.RFC3339, s.plan.AsOf)
		return ledger.ReadError[CoordinateResult](at, "plan; dataset=demo", coordinateFormula, ledger.ErrInvalidArgument)
	}
	meta := planMeta(coordinateFormula, s.plan.AsOf)
	state := data.State
	warnings := append([]string{}, meta.Warnings...)
	if state == model.StatePartial || state == model.StateEmpty {
		warnings = append(warnings, "统筹结果缺少输入或覆盖范围，不生成假目标日期")
	}
	return model.Envelope[CoordinateResult]{RequestID: meta.RequestID, State: state, Data: &data, AsOf: meta.AsOf, Timezone: meta.Timezone,
		DataScope: meta.DataScope + "; dataset=demo", Coverage: data.Coverage, Formula: coordinateFormula, Refs: meta.SourceRefs, Warnings: warnings}
}

func planEnvelope[T any](meta model.Meta, formula string, data T) model.Envelope[T] {
	return model.Envelope[T]{RequestID: meta.RequestID, State: model.StateComplete, Data: &data, AsOf: meta.AsOf, Timezone: meta.Timezone,
		DataScope: meta.DataScope + "; dataset=demo", Coverage: model.Coverage{MissingRanges: []model.DateRange{}, Sources: []model.CoverageSource{}}, Formula: formula, Refs: meta.SourceRefs, Warnings: meta.Warnings}
}
