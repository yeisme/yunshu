package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"yunshu/internal/ledger"
)

func v2Fixture(t *testing.T) *Store {
	t.Helper()
	path := filepath.Join(t.TempDir(), "v2.db")
	db, err := sql.Open("sqlite", sqliteFileURI(path, "_pragma=foreign_keys(1)&_txlock=immediate"))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	execSQL(t, db, schemaSQL)
	execSQL(t, db, `INSERT INTO schema_version VALUES(2);
 INSERT INTO ledger_sources VALUES('src_cloud','原始来源','csv','2026-11-21T08:00:00+08:00','2026-11-01','2026-11-21','active');
 INSERT INTO ledger_accounts VALUES('acct_cloud','原始账户','service',NULL,'CNY','active','src_cloud');
 INSERT INTO ledger_categories VALUES('cat_other');
 INSERT INTO import_batches VALUES('imp_cloud','src_cloud','fixture','applied',3,3,0,0,'2026-11-01','2026-11-01');
 INSERT INTO lineage_records VALUES
 ('lin_1','src_cloud','hash1','row:2','腾讯云计算','2026-11-01','["腾讯云计算"]',1),
 ('lin_2','src_cloud','hash2','row:3','腾讯云','2026-11-01','["腾讯云"]',1),
 ('lin_3','src_unregistered','hash3','row:4','TENCENT CLOUD','2026-11-01','["TENCENT CLOUD"]',1);
 INSERT INTO ledger_entries VALUES
 ('led_1','2026-11-01T10:00:00+08:00','2026-11-01',8800,'CNY','expense','acct_cloud',NULL,'腾讯云计算',NULL,'confirmed',NULL,'2026-11-01T11:00:00+08:00',NULL,'same-key','imp_cloud','lin_1','first','src_cloud','fp1',1793498400000),
 ('led_2','2026-11-02T10:00:00+08:00','2026-11-02',200,'CNY','refund','acct_cloud','cat_other','腾讯云',NULL,'confirmed',NULL,'2026-11-02T11:00:00+08:00',NULL,'same-key','imp_cloud','lin_2','second','src_cloud','fp2',1793584800000),
 ('led_3','2026-11-03T10:00:00+08:00','2026-11-03',100,'CNY','expense','acct_cloud',NULL,'TENCENT CLOUD',NULL,'pending','missing_evidence',NULL,NULL,'third-key',NULL,'lin_3',NULL,'src_unregistered','fp3',1793671200000);
 INSERT INTO ledger_entry_metadata VALUES ('led_1',3,'["src_cloud"]'),('led_2',1,'["src_cloud"]'),('led_3',1,'["src_unregistered"]');`)
	return &Store{db: db, path: path, now: func() time.Time { return testAsOf }}
}

func fingerprint(t *testing.T, s *Store) entryReconciliation {
	t.Helper()
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	rec, err := reconcileEntries(ctx, tx)
	if err != nil {
		t.Fatal(err)
	}
	return rec
}

func assertFKClean(t *testing.T, db *sql.DB) {
	t.Helper()
	var enabled int
	if err := db.QueryRow(`PRAGMA foreign_keys`).Scan(&enabled); err != nil || enabled != 1 {
		t.Fatalf("foreign_keys=%d: %v", enabled, err)
	}
	rows, err := db.Query(`PRAGMA foreign_key_check`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if rows.Next() {
		t.Fatal("PRAGMA foreign_key_check returned a violation")
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
}

func migrateStore(t *testing.T, s *Store) {
	t.Helper()
	if err := s.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestNormalizeV2BackfillIdempotent(t *testing.T) {
	s := v2Fixture(t)
	before := fingerprint(t, s)
	for range 2 {
		migrateStore(t, s)
	}
	if after := fingerprint(t, s); after != before || after.Count != 3 || after.MinorSum != "9100" || after.DistinctDedupe != 2 {
		t.Fatalf("before=%+v after=%+v", before, after)
	}
	var sources, accounts, categories, reviews, versions int
	var synced string
	if err := s.db.QueryRow(`SELECT (SELECT count(*) FROM source),(SELECT count(*) FROM account),(SELECT count(*) FROM category),(SELECT count(*) FROM migration_review_queue),(SELECT count(*) FROM schema_version),last_synced_at FROM source`).Scan(&sources, &accounts, &categories, &reviews, &versions, &synced); err != nil {
		t.Fatal(err)
	}
	if sources != 1 || accounts != 1 || categories != 10 || reviews != 1 || versions != schemaVersion-1 || synced != "2026-11-21T08:00:00+08:00" {
		t.Fatalf("sources=%d accounts=%d categories=%d reviews=%d versions=%d synced=%q", sources, accounts, categories, reviews, versions, synced)
	}
	var ordered string
	if err := s.db.QueryRow(`SELECT group_concat(name,'/') FROM (SELECT name FROM category WHERE kind='expense' AND is_system=1 ORDER BY sort_order)`).Scan(&ordered); err != nil || ordered != "居住/餐饮/交通/订阅/云服务/软件/购物/健康/家庭/其他" {
		t.Fatalf("categories=%q: %v", ordered, err)
	}
	var raw, review string
	if err := s.db.QueryRow(`SELECT (SELECT raw_row FROM lineage_records WHERE lineage_id='lin_1'), (SELECT missing_source_id FROM migration_review_queue WHERE entity_id='led_3')`).Scan(&raw, &review); err != nil || raw != `["腾讯云计算"]` || review != "src_unregistered" {
		t.Fatalf("raw=%q review=%q err=%v", raw, review, err)
	}
	assertFKClean(t, s.db)
	t.Logf("BACKFILL_OK entries=%d accounts=%d categories=%d sources=%d review=%d amount_minor=%s distinct_dedupe=%d sha256=%s twice=ok", before.Count, accounts, categories, sources, reviews, before.MinorSum, before.DistinctDedupe, before.Hash)
}

func TestNormalizeDualReadAndFallback(t *testing.T) {
	s := v2Fixture(t)
	before, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	migrateStore(t, s)
	after, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(before.SeedData(), after.SeedData()) {
		t.Fatal("legacy and normalized snapshots differ")
	}
	// Request IDs are intentionally new; compare the actual aggregate payload.
	digest := func(d *ledger.Dataset) string {
		t.Helper()
		raw, err := json.Marshal(d.ContractToday().Data)
		if err != nil {
			t.Fatal(err)
		}
		return hashText(string(raw))
	}
	if digest(before) != digest(after) {
		t.Fatal("legacy and normalized aggregate hashes differ")
	}
	execSQL(t, s.db, `UPDATE account SET name='规范账户', institution=NULL WHERE account_id='acct_cloud';
 UPDATE source SET name='规范来源',last_success_at=NULL WHERE source_id='src_cloud';
 INSERT INTO ledger_accounts(account_id,name,account_type,institution,currency,status,source_id) VALUES('acct_late_legacy','仅旧账户','other',NULL,'CNY','active',NULL);
 DELETE FROM account WHERE account_id='acct_late_legacy';
 DROP TRIGGER expand_source_insert;
 INSERT INTO ledger_sources VALUES('src_late_legacy','仅旧表','manual',NULL,NULL,NULL,'never_succeeded');`)
	snap, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	d := snap.SeedData()
	if d.Accounts["acct_cloud"].Name != "规范账户" || d.Accounts["acct_late_legacy"].Name != "仅旧账户" || len(d.Sources) != 2 || d.Sources[0].Name != "规范来源" || d.Sources[0].LastSuccessAt != nil || d.Sources[1].SourceID != "src_late_legacy" {
		t.Fatalf("dual read accounts=%+v sources=%+v", d.Accounts, d.Sources)
	}
	if d.Entries[2].SourceID != "src_unregistered" {
		t.Fatalf("legacy source lost: %+v", d.Entries[2])
	}
	t.Logf("DUAL_READ_OK aggregate_sha256=%s new_priority=true legacy_fallback=true", digest(after))
}

func TestNormalizeMerchantAliasesAndCategoryNull(t *testing.T) {
	for _, alias := range []string{"腾讯云", "腾讯云计算", "TENCENT CLOUD", " Ｔｅｎｃｅｎｔ　 Cloud "} {
		if got := canonicalMerchant(&alias); *got != "腾讯云" {
			t.Errorf("%q = %q", alias, *got)
		}
	}
	unknown := "腾讯云计算服务商"
	if canonicalMerchant(nil) != nil || *canonicalMerchant(&unknown) != unknown {
		t.Fatal("non-alias changed")
	}
	s := v2Fixture(t)
	migrateStore(t, s)
	d, err := s.Dataset(testAsOf)
	if err != nil {
		t.Fatal(err)
	}
	es := d.Entries("", "", "all", 0).Rows
	if len(es) != 3 || es[2].CategoryID != nil || es[2].CategoryName != "未归类" || es[1].CategoryID == nil || *es[1].CategoryID != "cat_other" || es[1].CategoryName != "其他" {
		t.Fatalf("category semantics: %+v", es)
	}
	e := d.SeedData().Entries[0]
	e.EntryID = "led_unmapped"
	e.ExternalRef = nil
	e.CategoryID = strp("cat_unknown")
	if added, err := s.InsertEntry(e); err != nil || !added {
		t.Fatalf("write unknown category: %v %v", added, err)
	}
	var result *string
	if err := s.db.QueryRow(`SELECT category_id FROM ledger_entries WHERE entry_id='led_unmapped'`).Scan(&result); err != nil || result != nil {
		t.Fatalf("unknown category persisted as %v: %v", result, err)
	}
	t.Log("NORMALIZE_OK 腾讯云/腾讯云计算/TENCENT CLOUD → 腾讯云; NULL=未归类; cat_other=其他")
}

func TestNormalizeForeignKeysAndDowngrade(t *testing.T) {
	s := v2Fixture(t)
	before := fingerprint(t, s)
	// Exercise the v3 downgrade routine on an actual v3 fixture, not a v4 database.
	ctx := context.Background()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = migrateV3(ctx, tx); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`INSERT INTO schema_version VALUES(3)`); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	// The account exists in the legacy table only, not in the v3 FK target.
	execSQL(t, s.db, `INSERT INTO ledger_accounts VALUES('acct_legacy_only','仅旧账户','other',NULL,'CNY','active',NULL);
 DELETE FROM account WHERE account_id='acct_legacy_only'; INSERT INTO ledger_categories VALUES ('cat_legacy_only');`)
	rejectsSQL(t, s.db, `UPDATE ledger_entries SET account_id='acct_legacy_only' WHERE entry_id='led_1'`)
	rejectsSQL(t, s.db, `UPDATE ledger_entries SET category_id='cat_legacy_only' WHERE entry_id='led_1'`)
	rejectsSQL(t, s.db, `DELETE FROM account WHERE account_id='acct_cloud'`)
	rejectsSQL(t, s.db, `DELETE FROM category WHERE category_id='cat_other'`)
	rejectsSQL(t, s.db, `DELETE FROM source WHERE source_id='src_cloud'`)
	assertFKClean(t, s.db)
	execSQL(t, s.db, `UPDATE source SET metadata='{"local":true}'`)
	if err := s.DowngradeV2(ctx); err == nil {
		t.Fatal("discarded v3 metadata")
	}
	execSQL(t, s.db, `UPDATE source SET metadata='{}'`)
	// Simulate a newly used v3 category; it already has a matching legacy ID.
	execSQL(t, s.db, `UPDATE ledger_entries SET category_id='cat_food' WHERE entry_id='led_1'`)
	beforeDowngrade := fingerprint(t, s)
	if beforeDowngrade.Hash == before.Hash {
		t.Fatal("fixture did not exercise new category")
	}
	if err := s.DowngradeV2(ctx); err != nil {
		t.Fatal(err)
	}
	if got := fingerprint(t, s); got != beforeDowngrade {
		t.Fatalf("downgrade changed ledger: %+v", got)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 2 {
		t.Fatalf("version=%d: %v", v, err)
	}
	assertFKClean(t, s.db)
	execSQL(t, s.db, `UPDATE ledger_entries SET category_id='cat_legacy_only' WHERE entry_id='led_1'; UPDATE ledger_entries SET account_id='acct_legacy_only' WHERE entry_id='led_1';`)
	assertFKClean(t, s.db)
	t.Log("FK_OK account/category=normalized; ROLLBACK_OK version=2 same_hash=true")
}

func TestNormalizeStopsOnConflictingLegacyCatalogue(t *testing.T) {
	s := v2Fixture(t)
	before := fingerprint(t, s)
	execSQL(t, s.db, `INSERT INTO ledger_accounts SELECT 'acct_conflict',name,account_type,institution,currency,status,source_id FROM ledger_accounts WHERE account_id='acct_cloud'`)
	if err := s.Migrate(context.Background()); err == nil || !strings.Contains(err.Error(), "account.name") {
		t.Fatalf("expected account conflict: %v", err)
	}
	if got := fingerprint(t, s); got != before {
		t.Fatal("failed migration changed v2 rows")
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 2 {
		t.Fatalf("version=%d: %v", v, err)
	}
	var tables int
	if err := s.db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE name IN ('category','source','account','migration_review_queue')`).Scan(&tables); err != nil || tables != 0 {
		t.Fatalf("partial migration tables=%d: %v", tables, err)
	}
	t.Log("CONFLICT_ROLLBACK_OK legacy_data_unchanged=true")
}

func TestNormalizeRejectsUnmappedHistoricalCategoryWithoutRewriting(t *testing.T) {
	s := v2Fixture(t)
	execSQL(t, s.db, `INSERT INTO ledger_categories VALUES('cat_unmapped'); UPDATE ledger_entries SET category_id='cat_unmapped' WHERE entry_id='led_1'`)
	before := fingerprint(t, s)
	if err := s.Migrate(context.Background()); err == nil || !strings.Contains(err.Error(), "cat_unmapped") {
		t.Fatalf("expected unresolved category: %v", err)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 2 || fingerprint(t, s) != before {
		t.Fatalf("failed migration did not preserve v2: version=%d err=%v", v, err)
	}
}

func TestNormalizeNewCSVAssociations(t *testing.T) {
	s := testStore(t)
	for _, source := range []string{"src_bank_a", "src_bank_b"} {
		i := NewImporter(s)
		i.ConfigureSource(source)
		p, err := i.PreviewCSV("date,amount,merchant\n2026-11-20,5.00,腾讯云计算\n")
		if err != nil {
			t.Fatal(err)
		}
		r, err := i.CommitImport(p)
		if err != nil || r.Imported != 1 {
			t.Fatalf("%+v: %v", r, err)
		}
	}
	var matching, accounts, reviews int
	if err := s.db.QueryRow(`SELECT (SELECT count(*) FROM ledger_entries e JOIN account a ON a.account_id=e.account_id AND a.source_id=e.source_id),(SELECT count(*) FROM account),(SELECT count(*) FROM migration_review_queue)`).Scan(&matching, &accounts, &reviews); err != nil || matching != 2 || accounts != 2 || reviews != 0 {
		t.Fatalf("matched=%d accounts=%d review=%d: %v", matching, accounts, reviews, err)
	}
	assertFKClean(t, s.db)
}
