package desktop

import (
	"context"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

func (s *Service) livePlanner() (*planning.Service, error) {
	a, err := s.ReadApp()
	if err != nil {
		return nil, err
	}
	return a.BuildLivePlanningService(context.Background())
}

func (s *Service) liveShockPlanner() (*planning.Service, error) {
	a, err := s.ReadApp()
	if err != nil {
		return nil, err
	}
	return a.BuildLiveShockService(context.Background())
}

// GoalsScreen returns the SQLite-backed goals projection.
func (s *Service) GoalsScreen() (planning.GoalsScreen, error) {
	svc, err := s.livePlanner()
	if err != nil {
		return planning.GoalsScreen{}, err
	}
	return svc.Goals()
}

// GoalsEnvelope wraps GoalsScreen into the standard model.Envelope.
func (s *Service) GoalsEnvelope() model.Envelope[planning.GoalsPayload] {
	svc, err := s.livePlanner()
	if err != nil {
		return ledger.ReadError[planning.GoalsPayload](s.now().In(model.Shanghai), "plan; dataset=real", "plan-v1", err)
	}
	return svc.GoalsEnvelope()
}

// SimulateGoal runs G4/G5 simulation against the active dataset's goals.
func (s *Service) SimulateGoal(goalID string, paceMinor int64, annualRate float64) (planning.SimulateResult, error) {
	svc, err := s.livePlanner()
	if err != nil {
		return planning.SimulateResult{}, err
	}
	return svc.Simulate(goalID, paceMinor, annualRate)
}

// SimulateEnvelope wraps SimulateGoal into the standard model.Envelope.
func (s *Service) SimulateEnvelope(goalID string, paceMinor int64, annualRate float64) model.Envelope[planning.SimulateResult] {
	svc, err := s.livePlanner()
	if err != nil {
		return ledger.ReadError[planning.SimulateResult](s.now().In(model.Shanghai), "plan; dataset=real", "plan-v1", err)
	}
	return svc.SimulateEnvelope(goalID, paceMinor, annualRate)
}

// CoordinateGoals runs read-only multi-goal pool coordination against the active dataset.
func (s *Service) CoordinateGoals(in planning.CoordinateInput) (planning.CoordinateResult, error) {
	svc, err := s.livePlanner()
	if err != nil {
		return planning.CoordinateResult{}, err
	}
	return svc.Coordinate(in)
}

// CoordinateEnvelope wraps CoordinateGoals into the standard model.Envelope.
func (s *Service) CoordinateEnvelope(in planning.CoordinateInput) model.Envelope[planning.CoordinateResult] {
	svc, err := s.livePlanner()
	if err != nil {
		return ledger.ReadError[planning.CoordinateResult](s.now().In(model.Shanghai), "plan; dataset=real", "plan-coordinate-v1", err)
	}
	return svc.CoordinateEnvelope(in)
}

// ShockRunway runs read-only shock runway stress testing against the active dataset.
func (s *Service) ShockRunway(in planning.ShockInput) (planning.ShockResult, error) {
	svc, err := s.liveShockPlanner()
	if err != nil {
		return planning.ShockResult{}, err
	}
	return svc.ShockRunway(in)
}

// ShockRunwayEnvelope wraps ShockRunway into the standard model.Envelope.
func (s *Service) ShockRunwayEnvelope(in planning.ShockInput) model.Envelope[planning.ShockResult] {
	svc, err := s.liveShockPlanner()
	if err != nil {
		return ledger.ReadError[planning.ShockResult](s.now().In(model.Shanghai), "plan; dataset=real; currency=CNY", "plan-shock-v1", err)
	}
	return svc.ShockRunwayEnvelope(in)
}

// GetPlanningBaseline returns the persisted manual planning baseline.
func (s *Service) GetPlanningBaseline() (app.PlanningBaseline, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.PlanningBaseline{}, err
	}
	return a.GetPlanningBaseline(context.Background())
}

// SavePlanningBaseline upserts the manual planning baseline.
func (s *Service) SavePlanningBaseline(req app.SavePlanningBaselineRequest) (app.PlanningBaseline, error) {
	if strings.TrimSpace(req.Entrypoint) == "" {
		req.Entrypoint = "desktop"
	}
	if strings.TrimSpace(req.ActorType) == "" {
		req.ActorType = "user"
	}
	if strings.TrimSpace(req.ActorID) == "" {
		req.ActorID = "desktop-user"
	}
	return Command(s, (*app.App).SavePlanningBaseline, req)
}

// ClearPlanningBaseline clears the manual planning baseline.
func (s *Service) ClearPlanningBaseline() error {
	a, err := s.WriteApp()
	if err != nil {
		return err
	}
	return a.ClearPlanningBaseline(context.Background(), store.AuditActor{
		ActorType:  "user",
		ActorID:    "desktop-user",
		Entrypoint: "desktop",
	})
}
