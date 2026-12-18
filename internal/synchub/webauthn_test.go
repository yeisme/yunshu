package synchub

import (
	"bytes"
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// ---- Minimal CBOR encoder for test synthetic WebAuthn authenticators ----

func cborWriteUint(buf *bytes.Buffer, major byte, v uint64) {
	prefix := major << 5
	switch {
	case v < 24:
		buf.WriteByte(prefix | byte(v))
	case v <= 0xff:
		buf.WriteByte(prefix | 24)
		buf.WriteByte(byte(v))
	case v <= 0xffff:
		buf.WriteByte(prefix | 25)
		var b [2]byte
		binary.BigEndian.PutUint16(b[:], uint16(v))
		buf.Write(b[:])
	case v <= 0xffffffff:
		buf.WriteByte(prefix | 26)
		var b [4]byte
		binary.BigEndian.PutUint32(b[:], uint32(v))
		buf.Write(b[:])
	default:
		buf.WriteByte(prefix | 27)
		var b [8]byte
		binary.BigEndian.PutUint64(b[:], v)
		buf.Write(b[:])
	}
}

func cborWriteInt(buf *bytes.Buffer, v int64) {
	if v >= 0 {
		cborWriteUint(buf, 0, uint64(v))
	} else {
		cborWriteUint(buf, 1, uint64(-1-v))
	}
}

func cborWriteBytes(buf *bytes.Buffer, b []byte) {
	cborWriteUint(buf, 2, uint64(len(b)))
	buf.Write(b)
}

func cborWriteText(buf *bytes.Buffer, s string) {
	cborWriteUint(buf, 3, uint64(len(s)))
	buf.WriteString(s)
}

type syntheticAuthenticator struct {
	credID    []byte
	alg       int
	ecdsaKey  *ecdsa.PrivateKey
	edKey     ed25519.PrivateKey
	rsaKey    *rsa.PrivateKey
	signCount uint32
	aaguid    [16]byte
}

func newP256Authenticator(t *testing.T, initialCount uint32) *syntheticAuthenticator {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate P-256 key: %v", err)
	}
	credID, _ := RandomBytes(20)
	var aaguid [16]byte
	copy(aaguid[:], []byte("yunshu-p256-test"))
	return &syntheticAuthenticator{
		credID:    credID,
		alg:       coseAlgES256,
		ecdsaKey:  priv,
		signCount: initialCount,
		aaguid:    aaguid,
	}
}

func newEd25519Authenticator(t *testing.T, initialCount uint32) *syntheticAuthenticator {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate Ed25519 key: %v", err)
	}
	credID, _ := RandomBytes(20)
	var aaguid [16]byte
	copy(aaguid[:], []byte("yunshu-ed25-test"))
	return &syntheticAuthenticator{
		credID:    credID,
		alg:       coseAlgEdDSA,
		edKey:     priv,
		signCount: initialCount,
		aaguid:    aaguid,
	}
}

func newRS256Authenticator(t *testing.T, initialCount uint32) *syntheticAuthenticator {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate RSA-2048 key: %v", err)
	}
	credID, _ := RandomBytes(20)
	return &syntheticAuthenticator{
		credID:    credID,
		alg:       coseAlgRS256,
		rsaKey:    priv,
		signCount: initialCount,
	}
}

func (a *syntheticAuthenticator) cosePublicKeyBytes() []byte {
	var buf bytes.Buffer
	switch a.alg {
	case coseAlgES256:
		cborWriteUint(&buf, 5, 5) // map of 5 entries
		cborWriteInt(&buf, 1)
		cborWriteInt(&buf, 2) // kty = EC2
		cborWriteInt(&buf, 3)
		cborWriteInt(&buf, coseAlgES256)
		cborWriteInt(&buf, -1)
		cborWriteInt(&buf, 1) // crv = P-256
		x := make([]byte, 32)
		y := make([]byte, 32)
		a.ecdsaKey.PublicKey.X.FillBytes(x)
		a.ecdsaKey.PublicKey.Y.FillBytes(y)
		cborWriteInt(&buf, -2)
		cborWriteBytes(&buf, x)
		cborWriteInt(&buf, -3)
		cborWriteBytes(&buf, y)

	case coseAlgEdDSA:
		cborWriteUint(&buf, 5, 4) // map of 4 entries
		cborWriteInt(&buf, 1)
		cborWriteInt(&buf, 1) // kty = OKP
		cborWriteInt(&buf, 3)
		cborWriteInt(&buf, coseAlgEdDSA)
		cborWriteInt(&buf, -1)
		cborWriteInt(&buf, 6) // crv = Ed25519
		cborWriteInt(&buf, -2)
		cborWriteBytes(&buf, a.edKey.Public().(ed25519.PublicKey))

	case coseAlgRS256:
		cborWriteUint(&buf, 5, 4)
		cborWriteInt(&buf, 1)
		cborWriteInt(&buf, 3) // kty = RSA
		cborWriteInt(&buf, 3)
		cborWriteInt(&buf, coseAlgRS256)
		cborWriteInt(&buf, -1)
		cborWriteBytes(&buf, a.rsaKey.PublicKey.N.Bytes())
		var eBuf [4]byte
		binary.BigEndian.PutUint32(eBuf[:], uint32(a.rsaKey.PublicKey.E))
		eTrim := bytes.TrimLeft(eBuf[:], "\x00")
		cborWriteInt(&buf, -2)
		cborWriteBytes(&buf, eTrim)
	}
	return buf.Bytes()
}

func (a *syntheticAuthenticator) buildAttestation(rpID, origin, challenge string, flags byte) PasskeyAttestationPayload {
	clientData, _ := json.Marshal(map[string]any{
		"type":      "webauthn.create",
		"challenge": challenge,
		"origin":    origin,
	})

	rpHash := sha256.Sum256(bytes.Clone([]byte(rpID)))
	coseKey := a.cosePublicKeyBytes()

	var authData bytes.Buffer
	authData.Write(rpHash[:])
	authData.WriteByte(flags)
	var cnt [4]byte
	binary.BigEndian.PutUint32(cnt[:], a.signCount)
	authData.Write(cnt[:])
	authData.Write(a.aaguid[:])
	var idLen [2]byte
	binary.BigEndian.PutUint16(idLen[:], uint16(len(a.credID)))
	authData.Write(idLen[:])
	authData.Write(a.credID)
	authData.Write(coseKey)

	var attObj bytes.Buffer
	cborWriteUint(&attObj, 5, 3)
	cborWriteText(&attObj, "fmt")
	cborWriteText(&attObj, "none")
	cborWriteText(&attObj, "attStmt")
	cborWriteUint(&attObj, 5, 0)
	cborWriteText(&attObj, "authData")
	cborWriteBytes(&attObj, authData.Bytes())

	credIDB64 := base64.RawURLEncoding.EncodeToString(a.credID)
	return PasskeyAttestationPayload{
		ID:                      credIDB64,
		RawID:                   credIDB64,
		Type:                    "public-key",
		AuthenticatorAttachment: "platform",
		Response: PasskeyAttestationResponsePayload{
			ClientDataJSON:    base64.RawURLEncoding.EncodeToString(clientData),
			AttestationObject: base64.RawURLEncoding.EncodeToString(attObj.Bytes()),
			Transports:        []string{"internal"},
		},
	}
}

func (a *syntheticAuthenticator) buildAssertion(t *testing.T, rpID, origin, challenge string, flags byte, signCount uint32, crossOrigin bool, cdType string) PasskeyAssertionPayload {
	t.Helper()
	if cdType == "" {
		cdType = "webauthn.get"
	}
	cdMap := map[string]any{
		"type":      cdType,
		"challenge": challenge,
		"origin":    origin,
	}
	if crossOrigin {
		cdMap["crossOrigin"] = true
	}
	clientData, _ := json.Marshal(cdMap)
	clientDataHash := sha256.Sum256(clientData)

	rpHash := sha256.Sum256([]byte(rpID))
	var authData bytes.Buffer
	authData.Write(rpHash[:])
	authData.WriteByte(flags)
	var cnt [4]byte
	binary.BigEndian.PutUint32(cnt[:], signCount)
	authData.Write(cnt[:])

	signed := append(bytes.Clone(authData.Bytes()), clientDataHash[:]...)
	var sig []byte
	var err error
	switch a.alg {
	case coseAlgES256:
		digest := sha256.Sum256(signed)
		sig, err = ecdsa.SignASN1(rand.Reader, a.ecdsaKey, digest[:])
	case coseAlgEdDSA:
		sig = ed25519.Sign(a.edKey, signed)
	case coseAlgRS256:
		digest := sha256.Sum256(signed)
		sig, err = rsa.SignPKCS1v15(rand.Reader, a.rsaKey, crypto.SHA256, digest[:])
	}
	if err != nil {
		t.Fatalf("sign assertion: %v", err)
	}

	credIDB64 := base64.RawURLEncoding.EncodeToString(a.credID)
	return PasskeyAssertionPayload{
		ID:    credIDB64,
		RawID: credIDB64,
		Type:  "public-key",
		Response: PasskeyAssertionResponsePayload{
			ClientDataJSON:    base64.RawURLEncoding.EncodeToString(clientData),
			AuthenticatorData: base64.RawURLEncoding.EncodeToString(authData.Bytes()),
			Signature:         base64.RawURLEncoding.EncodeToString(sig),
		},
	}
}

func TestWebAuthnPasskeyES256Ed25519RS256AndStepUp(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := st.InitVault(context.Background(), "Passkey Hub", "passkey-vault-secret!", false, true, false); err != nil {
		t.Fatal(err)
	}
	owner, _, err := st.RegisterDeviceAndSessionWithMeta(context.Background(), RegisterSessionOptions{
		DeviceName: "Owner Mac", Platform: "macos", ClientIP: "127.0.0.1", AuthMethod: "proof",
	})
	if err != nil {
		t.Fatal(err)
	}

	rpID := "hub.yunshu.test"
	origin := "https://hub.yunshu.test"
	h, err := NewHandler(st, NewEventBroker(), clk.Now, HandlerOptions{
		WebAuthnRPID:    rpID,
		WebAuthnOrigins: []string{origin},
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	client := srv.Client()

	doJSON := func(method, path, token string, body any) *http.Response {
		t.Helper()
		var rdr io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, srv.URL+path, rdr)
		req.Header.Set("Origin", origin)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// Register and login with all three algorithms: P-256 (ES256), Ed25519 (EdDSA), and RSA-2048 (RS256).
	authenticators := []struct {
		name  string
		auth  *syntheticAuthenticator
		count uint32
	}{
		{"ES256-P256", newP256Authenticator(t, 1), 2},
		{"EdDSA-Ed25519", newEd25519Authenticator(t, 0), 0}, // zero-counter authenticator allowed by W3C spec
		{"RS256-RSA2048", newRS256Authenticator(t, 5), 6},
	}

	var p256Auth *syntheticAuthenticator
	for _, tc := range authenticators {
		t.Run(tc.name, func(t *testing.T) {
			if tc.auth.alg == coseAlgES256 {
				p256Auth = tc.auth
			}

			// 1. Register begin
			rbResp := doJSON(http.MethodPost, "/v1/auth/passkey/register/begin", owner.AccessToken, PasskeyRegisterBeginRequest{Label: tc.name})
			var regBegin PasskeyRegisterBeginResponse
			_ = json.NewDecoder(rbResp.Body).Decode(&regBegin)
			rbResp.Body.Close()
			if rbResp.StatusCode != http.StatusOK || regBegin.ChallengeID == "" || regBegin.PublicKey.RP.ID != rpID {
				t.Fatalf("register/begin failed: status=%d %+v", rbResp.StatusCode, regBegin)
			}

			// 2. Register finish
			att := tc.auth.buildAttestation(rpID, origin, regBegin.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV|webAuthnFlagAT)
			rfResp := doJSON(http.MethodPost, "/v1/auth/passkey/register/finish", owner.AccessToken, PasskeyRegisterFinishRequest{
				ChallengeID: regBegin.ChallengeID,
				Label:       tc.name + " Touch ID",
				Credential:  att,
			})
			var pkRec PasskeyRecord
			_ = json.NewDecoder(rfResp.Body).Decode(&pkRec)
			rfResp.Body.Close()
			if rfResp.StatusCode != http.StatusOK || pkRec.CredentialID != att.ID || pkRec.Label != tc.name+" Touch ID" {
				t.Fatalf("register/finish failed: status=%d %+v", rfResp.StatusCode, pkRec)
			}

			// 3. Login begin
			lbResp := doJSON(http.MethodPost, "/v1/auth/passkey/login/begin", "", PasskeyLoginBeginRequest{Purpose: "login"})
			var loginBegin PasskeyLoginBeginResponse
			_ = json.NewDecoder(lbResp.Body).Decode(&loginBegin)
			lbResp.Body.Close()
			if lbResp.StatusCode != http.StatusOK || loginBegin.ChallengeID == "" || loginBegin.PublicKey.RPID != rpID {
				t.Fatalf("login/begin failed: status=%d %+v", lbResp.StatusCode, loginBegin)
			}

			// 4. Login finish
			assertion := tc.auth.buildAssertion(t, rpID, origin, loginBegin.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, tc.count, false, "")
			lfResp := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", PasskeyLoginFinishRequest{
				ChallengeID: loginBegin.ChallengeID,
				Credential:  assertion,
				DeviceName:  "Passkey Browser " + tc.name,
				Platform:    "web",
				SetCookie:   true,
			})
			var loginOut PairResponseV3
			_ = json.NewDecoder(lfResp.Body).Decode(&loginOut)
			cookies := lfResp.Cookies()
			lfResp.Body.Close()
			if lfResp.StatusCode != http.StatusOK || !loginOut.PasskeyUsed || loginOut.AuthMethod != "passkey" || loginOut.AccessToken == "" {
				t.Fatalf("login/finish failed: status=%d %+v", lfResp.StatusCode, loginOut)
			}
			// Verify SameSite=Lax cookie set.
			gotCookie := false
			for _, c := range cookies {
				if c.Name == SessionCookieName && c.HttpOnly && c.SameSite == http.SameSiteLaxMode {
					gotCookie = true
				}
			}
			if !gotCookie {
				t.Fatalf("expected HttpOnly SameSite=Lax cookie on passkey login, got %+v", cookies)
			}
			// Verify Principal.PasskeyUsed == true on AuthenticateAccessToken.
			p, err := st.AuthenticateAccessToken(context.Background(), loginOut.AccessToken, "127.0.0.1")
			if err != nil || !p.PasskeyUsed {
				t.Fatalf("expected PasskeyUsed=true principal, got %+v err=%v", p, err)
			}
		})
	}

	// List passkeys: expect 3 registered.
	listResp := doJSON(http.MethodGet, "/v1/auth/passkeys", owner.AccessToken, nil)
	var listed ListPasskeysResponse
	_ = json.NewDecoder(listResp.Body).Decode(&listed)
	listResp.Body.Close()
	if listResp.StatusCode != http.StatusOK || len(listed.Passkeys) != 3 {
		t.Fatalf("expected 3 passkeys, got status=%d %+v", listResp.StatusCode, listed)
	}

	// Step-Up Auth: begin -> finish -> VerifyStepUpToken single-use + session-bound + expiry!
	sbResp := doJSON(http.MethodPost, "/v1/auth/passkey/step-up/begin", owner.AccessToken, map[string]any{})
	var stepBegin PasskeyLoginBeginResponse
	_ = json.NewDecoder(sbResp.Body).Decode(&stepBegin)
	sbResp.Body.Close()
	if sbResp.StatusCode != http.StatusOK || stepBegin.ChallengeID == "" {
		t.Fatalf("step-up/begin failed: %d %+v", sbResp.StatusCode, stepBegin)
	}
	stepAssertion := p256Auth.buildAssertion(t, rpID, origin, stepBegin.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 3, false, "")
	sfResp := doJSON(http.MethodPost, "/v1/auth/passkey/step-up/finish", owner.AccessToken, PasskeyStepUpFinishRequest{
		ChallengeID: stepBegin.ChallengeID,
		Credential:  stepAssertion,
	})
	var stepOut PasskeyStepUpFinishResponse
	_ = json.NewDecoder(sfResp.Body).Decode(&stepOut)
	sfResp.Body.Close()
	if sfResp.StatusCode != http.StatusOK || !stepOut.OK || !strings.HasPrefix(stepOut.StepUpToken, StepUpTokenPrefix) || stepOut.ExpiresIn != 60 {
		t.Fatalf("step-up/finish failed: %d %+v", sfResp.StatusCode, stepOut)
	}

	// Wrong sessionID must fail without consuming!
	if err := st.VerifyStepUpToken(context.Background(), "ses_wrong", stepOut.StepUpToken); err == nil {
		t.Fatal("expected VerifyStepUpToken to fail for wrong session_id")
	}
	// Correct sessionID succeeds ONCE.
	if err := st.VerifyStepUpToken(context.Background(), owner.SessionID, stepOut.StepUpToken); err != nil {
		t.Fatalf("VerifyStepUpToken failed for valid token: %v", err)
	}
	// Second use MUST fail (single-use burn).
	if err := st.VerifyStepUpToken(context.Background(), owner.SessionID, stepOut.StepUpToken); err == nil {
		t.Fatal("expected VerifyStepUpToken to reject replay")
	}

	// Step-Up token TTL expiry (>60s) MUST fail.
	sbResp2 := doJSON(http.MethodPost, "/v1/auth/passkey/step-up/begin", owner.AccessToken, map[string]any{})
	var stepBegin2 PasskeyLoginBeginResponse
	_ = json.NewDecoder(sbResp2.Body).Decode(&stepBegin2)
	sbResp2.Body.Close()
	stepAssertion2 := p256Auth.buildAssertion(t, rpID, origin, stepBegin2.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 4, false, "")
	sfResp2 := doJSON(http.MethodPost, "/v1/auth/passkey/step-up/finish", owner.AccessToken, PasskeyStepUpFinishRequest{
		ChallengeID: stepBegin2.ChallengeID,
		Credential:  stepAssertion2,
	})
	var stepOut2 PasskeyStepUpFinishResponse
	_ = json.NewDecoder(sfResp2.Body).Decode(&stepOut2)
	sfResp2.Body.Close()
	clk.Advance(61 * time.Second)
	if err := st.VerifyStepUpToken(context.Background(), owner.SessionID, stepOut2.StepUpToken); err == nil {
		t.Fatal("expected expired step-up token to fail")
	}

	// Delete passkey -> subsequent login attempt with deleted credential MUST fail 401!
	credID := base64.RawURLEncoding.EncodeToString(p256Auth.credID)
	delResp := doJSON(http.MethodDelete, "/v1/auth/passkeys/"+credID, owner.AccessToken, nil)
	delResp.Body.Close()
	if delResp.StatusCode != http.StatusOK {
		t.Fatalf("DELETE passkey = %d, want 200", delResp.StatusCode)
	}
	// Verify login with deleted credential rejected.
	lbAfter := doJSON(http.MethodPost, "/v1/auth/passkey/login/begin", "", nil)
	var loginBeginAfter PasskeyLoginBeginResponse
	_ = json.NewDecoder(lbAfter.Body).Decode(&loginBeginAfter)
	lbAfter.Body.Close()
	delAssertion := p256Auth.buildAssertion(t, rpID, origin, loginBeginAfter.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 5, false, "")
	lfAfter := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", PasskeyLoginFinishRequest{
		ChallengeID: loginBeginAfter.ChallengeID,
		Credential:  delAssertion,
	})
	lfAfter.Body.Close()
	if lfAfter.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 login with revoked passkey, got %d", lfAfter.StatusCode)
	}
}

func TestWebAuthnRedteamAttacksRejected(t *testing.T) {
	clk := newFakeClock()
	st, err := OpenHubStore(t.TempDir(), clk.Now, WithKDFParams(testKDFParams()))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := st.InitVault(context.Background(), "Redteam Passkey Hub", "redteam-pass!", false, true, false); err != nil {
		t.Fatal(err)
	}
	owner1, _, err := st.RegisterDeviceAndSessionWithMeta(context.Background(), RegisterSessionOptions{
		DeviceName: "Owner 1", Platform: "macos", ClientIP: "127.0.0.1", AuthMethod: "proof",
	})
	if err != nil {
		t.Fatal(err)
	}
	owner2, _, err := st.RegisterDeviceAndSessionWithMeta(context.Background(), RegisterSessionOptions{
		DeviceName: "Owner 2", Platform: "ios", ClientIP: "127.0.0.1", AuthMethod: "proof",
	})
	if err != nil {
		t.Fatal(err)
	}

	rpID := "hub.yunshu.test"
	origin := "https://hub.yunshu.test"
	h, err := NewHandler(st, NewEventBroker(), clk.Now, HandlerOptions{
		MaxAuthFailures: 100, // don't trip IP lockout during multi-case redteam loop
		WebAuthnRPID:    rpID,
		WebAuthnOrigins: []string{origin},
	})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(h)
	defer srv.Close()
	client := srv.Client()

	doJSON := func(method, path, token, reqIP string, body any) *http.Response {
		t.Helper()
		var rdr io.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		}
		req, _ := http.NewRequest(method, srv.URL+path, rdr)
		req.Header.Set("Origin", origin)
		if reqIP != "" {
			req.Header.Set("X-Forwarded-For", reqIP)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}

	// Register one P-256 authenticator with signCount = 10.
	auth := newP256Authenticator(t, 10)
	rb := doJSON(http.MethodPost, "/v1/auth/passkey/register/begin", owner1.AccessToken, "10.0.0.1", nil)
	var regBegin PasskeyRegisterBeginResponse
	_ = json.NewDecoder(rb.Body).Decode(&regBegin)
	rb.Body.Close()
	att := auth.buildAttestation(rpID, origin, regBegin.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV|webAuthnFlagAT)

	// Redteam 1: Cross-session hijack — owner2 cannot finish owner1's registration challenge!
	hijackResp := doJSON(http.MethodPost, "/v1/auth/passkey/register/finish", owner2.AccessToken, "10.0.0.2", PasskeyRegisterFinishRequest{
		ChallengeID: regBegin.ChallengeID,
		Label:       "Hijack",
		Credential:  att,
	})
	hijackResp.Body.Close()
	if hijackResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("cross-session register finish = %d, want 401", hijackResp.StatusCode)
	}

	// Register cleanly with owner1.
	rf := doJSON(http.MethodPost, "/v1/auth/passkey/register/finish", owner1.AccessToken, "10.0.0.1", PasskeyRegisterFinishRequest{
		ChallengeID: regBegin.ChallengeID,
		Label:       "Genuine Key",
		Credential:  att,
	})
	rf.Body.Close()
	if rf.StatusCode != http.StatusOK {
		t.Fatalf("genuine register = %d, want 200", rf.StatusCode)
	}

	// Redteam 2: Duplicate credential registration -> 409 Conflict.
	rbDup := doJSON(http.MethodPost, "/v1/auth/passkey/register/begin", owner1.AccessToken, "10.0.0.3", nil)
	var regDup PasskeyRegisterBeginResponse
	_ = json.NewDecoder(rbDup.Body).Decode(&regDup)
	rbDup.Body.Close()
	attDup := auth.buildAttestation(rpID, origin, regDup.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV|webAuthnFlagAT)
	rfDup := doJSON(http.MethodPost, "/v1/auth/passkey/register/finish", owner1.AccessToken, "10.0.0.3", PasskeyRegisterFinishRequest{
		ChallengeID: regDup.ChallengeID,
		Label:       "Duplicate Key",
		Credential:  attDup,
	})
	rfDupBytes, _ := io.ReadAll(rfDup.Body)
	rfDup.Body.Close()
	if rfDup.StatusCode != http.StatusConflict || decodeErrResp(t, rfDupBytes).Code != CodeConflict {
		t.Fatalf("duplicate register = %d %s, want 409 %s", rfDup.StatusCode, string(rfDupBytes), CodeConflict)
	}

	beginLogin := func(ip string) PasskeyLoginBeginResponse {
		t.Helper()
		r := doJSON(http.MethodPost, "/v1/auth/passkey/login/begin", "", ip, nil)
		defer r.Body.Close()
		if r.StatusCode != http.StatusOK {
			t.Fatalf("login/begin = %d", r.StatusCode)
		}
		var out PasskeyLoginBeginResponse
		_ = json.NewDecoder(r.Body).Decode(&out)
		return out
	}

	// Redteam 3: Wrong origin -> 401.
	lb := beginLogin("10.0.1.1")
	badOrigin := auth.buildAssertion(t, rpID, "https://evil.example.com", lb.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 11, false, "")
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.1", PasskeyLoginFinishRequest{ChallengeID: lb.ChallengeID, Credential: badOrigin}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong origin = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Redteam 4: crossOrigin=true -> 401.
	lb = beginLogin("10.0.1.2")
	crossOrig := auth.buildAssertion(t, rpID, origin, lb.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 11, true, "")
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.2", PasskeyLoginFinishRequest{ChallengeID: lb.ChallengeID, Credential: crossOrig}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("crossOrigin=true = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Redteam 5: Wrong clientData type -> 401.
	lb = beginLogin("10.0.1.3")
	wrongType := auth.buildAssertion(t, rpID, origin, lb.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 11, false, "webauthn.create")
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.3", PasskeyLoginFinishRequest{ChallengeID: lb.ChallengeID, Credential: wrongType}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong type = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Redteam 6: Wrong rpIdHash -> 401.
	lb = beginLogin("10.0.1.4")
	wrongRP := auth.buildAssertion(t, "evil.example.com", origin, lb.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 11, false, "")
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.4", PasskeyLoginFinishRequest{ChallengeID: lb.ChallengeID, Credential: wrongRP}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("wrong rpIdHash = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Redteam 7: Missing UP flag -> 401.
	lb = beginLogin("10.0.1.5")
	noUP := auth.buildAssertion(t, rpID, origin, lb.PublicKey.Challenge, webAuthnFlagUV, 11, false, "")
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.5", PasskeyLoginFinishRequest{ChallengeID: lb.ChallengeID, Credential: noUP}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing UP = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Redteam 8: Missing UV flag -> 401.
	lb = beginLogin("10.0.1.6")
	noUV := auth.buildAssertion(t, rpID, origin, lb.PublicKey.Challenge, webAuthnFlagUP, 11, false, "")
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.6", PasskeyLoginFinishRequest{ChallengeID: lb.ChallengeID, Credential: noUV}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing UV = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Redteam 9: Tampered signature -> 401.
	lb = beginLogin("10.0.1.7")
	tampered := auth.buildAssertion(t, rpID, origin, lb.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 11, false, "")
	rawSig, _ := base64.RawURLEncoding.DecodeString(tampered.Response.Signature)
	rawSig[len(rawSig)-1] ^= 0x01
	tampered.Response.Signature = base64.RawURLEncoding.EncodeToString(rawSig)
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.7", PasskeyLoginFinishRequest{ChallengeID: lb.ChallengeID, Credential: tampered}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("tampered signature = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Redteam 10: SignCount rollback (stored=10, presented=10 and presented=9) -> 401 + critical security_events row!
	for _, rolled := range []uint32{10, 9} {
		lb = beginLogin("10.0.1.8")
		cloneAssert := auth.buildAssertion(t, rpID, origin, lb.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, rolled, false, "")
		if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.8", PasskeyLoginFinishRequest{ChallengeID: lb.ChallengeID, Credential: cloneAssert}); r.StatusCode != http.StatusUnauthorized {
			t.Fatalf("signCount rollback %d = %d, want 401", rolled, r.StatusCode)
		} else {
			r.Body.Close()
		}
	}
	var cloneEvents int
	if err := st.db.QueryRowContext(context.Background(), `SELECT COUNT(*) FROM security_events WHERE event_type = 'passkey_clone_suspected' AND severity = 'critical'`).Scan(&cloneEvents); err != nil || cloneEvents < 2 {
		t.Fatalf("expected >=2 critical passkey_clone_suspected events, got %d err=%v", cloneEvents, err)
	}

	// Redteam 11: Replayed challenge -> 1st valid login succeeds (count=11), 2nd with SAME challenge_id MUST fail 401!
	lbReplay := beginLogin("10.0.1.9")
	validAssert := auth.buildAssertion(t, rpID, origin, lbReplay.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 11, false, "")
	okResp := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.9", PasskeyLoginFinishRequest{ChallengeID: lbReplay.ChallengeID, Credential: validAssert})
	okResp.Body.Close()
	if okResp.StatusCode != http.StatusOK {
		t.Fatalf("first valid login = %d, want 200", okResp.StatusCode)
	}
	replayAssert := auth.buildAssertion(t, rpID, origin, lbReplay.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 12, false, "")
	replayResp := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.9", PasskeyLoginFinishRequest{ChallengeID: lbReplay.ChallengeID, Credential: replayAssert})
	replayResp.Body.Close()
	if replayResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("replayed challenge = %d, want 401", replayResp.StatusCode)
	}

	// Redteam 12: Expired challenge (>120s) -> 401.
	lbExp := beginLogin("10.0.1.10")
	clk.Advance(121 * time.Second)
	expAssert := auth.buildAssertion(t, rpID, origin, lbExp.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 12, false, "")
	expResp := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.10", PasskeyLoginFinishRequest{ChallengeID: lbExp.ChallengeID, Credential: expAssert})
	expResp.Body.Close()
	if expResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expired challenge = %d, want 401", expResp.StatusCode)
	}

	// Redteam 13: Malformed / pathological CBOR & off-curve P-256 point rejected safely without panic.
	for _, malformed := range [][]byte{
		{},
		{0x5a, 0xff, 0xff, 0xff, 0xff}, // giant bstr length
		{0xbf, 0xff},                   // indefinite-length map
		{0xa1, 0x01, 0x02, 0x00},       // trailing byte
	} {
		if _, err := parseCOSEPublicKey(malformed); err == nil {
			t.Fatalf("expected parseCOSEPublicKey to reject %x", malformed)
		}
	}
	// Off-curve P-256 point (x=1, y=1).
	var badPt bytes.Buffer
	cborWriteUint(&badPt, 5, 5)
	cborWriteInt(&badPt, 1)
	cborWriteInt(&badPt, 2)
	cborWriteInt(&badPt, 3)
	cborWriteInt(&badPt, coseAlgES256)
	cborWriteInt(&badPt, -1)
	cborWriteInt(&badPt, 1)
	xOne := make([]byte, 32)
	xOne[31] = 1
	cborWriteInt(&badPt, -2)
	cborWriteBytes(&badPt, xOne)
	cborWriteInt(&badPt, -3)
	cborWriteBytes(&badPt, xOne)
	if _, err := parseCOSEPublicKey(badPt.Bytes()); err == nil {
		t.Fatal("expected parseCOSEPublicKey to reject off-curve P-256 point")
	}

	// Redteam 14: Failed login/finish burns challenge so attacker cannot reuse same challenge_id with valid signature.
	lbBurn := beginLogin("10.0.1.11")
	badSig := auth.buildAssertion(t, rpID, origin, lbBurn.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 13, false, "")
	rawS, _ := base64.RawURLEncoding.DecodeString(badSig.Response.Signature)
	rawS[0] ^= 0xff
	badSig.Response.Signature = base64.RawURLEncoding.EncodeToString(rawS)
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.11", PasskeyLoginFinishRequest{ChallengeID: lbBurn.ChallengeID, Credential: badSig}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("bad sig = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}
	goodAfterBad := auth.buildAssertion(t, rpID, origin, lbBurn.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 13, false, "")
	if r := doJSON(http.MethodPost, "/v1/auth/passkey/login/finish", "", "10.0.1.11", PasskeyLoginFinishRequest{ChallengeID: lbBurn.ChallengeID, Credential: goodAfterBad}); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("reuse challenge after failed attempt = %d, want 401", r.StatusCode)
	} else {
		r.Body.Close()
	}

	// Redteam 15: Non-device_session principals rejected on Passkey management endpoints.
	for _, nonSessTok := range []string{
		"yst_fakeautomationtoken123456789012345678901",
		"ys_mcp_fakeagentkey1234567890123456789012345",
		"ysg_fakeguestpass123456789012345678901234567",
	} {
		for _, ep := range []struct {
			method string
			path   string
		}{
			{http.MethodPost, "/v1/auth/passkey/register/begin"},
			{http.MethodPost, "/v1/auth/passkey/step-up/begin"},
			{http.MethodGet, "/v1/auth/passkeys"},
			{http.MethodDelete, "/v1/auth/passkeys/" + base64.RawURLEncoding.EncodeToString(auth.credID)},
		} {
			r := doJSON(ep.method, ep.path, nonSessTok, "10.0.1.12", nil)
			r.Body.Close()
			if r.StatusCode != http.StatusUnauthorized {
				t.Fatalf("non-session %s on %s %s = %d, want 401", nonSessTok[:6], ep.method, ep.path, r.StatusCode)
			}
		}
	}

	// Integration: Inline passkey_assertion AND step_up_token accepted on /v1/auth/device-login/{id}/decide!
	startInlineResp := doJSON(http.MethodPost, "/v1/auth/device-login/start", "", "10.0.1.13", DeviceLoginStartRequest{
		DeviceName: "StepUp Inline Client", Platform: "web",
	})
	var startedInline DeviceLoginStartResponse
	_ = json.NewDecoder(startInlineResp.Body).Decode(&startedInline)
	startInlineResp.Body.Close()

	suBeginResp := doJSON(http.MethodPost, "/v1/auth/passkey/step-up/begin", owner1.AccessToken, "10.0.1.13", nil)
	var suBegin PasskeyLoginBeginResponse
	_ = json.NewDecoder(suBeginResp.Body).Decode(&suBegin)
	suBeginResp.Body.Close()

	inlineAssert := auth.buildAssertion(t, rpID, origin, suBegin.PublicKey.Challenge, webAuthnFlagUP|webAuthnFlagUV, 14, false, "")
	decInline := doJSON(http.MethodPost, "/v1/auth/device-login/"+startedInline.RequestID+"/decide", owner1.AccessToken, "10.0.1.13", DecideDeviceLoginRequest{
		Decision:         "approve",
		UserCode:         startedInline.UserCode,
		PasskeyAssertion: &inlineAssert,
	})
	decInline.Body.Close()
	if decInline.StatusCode != http.StatusOK {
		t.Fatalf("inline step-up passkey_assertion decide = %d, want 200", decInline.StatusCode)
	}
}
