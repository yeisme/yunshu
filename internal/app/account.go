package app

import (
	"context"
	"database/sql"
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
	AccountType string  `json:"account_type,omitempty"`
	Institution *string `json:"institution,omitempty"`
	Currency    string  `json:"currency,omitempty"`
	Last4       *string `json:"last4,omitempty"`
	CardNetwork *string `json:"card_network,omitempty"`
	SourceID    *string `json:"source_id,omitempty"`
	OpenedOn    *string `json:"opened_on,omitempty"`
	ClosedOn    *string `json:"closed_on,omitempty"`

	ClearInstitution bool `json:"clear_institution,omitempty"`
	ClearLast4       bool `json:"clear_last4,omitempty"`
	ClearCardNetwork bool `json:"clear_card_network,omitempty"`
	ClearSourceID    bool `json:"clear_source_id,omitempty"`
	ClearOpenedOn    bool `json:"clear_opened_on,omitempty"`
	ClearClosedOn    bool `json:"clear_closed_on,omitempty"`
}

func (r AccountWriteRequest) writeMeta() writeActorFields {
	return writeActorFields{r.IdempotencyKey, r.ExpectedRevision, r.ActorType, r.ActorID, r.Entrypoint, r.TraceID}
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
	if r.Account.BalanceMode == "" {
		r.Account.BalanceMode = "manual"
		r.Account.IncludeInNetWorth = true
	}
	r.IdempotentReplay = true
	return r
}

func markAccountReplay(r *AccountWriteResult) { *r = r.replay() }

func buildAccountWriteResult(snap AccountSnapshot, ca committedAudit, nowStr string) AccountWriteResult {
	return AccountWriteResult{
		AccountID: snap.AccountID, Status: snap.Status, Revision: snap.Revision,
		AuditID: ca.Audit.AuditID, BeforeHash: ca.Audit.BeforeHash, AfterHash: ca.Audit.AfterHash,
		PrevEventHash: ca.Audit.PrevEventHash, EventHash: ca.Audit.EventHash,
		ChangeID: ca.ChangeID, ChangeSeq: ca.ChangeSeq, OccurredAt: nowStr, Account: snap,
	}
}

// ListAccountsQuery filters persisted accounts.
type ListAccountsQuery struct {
	Status      string `json:"status,omitempty"`
	AccountType string `json:"account_type,omitempty"`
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

func validAccountStatus(s string) bool { return s == "active" || s == "archived" }

func validateLast4(p *string) (*string, error) {
	v := trimOptionalString(p)
	if v == nil {
		return nil, nil
	}
	s := *v
	if len(s) != 4 {
		return nil, NewError(CodeInvalidArgument, false, "last4 必须为 4 位数字").WithDetail("field", "last4")
	}
	for i := range 4 {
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
	if err != nil {
		return AccountSnapshot{}, mapNotFoundErr(err, "找不到账户 "+accountID, "account_id", accountID)
	}
	if a.Revision, a.UpdatedAt, err = entityRevisionAndUpdated(ctx, tx, "account", accountID); err != nil {
		return AccountSnapshot{}, err
	}
	return a, nil
}

func syncLegacyAccountRow(ctx context.Context, tx *sql.Tx, snap AccountSnapshot) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id, card_network)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(account_id) DO UPDATE SET
			name=excluded.name, account_type=excluded.account_type, institution=excluded.institution,
			currency=excluded.currency, status=excluded.status, source_id=excluded.source_id, card_network=excluded.card_network`,
		snap.AccountID, snap.Name, snap.AccountType, nullableStr(snap.Institution),
		snap.Currency, snap.Status, nullableStr(snap.SourceID), cardNetworkDBValue(snap.CardNetwork),
	)
	return err
}

// CreateAccount creates a new active account in both v3 `account` and legacy `ledger_accounts`.
func (a *App) CreateAccount(ctx context.Context, req AccountWriteRequest) (AccountWriteResult, error) {
	return a.createAccount(ctx, req, "")
}

func (a *App) createAccount(ctx context.Context, req AccountWriteRequest, kind string) (AccountWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), false, "")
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
	currency, err := normalizeCurrencyOrDefault(req.Currency, a.config.DefaultCurrency)
	if err != nil {
		return AccountWriteResult{}, err
	}
	institution, sourceID := trimOptionalString(req.Institution), trimOptionalString(req.SourceID)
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
	if openedOn != nil && closedOn != nil && *closedOn < *openedOn {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "closed_on 不能早于 opened_on").WithDetail("field", "closed_on")
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := accountConfigHash(HashSnapshot(struct {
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
	}{ActionAccountCreate, w.actor.Type, w.actor.ID, w.actor.Entrypoint, name, acctType, institution, currency, last4, cardNetwork, sourceID, openedOn, closedOn, reason, req.EvidenceRefs}), req)

	action := ActionAccountCreate
	if kind != "" {
		action = "account.create_unified"
		inputHash = HashSnapshot([]string{inputHash, kind})
	}
	return runIdempotentTx(ctx, a, action, w.key, w.actor, inputHash, w.nowStr, markAccountReplay, func(tx *sql.Tx) (AccountWriteResult, error) {
		var nameTaken bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account WHERE name = ?)`, name).Scan(&nameTaken); err != nil {
			return AccountWriteResult{}, err
		}
		if nameTaken {
			return AccountWriteResult{}, NewError(CodeDuplicate, false, fmt.Sprintf("账户名称已存在: %s", name)).WithDetail("field", "name")
		}
		if sourceID != nil {
			if err := requireRowExists(ctx, tx, `SELECT EXISTS(SELECT 1 FROM source WHERE source_id = ?)`, *sourceID, fmt.Sprintf("来源不存在: %s", *sourceID), "source_id"); err != nil {
				return AccountWriteResult{}, err
			}
		}
		snap := AccountSnapshot{
			AccountID: "acct_" + model.NewRequestID(), Name: name, AccountType: acctType,
			Institution: institution, Currency: currency, Last4: last4, CardNetwork: cardNetwork,
			Status: "active", SourceID: sourceID, OpenedOn: openedOn, ClosedOn: closedOn,
			Revision: 1, UpdatedAt: &w.nowStr, BalanceMode: "manual", IncludeInNetWorth: true,
		}
		if kind != "" {
			snap.BalanceMode = "computed_from_ledger"
			if req.OpeningBalanceMinor != nil && req.OpeningBalanceDate == nil {
				date := w.nowStr[:10]
				req.OpeningBalanceDate = &date
			}
		}
		if err := applyAccountConfig(&snap, req); err != nil {
			return AccountWriteResult{}, err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO account(account_id, name, account_type, institution, currency, last4, card_network, status, source_id, opened_on, closed_on,
				opening_balance_minor, opening_balance_date, balance_mode, credit_limit_minor, statement_day, due_day, include_in_net_worth)
			VALUES (?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?)`,
			snap.AccountID, snap.Name, snap.AccountType, nullableStr(snap.Institution), snap.Currency,
			nullableStr(snap.Last4), cardNetworkDBValue(snap.CardNetwork), nullableStr(snap.SourceID),
			nullableStr(snap.OpenedOn), nullableStr(snap.ClosedOn), snap.OpeningBalanceMinor,
			snap.OpeningBalanceDate, snap.BalanceMode, snap.CreditLimitMinor, snap.StatementDay, snap.DueDay, snap.IncludeInNetWorth,
		); err != nil {
			return AccountWriteResult{}, err
		}
		if err := syncLegacyAccountRow(ctx, tx, snap); err != nil {
			return AccountWriteResult{}, err
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: action, Permission: "D", EntityType: "account", EntityID: snap.AccountID, Op: "create", Revision: 1,
			EvidenceRefs: req.EvidenceRefs, AfterHash: HashSnapshot(snap),
			ChangePayload: struct {
				After  AccountSnapshot `json:"after"`
				Reason string          `json:"reason,omitempty"`
			}{After: snap, Reason: reason},
		})
		if err != nil {
			return AccountWriteResult{}, err
		}
		res := buildAccountWriteResult(snap, ca, w.nowStr)
		if kind != "" {
			if err := createAccountProjection(ctx, tx, kind, &res, w.key, w.actor); err != nil {
				return AccountWriteResult{}, err
			}
		}
		return res, nil
	})
}

// EditAccount updates mutable fields of an active account with optimistic revision locking.
func (a *App) EditAccount(ctx context.Context, accountID string, req AccountWriteRequest) (AccountWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "编辑账户必须提供正整数 expected_revision")
	if err != nil {
		return AccountWriteResult{}, err
	}
	if accountID, err = requireEntityID("account_id", accountID); err != nil {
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
	if !hasAccountConfig(req) && name == "" && acctType == "" && currency == "" &&
		req.Institution == nil && !req.ClearInstitution && req.Last4 == nil && !req.ClearLast4 &&
		req.CardNetwork == nil && !req.ClearCardNetwork && req.SourceID == nil && !req.ClearSourceID &&
		req.OpenedOn == nil && !req.ClearOpenedOn && req.ClosedOn == nil && !req.ClearClosedOn {
		return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段").WithDetail("field", "name")
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := accountConfigHash(HashSnapshot(struct {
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
	}{ActionAccountEdit, accountID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, name, acctType, trimOptionalString(req.Institution), currency, last4, cardNetwork, trimOptionalString(req.SourceID), openedOn, closedOn, req.ClearInstitution, req.ClearLast4, req.ClearCardNetwork, req.ClearSourceID, req.ClearOpenedOn, req.ClearClosedOn, reason, req.EvidenceRefs}), req)

	return runIdempotentTx(ctx, a, ActionAccountEdit, w.key, w.actor, inputHash, w.nowStr, markAccountReplay, func(tx *sql.Tx) (AccountWriteResult, error) {
		before, err := loadAccountSnapshot(ctx, tx, accountID)
		if err != nil {
			return AccountWriteResult{}, err
		}
		if err := checkExpectedRevision("account_id", accountID, before.Revision, req.ExpectedRevision); err != nil {
			return AccountWriteResult{}, err
		}
		if before.Status == "archived" {
			return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "已停用的账户不可编辑").WithDetail("account_id", accountID)
		}
		after := before
		if err := applyAccountConfig(&after, req); err != nil {
			return AccountWriteResult{}, err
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
				SELECT EXISTS(SELECT 1 FROM ledger_entries WHERE account_id=?)
				    OR EXISTS(SELECT 1 FROM subscriptions WHERE account_id=?)
				    OR EXISTS(SELECT 1 FROM account_balance_snapshot WHERE account_id=?)
				    OR EXISTS(SELECT 1 FROM assets WHERE account_id=?)
				    OR EXISTS(SELECT 1 FROM liabilities WHERE account_id=?)`,
				accountID, accountID, accountID, accountID, accountID,
			).Scan(&hasRefs); err != nil {
				return AccountWriteResult{}, err
			}
			if hasRefs || before.OpeningBalanceMinor != nil {
				return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "账户已关联账目或订阅，不可修改币种").WithDetail("field", "currency")
			}
			after.Currency = currency
		}
		applyOptional := func(dst **string, clear bool, set bool, val *string) {
			if clear {
				*dst = nil
			} else if set {
				*dst = val
			}
		}
		applyOptional(&after.Institution, req.ClearInstitution, req.Institution != nil, trimOptionalString(req.Institution))
		applyOptional(&after.Last4, req.ClearLast4, req.Last4 != nil, last4)
		applyOptional(&after.CardNetwork, req.ClearCardNetwork, req.CardNetwork != nil, cardNetwork)
		applyOptional(&after.SourceID, req.ClearSourceID, req.SourceID != nil, trimOptionalString(req.SourceID))
		applyOptional(&after.OpenedOn, req.ClearOpenedOn, req.OpenedOn != nil, openedOn)
		applyOptional(&after.ClosedOn, req.ClearClosedOn, req.ClosedOn != nil, closedOn)

		if after.OpenedOn != nil && after.ClosedOn != nil && *after.ClosedOn < *after.OpenedOn {
			return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "closed_on 不能早于 opened_on").WithDetail("field", "closed_on")
		}
		var nameTaken bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account WHERE name = ? AND account_id <> ?)`, after.Name, accountID).Scan(&nameTaken); err != nil {
			return AccountWriteResult{}, err
		}
		if nameTaken {
			return AccountWriteResult{}, NewError(CodeDuplicate, false, fmt.Sprintf("账户名称已存在: %s", after.Name)).WithDetail("field", "name")
		}
		if after.SourceID != nil {
			if err := requireRowExists(ctx, tx, `SELECT EXISTS(SELECT 1 FROM source WHERE source_id = ?)`, *after.SourceID, fmt.Sprintf("来源不存在: %s", *after.SourceID), "source_id"); err != nil {
				return AccountWriteResult{}, err
			}
		}
		after.Revision = before.Revision + 1
		after.UpdatedAt = &w.nowStr
		if _, err := tx.ExecContext(ctx, `
			UPDATE account SET name=?, account_type=?, institution=?, currency=?, last4=?, card_network=?,
			       source_id=?, opened_on=?, closed_on=?, opening_balance_minor=?, opening_balance_date=?,
			       balance_mode=?, credit_limit_minor=?, statement_day=?, due_day=?, include_in_net_worth=?
			WHERE account_id=?`,
			after.Name, after.AccountType, nullableStr(after.Institution), after.Currency,
			nullableStr(after.Last4), cardNetworkDBValue(after.CardNetwork), nullableStr(after.SourceID), nullableStr(after.OpenedOn),
			nullableStr(after.ClosedOn), after.OpeningBalanceMinor, after.OpeningBalanceDate, after.BalanceMode,
			after.CreditLimitMinor, after.StatementDay, after.DueDay, after.IncludeInNetWorth, accountID,
		); err != nil {
			return AccountWriteResult{}, err
		}
		if err := syncLegacyAccountRow(ctx, tx, after); err != nil {
			return AccountWriteResult{}, err
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionAccountEdit, Permission: "C", EntityType: "account", EntityID: accountID, Op: "update",
			Revision: after.Revision, ExpectedRevision: req.ExpectedRevision, EvidenceRefs: req.EvidenceRefs,
			BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Before AccountSnapshot `json:"before"`
				After  AccountSnapshot `json:"after"`
				Reason string          `json:"reason,omitempty"`
			}{Before: before, After: after, Reason: reason},
		})
		if err != nil {
			return AccountWriteResult{}, err
		}
		return buildAccountWriteResult(after, ca, w.nowStr), nil
	})
}

// DisableAccount transitions an account to status="archived" without deleting the row.
func (a *App) DisableAccount(ctx context.Context, accountID string, req AccountWriteRequest) (AccountWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), true, "停用账户必须提供正整数 expected_revision")
	if err != nil {
		return AccountWriteResult{}, err
	}
	if accountID, err = requireEntityID("account_id", accountID); err != nil {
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
	}{ActionAccountDisable, accountID, req.ExpectedRevision, w.actor.Type, w.actor.ID, w.actor.Entrypoint, closedOnReq, reason, req.EvidenceRefs})
	today := w.now.Format(time.DateOnly)

	return runIdempotentTx(ctx, a, ActionAccountDisable, w.key, w.actor, inputHash, w.nowStr, markAccountReplay, func(tx *sql.Tx) (AccountWriteResult, error) {
		before, err := loadAccountSnapshot(ctx, tx, accountID)
		if err != nil {
			return AccountWriteResult{}, err
		}
		if err := checkExpectedRevision("account_id", accountID, before.Revision, req.ExpectedRevision); err != nil {
			return AccountWriteResult{}, err
		}
		if before.Status == "archived" {
			return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "账户已处于停用状态").WithDetail("account_id", accountID)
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
			return AccountWriteResult{}, NewError(CodeInvalidArgument, false, "closed_on 不能早于 opened_on").WithDetail("field", "closed_on")
		}
		after := before
		after.Status = "archived"
		after.ClosedOn = closedOn
		after.Revision = before.Revision + 1
		after.UpdatedAt = &w.nowStr
		if _, err := tx.ExecContext(ctx, `UPDATE account SET status = 'archived', closed_on = ? WHERE account_id = ?`, *closedOn, accountID); err != nil {
			return AccountWriteResult{}, err
		}
		if err := syncLegacyAccountRow(ctx, tx, after); err != nil {
			return AccountWriteResult{}, err
		}
		ca, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
			Action: ActionAccountDisable, Permission: "C", EntityType: "account", EntityID: accountID, Op: "status_change",
			Revision: after.Revision, ExpectedRevision: req.ExpectedRevision, EvidenceRefs: req.EvidenceRefs,
			BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
			ChangePayload: struct {
				Intent string          `json:"intent"`
				Before AccountSnapshot `json:"before"`
				After  AccountSnapshot `json:"after"`
				Reason string          `json:"reason,omitempty"`
			}{Intent: "disable", Before: before, After: after, Reason: reason},
		})
		if err != nil {
			return AccountWriteResult{}, err
		}
		return buildAccountWriteResult(after, ca, w.nowStr), nil
	})
}

// GetAccount returns the current persisted snapshot of an account.
func (a *App) GetAccount(ctx context.Context, accountID string) (AccountSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return AccountSnapshot{}, err
	}
	var err error
	if accountID, err = requireEntityID("account_id", accountID); err != nil {
		return AccountSnapshot{}, err
	}
	var snap AccountSnapshot
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		snap, err = loadAccountSnapshot(ctx, tx, accountID)
		return err
	}); err != nil {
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
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM account`+whereClause, args...).Scan(&out.Total); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT `+accountColumns+` FROM account`+whereClause+` ORDER BY status ASC, name ASC, account_id ASC LIMIT ?`, append(append([]any{}, args...), limit)...)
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
			if out.Items[i].Revision, out.Items[i].UpdatedAt, err = entityRevisionAndUpdated(ctx, tx, "account", out.Items[i].AccountID); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return ListAccountsPayload{}, MapError(err)
	}
	return out, nil
}
