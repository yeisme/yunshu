package widgets

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

func openTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "yunshu.db"))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestBuildSnapshotEmptyLedgerUnknownNotZero(t *testing.T) {
	ctx := context.Background()
	asOf := time.Date(2026, 12, 10, 9, 30, 0, 0, model.Shanghai)
	st := openTestStore(t)

	snap, err := BuildSnapshot(ctx, st, BuildOptions{
		Clock: func() time.Time { return asOf },
	})
	if err != nil {
		t.Fatalf("BuildSnapshot empty: %v", err)
	}
	if snap.SchemaVersion != 1 || snap.AsOfDate != "2026-12-10" || snap.Currency != "CNY" {
		t.Fatalf("unexpected header: %+v", snap)
	}
	if snap.Today.State != "empty" {
		t.Fatalf("expected today.state == empty, got %q", snap.Today.State)
	}
	if snap.Today.MonthExpenseMinor != nil || snap.Today.TodayExpenseMinor != nil || snap.Today.SafeToSpendMinor != nil {
		t.Fatalf("Unknown != 0 violated: expected nil minor fields on empty ledger, got %+v", snap.Today)
	}
	if snap.Plan.State != "empty" || snap.Plan.LimitMinor != nil || snap.Plan.SpentMinor != nil {
		t.Fatalf("expected empty budget card with nil minors, got %+v", snap.Plan)
	}

	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	todayMap := m["today"].(map[string]any)
	for _, omitted := range []string{"month_expense_minor", "today_expense_minor", "safe_to_spend_minor"} {
		if _, present := todayMap[omitted]; present {
			t.Fatalf("empty ledger JSON must omit %s (never fake 0): %s", omitted, string(raw))
		}
	}
}

func TestBuildSnapshotSeededCompleteAndPrivacyMaskAndMultiCurrency(t *testing.T) {
	ctx := context.Background()
	asOf := time.Date(2026, 12, 10, 15, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return asOf }
	nowStr := asOf.Format(time.RFC3339)
	st := openTestStore(t)

	// Seed source, accounts, entries (CNY + USD to verify strict single-currency isolation!), budgets, subscriptions.
	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		_, _ = tx.Exec(`INSERT INTO source(source_id, name, source_type, status, metadata) VALUES('src_m', '手动', 'manual', 'active', '{}')`)
		_, _ = tx.Exec(`INSERT INTO ledger_sources(source_id, name, source_type, status) VALUES('src_m', '手动', 'manual', 'active')`)
		_, _ = tx.Exec(`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_cny', '招行', 'bank', 'CNY', 'active', 'src_m')`)
		_, _ = tx.Exec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_cny', '招行', 'bank', 'CNY', 'active', 'src_m')`)
		_, _ = tx.Exec(`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_usd', '美卡', 'card', 'USD', 'active', 'src_m')`)
		_, _ = tx.Exec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_usd', '美卡', 'card', 'USD', 'active', 'src_m')`)

		// Confirmed CNY expense on 2026-12-02: ¥4,246.50 (424650 minor) in cat_food.
		d1 := time.Date(2026, 12, 2, 12, 0, 0, 0, model.Shanghai)
		_, _ = tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES('lin_1', 'src_m', 'h1', 'l1', ?, '{}', 1)`, d1.Format(time.RFC3339))
		_, _ = tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms) VALUES('led_1', ?, '2026-12-02', 424650, 'CNY', 'expense', 'acct_cny', 'cat_food', '山姆会员店', 'confirmed', ?, 'dk_1', 'lin_1', 'src_m', 'fp_1', ?)`, d1.Format(time.RFC3339), d1.Format(time.RFC3339), d1.UnixMilli())
		_, _ = tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES('led_1', 1, '["src_m"]')`)

		// Confirmed CNY expense TODAY 2026-12-10: ¥38.50 (3850 minor) in cat_food -> total CNY month = 428500 (¥4,285.00).
		_, _ = tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES('lin_2', 'src_m', 'h2', 'l2', ?, '{}', 1)`, nowStr)
		_, _ = tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms) VALUES('led_2', ?, '2026-12-10', 3850, 'CNY', 'expense', 'acct_cny', 'cat_food', '瑞幸咖啡', 'confirmed', ?, 'dk_2', 'lin_2', 'src_m', 'fp_2', ?)`, nowStr, nowStr, asOf.UnixMilli())
		_, _ = tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES('led_2', 1, '["src_m"]')`)

		// Confirmed USD expense TODAY 2026-12-10: $50.00 (5000 minor) — MUST NOT be added into CNY month_expense_minor!
		_, _ = tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES('lin_3', 'src_m', 'h3', 'l3', ?, '{}', 1)`, nowStr)
		_, _ = tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms) VALUES('led_3', ?, '2026-12-10', 5000, 'USD', 'expense', 'acct_usd', 'cat_shopping', 'Amazon US', 'confirmed', ?, 'dk_3', 'lin_3', 'src_m', 'fp_3', ?)`, nowStr, nowStr, asOf.UnixMilli()+10)
		_, _ = tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES('led_3', 1, '["src_m"]')`)

		// Pending CNY entry (counts toward pending_count, NOT confirmed expense!).
		_, _ = tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES('lin_4', 'src_m', 'h4', 'l4', ?, '{}', 1)`, nowStr)
		_, _ = tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, pending_reason, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms) VALUES('led_4', ?, '2026-12-10', 1850, 'CNY', 'expense', 'acct_cny', 'cat_food', '待核咖啡', 'pending', 'missing_evidence', 'dk_4', 'lin_4', 'src_m', 'fp_4', ?)`, nowStr, asOf.UnixMilli()+20)
		_, _ = tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES('led_4', 1, '["src_m"]')`)

		// Upcoming subscriptions: one priced (3 days), one unknown price (5 days), one outside 14d window (30 days).
		_, _ = tx.Exec(`INSERT INTO subscriptions(subscription_id, account_id, source_id, merchant_name, plan_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision) VALUES('sub_1', 'acct_cny', 'src_m', 'iCloud+', '200GB', 2100, 'CNY', 'monthly', '2026-12-13', 'active', 1)`)
		_, _ = tx.Exec(`INSERT INTO subscriptions(subscription_id, account_id, source_id, merchant_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision) VALUES('sub_2', 'acct_cny', 'src_m', '未知定价服务', NULL, 'CNY', 'monthly', '2026-12-15', 'active', 1)`)
		_, _ = tx.Exec(`INSERT INTO subscriptions(subscription_id, account_id, source_id, merchant_name, price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision) VALUES('sub_far', 'acct_cny', 'src_m', '远期订阅', 9900, 'CNY', 'yearly', '2027-01-20', 'active', 1)`)
		return nil
	})
	if err != nil {
		t.Fatalf("seed ledger: %v", err)
	}

	// 1. Before setting overall budget: today.State == "partial", safe_to_spend_minor == nil (Unknown != 0!).
	partialSnap, err := BuildSnapshot(ctx, st, BuildOptions{Clock: clock, Currency: "CNY"})
	if err != nil {
		t.Fatalf("BuildSnapshot partial: %v", err)
	}
	if partialSnap.Today.State != "partial" || partialSnap.Today.SafeToSpendMinor != nil {
		t.Fatalf("without overall budget, expected state=partial & safe_to_spend_minor=nil, got %+v", partialSnap.Today)
	}

	// 2. Configure CNY overall budget (¥8,000.00 = 800000 minor) + category budget (餐饮 ¥5,000.00).
	appSvc := app.New(st, app.WithClock(clock))
	if _, err := appSvc.UpsertBudget(ctx, app.BudgetUpsertRequest{
		Scope: "overall", Month: "2026-12", Currency: "CNY", LimitMinor: 800000, WarnPct: 80,
	}); err != nil {
		t.Fatalf("UpsertBudget overall: %v", err)
	}
	if _, err := appSvc.UpsertBudget(ctx, app.BudgetUpsertRequest{
		Scope: "category", CategoryID: "cat_food", Month: "2026-12", Currency: "CNY", LimitMinor: 500000, WarnPct: 80,
	}); err != nil {
		t.Fatalf("UpsertBudget category: %v", err)
	}

	snap, err := BuildSnapshot(ctx, st, BuildOptions{Clock: clock, Currency: "CNY"})
	if err != nil {
		t.Fatalf("BuildSnapshot complete: %v", err)
	}

	// v2 (design §5.3.4 / F5): the CNY reporting profile now uses the effective-RMB
	// dataset path, so the USD 5000 row is converted at the configured 7.2 fallback rate
	// (36000 minor) instead of being silently dropped by the v1 same-currency SQL path.
	// v1 asserted 428500 here; 464500 is the corrected number and equals
	// store.Dataset(asOf).Today().Data.Mtd.TotalMinor.
	if snap.Today.State != "complete" {
		t.Fatalf("expected today.state=complete, got %q", snap.Today.State)
	}
	if snap.Today.MonthExpenseMinor == nil || *snap.Today.MonthExpenseMinor != 464500 {
		t.Fatalf("expected month_expense_minor=464500 (effective RMB), got %v", snap.Today.MonthExpenseMinor)
	}
	ds, err := st.Dataset(asOf)
	if err != nil {
		t.Fatalf("Dataset: %v", err)
	}
	if mtd := ds.Today().Data.Mtd.TotalMinor; mtd == nil || *mtd != *snap.Today.MonthExpenseMinor {
		t.Fatalf("month_expense_minor %v != Dataset.Today().Data.Mtd.TotalMinor %v", snap.Today.MonthExpenseMinor, mtd)
	}
	if snap.Today.MonthSpendText != "¥4,645.00" {
		t.Fatalf("expected month_expense_text=¥4,645.00, got %q", snap.Today.MonthSpendText)
	}
	// Today includes the converted USD row: 3850 + 36000.
	if snap.Today.TodayExpenseMinor == nil || *snap.Today.TodayExpenseMinor != 39850 || snap.Today.TodaySpendText != "¥398.50" {
		t.Fatalf("unexpected today expense: %+v", snap.Today)
	}
	if snap.Today.SafeToSpendMinor == nil || *snap.Today.SafeToSpendMinor != 335500 || snap.Today.SafeToSpendText != "¥3,355.00" {
		t.Fatalf("unexpected safe_to_spend: %+v", snap.Today)
	}
	if snap.Today.ExcludedCount != 0 {
		t.Fatalf("every row is convertible at 7.2, excluded_count = %d", snap.Today.ExcludedCount)
	}
	// daily allowance = floor((800000 - (464500-39850)) / 22) = 17061; safe = 17061-39850 < 0.
	if snap.Today.DailyAllowanceMinor == nil || *snap.Today.DailyAllowanceMinor != 17061 || snap.Today.DailyAllowanceText != "¥170.61" {
		t.Fatalf("unexpected daily_allowance: %+v", snap.Today)
	}
	if snap.Today.DailySafeState != "over_today" || snap.Today.DailySafeMinor == nil || *snap.Today.DailySafeMinor != -22789 || snap.Today.DailySafeText != "-¥227.89" {
		t.Fatalf("unexpected daily_safe: %+v", snap.Today)
	}
	if snap.Today.PendingCount != 1 {
		t.Fatalf("expected pending_count=1, got %d", snap.Today.PendingCount)
	}

	// Verify budget card & Top categories.
	if snap.Plan.State != "complete" || snap.Plan.UsedPercent != 58 || snap.Plan.RemainingText != "剩余 ¥3,355.00" {
		t.Fatalf("unexpected budget card: %+v", snap.Plan)
	}
	if snap.Plan.UsedBP != 5806 || snap.Plan.MonthElapsedBP != 3225 || snap.Plan.Pace != "ahead" {
		t.Fatalf("unexpected budget metrics: %+v", snap.Plan)
	}
	if snap.Plan.RemainingMinor == nil || *snap.Plan.RemainingMinor != 335500 {
		t.Fatalf("unexpected remaining_minor: %+v", snap.Plan)
	}
	if len(snap.Plan.TopCategories) != 1 || snap.Plan.TopCategories[0].CategoryID != "cat_food" {
		t.Fatalf("unexpected top_categories: %+v", snap.Plan.TopCategories)
	}
	if snap.Plan.TopCategories[0].UsedBP != 8570 || snap.Plan.TopCategories[0].CategoryTone != 1 {
		t.Fatalf("unexpected top_categories metrics: %+v", snap.Plan.TopCategories[0])
	}

	// Verify upcoming bills (2 within 14d, far one excluded; unknown price keeps nil AmountMinor!).
	if len(snap.UpcomingBills) != 2 {
		t.Fatalf("expected 2 upcoming bills in 14-day window, got %+v", snap.UpcomingBills)
	}
	if snap.UpcomingBills[0].ID != "sub_1" || snap.UpcomingBills[0].DaysLeft != 3 || snap.UpcomingBills[0].DisplayText != "¥21.00" {
		t.Fatalf("unexpected first bill: %+v", snap.UpcomingBills[0])
	}
	if snap.UpcomingBills[1].ID != "sub_2" || snap.UpcomingBills[1].AmountMinor != nil || snap.UpcomingBills[1].DisplayText != "金额待定" {
		t.Fatalf("unknown subscription price must stay nil (Unknown!=0): %+v", snap.UpcomingBills[1])
	}

	// Verify JSON serialization matches CONTRACT.md §3 keys verbatim & round-trips cleanly.
	rawJSON, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	for _, wantKey := range []string{`"budget":`, `"month_expense_text":`, `"today_expense_text":`, `"amount_text":`} {
		if !strings.Contains(string(rawJSON), wantKey) {
			t.Fatalf("serialized JSON missing CONTRACT.md §3 key %s: %s", wantKey, string(rawJSON))
		}
	}
	var roundTripped WidgetSnapshotV1
	if err := json.Unmarshal(rawJSON, &roundTripped); err != nil {
		t.Fatalf("round-trip unmarshal: %v", err)
	}
	if roundTripped.Today.MonthSpendText != "¥4,645.00" || roundTripped.Plan.RemainingText != "剩余 ¥3,355.00" {
		t.Fatalf("round-trip mismatch: %+v", roundTripped)
	}

	// 3. PrivacyMasked == true MUST strip ALL plaintext balances (*_minor omitted, *_text masked as ¥••••)!
	maskedSnap, err := BuildSnapshot(ctx, st, BuildOptions{Clock: clock, Currency: "CNY", PrivacyMasked: true})
	if err != nil {
		t.Fatalf("BuildSnapshot privacy masked: %v", err)
	}
	maskedJSONBytes, err := json.Marshal(maskedSnap)
	if err != nil {
		t.Fatal(err)
	}
	maskedJSON := string(maskedJSONBytes)
	for _, forbidden := range []string{
		`"month_expense_minor"`,
		`"today_expense_minor"`,
		`"safe_to_spend_minor"`,
		`"limit_minor"`,
		`"spent_minor"`,
		`"amount_minor"`,
		"464500",
		"4,645.00",
		"335500",
		"3,355.00",
		"398.50",
		"170.61",
		"227.89",
		"21.00",
	} {
		if strings.Contains(maskedJSON, forbidden) {
			t.Fatalf("privacy_masked snapshot leaked plaintext token %q:\n%s", forbidden, maskedJSON)
		}
	}
	if maskedSnap.Today.MonthSpendText != "¥••••" || maskedSnap.Plan.UsedPercent != 58 {
		t.Fatalf("masked snapshot should keep used_percent ring and ¥•••• text: %+v", maskedSnap)
	}
	// v2 (design §5.3.1 rule 5): unknown placeholders are NOT masked any more.
	if maskedSnap.UpcomingBills[1].DisplayText != "金额待定" {
		t.Fatalf("unknown subscription price must survive masking, got %q", maskedSnap.UpcomingBills[1].DisplayText)
	}
}

func TestWriteAtomicAndManagerLifecycle(t *testing.T) {
	ctx := context.Background()
	asOf := time.Date(2026, 12, 10, 16, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return asOf }
	st := openTestStore(t)

	dir := t.TempDir()
	snapPath := filepath.Join(dir, "widget_snapshot.json")
	prefsPath := filepath.Join(dir, "widget_prefs.json")

	var bridgeCalls int
	var lastBridgePayload []byte
	mgr, err := NewManager(st, ManagerOptions{
		SnapshotPath: snapPath,
		PrefsPath:    prefsPath,
		Clock:        clock,
		NotifyBridge: func(_ context.Context, rawJSON []byte) error {
			bridgeCalls++
			lastBridgePayload = append([]byte(nil), rawJSON...)
			return nil
		},
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	defer mgr.Stop()

	if _, err := mgr.Refresh(ctx); err != nil {
		t.Fatalf("Manager.Refresh: %v", err)
	}
	if bridgeCalls != 1 || !json.Valid(lastBridgePayload) {
		t.Fatalf("expected 1 valid NotifyBridge call, got calls=%d", bridgeCalls)
	}

	// UpdatePrefs toggling privacy_masked=true must immediately rewrite snapshot & notify bridge.
	prefs, err := mgr.UpdatePrefs(ctx, WidgetPrefs{PrivacyMasked: true})
	if err != nil || !prefs.PrivacyMasked {
		t.Fatalf("UpdatePrefs: %+v err=%v", prefs, err)
	}
	if bridgeCalls != 2 {
		t.Fatalf("expected NotifyBridge on UpdatePrefs, got calls=%d", bridgeCalls)
	}

	reloadedPrefs, err := mgr.GetPrefs()
	if err != nil || !reloadedPrefs.PrivacyMasked {
		t.Fatalf("GetPrefs after UpdatePrefs: %+v err=%v", reloadedPrefs, err)
	}

	// Verify atomic write left ZERO .tmp files behind!
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, ent := range entries {
		if strings.HasSuffix(ent.Name(), ".tmp") {
			t.Fatalf("found leftover temp file after WriteAtomic: %s", ent.Name())
		}
	}
}

// ---------------------------------------------------------------- Manager v2

// seedManagerBasics installs one manual source and one CNY account so tests can
// append ledger rows without repeating the boilerplate.
func seedManagerBasics(t *testing.T, st *store.Store) {
	t.Helper()
	err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		stmts := []string{
			`INSERT INTO source(source_id, name, source_type, status, metadata) VALUES('src_m', '手动', 'manual', 'active', '{}')`,
			`INSERT INTO ledger_sources(source_id, name, source_type, status) VALUES('src_m', '手动', 'manual', 'active')`,
			`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_cny', '招行', 'bank', 'CNY', 'active', 'src_m')`,
			`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_cny', '招行', 'bank', 'CNY', 'active', 'src_m')`,
		}
		for _, q := range stmts {
			if _, err := tx.Exec(q); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("seed manager basics: %v", err)
	}
}

// insertCnyExpense appends one confirmed CNY expense row.
func insertCnyExpense(t *testing.T, st *store.Store, id string, amount int64, occurredAt time.Time) {
	t.Helper()
	occurred := occurredAt.In(model.Shanghai).Format(time.RFC3339)
	businessDate := occurredAt.In(model.Shanghai).Format(time.DateOnly)
	err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES(?, 'src_m', ?, ?, ?, '{}', 1)`,
			"lin_"+id, "h_"+id, "l_"+id, occurred); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms)
			VALUES(?, ?, ?, ?, 'CNY', 'expense', 'acct_cny', 'cat_food', ?, 'confirmed', ?, ?, ?, 'src_m', ?, ?)`,
			id, occurred, businessDate, amount, id, occurred, "dk_"+id, "lin_"+id, "fp_"+id, occurredAt.UnixMilli()); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES(?, 1, '["src_m"]')`, id)
		return err
	})
	if err != nil {
		t.Fatalf("insert entry %s: %v", id, err)
	}
}

func newTestManager(t *testing.T, st *store.Store, clock func() time.Time, bridge func(context.Context, []byte) error) (*Manager, string, string) {
	t.Helper()
	dir := t.TempDir()
	snapPath := filepath.Join(dir, "widget_snapshot.json")
	prefsPath := filepath.Join(dir, "widget_prefs.json")
	mgr, err := NewManager(st, ManagerOptions{
		SnapshotPath: snapPath,
		PrefsPath:    prefsPath,
		Clock:        clock,
		Debounce:     50 * time.Millisecond,
		NotifyBridge: bridge,
		Producer:     ProducerCLI,
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	t.Cleanup(mgr.Stop)
	return mgr, snapPath, prefsPath
}

// TestManagerGetSnapshotRebuildsAfterNewData is the F4 regression: the on-disk
// file is stale and the database has newer rows, so GetSnapshot must return the
// new data instead of trusting the file.
func TestManagerGetSnapshotRebuildsAfterNewData(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	mgr, snapPath, _ := newTestManager(t, st, clock, nil)

	if _, err := mgr.Refresh(ctx); err != nil {
		t.Fatalf("Refresh: %v", err)
	}
	old, err := mgr.GetSnapshot(ctx)
	if err != nil {
		t.Fatalf("GetSnapshot: %v", err)
	}
	if old.Today.MonthExpenseMinor != nil {
		t.Fatalf("empty ledger must omit month_expense_minor, got %v", old.Today.MonthExpenseMinor)
	}

	// A CLI write lands after the file was published.
	insertCnyExpense(t, st, "led_new", 12345, clock().Add(-time.Hour))

	fresh, err := mgr.GetSnapshot(ctx)
	if err != nil {
		t.Fatalf("GetSnapshot after write: %v", err)
	}
	if fresh.Today.MonthExpenseMinor == nil || *fresh.Today.MonthExpenseMinor != 12345 {
		t.Fatalf("GetSnapshot returned stale data (F4): %v", fresh.Today.MonthExpenseMinor)
	}
	if fresh.ContentRev == old.ContentRev {
		t.Fatal("content_rev must change with the new data")
	}
	// The stale file on disk was not silently re-trusted.
	onDisk, err := mgr.GetSnapshot(ctx)
	if err != nil {
		t.Fatalf("GetSnapshot again: %v", err)
	}
	if onDisk.Today.MonthExpenseMinor == nil || *onDisk.Today.MonthExpenseMinor != 12345 {
		t.Fatalf("cached snapshot is stale: %v", onDisk.Today.MonthExpenseMinor)
	}
	if _, err := os.Stat(snapPath); err != nil {
		t.Fatalf("snapshot file: %v", err)
	}
}

// TestManagerRefreshIfChangedSkipsUnchangedFiles pins the "no rewrite, no bridge
// reload when content_rev is unchanged" rule.
func TestManagerRefreshIfChangedSkipsUnchangedFiles(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	var bridgeCalls int
	mgr, snapPath, _ := newTestManager(t, st, clock, func(context.Context, []byte) error {
		bridgeCalls++
		return nil
	})

	first, err := mgr.RefreshIfChanged(ctx, RefreshOptions{Trigger: "cli:ledger add"})
	if err != nil {
		t.Fatalf("RefreshIfChanged: %v", err)
	}
	if !first.Changed || bridgeCalls != 1 {
		t.Fatalf("first refresh must publish: changed=%v bridge=%d", first.Changed, bridgeCalls)
	}
	before, err := os.Stat(snapPath)
	if err != nil {
		t.Fatal(err)
	}

	second, err := mgr.RefreshIfChanged(ctx, RefreshOptions{Trigger: "cli:ledger add"})
	if err != nil {
		t.Fatalf("second RefreshIfChanged: %v", err)
	}
	if second.Changed {
		t.Fatal("unchanged fingerprint must not publish")
	}
	if second.ContentRev != first.ContentRev {
		t.Fatalf("content rev drift: %q != %q", second.ContentRev, first.ContentRev)
	}
	if bridgeCalls != 1 {
		t.Fatalf("unchanged snapshot must not reload OS widgets, bridge calls = %d", bridgeCalls)
	}
	after, err := os.Stat(snapPath)
	if err != nil {
		t.Fatal(err)
	}
	if !after.ModTime().Equal(before.ModTime()) {
		t.Fatalf("snapshot file was rewritten with identical content (%v -> %v)", before.ModTime(), after.ModTime())
	}

	// Force always rebuilds and republishes.
	forced, err := mgr.RefreshIfChanged(ctx, RefreshOptions{Trigger: "manual", Force: true})
	if err != nil {
		t.Fatalf("forced refresh: %v", err)
	}
	if !forced.Changed || bridgeCalls != 2 {
		t.Fatalf("Force must republish: changed=%v bridge=%d", forced.Changed, bridgeCalls)
	}
}

func TestManagerInvalidateCoalesces(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	var mu sync.Mutex
	bridges := 0
	mgr, snapPath, _ := newTestManager(t, st, clock, func(context.Context, []byte) error {
		mu.Lock()
		bridges++
		mu.Unlock()
		return nil
	})
	_ = ctx

	for i := 0; i < 5; i++ {
		mgr.Invalidate("desktop.Command")
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(snapPath); err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := os.Stat(snapPath); err != nil {
		t.Fatalf("debounced refresh never published: %v", err)
	}
	time.Sleep(300 * time.Millisecond) // let any extra timer fire
	mu.Lock()
	calls := bridges
	mu.Unlock()
	if calls != 1 {
		t.Fatalf("Invalidate must coalesce a burst into one publish, got %d bridge calls", calls)
	}
}

func TestManagerSnapshotForHTTPMasking(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	insertCnyExpense(t, st, "led_http", 4321, clock())
	mgr, _, _ := newTestManager(t, st, clock, nil)

	plain, err := mgr.SnapshotForHTTP(ctx, false)
	if err != nil {
		t.Fatalf("SnapshotForHTTP(false): %v", err)
	}
	if plain.PrivacyMasked {
		t.Fatal("unmasked request must not be masked")
	}
	if len(plain.Body) == 0 || plain.Body[0] != '{' {
		t.Fatalf("body must be compact JSON, got %q", string(plain.Body[:min(8, len(plain.Body))]))
	}
	if bytes.Contains(plain.Body, []byte("\n")) {
		t.Fatal("HTTP body must be compact (no newlines)")
	}

	masked, err := mgr.SnapshotForHTTP(ctx, true)
	if err != nil {
		t.Fatalf("SnapshotForHTTP(true): %v", err)
	}
	if !masked.PrivacyMasked {
		t.Fatal("forceMasked must produce privacy_masked=true")
	}
	if err := AssertNoMinorKeys(masked.Body); err != nil {
		t.Fatalf("masked HTTP body violates I2: %v", err)
	}
	if masked.ContentRev == plain.ContentRev {
		t.Fatal("masked body must have a distinct content_rev")
	}
	if len(masked.ContentRev) != 16 {
		t.Fatalf("masked content_rev = %q, want 16 hex chars", masked.ContentRev)
	}

	// Stable across calls (ETag must not flap).
	again, err := mgr.SnapshotForHTTP(ctx, true)
	if err != nil {
		t.Fatalf("SnapshotForHTTP(true) again: %v", err)
	}
	if again.ContentRev != masked.ContentRev || !bytes.Equal(again.Body, masked.Body) {
		t.Fatal("masked HTTP snapshot must be byte-stable for identical input")
	}
}

func TestManagerStatusAndSidecar(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	mgr, _, _ := newTestManager(t, st, clock, nil)

	before, err := mgr.Status(ctx)
	if err != nil {
		t.Fatalf("Status before refresh: %v", err)
	}
	if before.Exists || before.InSync {
		t.Fatalf("fresh manager must report no snapshot: %+v", before)
	}
	if before.Mode != "auto" {
		t.Fatalf("mode = %q, want auto", before.Mode)
	}

	out, err := mgr.RefreshIfChanged(ctx, RefreshOptions{Trigger: "cli:ledger add"})
	if err != nil {
		t.Fatalf("RefreshIfChanged: %v", err)
	}

	after, err := mgr.Status(ctx)
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if !after.Exists || !after.InSync {
		t.Fatalf("published snapshot must be in sync: %+v", after)
	}
	if after.ContentRev != out.ContentRev || after.CurrentContentRev != out.ContentRev {
		t.Fatalf("content rev mismatch: %+v (out %q)", after, out.ContentRev)
	}
	if after.Dirty {
		t.Fatal("sidecar must not stay dirty after a successful publish")
	}
	if after.LastRefresh.Trigger != "cli:ledger add" {
		t.Fatalf("sidecar trigger = %q", after.LastRefresh.Trigger)
	}
	if after.AgeSec != 0 {
		t.Fatalf("age_sec = %d, want 0 for a fixed clock", after.AgeSec)
	}

	// A newer write makes the published snapshot out of sync.
	insertCnyExpense(t, st, "led_after", 100, clock().Add(-time.Minute))
	stale, err := mgr.Status(ctx)
	if err != nil {
		t.Fatalf("Status after write: %v", err)
	}
	if stale.InSync {
		t.Fatal("status must report in_sync=false after a newer write")
	}
	if stale.CurrentContentRev == stale.ContentRev {
		t.Fatal("current_content_rev must differ from the published content_rev")
	}
}

func TestManagerRefreshIfChangedLockBusyMarksDirty(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	mgr, snapPath, _ := newTestManager(t, st, clock, nil)

	held, err := AcquireLock(ctx, mgr.LockPath(), time.Second, clock)
	if err != nil {
		t.Fatalf("AcquireLock: %v", err)
	}
	defer func() { _ = held.Release() }()

	if _, err := mgr.RefreshIfChanged(ctx, RefreshOptions{Trigger: "cli:x", LockWait: 80 * time.Millisecond}); !errors.Is(err, ErrLockBusy) {
		t.Fatalf("busy lock must surface ErrLockBusy, got %v", err)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(snapPath), DirtyFileName)); err != nil {
		t.Fatalf("busy refresh must leave a dirty marker: %v", err)
	}
	status, err := mgr.Status(ctx)
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if !status.Dirty {
		t.Fatal("status must report dirty after a busy refresh")
	}
}

func TestManagerGetSnapshotIsSingleFlight(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	mgr, _, _ := newTestManager(t, st, clock, nil)

	const n = 8
	results := make([]WidgetSnapshotV1, n)
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results[i], errs[i] = mgr.GetSnapshot(ctx)
		}(i)
	}
	wg.Wait()
	for i := 0; i < n; i++ {
		if errs[i] != nil {
			t.Fatalf("GetSnapshot %d: %v", i, errs[i])
		}
		if results[i].ContentRev != results[0].ContentRev {
			t.Fatalf("concurrent GetSnapshot returned divergent content_rev: %q vs %q", results[i].ContentRev, results[0].ContentRev)
		}
	}
}

func TestManagerUpdatePrefsNormalizesPresets(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	mgr, _, prefsPath := newTestManager(t, st, clock, nil)

	prefs, err := mgr.UpdatePrefs(ctx, WidgetPrefs{PrivacyMasked: true})
	if err != nil {
		t.Fatalf("UpdatePrefs: %v", err)
	}
	if prefs.Currency != "CNY" || prefs.UpcomingHorizonDays != DefaultUpcomingHorizonDays {
		t.Fatalf("prefs defaults not normalised: %+v", prefs)
	}
	if len(prefs.QuickPresets) != 4 {
		t.Fatalf("expected the 4 default presets, got %d", len(prefs.QuickPresets))
	}
	for _, p := range prefs.QuickPresets {
		if !strings.Contains(p.DeepLink, "source=widget") {
			t.Fatalf("preset deep link not normalised: %+v", p)
		}
		if strings.Contains(p.Label, "¥") {
			t.Fatalf("preset label must never contain an amount: %q", p.Label)
		}
	}

	raw, err := os.ReadFile(prefsPath)
	if err != nil {
		t.Fatalf("read prefs: %v", err)
	}
	for _, key := range []string{`"lock_screen_amounts"`, `"upcoming_horizon_days"`, `"confirm"`, `"account_id"`, `"category_tone"`} {
		if !bytes.Contains(raw, []byte(key)) {
			t.Fatalf("persisted prefs missing v2 key %s: %s", key, raw)
		}
	}
}

// TestManagerConcurrentRefreshBuildsOnce covers design §3.3.7: when two goroutines
// race for the snapshot, exactly one performs the build+publish.
func TestManagerConcurrentRefreshBuildsOnce(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	var mu sync.Mutex
	builds := 0
	mgr, _, _ := newTestManager(t, st, clock, func(context.Context, []byte) error {
		mu.Lock()
		builds++
		mu.Unlock()
		return nil
	})

	outcomes := make([]RefreshOutcome, 2)
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			outcomes[i], errs[i] = mgr.RefreshIfChanged(ctx, RefreshOptions{Trigger: "cli:race", LockWait: 2 * time.Second})
		}(i)
	}
	wg.Wait()

	published := 0
	for i := 0; i < 2; i++ {
		if errs[i] != nil {
			t.Fatalf("concurrent refresh %d: %v", i, errs[i])
		}
		if outcomes[i].Changed {
			published++
		}
	}
	if published != 1 {
		t.Fatalf("exactly one racer must publish, got %d", published)
	}
	mu.Lock()
	defer mu.Unlock()
	if builds != 1 {
		t.Fatalf("NotifyBridge must fire once, got %d", builds)
	}
}

// TestManagerRefreshPicksUpWriteDuringIdleWindow asserts the post-release
// fingerprint re-check: a write that lands between two refreshes is always picked
// up by the next call instead of being pinned to the stale content_rev.
func TestManagerRefreshPicksUpWriteDuringIdleWindow(t *testing.T) {
	ctx := context.Background()
	clock := fpClock(time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai))
	st := openTestStore(t)
	seedManagerBasics(t, st)
	mgr, snapPath, _ := newTestManager(t, st, clock, nil)

	first, err := mgr.RefreshIfChanged(ctx, RefreshOptions{Trigger: "cli:ledger add"})
	if err != nil {
		t.Fatalf("first refresh: %v", err)
	}
	insertCnyExpense(t, st, "led_later", 777, clock().Add(-time.Minute))
	second, err := mgr.RefreshIfChanged(ctx, RefreshOptions{Trigger: "cli:ledger add"})
	if err != nil {
		t.Fatalf("second refresh: %v", err)
	}
	if !second.Changed || second.ContentRev == first.ContentRev {
		t.Fatal("a write between refreshes must produce a new content_rev")
	}
	if second.Snapshot.Today.MonthExpenseMinor == nil || *second.Snapshot.Today.MonthExpenseMinor != 777 {
		t.Fatalf("refreshed snapshot missing the new row: %v", second.Snapshot.Today.MonthExpenseMinor)
	}
	raw, err := os.ReadFile(snapPath)
	if err != nil {
		t.Fatalf("read published snapshot: %v", err)
	}
	if !bytes.Contains(raw, []byte(`"month_expense_minor": 777`)) && !bytes.Contains(raw, []byte(`"month_expense_minor":777`)) {
		t.Fatalf("published file does not contain the new amount:\n%s", raw)
	}
}
