package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/obs"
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
		if lvl != "R" && lvl != "D" && lvl != "C" {
			return nil, fmt.Errorf("scope %q is not allowed (allowed: R, D, C)", lvl)
		}
		levels[lvl] = true
	}
	if len(levels) == 0 {
		return nil, fmt.Errorf("--scopes must include at least one of R, D, C")
	}
	return levels, nil
}

func parseCSVList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	for _, tok := range strings.Split(raw, ",") {
		v := strings.TrimSpace(tok)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

func main() {
	var dbPath, role, scopes, actorID, transportMode, tokenEnv, logLevel string
	var allowedAccounts, allowedSubscriptions, allowedAnomalies string
	var backupDir string
	var allowSensitive bool

	// Local human CLI flags for issuing a single-use C-level confirmation token.
	// This path runs locally as ActorType="user", Entrypoint="cli" and is NEVER
	// exposed as an MCP tool over stdio.
	var issueConfirmToken bool
	var confirmAction, confirmTarget, humanActor string
	var confirmExpectedRev int

	fs := flag.NewFlagSet("yunshu-mcp", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&dbPath, "db", "", "path to Yunshu SQLite database (defaults to ~/Library/Application Support/Yunshu/yunshu.db)")
	fs.StringVar(&role, "role", "owner", "caller role: owner|agent|viewer (audit.query requires owner; viewer is R-only)")
	fs.StringVar(&scopes, "scopes", "R,D,C", "comma-separated permission levels (subset of R,D,C; C always requires one-time human confirmation_token)")
	fs.StringVar(&actorID, "actor-id", "mcp-agent", "agent actor_id recorded in audit_events")
	fs.StringVar(&tokenEnv, "token-env", "", "environment variable containing a Yunshu agent token")
	fs.StringVar(&transportMode, "transport-mode", "local_stdio", "transport boundary: local_stdio|loopback|remote (remote restricts to R only)")
	fs.StringVar(&allowedAccounts, "allowed-accounts", "", "optional comma-separated account_ids restricting resource scope")
	fs.StringVar(&allowedSubscriptions, "allowed-subscriptions", "", "optional comma-separated subscription_ids restricting resource scope")
	fs.StringVar(&allowedAnomalies, "allowed-anomalies", "", "optional comma-separated anomaly case_ids restricting resource scope")
	fs.StringVar(&backupDir, "backup-dir", os.Getenv("YUNSHU_BACKUP_DIR"), "local backup object directory for backup MCP tools")
	fs.BoolVar(&allowSensitive, "allow-sensitive", false, "allow returning sensitive fields such as entry notes")
	fs.StringVar(&logLevel, "log-level", os.Getenv("YUNSHU_LOG_LEVEL"), "structured log level written to stderr (DEBUG|INFO|WARN|ERROR)")

	fs.BoolVar(&issueConfirmToken, "issue-confirm-token", false, "local human CLI mode: issue a one-time C-level confirmation_token and exit (never exposed over MCP)")
	fs.StringVar(&confirmAction, "action", "", "C-level tool action for --issue-confirm-token (e.g. yunshu.ledger.confirm)")
	fs.StringVar(&confirmTarget, "target", "", "target draft_id or entry_id for --issue-confirm-token")
	fs.IntVar(&confirmExpectedRev, "expected-revision", 0, "expected revision verified by human before issuing confirmation token")
	fs.StringVar(&humanActor, "human-actor", "local-owner", "human owner actor_id recorded when issuing a confirmation token")

	if err := fs.Parse(os.Args[1:]); err != nil {
		os.Exit(2)
	}

	if strings.TrimSpace(dbPath) == "" {
		var err error
		dbPath, err = defaultDBPath()
		if err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: resolve default db path: %v\n", err)
			os.Exit(1)
		}
	}
	// Agent sessions must authenticate through the registry. Owner sessions are
	// retained for the local human/confirmation CLI path unless v2 vault enforces MCP keys.
	if !issueConfirmToken {
		requireAuth := strings.EqualFold(strings.TrimSpace(role), "agent") || strings.TrimSpace(tokenEnv) != ""
		rawToken := ""
		if strings.TrimSpace(tokenEnv) != "" {
			rawToken = os.Getenv(strings.TrimSpace(tokenEnv))
		} else if v := os.Getenv("YUNSHU_MCP_TOKEN"); strings.TrimSpace(v) != "" {
			rawToken = v
		} else if v := os.Getenv("YUNSHU_AGENT_KEY"); strings.TrimSpace(v) != "" {
			rawToken = v
		}

		allowedLevels, err := parseScopes(scopes)
		if err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: %v\n", err)
			os.Exit(2)
		}

		basePolicy := Policy{
			Role:          strings.ToLower(strings.TrimSpace(role)),
			AllowedLevels: allowedLevels,
			ResourceScope: ResourceScope{
				AccountIDs:      parseCSVList(allowedAccounts),
				SubscriptionIDs: parseCSVList(allowedSubscriptions),
				AnomalyIDs:      parseCSVList(allowedAnomalies),
			},
			TransportMode:  strings.ToLower(strings.TrimSpace(transportMode)),
			AllowSensitive: allowSensitive,
			ActorID:        strings.TrimSpace(actorID),
		}

		policy, _, authErr := resolveMCPPolicy("", basePolicy, rawToken, requireAuth, time.Now().UTC())
		if authErr != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: authentication failed: %v\n", authErr)
			os.Exit(3)
		}
		if err := policy.Validate(); err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: %v\n", err)
			os.Exit(2)
		}

		st, err := store.OpenStore(dbPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: open store: %v\n", err)
			os.Exit(1)
		}
		defer st.Close()

		var mcpStderr io.Writer
		parsedLevel := slog.LevelWarn
		if strings.TrimSpace(logLevel) != "" {
			lvl, lvlErr := obs.ParseLevel(logLevel)
			if lvlErr != nil {
				fmt.Fprintf(os.Stderr, "yunshu-mcp: %v\n", lvlErr)
				os.Exit(2)
			}
			parsedLevel = lvl
			mcpStderr = os.Stderr
		}
		if mgr, logErr := obs.NewManager(obs.Config{
			Level:  parsedLevel,
			Stderr: mcpStderr,
		}); logErr == nil {
			obs.SetDefault(mgr)
			defer mgr.Close()
		}

		a := app.New(st, app.WithClock(time.Now), app.WithLogger(obs.Default().Logger("mcp")), app.WithConfig(app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "mcp",
			DefaultActorType:  "agent",
			DefaultActorID:    policy.ActorID,
		}))

		srv, err := NewServerWithOptions(a, policy, nil, ServerOptions{Store: st, DBPath: dbPath, BackupDir: backupDir})
		if err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: init server: %v\n", err)
			os.Exit(2)
		}

		if err := srv.ServeStdio(context.Background(), os.Stdin, os.Stdout); err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: stdio error: %v\n", err)
			os.Exit(1)
		}
		return
	}

	if issueConfirmToken {
		st, err := store.OpenStore(dbPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: open store: %v\n", err)
			os.Exit(1)
		}
		defer st.Close()

		a := app.New(st, app.WithClock(time.Now), app.WithConfig(app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "cli",
			DefaultActorType:  "user",
			DefaultActorID:    strings.TrimSpace(humanActor),
		}))
		var tok app.ConfirmationToken
		var tokErr error
		if strings.TrimSpace(confirmAction) == toolConflictsAccept {
			tok, tokErr = issueConflictConfirmationToken(context.Background(), st, confirmTarget, confirmExpectedRev, strings.TrimSpace(humanActor))
		} else if financeTool(confirmAction) {
			var request any
			request, tokErr = financeRequest(confirmAction, json.RawMessage(confirmTarget))
			if tokErr == nil && confirmExpectedRev != 1 {
				tokErr = app.NewError(app.CodeInvalidArgument, false, "新请求的 expected_revision 必须为 1")
			}
			if tokErr == nil {
				tok, tokErr = a.IssueFinanceApproval(context.Background(), request)
			}
		} else {
			tok, tokErr = a.IssueConfirmationToken(context.Background(), app.ConfirmationTokenRequest{
				Action:           confirmAction,
				TargetID:         confirmTarget,
				ExpectedRevision: confirmExpectedRev,
				ActorType:        "user",
				ActorID:          strings.TrimSpace(humanActor),
				Entrypoint:       "cli",
			})
		}
		if tokErr != nil {
			ae := app.MapError(tokErr)
			fmt.Fprintf(os.Stderr, "yunshu-mcp: %s: %s\n", ae.Code, ae.Message)
			os.Exit(3)
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(tok); err != nil {
			fmt.Fprintf(os.Stderr, "yunshu-mcp: encode token: %v\n", err)
			os.Exit(1)
		}
		return
	}
}
