package store

import (
	"context"
	"database/sql"
)

// BudgetExpense is one confirmed expense or refund and its rate to the reporting currency.
// Refund amounts are negative. Amounts already in the reporting currency need no rate.
type BudgetExpense struct {
	CategoryID  string
	Currency    string
	AmountMinor int64
	RateNum     int64
	RateDen     int64
	Estimated   bool
}

// VisitBudgetExpensesTx streams the month's ledger rows in the caller's snapshot.
// Rates are taken at the end of each Shanghai business day, capped at the report clock.
func VisitBudgetExpensesTx(ctx context.Context, tx *sql.Tx, firstDate, lastDate string, asOfMS int64, visit func(BudgetExpense) error) error {
	return VisitBudgetExpensesInCurrencyTx(ctx, tx, firstDate, lastDate, asOfMS, "CNY", visit)
}

// VisitBudgetExpensesInCurrencyTx prefers an actual settlement in the target currency,
// then a direct dated snapshot. Default rates are quoted only in CNY.
func VisitBudgetExpensesInCurrencyTx(ctx context.Context, tx *sql.Tx, firstDate, lastDate string, asOfMS int64, currency string, visit func(BudgetExpense) error) error {
	rows, err := tx.QueryContext(ctx, `
  SELECT COALESCE(e.category_id, ''), e.direction,
         COALESCE(s.settlement_currency, e.currency), COALESCE(s.settlement_amount_minor, e.amount_minor),
         COALESCE(f.rate_num, d.rate_num, 0), COALESCE(f.rate_den, d.rate_den, 0),
         f.snapshot_id IS NULL AND d.base_currency IS NOT NULL
  FROM ledger_entries e
  LEFT JOIN entry_settlement s ON s.entry_id = e.entry_id AND s.settlement_currency = ?1 AND s.superseded_at IS NULL
  LEFT JOIN fx_rate_snapshot f ON f.snapshot_id = (
      SELECT snapshot_id FROM fx_rate_snapshot
      WHERE s.settlement_id IS NULL AND base_currency = e.currency AND quote_currency = ?1 AND e.currency <> ?1
        AND rate_timestamp_epoch_ms <= min(?2, unixepoch(e.business_date || 'T00:00:00+08:00', '+1 day') * 1000 - 1)
      ORDER BY rate_timestamp_epoch_ms DESC, rowid DESC LIMIT 1
  )
  LEFT JOIN fx_default_rates d ON ?1 = 'CNY' AND e.currency <> ?1 AND s.settlement_id IS NULL AND d.base_currency = e.currency AND d.enabled = 1
  WHERE e.business_date BETWEEN ?3 AND ?4 AND e.status = 'confirmed' AND e.direction IN ('expense', 'refund')`,
		currency, asOfMS, firstDate, lastDate)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var e BudgetExpense
		var direction string
		if err := rows.Scan(&e.CategoryID, &direction, &e.Currency, &e.AmountMinor, &e.RateNum, &e.RateDen, &e.Estimated); err != nil {
			return err
		}
		if direction == "refund" {
			e.AmountMinor = -e.AmountMinor
		}
		if err := visit(e); err != nil {
			return err
		}
	}
	return rows.Err()
}
