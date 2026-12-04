package desktop

import (
	"errors"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

func TestStoreLifecycleIsolatesDemoAndUsesInjectedClock(t *testing.T) {
	st := openTestStore(t)
	svc, rt, mgr := newTestService(t, st)
	backupDir := store.DefaultBackupDir(st.Path())

	// Demo is read-only: an empty non-nil listing, and no backup or restore.
	rt.setDataset(DatasetDemo)
	if list, err := svc.ListBackups(); err != nil || list == nil || len(list) != 0 {
		t.Fatalf("demo ListBackups = %#v, %v", list, err)
	}
	_, err := svc.Backup("")
	requireAppError(t, err, app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行备份")
	_, err = svc.Restore(filepath.Join(backupDir, "yunshu-v6-20261121T150000.db"))
	requireAppError(t, err, app.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行恢复")

	rt.setDataset(DatasetReal)
	if list, err := svc.ListBackups(); err != nil || list == nil || len(list) != 0 {
		t.Fatalf("initial ListBackups = %#v, %v", list, err)
	}
	recordEntry(t, svc, "lifecycle-1", 2500)

	first, err := svc.Backup("")
	if err != nil {
		t.Fatalf("Backup(\"\"): %v", err)
	}
	if first.Kind != "manual" || first.Bytes <= 0 || len(first.SHA256) != 64 || first.RowCounts["ledger_entries"] != 1 || first.DomainCounts["ledger_entries"] != 1 || first.SchemaVersion < 1 {
		t.Fatalf("unexpected backup record: %+v", first)
	}
	second, err := svc.Backup(backupDir + string(filepath.Separator))
	if err != nil {
		t.Fatalf("Backup(managed dir): %v", err)
	}
	list, err := svc.ListBackups()
	if err != nil || len(list) != 2 || list[0].File != second.File || list[1].File != first.File {
		t.Fatalf("ListBackups after two backups = %+v, %v", list, err)
	}
	if !maps.Equal(list[1].DomainCounts, first.DomainCounts) {
		t.Fatalf("ListBackups DomainCounts = %+v, want %+v", list[1].DomainCounts, first.DomainCounts)
	}

	checkedAt := testAsOf.Add(42 * time.Minute)
	rt.setClock(checkedAt)
	ver, err := svc.Verify(first.Path)
	if err != nil {
		t.Fatalf("Verify: %v", err)
	}
	if !ver.OK || ver.IntegrityCheck != "ok" || ver.ForeignKeyCheck != "ok" || ver.SHA256 != first.SHA256 || ver.SHA256Prefix != first.SHA256[:8] || ver.Simulated || !maps.Equal(ver.DomainCounts, first.DomainCounts) {
		t.Fatalf("unexpected Verify result: %+v", ver)
	}
	if ver.CheckedAt != checkedAt.Format(time.RFC3339) {
		t.Fatalf("CheckedAt = %q, want injected clock %q", ver.CheckedAt, checkedAt.Format(time.RFC3339))
	}
	// Verification is read-only, so it is allowed in the demo dataset too.
	rt.setDataset(DatasetDemo)
	if _, err := svc.Verify(first.Path); err != nil {
		t.Fatalf("demo Verify: %v", err)
	}
	rt.setDataset(DatasetReal)

	recordEntry(t, svc, "lifecycle-2", 6000)
	if n, err := st.CountEntries(); err != nil || n != 2 {
		t.Fatalf("entries before restore = %d, %v", n, err)
	}
	res, err := svc.Restore(first.Path)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if res.RestoredFile != first.File || res.PreRestoreDir != store.PreRestoreDir(st.Path()) || res.RestoredAt != checkedAt.Format(time.RFC3339) {
		t.Fatalf("unexpected Restore result: %+v", res)
	}
	if !sameFile(t, res.RestoredPath, first.Path) {
		t.Fatalf("RestoredPath = %q, want the snapshot at %q", res.RestoredPath, first.Path)
	}
	if n, err := st.CountEntries(); err != nil || n != 1 {
		t.Fatalf("entries after restore = %d, %v", n, err)
	}
	list, err = svc.ListBackups()
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]int{}
	for _, item := range list {
		kinds[item.Kind]++
	}
	if kinds["manual"] != 2 || kinds["pre_restore"] != 1 {
		t.Fatalf("ListBackups after restore kinds = %v (%+v)", kinds, list)
	}

	events, _ := mgr.QueryLogs(obsFilter("store"))
	for _, want := range []string{"store_backup_created", "store_backup_verified", "store_restored"} {
		if !hasEvent(events, want) {
			t.Fatalf("store log is missing %s: %+v", want, events)
		}
	}
}

func TestStoreRejectsMissingMemoryAndForeignPaths(t *testing.T) {
	svc, rt, _ := newTestService(t, nil)

	// No bound store, or a store that failed to open, is retryable unavailability.
	for _, storeErr := range []error{nil, errors.New("open failed")} {
		rt.setStore(nil, storeErr)
		if _, err := svc.ListBackups(); app.ErrorCode(err) != app.CodeStorageUnavailable {
			t.Fatalf("ListBackups without store = %v", err)
		}
		_, err := svc.Backup("")
		requireAppError(t, err, app.CodeStorageUnavailable, true, storeNotReadyMessage)
		_, err = svc.Verify("x.db")
		requireAppError(t, err, app.CodeStorageUnavailable, true, storeNotReadyMessage)
		_, err = svc.Restore("x.db")
		requireAppError(t, err, app.CodeStorageUnavailable, true, storeNotReadyMessage)
	}

	mem, err := store.OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = mem.Close() })
	rt.setStore(mem, nil)
	if list, err := svc.ListBackups(); err != nil || list == nil || len(list) != 0 {
		t.Fatalf(":memory: ListBackups = %#v, %v", list, err)
	}
	for name, call := range map[string]func() error{
		"Backup":  func() error { _, err := svc.Backup(""); return err },
		"Verify":  func() error { _, err := svc.Verify("yunshu-v6-20261121T150000.db"); return err },
		"Restore": func() error { _, err := svc.Restore("yunshu-v6-20261121T150000.db"); return err },
	} {
		if err := call(); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf(":memory: %s = %v", name, err)
		}
	}

	st := openTestStore(t)
	rt.setStore(st, nil)
	recordEntry(t, svc, "foreign-1", 1000)
	for _, dir := range []string{"../outside", t.TempDir(), filepath.Join(store.DefaultBackupDir(st.Path()), "nested")} {
		_, err := svc.Backup(dir)
		requireAppError(t, err, app.CodeInvalidArgument, false, "仅允许备份到默认托管备份目录")
	}
	backup, err := svc.Backup("")
	if err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(t.TempDir(), backup.File)
	if err := os.WriteFile(outside, []byte("not a backup"), 0o600); err != nil {
		t.Fatal(err)
	}
	traversal := filepath.Join(store.DefaultBackupDir(st.Path()), "..", filepath.Base(filepath.Dir(outside)), backup.File)
	for _, bad := range []string{outside, traversal, ""} {
		if _, err := svc.Verify(bad); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("Verify(%q) = %v", bad, err)
		}
		if _, err := svc.Restore(bad); app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("Restore(%q) = %v", bad, err)
		}
	}

	// A tampered snapshot fails verification and is never restored.
	data, err := os.ReadFile(backup.Path)
	if err != nil {
		t.Fatal(err)
	}
	data[len(data)-1] ^= 1
	if err := os.WriteFile(backup.Path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Verify(backup.Path); app.ErrorCode(err) != app.CodeInvalidArgument || !strings.Contains(err.Error(), "sha256") {
		t.Fatalf("tampered Verify = %v", err)
	}
	if _, err := svc.Restore(backup.Path); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("tampered Restore = %v", err)
	}
}

// sameFile reports whether a and b name the same file; temp dirs can be
// reached through symlinks (macOS /var), so paths are compared by identity.
func sameFile(t *testing.T, a, b string) bool {
	t.Helper()
	ia, err := os.Stat(a)
	if err != nil {
		t.Fatal(err)
	}
	ib, err := os.Stat(b)
	if err != nil {
		t.Fatal(err)
	}
	return os.SameFile(ia, ib)
}

func TestBackupDirAllowlist(t *testing.T) {
	root := t.TempDir()
	managed := filepath.Join(root, "yunshu.db.backups")

	// The managed directory may not exist before the first backup.
	if !isAllowedBackupDir(managed, managed) {
		t.Fatal("missing managed dir must be allowed")
	}
	if err := os.MkdirAll(managed, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, candidate := range []string{managed, managed + string(filepath.Separator), filepath.Join(managed, "x", "..")} {
		if !isAllowedBackupDir(candidate, managed) {
			t.Fatalf("isAllowedBackupDir(%q) = false", candidate)
		}
	}
	for _, candidate := range []string{root, filepath.Join(managed, "nested"), filepath.Join(root, "other")} {
		if isAllowedBackupDir(candidate, managed) {
			t.Fatalf("isAllowedBackupDir(%q) = true", candidate)
		}
	}

	got, err := canonicalPathOrMissing(filepath.Join(managed, "missing", "child"))
	if err != nil {
		t.Fatal(err)
	}
	realManaged, err := filepath.EvalSymlinks(managed)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(realManaged, "missing", "child"); got != want {
		t.Fatalf("canonicalPathOrMissing = %q, want %q", got, want)
	}

	// A symlink to the managed directory is rejected even though it resolves there.
	link := filepath.Join(root, "link")
	if err := os.Symlink(managed, link); err != nil {
		t.Skipf("symlinks unavailable on this system: %v", err)
	}
	if isAllowedBackupDir(link, managed) {
		t.Fatal("a symlink to the managed backup dir must be rejected")
	}
}
