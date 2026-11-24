package sync

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	stdsync "sync"
	"testing"
	"time"

	"yunshu/server/internal/auth"
	"yunshu/server/internal/httpmw"
	"yunshu/server/internal/store"
)

const (
	syncTestPW  = "cedar-compass-glacier-904!"
	syncTestWDK = "v1:aes256gcm:c3luYy10ZXN0LXdyYXBwZWQta2V5"
)

type syncTestEnv struct {
	store   *store.Store
	authSvc *auth.Service
	syncSvc *Service
	handler *Handler
	userID  string
	mini    auth.LoginResult
	air     auth.LoginResult
}

func newSyncTestEnv(t *testing.T) *syncTestEnv {
	t.Helper()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	now := time.Date(2026, 11, 24, 12, 0, 0, 0, time.UTC)
	st.SetClock(func() time.Time { return now })

	authSvc := auth.NewService(st)
	syncSvc := NewService(st)
	ctx := context.Background()

	reg, err := authSvc.Register(ctx, auth.RegisterInput{
		Email:          "sync@yunshu.app",
		Password:       syncTestPW,
		WrappedDataKey: syncTestWDK,
	})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	mini, err := authSvc.Login(ctx, auth.LoginInput{
		Email: "sync@yunshu.app", Password: syncTestPW, DeviceName: "Mac mini", DevicePlatform: "macos", IPAddr: "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("login mini: %v", err)
	}
	air, err := authSvc.Login(ctx, auth.LoginInput{
		Email: "sync@yunshu.app", Password: syncTestPW, DeviceName: "MacBook Air", DevicePlatform: "macos", IPAddr: "127.0.0.1",
	})
	if err != nil {
		t.Fatalf("login air: %v", err)
	}

	return &syncTestEnv{
		store:   st,
		authSvc: authSvc,
		syncSvc: syncSvc,
		handler: NewHandler(syncSvc),
		userID:  reg.UserID,
		mini:    mini,
		air:     air,
	}
}

func (e *syncTestEnv) doHTTP(t *testing.T, method, target string, body any, token string) *httptest.ResponseRecorder {
	t.Helper()
	mux := http.NewServeMux()
	bearer := httpmw.RequireBearer(e.authSvc)
	mux.Handle("/v1/sync/push", bearer(http.HandlerFunc(e.handler.HandlePush)))
	mux.Handle("/v1/sync/pull", bearer(http.HandlerFunc(e.handler.HandlePull)))
	mux.Handle("/v1/sync/state", bearer(http.HandlerFunc(e.handler.HandleState)))

	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, target, &buf)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

// Required Test #5: push 新建 → pull 能拉到
func TestPushCreateAndPullRetrieves(t *testing.T) {
	env := newSyncTestEnv(t)

	// Initial state before any push: server_seq=0, last_pushed_at=null.
	stRec0 := env.doHTTP(t, http.MethodGet, "/v1/sync/state", nil, env.mini.AccessToken)
	if stRec0.Code != http.StatusOK {
		t.Fatalf("initial state expected 200, got %d", stRec0.Code)
	}
	var st0 StateResult
	_ = json.Unmarshal(stRec0.Body.Bytes(), &st0)
	if st0.ServerSeq != 0 || st0.LastPushedAt != nil || st0.DeviceCount != 2 {
		t.Fatalf("unexpected initial state: %+v", st0)
	}

	// Mac mini pushes a new E2E-encrypted ledger_entry.
	pushRec := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
		IdempotencyKey: "push-mini-20261124-0001",
		Changes: []PushChange{
			{
				EntityType:      "ledger_entry",
				EntityID:        "led_0001",
				Op:              "create",
				BaseRevision:    0,
				Ciphertext:      "ZW5jcnlwdGVkLWxlZGdlci1lbnRyeS0wMDAx",
				Nonce:           "bm9uY2UtMDAwMQ==",
				KeyVersion:      1,
				ClientUpdatedAt: "2026-11-24T12:00:00Z",
			},
		},
	}, env.mini.AccessToken)
	if pushRec.Code != http.StatusOK {
		t.Fatalf("push expected 200, got %d: %s", pushRec.Code, pushRec.Body.String())
	}

	var pushResp PushResult
	if err := json.Unmarshal(pushRec.Body.Bytes(), &pushResp); err != nil {
		t.Fatalf("decode push response: %v", err)
	}
	if pushResp.Replayed || pushResp.ServerSeq != 1 || len(pushResp.Applied) != 1 {
		t.Fatalf("unexpected push receipt: %+v", pushResp)
	}
	if pushResp.Applied[0].Revision != 1 || pushResp.Applied[0].Seq != 1 || pushResp.AuditID == "" {
		t.Fatalf("unexpected applied change: %+v", pushResp.Applied[0])
	}

	// MacBook Air pulls after=0&limit=500 and sees the change.
	pullRec := env.doHTTP(t, http.MethodGet, "/v1/sync/pull?after=0&limit=500", nil, env.air.AccessToken)
	if pullRec.Code != http.StatusOK {
		t.Fatalf("pull expected 200, got %d: %s", pullRec.Code, pullRec.Body.String())
	}
	var pullResp PullResult
	if err := json.Unmarshal(pullRec.Body.Bytes(), &pullResp); err != nil {
		t.Fatalf("decode pull response: %v", err)
	}
	if len(pullResp.Changes) != 1 || pullResp.NextSeq != 1 || pullResp.HasMore {
		t.Fatalf("unexpected pull result: %+v", pullResp)
	}
	ch := pullResp.Changes[0]
	if ch.EntityID != "led_0001" || ch.Ciphertext != "ZW5jcnlwdGVkLWxlZGdlci1lbnRyeS0wMDAx" || ch.DeviceID != env.mini.DeviceID {
		t.Fatalf("unexpected change record: %+v", ch)
	}

	// State endpoint reflects updated server_seq, entity_counts, and last_pushed_at.
	stRec1 := env.doHTTP(t, http.MethodGet, "/v1/sync/state", nil, env.air.AccessToken)
	var st1 StateResult
	_ = json.Unmarshal(stRec1.Body.Bytes(), &st1)
	if st1.ServerSeq != 1 || st1.EntityCounts["ledger_entry"] != 1 || st1.LastPushedAt == nil {
		t.Fatalf("unexpected state after push: %+v", st1)
	}
}

// Required Test #6: 同 idempotency_key 重推 → 只 1 条 changelog
func TestPushIdempotencyReplaySingleChangelog(t *testing.T) {
	env := newSyncTestEnv(t)

	payload := PushInput{
		IdempotencyKey: "push-idem-20261124-0001",
		Changes: []PushChange{
			{
				EntityType:   "ledger_entry",
				EntityID:     "led_idem_1",
				Op:           "upsert",
				BaseRevision: 0,
				Ciphertext:   "Y2lwaGVydGV4dC1pZGVtLTE=",
			},
		},
	}

	rec1 := env.doHTTP(t, http.MethodPost, "/v1/sync/push", payload, env.mini.AccessToken)
	if rec1.Code != http.StatusOK {
		t.Fatalf("first push expected 200, got %d: %s", rec1.Code, rec1.Body.String())
	}
	var resp1 PushResult
	_ = json.Unmarshal(rec1.Body.Bytes(), &resp1)

	// Replay exact same request with same idempotency_key.
	rec2 := env.doHTTP(t, http.MethodPost, "/v1/sync/push", payload, env.mini.AccessToken)
	if rec2.Code != http.StatusOK {
		t.Fatalf("idempotent replay expected 200, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var resp2 PushResult
	_ = json.Unmarshal(rec2.Body.Bytes(), &resp2)
	if !resp2.Replayed || resp2.ServerSeq != resp1.ServerSeq || resp2.AuditID != resp1.AuditID {
		t.Fatalf("expected replayed receipt matching original: resp1=%+v resp2=%+v", resp1, resp2)
	}

	// Assert strictly 1 row in change_log and 1 sync.push row in audit_events.
	var chgCount, audCount int
	_ = env.store.DB().QueryRow(`SELECT COUNT(*) FROM change_log WHERE user_id = ?`, env.userID).Scan(&chgCount)
	_ = env.store.DB().QueryRow(`SELECT COUNT(*) FROM audit_events WHERE user_id = ? AND action = 'sync.push'`, env.userID).Scan(&audCount)
	if chgCount != 1 || audCount != 1 {
		t.Fatalf("expected exactly 1 change_log and 1 sync.push audit row, got change_log=%d audit=%d", chgCount, audCount)
	}

	// Reusing the same idempotency_key with a DIFFERENT payload must return 409 conflict.
	mutated := payload
	mutated.Changes = []PushChange{{
		EntityType:   "ledger_entry",
		EntityID:     "led_idem_1",
		Op:           "upsert",
		BaseRevision: 0,
		Ciphertext:   "ZGlmZmVyZW50LWNpcGhlcnRleHQ=",
	}}
	recConflict := env.doHTTP(t, http.MethodPost, "/v1/sync/push", mutated, env.mini.AccessToken)
	if recConflict.Code != http.StatusConflict {
		t.Fatalf("idempotency key reuse with different payload expected 409, got %d: %s", recConflict.Code, recConflict.Body.String())
	}
}

// Required Test #7: base_revision 不匹配 → 409
func TestPushBaseRevisionMismatchReturns409(t *testing.T) {
	env := newSyncTestEnv(t)

	// Push rev 0 -> 1.
	r1 := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
		IdempotencyKey: "push-rev-0001-create",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_rev_1", Op: "create", BaseRevision: 0, Ciphertext: "djE=",
		}},
	}, env.mini.AccessToken)
	if r1.Code != http.StatusOK {
		t.Fatalf("create failed: %d %s", r1.Code, r1.Body.String())
	}

	// Push rev 1 -> 2.
	r2 := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
		IdempotencyKey: "push-rev-0002-update",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_rev_1", Op: "update", BaseRevision: 1, Ciphertext: "djI=",
		}},
	}, env.mini.AccessToken)
	if r2.Code != http.StatusOK {
		t.Fatalf("update failed: %d %s", r2.Code, r2.Body.String())
	}

	// Stale device pushes with base_revision=1 -> 409 with server_revision=2.
	rStale := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
		IdempotencyKey: "push-rev-0003-stale",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_rev_1", Op: "update", BaseRevision: 1, Ciphertext: "c3RhbGU=",
		}},
	}, env.air.AccessToken)
	if rStale.Code != http.StatusConflict {
		t.Fatalf("stale base_revision expected 409, got %d: %s", rStale.Code, rStale.Body.String())
	}

	var conflictBody struct {
		ServerSeq      int64            `json:"server_seq"`
		ServerRevision int64            `json:"server_revision"`
		Conflicts      []ConflictDetail `json:"conflicts"`
		Error          httpmw.ErrorBody `json:"error"`
	}
	if err := json.Unmarshal(rStale.Body.Bytes(), &conflictBody); err != nil {
		t.Fatalf("decode conflict body: %v", err)
	}
	if conflictBody.Error.Code != "YUNSHU_REVISION_CONFLICT" || conflictBody.ServerRevision != 2 || len(conflictBody.Conflicts) != 1 {
		t.Fatalf("unexpected conflict response: %+v", conflictBody)
	}
	if conflictBody.Conflicts[0].BaseRevision != 1 || conflictBody.Conflicts[0].ServerRevision != 2 {
		t.Fatalf("unexpected conflict detail: %+v", conflictBody.Conflicts[0])
	}
}

// Required Test #8: 两设备并发 push → 最终一致
func TestTwoDevicesConcurrentPushConverge(t *testing.T) {
	env := newSyncTestEnv(t)
	ctx := context.Background()

	// Seed shared entity led_shared at rev=1.
	if _, err := env.syncSvc.Push(ctx, env.userID, env.mini.DeviceID, PushInput{
		IdempotencyKey: "seed-shared-entity-0001",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_shared", Op: "create", BaseRevision: 0, Ciphertext: "aW5pdA==",
		}},
	}); err != nil {
		t.Fatalf("seed push: %v", err)
	}

	// Phase 1: Both devices concurrently push independent entities (disjoint writes).
	var wg stdsync.WaitGroup
	disjointErrs := make([]error, 2)
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, disjointErrs[0] = env.syncSvc.Push(ctx, env.userID, env.mini.DeviceID, PushInput{
			IdempotencyKey: "concurrent-mini-disjoint-01",
			Changes: []PushChange{{
				EntityType: "ledger_entry", EntityID: "led_mini_only", Op: "create", BaseRevision: 0, Ciphertext: "bWluaQ==",
			}},
		})
	}()
	go func() {
		defer wg.Done()
		_, disjointErrs[1] = env.syncSvc.Push(ctx, env.userID, env.air.DeviceID, PushInput{
			IdempotencyKey: "concurrent-air-disjoint-01",
			Changes: []PushChange{{
				EntityType: "ledger_entry", EntityID: "led_air_only", Op: "create", BaseRevision: 0, Ciphertext: "YWly",
			}},
		})
	}()
	wg.Wait()
	for i, err := range disjointErrs {
		if err != nil {
			t.Fatalf("disjoint push %d failed: %v", i, err)
		}
	}

	// Phase 2: Both devices concurrently update the SAME entity (led_shared) from base_revision=1.
	type raceOutcome struct {
		device string
		res    PushResult
		err    error
	}
	outcomes := make([]raceOutcome, 2)
	startGate := make(chan struct{})
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-startGate
		res, err := env.syncSvc.Push(ctx, env.userID, env.mini.DeviceID, PushInput{
			IdempotencyKey: "concurrent-mini-shared-01",
			Changes: []PushChange{{
				EntityType: "ledger_entry", EntityID: "led_shared", Op: "update", BaseRevision: 1, Ciphertext: "bWluaS12Mg==",
			}},
		})
		outcomes[0] = raceOutcome{device: "mini", res: res, err: err}
	}()
	go func() {
		defer wg.Done()
		<-startGate
		res, err := env.syncSvc.Push(ctx, env.userID, env.air.DeviceID, PushInput{
			IdempotencyKey: "concurrent-air-shared-01",
			Changes: []PushChange{{
				EntityType: "ledger_entry", EntityID: "led_shared", Op: "update", BaseRevision: 1, Ciphertext: "YWlyLXYy",
			}},
		})
		outcomes[1] = raceOutcome{device: "air", res: res, err: err}
	}()
	close(startGate)
	wg.Wait()

	var winner, loser *raceOutcome
	for i := range outcomes {
		if outcomes[i].err == nil {
			winner = &outcomes[i]
		} else {
			loser = &outcomes[i]
		}
	}
	if winner == nil || loser == nil {
		t.Fatalf("expected exactly 1 winner and 1 conflict loser, got outcomes=%+v", outcomes)
	}
	var syncErr *Error
	if !errors.As(loser.err, &syncErr) || syncErr.HTTPStatus != http.StatusConflict || syncErr.ServerRevision == nil || *syncErr.ServerRevision != 2 {
		t.Fatalf("expected 409 with server_revision=2 for loser, got %v", loser.err)
	}

	// Loser pulls latest changes, rebases onto server_revision=2, and commits merged rev=3.
	loserDeviceID := env.air.DeviceID
	if loser.device == "mini" {
		loserDeviceID = env.mini.DeviceID
	}
	pulled, err := env.syncSvc.Pull(ctx, env.userID, 0, 500)
	if err != nil {
		t.Fatalf("loser pull: %v", err)
	}
	if pulled.ServerSeq != 4 {
		t.Fatalf("expected server_seq=4 before merge, got %d", pulled.ServerSeq)
	}
	if _, err := env.syncSvc.Push(ctx, env.userID, loserDeviceID, PushInput{
		IdempotencyKey: "concurrent-loser-rebased-02",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_shared", Op: "update", BaseRevision: 2, Ciphertext: "bWVyZ2VkLXYz",
		}},
	}); err != nil {
		t.Fatalf("rebased push failed: %v", err)
	}

	// Both devices pull full changelog and materialize identical final entity state.
	miniPull, err := env.syncSvc.Pull(ctx, env.userID, 0, 500)
	if err != nil {
		t.Fatalf("mini pull: %v", err)
	}
	airPull, err := env.syncSvc.Pull(ctx, env.userID, 0, 500)
	if err != nil {
		t.Fatalf("air pull: %v", err)
	}
	if len(miniPull.Changes) != 5 || len(airPull.Changes) != 5 {
		t.Fatalf("expected 5 ordered changes on both devices, got mini=%d air=%d", len(miniPull.Changes), len(airPull.Changes))
	}
	applyAll := func(recs []ChangeRecord) map[string]string {
		state := make(map[string]string)
		for idx, r := range recs {
			if r.Seq != int64(idx+1) {
				t.Fatalf("non-contiguous seq at %d: %d", idx, r.Seq)
			}
			state[r.EntityType+":"+r.EntityID] = fmt.Sprintf("rev=%d:%s", r.Revision, r.Ciphertext)
		}
		return state
	}
	miniState := applyAll(miniPull.Changes)
	airState := applyAll(airPull.Changes)
	for k, mv := range miniState {
		if airState[k] != mv {
			t.Fatalf("diverged state for %s: mini=%q air=%q", k, mv, airState[k])
		}
	}
	if miniState["ledger_entry:led_shared"] != "rev=3:bWVyZ2VkLXYz" {
		t.Fatalf("unexpected converged led_shared state: %s", miniState["ledger_entry:led_shared"])
	}
	if _, err := env.store.VerifyAuditChain(ctx); err != nil {
		t.Fatalf("audit chain verification failed after concurrent sync: %v", err)
	}
}

func TestPushRejectsPhysicalDeleteAllowsVoid(t *testing.T) {
	env := newSyncTestEnv(t)

	// Create entry at rev 1.
	rCreate := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
		IdempotencyKey: "push-void-test-0001",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_void_1", Op: "create", BaseRevision: 0, Ciphertext: "Y3JlYXRl",
		}},
	}, env.mini.AccessToken)
	if rCreate.Code != http.StatusOK {
		t.Fatalf("create failed: %d", rCreate.Code)
	}

	// Attempting op="delete" must be rejected with 400 YUNSHU_PHYSICAL_DELETE_FORBIDDEN.
	rDel := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
		IdempotencyKey: "push-void-test-0002",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_void_1", Op: "delete", BaseRevision: 1, Ciphertext: "ZGVs",
		}},
	}, env.mini.AccessToken)
	if rDel.Code != http.StatusBadRequest {
		t.Fatalf("physical delete expected 400, got %d: %s", rDel.Code, rDel.Body.String())
	}

	// Voiding is a status change (rev 1 -> 2, status='voided').
	rVoid := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
		IdempotencyKey: "push-void-test-0003",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_void_1", Op: "void", BaseRevision: 1, Ciphertext: "dm9pZGVkLXBheWxvYWQ=",
		}},
	}, env.mini.AccessToken)
	if rVoid.Code != http.StatusOK {
		t.Fatalf("void expected 200, got %d: %s", rVoid.Code, rVoid.Body.String())
	}

	stRec := env.doHTTP(t, http.MethodGet, "/v1/sync/state", nil, env.mini.AccessToken)
	var st StateResult
	_ = json.Unmarshal(stRec.Body.Bytes(), &st)
	if st.TotalEntities != 1 || st.ActiveEntities != 0 || st.VoidedEntities != 1 {
		t.Fatalf("expected 1 voided / 0 active / 1 total entity, got %+v", st)
	}
}

func TestPullPaginationHasMoreAndNextSeq(t *testing.T) {
	env := newSyncTestEnv(t)

	for i := 1; i <= 5; i++ {
		rec := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
			IdempotencyKey: fmt.Sprintf("push-page-test-%04d", i),
			Changes: []PushChange{{
				EntityType:   "ledger_entry",
				EntityID:     fmt.Sprintf("led_page_%d", i),
				Op:           "create",
				BaseRevision: 0,
				Ciphertext:   fmt.Sprintf("Y2lwaGVyLXBhZ2Ut%d", i),
			}},
		}, env.mini.AccessToken)
		if rec.Code != http.StatusOK {
			t.Fatalf("push %d failed: %d", i, rec.Code)
		}
	}

	var after int64
	var collected []int64
	pages := 0
	for {
		rec := env.doHTTP(t, http.MethodGet, fmt.Sprintf("/v1/sync/pull?after=%d&limit=2", after), nil, env.air.AccessToken)
		if rec.Code != http.StatusOK {
			t.Fatalf("pull page %d failed: %d", pages, rec.Code)
		}
		var page PullResult
		_ = json.Unmarshal(rec.Body.Bytes(), &page)
		pages++
		for _, c := range page.Changes {
			collected = append(collected, c.Seq)
		}
		after = page.NextSeq
		if !page.HasMore {
			break
		}
	}
	if pages != 3 || len(collected) != 5 || after != 5 {
		t.Fatalf("expected 3 pages, 5 items, final next_seq=5; got pages=%d items=%v next_seq=%d", pages, collected, after)
	}
}

func TestPushAtomicThreeWayRollback(t *testing.T) {
	env := newSyncTestEnv(t)
	ctx := context.Background()

	// Inject a trigger that aborts audit_events insert AFTER sync_entity and change_log have already been written inside the same transaction.
	if _, err := env.store.DB().ExecContext(ctx, `
		CREATE TRIGGER inject_audit_fault
		BEFORE INSERT ON audit_events
		WHEN NEW.action = 'sync.push'
		BEGIN
			SELECT RAISE(ABORT, 'INJECTED_AUDIT_FAILURE');
		END;
	`); err != nil {
		t.Fatalf("create fault trigger: %v", err)
	}

	_, err := env.syncSvc.Push(ctx, env.userID, env.mini.DeviceID, PushInput{
		IdempotencyKey: "push-atomic-rollback-01",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_atomic_1", Op: "create", BaseRevision: 0, Ciphertext: "YXRvbWlj",
		}},
	})
	if err == nil {
		t.Fatalf("expected push to fail when audit insert fails")
	}

	// Verify ALL three writes + idempotency + cursor rolled back completely.
	var entCnt, chgCnt, idemCnt, lastSeq int
	_ = env.store.DB().QueryRow(`SELECT COUNT(*) FROM sync_entity WHERE user_id = ?`, env.userID).Scan(&entCnt)
	_ = env.store.DB().QueryRow(`SELECT COUNT(*) FROM change_log WHERE user_id = ?`, env.userID).Scan(&chgCnt)
	_ = env.store.DB().QueryRow(`SELECT COUNT(*) FROM sync_idempotency WHERE user_id = ?`, env.userID).Scan(&idemCnt)
	_ = env.store.DB().QueryRow(`SELECT last_seq FROM user_sync_state WHERE user_id = ?`, env.userID).Scan(&lastSeq)
	if entCnt != 0 || chgCnt != 0 || idemCnt != 0 || lastSeq != 0 {
		t.Fatalf("atomic rollback failed: sync_entity=%d change_log=%d idempotency=%d last_seq=%d", entCnt, chgCnt, idemCnt, lastSeq)
	}

	// Remove injected fault; retrying with the exact same idempotency_key must succeed cleanly.
	if _, err := env.store.DB().ExecContext(ctx, `DROP TRIGGER inject_audit_fault`); err != nil {
		t.Fatalf("drop fault trigger: %v", err)
	}
	res, err := env.syncSvc.Push(ctx, env.userID, env.mini.DeviceID, PushInput{
		IdempotencyKey: "push-atomic-rollback-01",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_atomic_1", Op: "create", BaseRevision: 0, Ciphertext: "YXRvbWlj",
		}},
	})
	if err != nil || res.ServerSeq != 1 {
		t.Fatalf("retry after fault removal failed: res=%+v err=%v", res, err)
	}
}

func TestSyncRequiresIdempotencyKey(t *testing.T) {
	env := newSyncTestEnv(t)

	rec := env.doHTTP(t, http.MethodPost, "/v1/sync/push", PushInput{
		IdempotencyKey: "",
		Changes: []PushChange{{
			EntityType: "ledger_entry", EntityID: "led_no_idem", Op: "create", BaseRevision: 0, Ciphertext: "Y2lwaGVy",
		}},
	}, env.mini.AccessToken)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing idempotency_key expected 400, got %d: %s", rec.Code, rec.Body.String())
	}
}
