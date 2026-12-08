package desktop

import (
	"testing"
	"time"

	"yunshu/internal/app"
)

func TestDesktopEntriesPageAndEntriesSummaryDatasetIsolation(t *testing.T) {
	st := openTestStore(t)
	s, rt, _ := newTestService(t, st)
	q := app.LedgerPageQuery{PageSize: 2}
	p, err := s.QueryEntriesPage(q)
	if err != nil || p.Total != 0 || p.AsOf != testAsOf.Format(time.RFC3339Nano) {
		t.Fatalf("empty real=%+v err=%v", p, err)
	}
	rt.setStore(nil, nil)
	if _, err := s.QueryEntriesPage(q); err == nil {
		t.Fatal("expected real store error")
	}
	rt.setStore(st, nil)
	sum, err := s.EntriesSummary(q)
	if err != nil || sum.Total != 0 || sum.CurrentMinor != nil || sum.AsOf != testAsOf.Format(time.RFC3339Nano) {
		t.Fatalf("real summary=%+v err=%v", sum, err)
	}
}
