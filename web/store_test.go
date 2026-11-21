package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

var testAsOf = time.Date(2026, 11, 21, 15, 0, 0, 0, cst)

func testStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenStore(filepath.Join(t.TempDir(), "yunshu.db"))
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { return testAsOf }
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
	old, oldKey := appStore, current
	appStore = s
	current = "real"
	mu.Unlock()
	t.Cleanup(func() { mu.Lock(); appStore = old; current = oldKey; mu.Unlock() })
}
func importCSV(t *testing.T, s *Store, content string) ImportResult {
	t.Helper()
	i := &Importer{store: s}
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

func TestStoreMigrationIsIdempotent(t *testing.T) {
	s := testStore(t)
	if err := s.Seed(buildReal()); err != nil {
		t.Fatal(err)
	}
	before, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	for n := 0; n < 2; n++ {
		if err := s.Migrate(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	after, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if len(before) != 4 || !reflect.DeepEqual(before, after) {
		t.Fatalf("migration changed data: before=%+v after=%+v", before, after)
	}
	var count int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM schema_version`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("version rows=%d", count)
	}
}
func TestStoreReopenPersistsData(t *testing.T) {
	path := filepath.Join(t.TempDir(), "persist.db")
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Seed(buildReal()); err != nil {
		t.Fatal(err)
	}
	before, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	after, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(before, after) {
		t.Fatal("restart changed ledger")
	}
}
func TestStoreUsesMyGoUserData(t *testing.T) {
	dir := t.TempDir()
	mygo.App.SetPath(mygo.PathUserData, dir)
	defer mygo.App.SetPath(mygo.PathUserData, "")
	s, err := OpenStore("")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var seq int
	var name, path string
	if err := s.db.QueryRow(`PRAGMA database_list`).Scan(&seq, &name, &path); err != nil {
		t.Fatal(err)
	}
	realDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	if path != filepath.Join(realDir, "yunshu.db") {
		t.Fatalf("database path=%s", path)
	}
	n, err := s.CountEntries()
	if err != nil || n != 0 {
		t.Fatalf("default startup seeded fake data: count=%d err=%v", n, err)
	}
}
func TestLedgerSchemaHasExactly18Fields(t *testing.T) {
	s := testStore(t)
	rows, err := s.db.Query(`PRAGMA table_info(ledger_entries)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var cid, notnull, pk int
		var name, typ string
		var def any
		if err := rows.Scan(&cid, &name, &typ, &notnull, &def, &pk); err != nil {
			t.Fatal(err)
		}
		got = append(got, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := []string{"entry_id", "occurred_at", "business_date", "amount_minor", "currency", "direction", "account_id", "category_id", "merchant_name", "note", "status", "pending_reason", "confirmed_at", "excluded_reason", "dedupe_key", "import_batch_id", "lineage_id", "external_ref"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("schema=%v", got)
	}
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
func TestBusinessDateUsesBeijingBoundary(t *testing.T) {
	s := testStore(t)
	r := importCSV(t, s, "date,amount,merchant,status\n2026-10-31T19:12:00Z,88.00,北京,confirmed\n")
	if r.Imported != 1 {
		t.Fatalf("import=%+v", r)
	}
	es, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if len(es) != 1 || es[0].OccurredAt != "2026-10-31T19:12:00Z" || es[0].BusinessDate != "2026-11-01" {
		t.Fatalf("entries=%+v", es)
	}
	// Client supplied business_date is ignored even on the direct store boundary.
	forged := es[0]
	forged.BusinessDate = "1999-01-01"
	forged.EntryID = "led_boundary_override"
	forged.DedupeKey = "boundary_override"
	if _, err := s.InsertEntry(forged); err != nil {
		t.Fatal(err)
	}
	es, err = s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range es {
		if e.BusinessDate != "2026-11-01" {
			t.Fatalf("client override accepted: %+v", e)
		}
	}
	d, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	total, n, _ := d.sum(monthStart(testAsOf), testAsOf, nil)
	if total != 17600 || n != 2 {
		t.Fatalf("November total=%d n=%d", total, n)
	}
	total, n, _ = d.sum(monthStart(testAsOf).AddDate(0, -1, 0), monthStart(testAsOf), nil)
	if total != 0 || n != 0 {
		t.Fatalf("October total=%d n=%d", total, n)
	}
}
func TestPendingDoesNotEnterSum(t *testing.T) {
	s := testStore(t)
	r := importCSV(t, s, "date,amount,merchant,status\n2026-11-05,99.00,待确认,\n2026-11-06,10.00,已确认,confirmed\n2026-11-07,-2.00,退款,confirmed\n")
	if r.Imported != 3 {
		t.Fatalf("import=%+v", r)
	}
	d, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	m := d.mtd()
	if m.TotalMinor == nil || *m.TotalMinor != 800 || m.EntryCount != 2 {
		t.Fatalf("mtd=%+v", m)
	}
	if q := d.pending(); q.Count != 1 || q.AmountMinor != 9900 {
		t.Fatalf("pending=%+v", q)
	}
}
func TestStoreRejectsConstraintFailuresNotAsDuplicates(t *testing.T) {
	s := testStore(t)
	if err := s.Seed(buildReal()); err != nil {
		t.Fatal(err)
	}
	e := buildReal().entries[0]
	e.EntryID = "led_invalid"
	e.DedupeKey = "invalid"
	e.Status = "pending"
	e.PendingReason = nil
	e.ConfirmedAt = nil
	if added, err := s.InsertEntry(e); err == nil || added {
		t.Fatalf("invalid status silently ignored: added=%v err=%v", added, err)
	}
	e.Status = "confirmed"
	e.ConfirmedAt = strp(testAsOf.Format(time.RFC3339))
	e.AccountID = "acct_missing"
	if _, err := s.InsertEntry(e); err == nil {
		t.Fatal("missing account accepted")
	}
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
