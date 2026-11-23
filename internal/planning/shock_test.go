package planning

import (
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

func loadDemoPlanningService(t *testing.T) *Service {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "web", "mock", "plan.json"))
	if err != nil {
		t.Fatalf("read demo plan.json: %v", err)
	}
	svc := NewDemo(raw)
	if svc.err != nil {
		t.Fatalf("NewDemo: %v", svc.err)
	}
	return svc
}

func testShockBaseline(asOf string, liquid, outflow, income, rigid int64, cuts ...Cuttable) shockBaseline {
	at, err := time.Parse(time.RFC3339, asOf)
	if err != nil {
		panic(err)
	}
	return shockBaseline{
		asOf:        at.In(model.Shanghai),
		liquid:      liquid,
		outflow:     outflow,
		income:      income,
		rigid:       rigid,
		coverage:    model.EmptyCoverage(),
		assumptions: []string{"test baseline"},
		warnings:    []string{},
		goals:       []string{"买房", "买车"},
		cuts:        cuts,
	}
}

// 1. 零冲击：演示快照下收支结余不为负，不会在 24 个月内见底；赤字基线下按月缺口算出有限 runway。
func TestShockZeroShock(t *testing.T) {
	svc := loadDemoPlanningService(t)
	res, err := svc.ShockRunway(ShockInput{})
	if err != nil {
		t.Fatalf("ShockRunway zero shock: %v", err)
	}
	if res.State != model.StatePartial {
		t.Fatalf("demo state=%q, want partial (demo warning)", res.State)
	}
	if res.LiquidMinor != 6630000 {
		t.Fatalf("liquid=%d, want 6630000", res.LiquidMinor)
	}
	if res.MonthlyGapMinor != 0 {
		t.Fatalf("monthly_gap=%d, want 0 (demo has positive surplus)", res.MonthlyGapMinor)
	}
	if res.RunwayMonthsJSON != nil || res.DepletionDate != nil {
		t.Fatalf("solvent zero shock should have nil runway/date, got runway=%v date=%v", res.RunwayMonthsJSON, res.DepletionDate)
	}
	if res.DepletionNote != "24 个月内不会见底" {
		t.Fatalf("depletion_note=%q", res.DepletionNote)
	}
	if len(res.DeferrableGoals) == 0 || len(res.CuttableList) == 0 {
		t.Fatalf("expected deferrable goals and cuttable items, got goals=%v cuts=%v", res.DeferrableGoals, res.CuttableList)
	}

	// Also verify zero shock on a burning baseline yields finite runway.
	burn, err := calculateShock(ShockInput{}, testShockBaseline("2026-11-21T15:00:00+08:00", 1000000, 1200000, 1000000, 600000))
	if err != nil {
		t.Fatalf("calculateShock burn: %v", err)
	}
	if burn.MonthlyGapMinor != 200000 || burn.RunwayMonthsJSON == nil || *burn.RunwayMonthsJSON != 5.0 {
		t.Fatalf("burn zero shock=%+v, want gap=200000 runway=5.0", burn)
	}
	t.Logf("ZERO_SHOCK_OK demo_state=%s demo_note=%q burn_runway=%.1f", res.State, res.DepletionNote, *burn.RunwayMonthsJSON)
}

// 2. 收入中断 6 个月：中断期内按刚性支出消耗；覆盖中断期耗尽、恢复后结余、恢复后仍赤字三种情形。
func TestShockIncomeStop6Months(t *testing.T) {
	// Case A: Depletes during the 6-month income stop (liquid=1,200,000, rigid=300,000 => 4.0 months).
	bA := testShockBaseline("2026-11-21T15:00:00+08:00", 1200000, 500000, 700000, 300000)
	resA, err := calculateShock(ShockInput{IncomeStopMonths: 6}, bA)
	if err != nil {
		t.Fatalf("case A: %v", err)
	}
	if resA.MonthlyGapMinor != 300000 || resA.RunwayMonthsJSON == nil || *resA.RunwayMonthsJSON != 4.0 {
		t.Fatalf("case A=%+v, want gap=300000 runway=4.0", resA)
	}
	if resA.DepletionDate == nil || *resA.DepletionDate != "2027-03-21" {
		t.Fatalf("case A depletion_date=%v, want 2027-03-21", resA.DepletionDate)
	}

	// Case B: Survives 6-month stop on demo snapshot, then income > outflow => solvent.
	svc := loadDemoPlanningService(t)
	resB, err := svc.ShockRunway(ShockInput{IncomeStopMonths: 6})
	if err != nil {
		t.Fatalf("case B demo: %v", err)
	}
	if resB.MonthlyGapMinor != resB.RigidMonthlyMinor || resB.RigidMonthlyMinor <= 0 {
		t.Fatalf("case B gap=%d rigid=%d", resB.MonthlyGapMinor, resB.RigidMonthlyMinor)
	}
	if resB.RunwayMonthsJSON != nil || resB.DepletionNote != "24 个月内不会见底" {
		t.Fatalf("case B should survive 6m stop and not deplete: %+v", resB)
	}

	// Case C: Survives 6 months (uses 6 * 300,000 = 1,800,000 from 2,400,000 => 600,000 left),
	// then burns normalNet = 1,000,000 - 800,000 = 200,000/mo => 6 + 3 = 9.0 months.
	bC := testShockBaseline("2026-11-21T15:00:00+08:00", 2400000, 1000000, 800000, 300000)
	resC, err := calculateShock(ShockInput{IncomeStopMonths: 6}, bC)
	if err != nil {
		t.Fatalf("case C: %v", err)
	}
	if resC.RunwayMonthsJSON == nil || *resC.RunwayMonthsJSON != 9.0 || resC.DepletionDate == nil || *resC.DepletionDate != "2027-08-21" {
		t.Fatalf("case C=%+v, want runway=9.0 date=2027-08-21", resC)
	}
	t.Logf("INCOME_STOP_6M_OK deplete_during=%.1f (%s) survive_then_burn=%.1f (%s)", *resA.RunwayMonthsJSON, *resA.DepletionDate, *resC.RunwayMonthsJSON, *resC.DepletionDate)
}

// 3. 一次性 ¥50,000 冲击（5,000,000 分）：直接扣减可动用流动资产，超额冲击夹紧至 0 并立即见底。
func TestShockOneOff50000Yuan(t *testing.T) {
	svc := loadDemoPlanningService(t)
	res, err := svc.ShockRunway(ShockInput{IncomeStopMonths: 6, OneOffMinor: 5000000})
	if err != nil {
		t.Fatalf("demo one-off 50000: %v", err)
	}
	if res.LiquidMinor != 1630000 { // 6,630,000 - 5,000,000 = 1,630,000 (¥16,300)
		t.Fatalf("liquid=%d, want 1630000", res.LiquidMinor)
	}
	wantRaw := float64(1630000) / float64(res.RigidMonthlyMinor)
	if wantRaw < 6 {
		if res.RunwayMonthsJSON == nil || math.Abs(*res.RunwayMonthsJSON-roundShock(wantRaw)) > 1e-9 {
			t.Fatalf("runway=%v, want %.1f (rigid=%d)", res.RunwayMonthsJSON, roundShock(wantRaw), res.RigidMonthlyMinor)
		}
		if res.DepletionDate == nil {
			t.Fatalf("expected concrete depletion_date when runway=%.1f", *res.RunwayMonthsJSON)
		}
	}

	// Deterministic baseline: liquid 6,500,000 - 5,000,000 = 1,500,000; rigid 500,000; stop 6m => 3.0 months.
	b := testShockBaseline("2026-11-21T15:00:00+08:00", 6500000, 800000, 1200000, 500000)
	det, err := calculateShock(ShockInput{IncomeStopMonths: 6, OneOffMinor: 5000000}, b)
	if err != nil {
		t.Fatal(err)
	}
	if det.LiquidMinor != 1500000 || det.RunwayMonthsJSON == nil || *det.RunwayMonthsJSON != 3.0 {
		t.Fatalf("det=%+v, want liquid=1500000 runway=3.0", det)
	}

	// Oversized one-off exceeding liquid clamps liquid to 0 and depletes immediately on asOf.
	wiped, err := calculateShock(ShockInput{OneOffMinor: 7000000}, b)
	if err != nil {
		t.Fatal(err)
	}
	if wiped.LiquidMinor != 0 || wiped.RunwayMonthsJSON == nil || *wiped.RunwayMonthsJSON != 0 || wiped.DepletionDate == nil || *wiped.DepletionDate != "2026-11-21" {
		t.Fatalf("wiped=%+v, want liquid=0 runway=0 date=2026-11-21", wiped)
	}
	t.Logf("ONE_OFF_50K_OK demo_liquid=%d det_runway=%.1f wiped_date=%s", res.LiquidMinor, *det.RunwayMonthsJSON, *wiped.DepletionDate)
}

// 4. 固定成本上涨 15%：刚性月支出按分四舍五入上浮 15%，并同步抬高常规月净流出、缩短 runway。
func TestShockFixedCostUp15Percent(t *testing.T) {
	// rigid = 400,003 => 15% = 60,000.45 => rounded to nearest cent = 60,000 => new rigid = 460,003.
	// rigid = 400,004 => 15% = 60,000.60 => rounded to nearest cent = 60,001 => new rigid = 460,005.
	b1 := testShockBaseline("2026-11-21T15:00:00+08:00", 2300000, 1000000, 800000, 400004)
	base, err := calculateShock(ShockInput{IncomeStopMonths: 6}, b1)
	if err != nil {
		t.Fatal(err)
	}
	hiked, err := calculateShock(ShockInput{IncomeStopMonths: 6, FixedCostPct: 15}, b1)
	if err != nil {
		t.Fatal(err)
	}
	if hiked.RigidMonthlyMinor != 460005 {
		t.Fatalf("hiked rigid=%d, want 460005 (400004 + round(15%%)=60001)", hiked.RigidMonthlyMinor)
	}
	// base runway = 2300000 / 400004 = 5.7499... -> 5.7; hiked runway = 2300000 / 460005 = 4.9999... -> 5.0
	if base.RunwayMonthsJSON == nil || hiked.RunwayMonthsJSON == nil || *hiked.RunwayMonthsJSON >= *base.RunwayMonthsJSON {
		t.Fatalf("expected 15%% cost hike to shorten runway: base=%v hiked=%v", base.RunwayMonthsJSON, hiked.RunwayMonthsJSON)
	}
	if *hiked.RunwayMonthsJSON != 5.0 {
		t.Fatalf("hiked runway=%.1f, want 5.0", *hiked.RunwayMonthsJSON)
	}

	// Without income stop: normalNet also increases by delta (200,000 -> 260,001).
	noStop, err := calculateShock(ShockInput{FixedCostPct: 15}, b1)
	if err != nil {
		t.Fatal(err)
	}
	if noStop.MonthlyGapMinor != 260001 {
		t.Fatalf("no-stop monthly gap=%d, want 260001", noStop.MonthlyGapMinor)
	}
	t.Logf("FIXED_COST_15PCT_OK rigid=%d base_runway=%.1f hiked_runway=%.1f nostop_gap=%d",
		hiked.RigidMonthlyMinor, *base.RunwayMonthsJSON, *hiked.RunwayMonthsJSON, noStop.MonthlyGapMinor)
}

// 5. liquid = 0（以及 rigid = 0）返回 empty / 不可计算，不伪造 runway 或见底日期。
func TestShockZeroLiquidReturnsEmpty(t *testing.T) {
	bZeroLiquid := testShockBaseline("2026-11-21T15:00:00+08:00", 0, 800000, 1000000, 400000)
	res, err := calculateShock(ShockInput{IncomeStopMonths: 3}, bZeroLiquid)
	if err != nil {
		t.Fatalf("zero liquid returned unexpected error: %v", err)
	}
	if res.State != model.StateEmpty {
		t.Fatalf("state=%q, want empty", res.State)
	}
	if res.RunwayMonthsJSON != nil || res.DepletionDate != nil {
		t.Fatalf("zero liquid must keep runway/date null, got runway=%v date=%v", res.RunwayMonthsJSON, res.DepletionDate)
	}
	if !strings.Contains(res.UnavailableCause, "流动资产") {
		t.Fatalf("unavailable_cause=%q, want mention of 流动资产", res.UnavailableCause)
	}
	raw, err := json.Marshal(res)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"runway_months":null`) || !strings.Contains(string(raw), `"depletion_date":null`) {
		t.Fatalf("expected null JSON fields, got %s", string(raw))
	}

	// Also verify rigid = 0 returns empty cleanly.
	bZeroRigid := testShockBaseline("2026-11-21T15:00:00+08:00", 1000000, 500000, 400000, 0)
	resRigid, err := calculateShock(ShockInput{}, bZeroRigid)
	if err != nil {
		t.Fatal(err)
	}
	if resRigid.State != model.StateEmpty || !strings.Contains(resRigid.UnavailableCause, "刚性月支出") {
		t.Fatalf("zero rigid=%+v, want empty", resRigid)
	}
	t.Logf("ZERO_LIQUID_EMPTY_OK state=%s cause=%q", res.State, res.UnavailableCause)
}

// 6. 削减项延长 runway：单项削减精确延长 runway；多项削减使常规收支转正时标记 PreventsDepletion。
func TestShockCutCategoriesExtendRunway(t *testing.T) {
	// Baseline: liquid=2,000,000, outflow=1,000,000, income=800,000 => normalNet = 200,000/mo (runway = 10.0m).
	// Cuts: shopping=100,000/mo, subscription=120,000/mo.
	// Cutting shopping alone: normalNet = 100,000/mo => runway = 20.0m (+10.0m extension).
	// Cutting shopping + subscription: normalNet = -20,000 <= 0 => PreventsDepletion (infinite runway).
	b := testShockBaseline("2026-11-21T15:00:00+08:00", 2000000, 1000000, 800000, 500000,
		Cuttable{Category: "cat_shopping", Label: "购物", MonthlyMinor: 100000},
		Cuttable{Category: "cat_subscription", Label: "非刚性订阅", MonthlyMinor: 120000},
	)

	uncut, err := calculateShock(ShockInput{}, b)
	if err != nil {
		t.Fatal(err)
	}
	if uncut.RunwayMonthsJSON == nil || *uncut.RunwayMonthsJSON != 10.0 {
		t.Fatalf("uncut runway=%v, want 10.0", uncut.RunwayMonthsJSON)
	}
	// CuttableList must be sorted descending by MonthlyMinor: cat_subscription (120000) first, cat_shopping (100000) second.
	if len(uncut.CuttableList) != 2 || uncut.CuttableList[0].Category != "cat_subscription" || uncut.CuttableList[1].Category != "cat_shopping" {
		t.Fatalf("unexpected cuttable ordering: %+v", uncut.CuttableList)
	}
	// Shopping cut preview should report +10.0 months extension.
	shopCut := uncut.CuttableList[1]
	if shopCut.RunwayExtensionMonths == nil || *shopCut.RunwayExtensionMonths != 10.0 || shopCut.Selected {
		t.Fatalf("shopping cut preview=%+v, want extension=10.0 selected=false", shopCut)
	}

	// Apply shopping cut -> actual runway becomes 20.0 months.
	withShop, err := calculateShock(ShockInput{CutCategories: []string{"cat_shopping"}}, b)
	if err != nil {
		t.Fatal(err)
	}
	if withShop.RunwayMonthsJSON == nil || *withShop.RunwayMonthsJSON != 20.0 || withShop.MonthlyGapMinor != 100000 {
		t.Fatalf("withShop=%+v, want runway=20.0 gap=100000", withShop)
	}
	// With shopping selected, subscription cut now prevents depletion altogether!
	if !withShop.CuttableList[0].PreventsDepletion || withShop.CuttableList[0].RunwayExtensionMonths != nil {
		t.Fatalf("subscription cut when shopping selected=%+v, want PreventsDepletion=true", withShop.CuttableList[0])
	}

	// Apply both cuts -> no depletion.
	withBoth, err := calculateShock(ShockInput{CutCategories: []string{"cat_shopping", "cat_subscription"}}, b)
	if err != nil {
		t.Fatal(err)
	}
	if withBoth.MonthlyGapMinor != 0 || withBoth.RunwayMonthsJSON != nil || withBoth.DepletionDate != nil || withBoth.DepletionNote != "24 个月内不会见底" {
		t.Fatalf("withBoth=%+v, want solvent with no depletion", withBoth)
	}
	t.Logf("CUT_EXTEND_OK uncut=%.1f with_shop=%.1f both_note=%q", *uncut.RunwayMonthsJSON, *withShop.RunwayMonthsJSON, withBoth.DepletionNote)
}

// 7. 见底日期：验证整月锚定、月末截断（1月31日+1月=2月28日）与小数月天数向下取整。
func TestShockDepletionDateAnchoring(t *testing.T) {
	// 2026-01-31 + 1.0 month => 2026-02-28 (non-leap year month-end clamp).
	jan31 := time.Date(2026, 1, 31, 10, 0, 0, 0, model.Shanghai)
	if got := shockDate(jan31, 1.0); got != "2026-02-28" {
		t.Fatalf("jan31 + 1.0m = %q, want 2026-02-28", got)
	}
	// 2026-11-21 + 2.5 months:
	// month(2) = 2027-01-21, month(3) = 2027-02-21 (31 days); floor(0.5 * 31) = 15 days => 2027-02-05.
	nov21 := time.Date(2026, 11, 21, 15, 0, 0, 0, model.Shanghai)
	if got := shockDate(nov21, 2.5); got != "2027-02-05" {
		t.Fatalf("nov21 + 2.5m = %q, want 2027-02-05", got)
	}
	// End-to-end through calculateShock: liquid=750,000, rigid=300,000, stop=6 => 2.5 months => 2027-02-05.
	b := testShockBaseline("2026-11-21T15:00:00+08:00", 750000, 600000, 800000, 300000)
	res, err := calculateShock(ShockInput{IncomeStopMonths: 6}, b)
	if err != nil {
		t.Fatal(err)
	}
	if res.RunwayMonthsJSON == nil || *res.RunwayMonthsJSON != 2.5 || res.DepletionDate == nil || *res.DepletionDate != "2027-02-05" {
		t.Fatalf("res=%+v, want runway=2.5 date=2027-02-05", res)
	}
	t.Logf("DEPLETION_DATE_OK jan31_plus_1m=2026-02-28 nov21_plus_2.5m=%s", *res.DepletionDate)
}

// 8. 24 个月不见底：覆盖有限值 > 24 个月、边界恰好 24.0 个月、以及 +Inf 永不见底三种情况。
func TestShockBeyond24MonthsNoDepletion(t *testing.T) {
	// Finite > 24 months: liquid=5,000,000, normalNet=200,000 => 25.0 months.
	b25 := testShockBaseline("2026-11-21T15:00:00+08:00", 5000000, 1000000, 800000, 400000)
	res25, err := calculateShock(ShockInput{}, b25)
	if err != nil {
		t.Fatal(err)
	}
	if res25.RunwayMonthsJSON == nil || *res25.RunwayMonthsJSON != 25.0 {
		t.Fatalf("res25 runway=%v, want 25.0", res25.RunwayMonthsJSON)
	}
	if res25.DepletionDate != nil || res25.DepletionNote != "24 个月内不会见底" {
		t.Fatalf("res25 should suppress depletion_date beyond 24m: date=%v note=%q", res25.DepletionDate, res25.DepletionNote)
	}

	// Boundary == 24.0 months: liquid=4,800,000, normalNet=200,000 => 24.0 months -> still reports concrete date.
	b24 := testShockBaseline("2026-11-21T15:00:00+08:00", 4800000, 1000000, 800000, 400000)
	res24, err := calculateShock(ShockInput{}, b24)
	if err != nil {
		t.Fatal(err)
	}
	if res24.RunwayMonthsJSON == nil || *res24.RunwayMonthsJSON != 24.0 || res24.DepletionDate == nil || *res24.DepletionDate != "2028-11-21" {
		t.Fatalf("boundary 24.0m=%+v, want runway=24.0 date=2028-11-21", res24)
	}
	t.Logf("BEYOND_24M_OK runway_25_date=null note=%q boundary_24_date=%s", res25.DepletionNote, *res24.DepletionDate)
}

// 9. 输入边界校验与 ShockRunwayEnvelope 契约。
func TestShockInputValidationAndEnvelope(t *testing.T) {
	svc := loadDemoPlanningService(t)
	badInputs := []ShockInput{
		{IncomeStopMonths: -1},
		{IncomeStopMonths: 13},
		{OneOffMinor: -100},
		{FixedCostPct: -1},
		{FixedCostPct: 51},
		{CutCategories: []string{"cat_unknown"}},
		{CutCategories: []string{"cat_shopping", "cat_shopping"}},
	}
	for _, in := range badInputs {
		if _, err := svc.ShockRunway(in); !errors.Is(err, ledger.ErrInvalidArgument) {
			t.Fatalf("input %+v: err=%v, want ErrInvalidArgument", in, err)
		}
		env := svc.ShockRunwayEnvelope(in)
		if env.State != model.StateError || env.Error == nil || env.Error.Code != model.CodeInvalidArgument || env.Data != nil {
			t.Fatalf("envelope for %+v = %+v, want StateError YUNSHU_INVALID_ARGUMENT", in, env)
		}
	}

	envOK := svc.ShockRunwayEnvelope(ShockInput{IncomeStopMonths: 3, OneOffMinor: 1000000, FixedCostPct: 10})
	if envOK.State != model.StatePartial || envOK.Data == nil || envOK.Formula != "plan-shock-v1" || envOK.DataScope != "plan; dataset=demo; currency=CNY" {
		t.Fatalf("valid envelope=%+v", envOK)
	}
	if len(envOK.Refs) == 0 || envOK.RequestID == "" {
		t.Fatalf("envelope missing refs/request_id: %+v", envOK)
	}
	t.Logf("VALIDATION_ENVELOPE_OK invalid_cases=%d formula=%s scope=%s", len(badInputs), envOK.Formula, envOK.DataScope)
}

// 10. 真实账本未接入规划快照时返回 empty，绝不混入演示资产。
func TestShockLiveDatasetNeverMixesDemo(t *testing.T) {
	asOf := time.Date(2026, 11, 23, 18, 0, 0, 0, model.Shanghai)
	live := ForLiveShock(asOf)
	res, err := live.ShockRunway(ShockInput{IncomeStopMonths: 6})
	if err != nil {
		t.Fatalf("ForLiveShock: %v", err)
	}
	if res.State != model.StateEmpty || res.LiquidMinor != 0 || res.RunwayMonthsJSON != nil || res.DepletionDate != nil {
		t.Fatalf("live shock must return empty without demo numbers: %+v", res)
	}
	if !strings.Contains(res.UnavailableCause, "不会用演示数据代替") {
		t.Fatalf("unexpected live unavailable cause: %q", res.UnavailableCause)
	}
	env := live.ShockRunwayEnvelope(ShockInput{IncomeStopMonths: 6})
	if env.State != model.StateEmpty || env.DataScope != "plan; dataset=real; currency=CNY" || env.Data == nil {
		t.Fatalf("live envelope=%+v", env)
	}
	t.Logf("LIVE_HONEST_EMPTY_OK state=%s scope=%s", env.State, env.DataScope)
}
