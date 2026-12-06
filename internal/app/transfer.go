package app

import (
	"context"
	"database/sql"
	"time"

	"yunshu/internal/model"
)

type TransferCreateRequest struct {
	IdempotencyKey string  `json:"idempotency_key"`
	FromAccountID  string  `json:"from_account_id"`
	ToAccountID    string  `json:"to_account_id"`
	AmountMinor    int64   `json:"amount_minor"`
	Currency       string  `json:"currency"`
	ToAmountMinor  *int64  `json:"to_amount_minor,omitempty"`
	ToCurrency     string  `json:"to_currency,omitempty"`
	BusinessDate   string  `json:"business_date"`
	Note           *string `json:"note,omitempty"`
	Kind           string  `json:"kind,omitempty"`
	FeeMinor       int64   `json:"fee_minor,omitempty"`
}
type TransferItem struct {
	TransferGroupID string         `json:"transfer_group_id"`
	Kind            string         `json:"kind"`
	Outflow         EntrySnapshot  `json:"outflow"`
	Inflow          EntrySnapshot  `json:"inflow"`
	ChargeEntry     *EntrySnapshot `json:"charge_entry"`
	Revision        int            `json:"revision"`
}
type TransferCreateResult struct {
	MutationReceipt
	TransferItem
	FromAccount AccountBalanceItem `json:"from_account"`
	ToAccount   AccountBalanceItem `json:"to_account"`
}
type TransferVoidResult = TransferCreateResult
type TransferListQuery struct {
	AccountID string `json:"account_id,omitempty"`
	Status    string `json:"status,omitempty"`
	Limit     int    `json:"limit,omitempty"`
	Offset    int    `json:"offset,omitempty"`
}
type TransferListPayload struct {
	Items []TransferItem `json:"items"`
	Total int            `json:"total"`
}

func (a *App) CreateTransfer(ctx context.Context, r TransferCreateRequest) (TransferCreateResult, error) {
	return runAccountMutation(ctx, a, "entry.transfer_create", WriteRequest{IdempotencyKey: r.IdempotencyKey}, r, func(m accountMutation, out *TransferCreateResult) error {
		if r.FromAccountID == r.ToAccountID || r.FromAccountID == "" || r.ToAccountID == "" {
			return invalidField("from_account_id/to_account_id")
		}
		_, end, err := parseBusinessDate("business_date", r.BusinessDate)
		if err != nil {
			return err
		}
		if !validCurrency(r.Currency) {
			return invalidField("currency")
		}
		if r.AmountMinor <= 0 {
			return invalidField("amount_minor")
		}
		if r.FeeMinor < 0 {
			return invalidField("fee_minor")
		}
		if r.Kind == "" {
			r.Kind = "transfer"
		}
		if r.Kind != "transfer" && r.Kind != "credit_card_repayment" && r.Kind != "loan_repayment" {
			return invalidField("kind")
		}
		if r.ToCurrency == "" {
			r.ToCurrency = r.Currency
		}
		received := r.AmountMinor
		if r.ToAmountMinor != nil {
			received = *r.ToAmountMinor
		} else if r.Currency != r.ToCurrency {
			return invalidField("to_amount_minor")
		}
		if received <= 0 || (r.Currency == r.ToCurrency && received != r.AmountMinor) {
			return invalidField("to_amount_minor")
		}
		from, err := loadAccountSnapshot(ctx, m.tx, r.FromAccountID)
		if err != nil {
			return err
		}
		to, err := loadAccountSnapshot(ctx, m.tx, r.ToAccountID)
		if err != nil {
			return err
		}
		if r.Kind == "credit_card_repayment" && to.AccountType != "card" {
			return invalidField("to_account_id")
		}
		out.TransferGroupID = "tfr_" + model.NewRequestID()
		out.Kind = r.Kind
		out.Revision = 1
		debit, credit := "outflow", "inflow"
		posting := confirmedPosting{AccountID: from.AccountID, Date: r.BusinessDate, Currency: r.Currency, AmountMinor: r.AmountMinor, Direction: "transfer", Group: &out.TransferGroupID, Role: &debit, Note: r.Note}
		out.Outflow, err = m.post(ctx, posting)
		if err != nil {
			return err
		}
		if r.FeeMinor > 0 {
			fee := posting
			fee.Direction = "expense"
			fee.Role = nil
			fee.AmountMinor = r.FeeMinor
			e, err := m.post(ctx, fee)
			if err != nil {
				return err
			}
			out.ChargeEntry = &e
		}
		posting.AccountID = to.AccountID
		posting.AmountMinor = received
		posting.Currency = r.ToCurrency
		posting.Role = &credit
		out.Inflow, err = m.post(ctx, posting)
		if err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "transfer", out.TransferGroupID, "create", 1, nil, out.TransferItem)
		if err != nil {
			return err
		}
		return out.loadBalances(ctx, m.tx, from, to, end)
	})
}

func (r *TransferCreateResult) loadBalances(ctx context.Context, tx *sql.Tx, from, to AccountSnapshot, end time.Time) error {
	var err error
	r.FromAccount, err = accountBalanceTx(ctx, tx, from, end)
	if err != nil {
		return err
	}
	r.ToAccount, err = accountBalanceTx(ctx, tx, to, end)
	return err
}

func loadTransferTx(ctx context.Context, tx *sql.Tx, id string) (TransferItem, error) {
	item := TransferItem{TransferGroupID: id}
	err := tx.QueryRowContext(ctx, `SELECT json_extract(payload_json,'$.after.kind'),revision FROM changelog WHERE entity_type='transfer' AND entity_id=? ORDER BY seq DESC LIMIT 1`, id).Scan(&item.Kind, &item.Revision)
	if err != nil {
		return item, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT entry_id,COALESCE(transfer_role,'fee') FROM ledger_entries WHERE transfer_group_id=? ORDER BY entry_id`, id)
	if err != nil {
		return item, err
	}
	defer rows.Close()
	for rows.Next() {
		var entryID, role string
		if err := rows.Scan(&entryID, &role); err != nil {
			return item, err
		}
		e, err := loadEntrySnapshot(ctx, tx, entryID)
		if err != nil {
			return item, err
		}
		switch role {
		case "outflow":
			item.Outflow = e
		case "inflow":
			item.Inflow = e
		case "fee":
			item.ChargeEntry = &e
		}
	}
	if err := rows.Err(); err != nil {
		return item, err
	}
	if item.Inflow.EntryID == "" || item.Outflow.EntryID == "" {
		return item, invalidField("transfer_group_id")
	}
	return item, nil
}

func (a *App) ListTransfers(ctx context.Context, q TransferListQuery) (TransferListPayload, error) {
	out := TransferListPayload{Items: []TransferItem{}}
	if err := a.requireStore(); err != nil {
		return out, err
	}
	limit, err := normalizeListLimit(q.Limit)
	if err != nil {
		return out, err
	}
	if q.Status != "" && q.Status != "confirmed" && q.Status != "voided" {
		return out, invalidField("status")
	}
	if q.Offset < 0 {
		return out, invalidField("offset")
	}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		const filter = ` FROM ledger_entries e WHERE e.transfer_role='outflow' AND (?='' OR e.status=?) AND
 (?='' OR EXISTS(SELECT 1 FROM ledger_entries l WHERE l.transfer_group_id=e.transfer_group_id AND l.account_id=?))`
		args := []any{q.Status, q.Status, q.AccountID, q.AccountID}
		if err := tx.QueryRowContext(ctx, "SELECT COUNT(*)"+filter, args...).Scan(&out.Total); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT e.transfer_group_id"+filter+" ORDER BY e.business_date DESC,e.rowid DESC LIMIT ? OFFSET ?", append(args, limit, q.Offset)...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			item, err := loadTransferTx(ctx, tx, id)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, item)
		}
		return rows.Err()
	})
	if err != nil {
		return TransferListPayload{}, MapError(err)
	}
	return out, nil
}

func (a *App) VoidTransfer(ctx context.Context, id string, r WriteRequest) (TransferVoidResult, error) {
	return runAccountMutation(ctx, a, "entry.transfer_void", r, []any{id, r}, func(m accountMutation, out *TransferVoidResult) error {
		item, err := loadTransferTx(ctx, m.tx, id)
		if err != nil {
			return err
		}
		if r.ExpectedRevision != 0 && r.ExpectedRevision != item.Revision {
			return NewError(CodeRevisionConflict, false, "转账版本已变更")
		}
		out.TransferItem = item
		if item.ChargeEntry != nil {
			fee := *item.ChargeEntry
			out.ChargeEntry = &fee
		}
		for _, e := range []*EntrySnapshot{&out.Outflow, &out.Inflow, out.ChargeEntry} {
			if e == nil {
				continue
			}
			if e.Status != "confirmed" {
				return invalidField("transfer status")
			}
			if want, ok := r.ExpectedRevisions[e.EntryID]; ok && want != e.Revision {
				return NewError(CodeRevisionConflict, false, "流水版本已变更")
			}
			before := *e
			e.Status = "voided"
			e.VoidedAt = &m.now
			e.UpdatedAt = &m.now
			e.VoidReason = trimOptionalString(&r.Reason)
			e.Revision++
			if _, err = m.change(ctx, "ledger_entry", e.EntryID, "void", e.Revision, before, e); err != nil {
				return err
			}
			if _, err = m.tx.ExecContext(ctx, `UPDATE ledger_entry_metadata SET voided_at=?,void_reason=?,updated_at=?,revision=? WHERE entry_id=?`, m.now, e.VoidReason, m.now, e.Revision, e.EntryID); err != nil {
				return err
			}
			if _, err = m.tx.ExecContext(ctx, `UPDATE ledger_entries SET status='voided' WHERE entry_id=?`, e.EntryID); err != nil {
				return err
			}
		}
		out.Revision++
		out.MutationReceipt, err = m.change(ctx, "transfer", id, "void", out.Revision, item, out.TransferItem)
		if err != nil {
			return err
		}
		from, err := loadAccountSnapshot(ctx, m.tx, item.Outflow.AccountID)
		if err != nil {
			return err
		}
		to, err := loadAccountSnapshot(ctx, m.tx, item.Inflow.AccountID)
		if err != nil {
			return err
		}
		_, end, err := parseBusinessDate("business_date", item.Outflow.BusinessDate)
		if err != nil {
			return err
		}
		return out.loadBalances(ctx, m.tx, from, to, end)
	})
}
