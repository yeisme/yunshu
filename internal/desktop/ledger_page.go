package desktop

import (
	"context"

	"yunshu/internal/app"
)

func (s *Service) QueryEntriesPage(q app.LedgerPageQuery) (app.LedgerPage, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.LedgerPage{}, err
	}
	return a.QueryEntriesPage(context.Background(), q)
}

func (s *Service) EntriesSummary(q app.LedgerPageQuery) (app.LedgerSummary, error) {
	a, err := s.ReadApp()
	if err != nil {
		return app.LedgerSummary{}, err
	}
	return a.EntriesSummary(context.Background(), q)
}
