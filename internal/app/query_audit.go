package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

// AuditQuery filters immutable audit_events (spec/agent-api.md §3).
type AuditQuery struct {
	Actor      string `json:"actor,omitempty"`
	Action     string `json:"action,omitempty"`
	From       string `json:"from,omitempty"`
	To         string `json:"to,omitempty"`
	ResourceID string `json:"resource_id,omitempty"`
	Cursor     string `json:"cursor,omitempty"`
	PageSize   int    `json:"page_size,omitempty"`
}

// AuditQueryResult is returned by App.QueryAuditEvents (newest-first).
type AuditQueryResult struct {
	Events     []AuditEntry `json:"events"`
	Total      int          `json:"total"`
	NextCursor *string      `json:"next_cursor"`
	AsOf       time.Time    `json:"-"`
}

// QueryAuditEvents queries immutable audit_events newest-first with exact instant
// date-range filtering and opaque cursor pagination.
func (a *App) QueryAuditEvents(ctx context.Context, q AuditQuery) (AuditQueryResult, error) {
	if err := a.requireStore(); err != nil {
		return AuditQueryResult{}, err
	}
	asOf := a.now().In(model.Shanghai)

	fromT, hasFrom, err := parseRangeBoundary("from", q.From, false)
	if err != nil {
		return AuditQueryResult{}, err
	}
	toT, hasTo, err := parseRangeBoundary("to", q.To, true)
	if err != nil {
		return AuditQueryResult{}, err
	}
	if hasFrom && hasTo && fromT.After(toT) {
		return AuditQueryResult{}, NewError(CodeInvalidRange, false, fmt.Sprintf("开始时间 %s 不能晚于结束时间 %s", q.From, q.To))
	}

	pageSize, err := normalizePageSize(q.PageSize)
	if err != nil {
		return AuditQueryResult{}, err
	}

	var cur *auditCursor
	if strings.TrimSpace(q.Cursor) != "" {
		c, err := decodeCursor[auditCursor]("acur_", strings.TrimSpace(q.Cursor))
		if err != nil || c.RowID <= 0 {
			return AuditQueryResult{}, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
		}
		cur = &c
	}

	actorFilter := strings.TrimSpace(q.Actor)
	actionFilter := strings.TrimSpace(q.Action)
	resourceFilter := strings.TrimSpace(q.ResourceID)

	out := AuditQueryResult{Events: []AuditEntry{}, AsOf: asOf}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT rowid, audit_id, trace_id, actor_id, actor_type, entrypoint, action,
			       permission_used, resource_refs, evidence_refs,
			       coalesce(idempotency_key, ''), coalesce(expected_revision, 0),
			       coalesce(before_hash, ''), coalesce(after_hash, ''),
			       coalesce(prev_event_hash, ''), event_hash, occurred_at
			FROM audit_events
			ORDER BY rowid DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		type rowItem struct {
			rowID int64
			entry AuditEntry
		}
		var matched []rowItem
		for rows.Next() {
			var rowID int64
			var e AuditEntry
			var refsRaw, evRaw string
			if err := rows.Scan(
				&rowID, &e.AuditID, &e.TraceID, &e.ActorID, &e.ActorType, &e.Entrypoint, &e.Action,
				&e.PermissionUsed, &refsRaw, &evRaw,
				&e.IdempotencyKey, &e.ExpectedRevision,
				&e.BeforeHash, &e.AfterHash,
				&e.PrevEventHash, &e.EventHash, &e.OccurredAt,
			); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(refsRaw), &e.ResourceRefs); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(evRaw), &e.EvidenceRefs); err != nil {
				return err
			}
			if e.ResourceRefs == nil {
				e.ResourceRefs = []string{}
			}
			if e.EvidenceRefs == nil {
				e.EvidenceRefs = []string{}
			}

			if actorFilter != "" && e.ActorID != actorFilter {
				continue
			}
			if actionFilter != "" && e.Action != actionFilter {
				continue
			}
			if resourceFilter != "" {
				found := false
				for _, r := range e.ResourceRefs {
					if r == resourceFilter {
						found = true
						break
					}
				}
				if !found {
					continue
				}
			}
			if hasFrom || hasTo {
				occ, err := time.Parse(time.RFC3339Nano, e.OccurredAt)
				if err != nil {
					continue
				}
				if hasFrom && occ.Before(fromT) {
					continue
				}
				if hasTo && occ.After(toT) {
					continue
				}
			}
			matched = append(matched, rowItem{rowID: rowID, entry: e})
		}
		if err := rows.Err(); err != nil {
			return err
		}

		out.Total = len(matched)
		var lastRowID int64
		for _, m := range matched {
			if cur != nil && m.rowID >= cur.RowID {
				continue
			}
			if len(out.Events) == pageSize {
				next := encodeCursor("acur_", auditCursor{RowID: lastRowID})
				out.NextCursor = &next
				break
			}
			out.Events = append(out.Events, m.entry)
			lastRowID = m.rowID
		}
		return nil
	})
	if err != nil {
		return AuditQueryResult{}, MapError(err)
	}
	return out, nil
}
