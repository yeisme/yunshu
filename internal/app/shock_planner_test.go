package app_test

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/planning"
)

func TestAppBuildLiveShockServiceEmptyPopulatedFXAndReadOnly(t *testing.T) {
	ctx := context.Background()
	a, st := openTestApp(t)

	// 1. Empty SQLite DB -> StateEmpty with honest guidance and real data scope.
	emptySvc, err := a.BuildLiveShockService(ctx)
	if err != nil {
		t.Fatalf("empty BuildLiveShockService: %v", err)
	}
	emptyEnv := emptySvc.ShockRunwayEnvelope(planning.ShockInput{IncomeStopMonths: 6})
	if emptyEnv.State != model.StateEmpty || emptyEnv.DataScope != "plan; dataset=real; currency=CNY" || emptyEnv.Data == nil {
		t.Fatalf("empty shock envelope = %+v", emptyEnv)
	}
	if emptyEnv.Data.RunwayMonthsJSON != nil || emptyEnv.Data.DepletionDate != nil || !strings.Contains(emptyEnv.Data.UnavailableCause, "暂无可动用流动资产或收支基线") {
		t.Fatalf("unexpected empty shock data: %+v", emptyEnv.Data)
	}

	// 2. Zero liquid asset + active liability with monthly debt service -> non-empty result with RunwayMonths = 0.
	shortTerm := int64(2400000) // 24,000 CNY/year -> 200,000 minor/mo (2,000 CNY/mo)
	if _, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		IdempotencyKey: "shock-liab-1",
		Name:           "消费分期",
		Type:           "consumer_loan",
		LinkStatus:     "manual",
		BalanceMinor:   i64(2400000),
		ShortTermMinor: &shortTerm,
	}); err != nil {
		t.Fatalf("CreateLiability: %v", err)
	}
	zeroLiqSvc, err := a.BuildLiveShockService(ctx)
	if err != nil {
		t.Fatalf("zero-liquid BuildLiveShockService: %v", err)
	}
	zeroLiqRes, err := zeroLiqSvc.ShockRunway(planning.ShockInput{IncomeStopMonths: 3})
	if err != nil {
		t.Fatalf("zero-liquid ShockRunway: %v", err)
	}
	if zeroLiqRes.State == model.StateEmpty || zeroLiqRes.LiquidMinor != 0 || zeroLiqRes.RigidMonthlyMinor != 200000 ||
		zeroLiqRes.RunwayMonthsJSON == nil || *zeroLiqRes.RunwayMonthsJSON != 0 {
		t.Fatalf("zero-liquid ShockRunway = %+v, want non-empty liquid=0 rigid=200000 runway=0", zeroLiqRes)
	}
	if !slices.ContainsFunc(zeroLiqRes.Warnings, func(w string) bool { return strings.Contains(w, "可动用流动资产为 ¥0") }) {
		t.Fatalf("expected zero-liquid warning, got %+v", zeroLiqRes.Warnings)
	}

	// 3. Populate liquid cash assets (unlinked + goal_emergency), non-emergency goal cash (excluded from liquid),
	//    active/achieved/cancelled goals, FX snapshot, manual planning_baseline, and confirmed multi-currency entries.
	gActive, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "shock-goal-active",
		Name:              "置换装修基金",
		TargetDate:        "2027-08-01",
		TargetAmountMinor: i64(5000000),
	})
	if err != nil {
		t.Fatalf("CreateGoal active: %v", err)
	}
	gAchieved, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "shock-goal-achieved",
		Name:              "已达成基金",
		TargetDate:        "2026-10-01",
		TargetAmountMinor: i64(100000),
	})
	if err != nil {
		t.Fatalf("CreateGoal achieved: %v", err)
	}
	if _, err := a.ArchiveGoal(ctx, gAchieved.GoalID, app.GoalWriteRequest{
		IdempotencyKey:   "shock-goal-arch",
		ExpectedRevision: 1,
		Status:           "achieved",
	}); err != nil {
		t.Fatalf("ArchiveGoal achieved: %v", err)
	}

	// Liquid cash: 2,000,000 CNY (unlinked) + 1,000,000 CNY (goal_emergency) = 3,000,000 minor.
	// Non-liquid goal-locked cash: 500,000 CNY linked to gActive (excluded from BalanceSheet LiquidMinor).
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "shock-ast-cash",
		Name:             "招行活期",
		AssetClass:       "cash",
		MarketValueMinor: 2000000,
		Currency:         "CNY",
	}); err != nil {
		t.Fatalf("CreateAsset cash: %v", err)
	}
	emergID := "goal_emergency"
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "shock-ast-emerg",
		Name:             "应急现金",
		AssetClass:       "cash",
		MarketValueMinor: 1000000,
		Currency:         "CNY",
		GoalID:           &emergID,
	}); err != nil {
		t.Fatalf("CreateAsset emergency: %v", err)
	}
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "shock-ast-goal",
		Name:             "专项存款",
		AssetClass:       "cash",
		MarketValueMinor: 500000,
		Currency:         "CNY",
		GoalID:           &gActive.GoalID,
	}); err != nil {
		t.Fatalf("CreateAsset goal: %v", err)
	}

	// FX snapshot USD -> CNY = 7.00
	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "shock-fx-usd",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           7,
		RateDen:           1,
		RateRef:           "manual:usd_cny",
		RateTimestamp:     "2026-10-15T10:00:00+08:00",
		StaleAfterSeconds: 90 * 86400,
	}); err != nil {
		t.Fatalf("RecordFXSnapshot: %v", err)
	}

	// Manual baseline: Income 800,000, Expense 800,000, Debt 200,000 => Outflow 1,000,000.
	if _, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{
		IdempotencyKey:          "shock-base-1",
		MonthlyIncomeMinor:      i64(800000),
		MonthlyExpenseMinor:     i64(800000),
		MonthlyDebtServiceMinor: i64(200000),
	}); err != nil {
		t.Fatalf("SavePlanningBaseline: %v", err)
	}

	// Record confirmed entries in [2026-05-01, 2026-11-01):
	// - 2026-09-15 & 2026-10-15: cat_housing 300,000 CNY each => avg 300,000/mo
	// - 2026-10-18: cat_shopping 200 USD (FX 7.0 -> 1,400 CNY = 140,000 minor across 2 months -> 70,000/mo)
	// - 2026-10-20: cat_shopping 500 CHF (no FX snapshot and no default rate -> skipped with warning)
	rec1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "shock-ent-1",
		OccurredAt:     "2026-09-15T10:00:00+08:00",
		AmountMinor:    300000,
		Currency:       "CNY",
		Direction:      "expense",
		CategoryID:     strp("cat_housing"),
		MerchantName:   strp("房租"),
	})
	if err != nil {
		t.Fatal(err)
	}
	rec2, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "shock-ent-2",
		OccurredAt:     "2026-10-15T10:00:00+08:00",
		AmountMinor:    300000,
		Currency:       "CNY",
		Direction:      "expense",
		CategoryID:     strp("cat_housing"),
		MerchantName:   strp("房租"),
	})
	if err != nil {
		t.Fatal(err)
	}
	rec3, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "shock-ent-3",
		OccurredAt:     "2026-10-18T10:00:00+08:00",
		AmountMinor:    20000, // 200 USD * 7 = 140,000 CNY minor
		Currency:       "USD",
		Direction:      "expense",
		CategoryID:     strp("cat_shopping"),
		MerchantName:   strp("Amazon"),
	})
	if err != nil {
		t.Fatal(err)
	}
	rec4, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "shock-ent-4",
		OccurredAt:     "2026-10-20T10:00:00+08:00",
		AmountMinor:    50000, // 500 CHF (missing FX & no default rate)
		Currency:       "CHF",
		Direction:      "expense",
		CategoryID:     strp("cat_shopping"),
		MerchantName:   strp("Shop CH"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{rec1.EntryID, rec2.EntryID, rec3.EntryID, rec4.EntryID}, app.WriteRequest{
		IdempotencyKey: "shock-confirm-all",
	}); err != nil {
		t.Fatalf("ConfirmEntries: %v", err)
	}

	// Count persistent rows before read-only Shock execution.
	countBefore := func() (int, int, int) {
		var auditN, changeN, entryN int
		if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
			if err := tx.QueryRow(`SELECT COUNT(*) FROM audit_events`).Scan(&auditN); err != nil {
				return err
			}
			if err := tx.QueryRow(`SELECT COUNT(*) FROM changelog`).Scan(&changeN); err != nil {
				return err
			}
			return tx.QueryRow(`SELECT COUNT(*) FROM ledger_entries`).Scan(&entryN)
		}); err != nil {
			t.Fatal(err)
		}
		return auditN, changeN, entryN
	}
	a0, c0, e0 := countBefore()

	liveSvc, err := a.BuildLiveShockService(ctx)
	if err != nil {
		t.Fatalf("populated BuildLiveShockService: %v", err)
	}
	env := liveSvc.ShockRunwayEnvelope(planning.ShockInput{IncomeStopMonths: 6})
	if env.Error != nil || env.DataScope != "plan; dataset=real; currency=CNY" || env.Data == nil {
		t.Fatalf("populated shock envelope = %+v", env)
	}
	res := env.Data
	// Liquid = 3,000,000; Rigid = debt (200,000) + housing (300,000) = 500,000; Stop6 => 3,000,000 / 500,000 = 6.0 months.
	if res.LiquidMinor != 3000000 || res.RigidMonthlyMinor != 500000 || res.RunwayMonthsJSON == nil || *res.RunwayMonthsJSON != 6.0 {
		t.Fatalf("populated shock mismatch: %+v, want liquid=3000000 rigid=500000 runway=6.0", res)
	}
	if len(res.DeferrableGoals) != 1 || res.DeferrableGoals[0] != "置换装修基金" {
		t.Fatalf("unexpected deferrable goals: %+v", res.DeferrableGoals)
	}
	if len(res.CuttableList) != 1 || res.CuttableList[0].Category != "cat_shopping" || res.CuttableList[0].MonthlyMinor != 70000 {
		t.Fatalf("unexpected cuttable list (USD->CNY across 2 months): %+v", res.CuttableList)
	}
	if !slices.ContainsFunc(res.Warnings, func(w string) bool { return strings.Contains(w, "缺少汇率快照") }) {
		t.Fatalf("expected missing FX warning for EUR entry, got %+v", res.Warnings)
	}

	// Read-only guarantee: 0 mutations to audit, changelog, or entries.
	a1, c1, e1 := countBefore()
	if a0 != a1 || c0 != c1 || e0 != e1 {
		t.Fatalf("read-only Shock violated: before=(%d,%d,%d) after=(%d,%d,%d)", a0, c0, e0, a1, c1, e1)
	}
}

func TestShockRunwayDefaultFXFallbackUpdateAndDisable(t *testing.T) {
	ctx := context.Background()
	a, _ := openTestApp(t)

	// Liquid cash: 100,000 CNY = 10,000,000 minor.
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "shock-def-cash",
		Name:             "活期现金",
		AssetClass:       "cash",
		MarketValueMinor: 10000000,
		Currency:         "CNY",
	}); err != nil {
		t.Fatalf("CreateAsset: %v", err)
	}

	// Confirmed Google One $99.00 USD subscription in 2026-10 (no FX snapshot, no settlement).
	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "shock-def-google-one",
		OccurredAt:     "2026-10-15T10:00:00+08:00",
		AmountMinor:    9900, // $99.00 USD
		Currency:       "USD",
		Direction:      "expense",
		CategoryID:     strp("cat_subscription"),
		MerchantName:   strp("Google One"),
	})
	if err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{rec.EntryID}, app.WriteRequest{
		IdempotencyKey: "shock-def-confirm",
	}); err != nil {
		t.Fatalf("ConfirmEntries: %v", err)
	}

	// 1. Default seeded USD=720/100 -> $99.00 converts to ¥712.80 (71280 minor) across 1 month.
	svc1, err := a.BuildLiveShockService(ctx)
	if err != nil {
		t.Fatalf("BuildLiveShockService default: %v", err)
	}
	res1, err := svc1.ShockRunway(planning.ShockInput{IncomeStopMonths: 6})
	if err != nil {
		t.Fatalf("ShockRunway default: %v", err)
	}
	if len(res1.CuttableList) != 1 || res1.CuttableList[0].Category != "cat_subscription" || res1.CuttableList[0].MonthlyMinor != 71280 {
		t.Fatalf("expected cat_subscription MonthlyMinor=71280 via default USD=7.20, got %+v", res1.CuttableList)
	}
	if !slices.ContainsFunc(res1.Warnings, func(w string) bool { return strings.Contains(w, "含 1 笔外币消费按预设固定汇率折算") }) {
		t.Fatalf("expected default-FX note in warnings, got %+v", res1.Warnings)
	}

	// 2. Update USD default rate to 730/100 -> immediately yields ¥722.70 (72270 minor).
	if _, err := a.UpsertDefaultFXRate(ctx, app.FXDefaultRateUpsertRequest{
		BaseCurrency: "USD",
		RateNum:      730,
		RateDen:      100,
	}); err != nil {
		t.Fatalf("UpsertDefaultFXRate: %v", err)
	}
	svc2, err := a.BuildLiveShockService(ctx)
	if err != nil {
		t.Fatalf("BuildLiveShockService updated: %v", err)
	}
	res2, err := svc2.ShockRunway(planning.ShockInput{IncomeStopMonths: 6})
	if err != nil {
		t.Fatalf("ShockRunway updated: %v", err)
	}
	if len(res2.CuttableList) != 1 || res2.CuttableList[0].MonthlyMinor != 72270 {
		t.Fatalf("expected cat_subscription MonthlyMinor=72270 via updated USD=7.30, got %+v", res2.CuttableList)
	}

	// 3. Disable USD default rate -> falls back to uncounted with missing-FX warning.
	if _, err := a.SetDefaultFXRateEnabled(ctx, "USD", false); err != nil {
		t.Fatalf("SetDefaultFXRateEnabled(false): %v", err)
	}
	svc3, err := a.BuildLiveShockService(ctx)
	if err != nil {
		t.Fatalf("BuildLiveShockService disabled: %v", err)
	}
	res3, err := svc3.ShockRunway(planning.ShockInput{IncomeStopMonths: 6})
	if err != nil {
		t.Fatalf("ShockRunway disabled: %v", err)
	}
	if len(res3.CuttableList) != 0 {
		t.Fatalf("expected empty CuttableList when USD default disabled, got %+v", res3.CuttableList)
	}
	if !slices.ContainsFunc(res3.Warnings, func(w string) bool { return strings.Contains(w, "缺少汇率快照") }) {
		t.Fatalf("expected missing-FX warning when USD default disabled, got %+v", res3.Warnings)
	}
}
