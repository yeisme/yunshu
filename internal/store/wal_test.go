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
	if !strings.EqualFold(journal, "wal") || synchronous != 2 {
		t.Fatalf("file OpenStore got journal_mode=%q synchronous=%d, want wal/2", journal, synchronous)
	}

	// Write a row, verify checkpointTruncate empties -wal cleanly.
	importCSV(t, s, "date,amount,merchant,status\n2026-11-20,12.34,WAL测试,confirmed\n")
	s.mu.Lock()
	err = s.checkpointTruncate(context.Background())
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
	if !strings.EqualFold(journal, "wal") || synchronous != 2 {
		t.Fatalf("reopened restored DB got journal_mode=%q synchronous=%d, want wal/2", journal, synchronous)
	}
	if n, err := reopened.CountEntries(); err != nil || n != 1 {
		t.Fatalf("reopened entries = %d (%v), want 1", n, err)
	}
}
