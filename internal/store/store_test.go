package store

import (
	"context"
	"github.com/egoist/mygo"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
	"yunshu/internal/model"
	"yunshu/internal/testfixture"
)

var testAsOf = time.Date(2026, 11, 21, 15, 0, 0, 0, model.Shanghai)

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
	if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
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

func TestEntriesJoinFetchesMetadataAndRejectsMissingMetadata(t *testing.T) {
	s := testStore(t)
	seed := testfixture.HistoricalSample().SeedData()
	if err := s.Seed(seed); err != nil {
		t.Fatal(err)
	}
	want := make(map[string]model.LedgerEntry, len(seed.Entries))
	for _, entry := range seed.Entries {
		want[entry.EntryID] = entry
	}
	entries, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != len(want) {
		t.Fatalf("entries=%d, want %d", len(entries), len(want))
	}
	for _, entry := range entries {
		expected, ok := want[entry.EntryID]
		if !ok {
			t.Fatalf("unexpected entry %q", entry.EntryID)
		}
		if entry.Revision != expected.Revision || !reflect.DeepEqual(entry.SourceRefs, expected.SourceRefs) {
			t.Fatalf("metadata for %s = revision %d refs %v, want revision %d refs %v", entry.EntryID, entry.Revision, entry.SourceRefs, expected.Revision, expected.SourceRefs)
		}
	}
	dataset, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range dataset.SeedData().Entries {
		expected := want[entry.EntryID]
		if entry.Revision != expected.Revision || !reflect.DeepEqual(entry.SourceRefs, expected.SourceRefs) {
			t.Fatalf("dataset metadata for %s = revision %d refs %v, want revision %d refs %v", entry.EntryID, entry.Revision, entry.SourceRefs, expected.Revision, expected.SourceRefs)
		}
	}
	if _, err := s.db.Exec(`DELETE FROM ledger_entry_metadata WHERE entry_id=?`, entries[0].EntryID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Entries(); err == nil {
		t.Fatal("Entries silently accepted an entry without metadata")
	}
}

func TestStoreReopenPersistsData(t *testing.T) {
	path := filepath.Join(t.TempDir(), "persist.db")
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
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
	wantPath := filepath.Join(dir, "yunshu.db")
	gotInfo, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat database path %q: %v", path, err)
	}
	wantInfo, err := os.Stat(wantPath)
	if err != nil {
		t.Fatalf("stat expected path %q: %v", wantPath, err)
	}
	if !os.SameFile(gotInfo, wantInfo) {
		t.Fatalf("database path=%s, want same file as %s", path, wantPath)
	}
	n, err := s.CountEntries()
	if err != nil || n != 0 {
		t.Fatalf("default startup seeded fake data: count=%d err=%v", n, err)
	}
}

func TestLedgerSchemaPreservesLegacyFieldsAndAddsV2Projection(t *testing.T) {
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
	want := []string{"entry_id", "occurred_at", "business_date", "amount_minor", "currency", "direction", "account_id", "category_id", "merchant_name", "note", "status", "pending_reason", "confirmed_at", "excluded_reason", "dedupe_key", "import_batch_id", "lineage_id", "external_ref", "source_id", "match_fingerprint", "occurred_at_epoch_ms", "transfer_group_id", "transfer_role"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("schema=%v", got)
	}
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
	total, n, _ := d.Sum(time.Date(2026, 11, 1, 0, 0, 0, 0, model.Shanghai), testAsOf, nil)
	if total != 17600 || n != 2 {
		t.Fatalf("November total=%d n=%d", total, n)
	}
	total, n, _ = d.Sum(time.Date(2026, 11, 1, 0, 0, 0, 0, model.Shanghai).AddDate(0, -1, 0), time.Date(2026, 11, 1, 0, 0, 0, 0, model.Shanghai), nil)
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
	m := d.MonthSpend()
	if m.TotalMinor == nil || *m.TotalMinor != 800 || m.EntryCount != 2 {
		t.Fatalf("mtd=%+v", m)
	}
	if q := d.PendingQueue(); q.Count != 1 || q.AmountMinor == nil || *q.AmountMinor != 9900 || len(q.Groups) != 1 || len(q.Warnings) != 0 {
		t.Fatalf("pending=%+v", q)
	}
}

func TestStoreRejectsConstraintFailuresNotAsDuplicates(t *testing.T) {
	s := testStore(t)
	if err := s.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
		t.Fatal(err)
	}
	e := testfixture.HistoricalSample().SeedData().Entries[0]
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

func TestSqliteFileURI(t *testing.T) {
	if got, want := sqliteFileURI("/tmp/a b/yunshu.db", "mode=rw"), "file:///tmp/a%20b/yunshu.db?mode=rw"; got != want {
		t.Fatalf("posix URI=%q, want %q", got, want)
	}
	if got, want := sqliteFileURI("C:/Users/runner/yunshu.db", "mode=rw"), "file:///C:/Users/runner/yunshu.db?mode=rw"; got != want {
		t.Fatalf("windows URI=%q, want %q", got, want)
	}
}
