package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

func (a *App) resolveActorFields(actorType, actorID, entrypoint, traceID string) (resolvedActor, error) {
	return a.resolveActor(WriteRequest{
		ActorType:  actorType,
		ActorID:    actorID,
		Entrypoint: entrypoint,
		TraceID:    traceID,
	})
}

// entityRevisionAndUpdated reads the latest optimistic-lock revision and
// timestamp from the immutable changelog table for entities whose base SQLite
// table does not carry a native revision column (goals, venture, account).
// Entities seeded prior to changelog writes start at revision 1.
func entityRevisionAndUpdated(ctx context.Context, tx *sql.Tx, entityType, entityID string) (int, *string, error) {
	var rev int
	var occurredAt string
	err := tx.QueryRowContext(ctx, `
		SELECT revision, occurred_at
		FROM changelog
		WHERE entity_type = ? AND entity_id = ?
		ORDER BY seq DESC
		LIMIT 1`, entityType, entityID,
	).Scan(&rev, &occurredAt)
	if errors.Is(err, sql.ErrNoRows) {
		return 1, nil, nil
	}
	if err != nil {
		return 0, nil, err
	}
	if rev <= 0 {
		rev = 1
	}
	ts := occurredAt
	return rev, &ts, nil
}

func nullableInt64(v *int64) any {
	if v == nil {
		return nil
	}
	return *v
}

func parseOptionalTimestamp(field string, p *string) (*string, error) {
	if p == nil {
		return nil, nil
	}
	s := strings.TrimSpace(*p)
	if s == "" {
		return nil, nil
	}
	if _, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return &s, nil
	}
	for _, layout := range []string{"2006-01-02", "2006-01-02 15:04:05", "2006-01-02 15:04"} {
		if t, err := time.ParseInLocation(layout, s, model.Shanghai); err == nil {
			formatted := t.Format(time.RFC3339)
			return &formatted, nil
		}
	}
	return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 时间格式无效: %q", field, *p)).WithDetail("field", field)
}

func parseOptionalDateOnly(field string, p *string) (*string, error) {
	if p == nil {
		return nil, nil
	}
	s := strings.TrimSpace(*p)
	if s == "" {
		return nil, nil
	}
	valid, err := validateDateOnly(field, s)
	if err != nil {
		return nil, err
	}
	return &valid, nil
}

func ensureManualSource(ctx context.Context, tx *sql.Tx, sourceID, name, nowStr string) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_sources(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status)
		VALUES(?, ?, 'manual', ?, NULL, NULL, 'active')
		ON CONFLICT(source_id) DO UPDATE SET last_success_at = excluded.last_success_at`,
		sourceID, name, nowStr,
	)
	return err
}

func normalizeListLimit(limit int) (int, error) {
	if limit < 0 || limit > MaxListLimit {
		return 0, NewError(CodeInvalidArgument, false, fmt.Sprintf("limit 必须在 1 到 %d 之间", MaxListLimit)).WithDetail("field", "limit")
	}
	if limit == 0 {
		return DefaultListLimit, nil
	}
	return limit, nil
}

func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// scopedStore lets composed app writes share a transaction and its rollback.
type scopedStore struct {
	Store
	tx *sql.Tx
}

func (s scopedStore) WithTx(_ context.Context, f func(*sql.Tx) error) error     { return f(s.tx) }
func (s scopedStore) WithReadTx(_ context.Context, f func(*sql.Tx) error) error { return f(s.tx) }

func (a *App) inTransaction(tx *sql.Tx) *App {
	child := *a
	child.store = scopedStore{a.store, tx}
	return &child
}
