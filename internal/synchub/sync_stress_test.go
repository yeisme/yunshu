package synchub

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"
)

const stressPushLimit = 1 << 20

type stressHubDevice struct {
	url, token    string
	client        *http.Client
	cursor        int64
	entities      map[string]string
	pushes, pulls []time.Duration
}

func (d *stressHubDevice) connect(t *testing.T) {
	tr := &http.Transport{}
	t.Cleanup(tr.CloseIdleConnections)
	d.client = &http.Client{Transport: tr, Timeout: 30 * time.Second}
}

func (d *stressHubDevice) request(t *testing.T, path string, body []byte, status int, out any) time.Duration {
	t.Helper()
	elapsed, err := d.exchange(t.Context(), path, body, false, status, out)
	if err != nil {
		t.Fatal(err)
	}
	return elapsed
}

func (d *stressHubDevice) exchange(ctx context.Context, path string, body []byte, chunked bool, status int, out any) (time.Duration, error) {
	method := http.MethodGet
	if body != nil {
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, d.url+path, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	if chunked {
		req.ContentLength = -1
	}
	req.Header.Set("Content-Type", "application/json")
	if d.token != "" {
		req.Header.Set("Authorization", "Bearer "+d.token)
	}
	start := time.Now()
	resp, err := d.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	elapsed := time.Since(start)
	if err != nil {
		return 0, err
	}
	if resp.StatusCode != status {
		return 0, fmt.Errorf("%s status=%d want=%d: %.240s", path, resp.StatusCode, status, raw)
	}
	if out != nil {
		if err = json.Unmarshal(raw, out); err != nil {
			return 0, err
		}
	}
	return elapsed, nil
}

func hubStressJSON(t *testing.T, v any) []byte {
	t.Helper()
	body, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return body
}

func hubStressBatch(prefix string, n int) pushRequest {
	req := pushRequest{IdempotencyKey: "push-" + prefix, Changes: make([]pushChange, n)}
	for i := range n {
		id := fmt.Sprintf("led_%s_%d", prefix, i)
		req.Changes[i] = pushChange{EntityType: "ledger_entry", EntityID: id, Op: "create", Ciphertext: base64.StdEncoding.EncodeToString([]byte(id))}
	}
	return req
}

func (d *stressHubDevice) push(ctx context.Context, req pushRequest) error {
	body, err := json.Marshal(req)
	if err != nil {
		return err
	}
	if len(body) > stressPushLimit {
		return fmt.Errorf("oversized workload batch: %d", len(body))
	}
	var out pushResponse
	elapsed, err := d.exchange(ctx, "/v1/sync/push", body, false, http.StatusOK, &out)
	if err != nil {
		return err
	}
	if out.Replayed || out.AuditID == "" || len(out.Applied) != len(req.Changes) {
		return fmt.Errorf("invalid receipt for %s", req.IdempotencyKey)
	}
	d.pushes = append(d.pushes, elapsed)
	return nil
}

// Advance only through consecutive changes on this device's cursor.
func (d *stressHubDevice) drain(ctx context.Context) error {
	for {
		var page pullResponse
		after := d.cursor
		elapsed, err := d.exchange(ctx, fmt.Sprintf("/v1/sync/pull?after=%d&limit=500", after), nil, false, http.StatusOK, &page)
		if err != nil {
			return err
		}
		d.pulls = append(d.pulls, elapsed)
		for _, c := range page.Changes {
			if c.Seq != d.cursor+1 || c.Revision != 1 || c.Op != "create" || c.EntityType != "ledger_entry" {
				return fmt.Errorf("cursor=%d unexpected seq=%d revision=%d op=%s", d.cursor, c.Seq, c.Revision, c.Op)
			}
			if _, exists := d.entities[c.EntityID]; exists {
				return fmt.Errorf("duplicate entity %s at seq %d", c.EntityID, c.Seq)
			}
			d.entities[c.EntityID] = c.Ciphertext
			d.cursor = c.Seq
		}
		if d.cursor != page.NextSeq || page.HasMore != (page.NextSeq < page.ServerSeq) || page.HasMore && d.cursor == after {
			return fmt.Errorf("invalid pull after=%d next=%d server=%d", after, page.NextSeq, page.ServerSeq)
		}
		if !page.HasMore {
			return nil
		}
	}
}

func runHubDevices(t *testing.T, devices []*stressHubDevice, fn func(int, *stressHubDevice) error) {
	t.Helper()
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i, d := range devices {
		wg.Go(func() {
			<-start
			if err := fn(i, d); err != nil {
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

func hubStressPercentile(v []time.Duration, p int) float64 {
	slices.Sort(v)
	return float64(v[(len(v)*p+99)/100-1]) / float64(time.Millisecond)
}

func TestStressSyncHubMultiDevice(t *testing.T) {
	heavy := os.Getenv("YUNSHU_STRESS") == "1"
	counts, batches := []int{2}, []int{1}
	if heavy {
		counts = []int{2, 5, 20}
		batches = []int{1, 50, 500}
	}
	for _, n := range counts {
		for _, batch := range batches {
			t.Run(fmt.Sprintf("devices%d_batch%d", n, batch), func(t *testing.T) { stressHub(t, n, batch, heavy && n == 20 && batch == 500) })
		}
	}
}

func stressHub(t *testing.T, n, batch int, backlog bool) {
	st, err := openHubStore(filepath.Join(t.TempDir(), "hub.db"), fixedClock())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	srv := httptest.NewServer(newHubHandler(st))
	t.Cleanup(srv.Close)
	const email = "fixture@example.test"
	const pass = "local-sync-fixture-123"
	devices := make([]*stressHubDevice, n)
	for i := range devices {
		d := &stressHubDevice{url: srv.URL, entities: map[string]string{}}
		d.connect(t)
		devices[i] = d
		if i == 0 {
			d.request(t, "/v1/auth/register", hubStressJSON(t, registerRequest{Email: email, Password: pass, WrappedDataKey: "fixture"}), http.StatusCreated, nil)
		}
		var auth authTokenResponse
		d.request(t, "/v1/auth/login", hubStressJSON(t, loginRequest{Email: email, Password: pass, DeviceName: fmt.Sprintf("device-%d", i)}), http.StatusOK, &auth)
		d.token = auth.AccessToken
	}
	first := devices[0]
	boundary := hubStressBatch("boundary", 1)
	raw := hubStressJSON(t, boundary)
	// Whitespace keeps the business payload valid on both sides of the boundary,
	// including when MaxBytesReader reaches its limit during the trailing EOF check.
	exact := append(raw, bytes.Repeat([]byte(" "), stressPushLimit-len(raw))...)
	var original pushResponse
	first.request(t, "/v1/sync/push", exact, http.StatusOK, &original)
	var rejection struct{ Error apiErrorBody }
	first.request(t, "/v1/sync/push", append(exact, ' '), http.StatusRequestEntityTooLarge, &rejection)
	if rejection.Error.Code != "YUNSHU_PAYLOAD_TOO_LARGE" {
		t.Fatal(rejection.Error.Code)
	}
	if _, err := first.exchange(t.Context(), "/v1/sync/push", append(exact, ' '), true, http.StatusRequestEntityTooLarge, &rejection); err != nil || rejection.Error.Code != "YUNSHU_PAYLOAD_TOO_LARGE" {
		t.Fatalf("streamed oversize: %v %s", err, rejection.Error.Code)
	}
	var replay pushResponse
	first.request(t, "/v1/sync/push", exact, http.StatusOK, &replay)
	if original.Replayed || !replay.Replayed || replay.AuditID != original.AuditID || replay.ServerSeq != 1 || !slices.Equal(replay.Applied, original.Applied) {
		t.Fatal("idempotency receipt changed")
	}
	changed := hubStressBatch("boundary", 1)
	changed.Changes[0].Ciphertext = "djI="
	first.request(t, "/v1/sync/push", hubStressJSON(t, changed), http.StatusConflict, &rejection)
	if rejection.Error.Code != "YUNSHU_IDEMPOTENCY_CONFLICT" {
		t.Fatal(rejection.Error.Code)
	}
	conflicts := 1
	want := map[string]string{boundary.Changes[0].EntityID: boundary.Changes[0].Ciphertext}
	add := func(req pushRequest) {
		for _, c := range req.Changes {
			want[c.EntityID] = c.Ciphertext
		}
	}
	const rounds = 3
	work := make([][]pushRequest, n)
	for i := range n {
		for round := range rounds {
			req := hubStressBatch(fmt.Sprintf("d%d_r%d", i, round), batch)
			work[i] = append(work[i], req)
			add(req)
		}
	}
	// Every device has seen the boundary row. The last device writes while
	// disconnected from pulls, then resumes on a fresh transport at cursor 1.
	for _, d := range devices {
		if err := d.drain(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	started := time.Now()
	runHubDevices(t, devices, func(i int, d *stressHubDevice) error {
		for _, req := range work[i] {
			if err := d.push(t.Context(), req); err != nil {
				return err
			}
			if i != n-1 {
				if err := d.drain(t.Context()); err != nil {
					return err
				}
			}
		}
		return nil
	})
	workTime := time.Since(started)
	lagging := devices[n-1]
	lagging.client.CloseIdleConnections()
	lagging.connect(t)
	if lagging.cursor != 1 {
		t.Fatal("wrong reconnect cursor", lagging.cursor)
	}
	converge := func() {
		runHubDevices(t, devices, func(_ int, d *stressHubDevice) error {
			if err := d.drain(t.Context()); err != nil {
				return err
			}
			if d.cursor != int64(len(want)) || !maps.Equal(d.entities, want) {
				return fmt.Errorf("device seq=%d entities=%d want=%d", d.cursor, len(d.entities), len(want))
			}
			return nil
		})
	}
	converge()
	var pushes, pulls []time.Duration
	for _, d := range devices {
		pushes = append(pushes, d.pushes...)
		pulls = append(pulls, d.pulls...)
	}
	var catchup time.Duration
	backlogRows := 0
	if backlog {
		lagging.client.CloseIdleConnections()
		saved := lagging.cursor
		backlogRows = 10000
		for i := 0; i < backlogRows/500; i++ {
			req := hubStressBatch(fmt.Sprintf("backlog-%d", i), 500)
			if err := first.push(t.Context(), req); err != nil {
				t.Fatal(err)
			}
			add(req)
		}
		lagging.connect(t)
		started := time.Now()
		if err := lagging.drain(t.Context()); err != nil {
			t.Fatal(err)
		}
		catchup = time.Since(started)
		if lagging.cursor-saved != int64(backlogRows) || !maps.Equal(lagging.entities, want) {
			t.Fatal("incomplete backlog catchup")
		}
		converge()
	}
	var commits, changes int
	err = st.db.QueryRow("SELECT (SELECT count(*) FROM hub_sync_idempotency),(SELECT count(*) FROM hub_change_log)").Scan(&commits, &changes)
	wantCommits := 1 + n*rounds + backlogRows/500
	if err != nil || commits != wantCommits || changes != len(want) {
		t.Fatalf("commits=%d changes=%d want=%d/%d err=%v", commits, changes, wantCommits, len(want), err)
	}
	t.Logf("devices=%d batch=%d push_samples=%d pull_samples=%d push_p95_ms=%.3f push_p99_ms=%.3f pull_p95_ms=%.3f pull_p99_ms=%.3f changes_per_sec=%.1f backlog_rows=%d backlog_10k_catchup_ms=%.3f expected_409_count=%d unexpected_5xx=0 missing_seq=0 duplicate_idempotency_commits=%d converged=%d/%d final_cursor=%d", n, batch, len(pushes), len(pulls), hubStressPercentile(pushes, 95), hubStressPercentile(pushes, 99), hubStressPercentile(pulls, 95), hubStressPercentile(pulls, 99), float64(n*batch*rounds)/workTime.Seconds(), backlogRows, float64(catchup)/float64(time.Millisecond), conflicts, commits-wantCommits, n, n, len(want))
}
