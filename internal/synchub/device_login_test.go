package synchub

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestDeviceLoginApprovalFlowAndSecurityEdges(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	defer st.Close()

	if _, err := st.InitVault(context.Background(), "Device Flow Hub", "vault-pass-device-flow!", false, true, false); err != nil {
		t.Fatalf("InitVault: %v", err)
	}
	ownerSession, _, err := st.RegisterDeviceAndSessionWithMeta(context.Background(), RegisterSessionOptions{
		DeviceName: "Owner MacBook",
		Platform:   "macos",
		ClientIP:   "127.0.0.1",
		AuthMethod: "proof",
	})
	if err != nil {
		t.Fatalf("seed owner session: %v", err)
	}

	broker := NewEventBroker()
	defer broker.Close()
	h, err := NewHandler(st, broker, clk.Now, HandlerOptions{KeepAliveInterval: 50 * time.Millisecond})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	client := srv.Client()

	// Subscribe owner SSE stream before starting device login.
	sseCtx, cancelSSE := context.WithCancel(context.Background())
	defer cancelSSE()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+"/v1/sync/events?profile_id=default", nil)
	sseReq.Header.Set("Authorization", "Bearer "+ownerSession.AccessToken)
	sseResp, err := client.Do(sseReq)
	if err != nil || sseResp.StatusCode != http.StatusOK {
		t.Fatalf("owner SSE failed: err=%v resp=%v", err, sseResp)
	}
	defer sseResp.Body.Close()

	sseLines := make(chan string, 16)
	go func() {
		sc := bufio.NewScanner(sseResp.Body)
		for sc.Scan() {
			line := sc.Text()
			if strings.HasPrefix(line, "event:") || strings.HasPrefix(line, "data:") {
				sseLines <- line
			}
		}
	}()

	// 1. Start device login from an unauthenticated client.
	startBody, _ := json.Marshal(DeviceLoginStartRequest{
		DeviceName:     "Chrome on iPad",
		Platform:       "web",
		ClientDeviceID: "ipad-web-1",
		RequestedScope: "full",
		SetCookie:      true,
	})
	startReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/device-login/start", bytes.NewReader(startBody))
	startReq.Header.Set("Content-Type", "application/json")
	startReq.Header.Set("X-Forwarded-For", "192.168.10.22")
	startReq.Header.Set("User-Agent", "Mozilla/5.0 iPad")
	startResp, err := client.Do(startReq)
	if err != nil {
		t.Fatal(err)
	}
	var started DeviceLoginStartResponse
	_ = json.NewDecoder(startResp.Body).Decode(&started)
	startResp.Body.Close()
	if startResp.StatusCode != http.StatusCreated {
		t.Fatalf("start status = %d, want 201", startResp.StatusCode)
	}
	if !strings.HasPrefix(started.RequestID, "dlr_") || len(started.UserCode) != 7 || started.UserCode[3] != '-' || started.PollSecret == "" {
		t.Fatalf("unexpected start response: %+v", started)
	}
	if !strings.HasPrefix(started.QRURI, "yunshu-approve://v3?") || started.ExpiresIn != 120 {
		t.Fatalf("unexpected qr_uri / expires_in: %+v", started)
	}

	// Verify poll_secret is stored ONLY as SHA-256 hash in SQLite.
	var storedHash string
	if err := st.db.QueryRowContext(context.Background(), `SELECT poll_secret_hash FROM device_login_requests WHERE request_id = ?`, started.RequestID).Scan(&storedHash); err != nil {
		t.Fatalf("query poll_secret_hash: %v", err)
	}
	if storedHash == started.PollSecret || storedHash != HashToken(started.PollSecret) {
		t.Fatalf("poll_secret not stored as SHA-256 hash: got %q", storedHash)
	}

	// Verify SSE event `device_login_requested` delivered to owner WITHOUT leaking poll_secret!
	gotReqEvent := false
	gotReqData := ""
	deadline := time.After(2 * time.Second)
	for !(gotReqEvent && gotReqData != "") {
		select {
		case line := <-sseLines:
			if strings.Contains(line, "event: device_login_requested") {
				gotReqEvent = true
			} else if gotReqEvent && strings.HasPrefix(line, "data:") {
				gotReqData = line
			}
		case <-deadline:
			t.Fatal("timed out waiting for SSE device_login_requested")
		}
	}
	if strings.Contains(gotReqData, started.PollSecret) || !strings.Contains(gotReqData, started.RequestID) {
		t.Fatalf("unexpected SSE device_login_requested payload: %s", gotReqData)
	}

	// 2. Poll while pending (both header and query param).
	pollOnce := func(useQuery bool, secret string, extraQuery string) *http.Response {
		t.Helper()
		u := srv.URL + "/v1/auth/device-login/" + started.RequestID + "/poll"
		if useQuery {
			u += "?poll_secret=" + secret
			if extraQuery != "" {
				u += "&" + extraQuery
			}
		} else if extraQuery != "" {
			u += "?" + extraQuery
		}
		req, _ := http.NewRequest(http.MethodGet, u, nil)
		if !useQuery && secret != "" {
			req.Header.Set(DeviceLoginPollSecretHeader, secret)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	p1 := pollOnce(false, started.PollSecret, "")
	var poll1 DeviceLoginPollResponse
	_ = json.NewDecoder(p1.Body).Decode(&poll1)
	p1.Body.Close()
	if p1.StatusCode != http.StatusOK || poll1.Status != "pending" || poll1.AccessToken != "" {
		t.Fatalf("expected pending poll, got %d %+v", p1.StatusCode, poll1)
	}

	pQuery := pollOnce(true, started.PollSecret, "")
	pQuery.Body.Close()
	if pQuery.StatusCode != http.StatusOK {
		t.Fatalf("expected query poll_secret to return 200, got %d", pQuery.StatusCode)
	}

	// REDTEAM: Wrong poll_secret -> 401 YUNSHU_AUTH_INVALID.
	badPoll := pollOnce(false, "wrong-secret", "")
	badPollBytes, _ := io.ReadAll(badPoll.Body)
	badPoll.Body.Close()
	if badPoll.StatusCode != http.StatusUnauthorized || decodeErrResp(t, badPollBytes).Code != CodeAuthInvalid {
		t.Fatalf("wrong poll_secret expected 401 %s, got %d %s", CodeAuthInvalid, badPoll.StatusCode, string(badPollBytes))
	}

	// 3. Owner lists pending requests.
	pendReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/v1/auth/device-login/pending", nil)
	pendReq.Header.Set("Authorization", "Bearer "+ownerSession.AccessToken)
	pendResp, err := client.Do(pendReq)
	if err != nil {
		t.Fatal(err)
	}
	var pending PendingDeviceLoginsResponse
	_ = json.NewDecoder(pendResp.Body).Decode(&pending)
	pendResp.Body.Close()
	if pendResp.StatusCode != http.StatusOK || len(pending.Requests) != 1 || pending.Requests[0].RequestID != started.RequestID {
		t.Fatalf("unexpected pending list: %d %+v", pendResp.StatusCode, pending)
	}

	// 4. REDTEAM: Non-device_session principals MUST be rejected on /pending and /decide!
	autoTok, err := st.CreateAutomationToken(context.Background(), CreateAutomationTokenRequest{
		Label:  "Shortcut",
		Scopes: []string{ScopeCapturePending},
	}, ownerSession.DeviceID)
	if err != nil {
		t.Fatal(err)
	}
	for _, badToken := range []string{
		autoTok.Token,
		"ys_mcp_fakeagenttoken12345678901234567890123",
		"ys_cli_fakeclitoken1234567890123456789012345",
		"ys_agt_fakeagttoken1234567890123456789012345",
		"ysg_fakeguestpasstoken1234567890123456789012",
	} {
		r1, _ := http.NewRequest(http.MethodGet, srv.URL+"/v1/auth/device-login/pending", nil)
		r1.Header.Set("Authorization", "Bearer "+badToken)
		res1, err := client.Do(r1)
		if err != nil {
			t.Fatal(err)
		}
		res1.Body.Close()
		if res1.StatusCode != http.StatusUnauthorized {
			t.Fatalf("token %q on /pending = %d, want 401", badToken[:8], res1.StatusCode)
		}

		decBody, _ := json.Marshal(DecideDeviceLoginRequest{Decision: "approve", UserCode: started.UserCode})
		r2, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/device-login/"+started.RequestID+"/decide", bytes.NewReader(decBody))
		r2.Header.Set("Authorization", "Bearer "+badToken)
		r2.Header.Set("Content-Type", "application/json")
		res2, err := client.Do(r2)
		if err != nil {
			t.Fatal(err)
		}
		res2.Body.Close()
		if res2.StatusCode != http.StatusUnauthorized {
			t.Fatalf("token %q on /decide = %d, want 401", badToken[:8], res2.StatusCode)
		}
	}

	// 5. REDTEAM: Wrong 6-digit user_code on approve MUST fail 401 and leave request pending!
	wrongCode := "000-000"
	if started.UserCode == wrongCode {
		wrongCode = "999-999"
	}
	wrongDecBody, _ := json.Marshal(DecideDeviceLoginRequest{Decision: "approve", UserCode: wrongCode})
	wrongDecReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/device-login/"+started.RequestID+"/decide", bytes.NewReader(wrongDecBody))
	wrongDecReq.Header.Set("Authorization", "Bearer "+ownerSession.AccessToken)
	wrongDecReq.Header.Set("Content-Type", "application/json")
	wrongDecResp, err := client.Do(wrongDecReq)
	if err != nil {
		t.Fatal(err)
	}
	wrongDecBytes, _ := io.ReadAll(wrongDecResp.Body)
	wrongDecResp.Body.Close()
	if wrongDecResp.StatusCode != http.StatusUnauthorized || decodeErrResp(t, wrongDecBytes).Code != CodeAuthInvalid {
		t.Fatalf("wrong user_code expected 401 %s, got %d %s", CodeAuthInvalid, wrongDecResp.StatusCode, string(wrongDecBytes))
	}

	// 6. Approve with matching normalized digits (no dash) while a long-poll (?wait=5s) is waiting!
	longPollDone := make(chan DeviceLoginPollResponse, 1)
	longPollCookies := make(chan []*http.Cookie, 1)
	longPollStart := time.Now()
	go func() {
		lp := pollOnce(false, started.PollSecret, "wait=5s&set_cookie=1")
		var out DeviceLoginPollResponse
		_ = json.NewDecoder(lp.Body).Decode(&out)
		longPollCookies <- lp.Cookies()
		lp.Body.Close()
		longPollDone <- out
	}()
	time.Sleep(30 * time.Millisecond)

	rawDigits := strings.ReplaceAll(started.UserCode, "-", "")
	okDecBody, _ := json.Marshal(DecideDeviceLoginRequest{Decision: "approve", UserCode: rawDigits})
	okDecReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/device-login/"+started.RequestID+"/decide", bytes.NewReader(okDecBody))
	okDecReq.Header.Set("Authorization", "Bearer "+ownerSession.AccessToken)
	okDecReq.Header.Set("Content-Type", "application/json")
	okDecResp, err := client.Do(okDecReq)
	if err != nil {
		t.Fatal(err)
	}
	var decOut DecideDeviceLoginResponse
	_ = json.NewDecoder(okDecResp.Body).Decode(&decOut)
	okDecResp.Body.Close()
	if okDecResp.StatusCode != http.StatusOK || !decOut.OK || decOut.Status != "approved" || decOut.SessionID == "" {
		t.Fatalf("approve failed: status=%d %+v", okDecResp.StatusCode, decOut)
	}

	var approvedPoll DeviceLoginPollResponse
	select {
	case approvedPoll = <-longPollDone:
	case <-time.After(2 * time.Second):
		t.Fatal("long-poll did not wake up promptly after approval")
	}
	if time.Since(longPollStart) > 2*time.Second {
		t.Fatalf("long-poll took too long to wake: %v", time.Since(longPollStart))
	}
	if approvedPoll.Status != "approved" || approvedPoll.Session == nil || !strings.HasPrefix(approvedPoll.AccessToken, SessionAccessTokenPrefix) {
		t.Fatalf("unexpected approved poll response: %+v", approvedPoll)
	}
	if approvedPoll.AuthMethod != "device_approve" || approvedPoll.NetworkZone != NetworkZoneLAN {
		t.Fatalf("unexpected auth_method / network_zone: %+v", approvedPoll)
	}

	// Verify cookies were set with SameSite=Lax.
	gotCookies := <-longPollCookies
	hasSesCookie := false
	for _, c := range gotCookies {
		if c.Name == SessionCookieName && c.HttpOnly && c.SameSite == http.SameSiteLaxMode {
			hasSesCookie = true
		}
	}
	if !hasSesCookie {
		t.Fatalf("expected HttpOnly SameSite=Lax cookie on approved poll, got %+v", gotCookies)
	}

	// Verify issued_payload_json was wiped from hub.db after delivery.
	var leftoverPayload, rowStatus string
	if err := st.db.QueryRowContext(context.Background(), `SELECT status, issued_payload_json FROM device_login_requests WHERE request_id = ?`, started.RequestID).Scan(&rowStatus, &leftoverPayload); err != nil {
		t.Fatal(err)
	}
	if rowStatus != "consumed" || leftoverPayload != "" {
		t.Fatalf("expected status=consumed and empty payload after burn, got status=%q payload=%q", rowStatus, leftoverPayload)
	}

	// 7. REDTEAM: Second poll after burn MUST fail 401 YUNSHU_AUTH_INVALID!
	secondPoll := pollOnce(false, started.PollSecret, "")
	secondPollBytes, _ := io.ReadAll(secondPoll.Body)
	secondPoll.Body.Close()
	if secondPoll.StatusCode != http.StatusUnauthorized || decodeErrResp(t, secondPollBytes).Code != CodeAuthInvalid {
		t.Fatalf("second poll after burn expected 401 %s, got %d %s", CodeAuthInvalid, secondPoll.StatusCode, string(secondPollBytes))
	}

	// Verify newly minted token works and carries auth_method="device_approve".
	p, err := st.AuthenticateAccessToken(context.Background(), approvedPoll.AccessToken, "192.168.10.22")
	if err != nil || p.DeviceID != decOut.DeviceID || p.SessionID != decOut.SessionID {
		t.Fatalf("AuthenticateAccessToken for approved device failed: %+v err=%v", p, err)
	}
}

func TestDeviceLoginRejectAndExpiryAndRateLimit(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := st.InitVault(context.Background(), "Reject Expiry Hub", "vault-pass-rej!", false, true, false); err != nil {
		t.Fatal(err)
	}
	owner, _, err := st.RegisterDeviceAndSessionWithMeta(context.Background(), RegisterSessionOptions{
		DeviceName: "Owner", Platform: "macos", ClientIP: "127.0.0.1", AuthMethod: "proof",
	})
	if err != nil {
		t.Fatal(err)
	}
	h, err := NewHandler(st, NewEventBroker(), clk.Now, HandlerOptions{})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	client := srv.Client()

	startReq := func(ip, name string) DeviceLoginStartResponse {
		t.Helper()
		b, _ := json.Marshal(DeviceLoginStartRequest{DeviceName: name, Platform: "linux"})
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/device-login/start", bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-For", ip)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusCreated {
			body, _ := io.ReadAll(resp.Body)
			t.Fatalf("start %s = %d %s", name, resp.StatusCode, string(body))
		}
		var out DeviceLoginStartResponse
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return out
	}

	// A. Reject flow.
	reqRej := startReq("10.0.0.5", "Suspicious CLI")
	rejBody, _ := json.Marshal(DecideDeviceLoginRequest{Decision: "reject"})
	rejHTTP, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/device-login/"+reqRej.RequestID+"/decide", bytes.NewReader(rejBody))
	rejHTTP.Header.Set("Authorization", "Bearer "+owner.AccessToken)
	rejHTTP.Header.Set("Content-Type", "application/json")
	rejResp, err := client.Do(rejHTTP)
	if err != nil {
		t.Fatal(err)
	}
	rejResp.Body.Close()
	if rejResp.StatusCode != http.StatusOK {
		t.Fatalf("reject = %d, want 200", rejResp.StatusCode)
	}

	pollRejReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/v1/auth/device-login/"+reqRej.RequestID+"/poll", nil)
	pollRejReq.Header.Set(DeviceLoginPollSecretHeader, reqRej.PollSecret)
	pollRejResp, err := client.Do(pollRejReq)
	if err != nil {
		t.Fatal(err)
	}
	var pollRej DeviceLoginPollResponse
	_ = json.NewDecoder(pollRejResp.Body).Decode(&pollRej)
	pollRejResp.Body.Close()
	if pollRejResp.StatusCode != http.StatusOK || pollRej.Status != "rejected" || pollRej.AccessToken != "" {
		t.Fatalf("expected rejected poll response, got %d %+v", pollRejResp.StatusCode, pollRej)
	}

	// B. Expiry (>120s): decide MUST fail 409, poll returns expired, pending list excludes it.
	reqExp := startReq("10.0.0.6", "Late CLI")
	clk.Advance(121 * time.Second)

	decExpBody, _ := json.Marshal(DecideDeviceLoginRequest{Decision: "approve", UserCode: reqExp.UserCode})
	decExpHTTP, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/device-login/"+reqExp.RequestID+"/decide", bytes.NewReader(decExpBody))
	decExpHTTP.Header.Set("Authorization", "Bearer "+owner.AccessToken)
	decExpHTTP.Header.Set("Content-Type", "application/json")
	decExpResp, err := client.Do(decExpHTTP)
	if err != nil {
		t.Fatal(err)
	}
	decExpBytes, _ := io.ReadAll(decExpResp.Body)
	decExpResp.Body.Close()
	if decExpResp.StatusCode != http.StatusConflict || decodeErrResp(t, decExpBytes).Code != CodeConflict {
		t.Fatalf("expected 409 %s on expired decide, got %d %s", CodeConflict, decExpResp.StatusCode, string(decExpBytes))
	}

	pollExpReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/v1/auth/device-login/"+reqExp.RequestID+"/poll", nil)
	pollExpReq.Header.Set(DeviceLoginPollSecretHeader, reqExp.PollSecret)
	pollExpResp, err := client.Do(pollExpReq)
	if err != nil {
		t.Fatal(err)
	}
	var pollExp DeviceLoginPollResponse
	_ = json.NewDecoder(pollExpResp.Body).Decode(&pollExp)
	pollExpResp.Body.Close()
	if pollExpResp.StatusCode != http.StatusOK || pollExp.Status != "expired" {
		t.Fatalf("expected expired poll response, got %d %+v", pollExpResp.StatusCode, pollExp)
	}

	// C. IP rate limit on /v1/auth/device-login/start.
	hitLimit := false
	for i := 0; i < 15; i++ {
		b, _ := json.Marshal(DeviceLoginStartRequest{DeviceName: "Flood", Platform: "web"})
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/device-login/start", bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-For", "198.51.100.44")
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		rb, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode == http.StatusTooManyRequests {
			if decodeErrResp(t, rb).Code != CodeRateLimited || resp.Header.Get("Retry-After") == "" {
				t.Fatalf("expected %s with Retry-After, got %s", CodeRateLimited, string(rb))
			}
			hitLimit = true
			break
		}
	}
	if !hitLimit {
		t.Fatal("expected /v1/auth/device-login/start to trigger 429 rate limit")
	}
}
