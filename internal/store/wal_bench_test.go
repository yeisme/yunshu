package store_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

// W9 SQLite journal-mode decision data (roadmap §3.3). Results and analysis:
// docs/w9-sqlite-wal-benchmark-2026-12-01.md. Production OpenStore is NOT
// changed by this file: WAL is switched on by running PRAGMA journal_mode=WAL
// on the fixture file, which SQLite persists in the database header. It reuses
// the 50,000-entry fixture builder and helpers of store_bench_test.go.

// BenchmarkStoreJournalModeCompare compares DELETE (the production default)
// with WAL + synchronous=FULL on the 50,000-entry fixture. Per mode:
//
//	dataset-read      full Store.Dataset snapshot on one handle
//	write-commit      40 paced single-entry RecordEntry commits on one handle
//	concurrent/rN     the same 40 commits on a writer handle while N other
//	                  handles (desktop / MCP stand-ins) loop Store.Dataset
//	                  back-to-back, i.e. continuous long read transactions
//
// Metrics: write-{p50,p95,p99,max}-ms, write-busy (YUNSHU_STORAGE_BUSY after
// busy_timeout(5000)), dataset-{p50,p95}-ms / dataset-busy for the readers,
// wal-bytes (size of the -wal file when the case ends, before checkpoint).
func BenchmarkStoreJournalModeCompare(b *testing.B) {
	dir := b.TempDir()
	seed := filepath.Join(dir, "seed.db")
	buildBenchFixture(b, seed)
	for _, mode := range []string{"DELETE", "WAL"} {
		b.Run(mode, func(b *testing.B) {
			b.Run("dataset-read", func(b *testing.B) {
				path := walBenchCopy(b, seed, filepath.Join(b.TempDir(), "read.db"), mode)
				st := walBenchOpen(b, path)
				walBenchAssertMode(b, st, mode)
				b.ReportAllocs()
				b.ResetTimer()
				for b.Loop() {
					if _, err := st.Dataset(benchAsOf); err != nil {
						b.Fatal(err)
					}
				}
			})
			b.Run("write-commit", func(b *testing.B) {
				path := walBenchCopy(b, seed, filepath.Join(b.TempDir(), "write.db"), mode)
				walBenchContention(b, path, mode, 0)
			})
			for _, readers := range []int{1, 2} {
				b.Run(fmt.Sprintf("concurrent/r%d", readers), func(b *testing.B) {
					path := walBenchCopy(b, seed, filepath.Join(b.TempDir(), "conc.db"), mode)
					walBenchContention(b, path, mode, readers)
				})
			}
		})
	}
}

func walBenchCopy(b *testing.B, seed, path, mode string) string {
	b.Helper()
	vacuumInto(b, seed, path)
	if mode == "WAL" {
		rawExec(b, path, `PRAGMA journal_mode=WAL`)
	}
	return path
}

func walBenchOpen(b *testing.B, path string) *store.Store {
	b.Helper()
	// OpenMaintenance carries the production DSN (foreign_keys, busy_timeout(5000),
	// _txlock=immediate, MaxOpenConns(1)) without migrating, like openBench.
	return openMaintenance(b, path)
}

func walBenchAssertMode(b *testing.B, st *store.Store, mode string) {
	b.Helper()
	journal, synchronous := walPragmas(b, st)
	if !strings.EqualFold(journal, mode) || synchronous != 2 {
		b.Fatalf("journal_mode=%s synchronous=%d, want %s/FULL(2)", journal, synchronous, mode)
	}
}

func walPragmas(tb testing.TB, st *store.Store) (journal string, synchronous int) {
	tb.Helper()
	if err := st.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		if err := tx.QueryRow(`PRAGMA journal_mode`).Scan(&journal); err != nil {
			return err
		}
		return tx.QueryRow(`PRAGMA synchronous`).Scan(&synchronous)
	}); err != nil {
		tb.Fatal(err)
	}
	return journal, synchronous
}

// walBenchContention times 40 paced RecordEntry commits per iteration on a
// writer handle while `readers` other handles loop Store.Dataset.
func walBenchContention(b *testing.B, path, mode string, readers int) {
	const writesPerRound, pause = 40, 5 * time.Millisecond
	ctx := context.Background()
	writerStore := walBenchOpen(b, path)
	walBenchAssertMode(b, writerStore, mode)
	writer := app.New(writerStore, app.WithClock(benchClock))
	readerStores := make([]*store.Store, readers)
	for r := range readers {
		readerStores[r] = walBenchOpen(b, path)
	}
	var writes []time.Duration
	var writeBusy int
	reads := make([][]time.Duration, readers)
	readBusy := make([]int, readers)
	round := 0
	b.ResetTimer()
	for b.Loop() {
		var stop atomic.Bool
		var wg sync.WaitGroup
		for r := range readers {
			wg.Go(func() {
				for !stop.Load() {
					start := time.Now()
					_, err := readerStores[r].Dataset(benchAsOf)
					if app.ErrorCode(err) == app.CodeStorageBusy {
						readBusy[r]++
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
		if readers > 0 {
			time.Sleep(20 * time.Millisecond) // let the long reads start
		}
		for w := range writesPerRound {
			start := time.Now()
			_, err := writer.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: fmt.Sprintf("walbench-%s-%d-%d-%d", mode, readers, round, w), AmountMinor: 1234, MerchantName: ptr("journal-mode bench")})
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
	b.StopTimer()
	reportPercentiles(b, "write", writes)
	b.ReportMetric(float64(writeBusy), "write-busy")
	var all []time.Duration
	busy := 0
	for r := range readers {
		all = append(all, reads[r]...)
		busy += readBusy[r]
	}
	if readers > 0 {
		reportPercentiles(b, "dataset", all)
		b.ReportMetric(float64(busy), "dataset-busy")
	}
	var walBytes int64
	if info, err := os.Stat(path + "-wal"); err == nil {
		walBytes = info.Size()
	}
	b.ReportMetric(float64(walBytes), "wal-bytes")
}

// TestWALCheckpointAndRestoreSidecarCheck pins, on a tiny database, the three
// WAL facts the roadmap §3.3 switch depends on:
//  1. PRAGMA wal_checkpoint(TRUNCATE) empties the -wal file;
//  2. Backup (VACUUM INTO) already contains committed-but-uncheckpointed WAL
//     frames, and Store.Restore over a live WAL database with -wal/-shm
//     sidecars present succeeds and replaces the content;
//  3. RestoreTo into an ABSENT database path still refuses any leftover
//     -wal/-shm/-journal sidecar (restore.go checkNoSidecars), and succeeds
//     once they are gone.
//
// It only observes current production behaviour; it changes none of it.
func TestWALCheckpointAndRestoreSidecarCheck(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, "wal.db")
	st, err := store.OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	if journal, sync := walPragmas(t, st); !strings.EqualFold(journal, "wal") || sync != 1 {
		t.Fatalf("production default journal_mode=%s synchronous=%d, want wal/1", journal, sync)
	}

	// A second raw handle switches the file to WAL and stays open, so SQLite
	// does not delete the sidecars when the Store handle closes.
	keeper, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(100)")
	if err != nil {
		t.Fatal(err)
	}
	keeper.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = keeper.Close() })
	var mode string
	if err = keeper.QueryRow(`PRAGMA journal_mode=WAL`).Scan(&mode); err != nil || mode != "wal" {
		t.Fatalf("journal_mode=WAL -> %q, %v", mode, err)
	}
	// PRAGMA journal_mode answers from the pager without locking the file, so the
	// long-lived Store handle only notices the header change after its next read.
	if _, err = st.CountEntries(); err != nil {
		t.Fatal(err)
	}
	if journal, sync := walPragmas(t, st); journal != "wal" || sync != 1 {
		t.Fatalf("Store handle sees journal_mode=%s synchronous=%d, want wal/1", journal, sync)
	}

	a := app.New(st, app.WithClock(benchClock))
	record := func(n int, tag string) {
		t.Helper()
		for i := range n {
			if _, err := a.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: fmt.Sprintf("wal-%s-%d", tag, i), AmountMinor: int64(100 + i), MerchantName: ptr("wal test")}); err != nil {
				t.Fatal(err)
			}
		}
	}
	walSize := func() int64 {
		t.Helper()
		info, err := os.Stat(path + "-wal")
		if err != nil {
			t.Fatalf("stat -wal: %v", err)
		}
		return info.Size()
	}

	// (1) checkpoint(TRUNCATE) empties the WAL.
	record(5, "a")
	if walSize() == 0 {
		t.Fatal("-wal is empty after 5 commits; expected uncheckpointed frames")
	}
	if _, err = os.Stat(path + "-shm"); err != nil {
		t.Fatalf("-shm missing in WAL mode: %v", err)
	}
	// Observed: the FIRST TRUNCATE after a burst of commits, issued from a second
	// handle while the idle Store handle is still open, returns busy=1 (it
	// checkpoints every frame, then cannot reset the log; with busy_timeout(5000)
	// it blocked for the full 5 s). An immediate retry returns 0/0/0. A caller
	// must therefore inspect the busy flag (a nil error is not success) and retry.
	var busyFlag, logFrames, checkpointed, attempts int
	for attempts = 1; attempts <= 3; attempts++ {
		if err = keeper.QueryRow(`PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busyFlag, &logFrames, &checkpointed); err != nil {
			t.Fatal(err)
		}
		t.Logf("wal_checkpoint(TRUNCATE) attempt %d: busy=%d log=%d checkpointed=%d", attempts, busyFlag, logFrames, checkpointed)
		if busyFlag == 0 {
			break
		}
	}
	if busyFlag != 0 || logFrames != 0 || checkpointed != 0 || walSize() != 0 {
		t.Fatalf("wal_checkpoint(TRUNCATE) = busy %d log %d checkpointed %d, -wal %d bytes after %d attempts; want 0/0/0/0", busyFlag, logFrames, checkpointed, walSize(), attempts)
	}
	if n, err := st.CountEntries(); err != nil || n != 5 {
		t.Fatalf("entries after checkpoint = %d, %v; want 5", n, err)
	}

	// (2) A backup taken with 2 more commits still in the WAL contains them.
	record(2, "b")
	if walSize() == 0 {
		t.Fatal("-wal empty before backup; want committed frames not yet checkpointed")
	}
	manifest, err := st.Backup(filepath.Join(dir, "backups"))
	if err != nil {
		t.Fatal(err)
	}
	if err = store.Verify(manifest.Path); err != nil {
		t.Fatal(err)
	}
	if got := walBackupEntries(t, manifest.Path); got != 7 {
		t.Fatalf("backup holds %d entries, want 7 (5 checkpointed + 2 WAL-only)", got)
	}

	// Store.Restore over the live WAL database, sidecars present, keeper open.
	record(3, "c") // 10 live entries, 3 only in the WAL
	if walSize() == 0 {
		t.Fatal("-wal empty before Restore; want sidecars present")
	}
	if err = st.Restore(manifest.Path); err != nil {
		t.Fatalf("Store.Restore with -wal/-shm present: %v", err)
	}
	if n, err := st.CountEntries(); err != nil || n != 7 {
		t.Fatalf("entries after Restore = %d, %v; want 7", n, err)
	}
	journalAfter, _ := walPragmas(t, st)
	t.Logf("journal_mode after Store.Restore over a WAL database: %s", journalAfter)
	pre, err := os.ReadDir(path + ".pre-restore")
	if err != nil || len(pre) == 0 {
		t.Fatalf("pre-restore snapshot missing: %v (%d entries)", err, len(pre))
	}

	// (3) RestoreTo into an absent path refuses leftover sidecars.
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		target := filepath.Join(dir, "absent"+suffix+".db")
		if err = os.WriteFile(target+suffix, []byte("stale"), 0o600); err != nil {
			t.Fatal(err)
		}
		err = store.RestoreTo(target, manifest.Path)
		if err == nil || !strings.Contains(err.Error(), "existing sidecar") {
			t.Fatalf("RestoreTo(absent db, stale %s) = %v; want existing sidecar error", suffix, err)
		}
		if _, statErr := os.Lstat(target); !os.IsNotExist(statErr) {
			t.Fatalf("RestoreTo created %s despite the sidecar: %v", target, statErr)
		}
	}
	clean := filepath.Join(dir, "clean.db")
	if err = store.RestoreTo(clean, manifest.Path); err != nil {
		t.Fatalf("RestoreTo(absent db, no sidecars): %v", err)
	}
	cleanStore, err := store.OpenMaintenance(clean)
	if err != nil {
		t.Fatal(err)
	}
	defer cleanStore.Close()
	cleanJournal, _ := walPragmas(t, cleanStore)
	if n, err := cleanStore.CountEntries(); err != nil || n != 7 {
		t.Fatalf("RestoreTo entries = %d, %v; want 7", n, err)
	}
	t.Logf("journal_mode of a database restored into an absent path: %s", cleanJournal)
}

func walBackupEntries(t *testing.T, snapshot string) int {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(snapshot)+"?mode=ro&immutable=1")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err = db.QueryRow(`SELECT COUNT(*) FROM ledger_entries`).Scan(&n); err != nil {
		return -1
	}
	return n
}

// BenchmarkStoreDatasetCached compares cached vs uncached Store.Dataset(asOf)
// latency on the 50,000-entry WAL fixture.
func BenchmarkStoreDatasetCached(b *testing.B) {
	dir := b.TempDir()
	seed := filepath.Join(dir, "seed.db")
	buildBenchFixture(b, seed)
	path := walBenchCopy(b, seed, filepath.Join(dir, "cache.db"), "WAL")
	st := walBenchOpen(b, path)

	b.Run("different_day", func(b *testing.B) {
		b.ReportAllocs()
		i := 0
		for b.Loop() {
			i++
			// Alternating FX cutoff days forces a full SQLite snapshot build.
			if _, err := st.Dataset(benchAsOf.AddDate(0, 0, i%2)); err != nil {
				b.Fatal(err)
			}
		}
	})

	b.Run("advancing_clock", func(b *testing.B) {
		if _, err := st.Dataset(benchAsOf); err != nil {
			b.Fatal(err)
		}
		b.ReportAllocs()
		i := 0
		for b.Loop() {
			i++
			at := benchAsOf.Add(time.Duration(i) * time.Nanosecond)
			d, err := st.Dataset(at)
			if err != nil || !d.AsOf().Equal(at) {
				b.Fatalf("snapshot cutoff %v: %v", at, err)
			}
		}
	})

	b.Run("cached", func(b *testing.B) {
		if _, err := st.Dataset(benchAsOf); err != nil {
			b.Fatal(err)
		}
		b.ReportAllocs()
		b.ResetTimer()
		for b.Loop() {
			if _, err := st.Dataset(benchAsOf); err != nil {
				b.Fatal(err)
			}
		}
	})
	// Include the projection and JSON cost paid before the WebView receives a reply.
	d, err := st.Dataset(benchAsOf)
	if err != nil {
		b.Fatal(err)
	}
	for _, limit := range []int{50, 0} {
		b.Run(fmt.Sprintf("entries_json_limit_%d", limit), func(b *testing.B) {
			b.ReportAllocs()
			var bytes int
			want := benchEntries
			if limit > 0 {
				want = limit
			}
			for b.Loop() {
				page := d.Entries("", "", "all", limit)
				if len(page.Rows) != want {
					b.Fatalf("unexpected page size %d", len(page.Rows))
				}
				payload, err := json.Marshal(page)
				if err != nil {
					b.Fatal(err)
				}
				bytes = len(payload)
			}
			b.ReportMetric(float64(bytes), "JSON-bytes")
		})
	}

}

func BenchmarkListPlanningTasksWithSubtasks(b *testing.B) {
	s := openPerformanceStore(b, filepath.Join(b.TempDir(), "planning.db"))
	seedPlanningList(b, s)
	for _, tc := range []struct {
		name  string
		query store.ListPlanningTasksQuery
		want  int
	}{
		{"all", store.ListPlanningTasksQuery{}, planningFixtureSize},
		{"one_subject", store.ListPlanningTasksQuery{SubjectKind: "goal", SubjectID: "goal_042"}, 1},
	} {
		b.Run(tc.name, func(b *testing.B) {
			ctx := b.Context()
			b.ReportAllocs()
			for b.Loop() {
				tasks, err := s.ListTasks(ctx, tc.query)
				if err != nil || len(tasks) != tc.want {
					b.Fatalf("listed %d tasks, want %d (err %v)", len(tasks), tc.want, err)
				}
			}
		})
	}
}
