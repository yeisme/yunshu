package syncclient

import (
	"errors"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultKeychainService identifies Yunshu refresh-token entries in the
	// platform credential store. Darwin uses the login Keychain, Windows uses
	// a DPAPI-protected per-user registry value, and other platforms report an
	// explicit unsupported backend until a native store is implemented.
	DefaultKeychainService = "com.yunshu.sync.refresh"
	accessExpirySkewMargin = 10 * time.Second
)

// ErrKeychainItemNotFound indicates no refresh credential exists in Keychain for the requested account.
var ErrKeychainItemNotFound = errors.New("syncclient: keychain item not found")

// KeychainStore abstracts secure OS credential storage for refresh tokens.
// Implementations must NEVER persist refresh tokens to plain files or SQLite.
type KeychainStore interface {
	Set(service, account, secret string) error
	Get(service, account string) (string, error)
	Delete(service, account string) error
	Mode() string
}

// MemoryKeychain is a pure-RAM KeychainStore used in automated tests so tests never mutate
// the developer's real login Keychain and never write credentials to disk.
type MemoryKeychain struct {
	mu    sync.RWMutex
	items map[string]string
}

// NewMemoryKeychain creates an empty in-memory KeychainStore.
func NewMemoryKeychain() *MemoryKeychain {
	return &MemoryKeychain{items: make(map[string]string)}
}

func (m *MemoryKeychain) Mode() string { return "memory_keychain" }

func (m *MemoryKeychain) Set(service, account, secret string) error {
	if strings.TrimSpace(service) == "" || strings.TrimSpace(account) == "" || secret == "" {
		return errors.New("syncclient: invalid keychain arguments")
	}
	m.mu.Lock()
	m.items[service+"\x00"+account] = secret
	m.mu.Unlock()
	return nil
}

func (m *MemoryKeychain) Get(service, account string) (string, error) {
	m.mu.RLock()
	val, ok := m.items[service+"\x00"+account]
	m.mu.RUnlock()
	if !ok {
		return "", ErrKeychainItemNotFound
	}
	return val, nil
}

func (m *MemoryKeychain) Delete(service, account string) error {
	m.mu.Lock()
	delete(m.items, service+"\x00"+account)
	m.mu.Unlock()
	return nil
}

// TokenCustody enforces the token custody boundary:
//   - access_token lives strictly in volatile process memory (never disk or SQLite)
//   - refresh_token lives strictly in the selected platform KeychainStore, never disk or SQLite
type TokenCustody struct {
	mu              sync.RWMutex
	service         string
	profileID       string
	keychain        KeychainStore
	accessToken     string
	accessExpiresAt time.Time
	accountKey      string
	legacyKey       string
}

// NewTokenCustody constructs a TokenCustody backed by kc for the default profile.
// When kc is nil, the build-tagged platform backend is selected explicitly.
func NewTokenCustody(kc KeychainStore, service string) *TokenCustody {
	return NewTokenCustodyForProfile(kc, service, "default")
}

// NewTokenCustodyForProfile constructs a TokenCustody scoped to profileID.
func NewTokenCustodyForProfile(kc KeychainStore, service, profileID string) *TokenCustody {
	if strings.TrimSpace(service) == "" {
		service = DefaultKeychainService
	}
	if kc == nil {
		kc = newPlatformKeychain(service)
	}
	return &TokenCustody{
		service:   strings.TrimSpace(service),
		profileID: normalizeProfileID(profileID),
		keychain:  kc,
	}
}

// ProfileID returns the normalized profile identifier scoping this TokenCustody.
func (tc *TokenCustody) ProfileID() string {
	tc.mu.RLock()
	pid := tc.profileID
	tc.mu.RUnlock()
	return normalizeProfileID(pid)
}

// StoreSession keeps accessToken in RAM and delegates refreshToken exclusively to KeychainStore.
// Returns an opaque reference string (never the secret token).
func (tc *TokenCustody) StoreSession(userID, deviceID, accessToken string, accessExpiresAt time.Time, refreshToken string) (string, error) {
	pid := tc.ProfileID()
	account := keychainAccountName(pid, userID, deviceID)
	if account == "" {
		return "", errors.New("syncclient: user_id and device_id required for token custody")
	}
	legacy := ""
	if pid == "default" {
		legacy = legacyKeychainAccountName(userID, deviceID)
	}
	if refreshToken != "" {
		if err := tc.keychain.Set(tc.service, account, refreshToken); err != nil {
			return "", err
		}
	}
	tc.mu.Lock()
	tc.accessToken = accessToken
	tc.accessExpiresAt = accessExpiresAt
	tc.accountKey = account
	tc.legacyKey = legacy
	tc.mu.Unlock()
	return tc.formatRef(account), nil
}

// BindAccount points custody at an existing Keychain entry (e.g. after app restart before first refresh).
func (tc *TokenCustody) BindAccount(userID, deviceID string) {
	pid := tc.ProfileID()
	account := keychainAccountName(pid, userID, deviceID)
	if account == "" {
		return
	}
	legacy := ""
	if pid == "default" {
		legacy = legacyKeychainAccountName(userID, deviceID)
	}
	tc.mu.Lock()
	tc.accountKey = account
	tc.legacyKey = legacy
	tc.mu.Unlock()
}

// AccessToken returns the in-memory access token and whether it has expired (with skew margin).
func (tc *TokenCustody) AccessToken(now time.Time) (token string, expired bool) {
	tc.mu.RLock()
	tok := tc.accessToken
	exp := tc.accessExpiresAt
	tc.mu.RUnlock()
	if tok == "" {
		return "", false
	}
	if !exp.IsZero() && !now.Add(accessExpirySkewMargin).Before(exp) {
		return tok, true
	}
	return tok, false
}

// HasAccessToken reports whether an access token is currently present in RAM.
func (tc *TokenCustody) HasAccessToken() bool {
	tc.mu.RLock()
	ok := tc.accessToken != ""
	tc.mu.RUnlock()
	return ok
}

// LoadRefreshToken retrieves the refresh credential from KeychainStore without touching disk or SQLite.
func (tc *TokenCustody) LoadRefreshToken() (string, error) {
	tc.mu.RLock()
	account := tc.accountKey
	legacy := tc.legacyKey
	pid := normalizeProfileID(tc.profileID)
	tc.mu.RUnlock()
	if account == "" {
		return "", ErrKeychainItemNotFound
	}
	tok, err := tc.keychain.Get(tc.service, account)
	if errors.Is(err, ErrKeychainItemNotFound) && pid == "default" && legacy != "" && legacy != account {
		return tc.keychain.Get(tc.service, legacy)
	}
	return tok, err
}

// ClearAccessToken erases the volatile access token from RAM while keeping the Keychain entry.
func (tc *TokenCustody) ClearAccessToken() {
	tc.mu.Lock()
	tc.accessToken = ""
	tc.accessExpiresAt = time.Time{}
	tc.mu.Unlock()
}

// ClearAll erases the in-memory access token and deletes the refresh entry from Keychain.
func (tc *TokenCustody) ClearAll() error {
	tc.mu.Lock()
	account := tc.accountKey
	legacy := tc.legacyKey
	pid := normalizeProfileID(tc.profileID)
	tc.accessToken = ""
	tc.accessExpiresAt = time.Time{}
	tc.accountKey = ""
	tc.legacyKey = ""
	tc.mu.Unlock()
	if account == "" {
		return nil
	}
	err := tc.keychain.Delete(tc.service, account)
	if pid == "default" && legacy != "" && legacy != account {
		if delErr := tc.keychain.Delete(tc.service, legacy); delErr != nil && err == nil {
			err = delErr
		}
	}
	return err
}

// Mode returns the underlying Keychain custody mode label.
func (tc *TokenCustody) Mode() string {
	return tc.keychain.Mode()
}

// RefreshRef returns a non-secret opaque handle suitable for status display.
func (tc *TokenCustody) RefreshRef() string {
	tc.mu.RLock()
	account := tc.accountKey
	tc.mu.RUnlock()
	if account == "" {
		return ""
	}
	return tc.formatRef(account)
}

func (tc *TokenCustody) formatRef(account string) string {
	return "kc_ref:" + tc.service + ":" + account
}

func legacyKeychainAccountName(userID, deviceID string) string {
	u := strings.TrimSpace(userID)
	d := strings.TrimSpace(deviceID)
	if u == "" && d == "" {
		return ""
	}
	if d == "" {
		return u
	}
	if u == "" {
		return d
	}
	return u + ":" + d
}

func keychainAccountName(profileID, userID, deviceID string) string {
	base := legacyKeychainAccountName(userID, deviceID)
	if base == "" {
		return ""
	}
	pid := normalizeProfileID(profileID)
	if pid == "default" {
		return base
	}
	return pid + ":" + base
}
