package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	ActionEntryRecord  = "entry.record"
	ActionEntryEdit    = "entry.edit"
	ActionEntryVoid    = "entry.void"
	ActionEntryConfirm = "entry.confirm"
)

// WriteRequest carries the shared idempotency, concurrency, actor, and entry
// payload fields for RecordEntry, EditEntry, VoidEntry, and ConfirmEntries.
type WriteRequest struct {
	IdempotencyKey    string         `json:"idempotency_key"`
	ExpectedRevision  int            `json:"expected_revision,omitempty"`
	ExpectedRevisions map[string]int `json:"expected_revisions,omitempty"`

	ActorType    string   `json:"actor_type,omitempty"`
	ActorID      string   `json:"actor_id,omitempty"`
	Entrypoint   string   `json:"entrypoint,omitempty"`
	TraceID      string   `json:"trace_id,omitempty"`
	Reason       string   `json:"reason,omitempty"`
	EvidenceRefs []string `json:"evidence_refs,omitempty"`

	OccurredAt    string  `json:"occurred_at,omitempty"`
	AmountMinor   int64   `json:"amount_minor,omitempty"`
	Currency      string  `json:"currency,omitempty"`
	Direction     string  `json:"direction,omitempty"`
	IsRefund      bool    `json:"is_refund,omitempty"`
	AccountID     string  `json:"account_id,omitempty"`
	CategoryID    *string `json:"category_id,omitempty"`
	MerchantName  *string `json:"merchant_name,omitempty"`
	Note          *string `json:"note,omitempty"`
	Status        string  `json:"status,omitempty"`
	PendingReason string  `json:"pending_reason,omitempty"`
	ExternalRef   *string `json:"external_ref,omitempty"`

	Settlement *EntrySettlementInput `json:"settlement,omitempty"`
}

func (r WriteRequest) writeMeta() writeActorFields {
	return writeActorFields{r.IdempotencyKey, r.ExpectedRevision, r.ActorType, r.ActorID, r.Entrypoint, r.TraceID}
}

// EntrySnapshot is the authoritative persisted state of a ledger entry plus metadata.
type EntrySnapshot struct {
	EntryID               string   `json:"entry_id"`
	OccurredAt            string   `json:"occurred_at"`
	BusinessDate          string   `json:"business_date"`
	AmountMinor           int64    `json:"amount_minor"`
	Currency              string   `json:"currency"`
	Direction             string   `json:"direction"`
	AccountID             string   `json:"account_id"`
	CategoryID            *string  `json:"category_id"`
	MerchantName          *string  `json:"merchant_name"`
	Note                  *string  `json:"note"`
	Status                string   `json:"status"`
	PendingReason         *string  `json:"pending_reason"`
	ConfirmedAt           *string  `json:"confirmed_at"`
	ExcludedReason        *string  `json:"excluded_reason"`
	VoidedAt              *string  `json:"voided_at"`
	VoidReason            *string  `json:"void_reason"`
	DedupeKey             string   `json:"dedupe_key"`
	ImportBatchID         *string  `json:"import_batch_id"`
	LineageID             string   `json:"lineage_id"`
	ExternalRef           *string  `json:"external_ref"`
	SourceID              string   `json:"source_id"`
	Revision              int      `json:"revision"`
	SourceRefs            []string `json:"source_refs"`
	UpdatedAt             *string  `json:"updated_at"`
	SettlementCurrency    *string  `json:"settlement_currency,omitempty"`
	SettlementAmountMinor *int64   `json:"settlement_amount_minor,omitempty"`
	SettlementMode        *string  `json:"settlement_mode,omitempty"`
	SettlementDate        *string  `json:"settlement_date,omitempty"`
	EffectiveRateNum      *int64   `json:"effective_rate_num,omitempty"`
	EffectiveRateDen      *int64   `json:"effective_rate_den,omitempty"`
	FXSnapshotID          *string  `json:"fx_snapshot_id,omitempty"`
	SettlementRateRef     *string  `json:"settlement_rate_ref,omitempty"`
}

// EffectiveMinorIn returns the entry amount expressed in target currency when knowable without FX.
func (s EntrySnapshot) EffectiveMinorIn(target string) (int64, bool) {
	return model.EffectiveMinorIn(target, s.Currency, s.AmountMinor, s.SettlementCurrency, s.SettlementAmountMinor)
}

// WriteResult is the durable receipt returned by RecordEntry, EditEntry, VoidEntry, and ConfirmEntries.
type WriteResult struct {
	EntryID          string        `json:"entry_id"`
	Status           string        `json:"status"`
	Revision         int           `json:"revision"`
	AuditID          string        `json:"audit_id"`
	BeforeHash       string        `json:"before_hash,omitempty"`
	AfterHash        string        `json:"after_hash"`
	PrevEventHash    string        `json:"prev_event_hash,omitempty"`
	EventHash        string        `json:"event_hash"`
	ChangeID         string        `json:"change_id"`
	ChangeSeq        int64         `json:"change_seq"`
	OccurredAt       string        `json:"occurred_at"`
	IdempotentReplay bool          `json:"idempotent_replay"`
	Entry            EntrySnapshot `json:"entry"`
}

func buildEntryWriteResult(snap EntrySnapshot, ca committedAudit, nowStr string) WriteResult {
	return WriteResult{
		EntryID: snap.EntryID, Status: snap.Status, Revision: snap.Revision,
		AuditID: ca.Audit.AuditID, BeforeHash: ca.Audit.BeforeHash, AfterHash: ca.Audit.AfterHash,
		PrevEventHash: ca.Audit.PrevEventHash, EventHash: ca.Audit.EventHash,
		ChangeID: ca.ChangeID, ChangeSeq: ca.ChangeSeq, OccurredAt: nowStr, Entry: snap,
	}
}

func markEntryReplay(r *WriteResult) { r.IdempotentReplay = true }

// ChangelogEntry represents a row in the append-only changelog table.
type ChangelogEntry struct {
	Seq            int64  `json:"seq"`
	ChangeID       string `json:"change_id"`
	EntityType     string `json:"entity_type"`
	EntityID       string `json:"entity_id"`
	Op             string `json:"op"`
	Revision       int    `json:"revision"`
	PayloadJSON    string `json:"payload_json"`
	AuditID        string `json:"audit_id"`
	IdempotencyKey string `json:"idempotency_key"`
	ActorID        string `json:"actor_id"`
	Entrypoint     string `json:"entrypoint"`
	OccurredAt     string `json:"occurred_at"`
}

type resolvedActor struct {
	Type       string
	ID         string
	Entrypoint string
	TraceID    string
}

func (a *App) resolveActor(req WriteRequest) (resolvedActor, error) {
	act := resolvedActor{
		Type: strings.TrimSpace(req.ActorType), ID: strings.TrimSpace(req.ActorID),
		Entrypoint: strings.TrimSpace(req.Entrypoint), TraceID: strings.TrimSpace(req.TraceID),
	}
	if act.Type == "" {
		act.Type = a.config.DefaultActorType
	}
	if act.ID == "" {
		act.ID = a.config.DefaultActorID
	}
	if act.Entrypoint == "" {
		act.Entrypoint = a.config.DefaultEntrypoint
	}
	switch act.Type {
	case "user", "agent", "scheduler", "system", "rule":
	default:
		return act, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 actor_type: %q", act.Type)).WithDetail("field", "actor_type")
	}
	if act.ID == "" || len(act.ID) > 200 {
		return act, NewError(CodeInvalidArgument, false, "actor_id 长度无效").WithDetail("field", "actor_id")
	}
	switch act.Entrypoint {
	case "native", "webview", "cli", "mcp", "import", "scheduler", "ui":
	default:
		return act, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 entrypoint: %q", act.Entrypoint)).WithDetail("field", "entrypoint")
	}
	return act, nil
}

func validateIdempotencyKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if key == "" {
		return "", NewError(CodeInvalidArgument, false, "写操作必须提供 idempotency_key").WithDetail("field", "idempotency_key")
	}
	if len(key) > 200 || key != raw {
		return "", NewError(CodeInvalidArgument, false, "idempotency_key 格式无效（不可含首尾空白且长度不超过 200）").WithDetail("field", "idempotency_key")
	}
	for _, c := range key {
		if c < 33 || c > 126 {
			return "", NewError(CodeInvalidArgument, false, "idempotency_key 仅允许可见 ASCII 字符").WithDetail("field", "idempotency_key")
		}
	}
	return key, nil
}

func validCurrency(c string) bool {
	return len(c) == 3 && c[0] >= 'A' && c[0] <= 'Z' && c[1] >= 'A' && c[1] <= 'Z' && c[2] >= 'A' && c[2] <= 'Z'
}

func validDirection(d string) bool {
	switch d {
	case "expense", "income", "refund", "transfer":
		return true
	default:
		return false
	}
}

func validPendingReason(r string) bool {
	switch r {
	case "missing_evidence", "amount_inferred", "source_conflict", "duplicate_candidate", "invalid_mapping":
		return true
	default:
		return false
	}
}

func parseOccurredAt(raw string, fallback time.Time) (time.Time, string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		at := fallback.In(model.Shanghai)
		return at, at.Format(time.RFC3339Nano), nil
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t, s, nil
	}
	for _, layout := range []string{"2006-01-02", "2006-01-02 15:04:05", "2006-01-02 15:04"} {
		if t, err := time.ParseInLocation(layout, s, model.Shanghai); err == nil {
			return t, t.Format(time.RFC3339), nil
		}
	}
	return time.Time{}, "", NewError(CodeInvalidArgument, false, fmt.Sprintf("occurred_at 格式无效: %q", raw)).WithDetail("field", "occurred_at")
}

func categoryCompatibleWithDirection(catKind, direction string) bool {
	if direction == "refund" {
		return catKind == "expense"
	}
	return catKind == direction
}

func trimOptionalString(p *string) *string {
	if p == nil {
		return nil
	}
	s := strings.TrimSpace(*p)
	if s == "" {
		return nil
	}
	return &s
}

func lookupIdempotency[T any](ctx context.Context, tx *sql.Tx, action, key, inputHash string) (T, bool, error) {
	var zero T
	var savedHash, savedJSON string
	err := tx.QueryRowContext(ctx, `SELECT input_hash, result_json FROM app_idempotency WHERE action = ? AND idempotency_key = ?`, action, key).Scan(&savedHash, &savedJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return zero, false, nil
	}
	if err != nil {
		return zero, false, err
	}
	if savedHash != inputHash {
		return zero, false, NewError(CodeIdempotencyConflict, false, "相同 idempotency_key 已被用于另一笔不同请求").WithDetail("idempotency_key", key)
	}
	var out T
	if err := json.Unmarshal([]byte(savedJSON), &out); err != nil {
		return zero, false, err
	}
	return out, true, nil
}

func saveIdempotency(ctx context.Context, tx *sql.Tx, action, key string, actor resolvedActor, inputHash string, result any, nowStr string) error {
	raw, err := json.Marshal(result)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO app_idempotency(action, idempotency_key, actor_id, entrypoint, input_hash, result_json, created_at)
		VALUES(?, ?, ?, ?, ?, ?, ?)`,
		action, key, actor.ID, actor.Entrypoint, inputHash, string(raw), nowStr)
	return err
}

func appendChangelog(ctx context.Context, tx *sql.Tx, entityType, entityID, op string, revision int, payload any, auditID, key string, actor resolvedActor, nowStr string) (string, int64, error) {
	changeID := "chg_" + model.NewRequestID()
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", 0, err
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO changelog(change_id, entity_type, entity_id, op, revision, payload_json, audit_id, idempotency_key, actor_id, entrypoint, occurred_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		changeID, entityType, entityID, op, revision, string(raw), auditID, key, actor.ID, actor.Entrypoint, nowStr)
	if err != nil {
		return "", 0, err
	}
	seq, err := res.LastInsertId()
	return changeID, seq, err
}

func nullableStr(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

func loadEntrySnapshot(ctx context.Context, tx *sql.Tx, entryID string) (EntrySnapshot, error) {
	var s EntrySnapshot
	var refsRaw string
	err := tx.QueryRowContext(ctx, `
		SELECT e.entry_id, e.occurred_at, e.business_date, e.amount_minor, e.currency, e.direction,
		       e.account_id, e.category_id, e.merchant_name, e.note, e.status,
		       e.pending_reason, e.confirmed_at, e.excluded_reason,
		       e.dedupe_key, e.import_batch_id, e.lineage_id, e.external_ref, e.source_id,
		       m.revision, m.source_refs, m.voided_at, m.void_reason, m.updated_at,
		       s.settlement_currency, s.settlement_amount_minor, s.settlement_mode, s.settlement_date,
		       s.effective_rate_num, s.effective_rate_den, s.fx_snapshot_id, s.rate_ref
		FROM ledger_entries e
		JOIN ledger_entry_metadata m USING(entry_id)
		LEFT JOIN entry_settlement s ON s.settlement_id = (
			SELECT x.settlement_id FROM entry_settlement x
			WHERE x.entry_id = e.entry_id AND x.superseded_at IS NULL
			ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)
		WHERE e.entry_id = ?`, entryID,
	).Scan(
		&s.EntryID, &s.OccurredAt, &s.BusinessDate, &s.AmountMinor, &s.Currency, &s.Direction,
		&s.AccountID, &s.CategoryID, &s.MerchantName, &s.Note, &s.Status,
		&s.PendingReason, &s.ConfirmedAt, &s.ExcludedReason,
		&s.DedupeKey, &s.ImportBatchID, &s.LineageID, &s.ExternalRef, &s.SourceID,
		&s.Revision, &refsRaw, &s.VoidedAt, &s.VoidReason, &s.UpdatedAt,
		&s.SettlementCurrency, &s.SettlementAmountMinor, &s.SettlementMode, &s.SettlementDate,
		&s.EffectiveRateNum, &s.EffectiveRateDen, &s.FXSnapshotID, &s.SettlementRateRef,
	)
	if err != nil {
		return EntrySnapshot{}, mapNotFoundErr(err, fmt.Sprintf("找不到账目 %s", entryID), "entry_id", entryID)
	}
	if err := json.Unmarshal([]byte(refsRaw), &s.SourceRefs); err != nil {
		return EntrySnapshot{}, err
	}
	if s.SourceRefs == nil {
		s.SourceRefs = []string{}
	}
	return s, nil
}

func (s EntrySnapshot) toModelEntry(epochMS int64) model.LedgerEntry {
	return model.LedgerEntry{
		EntryID: s.EntryID, OccurredAt: s.OccurredAt, BusinessDate: s.BusinessDate,
		AmountMinor: s.AmountMinor, Currency: s.Currency, Direction: s.Direction,
		AccountID: s.AccountID, CategoryID: s.CategoryID, MerchantName: s.MerchantName,
		Note: s.Note, Status: s.Status, PendingReason: s.PendingReason,
		ConfirmedAt: s.ConfirmedAt, ExcludedReason: s.ExcludedReason, DedupeKey: s.DedupeKey,
		ImportBatchID: s.ImportBatchID, LineageID: s.LineageID, ExternalRef: s.ExternalRef,
		SourceID: s.SourceID, OccurredAtEpochMS: epochMS, Revision: s.Revision, SourceRefs: s.SourceRefs,
	}
}

// normalizedRecordInput is the fully validated and normalized RecordEntry payload.
// RecordEntry and RecordAndConfirmEntry share it so both entry points run the
// exact same validation, normalization, and transaction body.
type normalizedRecordInput struct {
	preparedWrite
	amountMinor   int64
	isRefund      bool
	currency      string
	direction     string
	pendingReason string
	merchantName  *string
	note          *string
	categoryID    *string
	externalRef   *string
	accountID     string
	settlement    *EntrySettlementInput
	occurredAt    string
	occurredAtRaw string
	occurredTime  time.Time
	reason        string
	evidenceRefs  []string
}

// normalizeRecordInput performs RecordEntry's complete validation and
// normalization phase without touching the store. allowConfirmedStatus lets
// RecordAndConfirmEntry accept status="confirmed" while RecordEntry keeps
// rejecting any status other than "pending".
func (a *App) normalizeRecordInput(req WriteRequest, allowConfirmedStatus bool) (normalizedRecordInput, error) {
	w, err := a.prepareWrite(req.writeMeta(), false, "")
	if err != nil {
		return normalizedRecordInput{}, err
	}
	if req.AmountMinor <= 0 {
		return normalizedRecordInput{}, NewError(CodeInvalidArgument, false, "金额必须为正整数（分）").WithDetail("field", "amount_minor")
	}
	status := strings.TrimSpace(req.Status)
	if allowConfirmedStatus {
		if status != "" && status != "confirmed" {
			return normalizedRecordInput{}, NewError(CodeInvalidArgument, false, "status 只能为空或 confirmed").WithDetail("field", "status")
		}
	} else if status != "" && status != "pending" {
		return normalizedRecordInput{}, NewError(CodeInvalidArgument, false, "新增账目初始状态必须为 pending，不能直接写入 confirmed").WithDetail("field", "status")
	}
	currency, err := normalizeCurrencyOrDefault(req.Currency, a.config.DefaultCurrency)
	if err != nil {
		return normalizedRecordInput{}, err
	}
	direction := strings.ToLower(strings.TrimSpace(req.Direction))
	if direction != "" && !validDirection(direction) {
		return normalizedRecordInput{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的交易方向: %q", direction)).WithDetail("field", "direction")
	}
	pendingReason := strings.TrimSpace(req.PendingReason)
	if pendingReason == "" {
		pendingReason = "missing_evidence"
	}
	if !validPendingReason(pendingReason) {
		return normalizedRecordInput{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 pending_reason: %q", pendingReason)).WithDetail("field", "pending_reason")
	}
	merchant, note, catID, extRef := trimOptionalString(req.MerchantName), trimOptionalString(req.Note), trimOptionalString(req.CategoryID), trimOptionalString(req.ExternalRef)
	accountID := strings.TrimSpace(req.AccountID)
	if accountID == "" {
		accountID = a.config.DefaultAccountID
	}
	var normSettlement *EntrySettlementInput
	if req.Settlement != nil {
		ns, err := normalizeEntrySettlementInput(*req.Settlement, a.config.DefaultCurrency)
		if err != nil {
			return normalizedRecordInput{}, err
		}
		normSettlement = &ns
	}
	occurredTime, occurredAtStr, err := parseOccurredAt(req.OccurredAt, w.now)
	if err != nil {
		return normalizedRecordInput{}, err
	}
	return normalizedRecordInput{
		preparedWrite: w,
		amountMinor:   req.AmountMinor,
		isRefund:      req.IsRefund,
		currency:      currency,
		direction:     direction,
		pendingReason: pendingReason,
		merchantName:  merchant,
		note:          note,
		categoryID:    catID,
		externalRef:   extRef,
		accountID:     accountID,
		settlement:    normSettlement,
		occurredAt:    occurredAtStr,
		occurredAtRaw: strings.TrimSpace(req.OccurredAt),
		occurredTime:  occurredTime,
		reason:        strings.TrimSpace(req.Reason),
		evidenceRefs:  req.EvidenceRefs,
	}, nil
}

// recordEntryInputHash reproduces RecordEntry's persisted inputHash verbatim.
// The field names, order, and values are frozen by design §3.2.4: existing
// user databases already contain idempotency rows hashed with this exact
// struct, so ordering must never change.
func recordEntryInputHash(n normalizedRecordInput) string {
	return HashSnapshot(struct {
		Action        string                `json:"action"`
		ActorType     string                `json:"actor_type"`
		ActorID       string                `json:"actor_id"`
		Entrypoint    string                `json:"entrypoint"`
		OccurredAt    string                `json:"occurred_at"`
		AmountMinor   int64                 `json:"amount_minor"`
		Currency      string                `json:"currency"`
		Direction     string                `json:"direction"`
		IsRefund      bool                  `json:"is_refund"`
		AccountID     string                `json:"account_id"`
		CategoryID    *string               `json:"category_id"`
		MerchantName  *string               `json:"merchant_name"`
		Note          *string               `json:"note"`
		PendingReason string                `json:"pending_reason"`
		ExternalRef   *string               `json:"external_ref"`
		Reason        string                `json:"reason"`
		EvidenceRefs  []string              `json:"evidence_refs"`
		Settlement    *EntrySettlementInput `json:"settlement,omitempty"`
	}{ActionEntryRecord, n.actor.Type, n.actor.ID, n.actor.Entrypoint, n.occurredAtRaw, n.amountMinor, n.currency, n.direction, n.isRefund, n.accountID, n.categoryID, n.merchantName, n.note, n.pendingReason, n.externalRef, n.reason, n.evidenceRefs, n.settlement})
}

// rejectForeignIdempotencyKey returns YUNSHU_IDEMPOTENCY_CONFLICT when key is
// already registered under another action namespace. It makes 「保存并直接确认」
// and plain RecordEntry mutually exclusive for the same key, so a client bug or
// an offline-queue mode switch can never book the same key twice.
func rejectForeignIdempotencyKey(ctx context.Context, tx *sql.Tx, key string, foreignActions ...string) error {
	for _, action := range foreignActions {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM app_idempotency WHERE action = ? AND idempotency_key = ?)`, action, key).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return NewError(CodeIdempotencyConflict, false, "相同 idempotency_key 已被用于另一笔不同请求").WithDetail("idempotency_key", key)
		}
	}
	return nil
}

// RecordEntry creates a new ledger entry in initial "pending" status.
func (a *App) RecordEntry(ctx context.Context, req WriteRequest) (WriteResult, error) {
	n, err := a.normalizeRecordInput(req, false)
	if err != nil {
		return WriteResult{}, err
	}
	inputHash := recordEntryInputHash(n)
	return runIdempotentTx(ctx, a, ActionEntryRecord, n.key, n.actor, inputHash, n.nowStr, markEntryReplay, func(tx *sql.Tx) (WriteResult, error) {
		if err := rejectForeignIdempotencyKey(ctx, tx, n.key, ActionEntryRecordConfirm); err != nil {
			return WriteResult{}, err
		}
		return a.recordEntryTx(ctx, tx, n)
	})
}

// recordEntryTx writes the pending entry, its lineage/metadata/review rows, the
// entry.record audit event, the create changelog row, and the optional
// settlement inside the caller's transaction. It is shared by RecordEntry and
// RecordAndConfirmEntry and never touches idempotency namespaces itself.
func (a *App) recordEntryTx(ctx context.Context, tx *sql.Tx, n normalizedRecordInput) (WriteResult, error) {
	w := n.preparedWrite
	currency, direction, pendingReason := n.currency, n.direction, n.pendingReason
	merchant, note, catID, extRef := n.merchantName, n.note, n.categoryID, n.externalRef
	accountID, normSettlement := n.accountID, n.settlement
	occurredTime, occurredAtStr := n.occurredTime, n.occurredAt
	evidenceRefs, reason := n.evidenceRefs, n.reason

	resolvedDir := direction
	if catID != nil {
		var catKind, catStatus string
		if err := tx.QueryRowContext(ctx, `SELECT kind, status FROM category WHERE category_id = ?`, *catID).Scan(&catKind, &catStatus); err != nil {
			return WriteResult{}, mapNotFoundErr(err, fmt.Sprintf("分类不存在: %s", *catID), "category_id", *catID)
		}
		if catStatus != "active" {
			return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("分类未启用: %s", *catID)).WithDetail("category_id", *catID)
		}
		if resolvedDir == "" {
			if n.isRefund {
				resolvedDir = "refund"
			} else {
				resolvedDir = catKind
			}
		}
		if !categoryCompatibleWithDirection(catKind, resolvedDir) {
			return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("分类 %s (%s) 与交易方向 %s 不匹配", *catID, catKind, resolvedDir)).WithDetail("field", "direction")
		}
	}
	if resolvedDir == "" {
		if n.isRefund {
			resolvedDir = "refund"
		} else {
			resolvedDir = "expense"
		}
	}
	businessDate := occurredTime.In(model.Shanghai).Format(time.DateOnly)
	sourceID := "src_manual_" + businessDate
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_sources(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status)
		VALUES(?, '手工记账', 'manual', ?, ?, ?, 'active')
		ON CONFLICT(source_id) DO UPDATE SET last_success_at = excluded.last_success_at`,
		sourceID, w.nowStr, businessDate, businessDate); err != nil {
		return WriteResult{}, err
	}
	resolvedAccountID := accountID
	if resolvedAccountID == "" {
		resolvedAccountID = "acct_manual_" + strings.ToLower(currency)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id)
			VALUES(?, ?, 'cash', NULL, ?, 'active', ?) ON CONFLICT(account_id) DO NOTHING`,
			resolvedAccountID, fmt.Sprintf("手工记账账户 (%s)", currency), currency, sourceID); err != nil {
			return WriteResult{}, err
		}
	} else {
		var acctCurrency, acctStatus string
		if err := tx.QueryRowContext(ctx, `SELECT currency, status FROM account WHERE account_id = ?`, resolvedAccountID).Scan(&acctCurrency, &acctStatus); err != nil {
			return WriteResult{}, mapNotFoundErr(err, fmt.Sprintf("账户不存在: %s", resolvedAccountID), "account_id", resolvedAccountID)
		}
		if acctStatus != "active" {
			return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("账户未启用: %s", resolvedAccountID)).WithDetail("account_id", resolvedAccountID)
		}
		if acctCurrency != currency {
			return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("账目币种 %s 与账户币种 %s 不一致", currency, acctCurrency)).WithDetail("field", "currency")
		}
	}
	token := model.NewRequestID()
	entryID, lineageID, epochMS := "led_"+token, "lin_"+token, occurredTime.UnixMilli()
	snap := EntrySnapshot{
		EntryID: entryID, OccurredAt: occurredAtStr, BusinessDate: businessDate, AmountMinor: n.amountMinor,
		Currency: currency, Direction: resolvedDir, AccountID: resolvedAccountID, CategoryID: catID,
		MerchantName: merchant, Note: note, Status: "pending", PendingReason: &pendingReason,
		LineageID: lineageID, ExternalRef: extRef, SourceID: sourceID, Revision: 1,
		SourceRefs: []string{sourceID}, UpdatedAt: &w.nowStr,
	}
	me := snap.toModelEntry(epochMS)
	snap.DedupeKey = store.DedupeKey(sourceID, me)
	me.DedupeKey = snap.DedupeKey
	matchFP := store.MatchFingerprint(me)
	if extRef != nil {
		var existingFP string
		err := tx.QueryRowContext(ctx, `SELECT match_fingerprint FROM ledger_entries WHERE source_id = ? AND external_ref = ?`, sourceID, *extRef).Scan(&existingFP)
		if err == nil {
			return WriteResult{}, NewError(CodeDuplicate, false, "同来源已存在相同 external_ref 的账目").WithDetail("external_ref", *extRef)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return WriteResult{}, err
		}
	}
	rawRow, err := json.Marshal(snap)
	if err != nil {
		return WriteResult{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, raw_label, imported_at, raw_row) VALUES(?,?,?,?,?,?,?)`,
		lineageID, sourceID, HashSnapshot(snap), entryID, nullableStr(merchant), w.nowStr, string(rawRow)); err != nil {
		return WriteResult{}, err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, note,
			status, pending_reason, confirmed_at, excluded_reason, dedupe_key, import_batch_id, lineage_id, external_ref, source_id, match_fingerprint, occurred_at_epoch_ms)
		VALUES (?,?,?,?,?,?,?,?,?,?,'pending',?,NULL,NULL,?,NULL,?,?,?,?,?)`,
		entryID, occurredAtStr, businessDate, n.amountMinor, currency, resolvedDir, resolvedAccountID,
		nullableStr(catID), nullableStr(merchant), nullableStr(note), pendingReason, snap.DedupeKey, lineageID, nullableStr(extRef), sourceID, matchFP, epochMS); err != nil {
		return WriteResult{}, err
	}
	refsJSON, err := json.Marshal(snap.SourceRefs)
	if err != nil {
		return WriteResult{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, updated_at) VALUES(?, 1, ?, ?)`, entryID, string(refsJSON), w.nowStr); err != nil {
		return WriteResult{}, err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO review_queue(review_id, draft_id, import_job_id, pending_reason, status, evidence_refs, revision, created_at, updated_at)
		VALUES(?, ?, NULL, ?, 'pending', json_array(?), 1, ?, ?)`,
		"review_"+entryID, entryID, pendingReason, lineageID, w.nowStr, w.nowStr); err != nil {
		return WriteResult{}, err
	}
	ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
		Action: ActionEntryRecord, Permission: "D", EntityType: "ledger_entry", EntityID: entryID, Op: "create", Revision: 1,
		EvidenceRefs: append([]string{lineageID}, evidenceRefs...), AfterHash: HashSnapshot(snap),
		ChangePayload: struct {
			After  EntrySnapshot `json:"after"`
			Reason string        `json:"reason,omitempty"`
		}{After: snap, Reason: reason},
	})
	if err != nil {
		return WriteResult{}, err
	}
	if normSettlement != nil {
		stlRes, err := a.applyEntrySettlementTx(ctx, tx, w.actor, w.key+"#settlement", w.key, w.nowStr,
			entryID, currency, n.amountMinor, businessDate, snap.Status, lineageID, *normSettlement, reason, evidenceRefs)
		if err != nil {
			return WriteResult{}, err
		}
		stl := stlRes.Settlement
		snap.SettlementCurrency, snap.SettlementAmountMinor = &stl.SettlementCurrency, &stl.SettlementAmountMinor
		snap.SettlementMode, snap.SettlementDate = &stl.SettlementMode, &stl.SettlementDate
		snap.EffectiveRateNum, snap.EffectiveRateDen = &stl.EffectiveRateNum, &stl.EffectiveRateDen
		snap.FXSnapshotID, snap.SettlementRateRef = stl.FXSnapshotID, stl.RateRef
	}
	return buildEntryWriteResult(snap, ca, w.nowStr), nil
}

// EditEntry updates mutable fields of an existing non-voided entry with optimistic revision locking.
func (a *App) EditEntry(ctx context.Context, entryID string, req WriteRequest) (WriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "编辑账目必须提供正整数 expected_revision")
	if err != nil {
		return WriteResult{}, err
	}
	if entryID, err = requireEntityID("entry_id", entryID); err != nil {
		return WriteResult{}, err
	}
	if req.AmountMinor < 0 {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "金额必须为正整数（分）").WithDetail("field", "amount_minor")
	}
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency != "" && !validCurrency(currency) {
		return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}
	direction := strings.ToLower(strings.TrimSpace(req.Direction))
	if direction != "" && !validDirection(direction) {
		return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的交易方向: %q", direction)).WithDetail("field", "direction")
	}
	accountID, occurredRaw := strings.TrimSpace(req.AccountID), strings.TrimSpace(req.OccurredAt)
	if req.AmountMinor == 0 && currency == "" && direction == "" && accountID == "" &&
		occurredRaw == "" && req.CategoryID == nil && req.MerchantName == nil && req.Note == nil {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段，且金额必须为正整数（分）").WithDetail("field", "amount_minor")
	}
	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		EntryID          string   `json:"entry_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		OccurredAt       string   `json:"occurred_at"`
		AmountMinor      int64    `json:"amount_minor"`
		Currency         string   `json:"currency"`
		Direction        string   `json:"direction"`
		AccountID        string   `json:"account_id"`
		CategoryID       *string  `json:"category_id"`
		MerchantName     *string  `json:"merchant_name"`
		Note             *string  `json:"note"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{ActionEntryEdit, entryID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, occurredRaw, req.AmountMinor, currency, direction, accountID, req.CategoryID, req.MerchantName, req.Note, strings.TrimSpace(req.Reason), req.EvidenceRefs})

	return runIdempotentTx(ctx, a, ActionEntryEdit, w.key, w.actor, inputHash, w.nowStr, markEntryReplay, func(tx *sql.Tx) (WriteResult, error) {
		before, err := loadEntrySnapshot(ctx, tx, entryID)
		if err != nil {
			return WriteResult{}, err
		}
		if before.Status == "voided" {
			return WriteResult{}, NewError(CodeInvalidArgument, false, "已作废账目不可编辑").WithDetail("entry_id", entryID)
		}
		if err := checkExpectedRevision("entry_id", entryID, before.Revision, req.ExpectedRevision); err != nil {
			return WriteResult{}, err
		}
		after := before
		var epochMS int64
		if occurredRaw != "" {
			t, formatted, err := parseOccurredAt(occurredRaw, w.now)
			if err != nil {
				return WriteResult{}, err
			}
			after.OccurredAt, after.BusinessDate, epochMS = formatted, t.In(model.Shanghai).Format(time.DateOnly), t.UnixMilli()
		} else {
			t, err := time.Parse(time.RFC3339Nano, before.OccurredAt)
			if err != nil {
				return WriteResult{}, err
			}
			epochMS = t.UnixMilli()
		}
		if req.AmountMinor > 0 {
			after.AmountMinor = req.AmountMinor
		}
		if currency != "" {
			after.Currency = currency
		}
		if direction != "" {
			after.Direction = direction
		}
		if accountID != "" {
			after.AccountID = accountID
		}
		if req.CategoryID != nil {
			after.CategoryID = trimOptionalString(req.CategoryID)
		}
		if req.MerchantName != nil {
			after.MerchantName = trimOptionalString(req.MerchantName)
		}
		if req.Note != nil {
			after.Note = trimOptionalString(req.Note)
		}
		var acctCurrency, acctStatus string
		if err := tx.QueryRowContext(ctx, `SELECT currency, status FROM account WHERE account_id = ?`, after.AccountID).Scan(&acctCurrency, &acctStatus); err != nil {
			return WriteResult{}, mapNotFoundErr(err, fmt.Sprintf("账户不存在: %s", after.AccountID), "account_id", after.AccountID)
		}
		if acctStatus != "active" || acctCurrency != after.Currency {
			return WriteResult{}, NewError(CodeInvalidArgument, false, "目标账户未启用或与账目币种不一致").WithDetail("account_id", after.AccountID)
		}
		if after.CategoryID != nil {
			var catKind, catStatus string
			if err := tx.QueryRowContext(ctx, `SELECT kind, status FROM category WHERE category_id = ?`, *after.CategoryID).Scan(&catKind, &catStatus); err != nil {
				return WriteResult{}, mapNotFoundErr(err, fmt.Sprintf("分类不存在: %s", *after.CategoryID), "category_id", *after.CategoryID)
			}
			if catStatus != "active" || !categoryCompatibleWithDirection(catKind, after.Direction) {
				return WriteResult{}, NewError(CodeInvalidArgument, false, "分类未启用或与交易方向不匹配").WithDetail("category_id", *after.CategoryID)
			}
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &w.nowStr
		me := after.toModelEntry(epochMS)
		after.DedupeKey = store.DedupeKey(after.SourceID, me)
		me.DedupeKey = after.DedupeKey
		matchFP := store.MatchFingerprint(me)
		if _, err := tx.ExecContext(ctx, `
			UPDATE ledger_entries SET occurred_at=?, business_date=?, amount_minor=?, currency=?, direction=?, account_id=?,
			       category_id=?, merchant_name=?, note=?, dedupe_key=?, match_fingerprint=?, occurred_at_epoch_ms=? WHERE entry_id=?`,
			after.OccurredAt, after.BusinessDate, after.AmountMinor, after.Currency, after.Direction, after.AccountID,
			nullableStr(after.CategoryID), nullableStr(after.MerchantName), nullableStr(after.Note), after.DedupeKey, matchFP, epochMS, entryID); err != nil {
			return WriteResult{}, err
		}
		res, err := tx.ExecContext(ctx, `UPDATE ledger_entry_metadata SET revision=revision+1, updated_at=? WHERE entry_id=? AND revision=?`, w.nowStr, entryID, req.ExpectedRevision)
		if err != nil {
			return WriteResult{}, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return WriteResult{}, err
		} else if n != 1 {
			return WriteResult{}, NewError(CodeRevisionConflict, false, "并发编辑导致版本冲突").WithDetail("entry_id", entryID)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE review_queue SET revision=?, updated_at=? WHERE draft_id=? AND status IN ('pending','approved')`, after.Revision, w.nowStr, entryID); err != nil {
			return WriteResult{}, err
		}
		perm := "D"
		if before.Status == "confirmed" {
			perm = "C"
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionEntryEdit, Permission: perm, EntityType: "ledger_entry", EntityID: entryID, Op: "update",
			Revision: after.Revision, ExpectedRevision: req.ExpectedRevision,
			EvidenceRefs: append([]string{before.LineageID}, req.EvidenceRefs...),
			BeforeHash:   HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Before EntrySnapshot `json:"before"`
				After  EntrySnapshot `json:"after"`
				Reason string        `json:"reason,omitempty"`
			}{Before: before, After: after, Reason: strings.TrimSpace(req.Reason)},
		})
		if err != nil {
			return WriteResult{}, err
		}
		return buildEntryWriteResult(after, ca, w.nowStr), nil
	})
}

// VoidEntry marks an entry as status="voided" with voided_at timestamp and audit/changelog entries.
func (a *App) VoidEntry(ctx context.Context, entryID string, req WriteRequest) (WriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "作废账目必须提供正整数 expected_revision")
	if err != nil {
		return WriteResult{}, err
	}
	if entryID, err = requireEntityID("entry_id", entryID); err != nil {
		return WriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		EntryID          string   `json:"entry_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{ActionEntryVoid, entryID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, reason, req.EvidenceRefs})

	return runIdempotentTx(ctx, a, ActionEntryVoid, w.key, w.actor, inputHash, w.nowStr, markEntryReplay, func(tx *sql.Tx) (WriteResult, error) {
		before, err := loadEntrySnapshot(ctx, tx, entryID)
		if err != nil {
			return WriteResult{}, err
		}
		if err := checkExpectedRevision("entry_id", entryID, before.Revision, req.ExpectedRevision); err != nil {
			return WriteResult{}, err
		}
		if before.Status == "voided" {
			return WriteResult{}, NewError(CodeInvalidArgument, false, "账目已处于作废状态").WithDetail("entry_id", entryID)
		}
		after := before
		after.Status, after.PendingReason, after.VoidedAt = "voided", nil, &w.nowStr
		if reason != "" {
			r := reason
			after.VoidReason = &r
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &w.nowStr
		res, err := tx.ExecContext(ctx, `UPDATE ledger_entry_metadata SET revision=revision+1, voided_at=?, void_reason=?, updated_at=? WHERE entry_id=? AND revision=?`,
			w.nowStr, nullableStr(after.VoidReason), w.nowStr, entryID, req.ExpectedRevision)
		if err != nil {
			return WriteResult{}, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return WriteResult{}, err
		} else if n != 1 {
			return WriteResult{}, NewError(CodeRevisionConflict, false, "并发作废导致版本冲突").WithDetail("entry_id", entryID)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE ledger_entries SET status='voided', pending_reason=NULL WHERE entry_id=?`, entryID); err != nil {
			return WriteResult{}, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE review_queue SET status='rejected', revision=?, updated_at=? WHERE draft_id=? AND status IN ('pending','approved')`, after.Revision, w.nowStr, entryID); err != nil {
			return WriteResult{}, err
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionEntryVoid, Permission: "C", EntityType: "ledger_entry", EntityID: entryID, Op: "void",
			Revision: after.Revision, ExpectedRevision: req.ExpectedRevision,
			EvidenceRefs: append([]string{before.LineageID}, req.EvidenceRefs...),
			BeforeHash:   HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Before EntrySnapshot `json:"before"`
				After  EntrySnapshot `json:"after"`
				Reason string        `json:"reason,omitempty"`
			}{Before: before, After: after, Reason: reason},
		})
		if err != nil {
			return WriteResult{}, err
		}
		return buildEntryWriteResult(after, ca, w.nowStr), nil
	})
}

// ConfirmEntries atomically confirms a batch of pending entries inside a single SQLite transaction.
func (a *App) ConfirmEntries(ctx context.Context, entryIDs []string, req WriteRequest) ([]WriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), false, "")
	if err != nil {
		return nil, err
	}
	if len(entryIDs) == 0 {
		return nil, NewError(CodeInvalidArgument, false, "批量确认至少需要 1 条账目 ID").WithDetail("field", "entry_ids")
	}
	cleaned := make([]string, len(entryIDs))
	seen := make(map[string]bool, len(entryIDs))
	for i, raw := range entryIDs {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			return nil, NewError(CodeInvalidArgument, false, "entry_ids 含空值或重复 ID").WithDetail("field", "entry_ids")
		}
		seen[id] = true
		cleaned[i] = id
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action            string         `json:"action"`
		EntryIDs          []string       `json:"entry_ids"`
		ExpectedRevision  int            `json:"expected_revision"`
		ExpectedRevisions map[string]int `json:"expected_revisions"`
		ActorType         string         `json:"actor_type"`
		ActorID           string         `json:"actor_id"`
		Entrypoint        string         `json:"entrypoint"`
		Reason            string         `json:"reason"`
		EvidenceRefs      []string       `json:"evidence_refs"`
	}{ActionEntryConfirm, cleaned, req.ExpectedRevision, req.ExpectedRevisions, w.actor.Type, w.actor.ID, w.actor.Entrypoint, reason, req.EvidenceRefs})
	if w.actor.TraceID == "" {
		w.actor.TraceID = "trace_" + model.NewRequestID()
	}

	return runIdempotentTx(ctx, a, ActionEntryConfirm, w.key, w.actor, inputHash, w.nowStr,
		func(saved *[]WriteResult) {
			for i := range *saved {
				(*saved)[i].IdempotentReplay = true
			}
		},
		func(tx *sql.Tx) ([]WriteResult, error) {
			batch := make([]WriteResult, 0, len(cleaned))
			for idx, id := range cleaned {
				// The batch suffix keeps every per-entry audit key unique while a
				// single-entry confirm keeps the plain request key (byte-identical
				// to the pre-refactor behaviour).
				auditKey := w.key
				if len(cleaned) > 1 {
					auditKey = fmt.Sprintf("%s#%d:%s", w.key, idx, id)
				}
				res, err := a.confirmEntryTx(ctx, tx, w, id, auditKey, req.ExpectedRevisions, req.ExpectedRevision, reason, req.EvidenceRefs)
				if err != nil {
					return nil, err
				}
				batch = append(batch, res)
			}
			return batch, nil
		})
}

// confirmEntryTx confirms exactly one pending entry inside the caller's
// transaction: status/revision/review_queue update, one entry.confirm audit
// event, and one confirm changelog row. It is shared by ConfirmEntries and
// RecordAndConfirmEntry so both paths produce byte-identical audit fields.
func (a *App) confirmEntryTx(
	ctx context.Context,
	tx *sql.Tx,
	w preparedWrite,
	id string,
	auditKey string,
	expectedRevisions map[string]int,
	expectedRevision int,
	reason string,
	evidenceRefs []string,
) (WriteResult, error) {
	before, err := loadEntrySnapshot(ctx, tx, id)
	if err != nil {
		return WriteResult{}, err
	}
	if before.Status != "pending" {
		if before.Status == "confirmed" {
			return WriteResult{}, NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 已确认，无法重复确认", id)).WithDetail("entry_id", id)
		}
		return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("账目 %s 当前状态为 %s，仅待确认账目可确认", id, before.Status)).WithDetail("entry_id", id)
	}
	expectedRev := before.Revision
	if expectedRevisions != nil {
		if want, ok := expectedRevisions[id]; ok {
			if want <= 0 {
				return WriteResult{}, NewError(CodeInvalidArgument, false, "expected_revisions 必须为正整数").WithDetail("entry_id", id)
			}
			if err := checkExpectedRevision("entry_id", id, before.Revision, want); err != nil {
				return WriteResult{}, err
			}
			expectedRev = want
		}
	} else if expectedRevision > 0 {
		if err := checkExpectedRevision("entry_id", id, before.Revision, expectedRevision); err != nil {
			return WriteResult{}, err
		}
		expectedRev = expectedRevision
	}
	after := before
	after.Status, after.PendingReason, after.ConfirmedAt = "confirmed", nil, &w.nowStr
	after.Revision, after.UpdatedAt = before.Revision+1, &w.nowStr
	if _, err := tx.ExecContext(ctx, `UPDATE ledger_entries SET status='confirmed', pending_reason=NULL, confirmed_at=? WHERE entry_id=? AND status='pending'`, w.nowStr, id); err != nil {
		return WriteResult{}, err
	}
	res, err := tx.ExecContext(ctx, `UPDATE ledger_entry_metadata SET revision=revision+1, updated_at=? WHERE entry_id=? AND revision=?`, w.nowStr, id, expectedRev)
	if err != nil {
		return WriteResult{}, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return WriteResult{}, err
	} else if n != 1 {
		return WriteResult{}, NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 并发版本冲突", id)).WithDetail("entry_id", id)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE review_queue SET status='confirmed', revision=?, updated_at=? WHERE draft_id=? AND status IN ('pending','approved')`, after.Revision, w.nowStr, id); err != nil {
		return WriteResult{}, err
	}
	auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
		TraceID: w.actor.TraceID, ActorID: w.actor.ID, ActorType: w.actor.Type, Entrypoint: w.actor.Entrypoint,
		Action: ActionEntryConfirm, PermissionUsed: "C", ResourceRefs: []string{id},
		EvidenceRefs: append([]string{before.LineageID}, evidenceRefs...), IdempotencyKey: auditKey,
		ExpectedRevision: expectedRev, BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after), OccurredAt: w.nowStr,
	})
	if err != nil {
		return WriteResult{}, err
	}
	changeID, changeSeq, err := appendChangelog(ctx, tx, "ledger_entry", id, "confirm", after.Revision, struct {
		Before EntrySnapshot `json:"before"`
		After  EntrySnapshot `json:"after"`
		Reason string        `json:"reason,omitempty"`
	}{Before: before, After: after, Reason: reason}, auditEntry.AuditID, w.key, w.actor, w.nowStr)
	if err != nil {
		return WriteResult{}, err
	}
	return buildEntryWriteResult(after, committedAudit{Audit: auditEntry, ChangeID: changeID, ChangeSeq: changeSeq}, w.nowStr), nil
}

// GetEntry reads the current authoritative snapshot of one entry.
func (a *App) GetEntry(ctx context.Context, entryID string) (EntrySnapshot, error) {
	if err := a.requireStore(); err != nil {
		return EntrySnapshot{}, err
	}
	var err error
	if entryID, err = requireEntityID("entry_id", entryID); err != nil {
		return EntrySnapshot{}, err
	}
	var snap EntrySnapshot
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		snap, err = loadEntrySnapshot(ctx, tx, entryID)
		return err
	}); err != nil {
		return EntrySnapshot{}, MapError(err)
	}
	return snap, nil
}

// ListChangelog returns append-only changelog entries ordered by monotonic seq ASC.
func (a *App) ListChangelog(ctx context.Context, limit int) ([]ChangelogEntry, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	out := []ChangelogEntry{}
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		query := `SELECT seq, change_id, entity_type, entity_id, op, revision, payload_json, audit_id, idempotency_key, actor_id, entrypoint, occurred_at FROM changelog ORDER BY seq ASC`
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
		for rows.Next() {
			var c ChangelogEntry
			if err := rows.Scan(&c.Seq, &c.ChangeID, &c.EntityType, &c.EntityID, &c.Op, &c.Revision, &c.PayloadJSON, &c.AuditID, &c.IdempotencyKey, &c.ActorID, &c.Entrypoint, &c.OccurredAt); err != nil {
				return err
			}
			out = append(out, c)
		}
		return rows.Err()
	}); err != nil {
		return nil, MapError(err)
	}
	return out, nil
}
