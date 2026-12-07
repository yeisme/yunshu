package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"yunshu/internal/model"
)

// AssetRow is the schema v13 storage projection of `assets`.
type AssetRow struct {
	AssetID           string  `json:"asset_id"`
	AssetType         string  `json:"asset_type"`
	AccountID         string  `json:"account_id"`
	AssetClass        string  `json:"asset_class"`
	QuantityDecimal   *string `json:"quantity_decimal,omitempty"`
	MarketValueMinor  *int64  `json:"market_value_minor,omitempty"`
	Currency          string  `json:"currency"`
	ValuationStatus   string  `json:"valuation_status"`
	ValuationAt       *string `json:"valuation_at,omitempty"`
	ValuationSourceID *string `json:"valuation_source_id,omitempty"`
	Name              string  `json:"name"`
	Liquidity         string  `json:"liquidity"`
	CostMinor         *int64  `json:"cost_minor,omitempty"`
	ValuationSource   string  `json:"valuation_source"`
	StaleAfterDays    *int    `json:"stale_after_days,omitempty"`
	GoalID            *string `json:"goal_id,omitempty"`
	AutoInflowMinor   *int64  `json:"auto_inflow_minor,omitempty"`
	Note              string  `json:"note"`
	ArchivedAt        *string `json:"archived_at,omitempty"`
}

// LiabilityRow is the schema v13 storage projection of `liabilities`.
type LiabilityRow struct {
	LiabilityID    string  `json:"liability_id"`
	AccountID      *string `json:"account_id,omitempty"`
	LiabilityType  string  `json:"liability_type"`
	PrincipalMinor *int64  `json:"principal_minor,omitempty"`
	BilledMinor    *int64  `json:"billed_minor,omitempty"`
	UnbilledMinor  *int64  `json:"unbilled_minor,omitempty"`
	UnbilledKnown  bool    `json:"unbilled_known"`
	RepaymentJSON  *string `json:"repayment,omitempty"`
	Currency       string  `json:"currency"`
	LinkStatus     string  `json:"link_status"`
	DueOn          *string `json:"due_on,omitempty"`
	Name           string  `json:"name"`
	ShortTermMinor *int64  `json:"short_term_minor,omitempty"`
	AnnualRateBps  *int64  `json:"annual_rate_bps,omitempty"`
	AprBps         *int64  `json:"apr_bps,omitempty"`
	Note           string  `json:"note"`
	ArchivedAt     *string `json:"archived_at,omitempty"`
}

// ValuationHistoryRow is the schema v13 storage projection of `asset_valuation_history`.
type ValuationHistoryRow struct {
	ValuationID        string `json:"valuation_id"`
	AssetID            string `json:"asset_id"`
	MarketValueMinor   int64  `json:"market_value_minor"`
	Currency           string `json:"currency"`
	CNYEquivalentMinor *int64 `json:"cny_equivalent_minor,omitempty"`
	FXRateNum          *int64 `json:"fx_rate_num,omitempty"`
	FXRateDen          *int64 `json:"fx_rate_den,omitempty"`
	ValuationAt        string `json:"valuation_at"`
	ValuationSource    string `json:"valuation_source"`
	Note               string `json:"note"`
	RecordedAt         string `json:"recorded_at"`
}

const assetSelectCols = `
	asset_id, asset_type, account_id,
	coalesce(asset_class, CASE asset_type WHEN 'cash' THEN 'cash' WHEN 'security' THEN 'mixed' WHEN 'property' THEN 'self_use' ELSE 'cash' END),
	quantity_decimal, market_value_minor, currency, valuation_status, valuation_at, valuation_source_id,
	name, liquidity, cost_minor, valuation_source, stale_after_days, goal_id, auto_inflow_minor, note, archived_at`

const liabilitySelectCols = `
	liability_id, account_id, liability_type, principal_minor, billed_minor,
	unbilled_minor, unbilled_known, repayment, currency, link_status,
	due_on, name, short_term_minor, annual_rate_bps, apr_bps, note, archived_at`

func scanAssetRow(scanner interface{ Scan(...any) error }) (AssetRow, error) {
	var a AssetRow
	err := scanner.Scan(
		&a.AssetID, &a.AssetType, &a.AccountID, &a.AssetClass, &a.QuantityDecimal,
		&a.MarketValueMinor, &a.Currency, &a.ValuationStatus, &a.ValuationAt, &a.ValuationSourceID,
		&a.Name, &a.Liquidity, &a.CostMinor, &a.ValuationSource, &a.StaleAfterDays,
		&a.GoalID, &a.AutoInflowMinor, &a.Note, &a.ArchivedAt,
	)
	return a, err
}

func scanLiabilityRow(scanner interface{ Scan(...any) error }) (LiabilityRow, error) {
	var l LiabilityRow
	var unbilledKnown int
	err := scanner.Scan(
		&l.LiabilityID, &l.AccountID, &l.LiabilityType, &l.PrincipalMinor, &l.BilledMinor,
		&l.UnbilledMinor, &unbilledKnown, &l.RepaymentJSON, &l.Currency, &l.LinkStatus,
		&l.DueOn, &l.Name, &l.ShortTermMinor, &l.AnnualRateBps, &l.AprBps,
		&l.Note, &l.ArchivedAt,
	)
	l.UnbilledKnown = unbilledKnown != 0
	return l, err
}

func scanValuationHistoryRows(rows *sql.Rows) ([]ValuationHistoryRow, error) {
	defer rows.Close()
	out := []ValuationHistoryRow{}
	for rows.Next() {
		var h ValuationHistoryRow
		if err := rows.Scan(
			&h.ValuationID, &h.AssetID, &h.MarketValueMinor, &h.Currency,
			&h.CNYEquivalentMinor, &h.FXRateNum, &h.FXRateDen,
			&h.ValuationAt, &h.ValuationSource, &h.Note, &h.RecordedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// AccountExistsInLedgerTx verifies that accountID exists in ledger_accounts (syncing from `account` if present there).
func AccountExistsInLedgerTx(ctx context.Context, tx *sql.Tx, accountID string) (bool, error) {
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, accountID).Scan(&exists); err != nil || exists {
		return exists, err
	}
	var name, acctType, cur, status string
	var inst, src *string
	err := tx.QueryRowContext(ctx, `SELECT name, account_type, institution, currency, status, source_id FROM account WHERE account_id = ?`, accountID).
		Scan(&name, &acctType, &inst, &cur, &status, &src)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id)
		VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id) DO NOTHING`,
		accountID, name, acctType, nullable(inst), cur, status, nullable(src),
	)
	return err == nil, err
}

// EnsureDefaultAssetAccountTx returns an active ledger account ID for assets (preferring matching currency),
// creating a default active account in both `account` and `ledger_accounts` if none exists.
func EnsureDefaultAssetAccountTx(ctx context.Context, tx *sql.Tx, currency string) (string, error) {
	if !validCurrency(currency) {
		currency = "CNY"
	}
	var existingID string
	err := tx.QueryRowContext(ctx, `
		SELECT account_id FROM ledger_accounts WHERE status = 'active'
		ORDER BY CASE WHEN currency = ? THEN 0 ELSE 1 END,
		         CASE WHEN account_id = 'acct_default_assets' THEN 0 ELSE 1 END,
		         account_id ASC LIMIT 1`, currency,
	).Scan(&existingID)
	if err == nil && existingID != "" {
		return existingID, nil
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}

	accountID := "acct_default_assets"
	var clash bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM ledger_accounts WHERE account_id = ?)`, accountID).Scan(&clash); err != nil {
		return "", err
	}
	if clash {
		accountID = "acct_asset_" + model.NewRequestID()
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO account(account_id, name, account_type, institution, currency, status)
		VALUES (?, '默认资产账户', 'other', NULL, ?, 'active') ON CONFLICT(account_id) DO NOTHING`,
		accountID, currency); err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO ledger_accounts(account_id, name, account_type, institution, currency, status, source_id)
		VALUES (?, '默认资产账户', 'other', NULL, ?, 'active', NULL) ON CONFLICT(account_id) DO NOTHING`,
		accountID, currency); err != nil {
		return "", err
	}
	return accountID, nil
}

func GetAssetRowTx(ctx context.Context, tx *sql.Tx, assetID string) (AssetRow, error) {
	return scanAssetRow(tx.QueryRowContext(ctx, `SELECT `+assetSelectCols+` FROM assets WHERE asset_id = ?`, assetID))
}

func ListActiveAssetRowsTx(ctx context.Context, tx *sql.Tx) ([]AssetRow, error) {
	rows, err := tx.QueryContext(ctx, `SELECT `+assetSelectCols+` FROM assets WHERE archived_at IS NULL ORDER BY asset_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AssetRow{}
	for rows.Next() {
		a, err := scanAssetRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func assetRowArgs(a AssetRow) []any {
	return []any{
		a.AssetType, a.AccountID, a.AssetClass, nullable(a.QuantityDecimal),
		nullablePtr(a.MarketValueMinor), a.Currency, a.ValuationStatus, nullable(a.ValuationAt), nullable(a.ValuationSourceID),
		a.Name, a.Liquidity, nullablePtr(a.CostMinor), a.ValuationSource, nullablePtr(a.StaleAfterDays),
		nullable(a.GoalID), nullablePtr(a.AutoInflowMinor), a.Note, nullable(a.ArchivedAt),
	}
}

func InsertAssetRowTx(ctx context.Context, tx *sql.Tx, a AssetRow) error {
	args := append([]any{a.AssetID}, assetRowArgs(a)...)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO assets(
			asset_id, asset_type, account_id, asset_class, quantity_decimal,
			market_value_minor, currency, valuation_status, valuation_at, valuation_source_id,
			name, liquidity, cost_minor, valuation_source, stale_after_days,
			goal_id, auto_inflow_minor, note, archived_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, args...)
	return err
}

func UpdateAssetRowTx(ctx context.Context, tx *sql.Tx, a AssetRow) error {
	args := append(assetRowArgs(a), a.AssetID)
	_, err := tx.ExecContext(ctx, `
		UPDATE assets SET
			asset_type = ?, account_id = ?, asset_class = ?, quantity_decimal = ?,
			market_value_minor = ?, currency = ?, valuation_status = ?, valuation_at = ?, valuation_source_id = ?,
			name = ?, liquidity = ?, cost_minor = ?, valuation_source = ?, stale_after_days = ?,
			goal_id = ?, auto_inflow_minor = ?, note = ?, archived_at = ?
		WHERE asset_id = ?`, args...)
	return err
}

func ArchiveAssetRowTx(ctx context.Context, tx *sql.Tx, assetID, archivedAt string) error {
	_, err := tx.ExecContext(ctx, `UPDATE assets SET archived_at = ? WHERE asset_id = ? AND archived_at IS NULL`, archivedAt, assetID)
	return err
}

func GetLiabilityRowTx(ctx context.Context, tx *sql.Tx, liabilityID string) (LiabilityRow, error) {
	return scanLiabilityRow(tx.QueryRowContext(ctx, `SELECT `+liabilitySelectCols+` FROM liabilities WHERE liability_id = ?`, liabilityID))
}

func ListActiveLiabilityRowsTx(ctx context.Context, tx *sql.Tx) ([]LiabilityRow, error) {
	rows, err := tx.QueryContext(ctx, `SELECT `+liabilitySelectCols+` FROM liabilities WHERE archived_at IS NULL ORDER BY liability_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []LiabilityRow{}
	for rows.Next() {
		l, err := scanLiabilityRow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

func liabilityRowArgs(l LiabilityRow) []any {
	unbilledKnownInt := 0
	if l.UnbilledKnown {
		unbilledKnownInt = 1
	}
	return []any{
		nullable(l.AccountID), l.LiabilityType, nullablePtr(l.PrincipalMinor), nullablePtr(l.BilledMinor),
		nullablePtr(l.UnbilledMinor), unbilledKnownInt, nullable(l.RepaymentJSON), l.Currency, l.LinkStatus,
		nullable(l.DueOn), l.Name, nullablePtr(l.ShortTermMinor), nullablePtr(l.AnnualRateBps), nullablePtr(l.AprBps),
		l.Note, nullable(l.ArchivedAt),
	}
}

func InsertLiabilityRowTx(ctx context.Context, tx *sql.Tx, l LiabilityRow) error {
	args := append([]any{l.LiabilityID}, liabilityRowArgs(l)...)
	_, err := tx.ExecContext(ctx, `
		INSERT INTO liabilities(
			liability_id, account_id, liability_type, principal_minor, billed_minor,
			unbilled_minor, unbilled_known, repayment, currency, link_status,
			due_on, name, short_term_minor, annual_rate_bps, apr_bps, note, archived_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, args...)
	return err
}

func UpdateLiabilityRowTx(ctx context.Context, tx *sql.Tx, l LiabilityRow) error {
	args := append(liabilityRowArgs(l), l.LiabilityID)
	_, err := tx.ExecContext(ctx, `
		UPDATE liabilities SET
			account_id = ?, liability_type = ?, principal_minor = ?, billed_minor = ?,
			unbilled_minor = ?, unbilled_known = ?, repayment = ?, currency = ?, link_status = ?,
			due_on = ?, name = ?, short_term_minor = ?, annual_rate_bps = ?, apr_bps = ?,
			note = ?, archived_at = ?
		WHERE liability_id = ?`, args...)
	return err
}

func ArchiveLiabilityRowTx(ctx context.Context, tx *sql.Tx, liabilityID, archivedAt string) error {
	_, err := tx.ExecContext(ctx, `UPDATE liabilities SET archived_at = ? WHERE liability_id = ? AND archived_at IS NULL`, archivedAt, liabilityID)
	return err
}

func InsertValuationHistoryTx(ctx context.Context, tx *sql.Tx, h ValuationHistoryRow) error {
	_, err := tx.ExecContext(ctx, `
		INSERT INTO asset_valuation_history(
			valuation_id, asset_id, market_value_minor, currency,
			cny_equivalent_minor, fx_rate_num, fx_rate_den,
			valuation_at, valuation_source, note, recorded_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		h.ValuationID, h.AssetID, h.MarketValueMinor, h.Currency,
		nullablePtr(h.CNYEquivalentMinor), nullablePtr(h.FXRateNum), nullablePtr(h.FXRateDen),
		h.ValuationAt, h.ValuationSource, h.Note, h.RecordedAt,
	)
	return err
}

func ListValuationHistoryTx(ctx context.Context, tx *sql.Tx, assetID string) ([]ValuationHistoryRow, error) {
	query := `
		SELECT valuation_id, asset_id, market_value_minor, currency,
		       cny_equivalent_minor, fx_rate_num, fx_rate_den,
		       valuation_at, valuation_source, note, recorded_at
		FROM asset_valuation_history`
	var args []any
	if trimmed := strings.TrimSpace(assetID); trimmed != "" {
		query += ` WHERE asset_id = ?`
		args = append(args, trimmed)
	}
	rows, err := tx.QueryContext(ctx, query+` ORDER BY valuation_at DESC, recorded_at DESC, rowid DESC`, args...)
	if err != nil {
		return nil, err
	}
	return scanValuationHistoryRows(rows)
}

// ListActiveAssetValuationHistoryTx returns chronological valuation check-ins for all non-archived assets.
func ListActiveAssetValuationHistoryTx(ctx context.Context, tx *sql.Tx) ([]ValuationHistoryRow, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT h.valuation_id, h.asset_id, h.market_value_minor, h.currency,
		       h.cny_equivalent_minor, h.fx_rate_num, h.fx_rate_den,
		       h.valuation_at, h.valuation_source, h.note, h.recorded_at
		FROM asset_valuation_history h
		JOIN assets a ON a.asset_id = h.asset_id
		WHERE a.archived_at IS NULL
		ORDER BY substr(h.valuation_at, 1, 10) ASC, h.recorded_at ASC, h.rowid ASC`)
	if err != nil {
		return nil, err
	}
	return scanValuationHistoryRows(rows)
}

// LoadBalanceSheetCashflowFactsTx computes average monthly CNY income and expense
// over recent confirmed ledger entries (up to 6 months ending at asOf), supplementing
// missing sides with active recurring cashflows and subscriptions.
func LoadBalanceSheetCashflowFactsTx(ctx context.Context, tx *sql.Tx, asOf time.Time) (incomeMinor, expenseMinor int64, err error) {
	sh := asOf.In(model.Shanghai)
	endDate := sh.Format(time.DateOnly)
	startMonth := time.Date(sh.Year(), sh.Month(), 1, 0, 0, 0, 0, model.Shanghai).AddDate(0, -5, 0).Format(time.DateOnly)

	rows, err := tx.QueryContext(ctx, `
		SELECT e.business_date, e.direction, e.amount_minor, e.currency,
		       s.settlement_currency, s.settlement_amount_minor
		FROM ledger_entries e`+activeSettlementJoin("e.entry_id")+`
		WHERE e.status = 'confirmed'
		  AND e.direction IN ('income', 'expense', 'refund')
		  AND e.business_date >= ? AND e.business_date <= ?`, startMonth, endDate)
	if err != nil {
		return 0, 0, err
	}
	defer rows.Close()

	months := map[string]struct{}{}
	var totalIncome, totalExpense int64
	for rows.Next() {
		var bdate, dir, cur string
		var amt int64
		var sCur *string
		var sAmt *int64
		if err := rows.Scan(&bdate, &dir, &amt, &cur, &sCur, &sAmt); err != nil {
			return 0, 0, err
		}
		var cnyAmt int64
		switch {
		case cur == "CNY":
			cnyAmt = amt
		case sCur != nil && *sCur == "CNY" && sAmt != nil:
			cnyAmt = *sAmt
		default:
			continue
		}
		if len(bdate) >= 7 {
			months[bdate[:7]] = struct{}{}
		}
		switch dir {
		case "income":
			totalIncome += cnyAmt
		case "expense":
			totalExpense += cnyAmt
		case "refund":
			totalExpense -= cnyAmt
		}
	}
	if err := rows.Err(); err != nil {
		return 0, 0, err
	}
	if len(months) > 0 {
		n := int64(len(months))
		incomeMinor = max(0, totalIncome/n)
		expenseMinor = max(0, totalExpense/n)
	}
	if incomeMinor == 0 || expenseMinor == 0 {
		recs, err := ListActiveRecurringCashflowsTx(ctx, tx)
		if err != nil {
			return 0, 0, err
		}
		var recInc, recExp int64
		for _, r := range recs {
			if r.Currency != "CNY" {
				continue
			}
			monthly := recurringMonthlyMinor(r.AmountMinor, r.Cadence)
			if r.Kind == "income" {
				recInc += monthly
			} else if r.Kind == "expense" {
				recExp += monthly
			}
		}
		subs, err := ListCashflowSubscriptionsTx(ctx, tx)
		if err != nil {
			return 0, 0, err
		}
		for _, sub := range subs {
			if sub.Currency == "CNY" && sub.PriceMinor != nil {
				recExp += recurringMonthlyMinor(*sub.PriceMinor, sub.BillingPeriod)
			}
		}
		if incomeMinor == 0 {
			incomeMinor = recInc
		}
		if expenseMinor == 0 {
			expenseMinor = recExp
		}
	}
	return incomeMinor, expenseMinor, nil
}

func recurringMonthlyMinor(amount int64, cadence string) int64 {
	switch cadence {
	case "weekly":
		return amount * 52 / 12
	case "biweekly":
		return amount * 26 / 12
	case "quarterly":
		return amount / 3
	case "yearly", "annual":
		return amount / 12
	default:
		return amount
	}
}

func nullablePtr[T any](v *T) any {
	if v == nil {
		return nil
	}
	return *v
}
