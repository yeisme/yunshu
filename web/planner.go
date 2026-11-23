package main

import (
	_ "embed"

	"yunshu/internal/model"
	"yunshu/internal/planning"
)

//go:embed mock/plan.json
var planJSON []byte

var planningService = planning.NewDemo(planJSON)

type Planner struct{}
type BalanceSheet struct{}
type envelopePlanner struct{}
type envelopeBalanceSheet struct{}

func (Planner) Goals() (planning.GoalsScreen, error) { return planningService.Goals() }
func (Planner) Simulate(goalID string, paceMinor int64, annualRate float64) (planning.SimulateResult, error) {
	return planningService.Simulate(goalID, paceMinor, annualRate)
}
func (BalanceSheet) Snapshot() (planning.BalanceSheetScreen, error) {
	return planningService.Snapshot()
}

func (envelopePlanner) Goals() model.Envelope[planning.GoalsPayload] {
	return planningService.GoalsEnvelope()
}
func (envelopePlanner) Simulate(goalID string, paceMinor int64, annualRate float64) model.Envelope[planning.SimulateResult] {
	return planningService.SimulateEnvelope(goalID, paceMinor, annualRate)
}
func (envelopeBalanceSheet) Snapshot() model.Envelope[planning.BalancePayload] {
	return planningService.SnapshotEnvelope()
}
