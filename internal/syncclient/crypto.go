package syncclient

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
)

const (
	DefaultArgon2MemoryKiB   uint32 = 65536 // 64 MiB
	DefaultArgon2Time        uint32 = 3     // 3 passes
	DefaultArgon2Parallelism uint8  = 1
	DefaultKeyLength         uint32 = 32 // 256-bit master_key & data_key
	DefaultSaltBytes                = 16
	WrappedKeyPrefix                = "v1:aes256gcm:"
	wrapKeyAAD                      = "yunshu:wrap:v1"
)

var (
	ErrKeyLocked         = errors.New("syncclient: E2E data key is locked (not loaded in memory)")
	ErrInvalidKDFParams  = errors.New("syncclient: invalid KDF parameters")
	ErrInvalidWrappedKey = errors.New("syncclient: invalid wrapped data key")
	ErrDecryptionFailed  = errors.New("syncclient: AES-256-GCM authentication or decryption failed")
)

// KDFParams captures the public Argon2id parameters stored on the server alongside
// wrapped_data_key so a second device can re-derive master_key locally from password.
// Neither master_key nor data_key ever leaves the device.
type KDFParams struct {
	Alg         string `json:"alg"`            // "argon2id"
	MemoryKiB   uint32 `json:"m"`              // KiB, default 65536
	Time        uint32 `json:"t"`              // passes, default 3
	Parallelism uint8  `json:"p"`              // lanes, default 1
	Salt        string `json:"salt"`           // base64-encoded random salt (>= 16 bytes)
	KeyLen      uint32 `json:"key_len"`        // 32 bytes (256-bit)
	Wrap        string `json:"wrap,omitempty"` // "aes-256-gcm"
}

// PayloadAAD binds an AES-256-GCM encrypted sync payload to its entity identity
// and key version, preventing cross-entity ciphertext substitution by an untrusted server.
type PayloadAAD struct {
	EntityType string
	EntityID   string
	KeyVersion int
}

func (a PayloadAAD) bytes() []byte {
	kv := a.KeyVersion
	if kv <= 0 {
		kv = 1
	}
	return []byte(fmt.Sprintf("yunshu:sync:v1|%s|%s|%d", a.EntityType, a.EntityID, kv))
}

// NewDefaultKDFParams generates Argon2id parameters with a fresh 16-byte cryptographic salt.
func NewDefaultKDFParams() (KDFParams, error) {
	return NewKDFParams(DefaultArgon2MemoryKiB, DefaultArgon2Time, DefaultArgon2Parallelism)
}

// NewKDFParams generates Argon2id parameters with explicit cost parameters and fresh 16-byte salt.
func NewKDFParams(memoryKiB, timeCost uint32, parallelism uint8) (KDFParams, error) {
	salt := make([]byte, DefaultSaltBytes)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return KDFParams{}, fmt.Errorf("generate kdf salt: %w", err)
	}
	p := KDFParams{
		Alg:         "argon2id",
		MemoryKiB:   memoryKiB,
		Time:        timeCost,
		Parallelism: parallelism,
		Salt:        base64.StdEncoding.EncodeToString(salt),
		KeyLen:      DefaultKeyLength,
		Wrap:        "aes-256-gcm",
	}
	if err := p.Validate(); err != nil {
		return KDFParams{}, err
	}
	return p, nil
}

// Validate checks that KDF parameters are well-formed for Argon2id 256-bit key derivation.
func (p KDFParams) Validate() error {
	if strings.ToLower(strings.TrimSpace(p.Alg)) != "argon2id" {
		return fmt.Errorf("%w: unsupported alg %q (require argon2id)", ErrInvalidKDFParams, p.Alg)
	}
	if p.Time < 1 {
		return fmt.Errorf("%w: time cost must be >= 1", ErrInvalidKDFParams)
	}
	if p.Parallelism < 1 {
		return fmt.Errorf("%w: parallelism must be >= 1", ErrInvalidKDFParams)
	}
	if p.MemoryKiB < 8*uint32(p.Parallelism) {
		return fmt.Errorf("%w: memory %d KiB too small for p=%d", ErrInvalidKDFParams, p.MemoryKiB, p.Parallelism)
	}
	keyLen := p.KeyLen
	if keyLen == 0 {
		keyLen = DefaultKeyLength
	}
	if keyLen != DefaultKeyLength {
		return fmt.Errorf("%w: key_len must be 32 bytes", ErrInvalidKDFParams)
	}
	salt, err := base64.StdEncoding.DecodeString(strings.TrimSpace(p.Salt))
	if err != nil || len(salt) < DefaultSaltBytes {
		return fmt.Errorf("%w: salt must be base64 of at least %d bytes", ErrInvalidKDFParams, DefaultSaltBytes)
	}
	return nil
}

// DeriveMasterKey derives the 32-byte master_key locally from password using Argon2id.
func DeriveMasterKey(password string, params KDFParams) ([]byte, error) {
	if password == "" {
		return nil, fmt.Errorf("%w: password is empty", ErrInvalidKDFParams)
	}
	if err := params.Validate(); err != nil {
		return nil, err
	}
	salt, err := base64.StdEncoding.DecodeString(strings.TrimSpace(params.Salt))
	if err != nil {
		return nil, fmt.Errorf("%w: decode salt: %v", ErrInvalidKDFParams, err)
	}
	keyLen := params.KeyLen
	if keyLen == 0 {
		keyLen = DefaultKeyLength
	}
	return Argon2idKey([]byte(password), salt, params.Time, params.MemoryKiB, params.Parallelism, keyLen), nil
}

// GenerateDataKey generates a cryptographically random 256-bit AES data key.
func GenerateDataKey() ([]byte, error) {
	dk := make([]byte, DefaultKeyLength)
	if _, err := io.ReadFull(rand.Reader, dk); err != nil {
		return nil, fmt.Errorf("generate data key: %w", err)
	}
	return dk, nil
}

// WrapDataKey encrypts dataKey using masterKey via AES-256-GCM with a fresh 96-bit nonce.
// Output format: "v1:aes256gcm:" + base64(nonce || ciphertext || tag).
func WrapDataKey(masterKey, dataKey []byte) (string, error) {
	if len(masterKey) != int(DefaultKeyLength) {
		return "", fmt.Errorf("%w: master_key must be 32 bytes", ErrInvalidWrappedKey)
	}
	if len(dataKey) != int(DefaultKeyLength) {
		return "", fmt.Errorf("%w: data_key must be 32 bytes", ErrInvalidWrappedKey)
	}
	block, err := aes.NewCipher(masterKey)
	if err != nil {
		return "", fmt.Errorf("aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("aes-gcm: %w", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", fmt.Errorf("wrap nonce: %w", err)
	}
	sealed := gcm.Seal(nonce, nonce, dataKey, []byte(wrapKeyAAD))
	return WrappedKeyPrefix + base64.StdEncoding.EncodeToString(sealed), nil
}

// UnwrapDataKey decrypts wrappedDataKey using masterKey via AES-256-GCM.
func UnwrapDataKey(masterKey []byte, wrapped string) ([]byte, error) {
	if len(masterKey) != int(DefaultKeyLength) {
		return nil, fmt.Errorf("%w: master_key must be 32 bytes", ErrInvalidWrappedKey)
	}
	if !strings.HasPrefix(wrapped, WrappedKeyPrefix) {
		return nil, fmt.Errorf("%w: unsupported format prefix", ErrInvalidWrappedKey)
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(wrapped, WrappedKeyPrefix))
	if err != nil {
		return nil, fmt.Errorf("%w: invalid base64", ErrInvalidWrappedKey)
	}
	block, err := aes.NewCipher(masterKey)
	if err != nil {
		return nil, fmt.Errorf("aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("aes-gcm: %w", err)
	}
	nonceSize := gcm.NonceSize()
	if len(raw) <= nonceSize+gcm.Overhead() {
		return nil, fmt.Errorf("%w: ciphertext truncated", ErrInvalidWrappedKey)
	}
	nonce := raw[:nonceSize]
	ct := raw[nonceSize:]
	plain, err := gcm.Open(nil, nonce, ct, []byte(wrapKeyAAD))
	if err != nil {
		return nil, fmt.Errorf("%w: unwrap data key failed", ErrDecryptionFailed)
	}
	if len(plain) != int(DefaultKeyLength) {
		ZeroBytes(plain)
		return nil, fmt.Errorf("%w: unexpected unwrapped key length %d", ErrInvalidWrappedKey, len(plain))
	}
	return plain, nil
}

// EncryptPayload encrypts plaintext with AES-256-GCM using a fresh 96-bit nonce and AAD.
func EncryptPayload(dataKey []byte, aad PayloadAAD, plaintext []byte) (ciphertextB64, nonceB64 string, err error) {
	if len(dataKey) != int(DefaultKeyLength) {
		return "", "", ErrKeyLocked
	}
	block, err := aes.NewCipher(dataKey)
	if err != nil {
		return "", "", fmt.Errorf("aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", fmt.Errorf("aes-gcm: %w", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", "", fmt.Errorf("payload nonce: %w", err)
	}
	sealed := gcm.Seal(nil, nonce, plaintext, aad.bytes())
	return base64.StdEncoding.EncodeToString(sealed), base64.StdEncoding.EncodeToString(nonce), nil
}

// DecryptPayload authenticates and decrypts an AES-256-GCM sync payload with AAD.
func DecryptPayload(dataKey []byte, aad PayloadAAD, ciphertextB64, nonceB64 string) ([]byte, error) {
	if len(dataKey) != int(DefaultKeyLength) {
		return nil, ErrKeyLocked
	}
	ct, err := base64.StdEncoding.DecodeString(strings.TrimSpace(ciphertextB64))
	if err != nil {
		return nil, fmt.Errorf("%w: decode ciphertext: %v", ErrDecryptionFailed, err)
	}
	nonce, err := base64.StdEncoding.DecodeString(strings.TrimSpace(nonceB64))
	if err != nil {
		return nil, fmt.Errorf("%w: decode nonce: %v", ErrDecryptionFailed, err)
	}
	block, err := aes.NewCipher(dataKey)
	if err != nil {
		return nil, fmt.Errorf("aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("aes-gcm: %w", err)
	}
	if len(nonce) != gcm.NonceSize() {
		return nil, fmt.Errorf("%w: invalid nonce length %d", ErrDecryptionFailed, len(nonce))
	}
	plain, err := gcm.Open(nil, nonce, ct, aad.bytes())
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrDecryptionFailed, err)
	}
	return plain, nil
}

// ZeroBytes overwrites sensitive byte slices in memory.
func ZeroBytes(b []byte) {
	for i := range b {
		b[i] = 0
	}
}

// KeyRing keeps the unwrapped E2E data_key strictly in volatile process memory.
// Keys never leave the device and are never persisted to SQLite or files.
type KeyRing struct {
	mu         sync.RWMutex
	dataKey    []byte
	keyVersion int
}

// NewKeyRing creates an empty (locked) in-memory KeyRing.
func NewKeyRing() *KeyRing {
	return &KeyRing{keyVersion: 1}
}

// SetDataKey stores a private copy of dataKey in memory and zeroes any previous key.
func (k *KeyRing) SetDataKey(dk []byte, version int) error {
	if len(dk) != int(DefaultKeyLength) {
		return fmt.Errorf("%w: data key must be 32 bytes", ErrInvalidWrappedKey)
	}
	if version <= 0 {
		version = 1
	}
	cp := make([]byte, len(dk))
	copy(cp, dk)

	k.mu.Lock()
	ZeroBytes(k.dataKey)
	k.dataKey = cp
	k.keyVersion = version
	k.mu.Unlock()
	return nil
}

// Unlocked reports whether a 256-bit data key is currently loaded in RAM.
func (k *KeyRing) Unlocked() bool {
	k.mu.RLock()
	ok := len(k.dataKey) == int(DefaultKeyLength)
	k.mu.RUnlock()
	return ok
}

// KeyVersion returns the active key version (>= 1).
func (k *KeyRing) KeyVersion() int {
	k.mu.RLock()
	v := k.keyVersion
	k.mu.RUnlock()
	if v <= 0 {
		return 1
	}
	return v
}

// Encrypt encrypts plaintext under the active in-memory data key.
func (k *KeyRing) Encrypt(entityType, entityID string, plaintext []byte) (ciphertextB64, nonceB64 string, keyVersion int, err error) {
	k.mu.RLock()
	defer k.mu.RUnlock()
	if len(k.dataKey) != int(DefaultKeyLength) {
		return "", "", 0, ErrKeyLocked
	}
	kv := k.keyVersion
	if kv <= 0 {
		kv = 1
	}
	ct, nonce, err := EncryptPayload(k.dataKey, PayloadAAD{
		EntityType: entityType,
		EntityID:   entityID,
		KeyVersion: kv,
	}, plaintext)
	return ct, nonce, kv, err
}

// Decrypt decrypts ciphertext under the active in-memory data key.
func (k *KeyRing) Decrypt(entityType, entityID string, keyVersion int, ciphertextB64, nonceB64 string) ([]byte, error) {
	k.mu.RLock()
	defer k.mu.RUnlock()
	if len(k.dataKey) != int(DefaultKeyLength) {
		return nil, ErrKeyLocked
	}
	return DecryptPayload(k.dataKey, PayloadAAD{
		EntityType: entityType,
		EntityID:   entityID,
		KeyVersion: keyVersion,
	}, ciphertextB64, nonceB64)
}

// Lock wipes the in-memory data key.
func (k *KeyRing) Lock() {
	k.mu.Lock()
	ZeroBytes(k.dataKey)
	k.dataKey = nil
	k.mu.Unlock()
}
