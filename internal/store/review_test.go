package store

import (
	"errors"
	"reflect"
	"testing"
	"time"
)

func TestReviewQueueFivePendingReasons(t *testing.T) {
	s := testStore(t)
	importCSV(t, s, jobCSVHeader+"2026-11-20,5.00,match,,expense\n")
	content := jobCSVHeader + "2026-11-20,1.00,no-evidence,acct_jobs,expense\n2026-11-20,-2.00,inferred,acct_jobs,\n2026-11-20,-3.00,sign-conflict,acct_jobs,expense\n2026-11-20,4.00,bad-mapping,,expense\n2026-11-20,5.00,match,acct_jobs,expense\n"
	i := NewImporter(s)
	j := beginCSVJob(t, i, content)
	p, err := i.Parse(j.ID, content, ImportMapping{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = i.Commit(p.PreviewID, "five-reasons"); err != nil {
		t.Fatal(err)
	}
	rows, err := s.db.Query(`SELECT e.merchant_name,r.pending_reason FROM review_queue r JOIN ledger_entries e ON e.entry_id=r.draft_id WHERE r.import_job_id=? AND r.status='pending' AND r.pending_reason=e.pending_reason`, j.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	got := map[string]string{}
	for rows.Next() {
		var merchant, reason string
		if err = rows.Scan(&merchant, &reason); err != nil {
			t.Fatal(err)
		}
		got[merchant] = reason
	}
	if err = rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"no-evidence": "missing_evidence", "inferred": "amount_inferred", "sign-conflict": "source_conflict", "bad-mapping": "invalid_mapping", "match": "duplicate_candidate"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("reasons=%v", got)
	}
	t.Log("REVIEW_REASONS_OK missing_evidence amount_inferred source_conflict duplicate_candidate invalid_mapping")
}

func reviewPending(t *testing.T, s *Store, n int) ReviewCommand {
	t.Helper()
	r := importCSV(t, s, csvLines(n, 0))
	cmd := ReviewCommand{ActorID: "local-user", Entrypoint: "native", Action: ReviewApprove, Reason: "reviewed"}
	for _, id := range r.EntryIDs {
		cmd.Items = append(cmd.Items, ReviewItem{ReviewID: "review_" + id, ExpectedRevision: 1})
	}
	return cmd
}

func issue(t *testing.T, s *Store, cmd ReviewCommand) ReviewTicket {
	t.Helper()
	ticket, err := s.IssueReviewTicket(cmd)
	if err != nil {
		t.Fatal(err)
	}
	return ticket
}

func TestReviewConfirmationBatchRollsBackAndAudits(t *testing.T) {
	s := testStore(t)
	cmd := reviewPending(t, s, 10)
	if _, err := s.CommitReview(cmd, issue(t, s, cmd), "approve-all"); err != nil {
		t.Fatal(err)
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='pending'`, 10)
	cmd.Action = ReviewConfirm
	cmd.Reason = "evidence verified"
	for k := range cmd.Items {
		cmd.Items[k].ExpectedRevision = 2
	}
	ticket := issue(t, s, cmd)
	execSQL(t, s.db, `CREATE TRIGGER fail_review_seventh BEFORE INSERT ON audit_events WHEN NEW.action='review.confirm' AND NEW.resource_refs=(SELECT json_array(draft_id) FROM review_queue WHERE review_id='`+cmd.Items[6].ReviewID+`') BEGIN SELECT RAISE(ABORT,'audit failure seven'); END;`)
	if _, err := s.CommitReview(cmd, ticket, "confirm-all"); err == nil {
		t.Fatal("batch succeeded despite row seven failure")
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries e JOIN ledger_entry_metadata m USING(entry_id) WHERE e.status='pending' AND e.confirmed_at IS NULL AND m.revision=2`, 10)
	checkCount(t, s, `SELECT count(*) FROM review_queue WHERE status='approved' AND revision=2`, 10)
	checkCount(t, s, `SELECT count(*) FROM audit_events WHERE action='review.confirm'`, 0)
	checkCount(t, s, `SELECT count(*) FROM review_ticket WHERE consumed_at IS NULL`, 1)
	checkCount(t, s, `SELECT count(*) FROM review_receipt`, 1)
	execSQL(t, s.db, `DROP TRIGGER fail_review_seventh`)
	receipt, err := s.CommitReview(cmd, ticket, "confirm-all")
	if err != nil || len(receipt.DraftIDs) != 10 {
		t.Fatalf("receipt=%+v %v", receipt, err)
	}
	again, err := s.CommitReview(cmd, ticket, "confirm-all")
	if err != nil || !reflect.DeepEqual(receipt, again) {
		t.Fatalf("replay=%+v %v", again, err)
	}
	cmd.Reason = "different input"
	if _, err = s.CommitReview(cmd, ticket, "confirm-all"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("key reuse=%v", err)
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries e JOIN ledger_entry_metadata m USING(entry_id) WHERE e.status='confirmed' AND e.pending_reason IS NULL AND e.confirmed_at IS NOT NULL AND m.revision=3`, 10)
	checkCount(t, s, `SELECT count(*) FROM audit_events a JOIN review_audit_detail d USING(audit_id) WHERE a.action='review.confirm' AND a.before_hash IS NOT NULL AND a.after_hash IS NOT NULL AND a.prev_event_hash IS NOT NULL AND a.expected_revision=2 AND json_extract(d.detail,'$.Reason')='evidence verified'`, 10)
	checkCount(t, s, `SELECT count(*) FROM review_queue WHERE status='confirmed' AND revision=3`, 10)
	t.Log("REVIEW_ATOMIC_OK row7_audit_failed=true previous6_rolled_back=true AUDITED_OK confirmed=10 audits=10 replay_no_extra_revision=true")
}

func TestReviewReclassifyExcludeRevisionAndExpiry(t *testing.T) {
	s := testStore(t)
	cmd := reviewPending(t, s, 1)
	cmd.Action = ReviewConfirm
	if _, err := s.IssueReviewTicket(cmd); !errors.Is(err, ErrReviewTicket) {
		t.Fatalf("confirm before approval=%v", err)
	}
	cmd.Action = ReviewReclassify
	cmd.CategoryID = strp("cat_unknown")
	if _, err := s.IssueReviewTicket(cmd); !errors.Is(err, ErrReviewNotFound) {
		t.Fatalf("unknown category=%v", err)
	}
	cmd.CategoryID = strp("cat_food")
	ticket := issue(t, s, cmd)
	if _, err := s.CommitReview(cmd, ticket, "classify"); err != nil {
		t.Fatal(err)
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='pending' AND category_id='cat_food'`, 1)
	if _, err := s.IssueReviewTicket(cmd); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("stale rev=%v", err)
	}
	cmd.CategoryID = nil
	cmd.Items[0].ExpectedRevision = 2
	cmd.Action = ReviewExclude
	cmd.Reason = "duplicate"
	ticket = issue(t, s, cmd)
	s.now = func() time.Time { return testAsOf.Add(11 * time.Minute) }
	if _, err := s.CommitReview(cmd, ticket, "expiry"); !errors.Is(err, ErrReviewTicket) {
		t.Fatalf("expired ticket=%v", err)
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='pending'`, 1)
	ticket = issue(t, s, cmd)
	cmd.ActorID = "not-the-ticket-actor"
	if _, err := s.CommitReview(cmd, ticket, "wrong-actor"); !errors.Is(err, ErrReviewTicket) {
		t.Fatalf("wrong actor=%v", err)
	}
	cmd.ActorID = "local-user"
	if _, err := s.CommitReview(cmd, ticket, "exclude"); err != nil {
		t.Fatal(err)
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='excluded' AND excluded_reason='duplicate' AND pending_reason IS NULL`, 1)
	checkCount(t, s, `SELECT count(*) FROM audit_events WHERE action IN ('review.exclude','review.reclassify')`, 2)
}

func TestReviewExpiryAndDuplicateEvidence(t *testing.T) {
	s := testStore(t)
	i := NewImporter(s)
	i.ConfigureSource("src_evidence")
	const prefix = "date,amount,merchant,external_ref,note\n2026-11-20,3.00,merchant,ref,"
	for _, note := range []string{"one", "two", "two"} {
		p, err := i.PreviewCSV(prefix + note + "\n")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = i.CommitImport(p); err != nil {
			t.Fatal(err)
		}
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries`, 1)
	checkCount(t, s, `SELECT count(*) FROM review_queue WHERE revision=2 AND json_array_length(evidence_refs)=2`, 1)
	checkCount(t, s, `SELECT count(*) FROM audit_events WHERE action='review.append_evidence'`, 1)
	s.now = func() time.Time { return testAsOf.AddDate(0, 0, 30) }
	if n, err := s.ExpireReviews(); err != nil || n != 1 {
		t.Fatalf("expiry=%d: %v", n, err)
	}
	if n, err := s.ExpireReviews(); err != nil || n != 0 {
		t.Fatalf("expiry replay=%d: %v", n, err)
	}
	checkCount(t, s, `SELECT count(*) FROM review_queue WHERE status='expired' AND revision=3`, 1)
	checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='pending'`, 1)
	checkCount(t, s, `SELECT count(*) FROM audit_events WHERE action='review.expire'`, 1)
}

func TestReviewLegacyCSVExplicitConfirmationIsAudited(t *testing.T) {
	s := testStore(t)
	r := importCSV(t, s, "date,amount,merchant,status\n2026-11-20,88.00,legacy,confirmed\n")
	if r.Imported != 1 {
		t.Fatalf("legacy result=%+v", r)
	}
	checkCount(t, s, `SELECT count(*) FROM audit_events a JOIN ledger_entries e ON json_extract(a.resource_refs,'$[0]')=e.entry_id WHERE e.status='confirmed' AND a.action='import.confirm'`, 1)
}
