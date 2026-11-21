package main

import (
	"fmt"
	"sync"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// SQLite-backed real data and deterministic demo data share one aggregation path.
// The historical four-bill fixture is used only by explicit seed import and tests.

var cst = model.Shanghai

type dataset = ledger.Dataset

var (
	mu        sync.RWMutex
	current   = "real"
	datasets  = map[string]*dataset{}
	appStore  *Store
	realClock = time.Now
)

func init() {
	datasets["demo"] = ledger.Demo()
}

func setAppStore(s *Store) { mu.Lock(); appStore = s; mu.Unlock() }

func active() (*dataset, error) {
	mu.RLock()
	key, s, now := current, appStore, realClock
	demo := datasets["demo"]
	mu.RUnlock()
	if key == "demo" {
		return demo, nil
	}
	if s == nil {
		return nil, fmt.Errorf("SQLite store is not ready")
	}
	// Read afresh so imports become visible without restarting; errors must not look empty.
	return s.Dataset(now())
}

func buildReal() model.LedgerSeed { return ledger.HistoricalSample().SeedData() }
