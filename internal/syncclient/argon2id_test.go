package syncclient

import (
	"bytes"
	"encoding/hex"
	"strings"
	"testing"
	"time"
)

// TestArgon2idRFC9106Vectors verifies our pure-Go Argon2id implementation byte-for-byte
// against the official RFC 9106 Section 5.3 / golang.org/x/crypto/argon2 KAT vectors.
func TestArgon2idRFC9106Vectors(t *testing.T) {
	// Official RFC 9106 Section 5.3 Argon2id KAT (t=3, m=32 KiB, p=4, tagLen=32).
	katPass := bytes.Repeat([]byte{0x01}, 32)
	katSalt := bytes.Repeat([]byte{0x02}, 16)
	katSecret := bytes.Repeat([]byte{0x03}, 8)
	katAAD := bytes.Repeat([]byte{0x04}, 12)
	wantKAT := "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659"

	gotKAT := argon2idDerive(katPass, katSalt, katSecret, katAAD, 3, 32, 4, 32)
	if hex.EncodeToString(gotKAT) != wantKAT {
		t.Fatalf("RFC 9106 Section 5.3 KAT mismatch:\n got: %s\nwant: %s", hex.EncodeToString(gotKAT), wantKAT)
	}

	// Standard password/salt vectors from golang.org/x/crypto/argon2/argon2_test.go.
	vectors := []struct {
		time    uint32
		memory  uint32
		threads uint8
		wantHex string
	}{
		{time: 2, memory: 64, threads: 2, wantHex: "350ac37222f436ccb5c0972f1ebd3bf6b958bf2071841362"},
		{time: 3, memory: 256, threads: 2, wantHex: "4668d30ac4187e6878eedeacf0fd83c5a0a30db2cc16ef0b"},
		{time: 4, memory: 4096, threads: 4, wantHex: "145db9733a9f4ee43edf33c509be96b934d505a4efb33c5a"},
		{time: 4, memory: 1024, threads: 8, wantHex: "8dafa8e004f8ea96bf7c0f93eecf67a6047476143d15577f"},
		{time: 2, memory: 64, threads: 3, wantHex: "4a15b31aec7c2590b87d1f520be7d96f56658172deaa3079"},
		{time: 3, memory: 1024, threads: 6, wantHex: "1640b932f4b60e272f5d2207b9a9c626ffa1bd88d2349016"},
	}
	for i, v := range vectors {
		wantLen := uint32(len(v.wantHex) / 2)
		got := Argon2idKey([]byte("password"), []byte("somesalt"), v.time, v.memory, v.threads, wantLen)
		if hex.EncodeToString(got) != v.wantHex {
			t.Errorf("vector %d (t=%d,m=%d,p=%d): got %s, want %s", i, v.time, v.memory, v.threads, hex.EncodeToString(got), v.wantHex)
		}
	}
}

func TestE2EKeyWrapAndPayloadAES256GCM(t *testing.T) {
	params, err := NewDefaultKDFParams()
	if err != nil {
		t.Fatalf("NewDefaultKDFParams: %v", err)
	}
	password := "maple-harbor-quartz-791!"

	start := time.Now()
	masterKey, err := DeriveMasterKey(password, params)
	if err != nil {
		t.Fatalf("DeriveMasterKey: %v", err)
	}
	t.Logf("Argon2id default (m=%d KiB, t=%d, p=%d) derived in %v", params.MemoryKiB, params.Time, params.Parallelism, time.Since(start))
	defer ZeroBytes(masterKey)

	dataKey, err := GenerateDataKey()
	if err != nil {
		t.Fatalf("GenerateDataKey: %v", err)
	}
	defer ZeroBytes(dataKey)

	wrapped, err := WrapDataKey(masterKey, dataKey)
	if err != nil {
		t.Fatalf("WrapDataKey: %v", err)
	}
	if !strings.HasPrefix(wrapped, WrappedKeyPrefix) {
		t.Fatalf("unexpected wrapped prefix: %s", wrapped)
	}

	unwrapped, err := UnwrapDataKey(masterKey, wrapped)
	if err != nil {
		t.Fatalf("UnwrapDataKey: %v", err)
	}
	defer ZeroBytes(unwrapped)
	if !bytes.Equal(unwrapped, dataKey) {
		t.Fatalf("unwrapped data_key does not match original")
	}

	// Wrong password must fail AES-GCM authentication.
	wrongMaster, err := DeriveMasterKey("wrong-password-long-enough-123", params)
	if err != nil {
		t.Fatalf("DeriveMasterKey wrong: %v", err)
	}
	defer ZeroBytes(wrongMaster)
	if _, err := UnwrapDataKey(wrongMaster, wrapped); err == nil {
		t.Fatalf("expected unwrap failure with wrong password")
	}

	// Payload AES-256-GCM round-trip + AAD binding check.
	plaintext := []byte(`{"entry_id":"led_secret_1","amount_minor":987654,"merchant_name":"SecretCafe"}`)
	aad := PayloadAAD{EntityType: "ledger_entry", EntityID: "led_secret_1", KeyVersion: 1}
	ct, nonce, err := EncryptPayload(dataKey, aad, plaintext)
	if err != nil {
		t.Fatalf("EncryptPayload: %v", err)
	}
	if strings.Contains(ct, "987654") || strings.Contains(ct, "SecretCafe") {
		t.Fatalf("ciphertext leaked plaintext: %s", ct)
	}

	dec, err := DecryptPayload(dataKey, aad, ct, nonce)
	if err != nil {
		t.Fatalf("DecryptPayload: %v", err)
	}
	if !bytes.Equal(dec, plaintext) {
		t.Fatalf("decrypted mismatch: got %s", dec)
	}

	// Swapping entity_id AAD must fail decryption.
	tamperedAAD := PayloadAAD{EntityType: "ledger_entry", EntityID: "led_other", KeyVersion: 1}
	if _, err := DecryptPayload(dataKey, tamperedAAD, ct, nonce); err == nil {
		t.Fatalf("expected AAD mismatch to fail GCM authentication")
	}
}

func TestTokenCustodyMemoryAndKeychainBoundary(t *testing.T) {
	kc := NewMemoryKeychain()
	tc := NewTokenCustody(kc, "com.yunshu.test.refresh")

	now := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)
	ref, err := tc.StoreSession("usr_1", "dev_1", "ys_at_memory_only", now.Add(15*time.Minute), "ys_rt_keychain_only")
	if err != nil {
		t.Fatalf("StoreSession: %v", err)
	}
	if strings.Contains(ref, "ys_rt_keychain_only") || strings.Contains(ref, "ys_at_memory_only") {
		t.Fatalf("opaque ref must never contain raw tokens: %s", ref)
	}
	tok, expired := tc.AccessToken(now)
	if tok != "ys_at_memory_only" || expired {
		t.Fatalf("AccessToken: got (%q, %v)", tok, expired)
	}
	if _, expired := tc.AccessToken(now.Add(15 * time.Minute)); !expired {
		t.Fatalf("expected access token to be marked expired at TTL")
	}
	rt, err := tc.LoadRefreshToken()
	if err != nil || rt != "ys_rt_keychain_only" {
		t.Fatalf("LoadRefreshToken: got (%q, %v)", rt, err)
	}

	// Clearing RAM access token must keep Keychain refresh entry intact.
	tc.ClearAccessToken()
	if tc.HasAccessToken() {
		t.Fatalf("expected RAM access token cleared")
	}
	if rt2, err := tc.LoadRefreshToken(); err != nil || rt2 != "ys_rt_keychain_only" {
		t.Fatalf("expected refresh token still in keychain: (%q, %v)", rt2, err)
	}

	// ClearAll removes both RAM access token and Keychain item.
	if err := tc.ClearAll(); err != nil {
		t.Fatalf("ClearAll: %v", err)
	}
	if _, err := tc.LoadRefreshToken(); err != ErrKeychainItemNotFound {
		t.Fatalf("expected ErrKeychainItemNotFound after ClearAll, got %v", err)
	}
}
