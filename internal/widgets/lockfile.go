package widgets

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"yunshu/internal/model"
)

// Cross-process snapshot lock (design §3.3.4).
//
// The lock is a plain file created with O_CREATE|O_EXCL so that two yunshu
// processes (CLI + desktop + yunshud) never build and publish the same snapshot
// concurrently. Staleness is judged with the injected clock only — never with
// time.Now — so tests can drive takeover deterministically.

const (
	// DefaultLockWait is the documented lock acquisition budget.
	DefaultLockWait = 2 * time.Second
	// LockPollInterval is the retry cadence while waiting.
	LockPollInterval = 50 * time.Millisecond
	// StaleLockAge is the age at which an abandoned lock may be force-removed.
	StaleLockAge = 15 * time.Second
	// LockFileName is the on-disk lock file name inside the widgets directory.
	LockFileName = "widget_snapshot.lock"
	// SidecarFileName stores the last refresh result (design §3.3.5).
	SidecarFileName = "widget_refresh_state.json"
	// DirtyFileName marks "a snapshot rebuild is needed".
	DirtyFileName = "widget_snapshot.dirty"
)

// ErrLockBusy reports that another process kept the snapshot lock for too long.
var ErrLockBusy = errors.New("widgets: snapshot lock is held by another process")

type lockPayload struct {
	PID        int    `json:"pid"`
	AcquiredAt string `json:"acquired_at"`
}

// Lock is an acquired cross-process snapshot lock.
type Lock struct {
	path    string
	payload lockPayload
	held    bool
}

// AcquireLock takes the snapshot lock at lockPath, waiting up to wait.
// A lock older than StaleLockAge (measured with clock) is removed and re-tried.
func AcquireLock(ctx context.Context, lockPath string, wait time.Duration, clock func() time.Time) (*Lock, error) {
	if clock == nil {
		return nil, errors.New("widgets: clock is required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if wait <= 0 {
		wait = DefaultLockWait
	}
	if err := os.MkdirAll(filepath.Dir(lockPath), 0o700); err != nil {
		return nil, fmt.Errorf("widgets: create lock dir: %w", err)
	}
	payload := lockPayload{PID: os.Getpid(), AcquiredAt: clock().In(model.Shanghai).Format(time.RFC3339Nano)}

	deadline := time.NewTimer(wait)
	defer deadline.Stop()
	ticker := time.NewTicker(LockPollInterval)
	defer ticker.Stop()
	for {
		l, err := tryCreateLock(lockPath, payload, clock)
		if err == nil {
			return l, nil
		}
		if !errors.Is(err, ErrLockBusy) {
			return nil, err
		}
		select {
		case <-ctx.Done():
			return nil, ErrLockBusy
		case <-deadline.C:
			return nil, ErrLockBusy
		case <-ticker.C:
		}
	}
}

func tryCreateLock(lockPath string, payload lockPayload, clock func() time.Time) (*Lock, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		if !errors.Is(err, os.ErrExist) {
			return nil, fmt.Errorf("widgets: create lock: %w", err)
		}
		if staleLock(lockPath, clock) {
			// Another process died while holding the lock: take it over.
			_ = os.Remove(lockPath)
			f, err = os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
			if err != nil {
				if errors.Is(err, os.ErrExist) {
					return nil, ErrLockBusy
				}
				return nil, fmt.Errorf("widgets: create lock: %w", err)
			}
		} else {
			return nil, ErrLockBusy
		}
	}
	if _, err := f.Write(raw); err != nil {
		_ = f.Close()
		_ = os.Remove(lockPath)
		return nil, fmt.Errorf("widgets: write lock: %w", err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(lockPath)
		return nil, fmt.Errorf("widgets: close lock: %w", err)
	}
	return &Lock{path: lockPath, payload: payload, held: true}, nil
}

func staleLock(lockPath string, clock func() time.Time) bool {
	raw, err := os.ReadFile(lockPath)
	if err != nil {
		return false
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		// The owner created the file but has not written the payload yet: this is an
		// in-flight acquisition, not an abandoned lock. Taking it over here would let
		// two processes build the same snapshot (design §3.3.4).
		return false
	}
	var payload lockPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		// Unparseable lock content is treated as stale: it cannot be owned.
		return true
	}
	acquired, err := time.Parse(time.RFC3339Nano, payload.AcquiredAt)
	if err != nil {
		return true
	}
	return clock().Sub(acquired) > StaleLockAge
}

// Release removes the lock file only if it still contains our payload.
func (l *Lock) Release() error {
	if l == nil || !l.held {
		return nil
	}
	l.held = false
	raw, err := os.ReadFile(l.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("widgets: read lock: %w", err)
	}
	var payload lockPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil
	}
	if payload.PID != l.payload.PID || payload.AcquiredAt != l.payload.AcquiredAt {
		// Someone took the lock over after we went stale; leave it alone.
		return nil
	}
	if err := os.Remove(l.path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("widgets: remove lock: %w", err)
	}
	return nil
}

// Held reports whether the lock is still considered held by this process.
func (l *Lock) Held() bool { return l != nil && l.held }
