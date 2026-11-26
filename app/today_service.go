package main

import (
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// localToday opens the shared store once and fetches a fresh snapshot per query.
// An open failure is not cached, so a later refresh can recover.
const datasetEnv = "YUNSHU_DATASET"

var demoDataset = ledger.Demo()

type localToday struct {
	mu      sync.Mutex
	db      *store.Store
	done    bool
	dataset string
}

// newLocalToday is the production constructor. Demo is the explicit default so
// the native window and browser preview open on the same rich, non-personal
// dataset; YUNSHU_DATASET=real opts into the user's SQLite ledger.
func newLocalToday() (*localToday, error) {
	key := strings.ToLower(strings.TrimSpace(os.Getenv(datasetEnv)))
	if key == "" {
		key = "demo"
	}
	if key != "demo" && key != "real" {
		return nil, fmt.Errorf("%s must be demo or real, got %q", datasetEnv, key)
	}
	return &localToday{dataset: key}, nil
}

func (s *localToday) mode() string {
	if s.dataset == "demo" {
		return "demo"
	}
	// Empty mode is retained for existing test fixtures, which intentionally
	// construct localToday{} around an isolated SQLite database.
	return "real"
}

func (s *localToday) IsDemo() bool    { return s.mode() == "demo" }
func (s *localToday) Dataset() string { return s.mode() }
func (s *localToday) DatasetLabel() string {
	if s.IsDemo() {
		return "演示数据 · 非真实"
	}
	return "真实数据"
}

func (s *localToday) withStore(fn func(*store.Store) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.done {
		return errors.New("local ledger is closed")
	}
	if s.db == nil {
		db, err := store.OpenStore("")
		if err != nil {
			return err
		}
		s.db = db
		setAppStore(db)
	}
	return fn(s.db)
}

func (s *localToday) switchDataset(key string) error {
	if key != "demo" && key != "real" {
		return fmt.Errorf("unknown dataset %q", key)
	}
	if key == "real" {
		if err := s.withStore(func(*store.Store) error { return nil }); err != nil {
			return err
		}
	}
	s.mu.Lock()
	s.dataset = key
	s.mu.Unlock()
	mu.Lock()
	current = key
	mu.Unlock()
	return nil
}

func (s *localToday) query(asOf time.Time) model.Envelope[model.LedgerTodayPayload] {
	if s.IsDemo() {
		// The generated dataset is immutable and independent of SQLite. Keep its
		// fixed as_of so native and webview return the same payload for screenshots,
		// regardless of the wall clock used to refresh the window.
		return ledger.TodayEnvelope(ledger.ReaderFunc(func(time.Time) (*ledger.Dataset, error) {
			return demoDataset, nil
		}), demoDataset.AsOf())
	}
	var result model.Envelope[model.LedgerTodayPayload]
	if err := s.withStore(func(db *store.Store) error {
		result = ledger.TodayEnvelope(db, asOf)
		return nil
	}); err != nil {
		log.Printf("open local ledger: %v", err)
		return ledger.TodayError(asOf, err)
	}
	return result
}

func (s *localToday) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.done = true
	if s.db != nil {
		if err := s.db.Close(); err != nil {
			log.Printf("close local ledger: %v", err)
		}
	}
}
