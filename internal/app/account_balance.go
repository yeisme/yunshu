package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"math/big"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

type AccountBalanceItem struct {
	AccountSnapshot
	AnchorBalanceMinor   *int64  `json:"anchor_balance_minor"`
	AnchorDate           *string `json:"anchor_date"`
	AnchorSource         string  `json:"anchor_source"`
	LedgerDeltaMinor     int64   `json:"ledger_delta_minor"`
	ComputedBalanceMinor *int64  `json:"computed_balance_minor"`
	BilledMinor          *int64  `json:"billed_minor"`
	UnbilledMinor        *int64  `json:"unbilled_minor"`
	AvailableCreditMinor *int64  `json:"available_credit_minor"`
	DaysUntilDue         *int    `json:"days_until_due"`
	LinkedAssetID        *string `json:"linked_asset_id"`
	LinkedLiabilityID    *string `json:"linked_liability_id"`
}

type AccountBalancesPayload struct {
	Items                 []AccountBalanceItem `json:"items"`
	AsOf                  string               `json:"as_of"`
	Currency              string               `json:"currency"`
	TotalAssetsMinor      *int64               `json:"total_assets_minor"`
	TotalLiabilitiesMinor *int64               `json:"total_liabilities_minor"`
	NetWorthMinor         *int64               `json:"net_worth_minor"`
	UnknownBalanceCount   int                  `json:"unknown_balance_count"`
	Warnings              []string             `json:"warnings"`
}

func invalidField(field string) error {
	return NewError(CodeInvalidArgument, false, "参数无效："+field).WithDetail("field", field)
}
func hasAccountConfig(r AccountWriteRequest) bool {
	return r.OpeningBalanceMinor != nil || r.OpeningBalanceDate != nil || r.BalanceMode != "" || r.StatementDay != nil || r.DueDay != nil || r.CreditLimitMinor != nil || r.IncludeInNetWorth != nil
}
func accountConfigHash(legacy string, r AccountWriteRequest) string {
	if !hasAccountConfig(r) {
		return legacy
	}
	return HashSnapshot([]any{legacy, r.OpeningBalanceMinor, r.OpeningBalanceDate, r.BalanceMode, r.CreditLimitMinor, r.StatementDay, r.DueDay, r.IncludeInNetWorth})
}
func applyAccountConfig(s *AccountSnapshot, r AccountWriteRequest) error {
	if r.OpeningBalanceMinor != nil {
		s.OpeningBalanceMinor = r.OpeningBalanceMinor
	}
	if r.OpeningBalanceDate != nil {
		d, err := validateDateOnly("opening_balance_date", *r.OpeningBalanceDate)
		if err != nil {
			return err
		}
		s.OpeningBalanceDate = &d
	}
	if (s.OpeningBalanceMinor == nil) != (s.OpeningBalanceDate == nil) {
		return invalidField("opening_balance_date")
	}
	if r.BalanceMode != "" {
		if r.BalanceMode != "manual" && r.BalanceMode != "computed_from_ledger" {
			return invalidField("balance_mode")
		}
		s.BalanceMode = r.BalanceMode
	}
	if r.CreditLimitMinor != nil {
		if *r.CreditLimitMinor < 0 {
			return invalidField("credit_limit_minor")
		}
		s.CreditLimitMinor = r.CreditLimitMinor
	}
	if r.StatementDay != nil {
		if *r.StatementDay < 1 || *r.StatementDay > 28 {
			return invalidField("statement_day")
		}
		s.StatementDay = r.StatementDay
	}
	if r.DueDay != nil {
		if *r.DueDay < 1 || *r.DueDay > 28 {
			return invalidField("due_day")
		}
		s.DueDay = r.DueDay
	}
	if r.IncludeInNetWorth != nil {
		s.IncludeInNetWorth = *r.IncludeInNetWorth
	}
	return nil
}

func exactMinor(x *big.Int) (int64, error) {
	if !x.IsInt64() {
		return 0, NewError(model.CodeAmountOverflow, false, "金额超出 int64 范围")
	}
	return x.Int64(), nil
}
func subtractMinor(x, y int64) (int64, error) {
	return exactMinor(new(big.Int).Sub(big.NewInt(x), big.NewInt(y)))
}

const signedLedgerMinor = `CASE WHEN direction IN ('income','refund') OR transfer_role='inflow' THEN amount_minor
 WHEN direction='expense' OR transfer_role='outflow' THEN -amount_minor ELSE 0 END`

// An opening balance starts its business day. A dated reconciliation closes it.
// Older timestamped snapshots keep their original intraday cutoff.
func balanceAt(ctx context.Context, tx *sql.Tx, s AccountSnapshot, end time.Time) (AccountBalanceItem, error) {
	item := AccountBalanceItem{AccountSnapshot: s, AnchorSource: "none"}
	anchor, err := store.FindLatestBalanceSnapshotTx(ctx, tx, s.AccountID, end.UnixMilli())
	if err != nil {
		return item, err
	}
	endDate := end.Format(time.DateOnly)
	var lower int64
	var inclusiveAfterRow int64 = -1
	if anchor != nil {
		if anchor.Currency != s.Currency {
			return item, NewError(CodeCurrencyMixed, false, "账户与余额快照币种不一致")
		}
		d := time.UnixMilli(anchor.AsOfEpochMS).In(model.Shanghai).Format(time.DateOnly)
		item.AnchorSource = "snapshot"
		item.AnchorBalanceMinor = &anchor.BalanceMinor
		item.AnchorDate = &d
		lower = anchor.AsOfEpochMS
		if anchor.SourceRef == "account.opening" {
			lower--
		}
		if watermark, found := strings.CutPrefix(anchor.SourceRef, "account.reconcile/"); found {
			inclusiveAfterRow, err = strconv.ParseInt(watermark, 10, 64)
			if err != nil {
				return item, err
			}
		}
	} else if s.OpeningBalanceDate != nil && s.OpeningBalanceMinor != nil && *s.OpeningBalanceDate <= endDate {
		item.AnchorSource = "opening"
		item.AnchorDate = s.OpeningBalanceDate
		item.AnchorBalanceMinor = s.OpeningBalanceMinor
		t, err := time.ParseInLocation(time.DateOnly, *s.OpeningBalanceDate, model.Shanghai)
		if err != nil {
			return item, err
		}
		lower = t.UnixMilli() - 1
	} else {
		return item, nil
	}
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(`+signedLedgerMinor+`),0) FROM ledger_entries
 WHERE account_id=? AND status='confirmed' AND business_date BETWEEN ? AND ? AND (occurred_at_epoch_ms>? OR (occurred_at_epoch_ms=? AND ?>=0 AND rowid>?)) AND occurred_at_epoch_ms<=?`, s.AccountID, *item.AnchorDate, endDate, lower, lower, inclusiveAfterRow, inclusiveAfterRow, end.UnixMilli()).Scan(&item.LedgerDeltaMinor)
	if err != nil {
		return item, err
	}
	total, err := checkedAddInt64(*item.AnchorBalanceMinor, item.LedgerDeltaMinor)
	item.ComputedBalanceMinor = &total
	return item, err
}

func accountBalanceTx(ctx context.Context, tx *sql.Tx, s AccountSnapshot, end time.Time) (AccountBalanceItem, error) {
	item, err := balanceAt(ctx, tx, s, end)
	if err != nil {
		return item, err
	}
	err = tx.QueryRowContext(ctx, `SELECT (SELECT asset_id FROM assets WHERE account_id=? AND archived_at IS NULL ORDER BY asset_id LIMIT 1),
 (SELECT liability_id FROM liabilities WHERE account_id=? AND archived_at IS NULL ORDER BY liability_id LIMIT 1)`, s.AccountID, s.AccountID).Scan(&item.LinkedAssetID, &item.LinkedLiabilityID)
	if err != nil || s.AccountType != "card" {
		return item, err
	}
	if item.ComputedBalanceMinor != nil && s.CreditLimitMinor != nil {
		available, err := checkedAddInt64(*s.CreditLimitMinor, *item.ComputedBalanceMinor)
		if err != nil {
			return item, err
		}
		item.AvailableCreditMinor = &available
	}
	if s.StatementDay == nil || s.DueDay == nil {
		return item, nil
	}
	statement := time.Date(end.Year(), end.Month(), *s.StatementDay, 23, 59, 59, 999999999, model.Shanghai)
	if statement.After(end) {
		statement = statement.AddDate(0, -1, 0)
	}
	due := time.Date(statement.Year(), statement.Month(), *s.DueDay, 0, 0, 0, 0, model.Shanghai)
	if *s.DueDay <= *s.StatementDay {
		due = due.AddDate(0, 1, 0)
	}
	today := time.Date(end.Year(), end.Month(), end.Day(), 0, 0, 0, 0, model.Shanghai)
	if due.Before(today) {
		due = due.AddDate(0, 1, 0)
	}
	days := int(due.Sub(today) / (24 * time.Hour))
	item.DaysUntilDue = &days
	if item.ComputedBalanceMinor == nil {
		return item, nil
	}
	closed, err := balanceAt(ctx, tx, s, statement)
	if err != nil {
		return item, err
	}
	var prior int64
	if closed.ComputedBalanceMinor != nil {
		prior = *closed.ComputedBalanceMinor
	} else if s.OpenedOn == nil || *s.OpenedOn <= statement.Format(time.DateOnly) {
		return item, nil
	}
	// Credits since closing settle the billed debt before current purchases.
	var credits int64
	err = tx.QueryRowContext(ctx, `SELECT COALESCE(SUM(amount_minor),0) FROM ledger_entries WHERE account_id=? AND status='confirmed'
 AND business_date>? AND business_date<=? AND occurred_at_epoch_ms<=? AND (direction IN ('income','refund') OR transfer_role='inflow')`, s.AccountID, statement.Format(time.DateOnly), end.Format(time.DateOnly), end.UnixMilli()).Scan(&credits)
	if err != nil {
		return item, err
	}
	unpaid, err := subtractMinor(0, min(prior, 0))
	if err != nil {
		return item, err
	}
	debt, err := subtractMinor(0, min(*item.ComputedBalanceMinor, 0))
	if err != nil {
		return item, err
	}
	billed := min(debt, max(int64(0), unpaid-credits))
	unbilled := debt - billed
	item.BilledMinor = &billed
	item.UnbilledMinor = &unbilled
	return item, nil
}

func (a *App) ListAccountBalances(ctx context.Context, asOf string) (AccountBalancesPayload, error) {
	if err := a.requireStore(); err != nil {
		return AccountBalancesPayload{}, err
	}
	var end time.Time
	var err error
	switch {
	case asOf == "":
		end = a.now().In(model.Shanghai)
		asOf = end.Format(time.RFC3339Nano)
	case len(asOf) == len(time.DateOnly):
		_, end, err = parseBusinessDate("as_of", asOf)
	default:
		end, err = time.Parse(time.RFC3339Nano, asOf)
		end = end.In(model.Shanghai)
	}
	if err != nil {
		return AccountBalancesPayload{}, invalidField("as_of")
	}
	out := AccountBalancesPayload{AsOf: asOf, Currency: a.config.DefaultCurrency, Items: []AccountBalanceItem{}, Warnings: []string{}}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+accountColumns+" FROM account ORDER BY name, account_id")
		if err != nil {
			return err
		}
		defer rows.Close()
		var assets, liabilities int64
		complete := true
		for rows.Next() {
			s, err := scanAccount(rows)
			if err != nil {
				return err
			}
			s.Revision, s.UpdatedAt, err = entityRevisionAndUpdated(ctx, tx, "account", s.AccountID)
			if err != nil {
				return err
			}
			item, err := accountBalanceTx(ctx, tx, s, end)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, item)
			if item.ComputedBalanceMinor == nil {
				out.UnknownBalanceCount++
				if s.IncludeInNetWorth {
					complete = false
				}
				continue
			}
			if !s.IncludeInNetWorth {
				continue
			}
			v := *item.ComputedBalanceMinor
			if s.Currency != out.Currency {
				rate, err := store.FindLatestFXSnapshotTx(ctx, tx, s.Currency, out.Currency, end.UnixMilli())
				if err != nil {
					return err
				}
				if rate == nil {
					out.Warnings = append(out.Warnings, "fx_missing:"+s.Currency+"/"+out.Currency)
					complete = false
					continue
				}
				v, err = convertReportMinor(v, s.Currency, out.Currency, rate.RateNum, rate.RateDen)
				if err != nil {
					return err
				}
			}
			if v >= 0 {
				assets, err = checkedAddInt64(assets, v)
			} else {
				liabilities, err = subtractMinor(liabilities, v)
			}
			if err != nil {
				return err
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if complete {
			net := assets - liabilities
			out.TotalAssetsMinor = &assets
			out.TotalLiabilitiesMinor = &liabilities
			out.NetWorthMinor = &net
		}
		return nil
	})
	if err != nil {
		return AccountBalancesPayload{}, MapError(err)
	}
	return out, nil
}

type UnifiedAccountCreateRequest struct {
	AccountWriteRequest
	Kind             string `json:"kind"`
	OpeningDebtMinor *int64 `json:"opening_debt_minor,omitempty"`
}
type UnifiedAccountCreateResult = AccountWriteResult

func (a *App) CreateUnifiedAccount(ctx context.Context, r UnifiedAccountCreateRequest) (UnifiedAccountCreateResult, error) {
	defaults := map[string]string{"cash_account": "cash", "credit_debt": "card", "investment_physical": "investment"}
	typ, ok := defaults[r.Kind]
	if !ok {
		return UnifiedAccountCreateResult{}, invalidField("kind")
	}
	if r.AccountType == "" {
		r.AccountType = typ
	}
	if r.OpeningDebtMinor != nil {
		if r.Kind != "credit_debt" || *r.OpeningDebtMinor < 0 || r.OpeningBalanceMinor != nil {
			return UnifiedAccountCreateResult{}, invalidField("opening_debt_minor")
		}
		signed := -*r.OpeningDebtMinor
		r.OpeningBalanceMinor = &signed
	}
	return a.createAccount(ctx, r.AccountWriteRequest, r.Kind)
}

func createAccountProjection(ctx context.Context, tx *sql.Tx, kind string, res *AccountWriteResult, key string, actor resolvedActor) error {
	s := res.Account
	var id, entity string
	var err error
	if kind == "credit_debt" {
		id = "lia_" + model.NewRequestID()
		entity = "liability"
		res.LinkedLiabilityID = &id
		var principal *int64
		if s.OpeningBalanceMinor != nil {
			v, err := subtractMinor(0, min(*s.OpeningBalanceMinor, 0))
			if err != nil {
				return err
			}
			principal = &v
		}
		typ := "other"
		if s.AccountType == "card" {
			typ = "credit_card"
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO liabilities(liability_id,account_id,liability_type,principal_minor,unbilled_known,currency,link_status,name) VALUES(?,?,?,?,0,?,'linked',?)`, id, s.AccountID, typ, principal, s.Currency, s.Name)
	} else {
		id = "ast_" + model.NewRequestID()
		entity = "asset"
		res.LinkedAssetID = &id
		typ, class := "cash", "cash"
		if kind == "investment_physical" {
			typ, class = "security", "equity"
			if s.AccountType != "investment" {
				typ, class = "property", "self_use"
			}
		}
		status := "unavailable"
		var value *int64
		if s.OpeningBalanceMinor != nil {
			v := max(int64(0), *s.OpeningBalanceMinor)
			value = &v
			status = "observed"
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO assets(asset_id,account_id,asset_type,asset_class,market_value_minor,currency,valuation_status,valuation_at,name) VALUES(?,?,?,?,?,?,?,?,?)`, id, s.AccountID, typ, class, value, s.Currency, status, s.OpeningBalanceDate, s.Name)
	}
	if err != nil {
		return err
	}
	if _, _, err = appendChangelog(ctx, tx, entity, id, "create", 1, res, res.AuditID, key, actor, res.OccurredAt); err != nil {
		return err
	}
	if s.OpeningBalanceMinor == nil {
		return nil
	}
	start, err := time.ParseInLocation(time.DateOnly, *s.OpeningBalanceDate, model.Shanghai)
	if err != nil {
		return err
	}
	return insertAccountAnchor(ctx, tx, s, start, *s.OpeningBalanceMinor, "account.opening", res.AuditID, res.OccurredAt, actor)
}

func insertAccountAnchor(ctx context.Context, tx *sql.Tx, s AccountSnapshot, asOf time.Time, amount int64, source, auditID, now string, actor resolvedActor) error {
	return store.InsertBalanceSnapshotTx(ctx, tx, store.BalanceSnapshotRecord{SnapshotID: "abs_" + model.NewRequestID(), AccountID: s.AccountID, AsOf: asOf.Format(time.RFC3339Nano), AsOfEpochMS: asOf.UnixMilli(), BalanceMinor: amount, Currency: s.Currency, SourceRef: source, StaleAfterSeconds: 7 * 86400, AuditID: auditID, CreatedAt: now, Actor: store.AuditActor{ActorID: actor.ID, ActorType: actor.Type, Entrypoint: actor.Entrypoint, TraceID: actor.TraceID}})
}

// A mutation receipt is committed with the business rows, hash chain and replay key.
type MutationReceipt struct {
	AuditID          string `json:"audit_id"`
	EventHash        string `json:"event_hash"`
	ChangeID         string `json:"change_id"`
	IdempotentReplay bool   `json:"idempotent_replay"`
}

func (r *MutationReceipt) markReplayed() { r.IdempotentReplay = true }

type accountMutation struct {
	tx               *sql.Tx
	actor            resolvedActor
	key, action, now string
	app              *App
}

func runAccountMutation[T any, P interface {
	*T
	markReplayed()
}](ctx context.Context, a *App, action string, write WriteRequest, input any, apply func(accountMutation, *T) error) (T, error) {
	var out T
	if err := a.requireStore(); err != nil {
		return out, err
	}
	key, err := validateIdempotencyKey(write.IdempotencyKey)
	if err != nil {
		return out, err
	}
	actor, err := a.resolveActor(write)
	if err != nil {
		return out, err
	}
	hash := HashSnapshot([]any{actor.Type, actor.ID, actor.Entrypoint, input})
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		saved, hit, err := lookupIdempotency[T](ctx, tx, action, key, hash)
		if err != nil {
			return err
		}
		if hit {
			out = saved
			P(&out).markReplayed()
			return nil
		}
		m := accountMutation{tx, actor, key, action, a.now().In(model.Shanghai).Format(time.RFC3339Nano), a}
		if err := apply(m, &out); err != nil {
			return err
		}
		return saveIdempotency(ctx, tx, action, key, actor, hash, out, m.now)
	})
	if err != nil {
		var zero T
		return zero, MapError(err)
	}
	return out, nil
}

func (m accountMutation) change(ctx context.Context, entity, id, op string, rev int, before, after any) (MutationReceipt, error) {
	var beforeHash string
	if before != nil {
		beforeHash = HashSnapshot(before)
	}
	auditKey := m.key
	if entity == "ledger_entry" {
		auditKey += ":" + id
	}
	audit, err := m.app.auditWriter.Append(ctx, m.tx, AuditRecord{TraceID: m.actor.TraceID, ActorID: m.actor.ID, ActorType: m.actor.Type, Entrypoint: m.actor.Entrypoint, Action: m.action, PermissionUsed: "C", ResourceRefs: []string{id}, IdempotencyKey: auditKey, BeforeHash: beforeHash, AfterHash: HashSnapshot(after), OccurredAt: m.now})
	if err != nil {
		return MutationReceipt{}, err
	}
	cid, _, err := appendChangelog(ctx, m.tx, entity, id, op, rev, map[string]any{"before": before, "after": after}, audit.AuditID, m.key, m.actor, m.now)
	return MutationReceipt{AuditID: audit.AuditID, EventHash: audit.EventHash, ChangeID: cid}, err
}

type confirmedPosting struct {
	AccountID                             string
	Date                                  string
	Currency                              string
	AmountMinor                           int64
	Direction                             string
	Group, Role, Category, Note, Merchant *string
}

func (m accountMutation) post(ctx context.Context, p confirmedPosting) (EntrySnapshot, error) {
	var empty EntrySnapshot
	if p.AmountMinor <= 0 {
		return empty, invalidField("amount_minor")
	}
	if err := verifySubscriptionAccount(ctx, m.tx, p.AccountID, p.Currency); err != nil {
		return empty, err
	}
	date, err := time.ParseInLocation(time.DateOnly, p.Date, model.Shanghai)
	if err != nil {
		return empty, invalidField("business_date")
	}
	// On today's business date use the injected transaction time so a new
	// posting is immediately visible in intraday reports.
	at := date
	if m.now[:10] == p.Date {
		at, err = time.Parse(time.RFC3339Nano, m.now)
		if err != nil {
			return empty, err
		}
	}
	src := "src_manual_" + p.Date
	if err := ensureManualSource(ctx, m.tx, src, "手工记账", m.now); err != nil {
		return empty, err
	}
	token := model.NewRequestID()
	e := EntrySnapshot{EntryID: "led_" + token, LineageID: "lin_" + token, AccountID: p.AccountID, AmountMinor: p.AmountMinor, Currency: p.Currency, Direction: p.Direction, OccurredAt: at.Format(time.RFC3339), BusinessDate: p.Date, MerchantName: p.Merchant, Note: p.Note, CategoryID: p.Category, ConfirmedAt: &m.now, Status: "confirmed", SourceID: src, SourceRefs: []string{src}, Revision: 1, UpdatedAt: &m.now}
	me := e.toModelEntry(at.UnixMilli())
	e.DedupeKey = store.DedupeKey(src, me)
	raw, err := json.Marshal(e)
	if err != nil {
		return empty, err
	}
	_, err = m.tx.ExecContext(ctx, `INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row) VALUES(?,?,?,?,?,?,?)`, e.LineageID, src, HashSnapshot(e), e.EntryID, p.Merchant, m.now, string(raw))
	if err != nil {
		return empty, err
	}
	_, err = m.tx.ExecContext(ctx, `INSERT INTO ledger_entries(entry_id,occurred_at,business_date,amount_minor,currency,direction,account_id,category_id,merchant_name,note,status,confirmed_at,dedupe_key,lineage_id,source_id,match_fingerprint,occurred_at_epoch_ms,transfer_group_id,transfer_role)
 VALUES(?,?,?,?,?,?,?,?,?,?,'confirmed',?,?,?,?,?,?,?,?)`, e.EntryID, e.OccurredAt, p.Date, p.AmountMinor, p.Currency, p.Direction, p.AccountID, p.Category, p.Merchant, p.Note, m.now, e.DedupeKey, e.LineageID, src, store.MatchFingerprint(me), at.UnixMilli(), p.Group, p.Role)
	if err != nil {
		return empty, err
	}
	_, err = m.tx.ExecContext(ctx, `INSERT INTO ledger_entry_metadata(entry_id,revision,source_refs,updated_at) VALUES(?,1,json_array(?),?)`, e.EntryID, src, m.now)
	if err != nil {
		return empty, err
	}
	_, err = m.change(ctx, "ledger_entry", e.EntryID, "create", 1, nil, e)
	return e, err
}

type AccountReconcileRequest struct {
	IdempotencyKey     string  `json:"idempotency_key"`
	AccountID          string  `json:"account_id"`
	ActualBalanceMinor int64   `json:"actual_balance_minor"`
	AsOfDate           string  `json:"as_of_date"`
	Mode               string  `json:"mode"`
	Note               *string `json:"note,omitempty"`
	ExpectedRevision   int     `json:"expected_revision,omitempty"`
}

// Zero is a valid observed balance. Omission or JSON null cannot stand in for it.
func (r *AccountReconcileRequest) UnmarshalJSON(data []byte) error {
	type fields AccountReconcileRequest
	var raw struct {
		fields
		ActualBalanceMinor *int64 `json:"actual_balance_minor"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	if raw.ActualBalanceMinor == nil {
		return invalidField("actual_balance_minor")
	}
	*r = AccountReconcileRequest(raw.fields)
	r.ActualBalanceMinor = *raw.ActualBalanceMinor
	return nil
}

type AccountReconcileResult struct {
	MutationReceipt
	Account         AccountBalanceItem `json:"account"`
	AdjustmentEntry *EntrySnapshot     `json:"adjustment_entry"`
}

func (a *App) ReconcileAccountBalance(ctx context.Context, r AccountReconcileRequest) (AccountReconcileResult, error) {
	return runAccountMutation(ctx, a, "account.reconcile", WriteRequest{IdempotencyKey: r.IdempotencyKey}, r, func(m accountMutation, out *AccountReconcileResult) error {
		_, end, err := parseBusinessDate("as_of_date", r.AsOfDate)
		if err != nil {
			return err
		}
		s, err := loadAccountSnapshot(ctx, m.tx, r.AccountID)
		if err != nil {
			return err
		}
		if s.Status != "active" {
			return invalidField("account_id")
		}
		if r.ExpectedRevision != 0 && r.ExpectedRevision != s.Revision {
			return NewError(CodeRevisionConflict, false, "账户版本已变更")
		}
		if m.now[:10] == r.AsOfDate {
			end, err = time.Parse(time.RFC3339Nano, m.now)
			if err != nil {
				return err
			}
		}
		before, err := accountBalanceTx(ctx, m.tx, s, end)
		if err != nil {
			return err
		}
		switch r.Mode {
		case "adjustment_entry":
			if before.ComputedBalanceMinor == nil {
				return invalidField("adjustment_entry 需要已知余额")
			}
			delta, err := subtractMinor(r.ActualBalanceMinor, *before.ComputedBalanceMinor)
			if err != nil {
				return err
			}
			if delta != 0 {
				direction := "income"
				if delta < 0 {
					direction = "expense"
					delta, err = subtractMinor(0, delta)
					if err != nil {
						return err
					}
				}
				e, err := m.post(ctx, confirmedPosting{AccountID: s.AccountID, Currency: s.Currency, Date: r.AsOfDate, AmountMinor: delta, Direction: direction, Note: r.Note})
				if err != nil {
					return err
				}
				out.AdjustmentEntry = &e
			}
		case "snapshot_only":
		default:
			return invalidField("mode")
		}
		if _, err = m.tx.ExecContext(ctx, "UPDATE account SET balance_mode='computed_from_ledger' WHERE account_id=?", s.AccountID); err != nil {
			return err
		}
		s.Revision++
		s.BalanceMode = "computed_from_ledger"
		s.UpdatedAt = &m.now
		out.MutationReceipt, err = m.change(ctx, "account", s.AccountID, "update", s.Revision, before, map[string]any{"account": s, "actual_balance_minor": r.ActualBalanceMinor, "as_of_date": r.AsOfDate, "note": r.Note})
		if err != nil {
			return err
		}
		// Break ties at SQLite's millisecond timestamp precision. The adjustment
		// just posted belongs to the new anchor; a subsequent transfer does not.
		var watermark int64
		if err := m.tx.QueryRowContext(ctx, "SELECT COALESCE(MAX(rowid),0) FROM ledger_entries").Scan(&watermark); err != nil {
			return err
		}
		source := "account.reconcile/" + strconv.FormatInt(watermark, 10)
		if err := insertAccountAnchor(ctx, m.tx, s, end, r.ActualBalanceMinor, source, out.AuditID, m.now, m.actor); err != nil {
			return err
		}
		out.Account, err = accountBalanceTx(ctx, m.tx, s, end)
		return err
	})
}
