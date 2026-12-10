package widgets

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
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

	// Verify exact single-currency int64 totals (USD 5000 NOT mixed into CNY 428500!).
	if snap.Today.State != "complete" {
		t.Fatalf("expected today.state=complete, got %q", snap.Today.State)
	}
	if snap.Today.MonthExpenseMinor == nil || *snap.Today.MonthExpenseMinor != 428500 {
		t.Fatalf("expected month_expense_minor=428500 (CNY only), got %v", snap.Today.MonthExpenseMinor)
	}
	if snap.Today.MonthSpendText != "¥4,285.00" {
		t.Fatalf("expected month_expense_text=¥4,285.00, got %q", snap.Today.MonthSpendText)
	}
	if snap.Today.TodayExpenseMinor == nil || *snap.Today.TodayExpenseMinor != 3850 || snap.Today.TodaySpendText != "¥38.50" {
		t.Fatalf("unexpected today expense: %+v", snap.Today)
	}
	if snap.Today.SafeToSpendMinor == nil || *snap.Today.SafeToSpendMinor != 371500 || snap.Today.SafeToSpendText != "¥3,715.00" {
		t.Fatalf("unexpected safe_to_spend: %+v", snap.Today)
	}
	if snap.Today.PendingCount != 1 {
		t.Fatalf("expected pending_count=1, got %d", snap.Today.PendingCount)
	}

	// Verify budget card & Top categories.
	if snap.Plan.State != "complete" || snap.Plan.UsedPercent != 54 || snap.Plan.RemainingText != "剩余 ¥3,715.00" {
		t.Fatalf("unexpected budget card: %+v", snap.Plan)
	}
	if len(snap.Plan.TopCategories) != 1 || snap.Plan.TopCategories[0].CategoryID != "cat_food" {
		t.Fatalf("unexpected top_categories: %+v", snap.Plan.TopCategories)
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
	if roundTripped.Today.MonthSpendText != "¥4,285.00" || roundTripped.Plan.RemainingText != "剩余 ¥3,715.00" {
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
		"428500",
		"4,285.00",
		"371500",
		"3,715.00",
		"38.50",
		"21.00",
	} {
		if strings.Contains(maskedJSON, forbidden) {
			t.Fatalf("privacy_masked snapshot leaked plaintext token %q:\n%s", forbidden, maskedJSON)
		}
	}
	if maskedSnap.Today.MonthSpendText != "¥••••" || maskedSnap.Plan.UsedPercent != 54 {
		t.Fatalf("masked snapshot should keep used_percent ring and ¥•••• text: %+v", maskedSnap)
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
