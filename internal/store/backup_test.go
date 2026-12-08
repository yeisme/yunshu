package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func backupFixture(t *testing.T) *Store {
	t.Helper()
	s := testStore(t)
	execSQL(t, s.db, `CREATE TABLE backup_parent(id INTEGER PRIMARY KEY, value TEXT NOT NULL);
 CREATE TABLE backup_child(id INTEGER PRIMARY KEY, parent INTEGER NOT NULL REFERENCES backup_parent(id));
 INSERT INTO backup_parent VALUES(1,'original'); INSERT INTO backup_child VALUES(1,1);`)
	return s
}

func mustBackup(t *testing.T, s *Store, dir string) Manifest {
	t.Helper()
	m, err := s.Backup(dir)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func readValue(t *testing.T, db *sql.DB) string {
	t.Helper()
	var value string
	if err := db.QueryRow(`SELECT value FROM backup_parent WHERE id=1`).Scan(&value); err != nil {
		t.Fatal(err)
	}
	return value
}

func TestBackupManifestAndSHA256(t *testing.T) {
	s := backupFixture(t)
	importCSV(t, s, "date,amount,merchant\n2026-11-20,3.00,backup fixture\n")
	var auditHead string
	if err := s.db.QueryRow(`SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1`).Scan(&auditHead); err != nil {
		t.Fatal(err)
	}
	m := mustBackup(t, s, t.TempDir())
	if err := Verify(m.Path); err != nil {
		t.Fatal(err)
	}
	disk, err := readManifest(m.Path)
	if err != nil {
		t.Fatal(err)
	}
	if disk.SchemaVersion != schemaVersion || !disk.CreatedAt.Equal(testAsOf) || disk.AppVersion != "1.0.0" || len(disk.SHA256) != 64 || disk.Bytes <= 0 || disk.RowCounts["backup_parent"] != 1 || disk.RowCounts["backup_child"] != 1 || disk.RowCounts["ledger_entries"] != 1 || disk.AuditHeadHash != auditHead || !backupName.MatchString(disk.File) {
		t.Fatalf("manifest=%+v", disk)
	}
	t.Logf("BACKUP_MANIFEST_OK schema_version=%d bytes=%d sha256=%s parent_rows=%d child_rows=%d", disk.SchemaVersion, disk.Bytes, disk.SHA256, disk.RowCounts["backup_parent"], disk.RowCounts["backup_child"])
}

func TestBackupRestorePointAndCheckpoint(t *testing.T) {
	s := backupFixture(t)
	m := mustBackup(t, s, t.TempDir())
	execSQL(t, s.db, `PRAGMA journal_mode=WAL; UPDATE backup_parent SET value='after backup' WHERE id=1;`)
	if err := s.Restore(m.Path); err != nil {
		t.Fatal(err)
	}
	if got := readValue(t, s.db); got != "original" {
		t.Fatalf("restored value=%q", got)
	}
	files, err := filepath.Glob(filepath.Join(s.path+".pre-restore", "*.db"))
	if err != nil || len(files) != 1 {
		t.Fatalf("checkpoints=%v: %v", files, err)
	}
	if err = Verify(files[0]); err != nil {
		t.Fatal(err)
	}
	fresh := filepath.Join(t.TempDir(), "recovered.db")
	if err = RestoreTo(fresh, files[0]); err != nil {
		t.Fatal(err)
	}
	recovered, err := OpenMaintenance(fresh)
	if err != nil {
		t.Fatal(err)
	}
	defer recovered.Close()
	if got := readValue(t, recovered.db); got != "after backup" {
		t.Fatalf("checkpoint value=%q", got)
	}
	t.Log("RESTORE_POINT_OK restored=original pre_restore=after_backup mode=WAL")
}

func TestBackupRejectsTamperedSnapshot(t *testing.T) {
	s := backupFixture(t)
	m := mustBackup(t, s, t.TempDir())
	execSQL(t, s.db, `UPDATE backup_parent SET value='current'`)
	f, err := os.OpenFile(m.Path, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	var b [1]byte
	if _, err = f.ReadAt(b[:], m.Bytes-1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	b[0] ^= 1
	if _, err = f.WriteAt(b[:], m.Bytes-1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	for _, err := range []error{Verify(m.Path), s.Restore(m.Path)} {
		if err == nil || !strings.Contains(err.Error(), "sha256") {
			t.Fatalf("tamper error=%v", err)
		}
	}
	if got := readValue(t, s.db); got != "current" {
		t.Fatalf("unexpected mutation: %s", got)
	}
	if _, err = os.Stat(s.path + ".pre-restore"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("created checkpoint for invalid backup: %v", err)
	}
	t.Log("TAMPER_REJECTED sha256_mismatch=true current_untouched=true")
}

func TestBackupRejectsForeignKeyViolationEvenWithValidSHA256(t *testing.T) {
	s := backupFixture(t)
	m := mustBackup(t, s, t.TempDir())
	bad, err := sql.Open("sqlite", sqliteFileURI(m.Path, "mode=rw"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = bad.Exec(`PRAGMA foreign_keys=OFF; UPDATE backup_child SET parent=99;`)
	if err = errors.Join(err, bad.Close()); err != nil {
		t.Fatal(err)
	}
	m.SHA256, m.Bytes, err = fileDigest(m.Path)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(m.Path + ".json"); err != nil {
		t.Fatal(err)
	}
	if err = writeManifest(t.TempDir(), &m); err != nil {
		t.Fatal(err)
	}
	for _, err := range []error{Verify(m.Path), s.Restore(m.Path)} {
		if err == nil || !strings.Contains(err.Error(), "foreign_key_check") {
			t.Fatalf("invalid relations were accepted: %v", err)
		}
	}
	assertFKClean(t, s.db)
	t.Log("FK_CORRUPTION_REJECTED matching_sha256=true current_untouched=true")
}

func migrationFiles(t *testing.T, s *Store, version int) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(s.migrationBackupDir(), fmt.Sprintf("yunshu-v%d-*.db", version)))
	if err != nil {
		t.Fatal(err)
	}
	return files
}

func TestBackupBeforeEveryMigration(t *testing.T) {
	path := legacyDB(t, "2026-10-31T19:12:00Z", false)
	s, err := OpenMaintenance(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for range 2 {
		if err = s.Migrate(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	for _, v := range []int{1, 2, 3, 4, 5} {
		f := migrationFiles(t, s, v)
		if len(f) != 1 {
			t.Fatalf("v%d backups=%v", v, f)
		}
		if err = Verify(f[0]); err != nil {
			t.Fatal(err)
		}
		m, err := readManifest(f[0])
		if err != nil || m.SchemaVersion != v || m.Migration == nil || m.Migration.FromVersion != v || m.Migration.ToVersion != v+1 || m.RowCounts["ledger_entries"] != 1 {
			t.Fatalf("v%d manifest=%+v: %v", v, m, err)
		}
	}
	if got, err := readSchemaVersion(s.db); err != nil || got != schemaVersion {
		t.Fatalf("version=%d err=%v", got, err)
	}
	t.Log("MIGRATION_BACKUP_OK v1=1 v2=1 v3=1 v4=1 repeat_no_new_snapshots=true")
}

func TestBackupMigrationFailureRetainsPreviousSchema(t *testing.T) {
	s := v2Fixture(t)
	original := migrationV4
	// Execute v4 DDL and one destructive statement before the injected SQL error.
	migrationV4 += `; DELETE FROM ledger_entry_metadata; SELECT * FROM table_that_does_not_exist;`
	defer func() { migrationV4 = original }()
	before := fingerprint(t, s)
	err := s.Migrate(context.Background())
	if err == nil || !strings.Contains(err.Error(), "yunshu-backup restore") || !strings.Contains(err.Error(), "table_that_does_not_exist") {
		t.Fatalf("migration error=%v", err)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 3 {
		t.Fatalf("latest committed version=%d: %v", v, err)
	}
	if fingerprint(t, s) != before {
		t.Fatal("failed migration mutated ledger")
	}
	checkCount(t, s, `SELECT count(*) FROM sqlite_schema WHERE name='import_job'`, 0)
	f := migrationFiles(t, s, 3)
	if len(f) != 1 {
		t.Fatalf("v3 checkpoint=%v", f)
	}
	if err = Verify(f[0]); err != nil {
		t.Fatal(err)
	}
	assertFKClean(t, s.db)
	t.Log("MIGRATION_ROLLBACK_OK bad_sql=true schema_version=3 ledger_hash_unchanged=true checkpoint_verified=true")
}

func TestBackupFailureBlocksMigration(t *testing.T) {
	s := v2Fixture(t)
	if err := os.WriteFile(s.migrationBackupDir(), []byte("not a directory"), 0600); err != nil {
		t.Fatal(err)
	}
	before := fingerprint(t, s)
	if err := s.Migrate(context.Background()); err == nil || !strings.Contains(err.Error(), "backup before migration v2") {
		t.Fatalf("migration error=%v", err)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 2 || fingerprint(t, s) != before {
		t.Fatalf("backup failure changed database: version=%d error=%v", v, err)
	}
	t.Log("BACKUP_FAILURE_BLOCKS_MIGRATION schema_version=2 ledger_hash_unchanged=true")
}

func TestBackupRetentionNewestN(t *testing.T) {
	s := backupFixture(t)
	dir := t.TempDir()
	if err := s.SetBackupRetention(3); err != nil {
		t.Fatal(err)
	}
	extra := filepath.Join(dir, "notes.db")
	if err := os.WriteFile(extra, []byte("not a backup"), 0600); err != nil {
		t.Fatal(err)
	}
	var paths []string
	for n := range 5 {
		// Include a collision on the same second; file+manifest must not be overwritten.
		s.now = func() time.Time {
			return testAsOf.Add(time.Duration(n/2)*time.Second + time.Duration(n)*time.Millisecond)
		}
		paths = append(paths, mustBackup(t, s, dir).Path)
	}
	if paths[0] == paths[1] {
		t.Fatal("same-second backups collided")
	}
	for _, path := range paths[:2] {
		for _, suffix := range []string{"", ".json"} {
			if _, err := os.Stat(path + suffix); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("old backup retained: %s%s %v", path, suffix, err)
			}
		}
	}
	for _, path := range paths[2:] {
		if err := Verify(path); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(extra); err != nil {
		t.Fatal(err)
	}
	t.Log("RETENTION_OK created=5 keep=3 pruned=2 unrelated_file_preserved=true")
}

func TestBackupWALConcurrentWrite(t *testing.T) {
	s := backupFixture(t)
	execSQL(t, s.db, `PRAGMA journal_mode=WAL`)
	w, err := OpenMaintenance(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	// Leave committed pages in WAL and hold a later transaction open while the
	// backup is taken. The snapshot must see all committed pairs, not the new
	// uncommitted rows. Then the writer commits without touching the snapshot.
	execSQL(t, w.db, `PRAGMA wal_autocheckpoint=0; BEGIN IMMEDIATE; INSERT INTO backup_parent VALUES(2,'wal only'); INSERT INTO backup_child VALUES(2,2); COMMIT;`)
	tx, err := w.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`INSERT INTO backup_parent VALUES(3,'in flight'); INSERT INTO backup_child VALUES(3,3);`); err != nil {
		t.Fatal(err)
	}
	m := mustBackup(t, s, t.TempDir())
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if err = Verify(m.Path); err != nil {
		t.Fatal(err)
	}
	if m.RowCounts["backup_parent"] != 2 || m.RowCounts["backup_child"] != 2 {
		t.Fatalf("torn or stale snapshot: %+v", m.RowCounts)
	}
	checkCount(t, s, `SELECT count(*) FROM backup_parent`, 3)
	t.Log("WAL_SNAPSHOT_OK backup_committed_pairs=2 live_pairs=3 integrity_check=ok foreign_key_check=ok")
}

func TestBackupManifestDomainCountsAndVerification(t *testing.T) {
	s := testStore(t)
	importCSV(t, s, "date,amount,merchant\n2026-11-20,3.00,domain counts fixture\n")
	execSQL(t, s.db, `
		INSERT INTO attachment_blob(blob_id, sha256, mime_type, ext, byte_size, orig_filename, exif_stripped, rel_path, created_at)
		VALUES('blb_test1', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'image/png', 'png', 100, 'a.png', 1, 'blobs/a.png', '2026-11-20T00:00:00Z');
		INSERT INTO attachment_link(link_id, blob_id, entity_type, entity_id, role, created_at, removed_at)
		VALUES
			('att_active1', 'blb_test1', 'entry', 'ent_1', 'receipt', '2026-11-20T00:00:00Z', NULL),
			('att_removed1', 'blb_test1', 'entry', 'ent_1', 'receipt', '2026-11-20T00:00:00Z', '2026-11-21T00:00:00Z');
	`)

	m := mustBackup(t, s, DefaultBackupDir(s.Path()))
	disk, err := readManifest(m.Path)
	if err != nil {
		t.Fatal(err)
	}
	wantKeys := []string{
		"ledger_entries",
		"subscriptions",
		"goals",
		"accounts",
		"categories",
		"ventures",
		"classification_rule",
		"planning_tasks",
		"category_budgets",
		"reimbursement_claims",
		"assets",
		"liabilities",
		"attachments",
	}
	for _, k := range wantKeys {
		if _, ok := disk.DomainCounts[k]; !ok {
			t.Fatalf("manifest missing domain_counts[%q]: %+v", k, disk.DomainCounts)
		}
	}
	if disk.DomainCounts["ledger_entries"] != 1 {
		t.Fatalf("domain_counts[ledger_entries] = %d, want 1", disk.DomainCounts["ledger_entries"])
	}
	if disk.DomainCounts["attachments"] != 1 {
		t.Fatalf("domain_counts[attachments] = %d, want 1 (removed_at IS NULL)", disk.DomainCounts["attachments"])
	}
	if disk.DomainCounts["accounts"] != disk.RowCounts["account"] {
		t.Fatalf("domain_counts[accounts] = %d, want row_counts[account]=%d", disk.DomainCounts["accounts"], disk.RowCounts["account"])
	}

	listed, err := ListBackups(s.Path())
	if err != nil || len(listed) != 1 || !maps.Equal(listed[0].DomainCounts, disk.DomainCounts) {
		t.Fatalf("ListBackups domain_counts mismatch: listed=%+v err=%v", listed, err)
	}
	rep, err := VerifyDetailed(m.Path)
	if err != nil || !maps.Equal(rep.DomainCounts, disk.DomainCounts) {
		t.Fatalf("VerifyDetailed domain_counts mismatch: rep=%+v err=%v", rep, err)
	}

	// Tampering domain_counts in manifest must fail Verify and VerifyDetailed.
	raw, err := os.ReadFile(m.Path + ".json")
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	tampered := maps.Clone(disk.DomainCounts)
	tampered["ledger_entries"] = 999
	doc["domain_counts"] = tampered
	tamperedJSON, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(m.Path+".json", append(tamperedJSON, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if err := Verify(m.Path); err == nil || !strings.Contains(err.Error(), "domain counts") {
		t.Fatalf("Verify should reject tampered domain_counts, got %v", err)
	}
	if _, err := VerifyDetailed(m.Path); err == nil || !strings.Contains(err.Error(), "domain counts") {
		t.Fatalf("VerifyDetailed should reject tampered domain_counts, got %v", err)
	}

	// Legacy manifest without domain_counts (DomainCounts == nil) must still verify cleanly.
	delete(doc, "domain_counts")
	legacyJSON, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(m.Path+".json", append(legacyJSON, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	legacyDisk, err := readManifest(m.Path)
	if err != nil || legacyDisk.DomainCounts != nil {
		t.Fatalf("expected legacy manifest with nil DomainCounts, got %+v err=%v", legacyDisk.DomainCounts, err)
	}
	if err := Verify(m.Path); err != nil {
		t.Fatalf("Verify rejected legacy manifest without domain_counts: %v", err)
	}
	if rep, err := VerifyDetailed(m.Path); err != nil || !rep.OK || !maps.Equal(rep.DomainCounts, disk.DomainCounts) {
		t.Fatalf("VerifyDetailed on legacy manifest = %+v, err=%v", rep, err)
	}
}
