package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"

	"yunshu/internal/model"
)

// AuditRecord is the input payload to append an immutable audit_events row
// inside an active SQLite transaction.
type AuditRecord struct {
	AuditID          string
	TraceID          string
	ActorID          string
	ActorType        string
	Entrypoint       string
	Action           string
	PermissionUsed   string
	ResourceRefs     []string
	EvidenceRefs     []string
	IdempotencyKey   string
	ExpectedRevision int
	BeforeHash       string
	AfterHash        string
	OccurredAt       string
}

// AuditEntry represents a persisted row in audit_events with hash chain links.
type AuditEntry struct {
	AuditID          string   `json:"audit_id"`
	TraceID          string   `json:"trace_id"`
	ActorID          string   `json:"actor_id"`
	ActorType        string   `json:"actor_type"`
	Entrypoint       string   `json:"entrypoint"`
	Action           string   `json:"action"`
	PermissionUsed   string   `json:"permission_used"`
	ResourceRefs     []string `json:"resource_refs"`
	EvidenceRefs     []string `json:"evidence_refs"`
	IdempotencyKey   string   `json:"idempotency_key,omitempty"`
	ExpectedRevision int      `json:"expected_revision,omitempty"`
	BeforeHash       string   `json:"before_hash,omitempty"`
	AfterHash        string   `json:"after_hash,omitempty"`
	PrevEventHash    string   `json:"prev_event_hash,omitempty"`
	EventHash        string   `json:"event_hash"`
	OccurredAt       string   `json:"occurred_at"`
}

// AuditChainReport summarizes the result of verifying the full audit hash chain.
type AuditChainReport struct {
	Valid           bool   `json:"valid"`
	Count           int    `json:"count"`
	HeadHash        string `json:"head_hash,omitempty"`
	BrokenAtAuditID string `json:"broken_at_audit_id,omitempty"`
	BrokenReason    string `json:"broken_reason,omitempty"`
}

// HashSnapshot computes a deterministic SHA-256 digest ("sha256:<hex>") over
// the canonical JSON encoding of v (used for before_hash and after_hash).
func HashSnapshot(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(fmt.Errorf("audit snapshot marshal: %w", err))
	}
	sum := sha256.Sum256(raw)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// ComputeEventHash computes event_hash = SHA-256(canonical_json(event_without_event_hash) + prev_event_hash)
// following spec/BACKEND-V18.md §5.4.
func ComputeEventHash(entry AuditEntry) string {
	refs := entry.ResourceRefs
	if refs == nil {
		refs = []string{}
	}
	evidence := entry.EvidenceRefs
	if evidence == nil {
		evidence = []string{}
	}
	payload := struct {
		AuditID          string   `json:"audit_id"`
		PrevEventHash    string   `json:"prev_event_hash"`
		TraceID          string   `json:"trace_id"`
		ActorID          string   `json:"actor_id"`
		ActorType        string   `json:"actor_type"`
		Entrypoint       string   `json:"entrypoint"`
		Action           string   `json:"action"`
		PermissionUsed   string   `json:"permission_used"`
		ResourceRefs     []string `json:"resource_refs"`
		EvidenceRefs     []string `json:"evidence_refs"`
		IdempotencyKey   string   `json:"idempotency_key"`
		ExpectedRevision int      `json:"expected_revision"`
		BeforeHash       string   `json:"before_hash"`
		AfterHash        string   `json:"after_hash"`
		OccurredAt       string   `json:"occurred_at"`
	}{
		AuditID:          entry.AuditID,
		PrevEventHash:    entry.PrevEventHash,
		TraceID:          entry.TraceID,
		ActorID:          entry.ActorID,
		ActorType:        entry.ActorType,
		Entrypoint:       entry.Entrypoint,
		Action:           entry.Action,
		PermissionUsed:   entry.PermissionUsed,
		ResourceRefs:     refs,
		EvidenceRefs:     evidence,
		IdempotencyKey:   entry.IdempotencyKey,
		ExpectedRevision: entry.ExpectedRevision,
		BeforeHash:       entry.BeforeHash,
		AfterHash:        entry.AfterHash,
		OccurredAt:       entry.OccurredAt,
	}
	return HashSnapshot(payload)
}

// SQLAuditWriter appends hash-chained records directly to audit_events inside
// the active SQLite write transaction.
type SQLAuditWriter struct{}

// Append reads the current head event_hash within tx, links prev_event_hash ->
// event_hash, and inserts the immutable audit_events row.
func (SQLAuditWriter) Append(ctx context.Context, tx *sql.Tx, rec AuditRecord) (AuditEntry, error) {
	var prevEventHash string
	if err := tx.QueryRowContext(ctx, `SELECT coalesce((SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1), '')`).Scan(&prevEventHash); err != nil {
		return AuditEntry{}, WrapError(CodeAuditWriteFailed, false, "读取审计链头失败", err)
	}

	auditID := rec.AuditID
	if auditID == "" {
		auditID = "aud_" + model.NewRequestID()
	}
	traceID := rec.TraceID
	if traceID == "" {
		traceID = "trace_" + model.NewRequestID()
	}
	refs := rec.ResourceRefs
	if refs == nil {
		refs = []string{}
	}
	evidence := rec.EvidenceRefs
	if evidence == nil {
		evidence = []string{}
	}
	perm := rec.PermissionUsed
	if perm == "" {
		perm = "C"
	}

	entry := AuditEntry{
		AuditID:          auditID,
		TraceID:          traceID,
		ActorID:          rec.ActorID,
		ActorType:        rec.ActorType,
		Entrypoint:       rec.Entrypoint,
		Action:           rec.Action,
		PermissionUsed:   perm,
		ResourceRefs:     refs,
		EvidenceRefs:     evidence,
		IdempotencyKey:   rec.IdempotencyKey,
		ExpectedRevision: rec.ExpectedRevision,
		BeforeHash:       rec.BeforeHash,
		AfterHash:        rec.AfterHash,
		PrevEventHash:    prevEventHash,
		OccurredAt:       rec.OccurredAt,
	}
	entry.EventHash = ComputeEventHash(entry)

	refsJSON, err := json.Marshal(entry.ResourceRefs)
	if err != nil {
		return AuditEntry{}, WrapError(CodeAuditWriteFailed, false, "序列化审计资源引用失败", err)
	}
	evidenceJSON, err := json.Marshal(entry.EvidenceRefs)
	if err != nil {
		return AuditEntry{}, WrapError(CodeAuditWriteFailed, false, "序列化审计证据引用失败", err)
	}

	_, err = tx.ExecContext(ctx, `
		INSERT INTO audit_events(
			audit_id, trace_id, actor_id, actor_type, entrypoint, action,
			permission_used, resource_refs, evidence_refs, idempotency_key,
			expected_revision, before_hash, after_hash, prev_event_hash,
			event_hash, occurred_at
		) VALUES (
			?, ?, ?, ?, ?, ?,
			?, ?, ?, nullif(?, ''),
			nullif(?, 0), nullif(?, ''), nullif(?, ''), nullif(?, ''),
			?, ?
		)`,
		entry.AuditID, entry.TraceID, entry.ActorID, entry.ActorType, entry.Entrypoint, entry.Action,
		entry.PermissionUsed, string(refsJSON), string(evidenceJSON), entry.IdempotencyKey,
		entry.ExpectedRevision, entry.BeforeHash, entry.AfterHash, entry.PrevEventHash,
		entry.EventHash, entry.OccurredAt,
	)
	if err != nil {
		return AuditEntry{}, WrapError(CodeAuditWriteFailed, false, "写入审计记录失败，业务事务已回滚", err)
	}
	return entry, nil
}

// ListAuditEvents returns audit events ordered oldest-first (limit <= 0 returns all).
func (a *App) ListAuditEvents(ctx context.Context, limit int) ([]AuditEntry, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	var out []AuditEntry
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		query := `
			SELECT audit_id, trace_id, actor_id, actor_type, entrypoint, action,
			       permission_used, resource_refs, evidence_refs,
			       coalesce(idempotency_key, ''), coalesce(expected_revision, 0),
			       coalesce(before_hash, ''), coalesce(after_hash, ''),
			       coalesce(prev_event_hash, ''), event_hash, occurred_at
			FROM audit_events
			ORDER BY rowid ASC`
		var rows *sql.Rows
		var err error
		if limit > 0 {
			rows, err = tx.QueryContext(ctx, query+` LIMIT ?`, limit)
		} else {
			rows, err = tx.QueryContext(ctx, query)
		}
		if err != nil {
			return err
		}
		defer rows.Close()
		out = []AuditEntry{}
		for rows.Next() {
			var e AuditEntry
			var refsRaw, evRaw string
			if err := rows.Scan(
				&e.AuditID, &e.TraceID, &e.ActorID, &e.ActorType, &e.Entrypoint, &e.Action,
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
			out = append(out, e)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, MapError(err)
	}
	return out, nil
}

// VerifyAuditChain checks the entire audit_events log in rowid order:
//  1. Chain head has empty prev_event_hash.
//  2. Every subsequent event's prev_event_hash matches the prior event's event_hash.
//  3. Every app-layer event (including anomaly, amortization, investment, and
//     confirmation workflow events) reproduces its exact SHA-256 event_hash.
func isAppAuditAction(action string) bool {
	for _, prefix := range []string{
		"entry.", "category.", "subscription.", "goal.", "venture.", "account.",
		"anomaly.", "amortization.", "investment.", "confirmation.",
	} {
		if strings.HasPrefix(action, prefix) {
			return true
		}
	}
	return false
}

func (a *App) VerifyAuditChain(ctx context.Context) (AuditChainReport, error) {
	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		return AuditChainReport{}, err
	}
	report := AuditChainReport{Valid: true, Count: len(events)}
	var expectedPrev string
	for i, e := range events {
		if i == 0 && e.PrevEventHash != "" {
			report.Valid = false
			report.BrokenAtAuditID = e.AuditID
			report.BrokenReason = "chain head has non-empty prev_event_hash"
			return report, NewError(CodeAuditChainBroken, false, report.BrokenReason).WithDetail("audit_id", e.AuditID)
		}
		if i > 0 && e.PrevEventHash != expectedPrev {
			report.Valid = false
			report.BrokenAtAuditID = e.AuditID
			report.BrokenReason = fmt.Sprintf("prev_event_hash mismatch at index %d: got %q, want %q", i, e.PrevEventHash, expectedPrev)
			return report, NewError(CodeAuditChainBroken, false, report.BrokenReason).WithDetail("audit_id", e.AuditID)
		}
		if isAppAuditAction(e.Action) {
			wantHash := ComputeEventHash(e)
			if e.EventHash != wantHash {
				report.Valid = false
				report.BrokenAtAuditID = e.AuditID
				report.BrokenReason = fmt.Sprintf("event_hash mismatch for %s", e.AuditID)
				return report, NewError(CodeAuditChainBroken, false, report.BrokenReason).WithDetail("audit_id", e.AuditID)
			}
		}
		expectedPrev = e.EventHash
	}
	report.HeadHash = expectedPrev
	return report, nil
}
