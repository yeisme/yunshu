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
	if err := tmp.Chmod(0600); err == nil {
		_, err = tmp.Write(data)
	}
	if err == nil {
		err = tmp.Sync()
	}
	if cErr := tmp.Close(); err == nil {
		err = cErr
	}
	if err != nil {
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
		p := strings.ToUpper(strings.TrimSpace(part))
		if p == "" {
			continue
		}
		if p != "R" && p != "D" && p != "C" {
			return nil, fmt.Errorf("scope %q is not allowed, use R, D, or C", p)
		}
		seen[p] = true
	}
	var out []string
	for _, lvl := range []string{"R", "D", "C"} {
		if seen[lvl] {
			out = append(out, lvl)
		}
	}
	if len(out) == 0 {
		return nil, errors.New("at least one scope is required")
	}
	return out, nil
}

func splitCSVFlags(raw string) []string {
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
		if v := os.Getenv(envName); v != "" {
			return v, nil
		}
		return "", fmt.Errorf("passphrase env %q is empty", envName)
	}
	if v := os.Getenv("YUNSHU_AGENT_VAULT_PASSPHRASE"); v != "" {
		return v, nil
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

func authFail(stderr io.Writer, err error) int {
	fmt.Fprintln(stderr, err)
	switch {
	case errors.Is(err, agentauth.ErrInvalidPassphrase), errors.Is(err, agentauth.ErrVaultTampered),
		errors.Is(err, agentauth.ErrKillSwitchActive), errors.Is(err, agentauth.ErrAuthRequired),
		errors.Is(err, agentauth.ErrTokenInvalid), errors.Is(err, agentauth.ErrChannelMismatch):
		return cli.ExitPermissionDenied
	default:
		return cli.ExitInvalidInput
	}
}

func authReply(stdout, stderr io.Writer, v any, err error) int {
	if err != nil {
		return authFail(stderr, err)
	}
	return encodeAuthJSON(stdout, v)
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
	table := map[string]func([]string, io.Writer, io.Writer) int{
		"init": authInit, "status": authStatus, "pair": authPair, "rotate": authRotate,
		"pause":         func(a []string, o, e io.Writer) int { return authToggleEnabled(a, false, o, e) },
		"resume":        func(a []string, o, e io.Writer) int { return authToggleEnabled(a, true, o, e) },
		"revoke":        authRevoke,
		"policy":        authPolicy,
		"scopes":        authScopes,
		"export-config": authExportConfig,
	}
	if fn, ok := table[args[0]]; ok {
		return fn(args[1:], stdout, stderr)
	}
	fmt.Fprintf(stderr, "unknown auth command %q\n", args[0])
	return cli.ExitInvalidInput
}

func authFlagSet(name string, stderr io.Writer) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	return fs
}

func authInit(args []string, stdout, stderr io.Writer) int {
	fs := authFlagSet("yunshu auth init", stderr)
	passF, passEnv := fs.String("passphrase", "", ""), fs.String("passphrase-env", "", "")
	reqMCP, reqCLI, kill := fs.Bool("require-mcp-key", true, ""), fs.Bool("require-cli-key", false, ""), fs.Bool("kill-switch", false, "")
	if fs.Parse(args) != nil {
		return cli.ExitInvalidInput
	}
	pass, err := resolveAuthPassphrase(*passF, *passEnv)
	if err != nil {
		return authFail(stderr, err)
	}
	st, err := agentauth.InitializeVault("", pass, agentauth.AgentAccessPolicy{RequireMCPKey: *reqMCP, RequireCLIKey: *reqCLI, KillSwitch: *kill}, time.Now().UTC())
	return authReply(stdout, stderr, st, err)
}

func authStatus(args []string, stdout, stderr io.Writer) int {
	if authFlagSet("yunshu auth status", stderr).Parse(args) != nil {
		return cli.ExitInvalidInput
	}
	st, err := agentauth.Status("", time.Now().UTC())
	return authReply(stdout, stderr, st, err)
}

func authPair(args []string, stdout, stderr io.Writer) int {
	fs := authFlagSet("yunshu auth pair", stderr)
	name, channel, scope := fs.String("name", "", ""), fs.String("channel", agentauth.ChannelMCP, ""), fs.String("scopes", "R", "")
	accounts, tools, commands, expires := fs.String("accounts", "", ""), fs.String("tools", "", ""), fs.String("commands", "", ""), fs.String("expires", "", "")
	allowSens, noRender := fs.Bool("allow-sensitive", false, ""), fs.Bool("no-render", false, "")
	passF, passEnv := fs.String("passphrase", "", ""), fs.String("passphrase-env", "", "")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*name) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--name is required")
		}
		return cli.ExitInvalidInput
	}
	scopes, err := normalizeTokenScopes(*scope)
	if err != nil {
		return authFail(stderr, err)
	}
	if st, stErr := agentauth.Status("", time.Now().UTC()); stErr == nil && (st.VaultInitialized || !st.IndexValid) {
		pass, err := resolveAuthPassphrase(*passF, *passEnv)
		if err != nil {
			return authFail(stderr, err)
		}
		issued, err := agentauth.CreateKey("", pass, agentauth.CreateKeyRequest{
			Name: strings.TrimSpace(*name), Channel: strings.TrimSpace(*channel), Scopes: scopes,
			AllowedTools: splitCSVFlags(*tools), AllowedCommands: splitCSVFlags(*commands), AccountIDs: splitCSVFlags(*accounts),
			AllowSensitive: *allowSens, AllowRender: !*noRender, ExpiresAt: strings.TrimSpace(*expires),
		}, time.Now().UTC())
		return authReply(stdout, stderr, map[string]any{
			"key_id": issued.Key.KeyID, "token_id": issued.Key.KeyID, "name": issued.Key.Name, "key_prefix": issued.Key.KeyPrefix,
			"channel": issued.Key.Channel, "scopes": issued.Key.Scopes, "allow_render": issued.Key.AllowRender,
			"plaintext_key": issued.PlaintextKey, "token": issued.PlaintextKey, "key": issued.Key, "stored": "salted-sha256-vault-v2",
		}, err)
	}
	path, err := agentTokenPath()
	if err != nil {
		return authFail(stderr, err)
	}
	tokenID, err := randomOpaque("ytok_", 12)
	if err != nil {
		return authFail(stderr, err)
	}
	plaintext, err := randomOpaque("yst_", 32)
	if err != nil {
		return authFail(stderr, err)
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		return authFail(stderr, err)
	}
	f.Tokens = append(f.Tokens, agentTokenRecord{TokenID: tokenID, Name: strings.TrimSpace(*name), TokenHash: tokenDigest(plaintext), Scopes: scopes, CreatedAt: time.Now().UTC().Format(time.RFC3339)})
	return authReply(stdout, stderr, map[string]any{"token_id": tokenID, "name": strings.TrimSpace(*name), "scopes": scopes, "token": plaintext, "stored": "sha256-only"}, saveAgentTokenFile(path, f))
}

func parseAuthIDPass(cmd string, args []string, stderr io.Writer) (string, string, bool) {
	fs := authFlagSet(cmd, stderr)
	id, pF, pEnv := fs.String("id", "", ""), fs.String("passphrase", "", ""), fs.String("passphrase-env", "", "")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*id) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--id is required")
		}
		return "", "", false
	}
	p, err := resolveAuthPassphrase(*pF, *pEnv)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return "", "", false
	}
	return strings.TrimSpace(*id), p, true
}

func authToggleEnabled(args []string, enabled bool, stdout, stderr io.Writer) int {
	cmd := "yunshu auth pause"
	if enabled {
		cmd = "yunshu auth resume"
	}
	id, pass, ok := parseAuthIDPass(cmd, args, stderr)
	if !ok {
		return cli.ExitInvalidInput
	}
	sum, err := agentauth.SetKeyEnabled("", pass, id, enabled, time.Now().UTC())
	return authReply(stdout, stderr, sum, err)
}

func authRotate(args []string, stdout, stderr io.Writer) int {
	id, pass, ok := parseAuthIDPass("yunshu auth rotate", args, stderr)
	if !ok {
		return cli.ExitInvalidInput
	}
	issued, err := agentauth.RotateKey("", pass, id, time.Now().UTC())
	return authReply(stdout, stderr, map[string]any{"key_id": issued.Key.KeyID, "key_prefix": issued.Key.KeyPrefix, "plaintext_key": issued.PlaintextKey, "token": issued.PlaintextKey, "key": issued.Key}, err)
}

func authRevoke(args []string, stdout, stderr io.Writer) int {
	fs := authFlagSet("yunshu auth revoke", stderr)
	id, passF, passEnv := fs.String("id", "", ""), fs.String("passphrase", "", ""), fs.String("passphrase-env", "", "")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*id) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--id is required")
		}
		return cli.ExitInvalidInput
	}
	tid := strings.TrimSpace(*id)
	if st, stErr := agentauth.Status("", time.Now().UTC()); stErr == nil && (st.VaultInitialized || !st.IndexValid) {
		pass, err := resolveAuthPassphrase(*passF, *passEnv)
		if err != nil {
			return authFail(stderr, err)
		}
		sum, err := agentauth.RevokeKey("", pass, tid, time.Now().UTC())
		return authReply(stdout, stderr, map[string]any{"key_id": sum.KeyID, "token_id": sum.KeyID, "revoked": true, "key": sum}, err)
	}
	path, err := agentTokenPath()
	if err != nil {
		return authFail(stderr, err)
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		return authFail(stderr, err)
	}
	found := false
	for i := range f.Tokens {
		if f.Tokens[i].TokenID == tid {
			f.Tokens[i].RevokedAt, found = time.Now().UTC().Format(time.RFC3339), true
		}
	}
	if !found {
		fmt.Fprintln(stderr, "token id not found")
		return cli.ExitInvalidInput
	}
	if err := saveAgentTokenFile(path, f); err != nil {
		return authFail(stderr, err)
	}
	_ = json.NewEncoder(stdout).Encode(map[string]any{"token_id": tid, "revoked": true})
	return cli.ExitOK
}

func authPolicy(args []string, stdout, stderr io.Writer) int {
	fs := authFlagSet("yunshu auth policy", stderr)
	reqMCP, reqCLI, kill := fs.Bool("require-mcp-key", false, ""), fs.Bool("require-cli-key", false, ""), fs.Bool("kill-switch", false, "")
	passF, passEnv := fs.String("passphrase", "", ""), fs.String("passphrase-env", "", "")
	if fs.Parse(args) != nil {
		return cli.ExitInvalidInput
	}
	st, err := agentauth.Status("", time.Now().UTC())
	if err != nil {
		return authFail(stderr, err)
	}
	if !st.VaultInitialized {
		return authFail(stderr, agentauth.ErrVaultNotInitialized)
	}
	pass, err := resolveAuthPassphrase(*passF, *passEnv)
	if err != nil {
		return authFail(stderr, err)
	}
	next := st.Policy
	fs.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "require-mcp-key":
			next.RequireMCPKey = *reqMCP
		case "require-cli-key":
			next.RequireCLIKey = *reqCLI
		case "kill-switch":
			next.KillSwitch = *kill
		}
	})
	updated, err := agentauth.UpdatePolicy("", pass, next, time.Now().UTC())
	return authReply(stdout, stderr, updated, err)
}

func authScopes(args []string, stdout, stderr io.Writer) int {
	if len(args) != 1 || args[0] != "list" {
		fmt.Fprintln(stderr, "usage: yunshu auth scopes list")
		return cli.ExitInvalidInput
	}
	if st, err := agentauth.Status("", time.Now().UTC()); err == nil && st.VaultInitialized {
		tokens := make([]map[string]any, 0, len(st.Keys))
		for _, k := range st.Keys {
			item := map[string]any{"token_id": k.KeyID, "key_id": k.KeyID, "name": k.Name, "key_prefix": k.KeyPrefix, "channel": k.Channel, "scopes": k.Scopes, "status": k.Status, "allow_render": k.AllowRender, "created_at": k.CreatedAt, "expires_at": k.ExpiresAt, "allow_sensitive": k.AllowSensitive}
			if k.RevokedAt != "" {
				item["revoked_at"] = k.RevokedAt
			}
			tokens = append(tokens, item)
		}
		return encodeAuthJSON(stdout, map[string]any{"scopes": []string{"R", "D", "C"}, "vault_initialized": true, "policy": st.Policy, "tokens": tokens, "keys": st.Keys})
	}
	path, err := agentTokenPath()
	if err != nil {
		return authFail(stderr, err)
	}
	f, err := loadAgentTokenFile(path)
	if err != nil {
		return authFail(stderr, err)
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
	fs := authFlagSet("yunshu auth export-config", stderr)
	client := fs.String("client", "", "codex|claude|dsh")
	if err := fs.Parse(args); err != nil || strings.TrimSpace(*client) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--client is required")
		}
		return cli.ExitInvalidInput
	}
	mcpCmd := strings.TrimSpace(os.Getenv("YUNSHU_MCP_COMMAND"))
	if mcpCmd == "" {
		mcpCmd = "yunshu-mcp"
		if bin, err := os.Executable(); err == nil && filepath.Base(bin) == "yunshu" && filepath.Base(filepath.Dir(bin)) == "yunshu" {
			mcpCmd = filepath.Join(filepath.Dir(bin), "..", "yunshu-mcp", "yunshu-mcp")
		}
	}
	const ref = "YUNSHU_MCP_TOKEN"
	switch strings.ToLower(strings.TrimSpace(*client)) {
	case "codex":
		fmt.Fprintf(stdout, "# Yunshu MCP; endpoint=stdio://yunshu; transport=stdio; token_ref=%s\n[mcp_servers.yunshu]\ncommand = %q\nargs = [\"--token-env\", %q, \"--role\", \"agent\"]\nenv_vars = [%q]\n", ref, mcpCmd, ref, ref)
	case "claude":
		fmt.Fprintf(stdout, "{\n  \"mcpServers\": {\n    \"yunshu\": {\n      \"command\": %q,\n      \"args\": [\"--token-env\", %q, \"--role\", \"agent\"],\n      \"env\": {\n        %q: \"${%s}\"\n      },\n      \"transport\": \"stdio\",\n      \"endpoint\": \"stdio://yunshu\",\n      \"token_ref\": %q\n    }\n  }\n}\n", mcpCmd, ref, ref, ref, ref)
	case "dsh":
		fmt.Fprintf(stdout, "{\n  \"mcp_servers\": {\n    \"yunshu\": {\n      \"endpoint\": \"stdio://yunshu\",\n      \"transport\": \"stdio\",\n      \"command\": %q,\n      \"args\": [\"--token-env\", %q, \"--role\", \"agent\"],\n      \"token_ref\": %q\n    }\n  }\n}\n", mcpCmd, ref, ref)
	default:
		fmt.Fprintf(stderr, "unsupported client %q (use codex, claude, or dsh)\n", *client)
		return cli.ExitInvalidInput
	}
	return cli.ExitOK
}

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
		if errors.Is(err, agentauth.ErrAuthRequired) || errors.Is(err, agentauth.ErrTokenInvalid) {
			code = app.CodeAuthInvalidToken
		}
		emitCLIAuthError(code, err.Error(), jsonOut, stdout, stderr, now)
		return cli.ExitPermissionDenied, nil
	}
	if authRes.Authenticated && len(authRes.AllowedCommands) > 0 && !cliCommandAllowed(authRes.AllowedCommands, remaining) {
		emitCLIAuthError(app.CodePermissionDenied, fmt.Sprintf("agent key does not permit CLI command %q", cmd), jsonOut, stdout, stderr, now)
		return cli.ExitPermissionDenied, nil
	}
	return cli.ExitOK, &authRes
}

func cliCommandAllowed(allowed, remaining []string) bool {
	if len(remaining) == 0 {
		return true
	}
	cmd := strings.ToLower(strings.TrimSpace(remaining[0]))
	sub := ""
	if len(remaining) > 1 {
		sub = cmd + " " + strings.ToLower(strings.TrimSpace(remaining[1]))
	}
	for _, item := range allowed {
		if norm := strings.ToLower(strings.TrimSpace(item)); norm == "*" || norm == cmd || (sub != "" && norm == sub) {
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
		_ = json.NewEncoder(stdout).Encode(model.ErrorEnvelope[any](now.In(model.Shanghai), "cli.auth", "cli-v1", model.Error{Code: code, Message: msg}))
		return
	}
	fmt.Fprintf(stderr, "error [%s]: %s\n", code, msg)
}
