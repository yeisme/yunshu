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

// GoalsScreen returns either the demo goals snapshot or the live SQLite-backed goals projection.
func (s *Service) GoalsScreen(demoSvc *planning.Service) (planning.GoalsScreen, error) {
	if s.rt.Dataset() != DatasetReal {
		return demoSvc.Goals()
	}
	svc, err := s.livePlanner()
	if err != nil {
		return planning.GoalsScreen{}, err
	}
	return svc.Goals()
}

// GoalsEnvelope wraps GoalsScreen into the standard model.Envelope.
func (s *Service) GoalsEnvelope(demoSvc *planning.Service) model.Envelope[planning.GoalsPayload] {
	if s.rt.Dataset() != DatasetReal {
		return demoSvc.GoalsEnvelope()
	}
	svc, err := s.livePlanner()
	if err != nil {
		return ledger.ReadError[planning.GoalsPayload](s.now().In(model.Shanghai), "plan; dataset=real", "plan-v1", err)
	}
	return svc.GoalsEnvelope()
}

// SimulateGoal runs G4/G5 simulation against the active dataset's goals.
func (s *Service) SimulateGoal(demoSvc *planning.Service, goalID string, paceMinor int64, annualRate float64) (planning.SimulateResult, error) {
	if s.rt.Dataset() != DatasetReal {
		return demoSvc.Simulate(goalID, paceMinor, annualRate)
	}
	svc, err := s.livePlanner()
	if err != nil {
		return planning.SimulateResult{}, err
	}
	return svc.Simulate(goalID, paceMinor, annualRate)
}

// SimulateEnvelope wraps SimulateGoal into the standard model.Envelope.
func (s *Service) SimulateEnvelope(demoSvc *planning.Service, goalID string, paceMinor int64, annualRate float64) model.Envelope[planning.SimulateResult] {
	if s.rt.Dataset() != DatasetReal {
		return demoSvc.SimulateEnvelope(goalID, paceMinor, annualRate)
	}
	svc, err := s.livePlanner()
	if err != nil {
		return ledger.ReadError[planning.SimulateResult](s.now().In(model.Shanghai), "plan; dataset=real", "plan-v1", err)
	}
	return svc.SimulateEnvelope(goalID, paceMinor, annualRate)
}

// CoordinateGoals runs read-only multi-goal pool coordination against the active dataset.
func (s *Service) CoordinateGoals(demoSvc *planning.Service, in planning.CoordinateInput) (planning.CoordinateResult, error) {
	if s.rt.Dataset() != DatasetReal {
		return demoSvc.Coordinate(in)
	}
	svc, err := s.livePlanner()
	if err != nil {
		return planning.CoordinateResult{}, err
	}
	return svc.Coordinate(in)
}

// CoordinateEnvelope wraps CoordinateGoals into the standard model.Envelope.
func (s *Service) CoordinateEnvelope(demoSvc *planning.Service, in planning.CoordinateInput) model.Envelope[planning.CoordinateResult] {
	if s.rt.Dataset() != DatasetReal {
		return demoSvc.CoordinateEnvelope(in)
	}
	svc, err := s.livePlanner()
	if err != nil {
		return ledger.ReadError[planning.CoordinateResult](s.now().In(model.Shanghai), "plan; dataset=real", "plan-coordinate-v1", err)
	}
	return svc.CoordinateEnvelope(in)
}

// ShockRunway runs read-only shock runway stress testing against the active dataset.
func (s *Service) ShockRunway(demoSvc *planning.Service, in planning.ShockInput) (planning.ShockResult, error) {
	if s.rt.Dataset() != DatasetReal {
		return demoSvc.ShockRunway(in)
	}
	svc, err := s.liveShockPlanner()
	if err != nil {
		return planning.ShockResult{}, err
	}
	return svc.ShockRunway(in)
}

// ShockRunwayEnvelope wraps ShockRunway into the standard model.Envelope.
func (s *Service) ShockRunwayEnvelope(demoSvc *planning.Service, in planning.ShockInput) model.Envelope[planning.ShockResult] {
	if s.rt.Dataset() != DatasetReal {
		return demoSvc.ShockRunwayEnvelope(in)
	}
	svc, err := s.liveShockPlanner()
	if err != nil {
		return ledger.ReadError[planning.ShockResult](s.now().In(model.Shanghai), "plan; dataset=real; currency=CNY", "plan-shock-v1", err)
	}
	return svc.ShockRunwayEnvelope(in)
}

// GetPlanningBaseline returns the persisted manual planning baseline (or empty baseline in demo mode).
func (s *Service) GetPlanningBaseline() (app.PlanningBaseline, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.PlanningBaseline{Currency: "CNY"}, nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return app.PlanningBaseline{}, err
	}
	return a.GetPlanningBaseline(context.Background())
}

// SavePlanningBaseline upserts the manual planning baseline in real mode (rejected in demo mode).
func (s *Service) SavePlanningBaseline(req app.SavePlanningBaselineRequest) (app.PlanningBaseline, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.PlanningBaseline{}, errDemoReadOnly("保存规划收支基线")
	}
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

// ClearPlanningBaseline clears the manual planning baseline in real mode (rejected in demo mode).
func (s *Service) ClearPlanningBaseline() error {
	if s.rt.Dataset() == DatasetDemo {
		return errDemoReadOnly("清除规划收支基线")
	}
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
