package app

import (
	"context"
	"database/sql"
	"math/big"
	"slices"
	"strings"
	"time"
)

type CashflowBucket struct {
	Kind        string `json:"kind"`
	AmountMinor *int64 `json:"amount_minor"`
}
type CashflowCategoryAnomaly struct {
	CategoryID   string `json:"category_id"`
	CurrentMinor int64  `json:"current_minor"`
	AverageMinor int64  `json:"average_minor"`
}
type CashflowMonthlyCenter struct {
	Month                     string                    `json:"month"`
	Currency                  string                    `json:"currency"`
	TotalIncomeMinor          *int64                    `json:"total_income_minor"`
	FixedExpenseMinor         *int64                    `json:"fixed_expense_minor"`
	DiscretionaryExpenseMinor *int64                    `json:"discretionary_expense_minor"`
	NetSavingsMinor           *int64                    `json:"net_savings_minor"`
	SavingsRate               *float64                  `json:"savings_rate"`
	Waterfall                 []CashflowBucket          `json:"waterfall"`
	CategoryBudgets           []BudgetProgress          `json:"category_budgets"`
	Anomalies                 []CashflowCategoryAnomaly `json:"anomalies"`
	Warnings                  []string                  `json:"warnings"`
}

type cashflowSum struct {
	total   big.Int
	unknown bool
}

func (s *cashflowSum) value(sign int64) (*int64, error) {
	if s.unknown {
		return nil, nil
	}
	n, err := exactMinor(new(big.Int).Mul(&s.total, big.NewInt(sign)))
	return &n, err
}

type categoryWindow struct{ current, prior cashflowSum }

func (a *App) CashflowMonthlyCenter(ctx context.Context, month string) (CashflowMonthlyCenter, error) {
	if err := a.requireStore(); err != nil {
		return CashflowMonthlyCenter{}, err
	}
	start, err := parseBudgetMonth(month, "month")
	if err != nil {
		return CashflowMonthlyCenter{}, err
	}
	out := CashflowMonthlyCenter{Month: month, Currency: a.config.DefaultCurrency, CategoryBudgets: []BudgetProgress{}, Anomalies: []CashflowCategoryAnomaly{}, Warnings: []string{}}
	now := a.now()
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		// Actual settled currency takes precedence over a dated FX conversion.
		rows, err := tx.QueryContext(ctx, `SELECT e.business_date,e.direction,coalesce(e.category_id,'uncategorized'),
 coalesce(s.settlement_currency,e.currency),coalesce(s.settlement_amount_minor,e.amount_minor),
 EXISTS(SELECT 1 FROM subscription_charge_links l WHERE l.entry_id=e.entry_id)
 FROM ledger_entries e LEFT JOIN entry_settlement s ON s.entry_id=e.entry_id AND s.superseded_at IS NULL AND s.settlement_currency=?
 WHERE e.status='confirmed' AND e.direction IN ('income','expense','refund') AND e.business_date>=? AND e.business_date<? ORDER BY e.business_date,e.entry_id`,
			out.Currency, start.AddDate(0, -3, 0).Format(time.DateOnly), start.AddDate(0, 1, 0).Format(time.DateOnly))
		if err != nil {
			return err
		}
		defer rows.Close()
		var income, fixed, discretionary cashflowSum
		history := map[string]*categoryWindow{}
		for rows.Next() {
			var date, direction, category, currency string
			var amount int64
			var booked bool
			if err := rows.Scan(&date, &direction, &category, &currency, &amount, &booked); err != nil {
				return err
			}
			current := strings.HasPrefix(date, month+"-")
			if !current && direction == "income" {
				continue
			}
			var sums []*cashflowSum
			if direction == "income" {
				sums = append(sums, &income)
			} else {
				if history[category] == nil {
					history[category] = new(categoryWindow)
				}
				if current {
					sums = append(sums, &history[category].current)
					if booked || category == "cat_subscription" || category == "cat_subscription_essential" || category == "cat_housing" {
						sums = append(sums, &fixed)
					} else {
						sums = append(sums, &discretionary)
					}
				} else {
					sums = append(sums, &history[category].prior)
				}
			}
			if currency != out.Currency {
				_, end, err := parseBusinessDate("business_date", date)
				if err != nil {
					return err
				}
				amount, err = convertReportMinorAtTx(ctx, tx, amount, currency, out.Currency, min(end.UnixMilli(), now.UnixMilli()))
				if ErrorCode(err) == CodeCurrencyMixed {
					for _, sum := range sums {
						sum.unknown = true
					}
					warning := "fx_missing:" + currency + "/" + out.Currency
					if !slices.Contains(out.Warnings, warning) {
						out.Warnings = append(out.Warnings, warning)
					}
					continue
				}
				if err != nil {
					return err
				}
			}
			if direction == "refund" {
				amount = -amount
			}
			for _, sum := range sums {
				sum.total.Add(&sum.total, big.NewInt(amount))
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if out.TotalIncomeMinor, err = income.value(1); err != nil {
			return err
		}
		if out.FixedExpenseMinor, err = fixed.value(1); err != nil {
			return err
		}
		if out.DiscretionaryExpenseMinor, err = discretionary.value(1); err != nil {
			return err
		}
		if !income.unknown && !fixed.unknown && !discretionary.unknown {
			saved := new(big.Int).Sub(&income.total, &fixed.total)
			saved.Sub(saved, &discretionary.total)
			n, err := exactMinor(saved)
			if err != nil {
				return err
			}
			out.NetSavingsMinor = &n
			if income.total.Sign() > 0 {
				ratio, _ := new(big.Rat).SetFrac(saved, &income.total).Float64()
				out.SavingsRate = &ratio
			}
		}
		debit, err := fixed.value(-1)
		if err != nil {
			return err
		}
		flex, err := discretionary.value(-1)
		if err != nil {
			return err
		}
		out.Waterfall = []CashflowBucket{{"income", out.TotalIncomeMinor}, {"fixed_expense", debit}, {"discretionary_expense", flex}, {"net_savings", out.NetSavingsMinor}}
		for category, w := range history {
			if w.prior.unknown || w.current.unknown || w.prior.total.Sign() <= 0 {
				continue
			}
			// |current - prior/3| >= 0.30 * prior/3, without rounding the threshold.
			difference := new(big.Int).Mul(&w.current.total, big.NewInt(3))
			difference.Sub(difference, &w.prior.total)
			difference.Abs(difference)
			if difference.Mul(difference, big.NewInt(10)).Cmp(new(big.Int).Mul(&w.prior.total, big.NewInt(3))) < 0 {
				continue
			}
			avg, err := roundPositiveMinor(&w.prior.total, big.NewInt(3))
			if err != nil {
				return err
			}
			current, err := exactMinor(&w.current.total)
			if err != nil {
				return err
			}
			out.Anomalies = append(out.Anomalies, CashflowCategoryAnomaly{category, current, avg})
		}
		slices.SortFunc(out.Anomalies, func(x, y CashflowCategoryAnomaly) int { return strings.Compare(x.CategoryID, y.CategoryID) })
		out.CategoryBudgets, err = categoryBudgetProgressTx(ctx, tx, start, now)
		return err
	})
	if err != nil {
		return CashflowMonthlyCenter{}, MapError(err)
	}
	return out, nil
}

func categoryBudgetProgressTx(ctx context.Context, tx *sql.Tx, start, asOf time.Time) ([]BudgetProgress, error) {
	previous := start.AddDate(0, -1, 0)
	rules, err := budgetRulesTx(ctx, tx, start.Format("2006-01"), previous.Format("2006-01"))
	if err != nil {
		return nil, err
	}
	current, prior := budgetTotals{}, budgetTotals{}
	for _, rule := range rules {
		if rule.Scope != "category" {
			continue
		}
		current.include(rule.Currency, rule.CategoryID)
		if rule.priorLimitMinor > 0 {
			prior.include(rule.priorCurrency, rule.CategoryID)
		}
	}
	if _, err := current.load(ctx, tx, start, asOf); err != nil {
		return nil, err
	}
	if _, err := prior.load(ctx, tx, previous, asOf); err != nil {
		return nil, err
	}
	days := budgetCalendar(start, asOf).DaysRemaining
	out := []BudgetProgress{}
	for _, rule := range rules {
		if rule.Scope != "category" {
			continue
		}
		b := rule.BudgetProgress
		b.CarryoverMinor, err = rule.carryoverMinorTx(ctx, tx, prior, min(start.UnixMilli()-1, asOf.UnixMilli()))
		if err != nil {
			return nil, err
		}
		if err := b.setSpending(current[b.Currency][b.CategoryID], days); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, nil
}
