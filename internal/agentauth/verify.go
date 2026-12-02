package agentauth

import (
	"crypto/subtle"
	"fmt"
	"strings"
	"time"
)

// Authenticate validates an incoming MCP or CLI agent token against the signed
// v2 verification index (or legacy agent_tokens.json if the v2 vault is not
// initialized yet). It never requires the Owner's master passphrase.
func Authenticate(dir, rawToken, channel string, now time.Time) (AuthenticateResult, error) {
	return AuthenticateWithRequest(dir, AuthenticateRequest{
		RawToken: rawToken,
		Channel:  channel,
		Now:      now,
	})
}

// AuthenticateWithRequest validates an agent authentication request with
// optional Ed25519 public key pinning (ExpectedPubB64).
func AuthenticateWithRequest(dir string, req AuthenticateRequest) (AuthenticateResult, error) {
	ch, err := normalizeAuthChannel(req.Channel)
	if err != nil {
		return AuthenticateResult{}, err
	}
	explicitDir := strings.TrimSpace(dir) != ""
	resolved, err := ResolveVaultDir(dir)
	if err != nil {
		return AuthenticateResult{}, err
	}
	now := req.Now

	hasVault := fileExists(vaultFilePath(resolved))
	hasIndex := fileExists(indexFilePath(resolved))
	if hasVault || hasIndex {
		return authenticateV2(resolved, req.RawToken, ch, now, req.ExpectedPubB64)
	}
	return authenticateLegacy(legacyTokenFilePath(resolved, explicitDir), req.RawToken, ch, now)
}

func authenticateV2(dir, rawToken, channel string, now time.Time, expectedPubB64 string) (AuthenticateResult, error) {
	if !fileExists(indexFilePath(dir)) {
		return AuthenticateResult{}, fmt.Errorf("%w: missing verification index", ErrVaultTampered)
	}
	idx, err := readSignedIndex(dir)
	if err != nil {
		return AuthenticateResult{}, err
	}
	if err := verifySignedIndex(idx, expectedPubB64); err != nil {
		return AuthenticateResult{}, err
	}

	policy := idx.Payload.Policy
	policy.VaultInitialized = true
	if policy.KillSwitch {
		return AuthenticateResult{}, ErrKillSwitchActive
	}

	required := (channel == ChannelMCP && policy.RequireMCPKey) || (channel == ChannelCLI && policy.RequireCLIKey)
	token := strings.TrimSpace(rawToken)
	if token == "" {
		if required {
			return AuthenticateResult{}, ErrAuthRequired
		}
		return AuthenticateResult{
			Authenticated: false,
			AuthRequired:  false,
			Policy:        policy,
		}, nil
	}

	var matched *AgentKeyRecord
	for i := range idx.Payload.Keys {
		if verifyRecordToken(idx.Payload.Keys[i], token) {
			rec := idx.Payload.Keys[i]
			matched = &rec
		}
	}
	if matched == nil {
		return AuthenticateResult{}, ErrTokenInvalid
	}
	if strings.TrimSpace(matched.RevokedAt) != "" || !matched.Enabled || matched.IsExpiredAt(now) {
		return AuthenticateResult{}, ErrTokenInvalid
	}
	if !channelAllows(matched.Channel, channel) {
		return AuthenticateResult{}, fmt.Errorf("%w: key channel %q cannot access %q", ErrChannelMismatch, matched.Channel, channel)
	}

	summary := matched.Summary(now)
	return AuthenticateResult{
		Authenticated:   true,
		AuthRequired:    required,
		Legacy:          matched.HashScheme == HashSchemeLegacy,
		Key:             &summary,
		Policy:          policy,
		EffectiveScopes: cloneStrings(summary.Scopes),
		AllowedTools:    cloneStrings(summary.AllowedTools),
		AllowedCommands: cloneStrings(summary.AllowedCommands),
		AccountIDs:      cloneStrings(summary.AccountIDs),
		AllowSensitive:  summary.AllowSensitive,
		AllowRender:     summary.AllowRender,
	}, nil
}

func authenticateLegacy(path, rawToken, channel string, now time.Time) (AuthenticateResult, error) {
	token := strings.TrimSpace(rawToken)
	if token == "" {
		if channel == ChannelMCP {
			return AuthenticateResult{}, ErrAuthRequired
		}
		return AuthenticateResult{
			Authenticated: false,
			AuthRequired:  false,
			Legacy:        true,
		}, nil
	}

	f, err := loadLegacyTokens(path)
	if err != nil {
		return AuthenticateResult{}, ErrTokenInvalid
	}
	digest := legacyTokenHash(token)
	var matched *legacyTokenRecord
	for i := range f.Tokens {
		rec := f.Tokens[i]
		if strings.TrimSpace(rec.RevokedAt) != "" || len(rec.TokenHash) != len(digest) {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(rec.TokenHash), []byte(digest)) == 1 {
			cp := rec
			matched = &cp
		}
	}
	if matched == nil {
		return AuthenticateResult{}, ErrTokenInvalid
	}
	scopes, err := normalizeScopes(matched.Scopes)
	if err != nil || len(scopes) == 0 {
		return AuthenticateResult{}, ErrTokenInvalid
	}
	summary := AgentKeySummary{
		KeyID:     matched.TokenID,
		Name:      matched.Name,
		KeyPrefix: "yst_legacy",
		Channel:   ChannelBoth,
		Scopes:    scopes,
		Enabled:   true,
		Status:    KeyStatusActive,
		CreatedAt: matched.CreatedAt,
	}
	_ = now
	return AuthenticateResult{
		Authenticated:   true,
		AuthRequired:    channel == ChannelMCP,
		Legacy:          true,
		Key:             &summary,
		EffectiveScopes: cloneStrings(scopes),
	}, nil
}

func normalizeAuthChannel(ch string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(ch)) {
	case ChannelMCP:
		return ChannelMCP, nil
	case ChannelCLI:
		return ChannelCLI, nil
	default:
		return "", fmt.Errorf("%w: auth channel must be mcp or cli", ErrInvalidRequest)
	}
}

func channelAllows(keyChannel, targetChannel string) bool {
	switch strings.ToLower(strings.TrimSpace(keyChannel)) {
	case ChannelBoth:
		return targetChannel == ChannelMCP || targetChannel == ChannelCLI
	case ChannelMCP:
		return targetChannel == ChannelMCP
	case ChannelCLI:
		return targetChannel == ChannelCLI
	default:
		return false
	}
}
