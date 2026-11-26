package main

import (
	"fmt"
	"sync"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// The native shell and its webviews share one workspace selector and one
// SQLite handle. This mirrors the standalone web binding process without
// opening a second database or silently copying demo data into the real store.
var (
	cst = model.Shanghai

	mu          sync.RWMutex
	current     = "demo"
	demo        = demoDataset
	appStore    *Store
	realClock   = time.Now
	nativeLocal *localToday
)

func setAppStore(s *Store) {
	mu.Lock()
	appStore = s
	mu.Unlock()
}

func setNativeWorkspace(local *localToday) {
	mu.Lock()
	nativeLocal = local
	current = local.Dataset()
	mu.Unlock()
}

func ensureNativeStore() (*Store, error) {
	mu.RLock()
	s, local := appStore, nativeLocal
	mu.RUnlock()
	if s != nil {
		return s, nil
	}
	if local != nil {
		var err error
		err = local.withStore(func(db *store.Store) error {
			setAppStore(db)
			return nil
		})
		if err != nil {
			return nil, err
		}
		mu.RLock()
		s = appStore
		mu.RUnlock()
		return s, nil
	}
	return nil, fmt.Errorf("SQLite store is not ready")
}

func activeReader() (ledger.Reader, time.Time) {
	mu.RLock()
	key, s, now := current, appStore, realClock
	mu.RUnlock()
	if key == "demo" {
		return ledger.ReaderFunc(func(time.Time) (*ledger.Dataset, error) { return demo, nil }), demo.AsOf()
	}
	if s == nil && key == "real" {
		if ensured, err := ensureNativeStore(); err == nil {
			s = ensured
		}
	}
	if s == nil {
		return ledger.ReaderFunc(func(time.Time) (*ledger.Dataset, error) {
			return nil, fmt.Errorf("SQLite store is not ready")
		}), now()
	}
	return s, now()
}

func active() (*ledger.Dataset, error) {
	reader, asOf := activeReader()
	return reader.Dataset(asOf)
}

func buildReal() model.LedgerSeed { return ledger.HistoricalSample().SeedData() }
