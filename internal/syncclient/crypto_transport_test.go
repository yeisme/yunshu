package syncclient

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"yunshu/internal/netproxy"
)

func fastTestKDFParams() KDFParams {
	return KDFParams{
		MemoryKiB:   64,
		Iterations:  1,
		Parallelism: 1,
		KeyLen:      32,
	}
}

func TestCryptoDerivationAndRoundtrip(t *testing.T) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		t.Fatal(err)
	}
	params := fastTestKDFParams()

	// 1. Single-password Argon2id + HKDF domain separation.
	auth1, kek1, err := DeriveFromPassword("correct-horse-battery-staple", salt, params)
	if err != nil {
		t.Fatalf("DeriveFromPassword: %v", err)
	}
	auth2, kek2, err := DeriveFromPassword("correct-horse-battery-staple", salt, params)
	if err != nil {
		t.Fatalf("DeriveFromPassword repeat: %v", err)
	}
	if !bytes.Equal(auth1, auth2) || !bytes.Equal(kek1, kek2) {
		t.Fatalf("expected deterministic key derivation")
	}
	if bytes.Equal(auth1, kek1) {
		t.Fatalf("AuthKey and KEK must be domain-separated")
	}

	// 2. Separate E2EE passphrase mode keeps AuthKey independent of E2EE passphrase.
	e2eeSalt := make([]byte, 16)
	_, _ = rand.Read(e2eeSalt)
	sepAuth, sepKEK, err := DeriveSeparateE2EE("correct-horse-battery-staple", "my-separate-e2ee-secret", salt, e2eeSalt, params)
	if err != nil {
		t.Fatalf("DeriveSeparateE2EE: %v", err)
	}
	if !bytes.Equal(sepAuth, auth1) {
		t.Fatalf("separate E2EE mode should derive identical AuthKey from access password")
	}
	if bytes.Equal(sepKEK, kek1) {
		t.Fatalf("separate E2EE mode must derive distinct KEK from E2EE passphrase")
	}

	// 3. DataKey wrap/unwrap with hub_id AAD.
	dk, err := GenerateDataKey()
	if err != nil {
		t.Fatalf("GenerateDataKey: %v", err)
	}
	wrapped, wNonce, err := WrapDataKey(kek1, dk, "hub_alpha")
	if err != nil {
		t.Fatalf("WrapDataKey: %v", err)
	}
	unwrapped, err := UnwrapDataKey(kek1, "hub_alpha", wrapped, wNonce)
	if err != nil {
		t.Fatalf("UnwrapDataKey: %v", err)
	}
	if !bytes.Equal(dk, unwrapped) {
		t.Fatalf("unwrapped DataKey mismatch")
	}
	// Negative: tampered hub_id AAD MUST fail unwrap.
	if _, err := UnwrapDataKey(kek1, "hub_other", wrapped, wNonce); !errors.Is(err, ErrDecryptFailed) {
		t.Fatalf("expected ErrDecryptFailed on wrong hub_id, got %v", err)
	}
	// Negative: wrong KEK MUST fail unwrap.
	if _, err := UnwrapDataKey(sepKEK, "hub_alpha", wrapped, wNonce); !errors.Is(err, ErrDecryptFailed) {
		t.Fatalf("expected ErrDecryptFailed on wrong KEK, got %v", err)
	}

	// 4. Envelope AES-256-GCM roundtrip + negative tampered AAD checks.
	plain := []byte(`{"entry_id":"led_1","amount_minor":1850,"merchant_name":"瑞幸咖啡"}`)
	nonce, ct, err := EncryptEnvelope(dk, "hub_alpha", "default", "ledger_entry", "led_1", "chg_1", plain)
	if err != nil {
		t.Fatalf("EncryptEnvelope: %v", err)
	}
	got, err := DecryptEnvelope(dk, "hub_alpha", "default", "ledger_entry", "led_1", "chg_1", nonce, ct)
	if err != nil {
		t.Fatalf("DecryptEnvelope: %v", err)
	}
	if !bytes.Equal(plain, got) {
		t.Fatalf("decrypted envelope mismatch: got %q", string(got))
	}

	tamperedAADCases := []struct {
		name                            string
		hub, prof, etype, eid, changeID string
	}{
		{"hub_id", "hub_evil", "default", "ledger_entry", "led_1", "chg_1"},
		{"profile_id", "hub_alpha", "profile_b", "ledger_entry", "led_1", "chg_1"},
		{"entity_type", "hub_alpha", "default", "account", "led_1", "chg_1"},
		{"entity_id", "hub_alpha", "default", "ledger_entry", "led_2", "chg_1"},
		{"change_id", "hub_alpha", "default", "ledger_entry", "led_1", "chg_9"},
	}
	for _, tc := range tamperedAADCases {
		if _, err := DecryptEnvelope(dk, tc.hub, tc.prof, tc.etype, tc.eid, tc.changeID, nonce, ct); !errors.Is(err, ErrDecryptFailed) {
			t.Fatalf("tampered AAD (%s): want ErrDecryptFailed, got %v", tc.name, err)
		}
	}

	// 5. Blob AES-256-GCM roundtrip + tampered AAD / tampered ciphertext checks.
	rawBlob := []byte("fake-jpeg-receipt-bytes-for-test-1234567890")
	sum := sha256.Sum256(rawBlob)
	shaHex := hex.EncodeToString(sum[:])
	sealed, err := EncryptBlob(dk, "hub_alpha", "default", shaHex, rawBlob)
	if err != nil {
		t.Fatalf("EncryptBlob: %v", err)
	}
	opened, err := DecryptBlob(dk, "hub_alpha", "default", shaHex, sealed)
	if err != nil {
		t.Fatalf("DecryptBlob: %v", err)
	}
	if !bytes.Equal(rawBlob, opened) {
		t.Fatalf("blob roundtrip mismatch")
	}
	if _, err := DecryptBlob(dk, "hub_alpha", "other_profile", shaHex, sealed); !errors.Is(err, ErrDecryptFailed) {
		t.Fatalf("blob tampered profile_id: want ErrDecryptFailed, got %v", err)
	}
	corrupted := append([]byte(nil), sealed...)
	corrupted[len(corrupted)-1] ^= 0xff
	if _, err := DecryptBlob(dk, "hub_alpha", "default", shaHex, corrupted); !errors.Is(err, ErrDecryptFailed) {
		t.Fatalf("corrupted blob ciphertext: want ErrDecryptFailed, got %v", err)
	}
}

func TestPairingURIValidationAndProbe(t *testing.T) {
	validFP := "sha256:" + strings.Repeat("a", 64)
	p := PairingPayload{
		V:          2,
		HubID:      "hub_0123456789abcdef",
		HubName:    "MacBook Pro · 云枢",
		URLs:       []string{"https://192.168.1.10:8787/", "https://100.64.1.5:8787"},
		CertFP:     validFP,
		WebEnabled: true,
		IssuedAt:   "2026-12-10T09:00:00+08:00",
	}
	uri, err := EncodePairingURI(p)
	if err != nil {
		t.Fatalf("EncodePairingURI: %v", err)
	}
	parsed, err := ParsePairingURI(uri)
	if err != nil {
		t.Fatalf("ParsePairingURI: %v", err)
	}
	if parsed.HubID != p.HubID || len(parsed.URLs) != 2 || parsed.URLs[0] != "https://192.168.1.10:8787" || parsed.CertFP != validFP {
		t.Fatalf("unexpected parsed payload: %+v", parsed)
	}

	// Negative pairing URI cases (CONTRACT.md §1.2).
	makeURI := func(obj map[string]any) string {
		raw, _ := json.Marshal(obj)
		return "yunshu-sync://v2?data=" + base64.RawURLEncoding.EncodeToString(raw)
	}
	badURIs := []struct {
		name string
		uri  string
	}{
		{"wrong scheme", "https://example.com/?data=abc"},
		{"wrong version", makeURI(map[string]any{"v": 1, "hub_id": "h1", "urls": []string{"https://127.0.0.1:8787"}})},
		{"empty hub_id", makeURI(map[string]any{"v": 2, "hub_id": "", "urls": []string{"https://127.0.0.1:8787"}})},
		{"userinfo in url", makeURI(map[string]any{"v": 2, "hub_id": "h1", "urls": []string{"https://user:pass@127.0.0.1:8787"}})},
		{"query in url", makeURI(map[string]any{"v": 2, "hub_id": "h1", "urls": []string{"https://127.0.0.1:8787?token=secret"}})},
		{"fragment in url", makeURI(map[string]any{"v": 2, "hub_id": "h1", "urls": []string{"https://127.0.0.1:8787#frag"}})},
		{"invalid cert_fp uppercase", makeURI(map[string]any{"v": 2, "hub_id": "h1", "urls": []string{"https://127.0.0.1:8787"}, "cert_fp": "sha256:" + strings.Repeat("A", 64)})},
		{"unknown secret field rejected", makeURI(map[string]any{"v": 2, "hub_id": "h1", "urls": []string{"https://127.0.0.1:8787"}, "password": "leak"})},
	}
	for _, tc := range badURIs {
		if _, err := ParsePairingURI(tc.uri); !errors.Is(err, ErrInvalidPairingURI) {
			t.Fatalf("case %s: expected ErrInvalidPairingURI, got %v", tc.name, err)
		}
	}

	// Parallel ProbeBestURL selects reachable httptest hub even when dead URLs appear first.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/healthz" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(HubHealth{
			OK:        true,
			Service:   "yunshu-hub",
			Version:   "2.0.0",
			HubID:     "hub_probe_1",
			HubName:   "Test Hub",
			KDFSalt:   base64.RawURLEncoding.EncodeToString([]byte("0123456789abcdef")),
			KDFParams: fastTestKDFParams(),
		})
	}))
	defer srv.Close()

	res, err := ProbeBestURL(context.Background(), []string{
		"http://127.0.0.1:1",
		srv.URL,
	}, "", netproxy.ProxyConfig{BypassPrivateLAN: true}, time.Now)
	if err != nil {
		t.Fatalf("ProbeBestURL: %v", err)
	}
	if !res.Reachable || res.URL != srv.URL || res.Health == nil || res.Health.HubID != "hub_probe_1" {
		t.Fatalf("unexpected probe result: %+v", res)
	}
}

func TestTLSFingerprintPinningStrictness(t *testing.T) {
	tlsSrv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(HubHealth{
			OK:        true,
			Service:   "yunshu-hub",
			Version:   "2.0.0",
			HubID:     "hub_tls",
			HubName:   "TLS Hub",
			KDFSalt:   base64.RawURLEncoding.EncodeToString([]byte("0123456789abcdef")),
			KDFParams: fastTestKDFParams(),
		})
	}))
	defer tlsSrv.Close()

	goodFP := CertFingerprintFromDER(tlsSrv.Certificate().Raw)
	res, err := ProbeHub(context.Background(), tlsSrv.URL, goodFP, netproxy.ProxyConfig{BypassPrivateLAN: true}, time.Now)
	if err != nil || !res.Reachable {
		t.Fatalf("expected pinned TLS probe to succeed, got res=%+v err=%v", res, err)
	}

	// Negative: wrong SHA-256 fingerprint MUST fail with explicit ErrCertFingerprintMismatch!
	wrongFP := "sha256:" + strings.Repeat("0", 64)
	if wrongFP == goodFP {
		wrongFP = "sha256:" + strings.Repeat("f", 64)
	}
	_, err = ProbeHub(context.Background(), tlsSrv.URL, wrongFP, netproxy.ProxyConfig{BypassPrivateLAN: true}, time.Now)
	if !errors.Is(err, ErrCertFingerprintMismatch) {
		t.Fatalf("expected ErrCertFingerprintMismatch on wrong cert_fp, got %v", err)
	}
}

func TestCustodyMultiProfileIsolation(t *testing.T) {
	custody := NewMemoryCustody()
	bundleA := CustodyBundle{RefreshToken: "ref_A", KEKBase64: "kek_A", DataKeyBase64: "dk_A"}
	bundleB := CustodyBundle{RefreshToken: "ref_B", KEKBase64: "kek_B", DataKeyBase64: "dk_B"}

	if err := custody.Save("profile_a", "hub_1", bundleA); err != nil {
		t.Fatal(err)
	}
	if err := custody.Save("profile_b", "hub_1", bundleB); err != nil {
		t.Fatal(err)
	}

	gotA, err := custody.Load("profile_a", "hub_1")
	if err != nil || gotA != bundleA {
		t.Fatalf("profile_a load mismatch: %+v err=%v", gotA, err)
	}
	gotB, err := custody.Load("profile_b", "hub_1")
	if err != nil || gotB != bundleB {
		t.Fatalf("profile_b load mismatch: %+v err=%v", gotB, err)
	}
	if _, err := custody.Load("profile_c", "hub_1"); !errors.Is(err, ErrCustodyNotFound) {
		t.Fatalf("profile_c should not see any credentials, got %v", err)
	}

	if err := custody.Delete("profile_a", "hub_1"); err != nil {
		t.Fatal(err)
	}
	if _, err := custody.Load("profile_a", "hub_1"); !errors.Is(err, ErrCustodyNotFound) {
		t.Fatalf("profile_a should be deleted, got %v", err)
	}
	if stillB, err := custody.Load("profile_b", "hub_1"); err != nil || stillB != bundleB {
		t.Fatalf("deleting profile_a must not affect profile_b: %+v err=%v", stillB, err)
	}
}

type unavailablePrimaryCustody struct{}

func (unavailablePrimaryCustody) Mode() string { return "macos_keychain" }
func (unavailablePrimaryCustody) Save(string, string, CustodyBundle) error {
	return ErrCustodyUnavailable
}
func (unavailablePrimaryCustody) Load(string, string) (CustodyBundle, error) {
	return CustodyBundle{}, ErrCustodyUnavailable
}
func (unavailablePrimaryCustody) Delete(string, string) error {
	return ErrCustodyUnavailable
}

func TestFallbackCustodyModeReflectsRuntimeFallback(t *testing.T) {
	fc := NewFallbackCustody(unavailablePrimaryCustody{})
	if got := fc.Mode(); got != "macos_keychain" {
		t.Fatalf("initial Mode() = %q, want macos_keychain", got)
	}
	bundle := CustodyBundle{RefreshToken: "ref_fb", KEKBase64: "kek_fb", DataKeyBase64: "dk_fb"}
	if err := fc.Save("default", "hub_1", bundle); err != nil {
		t.Fatalf("Save fallback failed: %v", err)
	}
	if got := fc.Mode(); got != "memory_fallback" {
		t.Fatalf("Mode() after fallback = %q, want memory_fallback", got)
	}
	got, err := fc.Load("default", "hub_1")
	if err != nil || got != bundle {
		t.Fatalf("Load fallback mismatch: %+v err=%v", got, err)
	}
}
