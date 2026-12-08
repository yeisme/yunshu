package main

import (
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"
	"time"
	"yunshu/internal/testfixture"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/planning"
)

// Reconcile the migration catalog against SQLite, deterministic Go fixtures,
// and the new binding projections. Archive mock self-tests are not included.
func TestContractVectors(t *testing.T) {
	store := testStore(t)
	if err := store.Seed(buildReal()); err != nil {
		t.Fatal(err)
	}
	installTestStore(t, store)
	real, err := (Ledger{}).Today()
	if err != nil {
		t.Fatal(err)
	}
	demo := testfixture.Ledger().Today()
	empty, err := ledger.NewSnapshot(testAsOf, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	trend := (envelopeLedger{}).MonthlyTrend()
	var sheet planning.BalanceSheetScreen
	var input struct {
		planning.GoalsScreen
		AsOf string `json:"as_of"`
	}
	if err := json.Unmarshal(testfixture.PlanJSON(), &sheet); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(testfixture.PlanJSON(), &input); err != nil {
		t.Fatal(err)
	}
	plan := planning.NewLive(input.AsOf, input.Profile, input.Goals, input.Achieved, sheet.Assets, input.DataNote)
	goalTrip, err := plan.Simulate("goal_trip", 200000, 0)
	if err != nil {
		t.Fatal(err)
	}
	goalHouse, err := plan.Simulate("goal_house", 900000, 0)
	if err != nil {
		t.Fatal(err)
	}
	goalCar, err := plan.Simulate("goal_car", 150000, 0)
	if err != nil {
		t.Fatal(err)
	}
	zeroPace, err := plan.Simulate("goal_trip", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, negativePaceErr := plan.Simulate("goal_trip", -1, 0)
	goals := plan.GoalsEnvelope()
	balance := planning.BalanceSheetEnvelope(sheet)
	useDataset(t, "real")
	staleAsset := false
	for _, asset := range balance.Data.Assets {
		if asset.AssetID == "ast_a7" && asset.ValuationStatus == "stale" {
			staleAsset = true
		}
	}
	// Replay a null metric through the persisted fixture type and wire codec.
	var nullMetric planning.HealthPoint
	if err := json.Unmarshal([]byte(`{"metrics":{"dti":{"value":null,"tier":"unknown"}}}`), &nullMetric); err != nil {
		t.Fatal(err)
	}
	metricWire, err := json.Marshal(nullMetric.Metrics.Dti)
	if err != nil {
		t.Fatal(err)
	}
	direct := map[string]bool{
		"V001": amount(real.Data.Mtd.TotalMinor, 119750) && real.Data.Mtd.EntryCount == 3,
		"V002": empty.ContractMonthSpend().State == model.StateEmpty && empty.ContractMonthSpend().Data.TotalMinor == nil,
		"V008": real.Data.Comparison.State == "not_comparable" && real.Data.Comparison.Ratio == nil,
		"V015": real.Data.Daily[0].State == "observed",
		"V016": real.Data.Daily[1].State == "no_record",
		"V017": real.Data.Daily[21].State == "future",
		"V031": real.Data.MonthlyTrend[4].State == "missing_coverage" && real.Data.MonthlyTrend[4].TotalMinor == nil,
		"V062": real.Data.Budget.Ratio == nil,
		"V068": goalTrip.RequiredMonthlyMinor == 127000 && dateIs(goalTrip.ProjectedDate, "2027-01-10"),
		"V069": goalHouse.RequiredMonthlyMinor == 1033200 && dateIs(goalHouse.ProjectedDate, "2030-03-10"),
		"V070": goalCar.RequiredMonthlyMinor == 371700 && dateIs(goalCar.ProjectedDate, "2029-05-10"),
		"V075": hasUnlinkedNull(sheet.Liabilities),
	}
	var sumShares float64
	for _, cat := range real.Data.Categories {
		if cat.Share != nil {
			sumShares += *cat.Share
		}
	}
	rewrite := map[string]bool{
		"V003": demo.Data.Mtd.TotalMinor != nil && *demo.Data.Mtd.TotalMinor > 0,
		"V006": amount(real.Data.Mtd.TotalMinor, 119750) && real.Data.Pending.Count == 1,
		"V009": demo.Data.Comparison.State == "comparable" && demo.Data.Comparison.Ratio != nil,
		"V012": real.Data.Comparison.State == "not_comparable",
		"V019": real.Data.Daily[21].AmountMinor == nil,
		"V023": real.Data.Weekly[0].WeekStart == "2026-10-26",
		"V024": real.Data.Weekly[0].MonthOverlap,
		"V030": len(real.Data.MonthlyTrend) == 6 && real.Data.MonthlyTrend[5].IsCurrent,
		"V033": amount(real.Data.MonthlyTrend[5].TotalMinor, 119750),
		"V036": real.Data.MonthlyTrend[5].Month == "2026-11",
		"V037": trend.Formula == "agg-v1" && trend.Data != nil && len(*trend.Data) == 6,
		"V038": real.Data.Categories[0].CategoryID == "uncategorized",
		"V039": math.Abs(sumShares-1) < 1e-9,
		"V043": real.Data.Categories[0].DeltaMinor == nil,
		"V047": real.Data.Pending.Count == 1 && amount(real.Data.Pending.AmountMinor, 2150),
		"V048": demo.Data.Pending.Count > 0 && demo.Data.Pending.AmountMinor != nil && *demo.Data.Pending.AmountMinor > 0,
		"V049": amount(real.Data.Mtd.TotalMinor, 119750) && amount(real.Data.Pending.AmountMinor, 2150),
		"V050": real.Data.Pending.Items[0].PendingReason == "source_conflict",
		"V051": empty.PendingQueue().Cleared,
		"V053": real.Data.RecentEntries[0].OccurredAt == "2026-11-05T14:06:00+08:00",
		"V058": real.Data.RecentEntries[0].Revision == 1 && real.Data.RecentEntries[0].SourceRefCount == 1,
		"V059": demo.Data.SourceCoverage.State == "partial" && demo.Data.SourceCoverage.Covered == 2 && demo.Data.SourceCoverage.Required == 3,
		"V060": empty.Today().Data.SourceCoverage.State == "empty",
		"V061": real.Data.Budget.State == "unavailable",
		"V064": len(real.Meta.SourceRefs) == 3,
		"V065": (envelopeLedger{}).Today().Formula == "agg-v1",
		"V066": goals.Data != nil && goals.Data.AssumptionSetID == "asm_real_sqlite" && len(goals.Data.Goals) == 3,
		"V067": goals.Formula == "plan-v1",
		"V071": zeroPace.Never && zeroPace.ProjectedDate == nil,
		"V072": negativePaceErr != nil,
		"V073": goalHouse.LateMonths != nil && math.Abs(*goalHouse.LateMonths-4.27) < 1e-9,
		"V074": sheet.Health[0].Metrics.NetWorthMinor == 46347635,
		"V076": nullMetric.Metrics.Dti.Value == nil && strings.Contains(string(metricWire), `"value":null`),
		"V077": staleAsset,
		// v21 now explicitly names balance-v1; see CONTRACT.md §6.1.
		"V078": balance.Formula == "balance-v1",
		"V079": allQueriesHaveEnvelopeMetadata(t),
	}
	for id, ok := range aggregationVectors(t) {
		if _, exists := rewrite[id]; exists {
			t.Fatalf("duplicate assertion %s", id)
		}
		rewrite[id] = ok
	}
	raw, err := os.ReadFile("../design/contract/vectors.md")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	blocked := 0
	differences := 0
	for _, line := range strings.Split(string(raw), "\n") {
		cells := strings.Split(line, "|")
		if len(cells) < 7 {
			continue
		}
		id := strings.TrimSpace(cells[1])
		if len(id) != 4 || !strings.HasPrefix(id, "V") {
			continue
		}
		if seen[id] {
			t.Fatalf("duplicate catalog vector %s", id)
		}
		seen[id] = true
		check, ok := direct[id]
		if !ok {
			check, ok = rewrite[id]
		}
		if !ok {
			blocked++
			t.Run(id, func(t *testing.T) {
				t.Skip("catalog entry has no Go assertion")
			})
			continue
		}
		if !check {
			differences++
		}
		t.Run(id, func(t *testing.T) {
			if !check {
				t.Fatalf("expected %s", strings.TrimSpace(cells[5]))
			}
		})
	}
	if len(seen) != 79 || len(direct)+len(rewrite)+blocked != 79 {
		t.Fatalf("vector catalog mismatch: %d, blocked=%d", len(seen), blocked)
	}
	t.Logf("VECTORS_EXECUTED=%d DIFFERENCES=%d BLOCKED_REWRITE=%d", 79-blocked, differences, blocked)
}

func allQueriesHaveEnvelopeMetadata(t *testing.T) bool {
	t.Helper()
	l, p := envelopeLedger{}, envelopePlanner{}
	realGoals := p.Goals()
	if realGoals.DataScope != "plan; dataset=real" {
		return false
	}
	results := []any{l.Today(), l.MonthSpend(), l.Compare(), l.DailyExpense(), l.WeeklyExpense(), l.MonthlyTrend(), l.CategoryBreakdown(), l.PendingQueue(), l.Entries("", "", "all", 10),
		realGoals, (envelopeBalanceSheet{}).Snapshot(), (envelopeWorkspace{}).Info()}
	seen := map[string]bool{}
	for _, result := range results {
		raw, err := json.Marshal(result)
		if err != nil {
			t.Fatal(err)
		}
		var header model.Envelope[json.RawMessage]
		if err = json.Unmarshal(raw, &header); err != nil {
			t.Fatal(err)
		}
		if header.Data == nil || header.Error != nil || header.RequestID == "" || seen[header.RequestID] || header.Timezone != "Asia/Shanghai" || header.DataScope == "" || header.Formula == "" || header.Warnings == nil || header.Refs == nil {
			return false
		}
		if _, err := time.Parse(time.RFC3339, header.AsOf); err != nil {
			return false
		}
		if strings.Contains(string(raw), `"meta":`) {
			return false
		}
		if header.State == model.StatePartial && (len(header.Coverage.MissingRanges) == 0 || len(header.Warnings) == 0) {
			return false
		}
		seen[header.RequestID] = true
	}
	return true
}

func amount(got *int64, want int64) bool   { return got != nil && *got == want }
func dateIs(got *string, want string) bool { return got != nil && *got == want }
func hasUnlinkedNull(ls []planning.Liability) bool {
	for _, l := range ls {
		if l.LinkStatus == "unlinked" && l.BalanceMinor == nil {
			return true
		}
	}
	return false
}

func TestLedgerEnvelopeRolloutFlagAndLegacyIsolation(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)
	t.Setenv("YUNSHU_LEDGER_ENVELOPE", "")
	t.Setenv("MYGO_GENERATE", "")
	if !envelopeBindingEnabled() {
		t.Fatal("envelope must be registered by default")
	}
	t.Setenv("YUNSHU_LEDGER_ENVELOPE", "0")
	if envelopeBindingEnabled() {
		t.Fatal("explicit legacy-only registration not respected")
	}
	old, err := (Ledger{}).Today()
	if err != nil || old.Meta.CoverageState != "empty" {
		t.Fatalf("legacy=%+v: %v", old, err)
	}
	t.Setenv("YUNSHU_LEDGER_ENVELOPE", "1")
	if !envelopeBindingEnabled() {
		t.Fatal("new flag not respected")
	}
	got := (envelopeLedger{}).Today()
	if got.State != "empty" || got.Data == nil || got.Data.Mtd.TotalMinor != nil || got.Data.Pending.AmountMinor != nil || got.Timezone != "Asia/Shanghai" || got.DataScope == "" {
		t.Fatalf("envelope=%+v", got)
	}
	raw, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{`"meta":`, `"budget":`, `"source_coverage":`} {
		if strings.Contains(string(raw), forbidden) {
			t.Fatalf("mixed legacy metadata %s: %s", forbidden, raw)
		}
	}
	t.Log("ENVELOPE_FLAG_OK legacy=meta envelope=timezone,data_scope pending.amount_minor=null")
}
