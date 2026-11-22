package main

import (
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// Explicit formula mappings keep the demo version (v10.1) out of the wire
// contract while preserving the old Planner and BalanceSheet shapes.
const planFormula = "plan-v1"
const balanceFormula = "balance-v1"

type goalsPayload struct {
	AssumptionSetID string         `json:"assumption_set_id"`
	DataNote        string         `json:"data_note"`
	Profile         Profile        `json:"profile"`
	Goals           []Goal         `json:"goals"`
	Achieved        []AchievedGoal `json:"achieved"`
}

type balancePayload struct {
	AssumptionSetID string           `json:"assumption_set_id"`
	DataNote        string           `json:"data_note"`
	Thresholds      Thresholds       `json:"thresholds"`
	Assets          []AssetValuation `json:"assets"`
	Liabilities     []Liability      `json:"liabilities"`
	NetWorthSeries  []NetWorthPoint  `json:"net_worth_series"`
	NetWorthChange  NetWorthChange   `json:"net_worth_change"`
	Health          []HealthPoint    `json:"health"`
}

type envelopePlanner struct{}
type envelopeBalanceSheet struct{}

func (envelopePlanner) Goals() model.Envelope[goalsPayload] {
	screen, err := (Planner{}).Goals()
	if err != nil {
		return ledger.ReadError[goalsPayload](time.Now(), "plan; dataset=demo", planFormula, err)
	}
	return planEnvelope(screen.Meta, planFormula, goalsPayload{screen.AssumptionSetID, screen.DataNote, screen.Profile, screen.Goals, screen.Achieved})
}

func (envelopeBalanceSheet) Snapshot() model.Envelope[balancePayload] {
	screen, err := (BalanceSheet{}).Snapshot()
	if err != nil {
		return ledger.ReadError[balancePayload](time.Now(), "plan; dataset=demo", balanceFormula, err)
	}
	return planEnvelope(screen.Meta, balanceFormula, balancePayload{screen.AssumptionSetID, screen.DataNote, screen.Thresholds, screen.Assets, screen.Liabilities, screen.NetWorthSeries, screen.NetWorthChange, screen.Health})
}

func (envelopePlanner) Simulate(goalID string, paceMinor int64, annualRate float64) model.Envelope[SimulateResult] {
	p, err := loadPlan()
	if err != nil {
		return ledger.ReadError[SimulateResult](time.Now(), "plan; dataset=demo", planFormula, err)
	}
	data, err := (Planner{}).Simulate(goalID, paceMinor, annualRate)
	if err != nil {
		at, _ := time.Parse(time.RFC3339, p.AsOf)
		return invalidArgument[SimulateResult](at, "plan; dataset=demo", planFormula, err)
	}
	return planEnvelope(planMeta("plan.simulate", p.AsOf), planFormula, data)
}

// Workspace.Info is a query. SetDataset remains a legacy command.
type envelopeWorkspace struct{}

func (envelopeWorkspace) Info() model.Envelope[WorkspaceInfo] {
	const formula = "workspace-v1"
	info, err := (Workspace{}).Info()
	if err != nil {
		return ledger.ReadError[WorkspaceInfo](ledgerClock(), "workspace", formula, err)
	}
	return model.Envelope[WorkspaceInfo]{RequestID: newRequestID(), State: model.StateComplete,
		Data: &info, AsOf: info.AsOf, Timezone: info.Timezone, DataScope: "workspace; dataset=" + info.Dataset,
		Coverage: model.Coverage{MissingRanges: []model.DateRange{}, Sources: []model.CoverageSource{}}, Formula: formula,
		Refs: []string{}, Warnings: []string{}}
}

func planEnvelope[T any](meta Meta, formula string, data T) model.Envelope[T] {
	return model.Envelope[T]{RequestID: meta.RequestID, State: model.StateComplete, Data: &data, AsOf: meta.AsOf, Timezone: meta.Timezone,
		DataScope: meta.DataScope + "; dataset=demo", Coverage: model.Coverage{MissingRanges: []model.DateRange{}, Sources: []model.CoverageSource{}}, Formula: formula, Refs: meta.SourceRefs, Warnings: meta.Warnings}
}
