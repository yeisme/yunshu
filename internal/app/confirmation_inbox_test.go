package app_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
)

func TestPendingConfirmationInboxLifecycle(t *testing.T) {
	ctx := context.Background()
	now := fixedClock
	a, st := openTestApp(t, app.WithClock(func() time.Time { return now }))
	const merchant = `<script>"假商户"</script>'); DROP TABLE audit_events; --`
	entry, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "inbox-entry", AmountMinor: 345, MerchantName: strp(merchant)})
	if err != nil {
		t.Fatal(err)
	}
	issue := func(ttl time.Duration) app.ConfirmationToken {
		t.Helper()
		token, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{Action: app.ActionConfirmLedger, TargetID: entry.EntryID, ExpectedRevision: entry.Revision, TTL: ttl})
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	expired := issue(time.Millisecond)
	now = now.Add(time.Millisecond)
	pending := issue(time.Minute)
	items, err := a.ListPendingConfirmations(ctx)
	if err != nil || len(items) != 2 {
		t.Fatalf("inbox=%v err=%v", items, err)
	}
	digest := strings.TrimPrefix(app.HashSnapshot([3]string{pending.Action, entry.EntryID, pending.SummaryHash}), "sha256:")
	if items[0].TokenID != pending.TokenID || items[0].State != "pending" || items[0].CreatedAt != pending.IssuedAt || items[0].ExpiresAt != pending.ExpiresAt || items[1].TokenID != expired.TokenID || items[1].State != "expired" {
		t.Fatalf("metadata: %+v", items)
	}
	for _, item := range items {
		if item.DigestSHA256 != digest || !strings.Contains(item.Summary, merchant) {
			t.Fatalf("digest or summary: %+v", item)
		}
	}
	raw, err := json.Marshal(items)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), pending.Token) || strings.Contains(string(raw), expired.Token) || strings.Contains(string(raw), "token_hash") {
		t.Fatal("listing leaked secret material")
	}
	var decoded []app.PendingConfirmationItem
	if err := json.Unmarshal(raw, &decoded); err != nil || !slices.Equal(decoded, items) {
		t.Fatalf("JSON round trip: %v", err)
	}
	for id, want := range map[string]string{"  ": app.CodeInvalidArgument, "' OR 1=1 --": app.CodeNotFound, pending.Token: app.CodeNotFound} {
		if got := app.ErrorCode(a.RejectPendingConfirmation(ctx, id, "x")); got != want {
			t.Fatalf("reject code=%q want %q", got, want)
		}
	}
	// A failed audit append must leave the reviewed item available.
	failing := app.New(st, app.WithClock(func() time.Time { return now }), app.WithAuditWriter(app.AuditWriterFunc(func(context.Context, *sql.Tx, app.AuditRecord) (app.AuditEntry, error) {
		return app.AuditEntry{}, app.ErrAuditWriteFailed
	})))
	if err := failing.RejectPendingConfirmation(ctx, pending.TokenID, "x"); app.ErrorCode(err) != app.CodeAuditWriteFailed {
		t.Fatal(err)
	}
	reason := "不认可 · " + merchant
	done := make(chan error, 2)
	for range 2 {
		go func() { done <- a.RejectPendingConfirmation(ctx, pending.TokenID, reason) }()
	}
	e1, e2 := <-done, <-done
	if e1 == nil {
		e1, e2 = e2, e1
	}
	if e2 != nil || app.ErrorCode(e1) != app.CodeConflict {
		t.Fatalf("concurrent rejects: %v, %v", e1, e2)
	}
	for _, token := range []string{pending.Token, expired.Token, pending.TokenID, digest} {
		_, err = a.ConfirmLedgerDraft(ctx, app.ConfirmLedgerDraftRequest{DraftID: entry.EntryID, ConfirmationToken: token, ExpectedRevision: entry.Revision})
		if app.ErrorCode(err) != app.CodeAuthInvalidToken {
			t.Fatalf("unexpected replay outcome: %v", err)
		}
	}
	events, err := a.ListAuditEventsFiltered(ctx, app.AuditListQuery{ActionPrefix: app.ActionConfirmationRejected})
	if err != nil || len(events.Items) != 1 {
		t.Fatalf("audit=%+v err=%v", events, err)
	}
	audit := events.Items[0]
	if !slices.Contains(audit.EvidenceRefs, "reason:"+reason) || !slices.Contains(audit.ResourceRefs, pending.TokenID) || audit.BeforeHash != "sha256:"+digest {
		t.Fatalf("rejection audit=%+v", audit)
	}
	if n := countQuery(t, st, `SELECT COUNT(*) FROM app_confirmation_tokens WHERE token_id=? AND consumed_audit_id=?`, pending.TokenID, audit.AuditID); n != 1 {
		t.Fatal("rejection audit was not linked")
	}
	if report, err := a.VerifyAuditChain(ctx); err != nil || !report.Valid {
		t.Fatalf("chain=%+v err=%v", report, err)
	}
	items, err = a.ListPendingConfirmations(ctx)
	if err != nil || len(items) != 1 || items[0].TokenID != expired.TokenID {
		t.Fatalf("after rejection=%v err=%v", items, err)
	}
	consumed := issue(time.Minute)
	if _, err := a.ConfirmLedgerDraft(ctx, app.ConfirmLedgerDraftRequest{DraftID: entry.EntryID, ConfirmationToken: consumed.Token, ExpectedRevision: entry.Revision}); err != nil {
		t.Fatal(err)
	}
	if err := a.RejectPendingConfirmation(ctx, consumed.TokenID, "late"); app.ErrorCode(err) != app.CodeConflict {
		t.Fatal(err)
	}
}

func TestPendingConfirmationDraftBindsReviewedPayload(t *testing.T) {
	a, st := openTestApp(t)
	ctx := context.Background()
	src := recordConfirmedEntry(t, a, "inbox-draft", "2026-11-11T12:00:00+08:00", "expense", "CNY", 1200, "书店")
	prev, err := a.PreviewAmortization(ctx, app.AmortizationPreviewRequest{SourceEntryID: src, Method: "straight_line", StartDate: "2026-11-01", EndDate: "2026-12-31", Currency: "CNY"})
	if err != nil {
		t.Fatal(err)
	}
	d, err := a.DraftApplyAmortization(ctx, app.AmortizationDraftApplyRequest{SourceEntryID: src, PreviewHash: prev.PreviewHash, Schedule: prev.Schedule, IdempotencyKey: "inbox-amort"})
	if err != nil {
		t.Fatal(err)
	}
	listOne := func() app.PendingConfirmationItem {
		t.Helper()
		items, err := a.ListPendingConfirmations(ctx)
		if err != nil || len(items) != 1 {
			t.Fatalf("items=%v err=%v", items, err)
		}
		return items[0]
	}
	before := listOne()
	if before.Action != app.ActionConfirmAmortizationApply || before.TargetID != d.DraftID || before.State != "pending" || before.ExpiresAt != "" {
		t.Fatal(before)
	}
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE app_workflow_drafts SET payload_json=json_set(payload_json,'$.method',?) WHERE draft_id=?`, "changed", d.DraftID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	after := listOne()
	if before.DigestSHA256 == after.DigestSHA256 {
		t.Fatal("review digest survived payload change")
	}
	if err := a.RejectPendingConfirmation(ctx, before.TokenID, "stale"); app.ErrorCode(err) != app.CodeConflict {
		t.Fatal(err)
	}
	token, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{Action: after.Action, TargetID: d.DraftID, ExpectedRevision: prev.SourceRevision})
	if err != nil {
		t.Fatal(err)
	}
	if id := listOne().TokenID; id != token.TokenID {
		t.Fatalf("issued item=%s", id)
	}
	if err := a.RejectPendingConfirmation(ctx, after.TokenID, "拒绝草稿"); err != nil {
		t.Fatal(err)
	}
	if err := a.RejectPendingConfirmation(ctx, after.TokenID, "again"); app.ErrorCode(err) != app.CodeConflict {
		t.Fatal(err)
	}
	if n := countQuery(t, st, `SELECT COUNT(*) FROM app_confirmation_tokens WHERE token_id=? AND consumed_at IS NOT NULL`, token.TokenID); n != 1 {
		t.Fatal("token issued after review survived draft rejection")
	}
	if items, err := a.ListPendingConfirmations(ctx); err != nil || len(items) != 0 {
		t.Fatalf("items=%v err=%v", items, err)
	}
}

func TestPendingConfirmationVerifiesIssuedBinding(t *testing.T) {
	a, st := openTestApp(t)
	ctx := context.Background()
	entry, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "inbox-binding", AmountMinor: 100})
	if err != nil {
		t.Fatal(err)
	}
	token, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{Action: app.ActionConfirmLedger, TargetID: entry.EntryID, ExpectedRevision: entry.Revision})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE app_confirmation_tokens SET summary_hash=? WHERE token_id=?", "changed", token.TokenID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := a.RejectPendingConfirmation(ctx, token.TokenID, "wrong binding"); app.ErrorCode(err) != app.CodeConflict {
		t.Fatal(err)
	}
	if n := countQuery(t, st, "SELECT COUNT(*) FROM app_confirmation_tokens WHERE token_id=? AND consumed_at IS NULL", token.TokenID); n != 1 {
		t.Fatal("mismatched binding was consumed")
	}
	if n := countQuery(t, st, "SELECT COUNT(*) FROM audit_events WHERE action=?", app.ActionConfirmationRejected); n != 0 {
		t.Fatal("unexpected rejection event")
	}
}

func TestPendingConfirmationLegacyIssuer(t *testing.T) {
	a, st := openTestApp(t)
	ctx := context.Background()
	const id = "ctok_legacy"
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO app_confirmation_tokens(token_id,token_hash,action,target_id,expected_revision,summary_hash,issued_by,entrypoint,issued_at,expires_at,expires_at_ms)
     VALUES(?, 'test-hash', 'yunshu.conflicts.accept', 'conflict-1', 1, 'conflict:1','owner','cli',?,?,?)`, id, fixedClock.Format(time.RFC3339Nano), fixedClock.Add(time.Minute).Format(time.RFC3339Nano), fixedClock.Add(time.Minute).UnixMilli())
		return err
	}); err != nil {
		t.Fatal(err)
	}
	read := func() app.PendingConfirmationItem {
		t.Helper()
		items, err := a.ListPendingConfirmations(ctx)
		if err != nil || len(items) != 1 {
			t.Fatalf("inbox=%v err=%v", items, err)
		}
		return items[0]
	}
	listed := read()
	if err := a.RejectPendingConfirmation(ctx, id, "missing digest"); app.ErrorCode(err) != app.CodeConflict {
		t.Fatal(err)
	}
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE app_confirmation_tokens SET target_id=? WHERE token_id=?", "conflict-2", id)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := a.RejectPendingConfirmation(ctx, listed.TokenID, "stale review"); app.ErrorCode(err) != app.CodeConflict {
		t.Fatal(err)
	}
	fresh := read()
	if err := a.RejectPendingConfirmation(ctx, fresh.TokenID, "updated review"); err != nil {
		t.Fatal(err)
	}
	if err := a.RejectPendingConfirmation(ctx, fresh.TokenID, "double reject"); app.ErrorCode(err) != app.CodeConflict {
		t.Fatal(err)
	}
}
