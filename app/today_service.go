package main

import (
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	"yunshu/internal/desktop"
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
	// prefPath is the store path whose directory holds preferences.json. When
	// empty (test fixtures), the opened store's own path is used instead.
	prefPath string
}

// userStorePath locates the user's SQLite file, whose directory also holds
// preferences.json. It is a variable so tests never read the real user
// directory; an error or empty path simply disables the saved preference.
var userStorePath = store.UserDBPath

// newLocalToday is the production constructor. YUNSHU_DATASET always wins;
// otherwise the dataset saved beside the user's store is restored, and demo is
// the default so the native window and browser preview open on the same rich,
// non-personal dataset.
func newLocalToday() (*localToday, error) {
	path, err := userStorePath()
	if err != nil {
		log.Printf("locate local ledger for dataset preference: %v", err)
		path = ""
	}
	return newLocalTodayWithStorePath(path)
}

// newLocalTodayWithStorePath resolves the initial dataset against storePath's
// preferences.json. An empty storePath disables the saved preference.
func newLocalTodayWithStorePath(storePath string) (*localToday, error) {
	key, err := desktop.ResolveInitialDataset(strings.ToLower(os.Getenv(datasetEnv)), storePath)
	if err != nil {
		return nil, fmt.Errorf("%s must be demo or real: %w", datasetEnv, err)
	}
	return &localToday{dataset: key, prefPath: storePath}, nil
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
	path := s.prefPath
	if path == "" && s.db != nil {
		path = s.db.Path()
	}
	s.mu.Unlock()
	mu.Lock()
	current = key
	mu.Unlock()
	if path != "" {
		// Best effort: a read-only data directory must not undo the switch.
		if err := desktop.SaveDatasetPreference(path, key); err != nil {
			log.Printf("save dataset preference: %v", err)
		}
	}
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
