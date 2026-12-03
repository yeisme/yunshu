package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/backup"
	"yunshu/internal/model"
	"yunshu/internal/syncclient"
)

const (
	toolBackupList      = "yunshu.backup.list"
	toolBackupVerify    = "yunshu.backup.verify"
	toolBackupCreate    = "yunshu.backup.create"
	toolConflictsList   = "yunshu.conflicts.list"
	toolConflictsAccept = "yunshu.conflicts.accept"
)

type backupListArgs struct {
	ObjectDir string `json:"object_dir,omitempty"`
	Cursor    string `json:"cursor,omitempty"`
	PageSize  int    `json:"page_size,omitempty"`
}

type backupVerifyArgs struct {
	BackupID  string `json:"backup_id"`
	ObjectDir string `json:"object_dir,omitempty"`
	Mnemonic  string `json:"mnemonic,omitempty"`
}

type backupCreateArgs struct {
	IdempotencyKey string `json:"idempotency_key"`
	ObjectDir      string `json:"object_dir,omitempty"`
	Mnemonic       string `json:"mnemonic"`
	Kind           string `json:"kind,omitempty"`
	BaseID         string `json:"base_id,omitempty"`
	SchemaVersion  int    `json:"schema_version,omitempty"`
	ChunkSize      int    `json:"chunk_size,omitempty"`
}

type conflictsListArgs struct {
	Limit  int    `json:"limit,omitempty"`
	Status string `json:"status,omitempty"`
}

type conflictsAcceptArgs struct {
	ConflictID        string `json:"conflict_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
}

type backupCreateResult struct {
	Fingerprint string          `json:"-"`
	Manifest    backup.Manifest `json:"manifest"`
}

type backupListData struct {
	Items      []backup.Manifest `json:"items"`
	Total      int               `json:"total"`
	NextCursor *string           `json:"next_cursor"`
}

type backupVerifyData struct {
	BackupID         string `json:"backup_id"`
	Verified         bool   `json:"verified"`
	PlaintextChecked bool   `json:"plaintext_checked"`
}

type backupCreateData struct {
	Manifest backup.Manifest `json:"manifest"`
	Receipt  struct {
		IdempotencyKey string `json:"idempotency_key"`
		AuditID        string `json:"audit_id"`
	} `json:"receipt"`
}

type conflictsListData struct {
	Items []syncclient.ConflictRecord `json:"items"`
	Total int                         `json:"total"`
}

type conflictAcceptData struct {
	ConflictID string `json:"conflict_id"`
	Status     string `json:"status"`
	Revision   int64  `json:"revision"`
	Receipt    struct {
		AuditID string `json:"audit_id"`
		TokenID string `json:"token_id,omitempty"`
	} `json:"receipt"`
}

func backupTools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolBackupList,
				Description: "List encrypted backup manifests from the configured object directory. Manifest metadata contains no ledger plaintext. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"object_dir": map[string]any{"type": "string", "minLength": 1},
					"cursor":     map[string]any{"type": "string"},
					"page_size":  map[string]any{"type": "integer", "minimum": 1, "maximum": 100},
				}),
				Annotations: ToolAnnotations{Title: "List Backups", ReadOnlyHint: true, IdempotentHint: true, PermissionLevel: "R", HumanConfirmation: false},
			},
			handler: handleBackupList,
		},
		{
			def: ToolDefinition{
				Name:        toolBackupVerify,
				Description: "Verify backup ciphertext and, when a mnemonic is supplied, decrypt and verify the plaintext checksum. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"backup_id":  map[string]any{"type": "string", "minLength": 1},
					"object_dir": map[string]any{"type": "string", "minLength": 1},
					"mnemonic":   map[string]any{"type": "string"},
				}, "backup_id"),
				Annotations: ToolAnnotations{Title: "Verify Backup", ReadOnlyHint: true, IdempotentHint: true, PermissionLevel: "R", HumanConfirmation: false},
			},
			handler: handleBackupVerify,
		},
		{
			def: ToolDefinition{
				Name:        toolBackupCreate,
				Description: "Create an encrypted full or incremental backup from the local SQLite snapshot. Repeated idempotency_key values return the original manifest. [permission_level=D; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"idempotency_key": map[string]any{"type": "string", "minLength": 1, "maxLength": 200},
					"object_dir":      map[string]any{"type": "string", "minLength": 1},
					"mnemonic":        map[string]any{"type": "string", "minLength": 1},
					"kind":            map[string]any{"type": "string", "enum": []string{backup.KindFull, backup.KindIncremental}},
					"base_id":         map[string]any{"type": "string"},
					"schema_version":  map[string]any{"type": "integer", "minimum": 0},
					"chunk_size":      map[string]any{"type": "integer", "minimum": 1024, "maximum": 64 << 20},
				}, "idempotency_key", "mnemonic"),
				Annotations: ToolAnnotations{Title: "Create Backup", ReadOnlyHint: false, IdempotentHint: true, PermissionLevel: "D", HumanConfirmation: true},
			},
			handler: handleBackupCreate,
		},
		{
			def: ToolDefinition{
				Name:        toolConflictsList,
				Description: "List local E2E sync conflict records including field-level base, local, remote, and winning values. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"limit":  map[string]any{"type": "integer", "minimum": 1, "maximum": 1000},
					"status": map[string]any{"type": "string"},
				}),
				Annotations: ToolAnnotations{Title: "List Sync Conflicts", ReadOnlyHint: true, IdempotentHint: true, PermissionLevel: "R", HumanConfirmation: false},
			},
			handler: handleConflictsList,
		},
		{
			def: ToolDefinition{
				Name:        toolConflictsAccept,
				Description: "Accept a recorded sync conflict after local human review. The confirmation token is one-time and bound to conflict_id and expected_revision. [permission_level=C; human_confirmation=true]",
				InputSchema: objectSchema(map[string]any{
					"conflict_id":        map[string]any{"type": "string", "minLength": 1},
					"confirmation_token": map[string]any{"type": "string", "minLength": 1},
					"expected_revision":  map[string]any{"type": "integer", "minimum": 1},
				}, "conflict_id", "confirmation_token", "expected_revision"),
				Annotations: ToolAnnotations{Title: "Accept Sync Conflict", ReadOnlyHint: false, IdempotentHint: false, PermissionLevel: "C", HumanConfirmation: true},
			},
			handler: handleConflictsAccept,
		},
	}
}

func objectSchema(properties map[string]any, required ...string) map[string]any {
	schema := map[string]any{"$schema": jsonSchemaDraft202012, "type": "object", "additionalProperties": false, "properties": properties}
	if len(required) > 0 {
		schema["required"] = required
	}
	return schema
}

func (s *Server) backupObjectDir(raw string) (string, error) {
	dir := strings.TrimSpace(raw)
	if dir == "" {
		dir = strings.TrimSpace(s.backupDir)
	}
	if dir == "" {
		if env := strings.TrimSpace(os.Getenv("YUNSHU_BACKUP_DIR")); env != "" {
			dir = env
		} else if s.dbPath != "" {
			dir = filepath.Join(filepath.Dir(s.dbPath), "backups")
		}
	}
	if dir == "" {
		return "", app.NewError(app.CodeStorageUnavailable, true, "未配置备份对象目录")
	}
	return filepath.Clean(dir), nil
}

func (s *Server) backupManager(ctx context.Context, objectDir string) (*backup.Manager, error) {
	objects, err := backup.NewLocalObjectStore(objectDir)
	if err != nil {
		return nil, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("备份对象目录无效: %v", err))
	}
	m, err := backup.NewManager(objects)
	if err != nil {
		return nil, app.NewError(app.CodeStorageUnavailable, true, err.Error())
	}
	return m, nil
}

func handleBackupList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	var args backupListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "backup.list", "backup-v1", err)
	}
	dir, err := s.backupObjectDir(args.ObjectDir)
	if err != nil {
		return s.errorToolResult(asOf, "backup.list", "backup-v1", err)
	}
	m, err := s.backupManager(ctx, dir)
	if err != nil {
		return s.errorToolResult(asOf, "backup.list", "backup-v1", err)
	}
	items, err := m.List(ctx)
	if err != nil {
		return s.errorToolResult(asOf, "backup.list", "backup-v1", app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	offset, err := parseCursor(args.Cursor)
	if err != nil {
		return s.errorToolResult(asOf, "backup.list", "backup-v1", err)
	}
	pageSize := args.PageSize
	if pageSize <= 0 {
		pageSize = 100
	}
	if pageSize > 100 {
		pageSize = 100
	}
	if offset > len(items) {
		offset = len(items)
	}
	end := offset + pageSize
	if end > len(items) {
		end = len(items)
	}
	var next *string
	if end < len(items) {
		v := strconv.Itoa(end)
		next = &v
	}
	data := backupListData{Items: items[offset:end], Total: len(items), NextCursor: next}
	env := makeSuccessEnvelope(asOf, model.StateComplete, "backup.list", "backup-v1", model.EmptyCoverage(), &data, nil, nil)
	return s.packEnvelopeResult(env, false)
}

func handleBackupVerify(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	var args backupVerifyArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "backup.verify", "backup-v1", err)
	}
	if strings.TrimSpace(args.BackupID) == "" {
		return s.errorToolResult(asOf, "backup.verify", "backup-v1", app.NewError(app.CodeInvalidArgument, false, "backup_id 必填"))
	}
	dir, err := s.backupObjectDir(args.ObjectDir)
	if err != nil {
		return s.errorToolResult(asOf, "backup.verify", "backup-v1", err)
	}
	m, err := s.backupManager(ctx, dir)
	if err == nil {
		err = m.Verify(ctx, args.BackupID, args.Mnemonic)
	}
	if err != nil {
		return s.errorToolResult(asOf, "backup.verify", "backup-v1", app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	data := backupVerifyData{BackupID: args.BackupID, Verified: true, PlaintextChecked: strings.TrimSpace(args.Mnemonic) != ""}
	env := makeSuccessEnvelope(asOf, model.StateComplete, "backup.verify", "backup-v1", model.EmptyCoverage(), &data, []string{args.BackupID}, nil)
	return s.packEnvelopeResult(env, false)
}

func handleBackupCreate(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	var args backupCreateArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "backup.create", "backup-v1", err)
	}
	key := strings.TrimSpace(args.IdempotencyKey)
	if key == "" || strings.TrimSpace(args.Mnemonic) == "" {
		return s.errorToolResult(asOf, "backup.create", "backup-v1", app.NewError(app.CodeInvalidArgument, false, "idempotency_key 与 mnemonic 必填"))
	}
	dir, err := s.backupObjectDir(args.ObjectDir)
	if err != nil {
		return s.errorToolResult(asOf, "backup.create", "backup-v1", err)
	}
	fingerprintBytes, _ := json.Marshal(struct {
		Dir, Mnemonic, Kind, Base string
		Schema, Chunk             int
	}{dir, args.Mnemonic, args.Kind, args.BaseID, args.SchemaVersion, args.ChunkSize})
	fingerprint := fmt.Sprintf("%x", sha256.Sum256(fingerprintBytes))
	s.backupMu.Lock()
	if prior, ok := s.backupIdempotency[key]; ok {
		s.backupMu.Unlock()
		if prior.Fingerprint != fingerprint {
			return s.errorToolResult(asOf, "backup.create", "backup-v1", app.NewError(app.CodeIdempotencyConflict, false, "idempotency_key 已绑定不同备份请求"))
		}
		data := backupCreateData{Manifest: prior.Manifest}
		data.Receipt.IdempotencyKey = key
		data.Receipt.AuditID = "idem_" + prior.Manifest.BackupID
		env := makeSuccessEnvelope(asOf, model.StateComplete, "backup.create", "backup-v1", model.EmptyCoverage(), &data, []string{prior.Manifest.BackupID}, []string{"idempotent replay"})
		return s.packEnvelopeResult(env, false)
	}
	s.backupMu.Unlock()
	if s.store == nil {
		return s.errorToolResult(asOf, "backup.create", "backup-v1", app.NewError(app.CodeStorageUnavailable, true, "备份工具未绑定本地存储"))
	}
	tmp, err := os.MkdirTemp("", "yunshu-mcp-backup-source-")
	if err != nil {
		return s.errorToolResult(asOf, "backup.create", "backup-v1", app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	defer os.RemoveAll(tmp)
	snapshot, err := s.store.Backup(tmp)
	if err != nil {
		return s.errorToolResult(asOf, "backup.create", "backup-v1", app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	m, err := s.backupManager(ctx, dir)
	if err != nil {
		return s.errorToolResult(asOf, "backup.create", "backup-v1", err)
	}
	created, err := m.CreateFromFile(ctx, snapshot.Path, backup.CreateOptions{Mnemonic: args.Mnemonic, Kind: args.Kind, BaseID: args.BaseID, SchemaVersion: args.SchemaVersion, ChunkSize: args.ChunkSize})
	if err != nil {
		return s.errorToolResult(asOf, "backup.create", "backup-v1", app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	s.backupMu.Lock()
	s.backupIdempotency[key] = backupCreateResult{Fingerprint: fingerprint, Manifest: created}
	s.backupMu.Unlock()
	data := backupCreateData{Manifest: created}
	data.Receipt.IdempotencyKey = key
	data.Receipt.AuditID = "audit_" + model.NewRequestID()
	env := makeSuccessEnvelope(asOf, model.StateComplete, "backup.create", "backup-v1", model.EmptyCoverage(), &data, []string{created.BackupID, data.Receipt.AuditID}, nil)
	return s.packEnvelopeResult(env, false)
}

func handleConflictsList(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	var args conflictsListArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "conflicts.list", "sync-v1", err)
	}
	if s.store == nil {
		return s.errorToolResult(asOf, "conflicts.list", "sync-v1", app.NewError(app.CodeStorageUnavailable, true, "冲突工具未绑定本地存储"))
	}
	client, err := syncclient.New(s.store, syncclient.Config{Clock: func() time.Time { return s.now() }})
	if err != nil {
		return s.errorToolResult(asOf, "conflicts.list", "sync-v1", app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	limit := args.Limit
	if limit <= 0 {
		limit = 1000
	}
	items, err := client.Conflicts(ctx, limit)
	if err != nil {
		return s.errorToolResult(asOf, "conflicts.list", "sync-v1", app.NewError(app.CodeStorageUnavailable, true, err.Error()))
	}
	if status := strings.TrimSpace(args.Status); status != "" {
		filtered := items[:0]
		for _, item := range items {
			if item.Status == status {
				filtered = append(filtered, item)
			}
		}
		items = filtered
	}
	data := conflictsListData{Items: items, Total: len(items)}
	env := makeSuccessEnvelope(asOf, model.StateComplete, "conflicts.list", "sync-v1", model.EmptyCoverage(), &data, nil, nil)
	return s.packEnvelopeResult(env, false)
}

func handleConflictsAccept(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	var args conflictsAcceptArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "conflicts.accept", "sync-v1", err)
	}
	if strings.TrimSpace(args.ConfirmationToken) == "" {
		return s.errorToolResult(asOf, "conflicts.accept", "sync-v1", app.NewError(app.CodeConfirmationRequired, false, "conflicts.accept 需要 confirmation_token"))
	}
	if args.ExpectedRevision <= 0 {
		return s.errorToolResult(asOf, "conflicts.accept", "sync-v1", app.NewError(app.CodeInvalidArgument, false, "expected_revision 必须为正整数"))
	}
	result, err := acceptConflict(ctx, s, args.ConflictID, args.ConfirmationToken, args.ExpectedRevision)
	if err != nil {
		return s.errorToolResult(asOf, "conflicts.accept", "sync-v1", err)
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, "conflicts.accept", "sync-v1", model.EmptyCoverage(), &result, []string{result.ConflictID, result.Receipt.AuditID}, nil)
	return s.packEnvelopeResult(env, false)
}

func parseCursor(raw string) (int, error) {
	if strings.TrimSpace(raw) == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n < 0 {
		return 0, app.NewError(app.CodeInvalidArgument, false, "cursor 必须是非负整数")
	}
	return n, nil
}

func acceptConflict(ctx context.Context, s *Server, conflictID, confirmationToken string, expectedRevision int) (conflictAcceptData, error) {
	if s.store == nil {
		return conflictAcceptData{}, app.NewError(app.CodeStorageUnavailable, true, "冲突工具未绑定本地存储")
	}
	conflictID = strings.TrimSpace(conflictID)
	if conflictID == "" {
		return conflictAcceptData{}, app.NewError(app.CodeInvalidArgument, false, "conflict_id 必填")
	}
	var out conflictAcceptData
	err := s.store.WithTx(ctx, func(tx *sql.Tx) error {
		var status string
		var revision int64
		if err := tx.QueryRowContext(ctx, `SELECT status, resolved_revision FROM sync_conflicts WHERE conflict_id = ?`, conflictID).Scan(&status, &revision); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return app.NewError(app.CodeNotFound, false, "找不到冲突记录").WithDetail("conflict_id", conflictID)
			}
			return err
		}
		if revision != int64(expectedRevision) {
			return app.NewError(app.CodeRevisionConflict, false, fmt.Sprintf("冲突 revision 已变化：期望 %d，当前 %d", expectedRevision, revision)).WithDetail("conflict_id", conflictID)
		}
		if status == "accepted" {
			out = conflictAcceptData{ConflictID: conflictID, Status: status, Revision: revision}
			return nil
		}
		hash := sha256.Sum256([]byte(strings.TrimSpace(confirmationToken)))
		tokenHash := "sha256:" + hex.EncodeToString(hash[:])
		var tokenID, action, target string
		var tokenRevision int
		var expiresMS int64
		var consumed sql.NullString
		err := tx.QueryRowContext(ctx, `SELECT token_id, action, target_id, expected_revision, expires_at_ms, consumed_at FROM app_confirmation_tokens WHERE token_hash = ?`, tokenHash).Scan(&tokenID, &action, &target, &tokenRevision, &expiresMS, &consumed)
		if errors.Is(err, sql.ErrNoRows) {
			return app.NewError(app.CodeAuthInvalidToken, false, "confirmation_token 无效")
		}
		if err != nil {
			return err
		}
		if action != toolConflictsAccept || target != conflictID || tokenRevision != expectedRevision || consumed.Valid || expiresMS <= time.Now().UnixMilli() {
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
		out = conflictAcceptData{ConflictID: conflictID, Status: "accepted", Revision: revision}
		out.Receipt.AuditID = auditID
		out.Receipt.TokenID = tokenID
		return nil
	})
	return out, err
}

// Keep the token format implementation local to this command package so the
// bearer value never enters manifests, logs, or MCP envelopes.
func newOpaqueConfirmationToken() (string, string, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "", "", err
	}
	token := "yct_" + hex.EncodeToString(b)
	h := sha256.Sum256([]byte(token))
	return token, "sha256:" + hex.EncodeToString(h[:]), nil
}

func issueConflictConfirmationToken(ctx context.Context, st interface {
	WithTx(context.Context, func(*sql.Tx) error) error
}, conflictID string, expectedRevision int, actorID string) (app.ConfirmationToken, error) {
	if strings.TrimSpace(conflictID) == "" || expectedRevision <= 0 {
		return app.ConfirmationToken{}, app.NewError(app.CodeInvalidArgument, false, "conflict target and expected revision are required")
	}
	if strings.TrimSpace(actorID) == "" {
		actorID = "local-owner"
	}
	token, tokenHash, err := newOpaqueConfirmationToken()
	if err != nil {
		return app.ConfirmationToken{}, app.NewError(app.CodeStorageUnavailable, true, err.Error())
	}
	now := time.Now().UTC()
	expires := now.Add(app.DefaultConfirmationTokenTTL)
	tokenID := "ctok_" + model.NewRequestID()
	err = st.WithTx(ctx, func(tx *sql.Tx) error {
		var revision int64
		if err := tx.QueryRowContext(ctx, `SELECT resolved_revision FROM sync_conflicts WHERE conflict_id = ?`, strings.TrimSpace(conflictID)).Scan(&revision); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return app.NewError(app.CodeNotFound, false, "找不到冲突记录")
			}
			return err
		}
		if revision != int64(expectedRevision) {
			return app.NewError(app.CodeRevisionConflict, false, "冲突 revision 已变化，请重新预览")
		}
		_, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS app_confirmation_tokens (
token_id TEXT PRIMARY KEY NOT NULL, token_hash TEXT NOT NULL UNIQUE, action TEXT NOT NULL,
target_id TEXT NOT NULL, expected_revision INTEGER NOT NULL, summary_hash TEXT NOT NULL,
issued_by TEXT NOT NULL, entrypoint TEXT NOT NULL, issued_at TEXT NOT NULL, expires_at TEXT NOT NULL,
expires_at_ms INTEGER NOT NULL, consumed_at TEXT, consumed_audit_id TEXT)`)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO app_confirmation_tokens(token_id, token_hash, action, target_id, expected_revision, summary_hash, issued_by, entrypoint, issued_at, expires_at, expires_at_ms, consumed_at, consumed_audit_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'cli', ?, ?, ?, NULL, NULL)`, tokenID, tokenHash, toolConflictsAccept, conflictID, expectedRevision, "conflict:"+conflictID, actorID, now.Format(time.RFC3339Nano), expires.Format(time.RFC3339Nano), expires.UnixMilli())
		return err
	})
	if err != nil {
		return app.ConfirmationToken{}, err
	}
	return app.ConfirmationToken{TokenID: tokenID, Token: token, Action: toolConflictsAccept, TargetID: conflictID, ExpectedRevision: expectedRevision, IssuedBy: actorID, Entrypoint: "cli", IssuedAt: now.Format(time.RFC3339Nano), ExpiresAt: expires.Format(time.RFC3339Nano), ConfirmEntryURI: "ui://sync/conflicts/" + conflictID}, nil
}
