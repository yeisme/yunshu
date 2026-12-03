package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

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

// AuditListQuery filters persisted audit_events returned newest-first.
type AuditListQuery struct {
	Entrypoint   string `json:"entrypoint,omitempty"`
	ActionPrefix string `json:"action_prefix,omitempty"`
	Keyword      string `json:"keyword,omitempty"`
	Limit        int    `json:"limit,omitempty"`
}

// AuditListPayload wraps filtered audit events and total matching count.
type AuditListPayload struct {
	Items []AuditEntry `json:"items"`
	Total int          `json:"total"`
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

// loggingAuditWriter wraps any AuditWriter to emit redacted structured logs
// whenever an audited domain mutation executes (without logging plaintext values).
type loggingAuditWriter struct {
	inner  AuditWriter
	logger *slog.Logger
}

func (w loggingAuditWriter) Append(ctx context.Context, tx *sql.Tx, rec AuditRecord) (AuditEntry, error) {
	entry, err := w.inner.Append(ctx, tx, rec)
	if w.logger != nil {
		if err != nil {
			w.logger.Error("audit_append_failed",
				slog.String("event", "audit_append_failed"),
				slog.String("action", rec.Action),
				slog.String("entrypoint", rec.Entrypoint),
				slog.String("trace_id", rec.TraceID),
				slog.String("error_code", CodeAuditWriteFailed),
			)
		} else {
			w.logger.Info("audit_appended",
				slog.String("event", "audit_appended"),
				slog.String("audit_id", entry.AuditID),
				slog.String("trace_id", entry.TraceID),
				slog.String("action", entry.Action),
				slog.String("entrypoint", entry.Entrypoint),
				slog.Int("resource_count", len(entry.ResourceRefs)),
			)
		}
	}
	return entry, err
}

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

const auditEventSelectSQL = `
	SELECT audit_id, trace_id, actor_id, actor_type, entrypoint, action,
	       permission_used, resource_refs, evidence_refs,
	       coalesce(idempotency_key, ''), coalesce(expected_revision, 0),
	       coalesce(before_hash, ''), coalesce(after_hash, ''),
	       coalesce(prev_event_hash, ''), event_hash, occurred_at
	FROM audit_events`

// scanAuditEntries decodes auditEventSelectSQL rows and closes rows. The
// result is non-nil even when empty.
func scanAuditEntries(rows *sql.Rows) ([]AuditEntry, error) {
	defer rows.Close()
	out := []AuditEntry{}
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
			return nil, err
		}
		if err := json.Unmarshal([]byte(refsRaw), &e.ResourceRefs); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(evRaw), &e.EvidenceRefs); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ListAuditEvents returns audit events ordered oldest-first (limit <= 0 returns all).
func (a *App) ListAuditEvents(ctx context.Context, limit int) ([]AuditEntry, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	var out []AuditEntry
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		query := auditEventSelectSQL + ` ORDER BY rowid ASC`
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
		out, err = scanAuditEntries(rows)
		return err
	})
	if err != nil {
		return nil, MapError(err)
	}
	return out, nil
}

// ListAuditEventsFiltered returns newest-first audit events matching optional
// entrypoint, action_prefix, and keyword filters.
func (a *App) ListAuditEventsFiltered(ctx context.Context, q AuditListQuery) (AuditListPayload, error) {
	if err := a.requireStore(); err != nil {
		return AuditListPayload{}, err
	}
	limit := q.Limit
	if limit <= 0 {
		limit = 50
	}
	f := newAuditListFilter(q)
	var out AuditListPayload
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		if f.goKeyword != "" {
			out, err = scanAuditEventsFiltered(ctx, tx, f, limit)
		} else {
			out, err = queryAuditEventsFiltered(ctx, tx, f, limit)
		}
		return err
	})
	if err != nil {
		return AuditListPayload{}, MapError(err)
	}
	return out, nil
}

// auditListOrder is newest-first in hash-chain (insertion) order, exactly as
// before. occurred_at is not usable here: app-layer rows carry +08:00
// timestamps and store-layer rows UTC ones, so its text order is not time order.
const auditListOrder = ` ORDER BY rowid DESC`

// queryAuditEventsFiltered reads one row past the page so a short page is its
// own total; COUNT(*) runs only when more rows match.
func queryAuditEventsFiltered(ctx context.Context, tx *sql.Tx, f auditListFilter, limit int) (AuditListPayload, error) {
	fetch := int64(limit) + 1
	if fetch < 0 {
		fetch = -1 // limit is MaxInt64; SQLite reads a negative LIMIT as no limit
	}
	rows, err := tx.QueryContext(ctx, auditEventSelectSQL+f.where+auditListOrder+` LIMIT ?`, append(slices.Clip(f.args), fetch)...)
	if err != nil {
		return AuditListPayload{}, err
	}
	items, err := scanAuditEntries(rows)
	if err != nil {
		return AuditListPayload{}, err
	}
	if len(items) <= limit {
		return AuditListPayload{Items: items, Total: len(items)}, nil
	}
	out := AuditListPayload{Items: items[:limit]}
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM audit_events`+f.where, f.args...).Scan(&out.Total)
	return out, err
}

// scanAuditEventsFiltered applies the keyword in Go to the SQL-filtered rows,
// for keywords SQL patterns cannot carry (see newAuditListFilter).
func scanAuditEventsFiltered(ctx context.Context, tx *sql.Tx, f auditListFilter, limit int) (AuditListPayload, error) {
	rows, err := tx.QueryContext(ctx, auditEventSelectSQL+f.where+auditListOrder, f.args...)
	if err != nil {
		return AuditListPayload{}, err
	}
	all, err := scanAuditEntries(rows)
	if err != nil {
		return AuditListPayload{}, err
	}
	out := AuditListPayload{Items: []AuditEntry{}}
	for _, ev := range all {
		if !auditKeywordMatch(ev, f.goKeyword) {
			continue
		}
		out.Total++
		if len(out.Items) < limit {
			out.Items = append(out.Items, ev)
		}
	}
	return out, nil
}

// auditKeywordMatch is the keyword test of the former in-memory filter; kw is
// trimmed and lower-cased. The SQL patterns below reproduce it.
func auditKeywordMatch(ev AuditEntry, kw string) bool {
	for _, field := range []string{ev.AuditID, ev.TraceID, ev.Action, ev.ActorID, ev.Entrypoint} {
		if strings.Contains(strings.ToLower(field), kw) {
			return true
		}
	}
	for _, ref := range ev.ResourceRefs {
		if strings.Contains(strings.ToLower(ref), kw) {
			return true
		}
	}
	return false
}

type auditListFilter struct {
	where     string // "" or " WHERE ..."
	args      []any
	goKeyword string // non-empty when the keyword is matched in Go instead
}

// maxSQLKeywordRunes bounds keywords sent as LIKE/GLOB patterns, well below
// SQLite's 50000-byte pattern limit even when every rune becomes a class.
const maxSQLKeywordRunes = 1000

// newAuditListFilter keeps the former filter's semantics: inputs are trimmed
// and lower-cased, "all" or empty disables entrypoint and action_prefix, and
// the keyword is a case-insensitive substring of audit_id, trace_id, action,
// actor_id, entrypoint or any resource_refs element.
func newAuditListFilter(q AuditListQuery) auditListFilter {
	var f auditListFilter
	var conds []string
	// entrypoint is CHECK-constrained to lower-case values, so equality with
	// the lower-cased input is the former case-insensitive comparison.
	if ep := strings.ToLower(strings.TrimSpace(q.Entrypoint)); ep != "" && ep != "all" {
		conds = append(conds, "entrypoint = ?")
		f.args = append(f.args, ep)
	}
	// Every writer uses lower-case ASCII action names, so a byte range over
	// audit_events_action is the former lower-cased prefix test.
	if ap := strings.ToLower(strings.TrimSpace(q.ActionPrefix)); ap != "" && ap != "all" {
		if upper, ok := prefixUpperBound(ap); ok {
			conds = append(conds, "action >= ? AND action < ?")
			f.args = append(f.args, ap, upper)
		} else {
			conds = append(conds, "action >= ?")
			f.args = append(f.args, ap)
		}
	}
	if kw := strings.ToLower(strings.TrimSpace(q.Keyword)); kw != "" {
		// SQLite ends LIKE/GLOB patterns at NUL and rejects very long ones.
		if strings.ContainsRune(kw, 0) || utf8.RuneCountInString(kw) > maxSQLKeywordRunes {
			f.goKeyword = kw
		} else {
			cond, args := auditKeywordCondition(kw)
			conds = append(conds, cond)
			f.args = append(f.args, args...)
		}
	}
	if len(conds) > 0 {
		f.where = " WHERE " + strings.Join(conds, " AND ")
	}
	return f
}

// prefixUpperBound returns the least string above every string with the
// given prefix in byte order, or false when no such string exists.
func prefixUpperBound(prefix string) (string, bool) {
	b := []byte(prefix)
	for i := len(b) - 1; i >= 0; i-- {
		if b[i] < 0xff {
			b[i]++
			return string(b[:i+1]), true
		}
	}
	return "", false
}

func auditKeywordCondition(kw string) (string, []any) {
	like, glob := keywordPatterns(kw)
	match := func(col string) (string, []any) {
		if glob == "" {
			return col + ` LIKE ? ESCAPE '\'`, []any{like}
		}
		return "(" + col + ` LIKE ? ESCAPE '\' AND ` + col + ` GLOB ?)`, []any{like, glob}
	}
	var parts []string
	var args []any
	for _, col := range []string{"audit_id", "trace_id", "action", "actor_id", "entrypoint"} {
		cond, a := match(col)
		parts = append(parts, cond)
		args = append(args, a...)
	}
	cond, a := match("r.value")
	parts = append(parts, "EXISTS (SELECT 1 FROM json_each(audit_events.resource_refs) AS r WHERE "+cond+")")
	args = append(args, a...)
	return "(" + strings.Join(parts, " OR ") + ")", args
}

// keywordPatterns returns patterns that together match exactly the strings s
// with strings.Contains(strings.ToLower(s), kw), for lower-cased kw without
// NUL. SQLite's LIKE folds ASCII letters only, so each rune with other
// preimages under unicode.ToLower (k and i, because of the Kelvin sign and
// U+0130, or é for É) is '_' in the LIKE prefilter and a character class of
// its preimages in the GLOB confirmation. glob is "" when LIKE alone is exact.
func keywordPatterns(kw string) (like, glob string) {
	var l, g strings.Builder
	l.WriteByte('%')
	g.WriteByte('*')
	needGlob := false
	for _, k := range kw {
		set := lowerPreimages(k)
		switch {
		case len(set) > 2 || (len(set) == 2 && k >= utf8.RuneSelf):
			needGlob = true
			l.WriteByte('_')
		case k == '%' || k == '_' || k == '\\':
			l.WriteByte('\\')
			l.WriteRune(k)
		default: // LIKE matches k and, for an ASCII letter, its ASCII upper case.
			l.WriteRune(k)
		}
		switch {
		case len(set) > 1:
			g.WriteByte('[')
			for _, r := range set {
				g.WriteRune(r)
			}
			g.WriteByte(']')
		case k == '*' || k == '?' || k == '[':
			g.WriteByte('[')
			g.WriteRune(k)
			g.WriteByte(']')
		default:
			g.WriteRune(k)
		}
	}
	l.WriteByte('%')
	g.WriteByte('*')
	if !needGlob {
		return l.String(), ""
	}
	return l.String(), g.String()
}

// lowerPreimages lists every rune r with unicode.ToLower(r) == k for a k that
// is already lower case: k, the members of its case-folding orbit that lower
// to it, and U+0130 for 'i', the only preimage outside its orbit (checked
// against every rune by TestLowerPreimagesCoverEveryRune).
func lowerPreimages(k rune) []rune {
	set := []rune{k}
	for r := unicode.SimpleFold(k); r != k; r = unicode.SimpleFold(r) {
		if unicode.ToLower(r) == k {
			set = append(set, r)
		}
	}
	if k == 'i' {
		set = append(set, 'İ')
	}
	return set
}

// VerifyAuditChain checks the entire audit_events log in rowid order:
//  1. Chain head has empty prev_event_hash.
//  2. Every subsequent event's prev_event_hash matches the prior event's event_hash.
//  3. Every canonical app-layer and vault event (including balance, fx,
//     reimbursement, attachment, and entity_memo events) reproduces its exact
//     SHA-256 event_hash.
func isAppAuditAction(action string) bool {
	for _, prefix := range []string{
		"entry.", "category.", "rule.", "subscription.", "goal.", "venture.", "account.",
		"anomaly.", "amortization.", "investment.", "confirmation.",
		"attachment.", "entity_memo.", "balance.", "fx.", "reimbursement.",
		"appearance.", "agent_auth.", "budget.",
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
			a.log().Error("audit_chain_broken", slog.String("event", "audit_chain_broken"), slog.String("audit_id", e.AuditID), slog.String("error_code", CodeAuditChainBroken))
			return report, NewError(CodeAuditChainBroken, false, report.BrokenReason).WithDetail("audit_id", e.AuditID)
		}
		if i > 0 && e.PrevEventHash != expectedPrev {
			report.Valid = false
			report.BrokenAtAuditID = e.AuditID
			report.BrokenReason = fmt.Sprintf("prev_event_hash mismatch at index %d: got %q, want %q", i, e.PrevEventHash, expectedPrev)
			a.log().Error("audit_chain_broken", slog.String("event", "audit_chain_broken"), slog.String("audit_id", e.AuditID), slog.String("error_code", CodeAuditChainBroken))
			return report, NewError(CodeAuditChainBroken, false, report.BrokenReason).WithDetail("audit_id", e.AuditID)
		}
		if isAppAuditAction(e.Action) {
			wantHash := ComputeEventHash(e)
			if e.EventHash != wantHash {
				report.Valid = false
				report.BrokenAtAuditID = e.AuditID
				report.BrokenReason = fmt.Sprintf("event_hash mismatch for %s", e.AuditID)
				a.log().Error("audit_chain_broken", slog.String("event", "audit_chain_broken"), slog.String("audit_id", e.AuditID), slog.String("error_code", CodeAuditChainBroken))
				return report, NewError(CodeAuditChainBroken, false, report.BrokenReason).WithDetail("audit_id", e.AuditID)
			}
		}
		expectedPrev = e.EventHash
	}
	report.HeadHash = expectedPrev
	a.log().Info("audit_chain_verified", slog.String("event", "audit_chain_verified"), slog.Int("count", report.Count))
	return report, nil
}
