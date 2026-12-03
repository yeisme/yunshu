package desktop

import (
	"context"

	"yunshu/internal/app"
)

func (s *Service) ListBudgets() ([]app.BudgetItem, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []app.BudgetItem{}, nil
	}
	a, err := s.ReadApp()
	if err != nil {
		return []app.BudgetItem{}, err
	}
	return a.ListBudgets(context.Background())
}

func (s *Service) UpsertBudget(req app.BudgetUpsertRequest) (app.BudgetItem, error) {
	return Command(s, (*app.App).UpsertBudget, req)
}

func (s *Service) CopyMonthBudgets(req app.CopyMonthBudgetsRequest) (app.CopyMonthBudgetsResult, error) {
	return Command(s, (*app.App).CopyMonthBudgets, req)
}

func (s *Service) DisableBudget(budgetID string) error {
	a, err := s.WriteApp()
	if err != nil {
		return err
	}
	return a.DeleteBudget(context.Background(), budgetID)
}

func (s *Service) BudgetStatus(month string) (app.BudgetStatusReport, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.NewBudgetStatusReport(month, s.now())
	}
	a, err := s.ReadApp()
	if err != nil {
		return app.BudgetStatusReport{Categories: []app.BudgetProgress{}}, err
	}
	return a.BudgetStatus(context.Background(), month)
}
