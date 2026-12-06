package sync

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"yunshu/server/internal/auth"
	"yunshu/server/internal/httpmw"
	"yunshu/server/internal/store"
)

type stressReplica struct {
	token         string
	cursor        int64
	entities      map[string]string
	pushes, pulls []time.Duration
}

// Measure the authenticated HTTP handler with a private request/response pair
// per call. Timing includes bearer lookup, SQLite work and response encoding.
func serverStressHTTP(h http.Handler, token, path string, body []byte, status int, out any) (time.Duration, error) {
	method := http.MethodGet
	if body != nil {
		method = http.MethodPost
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	start := time.Now()
	h.ServeHTTP(rec, req)
	elapsed := time.Since(start)
	if rec.Code != status {
		return elapsed, fmt.Errorf("%s returned %d, want %d: %.240s", path, rec.Code, status, rec.Body.Bytes())
	}
	return elapsed, json.Unmarshal(rec.Body.Bytes(), out)
}

func (d *stressReplica) pull(h http.Handler) error {
	for {
		var result PullResult
		after := d.cursor
		elapsed, err := serverStressHTTP(h, d.token, fmt.Sprintf("/v1/sync/pull?after=%d&limit=500", after), nil, http.StatusOK, &result)
		if err != nil {
			return err
		}
		d.pulls = append(d.pulls, elapsed)
		for _, c := range result.Changes {
			if c.Seq != d.cursor+1 || c.Revision != 1 || c.Op != "create" || c.EntityType != "ledger_entry" {
				return fmt.Errorf("cursor=%d unexpected seq=%d revision=%d op=%s", d.cursor, c.Seq, c.Revision, c.Op)
			}
			if _, ok := d.entities[c.EntityID]; ok {
				return fmt.Errorf("duplicate entity %s", c.EntityID)
			}
			d.entities[c.EntityID] = c.Ciphertext
			d.cursor = c.Seq
		}
		if result.NextSeq != d.cursor || result.HasMore != (d.cursor < result.ServerSeq) || result.HasMore && d.cursor == after {
			return fmt.Errorf("invalid pull after=%d next=%d server=%d", after, result.NextSeq, result.ServerSeq)
		}
		if !result.HasMore {
			return nil
		}
	}
}

func serverStressParallel(t *testing.T, devices []stressReplica, fn func(int, *stressReplica) error) {
	t.Helper()
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := range devices {
		wg.Go(func() {
			<-start
			if err := fn(i, &devices[i]); err != nil {
				t.Errorf("device %d: %v", i, err)
			}
		})
	}
	close(start)
	wg.Wait()
	if t.Failed() {
		t.FailNow()
	}
}

func TestStressServerSyncMultiDevice(t *testing.T) {
	counts := []int{5}
	if os.Getenv("YUNSHU_STRESS") == "1" {
		counts = append(counts, 20)
	}
	for _, n := range counts {
		t.Run(fmt.Sprintf("devices%d_batch50", n), func(t *testing.T) { stressServerSync(t, n) })
	}
}
func stressServerSync(t *testing.T, n int) {
	const rounds, batch = 5, 50
	const limit = 1 << 20
	st, err := store.Open(filepath.Join(t.TempDir(), "yunshud.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	st.SetClock(func() time.Time { return time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC) })
	authSvc := auth.NewService(st)
	handler := NewHandler(NewService(st))
	mux := http.NewServeMux()
	bearer := httpmw.RequireBearer(authSvc)
	mux.Handle("/v1/sync/push", bearer(http.HandlerFunc(handler.HandlePush)))
	mux.Handle("/v1/sync/pull", bearer(http.HandlerFunc(handler.HandlePull)))
	const email = "sync-fixture@example.test"
	_, err = authSvc.Register(t.Context(), auth.RegisterInput{Email: email, Password: syncTestPW, WrappedDataKey: syncTestWDK})
	if err != nil {
		t.Fatal(err)
	}
	devices := make([]stressReplica, n)
	work := make([][][]byte, n)
	want := make(map[string]string, n*rounds*batch)
	for i := range n {
		session, err := authSvc.Login(t.Context(), auth.LoginInput{Email: email, Password: syncTestPW, DeviceName: fmt.Sprintf("Device %d", i), DevicePlatform: "cli"})
		if err != nil {
			t.Fatal(err)
		}
		devices[i] = stressReplica{token: session.AccessToken, entities: map[string]string{}}
		for round := range rounds {
			input := PushInput{IdempotencyKey: fmt.Sprintf("stress-%02d-%02d", i, round)}
			for j := range batch {
				id := fmt.Sprintf("led_%02d_%02d_%02d", i, round, j)
				cipher := base64.StdEncoding.EncodeToString([]byte(id))
				input.Changes = append(input.Changes, PushChange{EntityType: "ledger_entry", EntityID: id, Op: "create", Ciphertext: cipher})
				want[id] = cipher
			}
			body, err := json.Marshal(input)
			if err != nil || len(body) > limit {
				t.Fatalf("batch bytes=%d err=%v", len(body), err)
			}
			work[i] = append(work[i], body)
		}
	}
	original := work[0][0]
	padded := append(slices.Clone(original), bytes.Repeat([]byte(" "), limit-len(original))...)
	var rejected struct{ Error httpmw.ErrorBody }
	if _, err := serverStressHTTP(mux, devices[0].token, "/v1/sync/push", append(padded, ' '), http.StatusRequestEntityTooLarge, &rejected); err != nil || rejected.Error.Code != "YUNSHU_PAYLOAD_TOO_LARGE" {
		t.Fatalf("1 MiB + 1: %v %s", err, rejected.Error.Code)
	}
	var first PushResult
	start := time.Now()
	serverStressParallel(t, devices, func(i int, d *stressReplica) error {
		for j, body := range work[i] {
			var result PushResult
			elapsed, err := serverStressHTTP(mux, d.token, "/v1/sync/push", body, http.StatusOK, &result)
			if err != nil {
				return err
			}
			if result.Replayed || len(result.Applied) != batch || result.AuditID == "" {
				return fmt.Errorf("invalid receipt for device %d round %d", i, j)
			}
			if i == 0 && j == 0 {
				first = result
			}
			d.pushes = append(d.pushes, elapsed)
			if err := d.pull(mux); err != nil {
				return err
			}
		}
		return nil
	})
	workTime := time.Since(start)
	// Same request at the exact byte boundary, plus an identical raw-body retry.
	for _, body := range [][]byte{padded, original} {
		var replay PushResult
		_, err := serverStressHTTP(mux, devices[0].token, "/v1/sync/push", body, http.StatusOK, &replay)
		if err != nil || !replay.Replayed || replay.AuditID != first.AuditID || replay.ServerSeq != first.ServerSeq || !slices.Equal(replay.Applied, first.Applied) {
			t.Fatalf("idempotency replay mismatch: %v", err)
		}
	}
	serverStressParallel(t, devices, func(_ int, d *stressReplica) error {
		if err := d.pull(mux); err != nil {
			return err
		}
		if d.cursor != int64(len(want)) || !maps.Equal(d.entities, want) {
			return fmt.Errorf("final cursor=%d entity count=%d want=%d", d.cursor, len(d.entities), len(want))
		}
		return nil
	})
	var changes, commits, audits int
	err = st.DB().QueryRow("SELECT (SELECT count(*) FROM change_log),(SELECT count(*) FROM sync_idempotency),(SELECT count(*) FROM audit_events WHERE action='sync.push')").Scan(&changes, &commits, &audits)
	if err != nil || changes != len(want) || commits != n*rounds || audits != commits {
		t.Fatalf("changes=%d commits=%d push audits=%d err=%v", changes, commits, audits, err)
	}
	var pushes, pulls []time.Duration
	for _, d := range devices {
		pushes = append(pushes, d.pushes...)
		pulls = append(pulls, d.pulls...)
	}
	slices.Sort(pushes)
	slices.Sort(pulls)
	percentile := func(samples []time.Duration, p int) float64 {
		return float64(samples[(p*len(samples)+99)/100-1]) / float64(time.Millisecond)
	}
	t.Logf("devices=%d batch=%d push_samples=%d pull_samples=%d push_p95_ms=%.3f push_p99_ms=%.3f pull_p95_ms=%.3f pull_p99_ms=%.3f changes_per_sec=%.1f unexpected_5xx=0 missing_seq=0 duplicate_idempotency_commits=%d converged=%d/%d final_cursor=%d", n, batch, len(pushes), len(pulls), percentile(pushes, 95), percentile(pushes, 99), percentile(pulls, 95), percentile(pulls, 99), float64(changes)/workTime.Seconds(), commits-n*rounds, n, n, changes)
}
