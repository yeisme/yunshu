package main

import (
	"context"
	"sync"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/syncclient"
)

var (
	syncClientMu    sync.Mutex
	boundSyncClient *syncclient.Client
	boundSyncStore  *Store
)

// setSyncClient installs an explicit sync client (primarily for integration tests).
func setSyncClient(c *syncclient.Client) {
	syncClientMu.Lock()
	boundSyncClient = c
	boundSyncStore = nil
	syncClientMu.Unlock()
}

func activeSyncClient(requireWritable bool) (*syncclient.Client, error) {
	mu.RLock()
	key, s, clock := current, appStore, realClock
	mu.RUnlock()

	if requireWritable && key == "demo" {
		return nil, app.NewError(model.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行同步")
	}

	syncClientMu.Lock()
	defer syncClientMu.Unlock()

	if boundSyncClient != nil && (boundSyncStore == nil || boundSyncStore == s) {
		return boundSyncClient, nil
	}
	if s == nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	cli, err := syncclient.New(s, syncclient.Config{
		Clock: clock,
	})
	if err != nil {
		return nil, err
	}
	boundSyncClient = cli
	boundSyncStore = s
	return cli, nil
}

// Sync exposes E2E-encrypted synchronization bindings to the webview frontend:
// Sync.Status, Sync.PushPull, and Sync.Conflicts.
type Sync struct{}

// Status returns the local and (when authenticated) remote synchronization status,
// cursor sequence, pending changelog count, and conflict count.
func (Sync) Status() (syncclient.Status, error) {
	logCall("Sync.Status")
	mu.RLock()
	key := current
	mu.RUnlock()
	if key == "demo" {
		return syncclient.Status{
			Configured:    false,
			Authenticated: false,
			E2EUnlocked:   false,
			LastSyncedAt:  nil,
			TokenCustody:  "keychain",
		}, nil
	}
	cli, err := activeSyncClient(false)
	if err != nil {
		return syncclient.Status{}, err
	}
	return cli.Status(context.Background())
}

// PushPull runs a complete bidirectional E2E-encrypted sync round-trip and returns
// pushed count, pulled count, and conflict count.
func (Sync) PushPull() (syncclient.PushPullResult, error) {
	logCall("Sync.PushPull")
	cli, err := activeSyncClient(true)
	if err != nil {
		return syncclient.PushPullResult{}, err
	}
	return cli.PushPull(context.Background())
}

// Conflicts returns all recorded field-level LWW sync conflict records ordered newest-first.
func (Sync) Conflicts() ([]syncclient.ConflictRecord, error) {
	logCall("Sync.Conflicts")
	mu.RLock()
	key := current
	mu.RUnlock()
	if key == "demo" {
		return []syncclient.ConflictRecord{}, nil
	}
	cli, err := activeSyncClient(false)
	if err != nil {
		return nil, err
	}
	return cli.Conflicts(context.Background(), 0)
}
