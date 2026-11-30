package store

import (
	"context"
	"database/sql"
	"testing"
)

func TestAppSchemaVoidedStatusTriggersAndTables(t *testing.T) {
	s := testStore(t)
	importCSV(t, s, "date,amount,merchant,status\n2026-11-20,50.00,app商户,confirmed\n")
	es, err := s.Entries()
	if err != nil || len(es) != 1 {
		t.Fatalf("entries=%v err=%v", es, err)
	}
	id := es[0].EntryID

	// 1. Physical delete on ledger_entries is forbidden by DB trigger.
	rejectsSQL(t, s.db, `DELETE FROM ledger_entries WHERE entry_id=?`, id)

	// 2. Setting status='voided' without voided_at in ledger_entry_metadata is rejected.
	rejectsSQL(t, s.db, `UPDATE ledger_entries SET status='voided', pending_reason=NULL WHERE entry_id=?`, id)

	// 3. Setting voided_at in metadata + status='voided' inside WithTx succeeds atomically.
	if err := s.WithTx(context.Background(), func(tx *sql.Tx) error {
		if _, err := tx.Exec(`UPDATE ledger_entry_metadata SET voided_at='2026-11-24T10:00:00+08:00', revision=revision+1 WHERE entry_id=?`, id); err != nil {
			return err
		}
		_, err := tx.Exec(`UPDATE ledger_entries SET status='voided', pending_reason=NULL WHERE entry_id=?`, id)
		return err
	}); err != nil {
		t.Fatalf("WithTx void failed: %v", err)
	}

	// 4. Verify app tables exist at the current schema version.
	v, err := readSchemaVersion(s.db)
	if err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('changelog','app_idempotency','venture_monthly_output','classification_rule')`, 4)
	checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='voided'`, 1)
	assertFKClean(t, s.db)
}

func TestAppSchemaClassificationRuleIdempotentUpgradeOnExistingV6(t *testing.T) {
	s := testStore(t)
	importCSV(t, s, "date,amount,merchant,status\n2026-11-20,50.00,存量商户,confirmed\n")

	// Simulate a database rewritten for the app layer at v6, before
	// classification_rule existed; the at-version repair must add it back.
	if _, err := s.db.Exec(`DROP TABLE classification_rule`); err != nil {
		t.Fatalf("drop classification_rule: %v", err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='classification_rule'`, 0)

	if err := s.Migrate(context.Background()); err != nil {
		t.Fatalf("Migrate idempotent upgrade failed: %v", err)
	}

	v, err := readSchemaVersion(s.db)
	if err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='classification_rule'`, 1)
	checkCount(t, s, `SELECT count(*) FROM ledger_entries`, 1)
	assertV7Objects(t, s)
	assertFKClean(t, s.db)
}

// ensureAppSchema's full rebuild recreates ledger_entries from
// ledgerEntriesAppDDL, which predates the v7 indexes; the repair must put them back.
func TestAppSchemaRebuildAtV7ReinstallsLedgerIndexes(t *testing.T) {
	s := testStore(t)
	importCSV(t, s, "date,amount,merchant,status\n2026-11-20,50.00,重建商户,confirmed\n2026-11-21,8.00,重建商户,pending\n")
	before := fingerprint(t, s)
	// Without the guard triggers the database no longer looks rewritten, so
	// ensureAppSchema copies ledger_entries out, drops it and recreates it.
	execSQL(t, s.db, `DROP TRIGGER ledger_entries_no_delete; DROP TRIGGER ledger_entries_void_requires_timestamp`)

	if err := s.Migrate(context.Background()); err != nil {
		t.Fatalf("Migrate rebuild failed: %v", err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("rebuild changed ledger rows")
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name IN ('ledger_entries_no_delete','ledger_entries_void_requires_timestamp')`, 2)
	assertV7Objects(t, s)
	assertV7HotPathPlans(t, s.db)
	assertFKClean(t, s.db)
}
