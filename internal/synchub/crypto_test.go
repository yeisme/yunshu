package synchub

import (
	"bytes"
	"testing"
)

func testKDFParams() KDFParams {
	return KDFParams{
		MemoryKiB:   64,
		Iterations:  1,
		Parallelism: 1,
		KeyLen:      32,
	}
}

func TestCryptoArgon2idHKDFAndDataKeyWrap(t *testing.T) {
	params := testKDFParams()
	salt := []byte("0123456789abcdef")

	auth1, kek1, err := DeriveFromPassword("hunter2-strong-pass", salt, params)
	if err != nil {
		t.Fatalf("DeriveFromPassword: %v", err)
	}
	auth2, kek2, err := DeriveFromPassword("hunter2-strong-pass", salt, params)
	if err != nil {
		t.Fatalf("DeriveFromPassword repeat: %v", err)
	}
	if !bytes.Equal(auth1, auth2) || !bytes.Equal(kek1, kek2) {
		t.Fatal("expected deterministic Argon2id+HKDF key derivation")
	}
	if bytes.Equal(auth1, kek1) {
		t.Fatal("domain separation failed: authKey == kek")
	}

	// Separate E2EE passphrase derives an independent KEK.
	sepKEK, err := DeriveSeparateKEK("separate-e2ee-secret", []byte("fedcba9876543210"), params)
	if err != nil {
		t.Fatalf("DeriveSeparateKEK: %v", err)
	}
	if bytes.Equal(sepKEK, kek1) {
		t.Fatal("separate E2EE KEK should differ from single-password KEK")
	}

	// Server verifier check + negative test.
	serverSalt := []byte("server-salt-16b!")
	verifier, err := HashAuthKey(auth1, serverSalt, params)
	if err != nil {
		t.Fatalf("HashAuthKey: %v", err)
	}
	if !VerifyAuthKey(auth1, serverSalt, verifier, params) {
		t.Fatal("VerifyAuthKey rejected valid authKey")
	}
	wrongAuth, _, err := DeriveFromPassword("wrong-pass", salt, params)
	if err != nil {
		t.Fatal(err)
	}
	if VerifyAuthKey(wrongAuth, serverSalt, verifier, params) {
		t.Fatal("VerifyAuthKey accepted wrong password")
	}

	// DataKey wrap/unwrap roundtrip + wrong AAD / wrong KEK rejection.
	dataKey, err := RandomBytes(32)
	if err != nil {
		t.Fatal(err)
	}
	wrapped, nonce, err := WrapDataKey(kek1, dataKey, "hub_test_123")
	if err != nil {
		t.Fatalf("WrapDataKey: %v", err)
	}
	unwrapped, err := UnwrapDataKey(kek1, wrapped, nonce, "hub_test_123")
	if err != nil {
		t.Fatalf("UnwrapDataKey: %v", err)
	}
	if !bytes.Equal(dataKey, unwrapped) {
		t.Fatal("unwrapped DataKey does not match original")
	}
	if _, err := UnwrapDataKey(kek1, wrapped, nonce, "hub_other"); err == nil {
		t.Fatal("expected UnwrapDataKey with wrong hubID AAD to fail")
	}
	if _, err := UnwrapDataKey(sepKEK, wrapped, nonce, "hub_test_123"); err == nil {
		t.Fatal("expected UnwrapDataKey with wrong KEK to fail")
	}
}
