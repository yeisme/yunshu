package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

type BudgetItem struct {
	BudgetID     string `json:"budget_id"`
	Scope        string `json:"scope"`
	CategoryID   string `json:"category_id"`
	Month        string `json:"month"`
	Currency     string `json:"currency"`
	RolloverMode string `json:"rollover_mode"`
	LimitMinor   int64  `json:"limit_minor"`
	WarnPct      int    `json:"warn_pct"`
	Enabled      bool   `json:"enabled"`
	UpdatedAt    string `json:"updated_at"`
}

type BudgetUpsertRequest struct {
	Scope        string `json:"scope"`
	CategoryID   string `json:"category_id"`
	Month        string `json:"month"`
	Currency     string `json:"currency"`
	RolloverMode string `json:"rollover_mode"`
	LimitMinor   int64  `json:"limit_minor"`
	WarnPct      int    `json:"warn_pct"`
	Enabled      *bool  `json:"enabled,omitempty"`
}

type CopyMonthBudgetsRequest struct {
	FromMonth string `json:"from_month"`
	ToMonth   string `json:"to_month"`
	Overwrite bool   `json:"overwrite"`
}

type CopyMonthBudgetsResult struct {
	FromMonth    string       `json:"from_month"`
	ToMonth      string       `json:"to_month"`
	CopiedCount  int          `json:"copied_count"`
	SkippedCount int          `json:"skipped_count"`
	Items        []BudgetItem `json:"items"`
}

type BudgetProgress struct {
	BudgetID            string `json:"budget_id"`
	Scope               string `json:"scope"`
	CategoryID          string `json:"category_id"`
	CategoryName        string `json:"category_name"`
	Month               string `json:"month"`
	Currency            string `json:"currency"`
	RolloverMode        string `json:"rollover_mode"`
	LimitMinor          int64  `json:"limit_minor"`
	CarryoverMinor      int64  `json:"carryover_minor"`
	EffectiveLimitMinor int64  `json:"effective_limit_minor"`
	SpentMinor          int64  `json:"spent_minor"`
	RemainingMinor      int64  `json:"remaining_minor"`
	DailyRemainingMinor int64  `json:"daily_remaining_minor"`
	UsageBp             int    `json:"usage_bp"`
	WarnPct             int    `json:"warn_pct"`
	Status              string `json:"status"`
	Enabled             bool   `json:"enabled"`
}

type BudgetStatusReport struct {
	Month            string           `json:"month"`
	DaysInMonth      int              `json:"days_in_month"`
	DaysElapsed      int              `json:"days_elapsed"`
	DaysRemaining    int              `json:"days_remaining"`
	EstimatedFXCount int              `json:"estimated_fx_count"`
	Overall          *BudgetProgress  `json:"overall"`
	Categories       []BudgetProgress `json:"categories"`
	ExceededCount    int              `json:"exceeded_count"`
	WarningCount     int              `json:"warning_count"`
}

const budgetColumns = `budget_id, scope, category_id, month, limit_minor, warn_pct, enabled, updated_at, currency, rollover_mode`

func scanBudget(row interface{ Scan(...any) error }) (BudgetItem, error) {
	var b BudgetItem
	err := row.Scan(&b.BudgetID, &b.Scope, &b.CategoryID, &b.Month, &b.LimitMinor, &b.WarnPct, &b.Enabled, &b.UpdatedAt, &b.Currency, &b.RolloverMode)
	return b, err
}

// ListBudgets includes disabled rows so their settings can be inspected and re-enabled.
func (a *App) ListBudgets(ctx context.Context) ([]BudgetItem, error) {
	if err := a.requireStore(); err != nil {
		return []BudgetItem{}, err
	}
	var items []BudgetItem
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		items, err = listBudgetsTx(ctx, tx)
		return err
	})
	if err != nil {
		return []BudgetItem{}, MapError(err)
	}
	return items, nil
}

func listBudgetsTx(ctx context.Context, tx *sql.Tx) ([]BudgetItem, error) {
	rows, err := tx.QueryContext(ctx, `SELECT `+budgetColumns+` FROM category_budgets ORDER BY scope DESC, category_id, month`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []BudgetItem{}
	for rows.Next() {
		b, err := scanBudget(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, b)
	}
	return items, rows.Err()
}

func parseBudgetMonth(month, field string) (time.Time, error) {
	start, err := time.ParseInLocation("2006-01", month, model.Shanghai)
	if err != nil {
		return time.Time{}, NewError(CodeInvalidArgument, false, "月份必须为 YYYY-MM").WithDetail("field", field)
	}
	return start, nil
}

func (a *App) UpsertBudget(ctx context.Context, req BudgetUpsertRequest) (BudgetItem, error) {
	if err := a.requireStore(); err != nil {
		return BudgetItem{}, err
	}
	if req.Scope != "overall" && req.Scope != "category" {
		return BudgetItem{}, NewError(CodeInvalidArgument, false, "预算范围必须为 overall 或 category")
	}
	if req.Scope == "category" && req.CategoryID == "" || req.Scope == "overall" && req.CategoryID != "" {
		return BudgetItem{}, NewError(CodeInvalidArgument, false, "分类预算需要分类 ID，总预算的分类 ID 必须为空")
	}
	if req.Month != "default" {
		if _, err := parseBudgetMonth(req.Month, "month"); err != nil {
			return BudgetItem{}, err
		}
	}
	if req.LimitMinor <= 0 {
		return BudgetItem{}, NewError(CodeInvalidArgument, false, "预算限额必须为正整数").WithDetail("field", "limit_minor")
	}
	if req.Currency != "" {
		var err error
		req.Currency, err = validateSupportedCurrency("currency", req.Currency)
		if err != nil {
			return BudgetItem{}, err
		}
	}
	if req.RolloverMode != "" && req.RolloverMode != "none" && req.RolloverMode != "carry_surplus" {
		return BudgetItem{}, NewError(CodeInvalidArgument, false, "预算结转模式须为 none 或 carry_surplus").WithDetail("field", "rollover_mode")
	}
	if req.WarnPct == 0 {
		req.WarnPct = 80
	}
	if req.WarnPct < 1 || req.WarnPct > 100 {
		return BudgetItem{}, NewError(CodeInvalidArgument, false, "预算提醒阈值须在 1 到 100 之间").WithDetail("field", "warn_pct")
	}
	var saved BudgetItem
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		var err error
		saved, err = a.upsertBudgetTx(ctx, tx, req)
		return err
	})
	if err != nil {
		return BudgetItem{}, MapError(err)
	}
	return saved, nil
}

func (a *App) upsertBudgetTx(ctx context.Context, tx *sql.Tx, req BudgetUpsertRequest) (BudgetItem, error) {
	if req.Scope == "category" {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id=?)`, req.CategoryID).Scan(&exists); err != nil {
			return BudgetItem{}, err
		}
		if !exists {
			return BudgetItem{}, NewError(CodeNotFound, false, "找不到指定分类").WithDetail("category_id", req.CategoryID)
		}
	}
	before, err := scanBudget(tx.QueryRowContext(ctx, `SELECT `+budgetColumns+` FROM category_budgets WHERE scope=? AND category_id=? AND month=?`, req.Scope, req.CategoryID, req.Month))
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return BudgetItem{}, err
	}
	saved := before
	if saved.BudgetID == "" {
		saved.BudgetID = "bdg_" + model.NewRequestID()
		saved.Enabled = true
		saved.Currency, saved.RolloverMode = "CNY", "none"
	}
	// Older clients omit the new fields when editing a budget.
	if req.Currency != "" {
		saved.Currency = req.Currency
	}
	if req.RolloverMode != "" {
		saved.RolloverMode = req.RolloverMode
	}
	if req.Enabled != nil {
		saved.Enabled = *req.Enabled
	}
	saved.Scope, saved.CategoryID, saved.Month = req.Scope, req.CategoryID, req.Month
	saved.LimitMinor, saved.WarnPct = req.LimitMinor, req.WarnPct
	saved.UpdatedAt = a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO category_budgets (`+budgetColumns+`) VALUES(?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(scope, category_id, month) DO UPDATE SET
			limit_minor=excluded.limit_minor, warn_pct=excluded.warn_pct,
			enabled=excluded.enabled, updated_at=excluded.updated_at,
			currency=excluded.currency, rollover_mode=excluded.rollover_mode`,
		saved.BudgetID, saved.Scope, saved.CategoryID, saved.Month, saved.LimitMinor, saved.WarnPct, saved.Enabled, saved.UpdatedAt, saved.Currency, saved.RolloverMode)
	if err != nil {
		return BudgetItem{}, err
	}
	if err := a.recordBudgetChange(ctx, tx, "budget.upsert", before, saved); err != nil {
		return BudgetItem{}, err
	}
	return saved, nil
}

// CopyMonthBudgets copies the enabled source settings and records each change in one transaction.
func (a *App) CopyMonthBudgets(ctx context.Context, req CopyMonthBudgetsRequest) (CopyMonthBudgetsResult, error) {
	if _, err := parseBudgetMonth(req.FromMonth, "from_month"); err != nil {
		return CopyMonthBudgetsResult{}, err
	}
	if _, err := parseBudgetMonth(req.ToMonth, "to_month"); err != nil {
		return CopyMonthBudgetsResult{}, err
	}
	if req.FromMonth == req.ToMonth {
		return CopyMonthBudgetsResult{}, NewError(CodeInvalidArgument, false, "目标月份须与来源月份不同").WithDetail("field", "to_month")
	}
	if err := a.requireStore(); err != nil {
		return CopyMonthBudgetsResult{}, err
	}

	result := CopyMonthBudgetsResult{FromMonth: req.FromMonth, ToMonth: req.ToMonth, Items: []BudgetItem{}}
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		items, err := listBudgetsTx(ctx, tx)
		if err != nil {
			return err
		}
		type key struct{ scope, categoryID string }
		sourceOverrides := make(map[key]bool)
		targets := make(map[key]bool)
		for _, b := range items {
			k := key{b.Scope, b.CategoryID}
			switch b.Month {
			case req.FromMonth:
				sourceOverrides[k] = b.Enabled
			case req.ToMonth:
				targets[k] = b.Enabled
			}
		}
		for _, b := range items {
			k := key{b.Scope, b.CategoryID}
			useDefault := b.Month == "default" && !sourceOverrides[k]
			if !b.Enabled || (b.Month != req.FromMonth && !useDefault) {
				continue
			}
			if targets[k] && !req.Overwrite {
				result.SkippedCount++
				continue
			}
			saved, err := a.upsertBudgetTx(ctx, tx, BudgetUpsertRequest{
				Scope: b.Scope, CategoryID: b.CategoryID, Month: req.ToMonth,
				LimitMinor: b.LimitMinor, WarnPct: b.WarnPct, Enabled: &b.Enabled,
				Currency: b.Currency, RolloverMode: b.RolloverMode,
			})
			if err != nil {
				return err
			}
			result.Items = append(result.Items, saved)
		}
		return nil
	})
	if err != nil {
		return CopyMonthBudgetsResult{}, MapError(err)
	}
	result.CopiedCount = len(result.Items)
	return result, nil
}

// DeleteBudget disables the budget in place, preserving its identity and audit history.
func (a *App) DeleteBudget(ctx context.Context, budgetID string) error {
	if err := a.requireStore(); err != nil {
		return err
	}
	if !strings.HasPrefix(budgetID, "bdg_") || len(budgetID) == 4 {
		return NewError(CodeInvalidArgument, false, "预算 ID 无效")
	}
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		before, err := scanBudget(tx.QueryRowContext(ctx, `SELECT `+budgetColumns+` FROM category_budgets WHERE budget_id=?`, budgetID))
		if err != nil {
			return err
		}
		after := before
		after.Enabled = false
		after.UpdatedAt = a.now().In(model.Shanghai).Format(time.RFC3339Nano)
		if _, err := tx.ExecContext(ctx, `UPDATE category_budgets SET enabled=0, updated_at=? WHERE budget_id=?`, after.UpdatedAt, budgetID); err != nil {
			return err
		}
		return a.recordBudgetChange(ctx, tx, "budget.disable", before, after)
	})
	if err != nil {
		return MapError(err)
	}
	return nil
}

// Commit the audit event and changelog alongside the budget, as for other app writes.
func (a *App) recordBudgetChange(ctx context.Context, tx *sql.Tx, action string, before, after BudgetItem) error {
	actor, err := a.resolveActor(WriteRequest{})
	if err != nil {
		return err
	}
	key := defaultIdempotencyKey(action, "")
	beforeHash, op, rev := "", "create", 1
	if before.BudgetID != "" {
		beforeHash, op = HashSnapshot(before), "update"
		prevRev, _, err := entityRevisionAndUpdated(ctx, tx, "budget", after.BudgetID)
		if err != nil {
			return err
		}
		rev = prevRev + 1
	}
	audit, err := a.auditWriter.Append(ctx, tx, AuditRecord{
		Action: action, ActorID: actor.ID, ActorType: actor.Type, Entrypoint: actor.Entrypoint,
		ResourceRefs: []string{"budget:" + after.BudgetID}, PermissionUsed: "C", IdempotencyKey: key,
		BeforeHash: beforeHash, AfterHash: HashSnapshot(after), OccurredAt: after.UpdatedAt,
	})
	if err != nil {
		return err
	}
	_, _, err = appendChangelog(ctx, tx, "budget", after.BudgetID, op, rev, after, audit.AuditID, key, actor, after.UpdatedAt)
	return err
}

// NewBudgetStatusReport builds an empty calendar for the selected month. The
// current Shanghai business day counts toward days elapsed.
func NewBudgetStatusReport(month string, asOf time.Time) (BudgetStatusReport, error) {
	start, err := parseBudgetMonth(month, "month")
	if err != nil {
		return BudgetStatusReport{Month: month, Categories: []BudgetProgress{}}, err
	}
	return budgetCalendar(start, asOf), nil
}

func budgetCalendar(start, asOf time.Time) BudgetStatusReport {
	month := start.Format("2006-01")
	report := BudgetStatusReport{Month: month, Categories: []BudgetProgress{}}
	report.DaysInMonth = start.AddDate(0, 1, -1).Day()
	today := asOf.In(model.Shanghai)
	switch currentMonth := today.Format("2006-01"); {
	case currentMonth == month:
		report.DaysElapsed = today.Day()
	case currentMonth > month:
		report.DaysElapsed = report.DaysInMonth
	}
	report.DaysRemaining = report.DaysInMonth - report.DaysElapsed
	return report
}

// BudgetStatus reads both calendar months, their effective limits, and the FX
// rates for all required budget currencies in the same SQLite snapshot.
func (a *App) BudgetStatus(ctx context.Context, month string) (BudgetStatusReport, error) {
	if err := a.requireStore(); err != nil {
		return BudgetStatusReport{Categories: []BudgetProgress{}}, err
	}
	start, err := parseBudgetMonth(month, "month")
	if err != nil {
		return BudgetStatusReport{Month: month, Categories: []BudgetProgress{}}, err
	}
	asOf := a.now()
	report := budgetCalendar(start, asOf)
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		previous := start.AddDate(0, -1, 0)
		rules, err := budgetRulesTx(ctx, tx, month, previous.Format("2006-01"))
		if err != nil {
			return err
		}
		currentTotals, priorTotals := budgetTotals{}, budgetTotals{}
		for _, b := range rules {
			currentTotals.include(b.Currency, b.CategoryID)
			if b.priorLimitMinor > 0 {
				priorTotals.include(b.priorCurrency, b.CategoryID)
			}
		}
		// The legacy CNY report counts estimated FX across the whole month,
		// including months with no enabled limits.
		if len(rules) == 0 || currentTotals["CNY"] != nil {
			currentTotals.include("CNY", "")
		}
		report.EstimatedFXCount, err = currentTotals.load(ctx, tx, start, asOf)
		if err != nil {
			return err
		}
		if _, err := priorTotals.load(ctx, tx, previous, asOf); err != nil {
			return err
		}
		for _, rule := range rules {
			b := rule.BudgetProgress
			b.CarryoverMinor, err = rule.carryoverMinorTx(ctx, tx, priorTotals, min(start.UnixMilli()-1, asOf.UnixMilli()))
			if err != nil {
				return err
			}
			if err := b.setSpending(currentTotals[b.Currency][b.CategoryID], report.DaysRemaining); err != nil {
				return err
			}
			switch b.Status {
			case "exceeded":
				report.ExceededCount++
			case "warning":
				report.WarningCount++
			}
			if b.Scope == "overall" {
				report.Overall = &b
			} else {
				report.Categories = append(report.Categories, b)
			}
		}
		return nil
	})
	if err != nil {
		return BudgetStatusReport{Categories: []BudgetProgress{}}, MapError(err)
	}
	return report, nil
}

type monthlyBudgetRule struct {
	BudgetProgress
	priorLimitMinor int64
	priorCurrency   string
}

func (r monthlyBudgetRule) carryoverMinorTx(ctx context.Context, tx *sql.Tx, totals budgetTotals, cutoffMS int64) (int64, error) {
	if r.priorLimitMinor == 0 {
		return 0, nil
	}
	surplus := big.NewInt(r.priorLimitMinor)
	surplus.Sub(surplus, totals[r.priorCurrency][r.CategoryID])
	if surplus.Sign() <= 0 {
		return 0, nil
	}
	if !surplus.IsInt64() {
		return 0, NewError(model.CodeAmountOverflow, false, "预算结转超出可表示范围")
	}
	return convertReportMinorAtTx(ctx, tx, surplus.Int64(), r.priorCurrency, r.Currency, cutoffMS)
}

func budgetRulesTx(ctx context.Context, tx *sql.Tx, month, previous string) ([]monthlyBudgetRule, error) {
	// A disabled monthly override shadows its recurring default in either month.
	rows, err := tx.QueryContext(ctx, `
		SELECT b.budget_id,b.scope,b.category_id,COALESCE(c.name,b.category_id),b.limit_minor,b.warn_pct,
		       b.currency,b.rollover_mode,COALESCE(p.limit_minor,0),COALESCE(p.currency,'')
		FROM category_budgets b LEFT JOIN category c ON c.category_id=b.category_id
		LEFT JOIN category_budgets p ON b.rollover_mode='carry_surplus' AND p.enabled=1 AND p.budget_id=(
			SELECT m.budget_id FROM category_budgets m WHERE m.scope=b.scope AND m.category_id=b.category_id
			AND m.month IN (?2,'default') ORDER BY (m.month='default') LIMIT 1)
		WHERE b.enabled=1 AND (b.month=?1 OR (b.month='default' AND NOT EXISTS (
			SELECT 1 FROM category_budgets m WHERE m.scope=b.scope AND m.category_id=b.category_id AND m.month=?1
		))) ORDER BY b.scope DESC,b.category_id`, month, previous)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var rules []monthlyBudgetRule
	for rows.Next() {
		var b monthlyBudgetRule
		b.Month, b.Enabled = month, true
		if err := rows.Scan(&b.BudgetID, &b.Scope, &b.CategoryID, &b.CategoryName, &b.LimitMinor, &b.WarnPct,
			&b.Currency, &b.RolloverMode, &b.priorLimitMinor, &b.priorCurrency); err != nil {
			return nil, err
		}
		rules = append(rules, b)
	}
	return rules, rows.Err()
}

// Totals by reporting currency and category. The empty category is the overall limit.
type budgetTotals map[string]map[string]*big.Int

func (totals budgetTotals) include(currency, category string) {
	if totals[currency] == nil {
		totals[currency] = make(map[string]*big.Int)
	}
	totals[currency][category] = new(big.Int)
}

func (totals budgetTotals) load(ctx context.Context, tx *sql.Tx, start, asOf time.Time) (int, error) {
	firstDate := start.Format(time.DateOnly)
	lastDate := start.AddDate(0, 1, -1).Format(time.DateOnly)
	estimated := 0
	for currency, sums := range totals {
		err := store.VisitBudgetExpensesInCurrencyTx(ctx, tx, firstDate, lastDate, asOf.UnixMilli(), currency, func(e store.BudgetExpense) error {
			overall, category := sums[""], sums[e.CategoryID]
			if overall == nil && category == nil {
				return nil
			}
			amount := e.AmountMinor
			if e.Currency != currency {
				if e.RateDen == 0 {
					return NewError(CodeCurrencyMixed, false, fmt.Sprintf("预算支出缺少 %s 到 %s 的汇率", e.Currency, currency))
				}
				var err error
				amount, err = convertReportMinor(amount, e.Currency, currency, e.RateNum, e.RateDen)
				if err != nil {
					return err
				}
			}
			if e.Estimated {
				estimated++
			}
			signed := big.NewInt(amount)
			if overall != nil {
				overall.Add(overall, signed)
			}
			if e.CategoryID != "" && category != nil {
				category.Add(category, signed)
			}
			return nil
		})
		if err != nil {
			return 0, err
		}
	}
	return estimated, nil
}

// Use the same direct dated snapshot and CNY default precedence as ledger spending.
func convertReportMinorAtTx(ctx context.Context, tx *sql.Tx, amountMinor int64, from, to string, cutoffMS int64) (int64, error) {
	if from == to {
		return amountMinor, nil
	}
	snap, err := store.FindLatestFXSnapshotTx(ctx, tx, from, to, cutoffMS)
	if err != nil {
		return 0, err
	}
	if snap != nil {
		return convertReportMinor(amountMinor, from, to, snap.RateNum, snap.RateDen)
	}
	if to == "CNY" {
		def, err := store.FindEnabledDefaultFXRateTx(ctx, tx, from)
		if err != nil {
			return 0, err
		}
		if def != nil {
			return convertReportMinor(amountMinor, from, to, def.RateNum, def.RateDen)
		}
	}
	return 0, NewError(CodeCurrencyMixed, false, fmt.Sprintf("缺少 %s 到 %s 的折算汇率", from, to))
}

func convertReportMinor(amountMinor int64, from, to string, num, den int64) (int64, error) {
	amount, err := model.ConvertMinor(amountMinor, from, to, num, den)
	var fx *model.FXError
	if errors.As(err, &fx) {
		return 0, NewError(fx.Code, false, fx.Message)
	}
	return amount, err
}

func (b *BudgetProgress) setSpending(spent *big.Int, daysRemaining int) error {
	var err error
	b.EffectiveLimitMinor, err = checkedAddInt64(b.LimitMinor, b.CarryoverMinor)
	if err != nil {
		return err
	}
	limit := big.NewInt(b.EffectiveLimitMinor)
	remaining := new(big.Int).Sub(limit, spent)
	usage := new(big.Int).Mul(spent, big.NewInt(10000))
	usage.Quo(usage, limit)
	if !spent.IsInt64() || !remaining.IsInt64() || !usage.IsInt64() || int64(int(usage.Int64())) != usage.Int64() {
		return NewError(model.CodeAmountOverflow, false, "预算进度超出可表示范围")
	}
	b.SpentMinor, b.RemainingMinor, b.UsageBp = spent.Int64(), remaining.Int64(), int(usage.Int64())
	b.DailyRemainingMinor = max(0, b.RemainingMinor) / int64(max(1, daysRemaining))
	switch {
	case b.SpentMinor > b.EffectiveLimitMinor:
		b.Status = "exceeded"
	case b.UsageBp >= b.WarnPct*100:
		b.Status = "warning"
	default:
		b.Status = "ok"
	}
	return nil
}
