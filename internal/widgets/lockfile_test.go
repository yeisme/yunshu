package widgets

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"yunshu/internal/model"
)

func lockTestPath(t *testing.T) string {
	t.Helper()
	return filepath.Join(t.TempDir(), "widgets", LockFileName)
}

func TestAcquireLockCreatesAndReleases(t *testing.T) {
	path := lockTestPath(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)
	lock, err := AcquireLock(context.Background(), path, 100*time.Millisecond, func() time.Time { return now })
	if err != nil {
		t.Fatalf("AcquireLock: %v", err)
	}
	if !lock.Held() {
		t.Fatal("lock must be held right after acquisition")
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read lock: %v", err)
	}
	var payload lockPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("lock content must be JSON: %v (%s)", err, raw)
	}
	if payload.PID != os.Getpid() {
		t.Fatalf("lock pid = %d, want %d", payload.PID, os.Getpid())
	}
	if payload.AcquiredAt != now.Format(time.RFC3339Nano) {
		t.Fatalf("lock acquired_at = %q, want the injected clock %q", payload.AcquiredAt, now.Format(time.RFC3339Nano))
	}
	if st, err := os.Stat(path); err != nil {
		t.Fatalf("stat lock: %v", err)
	} else if runtime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Fatalf("lock permissions = %v, want 0600", st.Mode().Perm())
	}

	if err := lock.Release(); err != nil {
		t.Fatalf("Release: %v", err)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("lock file must be gone after Release, err=%v", err)
	}
	if lock.Held() {
		t.Fatal("Released lock must not report Held")
	}
	// Releasing twice is a no-op.
	if err := lock.Release(); err != nil {
		t.Fatalf("second Release: %v", err)
	}
}

func TestAcquireLockBusyWhileHeld(t *testing.T) {
	path := lockTestPath(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return now }

	first, err := AcquireLock(context.Background(), path, 100*time.Millisecond, clock)
	if err != nil {
		t.Fatalf("first AcquireLock: %v", err)
	}
	defer func() { _ = first.Release() }()

	started := time.Now()
	_, err = AcquireLock(context.Background(), path, 120*time.Millisecond, clock)
	if !errors.Is(err, ErrLockBusy) {
		t.Fatalf("second AcquireLock must fail with ErrLockBusy, got %v", err)
	}
	if elapsed := time.Since(started); elapsed < 100*time.Millisecond {
		t.Fatalf("AcquireLock returned before the wait budget elapsed (%v)", elapsed)
	}
}

func TestAcquireLockTakesOverStaleLock(t *testing.T) {
	path := lockTestPath(t)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)

	// A lock left behind 20s ago (> 15s) belongs to a dead process.
	stale, err := json.Marshal(lockPayload{PID: 999999, AcquiredAt: now.Add(-20 * time.Second).Format(time.RFC3339Nano)})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, stale, 0o600); err != nil {
		t.Fatal(err)
	}

	lock, err := AcquireLock(context.Background(), path, 100*time.Millisecond, func() time.Time { return now })
	if err != nil {
		t.Fatalf("stale lock must be taken over: %v", err)
	}
	defer func() { _ = lock.Release() }()
	if !lock.Held() {
		t.Fatal("taken-over lock must be held")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var payload lockPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.PID != os.Getpid() {
		t.Fatalf("lock must be rewritten with our pid, got %d", payload.PID)
	}
}

func TestAcquireLockKeepsFreshForeignLock(t *testing.T) {
	path := lockTestPath(t)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)
	fresh, err := json.Marshal(lockPayload{PID: 999999, AcquiredAt: now.Add(-5 * time.Second).Format(time.RFC3339Nano)})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, fresh, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := AcquireLock(context.Background(), path, 60*time.Millisecond, func() time.Time { return now }); !errors.Is(err, ErrLockBusy) {
		t.Fatalf("fresh foreign lock must stay busy, got %v", err)
	}
}

func TestAcquireLockRespectsContextCancel(t *testing.T) {
	path := lockTestPath(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)
	first, err := AcquireLock(context.Background(), path, time.Second, func() time.Time { return now })
	if err != nil {
		t.Fatalf("first AcquireLock: %v", err)
	}
	defer func() { _ = first.Release() }()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if _, err := AcquireLock(ctx, path, 5*time.Second, func() time.Time { return now }); !errors.Is(err, ErrLockBusy) {
		t.Fatalf("cancelled wait must report ErrLockBusy, got %v", err)
	}
}

// TestReleaseDoesNotStealForeignLock covers the "只删除内容仍属于自己的锁" rule.
func TestReleaseDoesNotStealForeignLock(t *testing.T) {
	path := lockTestPath(t)
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)
	lock, err := AcquireLock(context.Background(), path, 100*time.Millisecond, func() time.Time { return now })
	if err != nil {
		t.Fatalf("AcquireLock: %v", err)
	}
	// Simulate another process taking the lock over after we went stale.
	foreign, err := json.Marshal(lockPayload{PID: os.Getpid() + 1, AcquiredAt: now.Add(time.Minute).Format(time.RFC3339Nano)})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, foreign, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := lock.Release(); err != nil {
		t.Fatalf("Release: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("foreign lock must survive our Release, err=%v", err)
	}
}

func TestStaleLockWithUnparseableContentIsTakenOver(t *testing.T) {
	path := lockTestPath(t)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)
	lock, err := AcquireLock(context.Background(), path, 100*time.Millisecond, func() time.Time { return now })
	if err != nil {
		t.Fatalf("unreadable lock content must be treated as stale: %v", err)
	}
	_ = lock.Release()
}

// TestEmptyLockFileIsInFlightNotStale guards the create-then-write window: an
// empty lock file belongs to a process that is still acquiring it, so it must not
// be stolen (otherwise two processes build the same snapshot).
func TestEmptyLockFileIsInFlightNotStale(t *testing.T) {
	path := lockTestPath(t)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)
	if _, err := AcquireLock(context.Background(), path, 60*time.Millisecond, func() time.Time { return now }); !errors.Is(err, ErrLockBusy) {
		t.Fatalf("empty lock file must be treated as in-flight, got %v", err)
	}
}
