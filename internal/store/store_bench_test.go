package store_test

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// Results and methodology: docs/w4-sqlite-v7-2026-11-29.md.

const benchEntries = 50_000

var benchAsOf = time.Date(2026, 11, 29, 9, 0, 0, 0, model.Shanghai)

func benchClock() time.Time { return benchAsOf }

func BenchmarkStoreDatasetLoad5000(b *testing.B) {
	b.ReportAllocs()
	s, err := store.OpenStore(filepath.Join(b.TempDir(), "dataset-5000.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = s.Close() })

	entries := make([]model.LedgerEntry, 5000)
	for i := range entries {
		occurredAt := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(i) * time.Minute)
		confirmedAt := occurredAt.Format(time.RFC3339)
		importBatchID := fmt.Sprintf("batch_store_%04d", i)
		entries[i] = model.LedgerEntry{
			EntryID:       fmt.Sprintf("led_store_%04d", i),
			OccurredAt:    occurredAt.Format(time.RFC3339),
			AmountMinor:   int64(100 + i),
			Currency:      "CNY",
			Direction:     "expense",
			AccountID:     "acct_store_bench",
			MerchantName:  ptr("store benchmark"),
			Status:        "confirmed",
			ConfirmedAt:   &confirmedAt,
			DedupeKey:     fmt.Sprintf("dedupe_store_%04d", i),
			ImportBatchID: &importBatchID,
			LineageID:     fmt.Sprintf("lin_store_%04d", i),
			SourceRefs:    []string{"src_store_bench"},
			Revision:      (i % 5) + 1,
		}
	}
	if err := s.Seed(model.LedgerSeed{
		At:      benchAsOf,
		Entries: entries,
		Accounts: map[string]model.Account{
			"acct_store_bench": {AccountID: "acct_store_bench", Name: "Store benchmark", AccountType: "bank", Currency: "CNY", Status: "active", SourceID: ptr("src_store_bench")},
		},
		Sources: []model.Source{{SourceID: "src_store_bench", Name: "Store benchmark", SourceType: "manual", Status: "active"}},
	}); err != nil {
		b.Fatal(err)
	}

	b.Run("Dataset", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, err := s.Dataset(benchAsOf); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("Entries", func(b *testing.B) {
		b.ReportAllocs()
		for b.Loop() {
			if _, err := s.Entries(); err != nil {
				b.Fatal(err)
			}
		}
	})
}

// BenchmarkSQLiteV7 measures the schema v7 hot paths on a 50,000-entry ledger
// with 50,000 audit events. The v6 file is the v7 file without the two v7
// ledger indexes, i.e. the v6 ledger index set over identical rows. legacy-*
// cases replay the SQL or algorithm each change replaced; every pair is first
// checked for identical results at full size.
func BenchmarkSQLiteV7(b *testing.B) {
	dir := b.TempDir()
	seed := filepath.Join(dir, "seed.db")
	buildBenchFixture(b, seed)
	v7Path, v6Path := filepath.Join(dir, "v7.db"), filepath.Join(dir, "v6.db")
	vacuumInto(b, seed, v7Path)
	vacuumInto(b, seed, v6Path)
	rawExec(b, v6Path, `DROP INDEX idx_ledger_category; DROP INDEX idx_ledger_occurred`)
	paths := map[string]string{"v6": v6Path, "v7": v7Path}
	ctx := context.Background()

	b.Run("category", func(b *testing.B) {
		const legacy = `SELECT c.category_id, c.name, c.kind, c.is_system, c.sort_order, c.status,
			COALESCE((SELECT MAX(ch.revision) FROM changelog ch WHERE ch.entity_type = 'category' AND ch.entity_id = c.category_id), 1),
			COALESCE((SELECT COUNT(*) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status != 'voided'), 0),
			COALESCE((SELECT COUNT(*) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status = 'confirmed'), 0),
			COALESCE((SELECT SUM(CASE WHEN e.direction = 'refund' THEN -e.amount_minor ELSE e.amount_minor END) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status = 'confirmed'), 0)
			FROM category c WHERE c.status = 'active' ORDER BY c.kind ASC, c.sort_order ASC, c.name ASC`
		st, a := openBench(b, v7Path)
		got, err := a.ListCategories(ctx, app.ListCategoriesQuery{})
		if want := legacyCategories(b, st, legacy); err != nil || !reflect.DeepEqual(got.Items, want) || len(want) < 30 {
			b.Fatalf("ListCategories differs from legacy at 50k rows (%d vs %d items): %v", len(got.Items), len(want), err)
		}
		for _, v := range []string{"v6", "v7"} {
			b.Run("list/legacy-correlated/"+v, func(b *testing.B) {
				st, _ := openBench(b, paths[v])
				for b.Loop() {
					legacyCategories(b, st, legacy)
				}
			})
			b.Run("list/ListCategories/"+v, func(b *testing.B) {
				_, a := openBench(b, paths[v])
				for b.Loop() {
					if _, err := a.ListCategories(ctx, app.ListCategoriesQuery{}); err != nil {
						b.Fatal(err)
					}
				}
			})
		}
		const legacyOne = `SELECT c.category_id, c.name, c.kind, c.is_system, c.sort_order, c.status, 1,
			COALESCE((SELECT COUNT(*) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status != 'voided'), 0),
			COALESCE((SELECT COUNT(*) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status = 'confirmed'), 0),
			COALESCE((SELECT SUM(CASE WHEN e.direction = 'refund' THEN -e.amount_minor ELSE e.amount_minor END) FROM ledger_entries e WHERE e.category_id = c.category_id AND e.status = 'confirmed'), 0)
			FROM category c WHERE c.category_id = ?`
		b.Run("snapshot/legacy-correlated/v6", func(b *testing.B) {
			st, _ := openBench(b, v6Path)
			for b.Loop() {
				legacyCategories(b, st, legacyOne, "cat_food")
			}
		})
		for _, v := range []string{"v6", "v7"} {
			b.Run("snapshot/GetCategory/"+v, func(b *testing.B) {
				_, a := openBench(b, paths[v])
				for b.Loop() {
					if _, err := a.GetCategory(ctx, "cat_food"); err != nil {
						b.Fatal(err)
					}
				}
			})
		}
	})

	b.Run("timeline", func(b *testing.B) {
		const page = `SELECT entry_id, occurred_at, amount_minor, currency, direction, category_id, merchant_name, status
			FROM ledger_entries ORDER BY occurred_at_epoch_ms DESC, entry_id DESC LIMIT 50`
		for _, v := range []string{"v6", "v7"} {
			b.Run("limit50/"+v, func(b *testing.B) {
				st, _ := openBench(b, paths[v])
				for b.Loop() {
					countRows(b, st, page)
				}
			})
			b.Run("QueryEntries/"+v, func(b *testing.B) {
				_, a := openBench(b, paths[v])
				for b.Loop() {
					if res, err := a.QueryEntries(ctx, app.EntryQuery{PageSize: 50}); err != nil || len(res.Items) != 50 {
						b.Fatalf("QueryEntries items=%d: %v", len(res.Items), err)
					}
				}
			})
			b.Run("Dataset/"+v, func(b *testing.B) {
				st, _ := openBench(b, paths[v])
				for b.Loop() {
					if _, err := st.Dataset(benchAsOf); err != nil {
						b.Fatal(err)
					}
				}
			})
		}
	})

	b.Run("audit", func(b *testing.B) {
		for _, c := range []struct {
			name string
			q    app.AuditListQuery
		}{
			{"unfiltered", app.AuditListQuery{}},
			{"entrypoint", app.AuditListQuery{Entrypoint: "mcp"}},
			{"action-prefix", app.AuditListQuery{ActionPrefix: "entry."}},
			{"keyword-common", app.AuditListQuery{Keyword: "led_001"}},
			{"keyword-absent", app.AuditListQuery{Keyword: "zz-absent"}},
			{"keyword-unicode", app.AuditListQuery{Keyword: "josé"}},
		} {
			_, a := openBench(b, v7Path)
			got, err := a.ListAuditEventsFiltered(ctx, c.q)
			if want := legacyAuditFiltered(b, a, c.q); err != nil || !reflect.DeepEqual(got, want) {
				b.Fatalf("%s differs from legacy at 50k events (total %d vs %d): %v", c.name, got.Total, want.Total, err)
			}
			b.Run(c.name+"/legacy-in-memory", func(b *testing.B) {
				_, a := openBench(b, v7Path)
				for b.Loop() {
					legacyAuditFiltered(b, a, c.q)
				}
				b.ReportMetric(float64(got.Total), "matches")
			})
			b.Run(c.name+"/sql-pushdown", func(b *testing.B) {
				_, a := openBench(b, v7Path)
				for b.Loop() {
					if _, err := a.ListAuditEventsFiltered(ctx, c.q); err != nil {
						b.Fatal(err)
					}
				}
				b.ReportMetric(float64(got.Total), "matches")
			})
		}
	})

	// DELETE is the production journal mode; WAL is measured for the W5
	// decision only. Three handles on one file stand in for the desktop
	// (Dataset reader), MCP (category reader) and CLI (RecordEntry writer).
	b.Run("concurrent", func(b *testing.B) {
		for _, mode := range []string{"DELETE", "WAL"} {
			for _, readers := range []int{0, 2} {
				b.Run(fmt.Sprintf("%s/readers=%d", mode, readers), func(b *testing.B) {
					benchConcurrentWrites(b, seed, filepath.Join(dir, fmt.Sprintf("concurrent-%s-%d.db", mode, readers)), mode, readers)
				})
			}
		}
	})
}

// benchConcurrentWrites times paced RecordEntry calls while readers loop
// Store.Dataset and App.ListCategories on their own handles.
func benchConcurrentWrites(b *testing.B, seed, path, mode string, readers int) {
	const writesPerRound, pause = 40, 5 * time.Millisecond
	vacuumInto(b, seed, path)
	if mode == "WAL" {
		rawExec(b, path, `PRAGMA journal_mode=WAL`)
	}
	writerStore := openMaintenance(b, path)
	var journal string
	var synchronous int
	if err := writerStore.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		if err := tx.QueryRow(`PRAGMA journal_mode`).Scan(&journal); err != nil {
			return err
		}
		return tx.QueryRow(`PRAGMA synchronous`).Scan(&synchronous)
	}); err != nil || !strings.EqualFold(journal, mode) || synchronous != 1 {
		b.Fatalf("journal_mode=%s synchronous=%d, want %s/NORMAL(1): %v", journal, synchronous, mode, err)
	}
	writer := app.New(writerStore, app.WithClock(benchClock))
	ctx := context.Background()
	datasetStore, categoryApp := openMaintenance(b, path), app.New(openMaintenance(b, path), app.WithClock(benchClock))
	readFns := []func() error{
		func() error { _, err := datasetStore.Dataset(benchAsOf); return err },
		func() error { _, err := categoryApp.ListCategories(ctx, app.ListCategoriesQuery{}); return err },
	}
	var writes []time.Duration
	var writeBusy int
	reads := make([][]time.Duration, readers)
	readBusy := make([]int, readers)
	round := 0
	for b.Loop() {
		var stop atomic.Bool
		var wg sync.WaitGroup
		for r := range readers {
			wg.Go(func() {
				for !stop.Load() {
					start := time.Now()
					err := readFns[r]()
					if app.ErrorCode(err) == app.CodeStorageBusy {
						readBusy[r]++ // busy_timeout(5000) ran out: a measured outcome
						continue
					}
					if err != nil {
						b.Error(err)
						return
					}
					reads[r] = append(reads[r], time.Since(start))
				}
			})
		}
		time.Sleep(20 * time.Millisecond) // let the readers get going
		for w := range writesPerRound {
			start := time.Now()
			_, err := writer.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: fmt.Sprintf("bench-%s-%d-%d", mode, round, w), AmountMinor: 1234, MerchantName: ptr("并发写入")})
			switch {
			case app.ErrorCode(err) == app.CodeStorageBusy:
				writeBusy++
			case err != nil:
				b.Fatal(err)
			default:
				writes = append(writes, time.Since(start))
			}
			time.Sleep(pause)
		}
		stop.Store(true)
		wg.Wait()
		round++
	}
	reportPercentiles(b, "write", writes)
	b.ReportMetric(float64(writeBusy), "write-busy")
	for r, name := range []string{"dataset", "categories"}[:readers] {
		reportPercentiles(b, name, reads[r])
		b.ReportMetric(float64(readBusy[r]), name+"-busy")
	}
}

func reportPercentiles(b *testing.B, name string, d []time.Duration) {
	b.ReportMetric(float64(len(d)), name+"-samples")
	if len(d) == 0 {
		return // every attempt hit busy_timeout; the -busy metric says how often
	}
	slices.Sort(d)
	at := func(p int) float64 { return float64(d[min(len(d)-1, len(d)*p/100)]) / float64(time.Millisecond) }
	b.ReportMetric(at(50), name+"-p50-ms")
	b.ReportMetric(at(95), name+"-p95-ms")
	if name == "write" {
		b.ReportMetric(at(99), name+"-p99-ms")
		b.ReportMetric(float64(d[len(d)-1])/float64(time.Millisecond), name+"-max-ms")
	}
}

func ptr[T any](v T) *T { return &v }

// legacyAuditFiltered is the pre-v7 ListAuditEventsFiltered: load the whole
// chain, then filter newest-first in Go.
func legacyAuditFiltered(b *testing.B, a *app.App, q app.AuditListQuery) app.AuditListPayload {
	all, err := a.ListAuditEvents(context.Background(), 0)
	if err != nil {
		b.Fatal(err)
	}
	ep := strings.ToLower(strings.TrimSpace(q.Entrypoint))
	ap := strings.ToLower(strings.TrimSpace(q.ActionPrefix))
	kw := strings.ToLower(strings.TrimSpace(q.Keyword))
	limit := q.Limit
	if limit <= 0 {
		limit = 50
	}
	items := make([]app.AuditEntry, 0, min(limit, len(all)))
	total := 0
	for i := len(all) - 1; i >= 0; i-- {
		ev := all[i]
		if ep != "" && ep != "all" && strings.ToLower(ev.Entrypoint) != ep {
			continue
		}
		if ap != "" && ap != "all" && !strings.HasPrefix(strings.ToLower(ev.Action), ap) {
			continue
		}
		if kw != "" {
			matched := strings.Contains(strings.ToLower(ev.AuditID), kw) || strings.Contains(strings.ToLower(ev.TraceID), kw) ||
				strings.Contains(strings.ToLower(ev.Action), kw) || strings.Contains(strings.ToLower(ev.ActorID), kw) ||
				strings.Contains(strings.ToLower(ev.Entrypoint), kw)
			for _, ref := range ev.ResourceRefs {
				matched = matched || strings.Contains(strings.ToLower(ref), kw)
			}
			if !matched {
				continue
			}
		}
		total++
		if len(items) < limit {
			items = append(items, ev)
		}
	}
	return app.AuditListPayload{Items: items, Total: total}
}

func legacyCategories(b *testing.B, st *store.Store, query string, args ...any) []app.CategorySnapshot {
	out := []app.CategorySnapshot{}
	err := st.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		rows, err := tx.Query(query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c app.CategorySnapshot
			var isSystem int
			if err := rows.Scan(&c.CategoryID, &c.Name, &c.Kind, &isSystem, &c.SortOrder, &c.Status, &c.Revision, &c.EntryCount, &c.ConfirmedEntryCount, &c.ConfirmedTotalMinor); err != nil {
				return err
			}
			c.IsSystem = isSystem != 0
			out = append(out, c)
		}
		return rows.Err()
	})
	if err != nil {
		b.Fatal(err)
	}
	return out
}

func countRows(b *testing.B, st *store.Store, query string) {
	err := st.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		rows, err := tx.Query(query)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
		}
		return rows.Err()
	})
	if err != nil {
		b.Fatal(err)
	}
}

// openBench opens fresh handles for one benchmark, so no case inherits
// another's connection state. OpenMaintenance does not migrate, so the v6
// file keeps its index set.
func openBench(b *testing.B, path string) (*store.Store, *app.App) {
	st := openMaintenance(b, path)
	return st, app.New(st, app.WithClock(benchClock))
}

func openMaintenance(b *testing.B, path string) *store.Store {
	st, err := store.OpenMaintenance(path)
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = st.Close() })
	return st
}

func rawExec(b *testing.B, path, statements string) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(statements); err != nil {
		b.Fatal(err)
	}
}

func vacuumInto(b *testing.B, from, to string) {
	rawExec(b, from, fmt.Sprintf(`VACUUM INTO '%s'`, strings.ReplaceAll(to, "'", "''")))
}

// buildBenchFixture creates a migrated v7 file and bulk-loads 50,000 entries
// (70% confirmed, 10% each pending/excluded/voided; 10% uncategorized across
// 40 categories) plus 50,000 audit events with mixed timestamp forms.
func buildBenchFixture(b *testing.B, path string) {
	st, err := store.OpenStore(path)
	if err != nil {
		b.Fatal(err)
	}
	if err = st.Close(); err != nil {
		b.Fatal(err)
	}
	db, err := sql.Open("sqlite", path+"?_pragma=foreign_keys(1)")
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	tx, err := db.Begin()
	if err != nil {
		b.Fatal(err)
	}
	defer tx.Rollback()
	exec := func(q string, args ...any) {
		if _, err := tx.Exec(q, args...); err != nil {
			b.Fatalf("%v: %s", err, q)
		}
	}
	exec(`INSERT INTO source(source_id,name,source_type,status) VALUES('src_bench','bench','csv','active')`)
	exec(`INSERT INTO account(account_id,name,account_type,currency,status,source_id) VALUES('acct_bench','bench','bank','CNY','active','src_bench')`)
	categories := []any{nil}
	for _, id := range []string{"cat_housing", "cat_food", "cat_transport", "cat_subscription", "cat_cloud", "cat_software", "cat_shopping", "cat_health", "cat_family", "cat_other"} {
		categories = append(categories, id)
	}
	for i := range 30 {
		id := fmt.Sprintf("cat_bench_%02d", i)
		status := "active"
		if i%10 == 9 {
			status = "archived"
		}
		exec(`INSERT INTO category(category_id,name,kind,is_system,sort_order,status) VALUES(?,?,?,0,?,?)`, id, "bench "+id, []string{"expense", "income", "transfer"}[i%3], 100+i, status)
		categories = append(categories, id)
	}
	prepare := func(q string) *sql.Stmt {
		s, err := tx.Prepare(q)
		if err != nil {
			b.Fatal(err)
		}
		return s
	}
	lineage := prepare(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row) VALUES(?,'src_bench',?,?,NULL,'2026-01-01T00:00:00Z','[]')`)
	entry := prepare(`INSERT INTO ledger_entries(entry_id,occurred_at,business_date,amount_minor,currency,direction,account_id,category_id,merchant_name,note,status,pending_reason,confirmed_at,excluded_reason,dedupe_key,import_batch_id,lineage_id,external_ref,source_id,match_fingerprint,occurred_at_epoch_ms) VALUES(?,?,?,?,'CNY',?,'acct_bench',?,?,NULL,?,?,?,?,?,NULL,?,NULL,'src_bench',?,?)`)
	meta := prepare(`INSERT INTO ledger_entry_metadata(entry_id,revision,source_refs,voided_at) VALUES(?,1,'["src_bench"]',?)`)
	audit := prepare(`INSERT INTO audit_events(audit_id,trace_id,actor_id,actor_type,entrypoint,action,permission_used,resource_refs,evidence_refs,event_hash,occurred_at) VALUES(?,?,?,'user',?,?,'C',?,'[]',?,?)`)
	statuses := []string{"confirmed", "confirmed", "confirmed", "pending", "confirmed", "excluded", "confirmed", "voided", "confirmed", "confirmed"}
	directions := []string{"expense", "expense", "expense", "income", "refund", "transfer"}
	entrypoints := []string{"webview", "webview", "native", "cli", "mcp", "import", "scheduler", "ui"}
	actions := []string{"entry.create", "entry.update", "entry.confirm", "category.update", "import.committed", "review.approve", "subscription.change", "sync.pull.apply"}
	base := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := range benchEntries {
		id := fmt.Sprintf("led_%07d", i)
		at := base.Add(time.Duration(i) * 977 * time.Second)
		status := statuses[i%len(statuses)]
		var pending, confirmed, excluded, voided any
		switch status {
		case "pending":
			pending = "missing_evidence"
		case "confirmed":
			confirmed = at.Format(time.RFC3339)
		case "excluded":
			excluded = "duplicate"
		case "voided":
			voided = at.Format(time.RFC3339)
		}
		local := at.In(model.Shanghai)
		if _, err := lineage.Exec("lin_"+id, "h_"+id, id); err != nil {
			b.Fatal(err)
		}
		if _, err := entry.Exec(id, local.Format(time.RFC3339), local.Format(time.DateOnly), 100+i*7919%90000, directions[i%len(directions)], categories[(i*13)%len(categories)], fmt.Sprintf("商户 %03d", i%300), status, pending, confirmed, excluded, "k_"+id, "lin_"+id, "fp_"+id, at.UnixMilli()); err != nil {
			b.Fatal(err)
		}
		if _, err := meta.Exec(id, voided); err != nil {
			b.Fatal(err)
		}
		occurred := local.Format(time.RFC3339Nano)
		if i%4 == 0 {
			occurred = at.Format(time.RFC3339Nano) // store-layer writers use UTC
		}
		actor := "local-user"
		if i%100 == 0 {
			actor = "JOSÉ"
		} else if i%3 == 0 {
			actor = "mcp-agent"
		}
		if _, err := audit.Exec(fmt.Sprintf("aud_%07d", i), fmt.Sprintf("trace_%07d", i), actor, entrypoints[i%len(entrypoints)], actions[i%len(actions)], fmt.Sprintf(`[%q,%q]`, id, categories[1+i%10]), fmt.Sprintf("sha256:%07d", i), occurred); err != nil {
			b.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		b.Fatal(err)
	}
}
