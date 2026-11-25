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
