package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// agentTokenRecord deliberately stores only a sha256 digest. The plaintext is
// printed once by pair and is never persisted by Yunshu.
type agentTokenRecord struct {
	TokenID   string   `json:"token_id"`
	Name      string   `json:"name"`
	TokenHash string   `json:"token_hash"`
	Scopes    []string `json:"scopes"`
	CreatedAt string   `json:"created_at"`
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
	if err != nil || strings.TrimSpace(base) == "" {
		return "", fmt.Errorf("resolve user config directory: %w", err)
	}
	return filepath.Join(base, "Yunshu", "agent_tokens.json"), nil
}

func loadAgentTokenFile(path string) (agentTokenFile, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return agentTokenFile{Version: 1, Tokens: []agentTokenRecord{}}, nil
	}
	if err != nil {
		return agentTokenFile{}, err
	}
	var f agentTokenFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return agentTokenFile{}, fmt.Errorf("decode token registry: %w", err)
	}
	if f.Version == 0 {
		f.Version = 1
	}
	return f, nil
}

func saveAgentTokenFile(path string, f agentTokenFile) error {
	if f.Version == 0 {
		f.Version = 1
	}
	if f.Tokens == nil {
		f.Tokens = []agentTokenRecord{}
	}
	data, err := json.MarshalIndent(f, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".agent_tokens-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(0600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpName, path)
}

func randomOpaque(prefix string, n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return prefix + hex.EncodeToString(b), nil
}

func tokenDigest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func normalizeTokenScopes(raw string) ([]string, error) {
	seen := map[string]bool{}
	for _, part := range strings.Split(raw, ",") {
		part = strings.ToUpper(strings.TrimSpace(part))
		if part == "" {
			continue
		}
		if part != "R" && part != "D" && part != "C" {
			return nil, fmt.Errorf("scope %q is not allowed, use R, D, or C", part)
		}
		seen[part] = true
	}
	if len(seen) == 0 {
		return nil, errors.New("at least one scope is required")
	}
	levels := []string{}
	for _, level := range []string{"R", "D", "C"} {
		if seen[level] {
			levels = append(levels, level)
		}
	}
	return levels, nil
}

func runAuthCommand(_ context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, "usage: yunshu auth export-config --client codex|claude|dsh | pair --name <agent> | revoke --id <token-id> | scopes list")
		return 2
	}
	path, err := agentTokenPath()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	switch args[0] {
	case "pair":
		return authPair(args[1:], path, stdout, stderr)
	case "revoke":
		return authRevoke(args[1:], path, stdout, stderr)
	case "scopes":
		return authScopes(args[1:], path, stdout, stderr)
	case "export-config":
		return authExportConfig(args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "unknown auth command %q\n", args[0])
		return 2
	}
}

func authPair(args []string, path string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth pair", flag.ContinueOnError)
	fs.SetOutput(stderr)
	name := fs.String("name", "", "agent identity name")
	scope := fs.String("scopes", "R", "comma-separated scopes: R,D,C")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*name) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--name is required")
		}
		return 2
	}
	scopes, err := normalizeTokenScopes(*scope)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	tokenID, err := randomOpaque("ytok_", 12)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	plaintext, err := randomOpaque("yst_", 32)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	f.Tokens = append(f.Tokens, agentTokenRecord{
		TokenID: tokenID, Name: strings.TrimSpace(*name), TokenHash: tokenDigest(plaintext),
		Scopes: scopes, CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	if err := saveAgentTokenFile(path, f); err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	// This is the only command that emits the bearer value. It is intentionally
	// not included in export-config output or in the registry file.
	result := map[string]any{"token_id": tokenID, "name": strings.TrimSpace(*name), "scopes": scopes, "token": plaintext, "stored": "sha256-only"}
	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(result)
	return 0
}

func authRevoke(args []string, path string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth revoke", flag.ContinueOnError)
	fs.SetOutput(stderr)
	id := fs.String("id", "", "token id")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*id) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--id is required")
		}
		return 2
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	found := false
	for i := range f.Tokens {
		if f.Tokens[i].TokenID == strings.TrimSpace(*id) {
			f.Tokens[i].RevokedAt = time.Now().UTC().Format(time.RFC3339)
			found = true
		}
	}
	if !found {
		fmt.Fprintln(stderr, "token id not found")
		return 2
	}
	if err := saveAgentTokenFile(path, f); err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	_ = json.NewEncoder(stdout).Encode(map[string]any{"token_id": strings.TrimSpace(*id), "revoked": true})
	return 0
}

func authScopes(args []string, path string, stdout, stderr io.Writer) int {
	if len(args) != 1 || args[0] != "list" {
		fmt.Fprintln(stderr, "usage: yunshu auth scopes list")
		return 2
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	tokens := make([]map[string]any, 0, len(f.Tokens))
	for _, rec := range f.Tokens {
		item := map[string]any{"token_id": rec.TokenID, "name": rec.Name, "scopes": rec.Scopes, "created_at": rec.CreatedAt}
		if rec.RevokedAt != "" {
			item["revoked_at"] = rec.RevokedAt
		}
		tokens = append(tokens, item)
	}
	_ = json.NewEncoder(stdout).Encode(map[string]any{"scopes": []string{"R", "D", "C"}, "tokens": tokens})
	return 0
}

func authExportConfig(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth export-config", flag.ContinueOnError)
	fs.SetOutput(stderr)
	client := fs.String("client", "", "codex|claude|dsh")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*client) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--client is required")
		}
		return 2
	}
	mcpCommand := strings.TrimSpace(os.Getenv("YUNSHU_MCP_COMMAND"))
	if mcpCommand == "" {
		mcpCommand = "yunshu-mcp"
		if bin, err := os.Executable(); err == nil && filepath.Base(bin) == "yunshu" && filepath.Base(filepath.Dir(bin)) == "yunshu" {
			mcpCommand = filepath.Join(filepath.Dir(bin), "..", "yunshu-mcp", "yunshu-mcp")
		}
	}
	// The exported snippets point at an environment variable by name. They do
	// not contain a token value and therefore remain safe to paste into config.
	ref := "YUNSHU_MCP_TOKEN"
	clientName := strings.ToLower(strings.TrimSpace(*client))
	switch clientName {
	case "codex":
		fmt.Fprintf(stdout, "# Yunshu MCP; endpoint=stdio://yunshu; transport=stdio; token_ref=%s\n[mcp_servers.yunshu]\ncommand = %q\nargs = [\"--token-env\", %q, \"--role\", \"agent\"]\nenv_vars = [%q]\n", ref, mcpCommand, ref, ref)
	case "claude":
		fmt.Fprintf(stdout, "{\n  \"mcpServers\": {\n    \"yunshu\": {\n      \"command\": %q,\n      \"args\": [\"--token-env\", %q, \"--role\", \"agent\"],\n      \"env\": {\n        %q: \"${%s}\"\n      },\n      \"transport\": \"stdio\",\n      \"endpoint\": \"stdio://yunshu\",\n      \"token_ref\": %q\n    }\n  }\n}\n", mcpCommand, ref, ref, ref, ref)
	case "dsh":
		fmt.Fprintf(stdout, "{\n  \"mcp_servers\": {\n    \"yunshu\": {\n      \"endpoint\": \"stdio://yunshu\",\n      \"transport\": \"stdio\",\n      \"command\": %q,\n      \"args\": [\"--token-env\", %q, \"--role\", \"agent\"],\n      \"token_ref\": %q\n    }\n  }\n}\n", mcpCommand, ref, ref)
	default:
		fmt.Fprintf(stderr, "unsupported client %q (use codex, claude, or dsh)\n", *client)
		return 2
	}
	return 0
}
