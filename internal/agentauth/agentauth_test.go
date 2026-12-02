package agentauth

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func useFastKDF(t *testing.T) {
	t.Helper()
	restore := SetKDFParamsForTest(1024, 1, 1)
	t.Cleanup(restore)
}

func TestVaultLifecycleAndSecurity(t *testing.T) {
	useFastKDF(t)
	dir := t.TempDir()
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	pass := "owner-master-passphrase-2026!"

	// 1. Pre-init status is safe and uninitialized.
	st, err := Status(dir, now)
	if err != nil {
		t.Fatalf("StatusAt pre-init: %v", err)
	}
	if st.VaultInitialized || !st.IndexValid || len(st.Keys) != 0 {
		t.Fatalf("unexpected pre-init status: %+v", st)
	}

	// Short passphrase rejected.
	if _, err := InitializeVault(dir, "short", AgentAccessPolicy{}, now); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("short passphrase err = %v, want ErrInvalidRequest", err)
	}

	// 2. Initialize vault.
	st, err = InitializeVault(dir, pass, AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: false,
		KillSwitch:    false,
	}, now)
	if err != nil {
		t.Fatalf("InitializeVaultAt: %v", err)
	}
	if !st.VaultInitialized || !st.IndexValid || st.VerifyPubB64 == "" || !st.Policy.RequireMCPKey || st.Policy.RequireCLIKey {
		t.Fatalf("unexpected initialized status: %+v", st)
	}
	verifyPub := st.VerifyPubB64

	// Double init rejected.
	if _, err := InitializeVault(dir, pass, AgentAccessPolicy{}, now); !errors.Is(err, ErrVaultAlreadyInitialized) {
		t.Fatalf("double init err = %v, want ErrVaultAlreadyInitialized", err)
	}

	// 3. Wrong passphrase rejected on verify & write ops.
	if err := VerifyPassphrase(dir, "wrong-passphrase"); !errors.Is(err, ErrInvalidPassphrase) {
		t.Fatalf("VerifyPassphrase wrong err = %v, want ErrInvalidPassphrase", err)
	}
	if err := VerifyPassphrase(dir, pass); err != nil {
		t.Fatalf("VerifyPassphrase valid err = %v", err)
	}
	if _, err := CreateKey(dir, "wrong-passphrase", CreateKeyRequest{Name: "bad", Channel: ChannelMCP, Scopes: []string{"R"}}, now); !errors.Is(err, ErrInvalidPassphrase) {
		t.Fatalf("CreateKey wrong pass err = %v, want ErrInvalidPassphrase", err)
	}

	// 4. Missing token behavior based on policy: MCP required, CLI optional.
	if _, err := Authenticate(dir, "", ChannelMCP, now); !errors.Is(err, ErrAuthRequired) {
		t.Fatalf("MCP empty token err = %v, want ErrAuthRequired", err)
	}
	cliAnon, err := Authenticate(dir, "", ChannelCLI, now)
	if err != nil || cliAnon.Authenticated || cliAnon.AuthRequired {
		t.Fatalf("CLI empty token when optional = (%+v, %v), want unauthenticated allowed", cliAnon, err)
	}

	// 5. Create MCP-only, CLI-only, and Both keys.
	mcpIssued, err := CreateKey(dir, pass, CreateKeyRequest{
		Name:           "Codex MCP",
		Channel:        ChannelMCP,
		Scopes:         []string{"R"},
		AllowedTools:   []string{"ledger_summary", "entries_list"},
		AccountIDs:     []string{"acct_1"},
		AllowSensitive: false,
		AllowRender:    true,
		ExpiresAt:      now.Add(2 * time.Hour).Format(time.RFC3339),
	}, now)
	if err != nil {
		t.Fatalf("CreateKey MCP: %v", err)
	}
	if !strings.HasPrefix(mcpIssued.PlaintextKey, PrefixMCP) || !strings.HasPrefix(mcpIssued.Key.KeyPrefix, PrefixMCP) {
		t.Fatalf("unexpected MCP key prefix: %+v", mcpIssued.Key)
	}

	cliIssued, err := CreateKey(dir, pass, CreateKeyRequest{
		Name:            "Local Script CLI",
		Channel:         ChannelCLI,
		Scopes:          []string{"R", "D"},
		AllowedCommands: []string{"status", "entries"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKey CLI: %v", err)
	}
	if !strings.HasPrefix(cliIssued.PlaintextKey, PrefixCLI) {
		t.Fatalf("unexpected CLI key prefix: %q", cliIssued.PlaintextKey)
	}

	bothIssued, err := CreateKey(dir, pass, CreateKeyRequest{
		Name:           "Full Agent",
		Channel:        ChannelBoth,
		Scopes:         []string{"R", "D", "C"},
		AllowSensitive: true,
	}, now)
	if err != nil {
		t.Fatalf("CreateKey Both: %v", err)
	}
	if !strings.HasPrefix(bothIssued.PlaintextKey, PrefixBoth) {
		t.Fatalf("unexpected Both key prefix: %q", bothIssued.PlaintextKey)
	}

	// Ensure plaintext secrets NEVER appear on disk in vault or index files.
	for _, fname := range []string{VaultFileName, IndexFileName} {
		raw, err := os.ReadFile(filepath.Join(dir, fname))
		if err != nil {
			t.Fatalf("read %s: %v", fname, err)
		}
		for _, secret := range []string{mcpIssued.PlaintextKey, cliIssued.PlaintextKey, bothIssued.PlaintextKey, pass} {
			if strings.Contains(string(raw), secret) {
				t.Fatalf("plaintext secret leaked in %s", fname)
			}
		}
	}

	// 6. Authenticate valid keys and verify channel isolation.
	authRes, err := AuthenticateWithRequest(dir, AuthenticateRequest{
		RawToken:       mcpIssued.PlaintextKey,
		Channel:        ChannelMCP,
		Now:            now.Add(30 * time.Minute),
		ExpectedPubB64: verifyPub,
	})
	if err != nil || !authRes.Authenticated || authRes.Key == nil || authRes.Key.KeyID != mcpIssued.Key.KeyID {
		t.Fatalf("Authenticate MCP valid = (%+v, %v)", authRes, err)
	}
	if len(authRes.EffectiveScopes) != 1 || authRes.EffectiveScopes[0] != "R" || !authRes.AllowRender || authRes.AllowSensitive {
		t.Fatalf("unexpected MCP effective perms: %+v", authRes)
	}

	// Wrong channel: ys_mcp_ on cli MUST be rejected!
	if _, err := Authenticate(dir, mcpIssued.PlaintextKey, ChannelCLI, now); !errors.Is(err, ErrChannelMismatch) {
		t.Fatalf("MCP key on CLI err = %v, want ErrChannelMismatch", err)
	}
	// Wrong channel: ys_cli_ on mcp MUST be rejected!
	if _, err := Authenticate(dir, cliIssued.PlaintextKey, ChannelMCP, now); !errors.Is(err, ErrChannelMismatch) {
		t.Fatalf("CLI key on MCP err = %v, want ErrChannelMismatch", err)
	}
	// Both key works on both channels.
	if res, err := Authenticate(dir, bothIssued.PlaintextKey, ChannelMCP, now); err != nil || !res.Authenticated {
		t.Fatalf("Both key on MCP failed: %v", err)
	}
	if res, err := Authenticate(dir, bothIssued.PlaintextKey, ChannelCLI, now); err != nil || !res.Authenticated {
		t.Fatalf("Both key on CLI failed: %v", err)
	}

	// 7. Expired key rejected.
	if _, err := Authenticate(dir, mcpIssued.PlaintextKey, ChannelMCP, now.Add(3*time.Hour)); !errors.Is(err, ErrTokenInvalid) {
		t.Fatalf("expired key err = %v, want ErrTokenInvalid", err)
	}

	// 8. Pause and resume key.
	paused, err := SetKeyEnabled(dir, pass, cliIssued.Key.KeyID, false, now.Add(time.Minute))
	if err != nil || paused.Enabled || paused.Status != KeyStatusPaused {
		t.Fatalf("SetKeyEnabled(false) = (%+v, %v)", paused, err)
	}
	if _, err := Authenticate(dir, cliIssued.PlaintextKey, ChannelCLI, now.Add(2*time.Minute)); !errors.Is(err, ErrTokenInvalid) {
		t.Fatalf("paused key err = %v, want ErrTokenInvalid", err)
	}
	resumed, err := SetKeyEnabled(dir, pass, cliIssued.Key.KeyID, true, now.Add(3*time.Minute))
	if err != nil || !resumed.Enabled || resumed.Status != KeyStatusActive {
		t.Fatalf("SetKeyEnabled(true) = (%+v, %v)", resumed, err)
	}
	if res, err := Authenticate(dir, cliIssued.PlaintextKey, ChannelCLI, now.Add(4*time.Minute)); err != nil || !res.Authenticated {
		t.Fatalf("resumed key failed: %v", err)
	}

	// 9. Rotate key: old secret invalid, new secret valid.
	rotated, err := RotateKey(dir, pass, cliIssued.Key.KeyID, now.Add(5*time.Minute))
	if err != nil {
		t.Fatalf("RotateKeyAt: %v", err)
	}
	if rotated.PlaintextKey == cliIssued.PlaintextKey || !strings.HasPrefix(rotated.PlaintextKey, PrefixCLI) {
		t.Fatalf("unexpected rotated key: %q", rotated.PlaintextKey)
	}
	if _, err := Authenticate(dir, cliIssued.PlaintextKey, ChannelCLI, now.Add(6*time.Minute)); !errors.Is(err, ErrTokenInvalid) {
		t.Fatalf("old rotated key err = %v, want ErrTokenInvalid", err)
	}
	if res, err := Authenticate(dir, rotated.PlaintextKey, ChannelCLI, now.Add(6*time.Minute)); err != nil || !res.Authenticated {
		t.Fatalf("new rotated key failed: %v", err)
	}

	// 10. Revoke key: permanently rejected; toggle/rotate refused.
	revoked, err := RevokeKey(dir, pass, rotated.Key.KeyID, now.Add(7*time.Minute))
	if err != nil || revoked.Status != KeyStatusRevoked || revoked.RevokedAt == "" {
		t.Fatalf("RevokeKeyAt = (%+v, %v)", revoked, err)
	}
	if _, err := Authenticate(dir, rotated.PlaintextKey, ChannelCLI, now.Add(8*time.Minute)); !errors.Is(err, ErrTokenInvalid) {
		t.Fatalf("revoked key err = %v, want ErrTokenInvalid", err)
	}
	if _, err := SetKeyEnabled(dir, pass, rotated.Key.KeyID, true, now.Add(9*time.Minute)); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("toggle revoked key err = %v, want ErrInvalidRequest", err)
	}
	if _, err := RotateKey(dir, pass, rotated.Key.KeyID, now.Add(9*time.Minute)); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("rotate revoked key err = %v, want ErrInvalidRequest", err)
	}

	// 11. Kill Switch rejects ALL keys AND anonymous CLI access.
	pol, err := UpdatePolicy(dir, pass, AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: false,
		KillSwitch:    true,
	}, now.Add(10*time.Minute))
	if err != nil || !pol.KillSwitch {
		t.Fatalf("UpdatePolicy KillSwitch = (%+v, %v)", pol, err)
	}
	if _, err := Authenticate(dir, bothIssued.PlaintextKey, ChannelMCP, now.Add(11*time.Minute)); !errors.Is(err, ErrKillSwitchActive) {
		t.Fatalf("KillSwitch MCP key err = %v, want ErrKillSwitchActive", err)
	}
	if _, err := Authenticate(dir, "", ChannelCLI, now.Add(11*time.Minute)); !errors.Is(err, ErrKillSwitchActive) {
		t.Fatalf("KillSwitch CLI anon err = %v, want ErrKillSwitchActive", err)
	}
}

func TestTamperDetectionEd25519(t *testing.T) {
	useFastKDF(t)
	dir := t.TempDir()
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	pass := "owner-tamper-test-passphrase!"

	st, err := InitializeVault(dir, pass, AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: true,
		KillSwitch:    false,
	}, now)
	if err != nil {
		t.Fatalf("InitializeVaultAt: %v", err)
	}
	issued, err := CreateKey(dir, pass, CreateKeyRequest{
		Name:    "ReadOnly MCP",
		Channel: ChannelMCP,
		Scopes:  []string{"R"},
	}, now)
	if err != nil {
		t.Fatalf("CreateKeyAt: %v", err)
	}

	// Sanity check: authenticates before tampering.
	if _, err := Authenticate(dir, issued.PlaintextKey, ChannelMCP, now); err != nil {
		t.Fatalf("Authenticate before tamper: %v", err)
	}

	// Tamper attack 1: escalate scopes ["R"] -> ["R","D","C"] in agent_vault.idx.json!
	idxPath := filepath.Join(dir, IndexFileName)
	raw, err := os.ReadFile(idxPath)
	if err != nil {
		t.Fatalf("read index: %v", err)
	}
	var idx signedIndexFile
	if err := json.Unmarshal(raw, &idx); err != nil {
		t.Fatalf("unmarshal index: %v", err)
	}
	idx.Payload.Keys[0].Scopes = []string{"R", "D", "C"}
	tamperedBytes, err := json.MarshalIndent(idx, "", "  ")
	if err != nil {
		t.Fatalf("marshal tampered index: %v", err)
	}
	if err := os.WriteFile(idxPath, tamperedBytes, 0o600); err != nil {
		t.Fatalf("write tampered index: %v", err)
	}

	if _, err := Authenticate(dir, issued.PlaintextKey, ChannelMCP, now); !errors.Is(err, ErrVaultTampered) {
		t.Fatalf("Authenticate after scope tamper err = %v, want ErrVaultTampered", err)
	}
	tamperedStatus, err := Status(dir, now)
	if err != nil {
		t.Fatalf("StatusAt after tamper: %v", err)
	}
	if tamperedStatus.IndexValid || tamperedStatus.TamperError == "" {
		t.Fatalf("expected IndexValid=false after tamper, got %+v", tamperedStatus)
	}

	// Tamper attack 2: restore valid index, then check pinned pubkey mismatch.
	if err := os.WriteFile(idxPath, raw, 0o600); err != nil {
		t.Fatalf("restore index: %v", err)
	}
	if _, err := AuthenticateWithRequest(dir, AuthenticateRequest{
		RawToken:       issued.PlaintextKey,
		Channel:        ChannelMCP,
		Now:            now,
		ExpectedPubB64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
	}); !errors.Is(err, ErrVaultTampered) {
		t.Fatalf("pinned pubkey mismatch err = %v, want ErrVaultTampered", err)
	}

	// Tamper attack 3: delete index file while vault exists -> fail closed!
	if err := os.Remove(idxPath); err != nil {
		t.Fatalf("remove index: %v", err)
	}
	if _, err := Authenticate(dir, issued.PlaintextKey, ChannelMCP, now); !errors.Is(err, ErrVaultTampered) {
		t.Fatalf("missing index err = %v, want ErrVaultTampered", err)
	}
	_ = st
}

func TestLegacyAgentTokensFallbackAndMigration(t *testing.T) {
	useFastKDF(t)
	dir := t.TempDir()
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)

	activePlain := "yst_legacy_active_token_1234567890"
	revokedPlain := "yst_legacy_revoked_token_0987654321"
	activeSum := sha256.Sum256([]byte(activePlain))
	revokedSum := sha256.Sum256([]byte(revokedPlain))

	legacyFile := legacyTokenFile{
		Version: 1,
		Tokens: []legacyTokenRecord{
			{
				TokenID:   "ytok_active_01",
				Name:      "Legacy Codex",
				TokenHash: hex.EncodeToString(activeSum[:]),
				Scopes:    []string{"R", "D"},
				CreatedAt: "2026-11-01T00:00:00Z",
			},
			{
				TokenID:   "ytok_revoked_02",
				Name:      "Revoked Agent",
				TokenHash: hex.EncodeToString(revokedSum[:]),
				Scopes:    []string{"R"},
				CreatedAt: "2026-11-01T00:00:00Z",
				RevokedAt: "2026-11-15T00:00:00Z",
			},
		},
	}
	raw, err := json.MarshalIndent(legacyFile, "", "  ")
	if err != nil {
		t.Fatalf("marshal legacy: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, LegacyFileName), raw, 0o600); err != nil {
		t.Fatalf("write legacy: %v", err)
	}

	// Pre-init status reports 1 active legacy token.
	pre, err := Status(dir, now)
	if err != nil {
		t.Fatalf("StatusAt pre-init: %v", err)
	}
	if pre.VaultInitialized || pre.LegacyTokenCount != 1 {
		t.Fatalf("pre-init status = %+v, want LegacyTokenCount=1", pre)
	}

	// Pre-init fallback authentication works for active legacy token, rejects revoked.
	res, err := Authenticate(dir, activePlain, ChannelMCP, now)
	if err != nil || !res.Authenticated || !res.Legacy || res.Key == nil || res.Key.KeyID != "ytok_active_01" {
		t.Fatalf("legacy fallback auth = (%+v, %v)", res, err)
	}
	if _, err := Authenticate(dir, revokedPlain, ChannelMCP, now); !errors.Is(err, ErrTokenInvalid) {
		t.Fatalf("revoked legacy fallback err = %v, want ErrTokenInvalid", err)
	}

	// Initialize v2 vault -> active legacy token is migrated, revoked is skipped.
	post, err := InitializeVault(dir, "migrate-passphrase-2026!", AgentAccessPolicy{
		RequireMCPKey: true,
		RequireCLIKey: true,
	}, now)
	if err != nil {
		t.Fatalf("InitializeVaultAt: %v", err)
	}
	if !post.VaultInitialized || len(post.Keys) != 1 || post.Keys[0].KeyID != "ytok_active_01" || post.ActiveKeyCount != 1 {
		t.Fatalf("migrated status = %+v, want 1 active migrated key", post)
	}

	// Migrated legacy token continues working against the v2 signed index!
	v2Res, err := Authenticate(dir, activePlain, ChannelMCP, now)
	if err != nil || !v2Res.Authenticated || v2Res.Key == nil || v2Res.Key.KeyID != "ytok_active_01" {
		t.Fatalf("migrated v2 auth = (%+v, %v)", v2Res, err)
	}
	if _, err := Authenticate(dir, revokedPlain, ChannelMCP, now); !errors.Is(err, ErrTokenInvalid) {
		t.Fatalf("revoked legacy after migration err = %v, want ErrTokenInvalid", err)
	}
}
