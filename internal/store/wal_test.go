package store

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func readJournalAndSync(t *testing.T, db *sql.DB) (string, int) {
	t.Helper()
	var journal string
	var synchronous int
	if err := db.QueryRow(`PRAGMA journal_mode`).Scan(&journal); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`PRAGMA synchronous`).Scan(&synchronous); err != nil {
		t.Fatal(err)
	}
	return journal, synchronous
}

func TestOpenStoreEnablesWALAndSynchronousFullOnFileDB(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "wal-file.db")
	s, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	journal, synchronous := readJournalAndSync(t, s.db)
	if !strings.EqualFold(journal, "wal") || synchronous != 1 {
		t.Fatalf("file OpenStore got journal_mode=%q synchronous=%d, want wal/1", journal, synchronous)
	}

	// Write a row, verify checkpointTruncate empties -wal cleanly.
	importCSV(t, s, "date,amount,merchant,status\n2026-11-20,12.34,WAL测试,confirmed\n")
	s.mu.Lock()
	err = s.checkpointTruncate(context.Background(), false)
	s.mu.Unlock()
	if err != nil {
		t.Fatalf("checkpointTruncate: %v", err)
	}
	if info, err := os.Stat(dbPath + "-wal"); err == nil && info.Size() != 0 {
		t.Fatalf("-wal size after checkpointTruncate = %d, want 0", info.Size())
	}

	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	// Idempotent second Close() must succeed cleanly.
	if err := s.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Stat(dbPath + suffix); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("stale sidecar %s remained after Close: %v", suffix, err)
		}
	}
}

func TestOpenStoreMemoryAndMaintenanceKeepJournalModes(t *testing.T) {
	mem, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer mem.Close()
	journal, synchronous := readJournalAndSync(t, mem.db)
	if !strings.EqualFold(journal, "memory") || synchronous != 2 {
		t.Fatalf(":memory: got journal_mode=%q synchronous=%d, want memory/2", journal, synchronous)
	}

	// Create a DELETE-mode file DB and verify OpenMaintenance does not force WAL.
	maintPath := filepath.Join(t.TempDir(), "maint.db")
	raw, err := sql.Open("sqlite", sqliteFileURI(maintPath, "mode=rwc&_pragma=journal_mode(DELETE)"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`CREATE TABLE probe(id INTEGER PRIMARY KEY); INSERT INTO probe VALUES(1);`); err != nil {
		raw.Close()
		t.Fatal(err)
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	maint, err := OpenMaintenance(maintPath)
	if err != nil {
		t.Fatal(err)
	}
	defer maint.Close()
	mJournal, _ := readJournalAndSync(t, maint.db)
	if !strings.EqualFold(mJournal, "delete") {
		t.Fatalf("OpenMaintenance changed journal_mode to %q, want delete", mJournal)
	}
}

func TestWALBackupRestoreAndArchiveRoundtripLeavesNoStaleSidecars(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "live.db")
	s, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	importCSV(t, s, "date,amount,merchant,status\n2026-11-20,50.00,第一笔,confirmed\n")

	backupDir := filepath.Join(dir, "backups")
	m, err := s.Backup(backupDir)
	if err != nil {
		t.Fatalf("Backup: %v", err)
	}
	if err := Verify(m.Path); err != nil {
		t.Fatalf("Verify backup: %v", err)
	}

	archiveDir := filepath.Join(dir, "archives")
	arch, err := s.ExportArchiveBundle(context.Background(), archiveDir)
	if err != nil {
		t.Fatalf("ExportArchiveBundle: %v", err)
	}
	rep, err := VerifyArchiveBundle(context.Background(), arch.Path)
	if err != nil || !rep.OK {
		t.Fatalf("VerifyArchiveBundle rep=%+v err=%v", rep, err)
	}

	// Mutate live DB after backup, then Restore back to the backup.
	importCSV(t, s, "date,amount,merchant,status\n2026-11-21,99.00,第二笔,confirmed\n")
	if n, err := s.CountEntries(); err != nil || n != 2 {
		t.Fatalf("expected 2 entries before restore, got %d (%v)", n, err)
	}
	if err := s.Restore(m.Path); err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if n, err := s.CountEntries(); err != nil || n != 1 {
		t.Fatalf("expected 1 entry after restore, got %d (%v)", n, err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close after restore: %v", err)
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Stat(dbPath + suffix); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("stale sidecar %s after Close: %v", suffix, err)
		}
	}

	// Verify RestoreTo into a clean absent path works and Reopen enables WAL+FULL.
	restoredPath := filepath.Join(dir, "restored.db")
	if err := RestoreTo(restoredPath, m.Path); err != nil {
		t.Fatalf("RestoreTo: %v", err)
	}
	reopened, err := OpenStore(restoredPath)
	if err != nil {
		t.Fatalf("OpenStore(restored): %v", err)
	}
	defer reopened.Close()
	journal, synchronous := readJournalAndSync(t, reopened.db)
	if !strings.EqualFold(journal, "wal") || synchronous != 1 {
		t.Fatalf("reopened restored DB got journal_mode=%q synchronous=%d, want wal/1", journal, synchronous)
	}
	if n, err := reopened.CountEntries(); err != nil || n != 1 {
		t.Fatalf("reopened entries = %d (%v), want 1", n, err)
	}
}

func TestCheckpointTruncateStrictReturnsErrCheckpointBusy(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "wal-strict.db")
	s, err := OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	importCSV(t, s, "date,amount,merchant,status\n2026-11-20,10.00,第一笔,confirmed\n")
	m, err := s.Backup(filepath.Join(dir, "backups"))
	if err != nil {
		t.Fatalf("Backup: %v", err)
	}
	importCSV(t, s, "date,amount,merchant,status\n2026-11-21,20.00,第二笔,confirmed\n")

	// Hold an open read transaction on a second connection so WAL frames written
	// afterwards cannot be truncated while the reader holds an older WAL mark.
	roDB, err := sql.Open("sqlite", sqliteFileURI(dbPath, "mode=ro&_pragma=busy_timeout(25)"))
	if err != nil {
		t.Fatal(err)
	}
	defer roDB.Close()

	roTx, err := roDB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	var cnt int
	if err := roTx.QueryRow(`SELECT count(*) FROM ledger_entries`).Scan(&cnt); err != nil {
		_ = roTx.Rollback()
		t.Fatal(err)
	}

	// Write another entry after roTx started so WAL cannot truncate to zero.
	importCSV(t, s, "date,amount,merchant,status\n2026-11-22,30.00,第三笔,confirmed\n")

	s.mu.Lock()
	strictErr := s.checkpointTruncate(context.Background(), true)
	nonStrictErr := s.checkpointTruncate(context.Background(), false)
	s.mu.Unlock()
	if !errors.Is(strictErr, ErrCheckpointBusy) {
		_ = roTx.Rollback()
		t.Fatalf("strict checkpointTruncate err = %v, want ErrCheckpointBusy", strictErr)
	}
	if nonStrictErr != nil {
		_ = roTx.Rollback()
		t.Fatalf("non-strict checkpointTruncate err = %v, want nil", nonStrictErr)
	}

	// Restore uses strict=true and must fail with ErrCheckpointBusy without overwriting live DB.
	restoreErr := s.Restore(m.Path)
	if !errors.Is(restoreErr, ErrCheckpointBusy) {
		_ = roTx.Rollback()
		t.Fatalf("Restore while WAL busy err = %v, want ErrCheckpointBusy", restoreErr)
	}
	if n, err := s.CountEntries(); err != nil || n != 3 {
		_ = roTx.Rollback()
		t.Fatalf("live DB entries after rejected Restore = %d (err=%v), want 3", n, err)
	}

	// Once the external reader finishes, strict checkpoint and Restore succeed.
	if err := roTx.Rollback(); err != nil {
		t.Fatal(err)
	}
	_ = roDB.Close()

	if err := s.Restore(m.Path); err != nil {
		t.Fatalf("Restore after reader released: %v", err)
	}
	if n, err := s.CountEntries(); err != nil || n != 1 {
		t.Fatalf("live DB entries after Restore = %d (err=%v), want 1", n, err)
	}
}
