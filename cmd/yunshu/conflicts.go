package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
)

const cliConflictAcceptAction = "yunshu.conflicts.accept"

func (r *completeRunner) cmdConflicts(ctx context.Context, args []string) int {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" {
		fmt.Fprintln(r.stdout, "用法: yunshu conflicts list [--limit N]|accept <conflict-id> --confirm <token> --expected-revision <revision>")
		return cli.ExitOK
	}
	switch args[0] {
	case "list":
		return r.conflictsList(ctx, args[1:])
	case "accept":
		return r.conflictsAccept(ctx, args[1:])
	default:
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 conflicts 子命令"))
	}
}

func (r *completeRunner) openConflictStore() (*store.Store, func() error, error) {
	p := r.dbPath
	if p == "" {
		var err error
		p, err = cli.DefaultDBPath()
		if err != nil {
			return nil, nil, err
		}
	}
	st, err := store.OpenStore(p)
	if err != nil {
		return nil, nil, err
	}
	return st, st.Close, nil
}

func (r *completeRunner) conflictsList(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("conflicts list", flag.ContinueOnError)
	fs.SetOutput(r.stderr)
	limit := 100
	status := ""
	fs.IntVar(&limit, "limit", limit, "maximum records")
	fs.StringVar(&status, "status", "", "filter status")
	if err := fs.Parse(args); err != nil {
		return cli.ExitInvalidInput
	}
	st, closeStore, err := r.openConflictStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeStore()
	client, err := syncclient.New(st, syncclient.Config{Clock: r.clock})
	if err != nil {
		return r.fail(err)
	}
	items, err := client.Conflicts(ctx, limit)
	if err != nil {
		return r.fail(err)
	}
	if strings.TrimSpace(status) != "" {
		filtered := items[:0]
		for _, item := range items {
			if item.Status == status {
				filtered = append(filtered, item)
			}
		}
		items = filtered
	}
	if r.json {
		return r.emit(map[string]any{"items": items, "total": len(items)}, "conflicts.list")
	}
	for _, item := range items {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\trevision=%d\tfields=%d\n", item.ConflictID, item.EntityType, item.Status, item.ResolvedRevision, len(item.ConflictingFields))
	}
	return cli.ExitOK
}

func (r *completeRunner) conflictsAccept(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("conflicts accept", flag.ContinueOnError)
	fs.SetOutput(r.stderr)
	confirm := ""
	expected := 0
	fs.StringVar(&confirm, "confirm", "", "one-time human confirmation token")
	fs.IntVar(&expected, "expected-revision", 0, "revision reviewed by a human")
	if err := fs.Parse(args); err != nil {
		return cli.ExitInvalidInput
	}
	if fs.NArg() != 1 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "用法: conflicts accept <conflict-id> --confirm <token> --expected-revision <revision>"))
	}
	if strings.TrimSpace(confirm) == "" {
		return r.fail(app.NewError(app.CodeConfirmationRequired, false, "conflicts.accept 需要 --confirm <token>"))
	}
	if expected <= 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "--expected-revision 必须为正整数"))
	}
	st, closeStore, err := r.openConflictStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeStore()
	result, err := acceptConflictCLI(ctx, st, fs.Arg(0), confirm, expected)
	if err != nil {
		return r.fail(err)
	}
	if r.json {
		return r.emit(result, "conflicts.accept", result.ConflictID, result.Receipt.AuditID)
	}
	fmt.Fprintf(r.stdout, "CONFLICT_ACCEPTED %s revision=%d audit=%s\n", result.ConflictID, result.Revision, result.Receipt.AuditID)
	return cli.ExitOK
}

type cliConflictAcceptResult struct {
	ConflictID string `json:"conflict_id"`
	Status     string `json:"status"`
	Revision   int64  `json:"revision"`
	Receipt    struct {
		AuditID string `json:"audit_id"`
		TokenID string `json:"token_id,omitempty"`
	} `json:"receipt"`
}

func acceptConflictCLI(ctx context.Context, st *store.Store, conflictID, confirmationToken string, expectedRevision int) (cliConflictAcceptResult, error) {
	var out cliConflictAcceptResult
	conflictID = strings.TrimSpace(conflictID)
	err := st.WithTx(ctx, func(tx *sql.Tx) error {
		var status string
		var revision int64
		if err := tx.QueryRowContext(ctx, `SELECT status, resolved_revision FROM sync_conflicts WHERE conflict_id = ?`, conflictID).Scan(&status, &revision); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return app.NewError(app.CodeNotFound, false, "找不到冲突记录")
			}
			return err
		}
		if revision != int64(expectedRevision) {
			return app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("冲突 revision 已变化：期望 %d，当前 %d", expectedRevision, revision))
		}
		if status == "accepted" {
			out = cliConflictAcceptResult{ConflictID: conflictID, Status: status, Revision: revision}
			return nil
		}
		h := sha256.Sum256([]byte(strings.TrimSpace(confirmationToken)))
		var tokenID, action, target string
		var tokenRevision int
		var expires int64
		var consumed sql.NullString
		if err := tx.QueryRowContext(ctx, `SELECT token_id, action, target_id, expected_revision, expires_at_ms, consumed_at FROM app_confirmation_tokens WHERE token_hash = ?`, "sha256:"+hex.EncodeToString(h[:])).Scan(&tokenID, &action, &target, &tokenRevision, &expires, &consumed); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return app.NewError(app.CodeAuthInvalidToken, false, "confirmation_token 无效")
			}
			return err
		}
		if action != cliConflictAcceptAction || target != conflictID || tokenRevision != expectedRevision || consumed.Valid || expires <= time.Now().UnixMilli() {
			return app.NewError(app.CodeAuthInvalidToken, false, "confirmation_token 已失效或与冲突 revision 不匹配")
		}
		auditID := "audit_" + model.NewRequestID()
		now := time.Now().UTC().Format(time.RFC3339Nano)
		if _, err := tx.ExecContext(ctx, `UPDATE sync_conflicts SET status = 'accepted' WHERE conflict_id = ? AND status = 'recorded'`, conflictID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE app_confirmation_tokens SET consumed_at = ?, consumed_audit_id = ? WHERE token_id = ? AND consumed_at IS NULL`, now, auditID, tokenID); err != nil {
			return err
		}
		out = cliConflictAcceptResult{ConflictID: conflictID, Status: "accepted", Revision: revision}
		out.Receipt.AuditID = auditID
		out.Receipt.TokenID = tokenID
		return nil
	})
	return out, err
}
