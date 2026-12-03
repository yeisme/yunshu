package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/agentauth"
)

type agentTokenRecord struct {
	TokenID   string   `json:"token_id"`
	Name      string   `json:"name"`
	TokenHash string   `json:"token_hash"`
	Scopes    []string `json:"scopes"`
	RevokedAt string   `json:"revoked_at,omitempty"`
}

type agentTokenFile struct {
	Version int                `json:"version"`
	Tokens  []agentTokenRecord `json:"tokens"`
}

func agentTokenPath() (string, error) {
	if p := strings.TrimSpace(os.Getenv("YUNSHU_AGENT_TOKEN_FILE")); p != "" {
		return p, nil
	}
	base, err := os.UserConfigDir()
	if err == nil && strings.TrimSpace(base) != "" {
		return filepath.Join(base, "Yunshu", "agent_tokens.json"), nil
	}
	// UserConfigDir is available on supported platforms. The fallback keeps
	// stdio usable in minimal containers where it is not configured.
	u, uerr := user.Current()
	if uerr != nil || strings.TrimSpace(u.HomeDir) == "" {
		return "", errors.New("resolve Yunshu agent token registry path")
	}
	return filepath.Join(u.HomeDir, ".config", "yunshu", "agent_tokens.json"), nil
}

func authenticateAgentToken(raw string) (agentTokenRecord, error) {
	if strings.TrimSpace(raw) == "" {
		return agentTokenRecord{}, errors.New("missing MCP token")
	}
	path, err := agentTokenPath()
	if err != nil {
		return agentTokenRecord{}, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return agentTokenRecord{}, errors.New("agent token registry unavailable")
	}
	var f agentTokenFile
	if err := json.Unmarshal(data, &f); err != nil {
		return agentTokenRecord{}, errors.New("agent token registry is invalid")
	}
	sum := sha256.Sum256([]byte(raw))
	digest := hex.EncodeToString(sum[:])
	for _, rec := range f.Tokens {
		if rec.RevokedAt != "" || len(rec.TokenHash) != len(digest) {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(rec.TokenHash), []byte(digest)) == 1 {
			return rec, nil
		}
	}
	return agentTokenRecord{}, errors.New("invalid or revoked MCP token")
}

func tokenScopes(scopes []string) map[string]bool {
	allowed := map[string]bool{}
	for _, scope := range scopes {
		level := strings.ToUpper(strings.TrimSpace(scope))
		if level == "R" || level == "D" || level == "C" {
			allowed[level] = true
		}
	}
	return allowed
}

func validateTokenRecord(rec agentTokenRecord) error {
	if strings.TrimSpace(rec.Name) == "" || strings.TrimSpace(rec.TokenID) == "" {
		return errors.New("agent token has incomplete identity metadata")
	}
	if len(tokenScopes(rec.Scopes)) == 0 {
		return fmt.Errorf("agent token %s has no usable scopes", rec.TokenID)
	}
	return nil
}

// resolveMCPPolicy enforces agentauth v2 encrypted vault policy gates (KillSwitch,
// RequireMCPKey, Ed25519 index signature, channel, Scopes, AllowedTools, AccountIDs,
// AllowSensitive, AllowRender) while preserving legacy agent_tokens.json fallback
// when the v2 vault is not initialized.
func resolveMCPPolicy(vaultDir string, base Policy, rawToken string, requireAuth bool, now time.Time) (Policy, *agentauth.AuthenticateResult, error) {
	st, stErr := agentauth.Status(vaultDir, now)
	v2Present := stErr == nil && (st.VaultInitialized || !st.IndexValid)

	if v2Present {
		res, err := agentauth.Authenticate(vaultDir, rawToken, agentauth.ChannelMCP, now)
		if err != nil {
			return Policy{}, nil, err
		}
		if res.Authenticated {
			policy, err := applyAgentAuthToPolicy(base, res)
			return policy, &res, err
		}
		return base, &res, nil
	}

	// Legacy fallback when v2 vault is not initialized.
	if !requireAuth && strings.TrimSpace(rawToken) == "" {
		return base, nil, nil
	}
	res, err := agentauth.Authenticate(vaultDir, rawToken, agentauth.ChannelMCP, now)
	if err != nil {
		return Policy{}, nil, err
	}
	if !res.Authenticated || res.Key == nil {
		return Policy{}, nil, agentauth.ErrAuthRequired
	}
	policy, err := applyAgentAuthToPolicy(base, res)
	return policy, &res, err
}

func applyAgentAuthToPolicy(base Policy, res agentauth.AuthenticateResult) (Policy, error) {
	out := base
	out.Role = "agent"
	if res.Key != nil {
		if name := strings.TrimSpace(res.Key.Name); name != "" {
			out.ActorID = name
		} else if id := strings.TrimSpace(res.Key.KeyID); id != "" {
			out.ActorID = id
		}
	}
	if len(res.EffectiveScopes) > 0 {
		out.AllowedLevels = tokenScopes(res.EffectiveScopes)
	}
	if len(res.AllowedTools) > 0 {
		tools := make(map[string]bool, len(res.AllowedTools))
		for _, t := range res.AllowedTools {
			if v := strings.TrimSpace(t); v != "" {
				tools[v] = true
			}
		}
		if len(tools) > 0 {
			out.AllowedTools = tools
		}
	}
	if len(res.AccountIDs) > 0 {
		if len(out.ResourceScope.AccountIDs) == 0 {
			out.ResourceScope.AccountIDs = append([]string(nil), res.AccountIDs...)
		} else {
			allowed := map[string]bool{}
			for _, id := range res.AccountIDs {
				allowed[id] = true
			}
			var intersected []string
			for _, id := range out.ResourceScope.AccountIDs {
				if allowed[id] {
					intersected = append(intersected, id)
				}
			}
			// An empty account list means unrestricted to the handlers.
			if len(intersected) == 0 {
				return Policy{}, errors.New("MCP session and agent key have no accounts in common")
			}
			out.ResourceScope.AccountIDs = intersected
		}
	}
	if !res.Legacy {
		out.AllowSensitive = res.AllowSensitive
		allowRender := res.AllowRender
		out.AllowRender = &allowRender
	}
	return out, nil
}
