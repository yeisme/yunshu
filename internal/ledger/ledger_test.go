package ledger

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"yunshu/internal/model"
)

// RFC-5.2(a): every pending row carries its own direction, so a client never has to
// borrow it from a second list to sign the amount.
func TestPendingQueueDirection(t *testing.T) {
	row := func(id, day, direction, status string, amount int64) model.LedgerEntry {
		return model.LedgerEntry{EntryID: id, OccurredAt: "2026-11-" + day + "T10:00:00+08:00", Currency: "CNY",
			AmountMinor: amount, Direction: direction, Status: status, PendingReason: strp("missing_evidence")}
	}
	d, err := NewSnapshot(asOf, []model.LedgerEntry{
		row("p_expense", "02", "expense", "pending", 1900),
		row("p_income", "03", "income", "pending", 2000),
		row("p_refund", "04", "refund", "pending", 3000),
		row("p_transfer", "05", "transfer", "pending", 10000),
		row("c_expense", "06", "expense", "confirmed", 99999),
		row("x_expense", "07", "expense", "excluded", 99999),
	}, []model.Source{{SourceID: "src", CoverageStart: strp("2026-11-01"), CoverageEnd: strp("2026-11-21")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	q := d.PendingQueue()
	got := map[string]string{}
	for _, item := range q.Items {
		got[item.EntryID] = item.Direction
	}
	want := map[string]string{"p_expense": "expense", "p_income": "income", "p_refund": "refund", "p_transfer": "transfer"}
	if q.Count != 4 || q.Cleared || !reflect.DeepEqual(got, want) {
		t.Fatalf("pending queue directions = %v (count %d), want %v", got, q.Count, want)
	}
	// D4 (spec/aggregation.md §8): mixed directions must NOT be summed into a scalar AmountMinor.
	if q.AmountMinor != nil {
		t.Fatalf("pending amount_minor = %v, want nil for mixed directions", *q.AmountMinor)
	}
	wantGroups := []model.PendingGroup{
		{Direction: "expense", Currency: "CNY", Count: 1, AmountMinor: 1900},
		{Direction: "income", Currency: "CNY", Count: 1, AmountMinor: 2000},
		{Direction: "refund", Currency: "CNY", Count: 1, AmountMinor: 3000},
		{Direction: "transfer", Currency: "CNY", Count: 1, AmountMinor: 10000},
	}
	if !reflect.DeepEqual(q.Groups, wantGroups) {
		t.Fatalf("pending groups = %+v, want %+v", q.Groups, wantGroups)
	}
	if !reflect.DeepEqual(q.Warnings, []string{"pending_mixed_directions"}) {
		t.Fatalf("pending warnings = %v, want [pending_mixed_directions]", q.Warnings)
	}
	// The legacy Today screen and its envelope payload carry the same items, groups, and warnings.
	if screen := d.Today(); !reflect.DeepEqual(screen.Data.Pending.Items, q.Items) || !reflect.DeepEqual(screen.Data.Pending.Groups, wantGroups) {
		t.Fatalf("Today pending = %+v", screen.Data.Pending)
	}
	env := d.todayEnvelope()
	if env.Data == nil || !reflect.DeepEqual(env.Data.Pending.Items, q.Items) || env.Data.Pending.AmountMinor != nil {
		t.Fatalf("today envelope pending = %+v", env.Data)
	}
	if !containsWarning(env.Warnings, "pending_mixed_directions") {
		t.Fatalf("today envelope warnings = %v, want pending_mixed_directions", env.Warnings)
	}
	if cp := d.ContractPending(); cp.Data == nil || cp.Data.AmountMinor != nil || !reflect.DeepEqual(cp.Data.Groups, wantGroups) || !containsWarning(cp.Warnings, "pending_mixed_directions") {
		t.Fatalf("ContractPending = %+v", cp)
	}
	// Wire format: present for every real row, omitted when unknown (older snapshots).
	raw, err := json.Marshal(q.Items)
	if err != nil {
		t.Fatal(err)
	}
	for _, direction := range []string{"expense", "income", "refund", "transfer"} {
		if !strings.Contains(string(raw), `"direction":"`+direction+`"`) {
			t.Fatalf("encoded items lack direction %s: %s", direction, raw)
		}
	}
	if raw, err = json.Marshal(model.PendingItem{EntryID: "older"}); err != nil || strings.Contains(string(raw), `"direction"`) {
		t.Fatalf("unknown direction must be omitted: %s %v", raw, err)
	}
	t.Logf("PENDING_DIRECTION_OK %s", raw)
}

// D2: a non-positive disposable has no meaningful ratio. Dividing by it produced
// ±Inf or NaN, which encoding/json rejects, so the whole Today payload failed to encode.
func TestBudgetZeroDisposable(t *testing.T) {
	cases := []struct {
		name                string
		income, debt, spent int64
		disposable          int64
		observed            bool
	}{
		{"zero disposable, spend would be +Inf", 131079, 131079, 523400, 0, false},
		{"zero disposable, no spend would be NaN", 131079, 131079, 0, 0, false},
		{"zero disposable, net refund would be -Inf", 131079, 131079, -2000, 0, false},
		{"negative disposable would invert the ratio", 100000, 131079, 523400, -31079, false},
		{"positive disposable", 2400000, 131079, 523400, 2268921, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			d := &Dataset{incomeMinor: &c.income, debtServiceMinor: c.debt, incomeBasis: "测试口径"}
			b := d.budget(c.spent)
			if b.DisposableMinor == nil || *b.DisposableMinor != c.disposable || b.SpentMinor == nil || *b.SpentMinor != c.spent || b.Basis != "测试口径" {
				t.Fatalf("budget = %+v", b)
			}
			if c.observed {
				want := float64(c.spent) / float64(c.disposable)
				if b.State != "observed" || b.Ratio == nil || *b.Ratio != want || b.UnavailableCause != "" {
					t.Fatalf("observed budget = %+v", b)
				}
			} else if b.State != "unavailable" || b.Ratio != nil || b.UnavailableCause != disposableNotPositive {
				t.Fatalf("non-positive disposable = %+v", b)
			}
			raw, err := json.Marshal(b)
			if err != nil {
				t.Fatalf("budget must encode: %v", err)
			}
			if !c.observed && !strings.Contains(string(raw), `"ratio":null`) {
				t.Fatalf("ratio must be null: %s", raw)
			}
			t.Logf("%s", raw)
		})
	}
	if b := (&Dataset{incomeBasis: "没有工资类入账记录"}).budget(100); b.State != "unavailable" || b.DisposableMinor != nil || b.Ratio != nil {
		t.Fatalf("missing income basis changed: %+v", b)
	}
	// End to end: the shipped demo profile with its debt service raised to the income.
	d := Demo()
	d.debtServiceMinor = *d.incomeMinor
	screen := d.Today()
	if screen.Data.Budget.State != "unavailable" || screen.Data.Budget.Ratio != nil {
		t.Fatalf("demo budget = %+v", screen.Data.Budget)
	}
	if _, err := json.Marshal(screen); err != nil {
		t.Fatalf("Today screen must encode: %v", err)
	}
	if _, err := json.Marshal(d.todayEnvelope()); err != nil {
		t.Fatalf("Today envelope must encode: %v", err)
	}
}

func TestDatasetEffectiveCNYMinorSettledVsUnsettled(t *testing.T) {
	asOf := time.Date(2026, 11, 25, 18, 0, 0, 0, model.Shanghai)
	covStart := "2026-06-01"
	covEnd := "2026-11-25"
	sources := []model.Source{{
		SourceID:      "src_card",
		Name:          "外币卡",
		SourceType:    "manual",
		CoverageStart: &covStart,
		CoverageEnd:   &covEnd,
		Status:        "active",
	}}
	accounts := map[string]model.Account{
		"acct_usd": {AccountID: "acct_usd", Name: "USD Card", AccountType: "card", Currency: "USD", Status: "active"},
		"acct_cny": {AccountID: "acct_cny", Name: "CNY Card", AccountType: "card", Currency: "CNY", Status: "active"},
	}
	cnyCur := "CNY"
	settledAmt := int64(71824)
	catCloud := "cat_cloud"
	occ1 := time.Date(2026, 11, 10, 10, 0, 0, 0, model.Shanghai)
	occ2 := time.Date(2026, 11, 12, 10, 0, 0, 0, model.Shanghai)

	settledEntries := []model.LedgerEntry{
		{
			EntryID: "led_cny_1", OccurredAt: occ1.Format(time.RFC3339), BusinessDate: "2026-11-10",
			OccurredAtEpochMS: occ1.UnixMilli(), AmountMinor: 10000, Currency: "CNY",
			Direction: "expense", AccountID: "acct_cny", CategoryID: &catCloud, Status: "confirmed", SourceRefs: []string{"src_card"}, Revision: 1,
		},
		{
			EntryID: "led_usd_settled", OccurredAt: occ2.Format(time.RFC3339), BusinessDate: "2026-11-12",
			OccurredAtEpochMS: occ2.UnixMilli(), AmountMinor: 9900, Currency: "USD",
			Direction: "expense", AccountID: "acct_usd", CategoryID: &catCloud, Status: "confirmed", SourceRefs: []string{"src_card"}, Revision: 1,
			SettlementCurrency: &cnyCur, SettlementAmountMinor: &settledAmt,
		},
	}

	ds, err := NewSnapshot(asOf, settledEntries, sources, accounts)
	if err != nil {
		t.Fatal(err)
	}
	today := ds.ContractToday()
	if today.State != model.StateComplete || today.Data == nil || today.Data.Mtd.TotalMinor == nil || *today.Data.Mtd.TotalMinor != 81824 {
		t.Fatalf("ContractToday settled foreign = %+v, want 81824", today)
	}
	mtd := ds.ContractMonthSpend()
	if mtd.State != model.StateComplete || mtd.Data == nil || mtd.Data.TotalMinor == nil || *mtd.Data.TotalMinor != 81824 {
		t.Fatalf("ContractMonthSpend settled foreign = %+v, want 81824", mtd)
	}
	cats := ds.ContractCategories()
	if cats.State != model.StateComplete || len(*cats.Data) == 0 || (*cats.Data)[0].AmountMinor != 81824 {
		t.Fatalf("ContractCategories settled foreign = %+v, want 81824", cats)
	}
	trend := ds.ContractMonthlyTrend()
	if trend.State != model.StateComplete || (*trend.Data)[len(*trend.Data)-1].TotalMinor == nil || *(*trend.Data)[len(*trend.Data)-1].TotalMinor != 81824 {
		t.Fatalf("ContractMonthlyTrend settled foreign = %+v, want 81824", trend)
	}

	// Unsettled USD entry must STILL fail closed with YUNSHU_CURRENCY_MIXED.
	unsettled := append(settledEntries, model.LedgerEntry{
		EntryID: "led_usd_unsettled", OccurredAt: occ2.Format(time.RFC3339), BusinessDate: "2026-11-12",
		OccurredAtEpochMS: occ2.UnixMilli(), AmountMinor: 1500, Currency: "USD",
		Direction: "expense", AccountID: "acct_usd", Status: "confirmed", SourceRefs: []string{"src_card"}, Revision: 1,
	})
	dsMixed, err := NewSnapshot(asOf, unsettled, sources, accounts)
	if err != nil {
		t.Fatal(err)
	}
	mixedToday := dsMixed.ContractToday()
	if mixedToday.State != model.StateError || mixedToday.Error == nil || mixedToday.Error.Code != model.CodeCurrencyMixed {
		t.Fatalf("unsettled foreign ContractToday = %+v, want YUNSHU_CURRENCY_MIXED", mixedToday)
	}

	// Configuring USD fallback rate (720/100) converts the $15.00 unsettled entry to ¥108.00 (10800),
	// while settled USD still keeps its exact settlement amount (71824): 10000 + 71824 + 10800 = 92624.
	dsMixed.SetFXFallbackRates(map[string]model.FXRateRational{
		"USD": {RateNum: 720, RateDen: 100},
	})
	fallbackToday := dsMixed.ContractToday()
	if fallbackToday.State != model.StateComplete || fallbackToday.Data == nil || fallbackToday.Data.Mtd.TotalMinor == nil || *fallbackToday.Data.Mtd.TotalMinor != 92624 {
		t.Fatalf("fallback ContractToday = %+v, want 92624", fallbackToday)
	}
}

func containsWarning(warnings []string, target string) bool {
	for _, w := range warnings {
		if w == target {
			return true
		}
	}
	return false
}

func TestPendingQueueGroupingAndWarnings(t *testing.T) {
	sources := []model.Source{{SourceID: "src", CoverageStart: strp("2026-11-01"), CoverageEnd: strp("2026-11-21")}}
	row := func(id, day, direction, currency string, amount int64) model.LedgerEntry {
		return model.LedgerEntry{
			EntryID: id, OccurredAt: "2026-11-" + day + "T10:00:00+08:00",
			Currency: currency, AmountMinor: amount, Direction: direction,
			Status: "pending", PendingReason: strp("missing_evidence"),
		}
	}

	t.Run("zero pending on covered dataset", func(t *testing.T) {
		d, err := NewSnapshot(asOf, nil, sources, nil)
		if err != nil {
			t.Fatal(err)
		}
		q := d.PendingQueue()
		if !q.Cleared || q.Count != 0 || q.AmountMinor == nil || *q.AmountMinor != 0 || q.Groups != nil || len(q.Warnings) != 0 {
			t.Fatalf("zero PendingQueue = %+v", q)
		}
		cp := d.ContractPending()
		if cp.Data == nil || !cp.Data.Cleared || cp.Data.AmountMinor == nil || *cp.Data.AmountMinor != 0 || cp.Data.Groups != nil || len(cp.Warnings) != 0 {
			t.Fatalf("zero ContractPending = %+v", cp)
		}
	})

	t.Run("single direction single currency", func(t *testing.T) {
		d, err := NewSnapshot(asOf, []model.LedgerEntry{
			row("p1", "02", "expense", "CNY", 1500),
			row("p2", "03", "expense", "CNY", 2500),
		}, sources, nil)
		if err != nil {
			t.Fatal(err)
		}
		q := d.PendingQueue()
		if q.Cleared || q.Count != 2 || q.AmountMinor == nil || *q.AmountMinor != 4000 || len(q.Warnings) != 0 {
			t.Fatalf("single group PendingQueue = %+v", q)
		}
		wantGroups := []model.PendingGroup{{Direction: "expense", Currency: "CNY", Count: 2, AmountMinor: 4000}}
		if !reflect.DeepEqual(q.Groups, wantGroups) {
			t.Fatalf("groups = %+v, want %+v", q.Groups, wantGroups)
		}
		cp := d.ContractPending()
		if cp.Data == nil || cp.Data.AmountMinor == nil || *cp.Data.AmountMinor != 4000 || !reflect.DeepEqual(cp.Data.Groups, wantGroups) || len(cp.Data.Warnings) != 0 {
			t.Fatalf("single group ContractPending = %+v", cp)
		}
	})

	t.Run("mixed expense and refund", func(t *testing.T) {
		d, err := NewSnapshot(asOf, []model.LedgerEntry{
			row("p1", "02", "expense", "CNY", 5000),
			row("p2", "03", "refund", "CNY", 1200),
		}, sources, nil)
		if err != nil {
			t.Fatal(err)
		}
		q := d.PendingQueue()
		if q.AmountMinor != nil || !reflect.DeepEqual(q.Warnings, []string{"pending_mixed_directions"}) {
			t.Fatalf("mixed direction PendingQueue = %+v", q)
		}
		wantGroups := []model.PendingGroup{
			{Direction: "expense", Currency: "CNY", Count: 1, AmountMinor: 5000},
			{Direction: "refund", Currency: "CNY", Count: 1, AmountMinor: 1200},
		}
		if !reflect.DeepEqual(q.Groups, wantGroups) {
			t.Fatalf("groups = %+v, want %+v", q.Groups, wantGroups)
		}
		cp := d.ContractPending()
		if cp.Data == nil || cp.Data.AmountMinor != nil || !containsWarning(cp.Warnings, "pending_mixed_directions") || containsWarning(cp.Warnings, "pending_mixed_currencies") {
			t.Fatalf("mixed direction ContractPending = %+v", cp)
		}
	})

	t.Run("mixed CNY and USD", func(t *testing.T) {
		d, err := NewSnapshot(asOf, []model.LedgerEntry{
			row("p1", "02", "expense", "USD", 900),
			row("p2", "03", "expense", "CNY", 3000),
		}, sources, nil)
		if err != nil {
			t.Fatal(err)
		}
		q := d.PendingQueue()
		if q.AmountMinor != nil || !reflect.DeepEqual(q.Warnings, []string{"pending_mixed_currencies"}) {
			t.Fatalf("mixed currency PendingQueue = %+v", q)
		}
		wantGroups := []model.PendingGroup{
			{Direction: "expense", Currency: "CNY", Count: 1, AmountMinor: 3000},
			{Direction: "expense", Currency: "USD", Count: 1, AmountMinor: 900},
		}
		if !reflect.DeepEqual(q.Groups, wantGroups) {
			t.Fatalf("groups = %+v, want %+v", q.Groups, wantGroups)
		}
		ct := d.ContractToday()
		if ct.Data == nil || ct.Data.Pending.AmountMinor != nil || !containsWarning(ct.Warnings, "pending_mixed_currencies") {
			t.Fatalf("mixed currency ContractToday = %+v", ct)
		}
	})

	t.Run("mixed both directions and currencies", func(t *testing.T) {
		d, err := NewSnapshot(asOf, []model.LedgerEntry{
			row("p1", "02", "refund", "USD", 400),
			row("p2", "03", "expense", "CNY", 3000),
			row("p3", "04", "expense", "USD", 900),
		}, sources, nil)
		if err != nil {
			t.Fatal(err)
		}
		q := d.PendingQueue()
		if q.AmountMinor != nil || !reflect.DeepEqual(q.Warnings, []string{"pending_mixed_directions", "pending_mixed_currencies"}) {
			t.Fatalf("mixed both PendingQueue = %+v", q)
		}
		wantGroups := []model.PendingGroup{
			{Direction: "expense", Currency: "CNY", Count: 1, AmountMinor: 3000},
			{Direction: "expense", Currency: "USD", Count: 1, AmountMinor: 900},
			{Direction: "refund", Currency: "USD", Count: 1, AmountMinor: 400},
		}
		if !reflect.DeepEqual(q.Groups, wantGroups) {
			t.Fatalf("groups = %+v, want %+v", q.Groups, wantGroups)
		}
		cp := d.ContractPending()
		if cp.Data == nil || cp.Data.AmountMinor != nil || !containsWarning(cp.Warnings, "pending_mixed_directions") || !containsWarning(cp.Warnings, "pending_mixed_currencies") {
			t.Fatalf("mixed both ContractPending = %+v", cp)
		}
		env := d.todayEnvelope()
		if !containsWarning(env.Warnings, "pending_mixed_directions") || !containsWarning(env.Warnings, "pending_mixed_currencies") {
			t.Fatalf("mixed both todayEnvelope warnings = %v", env.Warnings)
		}
	})
}

func TestWeeklyExpenseAtMondayMidnight(t *testing.T) {
	at := time.Date(2026, 11, 2, 0, 0, 0, 0, model.Shanghai)
	entries := []model.LedgerEntry{
		{EntryID: "now", OccurredAt: at.UTC().Format(time.RFC3339Nano), Status: "confirmed", Direction: "expense", Currency: "CNY", AmountMinor: 135},
		{EntryID: "later", OccurredAt: at.Add(time.Nanosecond).Format(time.RFC3339Nano), Status: "confirmed", Direction: "expense", Currency: "CNY", AmountMinor: 999},
	}
	d, err := NewSnapshot(at, entries, []model.Source{{CoverageStart: strp("2026-11-02"), CoverageEnd: strp("2026-11-02")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	week := d.WeeklyExpense()[1]
	if week.State != "open" || week.EntryCount != 1 || week.AmountMinor == nil || *week.AmountMinor != 135 {
		t.Fatalf("week at cutoff = %+v, want one entry for 135 minor", week)
	}
}

func TestDemoSameDayMultiCadenceSubscriptions(t *testing.T) {
	d := Demo()
	counts := map[string]int{}
	amounts := map[string]int64{}
	hasPreviewAnchor := false
	for _, e := range d.entries {
		if e.EntryID == "led_demo_0460" {
			hasPreviewAnchor = true
		}
		if e.Status != "confirmed" || e.MerchantName == nil {
			continue
		}
		name := *e.MerchantName
		counts[name]++
		amounts[name] = e.AmountMinor
	}
	if !hasPreviewAnchor {
		t.Fatalf("demo dataset missing preview attachment anchor led_demo_0460")
	}
	wants := []struct {
		merchant string
		count    int
		minor    int64
	}{
		{"中国联通", 12, 5900},
		{"RackNerd VPS（洛杉矶）", 2, 13800},
		{"搬瓦工 VPS（CN2 GIA）", 4, 34800},
		{"Cloudflare Pro", 12, 14500},
	}
	for _, w := range wants {
		if counts[w.merchant] != w.count || amounts[w.merchant] != w.minor {
			t.Fatalf("demo %s: count=%d minor=%d, want count=%d minor=%d", w.merchant, counts[w.merchant], amounts[w.merchant], w.count, w.minor)
		}
	}
}
