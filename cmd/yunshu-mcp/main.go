package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

func defaultDBPath() (string, error) {
	if env := strings.TrimSpace(os.Getenv("YUNSHU_DB")); env != "" {
		return env, nil
	}
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "Yunshu", "yunshu.db"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "Application Support", "Yunshu", "yunshu.db"), nil
}

func parseScopes(raw string) (map[string]bool, error) {
	levels := map[string]bool{}
	for _, tok := range strings.Split(raw, ",") {
		lvl := strings.ToUpper(strings.TrimSpace(tok))
		if lvl == "" {
			continue
		}
		if lvl != "R" && lvl != "D" {
			return nil, fmt.Errorf("scope %q is not allowed in MCP v1 (allowed: R, D)", lvl)
		}
		levels[lvl] = true
	}
	if len(levels) == 0 {
		return nil, fmt.Errorf("--scopes must include at least one of R, D")
	}
	return levels, nil
}

func main() {
	var dbPath, role, scopes, actorID string
	var allowSensitive bool

	fs := flag.NewFlagSet("yunshu-mcp", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&dbPath, "db", "", "path to Yunshu SQLite database (defaults to ~/Library/Application Support/Yunshu/yunshu.db)")
	fs.StringVar(&role, "role", "owner", "caller role: owner|agent (audit.query requires owner)")
	fs.StringVar(&scopes, "scopes", "R,D", "comma-separated permission levels (subset of R,D; C is disabled in v1)")
	fs.StringVar(&actorID, "actor-id", "mcp-agent", "agent actor_id recorded in audit_events")
	fs.BoolVar(&allowSensitive, "allow-sensitive", false, "allow returning sensitive fields such as entry notes")

	if err := fs.Parse(os.Args[1:]); err != nil {
		os.Exit(2)
	}

	allowedLevels, err := parseScopes(scopes)
	if err != nil {
		fmt.Fprintf(os.Stderr, "yunshu-mcp: %v\n", err)
		os.Exit(2)
	}

	policy := Policy{
		Role:           strings.ToLower(strings.TrimSpace(role)),
		AllowedLevels:  allowedLevels,
		AllowSensitive: allowSensitive,
		ActorID:        strings.TrimSpace(actorID),
	}
	if err := policy.Validate(); err != nil {
		fmt.Fprintf(os.Stderr, "yunshu-mcp: %v\n", err)
		os.Exit(2)
	}

	if strings.TrimSpace(dbPath) == "" {
		dbPath, err = defaultDBPath()
		if err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: resolve default db path: %v\n", err)
			os.Exit(1)
		}
	}

	st, err := store.OpenStore(dbPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "yunshu-mcp: open store: %v\n", err)
		os.Exit(1)
	}
	defer st.Close()

	a := app.New(st, app.WithConfig(app.Config{
		DefaultCurrency:   "CNY",
		DefaultEntrypoint: "mcp",
		DefaultActorType:  "agent",
		DefaultActorID:    policy.ActorID,
	}))

	srv, err := NewServer(a, policy, nil)
	if err != nil {
		fmt.Fprintf(os.Stderr, "yunshu-mcp: init server: %v\n", err)
		os.Exit(2)
	}

	if err := srv.ServeStdio(context.Background(), os.Stdin, os.Stdout); err != nil {
		fmt.Fprintf(os.Stderr, "yunshu-mcp: stdio error: %v\n", err)
		os.Exit(1)
	}
}
