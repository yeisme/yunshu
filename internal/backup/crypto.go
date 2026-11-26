package backup

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"yunshu/internal/syncclient"
)

const (
	defaultKDFMemoryKiB uint32 = 16384
	defaultKDFTime      uint32 = 2
	defaultKDFParallel  uint8  = 1
	defaultKeyLength           = 32
)

// KDFParams is stored in a manifest and contains no secret material.
type KDFParams struct {
	Alg         string `json:"alg"`
	MemoryKiB   uint32 `json:"memory_kib"`
	Time        uint32 `json:"time"`
	Parallelism uint8  `json:"parallelism"`
	Salt        string `json:"salt"`
	KeyLen      uint32 `json:"key_len"`
}

func newKDFParams() (KDFParams, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return KDFParams{}, fmt.Errorf("backup salt: %w", err)
	}
	p := KDFParams{Alg: "argon2id", MemoryKiB: defaultKDFMemoryKiB, Time: defaultKDFTime, Parallelism: defaultKDFParallel, Salt: base64.RawStdEncoding.EncodeToString(salt), KeyLen: defaultKeyLength}
	return p, p.Validate()
}

func (p KDFParams) Validate() error {
	if strings.ToLower(strings.TrimSpace(p.Alg)) != "argon2id" {
		return fmt.Errorf("unsupported backup KDF %q", p.Alg)
	}
	if p.MemoryKiB < 8*uint32(p.Parallelism) || p.Time < 1 || p.Parallelism < 1 || p.KeyLen != defaultKeyLength {
		return errors.New("invalid Argon2id backup parameters")
	}
	salt, err := base64.RawStdEncoding.DecodeString(p.Salt)
	if err != nil || len(salt) < 16 {
		return errors.New("backup KDF salt must be at least 16 bytes")
	}
	return nil
}

func deriveKey(mnemonic string, p KDFParams) ([]byte, error) {
	if strings.TrimSpace(mnemonic) == "" {
		return nil, errors.New("mnemonic is required")
	}
	if err := p.Validate(); err != nil {
		return nil, err
	}
	salt, err := base64.RawStdEncoding.DecodeString(p.Salt)
	if err != nil {
		return nil, err
	}
	// Normalize spaces so a copied mnemonic with line wrapping derives the same key.
	password := []byte(NormalizeMnemonic(mnemonic))
	key := syncclient.Argon2idKey(password, salt, p.Time, p.MemoryKiB, p.Parallelism, p.KeyLen)
	return key, nil
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// NormalizeMnemonic makes recovery input robust to copied whitespace while
// preserving word order and case-insensitive English words.
func NormalizeMnemonic(mnemonic string) string {
	words := strings.Fields(strings.ToLower(strings.TrimSpace(mnemonic)))
	return strings.Join(words, " ")
}

var mnemonicWords = []string{
	"amber", "anchor", "apple", "april", "arc", "badge", "bamboo", "basket",
	"beacon", "berry", "birch", "blade", "blossom", "blue", "bridge", "candle",
	"cedar", "circle", "cloud", "coral", "crane", "dawn", "delta", "dune",
	"echo", "ember", "falcon", "fern", "field", "flame", "forest", "fox",
	"garden", "globe", "grain", "harbor", "hazel", "hill", "island", "jade",
	"jasmine", "kite", "lake", "lantern", "lemon", "linen", "maple", "marble",
	"meadow", "mint", "moon", "moss", "ocean", "olive", "orbit", "pearl",
	"pine", "planet", "plum", "pond", "rain", "raven", "reef", "river",
	"saffron", "sage", "sand", "shadow", "silver", "snow", "solar", "sparrow",
	"spring", "stone", "sunset", "tiger", "trail", "violet", "walnut", "willow",
}

// GenerateMnemonic returns a 12-word recovery phrase. The phrase is never
// persisted by the backup package, so callers should show it once and store it
// in an approved password manager or offline recovery record.
func GenerateMnemonic() (string, error) {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	words := make([]string, len(buf))
	for i, b := range buf {
		words[i] = mnemonicWords[int(b)%len(mnemonicWords)]
	}
	return strings.Join(words, " "), nil
}
