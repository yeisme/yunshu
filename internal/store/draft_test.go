package store

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"yunshu/internal/ledger"
)

var proposer = DraftActor{Type: "agent", ID: "agent_test", Entrypoint: "mcp", Permission: "D"}

const proposal = `{"occurred_at":"2026-11-20T21:00:00Z","currency":"CNY","amount_minor":1299,"direction":"expense","account_id":"acct_agent_test","category_id":"cat_food","merchant":"fixture","source_ref":"receipt:fixture"}`

func draftFixture(t *testing.T) *Store {
	t.Helper()
	s := testStore(t)
	execSQL(t, s.db, `INSERT INTO account(account_id,name,account_type,currency,status) VALUES('acct_agent_test','Agent Draft fixture','cash','CNY','active')`)
	return s
}

func propose(t *testing.T, s *Store, payload string) Draft {
	t.Helper()
	d, err := s.ProposeDraft(ledgerDraftTool, json.RawMessage(payload), proposer)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func issueAgentDraft(t *testing.T, s *Store, d Draft) DraftTicket {
	t.Helper()
	ticket, err := s.IssueDraftTicket(d.ID, d.Revision)
	if err != nil {
		t.Fatal(err)
	}
	return ticket
}

func confirmDraft(t *testing.T, s *Store, ticket DraftTicket) DraftReceipt {
	t.Helper()
	r, err := s.CommitDraft(ticket.DraftID, ticket, ticket.Revision)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func draftState(t *testing.T, s *Store, id, state string, revision int) {
	t.Helper()
	var got string
	var rev int
	err := s.db.QueryRow(`SELECT state,revision FROM agent_draft WHERE draft_id=?`, id).Scan(&got, &rev)
	if err != nil || got != state || rev != revision {
		t.Fatalf("draft=%s/%d want %s/%d: %v", got, rev, state, revision, err)
	}
}

func checkDraftNoWrites(t *testing.T, s *Store) {
	t.Helper()
	for _, q := range []string{`SELECT count(*) FROM ledger_entries`, `SELECT count(*) FROM ledger_entry_metadata`, `SELECT count(*) FROM lineage_records`, `SELECT count(*) FROM ledger_sources`, `SELECT count(*) FROM source`, `SELECT count(*) FROM audit_events`, `SELECT count(*) FROM agent_draft WHERE receipt_json IS NOT NULL OR audit_id IS NOT NULL OR applied_at IS NOT NULL`} {
		checkCount(t, s, q, 0)
	}
}

func TestDraftIdempotentReceiptSurvivesReopenAndExpiry(t *testing.T) {
	s := draftFixture(t)
	d := propose(t, s, proposal)
	same := propose(t, s, `{ "amount_minor":1299, "direction":"expense", "category_id":"cat_food", "occurred_at":"2026-11-21T05:00:00+08:00", "currency":"CNY", "account_id":"acct_agent_test", "merchant":"fixture", "source_ref":"receipt:fixture" }`)
	if d.ID != same.ID || d.IdempotencyKey != same.IdempotencyKey || !strings.HasPrefix(d.ID, "drf_") {
		t.Fatal("equivalent proposal created another draft")
	}
	checkDraftNoWrites(t, s)
	if e := ledger.TodayEnvelope(s, testAsOf); e.State != "empty" {
		t.Fatalf("unconfirmed draft was visible in Today: %+v", e)
	}
	ticket := issueAgentDraft(t, s, d)
	first := confirmDraft(t, s, ticket)
	draftState(t, s, d.ID, DraftApplied, 3)
	other, err := OpenStore(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	other.now = func() time.Time { return testAsOf.Add(2 * time.Hour) }
	second := confirmDraft(t, other, ticket)
	if first != second || first.ID == "" || first.AuditID == "" {
		t.Fatalf("receipts diverged: %+v %+v", first, second)
	}
	if _, err := other.CommitDraft(d.ID, DraftTicket{ID: ticket.ID}, ticket.Revision); !errors.Is(err, ErrDraftTicket) {
		t.Fatalf("replay without token: %v", err)
	}
	checkCount(t, s, `SELECT count(*) FROM audit_events`, 1)
	checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='confirmed' AND business_date='2026-11-21' AND amount_minor=1299`, 1)
	if e := ledger.TodayEnvelope(s, testAsOf); e.Data == nil || e.Data.Mtd.TotalMinor == nil || *e.Data.Mtd.TotalMinor != 1299 {
		t.Fatalf("confirmed row not visible in Today: %+v", e)
	}
	t.Log("DRAFT_IDEMPOTENT same_proposal=true same_receipt_after_reopen=true entries=1 audit_events=1")
}

func TestDraftRevisionConflict(t *testing.T) {
	s := draftFixture(t)
	d := propose(t, s, proposal)
	if _, err := s.IssueDraftTicket(d.ID, d.Revision+1); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("wrong displayed revision: %v", err)
	}
	ticket := issueAgentDraft(t, s, d)
	if _, err := s.CommitDraft(d.ID, ticket, ticket.Revision-1); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("stale draft revision: %v", err)
	}
	execSQL(t, s.db, `UPDATE account SET name='Changed after approval' WHERE account_id='acct_agent_test'`)
	if _, err := s.CommitDraft(d.ID, ticket, ticket.Revision); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("stale target snapshot: %v", err)
	}
	draftState(t, s, d.ID, DraftAwaiting, 2)
	checkDraftNoWrites(t, s)
	t.Log("DRAFT_REVISION_CONFLICT YUNSHU_REVISION_CONFLICT draft_revision=true target_snapshot=true")
}

func TestDraftInvalidAndCrossDraftTickets(t *testing.T) {
	s := draftFixture(t)
	d := propose(t, s, proposal)
	ticket := issueAgentDraft(t, s, d)
	other := propose(t, s, strings.Replace(proposal, "1299", "1300", 1))
	otherTicket := issueAgentDraft(t, s, other)
	tampered := ticket
	tampered.Token = strings.Repeat("0", 64)
	for _, bad := range []DraftTicket{{}, tampered, otherTicket} {
		if _, err := s.CommitDraft(d.ID, bad, ticket.Revision); !errors.Is(err, ErrDraftTicket) {
			t.Fatalf("invalid ticket accepted or wrong error: %v", err)
		}
	}
	var stored string
	if err := s.db.QueryRow(`SELECT ticket_token_hash FROM agent_draft WHERE draft_id=?`, d.ID).Scan(&stored); err != nil || stored != hashText(ticket.Token) || stored == ticket.Token {
		t.Fatalf("token storage invariant: %v", err)
	}
	checkDraftNoWrites(t, s)
	t.Log("DRAFT_TICKET_REQUIRED YUNSHU_CONFIRMATION_REQUIRED missing=true wrong_token=true cross_draft=true digest_only=true")
}

func TestDraftRejectsIllegalTransitions(t *testing.T) {
	s := draftFixture(t)
	d := propose(t, s, proposal)
	if _, err := s.CommitDraft(d.ID, DraftTicket{}, 1); !errors.Is(err, ErrDraftTicket) {
		t.Fatalf("proposed commit: %v", err)
	}
	if _, err := s.db.Exec(`UPDATE agent_draft SET state='applied',revision=2 WHERE draft_id=?`, d.ID); err == nil || !strings.Contains(err.Error(), ErrDraftState.Error()) {
		t.Fatalf("illegal SQL jump: %v", err)
	}
	ticket := issueAgentDraft(t, s, d)
	if _, err := s.IssueDraftTicket(d.ID); !errors.Is(err, ErrDraftState) {
		t.Fatalf("reissued a ticket: %v", err)
	}
	if err := s.RejectDraft(d.ID, ticket.Revision); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CommitDraft(d.ID, ticket, ticket.Revision); !errors.Is(err, ErrDraftState) {
		t.Fatalf("commit rejected draft: %v", err)
	}
	if _, err := s.IssueDraftTicket(d.ID); !errors.Is(err, ErrDraftState) {
		t.Fatalf("reopened rejected draft: %v", err)
	}
	draftState(t, s, d.ID, DraftRejected, 3)
	checkDraftNoWrites(t, s)
	t.Log("DRAFT_TRANSITION_REJECTED YUNSHU_INVALID_DRAFT_STATE direct_jump=true duplicate_issue=true terminal=true")
}

func TestDraftExpirySweepAndCommitDeadline(t *testing.T) {
	s := draftFixture(t)
	d := propose(t, s, proposal)
	ticket := issueAgentDraft(t, s, d)
	pending := propose(t, s, strings.Replace(proposal, "1299", "1399", 1))
	unswept := propose(t, s, strings.Replace(proposal, "1299", "1499", 1))
	unsweptTicket := issueAgentDraft(t, s, unswept)
	deadline, err := time.Parse(time.RFC3339Nano, d.ExpiresAt)
	if err != nil || deadline.Sub(testAsOf) != 30*time.Minute {
		t.Fatalf("wrong deadline: %s (%v)", d.ExpiresAt, err)
	}
	s.now = func() time.Time { return deadline } // deterministic boundary; no sleeping or bypassing frozen columns
	if _, err = s.CommitDraft(unswept.ID, unsweptTicket, unsweptTicket.Revision); !errors.Is(err, ErrDraftExpired) {
		t.Fatalf("unswept expiry: %v", err)
	}
	if n, err := s.ExpireDrafts(); err != nil || n != 2 {
		t.Fatalf("expiry count=%d: %v", n, err)
	}
	if n, err := s.ExpireDrafts(); err != nil || n != 0 {
		t.Fatalf("repeat expiry count=%d: %v", n, err)
	}
	if _, err = s.CommitDraft(d.ID, ticket, ticket.Revision); !errors.Is(err, ErrDraftExpired) {
		t.Fatalf("expired commit: %v", err)
	}
	draftState(t, s, d.ID, DraftExpired, 3)
	draftState(t, s, unswept.ID, DraftExpired, 3)
	draftState(t, s, pending.ID, DraftExpired, 2)
	checkDraftNoWrites(t, s)
	t.Log("DRAFT_EXPIRED ttl=30m swept=2 lazy_expired=1 replay_sweep=0 new_business_rows=0")
}

func TestDraftAuditInsertFailureRollsBackBusinessAndReceipt(t *testing.T) {
	s := draftFixture(t)
	d := propose(t, s, proposal)
	ticket := issueAgentDraft(t, s, d)
	// Observe the business write inside the actual commit connection/transaction
	// before injecting the audit failure. This excludes a failure before INSERT.
	execSQL(t, s.db, `CREATE TRIGGER fail_draft_audit BEFORE INSERT ON audit_events WHEN NEW.action='agent_draft.commit' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id=json_extract(NEW.resource_refs,'$[0]') AND status='confirmed')
 THEN RAISE(ABORT,'injected audit failure after ledger insert') ELSE RAISE(ABORT,'test setup: no business row') END; END;`)
	if _, err := s.CommitDraft(d.ID, ticket, ticket.Revision); err == nil || !strings.Contains(err.Error(), "injected audit failure after ledger insert") {
		t.Fatalf("wrong failure: %v", err)
	}
	checkDraftNoWrites(t, s)
	draftState(t, s, d.ID, DraftAwaiting, 2)
	execSQL(t, s.db, `DROP TRIGGER fail_draft_audit`)
	confirmDraft(t, s, ticket)
	checkCount(t, s, `SELECT count(*) FROM ledger_entries`, 1)
	checkCount(t, s, `SELECT count(*) FROM audit_events`, 1)
	t.Log("DRAFT_ATOMIC_ROLLBACK injected=after_ledger_insert ledger=0 metadata=0 lineage=0 sources=0 audit=0 receipt=none ticket_retry=success")
}

func TestDraftAuditFieldsAndHashChain(t *testing.T) {
	s := draftFixture(t)
	first := confirmDraft(t, s, issueAgentDraft(t, s, propose(t, s, proposal)))
	d := propose(t, s, strings.Replace(proposal, "1299", "1300", 1))
	ticket := issueAgentDraft(t, s, d)
	second := confirmDraft(t, s, ticket)
	var head, prior, actor, kind, permission, before, after, key, trace, point, refs, evidence, stamp string
	var revision int
	if err := s.db.QueryRow(`SELECT event_hash FROM audit_events WHERE audit_id=?`, first.AuditID).Scan(&head); err != nil {
		t.Fatal(err)
	}
	err := s.db.QueryRow(`SELECT prev_event_hash,actor_id,actor_type,permission_used,before_hash,after_hash,idempotency_key,trace_id,entrypoint,resource_refs,evidence_refs,occurred_at,expected_revision FROM audit_events WHERE audit_id=?`, second.AuditID).Scan(&prior, &actor, &kind, &permission, &before, &after, &key, &trace, &point, &refs, &evidence, &stamp, &revision)
	if err != nil || prior != head || actor != proposer.ID || kind != proposer.Type || permission != "C" || before != digestJSON(nil) || !strings.HasPrefix(after, "sha256:") || after == before || key != d.IdempotencyKey || trace != d.ID || point != proposer.Entrypoint || !strings.Contains(refs, second.EntryID) || !strings.Contains(evidence, "receipt:fixture") || stamp == "" || revision != ticket.Revision {
		t.Fatalf("bad audit record: %v", err)
	}
	rejectsSQL(t, s.db, `UPDATE audit_events SET after_hash='tampered'`)
	t.Log("DRAFT_AUDIT_COMPLETE actor_type=agent actor_id=agent_test permission_used=C before_hash=true after_hash=true prev_event_hash_matches=true immutable=true")
}

func TestDraftPermissionAndAllowlist(t *testing.T) {
	s := draftFixture(t)
	r := proposer
	r.Permission = "R"
	if len(draftTools) != 16 {
		t.Fatalf("catalogue size: %d", len(draftTools))
	}
	for _, tc := range []struct {
		name  string
		actor DraftActor
		want  error
	}{
		{"yunshu.ledger.query", proposer, ErrDraftPermission}, {ledgerDraftTool, r, ErrDraftPermission}, {"yunshu.ledger.confirm", proposer, ErrDraftTicket}, {"yunshu.subscriptions.draft_change", proposer, ErrDraftPermission}, {"unknown", proposer, ErrDraftInvalid},
	} {
		if _, err := s.ProposeDraft(tc.name, json.RawMessage(proposal), tc.actor); !errors.Is(err, tc.want) {
			t.Fatalf("%s err=%v want %v", tc.name, err, tc.want)
		}
	}
	checkCount(t, s, `SELECT count(*) FROM agent_draft`, 0)
	checkDraftNoWrites(t, s)
	t.Log("DRAFT_PERMISSIONS YUNSHU_PERMISSION_DENIED read_tool=true read_actor=true C_requires_ticket=true registry=16")
}

func TestDraftConcurrentRetryAndCallerKeyConflict(t *testing.T) {
	s := draftFixture(t)
	payload := strings.Replace(proposal, "{", `{"idempotency_key":"test-caller-key-0001",`, 1)
	d := propose(t, s, payload)
	if _, err := s.ProposeDraft(ledgerDraftTool, json.RawMessage(strings.Replace(payload, "1299", "1300", 1)), proposer); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("caller key reuse: %v", err)
	}
	checkCount(t, s, `SELECT count(*) FROM agent_draft`, 1)
	ticket := issueAgentDraft(t, s, d)
	other, err := OpenMaintenance(s.path)
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	other.now = s.now
	var wg sync.WaitGroup
	var rr [2]DraftReceipt
	var ee [2]error
	for i, store := range []*Store{s, other} {
		wg.Go(func() { rr[i], ee[i] = store.CommitDraft(d.ID, ticket, ticket.Revision) })
	}
	wg.Wait()
	if ee[0] != nil || ee[1] != nil || rr[0] != rr[1] {
		t.Fatalf("concurrent replay: %+v %v", rr, ee)
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries`, 1)
	checkCount(t, s, `SELECT count(*) FROM audit_events`, 1)
	t.Log("DRAFT_TWO_WRITERS one_entry=true one_audit=true caller_key_conflict=true")
}

func TestDraftPayloadValidationAndDuplicateRace(t *testing.T) {
	s := draftFixture(t)
	for _, raw := range []string{
		"null", proposal + " {}",
		strings.Replace(proposal, `"amount_minor":1299`, `"amount_minor":null`, 1),
		strings.Replace(proposal, `"amount_minor":1299`, `"amount_minor":1.5`, 1),
		strings.Replace(proposal, `"amount_minor":1299`, `"amount_minor":1,"amount_minor":2`, 1),
		strings.Replace(proposal, `"amount_minor":1299`, `"amount_minor":1,"Status":"confirmed"`, 1),
	} {
		if _, err := s.ProposeDraft(ledgerDraftTool, json.RawMessage(raw), proposer); !errors.Is(err, ErrDraftInvalid) {
			t.Fatalf("invalid payload %q: %v", raw, err)
		}
	}
	first := issueAgentDraft(t, s, propose(t, s, proposal))
	second := issueAgentDraft(t, s, propose(t, s, strings.Replace(proposal, "fixture\",\"source_ref", "FIXTURE\",\"source_ref", 1)))
	confirmDraft(t, s, first)
	if _, err := s.CommitDraft(second.DraftID, second, second.Revision); !errors.Is(err, ErrDraftDuplicate) {
		t.Fatalf("duplicate at apply: %v", err)
	}
	draftState(t, s, second.DraftID, DraftAwaiting, 2)
	checkCount(t, s, `SELECT count(*) FROM ledger_entries`, 1)
	checkCount(t, s, `SELECT count(*) FROM audit_events`, 1)
	t.Log("DRAFT_PAYLOAD_VALIDATION strict_json=true amount_required=true duplicate_rechecked_at_commit=true")
}

func TestDraftMigrationV4BackupAndStartupCleanup(t *testing.T) {
	path := legacyDB(t, "2026-10-31T19:12:00Z", false)
	s, err := OpenMaintenance(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for range 3 {
		if _, err := s.migrateOne(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != 4 {
		t.Fatalf("starting version=%d: %v", v, err)
	}
	if err = s.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	f := migrationFiles(t, s, 4)
	if len(f) != 1 {
		t.Fatalf("v4 backups=%v", f)
	}
	if err = Verify(f[0]); err != nil {
		t.Fatal(err)
	}
	if v, err := readSchemaVersion(s.db); err != nil || v != schemaVersion {
		t.Fatalf("upgraded version=%d: %v", v, err)
	}
	checkCount(t, s, `SELECT count(*) FROM ledger_entries`, 1)
	checkCount(t, s, `SELECT count(*) FROM agent_draft`, 0)
	execSQL(t, s.db, `INSERT INTO account(account_id,name,account_type,currency,status) VALUES('acct_agent_test','Agent Draft fixture','cash','CNY','active')`)
	s.now = func() time.Time { return testAsOf }
	d := propose(t, s, proposal)
	issueAgentDraft(t, s, d)
	s.now = func() time.Time { return testAsOf.Add(time.Hour) }
	if err = s.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	draftState(t, s, d.ID, DraftExpired, 3)
	assertFKClean(t, s.db)
	if len(migrationFiles(t, s, 4)) != 1 {
		t.Fatal("no-op migration made another backup")
	}
	t.Log("DRAFT_MIGRATION_OK v4_to_v5=true verified_pre_upgrade_backup=true startup_expiry=true idempotent=true")
}
