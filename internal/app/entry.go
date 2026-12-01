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
	// Required on every write operation for replay protection.
	IdempotencyKey string `json:"idempotency_key"`
	// Required on EditEntry and VoidEntry; optional uniform revision check on ConfirmEntries.
	ExpectedRevision int `json:"expected_revision,omitempty"`
	// Optional per-entry optimistic lock map for ConfirmEntries (entry_id -> expected_revision).
	ExpectedRevisions map[string]int `json:"expected_revisions,omitempty"`

	// Actor & entrypoint context (defaults filled from App.Config when omitted).
	ActorType    string   `json:"actor_type,omitempty"`
	ActorID      string   `json:"actor_id,omitempty"`
	Entrypoint   string   `json:"entrypoint,omitempty"`
	TraceID      string   `json:"trace_id,omitempty"`
	Reason       string   `json:"reason,omitempty"`
	EvidenceRefs []string `json:"evidence_refs,omitempty"`

	// Entry payload fields (amounts are int64 minor units / cents).
	OccurredAt    string  `json:"occurred_at,omitempty"`
	AmountMinor   int64   `json:"amount_minor,omitempty"`
	Currency      string  `json:"currency,omitempty"`
	Direction     string  `json:"direction,omitempty"` // expense|income|refund|transfer; inferred when omitted on RecordEntry
	IsRefund      bool    `json:"is_refund,omitempty"`
	AccountID     string  `json:"account_id,omitempty"`
	CategoryID    *string `json:"category_id,omitempty"`
	MerchantName  *string `json:"merchant_name,omitempty"`
	Note          *string `json:"note,omitempty"`
	Status        string  `json:"status,omitempty"`         // RecordEntry rejects anything other than "" or "pending"
	PendingReason string  `json:"pending_reason,omitempty"` // defaults to missing_evidence on RecordEntry
	ExternalRef   *string `json:"external_ref,omitempty"`

	// Optional per-entry settlement recorded atomically with the new entry (RecordEntry only).
	Settlement *EntrySettlementInput `json:"settlement,omitempty"`
}

// EntrySnapshot is the authoritative persisted state of a ledger entry plus
// its metadata (revision, source_refs, voided_at, void_reason, updated_at).
type EntrySnapshot struct {
	EntryID        string   `json:"entry_id"`
	OccurredAt     string   `json:"occurred_at"`
	BusinessDate   string   `json:"business_date"`
	AmountMinor    int64    `json:"amount_minor"`
	Currency       string   `json:"currency"`
	Direction      string   `json:"direction"`
	AccountID      string   `json:"account_id"`
	CategoryID     *string  `json:"category_id"`
	MerchantName   *string  `json:"merchant_name"`
	Note           *string  `json:"note"`
	Status         string   `json:"status"`
	PendingReason  *string  `json:"pending_reason"`
	ConfirmedAt    *string  `json:"confirmed_at"`
	ExcludedReason *string  `json:"excluded_reason"`
	VoidedAt       *string  `json:"voided_at"`
	VoidReason     *string  `json:"void_reason"`
	DedupeKey      string   `json:"dedupe_key"`
	ImportBatchID  *string  `json:"import_batch_id"`
	LineageID      string   `json:"lineage_id"`
	ExternalRef    *string  `json:"external_ref"`
	SourceID       string   `json:"source_id"`
	Revision       int      `json:"revision"`
	SourceRefs     []string `json:"source_refs"`
	UpdatedAt      *string  `json:"updated_at"`
	// Active per-entry settlement (schema v11). Populated only by report/window loaders; the
	// original AmountMinor/Currency stay immutable and omitted-when-unsettled keeps hashes stable.
	SettlementCurrency    *string `json:"settlement_currency,omitempty"`
	SettlementAmountMinor *int64  `json:"settlement_amount_minor,omitempty"`
	SettlementMode        *string `json:"settlement_mode,omitempty"`
	SettlementDate        *string `json:"settlement_date,omitempty"`
	EffectiveRateNum      *int64  `json:"effective_rate_num,omitempty"`
	EffectiveRateDen      *int64  `json:"effective_rate_den,omitempty"`
	FXSnapshotID          *string `json:"fx_snapshot_id,omitempty"`
	SettlementRateRef     *string `json:"settlement_rate_ref,omitempty"`
}

// EffectiveMinorIn returns the entry amount expressed in target currency when knowable without a
// new FX conversion (same currency, or an active settlement in target). See model.EffectiveMinorIn.
func (s EntrySnapshot) EffectiveMinorIn(target string) (int64, bool) {
	return model.EffectiveMinorIn(target, s.Currency, s.AmountMinor, s.SettlementCurrency, s.SettlementAmountMinor)
}

// WriteResult is the durable receipt returned by RecordEntry, EditEntry,
// VoidEntry, and each item of ConfirmEntries.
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
		Type:       strings.TrimSpace(req.ActorType),
		ID:         strings.TrimSpace(req.ActorID),
		Entrypoint: strings.TrimSpace(req.Entrypoint),
		TraceID:    strings.TrimSpace(req.TraceID),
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
		action, key, actor.ID, actor.Entrypoint, inputHash, string(raw), nowStr,
	)
	return err
}

func appendChangelog(ctx context.Context, tx *sql.Tx, entityType, entityID, op string, revision int, payload any, auditID, key string, actor resolvedActor, nowStr string) (string, int64, error) {
	changeID := "chg_" + model.NewRequestID()
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", 0, err
	}
	res, err := tx.ExecContext(ctx, `
		INSERT INTO changelog(
			change_id, entity_type, entity_id, op, revision, payload_json,
			audit_id, idempotency_key, actor_id, entrypoint, occurred_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		changeID, entityType, entityID, op, revision, string(raw),
		auditID, key, actor.ID, actor.Entrypoint, nowStr,
	)
	if err != nil {
		return "", 0, err
	}
	seq, err := res.LastInsertId()
	if err != nil {
		return "", 0, err
	}
	return changeID, seq, nil
}

func nullableStr(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}

func loadEntrySnapshot(ctx context.Context, tx *sql.Tx, entryID string) (EntrySnapshot, error) {
	var s EntrySnapshot
	var cat, merchant, note, pendingReason, confirmedAt, excludedReason, importBatch, externalRef sql.NullString
	var voidedAt, voidReason, updatedAt sql.NullString
	var sCur, sMode, sDate, sSnap, sRef sql.NullString
	var sAmount, sNum, sDen sql.NullInt64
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
		&s.AccountID, &cat, &merchant, &note, &s.Status,
		&pendingReason, &confirmedAt, &excludedReason,
		&s.DedupeKey, &importBatch, &s.LineageID, &externalRef, &s.SourceID,
		&s.Revision, &refsRaw, &voidedAt, &voidReason, &updatedAt,
		&sCur, &sAmount, &sMode, &sDate, &sNum, &sDen, &sSnap, &sRef,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return EntrySnapshot{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到账目 %s", entryID)).WithDetail("entry_id", entryID)
	}
	if err != nil {
		return EntrySnapshot{}, err
	}
	assignNullStr(&s.CategoryID, cat)
	assignNullStr(&s.MerchantName, merchant)
	assignNullStr(&s.Note, note)
	assignNullStr(&s.PendingReason, pendingReason)
	assignNullStr(&s.ConfirmedAt, confirmedAt)
	assignNullStr(&s.ExcludedReason, excludedReason)
	assignNullStr(&s.ImportBatchID, importBatch)
	assignNullStr(&s.ExternalRef, externalRef)
	assignNullStr(&s.VoidedAt, voidedAt)
	assignNullStr(&s.VoidReason, voidReason)
	assignNullStr(&s.UpdatedAt, updatedAt)
	assignNullStr(&s.SettlementCurrency, sCur)
	assignNullStr(&s.SettlementMode, sMode)
	assignNullStr(&s.SettlementDate, sDate)
	assignNullStr(&s.FXSnapshotID, sSnap)
	assignNullStr(&s.SettlementRateRef, sRef)
	assignNullInt(&s.SettlementAmountMinor, sAmount)
	assignNullInt(&s.EffectiveRateNum, sNum)
	assignNullInt(&s.EffectiveRateDen, sDen)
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
		EntryID:           s.EntryID,
		OccurredAt:        s.OccurredAt,
		BusinessDate:      s.BusinessDate,
		AmountMinor:       s.AmountMinor,
		Currency:          s.Currency,
		Direction:         s.Direction,
		AccountID:         s.AccountID,
		CategoryID:        s.CategoryID,
		MerchantName:      s.MerchantName,
		Note:              s.Note,
		Status:            s.Status,
		PendingReason:     s.PendingReason,
		ConfirmedAt:       s.ConfirmedAt,
		ExcludedReason:    s.ExcludedReason,
		DedupeKey:         s.DedupeKey,
		ImportBatchID:     s.ImportBatchID,
		LineageID:         s.LineageID,
		ExternalRef:       s.ExternalRef,
		SourceID:          s.SourceID,
		OccurredAtEpochMS: epochMS,
		Revision:          s.Revision,
		SourceRefs:        s.SourceRefs,
	}
}

// RecordEntry creates a new ledger entry in initial "pending" status.
//   - Requires idempotency_key; repeating the same key with the same payload returns
//     the original result without creating duplicate business, audit, or changelog rows.
//   - Requires strictly positive int64 amount_minor (minor units / cents).
//   - Infers direction from explicit field, category kind, refund flag, or defaults to "expense".
//   - Always starts in "pending" status (direct "confirmed" is rejected).
//   - Writes business rows + audit_events + changelog + app_idempotency in one sql.Tx.
func (a *App) RecordEntry(ctx context.Context, req WriteRequest) (WriteResult, error) {
	if err := a.requireStore(); err != nil {
		return WriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return WriteResult{}, err
	}
	actor, err := a.resolveActor(req)
	if err != nil {
		return WriteResult{}, err
	}
	if req.AmountMinor <= 0 {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "金额必须为正整数（分）").WithDetail("field", "amount_minor")
	}
	if status := strings.TrimSpace(req.Status); status != "" && status != "pending" {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "新增账目初始状态必须为 pending，不能直接写入 confirmed").WithDetail("field", "status")
	}

	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	if !validCurrency(currency) {
		return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}

	direction := strings.ToLower(strings.TrimSpace(req.Direction))
	if direction != "" && !validDirection(direction) {
		return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的交易方向: %q", direction)).WithDetail("field", "direction")
	}

	pendingReason := strings.TrimSpace(req.PendingReason)
	if pendingReason == "" {
		pendingReason = "missing_evidence"
	}
	if !validPendingReason(pendingReason) {
		return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 pending_reason: %q", pendingReason)).WithDetail("field", "pending_reason")
	}

	merchant := trimOptionalString(req.MerchantName)
	note := trimOptionalString(req.Note)
	catID := trimOptionalString(req.CategoryID)
	extRef := trimOptionalString(req.ExternalRef)
	accountID := strings.TrimSpace(req.AccountID)
	if accountID == "" {
		accountID = a.config.DefaultAccountID
	}

	var normSettlement *EntrySettlementInput
	if req.Settlement != nil {
		ns, err := normalizeEntrySettlementInput(*req.Settlement, a.config.DefaultCurrency)
		if err != nil {
			return WriteResult{}, err
		}
		normSettlement = &ns
	}

	// Pre-validate occurred_at if explicitly provided, while hashing the canonical
	// request prior to clock-defaulting so identical retries across ticks replay cleanly.
	now := a.now().In(model.Shanghai)
	occurredTime, occurredAtStr, err := parseOccurredAt(req.OccurredAt, now)
	if err != nil {
		return WriteResult{}, err
	}

	inputHash := HashSnapshot(struct {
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
	}{
		Action:        ActionEntryRecord,
		ActorType:     actor.Type,
		ActorID:       actor.ID,
		Entrypoint:    actor.Entrypoint,
		OccurredAt:    strings.TrimSpace(req.OccurredAt),
		AmountMinor:   req.AmountMinor,
		Currency:      currency,
		Direction:     direction,
		IsRefund:      req.IsRefund,
		AccountID:     accountID,
		CategoryID:    catID,
		MerchantName:  merchant,
		Note:          note,
		PendingReason: pendingReason,
		ExternalRef:   extRef,
		Reason:        strings.TrimSpace(req.Reason),
		EvidenceRefs:  req.EvidenceRefs,
		Settlement:    normSettlement,
	})

	var result WriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[WriteResult](ctx, tx, ActionEntryRecord, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		// Resolve direction & validate category if provided.
		resolvedDir := direction
		if catID != nil {
			var catKind, catStatus string
			err := tx.QueryRowContext(ctx, `SELECT kind, status FROM category WHERE category_id = ?`, *catID).Scan(&catKind, &catStatus)
			if errors.Is(err, sql.ErrNoRows) {
				return NewError(CodeNotFound, false, fmt.Sprintf("分类不存在: %s", *catID)).WithDetail("category_id", *catID)
			}
			if err != nil {
				return err
			}
			if catStatus != "active" {
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("分类未启用: %s", *catID)).WithDetail("category_id", *catID)
			}
			if resolvedDir == "" {
				if req.IsRefund {
					resolvedDir = "refund"
				} else {
					resolvedDir = catKind
				}
			}
			if !categoryCompatibleWithDirection(catKind, resolvedDir) {
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("分类 %s (%s) 与交易方向 %s 不匹配", *catID, catKind, resolvedDir)).WithDetail("field", "direction")
			}
		}
		if resolvedDir == "" {
			if req.IsRefund {
				resolvedDir = "refund"
			} else {
				resolvedDir = "expense"
			}
		}

		nowStr := now.Format(time.RFC3339Nano)
		businessDate := occurredTime.In(model.Shanghai).Format(time.DateOnly)
		sourceID := "src_manual_" + businessDate

		// Ensure day-scoped manual source exists (triggers expand_source_insert into `source`).
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_sources(source_id, name, source_type, last_success_at, coverage_start, coverage_end, status)
			VALUES(?, '手工记账', 'manual', ?, ?, ?, 'active')
			ON CONFLICT(source_id) DO UPDATE SET last_success_at = excluded.last_success_at`,
			sourceID, nowStr, businessDate, businessDate,
		); err != nil {
			return err
		}

		// Resolve or verify account.
		resolvedAccountID := accountID
		if resolvedAccountID == "" {
			resolvedAccountID = "acct_manual_" + strings.ToLower(currency)
			acctName := fmt.Sprintf("手工记账账户 (%s)", currency)
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id)
				VALUES(?, ?, 'cash', NULL, ?, 'active', ?)
				ON CONFLICT(account_id) DO NOTHING`,
				resolvedAccountID, acctName, currency, sourceID,
			); err != nil {
				return err
			}
		} else {
			var acctCurrency, acctStatus string
			err := tx.QueryRowContext(ctx, `SELECT currency, status FROM account WHERE account_id = ?`, resolvedAccountID).Scan(&acctCurrency, &acctStatus)
			if errors.Is(err, sql.ErrNoRows) {
				return NewError(CodeNotFound, false, fmt.Sprintf("账户不存在: %s", resolvedAccountID)).WithDetail("account_id", resolvedAccountID)
			}
			if err != nil {
				return err
			}
			if acctStatus != "active" {
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("账户未启用: %s", resolvedAccountID)).WithDetail("account_id", resolvedAccountID)
			}
			if acctCurrency != currency {
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("账目币种 %s 与账户币种 %s 不一致", currency, acctCurrency)).WithDetail("field", "currency")
			}
		}

		token := model.NewRequestID()
		entryID := "led_" + token
		lineageID := "lin_" + token
		epochMS := occurredTime.UnixMilli()

		snap := EntrySnapshot{
			EntryID:       entryID,
			OccurredAt:    occurredAtStr,
			BusinessDate:  businessDate,
			AmountMinor:   req.AmountMinor,
			Currency:      currency,
			Direction:     resolvedDir,
			AccountID:     resolvedAccountID,
			CategoryID:    catID,
			MerchantName:  merchant,
			Note:          note,
			Status:        "pending",
			PendingReason: &pendingReason,
			LineageID:     lineageID,
			ExternalRef:   extRef,
			SourceID:      sourceID,
			Revision:      1,
			SourceRefs:    []string{sourceID},
			UpdatedAt:     &nowStr,
		}
		me := snap.toModelEntry(epochMS)
		snap.DedupeKey = store.DedupeKey(sourceID, me)
		me.DedupeKey = snap.DedupeKey
		matchFP := store.MatchFingerprint(me)

		if extRef != nil {
			var existingFP string
			err := tx.QueryRowContext(ctx, `SELECT match_fingerprint FROM ledger_entries WHERE source_id = ? AND external_ref = ?`, sourceID, *extRef).Scan(&existingFP)
			if err == nil {
				return NewError(CodeDuplicate, false, "同来源已存在相同 external_ref 的账目").WithDetail("external_ref", *extRef)
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}

		rawRow, err := json.Marshal(snap)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, raw_label, imported_at, raw_row)
			VALUES(?, ?, ?, ?, ?, ?, ?)`,
			lineageID, sourceID, HashSnapshot(snap), entryID, nullableStr(merchant), nowStr, string(rawRow),
		); err != nil {
			return err
		}

		// 1. Business write: ledger_entries + ledger_entry_metadata + review_queue.
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_entries(
				entry_id, occurred_at, business_date, amount_minor, currency, direction,
				account_id, category_id, merchant_name, note, status, pending_reason,
				confirmed_at, excluded_reason, dedupe_key, import_batch_id, lineage_id,
				external_ref, source_id, match_fingerprint, occurred_at_epoch_ms
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL, NULL, ?, NULL, ?, ?, ?, ?, ?)`,
			entryID, occurredAtStr, businessDate, req.AmountMinor, currency, resolvedDir,
			resolvedAccountID, nullableStr(catID), nullableStr(merchant), nullableStr(note), pendingReason,
			snap.DedupeKey, lineageID, nullableStr(extRef), sourceID, matchFP, epochMS,
		); err != nil {
			return err
		}

		refsJSON, err := json.Marshal(snap.SourceRefs)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs, updated_at)
			VALUES(?, 1, ?, ?)`,
			entryID, string(refsJSON), nowStr,
		); err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO review_queue(review_id, draft_id, import_job_id, pending_reason, status, evidence_refs, revision, created_at, updated_at)
			VALUES(?, ?, NULL, ?, 'pending', json_array(?), 1, ?, ?)`,
			"review_"+entryID, entryID, pendingReason, lineageID, nowStr, nowStr,
		); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx; failure rolls back business write).
		evidence := append([]string{lineageID}, req.EvidenceRefs...)
		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionEntryRecord,
			PermissionUsed: "D",
			ResourceRefs:   []string{entryID},
			EvidenceRefs:   evidence,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx; FK linked to audit_events).
		changePayload := struct {
			After  EntrySnapshot `json:"after"`
			Reason string        `json:"reason,omitempty"`
		}{After: snap, Reason: strings.TrimSpace(req.Reason)}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "ledger_entry", entryID, "create", 1, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		// Optional atomic per-entry settlement inside the same transaction.
		if normSettlement != nil {
			stlRes, err := a.applyEntrySettlementTx(
				ctx, tx, actor, key+"#settlement", key, nowStr,
				entryID, currency, req.AmountMinor, businessDate, snap.Status, lineageID,
				*normSettlement, strings.TrimSpace(req.Reason), req.EvidenceRefs,
			)
			if err != nil {
				return err
			}
			stl := stlRes.Settlement
			snap.SettlementCurrency = &stl.SettlementCurrency
			snap.SettlementAmountMinor = &stl.SettlementAmountMinor
			snap.SettlementMode = &stl.SettlementMode
			snap.SettlementDate = &stl.SettlementDate
			snap.EffectiveRateNum = &stl.EffectiveRateNum
			snap.EffectiveRateDen = &stl.EffectiveRateDen
			snap.FXSnapshotID = stl.FXSnapshotID
			snap.SettlementRateRef = stl.RateRef
		}

		result = WriteResult{
			EntryID:          entryID,
			Status:           snap.Status,
			Revision:         snap.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Entry:            snap,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionEntryRecord, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return WriteResult{}, MapError(err)
	}
	return result, nil
}

// EditEntry updates mutable fields of an existing non-voided entry.
//   - Requires idempotency_key and expected_revision (> 0).
//   - Rejects stale revision with YUNSHU_REVISION_CONFLICT.
//   - Always writes audit_events with both before_hash and after_hash (including
//     edits on already-confirmed entries, which record permission_used="C").
//   - Business update + audit + changelog + idempotency execute in one sql.Tx.
func (a *App) EditEntry(ctx context.Context, entryID string, req WriteRequest) (WriteResult, error) {
	if err := a.requireStore(); err != nil {
		return WriteResult{}, err
	}
	entryID = strings.TrimSpace(entryID)
	if entryID == "" {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "entry_id 必填").WithDetail("field", "entry_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return WriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "编辑账目必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	if req.AmountMinor < 0 {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "金额必须为正整数（分）").WithDetail("field", "amount_minor")
	}
	actor, err := a.resolveActor(req)
	if err != nil {
		return WriteResult{}, err
	}

	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency != "" && !validCurrency(currency) {
		return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}
	direction := strings.ToLower(strings.TrimSpace(req.Direction))
	if direction != "" && !validDirection(direction) {
		return WriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的交易方向: %q", direction)).WithDetail("field", "direction")
	}
	accountID := strings.TrimSpace(req.AccountID)
	occurredRaw := strings.TrimSpace(req.OccurredAt)

	hasMutation := req.AmountMinor > 0 || currency != "" || direction != "" || accountID != "" ||
		occurredRaw != "" || req.CategoryID != nil || req.MerchantName != nil || req.Note != nil
	if !hasMutation {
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
	}{
		Action:           ActionEntryEdit,
		EntryID:          entryID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		OccurredAt:       occurredRaw,
		AmountMinor:      req.AmountMinor,
		Currency:         currency,
		Direction:        direction,
		AccountID:        accountID,
		CategoryID:       req.CategoryID,
		MerchantName:     req.MerchantName,
		Note:             req.Note,
		Reason:           strings.TrimSpace(req.Reason),
		EvidenceRefs:     req.EvidenceRefs,
	})

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var result WriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[WriteResult](ctx, tx, ActionEntryEdit, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadEntrySnapshot(ctx, tx, entryID)
		if err != nil {
			return err
		}
		if before.Status == "voided" {
			return NewError(CodeInvalidArgument, false, "已作废账目不可编辑").WithDetail("entry_id", entryID)
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("entry_id", entryID)
		}

		after := before
		var epochMS int64
		if occurredRaw != "" {
			t, formatted, err := parseOccurredAt(occurredRaw, now)
			if err != nil {
				return err
			}
			after.OccurredAt = formatted
			after.BusinessDate = t.In(model.Shanghai).Format(time.DateOnly)
			epochMS = t.UnixMilli()
		} else {
			t, err := time.Parse(time.RFC3339Nano, before.OccurredAt)
			if err != nil {
				return err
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

		// Validate account and currency consistency.
		var acctCurrency, acctStatus string
		if err := tx.QueryRowContext(ctx, `SELECT currency, status FROM account WHERE account_id = ?`, after.AccountID).Scan(&acctCurrency, &acctStatus); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return NewError(CodeNotFound, false, fmt.Sprintf("账户不存在: %s", after.AccountID)).WithDetail("account_id", after.AccountID)
			}
			return err
		}
		if acctStatus != "active" || acctCurrency != after.Currency {
			return NewError(CodeInvalidArgument, false, "目标账户未启用或与账目币种不一致").WithDetail("account_id", after.AccountID)
		}

		// Validate category if set.
		if after.CategoryID != nil {
			var catKind, catStatus string
			if err := tx.QueryRowContext(ctx, `SELECT kind, status FROM category WHERE category_id = ?`, *after.CategoryID).Scan(&catKind, &catStatus); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return NewError(CodeNotFound, false, fmt.Sprintf("分类不存在: %s", *after.CategoryID)).WithDetail("category_id", *after.CategoryID)
				}
				return err
			}
			if catStatus != "active" || !categoryCompatibleWithDirection(catKind, after.Direction) {
				return NewError(CodeInvalidArgument, false, "分类未启用或与交易方向不匹配").WithDetail("category_id", *after.CategoryID)
			}
		}

		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr
		me := after.toModelEntry(epochMS)
		after.DedupeKey = store.DedupeKey(after.SourceID, me)
		me.DedupeKey = after.DedupeKey
		matchFP := store.MatchFingerprint(me)

		// 1. Business write: ledger_entries + ledger_entry_metadata (+ review_queue revision sync).
		if _, err := tx.ExecContext(ctx, `
			UPDATE ledger_entries
			SET occurred_at = ?, business_date = ?, amount_minor = ?, currency = ?,
			    direction = ?, account_id = ?, category_id = ?, merchant_name = ?,
			    note = ?, dedupe_key = ?, match_fingerprint = ?, occurred_at_epoch_ms = ?
			WHERE entry_id = ?`,
			after.OccurredAt, after.BusinessDate, after.AmountMinor, after.Currency,
			after.Direction, after.AccountID, nullableStr(after.CategoryID), nullableStr(after.MerchantName),
			nullableStr(after.Note), after.DedupeKey, matchFP, epochMS,
			entryID,
		); err != nil {
			return err
		}

		res, err := tx.ExecContext(ctx, `
			UPDATE ledger_entry_metadata
			SET revision = revision + 1, updated_at = ?
			WHERE entry_id = ? AND revision = ?`,
			nowStr, entryID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发编辑导致版本冲突").WithDetail("entry_id", entryID)
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE review_queue SET revision = ?, updated_at = ?
			WHERE draft_id = ? AND status IN ('pending','approved')`,
			after.Revision, nowStr, entryID,
		); err != nil {
			return err
		}

		// 2. Audit write (includes before_hash & after_hash; confirmed edits use permission C).
		perm := "D"
		if before.Status == "confirmed" {
			perm = "C"
		}
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		evidence := append([]string{before.LineageID}, req.EvidenceRefs...)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionEntryEdit,
			PermissionUsed:   perm,
			ResourceRefs:     []string{entryID},
			EvidenceRefs:     evidence,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Before EntrySnapshot `json:"before"`
			After  EntrySnapshot `json:"after"`
			Reason string        `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: strings.TrimSpace(req.Reason)}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "ledger_entry", entryID, "update", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = WriteResult{
			EntryID:          entryID,
			Status:           after.Status,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Entry:            after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionEntryEdit, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return WriteResult{}, MapError(err)
	}
	return result, nil
}

// VoidEntry marks an entry as status="voided" with voided_at timestamp and
// audit/changelog entries. Physical deletion is forbidden; the row stays in SQLite.
func (a *App) VoidEntry(ctx context.Context, entryID string, req WriteRequest) (WriteResult, error) {
	if err := a.requireStore(); err != nil {
		return WriteResult{}, err
	}
	entryID = strings.TrimSpace(entryID)
	if entryID == "" {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "entry_id 必填").WithDetail("field", "entry_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return WriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return WriteResult{}, NewError(CodeInvalidArgument, false, "作废账目必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActor(req)
	if err != nil {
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
	}{
		Action:           ActionEntryVoid,
		EntryID:          entryID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)

	var result WriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[WriteResult](ctx, tx, ActionEntryVoid, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadEntrySnapshot(ctx, tx, entryID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("entry_id", entryID)
		}
		if before.Status == "voided" {
			return NewError(CodeInvalidArgument, false, "账目已处于作废状态").WithDetail("entry_id", entryID)
		}

		after := before
		after.Status = "voided"
		after.PendingReason = nil
		after.VoidedAt = &nowStr
		if reason != "" {
			r := reason
			after.VoidReason = &r
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. Business state change (NO DELETE): set voided_at in metadata first so
		//    the ledger_entries_void_requires_timestamp trigger verifies it immediately.
		res, err := tx.ExecContext(ctx, `
			UPDATE ledger_entry_metadata
			SET revision = revision + 1, voided_at = ?, void_reason = ?, updated_at = ?
			WHERE entry_id = ? AND revision = ?`,
			nowStr, nullableStr(after.VoidReason), nowStr, entryID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发作废导致版本冲突").WithDetail("entry_id", entryID)
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE ledger_entries
			SET status = 'voided', pending_reason = NULL
			WHERE entry_id = ?`, entryID,
		); err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE review_queue
			SET status = 'rejected', revision = ?, updated_at = ?
			WHERE draft_id = ? AND status IN ('pending','approved')`,
			after.Revision, nowStr, entryID,
		); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		evidence := append([]string{before.LineageID}, req.EvidenceRefs...)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionEntryVoid,
			PermissionUsed:   "C",
			ResourceRefs:     []string{entryID},
			EvidenceRefs:     evidence,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Before EntrySnapshot `json:"before"`
			After  EntrySnapshot `json:"after"`
			Reason string        `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "ledger_entry", entryID, "void", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = WriteResult{
			EntryID:          entryID,
			Status:           after.Status,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Entry:            after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionEntryVoid, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return WriteResult{}, MapError(err)
	}
	return result, nil
}

// ConfirmEntries atomically confirms a batch of pending entries inside a single
// SQLite transaction (all-or-nothing). Each confirmed entry writes one linked
// audit_events row (prev_event_hash -> event_hash) and one changelog row.
func (a *App) ConfirmEntries(ctx context.Context, entryIDs []string, req WriteRequest) ([]WriteResult, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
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
	actor, err := a.resolveActor(req)
	if err != nil {
		return nil, err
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
	}{
		Action:            ActionEntryConfirm,
		EntryIDs:          cleaned,
		ExpectedRevision:  req.ExpectedRevision,
		ExpectedRevisions: req.ExpectedRevisions,
		ActorType:         actor.Type,
		ActorID:           actor.ID,
		Entrypoint:        actor.Entrypoint,
		Reason:            reason,
		EvidenceRefs:      req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	traceID := actor.TraceID
	if traceID == "" {
		traceID = "trace_" + model.NewRequestID()
	}

	var results []WriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[[]WriteResult](ctx, tx, ActionEntryConfirm, key, inputHash); err != nil {
			return err
		} else if hit {
			for i := range saved {
				saved[i].IdempotentReplay = true
			}
			results = saved
			return nil
		}

		batch := make([]WriteResult, 0, len(cleaned))
		for idx, id := range cleaned {
			before, err := loadEntrySnapshot(ctx, tx, id)
			if err != nil {
				return err
			}
			if before.Status != "pending" {
				if before.Status == "confirmed" {
					return NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 已确认，无法重复确认", id)).WithDetail("entry_id", id)
				}
				return NewError(CodeInvalidArgument, false, fmt.Sprintf("账目 %s 当前状态为 %s，仅待确认账目可确认", id, before.Status)).WithDetail("entry_id", id)
			}

			expectedRev := before.Revision
			if req.ExpectedRevisions != nil {
				if want, ok := req.ExpectedRevisions[id]; ok {
					if want <= 0 {
						return NewError(CodeInvalidArgument, false, "expected_revisions 必须为正整数").WithDetail("entry_id", id)
					}
					if before.Revision != want {
						return NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 版本冲突：期望 %d，当前 %d", id, want, before.Revision)).WithDetail("entry_id", id)
					}
					expectedRev = want
				}
			} else if req.ExpectedRevision > 0 {
				if before.Revision != req.ExpectedRevision {
					return NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 版本冲突：期望 %d，当前 %d", id, req.ExpectedRevision, before.Revision)).WithDetail("entry_id", id)
				}
				expectedRev = req.ExpectedRevision
			}

			after := before
			after.Status = "confirmed"
			after.PendingReason = nil
			after.ConfirmedAt = &nowStr
			after.Revision = before.Revision + 1
			after.UpdatedAt = &nowStr

			// 1. Business update: ledger_entries + ledger_entry_metadata + review_queue.
			if _, err := tx.ExecContext(ctx, `
				UPDATE ledger_entries
				SET status = 'confirmed', pending_reason = NULL, confirmed_at = ?
				WHERE entry_id = ? AND status = 'pending'`,
				nowStr, id,
			); err != nil {
				return err
			}
			res, err := tx.ExecContext(ctx, `
				UPDATE ledger_entry_metadata
				SET revision = revision + 1, updated_at = ?
				WHERE entry_id = ? AND revision = ?`,
				nowStr, id, expectedRev,
			)
			if err != nil {
				return err
			}
			if n, err := res.RowsAffected(); err != nil {
				return err
			} else if n != 1 {
				return NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 并发版本冲突", id)).WithDetail("entry_id", id)
			}

			if _, err := tx.ExecContext(ctx, `
				UPDATE review_queue
				SET status = 'confirmed', revision = ?, updated_at = ?
				WHERE draft_id = ? AND status IN ('pending','approved')`,
				after.Revision, nowStr, id,
			); err != nil {
				return err
			}

			// 2. Per-entry audit write (sequentially chained prev_event_hash -> event_hash inside same tx).
			auditKey := key
			if len(cleaned) > 1 {
				auditKey = fmt.Sprintf("%s#%d:%s", key, idx, id)
			}
			beforeHash := HashSnapshot(before)
			afterHash := HashSnapshot(after)
			evidence := append([]string{before.LineageID}, req.EvidenceRefs...)
			auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
				TraceID:          traceID,
				ActorID:          actor.ID,
				ActorType:        actor.Type,
				Entrypoint:       actor.Entrypoint,
				Action:           ActionEntryConfirm,
				PermissionUsed:   "C",
				ResourceRefs:     []string{id},
				EvidenceRefs:     evidence,
				IdempotencyKey:   auditKey,
				ExpectedRevision: expectedRev,
				BeforeHash:       beforeHash,
				AfterHash:        afterHash,
				OccurredAt:       nowStr,
			})
			if err != nil {
				return err
			}

			// 3. Per-entry changelog write (same sql.Tx).
			changePayload := struct {
				Before EntrySnapshot `json:"before"`
				After  EntrySnapshot `json:"after"`
				Reason string        `json:"reason,omitempty"`
			}{Before: before, After: after, Reason: reason}
			changeID, changeSeq, err := appendChangelog(ctx, tx, "ledger_entry", id, "confirm", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
			if err != nil {
				return err
			}

			batch = append(batch, WriteResult{
				EntryID:          id,
				Status:           after.Status,
				Revision:         after.Revision,
				AuditID:          auditEntry.AuditID,
				BeforeHash:       auditEntry.BeforeHash,
				AfterHash:        auditEntry.AfterHash,
				PrevEventHash:    auditEntry.PrevEventHash,
				EventHash:        auditEntry.EventHash,
				ChangeID:         changeID,
				ChangeSeq:        changeSeq,
				OccurredAt:       nowStr,
				IdempotentReplay: false,
				Entry:            after,
			})
		}

		results = batch
		// 4. Durable batch idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionEntryConfirm, key, actor, inputHash, results, nowStr)
	})
	if err != nil {
		return nil, MapError(err)
	}
	return results, nil
}

// GetEntry reads the current authoritative snapshot of one entry (including voided_at).
func (a *App) GetEntry(ctx context.Context, entryID string) (EntrySnapshot, error) {
	if err := a.requireStore(); err != nil {
		return EntrySnapshot{}, err
	}
	entryID = strings.TrimSpace(entryID)
	if entryID == "" {
		return EntrySnapshot{}, NewError(CodeInvalidArgument, false, "entry_id 必填").WithDetail("field", "entry_id")
	}
	var snap EntrySnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snap, err = loadEntrySnapshot(ctx, tx, entryID)
		return err
	})
	if err != nil {
		return EntrySnapshot{}, MapError(err)
	}
	return snap, nil
}

// ListChangelog returns append-only changelog entries ordered by monotonic seq ASC.
func (a *App) ListChangelog(ctx context.Context, limit int) ([]ChangelogEntry, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	var out []ChangelogEntry
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		query := `
			SELECT seq, change_id, entity_type, entity_id, op, revision, payload_json,
			       audit_id, idempotency_key, actor_id, entrypoint, occurred_at
			FROM changelog
			ORDER BY seq ASC`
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
		out = []ChangelogEntry{}
		for rows.Next() {
			var c ChangelogEntry
			if err := rows.Scan(
				&c.Seq, &c.ChangeID, &c.EntityType, &c.EntityID, &c.Op, &c.Revision, &c.PayloadJSON,
				&c.AuditID, &c.IdempotencyKey, &c.ActorID, &c.Entrypoint, &c.OccurredAt,
			); err != nil {
				return err
			}
			out = append(out, c)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, MapError(err)
	}
	return out, nil
}
