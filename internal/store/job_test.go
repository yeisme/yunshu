package store

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

const jobCSVHeader = "date,amount,merchant,account_id,direction\n"

func beginCSVJob(t *testing.T, i *Importer, content string) ImportJob {
	t.Helper()
	execSQL(t, i.store.db, `INSERT OR IGNORE INTO ledger_sources VALUES('src_jobs','Test CSV','csv',NULL,NULL,NULL,'never_succeeded')`)
	j, err := i.BeginJob(JobCapture{SourceID: "src_jobs", Kind: "csv", ContentHash: "sha256:" + hashText(content), Size: int64(len(content))})
	if err != nil {
		t.Fatal(err)
	}
	return j
}

func csvLines(n, bad int) string {
	var b strings.Builder
	b.WriteString(jobCSVHeader)
	for i := 1; i <= n; i++ {
		amount := fmt.Sprint(i)
		if i == bad {
			amount = "7.123"
		}
		fmt.Fprintf(&b, "2026-11-20,%s,merchant-%d,acct_jobs,expense\n", amount, i)
	}
	return b.String()
}

func checkCount(t *testing.T, s *Store, q string, want int) {
	t.Helper()
	var got int
	if err := s.db.QueryRow(q).Scan(&got); err != nil || got != want {
		t.Fatalf("%s: count=%d want=%d error=%v", q, got, want, err)
	}
}

func TestImportJobStateMachineAndIdempotency(t *testing.T) {
	s := testStore(t)
	i := NewImporter(s)
	content := csvLines(2, 0)
	j := beginCSVJob(t, i, content)
	if j.Status != JobCreated || j.FinishedAt != "" {
		t.Fatalf("created: %+v", j)
	}
	rejectsSQL(t, s.db, `UPDATE import_job SET status='previewed' WHERE import_job_id=?`, j.ID)
	if _, err := i.Parse(j.ID, content, ImportMapping{Date: "bad-column"}); err == nil {
		t.Fatal("bad mapping parsed")
	}
	failed, err := i.Job(j.ID)
	if err != nil || failed.Status != JobFailed || failed.ErrorCode == "" || failed.AttemptID == "" {
		t.Fatalf("failed: %+v %v", failed, err)
	}
	p, err := i.Parse(j.ID, content, ImportMapping{})
	if err != nil {
		t.Fatal(err)
	}
	previewed, err := i.Job(j.ID)
	if err != nil || previewed.Status != JobPreviewed || previewed.AttemptID == failed.AttemptID || previewed.PendingCount != 2 || previewed.AcceptedCount != 0 {
		t.Fatalf("previewed: %+v %v", previewed, err)
	}
	same, err := NewImporter(s).Preview(p.PreviewID)
	if err != nil || !reflect.DeepEqual(p, same) {
		t.Fatalf("sqlite preview replay: %+v %v", same, err)
	}
	alternate, err := i.Parse(j.ID, content, ImportMapping{Date: "date"})
	if err != nil || alternate.PreviewID == p.PreviewID {
		t.Fatalf("mapping identity: %+v %v", alternate, err)
	}
	got, err := i.Commit(p.PreviewID, "commit-1")
	if err != nil || got.Imported != 2 {
		t.Fatalf("commit: %+v %v", got, err)
	}
	j2 := beginCSVJob(t, i, content)
	if j2.ID != j.ID || j2.Status != JobCommitted || j2.PendingCount != 2 || j2.FinishedAt == "" {
		t.Fatalf("reused job: %+v", j2)
	}
	replay, err := NewImporter(s).Commit(p.PreviewID, "commit-1")
	if err != nil || !reflect.DeepEqual(got, replay) {
		t.Fatalf("receipt replay: %+v %v", replay, err)
	}
	if _, err = i.Commit(alternate.PreviewID, "commit-1"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("mapping/key conflict = %v", err)
	}
	if _, err = i.Commit(alternate.PreviewID, "different-key"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("committed preview mismatch = %v", err)
	}
	if err = i.CancelJob(j.ID); !errors.Is(err, ErrJobState) {
		t.Fatalf("terminal cancellation = %v", err)
	}
	checkCount(t, s, `SELECT count(*) FROM import_job`, 1)
	checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='confirmed'`, 0)
	checkCount(t, s, `SELECT count(*) FROM audit_events WHERE action='import.parsing'`, 2)
	checkCount(t, s, `SELECT count(*) FROM import_attempt WHERE finished_at IS NOT NULL`, 2)
	checkCount(t, s, `SELECT count(*) FROM import_attempt WHERE error_code='YUNSHU_CSV_PARSE_FAILED'`, 1)
	cancelled := beginCSVJob(t, i, csvLines(1, 0))
	if err = i.CancelJob(cancelled.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = i.Parse(cancelled.ID, csvLines(1, 0), ImportMapping{}); !errors.Is(err, ErrJobState) {
		t.Fatalf("cancelled parse=%v", err)
	}
	t.Log("JOB_STATE_OK retry_new_attempt=true cancelled_terminal=true IDEMPOTENCY_OK original_job_and_receipt=true")
}

func TestImportJobPartialPreviewVersusAtomicCommit(t *testing.T) {
	for _, parseFailure := range []bool{true, false} {
		t.Run(fmt.Sprint("parse_failure=", parseFailure), func(t *testing.T) {
			s := testStore(t)
			i := NewImporter(s)
			bad := 0
			if parseFailure {
				bad = 7
			}
			content := csvLines(10, bad)
			j := beginCSVJob(t, i, content)
			p, err := i.Parse(j.ID, content, ImportMapping{})
			if err != nil {
				t.Fatal(err)
			}
			if parseFailure {
				f, err := i.PreviewFailures(p.PreviewID)
				if err != nil || len(f) != 1 || f[0].Row != 8 || f[0].Code != "YUNSHU_AMOUNT_PRECISION" || f[0].RawHash != "sha256:"+hashText("2026-11-20,7.123,merchant-7,acct_jobs,expense\n") {
					t.Fatalf("failures=%+v %v", f, err)
				}
				r, err := i.Commit(p.PreviewID, "partial")
				if err != nil || r.Imported != 9 {
					t.Fatalf("commit=%+v %v", r, err)
				}
				j, err = i.Job(j.ID)
				if err != nil || j.Status != JobPartiallyCommitted || j.PendingCount != 9 || j.ErrorCount != 1 {
					t.Fatalf("job=%+v %v", j, err)
				}
				checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE status='pending' AND amount_minor<=600`, 6)
				checkCount(t, s, `SELECT count(*) FROM ledger_entries WHERE amount_minor=700 OR status='confirmed'`, 0)
				t.Log("PARTIAL_OK row7_parse_failed=true first6_pending=true imported=9")
			} else {
				execSQL(t, s.db, `CREATE TRIGGER fail_seventh BEFORE INSERT ON ledger_entries WHEN NEW.amount_minor=700 BEGIN SELECT RAISE(ABORT,'seventh row'); END;`)
				if _, err = i.Commit(p.PreviewID, "atomic"); err == nil {
					t.Fatal("write failure did not abort")
				}
				for _, q := range []string{"ledger_entries", "import_batches", "review_queue", "import_job_commit_key"} {
					checkCount(t, s, `SELECT count(*) FROM `+q, 0)
				}
				j, err = i.Job(j.ID)
				if err != nil || j.Status != JobPreviewed {
					t.Fatalf("job=%+v %v", j, err)
				}
				execSQL(t, s.db, `DROP TRIGGER fail_seventh`)
				if r, err := i.Commit(p.PreviewID, "atomic"); err != nil || r.Imported != 10 {
					t.Fatalf("retry=%+v %v", r, err)
				}
				t.Log("IMPORT_ATOMIC_OK row7_write_failed=true previous6_rolled_back=true retry=10")
			}
		})
	}
}

func TestImportJobMediaStubsAndV4Backfill(t *testing.T) {
	s := v2Fixture(t)
	ctx := context.Background()
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err = migrateV3(ctx, tx); err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`INSERT INTO schema_version VALUES(3)`); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	before := fingerprint(t, s)
	migrateStore(t, s)
	migrateStore(t, s)
	if fingerprint(t, s) != before {
		t.Fatal("v4 changed legacy ledger")
	}
	checkCount(t, s, `SELECT count(*) FROM review_queue WHERE draft_id='led_3' AND import_job_id IS NULL`, 1)
	i := NewImporter(s)
	for _, kind := range []string{"image", "voice"} {
		j, err := i.BeginJob(JobCapture{SourceID: "src_cloud", Kind: kind, ContentHash: "sha256:" + hashText(kind), StorageRef: "artifact_" + kind, ExtractorVersion: "stub-v1", Size: 12})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = i.Parse(j.ID, "", ImportMapping{}); !errors.Is(err, ErrExtractorUnavailable) {
			t.Fatalf("%s parse: %v", kind, err)
		}
		j, err = i.Job(j.ID)
		if err != nil || j.Status != JobFailed || !j.Retryable || j.ExtractorVersion != "stub-v1" {
			t.Fatalf("%s job=%+v %v", kind, j, err)
		}
	}
	checkCount(t, s, `SELECT count(*) FROM import_job_preview`, 0)
	assertFKClean(t, s.db)
	t.Log("MIGRATION_V4_OK legacy_pending=1 idempotent=true MEDIA_STUBS_OK image=unavailable voice=unavailable")
}
