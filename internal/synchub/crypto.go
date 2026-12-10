package synchub

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"

	"yunshu/internal/kdf"
)

const (
	HKDFInfoVaultAuth = "yunshu-vault-auth-v2"
	HKDFInfoE2EEKEK   = "yunshu-e2ee-kek-v2"

	DataKeyAADPrefix  = "yunshu-datakey-v2|"
	EnvelopeAADPrefix = "yunshu-env-v2|"
	BlobAADPrefix     = "yunshu-blob-v2|"
)

// DeriveSubkeys derives domain-separated AuthKey and KEK (32 bytes each) from a 32-byte MasterKey using RFC 5869 HKDF-SHA256.
func DeriveSubkeys(masterKey, salt []byte) (authKey, kek []byte, err error) {
	if len(masterKey) == 0 {
		return nil, nil, fmt.Errorf("%w: masterKey cannot be empty", ErrInvalidArgument)
	}
	if len(salt) == 0 {
		return nil, nil, fmt.Errorf("%w: salt cannot be empty", ErrInvalidArgument)
	}
	authKey, err = hkdf.Key(sha256.New, masterKey, salt, HKDFInfoVaultAuth, 32)
	if err != nil {
		return nil, nil, err
	}
	kek, err = hkdf.Key(sha256.New, masterKey, salt, HKDFInfoE2EEKEK, 32)
	if err != nil {
		kdf.ZeroBytes(authKey)
		return nil, nil, err
	}
	return authKey, kek, nil
}

// DeriveFromPassword derives AuthKey and KEK from a master password, salt, and Argon2id parameters.
func DeriveFromPassword(password string, salt []byte, params KDFParams) (authKey, kek []byte, err error) {
	if password == "" {
		return nil, nil, fmt.Errorf("%w: password cannot be empty", ErrInvalidArgument)
	}
	if err := params.Validate(); err != nil {
		return nil, nil, err
	}
	if len(salt) == 0 {
		return nil, nil, fmt.Errorf("%w: salt cannot be empty", ErrInvalidArgument)
	}
	masterKey := kdf.Argon2idKey([]byte(password), salt, params.Iterations, params.MemoryKiB, params.Parallelism, params.KeyLen)
	defer kdf.ZeroBytes(masterKey)
	return DeriveSubkeys(masterKey, salt)
}

// DeriveSeparateKEK derives an E2EE KEK independently from a separate passphrase and e2ee_kdf_salt.
func DeriveSeparateKEK(passphrase string, salt []byte, params KDFParams) ([]byte, error) {
	if passphrase == "" {
		return nil, fmt.Errorf("%w: e2ee passphrase cannot be empty", ErrInvalidArgument)
	}
	if err := params.Validate(); err != nil {
		return nil, err
	}
	if len(salt) == 0 {
		return nil, fmt.Errorf("%w: e2ee salt cannot be empty", ErrInvalidArgument)
	}
	masterKey := kdf.Argon2idKey([]byte(passphrase), salt, params.Iterations, params.MemoryKiB, params.Parallelism, params.KeyLen)
	defer kdf.ZeroBytes(masterKey)
	return hkdf.Key(sha256.New, masterKey, salt, HKDFInfoE2EEKEK, 32)
}

// HashAuthKey computes the server-stored Argon2id verifier over raw AuthKey bytes (never storing raw AuthKey).
func HashAuthKey(authKey, serverSalt []byte, params KDFParams) ([]byte, error) {
	if len(authKey) != 32 {
		return nil, fmt.Errorf("%w: auth_key must be 32 bytes", ErrInvalidArgument)
	}
	if len(serverSalt) < 16 {
		return nil, fmt.Errorf("%w: serverSalt must be at least 16 bytes", ErrInvalidArgument)
	}
	if err := params.Validate(); err != nil {
		return nil, err
	}
	return kdf.Argon2idKey(authKey, serverSalt, params.Iterations, params.MemoryKiB, params.Parallelism, params.KeyLen), nil
}

// VerifyAuthKey verifies an AuthKey proof against the stored Argon2id verifier in constant time.
func VerifyAuthKey(authKey, serverSalt, expectedHash []byte, params KDFParams) bool {
	if len(authKey) != 32 || len(serverSalt) < 16 || len(expectedHash) != 32 {
		return false
	}
	actual, err := HashAuthKey(authKey, serverSalt, params)
	if err != nil {
		return false
	}
	defer kdf.ZeroBytes(actual)
	return subtle.ConstantTimeCompare(actual, expectedHash) == 1
}

// WrapDataKey wraps a 32-byte DataKey using KEK via AES-256-GCM with hub-bound AAD.
func WrapDataKey(kek, dataKey []byte, hubID string) (wrappedB64, nonceB64 string, err error) {
	if len(kek) != 32 || len(dataKey) != 32 {
		return "", "", fmt.Errorf("%w: kek and dataKey must be 32 bytes", ErrInvalidArgument)
	}
	if hubID == "" {
		return "", "", fmt.Errorf("%w: hubID is required", ErrInvalidArgument)
	}
	block, err := aes.NewCipher(kek)
	if err != nil {
		return "", "", err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", err
	}
	nonce, err := RandomBytes(aead.NonceSize())
	if err != nil {
		return "", "", err
	}
	aad := []byte(DataKeyAADPrefix + hubID)
	ct := aead.Seal(nil, nonce, dataKey, aad)
	return base64.RawURLEncoding.EncodeToString(ct), base64.RawURLEncoding.EncodeToString(nonce), nil
}

// UnwrapDataKey unwraps a wrapped DataKey using KEK via AES-256-GCM with hub-bound AAD.
func UnwrapDataKey(kek []byte, wrappedB64, nonceB64, hubID string) ([]byte, error) {
	if len(kek) != 32 {
		return nil, fmt.Errorf("%w: kek must be 32 bytes", ErrInvalidArgument)
	}
	if hubID == "" {
		return nil, fmt.Errorf("%w: hubID is required", ErrInvalidArgument)
	}
	ct, err := base64.RawURLEncoding.DecodeString(wrappedB64)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid wrapped_data_key encoding", ErrInvalidArgument)
	}
	nonce, err := base64.RawURLEncoding.DecodeString(nonceB64)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid wrapped_key_nonce encoding", ErrInvalidArgument)
	}
	block, err := aes.NewCipher(kek)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if len(nonce) != aead.NonceSize() {
		return nil, fmt.Errorf("%w: invalid nonce length", ErrInvalidArgument)
	}
	aad := []byte(DataKeyAADPrefix + hubID)
	plain, err := aead.Open(nil, nonce, ct, aad)
	if err != nil {
		return nil, errors.New("unwrap data key failed")
	}
	if len(plain) != 32 {
		kdf.ZeroBytes(plain)
		return nil, errors.New("unwrapped data key has invalid length")
	}
	return plain, nil
}

// RandomBytes returns n cryptographically random bytes.
func RandomBytes(n int) ([]byte, error) {
	if n <= 0 {
		return nil, fmt.Errorf("%w: byte length must be positive", ErrInvalidArgument)
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return nil, err
	}
	return buf, nil
}

// RandomToken returns n random bytes encoded with unpadded base64url.
func RandomToken(n int) (string, error) {
	buf, err := RandomBytes(n)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// RandomPrefixedID returns an opaque ID formatted as "<prefix><16 hex chars>".
func RandomPrefixedID(prefix string) (string, error) {
	buf, err := RandomBytes(12)
	if err != nil {
		return "", err
	}
	return prefix + hex.EncodeToString(buf), nil
}

// HashToken hashes a bearer/refresh token with SHA-256 for server-side lookup.
func HashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// SHA256Hex computes lowercase hex SHA-256 digest of data.
func SHA256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
