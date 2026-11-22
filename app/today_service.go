package main

import (
	"errors"
	"log"
	"sync"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// localToday opens the shared store once and fetches a fresh snapshot per query.
// An open failure is not cached, so a later refresh can recover.
type localToday struct {
	mu   sync.Mutex
	db   *store.Store
	done bool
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
	}
	return fn(s.db)
}

func (s *localToday) query(asOf time.Time) model.Envelope[model.LedgerTodayPayload] {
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
