package syncclient

import (
	"bytes"
	"encoding/hex"
	"testing"
)

// TestArgon2idRFC9106Vectors verifies our pure-Go Argon2id implementation byte-for-byte
// against the official RFC 9106 Section 5.3 / golang.org/x/crypto/argon2 KAT vectors.
func TestArgon2idRFC9106Vectors(t *testing.T) {
	katPass := bytes.Repeat([]byte{0x01}, 32)
	katSalt := bytes.Repeat([]byte{0x02}, 16)
	katSecret := bytes.Repeat([]byte{0x03}, 8)
	katAAD := bytes.Repeat([]byte{0x04}, 12)
	wantKAT := "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659"

	gotKAT := argon2idDerive(katPass, katSalt, katSecret, katAAD, 3, 32, 4, 32)
	if hex.EncodeToString(gotKAT) != wantKAT {
		t.Fatalf("RFC 9106 Section 5.3 KAT mismatch:\n got: %s\nwant: %s", hex.EncodeToString(gotKAT), wantKAT)
	}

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

	buf := []byte{1, 2, 3, 4}
	ZeroBytes(buf)
	for i, b := range buf {
		if b != 0 {
			t.Fatalf("ZeroBytes[%d] = %d, want 0", i, b)
		}
	}
}
