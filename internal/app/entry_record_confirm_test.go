package app_test

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

// recordEntryGoldenHash locks the persisted app_idempotency.input_hash of one
// fixed RecordEntry request (design §3.2.4 兼容性 / §3.2.10 R1). The hash is
// read back from the database, so it covers the real production hash struct
// byte-for-byte: any accidental change to field names, order, or normalization
// during refactoring makes this test fail.
//
// 该常量在 Lane 2 重构之前从真实数据库中读出并固化（design §3.2.10 R1）。
const recordEntryGoldenHash = "sha256:93e0b2f724d24766db7a77030fcafed9a533250c5ace5e4a3931155c1b42648a"

// fixedRecordEntryRequest is deterministic: no settlement, no explicit account,
// fixed occurred_at and fixed optional fields.
func fixedRecordEntryRequest() app.WriteRequest {
	return app.WriteRequest{
		IdempotencyKey: "golden-record-entry-r1",
		OccurredAt:     "2026-11-24T09:15:00+08:00",
		AmountMinor:    3850,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   strp("星巴克"),
		CategoryID:     strp("cat_food"),
		Note:           strp("拿铁"),
	}
}

// fixedRecordConfirmRequest is the deterministic 「保存并直接确认」request used
// by P1/P2/P3.
func fixedRecordConfirmRequest(key string) app.WriteRequest {
	return app.WriteRequest{
		IdempotencyKey: key,
		OccurredAt:     "2026-11-24T09:15:00+08:00",
		AmountMinor:    3850,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   strp("星巴克"),
		CategoryID:     strp("cat_food"),
		Note:           strp("拿铁"),
	}
}

func storedInputHash(t *testing.T, s *store.Store, action, key string) string {
	t.Helper()
	var hash string
	if err := s.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		return tx.QueryRowContext(context.Background(),
			`SELECT input_hash FROM app_idempotency WHERE action = ? AND idempotency_key = ?`, action, key).Scan(&hash)
	}); err != nil {
		t.Fatalf("read app_idempotency input_hash: %v", err)
	}
	return hash
}

// tableCounts snapshots every table a 「保存并直接确认」write can touch.
func tableCounts(t *testing.T, s *store.Store) map[string]int {
	t.Helper()
	out := map[string]int{}
	for _, table := range []string{"ledger_entries", "ledger_entry_metadata", "lineage_records", "review_queue", "audit_events", "changelog", "app_idempotency", "entry_settlement"} {
		out[table] = countQuery(t, s, `SELECT count(*) FROM `+table)
	}
	return out
}

func assertCountsUnchanged(t *testing.T, s *store.Store, before map[string]int, context string) {
	t.Helper()
	for table, want := range before {
		if got := countQuery(t, s, `SELECT count(*) FROM `+table); got != want {
			t.Fatalf("%s: table %s changed %d -> %d (expected no persistence)", context, table, want, got)
		}
	}
}

func auditActions(events []app.AuditEntry) []string {
	out := make([]string, 0, len(events))
	for _, e := range events {
		out = append(out, e.Action)
	}
	return out
}

func assertAuditActions(t *testing.T, events []app.AuditEntry, want ...string) {
	t.Helper()
	got := auditActions(events)
	if len(got) != len(want) {
		t.Fatalf("audit actions = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("audit actions = %v, want %v", got, want)
		}
	}
}

// R1: RecordEntry 的 inputHash golden 值在重构前后必须逐字节一致。
func TestRecordEntryInputHashGolden(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	if _, err := a.RecordEntry(ctx, fixedRecordEntryRequest()); err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}
	got := storedInputHash(t, s, app.ActionEntryRecord, "golden-record-entry-r1")
	if got != recordEntryGoldenHash {
		t.Fatalf("RecordEntry input_hash drifted:\n got  %q\n want %q", got, recordEntryGoldenHash)
	}
}

// P1: CNY 正常路径——双审计事件、共享 trace、连续哈希链、两条 changelog、review_queue 确认。
func TestRecordAndConfirmEntryCNYHappyPath(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	const key = "rc-p1-cny"
	baseline, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	baselineN := len(baseline)

	res, err := a.RecordAndConfirmEntry(ctx, fixedRecordConfirmRequest(key))
	if err != nil {
		t.Fatalf("RecordAndConfirmEntry: %v", err)
	}
	if res.Status != "confirmed" || res.Revision != 2 {
		t.Fatalf("result status/revision = %q/%d, want confirmed/2", res.Status, res.Revision)
	}
	if res.IdempotentReplay || res.Record.IdempotentReplay || res.Confirm.IdempotentReplay {
		t.Fatal("fresh write must not be flagged as idempotent replay")
	}
	if res.EntryID == "" || res.EntryID != res.Entry.EntryID || res.EntryID != res.Record.EntryID || res.EntryID != res.Confirm.EntryID {
		t.Fatalf("inconsistent entry ids: %+v", res)
	}
	if res.Entry.Status != "confirmed" || res.Entry.PendingReason != nil || res.Entry.ConfirmedAt == nil {
		t.Fatalf("final snapshot is not confirmed: %+v", res.Entry)
	}
	if res.Entry.Revision != 2 {
		t.Fatalf("final revision = %d, want 2", res.Entry.Revision)
	}
	if res.Record.Status != "pending" || res.Record.Revision != 1 {
		t.Fatalf("record receipt = %q/rev %d, want pending/1", res.Record.Status, res.Record.Revision)
	}
	if res.Confirm.Status != "confirmed" || res.Confirm.Revision != 2 {
		t.Fatalf("confirm receipt = %q/rev %d, want confirmed/2", res.Confirm.Status, res.Confirm.Revision)
	}
	if res.TraceID == "" || res.Record.Entry.EntryID == "" {
		t.Fatalf("missing trace id: %+v", res)
	}

	// Exactly two new audit events, in rowid order: record then confirm.
	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	if len(events) != baselineN+2 {
		t.Fatalf("audit rows = %d, want %d", len(events), baselineN+2)
	}
	record, confirm := events[baselineN], events[baselineN+1]
	assertAuditActions(t, []app.AuditEntry{record, confirm}, app.ActionEntryRecord, app.ActionEntryConfirm)

	if record.TraceID != res.TraceID || confirm.TraceID != res.TraceID {
		t.Fatalf("trace ids = %q / %q, want shared %q", record.TraceID, confirm.TraceID, res.TraceID)
	}
	for _, e := range []app.AuditEntry{record, confirm} {
		if len(e.ResourceRefs) != 1 || e.ResourceRefs[0] != res.EntryID {
			t.Fatalf("resource_refs = %v, want [%s]", e.ResourceRefs, res.EntryID)
		}
	}
	// 硬断言：连续状态链 + 哈希链。
	if confirm.PrevEventHash != record.EventHash {
		t.Fatalf("confirm.prev_event_hash = %q, want record.event_hash %q", confirm.PrevEventHash, record.EventHash)
	}
	if confirm.BeforeHash != record.AfterHash {
		t.Fatalf("state chain broken: confirm.before_hash = %q, want record.after_hash %q", confirm.BeforeHash, record.AfterHash)
	}
	if record.PermissionUsed != "D" || confirm.PermissionUsed != "C" {
		t.Fatalf("permissions = %q/%q, want D/C", record.PermissionUsed, confirm.PermissionUsed)
	}
	if record.IdempotencyKey != key || confirm.IdempotencyKey != key+"#confirm" {
		t.Fatalf("audit idem keys = %q/%q, want %q/%q", record.IdempotencyKey, confirm.IdempotencyKey, key, key+"#confirm")
	}
	if record.ExpectedRevision != 0 || confirm.ExpectedRevision != 1 {
		t.Fatalf("expected_revision = %d/%d, want 0/1", record.ExpectedRevision, confirm.ExpectedRevision)
	}

	// Two changelog rows: create rev1 then confirm rev2, both keyed by K.
	changelog, err := a.ListChangelog(ctx, 0)
	if err != nil {
		t.Fatalf("ListChangelog: %v", err)
	}
	var mine []app.ChangelogEntry
	for _, c := range changelog {
		if c.EntityID == res.EntryID {
			mine = append(mine, c)
		}
	}
	if len(mine) != 2 {
		t.Fatalf("changelog rows for entry = %d, want 2", len(mine))
	}
	if mine[0].Op != "create" || mine[0].Revision != 1 || mine[1].Op != "confirm" || mine[1].Revision != 2 {
		t.Fatalf("changelog ops = %s/rev%d, %s/rev%d, want create/1, confirm/2", mine[0].Op, mine[0].Revision, mine[1].Op, mine[1].Revision)
	}
	for _, c := range mine {
		if c.IdempotencyKey != key {
			t.Fatalf("changelog idempotency_key = %q, want %q", c.IdempotencyKey, key)
		}
	}

	// review_queue flipped to confirmed.
	if got := countQuery(t, s, `SELECT count(*) FROM review_queue WHERE draft_id = ? AND status = 'confirmed'`, res.EntryID); got != 1 {
		t.Fatalf("review_queue confirmed rows = %d, want 1", got)
	}

	// Only the entry.record_confirm namespace is written.
	if got := countQuery(t, s, `SELECT count(*) FROM app_idempotency WHERE idempotency_key = ?`, key); got != 1 {
		t.Fatalf("idempotency rows = %d, want exactly 1", got)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM app_idempotency WHERE action = ? AND idempotency_key = ?`, app.ActionEntryRecordConfirm, key); got != 1 {
		t.Fatalf("record_confirm namespace rows = %d, want 1", got)
	}
	for _, action := range []string{app.ActionEntryRecord, app.ActionEntryConfirm} {
		if got := countQuery(t, s, `SELECT count(*) FROM app_idempotency WHERE action = ? AND idempotency_key = ?`, action, key); got != 0 {
			t.Fatalf("inner namespace %s leaked %d idempotency rows", action, got)
		}
	}

	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid || chain.Count != baselineN+2 {
		t.Fatalf("VerifyAuditChain = %+v, %v (want valid, count %d)", chain, err, baselineN+2)
	}
}

// P2: 统计即时生效——Mtd 增加该金额，待确认队列不变。
func TestRecordAndConfirmEntryCountsImmediately(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	before, err := s.Dataset(fixedClock)
	if err != nil {
		t.Fatalf("Dataset: %v", err)
	}
	beforeToday := before.Today()
	var beforeMtd int64
	if beforeToday.Data.Mtd.TotalMinor != nil {
		beforeMtd = *beforeToday.Data.Mtd.TotalMinor
	}
	beforePending := beforeToday.Data.Pending.Count

	if _, err := a.RecordAndConfirmEntry(ctx, fixedRecordConfirmRequest("rc-p2-mtd")); err != nil {
		t.Fatalf("RecordAndConfirmEntry: %v", err)
	}

	after, err := s.Dataset(fixedClock)
	if err != nil {
		t.Fatalf("Dataset: %v", err)
	}
	afterToday := after.Today()
	if afterToday.Data.Mtd.TotalMinor == nil {
		t.Fatal("mtd total is nil after confirmed write")
	}
	if got, want := *afterToday.Data.Mtd.TotalMinor, beforeMtd+3850; got != want {
		t.Fatalf("mtd total_minor = %d, want %d", got, want)
	}
	if afterToday.Data.Pending.Count != beforePending {
		t.Fatalf("pending count = %d, want unchanged %d", afterToday.Data.Pending.Count, beforePending)
	}
	if pending := after.PendingQueue(); pending.Count != 0 {
		t.Fatalf("PendingQueue().Count = %d, want 0", pending.Count)
	}
}

// P3: 幂等重放——三个 replay 标志为 true，审计/changelog/账目行数不变。
func TestRecordAndConfirmEntryIdempotentReplay(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	const key = "rc-p3-replay"
	req := fixedRecordConfirmRequest(key)
	first, err := a.RecordAndConfirmEntry(ctx, req)
	if err != nil {
		t.Fatalf("first call: %v", err)
	}
	counts := tableCounts(t, s)

	second, err := a.RecordAndConfirmEntry(ctx, req)
	if err != nil {
		t.Fatalf("replay call: %v", err)
	}
	if !second.IdempotentReplay || !second.Record.IdempotentReplay || !second.Confirm.IdempotentReplay {
		t.Fatalf("replay flags = %v/%v/%v, want all true", second.IdempotentReplay, second.Record.IdempotentReplay, second.Confirm.IdempotentReplay)
	}
	if second.EntryID != first.EntryID || second.TraceID != first.TraceID || second.Entry.EntryID != first.Entry.EntryID {
		t.Fatalf("replay result drifted: %+v vs %+v", second, first)
	}
	if second.Status != "confirmed" || second.Revision != 2 {
		t.Fatalf("replay status/revision = %q/%d, want confirmed/2", second.Status, second.Revision)
	}
	assertCountsUnchanged(t, s, counts, "idempotent replay")
}

// P4: USD 带 CNY 结算——审计依次 record/settlement_record/confirm，哈希链有效，MonthSpend 按结算价。
func TestRecordAndConfirmEntrySettlementChain(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	res, err := a.RecordAndConfirmEntry(ctx, app.WriteRequest{
		IdempotencyKey: "rc-p4-usd",
		OccurredAt:     "2026-11-24T10:00:00+08:00",
		AmountMinor:    9900,
		Currency:       "USD",
		Direction:      "expense",
		MerchantName:   strp("OpenAI"),
		Settlement: &app.EntrySettlementInput{
			SettlementMode:        "actual_billed",
			SettlementCurrency:    "CNY",
			SettlementAmountMinor: 71824,
			SettlementDate:        "2026-11-24",
			RateRef:               strp("cmb-visa-20261124"),
			SourceRef:             strp("stmt-row-99"),
		},
	})
	if err != nil {
		t.Fatalf("RecordAndConfirmEntry with settlement: %v", err)
	}
	if res.Status != "confirmed" || res.Entry.Revision != 2 {
		t.Fatalf("result = %q/rev %d, want confirmed/2", res.Status, res.Entry.Revision)
	}
	if res.Entry.SettlementCurrency == nil || *res.Entry.SettlementCurrency != "CNY" ||
		res.Entry.SettlementAmountMinor == nil || *res.Entry.SettlementAmountMinor != 71824 {
		t.Fatalf("settlement projection missing on final snapshot: %+v", res.Entry)
	}

	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	if len(events) != 3 {
		t.Fatalf("audit rows = %d, want 3", len(events))
	}
	assertAuditActions(t, events, app.ActionEntryRecord, app.ActionEntrySettle, app.ActionEntryConfirm)
	recordEvent, settleEvent, confirmEvent := events[0], events[1], events[2]
	if recordEvent.TraceID != res.TraceID || settleEvent.TraceID != res.TraceID || confirmEvent.TraceID != res.TraceID {
		t.Fatalf("trace ids not shared: %q/%q/%q vs %q", recordEvent.TraceID, settleEvent.TraceID, confirmEvent.TraceID, res.TraceID)
	}
	if settleEvent.PrevEventHash != recordEvent.EventHash {
		t.Fatalf("settlement.prev_event_hash = %q, want record.event_hash %q", settleEvent.PrevEventHash, recordEvent.EventHash)
	}
	if confirmEvent.PrevEventHash != settleEvent.EventHash {
		t.Fatalf("confirm.prev_event_hash = %q, want settlement.event_hash %q", confirmEvent.PrevEventHash, settleEvent.EventHash)
	}

	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid || chain.Count != 3 {
		t.Fatalf("VerifyAuditChain = %+v, %v", chain, err)
	}

	ds, err := s.Dataset(fixedClock)
	if err != nil {
		t.Fatalf("Dataset: %v", err)
	}
	mtd := ds.MonthSpend()
	if mtd.TotalMinor == nil || *mtd.TotalMinor != 71824 {
		t.Fatalf("MonthSpend.TotalMinor = %v, want 71824 (settlement CNY)", mtd.TotalMinor)
	}
}

// P5: 允许的 entrypoint——ui / webview / native / cli 均成功。
func TestRecordAndConfirmEntryAllowedEntrypoints(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	for _, entrypoint := range []string{"ui", "webview", "native", "cli"} {
		req := fixedRecordConfirmRequest("rc-p5-" + entrypoint)
		req.Entrypoint = entrypoint
		res, err := a.RecordAndConfirmEntry(ctx, req)
		if err != nil {
			t.Fatalf("entrypoint %s: %v", entrypoint, err)
		}
		if res.Status != "confirmed" || res.Revision != 2 {
			t.Fatalf("entrypoint %s: status/revision = %q/%d", entrypoint, res.Status, res.Revision)
		}
	}
	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid || chain.Count != 8 {
		t.Fatalf("VerifyAuditChain = %+v, %v (want 8 events)", chain, err)
	}
}

// P6: 不传账户——自动创建 acct_manual_cny 并正常确认。
func TestRecordAndConfirmEntryAutoCreatesManualAccount(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	res, err := a.RecordAndConfirmEntry(ctx, fixedRecordConfirmRequest("rc-p6-auto-acct"))
	if err != nil {
		t.Fatalf("RecordAndConfirmEntry: %v", err)
	}
	if res.Entry.AccountID != "acct_manual_cny" {
		t.Fatalf("account_id = %q, want acct_manual_cny", res.Entry.AccountID)
	}
	if got := countQuery(t, s, `SELECT count(*) FROM ledger_accounts WHERE account_id = 'acct_manual_cny'`); got != 1 {
		t.Fatalf("acct_manual_cny rows = %d, want 1", got)
	}
	if res.Status != "confirmed" {
		t.Fatalf("status = %q, want confirmed", res.Status)
	}
}

// N1: entrypoint=mcp/import/scheduler 被领域闸门硬拒绝，且不落任何数据。
func TestRecordAndConfirmEntryRejectsExternalEntrypoints(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	for _, entrypoint := range []string{"mcp", "import", "scheduler"} {
		counts := tableCounts(t, s)
		req := fixedRecordConfirmRequest("rc-n1-" + entrypoint)
		req.Entrypoint = entrypoint
		_, err := a.RecordAndConfirmEntry(ctx, req)
		if !errors.Is(err, app.ErrPermissionDenied) {
			t.Fatalf("entrypoint %s: err = %v, want PERMISSION_DENIED", entrypoint, err)
		}
		if code := app.ErrorCode(err); code != app.CodePermissionDenied {
			t.Fatalf("entrypoint %s: code = %q, want %q", entrypoint, code, app.CodePermissionDenied)
		}
		assertCountsUnchanged(t, s, counts, "entrypoint "+entrypoint)
	}
}

// N2: actor_type 为 agent/system/rule/scheduler 一律拒绝。
func TestRecordAndConfirmEntryRejectsNonUserActors(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	for _, actorType := range []string{"agent", "system", "rule", "scheduler"} {
		counts := tableCounts(t, s)
		req := fixedRecordConfirmRequest("rc-n2-" + actorType)
		req.ActorType = actorType
		req.Entrypoint = "cli" // even a "local" entrypoint must not bypass the actor gate
		_, err := a.RecordAndConfirmEntry(ctx, req)
		if !errors.Is(err, app.ErrPermissionDenied) {
			t.Fatalf("actor_type %s: err = %v, want PERMISSION_DENIED", actorType, err)
		}
		assertCountsUnchanged(t, s, counts, "actor_type "+actorType)
	}
}

// N3: status="pending" 或 pending_reason 非空 → INVALID_ARGUMENT。
func TestRecordAndConfirmEntryRejectsStatusAndPendingReason(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	cases := []struct {
		name   string
		mutate func(*app.WriteRequest)
	}{
		{"status_pending", func(r *app.WriteRequest) { r.Status = "pending" }},
		{"status_other", func(r *app.WriteRequest) { r.Status = "voided" }},
		{"pending_reason_set", func(r *app.WriteRequest) { r.PendingReason = "missing_evidence" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			counts := tableCounts(t, s)
			req := fixedRecordConfirmRequest("rc-n3-" + tc.name)
			tc.mutate(&req)
			_, err := a.RecordAndConfirmEntry(ctx, req)
			if code := app.ErrorCode(err); code != app.CodeInvalidArgument {
				t.Fatalf("err = %v (code %q), want %q", err, code, app.CodeInvalidArgument)
			}
			assertCountsUnchanged(t, s, counts, tc.name)
		})
	}

	// status="confirmed" is explicitly allowed.
	req := fixedRecordConfirmRequest("rc-n3-allowed-confirmed")
	req.Status = "confirmed"
	if _, err := a.RecordAndConfirmEntry(ctx, req); err != nil {
		t.Fatalf("status=confirmed must be accepted: %v", err)
	}
}

// N4: K 已在任一命名空间存在 → 双向 IDEMPOTENCY_CONFLICT。
func TestRecordAndConfirmEntryCrossNamespaceConflict(t *testing.T) {
	ctx := context.Background()

	t.Run("record_then_record_confirm", func(t *testing.T) {
		a, s := openTestApp(t)
		const key = "rc-n4-a"
		if _, err := a.RecordEntry(ctx, fixedRecordEntryRequestWithKey(key)); err != nil {
			t.Fatalf("RecordEntry: %v", err)
		}
		counts := tableCounts(t, s)
		_, err := a.RecordAndConfirmEntry(ctx, fixedRecordConfirmRequest(key))
		if code := app.ErrorCode(err); code != app.CodeIdempotencyConflict {
			t.Fatalf("err = %v (code %q), want %q", err, code, app.CodeIdempotencyConflict)
		}
		assertCountsUnchanged(t, s, counts, "record -> record_confirm")
	})

	t.Run("record_confirm_then_record", func(t *testing.T) {
		a, s := openTestApp(t)
		const key = "rc-n4-b"
		if _, err := a.RecordAndConfirmEntry(ctx, fixedRecordConfirmRequest(key)); err != nil {
			t.Fatalf("RecordAndConfirmEntry: %v", err)
		}
		counts := tableCounts(t, s)
		_, err := a.RecordEntry(ctx, fixedRecordEntryRequestWithKey(key))
		if code := app.ErrorCode(err); code != app.CodeIdempotencyConflict {
			t.Fatalf("err = %v (code %q), want %q", err, code, app.CodeIdempotencyConflict)
		}
		assertCountsUnchanged(t, s, counts, "record_confirm -> record")
	})
}

// N5: 相同 K、不同 payload → IDEMPOTENCY_CONFLICT。
func TestRecordAndConfirmEntrySameKeyDifferentPayload(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	const key = "rc-n5-diff"
	if _, err := a.RecordAndConfirmEntry(ctx, fixedRecordConfirmRequest(key)); err != nil {
		t.Fatalf("first call: %v", err)
	}
	counts := tableCounts(t, s)
	changed := fixedRecordConfirmRequest(key)
	changed.AmountMinor = 9900
	_, err := a.RecordAndConfirmEntry(ctx, changed)
	if code := app.ErrorCode(err); code != app.CodeIdempotencyConflict {
		t.Fatalf("err = %v (code %q), want %q", err, code, app.CodeIdempotencyConflict)
	}
	assertCountsUnchanged(t, s, counts, "same key different payload")
}

// N6: 账户币种不匹配、分类停用、金额<=0 → 对应错误，什么都不落库。
func TestRecordAndConfirmEntryRejectsInvalidReferences(t *testing.T) {
	a, s := openTestApp(t)
	ctx := context.Background()

	// Seed a USD account and an archived category.
	if _, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "rc-n6-usd-acct",
		Name:           "美元账户",
		AccountType:    "cash",
		Currency:       "USD",
	}); err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	var usdAccountID string
	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT account_id FROM ledger_accounts WHERE currency = 'USD' LIMIT 1`).Scan(&usdAccountID)
	}); err != nil {
		t.Fatalf("read usd account: %v", err)
	}
	if _, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "rc-n6-archived-cat",
		Name:           "停用分类",
		Kind:           "expense",
	}); err != nil {
		t.Fatalf("CreateCategory: %v", err)
	}
	var archivedCatID string
	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT category_id FROM category WHERE name = '停用分类'`).Scan(&archivedCatID)
	}); err != nil {
		t.Fatalf("read archived category: %v", err)
	}
	if _, err := a.ArchiveCategory(ctx, archivedCatID, app.CategoryWriteRequest{
		IdempotencyKey:   "rc-n6-archive",
		ExpectedRevision: 1,
	}); err != nil {
		t.Fatalf("archive category: %v", err)
	}

	t.Run("account_currency_mismatch", func(t *testing.T) {
		counts := tableCounts(t, s)
		req := fixedRecordConfirmRequest("rc-n6-ccy")
		req.AccountID = usdAccountID
		req.Currency = "CNY"
		_, err := a.RecordAndConfirmEntry(ctx, req)
		if code := app.ErrorCode(err); code != app.CodeInvalidArgument {
			t.Fatalf("err = %v (code %q), want %q", err, code, app.CodeInvalidArgument)
		}
		assertCountsUnchanged(t, s, counts, "account currency mismatch")
	})

	t.Run("category_archived", func(t *testing.T) {
		counts := tableCounts(t, s)
		req := fixedRecordConfirmRequest("rc-n6-cat")
		req.CategoryID = strp(archivedCatID)
		_, err := a.RecordAndConfirmEntry(ctx, req)
		if code := app.ErrorCode(err); code != app.CodeInvalidArgument {
			t.Fatalf("err = %v (code %q), want %q", err, code, app.CodeInvalidArgument)
		}
		assertCountsUnchanged(t, s, counts, "category archived")
	})

	for _, amount := range []int64{0, -100} {
		counts := tableCounts(t, s)
		req := fixedRecordConfirmRequest("rc-n6-amt")
		req.AmountMinor = amount
		_, err := a.RecordAndConfirmEntry(ctx, req)
		if code := app.ErrorCode(err); code != app.CodeInvalidArgument {
			t.Fatalf("amount %d: err = %v (code %q), want %q", amount, err, code, app.CodeInvalidArgument)
		}
		assertCountsUnchanged(t, s, counts, "amount <= 0")
	}
}

// N7: 原子性——注入「第 2 次 Append 失败」的审计写入器，整事务回滚。
func TestRecordAndConfirmEntryAtomicRollbackOnSecondAuditFailure(t *testing.T) {
	ctx := context.Background()
	calls := 0
	failing := app.AuditWriterFunc(func(ctx context.Context, tx *sql.Tx, rec app.AuditRecord) (app.AuditEntry, error) {
		calls++
		if calls == 2 {
			return app.AuditEntry{}, app.NewError(app.CodeAuditWriteFailed, false, "injected failure on second audit append")
		}
		return app.SQLAuditWriter{}.Append(ctx, tx, rec)
	})
	a, s := openTestApp(t, app.WithAuditWriter(failing))

	_, err := a.RecordAndConfirmEntry(ctx, fixedRecordConfirmRequest("rc-n7-atomic"))
	if code := app.ErrorCode(err); code != app.CodeAuditWriteFailed {
		t.Fatalf("err = %v (code %q), want %q", err, code, app.CodeAuditWriteFailed)
	}
	if calls != 2 {
		t.Fatalf("audit append calls = %d, want 2 (record succeeded, confirm failed)", calls)
	}

	// Every table must be empty: the whole transaction rolled back.
	for _, table := range []string{"ledger_entries", "ledger_entry_metadata", "lineage_records", "review_queue", "audit_events", "changelog", "app_idempotency", "entry_settlement"} {
		if got := countQuery(t, s, `SELECT count(*) FROM `+table); got != 0 {
			t.Fatalf("table %s leaked %d rows after rollback", table, got)
		}
	}

	// The audit log stays a valid (empty) chain, asserted via rowid order.
	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	if len(events) != 0 {
		t.Fatalf("audit events = %v, want none after rollback", auditActions(events))
	}
	chain, err := a.VerifyAuditChain(ctx)
	if err != nil || !chain.Valid || chain.Count != 0 {
		t.Fatalf("VerifyAuditChain = %+v, %v (want valid empty chain)", chain, err)
	}
}

// fixedRecordEntryRequestWithKey reuses the golden request shape with a custom key.
func fixedRecordEntryRequestWithKey(key string) app.WriteRequest {
	req := fixedRecordEntryRequest()
	req.IdempotencyKey = key
	return req
}
