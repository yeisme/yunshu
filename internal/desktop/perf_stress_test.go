package desktop

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// Bulk-load historical rows in one transaction. Each month's import has a real
// hash-chained audit record, which also links its actual-billed FX settlements.
func seedStressLedger(tb testing.TB, count int) (*store.Store, *Service) {
	tb.Helper()
	st, err := store.OpenStore(filepath.Join(tb.TempDir(), "ledger.db"))
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() {
		if err := st.Close(); err != nil {
			tb.Error(err)
		}
	})
	ctx := tb.Context()
	err = st.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.Exec(
			`INSERT INTO source(source_id,name,source_type,status,coverage_start,coverage_end) VALUES('src_stress','Fixture CSV','csv','active','2024-12-01','2026-11-21');
    INSERT INTO account(account_id,name,account_type,currency,status,source_id) VALUES('acct_stress','Fixture card','card','CNY','active','src_stress');
    INSERT INTO category(category_id,name,kind,is_system,sort_order,status) VALUES('cat_stress','Archived travel','expense',0,120,'archived')`)
		if err != nil {
			return err
		}
		lineage, err := tx.Prepare(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,imported_at,raw_row) VALUES(?,'src_stress',?,?,?,'{}')`)
		if err != nil {
			return err
		}
		defer lineage.Close()
		entry, err := tx.Prepare(`INSERT INTO ledger_entries(entry_id,occurred_at,business_date,occurred_at_epoch_ms,amount_minor,currency,direction,account_id,category_id,merchant_name,status,pending_reason,confirmed_at,excluded_reason,dedupe_key,lineage_id,source_id,match_fingerprint)
  VALUES(?,?,?,?,?,?,?,'acct_stress',?,?,?,?,?,?,?,?,'src_stress',?)`)
		if err != nil {
			return err
		}
		defer entry.Close()
		meta, err := tx.Prepare(`INSERT INTO ledger_entry_metadata(entry_id,revision,source_refs,voided_at) VALUES(?,1,'["src_stress"]',?)`)
		if err != nil {
			return err
		}
		defer meta.Close()
		start := time.Date(2024, 12, 1, 9, 0, 0, 0, model.Shanghai)
		for month := range 24 {
			first := start.AddDate(0, month, 0)
			batch := fmt.Sprintf("month_%02d", month)
			audit, err := (app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{AuditID: "aud_" + batch, TraceID: "trace_" + batch, ActorID: "fixture", ActorType: "user", Entrypoint: "import", Action: "import.committed", ResourceRefs: []string{batch}, OccurredAt: first.Format(time.RFC3339)})
			if err != nil {
				return err
			}
			lo, hi := month*count/24, (month+1)*count/24
			for i := lo; i < hi; i++ {
				// Six rows share a millisecond. Reversed fractional keys plus exact
				// ties exercise both components of the default descending cursor.
				group := (i - lo) / 6
				at := first.Add(time.Duration(group) * 20 * 24 * time.Hour / time.Duration((hi-lo+5)/6)).Truncate(time.Millisecond).Add(time.Duration(2-i%3) * time.Microsecond)
				stamp, date := at.Format(time.RFC3339Nano), at.Format(time.DateOnly)
				id := fmt.Sprintf("led_stress_%06d", i)
				amountMinor := int64(101 + i%35999)
				status := "confirmed"
				var pending, confirmed, excluded, voided any
				switch i % 10 {
				case 7:
					status, pending = "pending", "missing_evidence"
				case 8:
					status, excluded = "excluded", "duplicate"
				case 9:
					status, voided = "voided", stamp
				default:
					confirmed = stamp
				}
				currency, direction, category := "CNY", "expense", "cat_food"
				if i%20 == 0 || i%20 == 1 {
					currency = "USD"
				}
				if i%10 == 2 {
					direction = "refund"
				}
				if i%4 == 0 {
					category = "cat_stress"
				}
				if _, err := lineage.Exec("lin_"+id, batch, id, stamp); err != nil {
					return err
				}
				if _, err := entry.Exec(id, stamp, date, at.UnixMilli(), amountMinor, currency, direction, category, fmt.Sprintf("Store %02d", i%40), status, pending, confirmed, excluded, id, "lin_"+id, id); err != nil {
					return err
				}
				if _, err := meta.Exec(id, voided); err != nil {
					return err
				}
				if i%20 == 0 {
					_, err = tx.Exec(`INSERT INTO entry_settlement(settlement_id,entry_id,settlement_currency,settlement_amount_minor,settlement_mode,settlement_date,effective_rate_num,effective_rate_den,audit_id,created_at) VALUES(?,?,'CNY',?,'actual_billed',?,7,1,?,?)`, "stl_"+id, id, amountMinor*7, date, audit.AuditID, stamp)
					if err != nil {
						return err
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		tb.Fatal(err)
	}
	rt := &fakeRuntime{dataset: DatasetReal, store: st}
	rt.setClock(testAsOf)
	svc := New(rt)
	tb.Cleanup(func() {
		_ = svc.Close()
	})
	return st, svc
}

func stressJSONBytes(t testing.TB, v any) int {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return len(b)
}

func TestStressLedgerLifecycleScale(t *testing.T) {
	sizes := []int{5000}
	if os.Getenv("YUNSHU_STRESS") == "1" {
		sizes = append(sizes, 50000, 250000)
	}
	for _, count := range sizes {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			st, svc := seedStressLedger(t, count)
			q := app.LedgerPageQuery{PageSize: 50}
			start := time.Now()
			sqlSummary, err := svc.EntriesSummary(q)
			sqlOnlyTime := time.Since(start)
			if err != nil || sqlSummary.Total != count {
				t.Fatalf("SQL summary count=%d: %v", sqlSummary.Total, err)
			}
			start = time.Now()
			cold, err := st.Dataset(testAsOf)
			coldTime := time.Since(start)
			if err != nil {
				t.Fatal(err)
			}
			warmAt := testAsOf.Add(time.Nanosecond)
			start = time.Now()
			warm, err := st.Dataset(warmAt)
			warmTime := time.Since(start)
			if err != nil || !warm.AsOf().Equal(warmAt) || !cold.AsOf().Equal(testAsOf) {
				t.Fatalf("warm snapshot cutoff: %v", err)
			}
			start = time.Now()
			before, err := svc.EntriesSummary(app.LedgerPageQuery{Days: 14})
			summaryCold := time.Since(start)
			if err != nil || before.Total != count {
				t.Fatalf("cold summary count=%d: %v", before.Total, err)
			}
			rec := recordEntry(t, svc, "post-seed", 12345)
			start = time.Now()
			snap, err := st.Dataset(testAsOf)
			afterTime := time.Since(start)
			if err != nil {
				t.Fatal(err)
			}
			start = time.Now()
			page, err := svc.QueryEntriesPage(q)
			pageTime := time.Since(start)
			if err != nil {
				t.Fatal(err)
			}
			pageBytes := stressJSONBytes(t, page)
			if len(page.Rows) != 50 || pageBytes > 100*1024 {
				t.Fatalf("first page rows=%d bytes=%d", len(page.Rows), pageBytes)
			}
			start = time.Now()
			sum, err := svc.EntriesSummary(q)
			summaryTime := time.Since(start)
			if err != nil {
				t.Fatal(err)
			}
			start = time.Now()
			again, err := svc.EntriesSummary(q)
			summaryWarm := time.Since(start)
			if err != nil || !reflect.DeepEqual(again, sum) {
				t.Fatalf("warm summary mismatch: %v", err)
			}
			wantCounts := map[string]int{"confirmed": 7 * count / 10, "pending": count/10 + 1, "voided": count / 10, "excluded": count / 10}
			if sum.Total != count+1 || !maps.Equal(sum.StatusCounts, wantCounts) || sum.MissingFX != count/20 || sum.TotalMinor != nil {
				t.Fatalf("summary total=%d counts=%v missingFX=%d totalMinor=%v", sum.Total, sum.StatusCounts, sum.MissingFX, sum.TotalMinor)
			}
			rows := snap.Entries("", "", "all", 0).Rows
			if len(rows) != count+1 || rows[0].EntryID != rec.EntryID {
				t.Fatalf("post-write snapshot rows=%d, expected new entry first", len(rows))
			}
			// The archived category includes billed foreign expenses. Its group
			// remains priceable even though another category has missing FX.
			var archivedMinor int64
			for _, r := range rows {
				if r.CategoryID == nil || *r.CategoryID != "cat_stress" || r.Status != "confirmed" {
					continue
				}
				amountMinor := r.AmountMinor
				if r.Currency != "CNY" {
					if r.SettlementAmountMinor == nil || *r.SettlementAmountMinor != 7*r.AmountMinor {
						t.Fatalf("missing or incorrect settlement on %s", r.EntryID)
					}
					amountMinor = *r.SettlementAmountMinor
				}
				if r.Direction == "refund" {
					amountMinor = -amountMinor
				}
				archivedMinor += amountMinor
			}
			found := false
			for _, g := range sum.Groups {
				if g.CategoryID == "cat_stress" {
					found = g.CategoryName == "Archived travel" && g.Count == count/4 && g.TotalMinor != nil && *g.TotalMinor == archivedMinor
				}
			}
			if !found {
				t.Fatalf("archived category summary mismatch, expected %d minor", archivedMinor)
			}
			n, pages := 0, 0
			for {
				pages++
				if len(page.Rows) == 0 || page.Total != len(rows) {
					t.Fatalf("page %d length=%d total=%d", pages, len(page.Rows), page.Total)
				}
				for _, r := range page.Rows {
					if n >= len(rows) {
						t.Fatal("extra row", r.EntryID)
					}
					want := rows[n]
					if r.EntryID != want.EntryID || r.AmountMinor != want.AmountMinor || r.Currency != want.Currency {
						t.Fatalf("row %d: got %s %d %s, want %s %d %s", n, r.EntryID, r.AmountMinor, r.Currency, want.EntryID, want.AmountMinor, want.Currency)
					}
					n++
				}
				if page.NextCursor == nil {
					break
				}
				q.Cursor = *page.NextCursor
				page, err = svc.QueryEntriesPage(q)
				if err != nil {
					t.Fatal(err)
				}
			}
			if n != len(rows) {
				t.Fatalf("stitched %d/%d", n, len(rows))
			}
			audit, err := svc.VerifyAuditChain()
			if err != nil || !audit.Valid || audit.Count < 25 {
				t.Fatalf("audit %+v: %v", audit, err)
			}
			ms := func(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }
			t.Logf("seed=%d cold_ms=%.3f warm_plus_1ns_ms=%.3f after_write_ms=%.3f page50_ms=%.3f page_json_bytes=%d summary_sql_only_ms=%.3f summary_dataset_days14_ms=%.3f summary_after_write_ms=%.3f summary_warm_ms=%.3f summary_json_bytes=%d pages=%d reconciled_rows=%d missing_fx=%d audit_count=%d audit_valid=%t", count, ms(coldTime), ms(warmTime), ms(afterTime), ms(pageTime), pageBytes, ms(sqlOnlyTime), ms(summaryCold), ms(summaryTime), ms(summaryWarm), stressJSONBytes(t, sum), pages, n, sum.MissingFX, audit.Count, audit.Valid)
		})
	}
}

func BenchmarkDesktopLedgerPage50k(b *testing.B) {
	_, svc := seedStressLedger(b, 50000)
	q := app.LedgerPageQuery{PageSize: 50}
	b.ReportAllocs()
	for b.Loop() {
		page, err := svc.QueryEntriesPage(q)
		if err != nil || len(page.Rows) != 50 || page.Total != 50000 {
			b.Fatalf("page rows=%d total=%d: %v", len(page.Rows), page.Total, err)
		}
	}
}

func BenchmarkDesktopEntriesSummary50k(b *testing.B) {
	_, svc := seedStressLedger(b, 50000)
	b.ReportAllocs()
	for b.Loop() {
		sum, err := svc.EntriesSummary(app.LedgerPageQuery{})
		if err != nil || sum.Total != 50000 {
			b.Fatalf("summary total=%d: %v", sum.Total, err)
		}
	}
}

func BenchmarkDesktopEntriesSummary50kWarm(b *testing.B) {
	_, svc := seedStressLedger(b, 50000)
	if _, err := svc.EntriesSummary(app.LedgerPageQuery{}); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	for b.Loop() {
		sum, err := svc.EntriesSummary(app.LedgerPageQuery{})
		if err != nil || sum.Total != 50000 {
			b.Fatalf("warm summary count=%d: %v", sum.Total, err)
		}
	}
}
