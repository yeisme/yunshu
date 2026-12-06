package desktop

import (
	"context"
	"sync"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/store"
)

// Immutable, process-local demo data. Sharing this isolated connection avoids
// reseeding it for each page. Real requests always resolve their current store.
var demoLedgerPages = sync.OnceValues(func() (*app.App, error) {
	d := ledger.Demo()
	st, err := store.OpenStore(":memory:")
	if err != nil {
		return nil, err
	}
	if err := st.Seed(d.SeedData()); err != nil {
		st.Close()
		return nil, err
	}
	return app.New(st, app.WithClock(d.AsOf)), nil
})

func (s *Service) ledgerPageApp() (*app.App, error) {
	if s.rt.Dataset() == DatasetDemo {
		return demoLedgerPages()
	}
	return s.ReadApp()
}

func (s *Service) QueryEntriesPage(q app.LedgerPageQuery) (app.LedgerPage, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		return app.LedgerPage{}, err
	}
	return a.QueryEntriesPage(context.Background(), q)
}

func (s *Service) EntriesSummary(q app.LedgerPageQuery) (app.LedgerSummary, error) {
	a, err := s.ledgerPageApp()
	if err != nil {
		return app.LedgerSummary{}, err
	}
	return a.EntriesSummary(context.Background(), q)
}
