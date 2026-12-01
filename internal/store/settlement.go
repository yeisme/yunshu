package store

import (
	"context"
	"database/sql"
	"errors"

	"yunshu/internal/model"
)

const entrySettlementSelectColumns = `
	settlement_id, entry_id, settlement_currency, settlement_amount_minor,
	settlement_mode, settlement_date, fx_snapshot_id,
	effective_rate_num, effective_rate_den, rate_ref, source_ref,
	audit_id, created_at, superseded_at, superseded_by`

func scanEntrySettlement(row interface{ Scan(...any) error }) (model.EntrySettlement, error) {
	var s model.EntrySettlement
	var fxSnapID, rateRef, sourceRef, supAt, supBy sql.NullString
	if err := row.Scan(
		&s.SettlementID, &s.EntryID, &s.SettlementCurrency, &s.SettlementAmountMinor,
		&s.SettlementMode, &s.SettlementDate, &fxSnapID,
		&s.EffectiveRateNum, &s.EffectiveRateDen, &rateRef, &sourceRef,
		&s.AuditID, &s.CreatedAt, &supAt, &supBy,
	); err != nil {
		return model.EntrySettlement{}, err
	}
	if fxSnapID.Valid {
		v := fxSnapID.String
		s.FXSnapshotID = &v
	}
	if rateRef.Valid {
		v := rateRef.String
		s.RateRef = &v
	}
	if sourceRef.Valid {
		v := sourceRef.String
		s.SourceRef = &v
	}
	if supAt.Valid {
		v := supAt.String
		s.SupersededAt = &v
	}
	if supBy.Valid {
		v := supBy.String
		s.SupersededBy = &v
	}
	return s, nil
}

// FindActiveEntrySettlementTx returns the active (superseded_at IS NULL) settlement for
// (entryID, settlementCurrency), or (nil, nil) if none exists.
func FindActiveEntrySettlementTx(ctx context.Context, tx *sql.Tx, entryID, settlementCurrency string) (*model.EntrySettlement, error) {
	s, err := scanEntrySettlement(tx.QueryRowContext(ctx, `
		SELECT `+entrySettlementSelectColumns+`
		FROM entry_settlement
		WHERE entry_id = ? AND settlement_currency = ? AND superseded_at IS NULL
		ORDER BY created_at DESC, rowid DESC
		LIMIT 1`,
		entryID, settlementCurrency,
	))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &s, nil
}

// ListEntrySettlementsTx returns all settlement records (active and superseded) for entryID,
// newest-first so callers can inspect the full audit history.
func ListEntrySettlementsTx(ctx context.Context, tx *sql.Tx, entryID string) ([]model.EntrySettlement, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT `+entrySettlementSelectColumns+`
		FROM entry_settlement
		WHERE entry_id = ?
		ORDER BY created_at DESC, rowid DESC`,
		entryID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []model.EntrySettlement{}
	for rows.Next() {
		s, err := scanEntrySettlement(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// InsertEntrySettlementTx appends a new active settlement for (row.EntryID, row.SettlementCurrency),
// atomically superseding any prior active row for the same pair. Because superseded_by is
// DEFERRABLE INITIALLY DEFERRED and the partial unique index requires at most one active row,
// the prior row is marked superseded before the replacement row is inserted.
func InsertEntrySettlementTx(ctx context.Context, tx *sql.Tx, row model.EntrySettlement) (*model.EntrySettlement, error) {
	prev, err := FindActiveEntrySettlementTx(ctx, tx, row.EntryID, row.SettlementCurrency)
	if err != nil {
		return nil, err
	}
	if prev != nil {
		if _, err := tx.ExecContext(ctx, `
			UPDATE entry_settlement
			SET superseded_at = ?, superseded_by = ?
			WHERE settlement_id = ? AND superseded_at IS NULL`,
			row.CreatedAt, row.SettlementID, prev.SettlementID,
		); err != nil {
			return nil, err
		}
		supAt := row.CreatedAt
		supBy := row.SettlementID
		prev.SupersededAt = &supAt
		prev.SupersededBy = &supBy
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO entry_settlement(
			settlement_id, entry_id, settlement_currency, settlement_amount_minor,
			settlement_mode, settlement_date, fx_snapshot_id,
			effective_rate_num, effective_rate_den, rate_ref, source_ref,
			audit_id, created_at, superseded_at, superseded_by
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
		row.SettlementID, row.EntryID, row.SettlementCurrency, row.SettlementAmountMinor,
		row.SettlementMode, row.SettlementDate, nullable(row.FXSnapshotID),
		row.EffectiveRateNum, row.EffectiveRateDen, nullable(row.RateRef), nullable(row.SourceRef),
		row.AuditID, row.CreatedAt,
	); err != nil {
		return nil, err
	}
	return prev, nil
}
