package store

import (
	"context"
	"database/sql"
	"errors"

	"yunshu/internal/model"
)

// ListDefaultFXRatesTx returns all configured default fixed FX rates to CNY, ordered by base_currency.
func ListDefaultFXRatesTx(ctx context.Context, tx *sql.Tx) ([]model.FXDefaultRate, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT base_currency, quote_currency, rate_num, rate_den, enabled, updated_at
		FROM fx_default_rates
		ORDER BY base_currency ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []model.FXDefaultRate{}
	for rows.Next() {
		var r model.FXDefaultRate
		var enabledInt int
		if err := rows.Scan(&r.BaseCurrency, &r.QuoteCurrency, &r.RateNum, &r.RateDen, &enabledInt, &r.UpdatedAt); err != nil {
			return nil, err
		}
		r.Enabled = enabledInt != 0
		out = append(out, r)
	}
	return out, rows.Err()
}

// GetDefaultFXRateTx returns the configured default fixed FX rate for baseCurrency (enabled or disabled).
func GetDefaultFXRateTx(ctx context.Context, tx *sql.Tx, baseCurrency string) (*model.FXDefaultRate, error) {
	var r model.FXDefaultRate
	var enabledInt int
	err := tx.QueryRowContext(ctx, `
		SELECT base_currency, quote_currency, rate_num, rate_den, enabled, updated_at
		FROM fx_default_rates
		WHERE base_currency = ? AND quote_currency = 'CNY'`,
		baseCurrency,
	).Scan(&r.BaseCurrency, &r.QuoteCurrency, &r.RateNum, &r.RateDen, &enabledInt, &r.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	r.Enabled = enabledInt != 0
	return &r, nil
}

// FindEnabledDefaultFXRateTx resolves an enabled default fixed FX rate from baseCurrency to CNY.
func FindEnabledDefaultFXRateTx(ctx context.Context, tx *sql.Tx, baseCurrency string) (*model.FXDefaultRate, error) {
	var r model.FXDefaultRate
	var enabledInt int
	err := tx.QueryRowContext(ctx, `
		SELECT base_currency, quote_currency, rate_num, rate_den, enabled, updated_at
		FROM fx_default_rates
		WHERE base_currency = ? AND quote_currency = 'CNY' AND enabled = 1`,
		baseCurrency,
	).Scan(&r.BaseCurrency, &r.QuoteCurrency, &r.RateNum, &r.RateDen, &enabledInt, &r.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	r.Enabled = enabledInt != 0
	return &r, nil
}

// UpsertDefaultFXRateTx inserts or updates a default fixed FX rate to CNY inside tx.
func UpsertDefaultFXRateTx(ctx context.Context, tx *sql.Tx, rate model.FXDefaultRate) (model.FXDefaultRate, error) {
	if rate.QuoteCurrency == "" {
		rate.QuoteCurrency = "CNY"
	}
	enabledInt := 0
	if rate.Enabled {
		enabledInt = 1
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO fx_default_rates(base_currency, quote_currency, rate_num, rate_den, enabled, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(base_currency) DO UPDATE SET
			rate_num   = excluded.rate_num,
			rate_den   = excluded.rate_den,
			enabled    = excluded.enabled,
			updated_at = excluded.updated_at`,
		rate.BaseCurrency, rate.QuoteCurrency, rate.RateNum, rate.RateDen, enabledInt, rate.UpdatedAt,
	); err != nil {
		return model.FXDefaultRate{}, err
	}
	return rate, nil
}

// SetDefaultFXRateEnabledTx toggles the enabled flag on an existing default fixed FX rate.
// Returns sql.ErrNoRows if baseCurrency does not exist in fx_default_rates.
func SetDefaultFXRateEnabledTx(ctx context.Context, tx *sql.Tx, baseCurrency string, enabled bool, updatedAt string) (model.FXDefaultRate, error) {
	enabledInt := 0
	if enabled {
		enabledInt = 1
	}
	res, err := tx.ExecContext(ctx, `
		UPDATE fx_default_rates
		SET enabled = ?, updated_at = ?
		WHERE base_currency = ? AND quote_currency = 'CNY'`,
		enabledInt, updatedAt, baseCurrency,
	)
	if err != nil {
		return model.FXDefaultRate{}, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return model.FXDefaultRate{}, err
	}
	if affected == 0 {
		return model.FXDefaultRate{}, sql.ErrNoRows
	}
	found, err := GetDefaultFXRateTx(ctx, tx, baseCurrency)
	if err != nil {
		return model.FXDefaultRate{}, err
	}
	if found == nil {
		return model.FXDefaultRate{}, sql.ErrNoRows
	}
	return *found, nil
}

// loadCNYFallbackRates loads enabled default fixed FX rates and latest confirmed
// CNY FX snapshots (up to cutoffMS) into a single map where confirmed snapshots
// take precedence over default fixed rates.
func loadCNYFallbackRates(q queryer, cutoffMS int64) (map[string]model.FXRateRational, error) {
	rates := make(map[string]model.FXRateRational)

	var hasDefaults bool
	if err := q.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fx_default_rates')`).Scan(&hasDefaults); err != nil {
		return nil, err
	}
	if hasDefaults {
		rows, err := q.Query(`SELECT base_currency, rate_num, rate_den FROM fx_default_rates WHERE quote_currency = 'CNY' AND enabled = 1`)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var base string
			var num, den int64
			if err := rows.Scan(&base, &num, &den); err != nil {
				rows.Close()
				return nil, err
			}
			rates[base] = model.FXRateRational{RateNum: num, RateDen: den}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}

	var hasSnapshots bool
	if err := q.QueryRow(`SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='fx_rate_snapshot')`).Scan(&hasSnapshots); err != nil {
		return nil, err
	}
	if hasSnapshots {
		// Ordered oldest-first so newer snapshots overwrite older ones for each base_currency.
		rows, err := q.Query(`
			SELECT base_currency, rate_num, rate_den
			FROM fx_rate_snapshot
			WHERE quote_currency = 'CNY' AND rate_timestamp_epoch_ms <= ?
			ORDER BY rate_timestamp_epoch_ms ASC, rowid ASC`,
			cutoffMS,
		)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var base string
			var num, den int64
			if err := rows.Scan(&base, &num, &den); err != nil {
				rows.Close()
				return nil, err
			}
			rates[base] = model.FXRateRational{RateNum: num, RateDen: den}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, err
		}
		rows.Close()
	}

	return rates, nil
}
