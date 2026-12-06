package app

import (
	"context"
	"database/sql"
	"time"
)

// These expressions mirror the ledger's display amounts. A foreign entry's
// original minor units cannot be added to CNY. A refund reduces spend; income,
// transfers, and every unconfirmed status contribute zero to confirmed spend.
const ledgerCNY = `CASE WHEN e.currency='CNY' THEN e.amount_minor WHEN s.settlement_currency='CNY' THEN s.settlement_amount_minor END`
const ledgerSpend = `e.status='confirmed' AND e.direction IN ('expense','refund')`
const ledgerPendingSpend = `e.status='pending' AND e.direction='expense'`
const ledgerNet = `CASE WHEN ` + ledgerSpend + ` THEN (CASE e.direction WHEN 'refund' THEN -1 ELSE 1 END) * (` + ledgerCNY + `) END`

// EntriesSummary aggregates the entire selected domain, independent of the
// page cursor, in a single SQLite read transaction. Only aggregate rows cross
// the SQL boundary. The chart range never changes the two 30-day KPI windows.
func (a *App) EntriesSummary(ctx context.Context, q LedgerPageQuery) (LedgerSummary, error) {
	if err := a.requireStore(); err != nil {
		return LedgerSummary{}, err
	}
	v, err := newLedgerView(q, a.now())
	if err != nil {
		return LedgerSummary{}, err
	}
	out := LedgerSummary{AsOf: v.query.AsOf, StatusCounts: map[string]int{}, AccountNames: []string{}, Groups: []LedgerCategoryGroup{}, Merchants: []LedgerMerchantSummary{}}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := v.validateAnchor(ctx, tx); err != nil {
			return err
		}
		if err := v.summaryStatuses(ctx, tx, &out); err != nil {
			return err
		}
		if err := v.summaryAccounts(ctx, tx, &out); err != nil {
			return err
		}
		if err := v.summaryGroups(ctx, tx, &out); err != nil {
			return err
		}
		if err := v.summaryDays(ctx, tx, &out); err != nil {
			return err
		}
		return v.summaryMerchants(ctx, tx, &out)
	})
	if err != nil {
		return LedgerSummary{}, MapError(err)
	}
	return out, nil
}

func (v *ledgerView) summaryStatuses(ctx context.Context, tx *sql.Tx, out *LedgerSummary) error {
	// Combining excluded and voided here preserves the old queue's currency and
	// direction check, while returning individual status counts for the table.
	rows, err := tx.QueryContext(ctx, `SELECT CASE e.status WHEN 'voided' THEN 'excluded' ELSE e.status END AS queue,
 count(*),count(*) FILTER (WHERE e.status='voided'),sum(EXISTS(SELECT 1`+ledgerEvidence+`)),
 min(e.currency),max(e.currency),min(e.direction),max(e.direction)`+v.from(0)+v.where()+" GROUP BY queue", v.args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	type amountQuery struct {
		condition string
		target    **int64
	}
	var amounts []amountQuery
	for rows.Next() {
		var queue, minCur, maxCur, minDir, maxDir string
		var count, voided, evidence int
		if err := rows.Scan(&queue, &count, &voided, &evidence, &minCur, &maxCur, &minDir, &maxDir); err != nil {
			return err
		}
		out.Total += count
		out.EvidenceCount += evidence
		out.StatusCounts[queue] = count - voided
		if voided > 0 {
			out.StatusCounts["voided"] = voided
		}
		if minCur != maxCur || minDir != maxDir {
			continue
		}
		switch queue {
		case "pending":
			out.PendingCurrency = &minCur
			amounts = append(amounts, amountQuery{"e.status='pending'", &out.PendingAmountMinor})
		case "excluded":
			out.ExcludedCurrency = &minCur
			amounts = append(amounts, amountQuery{"e.status IN ('excluded','voided')", &out.ExcludedAmountMinor})
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, a := range amounts {
		if err := tx.QueryRowContext(ctx, "SELECT sum(e.amount_minor)"+v.from(0)+v.where()+" AND "+a.condition, v.args...).Scan(a.target); err != nil {
			return err
		}
	}
	return nil
}

func (v *ledgerView) summaryAccounts(ctx context.Context, tx *sql.Tx, out *LedgerSummary) error {
	rows, err := tx.QueryContext(ctx, "SELECT DISTINCT "+ledgerAccountName+v.from(joinAccount)+v.where()+" ORDER BY 1", v.args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return err
		}
		out.AccountNames = append(out.AccountNames, name)
	}
	return rows.Err()
}

func (v *ledgerView) summaryGroups(ctx context.Context, tx *sql.Tx, out *LedgerSummary) error {
	rows, err := tx.QueryContext(ctx, `SELECT coalesce(e.category_id,'uncategorized'),`+ledgerCategoryName+`,count(*),coalesce(sum(`+ledgerNet+`),0),
 count(*) FILTER (WHERE `+ledgerSpend+` AND (`+ledgerCNY+`) IS NULL)`+v.from(joinCategory|joinSettlement)+v.where()+" GROUP BY e.category_id ORDER BY 2,1", v.args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	var total int64
	for rows.Next() {
		var g LedgerCategoryGroup
		var amount int64
		var missing int
		if err := rows.Scan(&g.CategoryID, &g.CategoryName, &g.Count, &amount, &missing); err != nil {
			return err
		}
		if missing == 0 {
			g.TotalMinor = &amount
		}
		out.Groups = append(out.Groups, g)
		out.MissingFX += missing
		total, err = checkedAddInt64(total, amount)
		if err != nil {
			return err
		}
	}
	if out.MissingFX == 0 {
		out.TotalMinor = &total
	}
	return rows.Err()
}

type ledgerSummaryDay struct {
	LedgerDaySummary
	pricedMissing, pendingMissing int
	covered                       bool
}

func (v *ledgerView) summaryDays(ctx context.Context, tx *sql.Tx, out *LedgerSummary) error {
	sources, err := loadSourcesTx(ctx, tx)
	if err != nil {
		return err
	}
	today := dayStartShanghai(v.asOf)
	dayCount := max(60, v.query.Days)
	days := make([]ledgerSummaryDay, dayCount)
	byDate := make(map[string]*ledgerSummaryDay, dayCount)
	for i := range days {
		d := &days[i]
		d.Date = today.AddDate(0, 0, i+1-dayCount).Format(time.DateOnly)
		d.State = "gap"
		if (v.query.From == "" || d.Date >= v.query.From) && (v.query.To == "" || d.Date <= v.query.To) {
			for _, s := range sources {
				if s.CoverageStart != nil && s.CoverageEnd != nil && *s.CoverageStart <= d.Date && d.Date <= *s.CoverageEnd {
					d.covered = true
					d.State = "no_record"
					break
				}
			}
		}
		byDate[d.Date] = d
	}
	rows, err := tx.QueryContext(ctx, `SELECT e.business_date,coalesce(sum(`+ledgerNet+`),0),coalesce(sum(CASE WHEN `+ledgerPendingSpend+` THEN `+ledgerCNY+` END),0),
 count(*) FILTER (WHERE `+ledgerSpend+` AND (`+ledgerCNY+`) IS NOT NULL),
 count(*) FILTER (WHERE `+ledgerSpend+` AND (`+ledgerCNY+`) IS NULL),count(*) FILTER (WHERE `+ledgerPendingSpend+` AND (`+ledgerCNY+`) IS NULL)`+
		v.from(joinSettlement)+v.where()+" AND e.business_date BETWEEN ? AND ? GROUP BY e.business_date", append(v.args, days[0].Date, days[dayCount-1].Date)...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var date string
		var d ledgerSummaryDay
		if err := rows.Scan(&date, &d.ConfirmedMinor, &d.PendingMinor, &d.Count, &d.pricedMissing, &d.pendingMissing); err != nil {
			return err
		}
		day := byDate[date]
		day.ConfirmedMinor, day.PendingMinor, day.Count = d.ConfirmedMinor, d.PendingMinor, d.Count
		day.pricedMissing, day.pendingMissing = d.pricedMissing, d.pendingMissing
		if day.Count > 0 {
			day.State = "observed"
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	var current, previous int64
	var previousCovered, previousMissing int
	out.PrevCovered = true
	for i, d := range days {
		if i >= dayCount-v.query.Days {
			out.Daily = append(out.Daily, d.LedgerDaySummary)
			if d.State != "gap" {
				out.DailyCoveredDays++
			}
			out.DailyTotalMinor, err = checkedAddInt64(out.DailyTotalMinor, d.ConfirmedMinor)
			if err != nil {
				return err
			}
			out.DailyMissingFX += d.pricedMissing + d.pendingMissing
		}
		switch {
		case i >= dayCount-30:
			current, err = checkedAddInt64(current, d.ConfirmedMinor)
			if d.State != "gap" {
				out.CurrentCoveredDays++
			}
			out.CurrentMissingFX += d.pricedMissing
		case i >= dayCount-60:
			previous, err = checkedAddInt64(previous, d.ConfirmedMinor)
			if d.State != "gap" {
				previousCovered++
			}
			previousMissing += d.pricedMissing
			out.PrevCovered = out.PrevCovered && d.covered
		}
		if err != nil {
			return err
		}
	}
	if out.CurrentMissingFX == 0 && out.CurrentCoveredDays > 0 {
		out.CurrentMinor = &current
	}
	if out.CurrentCoveredDays == 30 && previousCovered == 30 && out.CurrentMissingFX == 0 && previousMissing == 0 && previous > 0 {
		out.PreviousMinor = &previous
	}
	return nil
}

func (v *ledgerView) summaryMerchants(ctx context.Context, tx *sql.Tx, out *LedgerSummary) error {
	today := dayStartShanghai(v.asOf)
	start := today.AddDate(0, 0, -29)
	earliest := start
	if out.PrevCovered {
		earliest = start.AddDate(0, 0, -30)
	}
	// Choose the most recent priced row's category, even when a newer unpriced
	// entry has a different category. Missing prices also count for merchants
	// omitted from the displayed ranking, including previous-only merchants.
	rows, err := tx.QueryContext(ctx, `WITH eligible AS (SELECT e.merchant_name,e.category_id,e.entry_id,e.occurred_at_epoch_ms,`+ledgerSubMS+` AS sub_ms,e.business_date,`+ledgerNet+` AS net`+v.from(joinSettlement)+v.where()+
		` AND `+ledgerSpend+` AND e.business_date BETWEEN ? AND ? AND coalesce(e.merchant_name,'')!=''),
 ranked AS (SELECT *, row_number() OVER (PARTITION BY merchant_name ORDER BY (net IS NOT NULL) DESC,occurred_at_epoch_ms DESC,sub_ms DESC,entry_id DESC) AS row_num FROM eligible)
 SELECT merchant_name,max(CASE WHEN row_num=1 THEN category_id END),
 coalesce(sum(net) FILTER (WHERE business_date>=?),0) AS current_net,
 coalesce(sum(net) FILTER (WHERE business_date<?),0),count(net) FILTER (WHERE business_date>=?),count(*)-count(net)
 FROM ranked GROUP BY merchant_name ORDER BY current_net DESC,merchant_name`, append(v.args, earliest.Format(time.DateOnly), today.Format(time.DateOnly), start.Format(time.DateOnly), start.Format(time.DateOnly), start.Format(time.DateOnly))...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var m LedgerMerchantSummary
		var previous int64
		var missing int
		if err := rows.Scan(&m.Merchant, &m.CategoryID, &m.NowMinor, &previous, &m.Count, &missing); err != nil {
			return err
		}
		out.MerchantMissingFX += missing
		if m.NowMinor <= 0 {
			continue
		}
		if out.PrevCovered {
			m.PrevMinor = &previous
		}
		if len(out.Merchants) < 8 {
			out.Merchants = append(out.Merchants, m)
		} else {
			out.MerchantRestMinor, err = checkedAddInt64(out.MerchantRestMinor, m.NowMinor)
			if err != nil {
				return err
			}
			out.MerchantRestCount++
		}
	}
	return rows.Err()
}
