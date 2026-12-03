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
	BudgetID   string `json:"budget_id"`
	Scope      string `json:"scope"`
	CategoryID string `json:"category_id"`
	Month      string `json:"month"`
	LimitMinor int64  `json:"limit_minor"`
	WarnPct    int    `json:"warn_pct"`
	Enabled    bool   `json:"enabled"`
	UpdatedAt  string `json:"updated_at"`
}

type BudgetUpsertRequest struct {
	Scope      string `json:"scope"`
	CategoryID string `json:"category_id"`
	Month      string `json:"month"`
	LimitMinor int64  `json:"limit_minor"`
	WarnPct    int    `json:"warn_pct"`
	Enabled    *bool  `json:"enabled,omitempty"`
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
	LimitMinor          int64  `json:"limit_minor"`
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

const budgetColumns = `budget_id, scope, category_id, month, limit_minor, warn_pct, enabled, updated_at`

func scanBudget(row interface{ Scan(...any) error }) (BudgetItem, error) {
	var b BudgetItem
	err := row.Scan(&b.BudgetID, &b.Scope, &b.CategoryID, &b.Month, &b.LimitMinor, &b.WarnPct, &b.Enabled, &b.UpdatedAt)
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
	}
	if req.Enabled != nil {
		saved.Enabled = *req.Enabled
	}
	saved.Scope, saved.CategoryID, saved.Month = req.Scope, req.CategoryID, req.Month
	saved.LimitMinor, saved.WarnPct = req.LimitMinor, req.WarnPct
	saved.UpdatedAt = a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	_, err = tx.ExecContext(ctx, `
		INSERT INTO category_budgets (`+budgetColumns+`) VALUES(?,?,?,?,?,?,?,?)
		ON CONFLICT(scope, category_id, month) DO UPDATE SET
			limit_minor=excluded.limit_minor, warn_pct=excluded.warn_pct,
			enabled=excluded.enabled, updated_at=excluded.updated_at`,
		saved.BudgetID, saved.Scope, saved.CategoryID, saved.Month, saved.LimitMinor, saved.WarnPct, saved.Enabled, saved.UpdatedAt)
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
	report := BudgetStatusReport{Month: month, Categories: []BudgetProgress{}}
	start, err := parseBudgetMonth(month, "month")
	if err != nil {
		return report, err
	}
	report.DaysInMonth = start.AddDate(0, 1, -1).Day()
	today := asOf.In(model.Shanghai)
	switch currentMonth := today.Format("2006-01"); {
	case currentMonth == month:
		report.DaysElapsed = today.Day()
	case currentMonth > month:
		report.DaysElapsed = report.DaysInMonth
	}
	report.DaysRemaining = report.DaysInMonth - report.DaysElapsed
	return report, nil
}

// BudgetStatus prices each confirmed expense/refund once, sharing the same
// SQLite snapshot across rates, ledger entries, category names, and limits.
func (a *App) BudgetStatus(ctx context.Context, month string) (BudgetStatusReport, error) {
	if err := a.requireStore(); err != nil {
		return BudgetStatusReport{Categories: []BudgetProgress{}}, err
	}
	asOf := a.now()
	report, err := NewBudgetStatusReport(month, asOf)
	if err != nil {
		return report, err
	}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var total big.Int
		byCategory := make(map[string]*big.Int)
		lastDate := fmt.Sprintf("%s-%02d", month, report.DaysInMonth)
		err := store.VisitBudgetExpensesTx(ctx, tx, month+"-01", lastDate, asOf.UnixMilli(), func(e store.BudgetExpense) error {
			amount, err := budgetExpenseCNYMinor(e)
			if err != nil {
				return err
			}
			if e.Estimated {
				report.EstimatedFXCount++
			}
			signed := big.NewInt(amount)
			total.Add(&total, signed)
			sum := byCategory[e.CategoryID]
			if sum == nil {
				sum = new(big.Int)
				byCategory[e.CategoryID] = sum
			}
			sum.Add(sum, signed)
			return nil
		})
		if err != nil {
			return err
		}
		// A disabled month-specific row also shadows its recurring default.
		rows, err := tx.QueryContext(ctx, `
			SELECT b.budget_id, b.scope, b.category_id, COALESCE(c.name, b.category_id), b.limit_minor, b.warn_pct
			FROM category_budgets b LEFT JOIN category c ON c.category_id=b.category_id
			WHERE b.enabled=1 AND (b.month=? OR (b.month='default' AND NOT EXISTS (
				SELECT 1 FROM category_budgets m WHERE m.scope=b.scope AND m.category_id=b.category_id AND m.month=?
			))) ORDER BY b.scope DESC, b.category_id`, month, month)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			b := BudgetProgress{Month: month, Enabled: true}
			if err := rows.Scan(&b.BudgetID, &b.Scope, &b.CategoryID, &b.CategoryName, &b.LimitMinor, &b.WarnPct); err != nil {
				return err
			}
			spent := byCategory[b.CategoryID]
			if b.Scope == "overall" {
				spent = &total
			}
			if err := b.setSpending(spent, report.DaysRemaining); err != nil {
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
		return rows.Err()
	})
	if err != nil {
		return BudgetStatusReport{Categories: []BudgetProgress{}}, MapError(err)
	}
	return report, nil
}

func budgetExpenseCNYMinor(e store.BudgetExpense) (int64, error) {
	if e.Currency == "CNY" {
		return e.AmountMinor, nil
	}
	if e.RateDen == 0 {
		return 0, NewError(CodeCurrencyMixed, false, "缺少折算预算支出所需的人民币汇率").WithDetail("currency", e.Currency)
	}
	amount, err := model.ConvertMinor(e.AmountMinor, e.Currency, "CNY", e.RateNum, e.RateDen)
	var fx *model.FXError
	if errors.As(err, &fx) {
		return 0, NewError(fx.Code, false, fx.Message)
	}
	return amount, err
}

func (b *BudgetProgress) setSpending(spent *big.Int, daysRemaining int) error {
	if spent == nil {
		spent = new(big.Int)
	}
	limit := big.NewInt(b.LimitMinor)
	remaining := new(big.Int).Sub(limit, spent)
	usage := new(big.Int).Mul(spent, big.NewInt(10000))
	usage.Quo(usage, limit)
	if !spent.IsInt64() || !remaining.IsInt64() || !usage.IsInt64() || int64(int(usage.Int64())) != usage.Int64() {
		return NewError(model.CodeAmountOverflow, false, "预算进度超出可表示范围")
	}
	b.SpentMinor, b.RemainingMinor, b.UsageBp = spent.Int64(), remaining.Int64(), int(usage.Int64())
	b.DailyRemainingMinor = max(0, b.RemainingMinor) / int64(max(1, daysRemaining))
	switch {
	case b.SpentMinor > b.LimitMinor:
		b.Status = "exceeded"
	case b.UsageBp >= b.WarnPct*100:
		b.Status = "warning"
	default:
		b.Status = "ok"
	}
	return nil
}
