package store

import (
	"context"
	"database/sql"
	_ "embed"
	"path/filepath"
	"strings"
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

func TestMigrateV1ThroughCurrentPreservesRowsAndBackup(t *testing.T) {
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
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	files, err := filepath.Glob(filepath.Join(s.migrationBackupDir(), "yunshu-v1-*.db"))
	if err != nil || len(files) != 1 {
		t.Fatalf("backups=%v: %v", files, err)
	}
	if err = Verify(files[0]); err != nil {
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

// queryPlan returns the EXPLAIN QUERY PLAN detail lines for q.
func queryPlan(t *testing.T, db *sql.DB, q string, args ...any) []string {
	t.Helper()
	rows, err := db.Query("EXPLAIN QUERY PLAN "+q, args...)
	if err != nil {
		t.Fatalf("explain %q: %v", q, err)
	}
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return plan
}

func planHas(plan []string, part string) bool {
	for _, line := range plan {
		if strings.Contains(line, part) {
			return true
		}
	}
	return false
}

// v7HotPaths are the ledger query shapes the v7 indexes exist for. Each must
// read through its index with no temporary sort.
var v7HotPaths = []struct {
	name, query string
	args        []any
	index       string
}{
	{"category totals", `SELECT category_id, COUNT(CASE WHEN status != 'voided' THEN 1 END), COUNT(CASE WHEN status = 'confirmed' THEN 1 END),
	        SUM(CASE WHEN status = 'confirmed' THEN CASE WHEN direction = 'refund' THEN -amount_minor ELSE amount_minor END END)
	   FROM ledger_entries WHERE category_id IS NOT NULL GROUP BY category_id`, nil, "INDEX idx_ledger_category (category_id>?)"},
	{"one category", `SELECT category_id, COUNT(CASE WHEN status != 'voided' THEN 1 END) FROM ledger_entries WHERE category_id = ? GROUP BY category_id`, []any{"cat_food"}, "INDEX idx_ledger_category (category_id=?)"},
	{"timeline page", `SELECT entry_id FROM ledger_entries ORDER BY occurred_at_epoch_ms DESC, entry_id DESC LIMIT 50`, nil, "SCAN ledger_entries USING COVERING INDEX idx_ledger_occurred"},
	{"timeline page with metadata", `SELECT e.entry_id, m.revision, l.locator FROM ledger_entries e JOIN ledger_entry_metadata m USING(entry_id)
	   LEFT JOIN lineage_records l ON l.lineage_id = e.lineage_id ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC LIMIT ?`, []any{51}, "SCAN e USING INDEX idx_ledger_occurred"},
}

func assertV7HotPathPlans(t *testing.T, db *sql.DB) {
	t.Helper()
	for _, hp := range v7HotPaths {
		plan := queryPlan(t, db, hp.query, hp.args...)
		if !planHas(plan, hp.index) || planHas(plan, "TEMP B-TREE") {
			t.Fatalf("%s plan = %q, want %q without a temp b-tree", hp.name, plan, hp.index)
		}
		t.Logf("PLAN v7 %s: %s", hp.name, strings.Join(plan, " | "))
	}
}

func assertV7Objects(t *testing.T, s *Store) {
	t.Helper()
	if n := strings.Count(schemaV7+migrationV7, "\nCREATE "); len(v7Objects) != n || n != 15 {
		t.Fatalf("parsed %d v7 objects %v from %d CREATE statements, want 15", len(v7Objects), v7Objects, n)
	}
	for _, name := range v7Objects {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name=?`, name).Scan(&n); err != nil || n != 1 {
			t.Fatalf("v7 object %s: count=%d err=%v", name, n, err)
		}
	}
}

func TestMigrateFreshDatabaseInstallsV7(t *testing.T) {
	s := testStore(t)
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v", v, err)
	}
	assertV7Objects(t, s)
	assertV7HotPathPlans(t, s.db)
	t.Logf("FRESH_V7_OK schema_version=%d v7_objects=%d", schemaVersion, len(v7Objects))
}

func TestMigrateV6ToV7AddsIndexesAndKeepsWorkflowRows(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for range 5 {
		if _, err := s.migrateOne(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 6 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name IN ('idx_ledger_category','idx_ledger_occurred')`, 0)
	for _, hp := range v7HotPaths {
		t.Logf("PLAN v6 %s: %s", hp.name, strings.Join(queryPlan(t, s.db, hp.query, hp.args...), " | "))
	}
	if plan := queryPlan(t, s.db, v7HotPaths[2].query); !planHas(plan, "USE TEMP B-TREE FOR ORDER BY") {
		t.Fatalf("v6 timeline plan = %q, want a temp b-tree sort", plan)
	}
	// A workflow that ran under v6 created its tables lazily and left a row.
	execSQL(t, s.db, schemaV7)
	execSQL(t, s.db, `INSERT INTO app_confirmation_tokens VALUES('ctok_v6','sha256:v6','yunshu.ledger.confirm','led_v1',4,'sha256:s','local-owner','cli','2026-11-01T10:00:00+08:00','2026-11-01T10:10:00+08:00',1,NULL,NULL)`)
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v7+ migration changed ledger rows")
	}
	checkCount(t, s, `SELECT count(*) FROM app_confirmation_tokens WHERE token_id='ctok_v6' AND target_id='led_v1'`, 1)
	assertV7Objects(t, s)
	assertV8Objects(t, s)
	assertV7HotPathPlans(t, s.db)
	assertV8FXPlan(t, s.db)
	assertFKClean(t, s.db)

	f := migrationFiles(t, s, 6)
	if len(f) != 1 {
		t.Fatalf("v6 checkpoints=%v, want exactly one after two Migrate calls", f)
	}
	if err = Verify(f[0]); err != nil {
		t.Fatal(err)
	}
	m, err := readManifest(f[0])
	if err != nil || m.SchemaVersion != 6 || m.Migration == nil || m.Migration.FromVersion != 6 || m.Migration.ToVersion != 7 || m.RowCounts["app_confirmation_tokens"] != 1 {
		t.Fatalf("v6 checkpoint manifest=%+v: %v", m, err)
	}
	t.Log("V6_TO_V8_OK history=8 workflow_rows_kept=1 checkpoint_v6=1 ledger_hash_unchanged=true")
}

func assertV8Objects(t *testing.T, s *Store) {
	t.Helper()
	if len(v8Objects) != 4 {
		t.Fatalf("parsed %d v8 objects %v, want 4", len(v8Objects), v8Objects)
	}
	for _, name := range v8Objects {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name=?`, name).Scan(&n); err != nil || n != 1 {
			t.Fatalf("v8 object %s: count=%d err=%v", name, n, err)
		}
	}
}

func assertV8FXPlan(t *testing.T, db *sql.DB) {
	t.Helper()
	plan := queryPlan(t, db, `
		SELECT snapshot_id FROM fx_rate_snapshot
		WHERE base_currency = ? AND quote_currency = ? AND rate_timestamp_epoch_ms <= ?
		ORDER BY rate_timestamp_epoch_ms DESC, rowid DESC LIMIT 1`,
		"USD", "CNY", int64(1795910400000),
	)
	if !planHas(plan, "idx_fx_lookup") || planHas(plan, "TEMP B-TREE") {
		t.Fatalf("v8 fx lookup plan = %q, want idx_fx_lookup without temp b-tree", plan)
	}
}

func TestMigrateFreshDatabaseInstallsV8(t *testing.T) {
	s := testStore(t)
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	assertV7Objects(t, s)
	assertV8Objects(t, s)
	assertV7HotPathPlans(t, s.db)
	assertV8FXPlan(t, s.db)
}

func TestMigrateV7ToV8InstallsFXSnapshotAndIndexPlan(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step cleanly up to v7 (v1->2->3->4->5->6->7 = 6 steps).
	for range 6 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 7 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='fx_rate_snapshot'`, 0)
	before := fingerprint(t, s)

	if done, err := s.migrateOne(ctx); err != nil || done {
		t.Fatalf("v7->v8 migrateOne failed: done=%v err=%v", done, err)
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != 8 || version != 8 {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v8 migration changed ledger rows")
	}
	assertV8Objects(t, s)
	assertV8FXPlan(t, s.db)
	assertFKClean(t, s.db)
	f := migrationFiles(t, s, 7)
	if len(f) != 1 {
		t.Fatalf("v7 checkpoints=%v, want 1", f)
	}
	if err = Verify(f[0]); err != nil {
		t.Fatal(err)
	}
}

func assertV9Objects(t *testing.T, s *Store) {
	t.Helper()
	if len(v9Objects) != 6 {
		t.Fatalf("parsed %d v9 objects %v, want 6", len(v9Objects), v9Objects)
	}
	for _, name := range v9Objects {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name=?`, name).Scan(&n); err != nil || n != 1 {
			t.Fatalf("v9 object %s: count=%d err=%v", name, n, err)
		}
	}
}

func assertV9CashflowPlan(t *testing.T, db *sql.DB) {
	t.Helper()
	plan := queryPlan(t, db, `
		SELECT snapshot_id FROM account_balance_snapshot
		WHERE account_id = ? AND as_of_epoch_ms <= ?
		ORDER BY as_of_epoch_ms DESC, rowid DESC LIMIT 1`,
		"acct_1", int64(1795910400000),
	)
	if !planHas(plan, "idx_balance_snapshot_account") || planHas(plan, "TEMP B-TREE") {
		t.Fatalf("v9 balance snapshot plan = %q, want idx_balance_snapshot_account without temp b-tree", plan)
	}
}

func TestMigrateFreshDatabaseInstallsV9(t *testing.T) {
	s := testStore(t)
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	assertV7Objects(t, s)
	assertV8Objects(t, s)
	assertV9Objects(t, s)
	assertV9CashflowPlan(t, s.db)
}

func TestMigrateV8ToV9InstallsCashflowTablesAndIndexPlan(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v8 (v1->2->3->4->5->6->7->8 = 7 steps).
	for range 7 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 8 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='account_balance_snapshot'`, 0)
	before := fingerprint(t, s)

	if done, err := s.migrateOne(ctx); err != nil || done {
		t.Fatalf("v8->v9 migrateOne failed: done=%v err=%v", done, err)
	}
	for range 2 {
		v, err := readSchemaVersion(s.db)
		if err != nil || v != 9 {
			t.Fatalf("v9 version=%d: %v", v, err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != 9 || version != 9 {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v9 migration changed ledger rows")
	}
	assertV9Objects(t, s)
	assertV9CashflowPlan(t, s.db)
	assertFKClean(t, s.db)
}

func assertV10Objects(t *testing.T, s *Store) {
	t.Helper()
	if len(v10Objects) != 12 {
		t.Fatalf("parsed %d v10 objects %v, want 12", len(v10Objects), v10Objects)
	}
	for _, name := range v10Objects {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name=?`, name).Scan(&n); err != nil || n != 1 {
			t.Fatalf("v10 object %s: count=%d err=%v", name, n, err)
		}
	}
}

func assertV10ReimbursementPlan(t *testing.T, db *sql.DB) {
	t.Helper()
	planItem := queryPlan(t, db, `
		SELECT claim_id, claimed_minor FROM reimbursement_claim_item
		WHERE entry_id = ? AND removed_at IS NULL`,
		"led_v1",
	)
	if !planHas(planItem, "idx_reimb_item_entry") {
		t.Fatalf("v10 item plan = %q, want idx_reimb_item_entry", planItem)
	}
	planSettle := queryPlan(t, db, `
		SELECT settlement_id, settled_minor FROM reimbursement_settlement
		WHERE claim_id = ?`,
		"rc_1",
	)
	if !planHas(planSettle, "idx_reimb_settlement_claim") {
		t.Fatalf("v10 settlement plan = %q, want idx_reimb_settlement_claim", planSettle)
	}
}

func TestMigrateFreshDatabaseInstallsV10(t *testing.T) {
	s := testStore(t)
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	assertV7Objects(t, s)
	assertV8Objects(t, s)
	assertV9Objects(t, s)
	assertV10Objects(t, s)
	assertV10ReimbursementPlan(t, s.db)
}

func TestMigrateV9ToV10InstallsReimbursementTablesAndIndexPlan(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v9 (v1->2->3->4->5->6->7->8->9 = 8 steps).
	for range 8 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 9 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='reimbursement_claim'`, 0)
	before := fingerprint(t, s)

	if done, err := s.migrateOne(ctx); err != nil || done {
		t.Fatalf("v9->v10 migrateOne failed: done=%v err=%v", done, err)
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != 10 || version != 10 {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v10 migration changed ledger rows")
	}
	assertV10Objects(t, s)
	assertV10ReimbursementPlan(t, s.db)
	assertFKClean(t, s.db)
}

func assertV11Objects(t *testing.T, s *Store) {
	t.Helper()
	if len(v11Objects) != 6 {
		t.Fatalf("parsed %d v11 objects %v, want 6", len(v11Objects), v11Objects)
	}
	for _, name := range v11Objects {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name=?`, name).Scan(&n); err != nil || n != 1 {
			t.Fatalf("v11 object %s: count=%d err=%v", name, n, err)
		}
	}
}

func assertV11SettlementPlan(t *testing.T, db *sql.DB) {
	t.Helper()
	plan := queryPlan(t, db, `
		SELECT settlement_id FROM entry_settlement
		WHERE entry_id = ? AND superseded_at IS NULL`,
		"led_v1",
	)
	if !planHas(plan, "uq_entry_settlement_active") && !planHas(plan, "idx_entry_settlement_entry") {
		t.Fatalf("v11 settlement plan = %q, want uq_entry_settlement_active or idx_entry_settlement_entry", plan)
	}
}

func TestMigrateFreshDatabaseInstallsV11(t *testing.T) {
	s := testStore(t)
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	assertV7Objects(t, s)
	assertV8Objects(t, s)
	assertV9Objects(t, s)
	assertV10Objects(t, s)
	assertV11Objects(t, s)
	assertV11SettlementPlan(t, s.db)
}

func TestMigrateV10ToV11InstallsSettlementTableAndIndexPlan(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v10 (v1->2->3->4->5->6->7->8->9->10 = 9 steps).
	for range 9 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 10 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='entry_settlement'`, 0)
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v11 migration changed ledger rows")
	}
	assertV11Objects(t, s)
	assertV11SettlementPlan(t, s.db)
	assertFKClean(t, s.db)
}

func assertV12Objects(t *testing.T, s *Store) {
	t.Helper()
	if len(v12Objects) != 6 {
		t.Fatalf("parsed %d v12 objects %v, want 6", len(v12Objects), v12Objects)
	}
	for _, name := range v12Objects {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name=?`, name).Scan(&n); err != nil || n != 1 {
			t.Fatalf("v12 object %s: count=%d err=%v", name, n, err)
		}
	}
}

func assertV13Objects(t *testing.T, s *Store) {
	t.Helper()
	if len(v13Objects) != 8 {
		t.Fatalf("parsed %d v13 objects %v, want 8", len(v13Objects), v13Objects)
	}
	for _, name := range v13Objects {
		var n int
		if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name=?`, name).Scan(&n); err != nil || n != 1 {
			t.Fatalf("v13 object %s: count=%d err=%v", name, n, err)
		}
	}
	tx, err := s.db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	ok, err := hasV13Schema(context.Background(), tx)
	if err != nil || !ok {
		t.Fatalf("hasV13Schema=%v err=%v", ok, err)
	}
}

func assertV13HistoryPlan(t *testing.T, db *sql.DB) {
	t.Helper()
	plan := queryPlan(t, db, `
		SELECT valuation_id FROM asset_valuation_history
		WHERE asset_id = ?
		ORDER BY valuation_at DESC, recorded_at DESC`,
		"ast_test1",
	)
	if !planHas(plan, "idx_asset_valuation_history_asset") {
		t.Fatalf("v13 asset_valuation_history plan = %q, want idx_asset_valuation_history_asset", plan)
	}
}

func TestMigrateFreshDatabaseInstallsV13(t *testing.T) {
	s := testStore(t)
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	assertV7Objects(t, s)
	assertV8Objects(t, s)
	assertV9Objects(t, s)
	assertV10Objects(t, s)
	assertV11Objects(t, s)
	assertV12Objects(t, s)
	assertV13Objects(t, s)
	assertV13HistoryPlan(t, s.db)
}

func TestMigrateV12ToV13InstallsBalanceSheetSchemaAndTriggers(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v12 (v1->2->...->12 = 11 steps).
	for range 11 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 12 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='asset_valuation_history'`, 0)
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v13 migration changed ledger rows")
	}
	assertV13Objects(t, s)
	assertV13HistoryPlan(t, s.db)
	assertFKClean(t, s.db)

	// Verify append-only triggers on asset_valuation_history.
	execSQL(t, s.db, `INSERT INTO assets(asset_id,asset_type,account_id,asset_class,market_value_minor,currency,valuation_status,valuation_at,name) VALUES('ast_test1','cash','acct_v1','cash',10000,'CNY','observed','2026-11-21','测试活期')`)
	execSQL(t, s.db, `INSERT INTO asset_valuation_history(valuation_id,asset_id,market_value_minor,currency,cny_equivalent_minor,valuation_at,valuation_source,note,recorded_at) VALUES('val_test1','ast_test1',10000,'CNY',10000,'2026-11-21','manual_checkin','首次','2026-11-21T15:00:00+08:00')`)
	if _, err := s.db.Exec(`UPDATE asset_valuation_history SET market_value_minor=20000 WHERE valuation_id='val_test1'`); err == nil || !strings.Contains(err.Error(), "asset_valuation_history is append-only") {
		t.Fatalf("expected append-only update abort, got %v", err)
	}
	if _, err := s.db.Exec(`DELETE FROM asset_valuation_history WHERE valuation_id='val_test1'`); err == nil || !strings.Contains(err.Error(), "asset_valuation_history is append-only") {
		t.Fatalf("expected append-only delete abort, got %v", err)
	}
}

func assertV12VaultPlan(t *testing.T, db *sql.DB) {
	t.Helper()
	plan := queryPlan(t, db, `
		SELECT link_id FROM attachment_link
		WHERE entity_type = ? AND entity_id = ? AND removed_at IS NULL`,
		"entry", "led_v1",
	)
	if !planHas(plan, "idx_attachment_link_entity") {
		t.Fatalf("v12 attachment_link plan = %q, want idx_attachment_link_entity", plan)
	}
}

func TestMigrateFreshDatabaseInstallsV12(t *testing.T) {
	s := testStore(t)
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	assertV7Objects(t, s)
	assertV8Objects(t, s)
	assertV9Objects(t, s)
	assertV10Objects(t, s)
	assertV11Objects(t, s)
	assertV12Objects(t, s)
	assertV12VaultPlan(t, s.db)
}

func TestMigrateV11ToV12InstallsVaultTablesAndTriggers(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v11 (v1->2->3->4->5->6->7->8->9->10->11 = 10 steps).
	for range 10 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 11 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name IN ('attachment_blob','attachment_link','entity_memo')`, 0)
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v12 migration changed ledger rows")
	}
	assertV12Objects(t, s)
	assertV12VaultPlan(t, s.db)
	assertFKClean(t, s.db)

	// Verify append-only BEFORE DELETE trigger on attachment_link.
	execSQL(t, s.db, `INSERT INTO attachment_blob(blob_id,sha256,mime_type,ext,byte_size,exif_stripped,rel_path,created_at) VALUES('blb_test1','001122','image/jpeg','jpg',123,1,'sha256/00/001122.jpg','2026-11-21T15:00:00+08:00')`)
	execSQL(t, s.db, `INSERT INTO attachment_link(link_id,blob_id,entity_type,entity_id,role,created_at) VALUES('att_test1','blb_test1','entry','led_v1','receipt','2026-11-21T15:00:00+08:00')`)
	if _, err := s.db.Exec(`DELETE FROM attachment_link WHERE link_id='att_test1'`); err == nil || !strings.Contains(err.Error(), "attachment link is append-only; set removed_at") {
		t.Fatalf("expected append-only delete abort, got %v", err)
	}
}

func TestEnsureWorkflowSchemaRunsNoDDLOnV7(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	// Drop one object the workflow DDL recreates: had EnsureWorkflowSchema run
	// any of it, the index would be back.
	execSQL(t, s.db, `DROP INDEX idx_amortization_slices_draft`)
	const probe = `SELECT count(*) FROM sqlite_schema WHERE name='idx_amortization_slices_draft'`
	for range 3 {
		if err := s.WithTx(ctx, func(tx *sql.Tx) error { return EnsureWorkflowSchema(ctx, tx) }); err != nil {
			t.Fatal(err)
		}
	}
	checkCount(t, s, probe, 0)
	// Control: replaying the DDL restores it, so the probe does observe DDL.
	execSQL(t, s.db, schemaV7)
	checkCount(t, s, probe, 1)

	// A hand-built database without schema_version still gets the tables.
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "fixture.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for range 2 {
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err = EnsureWorkflowSchema(ctx, tx); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	var tables int
	if err = db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('app_confirmation_tokens','app_workflow_drafts','subscription_lifecycle_events','anomaly_triage_records','amortization_slices')`).Scan(&tables); err != nil || tables != 5 {
		t.Fatalf("fallback tables=%d: %v", tables, err)
	}
	t.Log("WORKFLOW_SCHEMA_FAST_PATH_OK v7_ddl_statements=0 fallback_tables=5")
}

// Store.Restore copies an older snapshot into the open database in place and
// does not migrate, so a workflow write on that same handle must not rely on a
// cached "v7 installed" fact: the per-transaction probe sees v6 and installs.
func TestEnsureWorkflowSchemaAfterInPlaceRestoreOfV6Backup(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err = s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	f := migrationFiles(t, s, 6)
	if len(f) != 1 {
		t.Fatalf("v6 checkpoints=%v", f)
	}
	if err = s.Restore(f[0]); err != nil {
		t.Fatal(err)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 6 {
		t.Fatalf("restored version=%d: %v", v, err)
	}
	const workflowTables = `SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('app_confirmation_tokens','app_workflow_drafts','subscription_lifecycle_events','anomaly_triage_records','amortization_slices')`
	checkCount(t, s, workflowTables, 0)
	if err = s.WithTx(ctx, func(tx *sql.Tx) error { return EnsureWorkflowSchema(ctx, tx) }); err != nil {
		t.Fatal(err)
	}
	checkCount(t, s, workflowTables, 5)
	if err = s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("re-migrated version=%d: %v", v, err)
	}
	assertV7Objects(t, s)
	t.Log("RESTORE_V6_IN_PLACE_OK probe_fallback_tables=5 remigrated=7")
}

func assertV14Objects(t *testing.T, s *Store) {
	t.Helper()
	var n int
	if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='planning_baseline'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("v14 planning_baseline: count=%d err=%v", n, err)
	}
}

func TestMigrateFreshDatabaseInstallsV14(t *testing.T) {
	s := testStore(t)
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("schema_version=%d err=%v, want %d", v, err, schemaVersion)
	}
	assertV7Objects(t, s)
	assertV8Objects(t, s)
	assertV9Objects(t, s)
	assertV10Objects(t, s)
	assertV11Objects(t, s)
	assertV12Objects(t, s)
	assertV13Objects(t, s)
	assertV14Objects(t, s)
}

func TestMigrateV13ToV14InstallsPlanningBaselineAndChecks(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v13 (v1->2->...->13 = 12 steps).
	for range 12 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 13 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='planning_baseline'`, 0)
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v14 migration changed ledger rows")
	}
	assertV14Objects(t, s)
	assertFKClean(t, s.db)

	// Verify planning_baseline CHECK constraints.
	if _, err := s.db.Exec(`INSERT INTO planning_baseline(baseline_id,monthly_income_minor,monthly_expense_minor,monthly_debt_service_minor,currency,note,updated_at) VALUES('other',100,0,0,'CNY','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected baseline_id != 'default' CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO planning_baseline(baseline_id,monthly_income_minor,monthly_expense_minor,monthly_debt_service_minor,currency,note,updated_at) VALUES('default',-1,0,0,'CNY','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected negative monthly_income_minor CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO planning_baseline(baseline_id,monthly_income_minor,monthly_expense_minor,monthly_debt_service_minor,currency,note,updated_at) VALUES('default',100,-1,0,'CNY','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected negative monthly_expense_minor CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO planning_baseline(baseline_id,monthly_income_minor,monthly_expense_minor,monthly_debt_service_minor,currency,note,updated_at) VALUES('default',100,0,-1,'CNY','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected negative monthly_debt_service_minor CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO planning_baseline(baseline_id,monthly_income_minor,monthly_expense_minor,monthly_debt_service_minor,currency,note,updated_at) VALUES('default',100,0,0,'CN','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected invalid currency length CHECK failure")
	}
	execSQL(t, s.db, `INSERT INTO planning_baseline(baseline_id,monthly_income_minor,monthly_expense_minor,monthly_debt_service_minor,currency,note,updated_at) VALUES('default',2000000,800000,100000,'CNY','ok','2026-11-21T15:00:00+08:00')`)
	checkCount(t, s, `SELECT count(*) FROM planning_baseline WHERE baseline_id='default' AND monthly_income_minor=2000000`, 1)

	// Verify Entry AttachmentCount ignores removed links.
	execSQL(t, s.db, `INSERT INTO attachment_blob(blob_id,sha256,mime_type,ext,byte_size,exif_stripped,rel_path,created_at) VALUES('blb_att_cnt1','00112233','image/jpeg','jpg',123,1,'sha256/00/00112233.jpg','2026-11-21T15:00:00+08:00')`)
	execSQL(t, s.db, `INSERT INTO attachment_blob(blob_id,sha256,mime_type,ext,byte_size,exif_stripped,rel_path,created_at) VALUES('blb_att_cnt2','00112244','image/jpeg','jpg',123,1,'sha256/00/00112244.jpg','2026-11-21T15:00:00+08:00')`)
	execSQL(t, s.db, `INSERT INTO attachment_link(link_id,blob_id,entity_type,entity_id,role,created_at,removed_at) VALUES('att_cnt1','blb_att_cnt1','entry','led_v1','receipt','2026-11-21T15:00:00+08:00',NULL)`)
	execSQL(t, s.db, `INSERT INTO attachment_link(link_id,blob_id,entity_type,entity_id,role,created_at,removed_at) VALUES('att_cnt2','blb_att_cnt2','entry','led_v1','receipt','2026-11-21T15:00:00+08:00','2026-11-21T16:00:00+08:00')`)
	entries, err := s.Entries()
	if err != nil || len(entries) != 1 || entries[0].AttachmentCount != 1 {
		t.Fatalf("entries attachment_count=%+v err=%v", entries, err)
	}
}

func assertV15Objects(t *testing.T, s *Store) {
	t.Helper()
	var n int
	if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name IN ('entity_appearance','idx_entity_appearance_type_id')`).Scan(&n); err != nil || n != 2 {
		t.Fatalf("v15 objects: count=%d err=%v", n, err)
	}
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, tbl := range []string{"account", "ledger_accounts"} {
		cols, err := tableColumns(context.Background(), tx, tbl)
		if err != nil {
			t.Fatal(err)
		}
		if !cols["card_network"] {
			t.Fatalf("table %s missing card_network column", tbl)
		}
	}
}

func TestMigrateV14ToV15InstallsAppearanceAndCardNetwork(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v14 (v1->2->...->14 = 13 steps).
	for range 13 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 14 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='entity_appearance'`, 0)
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v15 migration changed ledger rows")
	}
	assertV15Objects(t, s)
	assertFKClean(t, s.db)

	// Verify automatic pre-upgrade v14 backup was created and passes Verify().
	v14Backups := migrationFiles(t, s, 14)
	if len(v14Backups) != 1 {
		t.Fatalf("v14 backups=%v, want 1", v14Backups)
	}
	if err := Verify(v14Backups[0]); err != nil {
		t.Fatalf("verify v14 backup: %v", err)
	}

	// Verify card_network CHECK constraints on both account and ledger_accounts.
	if _, err := s.db.Exec(`UPDATE account SET card_network='invalid_net' WHERE account_id='acct_v1'`); err == nil {
		t.Fatal("expected invalid account.card_network CHECK failure")
	}
	if _, err := s.db.Exec(`UPDATE ledger_accounts SET card_network='invalid_net' WHERE account_id='acct_v1'`); err == nil {
		t.Fatal("expected invalid ledger_accounts.card_network CHECK failure")
	}
	execSQL(t, s.db, `UPDATE account SET card_network='unionpay_visa' WHERE account_id='acct_v1'`)
	execSQL(t, s.db, `UPDATE ledger_accounts SET card_network='unionpay_visa' WHERE account_id='acct_v1'`)

	// Verify entity_appearance CHECK constraints.
	if _, err := s.db.Exec(`INSERT INTO entity_appearance(appearance_id,entity_type,entity_id,icon_mode,icon_value,card_style,updated_at) VALUES('bad_id','account','acct_v1','auto','','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected appearance_id GLOB CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO entity_appearance(appearance_id,entity_type,entity_id,icon_mode,icon_value,card_style,updated_at) VALUES('apr_1','bad_type','acct_v1','auto','','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected entity_type CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO entity_appearance(appearance_id,entity_type,entity_id,icon_mode,icon_value,card_style,updated_at) VALUES('apr_1','account','acct_v1','bad_mode','','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected icon_mode CHECK failure")
	}
	execSQL(t, s.db, `INSERT INTO entity_appearance(appearance_id,entity_type,entity_id,icon_mode,icon_value,card_style,updated_at) VALUES('apr_1','account','acct_v1','preset','bank:cmb','midnight','2026-11-21T15:00:00+08:00')`)
	checkCount(t, s, `SELECT count(*) FROM entity_appearance WHERE appearance_id='apr_1' AND icon_value='bank:cmb'`, 1)
}

func assertV16Objects(t *testing.T, s *Store) {
	t.Helper()
	var n int
	if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE type='table' AND name='fx_default_rates'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("v16 fx_default_rates: count=%d err=%v", n, err)
	}
	checkCount(t, s, `SELECT count(*) FROM fx_default_rates`, 8)
}

func TestMigrateV15ToV16InstallsDefaultFXRatesAndBackup(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v15 (v1->2->...->15 = 14 steps).
	for range 14 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 15 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='fx_default_rates'`, 0)
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v16 migration changed ledger rows")
	}
	assertV16Objects(t, s)
	assertFKClean(t, s.db)

	// Verify automatic pre-upgrade v15 backup was created and passes Verify().
	v15Backups := migrationFiles(t, s, 15)
	if len(v15Backups) != 1 {
		t.Fatalf("v15 backups=%v, want 1", v15Backups)
	}
	if err := Verify(v15Backups[0]); err != nil {
		t.Fatalf("verify v15 backup: %v", err)
	}

	// Verify fx_default_rates CHECK constraints.
	if _, err := s.db.Exec(`INSERT INTO fx_default_rates(base_currency,quote_currency,rate_num,rate_den,enabled,updated_at) VALUES('CNY','CNY',100,100,1,'2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected CNY base_currency CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO fx_default_rates(base_currency,quote_currency,rate_num,rate_den,enabled,updated_at) VALUES('usd','CNY',720,100,1,'2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected lowercase base_currency CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO fx_default_rates(base_currency,quote_currency,rate_num,rate_den,enabled,updated_at) VALUES('CHF','CNY',0,100,1,'2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected non-positive rate_num CHECK failure")
	}
	if _, err := s.db.Exec(`INSERT INTO fx_default_rates(base_currency,quote_currency,rate_num,rate_den,enabled,updated_at) VALUES('CHF','USD',100,100,1,'2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected non-CNY quote_currency CHECK failure")
	}
}

func assertV17Objects(t *testing.T, s *Store) {
	t.Helper()
	tx, err := s.db.BeginTx(context.Background(), &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	ok, err := hasV17Schema(context.Background(), tx)
	if err != nil || !ok {
		t.Fatalf("hasV17Schema=%v err=%v", ok, err)
	}
}

func TestMigrateV16ToV17PreservesEntityAppearanceAndAllowsVenture(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// Step up to v16 (v1->2->...->16 = 15 steps).
	for range 15 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("unexpected migrateOne step: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 16 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	// Seed an existing v16 entity_appearance row and confirm 'venture' is rejected at v16.
	execSQL(t, s.db, `INSERT INTO entity_appearance(appearance_id,entity_type,entity_id,icon_mode,icon_value,card_style,updated_at) VALUES('apr_v16_keep','account','acct_v1','preset','bank:cmb','midnight','2026-11-21T15:00:00+08:00')`)
	if _, err := s.db.Exec(`INSERT INTO entity_appearance(appearance_id,entity_type,entity_id,icon_mode,icon_value,card_style,updated_at) VALUES('apr_v16_vn','venture','vn_1','preset','briefcase','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected v16 entity_appearance to reject 'venture' before migration")
	}
	before := fingerprint(t, s)

	for range 2 {
		if err := s.Migrate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var count, version int
	if err = s.db.QueryRow(`SELECT count(*),max(version) FROM schema_version`).Scan(&count, &version); err != nil || count != schemaVersion || version != schemaVersion {
		t.Fatalf("version history=%d/%d: %v", count, version, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("v17 migration changed ledger rows")
	}
	assertV17Objects(t, s)
	assertFKClean(t, s.db)

	// Verify automatic pre-upgrade v16 backup was created and passes Verify().
	v16Backups := migrationFiles(t, s, 16)
	if len(v16Backups) != 1 {
		t.Fatalf("v16 backups=%v, want 1", v16Backups)
	}
	if err := Verify(v16Backups[0]); err != nil {
		t.Fatalf("verify v16 backup: %v", err)
	}

	// Verify pre-existing v16 row was preserved verbatim.
	checkCount(t, s, `SELECT count(*) FROM entity_appearance WHERE appearance_id='apr_v16_keep' AND entity_type='account' AND entity_id='acct_v1' AND icon_value='bank:cmb' AND card_style='midnight'`, 1)

	// Verify 'venture' entity_type is now allowed while unknown types remain rejected.
	execSQL(t, s.db, `INSERT INTO entity_appearance(appearance_id,entity_type,entity_id,icon_mode,icon_value,card_style,updated_at) VALUES('apr_v17_vn','venture','vn_alpha','preset','spark','aurora','2026-11-21T15:00:00+08:00')`)
	checkCount(t, s, `SELECT count(*) FROM entity_appearance WHERE appearance_id='apr_v17_vn' AND entity_type='venture' AND entity_id='vn_alpha'`, 1)
	if _, err := s.db.Exec(`INSERT INTO entity_appearance(appearance_id,entity_type,entity_id,icon_mode,icon_value,card_style,updated_at) VALUES('apr_v17_bad','invalid_kind','x','auto','','','2026-11-21T15:00:00+08:00')`); err == nil {
		t.Fatal("expected invalid entity_type CHECK failure after v17 migration")
	}
}
func TestMigrateV17ToV18BudgetsAndBackup(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMaintenance(legacyDB(t, "2026-10-31T19:12:00Z", false))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for range 16 {
		if done, err := s.migrateOne(ctx); err != nil || done {
			t.Fatalf("upgrade to v17: done=%v err=%v", done, err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 17 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	before := fingerprint(t, s)
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='category_budgets'`, 0)
	if done, err := s.migrateOne(ctx); err != nil || done {
		t.Fatalf("v17->v18 migrateOne: done=%v err=%v", done, err)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 18 {
		t.Fatalf("migrated version=%d: %v", v, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("ledger changed in v18 upgrade")
	}
	files := migrationFiles(t, s, 17)
	if len(files) != 1 {
		t.Fatalf("v17 backups: %v", files)
	}
	if err := Verify(files[0]); err != nil {
		t.Fatal(err)
	}
	m, err := readManifest(files[0])
	if err != nil {
		t.Fatal(err)
	}
	if m.SchemaVersion != 17 || m.Migration == nil || m.Migration.FromVersion != 17 || m.Migration.ToVersion != 18 || m.RowCounts["ledger_entries"] != 1 {
		t.Fatalf("wrong recovery snapshot: %+v", m)
	}
	if _, ok := m.RowCounts["category_budgets"]; ok {
		t.Fatal("recovery snapshot includes v18 objects")
	}
	execSQL(t, s.db, `INSERT INTO category_budgets(budget_id,scope,limit_minor,updated_at) VALUES('bdg_keep','overall',1,'test')`)
	if err := s.WithTx(ctx, func(tx *sql.Tx) error { return installV18(ctx, tx) }); err != nil {
		t.Fatal(err)
	}
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("migrated to latest version=%d, want %d: %v", v, schemaVersion, err)
	}
	assertV19Objects(t, s)
	checkCount(t, s, `SELECT count(*) FROM category_budgets WHERE budget_id='bdg_keep'`, 1)
	// A current-version file missing the additive table is repaired on open.
	execSQL(t, s.db, `DROP TABLE category_budgets`)
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	checkCount(t, s, `SELECT count(*) FROM category_budgets`, 0)
	checkCount(t, s, `SELECT count(*) FROM schema_version WHERE version=18`, 1)
	if len(migrationFiles(t, s, 17)) != 1 {
		t.Fatal("repeat migration took another backup")
	}
}
