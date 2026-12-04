package store

import (
	"context"
	"database/sql"

	"yunshu/internal/model"
)

// WithTx executes fn inside a single immediate write transaction guarded by the
// store mutex. Any returned error or panic rolls back the entire transaction.
func (s *Store) WithTx(ctx context.Context, fn func(tx *sql.Tx) error) (err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if r := recover(); r != nil {
			_ = tx.Rollback()
			panic(r)
		}
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	if err = fn(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.bumpWriteEpochLocked()
	return nil
}

// WithReadTx executes fn inside a consistent read-only SQLite snapshot.
func (s *Store) WithReadTx(ctx context.Context, fn func(tx *sql.Tx) error) error {
	if ctx == nil {
		ctx = context.Background()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// MatchFingerprint computes the canonical cross-source candidate fingerprint
// shared by the import pipeline, agent drafts, and app use-case layer.
func MatchFingerprint(e model.LedgerEntry) string {
	return matchFingerprint(e)
}

// DedupeKey computes the canonical source-scoped dedupe key shared across writers.
func DedupeKey(source string, e model.LedgerEntry) string {
	return dedupeKey(source, e)
}

// NormalizeMerchant normalizes a merchant label with NFKC + case/space folding.
func NormalizeMerchant(s string) string {
	return normalizeMerchant(s)
}
