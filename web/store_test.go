package main

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

var testAsOf = time.Date(2026, 11, 21, 15, 0, 0, 0, cst)

func testStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenStore(filepath.Join(t.TempDir(), "yunshu.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	return s
}
func installTestStore(t *testing.T, s *Store) {
	t.Helper()
	mu.Lock()
	old, oldKey, oldClock := appStore, current, realClock
	appStore = s
	current = "real"
	realClock = func() time.Time { return testAsOf }
	mu.Unlock()
	t.Cleanup(func() { mu.Lock(); appStore = old; current = oldKey; realClock = oldClock; mu.Unlock() })
}

func importCSV(t *testing.T, s *Store, content string) ImportResult {
	t.Helper()
	i := newImporter(s)
	p, err := i.PreviewCSV(content)
	if err != nil {
		t.Fatal(err)
	}
	r, err := i.CommitImport(p)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestEmptyStoreReturnsEmptyCoverageNotZero(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)
	screen, err := (Ledger{}).Today()
	if err != nil {
		t.Fatal(err)
	}
	if screen.Meta.CoverageState != "empty" || screen.Data.Mtd.TotalMinor != nil || screen.Data.Comparison.CurrentMinor != nil {
		t.Fatalf("empty != zero: %+v", screen)
	}
	entries, err := (Ledger{}).Entries("", "", "all", 0)
	if err != nil {
		t.Fatal(err)
	}
	if entries.Meta.CoverageState != "empty" || len(entries.Rows) != 0 {
		t.Fatalf("entries=%+v", entries)
	}
	for _, p := range screen.Data.MonthlyTrend {
		if p.TotalMinor != nil {
			t.Fatal("missing month became zero")
		}
	}
	b, err := json.Marshal(screen)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("empty response: %s", b[:min(len(b), 450)])
}

func TestStoreReadFailureIsNotEmpty(t *testing.T) {
	s, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	installTestStore(t, s)
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := (Ledger{}).Today(); err == nil {
		t.Fatal("database error disguised as empty data")
	}
}

func TestWorkspaceSwitchDoesNotCopyDemoIntoStore(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)
	demo, err := (Workspace{}).SetDataset("demo")
	if err != nil {
		t.Fatal(err)
	}
	if demo.Dataset != "demo" {
		t.Fatal(demo.Dataset)
	}
	real, err := (Workspace{}).SetDataset("real")
	if err != nil {
		t.Fatal(err)
	}
	if real.Dataset != "real" {
		t.Fatal(real.Dataset)
	}
	m, err := (Ledger{}).MonthSpend()
	if err != nil || m.TotalMinor != nil {
		t.Fatalf("demo leaked: %+v %v", m, err)
	}
}

func TestCSVImportedEntriesVisibleToBoundLedgerImmediately(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)
	before, err := (Ledger{}).Entries("", "", "all", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(before.Rows) != 0 {
		t.Fatal("store not empty")
	}
	importCSV(t, s, "date,amount,merchant\n2026-11-20,88.00,商户\n")
	after, err := (Ledger{}).Today()
	if err != nil {
		t.Fatal(err)
	}
	if after.Data.Pending.Count != 1 || len(after.Data.RecentEntries) != 1 || after.Data.Mtd.TotalMinor == nil || *after.Data.Mtd.TotalMinor != 0 {
		t.Fatalf("bound ledger not refreshed: %+v", after)
	}
}
