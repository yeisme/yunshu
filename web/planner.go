package main

import (
	"context"
	"database/sql"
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
func (Planner) Coordinate(in planning.CoordinateInput) (planning.CoordinateResult, error) {
	return planningService.Coordinate(in)
}

// ForecastCashflow computes Safe-to-Spend and the 30/90-day cashflow forecast from persisted facts.
func (Planner) ForecastCashflow(horizonDays int) model.Envelope[planning.CashflowResult] {
	return shared.ForecastCashflow(horizonDays)
}

// PreviewShockRunway is read-only and follows the selected workspace dataset.
func (Planner) PreviewShockRunway(in planning.ShockInput) (planning.ShockResult, error) {
	return shockPlanningService().ShockRunway(in)
}

func (envelopePlanner) PreviewShockRunway(in planning.ShockInput) model.Envelope[planning.ShockResult] {
	return shockPlanningService().ShockRunwayEnvelope(in)
}

func shockPlanningService() *planning.Service {
	mu.RLock()
	key, clock := current, realClock
	mu.RUnlock()
	if key == "real" {
		return planning.ForLiveShock(clock())
	}
	return planningService
}

func (BalanceSheet) Snapshot() (planning.BalanceSheetScreen, error) {
	return planningService.Snapshot()
}

// RecordValuation updates one asset's latest valuation in memory and (when SQLite has that asset) persists it.
func (BalanceSheet) RecordValuation(assetID string, marketValueMinor int64, valuationAt string, source string) (planning.AssetValuation, error) {
	updated, err := planningService.RecordValuation(assetID, marketValueMinor, valuationAt, source)
	if err != nil {
		return planning.AssetValuation{}, err
	}
	mu.RLock()
	s := appStore
	mu.RUnlock()
	if s != nil {
		_ = s.WithTx(context.Background(), func(tx *sql.Tx) error {
			_, err := tx.ExecContext(context.Background(),
				`UPDATE assets SET market_value_minor=?, valuation_status='observed', valuation_at=? WHERE asset_id=?`,
				marketValueMinor, updated.ValuationAt, assetID,
			)
			return err
		})
	}
	return updated, nil
}

func (envelopePlanner) Goals() model.Envelope[planning.GoalsPayload] {
	return planningService.GoalsEnvelope()
}
func (envelopePlanner) Simulate(goalID string, paceMinor int64, annualRate float64) model.Envelope[planning.SimulateResult] {
	return planningService.SimulateEnvelope(goalID, paceMinor, annualRate)
}
func (envelopePlanner) Coordinate(in planning.CoordinateInput) model.Envelope[planning.CoordinateResult] {
	return planningService.CoordinateEnvelope(in)
}
func (envelopeBalanceSheet) Snapshot() model.Envelope[planning.BalancePayload] {
	return planningService.SnapshotEnvelope()
}
