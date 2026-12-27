package ledger

import (
	"reflect"
	"strings"
	"testing"
	"time"
	"yunshu/internal/model"
)

// §3.1 M1–M13: 手工记账按天建源（src_manual_<date>）是事件型来源，不代表外部馈送覆盖到哪天，
// 因此永远不产生「只覆盖到」告警，也不把 coverage_state 降为 partial。
var manualAsOf = time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)

// dailyManualSources builds the per-day manual sources app/entry.go:453 creates.
func dailyManualSources(days ...string) []model.Source {
	out := make([]model.Source, 0, len(days))
	for _, day := range days {
		out = append(out, manualSource("src_manual_"+day, "手工记账", "manual", day, day))
	}
	return out
}

func manualSource(id, name, sourceType string, start, end string) model.Source {
	s := model.Source{SourceID: id, Name: name, SourceType: sourceType, Status: "active"}
	if start != "" {
		s.CoverageStart = strp(start)
	}
	if end != "" {
		s.CoverageEnd = strp(end)
	}
	if start != "" {
		s.LastSuccessAt = strp(start + "T09:00:00+08:00")
	}
	return s
}

// fourteenManualDays is M2's fixture: 12-01 through 12-14, one source per day.
func fourteenManualDays() []model.Source {
	days := make([]string, 0, 14)
	for day := 1; day <= 14; day++ {
		days = append(days, time.Date(2026, 12, day, 0, 0, 0, 0, model.Shanghai).Format(time.DateOnly))
	}
	return dailyManualSources(days...)
}

func monthSpendFor(t *testing.T, sources []model.Source) model.MtdExpense {
	t.Helper()
	d, err := NewSnapshot(manualAsOf, nil, sources, nil)
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	return d.MonthSpend()
}

func TestMonthSpendManualSourceWarnings(t *testing.T) {
	csvFull := manualSource("src_cmb", "招行账单", "csv", "2026-11-01", "2026-12-15")
	csvLag := manualSource("src_cmb", "招行账单", "csv", "2026-11-01", "2026-12-10")
	csvNoCoverage := model.Source{SourceID: "src_cmb", Name: "招行账单", SourceType: "csv", Status: "active"}

	eighteen := append(fourteenManualDays(), dailyManualSources("2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18")...)

	tests := []struct {
		id, name       string
		sources        []model.Source
		wantState      string
		wantWarnings   []string
		wantNilTotal   bool
		wantRequiredAt *int
	}{
		{id: "M1", name: "no sources stays empty", sources: nil, wantState: "empty",
			wantWarnings: []string{"还没有账单，导入第一份"}, wantNilTotal: true},
		{id: "M2", name: "only 14 per-day manual sources", sources: fourteenManualDays(), wantState: "complete", wantWarnings: []string{}},
		{id: "M3", name: "only src_manual_subscriptions without coverage", wantState: "complete", wantWarnings: []string{},
			sources: []model.Source{manualSource("src_manual_subscriptions", "手工订阅管理", "manual", "", "")}},
		{id: "M4", name: "csv covers as_of plus 18 manual days", wantState: "complete", wantWarnings: []string{},
			sources: append([]model.Source{csvFull}, eighteen...), wantRequiredAt: intPtr(1)},
		{id: "M5", name: "csv lags behind, manual sources are silent", wantState: "partial",
			wantWarnings: []string{"招行账单 只覆盖到 2026-12-10"},
			sources:      append([]model.Source{csvLag}, eighteen...)},
		{id: "M6", name: "csv without coverage_end still warns", wantState: "partial",
			wantWarnings: []string{"招行账单 只覆盖到 —"},
			sources:      append([]model.Source{csvNoCoverage}, fourteenManualDays()...)},
	}
	for _, tc := range tests {
		t.Run(tc.id+" "+tc.name, func(t *testing.T) {
			out := monthSpendFor(t, tc.sources)
			if out.Meta.CoverageState != tc.wantState {
				t.Fatalf("coverage_state = %q, want %q (warnings %v)", out.Meta.CoverageState, tc.wantState, out.Meta.Warnings)
			}
			if !reflect.DeepEqual(out.Meta.Warnings, tc.wantWarnings) {
				t.Fatalf("warnings = %v, want %v", out.Meta.Warnings, tc.wantWarnings)
			}
			if tc.wantNilTotal && out.TotalMinor != nil {
				t.Fatalf("total_minor = %d, want nil", *out.TotalMinor)
			}
			if !tc.wantNilTotal && out.TotalMinor == nil {
				t.Fatal("total_minor = nil, want a value")
			}
			for _, w := range out.Meta.Warnings {
				if strings.Contains(w, "手工记账 只覆盖到") || strings.Contains(w, "手工订阅管理 只覆盖到") {
					t.Fatalf("event source produced a lag warning: %v", out.Meta.Warnings)
				}
			}
			if tc.wantRequiredAt != nil {
				d, err := NewSnapshot(manualAsOf, nil, tc.sources, nil)
				if err != nil {
					t.Fatal(err)
				}
				if sc := d.coverage(); sc.Required != *tc.wantRequiredAt {
					t.Fatalf("required = %d, want %d", sc.Required, *tc.wantRequiredAt)
				}
			}
		})
	}
}

// M5/M6 guard: a lagging feed yields exactly one warning, no matter how many manual sources exist.
func TestMonthSpendManualSourceWarnsOnlyForFeed(t *testing.T) {
	sources := append([]model.Source{manualSource("src_cmb", "招行账单", "csv", "2026-11-01", "2026-12-10")}, fourteenManualDays()...)
	out := monthSpendFor(t, sources)
	if len(out.Meta.Warnings) != 1 {
		t.Fatalf("warnings = %v, want exactly 1", out.Meta.Warnings)
	}
}

// M12: Today() inherits MonthSpend's coverage state and carries no manual-source warning.
func TestMonthSpendManualTodayConsistent(t *testing.T) {
	d, err := NewSnapshot(manualAsOf, nil, fourteenManualDays(), nil)
	if err != nil {
		t.Fatal(err)
	}
	screen := d.Today()
	if screen.Data.SourceCoverage.State != "complete" {
		t.Fatalf("source_coverage.state = %q, want complete", screen.Data.SourceCoverage.State)
	}
	if screen.Meta.CoverageState != d.MonthSpend().Meta.CoverageState {
		t.Fatalf("today coverage_state = %q, month spend = %q", screen.Meta.CoverageState, d.MonthSpend().Meta.CoverageState)
	}
	for _, w := range screen.Meta.Warnings {
		if strings.Contains(w, "只覆盖到") {
			t.Fatalf("today carries a manual-source lag warning: %v", screen.Meta.Warnings)
		}
	}

	// A feed-only ledger keeps the pre-change behaviour of both screens.
	feed, err := NewSnapshot(manualAsOf, nil, []model.Source{manualSource("src_cmb", "招行账单", "csv", "2026-12-01", "2026-12-15")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := feed.Today().Data.SourceCoverage; got.State != "complete" || got.Required != 1 || got.Covered != 1 {
		t.Fatalf("feed-only source_coverage = %+v", got)
	}
}

func TestSourceCoverageManualOnlyIsComplete(t *testing.T) {
	csvFull := manualSource("src_cmb", "招行账单", "csv", "2026-11-01", "2026-12-15")
	eighteen := append(fourteenManualDays(), dailyManualSources("2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18")...)
	reversal := manualSource("src_reversal_2026-12-03", "账目反向冲销", "manual", "2026-12-03", "2026-12-03")
	foreignCard := manualSource("src_manual_foreign", "外币卡", "manual", "2026-06-01", "2026-11-25")

	tests := []struct {
		id, name  string
		sources   []model.Source
		wantState string
		required  int
		covered   int
	}{
		{id: "M2", name: "per-day manual sources are complete", sources: fourteenManualDays(), wantState: "complete", required: 0, covered: 0},
		{id: "M3", name: "manual source without coverage is complete", wantState: "complete", required: 0, covered: 0,
			sources: []model.Source{manualSource("src_manual_subscriptions", "手工订阅管理", "manual", "", "")}},
		{id: "M4", name: "only the csv feed is required", wantState: "complete", required: 1, covered: 1,
			sources: append([]model.Source{csvFull}, eighteen...)},
		{id: "M7", name: "reversal day source is complete", sources: []model.Source{reversal}, wantState: "complete", required: 0, covered: 0},
		{id: "M8", name: "named manual source outside the window is complete", sources: []model.Source{foreignCard}, wantState: "complete", required: 0, covered: 0},
		{id: "M9", name: "manual only ledger", sources: fourteenManualDays(), wantState: "complete", required: 0, covered: 0},
	}
	for _, tc := range tests {
		t.Run(tc.id+" "+tc.name, func(t *testing.T) {
			d, err := NewSnapshot(manualAsOf, nil, tc.sources, nil)
			if err != nil {
				t.Fatal(err)
			}
			sc := d.coverage()
			if sc.State != tc.wantState || sc.Required != tc.required || sc.Covered != tc.covered {
				t.Fatalf("source_coverage = %+v, want state %q required %d covered %d", sc, tc.wantState, tc.required, tc.covered)
			}
		})
	}
}

// M10: the merged row carries min(start), max(end), max(last_success_at), and sits last.
func TestSourceCoverageManualMergedRow(t *testing.T) {
	sources := []model.Source{
		manualSource("src_cmb", "招行账单", "csv", "2026-11-01", "2026-12-15"),
		manualSource("src_manual_2026-12-05", "手工记账", "manual", "2026-12-05", "2026-12-05"),
		manualSource("src_manual_2026-12-01", "手工记账", "manual", "2026-12-01", "2026-12-01"),
		manualSource("src_manual_foreign", "外币卡", "manual", "2026-06-01", "2026-11-25"),
		manualSource("src_reversal_2026-12-03", "账目反向冲销", "manual", "2026-12-03", "2026-12-03"),
	}
	got := displaySources(sources)
	order := make([]string, 0, len(got))
	for _, s := range got {
		order = append(order, s.SourceID)
	}
	wantOrder := []string{"src_cmb", "src_manual_foreign", "src_manual", "src_reversal"}
	if !reflect.DeepEqual(order, wantOrder) {
		t.Fatalf("display order = %v, want %v", order, wantOrder)
	}
	merged := got[len(got)-2]
	if merged.Name != "手工记账" || merged.SourceType != "manual" || merged.Status != "active" ||
		deref(merged.CoverageStart) != "2026-12-01" || deref(merged.CoverageEnd) != "2026-12-05" {
		t.Fatalf("merged manual row = %+v", merged)
	}
	if merged.LastSuccessAt == nil || *merged.LastSuccessAt != "2026-12-05T09:00:00+08:00" {
		t.Fatalf("merged last_success_at = %v, want max", deref(merged.LastSuccessAt))
	}
	// M7: the reversal row is merged too, and keeps its own label.
	reversal := got[len(got)-1]
	if reversal.SourceID != "src_reversal" || reversal.Name != "账目冲销" || deref(reversal.CoverageStart) != "2026-12-03" {
		t.Fatalf("merged reversal row = %+v", reversal)
	}
	// M8: a named manual source is not merged and keeps its own name.
	if got[1].SourceID != "src_manual_foreign" || got[1].Name != "外币卡" {
		t.Fatalf("named manual source = %+v, want untouched", got[1])
	}
	// MonthSpend ignores all of them: only the full csv feed is compared.
	if out := monthSpendFor(t, sources); out.Meta.CoverageState != "complete" || len(out.Meta.Warnings) != 0 {
		t.Fatalf("month spend = %q %v, want complete with no warnings", out.Meta.CoverageState, out.Meta.Warnings)
	}
}

// M11: a day recorded by hand is covered, so DailyExpense reports observed/no_record, never unavailable.
func TestDailyExpenseManualSourceNotUnavailable(t *testing.T) {
	entries := []model.LedgerEntry{
		{EntryID: "led_1", OccurredAt: "2026-12-03T12:00:00+08:00", Currency: "CNY", AmountMinor: 2600, Direction: "expense", Status: "confirmed"},
		{EntryID: "led_2", OccurredAt: "2026-12-05T09:00:00+08:00", Currency: "CNY", AmountMinor: 1800, Direction: "expense", Status: "confirmed"},
	}
	d, err := NewSnapshot(manualAsOf, entries, dailyManualSources("2026-12-03", "2026-12-05"), nil)
	if err != nil {
		t.Fatal(err)
	}
	states := map[string]string{}
	for _, p := range d.DailyExpense() {
		states[p.BusinessDate] = p.State
	}
	for _, day := range []string{"2026-12-03", "2026-12-05"} {
		if states[day] != "observed" {
			t.Fatalf("%s = %q, want observed", day, states[day])
		}
	}
	// Days nobody recorded by hand stay gaps: the manual merge must not widen coverage.
	if states["2026-12-04"] != "unavailable" || states["2026-12-10"] != "unavailable" {
		t.Fatalf("daily states = %v, want 12-04 and 12-10 unavailable", states)
	}
	if !d.coveredRange(time.Date(2026, 12, 5, 0, 0, 0, 0, model.Shanghai), time.Date(2026, 12, 6, 0, 0, 0, 0, model.Shanghai)) {
		t.Fatal("coveredRange ignored the manual sources")
	}
	// A manually covered day without any entry is no_record, not unavailable.
	quiet, err := NewSnapshot(manualAsOf, nil, dailyManualSources("2026-12-04"), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range quiet.DailyExpense() {
		if p.BusinessDate == "2026-12-04" && p.State != "no_record" {
			t.Fatalf("12-04 = %q, want no_record", p.State)
		}
	}
}

// M13: the contract envelopes keep their pre-change shape (R6) for both feed-only and mixed ledgers.
func TestSourceCoverageManualContracts(t *testing.T) {
	entry := model.LedgerEntry{EntryID: "led_1", OccurredAt: "2026-12-05T12:00:00+08:00", Currency: "CNY", AmountMinor: 12000, Direction: "expense", Status: "confirmed"}
	feed := manualSource("src_cmb", "招行账单", "csv", "2026-10-01", "2026-12-31")
	mixed := append([]model.Source{feed}, fourteenManualDays()...)

	for name, sources := range map[string][]model.Source{"feed-only": {feed}, "mixed": mixed} {
		t.Run(name, func(t *testing.T) {
			d, err := NewSnapshot(manualAsOf, []model.LedgerEntry{entry}, sources, nil)
			if err != nil {
				t.Fatal(err)
			}
			today := d.ContractToday()
			if today.State != model.StateComplete || today.Error != nil {
				t.Fatalf("ContractToday = %+v", today)
			}
			if len(today.Coverage.MissingRanges) != 0 {
				t.Fatalf("ContractToday missing ranges = %v", today.Coverage.MissingRanges)
			}
			mtd := d.ContractMonthSpend()
			if mtd.State != model.StateComplete || mtd.Data == nil || mtd.Data.TotalMinor == nil || *mtd.Data.TotalMinor != 12000 {
				t.Fatalf("ContractMonthSpend = %+v", mtd)
			}
			legacy := d.MonthSpend()
			if *mtd.Data.TotalMinor != *legacy.TotalMinor || legacy.Meta.CoverageState != "complete" {
				t.Fatalf("contract total %d != legacy %d (state %q)", *mtd.Data.TotalMinor, *legacy.TotalMinor, legacy.Meta.CoverageState)
			}
			// R6: weekly/monthly aggregates and the day ring are driven by covered(day), unchanged.
			for _, w := range d.WeeklyExpense() {
				if w.WeekStart == "2026-12-01" && w.State == "unavailable" {
					t.Fatalf("week = %+v, want covered", w)
				}
			}
			if trend := d.MonthlyTrend(); len(trend) == 0 {
				t.Fatal("MonthlyTrend lost its window")
			}
			if cov := d.todayCoverage(); cov.CoveredDays == 0 {
				t.Fatalf("today coverage ring = %+v", cov)
			}
		})
	}
}

func intPtr(v int) *int { return &v }
