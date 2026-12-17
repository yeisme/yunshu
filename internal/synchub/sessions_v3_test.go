package synchub

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSessionsListRevokeAndRevokeOthers(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := st.InitVault(context.Background(), "Sessions Hub", "sessions-secret!", false, true, false); err != nil {
		t.Fatal(err)
	}

	// Create 3 sessions across different auth_methods & network zones.
	s1, _, err := st.RegisterDeviceAndSessionWithMeta(context.Background(), RegisterSessionOptions{
		DeviceName: "Owner MacBook", Platform: "macos", ClientDeviceID: "mac-1",
		ClientIP: "127.0.0.1", UserAgent: "YunshuDesktop/3.0", AuthMethod: "proof",
	})
	if err != nil {
		t.Fatal(err)
	}
	clk.Advance(time.Second)
	s2, _, err := st.RegisterDeviceAndSessionWithMeta(context.Background(), RegisterSessionOptions{
		DeviceName: "iPad Safari", Platform: "web", ClientDeviceID: "ipad-2",
		ClientIP: "100.88.12.5", UserAgent: "Safari/18", AuthMethod: "device_approve",
	})
	if err != nil {
		t.Fatal(err)
	}
	clk.Advance(time.Second)
	s3, _, err := st.RegisterDeviceAndSessionWithMeta(context.Background(), RegisterSessionOptions{
		DeviceName: "Work Browser", Platform: "web", ClientDeviceID: "work-3",
		ClientIP: "203.0.113.10", UserAgent: "Chrome/130", AuthMethod: "passkey",
	})
	if err != nil {
		t.Fatal(err)
	}

	broker := NewEventBroker()
	defer broker.Close()
	h, err := NewHandler(st, broker, clk.Now, HandlerOptions{KeepAliveInterval: 50 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	client := srv.Client()

	doReq := func(method, path, token string) *http.Response {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	// 1. GET /v1/sessions as s1: verify all 3 sessions, metadata, and current flag.
	listResp := doReq(http.MethodGet, "/v1/sessions", s1.AccessToken)
	var listed ListSessionsResponse
	_ = json.NewDecoder(listResp.Body).Decode(&listed)
	listResp.Body.Close()
	if listResp.StatusCode != http.StatusOK || len(listed.Sessions) != 3 {
		t.Fatalf("GET /v1/sessions = %d %+v", listResp.StatusCode, listed)
	}
	byID := map[string]SessionRecord{}
	for _, rec := range listed.Sessions {
		byID[rec.SessionID] = rec
	}
	if !byID[s1.SessionID].Current || byID[s1.SessionID].NetworkZone != NetworkZoneLoopback || byID[s1.SessionID].AuthMethod != "proof" {
		t.Fatalf("unexpected s1 record: %+v", byID[s1.SessionID])
	}
	if byID[s2.SessionID].Current || byID[s2.SessionID].NetworkZone != NetworkZoneTailscale || byID[s2.SessionID].AuthMethod != "device_approve" {
		t.Fatalf("unexpected s2 record: %+v", byID[s2.SessionID])
	}
	if byID[s3.SessionID].Current || byID[s3.SessionID].NetworkZone != NetworkZonePublic || !byID[s3.SessionID].PasskeyUsed || byID[s3.SessionID].LastSeenAt == "" || byID[s3.SessionID].ExpiresAt == "" {
		t.Fatalf("unexpected s3 record: %+v", byID[s3.SessionID])
	}

	// Open SSE stream for s2 and s1 before revoking s2.
	sseCtx, cancelSSE := context.WithCancel(context.Background())
	defer cancelSSE()
	openSSE := func(tok string) (*http.Response, chan string) {
		req, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+"/v1/sync/events?profile_id=default", nil)
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := client.Do(req)
		if err != nil || resp.StatusCode != http.StatusOK {
			t.Fatalf("open SSE: err=%v resp=%v", err, resp)
		}
		ch := make(chan string, 16)
		go func() {
			sc := bufio.NewScanner(resp.Body)
			for sc.Scan() {
				line := sc.Text()
				if strings.HasPrefix(line, "event:") {
					ch <- line
				}
			}
			close(ch)
		}()
		return resp, ch
	}
	sse1Resp, sse1Ch := openSSE(s1.AccessToken)
	defer sse1Resp.Body.Close()
	sse2Resp, sse2Ch := openSSE(s2.AccessToken)
	defer sse2Resp.Body.Close()

	// 2. POST /v1/sessions/{s2}/revoke -> s2 gets device_revoked SSE & 401 YUNSHU_DEVICE_REVOKED; s1 stays connected!
	revResp := doReq(http.MethodPost, "/v1/sessions/"+s2.SessionID+"/revoke", s1.AccessToken)
	var revOut RevokeSessionResponse
	_ = json.NewDecoder(revResp.Body).Decode(&revOut)
	revResp.Body.Close()
	if revResp.StatusCode != http.StatusOK || !revOut.OK || revOut.SessionID != s2.SessionID || revOut.Status != "revoked" {
		t.Fatalf("revoke s2 = %d %+v", revResp.StatusCode, revOut)
	}

	gotS2Revoked := false
	deadline := time.After(2 * time.Second)
	for !gotS2Revoked {
		select {
		case line, ok := <-sse2Ch:
			if !ok {
				t.Fatal("s2 SSE closed without delivering device_revoked")
			}
			if strings.Contains(line, "event: device_revoked") {
				gotS2Revoked = true
			}
		case <-deadline:
			t.Fatal("timed out waiting for s2 device_revoked SSE")
		}
	}

	// s2 token MUST now return 401 YUNSHU_DEVICE_REVOKED.
	s2Check := doReq(http.MethodGet, "/v1/sessions", s2.AccessToken)
	s2CheckBytes, _ := io.ReadAll(s2Check.Body)
	s2Check.Body.Close()
	if s2Check.StatusCode != http.StatusUnauthorized || decodeErrResp(t, s2CheckBytes).Code != CodeDeviceRevoked {
		t.Fatalf("revoked s2 expected 401 %s, got %d %s", CodeDeviceRevoked, s2Check.StatusCode, string(s2CheckBytes))
	}

	// s1 SSE MUST NOT have received device_revoked.
	select {
	case line, ok := <-sse1Ch:
		if !ok {
			t.Fatal("s1 SSE unexpectedly closed")
		}
		if strings.Contains(line, "device_revoked") {
			t.Fatalf("s1 unexpectedly received %q", line)
		}
	case <-time.After(100 * time.Millisecond):
	}

	// 3. POST /v1/sessions/revoke-others -> revokes s3 (1 remaining other session), keeps s1 alive!
	revOthersResp := doReq(http.MethodPost, "/v1/sessions/revoke-others", s1.AccessToken)
	var revOthersOut RevokeOtherSessionsResponse
	_ = json.NewDecoder(revOthersResp.Body).Decode(&revOthersOut)
	revOthersResp.Body.Close()
	if revOthersResp.StatusCode != http.StatusOK || !revOthersOut.OK || revOthersOut.RevokedCount != 1 {
		t.Fatalf("revoke-others = %d %+v", revOthersResp.StatusCode, revOthersOut)
	}

	// s3 is now revoked, s1 is still active and is the only session in GET /v1/sessions.
	s3Check := doReq(http.MethodGet, "/v1/sessions", s3.AccessToken)
	s3Check.Body.Close()
	if s3Check.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected s3 revoked 401, got %d", s3Check.StatusCode)
	}

	listAfter := doReq(http.MethodGet, "/v1/sessions", s1.AccessToken)
	var afterOut ListSessionsResponse
	_ = json.NewDecoder(listAfter.Body).Decode(&afterOut)
	listAfter.Body.Close()
	if listAfter.StatusCode != http.StatusOK || len(afterOut.Sessions) != 1 || afterOut.Sessions[0].SessionID != s1.SessionID {
		t.Fatalf("expected only s1 active after revoke-others, got %+v", afterOut)
	}

	// 4. Negative: unknown session -> 404; path traversal -> 400; non-device_session -> 401.
	notFound := doReq(http.MethodPost, "/v1/sessions/ses_does_not_exist/revoke", s1.AccessToken)
	notFound.Body.Close()
	if notFound.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown session revoke = %d, want 404", notFound.StatusCode)
	}

	trav := doReq(http.MethodPost, "/v1/sessions/..%2Fadmin/revoke", s1.AccessToken)
	trav.Body.Close()
	if trav.StatusCode != http.StatusBadRequest {
		t.Fatalf("path traversal revoke = %d, want 400", trav.StatusCode)
	}

	nonSess := doReq(http.MethodGet, "/v1/sessions", "ys_mcp_notadevicesession1234567890123456789")
	nonSess.Body.Close()
	if nonSess.StatusCode != http.StatusUnauthorized {
		t.Fatalf("agent_key on /v1/sessions = %d, want 401", nonSess.StatusCode)
	}
}

func TestCookieSameSiteLaxCSRFAndCORSAllowlist(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	meta, err := st.InitVault(context.Background(), "CORS Hub", "cors-test-pass!", false, true, false)
	if err != nil {
		t.Fatal(err)
	}
	authKey, _, _ := DeriveFromPassword("cors-test-pass!", meta.KDFSalt, meta.KDFParams)
	authProof := base64.RawURLEncoding.EncodeToString(authKey)

	h, err := NewHandler(st, NewEventBroker(), clk.Now, HandlerOptions{
		AllowedOrigins: []string{"https://app.yunshu.test", "*", "https://pwa.yunshu.test:8443"},
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	client := srv.Client()

	// 1. CORS preflight for allowed origin -> 204 with exact Origin reflected & Allow-Credentials=true.
	optOK, _ := http.NewRequest(http.MethodOptions, srv.URL+"/v1/sessions", nil)
	optOK.Header.Set("Origin", "https://app.yunshu.test")
	respOK, err := client.Do(optOK)
	if err != nil {
		t.Fatal(err)
	}
	respOK.Body.Close()
	if respOK.StatusCode != http.StatusNoContent ||
		respOK.Header.Get("Access-Control-Allow-Origin") != "https://app.yunshu.test" ||
		respOK.Header.Get("Access-Control-Allow-Credentials") != "true" {
		t.Fatalf("allowed CORS preflight failed: status=%d headers=%v", respOK.StatusCode, respOK.Header)
	}

	// 2. CORS preflight for disallowed origin -> 403 and NEVER reflects "*" or evil origin.
	optBad, _ := http.NewRequest(http.MethodOptions, srv.URL+"/v1/sessions", nil)
	optBad.Header.Set("Origin", "https://evil.attacker.test")
	respBad, err := client.Do(optBad)
	if err != nil {
		t.Fatal(err)
	}
	respBad.Body.Close()
	if respBad.StatusCode != http.StatusForbidden || respBad.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("disallowed CORS preflight must fail 403 without ACAO, got status=%d headers=%v", respBad.StatusCode, respBad.Header)
	}

	// 3. Pair with set_cookie=true + X-Forwarded-Proto=https -> verify SameSite=Lax, HttpOnly, Secure.
	pairBody, _ := json.Marshal(PairRequest{
		AuthProof:  authProof,
		DeviceName: "CORS Browser",
		Platform:   "web",
		SetCookie:  true,
	})
	pReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/vault/pair", bytes.NewReader(pairBody))
	pReq.Header.Set("Content-Type", "application/json")
	pReq.Header.Set("X-Forwarded-Proto", "https")
	pReq.Header.Set("Origin", "https://pwa.yunshu.test:8443")
	pResp, err := client.Do(pReq)
	if err != nil {
		t.Fatal(err)
	}
	cookies := pResp.Cookies()
	pResp.Body.Close()
	if pResp.StatusCode != http.StatusOK {
		t.Fatalf("pair = %d", pResp.StatusCode)
	}
	var sesCookie *http.Cookie
	for _, c := range cookies {
		if c.Name == SessionCookieName {
			sesCookie = c
		}
	}
	if sesCookie == nil || !sesCookie.HttpOnly || !sesCookie.Secure || sesCookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("expected HttpOnly Secure SameSite=Lax session cookie, got %+v", sesCookie)
	}

	// 4. Cookie-authenticated GET /v1/sessions succeeds without CSRF header.
	getReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/v1/sessions", nil)
	getReq.AddCookie(sesCookie)
	getResp, err := client.Do(getReq)
	if err != nil {
		t.Fatal(err)
	}
	getResp.Body.Close()
	if getResp.StatusCode != http.StatusOK {
		t.Fatalf("cookie GET /v1/sessions = %d, want 200", getResp.StatusCode)
	}

	// 5. Cookie-authenticated mutation WITHOUT X-Yunshu-CSRF: 1 MUST fail 403!
	mutNoCSRF, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/sessions/revoke-others", nil)
	mutNoCSRF.AddCookie(sesCookie)
	noCSRFResp, err := client.Do(mutNoCSRF)
	if err != nil {
		t.Fatal(err)
	}
	noCSRFResp.Body.Close()
	if noCSRFResp.StatusCode != http.StatusForbidden {
		t.Fatalf("cookie POST without CSRF expected 403, got %d", noCSRFResp.StatusCode)
	}

	// 6. Cookie-authenticated mutation WITH X-Yunshu-CSRF: 1 succeeds 200!
	mutWithCSRF, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/sessions/revoke-others", nil)
	mutWithCSRF.AddCookie(sesCookie)
	mutWithCSRF.Header.Set(CSRFHeaderName, "1")
	withCSRFResp, err := client.Do(mutWithCSRF)
	if err != nil {
		t.Fatal(err)
	}
	withCSRFResp.Body.Close()
	if withCSRFResp.StatusCode != http.StatusOK {
		t.Fatalf("cookie POST with CSRF expected 200, got %d", withCSRFResp.StatusCode)
	}
}
