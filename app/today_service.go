package main

import (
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

func (s *localToday) query(asOf time.Time) model.Envelope[model.TodayPayload] {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.done {
		return ledger.TodayError(asOf, nil)
	}
	if s.db == nil {
		db, err := store.OpenStore("")
		if err != nil {
			log.Printf("open local ledger: %v", err)
			return ledger.TodayError(asOf, err)
		}
		s.db = db
	}
	return ledger.TodayEnvelope(s.db, asOf)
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
