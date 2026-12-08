package store

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

const (
	DraftProposed = "proposed"
	DraftAwaiting = "awaiting_confirmation"
	DraftApplied  = "applied"
	DraftRejected = "rejected"
	DraftExpired  = "expired"
	draftTTL      = 30 * time.Minute
)

var (
	ErrDraftState      = errors.New("YUNSHU_INVALID_DRAFT_STATE")
	ErrDraftExpired    = errors.New("YUNSHU_DRAFT_EXPIRED")
	ErrDraftPermission = errors.New(model.CodePermissionDenied)
	ErrDraftTicket     = ErrReviewTicket
	ErrDraftNotFound   = ErrReviewNotFound
	ErrDraftInvalid    = errors.New(model.CodeInvalidArgument)
	ErrDraftDuplicate  = errors.New(model.CodeDuplicate)
)

// DraftActor is an authenticated, server-side principal, not a transport input.
// The caller must enforce tool and resource scope before invoking this service.
type DraftActor struct{ Type, ID, Entrypoint, Permission string }

type Draft struct {
	ID, ToolName, TargetKind, State, IdempotencyKey string
	Actor                                           DraftActor
	Payload                                         json.RawMessage
	Revision                                        int
	CreatedAt, ExpiresAt, AppliedAt, AuditID        string
}

// DraftTicket is a local confirmation capability. Never return it from an
// agent's proposal call. Only the opaque ID and token are needed on return.
type DraftTicket struct {
	ID, Token, DraftID, SummaryHash, ExpiresAt string
	Revision                                   int
}

type DraftReceipt struct {
	ID       string `json:"receipt_id"`
	DraftID  string `json:"draft_id"`
	EntryID  string `json:"entry_id"`
	AuditID  string `json:"audit_id"`
	Status   string `json:"status"`
	Revision int    `json:"revision"`
}

type draftRecord struct {
	Draft
	targetHash, ticketID, tokenHash, summaryHash, receipt string
	deadline                                              int64
	ticketRevision                                        int
}

const draftSelect = `SELECT draft_id,tool_name,target_kind,state,idempotency_key,actor_type,actor_id,entrypoint,permission_used,payload_json,revision,created_at,expires_at,coalesce(applied_at,''),coalesce(audit_id,''),target_hash,expires_at_ms,coalesce(ticket_id,''),coalesce(ticket_token_hash,''),coalesce(ticket_summary_hash,''),coalesce(ticket_revision,0),coalesce(receipt_json,'') FROM agent_draft`

func scanDraft(row *sql.Row) (draftRecord, error) {
	var r draftRecord
	var payload string
	err := row.Scan(&r.ID, &r.ToolName, &r.TargetKind, &r.State, &r.IdempotencyKey, &r.Actor.Type, &r.Actor.ID, &r.Actor.Entrypoint, &r.Actor.Permission, &payload, &r.Revision, &r.CreatedAt, &r.ExpiresAt, &r.AppliedAt, &r.AuditID, &r.targetHash, &r.deadline, &r.ticketID, &r.tokenHash, &r.summaryHash, &r.ticketRevision, &r.receipt)
	r.Payload = json.RawMessage(payload)
	return r, err
}

func draftByID(tx *sql.Tx, id string) (draftRecord, error) {
	r, err := scanDraft(tx.QueryRow(draftSelect+` WHERE draft_id=?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrDraftNotFound
	}
	return r, err
}

func validateProposer(actor DraftActor) error {
	if actor.Permission != "D" && actor.Permission != "C" {
		return ErrDraftPermission
	}
	if actor.ID == "" || len(actor.ID) > 200 || strings.TrimSpace(actor.ID) != actor.ID {
		return fmt.Errorf("%w: invalid actor ID", ErrDraftInvalid)
	}
	switch actor.Type {
	case "user", "agent", "scheduler", "system", "rule":
	default:
		return fmt.Errorf("%w: invalid actor type", ErrDraftInvalid)
	}
	switch actor.Entrypoint {
	case "native", "webview", "cli", "mcp", "scheduler", "ui":
	default:
		return fmt.Errorf("%w: invalid entrypoint", ErrDraftInvalid)
	}
	return nil
}

// ProposeDraft writes only staging state. Canonical typed payload, actor,
// tool and entrypoint determine the content key; a caller key can additionally
// detect accidental reuse with a different request.
func (s *Store) ProposeDraft(toolName string, payload json.RawMessage, actor DraftActor) (Draft, error) {
	tool, ok := draftTools[toolName]
	if !ok {
		return Draft{}, fmt.Errorf("%w: unknown tool", ErrDraftInvalid)
	}
	if tool.permission == "R" {
		return Draft{}, ErrDraftPermission
	}
	if tool.permission == "C" {
		return Draft{}, ErrDraftTicket
	}
	if err := validateProposer(actor); err != nil {
		return Draft{}, err
	}
	if toolName != ledgerDraftTool {
		return Draft{}, fmt.Errorf("%w: no enabled writer for %s", ErrDraftPermission, toolName)
	}
	input, raw, err := parseLedgerDraft(payload)
	if err != nil {
		return Draft{}, err
	}
	actor.Permission = "D" // permission actually used, not the caller's maximum grant
	key := ledgerDraftContentKey(actor, toolName, input)
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return Draft{}, err
	}
	defer tx.Rollback()
	now := s.now()
	scope, err := draftRequestScope(tx, actor, toolName, input.IdempotencyKey, key)
	if err != nil {
		return Draft{}, err
	}
	r, err := scanDraft(tx.QueryRow(draftSelect+` WHERE idempotency_key=?`, key))
	if errors.Is(err, sql.ErrNoRows) {
		target, targetErr := ledgerDraftTarget(tx, input, now)
		if targetErr != nil {
			return Draft{}, targetErr
		}
		r, err = insertDraft(tx, Draft{ToolName: toolName, TargetKind: tool.target, IdempotencyKey: key, Actor: actor, Payload: raw}, digestJSON(target), now)
	}
	if err != nil {
		return Draft{}, err
	}
	if scope != "" {
		if _, err := tx.Exec(`INSERT INTO agent_draft_request_key(scope_key,draft_id) VALUES(?,?) ON CONFLICT(scope_key) DO NOTHING`, scope, r.ID); err != nil {
			return Draft{}, err
		}
	}
	if deadlinePassed(r, now) {
		if err := expireDraft(tx, r); err != nil {
			return Draft{}, err
		}
		r.State, r.Revision = DraftExpired, r.Revision+1
	}
	if err := tx.Commit(); err != nil {
		return Draft{}, err
	}
	s.bumpWriteEpochLocked()
	return r.Draft, nil
}

func insertDraft(tx *sql.Tx, d Draft, targetHash string, now time.Time) (draftRecord, error) {
	d.ID, d.State, d.Revision = "drf_"+model.NewRequestID(), DraftProposed, 1
	deadline := now.Add(draftTTL)
	d.CreatedAt, d.ExpiresAt = nowText(now), nowText(deadline)
	r := draftRecord{Draft: d, targetHash: targetHash, deadline: deadline.UnixMilli()}
	_, err := tx.Exec(`INSERT INTO agent_draft(draft_id,tool_name,target_kind,state,idempotency_key,actor_type,actor_id,entrypoint,permission_used,payload_json,revision,created_at,expires_at,expires_at_ms,target_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, d.ID, d.ToolName, d.TargetKind, d.State, d.IdempotencyKey, d.Actor.Type, d.Actor.ID, d.Actor.Entrypoint, d.Actor.Permission, string(d.Payload), d.Revision, d.CreatedAt, d.ExpiresAt, r.deadline, r.targetHash)
	return r, err
}

func draftRequestScope(tx *sql.Tx, actor DraftActor, tool, requestKey, contentKey string) (string, error) {
	if requestKey == "" {
		return "", nil
	}
	scope := digestJSON([]any{actor, tool, requestKey})
	var saved string
	err := tx.QueryRow(`SELECT d.idempotency_key FROM agent_draft_request_key k JOIN agent_draft d USING(draft_id) WHERE k.scope_key=?`, scope).Scan(&saved)
	if err == nil && saved != contentKey {
		return "", ErrIdempotencyConflict
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	return scope, nil
}

func ledgerDraftContentKey(actor DraftActor, tool string, input LedgerDraftPayload) string {
	at, _ := time.Parse(time.RFC3339Nano, input.OccurredAt)
	input.OccurredAt = nowText(at) // canonical identity, not the stored original offset
	input.IdempotencyKey = ""
	return digestJSON([]any{actor, tool, input})
}

// IssueDraftTicket is the trusted local confirmation boundary; it must not
// be registered as an Agent tool. Pass the revision the user saw to reject
// an approval if the proposal advanced while the dialog was open.
func (s *Store) IssueDraftTicket(draftID string, displayedRevision ...int) (DraftTicket, error) {
	if len(displayedRevision) > 1 || (len(displayedRevision) == 1 && displayedRevision[0] < 1) {
		return DraftTicket{}, ErrDraftInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return DraftTicket{}, err
	}
	defer tx.Rollback()
	r, err := draftByID(tx, draftID)
	if err != nil {
		return DraftTicket{}, err
	}
	now := s.now()
	if err = s.checkDraftDeadline(tx, r, now); err != nil {
		return DraftTicket{}, err
	}
	if r.State != DraftProposed {
		return DraftTicket{}, ErrDraftState
	}
	if len(displayedRevision) == 1 && displayedRevision[0] != r.Revision {
		return DraftTicket{}, ErrRevisionConflict
	}
	if _, err = checkDraftTarget(tx, r, now); err != nil {
		return DraftTicket{}, err
	}
	var bits [32]byte
	if _, err = rand.Read(bits[:]); err != nil {
		return DraftTicket{}, err
	}
	ticket := DraftTicket{ID: "ticket_" + model.NewRequestID(), Token: hex.EncodeToString(bits[:]), DraftID: r.ID, ExpiresAt: r.ExpiresAt, Revision: r.Revision + 1}
	ticket.SummaryHash = draftSummary(r, ticket.Revision)
	res, err := tx.Exec(`UPDATE agent_draft SET state='awaiting_confirmation',revision=?,ticket_id=?,ticket_token_hash=?,ticket_summary_hash=?,ticket_issued_at=?,ticket_revision=? WHERE draft_id=? AND state='proposed' AND revision=?`, ticket.Revision, ticket.ID, hashText(ticket.Token), ticket.SummaryHash, nowText(now), ticket.Revision, r.ID, r.Revision)
	if err = draftUpdated(res, err); err != nil {
		return DraftTicket{}, err
	}
	if err = tx.Commit(); err != nil {
		return DraftTicket{}, err
	}
	s.bumpWriteEpochLocked()
	return ticket, nil
}

func draftSummary(r draftRecord, revision int) string {
	return digestJSON([]any{r.ID, r.ToolName, r.Actor, r.Payload, r.TargetKind, r.targetHash, revision, r.ExpiresAt, "C"})
}

func draftUpdated(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrRevisionConflict
	}
	return nil
}

// CommitDraft requires a local confirmation capability. Consumed tickets can
// retrieve their original receipt, but only with the same proof and revision.
func (s *Store) CommitDraft(draftID string, ticket DraftTicket, expectedRevision int) (DraftReceipt, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return DraftReceipt{}, err
	}
	defer tx.Rollback()
	r, err := draftByID(tx, draftID)
	if err != nil {
		return DraftReceipt{}, err
	}
	if r.State == DraftProposed {
		return DraftReceipt{}, ErrDraftTicket
	}
	if r.State == DraftRejected {
		return DraftReceipt{}, ErrDraftState
	}
	if r.State == DraftExpired {
		return DraftReceipt{}, ErrDraftExpired
	}
	if !validDraftTicket(r, ticket) {
		return DraftReceipt{}, ErrDraftTicket
	}
	if expectedRevision != r.ticketRevision || draftSummary(r, expectedRevision) != r.summaryHash {
		return DraftReceipt{}, ErrRevisionConflict
	}
	if r.State == DraftApplied {
		var receipt DraftReceipt
		if err = json.Unmarshal([]byte(r.receipt), &receipt); err != nil {
			return DraftReceipt{}, err
		}
		return receipt, nil
	}
	if r.State != DraftAwaiting {
		return DraftReceipt{}, ErrDraftState
	}
	if r.Revision != expectedRevision {
		return DraftReceipt{}, ErrRevisionConflict
	}
	now := s.now()
	if err = s.checkDraftDeadline(tx, r, now); err != nil {
		return DraftReceipt{}, err
	}
	input, err := checkDraftTarget(tx, r, now)
	if err != nil {
		return DraftReceipt{}, err
	}
	receipt, err := applyLedgerDraft(tx, r, input, now)
	if err != nil {
		return DraftReceipt{}, err
	}
	raw, err := json.Marshal(receipt)
	if err != nil {
		return DraftReceipt{}, err
	}
	res, err := tx.Exec(`UPDATE agent_draft SET state='applied',revision=revision+1,applied_at=?,audit_id=?,receipt_json=? WHERE draft_id=? AND state='awaiting_confirmation' AND revision=?`, nowText(now), receipt.AuditID, string(raw), r.ID, expectedRevision)
	if err = draftUpdated(res, err); err != nil {
		return DraftReceipt{}, err
	}
	if err = tx.Commit(); err != nil {
		return DraftReceipt{}, err
	}
	s.bumpWriteEpochLocked()
	return receipt, nil
}

func validDraftTicket(r draftRecord, t DraftTicket) bool {
	return r.ticketID != "" && r.ticketID == t.ID && (t.DraftID == "" || t.DraftID == r.ID) &&
		(t.SummaryHash == "" || t.SummaryHash == r.summaryHash) && len(t.Token) == 64 &&
		subtle.ConstantTimeCompare([]byte(r.tokenHash), []byte(hashText(t.Token))) == 1
}

// RejectDraft is a trusted local cancellation requiring the displayed revision.
func (s *Store) RejectDraft(id string, revision int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	r, err := draftByID(tx, id)
	if err != nil {
		return err
	}
	if r.State != DraftProposed && r.State != DraftAwaiting {
		return ErrDraftState
	}
	if err = s.checkDraftDeadline(tx, r, s.now()); err != nil {
		return err
	}
	if revision != r.Revision {
		return ErrRevisionConflict
	}
	res, err := tx.Exec(`UPDATE agent_draft SET state='rejected',revision=revision+1 WHERE draft_id=? AND revision=?`, id, revision)
	if err = draftUpdated(res, err); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.bumpWriteEpochLocked()
	return nil
}

func (s *Store) checkDraftDeadline(tx *sql.Tx, r draftRecord, now time.Time) error {
	if r.State == DraftExpired {
		return ErrDraftExpired
	}
	if !deadlinePassed(r, now) {
		return nil
	}
	if err := expireDraft(tx, r); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.bumpWriteEpochLocked()
	return ErrDraftExpired
}

func deadlinePassed(r draftRecord, now time.Time) bool {
	return (r.State == DraftProposed || r.State == DraftAwaiting) && now.UnixMilli() >= r.deadline
}

func expireDraft(tx *sql.Tx, r draftRecord) error {
	res, err := tx.Exec(`UPDATE agent_draft SET state='expired',revision=revision+1 WHERE draft_id=? AND revision=?`, r.ID, r.Revision)
	return draftUpdated(res, err)
}

// ExpireDrafts marks overdue proposals and unconsumed tickets terminal. It
// never updates ledger, review, audit or already-applied history.
func (s *Store) ExpireDrafts() (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.expireDrafts(context.Background())
}
func (s *Store) expireDrafts(ctx context.Context) (int, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE agent_draft SET state='expired',revision=revision+1 WHERE state IN ('proposed','awaiting_confirmation') AND expires_at_ms<=?`, s.now().UnixMilli())
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, err
	}
	if n > 0 {
		s.bumpWriteEpochLocked()
	}
	return int(n), nil
}
