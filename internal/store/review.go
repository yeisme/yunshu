package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

var (
	ErrRevisionConflict = errors.New("YUNSHU_REVISION_CONFLICT")
	ErrReviewTicket     = errors.New("YUNSHU_CONFIRMATION_REQUIRED")
	ErrReviewNotFound   = errors.New("YUNSHU_NOT_FOUND")
)

func enqueueReview(tx *sql.Tx, job string, e model.LedgerEntry, now string) error {
	_, err := tx.Exec(`INSERT INTO review_queue(review_id,draft_id,import_job_id,pending_reason,status,evidence_refs,revision,created_at,updated_at)
 VALUES(?,?,nullif(?,''),?,'pending',json_array(?),?,?,?)`, "review_"+e.EntryID, e.EntryID, job, nullable(e.PendingReason), e.LineageID, max(e.Revision, 1), now, now)
	return err
}

// A same-source external reference reuses the pending draft. Attach the new
// immutable lineage once and invalidate any ticket that saw the old evidence.
func appendDuplicateEvidence(tx *sql.Tx, entry model.LedgerEntry, jobID, now string) error {
	var reviewID string
	err := tx.QueryRow(`SELECT r.review_id FROM review_queue r JOIN ledger_entries e ON e.entry_id=r.draft_id
WHERE e.source_id=(SELECT source_id FROM lineage_records WHERE lineage_id=?) AND e.external_ref=?
AND e.status='pending' AND r.status IN ('pending','approved')
AND NOT EXISTS (SELECT 1 FROM json_each(r.evidence_refs) WHERE value=?)`, entry.LineageID, nullable(entry.ExternalRef), entry.LineageID).Scan(&reviewID)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	before, err := reviewRow(tx, reviewID)
	if err != nil {
		return err
	}
	if before.Revision != before.QueueRevision {
		return ErrRevisionConflict
	}
	if _, err = tx.Exec(`UPDATE ledger_entry_metadata SET revision=revision+1 WHERE entry_id=?`, before.DraftID); err != nil {
		return err
	}
	if _, err = tx.Exec(`UPDATE review_queue SET evidence_refs=json_insert(evidence_refs,'$[#]',?),status='pending',revision=revision+1,updated_at=? WHERE review_id=?`, entry.LineageID, now, reviewID); err != nil {
		return err
	}
	after, err := reviewRow(tx, reviewID)
	if err != nil {
		return err
	}
	return appendAudit(tx, auditEvent{trace: jobID, actor: "import_pipeline", actorType: "system", entrypoint: "import", action: "review.append_evidence", resource: before.DraftID, evidence: entry.LineageID, before: digestJSON(before), after: digestJSON(after), revision: before.Revision, at: now})
}

type auditEvent struct {
	id                                                                                 string // Optional caller-assigned ID for a receipt in the same transaction.
	trace, actor, actorType, entrypoint, action, resource, evidence, before, after, at string
	revision                                                                           int
	key                                                                                string
	detail                                                                             any
	evidenceRefs                                                                       string
}

func appendAudit(tx *sql.Tx, a auditEvent) error {
	var prev string
	if err := tx.QueryRow(`SELECT coalesce((SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1),'')`).Scan(&prev); err != nil {
		return err
	}
	id := a.id
	if id == "" {
		id = "aud_" + model.NewRequestID()
	}
	refs, _ := json.Marshal([]string{a.resource})
	evidence, _ := json.Marshal([]string{a.evidence})
	if a.evidenceRefs != "" {
		evidence = []byte(a.evidenceRefs)
	}
	detail, err := json.Marshal(a.detail)
	if err != nil {
		return err
	}
	eventHash := digestJSON([]any{id, prev, a.trace, a.actor, a.actorType, a.entrypoint, a.action, string(refs), string(evidence), a.before, a.after, a.revision, a.key, a.at, string(detail)})
	_, err = tx.Exec(`INSERT INTO audit_events(audit_id,trace_id,actor_id,actor_type,entrypoint,action,permission_used,resource_refs,evidence_refs,idempotency_key,expected_revision,before_hash,after_hash,prev_event_hash,event_hash,occurred_at)
 VALUES(?,?,?,?,?,?,'C',?,?,nullif(?,''),nullif(?,0),nullif(?,''),nullif(?,''),nullif(?,''),?,?)`, id, a.trace, a.actor, a.actorType, a.entrypoint, a.action, string(refs), string(evidence), a.key, a.revision, a.before, a.after, prev, eventHash, a.at)
	if err != nil || a.detail == nil {
		return err
	}
	_, err = tx.Exec(`INSERT INTO review_audit_detail VALUES(?,?)`, id, string(detail))
	return err
}

func jobAudit(tx *sql.Tx, job, state, now string) error {
	return appendAudit(tx, auditEvent{trace: job, actor: "import_pipeline", actorType: "system", entrypoint: "import", action: "import." + state, resource: job, evidence: job, at: now})
}

const (
	ReviewApprove    = "approve"
	ReviewConfirm    = "confirm"
	ReviewExclude    = "exclude"
	ReviewReclassify = "reclassify"
)

type ReviewItem struct {
	ReviewID         string
	ExpectedRevision int
}

// PendingReviewIDs returns the durable review tickets for imported drafts.
// It is intentionally read-only; callers still need IssueReviewTicket and
// CommitReview to perform an authenticated, audited state transition.
func (s *Store) PendingReviewIDs() ([]ReviewItem, error) {
	rows, err := s.db.Query(`SELECT review_id,revision FROM review_queue WHERE status='pending' ORDER BY created_at,review_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []ReviewItem{}
	for rows.Next() {
		var item ReviewItem
		if err := rows.Scan(&item.ReviewID, &item.ExpectedRevision); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

type ReviewCommand struct {
	ActorID, Entrypoint, Action, Reason string
	Items                               []ReviewItem
	CategoryID                          *string
}

type ReviewTicket struct{ ID, Token, SummaryHash, ExpiresAt string }
type ReviewReceipt struct {
	ID, TicketID string
	DraftIDs     []string
}

type reviewSnapshot struct {
	DraftID, JobID, Status, QueueStatus, Evidence, CreatedAt       string
	Reason, AssignedTo, OccurredAt, Currency, Direction, AccountID string
	Merchant, ConfirmedAt, ExcludedReason                          *string
	EvidenceJSON                                                   string
	Minor                                                          int64
	Revision, QueueRevision                                        int
	Category                                                       *string
}

func reviewRow(q queryer, id string) (reviewSnapshot, error) {
	var snap reviewSnapshot
	err := q.QueryRow(`SELECT r.draft_id,coalesce(r.import_job_id,''),e.status,r.status,e.lineage_id,r.created_at,r.pending_reason,coalesce(r.assigned_to,''),e.occurred_at,e.currency,e.direction,e.account_id,e.merchant_name,e.amount_minor,m.revision,r.revision,e.category_id,e.confirmed_at,e.excluded_reason,r.evidence_refs
 FROM review_queue r JOIN ledger_entries e ON e.entry_id=r.draft_id JOIN ledger_entry_metadata m ON m.entry_id=e.entry_id WHERE r.review_id=?`, id).Scan(&snap.DraftID, &snap.JobID, &snap.Status, &snap.QueueStatus, &snap.Evidence, &snap.CreatedAt, &snap.Reason, &snap.AssignedTo, &snap.OccurredAt, &snap.Currency, &snap.Direction, &snap.AccountID, &snap.Merchant, &snap.Minor, &snap.Revision, &snap.QueueRevision, &snap.Category, &snap.ConfirmedAt, &snap.ExcludedReason, &snap.EvidenceJSON)
	if err == sql.ErrNoRows {
		return snap, ErrReviewNotFound
	}
	return snap, err
}

func validateReview(c ReviewCommand) error {
	if strings.TrimSpace(c.ActorID) == "" || strings.TrimSpace(c.Reason) == "" || len(c.Items) == 0 || len(c.Items) > 100 {
		return errors.New("YUNSHU_INVALID_ARGUMENT: actor, reason and 1..100 items required")
	}
	switch c.Entrypoint {
	case "native", "webview", "cli", "mcp":
	default:
		return errors.New("YUNSHU_INVALID_ARGUMENT: unsupported entrypoint")
	}
	switch c.Action {
	case ReviewApprove, ReviewConfirm, ReviewReclassify:
	case ReviewExclude:
		switch c.Reason {
		case "duplicate", "not_personal", "user_excluded", "reversed":
		default:
			return errors.New("YUNSHU_INVALID_ARGUMENT: invalid exclusion reason")
		}
	default:
		return errors.New("YUNSHU_INVALID_ARGUMENT: invalid review action")
	}
	if c.CategoryID != nil && c.Action != ReviewReclassify {
		return errors.New("YUNSHU_INVALID_ARGUMENT: category requires reclassify")
	}
	seen := map[string]bool{}
	for _, it := range c.Items {
		if it.ReviewID == "" || seen[it.ReviewID] || it.ExpectedRevision < 1 {
			return errors.New("YUNSHU_INVALID_ARGUMENT: duplicate or invalid review item")
		}
		seen[it.ReviewID] = true
	}
	return nil
}

func reviewSummary(q queryer, c ReviewCommand, now time.Time) ([]reviewSnapshot, error) {
	if c.CategoryID != nil {
		var found bool
		if err := q.QueryRow(`SELECT EXISTS(SELECT 1 FROM category WHERE category_id=? AND status='active')`, *c.CategoryID).Scan(&found); err != nil {
			return nil, err
		}
		if !found {
			return nil, ErrReviewNotFound
		}
	}
	snapshots := make([]reviewSnapshot, 0, len(c.Items))
	for _, it := range c.Items {
		snap, err := reviewRow(q, it.ReviewID)
		if err != nil {
			return nil, err
		}
		if snap.Revision != it.ExpectedRevision || snap.QueueRevision != it.ExpectedRevision || snap.Status != "pending" || (snap.QueueStatus != "pending" && snap.QueueStatus != "approved") || (c.Action == ReviewApprove && snap.QueueStatus != "pending") {
			return nil, ErrRevisionConflict
		}
		if snap.AssignedTo != "" && snap.AssignedTo != c.ActorID {
			return nil, errors.New("YUNSHU_PERMISSION_DENIED")
		}
		if c.Action == ReviewConfirm && snap.QueueStatus != "approved" {
			return nil, ErrReviewTicket
		}
		created, err := reviewCreatedAt(snap.CreatedAt)
		if err != nil || !now.Before(created.AddDate(0, 0, 30)) {
			return nil, ErrReviewTicket
		}
		snapshots = append(snapshots, snap)
	}
	return snapshots, nil
}

// ExpireReviews closes due review items without deleting ledger entries. The
// ledger remains pending and its revision invalidates any outstanding ticket.
func (s *Store) ExpireReviews() (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	rows, err := tx.Query(`SELECT review_id,created_at FROM review_queue WHERE status IN ('pending','approved') ORDER BY review_id`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	now := s.now()
	var due []string
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			return 0, err
		}
		created, err := reviewCreatedAt(raw)
		if err != nil {
			return 0, err
		}
		if !now.Before(created.AddDate(0, 0, 30)) {
			due = append(due, id)
		}
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	for _, id := range due {
		if err := expireReview(tx, id, nowText(now)); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	if len(due) > 0 {
		s.bumpWriteEpochLocked()
	}
	return len(due), nil
}

func expireReview(tx *sql.Tx, id, stamp string) error {
	before, err := reviewRow(tx, id)
	if err != nil {
		return err
	}
	if before.Status != "pending" || before.Revision != before.QueueRevision {
		return ErrRevisionConflict
	}
	if _, err = tx.Exec(`UPDATE ledger_entry_metadata SET revision=revision+1 WHERE entry_id=?`, before.DraftID); err != nil {
		return err
	}
	if _, err = tx.Exec(`UPDATE review_queue SET status='expired',revision=revision+1,updated_at=? WHERE review_id=?`, stamp, id); err != nil {
		return err
	}
	after, err := reviewRow(tx, id)
	if err != nil {
		return err
	}
	return appendAudit(tx, auditEvent{trace: id, actor: "review_expiry", actorType: "system", entrypoint: "scheduler", action: "review.expire", resource: before.DraftID, evidenceRefs: before.EvidenceJSON, before: digestJSON(before), after: digestJSON(after), revision: before.Revision, at: stamp})
}

func reviewCreatedAt(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t, nil
	}
	return time.ParseInLocation(time.DateOnly, raw, model.Shanghai)
}

func reviewSummaryHash(c ReviewCommand, ss []reviewSnapshot) string {
	return digestJSON(struct {
		Command  ReviewCommand
		Snapshot []reviewSnapshot
	}{c, ss})
}

// IssueReviewTicket is a trusted local service boundary. Callers must authorize
// the actor before issuing a ticket; no Web/MCP binding is added by this slice.
func (s *Store) IssueReviewTicket(c ReviewCommand) (ReviewTicket, error) {
	if err := validateReview(c); err != nil {
		return ReviewTicket{}, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return ReviewTicket{}, err
	}
	defer tx.Rollback()
	now := s.now()
	ss, err := reviewSummary(tx, c, now)
	if err != nil {
		return ReviewTicket{}, err
	}
	var bits [32]byte
	if _, err = rand.Read(bits[:]); err != nil {
		return ReviewTicket{}, err
	}
	ticket := ReviewTicket{ID: "ticket_" + model.NewRequestID(), Token: hex.EncodeToString(bits[:]), SummaryHash: reviewSummaryHash(c, ss), ExpiresAt: nowText(now.Add(10 * time.Minute))}
	raw, err := json.Marshal(c)
	if err != nil {
		return ReviewTicket{}, err
	}
	if _, err = tx.Exec(`INSERT INTO review_ticket(ticket_id,token_hash,command,summary_hash,issued_at,expires_at) VALUES(?,?,?,?,?,?)`, ticket.ID, hashText(ticket.Token), string(raw), ticket.SummaryHash, nowText(now), ticket.ExpiresAt); err != nil {
		return ReviewTicket{}, err
	}
	return ticket, tx.Commit()
}

// CommitReview consumes a fixed ticket snapshot in one transaction. The exact
// same command/key can replay its receipt even after ticket expiry/consumption.
func (s *Store) CommitReview(c ReviewCommand, ticket ReviewTicket, key string) (ReviewReceipt, error) {
	if err := validateReview(c); err != nil {
		return ReviewReceipt{}, err
	}
	if strings.TrimSpace(key) == "" {
		return ReviewReceipt{}, errors.New("YUNSHU_INVALID_ARGUMENT: idempotency key required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return ReviewReceipt{}, err
	}
	defer tx.Rollback()
	var stored, summary, expires string
	var consumed sql.NullString
	if err = tx.QueryRow(`SELECT command,summary_hash,expires_at,consumed_at FROM review_ticket WHERE ticket_id=? AND token_hash=?`, ticket.ID, hashText(ticket.Token)).Scan(&stored, &summary, &expires, &consumed); err == sql.ErrNoRows {
		return ReviewReceipt{}, ErrReviewTicket
	} else if err != nil {
		return ReviewReceipt{}, err
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return ReviewReceipt{}, err
	}
	input := digestJSON([]string{ticket.ID, ticket.SummaryHash, string(raw)})
	var oldInput string
	var receipt ReviewReceipt
	err = tx.QueryRow(`SELECT input_hash FROM review_receipt WHERE idempotency_key=?`, key).Scan(&oldInput)
	if err == nil {
		if input != oldInput {
			return receipt, ErrIdempotencyConflict
		}
		err = readJSON(tx.QueryRow(`SELECT receipt FROM review_receipt WHERE idempotency_key=?`, key), &receipt)
		if err != nil {
			return receipt, err
		}
		return receipt, tx.Commit()
	}
	if err != sql.ErrNoRows {
		return receipt, err
	}
	now := s.now()
	deadline, err := time.Parse(time.RFC3339, expires)
	if err != nil || !now.Before(deadline) || consumed.Valid || string(raw) != stored || summary != ticket.SummaryHash {
		return receipt, ErrReviewTicket
	}
	ss, err := reviewSummary(tx, c, now)
	if err != nil {
		return receipt, err
	}
	if reviewSummaryHash(c, ss) != summary {
		return receipt, ErrRevisionConflict
	}
	receipt.ID = "receipt_" + model.NewRequestID()
	receipt.TicketID = ticket.ID
	stamp := now.In(model.Shanghai).Format(time.RFC3339Nano)
	for n, it := range c.Items {
		if err = applyReview(tx, c, it, ss[n], receipt.ID, ticket.ID, key, stamp); err != nil {
			return ReviewReceipt{}, err
		}
		receipt.DraftIDs = append(receipt.DraftIDs, ss[n].DraftID)
	}
	saved, err := json.Marshal(receipt)
	if err != nil {
		return ReviewReceipt{}, err
	}
	if _, err = tx.Exec(`INSERT INTO review_receipt VALUES(?,?,?,?)`, key, ticket.ID, input, string(saved)); err != nil {
		return ReviewReceipt{}, err
	}
	if _, err = tx.Exec(`UPDATE review_ticket SET consumed_at=? WHERE ticket_id=?`, stamp, ticket.ID); err != nil {
		return ReviewReceipt{}, err
	}
	if err = tx.Commit(); err != nil {
		return ReviewReceipt{}, err
	}
	s.bumpWriteEpochLocked()
	return receipt, nil
}

func applyReview(tx *sql.Tx, c ReviewCommand, it ReviewItem, before reviewSnapshot, receipt, ticket, key, now string) error {
	var err error
	queueStatus := before.QueueStatus
	switch c.Action {
	case ReviewApprove:
		queueStatus = "approved"
	case ReviewConfirm:
		queueStatus = "confirmed"
		_, err = tx.Exec(`UPDATE ledger_entries SET status='confirmed',pending_reason=NULL,confirmed_at=? WHERE entry_id=?`, now, before.DraftID)
	case ReviewExclude:
		queueStatus = "rejected"
		_, err = tx.Exec(`UPDATE ledger_entries SET status='excluded',pending_reason=NULL,excluded_reason=? WHERE entry_id=?`, c.Reason, before.DraftID)
	case ReviewReclassify:
		queueStatus = "pending"
		_, err = tx.Exec(`UPDATE ledger_entries SET category_id=? WHERE entry_id=?`, nullable(c.CategoryID), before.DraftID)
	}
	if err != nil {
		return err
	}
	if _, err = tx.Exec(`UPDATE ledger_entry_metadata SET revision=revision+1 WHERE entry_id=? AND revision=?`, before.DraftID, it.ExpectedRevision); err != nil {
		return err
	}
	if _, err = tx.Exec(`UPDATE review_queue SET status=?,revision=revision+1,updated_at=? WHERE review_id=? AND revision=?`, queueStatus, now, it.ReviewID, it.ExpectedRevision); err != nil {
		return err
	}
	after, err := reviewRow(tx, it.ReviewID)
	if err != nil {
		return err
	}
	if after.Revision != it.ExpectedRevision+1 || after.QueueRevision != it.ExpectedRevision+1 {
		return ErrRevisionConflict
	}
	// Counts represent the frozen import receipt, not subsequent review actions.
	detail := struct {
		TicketID, ReceiptID, Reason, CommandKey string
		CategoryBefore, CategoryAfter           *string
		DraftID                                 string
	}{ticket, receipt, c.Reason, key, before.Category, after.Category, before.DraftID}
	return appendAudit(tx, auditEvent{trace: receipt, actor: c.ActorID, actorType: "user", entrypoint: c.Entrypoint, action: "review." + c.Action, resource: before.DraftID, evidenceRefs: before.EvidenceJSON, before: digestJSON(before), after: digestJSON(after), at: now, revision: it.ExpectedRevision, key: hashText(fmt.Sprintf("%s:%s", receipt, it.ReviewID)), detail: detail})
}
