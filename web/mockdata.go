package main

import (
	"fmt"
	"os"
	"sync"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// SQLite-backed real data and deterministic demo data share one aggregation path.
// The historical four-bill fixture is used only by explicit seed import and tests.

var cst = model.Shanghai

var (
	mu        sync.RWMutex
	current   = "demo"
	demo      = ledger.Demo()
	appStore  *Store
	realClock = time.Now
)

func init() {
	if os.Getenv("YUNSHU_DATASET") == "real" {
		current = "real"
	}
}

func setAppStore(s *Store) { mu.Lock(); appStore = s; mu.Unlock() }

func activeReader() (ledger.Reader, time.Time) {
	mu.RLock()
	key, s, now := current, appStore, realClock
	mu.RUnlock()
	if key == "demo" {
		return ledger.ReaderFunc(func(time.Time) (*ledger.Dataset, error) { return demo, nil }), demo.AsOf()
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
