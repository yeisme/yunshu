package agentauth

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"yunshu/internal/syncclient"
)

var vaultMu sync.Mutex

type encryptedVaultFile struct {
	Version       int       `json:"version"`
	Alg           string    `json:"alg"`
	KDF           KDFParams `json:"kdf"`
	NonceB64      string    `json:"nonce_b64"`
	CiphertextB64 string    `json:"ciphertext_b64"`
	UpdatedAt     string    `json:"updated_at"`
}

type vaultSecretPayload struct {
	Version        int               `json:"version"`
	Ed25519PrivB64 string            `json:"ed25519_priv_b64"`
	Ed25519PubB64  string            `json:"ed25519_pub_b64"`
	Policy         AgentAccessPolicy `json:"policy"`
	Keys           []AgentKeyRecord  `json:"keys"`
	CreatedAt      string            `json:"created_at"`
	UpdatedAt      string            `json:"updated_at"`
}

type indexPayload struct {
	Version   int               `json:"version"`
	UpdatedAt string            `json:"updated_at"`
	Policy    AgentAccessPolicy `json:"policy"`
	Keys      []AgentKeyRecord  `json:"keys"`
}

type signedIndexFile struct {
	Version      int          `json:"version"`
	VerifyPubB64 string       `json:"verify_pub_b64"`
	Payload      indexPayload `json:"payload"`
	SignatureB64 string       `json:"signature_b64"`
}

type legacyTokenRecord struct {
	TokenID   string   `json:"token_id"`
	Name      string   `json:"name"`
	TokenHash string   `json:"token_hash"`
	Scopes    []string `json:"scopes"`
	CreatedAt string   `json:"created_at"`
	RevokedAt string   `json:"revoked_at,omitempty"`
}

type legacyTokenFile struct {
	Version int                 `json:"version"`
	Tokens  []legacyTokenRecord `json:"tokens"`
}

// ResolveVaultDir resolves the directory storing agent_vault.enc and
// agent_vault.idx.json:
//  1. overrideDir (if non-empty)
//  2. YUNSHU_AGENT_VAULT_DIR (if set)
//  3. filepath.Dir(YUNSHU_AGENT_TOKEN_FILE) (if set)
//  4. os.UserConfigDir()/Yunshu (falling back to $HOME/.config/yunshu)
func ResolveVaultDir(overrideDir string) (string, error) {
	if d := strings.TrimSpace(overrideDir); d != "" {
		return d, nil
	}
	if d := strings.TrimSpace(os.Getenv("YUNSHU_AGENT_VAULT_DIR")); d != "" {
		return d, nil
	}
	if f := strings.TrimSpace(os.Getenv("YUNSHU_AGENT_TOKEN_FILE")); f != "" {
		return filepath.Dir(f), nil
	}
	base, err := os.UserConfigDir()
	if err == nil && strings.TrimSpace(base) != "" {
		return filepath.Join(base, "Yunshu"), nil
	}
	u, uerr := user.Current()
	if uerr != nil || strings.TrimSpace(u.HomeDir) == "" {
		return "", errors.New("agentauth: resolve Yunshu agent vault directory")
	}
	return filepath.Join(u.HomeDir, ".config", "yunshu"), nil
}

func vaultFilePath(dir string) string { return filepath.Join(dir, VaultFileName) }
func indexFilePath(dir string) string { return filepath.Join(dir, IndexFileName) }

func legacyTokenFilePath(dir string, explicitDir bool) string {
	if !explicitDir && strings.TrimSpace(os.Getenv("YUNSHU_AGENT_VAULT_DIR")) == "" {
		if f := strings.TrimSpace(os.Getenv("YUNSHU_AGENT_TOKEN_FILE")); f != "" {
			return f
		}
	}
	return filepath.Join(dir, LegacyFileName)
}

func loadLegacyTokens(path string) (legacyTokenFile, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return legacyTokenFile{Version: 1, Tokens: []legacyTokenRecord{}}, nil
	}
	if err != nil {
		return legacyTokenFile{}, err
	}
	var f legacyTokenFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return legacyTokenFile{}, fmt.Errorf("decode legacy agent_tokens.json: %w", err)
	}
	if f.Tokens == nil {
		f.Tokens = []legacyTokenRecord{}
	}
	return f, nil
}

func countActiveLegacyTokens(path string) int {
	f, err := loadLegacyTokens(path)
	if err != nil {
		return 0
	}
	n := 0
	for _, rec := range f.Tokens {
		if strings.TrimSpace(rec.RevokedAt) == "" && strings.TrimSpace(rec.TokenHash) != "" {
			n++
		}
	}
	return n
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func readSignedIndex(dir string) (signedIndexFile, error) {
	raw, err := os.ReadFile(indexFilePath(dir))
	if err != nil {
		return signedIndexFile{}, err
	}
	var idx signedIndexFile
	if err := json.Unmarshal(raw, &idx); err != nil {
		return signedIndexFile{}, fmt.Errorf("%w: decode index: %v", ErrVaultTampered, err)
	}
	return idx, nil
}

func loadAndDecryptVault(dir, passphrase string) (vaultSecretPayload, error) {
	raw, err := os.ReadFile(vaultFilePath(dir))
	if errors.Is(err, os.ErrNotExist) {
		return vaultSecretPayload{}, ErrVaultNotInitialized
	}
	if err != nil {
		return vaultSecretPayload{}, fmt.Errorf("read vault: %w", err)
	}
	var env encryptedVaultFile
	if err := json.Unmarshal(raw, &env); err != nil {
		return vaultSecretPayload{}, fmt.Errorf("%w: decode vault envelope: %v", ErrVaultTampered, err)
	}
	plain, err := decryptVaultBytes(passphrase, env)
	if err != nil {
		return vaultSecretPayload{}, err
	}
	defer syncclient.ZeroBytes(plain)

	var secret vaultSecretPayload
	if err := json.Unmarshal(plain, &secret); err != nil {
		return vaultSecretPayload{}, fmt.Errorf("%w: decode vault payload: %v", ErrVaultTampered, err)
	}
	if secret.Version != VaultFormatVersion {
		return vaultSecretPayload{}, fmt.Errorf("%w: unsupported vault payload version %d", ErrVaultTampered, secret.Version)
	}
	if secret.Keys == nil {
		secret.Keys = []AgentKeyRecord{}
	}
	return secret, nil
}

func persistVaultAndIndex(dir, passphrase string, secret vaultSecretPayload) error {
	privBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(secret.Ed25519PrivB64))
	if err != nil || len(privBytes) != ed25519.PrivateKeySize {
		return fmt.Errorf("%w: invalid vault ed25519 private key", ErrVaultTampered)
	}
	defer syncclient.ZeroBytes(privBytes)

	pubBytes, err := base64.StdEncoding.DecodeString(strings.TrimSpace(secret.Ed25519PubB64))
	if err != nil || len(pubBytes) != ed25519.PublicKeySize {
		return fmt.Errorf("%w: invalid vault ed25519 public key", ErrVaultTampered)
	}

	plainVault, err := json.Marshal(secret)
	if err != nil {
		return fmt.Errorf("marshal vault payload: %w", err)
	}
	defer syncclient.ZeroBytes(plainVault)

	env, err := encryptVaultBytes(passphrase, plainVault, secret.UpdatedAt)
	if err != nil {
		return err
	}
	envBytes, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal vault envelope: %w", err)
	}

	idxPayload := indexPayload{
		Version:   VaultFormatVersion,
		UpdatedAt: secret.UpdatedAt,
		Policy:    secret.Policy,
		Keys:      secret.Keys,
	}
	if idxPayload.Keys == nil {
		idxPayload.Keys = []AgentKeyRecord{}
	}
	signedIdx, err := signIndexPayload(ed25519.PrivateKey(privBytes), ed25519.PublicKey(pubBytes), idxPayload)
	if err != nil {
		return err
	}
	idxBytes, err := json.MarshalIndent(signedIdx, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal signed index: %w", err)
	}

	if err := writeFileAtomic(vaultFilePath(dir), envBytes); err != nil {
		return err
	}
	if err := writeFileAtomic(indexFilePath(dir), idxBytes); err != nil {
		return err
	}
	return nil
}

func formatInstant(now time.Time) string {
	if now.IsZero() {
		return ""
	}
	return now.UTC().Format(time.RFC3339)
}

// Status returns a safe read-only summary of the vault at dir evaluated at now.
// Works even before the vault is initialized and reports legacy token counts.
func Status(dir string, now time.Time) (VaultStatus, error) {
	explicitDir := strings.TrimSpace(dir) != ""
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return VaultStatus{}, err
	}

	st := VaultStatus{
		VaultDir:         resolved,
		Keys:             []AgentKeySummary{},
		LegacyTokenCount: countActiveLegacyTokens(legacyTokenFilePath(resolved, explicitDir)),
		IndexValid:       true,
	}

	hasVault := fileExists(vaultFilePath(resolved))
	hasIndex := fileExists(indexFilePath(resolved))
	if !hasVault && !hasIndex {
		return st, nil
	}

	st.VaultInitialized = hasVault
	if !hasIndex {
		st.IndexValid = false
		st.TamperError = ErrVaultTampered.Error()
		return st, nil
	}

	idx, err := readSignedIndex(resolved)
	if err != nil {
		st.IndexValid = false
		st.TamperError = err.Error()
		return st, nil
	}
	if err := verifySignedIndex(idx, ""); err != nil {
		st.IndexValid = false
		st.TamperError = err.Error()
		return st, nil
	}

	st.VaultInitialized = true
	st.Policy = idx.Payload.Policy
	st.Policy.VaultInitialized = true
	st.VerifyPubB64 = idx.VerifyPubB64
	st.Keys = make([]AgentKeySummary, 0, len(idx.Payload.Keys))
	for _, rec := range idx.Payload.Keys {
		sum := rec.Summary(now)
		if sum.Status == KeyStatusActive {
			st.ActiveKeyCount++
		}
		st.Keys = append(st.Keys, sum)
	}
	return st, nil
}

// InitializeVault creates a new encrypted agent vault, generates an Ed25519 signing
// keypair, migrates any active legacy agent_tokens.json records, and writes the
// signed verification index.
func InitializeVault(dir, passphrase string, policy AgentAccessPolicy, now time.Time) (VaultStatus, error) {
	if len(passphrase) < MinPassphraseLength {
		return VaultStatus{}, fmt.Errorf("%w: passphrase must be at least %d characters", ErrInvalidRequest, MinPassphraseLength)
	}
	explicitDir := strings.TrimSpace(dir) != ""
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return VaultStatus{}, err
	}

	vaultMu.Lock()
	defer vaultMu.Unlock()

	if fileExists(vaultFilePath(resolved)) {
		return VaultStatus{}, ErrVaultAlreadyInitialized
	}

	pub, priv, err := generateEd25519Keypair()
	if err != nil {
		return VaultStatus{}, err
	}
	defer syncclient.ZeroBytes(priv)

	nowStr := formatInstant(now)
	policy.VaultInitialized = true
	policy.UpdatedAt = nowStr

	migratedKeys := migrateLegacyRecords(legacyTokenFilePath(resolved, explicitDir), nowStr)

	secret := vaultSecretPayload{
		Version:        VaultFormatVersion,
		Ed25519PrivB64: base64.StdEncoding.EncodeToString(priv),
		Ed25519PubB64:  base64.StdEncoding.EncodeToString(pub),
		Policy:         policy,
		Keys:           migratedKeys,
		CreatedAt:      nowStr,
		UpdatedAt:      nowStr,
	}
	if err := persistVaultAndIndex(resolved, passphrase, secret); err != nil {
		return VaultStatus{}, err
	}
	return Status(resolved, now)
}

func migrateLegacyRecords(path, fallbackCreatedAt string) []AgentKeyRecord {
	f, err := loadLegacyTokens(path)
	if err != nil || len(f.Tokens) == 0 {
		return []AgentKeyRecord{}
	}
	out := make([]AgentKeyRecord, 0, len(f.Tokens))
	seen := map[string]bool{}
	for _, rec := range f.Tokens {
		if strings.TrimSpace(rec.RevokedAt) != "" || strings.TrimSpace(rec.TokenHash) == "" {
			continue
		}
		scopes, err := normalizeScopes(rec.Scopes)
		if err != nil || len(scopes) == 0 {
			scopes = []string{ScopeRead}
		}
		keyID := strings.TrimSpace(rec.TokenID)
		if keyID == "" {
			if suffix, err := randomHex(12); err == nil {
				keyID = "agk_leg_" + suffix
			} else {
				continue
			}
		}
		if seen[keyID] {
			continue
		}
		seen[keyID] = true
		name := strings.TrimSpace(rec.Name)
		if name == "" {
			name = "Legacy Agent"
		}
		createdAt := strings.TrimSpace(rec.CreatedAt)
		if createdAt == "" {
			createdAt = fallbackCreatedAt
		}
		out = append(out, AgentKeyRecord{
			KeyID:      keyID,
			Name:       name,
			KeyPrefix:  "yst_legacy",
			Channel:    ChannelBoth,
			Scopes:     scopes,
			Enabled:    true,
			CreatedAt:  createdAt,
			TokenHash:  strings.TrimSpace(rec.TokenHash),
			HashScheme: HashSchemeLegacy,
		})
	}
	return out
}

// VerifyPassphrase checks whether passphrase decrypts agent_vault.enc.
func VerifyPassphrase(dir, passphrase string) error {
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return err
	}
	vaultMu.Lock()
	defer vaultMu.Unlock()

	_, err = loadAndDecryptVault(resolved, passphrase)
	return err
}

// UpdatePolicy updates the global agent access policy and Kill Switch.
func UpdatePolicy(dir, passphrase string, policy AgentAccessPolicy, now time.Time) (AgentAccessPolicy, error) {
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return AgentAccessPolicy{}, err
	}

	vaultMu.Lock()
	defer vaultMu.Unlock()

	secret, err := loadAndDecryptVault(resolved, passphrase)
	if err != nil {
		return AgentAccessPolicy{}, err
	}
	nowStr := formatInstant(now)
	secret.Policy = AgentAccessPolicy{
		VaultInitialized: true,
		RequireMCPKey:    policy.RequireMCPKey,
		RequireCLIKey:    policy.RequireCLIKey,
		KillSwitch:       policy.KillSwitch,
		UpdatedAt:        nowStr,
	}
	secret.UpdatedAt = nowStr

	if err := persistVaultAndIndex(resolved, passphrase, secret); err != nil {
		return AgentAccessPolicy{}, err
	}
	return secret.Policy, nil
}

// CreateKey issues a new fine-grained MCP/CLI agent key and returns its
// plaintext secret ONCE.
func CreateKey(dir, passphrase string, req CreateKeyRequest, now time.Time) (IssuedKeyResult, error) {
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return IssuedKeyResult{}, err
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		return IssuedKeyResult{}, fmt.Errorf("%w: key name is required", ErrInvalidRequest)
	}
	channel, err := normalizeKeyChannel(req.Channel)
	if err != nil {
		return IssuedKeyResult{}, err
	}
	scopes, err := normalizeScopes(req.Scopes)
	if err != nil {
		return IssuedKeyResult{}, err
	}
	expiresAt := strings.TrimSpace(req.ExpiresAt)
	if expiresAt != "" {
		if _, err := time.Parse(time.RFC3339, expiresAt); err != nil {
			return IssuedKeyResult{}, fmt.Errorf("%w: expires_at must be RFC3339", ErrInvalidRequest)
		}
	}

	vaultMu.Lock()
	defer vaultMu.Unlock()

	secret, err := loadAndDecryptVault(resolved, passphrase)
	if err != nil {
		return IssuedKeyResult{}, err
	}

	keyIDSuffix, err := randomHex(12)
	if err != nil {
		return IssuedKeyResult{}, fmt.Errorf("generate key_id: %w", err)
	}
	plaintext, keyPrefix, salt, tokenHash, err := mintKeySecret(channel)
	if err != nil {
		return IssuedKeyResult{}, err
	}

	nowStr := formatInstant(now)
	rec := AgentKeyRecord{
		KeyID:           "agk_" + keyIDSuffix,
		Name:            name,
		KeyPrefix:       keyPrefix,
		Channel:         channel,
		Scopes:          scopes,
		AllowedTools:    normalizeStringList(req.AllowedTools),
		AllowedCommands: normalizeStringList(req.AllowedCommands),
		AccountIDs:      normalizeStringList(req.AccountIDs),
		AllowSensitive:  req.AllowSensitive,
		AllowRender:     req.AllowRender,
		Enabled:         true,
		CreatedAt:       nowStr,
		ExpiresAt:       expiresAt,
		Salt:            salt,
		TokenHash:       tokenHash,
		HashScheme:      HashSchemeSalted,
	}

	secret.Keys = append(secret.Keys, rec)
	secret.UpdatedAt = nowStr

	if err := persistVaultAndIndex(resolved, passphrase, secret); err != nil {
		return IssuedKeyResult{}, err
	}
	return IssuedKeyResult{
		Key:          rec.Summary(now),
		PlaintextKey: plaintext,
	}, nil
}

// SetKeyEnabled pauses or resumes an existing non-revoked key.
func SetKeyEnabled(dir, passphrase, keyID string, enabled bool, now time.Time) (AgentKeySummary, error) {
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return AgentKeySummary{}, err
	}
	targetID := strings.TrimSpace(keyID)
	if targetID == "" {
		return AgentKeySummary{}, fmt.Errorf("%w: key_id is required", ErrInvalidRequest)
	}

	vaultMu.Lock()
	defer vaultMu.Unlock()

	secret, err := loadAndDecryptVault(resolved, passphrase)
	if err != nil {
		return AgentKeySummary{}, err
	}

	idx := findKeyIndex(secret.Keys, targetID)
	if idx < 0 {
		return AgentKeySummary{}, ErrKeyNotFound
	}
	if strings.TrimSpace(secret.Keys[idx].RevokedAt) != "" {
		return AgentKeySummary{}, fmt.Errorf("%w: cannot toggle a revoked key", ErrInvalidRequest)
	}

	secret.Keys[idx].Enabled = enabled
	secret.UpdatedAt = formatInstant(now)

	if err := persistVaultAndIndex(resolved, passphrase, secret); err != nil {
		return AgentKeySummary{}, err
	}
	return secret.Keys[idx].Summary(now), nil
}

// RotateKey replaces the secret material of an existing non-revoked key and
// returns the new plaintext key ONCE.
func RotateKey(dir, passphrase, keyID string, now time.Time) (IssuedKeyResult, error) {
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return IssuedKeyResult{}, err
	}
	targetID := strings.TrimSpace(keyID)
	if targetID == "" {
		return IssuedKeyResult{}, fmt.Errorf("%w: key_id is required", ErrInvalidRequest)
	}

	vaultMu.Lock()
	defer vaultMu.Unlock()

	secret, err := loadAndDecryptVault(resolved, passphrase)
	if err != nil {
		return IssuedKeyResult{}, err
	}

	idx := findKeyIndex(secret.Keys, targetID)
	if idx < 0 {
		return IssuedKeyResult{}, ErrKeyNotFound
	}
	if strings.TrimSpace(secret.Keys[idx].RevokedAt) != "" {
		return IssuedKeyResult{}, fmt.Errorf("%w: cannot rotate a revoked key", ErrInvalidRequest)
	}

	plaintext, keyPrefix, salt, tokenHash, err := mintKeySecret(secret.Keys[idx].Channel)
	if err != nil {
		return IssuedKeyResult{}, err
	}

	secret.Keys[idx].KeyPrefix = keyPrefix
	secret.Keys[idx].Salt = salt
	secret.Keys[idx].TokenHash = tokenHash
	secret.Keys[idx].HashScheme = HashSchemeSalted
	secret.Keys[idx].LastUsedAt = ""
	secret.Keys[idx].UseCount = 0
	secret.UpdatedAt = formatInstant(now)

	if err := persistVaultAndIndex(resolved, passphrase, secret); err != nil {
		return IssuedKeyResult{}, err
	}
	return IssuedKeyResult{
		Key:          secret.Keys[idx].Summary(now),
		PlaintextKey: plaintext,
	}, nil
}

// RevokeKey permanently revokes a key so it can never authenticate again.
func RevokeKey(dir, passphrase, keyID string, now time.Time) (AgentKeySummary, error) {
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return AgentKeySummary{}, err
	}
	targetID := strings.TrimSpace(keyID)
	if targetID == "" {
		return AgentKeySummary{}, fmt.Errorf("%w: key_id is required", ErrInvalidRequest)
	}

	vaultMu.Lock()
	defer vaultMu.Unlock()

	secret, err := loadAndDecryptVault(resolved, passphrase)
	if err != nil {
		return AgentKeySummary{}, err
	}

	idx := findKeyIndex(secret.Keys, targetID)
	if idx < 0 {
		return AgentKeySummary{}, ErrKeyNotFound
	}
	nowStr := formatInstant(now)
	secret.Keys[idx].Enabled = false
	if strings.TrimSpace(secret.Keys[idx].RevokedAt) == "" {
		secret.Keys[idx].RevokedAt = nowStr
	}
	secret.UpdatedAt = nowStr

	if err := persistVaultAndIndex(resolved, passphrase, secret); err != nil {
		return AgentKeySummary{}, err
	}
	return secret.Keys[idx].Summary(now), nil
}

func mintKeySecret(channel string) (plaintext, keyPrefix, salt, tokenHash string, err error) {
	prefix := prefixForChannel(channel)
	rawHex, err := randomHex(32)
	if err != nil {
		return "", "", "", "", fmt.Errorf("generate key secret: %w", err)
	}
	salt, err = randomHex(DefaultSaltBytes)
	if err != nil {
		return "", "", "", "", fmt.Errorf("generate key salt: %w", err)
	}
	plaintext = prefix + rawHex
	keyPrefix = prefix + rawHex[:8]
	tokenHash = saltedTokenHash(salt, plaintext)
	return plaintext, keyPrefix, salt, tokenHash, nil
}

func prefixForChannel(channel string) string {
	switch channel {
	case ChannelCLI:
		return PrefixCLI
	case ChannelBoth:
		return PrefixBoth
	default:
		return PrefixMCP
	}
}

func normalizeKeyChannel(ch string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(ch)) {
	case "", ChannelMCP:
		return ChannelMCP, nil
	case ChannelCLI:
		return ChannelCLI, nil
	case ChannelBoth:
		return ChannelBoth, nil
	default:
		return "", fmt.Errorf("%w: channel must be mcp, cli, or both", ErrInvalidRequest)
	}
}

func normalizeScopes(in []string) ([]string, error) {
	if len(in) == 0 {
		return []string{ScopeRead}, nil
	}
	seen := map[string]bool{}
	for _, raw := range in {
		s := strings.ToUpper(strings.TrimSpace(raw))
		if s == "" {
			continue
		}
		if s != ScopeRead && s != ScopeDraft && s != ScopeCommit {
			return nil, fmt.Errorf("%w: unsupported scope %q (use R, D, or C)", ErrInvalidRequest, raw)
		}
		seen[s] = true
	}
	if len(seen) == 0 {
		return nil, fmt.Errorf("%w: at least one scope is required", ErrInvalidRequest)
	}
	out := make([]string, 0, len(seen))
	for _, level := range []string{ScopeRead, ScopeDraft, ScopeCommit} {
		if seen[level] {
			out = append(out, level)
		}
	}
	return out, nil
}

func normalizeStringList(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, item := range in {
		v := strings.TrimSpace(item)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func findKeyIndex(keys []AgentKeyRecord, keyID string) int {
	for i := range keys {
		if keys[i].KeyID == keyID {
			return i
		}
	}
	return -1
}
