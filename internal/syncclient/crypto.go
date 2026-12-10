package syncclient

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"

	"yunshu/internal/kdf"
)

const (
	hkdfInfoVaultAuth = "yunshu-vault-auth-v2"
	hkdfInfoE2EEKEK   = "yunshu-e2ee-kek-v2"
	aadPrefixDataKey  = "yunshu-datakey-v2|"
	aadPrefixEnvelope = "yunshu-env-v2|"
	aadPrefixBlob     = "yunshu-blob-v2|"
	gcmNonceSize      = 12
	aes256KeySize     = 32
)

// DeriveMasterKey derives a 32-byte MasterKey using RFC 9106 Argon2id (CONTRACT.md §1.1).
func DeriveMasterKey(password string, salt []byte, params KDFParams) ([]byte, error) {
	if password == "" {
		return nil, errors.New("syncclient: password is required")
	}
	if len(salt) < 8 {
		return nil, errors.New("syncclient: kdf salt must be at least 8 bytes")
	}
	if err := params.Validate(); err != nil {
		return nil, err
	}
	pwBytes := []byte(password)
	defer kdf.ZeroBytes(pwBytes)
	return kdf.Argon2idKey(pwBytes, salt, params.Iterations, params.MemoryKiB, params.Parallelism, params.KeyLen), nil
}

// DeriveSubkeys applies RFC 5869 HKDF-SHA256 domain separation to derive AuthKey and KEK
// from a 32-byte MasterKey (CONTRACT.md §1.1).
func DeriveSubkeys(masterKey, salt []byte) (authKey, kek []byte, err error) {
	if len(masterKey) != aes256KeySize {
		return nil, nil, fmt.Errorf("syncclient: master key must be %d bytes", aes256KeySize)
	}
	if len(salt) == 0 {
		return nil, nil, errors.New("syncclient: salt is required for HKDF")
	}
	authKey, err = hkdf.Key(sha256.New, masterKey, salt, hkdfInfoVaultAuth, aes256KeySize)
	if err != nil {
		return nil, nil, fmt.Errorf("syncclient: hkdf auth key: %w", err)
	}
	kek, err = hkdf.Key(sha256.New, masterKey, salt, hkdfInfoE2EEKEK, aes256KeySize)
	if err != nil {
		kdf.ZeroBytes(authKey)
		return nil, nil, fmt.Errorf("syncclient: hkdf kek: %w", err)
	}
	return authKey, kek, nil
}

// DeriveFromPassword derives domain-separated AuthKey and KEK from a single master password.
func DeriveFromPassword(password string, salt []byte, params KDFParams) (authKey, kek []byte, err error) {
	masterKey, err := DeriveMasterKey(password, salt, params)
	if err != nil {
		return nil, nil, err
	}
	defer kdf.ZeroBytes(masterKey)
	return DeriveSubkeys(masterKey, salt)
}

// DeriveSeparateE2EE derives AuthKey from accessPassword and KEK independently from e2eePassphrase
// when separate_e2ee mode is enabled (CONTRACT.md §1.1).
func DeriveSeparateE2EE(accessPassword, e2eePassphrase string, authSalt, e2eeSalt []byte, params KDFParams) (authKey, kek []byte, err error) {
	if e2eePassphrase == "" {
		return nil, nil, errors.New("syncclient: e2ee passphrase is required when separate_e2ee is enabled")
	}
	if len(e2eeSalt) == 0 {
		e2eeSalt = authSalt
	}
	authMaster, err := DeriveMasterKey(accessPassword, authSalt, params)
	if err != nil {
		return nil, nil, err
	}
	defer kdf.ZeroBytes(authMaster)
	authKey, err = hkdf.Key(sha256.New, authMaster, authSalt, hkdfInfoVaultAuth, aes256KeySize)
	if err != nil {
		return nil, nil, fmt.Errorf("syncclient: hkdf auth key: %w", err)
	}

	e2eeMaster, err := DeriveMasterKey(e2eePassphrase, e2eeSalt, params)
	if err != nil {
		kdf.ZeroBytes(authKey)
		return nil, nil, err
	}
	defer kdf.ZeroBytes(e2eeMaster)
	kek, err = hkdf.Key(sha256.New, e2eeMaster, e2eeSalt, hkdfInfoE2EEKEK, aes256KeySize)
	if err != nil {
		kdf.ZeroBytes(authKey)
		return nil, nil, fmt.Errorf("syncclient: hkdf e2ee kek: %w", err)
	}
	return authKey, kek, nil
}

// GenerateDataKey generates a cryptographically random 32-byte AES-256 DataKey.
func GenerateDataKey() ([]byte, error) {
	key := make([]byte, aes256KeySize)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		return nil, fmt.Errorf("syncclient: generate data key: %w", err)
	}
	return key, nil
}

// DataKeyAAD returns the canonical AES-GCM AAD for wrapping DataKey (CONTRACT.md §1.1).
func DataKeyAAD(hubID string) []byte {
	return []byte(aadPrefixDataKey + hubID)
}

// EnvelopeAAD returns the canonical AES-GCM AAD for one sync envelope (CONTRACT.md §1.1).
func EnvelopeAAD(hubID, profileID, entityType, entityID, changeID string) []byte {
	return []byte(aadPrefixEnvelope + hubID + "|" + profileID + "|" + entityType + "|" + entityID + "|" + changeID)
}

// BlobAAD returns the canonical AES-GCM AAD for one encrypted attachment blob (CONTRACT.md §1.1).
func BlobAAD(hubID, profileID, sha256Hex string) []byte {
	return []byte(aadPrefixBlob + hubID + "|" + profileID + "|" + sha256Hex)
}

// WrapDataKey encrypts dataKey with KEK using AES-256-GCM and AAD "yunshu-datakey-v2|" + hubID.
func WrapDataKey(kek, dataKey []byte, hubID string) (wrappedB64, nonceB64 string, err error) {
	if len(dataKey) != aes256KeySize {
		return "", "", fmt.Errorf("syncclient: data key must be %d bytes", aes256KeySize)
	}
	if hubID == "" {
		return "", "", errors.New("syncclient: hub_id is required to wrap data key")
	}
	nonce, ct, err := sealAESGCM(kek, dataKey, DataKeyAAD(hubID))
	if err != nil {
		return "", "", err
	}
	return base64.RawURLEncoding.EncodeToString(ct), base64.RawURLEncoding.EncodeToString(nonce), nil
}

// UnwrapDataKey decrypts wrappedB64 with KEK and verifies AAD "yunshu-datakey-v2|" + hubID.
func UnwrapDataKey(kek []byte, hubID, wrappedB64, nonceB64 string) ([]byte, error) {
	if hubID == "" {
		return nil, errors.New("syncclient: hub_id is required to unwrap data key")
	}
	ct, err := base64.RawURLEncoding.DecodeString(wrappedB64)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid wrapped_data_key base64url: %v", ErrDecryptFailed, err)
	}
	nonce, err := base64.RawURLEncoding.DecodeString(nonceB64)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid wrapped_key_nonce base64url: %v", ErrDecryptFailed, err)
	}
	dataKey, err := openAESGCM(kek, nonce, ct, DataKeyAAD(hubID))
	if err != nil {
		return nil, err
	}
	if len(dataKey) != aes256KeySize {
		kdf.ZeroBytes(dataKey)
		return nil, fmt.Errorf("%w: unwrapped data key length %d != %d", ErrDecryptFailed, len(dataKey), aes256KeySize)
	}
	return dataKey, nil
}

// EncryptEnvelope encrypts a plaintext envelope JSON payload with strict AAD binding.
func EncryptEnvelope(dataKey []byte, hubID, profileID, entityType, entityID, changeID string, plaintext []byte) (nonceB64, ciphertextB64 string, err error) {
	if hubID == "" || profileID == "" || entityType == "" || entityID == "" || changeID == "" {
		return "", "", errors.New("syncclient: incomplete envelope AAD metadata")
	}
	nonce, ct, err := sealAESGCM(dataKey, plaintext, EnvelopeAAD(hubID, profileID, entityType, entityID, changeID))
	if err != nil {
		return "", "", err
	}
	return base64.RawURLEncoding.EncodeToString(nonce), base64.RawURLEncoding.EncodeToString(ct), nil
}

// DecryptEnvelope verifies AAD and decrypts an encrypted envelope payload.
func DecryptEnvelope(dataKey []byte, hubID, profileID, entityType, entityID, changeID, nonceB64, ciphertextB64 string) ([]byte, error) {
	if hubID == "" || profileID == "" || entityType == "" || entityID == "" || changeID == "" {
		return nil, fmt.Errorf("%w: incomplete envelope AAD metadata", ErrDecryptFailed)
	}
	nonce, err := base64.RawURLEncoding.DecodeString(nonceB64)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid nonce encoding: %v", ErrDecryptFailed, err)
	}
	ct, err := base64.RawURLEncoding.DecodeString(ciphertextB64)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid ciphertext encoding: %v", ErrDecryptFailed, err)
	}
	return openAESGCM(dataKey, nonce, ct, EnvelopeAAD(hubID, profileID, entityType, entityID, changeID))
}

// EncryptBlob seals raw attachment bytes as nonce(12) || ciphertext with BlobAAD.
func EncryptBlob(dataKey []byte, hubID, profileID, sha256Hex string, raw []byte) ([]byte, error) {
	if hubID == "" || profileID == "" || sha256Hex == "" {
		return nil, errors.New("syncclient: incomplete blob AAD metadata")
	}
	nonce, ct, err := sealAESGCM(dataKey, raw, BlobAAD(hubID, profileID, sha256Hex))
	if err != nil {
		return nil, err
	}
	out := make([]byte, 0, len(nonce)+len(ct))
	out = append(out, nonce...)
	out = append(out, ct...)
	return out, nil
}

// DecryptBlob opens nonce(12) || ciphertext and verifies BlobAAD.
func DecryptBlob(dataKey []byte, hubID, profileID, sha256Hex string, sealed []byte) ([]byte, error) {
	if hubID == "" || profileID == "" || sha256Hex == "" {
		return nil, fmt.Errorf("%w: incomplete blob AAD metadata", ErrDecryptFailed)
	}
	if len(sealed) < gcmNonceSize+16 {
		return nil, fmt.Errorf("%w: sealed blob too short", ErrDecryptFailed)
	}
	nonce := sealed[:gcmNonceSize]
	ct := sealed[gcmNonceSize:]
	return openAESGCM(dataKey, nonce, ct, BlobAAD(hubID, profileID, sha256Hex))
}

func sealAESGCM(key, plaintext, aad []byte) (nonce, ciphertext []byte, err error) {
	if len(key) != aes256KeySize {
		return nil, nil, fmt.Errorf("syncclient: AES-256-GCM key must be %d bytes", aes256KeySize)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, nil, err
	}
	nonce = make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, nil, fmt.Errorf("syncclient: generate gcm nonce: %w", err)
	}
	ciphertext = gcm.Seal(nil, nonce, plaintext, aad)
	return nonce, ciphertext, nil
}

func openAESGCM(key, nonce, ciphertext, aad []byte) ([]byte, error) {
	if len(key) != aes256KeySize {
		return nil, fmt.Errorf("%w: AES-256-GCM key must be %d bytes", ErrDecryptFailed, aes256KeySize)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrDecryptFailed, err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrDecryptFailed, err)
	}
	if len(nonce) != gcm.NonceSize() {
		return nil, fmt.Errorf("%w: invalid nonce length %d", ErrDecryptFailed, len(nonce))
	}
	pt, err := gcm.Open(nil, nonce, ciphertext, aad)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrDecryptFailed, err)
	}
	return pt, nil
}
