package agentauth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"yunshu/internal/syncclient"
)

const (
	DefaultArgon2MemoryKiB   uint32 = 65536 // 64 MiB
	DefaultArgon2Time        uint32 = 3     // 3 passes
	DefaultArgon2Parallelism uint8  = 1
	DefaultKeyLength         uint32 = 32
	DefaultSaltBytes                = 16
	MinPassphraseLength             = 8
)

var (
	kdfMu              sync.RWMutex
	activeKDFMemoryKiB uint32 = DefaultArgon2MemoryKiB
	activeKDFTime      uint32 = DefaultArgon2Time
	activeKDFParallel  uint8  = DefaultArgon2Parallelism
)

// SetKDFParamsForTest overrides Argon2id cost parameters for fast unit tests
// and returns a restore function. Production callers must never call this.
func SetKDFParamsForTest(memoryKiB, timeCost uint32, parallelism uint8) func() {
	kdfMu.Lock()
	prevM, prevT, prevP := activeKDFMemoryKiB, activeKDFTime, activeKDFParallel
	activeKDFMemoryKiB = memoryKiB
	activeKDFTime = timeCost
	activeKDFParallel = parallelism
	kdfMu.Unlock()
	return func() {
		kdfMu.Lock()
		activeKDFMemoryKiB, activeKDFTime, activeKDFParallel = prevM, prevT, prevP
		kdfMu.Unlock()
	}
}

// KDFParams stores the public Argon2id parameters in agent_vault.enc.
type KDFParams struct {
	Alg         string `json:"alg"`
	MemoryKiB   uint32 `json:"m"`
	Time        uint32 `json:"t"`
	Parallelism uint8  `json:"p"`
	Salt        string `json:"salt"`
	KeyLen      uint32 `json:"key_len"`
}

func newKDFParams() (KDFParams, error) {
	salt := make([]byte, DefaultSaltBytes)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return KDFParams{}, fmt.Errorf("generate vault kdf salt: %w", err)
	}
	kdfMu.RLock()
	m, t, p := activeKDFMemoryKiB, activeKDFTime, activeKDFParallel
	kdfMu.RUnlock()

	params := KDFParams{
		Alg:         "argon2id",
		MemoryKiB:   m,
		Time:        t,
		Parallelism: p,
		Salt:        base64.StdEncoding.EncodeToString(salt),
		KeyLen:      DefaultKeyLength,
	}
	if err := params.Validate(); err != nil {
		return KDFParams{}, err
	}
	return params, nil
}

// Validate checks that KDFParams are valid for Argon2id 256-bit derivation.
func (p KDFParams) Validate() error {
	if strings.ToLower(strings.TrimSpace(p.Alg)) != "argon2id" {
		return fmt.Errorf("%w: unsupported kdf alg %q", ErrVaultTampered, p.Alg)
	}
	if p.Time < 1 || p.Parallelism < 1 || p.MemoryKiB < 8*uint32(p.Parallelism) {
		return fmt.Errorf("%w: invalid kdf cost params", ErrVaultTampered)
	}
	if p.KeyLen != DefaultKeyLength {
		return fmt.Errorf("%w: invalid kdf key_len %d", ErrVaultTampered, p.KeyLen)
	}
	salt, err := base64.StdEncoding.DecodeString(strings.TrimSpace(p.Salt))
	if err != nil || len(salt) < DefaultSaltBytes {
		return fmt.Errorf("%w: invalid kdf salt", ErrVaultTampered)
	}
	return nil
}

func deriveVaultKey(passphrase string, params KDFParams) ([]byte, error) {
	if passphrase == "" {
		return nil, ErrInvalidPassphrase
	}
	if err := params.Validate(); err != nil {
		return nil, err
	}
	salt, err := base64.StdEncoding.DecodeString(strings.TrimSpace(params.Salt))
	if err != nil {
		return nil, fmt.Errorf("%w: decode salt: %v", ErrVaultTampered, err)
	}
	return syncclient.Argon2idKey([]byte(passphrase), salt, params.Time, params.MemoryKiB, params.Parallelism, params.KeyLen), nil
}

func encryptVaultBytes(passphrase string, plaintext []byte, updatedAt string) (encryptedVaultFile, error) {
	params, err := newKDFParams()
	if err != nil {
		return encryptedVaultFile{}, err
	}
	key, err := deriveVaultKey(passphrase, params)
	if err != nil {
		return encryptedVaultFile{}, err
	}
	defer syncclient.ZeroBytes(key)

	block, err := aes.NewCipher(key)
	if err != nil {
		return encryptedVaultFile{}, fmt.Errorf("vault aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return encryptedVaultFile{}, fmt.Errorf("vault aes-gcm: %w", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return encryptedVaultFile{}, fmt.Errorf("vault nonce: %w", err)
	}
	sealed := gcm.Seal(nil, nonce, plaintext, []byte(VaultAAD))
	return encryptedVaultFile{
		Version:       VaultFormatVersion,
		Alg:           "argon2id+aes-256-gcm",
		KDF:           params,
		NonceB64:      base64.StdEncoding.EncodeToString(nonce),
		CiphertextB64: base64.StdEncoding.EncodeToString(sealed),
		UpdatedAt:     updatedAt,
	}, nil
}

func decryptVaultBytes(passphrase string, env encryptedVaultFile) ([]byte, error) {
	if env.Version != VaultFormatVersion || env.Alg != "argon2id+aes-256-gcm" {
		return nil, fmt.Errorf("%w: unsupported vault envelope version=%d alg=%q", ErrVaultTampered, env.Version, env.Alg)
	}
	key, err := deriveVaultKey(passphrase, env.KDF)
	if err != nil {
		return nil, err
	}
	defer syncclient.ZeroBytes(key)

	nonce, err := base64.StdEncoding.DecodeString(strings.TrimSpace(env.NonceB64))
	if err != nil {
		return nil, fmt.Errorf("%w: invalid nonce", ErrVaultTampered)
	}
	ct, err := base64.StdEncoding.DecodeString(strings.TrimSpace(env.CiphertextB64))
	if err != nil {
		return nil, fmt.Errorf("%w: invalid ciphertext", ErrVaultTampered)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("vault aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("vault aes-gcm: %w", err)
	}
	if len(nonce) != gcm.NonceSize() {
		return nil, fmt.Errorf("%w: invalid nonce length", ErrVaultTampered)
	}
	plain, err := gcm.Open(nil, nonce, ct, []byte(VaultAAD))
	if err != nil {
		return nil, ErrInvalidPassphrase
	}
	return plain, nil
}

func generateEd25519Keypair() (ed25519.PublicKey, ed25519.PrivateKey, error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, fmt.Errorf("generate ed25519 keypair: %w", err)
	}
	return pub, priv, nil
}

func canonicalIndexMessage(payload indexPayload) ([]byte, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshal index payload: %w", err)
	}
	msg := make([]byte, 0, len(IndexSignDomain)+len(raw))
	msg = append(msg, IndexSignDomain...)
	msg = append(msg, raw...)
	return msg, nil
}

func signIndexPayload(priv ed25519.PrivateKey, pub ed25519.PublicKey, payload indexPayload) (signedIndexFile, error) {
	if len(priv) != ed25519.PrivateKeySize || len(pub) != ed25519.PublicKeySize {
		return signedIndexFile{}, fmt.Errorf("%w: invalid ed25519 key size", ErrVaultTampered)
	}
	msg, err := canonicalIndexMessage(payload)
	if err != nil {
		return signedIndexFile{}, err
	}
	sig := ed25519.Sign(priv, msg)
	return signedIndexFile{
		Version:      VaultFormatVersion,
		VerifyPubB64: base64.StdEncoding.EncodeToString(pub),
		Payload:      payload,
		SignatureB64: base64.StdEncoding.EncodeToString(sig),
	}, nil
}

func verifySignedIndex(idx signedIndexFile, expectedPubB64 string) error {
	if idx.Version != VaultFormatVersion || idx.Payload.Version != VaultFormatVersion {
		return fmt.Errorf("%w: unsupported index version", ErrVaultTampered)
	}
	pubB64 := strings.TrimSpace(idx.VerifyPubB64)
	if pubB64 == "" {
		return fmt.Errorf("%w: missing verify_pub_b64", ErrVaultTampered)
	}
	if exp := strings.TrimSpace(expectedPubB64); exp != "" && subtle.ConstantTimeCompare([]byte(pubB64), []byte(exp)) != 1 {
		return fmt.Errorf("%w: verify public key mismatch", ErrVaultTampered)
	}
	pub, err := base64.StdEncoding.DecodeString(pubB64)
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return fmt.Errorf("%w: invalid verify public key", ErrVaultTampered)
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(idx.SignatureB64))
	if err != nil || len(sig) != ed25519.SignatureSize {
		return fmt.Errorf("%w: invalid signature encoding", ErrVaultTampered)
	}
	msg, err := canonicalIndexMessage(idx.Payload)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrVaultTampered, err)
	}
	if !ed25519.Verify(ed25519.PublicKey(pub), msg, sig) {
		return ErrVaultTampered
	}
	return nil
}

func randomHex(nBytes int) (string, error) {
	b := make([]byte, nBytes)
	if _, err := io.ReadFull(rand.Reader, b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func saltedTokenHash(salt, rawToken string) string {
	sum := sha256.Sum256([]byte(salt + ":" + rawToken))
	return hex.EncodeToString(sum[:])
}

func legacyTokenHash(rawToken string) string {
	sum := sha256.Sum256([]byte(rawToken))
	return hex.EncodeToString(sum[:])
}

func verifyRecordToken(rec AgentKeyRecord, rawToken string) bool {
	if strings.TrimSpace(rec.TokenHash) == "" || rawToken == "" {
		return false
	}
	var candidate string
	if rec.HashScheme == HashSchemeLegacy || rec.Salt == "" {
		candidate = legacyTokenHash(rawToken)
	} else {
		candidate = saltedTokenHash(rec.Salt, rawToken)
	}
	if len(candidate) != len(rec.TokenHash) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(candidate), []byte(rec.TokenHash)) == 1
}

// PublicKeyFingerprint returns a short SHA-256 hex prefix of a base64 Ed25519 public key
// for audit trails and diagnostics.
func PublicKeyFingerprint(pubB64 string) string {
	raw := strings.TrimSpace(pubB64)
	if raw == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:8])
}

func writeFileAtomic(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create vault dir: %w", err)
	}
	tmp, err := os.CreateTemp(dir, ".agent_vault_tmp-*")
	if err != nil {
		return fmt.Errorf("create temp file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("chmod temp file: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp file: %w", err)
	}
	if err := os.Rename(tmpName, path); err != nil {
		return fmt.Errorf("rename temp file: %w", err)
	}
	cleanup = false
	return nil
}
