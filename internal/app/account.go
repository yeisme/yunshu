package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
)

const (
	ActionAccountCreate  = "account.create"
	ActionAccountEdit    = "account.edit"
	ActionAccountDisable = "account.disable"
)

// AccountWriteRequest carries idempotency, optimistic lock, actor metadata, and
// account fields for CreateAccount, EditAccount, and DisableAccount.
type AccountWriteRequest struct {
	OpeningBalanceMinor *int64   `json:"opening_balance_minor,omitempty"`
	OpeningBalanceDate  *string  `json:"opening_balance_date,omitempty"`
	BalanceMode         string   `json:"balance_mode,omitempty"`
	CreditLimitMinor    *int64   `json:"credit_limit_minor,omitempty"`
	StatementDay        *int     `json:"statement_day,omitempty"`
	DueDay              *int     `json:"due_day,omitempty"`
	IncludeInNetWorth   *bool    `json:"include_in_net_worth,omitempty"`
	IdempotencyKey      string   `json:"idempotency_key"`
	ExpectedRevision    int      `json:"expected_revision,omitempty"`
	ActorType           string   `json:"actor_type,omitempty"`
	ActorID             string   `json:"actor_id,omitempty"`
	Entrypoint          string   `json:"entrypoint,omitempty"`
	TraceID             string   `json:"trace_id,omitempty"`
	Reason              string   `json:"reason,omitempty"`
	EvidenceRefs        []string `json:"evidence_refs,omitempty"`

	Name        string  `json:"name,omitempty"`
	AccountType string  `json:"account_type,omitempty"` // bank|card|wallet|cash|service|investment|other
	Institution *string `json:"institution,omitempty"`
	Currency    string  `json:"currency,omitempty"`
	Last4       *string `json:"last4,omitempty"`        // 4 ASCII digits when provided
	CardNetwork *string `json:"card_network,omitempty"` // ""|unionpay|visa|mastercard|amex|jcb|discover|unionpay_visa|unionpay_mastercard|unionpay_jcb|unionpay_amex
	SourceID    *string `json:"source_id,omitempty"`    // FK -> source(source_id)
	OpenedOn    *string `json:"opened_on,omitempty"`    // YYYY-MM-DD
	ClosedOn    *string `json:"closed_on,omitempty"`    // YYYY-MM-DD; >= opened_on when both set

	ClearInstitution bool `json:"clear_institution,omitempty"`
	ClearLast4       bool `json:"clear_last4,omitempty"`
	ClearCardNetwork bool `json:"clear_card_network,omitempty"`
	ClearSourceID    bool `json:"clear_source_id,omitempty"`
	ClearOpenedOn    bool `json:"clear_opened_on,omitempty"`
	ClearClosedOn    bool `json:"clear_closed_on,omitempty"`
}

// AccountSnapshot is the authoritative persisted state of a v3 account row plus
// its changelog-backed optimistic-locking revision.
type AccountSnapshot struct {
	OpeningBalanceMinor *int64  `json:"opening_balance_minor,omitempty"`
	OpeningBalanceDate  *string `json:"opening_balance_date,omitempty"`
	BalanceMode         string  `json:"balance_mode,omitempty"`
	CreditLimitMinor    *int64  `json:"credit_limit_minor,omitempty"`
	StatementDay        *int    `json:"statement_day,omitempty"`
	DueDay              *int    `json:"due_day,omitempty"`
	IncludeInNetWorth   bool    `json:"include_in_net_worth,omitempty"`
	AccountID           string  `json:"account_id"`
	Name                string  `json:"name"`
	AccountType         string  `json:"account_type"`
	Institution         *string `json:"institution"`
	Currency            string  `json:"currency"`
	Last4               *string `json:"last4"`
	CardNetwork         *string `json:"card_network"`
	Status              string  `json:"status"`
	SourceID            *string `json:"source_id"`
	OpenedOn            *string `json:"opened_on"`
	ClosedOn            *string `json:"closed_on"`
	Revision            int     `json:"revision"`
	UpdatedAt           *string `json:"updated_at"`
}

// AccountWriteResult is the durable receipt returned by account write use cases.
type AccountWriteResult struct {
	LinkedAssetID     *string         `json:"linked_asset_id,omitempty"`
	LinkedLiabilityID *string         `json:"linked_liability_id,omitempty"`
	AccountID         string          `json:"account_id"`
	Status            string          `json:"status"`
	Revision          int             `json:"revision"`
	AuditID           string          `json:"audit_id"`
	BeforeHash        string          `json:"before_hash,omitempty"`
	AfterHash         string          `json:"after_hash"`
	PrevEventHash     string          `json:"prev_event_hash,omitempty"`
	EventHash         string          `json:"event_hash"`
	ChangeID          string          `json:"change_id"`
	ChangeSeq         int64           `json:"change_seq"`
	OccurredAt        string          `json:"occurred_at"`
	IdempotentReplay  bool            `json:"idempotent_replay"`
	Account           AccountSnapshot `json:"account"`
}

func (r AccountWriteResult) replay() AccountWriteResult {
	// Receipts written before v21 contain neither field. Restore the
	// migration defaults without reading (possibly newer) account state.
	if r.Account.BalanceMode == "" {
		r.Account.BalanceMode = "manual"
		r.Account.IncludeInNetWorth = true
	}
	r.IdempotentReplay = true
	return r
}

// ListAccountsQuery filters persisted accounts.
type ListAccountsQuery struct {
	Status      string `json:"status,omitempty"`       // ""|all|active|archived
	AccountType string `json:"account_type,omitempty"` // ""|all|bank|card|wallet|cash|service|investment|other
	Limit       int    `json:"limit,omitempty"`
}

// ListAccountsPayload is returned by App.ListAccounts.
type ListAccountsPayload struct {
	Items []AccountSnapshot `json:"items"`
	Total int               `json:"total"`
}

func validAccountType(t string) bool {
	switch t {
	case "bank", "card", "wallet", "cash", "service", "investment", "other":
		return true
	default:
		return false
	}
}

func validAccountStatus(s string) bool {
	return s == "active" || s == "archived"
}

func validateLast4(p *string) (*string, error) {
	v := trimOptionalString(p)
	if v == nil {
		return nil, nil
	}
	s := *v
	if len(s) != 4 {
		return nil, NewError(CodeInvalidArgument, false, "last4 必须为 4 位数字").WithDetail("field", "last4")
	}
	for i := 0; i < 4; i++ {
		if s[i] < '0' || s[i] > '9' {
			return nil, NewError(CodeInvalidArgument, false, "last4 必须为 4 位数字").WithDetail("field", "last4")
		}
	}
	return &s, nil
}

func validCardNetwork(n string) bool {
	switch n {
	case "", "unionpay", "visa", "mastercard", "amex", "jcb", "discover",
		"unionpay_visa", "unionpay_mastercard", "unionpay_jcb", "unionpay_amex":
		return true
	default:
		return false
	}
}

func validateCardNetwork(p *string) (*string, error) {
	v := trimOptionalString(p)
	if v == nil {
		return nil, nil
	}
	s := strings.ToLower(*v)
	if !validCardNetwork(s) {
		return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的卡组织 card_network: %q", *p)).WithDetail("field", "card_network")
	}
	if s == "" {
		return nil, nil
	}
	return &s, nil
}

func cardNetworkDBValue(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

const accountColumns = `account_id, name, account_type, institution, currency, last4,
 NULLIF(card_network,''), status, source_id, opened_on, closed_on,
 opening_balance_minor, opening_balance_date, balance_mode, credit_limit_minor, statement_day, due_day, include_in_net_worth`

func scanAccount(row interface{ Scan(...any) error }) (AccountSnapshot, error) {
	var a AccountSnapshot
	err := row.Scan(&a.AccountID, &a.Name, &a.AccountType, &a.Institution, &a.Currency, &a.Last4, &a.CardNetwork, &a.Status, &a.SourceID, &a.OpenedOn, &a.ClosedOn,
		&a.OpeningBalanceMinor, &a.OpeningBalanceDate, &a.BalanceMode, &a.CreditLimitMinor, &a.StatementDay, &a.DueDay, &a.IncludeInNetWorth)
	return a, err
}

func loadAccountSnapshot(ctx context.Context, tx *sql.Tx, accountID string) (AccountSnapshot, error) {
	a, err := scanAccount(tx.QueryRowContext(ctx, "SELECT "+accountColumns+" FROM account WHERE account_id=?", accountID))
	if errors.Is(err, sql.ErrNoRows) {
		return a, NewError(CodeNotFound, false, "找不到账户 "+accountID)
	}
	if err != nil {
		return a, err
	}
	rev, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "account", accountID)
	if err != nil {
		return AccountSnapshot{}, err
	}
	a.Revision = rev
	a.UpdatedAt = updatedAt
	return a, nil
}

func syncLegacyAccountRow(ctx context.Context, tx *sql.Tx, snap AccountSnapshot) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id, card_network)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(account_id) DO UPDATE SET
			name = excluded.name,
			account_type = excluded.account_type,
			institution = excluded.institution,
			currency = excluded.currency,
			status = excluded.status,
			source_id = excluded.source_id,
			card_network = excluded.card_network`,
		snap.AccountID, snap.Name, snap.AccountType, nullableStr(snap.Institution),
		snap.Currency, snap.Status, nullableStr(snap.SourceID), cardNetworkDBValue(snap.CardNetwork),
	)
	return err
}

// CreateAccount creates a new active account in both v3 `account` and legacy
// `ledger_accounts` (keeping ledger_entries, subscriptions, assets, and
// liabilities FKs consistent) alongside audit and changelog in one transaction.
func (a *App) CreateAccount(ctx context.Context, req AccountWriteRequest) (AccountWriteResult, error) {
	return a.createAccount(ctx, req, "")
}
func (a *App) createAccount(ctx context.Context, req AccountWriteRequest, kind string) (AccountWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return AccountWriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return AccountWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AccountWriteResult{}, err
	}
	name := strings.TrimSpace(req.Name)
	if n := utf8.RuneCountInString(name); n < 1 || n > 120 {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "账户名称长度必须在 1 到 120 个字符之间").WithDetail("field", "name")
	}
	acctType := strings.ToLower(strings.TrimSpace(req.AccountType))
	if !validAccountType(acctType) {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的账户类型 account_type: %q", req.AccountType)).WithDetail("field", "account_type")
	}
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	if !validCurrency(currency) {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}
	institution := trimOptionalString(req.Institution)
	last4, err := validateLast4(req.Last4)
	if err != nil {
		return AccountWriteResult{}, err
	}
	cardNetwork, err := validateCardNetwork(req.CardNetwork)
	if err != nil {
		return AccountWriteResult{}, err
	}
	sourceID := trimOptionalString(req.SourceID)
	openedOn, err := parseOptionalDateOnly("opened_on", req.OpenedOn)
	if err != nil {
		return AccountWriteResult{}, err
	}
	closedOn, err := parseOptionalDateOnly("closed_on", req.ClosedOn)
	if err != nil {
		return AccountWriteResult{}, err
	}
	if openedOn != nil && closedOn != nil && *closedOn < *openedOn {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "closed_on 不能早于 opened_on").WithDetail("field", "closed_on")
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action       string   `json:"action"`
		ActorType    string   `json:"actor_type"`
		ActorID      string   `json:"actor_id"`
		Entrypoint   string   `json:"entrypoint"`
		Name         string   `json:"name"`
		AccountType  string   `json:"account_type"`
		Institution  *string  `json:"institution"`
		Currency     string   `json:"currency"`
		Last4        *string  `json:"last4"`
		CardNetwork  *string  `json:"card_network"`
		SourceID     *string  `json:"source_id"`
		OpenedOn     *string  `json:"opened_on"`
		ClosedOn     *string  `json:"closed_on"`
		Reason       string   `json:"reason"`
		EvidenceRefs []string `json:"evidence_refs"`
	}{
		Action:       ActionAccountCreate,
		ActorType:    actor.Type,
		ActorID:      actor.ID,
		Entrypoint:   actor.Entrypoint,
		Name:         name,
		AccountType:  acctType,
		Institution:  institution,
		Currency:     currency,
		Last4:        last4,
		CardNetwork:  cardNetwork,
		SourceID:     sourceID,
		OpenedOn:     openedOn,
		ClosedOn:     closedOn,
		Reason:       reason,
		EvidenceRefs: req.EvidenceRefs,
	})

	inputHash = accountConfigHash(inputHash, req)
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	action := ActionAccountCreate
	if kind != "" {
		action = "account.create_unified"
		inputHash = HashSnapshot([]string{inputHash, kind})
	}
	var result AccountWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[AccountWriteResult](ctx, tx, action, key, inputHash); err != nil {
			return err
		} else if hit {
			result = saved.replay()
			return nil
		}

		var nameTaken bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account WHERE name = ?)`, name).Scan(&nameTaken); err != nil {
			return err
		}
		if nameTaken {
			return NewError(CodeDuplicate, false, fmt.Sprintf("账户名称已存在: %s", name)).WithDetail("field", "name")
		}
		if sourceID != nil {
			var srcExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM source WHERE source_id = ?)`, *sourceID).Scan(&srcExists); err != nil {
				return err
			}
			if !srcExists {
				return NewError(CodeNotFound, false, fmt.Sprintf("来源不存在: %s", *sourceID)).WithDetail("source_id", *sourceID)
			}
		}

		accountID := "acct_" + model.NewRequestID()
		snap := AccountSnapshot{
			AccountID:   accountID,
			Name:        name,
			AccountType: acctType,
			Institution: institution,
			Currency:    currency,
			Last4:       last4,
			CardNetwork: cardNetwork,
			Status:      "active",
			SourceID:    sourceID,
			OpenedOn:    openedOn,
			ClosedOn:    closedOn,
			Revision:    1,
			UpdatedAt:   &nowStr,
		}

		snap.BalanceMode = "manual"
		snap.IncludeInNetWorth = true
		if kind != "" {
			snap.BalanceMode = "computed_from_ledger"
			if req.OpeningBalanceMinor != nil && req.OpeningBalanceDate == nil {
				date := nowStr[:10]
				req.OpeningBalanceDate = &date
			}
		}
		if err := applyAccountConfig(&snap, req); err != nil {
			return err
		}
		// 1. Business write: insert canonical v3 `account` first, then mirror to `ledger_accounts`
		//    (expand_account_insert uses ON CONFLICT(account_id) DO NOTHING so v3 fields stay intact).
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO account(
				account_id, name, account_type, institution, currency, last4, card_network, status, source_id, opened_on, closed_on, opening_balance_minor, opening_balance_date, balance_mode, credit_limit_minor, statement_day, due_day, include_in_net_worth
			) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			snap.AccountID, snap.Name, snap.AccountType, nullableStr(snap.Institution),
			snap.Currency, nullableStr(snap.Last4), cardNetworkDBValue(snap.CardNetwork), nullableStr(snap.SourceID),
			nullableStr(snap.OpenedOn), nullableStr(snap.ClosedOn), snap.OpeningBalanceMinor, snap.OpeningBalanceDate, snap.BalanceMode, snap.CreditLimitMinor, snap.StatementDay, snap.DueDay, snap.IncludeInNetWorth,
		); err != nil {
			return err
		}
		if err := syncLegacyAccountRow(ctx, tx, snap); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         action,
			PermissionUsed: "D",
			ResourceRefs:   []string{accountID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			After  AccountSnapshot `json:"after"`
			Reason string          `json:"reason,omitempty"`
		}{After: snap, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "account", accountID, "create", 1, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = AccountWriteResult{
			AccountID:        accountID,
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
			Account:          snap,
		}

		if kind != "" {
			if err := createAccountProjection(ctx, tx, kind, &result, key, actor); err != nil {
				return err
			}
		}
		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, action, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return AccountWriteResult{}, MapError(err)
	}
	return result, nil
}

// EditAccount updates mutable fields of an active account with optimistic
// revision locking, audit chain, and changelog in one transaction.
func (a *App) EditAccount(ctx context.Context, accountID string, req AccountWriteRequest) (AccountWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return AccountWriteResult{}, err
	}
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "account_id 必填").WithDetail("field", "account_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return AccountWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "编辑账户必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AccountWriteResult{}, err
	}

	name := strings.TrimSpace(req.Name)
	if name != "" && utf8.RuneCountInString(name) > 120 {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "账户名称长度不能超过 120 个字符").WithDetail("field", "name")
	}
	acctType := strings.ToLower(strings.TrimSpace(req.AccountType))
	if acctType != "" && !validAccountType(acctType) {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的账户类型 account_type: %q", req.AccountType)).WithDetail("field", "account_type")
	}
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency != "" && !validCurrency(currency) {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}
	last4, err := validateLast4(req.Last4)
	if err != nil {
		return AccountWriteResult{}, err
	}
	cardNetwork, err := validateCardNetwork(req.CardNetwork)
	if err != nil {
		return AccountWriteResult{}, err
	}
	openedOn, err := parseOptionalDateOnly("opened_on", req.OpenedOn)
	if err != nil {
		return AccountWriteResult{}, err
	}
	closedOn, err := parseOptionalDateOnly("closed_on", req.ClosedOn)
	if err != nil {
		return AccountWriteResult{}, err
	}

	hasMutation := hasAccountConfig(req) || name != "" || acctType != "" || currency != "" ||
		req.Institution != nil || req.ClearInstitution ||
		req.Last4 != nil || req.ClearLast4 ||
		req.CardNetwork != nil || req.ClearCardNetwork ||
		req.SourceID != nil || req.ClearSourceID ||
		req.OpenedOn != nil || req.ClearOpenedOn ||
		req.ClosedOn != nil || req.ClearClosedOn
	if !hasMutation {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段").WithDetail("field", "name")
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		AccountID        string   `json:"account_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Name             string   `json:"name"`
		AccountType      string   `json:"account_type"`
		Institution      *string  `json:"institution"`
		Currency         string   `json:"currency"`
		Last4            *string  `json:"last4"`
		CardNetwork      *string  `json:"card_network"`
		SourceID         *string  `json:"source_id"`
		OpenedOn         *string  `json:"opened_on"`
		ClosedOn         *string  `json:"closed_on"`
		ClearInstitution bool     `json:"clear_institution"`
		ClearLast4       bool     `json:"clear_last4"`
		ClearCardNetwork bool     `json:"clear_card_network"`
		ClearSourceID    bool     `json:"clear_source_id"`
		ClearOpenedOn    bool     `json:"clear_opened_on"`
		ClearClosedOn    bool     `json:"clear_closed_on"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionAccountEdit,
		AccountID:        accountID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		Name:             name,
		AccountType:      acctType,
		Institution:      trimOptionalString(req.Institution),
		Currency:         currency,
		Last4:            last4,
		CardNetwork:      cardNetwork,
		SourceID:         trimOptionalString(req.SourceID),
		OpenedOn:         openedOn,
		ClosedOn:         closedOn,
		ClearInstitution: req.ClearInstitution,
		ClearLast4:       req.ClearLast4,
		ClearCardNetwork: req.ClearCardNetwork,
		ClearSourceID:    req.ClearSourceID,
		ClearOpenedOn:    req.ClearOpenedOn,
		ClearClosedOn:    req.ClearClosedOn,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	inputHash = accountConfigHash(inputHash, req)
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result AccountWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[AccountWriteResult](ctx, tx, ActionAccountEdit, key, inputHash); err != nil {
			return err
		} else if hit {
			result = saved.replay()
			return nil
		}

		before, err := loadAccountSnapshot(ctx, tx, accountID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("account_id", accountID)
		}
		if before.Status == "archived" {
			return NewError(CodeInvalidArgument, false, "已停用的账户不可编辑").WithDetail("account_id", accountID)
		}

		after := before
		if err := applyAccountConfig(&after, req); err != nil {
			return err
		}
		if name != "" {
			after.Name = name
		}
		if acctType != "" {
			after.AccountType = acctType
		}
		if currency != "" && currency != before.Currency {
			var hasRefs bool
			if err := tx.QueryRowContext(ctx, `
				SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE account_id = ?)
				    OR EXISTS(SELECT 1 FROM subscriptions WHERE account_id = ?) OR EXISTS(SELECT 1 FROM account_balance_snapshot WHERE account_id=?) OR EXISTS(SELECT 1 FROM assets WHERE account_id=?) OR EXISTS(SELECT 1 FROM liabilities WHERE account_id=?)`,
				accountID, accountID, accountID, accountID, accountID,
			).Scan(&hasRefs); err != nil {
				return err
			}
			if hasRefs || before.OpeningBalanceMinor != nil {
				return NewError(CodeInvalidArgument, false, "账户已关联账目或订阅，不可修改币种").WithDetail("field", "currency")
			}
			after.Currency = currency
		}
		if req.ClearInstitution {
			after.Institution = nil
		} else if req.Institution != nil {
			after.Institution = trimOptionalString(req.Institution)
		}
		if req.ClearLast4 {
			after.Last4 = nil
		} else if req.Last4 != nil {
			after.Last4 = last4
		}
		if req.ClearCardNetwork {
			after.CardNetwork = nil
		} else if req.CardNetwork != nil {
			after.CardNetwork = cardNetwork
		}
		if req.ClearSourceID {
			after.SourceID = nil
		} else if req.SourceID != nil {
			after.SourceID = trimOptionalString(req.SourceID)
		}
		if req.ClearOpenedOn {
			after.OpenedOn = nil
		} else if req.OpenedOn != nil {
			after.OpenedOn = openedOn
		}
		if req.ClearClosedOn {
			after.ClosedOn = nil
		} else if req.ClosedOn != nil {
			after.ClosedOn = closedOn
		}

		if after.OpenedOn != nil && after.ClosedOn != nil && *after.ClosedOn < *after.OpenedOn {
			return NewError(CodeInvalidArgument, false, "closed_on 不能早于 opened_on").WithDetail("field", "closed_on")
		}
		var nameTaken bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account WHERE name = ? AND account_id <> ?)`, after.Name, accountID).Scan(&nameTaken); err != nil {
			return err
		}
		if nameTaken {
			return NewError(CodeDuplicate, false, fmt.Sprintf("账户名称已存在: %s", after.Name)).WithDetail("field", "name")
		}
		if after.SourceID != nil {
			var srcExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM source WHERE source_id = ?)`, *after.SourceID).Scan(&srcExists); err != nil {
				return err
			}
			if !srcExists {
				return NewError(CodeNotFound, false, fmt.Sprintf("来源不存在: %s", *after.SourceID)).WithDetail("source_id", *after.SourceID)
			}
		}

		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. Business write (canonical `account` + mirror `ledger_accounts`).
		if _, err := tx.ExecContext(ctx, `
			UPDATE account
			SET name = ?, account_type = ?, institution = ?, currency = ?, last4 = ?, card_network = ?,
			    source_id = ?, opened_on = ?, closed_on = ?, opening_balance_minor=?,opening_balance_date=?,balance_mode=?,credit_limit_minor=?,statement_day=?,due_day=?,include_in_net_worth=?
			WHERE account_id = ?`,
			after.Name, after.AccountType, nullableStr(after.Institution), after.Currency,
			nullableStr(after.Last4), cardNetworkDBValue(after.CardNetwork), nullableStr(after.SourceID), nullableStr(after.OpenedOn),
			nullableStr(after.ClosedOn), after.OpeningBalanceMinor, after.OpeningBalanceDate, after.BalanceMode, after.CreditLimitMinor, after.StatementDay, after.DueDay, after.IncludeInNetWorth, accountID,
		); err != nil {
			return err
		}
		if err := syncLegacyAccountRow(ctx, tx, after); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionAccountEdit,
			PermissionUsed:   "C",
			ResourceRefs:     []string{accountID},
			EvidenceRefs:     req.EvidenceRefs,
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
			Before AccountSnapshot `json:"before"`
			After  AccountSnapshot `json:"after"`
			Reason string          `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "account", accountID, "update", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = AccountWriteResult{
			AccountID:        accountID,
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
			Account:          after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionAccountEdit, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return AccountWriteResult{}, MapError(err)
	}
	return result, nil
}

// DisableAccount transitions an account to status="archived" (and records
// closed_on if unset) without ever deleting the account row or breaking
// historical ledger references.
func (a *App) DisableAccount(ctx context.Context, accountID string, req AccountWriteRequest) (AccountWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return AccountWriteResult{}, err
	}
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "account_id 必填").WithDetail("field", "account_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return AccountWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "停用账户必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AccountWriteResult{}, err
	}
	closedOnReq, err := parseOptionalDateOnly("closed_on", req.ClosedOn)
	if err != nil {
		return AccountWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		AccountID        string   `json:"account_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		ClosedOn         *string  `json:"closed_on"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionAccountDisable,
		AccountID:        accountID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		ClosedOn:         closedOnReq,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)
	today := now.Format(time.DateOnly)

	var result AccountWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[AccountWriteResult](ctx, tx, ActionAccountDisable, key, inputHash); err != nil {
			return err
		} else if hit {
			result = saved.replay()
			return nil
		}

		before, err := loadAccountSnapshot(ctx, tx, accountID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("account_id", accountID)
		}
		if before.Status == "archived" {
			return NewError(CodeInvalidArgument, false, "账户已处于停用状态").WithDetail("account_id", accountID)
		}

		closedOn := closedOnReq
		if closedOn == nil {
			if before.ClosedOn != nil {
				v := *before.ClosedOn
				closedOn = &v
			} else {
				d := today
				if before.OpenedOn != nil && d < *before.OpenedOn {
					d = *before.OpenedOn
				}
				closedOn = &d
			}
		} else if before.OpenedOn != nil && *closedOn < *before.OpenedOn {
			return NewError(CodeInvalidArgument, false, "closed_on 不能早于 opened_on").WithDetail("field", "closed_on")
		}

		after := before
		after.Status = "archived"
		after.ClosedOn = closedOn
		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. State change (NO DELETE).
		if _, err := tx.ExecContext(ctx, `UPDATE account SET status = 'archived', closed_on = ? WHERE account_id = ?`, *closedOn, accountID); err != nil {
			return err
		}
		if err := syncLegacyAccountRow(ctx, tx, after); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionAccountDisable,
			PermissionUsed:   "C",
			ResourceRefs:     []string{accountID},
			EvidenceRefs:     req.EvidenceRefs,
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
			Intent string          `json:"intent"`
			Before AccountSnapshot `json:"before"`
			After  AccountSnapshot `json:"after"`
			Reason string          `json:"reason,omitempty"`
		}{Intent: "disable", Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "account", accountID, "status_change", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = AccountWriteResult{
			AccountID:        accountID,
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
			Account:          after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionAccountDisable, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return AccountWriteResult{}, MapError(err)
	}
	return result, nil
}

// GetAccount returns the current persisted snapshot of an account.
func (a *App) GetAccount(ctx context.Context, accountID string) (AccountSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return AccountSnapshot{}, err
	}
	accountID = strings.TrimSpace(accountID)
	if accountID == "" {
		return AccountSnapshot{}, NewError(CodeInvalidArgument, false, "account_id 必填").WithDetail("field", "account_id")
	}
	var snap AccountSnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snap, err = loadAccountSnapshot(ctx, tx, accountID)
		return err
	})
	if err != nil {
		return AccountSnapshot{}, MapError(err)
	}
	return snap, nil
}

// ListAccounts queries persisted accounts (including disabled/archived rows).
func (a *App) ListAccounts(ctx context.Context, q ListAccountsQuery) (ListAccountsPayload, error) {
	if err := a.requireStore(); err != nil {
		return ListAccountsPayload{}, err
	}
	status := strings.ToLower(strings.TrimSpace(q.Status))
	if status != "" && status != "all" && !validAccountStatus(status) {
		return ListAccountsPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的账户状态过滤: %q", q.Status)).WithDetail("field", "status")
	}
	acctType := strings.ToLower(strings.TrimSpace(q.AccountType))
	if acctType != "" && acctType != "all" && !validAccountType(acctType) {
		return ListAccountsPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的账户类型过滤: %q", q.AccountType)).WithDetail("field", "account_type")
	}
	limit, err := normalizeListLimit(q.Limit)
	if err != nil {
		return ListAccountsPayload{}, err
	}

	var conds []string
	var args []any
	if status != "" && status != "all" {
		conds = append(conds, "status = ?")
		args = append(args, status)
	}
	if acctType != "" && acctType != "all" {
		conds = append(conds, "account_type = ?")
		args = append(args, acctType)
	}
	whereClause := ""
	if len(conds) > 0 {
		whereClause = " WHERE " + strings.Join(conds, " AND ")
	}

	out := ListAccountsPayload{Items: []AccountSnapshot{}}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM account`+whereClause, args...).Scan(&out.Total); err != nil {
			return err
		}
		queryArgs := append(append([]any{}, args...), limit)
		rows, err := tx.QueryContext(ctx, `
			SELECT `+accountColumns+` FROM account`+whereClause+`
			ORDER BY status ASC, name ASC, account_id ASC
			LIMIT ?`, queryArgs...,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			acc, err := scanAccount(rows)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, acc)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for i := range out.Items {
			rev, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "account", out.Items[i].AccountID)
			if err != nil {
				return err
			}
			out.Items[i].Revision = rev
			out.Items[i].UpdatedAt = updatedAt
		}
		return nil
	})
	if err != nil {
		return ListAccountsPayload{}, MapError(err)
	}
	return out, nil
}
