package main

import (
	_ "embed"

	"yunshu/internal/app"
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

func (Planner) Goals() (planning.GoalsScreen, error) {
	logCall("Planner.Goals")
	return shared.GoalsScreen(planningService)
}
func (Planner) Simulate(goalID string, paceMinor int64, annualRate float64) (planning.SimulateResult, error) {
	logCall("Planner.Simulate")
	return shared.SimulateGoal(planningService, goalID, paceMinor, annualRate)
}
func (Planner) Coordinate(in planning.CoordinateInput) (planning.CoordinateResult, error) {
	logCall("Planner.Coordinate")
	return shared.CoordinateGoals(planningService, in)
}

// GetPlanningBaseline returns the optional manual monthly cashflow baseline for real goals planning.
func (Planner) GetPlanningBaseline() (app.PlanningBaseline, error) {
	logCall("Planner.GetPlanningBaseline")
	return shared.GetPlanningBaseline()
}

// SavePlanningBaseline persists the manual monthly cashflow baseline in real mode.
func (Planner) SavePlanningBaseline(req app.SavePlanningBaselineRequest) (app.PlanningBaseline, error) {
	logCall("Planner.SavePlanningBaseline")
	return shared.SavePlanningBaseline(req)
}

// ClearPlanningBaseline clears the manual monthly cashflow baseline in real mode.
func (Planner) ClearPlanningBaseline() error {
	logCall("Planner.ClearPlanningBaseline")
	return shared.ClearPlanningBaseline()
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

// Snapshot returns the active dataset's balance sheet (demo vector or real SQLite + FX).
func (BalanceSheet) Snapshot() (planning.BalanceSheetScreen, error) {
	logCall("BalanceSheet.Snapshot")
	return shared.BalanceSheetSnapshot(planningService)
}

// RecordValuation updates one asset's latest valuation (in memory for demo; persisted with history + audit for real).
func (BalanceSheet) RecordValuation(assetID string, marketValueMinor int64, valuationAt string, source string) (planning.AssetValuation, error) {
	logCall("BalanceSheet.RecordValuation")
	return shared.RecordBalanceSheetValuation(planningService, assetID, marketValueMinor, valuationAt, source)
}

// RecordValuationCheckin records a valuation check-in with optional note and returns the updated asset and valuation ID.
func (BalanceSheet) RecordValuationCheckin(req app.ValuationCheckinRequest) (app.ValuationCheckinResult, error) {
	logCall("BalanceSheet.RecordValuationCheckin")
	return shared.RecordValuationCheckin(req)
}

// CreateAsset creates a persisted asset (auto-resolving a default account if account_id is omitted).
func (BalanceSheet) CreateAsset(req app.AssetCreateRequest) (app.AssetWriteResult, error) {
	logCall("BalanceSheet.CreateAsset")
	return shared.CreateAsset(req)
}

// UpdateAsset updates an active persisted asset.
func (BalanceSheet) UpdateAsset(req app.AssetUpdateRequest) (app.AssetWriteResult, error) {
	logCall("BalanceSheet.UpdateAsset")
	return shared.UpdateAsset(req)
}

// ArchiveAsset soft-archives an active asset by setting archived_at.
func (BalanceSheet) ArchiveAsset(assetID string) (app.AssetWriteResult, error) {
	logCall("BalanceSheet.ArchiveAsset")
	return shared.ArchiveAsset(assetID)
}

// CreateLiability creates a persisted liability row.
func (BalanceSheet) CreateLiability(req app.LiabilityCreateRequest) (app.LiabilityWriteResult, error) {
	logCall("BalanceSheet.CreateLiability")
	return shared.CreateLiability(req)
}

// UpdateLiability updates an active persisted liability row.
func (BalanceSheet) UpdateLiability(req app.LiabilityUpdateRequest) (app.LiabilityWriteResult, error) {
	logCall("BalanceSheet.UpdateLiability")
	return shared.UpdateLiability(req)
}

// ArchiveLiability soft-archives an active liability by setting archived_at.
func (BalanceSheet) ArchiveLiability(liabilityID string) (app.LiabilityWriteResult, error) {
	logCall("BalanceSheet.ArchiveLiability")
	return shared.ArchiveLiability(liabilityID)
}

// ListValuationHistory lists immutable asset_valuation_history entries (filtered by assetID when non-empty).
func (BalanceSheet) ListValuationHistory(assetID string) ([]app.ValuationHistoryItem, error) {
	logCall("BalanceSheet.ListValuationHistory")
	return shared.ListValuationHistory(assetID)
}

func (envelopePlanner) Goals() model.Envelope[planning.GoalsPayload] {
	return shared.GoalsEnvelope(planningService)
}
func (envelopePlanner) Simulate(goalID string, paceMinor int64, annualRate float64) model.Envelope[planning.SimulateResult] {
	return shared.SimulateEnvelope(planningService, goalID, paceMinor, annualRate)
}
func (envelopePlanner) Coordinate(in planning.CoordinateInput) model.Envelope[planning.CoordinateResult] {
	return shared.CoordinateEnvelope(planningService, in)
}
func (envelopeBalanceSheet) Snapshot() model.Envelope[planning.BalancePayload] {
	return shared.BalanceSheetSnapshotEnvelope(planningService)
}
