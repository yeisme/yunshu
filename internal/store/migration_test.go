package store

import (
	"context"
	"database/sql"
	_ "embed"
	"os"
	"path/filepath"
	"testing"
	"time"
)

//go:embed schema_v1.sql
var fixtureV1 string

func legacyDB(t *testing.T, timestamp string, conflict bool) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "v1.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	execSQL(t, db, fixtureV1)
	execSQL(t, db, `INSERT INTO schema_version VALUES(1);
 INSERT INTO ledger_sources VALUES('s','fixture','csv',NULL,'2026-11-01','2026-11-21','active');
 INSERT INTO ledger_accounts VALUES('acct_v1','fixture','other',NULL,'CNY','active','s');
 INSERT INTO import_batches VALUES('imp_v1','s','fixture','applied',1,1,0,0,'2026-11-01','2026-11-01');
 INSERT INTO lineage_records VALUES('lin_v1','s','raw','row:2','商户','2026-11-01','["original"]',1);`)
	execSQL(t, db, `INSERT INTO ledger_entries VALUES('led_v1',?,'2026-10-31',8800,'CNY','expense','acct_v1',NULL,'商户',NULL,'confirmed',NULL,'2026-11-01T10:00:00+08:00',NULL,'legacy-key','imp_v1','lin_v1','ref');`, timestamp)
	execSQL(t, db, `INSERT INTO ledger_entry_metadata VALUES('led_v1',4,'["s"]')`)
	if conflict {
		execSQL(t, db, `INSERT INTO lineage_records VALUES('lin_collision','s','raw','row:3','商户','2026-11-01','["original"]',1);
  INSERT INTO ledger_entries SELECT 'led_collision',occurred_at,business_date,amount_minor,currency,direction,account_id,category_id,merchant_name,note,status,pending_reason,confirmed_at,excluded_reason,'legacy-key-2',import_batch_id,'lin_collision',external_ref FROM ledger_entries;
  INSERT INTO ledger_entry_metadata VALUES('led_collision',1,'["s"]');`)
	}
	return path
}

func execSQL(t *testing.T, db *sql.DB, statement string, args ...any) {
	t.Helper()
	if _, err := db.Exec(statement, args...); err != nil {
		t.Fatal(err)
	}
}

func TestMigrateV1ThroughV4PreservesRowsAndBackup(t *testing.T) {
	const original = "2026-10-31T19:12:00.123Z"
	path := legacyDB(t, original, false)
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for i := 0; i < 2; i++ {
		if err := s.Migrate(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	entries, err := s.Entries()
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 {
		t.Fatalf("entry count=%d", len(entries))
	}
	e := entries[0]
	at, _ := time.Parse(time.RFC3339, original)
	if e.EntryID != "led_v1" || e.DedupeKey != "legacy-key" || e.LineageID != "lin_v1" || e.Revision != 4 || len(e.SourceRefs) != 1 || e.OccurredAt != original || e.OccurredAtEpochMS != at.UnixMilli() || e.BusinessDate != "2026-11-01" || e.SourceID != "s" || e.AmountMinor != 8800 || e.MatchFingerprint == "" {
		t.Fatalf("migrated = %+v", e)
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != 4 || version != 4 {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	files, err := filepath.Glob(path + ".v1-backup-*/yunshu-v1.db")
	if err != nil || len(files) != 1 {
		t.Fatalf("backups=%v: %v", files, err)
	}
	if _, err = os.Stat(filepath.Join(filepath.Dir(files[0]), "manifest.json")); err != nil {
		t.Fatal(err)
	}
	old, err := sql.Open("sqlite", files[0])
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	var raw, date string
	if err = old.QueryRow(`SELECT raw_row,business_date FROM ledger_entries JOIN lineage_records USING(lineage_id)`).Scan(&raw, &date); err != nil || raw != `["original"]` || date != "2026-10-31" {
		t.Fatalf("restore snapshot %q/%q: %v", raw, date, err)
	}
	if err = old.QueryRow(`SELECT max(version) FROM schema_version`).Scan(&version); err != nil || version != 1 {
		t.Fatalf("backup version=%d: %v", version, err)
	}
	t.Log("V1_TO_V2_OK preserved_entries=1 preserved_revision=4 backup_schema=1 repeated_migrate=2")
}

func TestMigrateV1RollbackOnDuplicateExternalReference(t *testing.T) {
	path := legacyDB(t, "2026-10-31T19:12:00Z", true)
	if s, err := OpenStore(path); err == nil {
		s.Close()
		t.Fatal("conflicting source/external_ref migrated")
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var version, n int
	if err = db.QueryRow(`SELECT max(version) FROM schema_version`).Scan(&version); err != nil || version != 1 {
		t.Fatalf("failed migration changed version to %d: %v", version, err)
	}
	if err = db.QueryRow(`SELECT count(*) FROM ledger_entries JOIN ledger_entry_metadata USING(entry_id)`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("failed migration changed rows to %d: %v", n, err)
	}
	if err = db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name IN ('goals','audit_events','ledger_match_fingerprint')`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("partial schema: %d: %v", n, err)
	}
	t.Log("V1_ROLLBACK_OK version=1 entries=2")
}
