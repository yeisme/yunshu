package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

const (
	ActionGoalBaselineUpdate = "goal.baseline.update"
	ActionGoalBaselineClear  = "goal.baseline.clear"
)

// PlanningBaseline stores the user's optional manual monthly cashflow baseline
// used by the live goals planning engine when observed ledger income is absent
// or explicitly overridden.
type PlanningBaseline struct {
	BaselineID              string `json:"baseline_id"`
	MonthlyIncomeMinor      *int64 `json:"monthly_income_minor"`
	MonthlyExpenseMinor     *int64 `json:"monthly_expense_minor"`
	MonthlyDebtServiceMinor *int64 `json:"monthly_debt_service_minor"`
	Currency                string `json:"currency"`
	Note                    string `json:"note"`
	UpdatedAt               string `json:"updated_at"`
}

// SavePlanningBaselineRequest upserts the default manual planning cashflow baseline.
type SavePlanningBaselineRequest struct {
	IdempotencyKey          string `json:"idempotency_key,omitempty"`
	ActorType               string `json:"actor_type,omitempty"`
	ActorID                 string `json:"actor_id,omitempty"`
	Entrypoint              string `json:"entrypoint,omitempty"`
	TraceID                 string `json:"trace_id,omitempty"`
	MonthlyIncomeMinor      *int64 `json:"monthly_income_minor"`
	MonthlyExpenseMinor     *int64 `json:"monthly_expense_minor"`
	MonthlyDebtServiceMinor *int64 `json:"monthly_debt_service_minor"`
	Currency                string `json:"currency,omitempty"`
	Note                    string `json:"note,omitempty"`
}

func loadPlanningBaselineTx(ctx context.Context, tx *sql.Tx) (PlanningBaseline, bool, error) {
	var b PlanningBaseline
	var inc, exp, debt sql.NullInt64
	err := tx.QueryRowContext(ctx, `
		SELECT baseline_id, monthly_income_minor, monthly_expense_minor,
		       monthly_debt_service_minor, currency, note, updated_at
		FROM planning_baseline
		WHERE baseline_id = 'default'`,
	).Scan(&b.BaselineID, &inc, &exp, &debt, &b.Currency, &b.Note, &b.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) || !inc.Valid {
		return PlanningBaseline{Currency: "CNY"}, false, nil
	}
	if err != nil {
		return PlanningBaseline{}, false, err
	}
	v := inc.Int64
	b.MonthlyIncomeMinor = &v
	if exp.Valid {
		v := exp.Int64
		b.MonthlyExpenseMinor = &v
	}
	if debt.Valid {
		v := debt.Int64
		b.MonthlyDebtServiceMinor = &v
	}
	return b, true, nil
}

// GetPlanningBaseline returns the persisted manual planning baseline, or an
// empty PlanningBaseline (BaselineID == "") when none is saved.
func (a *App) GetPlanningBaseline(ctx context.Context) (PlanningBaseline, error) {
	if err := a.requireStore(); err != nil {
		return PlanningBaseline{}, err
	}
	out := PlanningBaseline{Currency: "CNY"}
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		b, found, err := loadPlanningBaselineTx(ctx, tx)
		if err != nil {
			return err
		}
		if found {
			out = b
		}
		return nil
	})
	if err != nil {
		return PlanningBaseline{}, MapError(err)
	}
	return out, nil
}

// SavePlanningBaseline validates and upserts the default manual planning cashflow
// baseline alongside an immutable audit event and changelog entry.
func (a *App) SavePlanningBaseline(ctx context.Context, req SavePlanningBaselineRequest) (PlanningBaseline, error) {
	if err := a.requireStore(); err != nil {
		return PlanningBaseline{}, err
	}
	if req.MonthlyIncomeMinor == nil || *req.MonthlyIncomeMinor <= 0 {
		return PlanningBaseline{}, NewError(CodeInvalidArgument, false, "月收入基线 monthly_income_minor 必须大于 0").WithDetail("field", "monthly_income_minor")
	}
	if req.MonthlyExpenseMinor != nil && *req.MonthlyExpenseMinor < 0 {
		return PlanningBaseline{}, NewError(CodeInvalidArgument, false, "月支出基线 monthly_expense_minor 不能为负数").WithDetail("field", "monthly_expense_minor")
	}
	if req.MonthlyDebtServiceMinor != nil && *req.MonthlyDebtServiceMinor < 0 {
		return PlanningBaseline{}, NewError(CodeInvalidArgument, false, "月供基线 monthly_debt_service_minor 不能为负数").WithDetail("field", "monthly_debt_service_minor")
	}
	currency := strings.ToUpper(strings.TrimSpace(req.Currency))
	if currency == "" {
		currency = a.config.DefaultCurrency
	}
	if !validCurrency(currency) {
		return PlanningBaseline{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", currency)).WithDetail("field", "currency")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, normalizeBalanceEntrypoint(req.Entrypoint), req.TraceID)
	if err != nil {
		return PlanningBaseline{}, err
	}
	key := defaultIdempotencyKey("goal-baseline-update", req.IdempotencyKey)
	note := strings.TrimSpace(req.Note)
	inc := *req.MonthlyIncomeMinor
	var expPtr, debtPtr *int64
	if req.MonthlyExpenseMinor != nil {
		v := *req.MonthlyExpenseMinor
		expPtr = &v
	}
	if req.MonthlyDebtServiceMinor != nil {
		v := *req.MonthlyDebtServiceMinor
		debtPtr = &v
	}

	inputHash := HashSnapshot(struct {
		Action                  string `json:"action"`
		ActorType               string `json:"actor_type"`
		ActorID                 string `json:"actor_id"`
		Entrypoint              string `json:"entrypoint"`
		MonthlyIncomeMinor      *int64 `json:"monthly_income_minor"`
		MonthlyExpenseMinor     *int64 `json:"monthly_expense_minor"`
		MonthlyDebtServiceMinor *int64 `json:"monthly_debt_service_minor"`
		Currency                string `json:"currency"`
		Note                    string `json:"note"`
	}{
		Action:                  ActionGoalBaselineUpdate,
		ActorType:               actor.Type,
		ActorID:                 actor.ID,
		Entrypoint:              actor.Entrypoint,
		MonthlyIncomeMinor:      &inc,
		MonthlyExpenseMinor:     expPtr,
		MonthlyDebtServiceMinor: debtPtr,
		Currency:                currency,
		Note:                    note,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var saved PlanningBaseline
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if req.IdempotencyKey != "" {
			if prev, hit, err := lookupIdempotency[PlanningBaseline](ctx, tx, ActionGoalBaselineUpdate, key, inputHash); err != nil {
				return err
			} else if hit {
				saved = prev
				return nil
			}
		}

		before, existed, err := loadPlanningBaselineTx(ctx, tx)
		if err != nil {
			return err
		}
		var beforeHash string
		if existed {
			beforeHash = HashSnapshot(before)
		}

		saved = PlanningBaseline{
			BaselineID:              "default",
			MonthlyIncomeMinor:      &inc,
			MonthlyExpenseMinor:     expPtr,
			MonthlyDebtServiceMinor: debtPtr,
			Currency:                currency,
			Note:                    note,
			UpdatedAt:               nowStr,
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO planning_baseline(
				baseline_id, monthly_income_minor, monthly_expense_minor,
				monthly_debt_service_minor, currency, note, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(baseline_id) DO UPDATE SET
				monthly_income_minor = excluded.monthly_income_minor,
				monthly_expense_minor = excluded.monthly_expense_minor,
				monthly_debt_service_minor = excluded.monthly_debt_service_minor,
				currency = excluded.currency,
				note = excluded.note,
				updated_at = excluded.updated_at`,
			saved.BaselineID, inc, nullableInt64(expPtr), nullableInt64(debtPtr),
			saved.Currency, saved.Note, saved.UpdatedAt,
		); err != nil {
			return err
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionGoalBaselineUpdate,
			PermissionUsed: "C",
			ResourceRefs:   []string{"planning_baseline:default"},
			IdempotencyKey: key,
			BeforeHash:     beforeHash,
			AfterHash:      HashSnapshot(saved),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		rev, prevUpdatedAt, err := entityRevisionAndUpdated(ctx, tx, "planning_baseline", "default")
		if err != nil {
			return err
		}
		op := "create"
		nextRev := 1
		if prevUpdatedAt != nil {
			op = "update"
			nextRev = rev + 1
		}
		payload := struct {
			Before *PlanningBaseline `json:"before,omitempty"`
			After  PlanningBaseline  `json:"after"`
		}{After: saved}
		if existed {
			payload.Before = &before
		}
		if _, _, err := appendChangelog(ctx, tx, "planning_baseline", "default", op, nextRev, payload, auditEntry.AuditID, key, actor, nowStr); err != nil {
			return err
		}

		return saveIdempotency(ctx, tx, ActionGoalBaselineUpdate, key, actor, inputHash, saved, nowStr)
	})
	if err != nil {
		return PlanningBaseline{}, MapError(err)
	}
	return saved, nil
}

// ClearPlanningBaseline removes the manual planning baseline row and records
// an immutable audit event so the planner reverts to observed ledger/liability facts.
func (a *App) ClearPlanningBaseline(ctx context.Context, actors ...store.AuditActor) error {
	if err := a.requireStore(); err != nil {
		return err
	}
	actor, err := a.resolveBalanceActors(actors)
	if err != nil {
		return err
	}
	key := defaultIdempotencyKey("goal-baseline-clear", "")
	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)

	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		before, existed, err := loadPlanningBaselineTx(ctx, tx)
		if err != nil {
			return err
		}
		var beforeHash string
		if existed {
			beforeHash = HashSnapshot(before)
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE planning_baseline
			SET monthly_income_minor = NULL,
			    monthly_expense_minor = NULL,
			    monthly_debt_service_minor = NULL,
			    note = '',
			    updated_at = ?
			WHERE baseline_id = 'default'`, nowStr); err != nil {
			return err
		}
		afterHash := HashSnapshot(struct {
			BaselineID string `json:"baseline_id"`
			Cleared    bool   `json:"cleared"`
		}{BaselineID: "default", Cleared: true})

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionGoalBaselineClear,
			PermissionUsed: "C",
			ResourceRefs:   []string{"planning_baseline:default"},
			IdempotencyKey: key,
			BeforeHash:     beforeHash,
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		rev, _, err := entityRevisionAndUpdated(ctx, tx, "planning_baseline", "default")
		if err != nil {
			return err
		}
		payload := struct {
			Before  *PlanningBaseline `json:"before,omitempty"`
			Cleared bool              `json:"cleared"`
		}{Cleared: true}
		if existed {
			payload.Before = &before
		}
		_, _, err = appendChangelog(ctx, tx, "planning_baseline", "default", "void", rev+1, payload, auditEntry.AuditID, key, actor, nowStr)
		return err
	})
	if err != nil {
		return MapError(err)
	}
	return nil
}

// BuildGoalsScreen constructs the live SQLite GoalsScreen projection for dataset == "real".
func (a *App) BuildGoalsScreen(ctx context.Context) (planning.GoalsScreen, error) {
	svc, err := a.BuildLivePlanningService(ctx)
	if err != nil {
		return planning.GoalsScreen{}, err
	}
	return svc.Goals()
}

type goalPlannerRow struct {
	GoalID            string
	Name              string
	Currency          string
	TargetDate        string
	FundsNeededBy     string
	FundsNeededReason *string
	TargetAmountMinor *int64
	PriorityRank      int
	Status            string
	Revision          int
	UpdatedAt         *string
}

func loadGoalPlannerRowsTx(ctx context.Context, tx *sql.Tx) ([]goalPlannerRow, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT goal_id, name, currency, target_date, funds_needed_by, funds_needed_reason,
		       target_amount_minor, priority_rank, status
		FROM goals
		WHERE status != 'cancelled'
		ORDER BY priority_rank ASC, rowid ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var goalRows []goalPlannerRow
	for rows.Next() {
		var g goalPlannerRow
		var reason sql.NullString
		var targetAmt sql.NullInt64
		if err := rows.Scan(
			&g.GoalID, &g.Name, &g.Currency, &g.TargetDate, &g.FundsNeededBy, &reason,
			&targetAmt, &g.PriorityRank, &g.Status,
		); err != nil {
			return nil, err
		}
		if reason.Valid {
			v := reason.String
			g.FundsNeededReason = &v
		}
		if targetAmt.Valid {
			v := targetAmt.Int64
			g.TargetAmountMinor = &v
		}
		goalRows = append(goalRows, g)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return goalRows, nil
}

func buildFXConverter(fxCache map[string]*model.FXRateSnapshot) func(int64, string, string) (int64, bool) {
	return buildFXConverterWithDefaults(fxCache, nil)
}

func buildFXConverterWithDefaults(
	fxCache map[string]*model.FXRateSnapshot,
	defaultCache map[string]*model.FXDefaultRate,
) func(int64, string, string) (int64, bool) {
	return func(amount int64, fromCur, toCur string) (int64, bool) {
		if fromCur == toCur || fromCur == "" || toCur == "" {
			return amount, true
		}
		if snap := fxCache[fromCur+"->"+toCur]; snap != nil {
			converted, err := model.ConvertMinor(amount, fromCur, toCur, snap.RateNum, snap.RateDen)
			if err == nil {
				return converted, true
			}
			return 0, false
		}
		if toCur == "CNY" && defaultCache != nil {
			if def := defaultCache[fromCur]; def != nil && def.Enabled {
				converted, err := model.ConvertMinor(amount, fromCur, toCur, def.RateNum, def.RateDen)
				if err == nil {
					return converted, true
				}
				return 0, false
			}
		}
		return 0, false
	}
}

func buildPlanningProfile(
	manualBaseline PlanningBaseline,
	hasManualBaseline bool,
	obsIncomeMinor, obsExpenseMinor int64,
	obsIncomeMonths, obsExpenseMonths int,
	liabRows []store.LiabilityRow,
	convertFX func(int64, string, string) (int64, bool),
) (planning.Profile, string) {
	baselineCurrency := "CNY"
	if hasManualBaseline && manualBaseline.MonthlyIncomeMinor != nil {
		if manualBaseline.Currency != "" {
			baselineCurrency = manualBaseline.Currency
		}
		var expMinor, debtMinor int64
		if manualBaseline.MonthlyExpenseMinor != nil {
			expMinor = *manualBaseline.MonthlyExpenseMinor
		}
		if manualBaseline.MonthlyDebtServiceMinor != nil {
			debtMinor = *manualBaseline.MonthlyDebtServiceMinor
		}
		expenseBasis := "未填写月支出基线，按 0 计"
		if manualBaseline.MonthlyExpenseMinor != nil {
			expenseBasis = "手动设置月支出基线"
		}
		return planning.Profile{
			IncomeMinor:       *manualBaseline.MonthlyIncomeMinor,
			ExpenseMinor:      expMinor,
			DebtServiceMinor:  debtMinor,
			SurplusMinor:      *manualBaseline.MonthlyIncomeMinor - expMinor - debtMinor,
			IncomeBasis:       "手动设置月收入基线",
			ExpenseBasis:      expenseBasis,
			BaselineSource:    "manual",
			HasManualBaseline: true,
			BaselineNote:      manualBaseline.Note,
		}, baselineCurrency
	}

	debtServiceMinor := computeObservedDebtServiceCNY(liabRows, convertFX)
	expenseBasis := "近 6 个月无已确认支出记录"
	if obsExpenseMonths > 0 {
		expenseBasis = fmt.Sprintf("近 %d 个月已确认净支出均值", obsExpenseMonths)
	}
	if obsIncomeMinor <= 0 {
		return planning.Profile{
			IncomeMinor:       0,
			ExpenseMinor:      obsExpenseMinor,
			DebtServiceMinor:  debtServiceMinor,
			SurplusMinor:      0,
			IncomeBasis:       "近 6 个月无已确认收入记录，暂无法估算月结余",
			ExpenseBasis:      expenseBasis,
			BaselineSource:    "insufficient_data",
			HasManualBaseline: false,
		}, baselineCurrency
	}
	return planning.Profile{
		IncomeMinor:       obsIncomeMinor,
		ExpenseMinor:      obsExpenseMinor,
		DebtServiceMinor:  debtServiceMinor,
		SurplusMinor:      obsIncomeMinor - obsExpenseMinor - debtServiceMinor,
		IncomeBasis:       fmt.Sprintf("近 %d 个月已确认收入均值", obsIncomeMonths),
		ExpenseBasis:      expenseBasis,
		BaselineSource:    "observed",
		HasManualBaseline: false,
	}, baselineCurrency
}

// BuildLivePlanningService builds a live *planning.Service from persisted SQLite
// goals, linked active assets, active liabilities, planning_baseline, and confirmed ledger entries.
func (a *App) BuildLivePlanningService(ctx context.Context) (*planning.Service, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	asOf := a.now().In(model.Shanghai)
	asOfStr := asOf.Format(time.RFC3339)
	endOfDay := time.Date(asOf.Year(), asOf.Month(), asOf.Day(), 23, 59, 59, 999999999, model.Shanghai)
	cutoffMS := endOfDay.UnixMilli()

	var goalRows []goalPlannerRow
	var assetRows []store.AssetRow
	var liabRows []store.LiabilityRow
	var manualBaseline PlanningBaseline
	var hasManualBaseline bool
	var obsIncomeMinor, obsExpenseMinor int64
	var obsIncomeMonths, obsExpenseMonths int
	fxCache := make(map[string]*model.FXRateSnapshot)
	defaultFXCache := make(map[string]*model.FXDefaultRate)

	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		goalRows, err = loadGoalPlannerRowsTx(ctx, tx)
		if err != nil {
			return err
		}

		for i := range goalRows {
			rev, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "goal", goalRows[i].GoalID)
			if err != nil {
				return err
			}
			goalRows[i].Revision = rev
			goalRows[i].UpdatedAt = updatedAt
		}

		assetRows, err = store.ListActiveAssetRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		liabRows, err = store.ListActiveLiabilityRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		manualBaseline, hasManualBaseline, err = loadPlanningBaselineTx(ctx, tx)
		if err != nil {
			return err
		}
		if !hasManualBaseline {
			obsIncomeMinor, obsExpenseMinor, obsIncomeMonths, obsExpenseMonths, err = loadObservedPlanningCashflowTx(ctx, tx, asOf)
			if err != nil {
				return err
			}
		}

		// Preload latest FX snapshots for any needed currency pairs.
		needPairs := make(map[[2]string]struct{})
		goalCurrencyByID := make(map[string]string, len(goalRows))
		for _, g := range goalRows {
			goalCurrencyByID[g.GoalID] = g.Currency
			if g.Currency != "CNY" {
				needPairs[[2]string{"CNY", g.Currency}] = struct{}{}
			}
		}
		for _, ast := range assetRows {
			if ast.Currency != "CNY" {
				needPairs[[2]string{ast.Currency, "CNY"}] = struct{}{}
			}
			if ast.GoalID != nil {
				if gCur, ok := goalCurrencyByID[*ast.GoalID]; ok && ast.Currency != gCur {
					needPairs[[2]string{ast.Currency, gCur}] = struct{}{}
				}
			}
		}
		for _, lia := range liabRows {
			if lia.Currency != "CNY" {
				needPairs[[2]string{lia.Currency, "CNY"}] = struct{}{}
			}
		}
		for pair := range needPairs {
			snap, err := store.FindLatestFXSnapshotTx(ctx, tx, pair[0], pair[1], cutoffMS)
			if err != nil {
				return err
			}
			fxCache[pair[0]+"->"+pair[1]] = snap
			if snap == nil && pair[1] == "CNY" {
				def, err := store.FindEnabledDefaultFXRateTx(ctx, tx, pair[0])
				if err != nil {
					return err
				}
				defaultFXCache[pair[0]] = def
			}
		}
		return nil
	})
	if err != nil {
		return nil, MapError(err)
	}

	convertFX := buildFXConverterWithDefaults(fxCache, defaultFXCache)
	profile, baselineCurrency := buildPlanningProfile(
		manualBaseline, hasManualBaseline, obsIncomeMinor, obsExpenseMinor, obsIncomeMonths, obsExpenseMonths, liabRows, convertFX,
	)

	// Group active assets by goal_id and also project into []planning.AssetValuation for Coordinate liquidMinor.
	assetsByGoal := make(map[string][]store.AssetRow)
	planningAssets := make([]planning.AssetValuation, 0, len(assetRows))
	for _, ast := range assetRows {
		if ast.GoalID != nil && strings.TrimSpace(*ast.GoalID) != "" {
			assetsByGoal[*ast.GoalID] = append(assetsByGoal[*ast.GoalID], ast)
		}
		var cnyPtr, fxNum, fxDen *int64
		if ast.MarketValueMinor != nil {
			if ast.Currency == "CNY" {
				v := *ast.MarketValueMinor
				cnyPtr = &v
			} else if snap := fxCache[ast.Currency+"->CNY"]; snap != nil {
				if v, ok := convertFX(*ast.MarketValueMinor, ast.Currency, "CNY"); ok {
					cnyPtr = &v
					num, den := snap.RateNum, snap.RateDen
					fxNum, fxDen = &num, &den
				}
			} else if def := defaultFXCache[ast.Currency]; def != nil && def.Enabled {
				if v, ok := convertFX(*ast.MarketValueMinor, ast.Currency, "CNY"); ok {
					cnyPtr = &v
					num, den := def.RateNum, def.RateDen
					fxNum, fxDen = &num, &den
				}
			}
		}
		pa := toPlanningAsset(ast, asOf, cnyPtr, fxNum, fxDen)
		if ast.Currency != "CNY" && cnyPtr == nil && ast.MarketValueMinor != nil {
			pa.ValuationStatus = "unavailable"
		}
		planningAssets = append(planningAssets, pa)
	}

	goals := []planning.Goal{}
	achieved := []planning.AchievedGoal{}

	for _, gr := range goalRows {
		linked := assetsByGoal[gr.GoalID]
		if gr.Status == "achieved" || gr.Status == "converted" {
			var amt int64
			if gr.TargetAmountMinor != nil {
				amt = *gr.TargetAmountMinor
			} else {
				for _, ast := range linked {
					if ast.MarketValueMinor != nil {
						if conv, ok := convertFX(*ast.MarketValueMinor, ast.Currency, gr.Currency); ok {
							amt += conv
						}
					}
				}
			}
			achievedAt := gr.TargetDate
			if gr.UpdatedAt != nil && len(*gr.UpdatedAt) >= 10 {
				achievedAt = (*gr.UpdatedAt)[:10]
			}
			var convAssetID string
			if len(linked) > 0 {
				convAssetID = linked[0].AssetID
			}
			var note string
			if gr.FundsNeededReason != nil {
				note = *gr.FundsNeededReason
			}
			achieved = append(achieved, planning.AchievedGoal{
				GoalID:           gr.GoalID,
				Name:             gr.Name,
				AmountMinor:      amt,
				AchievedAt:       achievedAt,
				ConvertedAssetID: convAssetID,
				Note:             note,
			})
			continue
		}

		var savedMinor, autoInflowMinor int64
		var fxMissing bool
		for _, ast := range linked {
			if ast.MarketValueMinor != nil {
				conv, ok := convertFX(*ast.MarketValueMinor, ast.Currency, gr.Currency)
				if !ok {
					fxMissing = true
				} else {
					savedMinor += conv
				}
			}
			if ast.AutoInflowMinor != nil {
				conv, ok := convertFX(*ast.AutoInflowMinor, ast.Currency, gr.Currency)
				if !ok {
					fxMissing = true
				} else {
					autoInflowMinor += conv
				}
			}
		}

		progress := planning.GoalProgress{
			SavedMinor:      savedMinor,
			PaidMinor:       0,
			TotalMinor:      savedMinor,
			AutoInflowMinor: autoInflowMinor,
		}
		var reqMonthly planning.RequiredMonthly
		if gr.TargetAmountMinor != nil {
			need := *gr.TargetAmountMinor
			remain := max(int64(0), need-savedMinor)
			pct := 1.0
			if need > 0 {
				pct = min(1.0, float64(savedMinor)/float64(need))
			}
			progress.NeedMinor = need
			progress.RemainMinor = remain
			progress.Pct = pct

			needByDate := gr.FundsNeededBy
			if needByDate == "" {
				needByDate = gr.TargetDate
			}
			if needBy, parseErr := time.ParseInLocation(time.DateOnly, needByDate, model.Shanghai); parseErr == nil {
				reqMonthly = planning.RequiredMonthlyG4(asOf, needBy, progress.NeedMinor, progress.PaidMinor, progress.SavedMinor, progress.AutoInflowMinor)
			}
		}

		var leadReason string
		if gr.FundsNeededReason != nil {
			leadReason = *gr.FundsNeededReason
		}
		goals = append(goals, planning.Goal{
			GoalID:            gr.GoalID,
			Name:              gr.Name,
			ShortName:         gr.Name,
			Kind:              "one_time",
			Category:          "other",
			Currency:          gr.Currency,
			PriorityRank:      gr.PriorityRank,
			TargetDate:        gr.TargetDate,
			FundsNeededBy:     gr.FundsNeededBy,
			LeadReason:        leadReason,
			DateFlexibility:   "soft",
			TargetAmountMinor: gr.TargetAmountMinor,
			ExtraCosts:        []planning.ExtraCost{},
			LoanPlan:          []planning.LoanPlan{},
			Pace:              planning.Pace{VMinor: 0, Source: "planned"},
			Progress:          progress,
			RequiredMonthly:   reqMonthly,
			Status:            gr.Status,
			Revision:          gr.Revision,
			FXMissing:         fxMissing,
		})
	}

	// Sequential Pace allocation across active/overdue goals when SurplusMinor > 0.
	paceSource := "observed"
	if profile.HasManualBaseline {
		paceSource = "planned"
	}
	remSurplus := profile.SurplusMinor
	availBefore := make([]int64, len(goals))
	for i := range goals {
		g := &goals[i]
		if g.TargetAmountMinor == nil {
			continue
		}
		if g.Progress.RemainMinor <= 0 {
			g.Pace = planning.Pace{VMinor: 0, Source: paceSource}
			continue
		}
		if (g.Status != "active" && g.Status != "overdue") || remSurplus <= 0 {
			continue
		}
		availInGoalCur, ok := convertFX(remSurplus, baselineCurrency, g.Currency)
		if !ok {
			g.FXMissing = true
			continue
		}
		availBefore[i] = availInGoalCur
		desired := g.RequiredMonthly.PmtMinor
		if desired == 0 && g.RequiredMonthly.N == 0 && g.Progress.RemainMinor > 0 {
			desired = g.Progress.RemainMinor
		}
		alloc := min(availInGoalCur, desired)
		if alloc < 0 {
			alloc = 0
		}
		g.Pace = planning.Pace{VMinor: alloc, Source: paceSource}
		if g.Currency == baselineCurrency {
			remSurplus = max(int64(0), remSurplus-alloc)
		} else if usedBase, ok := convertFX(alloc, g.Currency, baselineCurrency); ok {
			remSurplus = max(int64(0), remSurplus-usedBase)
		}
	}

	dataNote := buildRealGoalsDataNote(len(goals), len(achieved), profile)
	svc := planning.NewLive(asOfStr, profile, goals, achieved, planningAssets, dataNote)

	// Run deterministic G5 simulation and compute Feasibility for each goal.
	for i := range goals {
		g := &goals[i]
		if g.TargetAmountMinor == nil {
			g.ProjectedDate = nil
			g.LateMonths = nil
			g.Feasibility = planning.Feasibility{
				Tier:    "insufficient_data",
				Label:   "数据不足",
				Reasons: []string{"目标金额未设定，无法测算达成日期与可行性"},
				Levers:  []planning.Lever{},
				Bucket:  "cash",
			}
			continue
		}
		sim, simErr := svc.Simulate(g.GoalID, g.Pace.VMinor, 0)
		if simErr == nil {
			g.ProjectedDate = sim.ProjectedDate
			g.LateMonths = sim.LateMonths
		}
		g.Feasibility = buildRealGoalFeasibility(*g, profile, sim, simErr == nil, availBefore[i])
	}

	return planning.NewLive(asOfStr, profile, goals, achieved, planningAssets, dataNote), nil
}

func loadObservedPlanningCashflowTx(ctx context.Context, tx *sql.Tx, asOf time.Time) (incomeMinor, expenseMinor int64, incomeMonths, expenseMonths int, err error) {
	sh := asOf.In(model.Shanghai)
	endDate := sh.Format(time.DateOnly)
	endOfDayMS := time.Date(sh.Year(), sh.Month(), sh.Day(), 23, 59, 59, 999999999, model.Shanghai).UnixMilli()
	startMonth := time.Date(sh.Year(), sh.Month(), 1, 0, 0, 0, 0, model.Shanghai).AddDate(0, -5, 0).Format(time.DateOnly)

	rows, err := tx.QueryContext(ctx, `
		SELECT e.business_date, e.direction, e.amount_minor, e.currency,
		       s.settlement_currency, s.settlement_amount_minor
		FROM ledger_entries e`+storeActiveSettlementJoin("e.entry_id")+`
		WHERE e.status = 'confirmed'
		  AND e.direction IN ('income', 'expense', 'refund')
		  AND e.business_date >= ? AND e.business_date <= ?`,
		startMonth, endDate,
	)
	if err != nil {
		return 0, 0, 0, 0, err
	}
	defer rows.Close()

	type rawCashflowRow struct {
		bdate string
		dir   string
		cur   string
		amt   int64
		sCur  *string
		sAmt  *int64
	}
	var collected []rawCashflowRow
	needFX := map[string]struct{}{}
	for rows.Next() {
		var bdate, dir, cur string
		var amt int64
		var sCur sql.NullString
		var sAmt sql.NullInt64
		if err := rows.Scan(&bdate, &dir, &amt, &cur, &sCur, &sAmt); err != nil {
			return 0, 0, 0, 0, err
		}
		var sCurPtr *string
		var sAmtPtr *int64
		if sCur.Valid {
			v := sCur.String
			sCurPtr = &v
		}
		if sAmt.Valid {
			v := sAmt.Int64
			sAmtPtr = &v
		}
		if _, ok := model.EffectiveMinorIn("CNY", cur, amt, sCurPtr, sAmtPtr); !ok && cur != "" {
			needFX[cur] = struct{}{}
		}
		collected = append(collected, rawCashflowRow{bdate: bdate, dir: dir, cur: cur, amt: amt, sCur: sCurPtr, sAmt: sAmtPtr})
	}
	if err := rows.Err(); err != nil {
		return 0, 0, 0, 0, err
	}

	snapCache := make(map[string]*model.FXRateSnapshot, len(needFX))
	defCache := make(map[string]*model.FXDefaultRate, len(needFX))
	for cur := range needFX {
		snap, err := store.FindLatestFXSnapshotTx(ctx, tx, cur, "CNY", endOfDayMS)
		if err != nil {
			return 0, 0, 0, 0, err
		}
		snapCache[cur+"->CNY"] = snap
		if snap == nil {
			def, err := store.FindEnabledDefaultFXRateTx(ctx, tx, cur)
			if err != nil {
				return 0, 0, 0, 0, err
			}
			defCache[cur] = def
		}
	}
	convertFX := buildFXConverterWithDefaults(snapCache, defCache)

	incMonths := map[string]struct{}{}
	expMonths := map[string]struct{}{}
	var totalIncome, totalExpense int64

	for _, r := range collected {
		cnyAmt, ok := model.EffectiveMinorIn("CNY", r.cur, r.amt, r.sCur, r.sAmt)
		if !ok {
			cnyAmt, ok = convertFX(r.amt, r.cur, "CNY")
		}
		if !ok {
			continue
		}
		monthKey := r.bdate
		if len(monthKey) >= 7 {
			monthKey = monthKey[:7]
		}
		switch r.dir {
		case "income":
			totalIncome += cnyAmt
			incMonths[monthKey] = struct{}{}
		case "expense":
			totalExpense += cnyAmt
			expMonths[monthKey] = struct{}{}
		case "refund":
			totalExpense -= cnyAmt
			expMonths[monthKey] = struct{}{}
		}
	}
	incomeMonths = len(incMonths)
	expenseMonths = len(expMonths)
	if incomeMonths > 0 {
		incomeMinor = max(int64(0), totalIncome/int64(incomeMonths))
	}
	if expenseMonths > 0 {
		expenseMinor = max(int64(0), totalExpense/int64(expenseMonths))
	}
	return incomeMinor, expenseMinor, incomeMonths, expenseMonths, nil
}

func storeActiveSettlementJoin(entryIDExpr string) string {
	return ` LEFT JOIN entry_settlement s ON s.settlement_id=(SELECT x.settlement_id FROM entry_settlement x WHERE x.entry_id=` + entryIDExpr + ` AND x.superseded_at IS NULL ORDER BY x.created_at DESC,x.rowid DESC LIMIT 1)`
}

func computeObservedDebtServiceCNY(liabRows []store.LiabilityRow, convertFX func(int64, string, string) (int64, bool)) int64 {
	var total int64
	for _, lia := range liabRows {
		if lia.LinkStatus == "unlinked" {
			continue
		}
		var monthlyOrig int64
		if lia.RepaymentJSON != nil && strings.TrimSpace(*lia.RepaymentJSON) != "" {
			if inst, ok := parseInstallment(*lia.RepaymentJSON); ok && inst.TermMonths > 0 && inst.OriginalMinor > 0 {
				monthlyOrig = int64(math.Round(float64(inst.OriginalMinor)/float64(inst.TermMonths) + float64(inst.OriginalMinor)*inst.FeeRateMonthly))
			}
		}
		if monthlyOrig == 0 && lia.ShortTermMinor != nil && *lia.ShortTermMinor > 0 {
			monthlyOrig = *lia.ShortTermMinor / 12
		}
		if monthlyOrig <= 0 {
			continue
		}
		if cny, ok := convertFX(monthlyOrig, lia.Currency, "CNY"); ok {
			total += cny
		}
	}
	return total
}

func parseInstallment(raw string) (planning.Installment, bool) {
	var inst planning.Installment
	if err := json.Unmarshal([]byte(raw), &inst); err != nil {
		return planning.Installment{}, false
	}
	return inst, true
}

func buildRealGoalFeasibility(g planning.Goal, profile planning.Profile, sim planning.SimulateResult, simOK bool, availSurplus int64) planning.Feasibility {
	reasons := []string{}
	if g.FXMissing {
		reasons = append(reasons, "部分关联外币资产缺少有效汇率快照，未计入已存金额")
	}
	if g.Progress.RemainMinor <= 0 {
		reasons = append(reasons, "已存金额已覆盖目标所需")
		return planning.Feasibility{
			Tier:    "easy",
			Label:   "轻松达成",
			Reasons: reasons,
			Levers:  []planning.Lever{},
			Bucket:  "cash",
		}
	}
	if profile.BaselineSource == "insufficient_data" && g.Pace.VMinor == 0 && g.Progress.AutoInflowMinor == 0 {
		reasons = append(reasons, "缺少已确认收入记录或手动基线，暂无法分配月度储蓄")
		return planning.Feasibility{
			Tier:    "insufficient_data",
			Label:   "数据不足",
			Reasons: reasons,
			Levers:  []planning.Lever{},
			Bucket:  "cash",
		}
	}
	if !simOK {
		reasons = append(reasons, "目标截止日期格式无效，无法测算进度")
		return planning.Feasibility{
			Tier:    "insufficient_data",
			Label:   "数据不足",
			Reasons: reasons,
			Levers:  []planning.Lever{},
			Bucket:  "cash",
		}
	}
	buyDate := g.FundsNeededBy
	if buyDate == "" {
		buyDate = g.TargetDate
	}
	if sim.OnTime {
		var avgRatio *float64
		if g.RequiredMonthly.PmtMinor > 0 && availSurplus > 0 {
			r := float64(availSurplus) / float64(g.RequiredMonthly.PmtMinor)
			avgRatio = &r
		}
		if g.RequiredMonthly.PmtMinor == 0 || (avgRatio != nil && *avgRatio >= 1.2) {
			reasons = append(reasons, "当前月度结余充足，可按期完成目标")
			return planning.Feasibility{
				Tier:         "easy",
				Label:        "轻松达成",
				Reasons:      reasons,
				Levers:       []planning.Lever{},
				CapacityDone: sim.ProjectedDate,
				BuyDate:      &buyDate,
				AvgRatio:     avgRatio,
				Bucket:       "cash",
			}
		}
		reasons = append(reasons, "按当前优先级可按期达成，但月度结余余量低于 20%")
		return planning.Feasibility{
			Tier:         "adjust",
			Label:        "需调整",
			Reasons:      reasons,
			Levers:       []planning.Lever{},
			CapacityDone: sim.ProjectedDate,
			BuyDate:      &buyDate,
			AvgRatio:     avgRatio,
			Bucket:       "cash",
		}
	}
	if sim.LateMonths != nil && g.Pace.VMinor > 0 && *sim.LateMonths <= float64(g.MaxDelayMonths)+3 {
		reasons = append(reasons, fmt.Sprintf("按当前分配速度预计延后 %.1f 个月", *sim.LateMonths))
		return planning.Feasibility{
			Tier:         "adjust",
			Label:        "需调整",
			Reasons:      reasons,
			Levers:       []planning.Lever{},
			CapacityDone: sim.ProjectedDate,
			BuyDate:      &buyDate,
			Bucket:       "cash",
		}
	}
	if sim.Never {
		reasons = append(reasons, "当前可分配月度储蓄为 0，无法推进该目标")
	} else if sim.LateMonths != nil {
		reasons = append(reasons, fmt.Sprintf("按当前分配速度预计延后 %.1f 个月，超出预期窗口", *sim.LateMonths))
	}
	return planning.Feasibility{
		Tier:         "unreal",
		Label:        "不现实",
		Reasons:      reasons,
		Levers:       []planning.Lever{},
		CapacityDone: sim.ProjectedDate,
		BuyDate:      &buyDate,
		Bucket:       "cash",
	}
}

func buildRealGoalsDataNote(activeCount, achievedCount int, profile planning.Profile) string {
	if activeCount == 0 && achievedCount == 0 {
		return "真实数据（SQLite）：暂无储蓄目标，添加目标后将基于真实收支与资产自动测算"
	}
	base := fmt.Sprintf("真实数据（SQLite）：%d 个进行中目标 · %d 个已达成目标", activeCount, achievedCount)
	switch profile.BaselineSource {
	case "manual":
		return base + "（使用手动收支基线）"
	case "observed":
		return base + "（基于近 6 个月已确认流水与负债）"
	default:
		return base + "（缺少收入基线）"
	}
}
