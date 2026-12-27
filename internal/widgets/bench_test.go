package widgets

import (
	"context"
	"database/sql"
	"fmt"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

const benchEntryCount = 50000

// seedBenchStore fills a store with benchEntryCount confirmed CNY expenses spread
// over the last 60 days, plus one overall budget, so both the fingerprint queries
// and the full snapshot build see realistic 50k-row costs.
func seedBenchStore(tb testing.TB, st *store.Store, clock func() time.Time) {
	tb.Helper()
	ctx := context.Background()
	asOf := clock()
	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO source(source_id, name, source_type, status, metadata) VALUES('src_bench', '基准', 'csv', 'active', '{}')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_sources(source_id, name, source_type, status) VALUES('src_bench', '基准', 'csv', 'active')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO account(account_id, name, account_type, currency, status, source_id) VALUES('acct_bench', '基准卡', 'card', 'CNY', 'active', 'src_bench')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status, source_id) VALUES('acct_bench', '基准卡', 'card', 'CNY', 'active', 'src_bench')`); err != nil {
			return err
		}
		lineage, err := tx.Prepare(`INSERT INTO lineage_records(lineage_id, source_id, content_hash, locator, imported_at, raw_row, immutable) VALUES(?, 'src_bench', ?, ?, ?, '{}', 1)`)
		if err != nil {
			return err
		}
		defer lineage.Close()
		entries, err := tx.Prepare(`INSERT INTO ledger_entries(entry_id, occurred_at, business_date, amount_minor, currency, direction, account_id, category_id, merchant_name, status, confirmed_at, dedupe_key, lineage_id, source_id, match_fingerprint, occurred_at_epoch_ms)
			VALUES(?, ?, ?, ?, 'CNY', 'expense', 'acct_bench', ?, ?, 'confirmed', ?, ?, ?, 'src_bench', ?, ?)`)
		if err != nil {
			return err
		}
		defer entries.Close()
		meta, err := tx.Prepare(`INSERT INTO ledger_entry_metadata(entry_id, revision, source_refs) VALUES(?, 1, '["src_bench"]')`)
		if err != nil {
			return err
		}
		defer meta.Close()

		categories := []string{"cat_food", "cat_transport", "cat_shopping", "cat_housing", "cat_health"}
		for i := 0; i < benchEntryCount; i++ {
			at := asOf.AddDate(0, 0, -(i % 60)).Add(-time.Duration(i%24) * time.Hour)
			id := fmt.Sprintf("led_bench_%06d", i)
			if _, err := lineage.Exec(id, "h_"+id, "l_"+id, at.Format(time.RFC3339)); err != nil {
				return err
			}
			if _, err := entries.Exec(id, at.Format(time.RFC3339), at.Format(time.DateOnly), int64(1000+i%9000),
				categories[i%len(categories)], "商户"+id, at.Format(time.RFC3339), "dk_"+id, id, "fp_"+id, at.UnixMilli()); err != nil {
				return err
			}
			if _, err := meta.Exec(id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		tb.Fatalf("seed benchmark store: %v", err)
	}
	appSvc := app.New(st, app.WithClock(clock))
	month := asOf.Format("2006-01")
	if _, err := appSvc.UpsertBudget(ctx, app.BudgetUpsertRequest{
		Scope: "overall", Month: month, Currency: "CNY", LimitMinor: 500_000_00, WarnPct: 80,
	}); err != nil {
		tb.Fatalf("seed benchmark budget: %v", err)
	}
	// Warm the dataset cache so the benchmark measures the documented "hot store".
	if _, err := st.Dataset(asOf); err != nil {
		tb.Fatalf("warm dataset: %v", err)
	}
}

func benchClock() func() time.Time {
	at := time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai)
	return func() time.Time { return at }
}

// BenchmarkFingerprint50k targets p95 < 5ms on a 50k-entry ledger (design §3.3.1).
func BenchmarkFingerprint50k(b *testing.B) {
	st, err := store.OpenStore(b.TempDir() + "/bench.db")
	if err != nil {
		b.Fatalf("OpenStore: %v", err)
	}
	defer func() { _ = st.Close() }()
	clock := benchClock()
	seedBenchStore(b, st, clock)
	opts := baseFingerprintOptions(clock)
	ctx := context.Background()

	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if _, err := ComputeFingerprint(ctx, st, opts); err != nil {
			b.Fatalf("ComputeFingerprint: %v", err)
		}
	}
}

// BenchmarkBuildSnapshot50k targets < 250ms on a hot 50k-entry store (design §6.4).
func BenchmarkBuildSnapshot50k(b *testing.B) {
	st, err := store.OpenStore(b.TempDir() + "/bench.db")
	if err != nil {
		b.Fatalf("OpenStore: %v", err)
	}
	defer func() { _ = st.Close() }()
	clock := benchClock()
	seedBenchStore(b, st, clock)
	ctx := context.Background()
	prefs := goldenPrefs()

	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if _, err := BuildSnapshot(ctx, st, BuildOptions{
			Clock:         clock,
			Currency:      prefs.Currency,
			PrivacyMasked: false,
			QuickPresets:  prefs.QuickPresets,
			ProfileID:     "default",
			ContentRev:    "0000000000000000",
			Producer:      ProducerDesktop,
			HorizonDays:   14,
		}); err != nil {
			b.Fatalf("BuildSnapshot: %v", err)
		}
	}
}
