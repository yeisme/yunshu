package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

func TestStoreBindingsLifecycleAndDemoIsolation(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)

	// 1. Demo mode is read-only: ListBackups returns empty non-nil, Backup/Restore fail with CodePermissionDenied.
	useDataset(t, "demo")
	demoList, err := (StoreService{}).ListBackups()
	if err != nil || demoList == nil || len(demoList) != 0 {
		t.Fatalf("demo ListBackups = %+v, err=%v", demoList, err)
	}
	if _, err := (StoreService{}).Backup(""); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo Backup error = %v", err)
	}
	if _, err := (StoreService{}).Restore(filepath.Join(store.DefaultBackupDir(s.Path()), "yunshu-v6-20261121T150000.db")); app.ErrorCode(err) != app.CodePermissionDenied {
		t.Fatalf("demo Restore error = %v", err)
	}

	// 2. Real mode lifecycle: ListBackups -> Backup -> Verify -> Mutate -> Restore -> Verify checkpoint.
	useDataset(t, "real")
	emptyList, err := (StoreService{}).ListBackups()
	if err != nil || emptyList == nil || len(emptyList) != 0 {
		t.Fatalf("initial real ListBackups = %+v, err=%v", emptyList, err)
	}

	importCSV(t, s, "date,amount,merchant\n2026-11-20,25.00,coffee\n")

	b1, err := (StoreService{}).Backup("")
	if err != nil {
		t.Fatalf("Backup('') failed: %v", err)
	}
	if b1.Kind != "manual" || b1.Bytes <= 0 || len(b1.SHA256) != 64 || b1.RowCounts["ledger_entries"] != 1 || b1.SchemaVersion < 1 {
		t.Fatalf("unexpected backup record: %+v", b1)
	}

	b2, err := (StoreService{}).Backup(store.DefaultBackupDir(s.Path()))
	if err != nil {
		t.Fatalf("Backup(defaultDir) failed: %v", err)
	}

	listAfterBackup, err := (StoreService{}).ListBackups()
	if err != nil || len(listAfterBackup) != 2 {
		t.Fatalf("ListBackups after 2 backups = %+v, err=%v", listAfterBackup, err)
	}
	if listAfterBackup[0].File != b2.File || listAfterBackup[1].File != b1.File {
		t.Fatalf("expected newest-first [%s, %s], got [%s, %s]", b2.File, b1.File, listAfterBackup[0].File, listAfterBackup[1].File)
	}

	ver, err := (StoreService{}).Verify(b1.Path)
	if err != nil {
		t.Fatalf("Verify failed: %v", err)
	}
	if !ver.OK || ver.IntegrityCheck != "ok" || ver.ForeignKeyCheck != "ok" || ver.SHA256 != b1.SHA256 || ver.SHA256Prefix != b1.SHA256[:8] || ver.Simulated || ver.CheckedAt != testAsOf.Format(time.RFC3339) || ver.RowCounts["ledger_entries"] != 1 {
		t.Fatalf("unexpected Verify result: %+v", ver)
	}

	// Mutate live database, then restore to b1.
	importCSV(t, s, "date,amount,merchant\n2026-11-21,60.00,lunch\n")
	if count, err := s.CountEntries(); err != nil || count != 2 {
		t.Fatalf("entry count before restore = %d, err=%v", count, err)
	}

	res, err := (StoreService{}).Restore(b1.Path)
	if err != nil {
		t.Fatalf("Restore failed: %v", err)
	}
	if res.RestoredFile != b1.File || res.PreRestoreDir != store.PreRestoreDir(s.Path()) || res.RestoredAt != testAsOf.Format(time.RFC3339) {
		t.Fatalf("unexpected Restore result: %+v", res)
	}
	if count, err := s.CountEntries(); err != nil || count != 1 {
		t.Fatalf("entry count after restore = %d, err=%v", count, err)
	}

	listAfterRestore, err := (StoreService{}).ListBackups()
	if err != nil || len(listAfterRestore) != 3 {
		t.Fatalf("ListBackups after restore = %+v, err=%v", listAfterRestore, err)
	}
	var preRestoreCount int
	for _, item := range listAfterRestore {
		if item.Kind == "pre_restore" {
			preRestoreCount++
		}
	}
	if preRestoreCount != 1 {
		t.Fatalf("expected 1 pre_restore checkpoint in ListBackups, got %d: %+v", preRestoreCount, listAfterRestore)
	}
}

func TestStoreBindingsNegativeFlows(t *testing.T) {
	// 1. Nil store -> CodeStorageUnavailable.
	installTestStore(t, nil)
	if _, err := (StoreService{}).ListBackups(); app.ErrorCode(err) != app.CodeStorageUnavailable {
		t.Fatalf("nil store ListBackups err = %v", err)
	}
	if _, err := (StoreService{}).Backup(""); app.ErrorCode(err) != app.CodeStorageUnavailable {
		t.Fatalf("nil store Backup err = %v", err)
	}
	if _, err := (StoreService{}).Verify("x.db"); app.ErrorCode(err) != app.CodeStorageUnavailable {
		t.Fatalf("nil store Verify err = %v", err)
	}
	if _, err := (StoreService{}).Restore("x.db"); app.ErrorCode(err) != app.CodeStorageUnavailable {
		t.Fatalf("nil store Restore err = %v", err)
	}

	// 2. :memory: store -> ListBackups empty, Backup/Verify/Restore rejected.
	mem, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = mem.Close() })
	installTestStore(t, mem)
	if list, err := (StoreService{}).ListBackups(); err != nil || list == nil || len(list) != 0 {
		t.Fatalf(":memory: ListBackups = %+v, err=%v", list, err)
	}
	if _, err := (StoreService{}).Backup(""); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf(":memory: Backup err = %v", err)
	}
	if _, err := (StoreService{}).Verify("yunshu-v6-20261121T150000.db"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf(":memory: Verify err = %v", err)
	}
	if _, err := (StoreService{}).Restore("yunshu-v6-20261121T150000.db"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf(":memory: Restore err = %v", err)
	}

	// 3. Path traversal, arbitrary dirs, tampered bytes, missing manifest.
	s := testStore(t)
	installTestStore(t, s)
	importCSV(t, s, "date,amount,merchant\n2026-11-20,10.00,neg\n")

	if _, err := (StoreService{}).Backup("../outside"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("traversal Backup err = %v", err)
	}
	if _, err := (StoreService{}).Backup(t.TempDir()); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("arbitrary dir Backup err = %v", err)
	}

	b, err := (StoreService{}).Backup("")
	if err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), b.File)
	if err := os.WriteFile(outside, []byte("fake"), 0600); err != nil {
		t.Fatal(err)
	}
	traversal := filepath.Join(store.DefaultBackupDir(s.Path()), "..", filepath.Base(filepath.Dir(outside)), b.File)
	for _, badPath := range []string{outside, traversal, ""} {
		if _, err := (StoreService{}).Verify(badPath); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("Verify(%q) err = %v", badPath, err)
		}
		if _, err := (StoreService{}).Restore(badPath); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("Restore(%q) err = %v", badPath, err)
		}
	}

	// Tamper bytes -> Verify and Restore reject.
	f, err := os.OpenFile(b.Path, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	var buf [1]byte
	if _, err := f.ReadAt(buf[:], b.Bytes-1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	buf[0] ^= 1
	if _, err := f.WriteAt(buf[:], b.Bytes-1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := (StoreService{}).Verify(b.Path); app.ErrorCode(err) != app.CodeInvalidArgument || !strings.Contains(err.Error(), "sha256") {
		t.Fatalf("tampered Verify err = %v", err)
	}
	if _, err := (StoreService{}).Restore(b.Path); app.ErrorCode(err) != app.CodeInvalidArgument || !strings.Contains(err.Error(), "sha256") {
		t.Fatalf("tampered Restore err = %v", err)
	}

	// Missing manifest -> Verify and Restore reject.
	b2, err := (StoreService{}).Backup("")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(b2.Path + ".json"); err != nil {
		t.Fatal(err)
	}
	if _, err := (StoreService{}).Verify(b2.Path); app.ErrorCode(err) != app.CodeInvalidArgument || !strings.Contains(err.Error(), "manifest") {
		t.Fatalf("missing manifest Verify err = %v", err)
	}
	if _, err := (StoreService{}).Restore(b2.Path); app.ErrorCode(err) != app.CodeInvalidArgument || !strings.Contains(err.Error(), "manifest") {
		t.Fatalf("missing manifest Restore err = %v", err)
	}
}
