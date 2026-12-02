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

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
)

// agentTokenRecord deliberately stores only a sha256 digest. The plaintext is
// printed once by pair and is never persisted by Yunshu.
// Retained for backward compatibility when v2 encrypted vault is not initialized.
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

func splitCSVFlags(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var out []string
	for _, part := range strings.Split(raw, ",") {
		if v := strings.TrimSpace(part); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func resolveAuthPassphrase(passphrase, passphraseEnv string) (string, error) {
	if passphrase != "" {
		return passphrase, nil
	}
	if envName := strings.TrimSpace(passphraseEnv); envName != "" {
		val := os.Getenv(envName)
		if val == "" {
			return "", fmt.Errorf("passphrase env %q is empty", envName)
		}
		return val, nil
	}
	if val := os.Getenv("YUNSHU_AGENT_VAULT_PASSPHRASE"); val != "" {
		return val, nil
	}
	return "", errors.New("owner passphrase is required (pass --passphrase, --passphrase-env, or set YUNSHU_AGENT_VAULT_PASSPHRASE)")
}

func encodeAuthJSON(stdout io.Writer, v any) int {
	enc := json.NewEncoder(stdout)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
	return cli.ExitOK
}

func authExitCodeForErr(err error) int {
	switch {
	case errors.Is(err, agentauth.ErrInvalidPassphrase),
		errors.Is(err, agentauth.ErrVaultTampered),
		errors.Is(err, agentauth.ErrKillSwitchActive),
		errors.Is(err, agentauth.ErrAuthRequired),
		errors.Is(err, agentauth.ErrTokenInvalid),
		errors.Is(err, agentauth.ErrChannelMismatch):
		return cli.ExitPermissionDenied
	default:
		return cli.ExitInvalidInput
	}
}

func runAuthCommand(_ context.Context, args []string, stdout, stderr io.Writer) int {
	if stdout == nil {
		stdout = os.Stdout
	}
	if stderr == nil {
		stderr = os.Stderr
	}
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" || args[0] == "help" {
		fmt.Fprintln(stderr, "usage: yunshu auth init|status|pair|pause|resume|rotate|revoke|policy|scopes list|export-config")
		if len(args) == 0 {
			return cli.ExitInvalidInput
		}
		return cli.ExitOK
	}
	switch args[0] {
	case "init":
		return authInit(args[1:], stdout, stderr)
	case "status":
		return authStatus(args[1:], stdout, stderr)
	case "pair":
		return authPair(args[1:], stdout, stderr)
	case "pause":
		return authToggleEnabled(args[1:], false, stdout, stderr)
	case "resume":
		return authToggleEnabled(args[1:], true, stdout, stderr)
	case "rotate":
		return authRotate(args[1:], stdout, stderr)
	case "revoke":
		return authRevoke(args[1:], stdout, stderr)
	case "policy":
		return authPolicy(args[1:], stdout, stderr)
	case "scopes":
		return authScopes(args[1:], stdout, stderr)
	case "export-config":
		return authExportConfig(args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "unknown auth command %q\n", args[0])
		return cli.ExitInvalidInput
	}
}

func authInit(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth init", flag.ContinueOnError)
	fs.SetOutput(stderr)
	passphrase := fs.String("passphrase", "", "owner master passphrase")
	passphraseEnv := fs.String("passphrase-env", "", "env var containing owner master passphrase")
	requireMCP := fs.Bool("require-mcp-key", true, "require API key for MCP sessions")
	requireCLI := fs.Bool("require-cli-key", false, "require API key for CLI commands")
	killSwitch := fs.Bool("kill-switch", false, "enable global agent kill switch")
	if err := fs.Parse(args); err != nil {
		return cli.ExitInvalidInput
	}
	pass, err := resolveAuthPassphrase(*passphrase, *passphraseEnv)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	st, err := agentauth.InitializeVault("", pass, agentauth.AgentAccessPolicy{
		RequireMCPKey: *requireMCP,
		RequireCLIKey: *requireCLI,
		KillSwitch:    *killSwitch,
	}, time.Now().UTC())
	if err != nil {
		fmt.Fprintln(stderr, err)
		return authExitCodeForErr(err)
	}
	return encodeAuthJSON(stdout, st)
}

func authStatus(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth status", flag.ContinueOnError)
	fs.SetOutput(stderr)
	if err := fs.Parse(args); err != nil {
		return cli.ExitInvalidInput
	}
	st, err := agentauth.Status("", time.Now().UTC())
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	return encodeAuthJSON(stdout, st)
}

func authPair(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth pair", flag.ContinueOnError)
	fs.SetOutput(stderr)
	name := fs.String("name", "", "agent identity name")
	channel := fs.String("channel", agentauth.ChannelMCP, "key channel: mcp|cli|both")
	scope := fs.String("scopes", "R", "comma-separated scopes: R,D,C")
	accounts := fs.String("accounts", "", "comma-separated allowed account IDs")
	tools := fs.String("tools", "", "comma-separated allowed MCP tool names")
	commands := fs.String("commands", "", "comma-separated allowed CLI command groups")
	expires := fs.String("expires", "", "optional RFC3339 expiration timestamp")
	allowSensitive := fs.Bool("allow-sensitive", false, "allow returning sensitive fields")
	noRender := fs.Bool("no-render", false, "disallow chart rendering tools")
	passphrase := fs.String("passphrase", "", "owner master passphrase")
	passphraseEnv := fs.String("passphrase-env", "", "env var containing owner master passphrase")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*name) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--name is required")
		}
		return cli.ExitInvalidInput
	}
	scopes, err := normalizeTokenScopes(*scope)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}

	st, stErr := agentauth.Status("", time.Now().UTC())
	if stErr == nil && (st.VaultInitialized || !st.IndexValid) {
		pass, pErr := resolveAuthPassphrase(*passphrase, *passphraseEnv)
		if pErr != nil {
			fmt.Fprintln(stderr, pErr)
			return cli.ExitInvalidInput
		}
		issued, cErr := agentauth.CreateKey("", pass, agentauth.CreateKeyRequest{
			Name:            strings.TrimSpace(*name),
			Channel:         strings.TrimSpace(*channel),
			Scopes:          scopes,
			AllowedTools:    splitCSVFlags(*tools),
			AllowedCommands: splitCSVFlags(*commands),
			AccountIDs:      splitCSVFlags(*accounts),
			AllowSensitive:  *allowSensitive,
			AllowRender:     !*noRender,
			ExpiresAt:       strings.TrimSpace(*expires),
		}, time.Now().UTC())
		if cErr != nil {
			fmt.Fprintln(stderr, cErr)
			return authExitCodeForErr(cErr)
		}
		return encodeAuthJSON(stdout, map[string]any{
			"key_id":        issued.Key.KeyID,
			"token_id":      issued.Key.KeyID,
			"name":          issued.Key.Name,
			"key_prefix":    issued.Key.KeyPrefix,
			"channel":       issued.Key.Channel,
			"scopes":        issued.Key.Scopes,
			"allow_render":  issued.Key.AllowRender,
			"plaintext_key": issued.PlaintextKey,
			"token":         issued.PlaintextKey,
			"key":           issued.Key,
			"stored":        "salted-sha256-vault-v2",
		})
	}

	// Legacy fallback when encrypted v2 vault is not initialized.
	path, err := agentTokenPath()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	tokenID, err := randomOpaque("ytok_", 12)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	plaintext, err := randomOpaque("yst_", 32)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	f.Tokens = append(f.Tokens, agentTokenRecord{
		TokenID: tokenID, Name: strings.TrimSpace(*name), TokenHash: tokenDigest(plaintext),
		Scopes: scopes, CreatedAt: time.Now().UTC().Format(time.RFC3339),
	})
	if err := saveAgentTokenFile(path, f); err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	result := map[string]any{"token_id": tokenID, "name": strings.TrimSpace(*name), "scopes": scopes, "token": plaintext, "stored": "sha256-only"}
	return encodeAuthJSON(stdout, result)
}

func authToggleEnabled(args []string, enabled bool, stdout, stderr io.Writer) int {
	cmdName := "yunshu auth pause"
	if enabled {
		cmdName = "yunshu auth resume"
	}
	fs := flag.NewFlagSet(cmdName, flag.ContinueOnError)
	fs.SetOutput(stderr)
	id := fs.String("id", "", "key id")
	passphrase := fs.String("passphrase", "", "owner master passphrase")
	passphraseEnv := fs.String("passphrase-env", "", "env var containing owner master passphrase")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*id) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--id is required")
		}
		return cli.ExitInvalidInput
	}
	pass, err := resolveAuthPassphrase(*passphrase, *passphraseEnv)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	sum, err := agentauth.SetKeyEnabled("", pass, strings.TrimSpace(*id), enabled, time.Now().UTC())
	if err != nil {
		fmt.Fprintln(stderr, err)
		return authExitCodeForErr(err)
	}
	return encodeAuthJSON(stdout, sum)
}

func authRotate(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth rotate", flag.ContinueOnError)
	fs.SetOutput(stderr)
	id := fs.String("id", "", "key id")
	passphrase := fs.String("passphrase", "", "owner master passphrase")
	passphraseEnv := fs.String("passphrase-env", "", "env var containing owner master passphrase")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*id) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--id is required")
		}
		return cli.ExitInvalidInput
	}
	pass, err := resolveAuthPassphrase(*passphrase, *passphraseEnv)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	issued, err := agentauth.RotateKey("", pass, strings.TrimSpace(*id), time.Now().UTC())
	if err != nil {
		fmt.Fprintln(stderr, err)
		return authExitCodeForErr(err)
	}
	return encodeAuthJSON(stdout, map[string]any{
		"key_id":        issued.Key.KeyID,
		"key_prefix":    issued.Key.KeyPrefix,
		"plaintext_key": issued.PlaintextKey,
		"token":         issued.PlaintextKey,
		"key":           issued.Key,
	})
}

func authRevoke(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth revoke", flag.ContinueOnError)
	fs.SetOutput(stderr)
	id := fs.String("id", "", "token or key id")
	passphrase := fs.String("passphrase", "", "owner master passphrase")
	passphraseEnv := fs.String("passphrase-env", "", "env var containing owner master passphrase")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*id) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--id is required")
		}
		return cli.ExitInvalidInput
	}

	st, stErr := agentauth.Status("", time.Now().UTC())
	if stErr == nil && (st.VaultInitialized || !st.IndexValid) {
		pass, pErr := resolveAuthPassphrase(*passphrase, *passphraseEnv)
		if pErr != nil {
			fmt.Fprintln(stderr, pErr)
			return cli.ExitInvalidInput
		}
		sum, rErr := agentauth.RevokeKey("", pass, strings.TrimSpace(*id), time.Now().UTC())
		if rErr != nil {
			fmt.Fprintln(stderr, rErr)
			return authExitCodeForErr(rErr)
		}
		return encodeAuthJSON(stdout, map[string]any{
			"key_id":   sum.KeyID,
			"token_id": sum.KeyID,
			"revoked":  true,
			"key":      sum,
		})
	}

	// Legacy fallback when encrypted v2 vault is not initialized.
	path, err := agentTokenPath()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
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
		return cli.ExitInvalidInput
	}
	if err := saveAgentTokenFile(path, f); err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	_ = json.NewEncoder(stdout).Encode(map[string]any{"token_id": strings.TrimSpace(*id), "revoked": true})
	return cli.ExitOK
}

func authPolicy(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth policy", flag.ContinueOnError)
	fs.SetOutput(stderr)
	requireMCP := fs.Bool("require-mcp-key", false, "require API key for MCP sessions")
	requireCLI := fs.Bool("require-cli-key", false, "require API key for CLI commands")
	killSwitch := fs.Bool("kill-switch", false, "enable global agent kill switch")
	passphrase := fs.String("passphrase", "", "owner master passphrase")
	passphraseEnv := fs.String("passphrase-env", "", "env var containing owner master passphrase")
	if err := fs.Parse(args); err != nil {
		return cli.ExitInvalidInput
	}
	st, err := agentauth.Status("", time.Now().UTC())
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	if !st.VaultInitialized {
		fmt.Fprintln(stderr, agentauth.ErrVaultNotInitialized)
		return cli.ExitInvalidInput
	}
	pass, err := resolveAuthPassphrase(*passphrase, *passphraseEnv)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	next := st.Policy
	fs.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "require-mcp-key":
			next.RequireMCPKey = *requireMCP
		case "require-cli-key":
			next.RequireCLIKey = *requireCLI
		case "kill-switch":
			next.KillSwitch = *killSwitch
		}
	})
	updated, err := agentauth.UpdatePolicy("", pass, next, time.Now().UTC())
	if err != nil {
		fmt.Fprintln(stderr, err)
		return authExitCodeForErr(err)
	}
	return encodeAuthJSON(stdout, updated)
}

func authScopes(args []string, stdout, stderr io.Writer) int {
	if len(args) != 1 || args[0] != "list" {
		fmt.Fprintln(stderr, "usage: yunshu auth scopes list")
		return cli.ExitInvalidInput
	}
	st, stErr := agentauth.Status("", time.Now().UTC())
	if stErr == nil && st.VaultInitialized {
		tokens := make([]map[string]any, 0, len(st.Keys))
		for _, k := range st.Keys {
			item := map[string]any{
				"token_id":        k.KeyID,
				"key_id":          k.KeyID,
				"name":            k.Name,
				"key_prefix":      k.KeyPrefix,
				"channel":         k.Channel,
				"scopes":          k.Scopes,
				"status":          k.Status,
				"allow_render":    k.AllowRender,
				"created_at":      k.CreatedAt,
				"expires_at":      k.ExpiresAt,
				"allow_sensitive": k.AllowSensitive,
			}
			if k.RevokedAt != "" {
				item["revoked_at"] = k.RevokedAt
			}
			tokens = append(tokens, item)
		}
		return encodeAuthJSON(stdout, map[string]any{
			"scopes":            []string{"R", "D", "C"},
			"vault_initialized": true,
			"policy":            st.Policy,
			"tokens":            tokens,
			"keys":              st.Keys,
		})
	}

	path, err := agentTokenPath()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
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
	return cli.ExitOK
}

func authExportConfig(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("yunshu auth export-config", flag.ContinueOnError)
	fs.SetOutput(stderr)
	client := fs.String("client", "", "codex|claude|dsh")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*client) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--client is required")
		}
		return cli.ExitInvalidInput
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
		return cli.ExitInvalidInput
	}
	return cli.ExitOK
}

// enforceCLIAgentAuth checks agentauth CLI policy gates (KillSwitch, RequireCLIKey,
// Ed25519 signature integrity, channel, AllowedCommands, and AllowRender) for all
// CLI commands except `version`, `auth`, and help.
func enforceCLIAgentAuth(remaining []string, jsonOut bool, stdout, stderr io.Writer, now time.Time) (int, *agentauth.AuthenticateResult) {
	if len(remaining) == 0 {
		return cli.ExitOK, nil
	}
	cmd := strings.ToLower(strings.TrimSpace(remaining[0]))
	if cmd == "version" || cmd == "auth" || cmd == "help" || cmd == "--help" || cmd == "-h" {
		return cli.ExitOK, nil
	}
	rawToken := strings.TrimSpace(os.Getenv("YUNSHU_CLI_TOKEN"))
	if rawToken == "" {
		rawToken = strings.TrimSpace(os.Getenv("YUNSHU_AGENT_KEY"))
	}
	authRes, err := agentauth.Authenticate("", rawToken, agentauth.ChannelCLI, now)
	if err != nil {
		code := app.CodePermissionDenied
		switch {
		case errors.Is(err, agentauth.ErrAuthRequired), errors.Is(err, agentauth.ErrTokenInvalid):
			code = app.CodeAuthInvalidToken
		case errors.Is(err, agentauth.ErrKillSwitchActive),
			errors.Is(err, agentauth.ErrVaultTampered),
			errors.Is(err, agentauth.ErrChannelMismatch):
			code = app.CodePermissionDenied
		}
		emitCLIAuthError(code, err.Error(), jsonOut, stdout, stderr, now)
		return cli.ExitPermissionDenied, nil
	}

	if authRes.Authenticated {
		if len(authRes.AllowedCommands) > 0 && !cliCommandAllowed(authRes.AllowedCommands, remaining) {
			emitCLIAuthError(app.CodePermissionDenied, fmt.Sprintf("agent key does not permit CLI command %q", cmd), jsonOut, stdout, stderr, now)
			return cli.ExitPermissionDenied, nil
		}
		if cmd == "render" && !authRes.AllowRender {
			emitCLIAuthError(app.CodePermissionDenied, "agent key does not permit render commands (allow_render=false)", jsonOut, stdout, stderr, now)
			return cli.ExitPermissionDenied, nil
		}
	}
	return cli.ExitOK, &authRes
}

func cliCommandAllowed(allowed []string, remaining []string) bool {
	if len(remaining) == 0 {
		return true
	}
	cmd := strings.ToLower(strings.TrimSpace(remaining[0]))
	sub := ""
	if len(remaining) > 1 {
		sub = cmd + " " + strings.ToLower(strings.TrimSpace(remaining[1]))
	}
	for _, item := range allowed {
		norm := strings.ToLower(strings.TrimSpace(item))
		if norm == "*" || norm == cmd || (sub != "" && norm == sub) {
			return true
		}
	}
	return false
}

func emitCLIAuthError(code, msg string, jsonOut bool, stdout, stderr io.Writer, now time.Time) {
	if stdout == nil {
		stdout = os.Stdout
	}
	if stderr == nil {
		stderr = os.Stderr
	}
	if jsonOut {
		env := model.ErrorEnvelope[any](now.In(model.Shanghai), "cli.auth", "cli-v1", model.Error{
			Code:      code,
			Message:   msg,
			Retryable: false,
		})
		_ = json.NewEncoder(stdout).Encode(env)
		return
	}
	fmt.Fprintf(stderr, "error [%s]: %s\n", code, msg)
}
