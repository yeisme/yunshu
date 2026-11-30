package store

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStorePathAndBackupDirs(t *testing.T) {
	var nilStore *Store
	if nilStore.Path() != "" {
		t.Fatalf("nil store path = %q", nilStore.Path())
	}
	s := testStore(t)
	if s.Path() == "" || filepath.Base(s.Path()) != "yunshu.db" {
		t.Fatalf("unexpected store path = %q", s.Path())
	}
	if got, want := DefaultBackupDir(s.Path()), filepath.Join(filepath.Dir(s.Path()), "backups"); got != want {
		t.Fatalf("DefaultBackupDir = %q, want %q", got, want)
	}
	if got, want := PreRestoreDir(s.Path()), s.Path()+".pre-restore"; got != want {
		t.Fatalf("PreRestoreDir = %q, want %q", got, want)
	}
}

func TestListBackupsVerifyDetailedAndRestore(t *testing.T) {
	s := testStore(t)
	if empty, err := ListBackups(""); err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("ListBackups('') = %+v, err=%v", empty, err)
	}
	if empty, err := ListBackups(":memory:"); err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("ListBackups(':memory:') = %+v, err=%v", empty, err)
	}
	initial, err := ListBackups(s.Path())
	if err != nil || initial == nil || len(initial) != 0 {
		t.Fatalf("initial ListBackups = %+v, err=%v", initial, err)
	}

	importCSV(t, s, "date,amount,merchant\n2026-11-20,12.50,first\n")

	backupDir := DefaultBackupDir(s.Path())
	s.now = func() time.Time { return testAsOf }
	m1, err := s.Backup(backupDir)
	if err != nil {
		t.Fatal(err)
	}
	s.now = func() time.Time { return testAsOf.Add(2 * time.Second) }
	m2, err := s.Backup(backupDir)
	if err != nil {
		t.Fatal(err)
	}
	// Noise files that must be ignored by ListBackups.
	if err := os.WriteFile(filepath.Join(backupDir, "unrelated.db"), []byte("ignore"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(backupDir, "yunshu-v6-20261121T000000.db"), []byte("no-manifest"), 0600); err != nil {
		t.Fatal(err)
	}

	listed, err := ListBackups(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 2 {
		t.Fatalf("listed len = %d, want 2: %+v", len(listed), listed)
	}
	if listed[0].File != m2.File || listed[1].File != m1.File {
		t.Fatalf("unexpected sort order: got [%s, %s], want [%s, %s]", listed[0].File, listed[1].File, m2.File, m1.File)
	}
	if listed[0].Kind != "manual" || listed[0].RowCounts["ledger_entries"] != 1 || listed[0].AuditHeadHash == "" {
		t.Fatalf("unexpected entry metadata: %+v", listed[0])
	}

	// VerifyDetailed checks integrity, FK, digest, row_counts, and audit head.
	rep, err := VerifyDetailed(m1.Path)
	if err != nil {
		t.Fatal(err)
	}
	if !rep.OK || rep.IntegrityCheck != "ok" || rep.ForeignKeyCheck != "ok" || rep.SHA256 != m1.SHA256 || rep.Bytes != m1.Bytes || rep.SchemaVersion != schemaVersion || rep.RowCounts["ledger_entries"] != 1 {
		t.Fatalf("unexpected VerifyReport: %+v", rep)
	}

	// Mutate database after backup, then restore to m1.
	importCSV(t, s, "date,amount,merchant\n2026-11-21,99.00,second\n")
	if n, err := s.CountEntries(); err != nil || n != 2 {
		t.Fatalf("count before restore = %d, err=%v", n, err)
	}
	s.now = func() time.Time { return testAsOf.Add(5 * time.Second) }
	if err := s.Restore(m1.Path); err != nil {
		t.Fatal(err)
	}
	if n, err := s.CountEntries(); err != nil || n != 1 {
		t.Fatalf("count after restore = %d, err=%v", n, err)
	}

	listedAfter, err := ListBackups(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	if len(listedAfter) != 3 {
		t.Fatalf("listedAfter len = %d, want 3: %+v", len(listedAfter), listedAfter)
	}
	if listedAfter[0].Kind != "pre_restore" || listedAfter[0].RowCounts["ledger_entries"] != 2 {
		t.Fatalf("expected newest entry to be pre_restore with 2 entries, got %+v", listedAfter[0])
	}
}

func TestVerifyDetailedRejectsTamperedAndMissingManifest(t *testing.T) {
	s := testStore(t)
	importCSV(t, s, "date,amount,merchant\n2026-11-20,5.00,tamper\n")
	m, err := s.Backup(DefaultBackupDir(s.Path()))
	if err != nil {
		t.Fatal(err)
	}

	// Tamper one byte in snapshot .db.
	f, err := os.OpenFile(m.Path, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	var b [1]byte
	if _, err := f.ReadAt(b[:], m.Bytes-1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	b[0] ^= 0xff
	if _, err := f.WriteAt(b[:], m.Bytes-1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := VerifyDetailed(m.Path); err == nil || !strings.Contains(err.Error(), "sha256") {
		t.Fatalf("expected sha256 mismatch error, got %v", err)
	}

	// Missing manifest fails VerifyDetailed.
	m2, err := s.Backup(DefaultBackupDir(s.Path()))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(m2.Path + ".json"); err != nil {
		t.Fatal(err)
	}
	if _, err := VerifyDetailed(m2.Path); err == nil || !strings.Contains(err.Error(), "manifest") {
		t.Fatalf("expected missing manifest error, got %v", err)
	}
}

func TestResolveAllowedBackupPath(t *testing.T) {
	s := testStore(t)
	m, err := s.Backup(DefaultBackupDir(s.Path()))
	if err != nil {
		t.Fatal(err)
	}

	resolved, err := ResolveAllowedBackupPath(s.Path(), m.Path)
	if err != nil {
		t.Fatalf("expected valid path to resolve, got %v", err)
	}
	if filepath.Base(resolved) != m.File {
		t.Fatalf("resolved = %q, want file %q", resolved, m.File)
	}

	// Reject empty, :memory:, traversal, arbitrary dirs, invalid filenames, symlinks.
	outsideFile := filepath.Join(t.TempDir(), m.File)
	if err := os.WriteFile(outsideFile, []byte("outside"), 0600); err != nil {
		t.Fatal(err)
	}
	invalidName := filepath.Join(DefaultBackupDir(s.Path()), "arbitrary.db")
	if err := os.WriteFile(invalidName, []byte("badname"), 0600); err != nil {
		t.Fatal(err)
	}
	symlinkPath := filepath.Join(DefaultBackupDir(s.Path()), "yunshu-v6-20261121T000001.db")
	if err := os.Symlink(m.Path, symlinkPath); err != nil {
		t.Fatal(err)
	}
	traversal := filepath.Join(DefaultBackupDir(s.Path()), "..", filepath.Base(filepath.Dir(outsideFile)), m.File)

	for _, tc := range []struct {
		name      string
		dbPath    string
		candidate string
	}{
		{name: "empty db", dbPath: "", candidate: m.Path},
		{name: "memory db", dbPath: ":memory:", candidate: m.Path},
		{name: "empty candidate", dbPath: s.Path(), candidate: ""},
		{name: "memory candidate", dbPath: s.Path(), candidate: ":memory:"},
		{name: "outside file", dbPath: s.Path(), candidate: outsideFile},
		{name: "traversal", dbPath: s.Path(), candidate: traversal},
		{name: "bad filename", dbPath: s.Path(), candidate: invalidName},
		{name: "symlink", dbPath: s.Path(), candidate: symlinkPath},
	} {
		if got, err := ResolveAllowedBackupPath(tc.dbPath, tc.candidate); err == nil {
			t.Fatalf("%s: expected error, got %q", tc.name, got)
		}
	}
}

func TestRestoreFromSnapshotFilePreRestoreDirAndRejections(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	importCSV(t, s, "date,amount,merchant\n2026-11-20,10.00,first\n")

	snapDir := t.TempDir()
	snapManifest, err := s.Backup(snapDir)
	if err != nil {
		t.Fatal(err)
	}
	rawSnap := filepath.Join(t.TempDir(), "decrypted.db")
	rawBytes, err := os.ReadFile(snapManifest.Path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rawSnap, rawBytes, 0600); err != nil {
		t.Fatal(err)
	}

	// Mutate live database, then perform a desktop Restore first so PreRestoreDir already exists as a directory.
	importCSV(t, s, "date,amount,merchant\n2026-11-21,20.00,second\n")
	if err := s.Restore(snapManifest.Path); err != nil {
		t.Fatal(err)
	}
	preInfo, err := os.Lstat(PreRestoreDir(s.Path()))
	if err != nil || !preInfo.IsDir() {
		t.Fatalf("expected PreRestoreDir to be directory, got info=%v err=%v", preInfo, err)
	}

	// Mutate live database again, then run RestoreFromSnapshotFile into the live open DB.
	importCSV(t, s, "date,amount,merchant\n2026-11-22,30.00,third\n")
	if n, err := s.CountEntries(); err != nil || n != 2 {
		t.Fatalf("count before snapshot restore = %d, err=%v", n, err)
	}
	restoredManifest, err := RestoreFromSnapshotFile(ctx, s.Path(), rawSnap, testAsOf.Add(10*time.Second))
	if err != nil {
		t.Fatalf("RestoreFromSnapshotFile failed: %v", err)
	}
	if restoredManifest.Path != "" || restoredManifest.RowCounts["ledger_entries"] != 1 {
		t.Fatalf("unexpected manifest returned: %+v", restoredManifest)
	}
	if n, err := s.CountEntries(); err != nil || n != 1 {
		t.Fatalf("live open store count after restore = %d, want 1 (err=%v)", n, err)
	}
	listed, err := ListBackups(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 2 || listed[0].Kind != "pre_restore" || listed[1].Kind != "pre_restore" {
		t.Fatalf("expected 2 pre_restore checkpoints in PreRestoreDir, got %+v", listed)
	}

	// Subsequent desktop Restore still works cleanly.
	if err := s.Restore(listed[0].Path); err != nil {
		t.Fatalf("subsequent desktop restore failed: %v", err)
	}
	if n, err := s.CountEntries(); err != nil || n != 2 {
		t.Fatalf("count after restoring pre_restore = %d, want 2 (err=%v)", n, err)
	}

	// Reject corrupted snapshot file without altering live store.
	badSnap := filepath.Join(t.TempDir(), "corrupt.db")
	if err := os.WriteFile(badSnap, []byte("not-a-sqlite-db"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := RestoreFromSnapshotFile(ctx, s.Path(), badSnap, testAsOf); err == nil {
		t.Fatal("expected corrupt snapshot to fail")
	}
	if n, err := s.CountEntries(); err != nil || n != 2 {
		t.Fatalf("corrupt restore mutated store: count=%d err=%v", n, err)
	}
}

func TestRestoreFromSnapshotFileFailsIfPreRestoreIsRegularFile(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	importCSV(t, s, "date,amount,merchant\n2026-11-20,10.00,first\n")
	snapManifest, err := s.Backup(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	rawSnap := filepath.Join(t.TempDir(), "decrypted.db")
	rawBytes, err := os.ReadFile(snapManifest.Path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(rawSnap, rawBytes, 0600); err != nil {
		t.Fatal(err)
	}

	importCSV(t, s, "date,amount,merchant\n2026-11-21,20.00,second\n")
	// Simulate legacy collision file at PreRestoreDir(s.Path()).
	if err := os.WriteFile(PreRestoreDir(s.Path()), []byte("legacy-file"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := RestoreFromSnapshotFile(ctx, s.Path(), rawSnap, testAsOf); err == nil {
		t.Fatal("expected collision when PreRestoreDir is a regular file")
	}
	if n, err := s.CountEntries(); err != nil || n != 2 {
		t.Fatalf("failed restore altered live db: count=%d err=%v", n, err)
	}
}
