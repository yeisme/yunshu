package widgets

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// testdataDir is the Lane-3 golden/vector directory relative to internal/widgets.
const testdataDir = "../../testdata/widgets"

// ---------------------------------------------------------------- fixtures

// goldenClock pins the snapshot instant. generated_at is normalised before the
// golden comparison (design §5.3.6 allows a placeholder), but the hour is late
// enough that every 2026-12-15 entry in the fixture is already booked.
func goldenClock() func() time.Time {
	at := time.Date(2026, 12, 15, 13, 30, 0, 0, model.Shanghai)
	return func() time.Time { return at }
}

func goldenPrefs() WidgetPrefs {
	amount := int64(1800)
	return WidgetPrefs{
		PrivacyMasked:       false,
		Currency:            "CNY",
		UpcomingHorizonDays: 14,
		QuickPresets: []WidgetQuickPreset{
			{ID: "preset_food", Label: "餐饮", Direction: "expense", CategoryID: "cat_food", AccountID: "acct_wechat", Confirm: true},
			{ID: "preset_coffee", Label: "咖啡", Direction: "expense", CategoryID: "cat_food", AccountID: "acct_wechat", AmountMinor: &amount, Confirm: true},
			{ID: "preset_transport", Label: "交通", Direction: "expense", CategoryID: "cat_transport", Confirm: true},
			{ID: "preset_income", Label: "记收入", Direction: "income", Confirm: true},
		},
	}
}

func goldenSyncSummary() *WidgetSyncSummary {
	return &WidgetSyncSummary{
		Mode:         "paired",
		Status:       "idle",
		LastSyncedAt: "2026-12-15T10:01:47+08:00",
	}
}

type fixtureEntry struct {
	ID          string
	OccurredAt  string
	BusinessDay string
	Amount      int64
	Currency    string
	Direction   string
	Category    string
	Merchant    string
	Account     string
	Status      string
	PendingWhy  string
}

func goldenFixtureEntries() []fixtureEntry {
	return []fixtureEntry{
		// Older, non-recent spend that still lands inside the December total.
		{ID: "led_09", OccurredAt: "2026-12-01T10:00:00+08:00", BusinessDay: "2026-12-01", Amount: 132140, Category: "cat_housing", Merchant: "房租押金", Status: "confirmed"},
		{ID: "led_06", OccurredAt: "2026-12-03T08:15:00+08:00", BusinessDay: "2026-12-03", Amount: 13800, Category: "cat_transport", Merchant: "高铁", Status: "confirmed"},
		{ID: "led_04", OccurredAt: "2026-12-05T19:40:00+08:00", BusinessDay: "2026-12-05", Amount: 62400, Category: "cat_food", Merchant: "永辉超市", Status: "confirmed"},
		{ID: "led_08", OccurredAt: "2026-12-07T21:10:00+08:00", BusinessDay: "2026-12-07", Amount: 31770, Category: "cat_shopping", Merchant: "京东", Status: "confirmed"},
		{ID: "led_p2", OccurredAt: "2026-12-08T09:30:00+08:00", BusinessDay: "2026-12-08", Amount: 500, Category: "cat_food", Merchant: "待核早餐", Status: "pending", PendingWhy: "missing_evidence"},
		{ID: "led_05", OccurredAt: "2026-12-09T12:00:00+08:00", BusinessDay: "2026-12-09", Amount: 58750, Category: "cat_food", Merchant: "海底捞", Status: "confirmed"},
		{ID: "led_07", OccurredAt: "2026-12-11T18:20:00+08:00", BusinessDay: "2026-12-11", Amount: 13800, Category: "cat_transport", Merchant: "加油站", Status: "confirmed"},
		{ID: "led_00", OccurredAt: "2026-12-14T19:20:00+08:00", BusinessDay: "2026-12-14", Amount: 8630, Category: "cat_shopping", Merchant: "盒马", Status: "confirmed"},
		{ID: "led_p1", OccurredAt: "2026-12-14T12:10:00+08:00", BusinessDay: "2026-12-14", Amount: 3200, Category: "cat_food", Merchant: "美团外卖", Status: "pending", PendingWhy: "missing_evidence"},
		{ID: "led_01", OccurredAt: "2026-12-15T08:31:00+08:00", BusinessDay: "2026-12-15", Amount: 1850, Category: "cat_food", Merchant: "瑞幸咖啡", Status: "confirmed"},
		{ID: "led_02", OccurredAt: "2026-12-15T09:02:00+08:00", BusinessDay: "2026-12-15", Amount: 400, Category: "cat_transport", Merchant: "地铁", Status: "confirmed"},
		// Inserted last so it is the highest-rowid manual entry -> last_account_*.
		{ID: "led_03", OccurredAt: "2026-12-15T12:41:00+08:00", BusinessDay: "2026-12-15", Amount: 1600, Category: "cat_shopping", Merchant: "全家便利店", Status: "confirmed"},
	}
}

const (
	fixtureSourceManual = "src_manual_20261215"
	fixtureAccount      = "acct_wechat"
	fixtureAccountName  = "微信支付"
)

// seedGoldenFixture reproduces the exact data behind design §5.3.6:
// budget ¥6,000, spent ¥3,251.40, today ¥38.50, day 15 of 31.
func seedGoldenFixture(t *testing.T, st *store.Store) {
	t.Helper()
	ctx := context.Background()
	clock := goldenClock()
	now := clock().Format(time.RFC3339)

	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		mustExec := func(query string, args ...any) error {
			if _, err := tx.Exec(query, args...); err != nil {
				return fmt.Errorf("exec %q: %w", query, err)
			}
			return nil
		}
		if err := mustExec(`INSERT INTO source(source_id, name, source_type, status, metadata) VALUES(?, '手动记账', 'manual', 'active', '{}')`, fixtureSourceManual); err != nil {
			return err
		}
		if err := mustExec(`INSERT INTO ledger_sources(source_id, name, source_type, status) VALUES(?, '手动记账', 'manual', 'active')`, fixtureSourceManual); err != nil {
			return err
		}
		if err := mustExec(`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES(?, ?, 'wallet', 'CNY', 'active', ?)`, fixtureAccount, fixtureAccountName, fixtureSourceManual); err != nil {
			return err
		}
		if err := mustExec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES(?, ?, 'wallet', 'CNY', 'active', ?)`, fixtureAccount, fixtureAccountName, fixtureSourceManual); err != nil {
			return err
		}
		for _, e := range goldenFixtureEntries() {
			occurred := e.OccurredAt
			if e.BusinessDay == "" {
				continue
			}
			at, perr := time.Parse(time.RFC3339, occurred)
			if perr != nil {
				return fmt.Errorf("parse fixture occurred_at %q: %w", occurred, perr)
			}
			if err := mustExec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable)
				VALUES(?, ?, ?, ?, ?, '{}', 1)`,
				"lin_"+e.ID, fixtureSourceManual, "h_"+e.ID, "l_"+e.ID, now); err != nil {
				return err
			}
			currency := e.Currency
			if currency == "" {
				currency = "CNY"
			}
			if e.Status == "pending" {
				if err := mustExec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, pending_reason, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms)
					VALUES(?, ?, ?, ?, ?, 'expense', ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
					e.ID, occurred, e.BusinessDay, e.Amount, currency, fixtureAccount, e.Category, e.Merchant,
					e.PendingWhy, "dk_"+e.ID, "lin_"+e.ID, fixtureSourceManual, "fp_"+e.ID, at.UnixMilli()); err != nil {
					return err
				}
			} else if err := mustExec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms)
				VALUES(?, ?, ?, ?, ?, 'expense', ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?, ?)`,
				e.ID, occurred, e.BusinessDay, e.Amount, currency, fixtureAccount, e.Category, e.Merchant,
				occurred, "dk_"+e.ID, "lin_"+e.ID, fixtureSourceManual, "fp_"+e.ID, at.UnixMilli()); err != nil {
				return err
			}
			if err := mustExec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES(?, 1, ?)`,
				e.ID, `["`+fixtureSourceManual+`"]`); err != nil {
				return err
			}
		}

		// Subscriptions inside the 14-day window.
		if err := mustExec(`INSERT INTO subscriptions(subscription_id, account_id, source_id, merchant_name, plan_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision)
			VALUES('sub_icloud', ?, ?, 'iCloud+', '200GB', 2100, 'CNY', 'monthly', '2026-12-15', 'active', 1)`,
			fixtureAccount, fixtureSourceManual); err != nil {
			return err
		}
		if err := mustExec(`INSERT INTO subscriptions(subscription_id, account_id, source_id, merchant_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision)
			VALUES('sub_netflix', ?, ?, 'Netflix', 6800, 'CNY', 'monthly', '2026-12-21', 'active', 1)`,
			fixtureAccount, fixtureSourceManual); err != nil {
			return err
		}
		// Recurring rent due 2026-12-17.
		return mustExec(`INSERT INTO recurring_cashflow(recurring_id, kind, label, amount_minor, currency, cadence, anchor_date, end_date, status, revision, created_at, updated_at)
			VALUES('rcf_rent', 'expense', '房租', 450000, 'CNY', 'monthly', '2026-01-17', NULL, 'active', 1, ?, ?)`, now, now)
	}); err != nil {
		t.Fatalf("seed golden fixture: %v", err)
	}

	appSvc := app.New(st, app.WithClock(clock))
	budgets := []app.BudgetUpsertRequest{
		{Scope: "overall", Month: "2026-12", Currency: "CNY", LimitMinor: 600000, WarnPct: 80},
		{Scope: "category", CategoryID: "cat_food", Month: "2026-12", Currency: "CNY", LimitMinor: 150000, WarnPct: 80},
		{Scope: "category", CategoryID: "cat_transport", Month: "2026-12", Currency: "CNY", LimitMinor: 80000, WarnPct: 80},
		{Scope: "category", CategoryID: "cat_shopping", Month: "2026-12", Currency: "CNY", LimitMinor: 200000, WarnPct: 80},
	}
	for _, b := range budgets {
		if _, err := appSvc.UpsertBudget(ctx, b); err != nil {
			t.Fatalf("seed budget %s/%s: %v", b.Scope, b.CategoryID, err)
		}
	}
}

// ---------------------------------------------------------------- golden compare

func buildGolden(t *testing.T, masked bool, rev string) WidgetSnapshotV1 {
	t.Helper()
	st := openTestStore(t)
	seedGoldenFixture(t, st)
	prefs := goldenPrefs()
	snap, err := BuildSnapshot(context.Background(), st, BuildOptions{
		Clock:         goldenClock(),
		Currency:      prefs.Currency,
		PrivacyMasked: masked,
		QuickPresets:  prefs.QuickPresets,
		ProfileID:     "default",
		SyncSummary:   goldenSyncSummary(),
		ContentRev:    rev,
		Producer:      ProducerDesktop,
		HorizonDays:   prefs.UpcomingHorizonDays,
	})
	if err != nil {
		t.Fatalf("BuildSnapshot(masked=%v): %v", masked, err)
	}
	if want := goldenClock()().Format(time.RFC3339); snap.GeneratedAt != want {
		t.Fatalf("generated_at = %q, want %q", snap.GeneratedAt, want)
	}
	return snap
}

// readGolden decodes a golden JSON file into a generic map.
func readGolden(t *testing.T, name string) map[string]any {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(testdataDir, name))
	if err != nil {
		t.Fatalf("read golden %s: %v", name, err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("parse golden %s: %v", name, err)
	}
	return out
}

// assertGolden compares the built snapshot with the golden file. generated_at is a
// placeholder by contract (design §5.3.6), so it is normalised on both sides.
func assertGolden(t *testing.T, snap WidgetSnapshotV1, name string) {
	t.Helper()
	want := readGolden(t, name)
	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatalf("marshal snapshot: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("unmarshal snapshot: %v", err)
	}
	const placeholder = "GENERATED_AT_PLACEHOLDER"
	want["generated_at"] = placeholder
	got["generated_at"] = placeholder
	if !reflect.DeepEqual(got, want) {
		gotPretty, _ := json.MarshalIndent(got, "", "  ")
		wantPretty, _ := json.MarshalIndent(want, "", "  ")
		t.Fatalf("snapshot does not match %s\n--- got ---\n%s\n--- want ---\n%s", name, gotPretty, wantPretty)
	}
}

func TestGoldenSnapshotNormal(t *testing.T) {
	snap := buildGolden(t, false, "9f2c4e1ab07d3355")
	if snap.PrivacyMasked {
		t.Fatal("normal golden must not be masked")
	}
	assertGolden(t, snap, "snapshot_v2_normal.json")

	// design §5.3.6 arithmetic, asserted independently of the file.
	if snap.Today.MonthExpenseMinor == nil || *snap.Today.MonthExpenseMinor != 325140 {
		t.Fatalf("month_expense_minor = %v, want 325140", snap.Today.MonthExpenseMinor)
	}
	if snap.Today.DailyAllowanceMinor == nil || *snap.Today.DailyAllowanceMinor != 16394 {
		t.Fatalf("daily_allowance_minor = %v, want 16394", snap.Today.DailyAllowanceMinor)
	}
	if snap.Today.DailySafeMinor == nil || *snap.Today.DailySafeMinor != 12544 {
		t.Fatalf("daily_safe_minor = %v, want 12544", snap.Today.DailySafeMinor)
	}
	if snap.Plan.UsedBP != 5419 || snap.Plan.MonthElapsedBP != 4838 || snap.Plan.Pace != "ahead" {
		t.Fatalf("budget metrics = used_bp %d elapsed_bp %d pace %q, want 5419/4838/ahead",
			snap.Plan.UsedBP, snap.Plan.MonthElapsedBP, snap.Plan.Pace)
	}
	if snap.Today.LastAccountID != fixtureAccount || snap.Today.LastAccountName != fixtureAccountName {
		t.Fatalf("last_account = %q/%q, want %q/%q", snap.Today.LastAccountID, snap.Today.LastAccountName, fixtureAccount, fixtureAccountName)
	}
	if snap.SyncSummary.HubReachable == nil || !*snap.SyncSummary.HubReachable {
		t.Fatalf("paired idle with last_synced_at must be hub_reachable=true, got %+v", snap.SyncSummary)
	}
	if snap.Today.ExcludedCount != 0 {
		t.Fatalf("excluded_count = %d, want 0", snap.Today.ExcludedCount)
	}
}

func TestGoldenSnapshotMasked(t *testing.T) {
	snap := buildGolden(t, true, "41d07a9e2c55b183")
	if !snap.PrivacyMasked {
		t.Fatal("masked golden must set privacy_masked=true")
	}
	assertGolden(t, snap, "snapshot_v2_masked.json")

	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatalf("marshal masked snapshot: %v", err)
	}
	if err := AssertNoMinorKeys(raw); err != nil {
		t.Fatalf("masked snapshot violates I2: %v", err)
	}
	if bytes.Contains(raw, []byte("amount_minor=")) || bytes.Contains(raw, []byte("amount=")) {
		t.Fatalf("masked snapshot deep links must not carry amounts: %s", raw)
	}
	// Unknown placeholders must survive masking (v1 bug fixed by §5.3.1 rule 5).
	if snap.Plan.RemainingText == "未设预算" {
		// fixture has a budget, so this only guards accidental regressions
		t.Fatalf("unexpected placeholder in masked golden")
	}
}

// TestApplyPrivacyMaskKeepsUnknownPlaceholders asserts Unknown != 0 and
// "unknown placeholders are never masked".
func TestApplyPrivacyMaskKeepsUnknownPlaceholders(t *testing.T) {
	snap := WidgetSnapshotV1{
		Currency: "CNY",
		Today: WidgetTodayCard{
			State:              "partial",
			SafeToSpendText:    "未设预算",
			DailyAllowanceText: "未设预算",
			DailySafeText:      "未设预算",
			DailySafeState:     "unknown",
			MonthSpendText:     "—",
			TodaySpendText:     "—",
		},
		Plan: WidgetBudgetCard{State: "partial", RemainingText: "未设总预算"},
		UpcomingBills: []WidgetUpcomingItem{
			{ID: "sub_x", Currency: "CNY", DisplayText: "金额待定"},
		},
		RecentEntries: []WidgetEntryItem{
			{EntryID: "led_x", DisplayText: "—"},
		},
	}
	masked := ApplyPrivacyMask(snap)
	if masked.Today.SafeToSpendText != "未设预算" || masked.Today.DailySafeText != "未设预算" {
		t.Fatalf("unknown placeholders must not be masked: %+v", masked.Today)
	}
	if masked.Plan.RemainingText != "未设总预算" {
		t.Fatalf("remaining_text = %q, want 未设总预算", masked.Plan.RemainingText)
	}
	if masked.UpcomingBills[0].DisplayText != "金额待定" {
		t.Fatalf("unknown bill amount must stay 金额待定, got %q", masked.UpcomingBills[0].DisplayText)
	}
	if masked.RecentEntries[0].DisplayText != "—" {
		t.Fatalf("unknown entry amount must stay —, got %q", masked.RecentEntries[0].DisplayText)
	}
}

// TestHubReachableNullForLocalOnly asserts the v2 rule that hub_reachable is
// explicitly null (never omitted, never fake false) on a local-only profile.
func TestHubReachableNullForLocalOnly(t *testing.T) {
	st := openTestStore(t)
	snap, err := BuildSnapshot(context.Background(), st, BuildOptions{Clock: goldenClock()})
	if err != nil {
		t.Fatalf("BuildSnapshot: %v", err)
	}
	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Sync struct {
			Hub   *bool  `json:"hub_reachable"`
			Issue string `json:"issue"`
		} `json:"sync_summary"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(raw, []byte(`"hub_reachable":null`)) {
		t.Fatalf("local_only must serialise hub_reachable as null: %s", raw)
	}
	if decoded.Sync.Hub != nil {
		t.Fatalf("hub_reachable must decode as nil for local_only")
	}
	if decoded.Sync.Issue != "disconnected" {
		t.Fatalf("local_only issue = %q, want disconnected", decoded.Sync.Issue)
	}
}

// $defs/minor: masked snapshots must contain no *_minor key at any depth and no
// amount= parameter anywhere in the raw text.
func AssertNoMinorKeys(raw []byte) error {
	var decoded any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return fmt.Errorf("invalid JSON: %w", err)
	}
	var walk func(node any, path string) error
	walk = func(node any, path string) error {
		switch v := node.(type) {
		case map[string]any:
			for key, child := range v {
				if strings.HasSuffix(key, "_minor") {
					return fmt.Errorf("masked snapshot leaks %s.%s", path, key)
				}
				if err := walk(child, path+"."+key); err != nil {
					return err
				}
			}
		case []any:
			for i, child := range v {
				if err := walk(child, path+"["+strconv.Itoa(i)+"]"); err != nil {
					return err
				}
			}
		}
		return nil
	}
	if err := walk(decoded, "$"); err != nil {
		return err
	}
	for _, needle := range []string{"amount_minor=", "amount="} {
		if bytes.Contains(raw, []byte(needle)) {
			return fmt.Errorf("masked snapshot text contains %q", needle)
		}
	}
	return nil
}

// TestMonthExpenseUsesEffectiveRMB pins design §5.3.4: on a CNY reporting profile
// month_expense_minor equals store.Dataset(asOf).Today().Data.Mtd.TotalMinor, with
// settled foreign entries converted and unconvertible ones counted in excluded_count.
func TestMonthExpenseUsesEffectiveRMB(t *testing.T) {
	ctx := context.Background()
	clock := func() time.Time { return time.Date(2026, 12, 20, 12, 0, 0, 0, model.Shanghai) }
	asOf := clock()
	nowStr := asOf.Format(time.RFC3339)
	st := openTestStore(t)

	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		stmts := []struct {
			q    string
			args []any
		}{
			{`INSERT INTO source(source_id, name, source_type, status, metadata) VALUES('src_m', '手动', 'manual', 'active', '{}')`, nil},
			{`INSERT INTO ledger_sources(source_id, name, source_type, status) VALUES('src_m', '手动', 'manual', 'active')`, nil},
			{`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_cny', '招行', 'bank', 'CNY', 'active', 'src_m')`, nil},
			{`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_cny', '招行', 'bank', 'CNY', 'active', 'src_m')`, nil},
			{`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_usd', '美卡', 'card', 'USD', 'active', 'src_m')`, nil},
			{`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_usd', '美卡', 'card', 'USD', 'active', 'src_m')`, nil},
			{`INSERT INTO audit_events(audit_id, trace_id, actor_id, actor_type, entrypoint, action, permission_used, resource_refs, evidence_refs, event_hash, occurred_at)
			  VALUES('aud_settle', 'tr_settle', 'u1', 'user', 'cli', 'entry.settle', 'ledger.write', '[]', '[]', 'sha256:settle', ?)`, []any{nowStr}},
		}
		for _, s := range stmts {
			if _, err := tx.Exec(s.q, s.args...); err != nil {
				return fmt.Errorf("exec %q: %w", s.q, err)
			}
		}
		entries := []struct {
			id, occurred, bdate, ccy, account string
			amount                            int64
		}{
			{"led_cny", "2026-12-02T12:00:00+08:00", "2026-12-02", "CNY", "acct_cny", 10000},
			{"led_usd", "2026-12-05T12:00:00+08:00", "2026-12-05", "USD", "acct_usd", 5000},
			{"led_xau", "2026-12-06T12:00:00+08:00", "2026-12-06", "XAU", "acct_cny", 100},
			{"led_today", "2026-12-20T09:00:00+08:00", "2026-12-20", "CNY", "acct_cny", 2500},
		}
		for _, e := range entries {
			at, perr := time.Parse(time.RFC3339, e.occurred)
			if perr != nil {
				return perr
			}
			if _, err := tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES(?, 'src_m', ?, ?, ?, '{}', 1)`,
				"lin_"+e.id, "h_"+e.id, "l_"+e.id, nowStr); err != nil {
				return err
			}
			if _, err := tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms)
				VALUES(?, ?, ?, ?, ?, 'expense', ?, 'cat_food', ?, 'confirmed', ?, ?, ?, 'src_m', ?, ?)`,
				e.id, e.occurred, e.bdate, e.amount, e.ccy, e.account, e.id, e.occurred, "dk_"+e.id, "lin_"+e.id, "fp_"+e.id, at.UnixMilli()); err != nil {
				return err
			}
			if _, err := tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES(?, 1, '["src_m"]')`, e.id); err != nil {
				return err
			}
		}
		// The USD entry is settled at ¥70.00 (7000 minor).
		_, err := tx.Exec(`INSERT INTO entry_settlement(settlement_id, entry_id, settlement_currency, settlement_amount_minor, settlement_mode, settlement_date, fx_snapshot_id, effective_rate_num, effective_rate_den, rate_ref, source_ref, audit_id, created_at)
			VALUES('stl_usd', 'led_usd', 'CNY', 7000, 'actual_billed', '2026-12-05', NULL, 7, 5, 'card_statement', NULL, 'aud_settle', ?)`, nowStr)
		return err
	}); err != nil {
		t.Fatalf("seed settled fixture: %v", err)
	}

	snap, err := BuildSnapshot(ctx, st, BuildOptions{Clock: clock, Currency: "CNY"})
	if err != nil {
		t.Fatalf("BuildSnapshot: %v", err)
	}
	ds, err := st.Dataset(asOf)
	if err != nil {
		t.Fatalf("Dataset: %v", err)
	}
	mtd := ds.Today().Data.Mtd.TotalMinor
	if mtd == nil {
		t.Fatal("dataset mtd total is nil")
	}
	if snap.Today.MonthExpenseMinor == nil {
		t.Fatal("snapshot month_expense_minor is nil")
	}
	if *snap.Today.MonthExpenseMinor != *mtd {
		t.Fatalf("month_expense_minor %d != Dataset.Today().Data.Mtd.TotalMinor %d", *snap.Today.MonthExpenseMinor, *mtd)
	}
	// CNY 10000 + today 2500 + settled USD 7000 = 19500; XAU is not convertible.
	if *mtd != 19500 {
		t.Fatalf("effective RMB total = %d, want 19500", *mtd)
	}
	if snap.Today.ExcludedCount != 1 {
		t.Fatalf("excluded_count = %d, want 1 (unconvertible XAU)", snap.Today.ExcludedCount)
	}
	if snap.Today.TodayExpenseMinor == nil || *snap.Today.TodayExpenseMinor != 2500 {
		t.Fatalf("today_expense_minor = %v, want 2500", snap.Today.TodayExpenseMinor)
	}
}

// ---------------------------------------------------------------- display-state vectors

type displayStateSnapshotJSON struct {
	SchemaVersion int    `json:"schema_version"`
	GeneratedAt   string `json:"generated_at"`
	AsOfDate      string `json:"as_of_date"`
	StaleAfterSec int    `json:"stale_after_sec"`
	PrivacyMasked bool   `json:"privacy_masked"`
	Today         struct {
		State        string `json:"state"`
		PendingCount int    `json:"pending_count"`
	} `json:"today"`
	Budget struct {
		State  string `json:"state"`
		UsedBP int    `json:"used_bp"`
		Pace   string `json:"pace"`
	} `json:"budget"`
	SyncSummary struct {
		Mode               string `json:"mode"`
		Status             string `json:"status"`
		LastSyncedAt       string `json:"last_synced_at"`
		PendingPushCount   int    `json:"pending_push_count"`
		OpenConflictsCount int    `json:"open_conflicts_count"`
	} `json:"sync_summary"`
}

type displayStateExpectJSON struct {
	Base             string `json:"base"`
	RolledOver       bool   `json:"rolled_over"`
	Aged             bool   `json:"aged"`
	Stale            bool   `json:"stale"`
	StatusSlot       string `json:"status_slot"`
	RunwayTone       string `json:"runway_tone"`
	Masked           bool   `json:"masked"`
	ShowPendingBadge bool   `json:"show_pending_badge"`
}

type displayStateVectorJSON struct {
	ID       string                    `json:"id"`
	Now      string                    `json:"now"`
	Snapshot *displayStateSnapshotJSON `json:"snapshot"`
	Expect   displayStateExpectJSON    `json:"expect"`
}

type displayStateDocJSON struct {
	Schema string                   `json:"schema"`
	Cases  []displayStateVectorJSON `json:"cases"`
}

type resolvedDisplayState struct {
	Base             string
	RolledOver       bool
	Aged             bool
	Stale            bool
	StatusSlot       string
	RunwayTone       string
	Masked           bool
	ShowPendingBadge bool
}

// resolveDisplayState is the Go reference implementation of design §5.4. It exists
// only to validate the shared vectors; the shipping implementations are TS/Kotlin/Swift.
func resolveDisplayState(v displayStateVectorJSON, now time.Time) resolvedDisplayState {
	var out resolvedDisplayState
	base := "unavailable"
	var snap *displayStateSnapshotJSON
	if v.Snapshot != nil && v.Snapshot.SchemaVersion == SnapshotSchemaVersion {
		snap = v.Snapshot
		if snap.Today.State == "empty" && snap.Budget.State == "empty" {
			base = "empty"
		} else {
			base = "normal"
		}
	}
	out.Base = base
	if snap == nil {
		// No snapshot means no sync block either, so the slot is "none" (design §5.4).
		out.StatusSlot = "none"
		out.RunwayTone = "neutral"
		return out
	}

	shanghaiNow := now.In(model.Shanghai).Format(time.DateOnly)
	out.RolledOver = base != "unavailable" && snap.AsOfDate != shanghaiNow
	if base != "unavailable" && snap.SyncSummary.Mode == "paired" {
		if generated, err := time.Parse(time.RFC3339, snap.GeneratedAt); err == nil {
			out.Aged = now.Sub(generated) > time.Duration(snap.StaleAfterSec)*time.Second
		}
	}
	out.Stale = out.RolledOver || out.Aged

	switch {
	case snap.SyncSummary.OpenConflictsCount > 0:
		out.StatusSlot = "conflict"
	case snap.SyncSummary.Status == "revoked":
		out.StatusSlot = "revoked"
	case snap.SyncSummary.Status == "error":
		out.StatusSlot = "sync_error"
	case out.Stale:
		out.StatusSlot = "stale"
	case snap.SyncSummary.PendingPushCount > 0 || snap.SyncSummary.Status == "syncing":
		out.StatusSlot = "syncing"
	case snap.SyncSummary.Mode == "paired":
		out.StatusSlot = "ok"
	default:
		out.StatusSlot = "none"
	}

	switch {
	case snap.Budget.State != "complete":
		out.RunwayTone = "neutral"
	case snap.Budget.UsedBP >= 10000 || snap.Budget.Pace == "over":
		out.RunwayTone = "over"
	case snap.Budget.Pace == "ahead":
		out.RunwayTone = "warning"
	default:
		out.RunwayTone = "accent"
	}

	out.Masked = snap.PrivacyMasked
	out.ShowPendingBadge = snap.Today.PendingCount > 0
	return out
}

func loadDisplayStateVectors(t *testing.T) []displayStateVectorJSON {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(testdataDir, "display_state_vectors.json"))
	if err != nil {
		t.Fatalf("read display_state_vectors.json: %v", err)
	}
	var doc displayStateDocJSON
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("parse display_state_vectors.json: %v", err)
	}
	if len(doc.Cases) < 18 {
		t.Fatalf("display_state_vectors.json has %d cases, want >= 18 (design §5.4)", len(doc.Cases))
	}
	return doc.Cases
}

func TestDisplayStateVectorsMatchReference(t *testing.T) {
	for _, v := range loadDisplayStateVectors(t) {
		now, err := time.Parse(time.RFC3339, v.Now)
		if err != nil {
			t.Fatalf("%s: parse now: %v", v.ID, err)
		}
		got := resolveDisplayState(v, now)
		want := resolvedDisplayState{
			Base:             v.Expect.Base,
			RolledOver:       v.Expect.RolledOver,
			Aged:             v.Expect.Aged,
			Stale:            v.Expect.Stale,
			StatusSlot:       v.Expect.StatusSlot,
			RunwayTone:       v.Expect.RunwayTone,
			Masked:           v.Expect.Masked,
			ShowPendingBadge: v.Expect.ShowPendingBadge,
		}
		if got != want {
			t.Errorf("%s: got %+v, want %+v", v.ID, got, want)
		}
	}
}

func TestNumericTierVectors(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(testdataDir, "numeric_tier_vectors.json"))
	if err != nil {
		t.Fatalf("read numeric_tier_vectors.json: %v", err)
	}
	var doc struct {
		Cases []struct {
			Text       string `json:"text"`
			Codepoints int    `json:"codepoints"`
			Tier       string `json:"tier"`
			AndroidSP  int    `json:"android_sp"`
			WebPX      int    `json:"web_px"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("parse numeric_tier_vectors.json: %v", err)
	}
	if len(doc.Cases) < 6 {
		t.Fatalf("numeric_tier_vectors.json has %d cases, want >= 6 (design §5.2.3)", len(doc.Cases))
	}
	for _, c := range doc.Cases {
		got := AmountTierFor(c.Text)
		if got.CodePoints != c.Codepoints || got.Name != c.Tier || got.AndroidSP != c.AndroidSP || got.WebPX != c.WebPX {
			t.Errorf("%q: got %+v, want codepoints=%d tier=%s %dsp/%dpx", c.Text, got, c.Codepoints, c.Tier, c.AndroidSP, c.WebPX)
		}
	}
}

// TestGeneratedVectorsUpToDate re-runs the generator into a temp directory and
// compares the result byte-for-byte with the checked-in harness sources, so the
// generated Kotlin/Swift can never silently drift from the JSON vectors.
func TestGeneratedVectorsUpToDate(t *testing.T) {
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatalf("resolve repo root: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "testdata", "widgets", "display_state_vectors.json")); err != nil {
		t.Skipf("vector fixtures not found at %s: %v", root, err)
	}
	outDir := t.TempDir()

	cmd := exec.Command("go", "run", "./widgets/cmd/widgetvectors", "-root", root, "-out", outDir)
	cmd.Dir = filepath.Join(root, "internal")
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if combined, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("run widgetvectors: %v\n%s", err, combined)
	}

	for _, name := range []string{"DisplayStateVectors.kt", "DisplayStateVectors.swift"} {
		want, err := os.ReadFile(filepath.Join(root, "testdata", "widgets", "generated", name))
		if err != nil {
			t.Fatalf("read checked-in %s: %v", name, err)
		}
		got, err := os.ReadFile(filepath.Join(outDir, "generated", name))
		if err != nil {
			t.Fatalf("read regenerated %s: %v", name, err)
		}
		wantNorm := bytes.ReplaceAll(want, []byte("\r\n"), []byte("\n"))
		gotNorm := bytes.ReplaceAll(got, []byte("\r\n"), []byte("\n"))
		if !bytes.Equal(gotNorm, wantNorm) {
			t.Fatalf("%s is stale; run (cd internal && go run ./widgets/cmd/widgetvectors)\n--- regenerated ---\n%s", name, got)
		}
	}
}

// TestGeneratedVectorsAreCompileable guards the "no backtick strings / valid
// Kotlin and Swift" rule at the source level (CI compiles them for real).
func TestGeneratedVectorsAreCompileable(t *testing.T) {
	kt, err := os.ReadFile(filepath.Join(testdataDir, "generated", "DisplayStateVectors.kt"))
	if err != nil {
		t.Fatalf("read kotlin: %v", err)
	}
	text := string(kt)
	if strings.Contains(text, "`") {
		t.Fatal("generated Kotlin must not contain backticks")
	}
	if !strings.Contains(text, "package app.yunshu.widgets.logic") {
		t.Fatal("generated Kotlin must declare package app.yunshu.widgets.logic")
	}
	if !strings.Contains(text, "fun main()") {
		t.Fatal("generated Kotlin must stay directly runnable (fun main)")
	}
	if strings.Contains(text, "${") {
		t.Fatal("generated Kotlin must not use string templates")
	}
	sw, err := os.ReadFile(filepath.Join(testdataDir, "generated", "DisplayStateVectors.swift"))
	if err != nil {
		t.Fatalf("read swift: %v", err)
	}
	if !strings.Contains(string(sw), "import Foundation") || !strings.Contains(string(sw), "struct DisplayStateVector") {
		t.Fatal("generated Swift must be a compileable struct file")
	}
	if strings.Contains(string(sw), "\nprint(") {
		t.Fatal("generated Swift must not contain top-level statements")
	}
}

// ---------------------------------------------------------------- non-CNY path

func TestBuildSnapshotNonCNYUsesSameCurrencyPath(t *testing.T) {
	ctx := context.Background()
	clock := func() time.Time { return time.Date(2026, 12, 10, 15, 0, 0, 0, model.Shanghai) }
	st := openTestStore(t)
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		stmts := []string{
			`INSERT INTO source(source_id, name, source_type, status, metadata) VALUES('src_m', '手动', 'manual', 'active', '{}')`,
			`INSERT INTO ledger_sources(source_id, name, source_type, status) VALUES('src_m', '手动', 'manual', 'active')`,
			`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_usd', '美卡', 'card', 'USD', 'active', 'src_m')`,
			`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_usd', '美卡', 'card', 'USD', 'active', 'src_m')`,
			`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_cny', '招行', 'bank', 'CNY', 'active', 'src_m')`,
			`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_cny', '招行', 'bank', 'CNY', 'active', 'src_m')`,
			`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES('lin_1', 'src_m', 'h1', 'l1', '2026-12-10T15:00:00+08:00', '{}', 1)`,
			`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES('lin_2', 'src_m', 'h2', 'l2', '2026-12-10T15:00:00+08:00', '{}', 1)`,
			`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms)
			 VALUES('led_usd', '2026-12-10T10:00:00+08:00', '2026-12-10', 5000, 'USD', 'expense', 'acct_usd', 'cat_food', 'Amazon', 'confirmed', '2026-12-10T10:00:00+08:00', 'dk1', 'lin_1', 'src_m', 'fp1', 1765332000000)`,
			`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES('led_usd', 1, '["src_m"]')`,
			`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms)
			 VALUES('led_cny', '2026-12-10T11:00:00+08:00', '2026-12-10', 9900, 'CNY', 'expense', 'acct_cny', 'cat_food', '本地', 'confirmed', '2026-12-10T11:00:00+08:00', 'dk2', 'lin_2', 'src_m', 'fp2', 1765335600000)`,
			`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES('led_cny', 1, '["src_m"]')`,
		}
		for _, q := range stmts {
			if _, err := tx.Exec(q); err != nil {
				return fmt.Errorf("exec %q: %w", q, err)
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("seed non-CNY fixture: %v", err)
	}

	snap, err := BuildSnapshot(ctx, st, BuildOptions{Clock: clock, Currency: "USD"})
	if err != nil {
		t.Fatalf("BuildSnapshot(USD): %v", err)
	}
	if snap.Currency != "USD" {
		t.Fatalf("currency = %q, want USD", snap.Currency)
	}
	if snap.Today.MonthExpenseMinor == nil || *snap.Today.MonthExpenseMinor != 5000 {
		t.Fatalf("USD month_expense_minor = %v, want 5000 (same-currency path)", snap.Today.MonthExpenseMinor)
	}
	if snap.Today.ExcludedCount != 1 {
		t.Fatalf("excluded_count = %d, want 1 (CNY row not in USD report)", snap.Today.ExcludedCount)
	}
}
