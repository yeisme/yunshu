package syncclient

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultKeychainService identifies Yunshu refresh token entries in macOS Keychain.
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

// MacOSKeychain stores refresh tokens exclusively in the macOS login Keychain via /usr/bin/security.
// Secrets are passed via `security -i` stdin using hex encoding (-X) so they never appear in
// process arguments, files, or SQLite databases.
type MacOSKeychain struct {
	Binary  string
	Service string
}

// NewMacOSKeychain constructs a macOS Keychain backend using /usr/bin/security.
func NewMacOSKeychain(service string) *MacOSKeychain {
	if strings.TrimSpace(service) == "" {
		service = DefaultKeychainService
	}
	return &MacOSKeychain{
		Binary:  "/usr/bin/security",
		Service: strings.TrimSpace(service),
	}
}

func (k *MacOSKeychain) binPath() string {
	if strings.TrimSpace(k.Binary) != "" {
		return k.Binary
	}
	return "/usr/bin/security"
}

func (k *MacOSKeychain) resolveService(service string) string {
	if strings.TrimSpace(service) != "" {
		return strings.TrimSpace(service)
	}
	if strings.TrimSpace(k.Service) != "" {
		return strings.TrimSpace(k.Service)
	}
	return DefaultKeychainService
}

func sanitizeKeychainArg(label, val string) (string, error) {
	v := strings.TrimSpace(val)
	if v == "" {
		return "", fmt.Errorf("syncclient: keychain %s is required", label)
	}
	if strings.ContainsAny(v, "\r\n\x00\"\\") {
		return "", fmt.Errorf("syncclient: keychain %s contains forbidden control/quote characters", label)
	}
	return v, nil
}

// Mode identifies this backend in status disclosures.
func (k *MacOSKeychain) Mode() string { return "keychain" }

// Set writes or updates a generic password in macOS Keychain via `security -i` stdin.
func (k *MacOSKeychain) Set(service, account, secret string) error {
	svc, err := sanitizeKeychainArg("service", k.resolveService(service))
	if err != nil {
		return err
	}
	acct, err := sanitizeKeychainArg("account", account)
	if err != nil {
		return err
	}
	if secret == "" {
		return errors.New("syncclient: keychain secret must not be empty")
	}

	hexSecret := hex.EncodeToString([]byte(secret))
	script := fmt.Sprintf("add-generic-password -U -s \"%s\" -a \"%s\" -X %s\n", svc, acct, hexSecret)

	cmd := exec.Command(k.binPath(), "-i")
	cmd.Stdin = strings.NewReader(script)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("keychain set failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	// `security -i` can exit 0 while reporting a subcommand error on stderr.
	if errText := strings.TrimSpace(stderr.String()); errText != "" && strings.Contains(strings.ToLower(errText), "error") {
		return fmt.Errorf("keychain set error: %s", errText)
	}
	return nil
}

// Get reads a generic password from macOS Keychain via `security find-generic-password -w`.
func (k *MacOSKeychain) Get(service, account string) (string, error) {
	svc, err := sanitizeKeychainArg("service", k.resolveService(service))
	if err != nil {
		return "", err
	}
	acct, err := sanitizeKeychainArg("account", account)
	if err != nil {
		return "", err
	}

	cmd := exec.Command(k.binPath(), "find-generic-password", "-w", "-s", svc, "-a", acct)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 44 {
			return "", ErrKeychainItemNotFound
		}
		errMsg := strings.ToLower(stderr.String())
		if strings.Contains(errMsg, "could not be found") || strings.Contains(errMsg, "item not found") {
			return "", ErrKeychainItemNotFound
		}
		return "", fmt.Errorf("keychain get failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	val := strings.TrimRight(stdout.String(), "\r\n")
	if val == "" {
		return "", ErrKeychainItemNotFound
	}
	return val, nil
}

// Delete removes a generic password from macOS Keychain via `security delete-generic-password`.
func (k *MacOSKeychain) Delete(service, account string) error {
	svc, err := sanitizeKeychainArg("service", k.resolveService(service))
	if err != nil {
		return err
	}
	acct, err := sanitizeKeychainArg("account", account)
	if err != nil {
		return err
	}

	cmd := exec.Command(k.binPath(), "delete-generic-password", "-s", svc, "-a", acct)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 44 {
			return nil
		}
		errMsg := strings.ToLower(stderr.String())
		if strings.Contains(errMsg, "could not be found") || strings.Contains(errMsg, "item not found") {
			return nil
		}
		return fmt.Errorf("keychain delete failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	return nil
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
//   - refresh_token lives strictly in KeychainStore (macOS Keychain via `security`), never disk or SQLite
type TokenCustody struct {
	mu              sync.RWMutex
	service         string
	keychain        KeychainStore
	accessToken     string
	accessExpiresAt time.Time
	accountKey      string
}

// NewTokenCustody constructs a TokenCustody backed by kc (defaulting to MacOSKeychain).
func NewTokenCustody(kc KeychainStore, service string) *TokenCustody {
	if strings.TrimSpace(service) == "" {
		service = DefaultKeychainService
	}
	if kc == nil {
		kc = NewMacOSKeychain(service)
	}
	return &TokenCustody{
		service:  strings.TrimSpace(service),
		keychain: kc,
	}
}

// StoreSession keeps accessToken in RAM and delegates refreshToken exclusively to KeychainStore.
// Returns an opaque reference string (never the secret token).
func (tc *TokenCustody) StoreSession(userID, deviceID, accessToken string, accessExpiresAt time.Time, refreshToken string) (string, error) {
	account := keychainAccountName(userID, deviceID)
	if account == "" {
		return "", errors.New("syncclient: user_id and device_id required for token custody")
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
	tc.mu.Unlock()
	return tc.formatRef(account), nil
}

// BindAccount points custody at an existing Keychain entry (e.g. after app restart before first refresh).
func (tc *TokenCustody) BindAccount(userID, deviceID string) {
	account := keychainAccountName(userID, deviceID)
	if account == "" {
		return
	}
	tc.mu.Lock()
	tc.accountKey = account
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
	tc.mu.RUnlock()
	if account == "" {
		return "", ErrKeychainItemNotFound
	}
	return tc.keychain.Get(tc.service, account)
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
	tc.accessToken = ""
	tc.accessExpiresAt = time.Time{}
	tc.accountKey = ""
	tc.mu.Unlock()
	if account == "" {
		return nil
	}
	return tc.keychain.Delete(tc.service, account)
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

func keychainAccountName(userID, deviceID string) string {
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
