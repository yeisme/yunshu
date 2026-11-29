package app_test

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

var fixedClock = time.Date(2026, 11, 24, 10, 30, 0, 0, model.Shanghai)

func strp(s string) *string { return &s }

func openTestApp(t *testing.T, opts ...app.Option) (*app.App, *store.Store) {
	t.Helper()
	s, err := store.OpenStore(filepath.Join(t.TempDir(), "yunshu_app_test.db"))
	if err != nil {
		t.Fatalf("OpenStore failed: %v", err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Errorf("Close store: %v", err)
		}
	})
	baseOpts := []app.Option{
		app.WithClock(func() time.Time { return fixedClock }),
		app.WithConfig(app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "webview",
			DefaultActorType:  "user",
			DefaultActorID:    "user_local",
		}),
	}
	baseOpts = append(baseOpts, opts...)
	return app.New(s, baseOpts...), s
}

func countQuery(t *testing.T, s *store.Store, query string, args ...any) int {
	t.Helper()
	var n int
	if err := s.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		return tx.QueryRow(query, args...).Scan(&n)
	}); err != nil {
		t.Fatalf("countQuery %q failed: %v", query, err)
	}
	return n
}

// Test 1: 新增 → 状态 pending，审计 1 条，changelog 1 条，direction 推导。
func TestRecordEntryPendingWithSingleAuditAndChangelog(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Expense default derivation
	res, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rec-001",
		OccurredAt:     "2026-11-24T09:15:00+08:00",
		AmountMinor:    3850,
		MerchantName:   strp("星巴克"),
		CategoryID:     strp("cat_food"),
		Note:           strp("拿铁"),
	})
	if err != nil {
		t.Fatalf("RecordEntry failed: %v", err)
	}
	if res.Status != "pending" || res.Revision != 1 || res.IdempotentReplay {
		t.Fatalf("unexpected result: %+v", res)
	}
	if res.Entry.Direction != "expense" || res.Entry.AmountMinor != 3850 || res.Entry.BusinessDate != "2026-11-24" {
		t.Fatalf("unexpected entry snapshot: %+v", res.Entry)
	}
	if res.Entry.ConfirmedAt != nil || res.Entry.PendingReason == nil || *res.Entry.PendingReason != "missing_evidence" {
		t.Fatalf("pending invariants violated: %+v", res.Entry)
	}
	if res.AuditID == "" || res.EventHash == "" || res.AfterHash == "" || res.ChangeID == "" {
		t.Fatalf("missing audit/changelog metadata: %+v", res)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != 1 {
		t.Fatalf("audit count = %d, want 1", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM changelog WHERE op = 'create' AND entity_id = ?`, res.EntryID); got != 1 {
		t.Fatalf("changelog count = %d, want 1", got)
	}

	// Refund direction derivation via IsRefund=true
	refundRes, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rec-002-refund",
		OccurredAt:     "2026-11-24T10:00:00+08:00",
		AmountMinor:    1200,
		IsRefund:       true,
		MerchantName:   strp("星巴克退款"),
		CategoryID:     strp("cat_food"),
	})
	if err != nil {
		t.Fatalf("RecordEntry refund failed: %v", err)
	}
	if refundRes.Entry.Direction != "refund" || refundRes.Status != "pending" {
		t.Fatalf("refund derivation = %+v", refundRes.Entry)
	}

	// Income direction derivation via category.kind = 'income'
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `INSERT INTO category(category_id,name,kind,is_system,sort_order,status) VALUES('cat_salary','工资','income',0,100,'active')`)
		return err
	}); err != nil {
		t.Fatalf("seed income category: %v", err)
	}
	incRes, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rec-003-income",
		OccurredAt:     "2026-11-24T10:05:00+08:00",
		AmountMinor:    2400000,
		MerchantName:   strp("工资入账"),
		CategoryID:     strp("cat_salary"),
	})
	if err != nil {
		t.Fatalf("RecordEntry income failed: %v", err)
	}
	if incRes.Entry.Direction != "income" || incRes.Status != "pending" {
		t.Fatalf("income derivation = %+v", incRes.Entry)
	}
}

// Test 2: 同 idempotency_key 重复提交 → 只 1 条审计，返回同一 revision；同 key 不同输入报 CONFLICT。
func TestRecordEntryIdempotentReplaySameRevisionSingleAudit(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	req := app.WriteRequest{
		IdempotencyKey: "idem-record-repeat-001",
		AmountMinor:    6800,
		MerchantName:   strp("盒马鲜生"),
		CategoryID:     strp("cat_food"),
	}
	first, err := a.RecordEntry(ctx, req)
	if err != nil {
		t.Fatalf("first RecordEntry failed: %v", err)
	}
	second, err := a.RecordEntry(ctx, req)
	if err != nil {
		t.Fatalf("replay RecordEntry failed: %v", err)
	}
	if !second.IdempotentReplay {
		t.Fatalf("expected IdempotentReplay=true on second call")
	}
	if second.EntryID != first.EntryID || second.Revision != first.Revision || second.AuditID != first.AuditID || second.EventHash != first.EventHash || second.ChangeID != first.ChangeID {
		t.Fatalf("replay diverged: first=%+v second=%+v", first, second)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_entries`); got != 1 {
		t.Fatalf("entries count = %d, want 1", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != 1 {
		t.Fatalf("audit count = %d, want 1", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM changelog`); got != 1 {
		t.Fatalf("changelog count = %d, want 1", got)
	}

	// Same key with mutated payload must return YUNSHU_IDEMPOTENCY_CONFLICT.
	conflictReq := req
	conflictReq.AmountMinor = 9900
	_, err = a.RecordEntry(ctx, conflictReq)
	if !errors.Is(err, app.ErrIdempotencyConflict) || app.ErrorCode(err) != app.CodeIdempotencyConflict {
		t.Fatalf("expected YUNSHU_IDEMPOTENCY_CONFLICT, got %v", err)
	}
}

// Test 3: 缺 idempotency_key → 所有写操作均拒绝。
func TestWriteRejectsMissingIdempotencyKey(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Seed one entry first so edit/void/confirm target a valid ID.
	created, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "seed-for-missing-key",
		AmountMinor:    1500,
		MerchantName:   strp("地铁"),
	})
	if err != nil {
		t.Fatalf("seed entry: %v", err)
	}

	if _, err := a.RecordEntry(ctx, app.WriteRequest{AmountMinor: 1000}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("RecordEntry without key: got %v", err)
	}
	if _, err := a.EditEntry(ctx, created.EntryID, app.WriteRequest{ExpectedRevision: 1, AmountMinor: 1600}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("EditEntry without key: got %v", err)
	}
	if _, err := a.VoidEntry(ctx, created.EntryID, app.WriteRequest{ExpectedRevision: 1}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("VoidEntry without key: got %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{created.EntryID}, app.WriteRequest{}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("ConfirmEntries without key: got %v", err)
	}
	// Only the seed entry & its single audit exist.
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != 1 {
		t.Fatalf("unexpected audits written on rejected requests: %d", got)
	}
}

// Test 4: 编辑：revision 匹配成功、不匹配返回 YUNSHU_REVISION_CONFLICT。
func TestEditEntryRevisionMatchAndConflict(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	created, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "edit-seed-001",
		AmountMinor:    4200,
		MerchantName:   strp("原商户"),
	})
	if err != nil {
		t.Fatalf("seed failed: %v", err)
	}

	// Mismatched revision rejected with YUNSHU_REVISION_CONFLICT.
	_, err = a.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "edit-bad-rev-001",
		ExpectedRevision: 99,
		AmountMinor:      5000,
	})
	if !errors.Is(err, app.ErrRevisionConflict) || app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("expected YUNSHU_REVISION_CONFLICT, got %v", err)
	}

	// Matching revision succeeds and bumps revision to 2.
	edited, err := a.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "edit-ok-001",
		ExpectedRevision: 1,
		AmountMinor:      5500,
		MerchantName:     strp("更正商户"),
		Note:             strp("补录小票金额"),
		Reason:           "核对小票更正",
	})
	if err != nil {
		t.Fatalf("EditEntry failed: %v", err)
	}
	if edited.Revision != 2 || edited.Entry.AmountMinor != 5500 || *edited.Entry.MerchantName != "更正商户" {
		t.Fatalf("unexpected edited result: %+v", edited)
	}

	// Stale revision=1 now fails with YUNSHU_REVISION_CONFLICT.
	_, err = a.EditEntry(ctx, created.EntryID, app.WriteRequest{
		IdempotencyKey:   "edit-stale-002",
		ExpectedRevision: 1,
		AmountMinor:      6000,
	})
	if !errors.Is(err, app.ErrRevisionConflict) {
		t.Fatalf("expected conflict on stale revision=1, got %v", err)
	}
}

// Test 5: 编辑已确认账目 → 审计含 before_hash 与 after_hash，且 permission_used="C"。
func TestEditConfirmedEntryAuditsBeforeAndAfterHash(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "conf-edit-rec",
		AmountMinor:    8800,
		MerchantName:   strp("腾讯云"),
		CategoryID:     strp("cat_cloud"),
	})
	if err != nil {
		t.Fatalf("record: %v", err)
	}
	confirmed, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{
		IdempotencyKey: "conf-edit-confirm",
		Reason:         "对账单已核对",
	})
	if err != nil || len(confirmed) != 1 || confirmed[0].Status != "confirmed" || confirmed[0].Revision != 2 {
		t.Fatalf("confirm: %+v %v", confirmed, err)
	}

	edited, err := a.EditEntry(ctx, rec.EntryID, app.WriteRequest{
		IdempotencyKey:   "conf-edit-update",
		ExpectedRevision: 2,
		AmountMinor:      9200,
		Note:             strp("含税补差"),
		Reason:           "发票金额微调",
	})
	if err != nil {
		t.Fatalf("edit confirmed: %v", err)
	}
	if edited.Status != "confirmed" || edited.Revision != 3 {
		t.Fatalf("edited confirmed status/rev: %+v", edited)
	}
	if !strings.HasPrefix(edited.BeforeHash, "sha256:") || !strings.HasPrefix(edited.AfterHash, "sha256:") || edited.BeforeHash == edited.AfterHash {
		t.Fatalf("invalid before/after hashes: before=%q after=%q", edited.BeforeHash, edited.AfterHash)
	}

	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	last := events[len(events)-1]
	if last.Action != app.ActionEntryEdit || last.PermissionUsed != "C" || last.BeforeHash != edited.BeforeHash || last.AfterHash != edited.AfterHash || last.ExpectedRevision != 2 {
		t.Fatalf("unexpected edit audit event: %+v", last)
	}
}

// Test 6: 作废 → status=voided + voided_at，记录仍在（不是物理删除），且物理 DELETE 被拒绝。
func TestVoidEntrySetsVoidedStatusAndPreservesRecord(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "void-rec-001",
		OccurredAt:     "2026-11-24T08:00:00+08:00",
		AmountMinor:    12800,
		MerchantName:   strp("重复记账商户"),
	})
	if err != nil {
		t.Fatalf("record: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{
		IdempotencyKey: "void-confirm-001",
	}); err != nil {
		t.Fatalf("confirm: %v", err)
	}

	voided, err := a.VoidEntry(ctx, rec.EntryID, app.WriteRequest{
		IdempotencyKey:   "void-exec-001",
		ExpectedRevision: 2,
		Reason:           "重复入账作废",
	})
	if err != nil {
		t.Fatalf("VoidEntry failed: %v", err)
	}
	if voided.Status != "voided" || voided.Revision != 3 || voided.Entry.VoidedAt == nil || *voided.Entry.VoidedAt == "" {
		t.Fatalf("unexpected void result: %+v", voided)
	}
	if voided.BeforeHash == "" || voided.AfterHash == "" || voided.BeforeHash == voided.AfterHash {
		t.Fatalf("void audit hashes missing: before=%q after=%q", voided.BeforeHash, voided.AfterHash)
	}

	// Row is STILL present in SQLite (not deleted) with status='voided'.
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_entries WHERE entry_id = ? AND status = 'voided'`, rec.EntryID); got != 1 {
		t.Fatalf("voided entry missing in DB: count=%d", got)
	}
	// Confirmed aggregation must exclude voided entry (total = 0, not 12800).
	ds, err := s.Dataset(fixedClock)
	if err != nil {
		t.Fatalf("Dataset: %v", err)
	}
	mtd := ds.MonthSpend()
	if mtd.TotalMinor == nil || *mtd.TotalMinor != 0 || mtd.EntryCount != 0 {
		t.Fatalf("voided entry leaked into confirmed MTD: %+v", mtd)
	}

	// Direct physical DELETE must be forbidden by SQLite trigger.
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM ledger_entries WHERE entry_id = ?`, rec.EntryID)
		return err
	})
	if err == nil || !strings.Contains(err.Error(), app.CodePhysicalDeleteForbidden) {
		t.Fatalf("physical DELETE was not blocked: %v", err)
	}
}

// Test 7: 批量确认 3 笔 → 3 条审计，哈希链连续（prev_event_hash -> event_hash）。
func TestConfirmEntriesBatchThreeWithContinuousAuditHashChain(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	ids := make([]string, 0, 3)
	for i := 1; i <= 3; i++ {
		r, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "batch-rec-" + string(rune('0'+i)),
			AmountMinor:    int64(i * 1000),
			MerchantName:   strp("批量商户"),
		})
		if err != nil {
			t.Fatalf("record #%d: %v", i, err)
		}
		ids = append(ids, r.EntryID)
	}

	confirmed, err := a.ConfirmEntries(ctx, ids, app.WriteRequest{
		IdempotencyKey: "batch-confirm-three",
		Reason:         "批量核对确认",
	})
	if err != nil {
		t.Fatalf("ConfirmEntries failed: %v", err)
	}
	if len(confirmed) != 3 {
		t.Fatalf("confirmed len = %d, want 3", len(confirmed))
	}
	for i, r := range confirmed {
		if r.Status != "confirmed" || r.Revision != 2 || r.Entry.ConfirmedAt == nil {
			t.Fatalf("confirmed[%d] invalid: %+v", i, r)
		}
		if i > 0 && r.PrevEventHash != confirmed[i-1].EventHash {
			t.Fatalf("hash chain break between item %d and %d: prev=%q want=%q", i-1, i, r.PrevEventHash, confirmed[i-1].EventHash)
		}
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action = ?`, app.ActionEntryConfirm); got != 3 {
		t.Fatalf("confirm audit count = %d, want 3", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM changelog WHERE op = 'confirm'`); got != 3 {
		t.Fatalf("confirm changelog count = %d, want 3", got)
	}

	report, err := a.VerifyAuditChain(ctx)
	if err != nil || !report.Valid || report.Count != 6 {
		t.Fatalf("VerifyAuditChain failed: report=%+v err=%v", report, err)
	}

	// Idempotent replay returns exact same 3 results without writing extra audits.
	replay, err := a.ConfirmEntries(ctx, ids, app.WriteRequest{
		IdempotencyKey: "batch-confirm-three",
		Reason:         "批量核对确认",
	})
	if err != nil || len(replay) != 3 || !replay[0].IdempotentReplay || replay[2].AuditID != confirmed[2].AuditID {
		t.Fatalf("batch replay failed: %+v err=%v", replay, err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != 6 {
		t.Fatalf("batch replay created extra audits: %d", got)
	}
}

// Test 8: 批量确认中途失败（注入坏 ID）→ 全部回滚，无脏数据。
func TestConfirmEntriesBatchRollbackOnBadID(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	r1, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "rb-1", AmountMinor: 1100, MerchantName: strp("M1")})
	if err != nil {
		t.Fatalf("r1: %v", err)
	}
	r2, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: "rb-2", AmountMinor: 2200, MerchantName: strp("M2")})
	if err != nil {
		t.Fatalf("r2: %v", err)
	}

	// Third ID does not exist -> entries 1 and 2 MUST roll back completely.
	_, err = a.ConfirmEntries(ctx, []string{r1.EntryID, r2.EntryID, "led_nonexistent_bad_id"}, app.WriteRequest{
		IdempotencyKey: "batch-confirm-fail-midway",
	})
	if !errors.Is(err, app.ErrNotFound) || app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("expected YUNSHU_NOT_FOUND, got %v", err)
	}

	// Zero confirmed entries, both still pending at revision 1, zero confirm audits/changelogs.
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_entries WHERE status = 'confirmed'`); got != 0 {
		t.Fatalf("dirty confirmed rows left after rollback: %d", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_entries e JOIN ledger_entry_metadata m USING(entry_id) WHERE e.status = 'pending' AND m.revision = 1`); got != 2 {
		t.Fatalf("entries not cleanly rolled back to pending/rev=1: count=%d", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM audit_events WHERE action = ?`, app.ActionEntryConfirm); got != 0 {
		t.Fatalf("dirty confirm audits left after rollback: %d", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM changelog WHERE op = 'confirm'`); got != 0 {
		t.Fatalf("dirty confirm changelogs left after rollback: %d", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM app_idempotency WHERE idempotency_key = 'batch-confirm-fail-midway'`); got != 0 {
		t.Fatalf("dirty idempotency row left after rollback: %d", got)
	}
}

// Test 9 (最重要): 审计写失败注入 → 业务回滚（分别通过 Go AuditWriter 钩子与 SQLite 触发器验证）。
func TestAuditWriteFailureRollsBackBusinessAndChangelog(t *testing.T) {
	ctx := context.Background()

	t.Run("injected_go_audit_writer_after_business_write", func(t *testing.T) {
		var sawBusinessRowInTx bool
		failingWriter := app.AuditWriterFunc(func(ctx context.Context, tx *sql.Tx, rec app.AuditRecord) (app.AuditEntry, error) {
			// Prove business row is ALREADY written inside this very sql.Tx before failing audit.
			var n int
			if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM ledger_entries WHERE entry_id = ?`, rec.ResourceRefs[0]).Scan(&n); err != nil {
				return app.AuditEntry{}, err
			}
			sawBusinessRowInTx = (n == 1)
			return app.AuditEntry{}, app.NewError(app.CodeAuditWriteFailed, false, "injected audit failure")
		})
		a, s := openTestApp(t, app.WithAuditWriter(failingWriter))

		_, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "audit-fail-go-hook",
			AmountMinor:    7700,
			MerchantName:   strp("应回滚商户"),
		})
		if !errors.Is(err, app.ErrAuditWriteFailed) {
			t.Fatalf("expected ErrAuditWriteFailed, got %v", err)
		}
		if !sawBusinessRowInTx {
			t.Fatal("test setup invalid: business row was not written in tx before audit hook ran")
		}
		// Verify complete rollback across EVERY table.
		for _, table := range []string{"ledger_entries", "ledger_entry_metadata", "review_queue", "lineage_records", "audit_events", "changelog", "app_idempotency"} {
			if got := countQuery(t, s, `SELECT count(*) FROM `+table); got != 0 {
				t.Fatalf("table %s leaked %d rows after audit failure rollback", table, got)
			}
		}
	})

	t.Run("injected_sqlite_trigger_on_audit_events", func(t *testing.T) {
		a, s := openTestApp(t)
		// Create a real SQLite trigger that verifies the business row exists in the
		// active transaction before aborting the audit_events INSERT.
		if err := s.WithTx(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `
				CREATE TRIGGER fail_app_audit_insert BEFORE INSERT ON audit_events
				WHEN NEW.action = 'entry.record'
				BEGIN
					SELECT CASE
						WHEN EXISTS(SELECT 1 FROM ledger_entries WHERE entry_id = json_extract(NEW.resource_refs, '$[0]') AND status = 'pending')
						THEN RAISE(ABORT, 'injected sqlite audit failure after business insert')
						ELSE RAISE(ABORT, 'test setup: business row missing')
					END;
				END;`)
			return err
		}); err != nil {
			t.Fatalf("install trigger: %v", err)
		}

		_, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "audit-fail-sqlite-trigger",
			AmountMinor:    9900,
			MerchantName:   strp("触发器回滚测试"),
		})
		if err == nil || app.ErrorCode(err) != app.CodeAuditWriteFailed {
			t.Fatalf("expected CodeAuditWriteFailed, got %v", err)
		}
		for _, table := range []string{"ledger_entries", "ledger_entry_metadata", "review_queue", "audit_events", "changelog", "app_idempotency"} {
			if got := countQuery(t, s, `SELECT count(*) FROM `+table); got != 0 {
				t.Fatalf("table %s leaked %d rows after trigger rollback", table, got)
			}
		}

		// Drop trigger -> retry with the exact same idempotency_key succeeds cleanly!
		if err := s.WithTx(ctx, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `DROP TRIGGER fail_app_audit_insert`)
			return err
		}); err != nil {
			t.Fatalf("drop trigger: %v", err)
		}
		res, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "audit-fail-sqlite-trigger",
			AmountMinor:    9900,
			MerchantName:   strp("触发器回滚测试"),
		})
		if err != nil || res.Status != "pending" || res.Revision != 1 {
			t.Fatalf("retry after rollback failed: %+v err=%v", res, err)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM ledger_entries`); got != 1 {
			t.Fatalf("entries after retry = %d, want 1", got)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM audit_events`); got != 1 {
			t.Fatalf("audits after retry = %d, want 1", got)
		}
		if got := countQuery(t, s, `SELECT count(*) FROM changelog`); got != 1 {
			t.Fatalf("changelog after retry = %d, want 1", got)
		}
	})
}

// Test 10: 金额为 0 或负数 → 拒绝。
func TestRecordEntryRejectsZeroOrNegativeAmount(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	for _, amt := range []int64{0, -1, -10000} {
		_, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: "bad-amount-key",
			AmountMinor:    amt,
			MerchantName:   strp("非法金额"),
		})
		if !errors.Is(err, app.ErrInvalidArgument) || app.ErrorCode(err) != app.CodeInvalidArgument {
			t.Fatalf("amount %d: expected YUNSHU_INVALID_ARGUMENT, got %v", amt, err)
		}
	}
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_entries`); got != 0 {
		t.Fatalf("entries written for invalid amounts: %d", got)
	}

	// EditEntry also rejects negative amount or zero amount with no other mutation.
	valid, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "valid-for-edit-amount",
		AmountMinor:    500,
		MerchantName:   strp("合法"),
	})
	if err != nil {
		t.Fatalf("valid record: %v", err)
	}
	if _, err := a.EditEntry(ctx, valid.EntryID, app.WriteRequest{
		IdempotencyKey:   "edit-neg",
		ExpectedRevision: 1,
		AmountMinor:      -50,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("EditEntry negative amount: got %v", err)
	}
	if _, err := a.EditEntry(ctx, valid.EntryID, app.WriteRequest{
		IdempotencyKey:   "edit-zero-only",
		ExpectedRevision: 1,
		AmountMinor:      0,
	}); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("EditEntry zero-only: got %v", err)
	}
}

// Test 11: 新增账目拒绝直接写入 confirmed。
func TestRecordEntryRejectsDirectConfirmedStatus(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	_, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "direct-confirm-attempt",
		AmountMinor:    2000,
		Status:         "confirmed",
		MerchantName:   strp("绕过确认"),
	})
	if !errors.Is(err, app.ErrInvalidArgument) {
		t.Fatalf("expected ErrInvalidArgument when creating confirmed entry directly, got %v", err)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_entries`); got != 0 {
		t.Fatalf("entry leaked despite rejected direct confirm: %d", got)
	}
}

// Test 12: 连写 3+ 条后验证完整 prev_event_hash -> event_hash 审计链与 VerifyAuditChain。
func TestAuditHashChainAcrossConsecutiveWrites(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	r1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "chain-1-record",
		AmountMinor:    3000,
		MerchantName:   strp("链条测试"),
	})
	if err != nil {
		t.Fatalf("step 1 record: %v", err)
	}
	c2, err := a.ConfirmEntries(ctx, []string{r1.EntryID}, app.WriteRequest{
		IdempotencyKey: "chain-2-confirm",
	})
	if err != nil {
		t.Fatalf("step 2 confirm: %v", err)
	}
	e3, err := a.EditEntry(ctx, r1.EntryID, app.WriteRequest{
		IdempotencyKey:   "chain-3-edit",
		ExpectedRevision: 2,
		AmountMinor:      3500,
	})
	if err != nil {
		t.Fatalf("step 3 edit: %v", err)
	}
	v4, err := a.VoidEntry(ctx, r1.EntryID, app.WriteRequest{
		IdempotencyKey:   "chain-4-void",
		ExpectedRevision: 3,
		Reason:           "作废收尾",
	})
	if err != nil {
		t.Fatalf("step 4 void: %v", err)
	}

	// Verify explicit linkage across all 4 consecutive audit events.
	if r1.PrevEventHash != "" {
		t.Fatalf("first event should have empty prev_event_hash, got %q", r1.PrevEventHash)
	}
	if c2[0].PrevEventHash != r1.EventHash {
		t.Fatalf("link 1->2 broken: got %q want %q", c2[0].PrevEventHash, r1.EventHash)
	}
	if e3.PrevEventHash != c2[0].EventHash {
		t.Fatalf("link 2->3 broken: got %q want %q", e3.PrevEventHash, c2[0].EventHash)
	}
	if v4.PrevEventHash != e3.EventHash {
		t.Fatalf("link 3->4 broken: got %q want %q", v4.PrevEventHash, e3.EventHash)
	}

	report, err := a.VerifyAuditChain(ctx)
	if err != nil || !report.Valid || report.Count != 4 || report.HeadHash != v4.EventHash {
		t.Fatalf("VerifyAuditChain: report=%+v err=%v", report, err)
	}
	t.Logf("AUDIT_CHAIN_OK count=%d head=%s", report.Count, report.HeadHash)
	t.Logf("  [1] action=entry.record  audit=%s prev=%q -> hash=%s", r1.AuditID, r1.PrevEventHash, r1.EventHash)
	t.Logf("  [2] action=entry.confirm audit=%s prev=%s -> hash=%s", c2[0].AuditID, c2[0].PrevEventHash, c2[0].EventHash)
	t.Logf("  [3] action=entry.edit    audit=%s prev=%s -> hash=%s", e3.AuditID, e3.PrevEventHash, e3.EventHash)
	t.Logf("  [4] action=entry.void    audit=%s prev=%s -> hash=%s", v4.AuditID, v4.PrevEventHash, v4.EventHash)
}

// Test 13: Changelog 不可变且与审计事件一一对应。
func TestChangelogImmutabilityAndAuditLink(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	res, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "chg-immut-1",
		AmountMinor:    1800,
		MerchantName:   strp("变更日志测试"),
	})
	if err != nil {
		t.Fatalf("record: %v", err)
	}
	logs, err := a.ListChangelog(ctx, 0)
	if err != nil || len(logs) != 1 {
		t.Fatalf("ListChangelog: %+v %v", logs, err)
	}
	if logs[0].ChangeID != res.ChangeID || logs[0].AuditID != res.AuditID || logs[0].Op != "create" || logs[0].EntityID != res.EntryID {
		t.Fatalf("changelog mismatch: %+v", logs[0])
	}

	// UPDATE and DELETE on changelog must be rejected by immutability triggers.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE changelog SET op = 'void' WHERE seq = ?`, logs[0].Seq)
		return err
	}); err == nil {
		t.Fatal("changelog UPDATE should have been rejected")
	}
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM changelog WHERE seq = ?`, logs[0].Seq)
		return err
	}); err == nil {
		t.Fatal("changelog DELETE should have been rejected")
	}
}

// Test 14: 领域错误 → YUNSHU_* 错误码映射。
func TestDomainErrorMapping(t *testing.T) {
	cases := []struct {
		name      string
		err       error
		wantCode  string
		retryable bool
	}{
		{"store revision conflict", store.ErrRevisionConflict, app.CodeRevisionConflict, false},
		{"store idempotency conflict", store.ErrIdempotencyConflict, app.CodeIdempotencyConflict, false},
		{"sql no rows", sql.ErrNoRows, app.CodeNotFound, false},
		{"store ticket required", store.ErrReviewTicket, app.CodeConfirmationRequired, false},
		{"store permission denied", store.ErrDraftPermission, app.CodePermissionDenied, false},
		{"sqlite locked", errors.New("database is locked (SQLITE_BUSY)"), app.CodeStorageBusy, true},
		{"db closed", errors.New("sql: database is closed"), app.CodeStorageUnavailable, true},
		{"nil store", func() error { _, e := app.New(nil).GetEntry(context.Background(), "led_1"); return e }(), app.CodeStorageUnavailable, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			mapped := app.MapError(tc.err)
			if mapped == nil || mapped.Code != tc.wantCode || mapped.Retryable != tc.retryable {
				t.Fatalf("MapError(%v) = %+v, want code=%s retryable=%v", tc.err, mapped, tc.wantCode, tc.retryable)
			}
		})
	}
}

func TestAppRequiresExplicitClockOnClockDependentCalls(t *testing.T) {
	_, s := openTestApp(t)
	noClock := app.New(s)

	// Read-only calls that do not read the clock remain safe.
	if _, err := noClock.ListAuditEvents(context.Background(), 0); err != nil {
		t.Fatalf("ListAuditEvents without clock failed: %v", err)
	}

	// Clock-dependent writes fail loudly instead of silently reading wall time.
	panicked := false
	func() {
		defer func() {
			if recover() != nil {
				panicked = true
			}
		}()
		_, _ = noClock.RecordEntry(context.Background(), app.WriteRequest{
			AmountMinor:    1000,
			IdempotencyKey: "no-clock-panic",
		})
	}()
	if !panicked {
		t.Fatal("expected RecordEntry without WithClock to fail loudly")
	}

	withClock := app.New(s, app.WithClock(func() time.Time { return fixedClock }))
	res, err := withClock.RecordEntry(context.Background(), app.WriteRequest{
		AmountMinor:    1000,
		IdempotencyKey: "with-clock-ok",
	})
	if err != nil || res.EntryID == "" {
		t.Fatalf("RecordEntry with WithClock failed: res=%+v err=%v", res, err)
	}
}
