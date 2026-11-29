package store

import (
	"context"
	"database/sql"
	"errors"

	"yunshu/internal/model"
)

// BalanceSnapshotRecord is the storage projection of account_balance_snapshot.
type BalanceSnapshotRecord struct {
	SnapshotID        string `json:"snapshot_id"`
	AccountID         string `json:"account_id"`
	AsOf              string `json:"as_of"`
	AsOfEpochMS       int64  `json:"-"`
	BalanceMinor      int64  `json:"balance_minor"`
	Currency          string `json:"currency"`
	SourceRef         string `json:"source_ref"`
	StaleAfterSeconds int64  `json:"stale_after_seconds"`
	AuditID           string `json:"audit_id"`
	CreatedAt         string `json:"created_at"`
}

// RecurringCashflowRecord is the storage projection of recurring_cashflow.
type RecurringCashflowRecord struct {
	RecurringID string  `json:"recurring_id"`
	Kind        string  `json:"kind"`
	Label       string  `json:"label"`
	AmountMinor int64   `json:"amount_minor"`
	Currency    string  `json:"currency"`
	Cadence     string  `json:"cadence"`
	AnchorDate  string  `json:"anchor_date"`
	EndDate     *string `json:"end_date,omitempty"`
	Status      string  `json:"status"`
	SourceRef   *string `json:"source_ref,omitempty"`
	Revision    int     `json:"revision"`
	CreatedAt   string  `json:"created_at"`
	UpdatedAt   string  `json:"updated_at"`
}

// CashflowSubscriptionRecord is the minimal active subscription projection needed for cashflow projection.
type CashflowSubscriptionRecord struct {
	SubscriptionID  string  `json:"subscription_id"`
	MerchantName    string  `json:"merchant_name"`
	PriceMinor      *int64  `json:"price_minor"`
	Currency        string  `json:"currency"`
	BillingPeriod   string  `json:"billing_period"`
	NextRenewalAt   *string `json:"next_renewal_at,omitempty"`
	LifecycleStatus string  `json:"lifecycle_status"`
}

// InsertBalanceSnapshotTx appends one immutable balance anchor inside tx.
func InsertBalanceSnapshotTx(ctx context.Context, tx *sql.Tx, rec BalanceSnapshotRecord) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO account_balance_snapshot(
			snapshot_id, account_id, as_of, as_of_epoch_ms, balance_minor,
			currency, source_ref, stale_after_seconds, audit_id, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.SnapshotID, rec.AccountID, rec.AsOf, rec.AsOfEpochMS, rec.BalanceMinor,
		rec.Currency, rec.SourceRef, rec.StaleAfterSeconds, rec.AuditID, rec.CreatedAt,
	)
	return err
}

// FindLatestBalanceSnapshotTx returns the newest snapshot for accountID with as_of_epoch_ms <= maxEpochMS.
func FindLatestBalanceSnapshotTx(ctx context.Context, tx *sql.Tx, accountID string, maxEpochMS int64) (*BalanceSnapshotRecord, error) {
	var rec BalanceSnapshotRecord
	err := tx.QueryRowContext(ctx, `
		SELECT snapshot_id, account_id, as_of, as_of_epoch_ms, balance_minor,
		       currency, source_ref, stale_after_seconds, audit_id, created_at
		FROM account_balance_snapshot
		WHERE account_id = ? AND as_of_epoch_ms <= ?
		ORDER BY as_of_epoch_ms DESC, rowid DESC
		LIMIT 1`,
		accountID, maxEpochMS,
	).Scan(
		&rec.SnapshotID, &rec.AccountID, &rec.AsOf, &rec.AsOfEpochMS, &rec.BalanceMinor,
		&rec.Currency, &rec.SourceRef, &rec.StaleAfterSeconds, &rec.AuditID, &rec.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

// LatestBalanceSnapshotsTx returns the newest snapshot at or before maxEpochMS for each account present.
func LatestBalanceSnapshotsTx(ctx context.Context, tx *sql.Tx, maxEpochMS int64) ([]BalanceSnapshotRecord, error) {
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT account_id FROM account_balance_snapshot ORDER BY account_id`)
	if err != nil {
		return nil, err
	}
	var accountIDs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		accountIDs = append(accountIDs, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	out := []BalanceSnapshotRecord{}
	for _, id := range accountIDs {
		rec, err := FindLatestBalanceSnapshotTx(ctx, tx, id, maxEpochMS)
		if err != nil {
			return nil, err
		}
		if rec != nil {
			out = append(out, *rec)
		}
	}
	return out, nil
}

// UpsertRecurringCashflowTx inserts or updates a recurring schedule row.
func UpsertRecurringCashflowTx(ctx context.Context, tx *sql.Tx, rec RecurringCashflowRecord) error {
	if rec.Revision <= 0 {
		rec.Revision = 1
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO recurring_cashflow(
			recurring_id, kind, label, amount_minor, currency, cadence,
			anchor_date, end_date, status, source_ref, revision, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(recurring_id) DO UPDATE SET
			kind = excluded.kind,
			label = excluded.label,
			amount_minor = excluded.amount_minor,
			currency = excluded.currency,
			cadence = excluded.cadence,
			anchor_date = excluded.anchor_date,
			end_date = excluded.end_date,
			status = excluded.status,
			source_ref = excluded.source_ref,
			revision = excluded.revision,
			updated_at = excluded.updated_at`,
		rec.RecurringID, rec.Kind, rec.Label, rec.AmountMinor, rec.Currency, rec.Cadence,
		rec.AnchorDate, rec.EndDate, rec.Status, rec.SourceRef, rec.Revision, rec.CreatedAt, rec.UpdatedAt,
	)
	return err
}

// ListActiveRecurringCashflowsTx lists active recurring schedules ordered by anchor_date, recurring_id.
func ListActiveRecurringCashflowsTx(ctx context.Context, tx *sql.Tx) ([]RecurringCashflowRecord, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT recurring_id, kind, label, amount_minor, currency, cadence,
		       anchor_date, end_date, status, source_ref, revision, created_at, updated_at
		FROM recurring_cashflow
		WHERE status = 'active'
		ORDER BY anchor_date ASC, recurring_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []RecurringCashflowRecord{}
	for rows.Next() {
		var r RecurringCashflowRecord
		var endDate, sourceRef sql.NullString
		if err := rows.Scan(
			&r.RecurringID, &r.Kind, &r.Label, &r.AmountMinor, &r.Currency, &r.Cadence,
			&r.AnchorDate, &endDate, &r.Status, &sourceRef, &r.Revision, &r.CreatedAt, &r.UpdatedAt,
		); err != nil {
			return nil, err
		}
		if endDate.Valid {
			v := endDate.String
			r.EndDate = &v
		}
		if sourceRef.Valid {
			v := sourceRef.String
			r.SourceRef = &v
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ListCashflowSubscriptionsTx lists active/trial subscriptions for forecast projection.
func ListCashflowSubscriptionsTx(ctx context.Context, tx *sql.Tx) ([]CashflowSubscriptionRecord, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT subscription_id, merchant_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status
		FROM subscriptions
		WHERE lifecycle_status IN ('active', 'trial')
		ORDER BY subscription_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []CashflowSubscriptionRecord{}
	for rows.Next() {
		var r CashflowSubscriptionRecord
		var price sql.NullInt64
		var renewal sql.NullString
		if err := rows.Scan(
			&r.SubscriptionID, &r.MerchantName, &price, &r.Currency,
			&r.BillingPeriod, &renewal, &r.LifecycleStatus,
		); err != nil {
			return nil, err
		}
		if price.Valid {
			v := price.Int64
			r.PriceMinor = &v
		}
		if renewal.Valid {
			v := renewal.String
			r.NextRenewalAt = &v
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ListActiveCategoryNamesTx returns minimal category projections used by quick capture.
func ListActiveCategoryNamesTx(ctx context.Context, tx *sql.Tx) ([]model.Category, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT category_id, name, kind, is_system, sort_order, status
		FROM category
		WHERE status = 'active'
		ORDER BY sort_order ASC, category_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []model.Category{}
	for rows.Next() {
		var c model.Category
		var sysInt int
		if err := rows.Scan(&c.CategoryID, &c.Name, &c.Kind, &sysInt, &c.SortOrder, &c.Status); err != nil {
			return nil, err
		}
		c.IsSystem = sysInt != 0
		out = append(out, c)
	}
	return out, rows.Err()
}
