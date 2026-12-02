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
	// D4 is deferred to Wave 5 (spec/aggregation.md §8 first): amount_minor still adds every
	// pending row regardless of direction. Pinned here so that change has to update it on purpose.
	if q.AmountMinor != 1900+2000+3000+10000 {
		t.Fatalf("pending amount_minor = %d, want the unchanged direction-blind sum", q.AmountMinor)
	}
	// The legacy Today screen and its envelope payload carry the same items.
	if screen := d.Today(); !reflect.DeepEqual(screen.Data.Pending.Items, q.Items) {
		t.Fatalf("Today pending items = %+v", screen.Data.Pending.Items)
	}
	if env := d.todayEnvelope(); env.Data == nil || !reflect.DeepEqual(env.Data.Pending.Items, q.Items) {
		t.Fatalf("today envelope pending = %+v", env.Data)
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
