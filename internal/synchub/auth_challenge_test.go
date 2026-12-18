package synchub

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCrossLanguageGoldenVectorsParity(t *testing.T) {
	// Identical to GO_GOLDEN_VECTORS in web/src/lib/remote-auth.test.ts.
	vectors := []struct {
		name       string
		password   string
		saltB64Url string
		params     KDFParams
		hubID      string
		nonce      string
		authKeyHex string
		kekHex     string
		proofHex   string
		proofB64   string
	}{
		{
			name:       "fast_single_lane",
			password:   "hunter2-strong-pass",
			saltB64Url: "MDEyMzQ1Njc4OWFiY2RlZg",
			params:     KDFParams{MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32},
			hubID:      "hub_test_golden_01",
			nonce:      "nonce-abc-123-xyz-789",
			authKeyHex: "690093b6d69330bad18ede5e6e94b3f7a0962ba8605bc538420d16dbe4915d8a",
			kekHex:     "656c90c43331063f67c92169b696a8827b16fb275f279a68ac49294fdbd93907",
			proofHex:   "f877e97b1ad6ab2de64d70b4f087f2cac5592d28bce790194b5c595bdf23431f",
			proofB64:   "-HfpexrWqy3mTXC08IfyysVZLSi855AZS1xZW98jQx8",
		},
		{
			name:       "unicode_multi_lane",
			password:   "云枢-账本口令@2026!αβ",
			saltB64Url: "EBESExQVFhcYGRobHB0eHw",
			params:     KDFParams{MemoryKiB: 256, Iterations: 3, Parallelism: 4, KeyLen: 32},
			hubID:      "hub_cn_utf8_02",
			nonce:      "n_unicode_999",
			authKeyHex: "9b7c65fc53272cdb38ae67f32d76803ba4fc5ad2fe2518459c8c4b03704b4dea",
			kekHex:     "991b64049075da3405ca65436df0edd1d3957864d012c98141f6f701cc4279ab",
			proofHex:   "28b5ffbc9860a48c3239463aea34a57fa44059e322bff063acfd10f3ccd1f7ca",
			proofB64:   "KLX_vJhgpIwyOUY66jSlf6RAWeMiv_BjrP0Q88zR98o",
		},
		{
			name:       "odd_parallelism_p3",
			password:   "correct-horse-battery-staple",
			saltB64Url: "eXVuc2h1LXNhbHQtMjQtYnl0ZXMteHl6",
			params:     KDFParams{MemoryKiB: 96, Iterations: 2, Parallelism: 3, KeyLen: 32},
			hubID:      "hub_p3_03",
			nonce:      "nonce-p3-xyz",
			authKeyHex: "209d1731740154e35e997a873bff798973b671d784a4cc1000b371f41e489172",
			kekHex:     "a1003aea4384a3e370b0999503a40a26116b89d87af7a1d91dc07697e6b08ced",
			proofHex:   "85dd0b5cb01dd452352b327b9cb54158ee4633b1d01da9d3000eb91244178b28",
			proofB64:   "hd0LXLAd1FI1KzJ7nLVBWO5GM7HQHanTAA65EkQXiyg",
		},
	}

	for _, v := range vectors {
		t.Run(v.name, func(t *testing.T) {
			salt, err := base64.RawURLEncoding.DecodeString(v.saltB64Url)
			if err != nil {
				t.Fatalf("decode salt: %v", err)
			}
			authKey, kek, err := DeriveFromPassword(v.password, salt, v.params)
			if err != nil {
				t.Fatalf("DeriveFromPassword: %v", err)
			}
			if got := hex.EncodeToString(authKey); got != v.authKeyHex {
				t.Fatalf("authKey hex = %s, want %s", got, v.authKeyHex)
			}
			if got := hex.EncodeToString(kek); got != v.kekHex {
				t.Fatalf("kek hex = %s, want %s", got, v.kekHex)
			}
			mac, err := ComputePairV3HMAC(authKey, v.hubID, v.nonce)
			if err != nil {
				t.Fatalf("ComputePairV3HMAC: %v", err)
			}
			if got := hex.EncodeToString(mac); got != v.proofHex {
				t.Fatalf("proof hex = %s, want %s", got, v.proofHex)
			}
			if got := base64.RawURLEncoding.EncodeToString(mac); got != v.proofB64 {
				t.Fatalf("proof b64 = %s, want %s", got, v.proofB64)
			}
			if !VerifyPairV3HMAC(authKey, v.hubID, v.nonce, v.proofB64) {
				t.Fatal("VerifyPairV3HMAC returned false for valid proof")
			}
			if VerifyPairV3HMAC(authKey, v.hubID, v.nonce+"x", v.proofB64) {
				t.Fatal("VerifyPairV3HMAC returned true for wrong nonce")
			}
		})
	}
}

func TestZeroPlaintextChallengeResponseAndReplayProtection(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	defer st.Close()

	password := "zero-plaintext-v3-pass!"
	meta, err := st.InitVault(context.Background(), "Challenge Hub", password, true, true, false)
	if err != nil {
		t.Fatalf("InitVault: %v", err)
	}

	broker := NewEventBroker()
	defer broker.Close()
	h, err := NewHandler(st, broker, clk.Now, HandlerOptions{
		CertFP:            "sha256:abc123",
		KeepAliveInterval: 50 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	client := srv.Client()

	// Helper to fetch challenge.
	getChallenge := func(ip string) AuthChallengeResponse {
		t.Helper()
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/challenge", strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		if ip != "" {
			req.Header.Set("X-Forwarded-For", ip)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("POST /v1/auth/challenge: %v", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			b, _ := io.ReadAll(resp.Body)
			t.Fatalf("POST /v1/auth/challenge = %d %s", resp.StatusCode, string(b))
		}
		var out AuthChallengeResponse
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatalf("decode challenge: %v", err)
		}
		return out
	}

	// 1. Issue challenge and check all contract fields.
	ch := getChallenge("192.168.1.50")
	if ch.ChallengeID == "" || ch.Nonce == "" || ch.HubID != meta.HubID || ch.KDFSalt == "" || ch.E2EEKDFSalt == "" {
		t.Fatalf("unexpected challenge response: %+v", ch)
	}
	if !ch.SeparateE2EE || !ch.AllowPasskey || !ch.AllowDeviceLogin || ch.ExpiresIn != 90 || ch.ExpiresAt == "" {
		t.Fatalf("unexpected challenge flags/ttl: %+v", ch)
	}

	// Derive zero-plaintext proof locally.
	salt, _ := base64.RawURLEncoding.DecodeString(ch.KDFSalt)
	authKey, _, err := DeriveFromPassword(password, salt, ch.KDFParams)
	if err != nil {
		t.Fatal(err)
	}
	authProofB64 := base64.RawURLEncoding.EncodeToString(authKey)
	macBytes, err := ComputePairV3HMAC(authKey, ch.HubID, ch.Nonce)
	if err != nil {
		t.Fatal(err)
	}
	proofHMAC := base64.RawURLEncoding.EncodeToString(macBytes)

	// 2. Pair first device with challenge-response HMAC + set_cookie=true (web_enabled=true).
	pairReq := PairRequestV3{
		AuthProof:     authProofB64,
		AuthProofHMAC: proofHMAC,
		ChallengeID:   ch.ChallengeID,
		Nonce:         ch.Nonce,
		DeviceName:    "Safari on Mac",
		Platform:      "web",
		SetCookie:     true,
	}
	body, _ := json.Marshal(pairReq)
	httpReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/vault/pair", bytes.NewReader(body))
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("X-Forwarded-For", "192.168.1.50")
	httpReq.Header.Set("User-Agent", "YunshuTest/3.0")
	pairResp, err := client.Do(httpReq)
	if err != nil {
		t.Fatal(err)
	}
	var paired PairResponse
	_ = json.NewDecoder(pairResp.Body).Decode(&paired)
	cookies := pairResp.Cookies()
	pairResp.Body.Close()
	if pairResp.StatusCode != http.StatusOK || !strings.HasPrefix(paired.AccessToken, SessionAccessTokenPrefix) {
		t.Fatalf("challenge-response pair failed: status=%d resp=%+v", pairResp.StatusCode, paired)
	}
	// Verify SameSite=Lax cookie hardening.
	var foundSessionCookie bool
	for _, c := range cookies {
		if c.Name == SessionCookieName {
			foundSessionCookie = true
			if !c.HttpOnly || c.SameSite != http.SameSiteLaxMode {
				t.Fatalf("expected HttpOnly SameSite=Lax cookie, got %+v", c)
			}
		}
	}
	if !foundSessionCookie {
		t.Fatal("expected yunshu_session cookie when set_cookie=true")
	}

	// Open SSE stream on paired device 1 to observe security_alert on new device pairing.
	sseCtx, cancelSSE := context.WithCancel(context.Background())
	defer cancelSSE()
	sseReq, _ := http.NewRequestWithContext(sseCtx, http.MethodGet, srv.URL+"/v1/sync/events?profile_id=default", nil)
	sseReq.Header.Set("Authorization", "Bearer "+paired.AccessToken)
	sseResp, err := client.Do(sseReq)
	if err != nil || sseResp.StatusCode != http.StatusOK {
		t.Fatalf("open SSE failed: err=%v resp=%v", err, sseResp)
	}
	defer sseResp.Body.Close()
	alertsCh := make(chan string, 8)
	go func() {
		sc := bufio.NewScanner(sseResp.Body)
		for sc.Scan() {
			line := sc.Text()
			if strings.HasPrefix(line, "event:") || strings.HasPrefix(line, "data:") {
				alertsCh <- line
			}
		}
	}()

	// 3. REDTEAM: Replaying the consumed challenge MUST return 401 YUNSHU_AUTH_INVALID!
	replayResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	replayBytes, _ := io.ReadAll(replayResp.Body)
	replayResp.Body.Close()
	if replayResp.StatusCode != http.StatusUnauthorized || decodeErrResp(t, replayBytes).Code != CodeAuthInvalid {
		t.Fatalf("replay must fail 401 %s, got %d %s", CodeAuthInvalid, replayResp.StatusCode, string(replayBytes))
	}

	// 4. REDTEAM: Expired challenge (>90s) MUST return 401 YUNSHU_AUTH_INVALID!
	chExp := getChallenge("100.64.10.2")
	clk.Advance(91 * time.Second)
	expMac, _ := ComputePairV3HMAC(authKey, chExp.HubID, chExp.Nonce)
	expBody, _ := json.Marshal(PairRequestV3{
		AuthProof:     authProofB64,
		AuthProofHMAC: base64.RawURLEncoding.EncodeToString(expMac),
		ChallengeID:   chExp.ChallengeID,
		Nonce:         chExp.Nonce,
		DeviceName:    "Expired Client",
		Platform:      "web",
	})
	expResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(expBody))
	if err != nil {
		t.Fatal(err)
	}
	expBytes, _ := io.ReadAll(expResp.Body)
	expResp.Body.Close()
	if expResp.StatusCode != http.StatusUnauthorized || decodeErrResp(t, expBytes).Code != CodeAuthInvalid {
		t.Fatalf("expired challenge must fail 401 %s, got %d %s", CodeAuthInvalid, expResp.StatusCode, string(expBytes))
	}

	// 5. REDTEAM: Tampered auth_proof_hmac MUST return 401 YUNSHU_AUTH_INVALID!
	chTamper := getChallenge("100.64.10.3")
	tamperMac, _ := ComputePairV3HMAC(authKey, chTamper.HubID, chTamper.Nonce)
	tamperMac[0] ^= 0xff
	tamperBody, _ := json.Marshal(PairRequestV3{
		AuthProof:     authProofB64,
		AuthProofHMAC: base64.RawURLEncoding.EncodeToString(tamperMac),
		ChallengeID:   chTamper.ChallengeID,
		Nonce:         chTamper.Nonce,
		DeviceName:    "Tampered Client",
		Platform:      "web",
	})
	tamperResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(tamperBody))
	if err != nil {
		t.Fatal(err)
	}
	tamperBytes, _ := io.ReadAll(tamperResp.Body)
	tamperResp.Body.Close()
	if tamperResp.StatusCode != http.StatusUnauthorized || decodeErrResp(t, tamperBytes).Code != CodeAuthInvalid {
		t.Fatalf("tampered hmac must fail 401 %s, got %d %s", CodeAuthInvalid, tamperResp.StatusCode, string(tamperBytes))
	}

	// 6. REDTEAM: auth_proof_hmac alone (without auth_proof) fails closed with 401.
	chOnlyHmac := getChallenge("100.64.10.4")
	onlyMac, _ := ComputePairV3HMAC(authKey, chOnlyHmac.HubID, chOnlyHmac.Nonce)
	onlyHmacBody, _ := json.Marshal(PairRequestV3{
		AuthProofHMAC: base64.RawURLEncoding.EncodeToString(onlyMac),
		ChallengeID:   chOnlyHmac.ChallengeID,
		Nonce:         chOnlyHmac.Nonce,
		DeviceName:    "HMAC Only",
		Platform:      "web",
	})
	onlyHmacResp, err := client.Post(srv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(onlyHmacBody))
	if err != nil {
		t.Fatal(err)
	}
	onlyHmacBytes, _ := io.ReadAll(onlyHmacResp.Body)
	onlyHmacResp.Body.Close()
	if onlyHmacResp.StatusCode != http.StatusUnauthorized || decodeErrResp(t, onlyHmacBytes).Code != CodeAuthInvalid {
		t.Fatalf("hmac-only without auth_proof must fail 401 %s, got %d %s", CodeAuthInvalid, onlyHmacResp.StatusCode, string(onlyHmacBytes))
	}

	// 7. Pair a second device with valid challenge-response -> verify security_alert SSE fires!
	ch2 := getChallenge("100.100.10.9")
	mac2, _ := ComputePairV3HMAC(authKey, ch2.HubID, ch2.Nonce)
	pair2Body, _ := json.Marshal(PairRequestV3{
		AuthProof:     authProofB64,
		AuthProofHMAC: base64.RawURLEncoding.EncodeToString(mac2),
		ChallengeID:   ch2.ChallengeID,
		Nonce:         ch2.Nonce,
		DeviceName:    "New Tailscale Laptop",
		Platform:      "macos",
	})
	req2, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/vault/pair", bytes.NewReader(pair2Body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("X-Forwarded-For", "100.100.10.9")
	req2.Header.Set("User-Agent", "yunshu-cli/3.0")
	resp2, err := client.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("second pair failed: %d", resp2.StatusCode)
	}

	gotAlert := false
	deadline := time.After(2 * time.Second)
	for !gotAlert {
		select {
		case line := <-alertsCh:
			if strings.Contains(line, "event: security_alert") {
				gotAlert = true
			}
		case <-deadline:
			t.Fatal("timed out waiting for SSE security_alert on new device pair")
		}
	}

	// 8. Rate limiting on /v1/auth/challenge -> 429 YUNSHU_RATE_LIMITED + Retry-After.
	rateLimited := false
	for i := 0; i < 15; i++ {
		rReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/v1/auth/challenge", nil)
		rReq.Header.Set("X-Forwarded-For", "203.0.113.77")
		rResp, err := client.Do(rReq)
		if err != nil {
			t.Fatal(err)
		}
		rb, _ := io.ReadAll(rResp.Body)
		rResp.Body.Close()
		if rResp.StatusCode == http.StatusTooManyRequests {
			if decodeErrResp(t, rb).Code != CodeRateLimited || rResp.Header.Get("Retry-After") == "" {
				t.Fatalf("expected %s with Retry-After, got %s header=%q", CodeRateLimited, string(rb), rResp.Header.Get("Retry-After"))
			}
			rateLimited = true
			break
		}
	}
	if !rateLimited {
		t.Fatal("expected /v1/auth/challenge to trigger 429 rate limit")
	}
}

func TestPlaintextPasswordDefaultDenyAndOptInLegacy(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	defer st.Close()

	password := "legacy-plaintext-test-2026"
	meta, err := st.InitVault(context.Background(), "Legacy Toggle Hub", password, false, true, false)
	if err != nil {
		t.Fatalf("InitVault: %v", err)
	}
	authKey, _, _ := DeriveFromPassword(password, meta.KDFSalt, meta.KDFParams)
	authProof := base64.RawURLEncoding.EncodeToString(authKey)

	// A. Default (AllowLegacyPlaintextLogin=false): plaintext password MUST be rejected with 403 even when web_enabled=true.
	hDefault, err := NewHandler(st, NewEventBroker(), clk.Now, HandlerOptions{})
	if err != nil {
		t.Fatal(err)
	}
	srvDefault := httptest.NewServer(hDefault)
	defer srvDefault.Close()

	for _, payload := range []PairRequestV3{
		{Password: password, DeviceName: "Web", Platform: "web"},
		// Even if paired with valid auth_proof, smuggling plaintext password must be rejected!
		{Password: password, AuthProof: authProof, DeviceName: "Smuggle", Platform: "web"},
	} {
		b, _ := json.Marshal(payload)
		resp, err := http.Post(srvDefault.URL+"/v1/vault/pair", "application/json", bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		rb, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden || decodeErrResp(t, rb).Code != CodeWebDisabled {
			t.Fatalf("default deny plaintext password expected 403 %s, got %d %s", CodeWebDisabled, resp.StatusCode, string(rb))
		}
	}

	// B. Opt-in via HandlerOptions{AllowLegacyPlaintextLogin: true} succeeds when web_enabled=true.
	hLegacy, err := NewHandler(st, NewEventBroker(), clk.Now, HandlerOptions{AllowLegacyPlaintextLogin: true})
	if err != nil {
		t.Fatal(err)
	}
	srvLegacy := httptest.NewServer(hLegacy)
	defer srvLegacy.Close()

	pwBody, _ := json.Marshal(PairRequest{Password: password, DeviceName: "Legacy Web", Platform: "web"})
	resp, err := http.Post(srvLegacy.URL+"/v1/vault/pair", "application/json", bytes.NewReader(pwBody))
	if err != nil {
		t.Fatal(err)
	}
	var paired PairResponse
	_ = json.NewDecoder(resp.Body).Decode(&paired)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || paired.SessionID == "" {
		t.Fatalf("expected opt-in legacy login 200, got %d %+v", resp.StatusCode, paired)
	}

	// Verify session auth_method was recorded as "legacy".
	sessions, err := st.ListSessions(context.Background(), paired.SessionID)
	if err != nil || len(sessions) != 1 || sessions[0].AuthMethod != "legacy" {
		t.Fatalf("expected legacy auth_method in sessions, got %+v err=%v", sessions, err)
	}

	// C. Opt-in via env var YUNSHU_ALLOW_LEGACY_PLAINTEXT_LOGIN=true.
	t.Setenv("YUNSHU_ALLOW_LEGACY_PLAINTEXT_LOGIN", "true")
	hEnv, err := NewHandler(st, NewEventBroker(), clk.Now, HandlerOptions{})
	if err != nil {
		t.Fatal(err)
	}
	srvEnv := httptest.NewServer(hEnv)
	defer srvEnv.Close()

	respEnv, err := http.Post(srvEnv.URL+"/v1/vault/pair", "application/json", bytes.NewReader(pwBody))
	if err != nil {
		t.Fatal(err)
	}
	respEnv.Body.Close()
	if respEnv.StatusCode != http.StatusOK {
		t.Fatalf("expected env opt-in legacy login 200, got %d", respEnv.StatusCode)
	}
}
