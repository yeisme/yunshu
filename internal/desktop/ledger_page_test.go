package desktop

import (
	"errors"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
)

func TestDesktopEntriesPageAndEntriesSummaryDatasetIsolation(t *testing.T) {
	st := openTestStore(t)
	s, rt, _ := newTestService(t, st)
	q := app.LedgerPageQuery{PageSize: 2}
	p, err := s.QueryEntriesPage(q)
	if err != nil || p.Total != 0 || p.AsOf != testAsOf.Format(time.RFC3339Nano) {
		t.Fatalf("empty real=%+v err=%v", p, err)
	}
	rt.setDataset(DatasetDemo)
	rt.setStore(nil, errors.New("real store unavailable"))
	p, err = s.QueryEntriesPage(q)
	if err != nil || len(p.Rows) != 2 || p.NextCursor == nil {
		t.Fatalf("demo=%+v err=%v", p, err)
	}
	d := ledger.Demo()
	if p.Total != len(d.Entries("", "", "", 0).Rows) || p.AsOf != d.AsOf().Format(time.RFC3339Nano) {
		t.Fatalf("demo cutoff/count %+v", p)
	}
	sum, err := s.EntriesSummary(q)
	if err != nil || sum.Total != p.Total || sum.AsOf != p.AsOf {
		t.Fatalf("demo summary total=%d err=%v", sum.Total, err)
	}
	rt.setDataset(DatasetReal)
	if _, err := s.QueryEntriesPage(q); err == nil {
		t.Fatal("expected real store error")
	}
	rt.setStore(st, nil)
	sum, err = s.EntriesSummary(q)
	if err != nil || sum.Total != 0 || sum.CurrentMinor != nil || sum.AsOf != testAsOf.Format(time.RFC3339Nano) {
		t.Fatalf("real summary=%+v err=%v", sum, err)
	}
}
