package store

import (
	"context"
	"database/sql"
	"errors"

	"yunshu/internal/model"
)

// InsertFXSnapshotTx appends one immutable confirmed FX snapshot row inside tx.
func InsertFXSnapshotTx(ctx context.Context, tx *sql.Tx, snap model.FXRateSnapshot) error {
	if snap.RoundingMode == "" {
		snap.RoundingMode = "half_away_from_zero"
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO fx_rate_snapshot(
			snapshot_id, base_currency, quote_currency, rate_num, rate_den,
			rate_ref, rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds,
			rounding_mode, confirmed_by, audit_id, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		snap.SnapshotID, snap.BaseCurrency, snap.QuoteCurrency, snap.RateNum, snap.RateDen,
		snap.RateRef, snap.RateTimestamp, snap.RateTimestampEpochMS, snap.StaleAfterSeconds,
		snap.RoundingMode, snap.ConfirmedBy, snap.AuditID, snap.CreatedAt,
	)
	return err
}

// FindLatestFXSnapshotTx resolves the most recent snapshot for (base, quote)
// with rate_timestamp_epoch_ms <= conversionAsOfEpochMS. Never computes inverse
// or triangulated rates.
func FindLatestFXSnapshotTx(ctx context.Context, tx *sql.Tx, baseCurrency, quoteCurrency string, conversionAsOfEpochMS int64) (*model.FXRateSnapshot, error) {
	var snap model.FXRateSnapshot
	err := tx.QueryRowContext(ctx, `
		SELECT snapshot_id, base_currency, quote_currency, rate_num, rate_den,
		       rate_ref, rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds,
		       rounding_mode, confirmed_by, audit_id, created_at
		FROM fx_rate_snapshot
		WHERE base_currency = ? AND quote_currency = ? AND rate_timestamp_epoch_ms <= ?
		ORDER BY rate_timestamp_epoch_ms DESC, rowid DESC
		LIMIT 1`,
		baseCurrency, quoteCurrency, conversionAsOfEpochMS,
	).Scan(
		&snap.SnapshotID, &snap.BaseCurrency, &snap.QuoteCurrency, &snap.RateNum, &snap.RateDen,
		&snap.RateRef, &snap.RateTimestamp, &snap.RateTimestampEpochMS, &snap.StaleAfterSeconds,
		&snap.RoundingMode, &snap.ConfirmedBy, &snap.AuditID, &snap.CreatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &snap, nil
}

// ListFXSnapshotsTx returns confirmed snapshots ordered newest-first.
// Empty currency filters match all currencies.
func ListFXSnapshotsTx(ctx context.Context, tx *sql.Tx, baseCurrency, quoteCurrency string) ([]model.FXRateSnapshot, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT snapshot_id, base_currency, quote_currency, rate_num, rate_den,
		       rate_ref, rate_timestamp, rate_timestamp_epoch_ms, stale_after_seconds,
		       rounding_mode, confirmed_by, audit_id, created_at
		FROM fx_rate_snapshot
		WHERE (? = '' OR base_currency = ?) AND (? = '' OR quote_currency = ?)
		ORDER BY rate_timestamp_epoch_ms DESC, rowid DESC`,
		baseCurrency, baseCurrency, quoteCurrency, quoteCurrency,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []model.FXRateSnapshot{}
	for rows.Next() {
		var snap model.FXRateSnapshot
		if err := rows.Scan(
			&snap.SnapshotID, &snap.BaseCurrency, &snap.QuoteCurrency, &snap.RateNum, &snap.RateDen,
			&snap.RateRef, &snap.RateTimestamp, &snap.RateTimestampEpochMS, &snap.StaleAfterSeconds,
			&snap.RoundingMode, &snap.ConfirmedBy, &snap.AuditID, &snap.CreatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, snap)
	}
	return out, rows.Err()
}
