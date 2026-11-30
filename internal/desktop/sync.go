package desktop

import (
	"context"
	"sync"

	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

// syncCache holds the sync client for the bound store. A client installed
// with SetSyncClient has a nil store and serves every store until replaced.
type syncCache struct {
	mu     sync.Mutex
	client *syncclient.Client
	store  *store.Store
}

// SetSyncClient installs c as the sync client for every store until it is
// replaced. A nil c drops the cached client so the next call builds one for
// the bound store. Integration tests use it to inject a client backed by an
// in-memory keychain.
func (s *Service) SetSyncClient(c *syncclient.Client) {
	s.sync.mu.Lock()
	s.sync.client = c
	s.sync.store = nil
	s.sync.mu.Unlock()
}

// syncClient returns the cached client for the bound store, building one on
// first use. requireWritable rejects the read-only demo dataset.
func (s *Service) syncClient(requireWritable bool) (*syncclient.Client, error) {
	if requireWritable && s.rt.Dataset() == DatasetDemo {
		return nil, errDemoReadOnly("同步")
	}
	st, storeErr := s.rt.Store()

	s.sync.mu.Lock()
	defer s.sync.mu.Unlock()

	if s.sync.client != nil && (s.sync.store == nil || s.sync.store == st) {
		return s.sync.client, nil
	}
	if storeErr != nil || st == nil {
		return nil, errStoreNotReady()
	}
	cli, err := syncclient.New(st, syncclient.Config{
		Clock: s.rt.Clock(),
	})
	if err != nil {
		return nil, err
	}
	s.sync.client = cli
	s.sync.store = st
	return cli, nil
}

// SyncStatus returns the local and, when authenticated, remote
// synchronization status: cursor sequence, pending changelog count and
// conflict count. The demo dataset reports an unconfigured client.
func (s *Service) SyncStatus() (syncclient.Status, error) {
	if s.rt.Dataset() == DatasetDemo {
		return syncclient.Status{
			Configured:    false,
			Authenticated: false,
			E2EUnlocked:   false,
			LastSyncedAt:  nil,
			TokenCustody:  "keychain",
		}, nil
	}
	cli, err := s.syncClient(false)
	if err != nil {
		return syncclient.Status{}, err
	}
	return cli.Status(context.Background())
}

// SyncPushPull runs one bidirectional E2E-encrypted sync round trip. It fails
// with YUNSHU_PERMISSION_DENIED in the demo dataset.
func (s *Service) SyncPushPull() (syncclient.PushPullResult, error) {
	cli, err := s.syncClient(true)
	if err != nil {
		return syncclient.PushPullResult{}, err
	}
	return cli.PushPull(context.Background())
}

// SyncConflicts returns every recorded field-level LWW sync conflict, newest
// first. The demo dataset has none.
func (s *Service) SyncConflicts() ([]syncclient.ConflictRecord, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []syncclient.ConflictRecord{}, nil
	}
	cli, err := s.syncClient(false)
	if err != nil {
		return nil, err
	}
	return cli.Conflicts(context.Background(), 0)
}
