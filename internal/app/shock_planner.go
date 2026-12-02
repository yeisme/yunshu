package app

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

const shockLookbackMonths = 6

// BuildLiveShockService constructs a read-only live *planning.Service for ShockRunway
// from persisted SQLite balance sheet assets, liabilities, goals, planning_baseline,
// sources, and confirmed ledger entries without mixing demo data.
func (a *App) BuildLiveShockService(ctx context.Context) (*planning.Service, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	asOf := a.now().In(model.Shanghai)
	endOfDay := time.Date(asOf.Year(), asOf.Month(), asOf.Day(), 23, 59, 59, 999999999, model.Shanghai)
	cutoffMS := endOfDay.UnixMilli()

	bs, err := a.BuildBalanceSheetSnapshot(ctx)
	if err != nil {
		return nil, err
	}
	allEntries, err := a.store.Entries()
	if err != nil {
		return nil, MapError(err)
	}

	lookbackEnd := time.Date(asOf.Year(), asOf.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	lookbackStart := lookbackEnd.AddDate(0, -shockLookbackMonths, 0)
	startStr := lookbackStart.Format(time.DateOnly)
	endStr := lookbackEnd.Format(time.DateOnly)

	lookbackEntries := make([]model.LedgerEntry, 0, len(allEntries))
	for _, e := range allEntries {
		if e.Status != "confirmed" {
			continue
		}
		if e.Direction != "expense" && e.Direction != "refund" {
			continue
		}
		if e.BusinessDate >= startStr && e.BusinessDate < endStr {
			lookbackEntries = append(lookbackEntries, e)
		}
	}

	var sources []model.Source
	var goalRows []goalPlannerRow
	var liabRows []store.LiabilityRow
	var manualBaseline PlanningBaseline
	var hasManualBaseline bool
	var obsIncomeMinor, obsExpenseMinor int64
	var obsIncomeMonths, obsExpenseMonths int
	fxCache := make(map[string]*model.FXRateSnapshot)
	defaultFXCache := make(map[string]*model.FXDefaultRate)

	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		sources, err = loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		goalRows, err = loadGoalPlannerRowsTx(ctx, tx)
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

		needPairs := make(map[[2]string]struct{})
		for _, lia := range liabRows {
			if lia.Currency != "" && lia.Currency != "CNY" {
				needPairs[[2]string{lia.Currency, "CNY"}] = struct{}{}
			}
		}
		if hasManualBaseline && manualBaseline.Currency != "" && manualBaseline.Currency != "CNY" {
			needPairs[[2]string{manualBaseline.Currency, "CNY"}] = struct{}{}
		}
		for _, e := range lookbackEntries {
			if _, ok := model.EffectiveMinorIn("CNY", e.Currency, e.AmountMinor, e.SettlementCurrency, e.SettlementAmountMinor); !ok && e.Currency != "" {
				needPairs[[2]string{e.Currency, "CNY"}] = struct{}{}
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

	warnings := []string{}
	addWarning := func(msg string) {
		msg = strings.TrimSpace(msg)
		if msg != "" && !slices.Contains(warnings, msg) {
			warnings = append(warnings, msg)
		}
	}
	for _, w := range bs.Meta.Warnings {
		addWarning(w)
	}

	if baselineCurrency != "" && baselineCurrency != "CNY" {
		inc, okInc := convertFX(profile.IncomeMinor, baselineCurrency, "CNY")
		exp, okExp := convertFX(profile.ExpenseMinor, baselineCurrency, "CNY")
		debt, okDebt := convertFX(profile.DebtServiceMinor, baselineCurrency, "CNY")
		if okInc && okExp && okDebt {
			profile.IncomeMinor = inc
			profile.ExpenseMinor = exp
			profile.DebtServiceMinor = debt
		} else {
			profile.IncomeMinor = 0
			profile.ExpenseMinor = 0
			profile.DebtServiceMinor = 0
			addWarning(fmt.Sprintf("手动规划基线币种 %s 缺少有效 CNY 汇率快照，暂按 ¥0 计入压力测试", baselineCurrency))
		}
	}

	normalizedEntries := make([]model.LedgerEntry, 0, len(lookbackEntries))
	var fxDefaultEntries int
	var fxMissingEntries int

	for _, e := range lookbackEntries {
		cnyAmt, ok := model.EffectiveMinorIn("CNY", e.Currency, e.AmountMinor, e.SettlementCurrency, e.SettlementAmountMinor)
		if !ok {
			if snap := fxCache[e.Currency+"->CNY"]; snap != nil {
				if conv, err := model.ConvertMinor(e.AmountMinor, e.Currency, "CNY", snap.RateNum, snap.RateDen); err == nil {
					cnyAmt, ok = conv, true
				}
			} else if def := defaultFXCache[e.Currency]; def != nil {
				if conv, err := model.ConvertMinor(e.AmountMinor, e.Currency, "CNY", def.RateNum, def.RateDen); err == nil {
					cnyAmt, ok = conv, true
					fxDefaultEntries++
				}
			}
		}
		if !ok {
			fxMissingEntries++
			continue
		}
		normalized := e
		normalized.Currency = "CNY"
		normalized.AmountMinor = cnyAmt
		normalizedEntries = append(normalizedEntries, normalized)
	}
	if fxDefaultEntries > 0 {
		addWarning(fmt.Sprintf("含 %d 笔外币消费按预设固定汇率折算", fxDefaultEntries))
	}
	if fxMissingEntries > 0 {
		addWarning(fmt.Sprintf("近 6 个月有 %d 笔非人民币支出缺少汇率快照或人民币结算金额，未计入分类月均支出", fxMissingEntries))
	}

	var liquidMinor int64
	if len(bs.Health) > 0 {
		liquidMinor = bs.Health[0].Metrics.LiquidMinor
	}

	deferrableGoals := make([]string, 0, len(goalRows))
	for _, gr := range goalRows {
		if gr.Status == "cancelled" || gr.Status == "achieved" || gr.Status == "converted" {
			continue
		}
		deferrableGoals = append(deferrableGoals, gr.Name)
	}

	return planning.NewLiveShock(asOf, planning.LiveShockInput{
		LiquidMinor:       liquidMinor,
		OutflowMinor:      profile.ExpenseMinor + profile.DebtServiceMinor,
		IncomeMinor:       profile.IncomeMinor,
		DebtServiceMinor:  profile.DebtServiceMinor,
		IncomeSource:      profile.IncomeBasis,
		ExpenseSource:     profile.ExpenseBasis,
		HasManualBaseline: profile.HasManualBaseline,
		Entries:           normalizedEntries,
		Sources:           sources,
		DeferrableGoals:   deferrableGoals,
		Warnings:          warnings,
	}), nil
}
