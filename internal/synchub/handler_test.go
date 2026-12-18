package synchub

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"yunshu/internal/model"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Date(2026, 12, 10, 9, 0, 0, 0, model.Shanghai)}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

func decodeErrResp(t *testing.T, body []byte) ErrorResponse {
	t.Helper()
	var e ErrorResponse
	if err := json.Unmarshal(body, &e); err != nil {
		t.Fatalf("decode error envelope %q: %v", string(body), err)
	}
	return e
}

func TestSyncHubFullFlowAndSecurityEdges(t *testing.T) {
	clk := newFakeClock()
	dir := t.TempDir()
	params := testKDFParams()

	st, err := OpenHubStore(dir, clk.Now, WithKDFParams(params))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	defer st.Close()

	password := "master-vault-pass-2026"
	meta, err := st.InitVault(context.Background(), "MacBook Pro · 云枢", password, false, false, false)
	if err != nil {
		t.Fatalf("InitVault: %v", err)
	}

	broker := NewEventBroker()
	defer broker.Close()

	h, err := NewHandler(st, broker, clk.Now, HandlerOptions{
		MaxAuthFailures:   5,
		LockoutBase:       30 * time.Second,
		KeepAliveInterval: 50 * time.Millisecond,
		OnShortcutsQuickCapture: func(ctx context.Context, text, idempotencyKey string) (ShortcutsQuickCaptureResponse, error) {
			return ShortcutsQuickCaptureResponse{
				EntryID:      "ent_sc_1",
				BusinessDate: "2026-12-10",
				AmountMinor:  1850,
				Currency:     "CNY",
				Direction:    "expense",
				MerchantName: "瑞幸",
				Status:       "pending",
			}, nil
		},
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}

	srv := httptest.NewServer(h)
	defer srv.Close()
	client := srv.Client()

	// 1. GET /v1/healthz
	resp, err := client.Get(srv.URL + "/v1/healthz")
	if err != nil {
		t.Fatal(err)
	}
	var health HealthResponse
	if err := json.NewDecoder(resp.Body).Decode(&health); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if !health.OK || !health.Initialized || health.HubID != meta.HubID || health.WebEnabled {
		t.Fatalf("unexpected healthz: %+v", health)
	}

	salt, err := base64.RawURLEncoding.DecodeString(health.KDFSalt)
	if err != nil {
		t.Fatal(err)
	}
	authKey, kek, err := DeriveFromPassword(password, salt, health.KDFParams)
	if err != nil {
		t.Fatal(err)
	}
	authProof := base64.RawURLEncoding.EncodeToString(authKey)

	// Negative: plaintext password rejected when web_enabled=false
	pwBody, _ := json.Marshal(PairRequest{Password: password, DeviceName: "Web", Platform: "web"})
	pwResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(pwBody))
	if err != nil {
		t.Fatal(err)
	}
	if pwResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for password when web_enabled=false, got %d", pwResp.StatusCode)
	}
	pwResp.Body.Close()

	// Negative: unknown JSON field -> 400 YUNSHU_INVALID_ARGUMENT
	unkResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", strings.NewReader(`{"auth_proof":"`+authProof+`","unknown_field":1}`))
	if err != nil {
		t.Fatal(err)
	}
	unkBytes, _ := io.ReadAll(unkResp.Body)
	unkResp.Body.Close()
	if unkResp.StatusCode != http.StatusBadRequest || decodeErrResp(t, unkBytes).Code != CodeInvalidArgument {
		t.Fatalf("unknown field = %d %s", unkResp.StatusCode, string(unkBytes))
	}

	// 2. Pair Device 1 with wrapped_data_key
	dataKey, _ := RandomBytes(32)
	wrappedDK, wrappedNonce, err := WrapDataKey(kek, dataKey, health.HubID)
	if err != nil {
		t.Fatal(err)
	}
	pairBody, _ := json.Marshal(PairRequest{
		AuthProof:       authProof,
		DeviceName:      "iPhone 16 Pro",
		Platform:        "ios",
		ClientDeviceID:  "ios-stable-1",
		WrappedDataKey:  wrappedDK,
		WrappedKeyNonce: wrappedNonce,
	})
	pairResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(pairBody))
	if err != nil {
		t.Fatal(err)
	}
	var paired1 PairResponse
	if err := json.NewDecoder(pairResp.Body).Decode(&paired1); err != nil {
		t.Fatal(err)
	}
	pairResp.Body.Close()
	if pairResp.StatusCode != http.StatusOK || paired1.AccessToken == "" || paired1.RefreshToken == "" || paired1.WrappedDataKey != wrappedDK {
		t.Fatalf("unexpected pair1: status=%d %+v", pairResp.StatusCode, paired1)
	}

	// Pair Device 2 so we can test SSE + device revocation separately.
	pair2Body, _ := json.Marshal(PairRequest{
		AuthProof:      authProof,
		DeviceName:     "iPad Pro",
		Platform:       "ios",
		ClientDeviceID: "ipad-stable-2",
	})
	pair2Resp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(pair2Body))
	if err != nil {
		t.Fatal(err)
	}
	var paired2 PairResponse
	if err := json.NewDecoder(pair2Resp.Body).Decode(&paired2); err != nil {
		t.Fatal(err)
	}
	pair2Resp.Body.Close()

	// Helper for authenticated requests
	doAuth := func(method, urlStr, token string, body io.Reader) *http.Response {
		t.Helper()
		req, err := http.NewRequest(method, urlStr, body)
		if err != nil {
			t.Fatal(err)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		r, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}

	// 3. GET /v1/sync/state
	stResp := doAuth(http.MethodGet, srv.URL+"/v1/sync/state", paired1.AccessToken, nil)
	var syncState SyncStateResponse
	_ = json.NewDecoder(stResp.Body).Decode(&syncState)
	stResp.Body.Close()
	if stResp.StatusCode != http.StatusOK || syncState.WrappedDataKey != wrappedDK || syncState.DeviceID != paired1.DeviceID {
		t.Fatalf("unexpected sync state: status=%d %+v", stResp.StatusCode, syncState)
	}

	// 4. Open SSE /v1/sync/events on Device 2 before pushing from Device 1
	sseCtx, cancelSSE := context.WithCancel(context.Background())
	defer cancelSSE()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+"/v1/sync/events?profile_id=default", nil)
	sseReq.Header.Set("Authorization", "Bearer "+paired2.AccessToken)
	sseResp, err := client.Do(sseReq)
	if err != nil {
		t.Fatal(err)
	}
	defer sseResp.Body.Close()
	if sseResp.StatusCode != http.StatusOK || !strings.HasPrefix(sseResp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("unexpected SSE response: %d %v", sseResp.StatusCode, sseResp.Header)
	}
	sseEvents := make(chan string, 8)
	go func() {
		scanner := bufio.NewScanner(sseResp.Body)
		for scanner.Scan() {
			line := scanner.Text()
			if strings.HasPrefix(line, "event:") || strings.HasPrefix(line, "data:") {
				sseEvents <- line
			}
		}
	}()

	// 5. Push 3 envelopes (and retry chg_1 idempotently)
	nonceB64 := base64.RawURLEncoding.EncodeToString(make([]byte, 12))
	ctB64 := base64.RawURLEncoding.EncodeToString([]byte("encrypted-payload"))
	pushReq := PushRequest{
		ProfileID: "default",
		Envelopes: []PushEnvelope{
			{ChangeID: "chg_1", EntityType: "ledger_entry", EntityID: "ent_1", Op: "create", ClientRev: 1, EnvelopeVer: 2, Nonce: nonceB64, Ciphertext: ctB64, OccurredAt: "2026-12-10T09:00:00+08:00"},
			{ChangeID: "chg_2", EntityType: "ledger_entry", EntityID: "ent_2", Op: "create", ClientRev: 1, EnvelopeVer: 2, Nonce: nonceB64, Ciphertext: ctB64, OccurredAt: "2026-12-10T09:01:00+08:00"},
			{ChangeID: "chg_3", EntityType: "ledger_entry", EntityID: "ent_3", Op: "create", ClientRev: 1, EnvelopeVer: 2, Nonce: nonceB64, Ciphertext: ctB64, OccurredAt: "2026-12-10T09:02:00+08:00"},
		},
	}
	pb, _ := json.Marshal(pushReq)
	pushResp := doAuth(http.MethodPost, srv.URL+"/v1/sync/push", paired1.AccessToken, bytes.NewReader(pb))
	var pushRes PushResponse
	_ = json.NewDecoder(pushResp.Body).Decode(&pushRes)
	pushResp.Body.Close()
	if pushResp.StatusCode != http.StatusOK || len(pushRes.Accepted) != 3 || pushRes.HeadSeq != 3 {
		t.Fatalf("unexpected pushRes: status=%d %+v", pushResp.StatusCode, pushRes)
	}

	// Idempotent duplicate retry
	dupResp := doAuth(http.MethodPost, srv.URL+"/v1/sync/push", paired1.AccessToken, bytes.NewReader(pb))
	var dupRes PushResponse
	_ = json.NewDecoder(dupResp.Body).Decode(&dupRes)
	dupResp.Body.Close()
	if len(dupRes.Accepted) != 0 || len(dupRes.DuplicateIDs) != 3 || dupRes.HeadSeq != 3 {
		t.Fatalf("expected 3 duplicate_ids on retry, got %+v", dupRes)
	}

	// Verify SSE sync_head event received
	gotSyncHead := false
	deadline := time.After(2 * time.Second)
	for !gotSyncHead {
		select {
		case line := <-sseEvents:
			if strings.Contains(line, "event: sync_head") {
				gotSyncHead = true
			}
		case <-deadline:
			t.Fatal("timed out waiting for SSE sync_head event")
		}
	}

	// 6. Pull pagination (limit=2 -> has_more=true, then since_seq=2 -> has_more=false)
	pull1 := doAuth(http.MethodGet, srv.URL+"/v1/sync/pull?profile_id=default&since_seq=0&limit=2", paired2.AccessToken, nil)
	var p1 PullResponse
	_ = json.NewDecoder(pull1.Body).Decode(&p1)
	pull1.Body.Close()
	if !p1.HasMore || len(p1.Envelopes) != 2 || p1.NextSeq != 2 || p1.HeadSeq != 3 {
		t.Fatalf("unexpected pull page 1: %+v", p1)
	}
	pull2 := doAuth(http.MethodGet, srv.URL+"/v1/sync/pull?profile_id=default&since_seq=2&limit=2", paired2.AccessToken, nil)
	var p2 PullResponse
	_ = json.NewDecoder(pull2.Body).Decode(&p2)
	pull2.Body.Close()
	if p2.HasMore || len(p2.Envelopes) != 1 || p2.NextSeq != 3 {
		t.Fatalf("unexpected pull page 2: %+v", p2)
	}

	// 7. Encrypted Blob PUT / HEAD / GET + traversal / oversized negative checks
	blobData := []byte("nonce12bytesciphertextdata")
	sum := sha256.Sum256(blobData)
	blobHex := hex.EncodeToString(sum[:])
	putBlobResp := doAuth(http.MethodPut, srv.URL+"/v1/sync/blobs/"+blobHex+"?profile_id=default", paired1.AccessToken, bytes.NewReader(blobData))
	var blobUp BlobUploadResponse
	_ = json.NewDecoder(putBlobResp.Body).Decode(&blobUp)
	putBlobResp.Body.Close()
	if putBlobResp.StatusCode != http.StatusOK || !blobUp.Created || blobUp.SizeBytes != int64(len(blobData)) {
		t.Fatalf("unexpected PUT blob: status=%d %+v", putBlobResp.StatusCode, blobUp)
	}

	headResp := doAuth(http.MethodHead, srv.URL+"/v1/sync/blobs/"+blobHex+"?profile_id=default", paired2.AccessToken, nil)
	headResp.Body.Close()
	if headResp.StatusCode != http.StatusOK {
		t.Fatalf("HEAD blob = %d, want 200", headResp.StatusCode)
	}

	getBlobResp := doAuth(http.MethodGet, srv.URL+"/v1/sync/blobs/"+blobHex+"?profile_id=default", paired2.AccessToken, nil)
	gotBlob, _ := io.ReadAll(getBlobResp.Body)
	getBlobResp.Body.Close()
	if getBlobResp.StatusCode != http.StatusOK || !bytes.Equal(gotBlob, blobData) {
		t.Fatalf("GET blob mismatch: status=%d len=%d", getBlobResp.StatusCode, len(gotBlob))
	}

	// Negative: path traversal & bad hex -> 400
	for _, badPath := range []string{"/v1/sync/blobs/../secret", "/v1/sync/blobs/..%2Fsecret", "/v1/sync/blobs/nothex"} {
		badReq, _ := http.NewRequest(http.MethodGet, srv.URL+badPath, nil)
		badReq.Header.Set("Authorization", "Bearer "+paired1.AccessToken)
		badResp, err := client.Do(badReq)
		if err != nil {
			t.Fatal(err)
		}
		badBody, _ := io.ReadAll(badResp.Body)
		badResp.Body.Close()
		if badResp.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d (%s)", badPath, badResp.StatusCode, string(badBody))
		}
	}

	// Negative: oversized blob (>16 MiB) -> 413
	oversized := make([]byte, MaxBlobBytes+1)
	overResp := doAuth(http.MethodPut, srv.URL+"/v1/sync/blobs/"+blobHex, paired1.AccessToken, bytes.NewReader(oversized))
	overResp.Body.Close()
	if overResp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 for oversized blob, got %d", overResp.StatusCode)
	}

	// 8. POST /v1/shortcuts/quick-capture
	scBody, _ := json.Marshal(ShortcutsQuickCaptureRequest{Text: "瑞幸 18.5 咖啡", IdempotencyKey: "sc_test_1"})
	scResp := doAuth(http.MethodPost, srv.URL+"/v1/shortcuts/quick-capture", paired1.AccessToken, bytes.NewReader(scBody))
	var scOut ShortcutsQuickCaptureResponse
	_ = json.NewDecoder(scResp.Body).Decode(&scOut)
	scResp.Body.Close()
	if scResp.StatusCode != http.StatusOK || scOut.Status != "pending" || scOut.AmountMinor != 1850 {
		t.Fatalf("unexpected shortcuts response: status=%d %+v", scResp.StatusCode, scOut)
	}

	// 9. Refresh token rotation
	refBody, _ := json.Marshal(RefreshRequest{RefreshToken: paired1.RefreshToken})
	refResp, err := client.Post(srv.URL+"/v1/vault/refresh", "application/json", bytes.NewReader(refBody))
	if err != nil {
		t.Fatal(err)
	}
	var refreshed1 PairResponse
	_ = json.NewDecoder(refResp.Body).Decode(&refreshed1)
	refResp.Body.Close()
	if refResp.StatusCode != http.StatusOK || refreshed1.AccessToken == paired1.AccessToken || refreshed1.RefreshToken == paired1.RefreshToken {
		t.Fatalf("expected rotated tokens on refresh, got status=%d %+v", refResp.StatusCode, refreshed1)
	}

	// 10. Revoke Device 2 -> immediate 401 YUNSHU_DEVICE_REVOKED on pull & refresh + SSE device_revoked
	revResp := doAuth(http.MethodPost, srv.URL+"/v1/devices/"+paired2.DeviceID+"/revoke", refreshed1.AccessToken, nil)
	revResp.Body.Close()
	if revResp.StatusCode != http.StatusOK {
		t.Fatalf("revoke device 2 = %d", revResp.StatusCode)
	}

	gotRevokedSSE := false
	deadline2 := time.After(2 * time.Second)
	for !gotRevokedSSE {
		select {
		case line := <-sseEvents:
			if strings.Contains(line, "event: device_revoked") {
				gotRevokedSSE = true
			}
		case <-deadline2:
			t.Fatal("timed out waiting for SSE device_revoked event")
		}
	}

	revPull := doAuth(http.MethodGet, srv.URL+"/v1/sync/pull?profile_id=default&since_seq=0", paired2.AccessToken, nil)
	revPullBody, _ := io.ReadAll(revPull.Body)
	revPull.Body.Close()
	if revPull.StatusCode != http.StatusUnauthorized || decodeErrResp(t, revPullBody).Code != CodeDeviceRevoked {
		t.Fatalf("expected 401 YUNSHU_DEVICE_REVOKED on pull, got %d %s", revPull.StatusCode, string(revPullBody))
	}

	revRefBody, _ := json.Marshal(RefreshRequest{RefreshToken: paired2.RefreshToken})
	revRefResp, err := client.Post(srv.URL+"/v1/vault/refresh", "application/json", bytes.NewReader(revRefBody))
	if err != nil {
		t.Fatal(err)
	}
	revRefBytes, _ := io.ReadAll(revRefResp.Body)
	revRefResp.Body.Close()
	if revRefResp.StatusCode != http.StatusUnauthorized || decodeErrResp(t, revRefBytes).Code != CodeDeviceRevoked {
		t.Fatalf("expected 401 YUNSHU_DEVICE_REVOKED on refresh, got %d %s", revRefResp.StatusCode, string(revRefBytes))
	}

	// 11. Logout revokes Device 1 session
	outResp := doAuth(http.MethodPost, srv.URL+"/v1/vault/logout", refreshed1.AccessToken, nil)
	outResp.Body.Close()
	if outResp.StatusCode != http.StatusOK {
		t.Fatalf("logout = %d", outResp.StatusCode)
	}
	afterOut := doAuth(http.MethodGet, srv.URL+"/v1/devices", refreshed1.AccessToken, nil)
	afterOut.Body.Close()
	if afterOut.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout, got %d", afterOut.StatusCode)
	}

	// 12. Negative: Wrong password -> 401 YUNSHU_AUTH_INVALID; 5 failures -> 429 YUNSHU_AUTH_LOCKED
	wrongProof := base64.RawURLEncoding.EncodeToString(make([]byte, 32))
	badPairBody, _ := json.Marshal(PairRequest{AuthProof: wrongProof, DeviceName: "Attacker", Platform: "linux"})
	for i := 0; i < 5; i++ {
		r, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(badPairBody))
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(r.Body)
		r.Body.Close()
		if r.StatusCode != http.StatusUnauthorized || decodeErrResp(t, b).Code != CodeAuthInvalid {
			t.Fatalf("attempt %d: got %d %s, want 401 %s", i+1, r.StatusCode, string(b), CodeAuthInvalid)
		}
	}
	lockedResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(badPairBody))
	if err != nil {
		t.Fatal(err)
	}
	lockedBytes, _ := io.ReadAll(lockedResp.Body)
	lockedResp.Body.Close()
	if lockedResp.StatusCode != http.StatusTooManyRequests || decodeErrResp(t, lockedBytes).Code != CodeAuthLocked {
		t.Fatalf("expected 429 %s after 5 failures, got %d %s", CodeAuthLocked, lockedResp.StatusCode, string(lockedBytes))
	}
}

func TestManagerLifecycleAndApprovalCode(t *testing.T) {
	clk := newFakeClock()
	dir := t.TempDir()
	mgr, err := NewManager(HostConfig{
		DataDir:             dir,
		ListenAddr:          "127.0.0.1:0",
		HubName:             "Desktop Hub",
		WebEnabled:          false,
		TLSSelfSigned:       true,
		RequirePairApproval: true,
	}, clk.Now,
		WithManagerStoreOptions(WithKDFParams(testKDFParams())),
		WithManagerHandlerOptions(HandlerOptions{RequirePairApproval: true}),
	)
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if _, err := mgr.SetPassword(context.Background(), "desktop-secret", false); err != nil {
		t.Fatalf("SetPassword: %v", err)
	}
	if err := mgr.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer mgr.Stop(context.Background())

	st, err := mgr.Status(context.Background())
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if !st.Running || !st.Initialized || !st.PairingRequired || !strings.HasPrefix(st.CertFP, "sha256:") {
		t.Fatalf("unexpected manager status: %+v", st)
	}
	info, err := mgr.PairingInfo(context.Background())
	if err != nil {
		t.Fatalf("PairingInfo: %v", err)
	}
	if len(info.PairCode) != 6 || info.QRSVG == "" || info.QRASCII == "" {
		t.Fatalf("unexpected pairing info: %+v", info)
	}
	if !mgr.HubHandler().Approval().Verify(info.PairCode) {
		t.Fatal("expected valid 6-digit pair code to verify")
	}
	if mgr.HubHandler().Approval().Verify("000000") && info.PairCode != "000000" {
		t.Fatal("expected wrong 6-digit pair code to fail")
	}

	if err := mgr.SetWebEnabled(context.Background(), true); err != nil {
		t.Fatalf("SetWebEnabled: %v", err)
	}
	st2, err := mgr.Status(context.Background())
	if err != nil || !st2.WebEnabled {
		t.Fatalf("expected WebEnabled=true, got %+v err=%v", st2, err)
	}
}

func TestDeviceRevokedSSEOnlyTargetsRevokedDevice(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	defer st.Close()
	meta, err := st.InitVault(context.Background(), "TestHub", "pass-sse-isolate-2026!", false, true, false)
	if err != nil {
		t.Fatal(err)
	}
	authKey, _, err := DeriveFromPassword("pass-sse-isolate-2026!", meta.KDFSalt, meta.KDFParams)
	if err != nil {
		t.Fatal(err)
	}
	authProof := base64.RawURLEncoding.EncodeToString(authKey)

	broker := NewEventBroker()
	defer broker.Close()
	h, err := NewHandler(st, broker, clk.Now, HandlerOptions{})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()

	pair := func(name string) PairResponse {
		b, _ := json.Marshal(PairRequest{AuthProof: authProof, DeviceName: name, Platform: "web"})
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/vault/pair", bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil || resp.StatusCode != http.StatusOK {
			t.Fatalf("pair %s failed: err=%v resp=%v", name, err, resp)
		}
		defer resp.Body.Close()
		var out PairResponse
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return out
	}
	devA := pair("Device-A")
	devB := pair("Device-B")

	sseCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	reqA, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+"/v1/sync/events?profile_id=default", nil)
	reqA.Header.Set("Authorization", "Bearer "+devA.AccessToken)
	respA, err := http.DefaultClient.Do(reqA)
	if err != nil || respA.StatusCode != http.StatusOK {
		t.Fatalf("SSE A failed: %v", err)
	}
	defer respA.Body.Close()

	eventsA := make(chan string, 8)
	go func() {
		sc := bufio.NewScanner(respA.Body)
		for sc.Scan() {
			line := sc.Text()
			if strings.HasPrefix(line, "event:") {
				eventsA <- line
			}
		}
		close(eventsA)
	}()

	// Revoke Device B -> Device A MUST NOT receive device_revoked and MUST stay connected.
	revReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/devices/"+devB.DeviceID+"/revoke", nil)
	revReq.Header.Set("Authorization", "Bearer "+devA.AccessToken)
	revResp, err := http.DefaultClient.Do(revReq)
	if err != nil || revResp.StatusCode != http.StatusOK {
		t.Fatalf("revoke B failed: %v", err)
	}
	revResp.Body.Close()

	select {
	case ev, ok := <-eventsA:
		if !ok {
			t.Fatal("Device A SSE stream unexpectedly closed when Device B was revoked")
		}
		if strings.Contains(ev, "device_revoked") {
			t.Fatalf("Device A unexpectedly received %q when Device B was revoked", ev)
		}
	case <-time.After(150 * time.Millisecond):
		// Good: Device A stayed open and received no revocation event.
	}
}
