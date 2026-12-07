package store_test

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

func TestStressSQLiteWALMultiEntrypoint(t *testing.T) {
	sizes := []int{1000}
	if os.Getenv("YUNSHU_STRESS") == "1" {
		sizes = append(sizes, 10000)
	}
	for _, n := range sizes {
		t.Run(fmt.Sprint(n), func(t *testing.T) { stressWAL(t, n) })
	}
}

// Prepare real CSV previews before timing so the competing writer performs
// batch commits throughout the run. Each batch has an independent receipt.
func walImportPreviews(t *testing.T, importer *store.Importer, n int) []store.ImportPreview {
	t.Helper()
	var previews []store.ImportPreview
	importer.ConfigureSource("src_stress_csv")
	for lo := 0; lo < n; lo += 250 {
		var csv strings.Builder
		csv.WriteString("date,amount,merchant,status\n")
		for i := lo; i < min(lo+250, n); i++ {
			fmt.Fprintf(&csv, "2026-11-20,%d.%02d,merchant-%d,confirmed\n", (100+i)/100, (100+i)%100, i)
		}
		p, err := importer.PreviewCSV(csv.String())
		if err != nil || len(p.Failures) != 0 || len(p.Drafts) != min(250, n-lo) {
			t.Fatalf("preview %d drafts=%d failures=%d err=%v", lo, len(p.Drafts), len(p.Failures), err)
		}
		previews = append(previews, p)
	}
	return previews
}

func stressWAL(t *testing.T, n int) {
	const singles = 40
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Minute)
	defer cancel()
	path := filepath.Join(t.TempDir(), "stress.db")
	cli := openPerformanceStore(t, path)
	desktop := openPerformanceStore(t, path)
	mcp := app.New(openPerformanceStore(t, path), app.WithClock(benchClock))
	writer := app.New(cli, app.WithClock(benchClock))
	importer := store.NewImporter(openPerformanceStore(t, path))
	previews := walImportPreviews(t, importer, n)
	if journal, synchronous := walPragmas(t, cli); journal != "wal" || synchronous != 1 {
		t.Fatalf("journal=%s synchronous=%d", journal, synchronous)
	}
	reads := []func() error{
		func() error { _, err := desktop.Dataset(benchAsOf); return err },
		func() error { _, err := mcp.QueryEntries(ctx, app.EntryQuery{PageSize: 50}); return err },
	}
	stop := make(chan struct{})
	var bg, ready sync.WaitGroup
	ready.Add(len(reads))
	readCounts := make([]int, len(reads))
	for idx, read := range reads {
		bg.Go(func() {
			defer func() {
				if readCounts[idx] == 0 {
					ready.Done()
				}
			}()
			for {
				select {
				case <-stop:
					return
				default:
				}
				if err := read(); err != nil {
					t.Errorf("reader %d: %v", idx, err)
					return
				}
				readCounts[idx]++
				if readCounts[idx] == 1 {
					ready.Done()
				}
			}
		})
	}
	var peak int64
	bg.Go(func() {
		ticker := time.NewTicker(time.Millisecond)
		defer ticker.Stop()
		for {
			if s, err := os.Stat(path + "-wal"); err == nil {
				peak = max(peak, s.Size())
			} else if !os.IsNotExist(err) {
				t.Error(err)
				return
			}
			select {
			case <-stop:
				return
			case <-ticker.C:
			}
		}
	})
	ready.Wait()
	var workers sync.WaitGroup
	start := make(chan struct{})
	arrivals := make(chan time.Time, singles)
	// Buffer every arrival independently of writer progress. An overloaded
	// consumer cannot slow the producer or reduce the offered request count.
	workers.Go(func() {
		defer close(arrivals)
		<-start
		epoch := time.Now()
		for i := range singles {
			time.Sleep(time.Until(epoch.Add(time.Duration(i) * 3 * time.Millisecond)))
			arrivals <- time.Now()
		}
	})
	workers.Go(func() {
		<-start
		for i, p := range previews {
			receipt, err := importer.Commit(p.PreviewID, fmt.Sprintf("bulk-%04d", i))
			if err != nil || receipt.Imported != len(p.Drafts) || receipt.Pending != 0 || receipt.Duplicates != 0 {
				t.Errorf("batch %d imported=%d pending=%d duplicates=%d err=%v", i, receipt.Imported, receipt.Pending, receipt.Duplicates, err)
				return
			}
		}
	})
	close(start)
	attempts, busy, visible := 0, 0, 0
	var waits, service, endToEnd []time.Duration
	var ids []string
	for arrival := range arrivals {
		i := len(ids)
		req := app.WriteRequest{Entrypoint: "cli", IdempotencyKey: fmt.Sprintf("cli-stress-%04d", i), AmountMinor: int64(500 + i), MerchantName: ptr(fmt.Sprintf("CLI %d", i))}
		began := time.Now()
		waits = append(waits, began.Sub(arrival))
		for {
			attempts++
			rec, err := writer.RecordEntry(ctx, req)
			if app.ErrorCode(err) == app.CodeStorageBusy && ctx.Err() == nil {
				busy++
				time.Sleep(time.Millisecond)
				continue
			}
			if err != nil {
				t.Errorf("write %d: %v", i, err)
				break
			}
			service = append(service, time.Since(began))
			endToEnd = append(endToEnd, time.Since(arrival))
			ids = append(ids, rec.EntryID)
			got, err := mcp.GetEntry(ctx, rec.EntryID)
			if err != nil || got.AmountMinor != req.AmountMinor || got.Revision != 1 || got.Status != "pending" {
				t.Errorf("read after write %s: %+v %v", rec.EntryID, got, err)
			} else {
				visible++
			}
			break
		}
		if t.Failed() {
			break
		}
	}
	workers.Wait()
	close(stop)
	bg.Wait()
	if t.Failed() {
		t.FailNow()
	}
	if visible != singles || busy != 0 || attempts != singles || readCounts[0] < 2 || readCounts[1] < 2 || peak == 0 {
		t.Fatalf("visible=%d attempts=%d busy=%d reader counts=%v WAL peak=%d", visible, attempts, busy, readCounts, peak)
	}
	// Advance one revision. Reconcile every pending receipt by ID and amount,
	// and every CSV row by its unique source merchant and expected amount.
	if _, err := writer.ConfirmEntries(ctx, ids[:1], app.WriteRequest{Entrypoint: "cli", IdempotencyKey: "cli-stress-confirm", ExpectedRevision: 1}); err != nil {
		t.Fatal(err)
	}
	snap, err := desktop.Dataset(benchAsOf)
	if err != nil {
		t.Fatal(err)
	}
	rows := snap.Entries("", "", "all", 0).Rows
	if len(rows) != n+singles {
		t.Fatalf("final rows=%d want=%d", len(rows), n+singles)
	}
	wantCLI := make(map[string]int, len(ids))
	for i, id := range ids {
		wantCLI[id] = i
	}
	csvRows := make(map[string]int64, n)
	for i := range n {
		csvRows[fmt.Sprintf("merchant-%d", i)] = int64(100 + i)
	}
	var sumMinor, revisionSum int64
	for _, r := range rows {
		status, rev, amountMinor := "confirmed", 1, int64(0)
		if i, ok := wantCLI[r.EntryID]; ok {
			amountMinor = int64(500 + i)
			delete(wantCLI, r.EntryID)
			if i == 0 {
				rev = 2
			} else {
				status = "pending"
			}
		} else {
			if r.MerchantName == nil {
				t.Fatal("missing CSV merchant", r.EntryID)
			}
			amountMinor = csvRows[*r.MerchantName]
			delete(csvRows, *r.MerchantName)
		}
		if amountMinor == 0 || r.AmountMinor != amountMinor || r.Currency != "CNY" || r.Revision != rev || r.Status != status {
			t.Fatalf("incorrect final row %+v", r)
		}
		if r.Status == "confirmed" {
			sumMinor += r.AmountMinor
		}
		revisionSum += int64(r.Revision)
	}
	wantMinor := int64(n)*(200+int64(n)-1)/2 + 500
	if len(wantCLI)+len(csvRows) != 0 || sumMinor != wantMinor || revisionSum != int64(n+singles+1) {
		t.Fatalf("unmatched CLI=%d CSV=%d sum_minor=%d revisions=%d", len(wantCLI), len(csvRows), sumMinor, revisionSum)
	}
	audit, err := writer.VerifyAuditChain(ctx)
	if err != nil || !audit.Valid || audit.Count < n+singles+1 {
		t.Fatalf("audit %+v: %v", audit, err)
	}
	db, err := sql.Open("sqlite", path+"?_pragma=busy_timeout(1000)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var blocked, frames, done int
	began := time.Now()
	err = db.QueryRowContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&blocked, &frames, &done)
	checkpoint := time.Since(began)
	if err != nil || blocked != 0 || frames != 0 || done != 0 {
		t.Fatalf("checkpoint busy=%d frames=%d done=%d err=%v", blocked, frames, done, err)
	}
	for _, v := range [][]time.Duration{waits, service, endToEnd} {
		slices.Sort(v)
	}
	percentile := func(v []time.Duration, p int) float64 {
		return float64(v[(len(v)*p+99)/100-1]) / float64(time.Millisecond)
	}
	t.Logf("import_rows=%d batches=%d attempts=%d success=%d busy_retries=%d write_p50_ms=%.3f write_p95_ms=%.3f write_p99_ms=%.3f queue_p50_ms=%.3f queue_p95_ms=%.3f queue_p99_ms=%.3f arrival_to_commit_p50_ms=%.3f arrival_to_commit_p95_ms=%.3f arrival_to_commit_p99_ms=%.3f wal_peak_bytes=%d checkpoint_ms=%.3f desktop_reads=%d mcp_reads=%d visible=%d final_rows=%d confirmed_amount_minor=%d revision_sum=%d audit_count=%d audit_valid=%t", n, len(previews), attempts, len(ids), busy, percentile(service, 50), percentile(service, 95), percentile(service, 99), percentile(waits, 50), percentile(waits, 95), percentile(waits, 99), percentile(endToEnd, 50), percentile(endToEnd, 95), percentile(endToEnd, 99), peak, float64(checkpoint)/float64(time.Millisecond), readCounts[0], readCounts[1], visible, len(rows), sumMinor, revisionSum, audit.Count, audit.Valid)
}
