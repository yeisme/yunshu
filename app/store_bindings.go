package main

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/obs"
	"yunshu/internal/store"
)

// StoreService exposes real SQLite backup, integrity verification, and restore
// bindings to the desktop frontend (Settings -> Advanced -> 数据备份与恢复).
type StoreService struct{}

// StoreBackupRecord describes a persisted SQLite backup snapshot and its manifest.
type StoreBackupRecord struct {
	File          string           `json:"file"`
	Path          string           `json:"path"`
	CreatedAt     string           `json:"created_at"`
	Bytes         int64            `json:"bytes"`
	SchemaVersion int              `json:"schema_version"`
	SHA256        string           `json:"sha256"`
	AppVersion    string           `json:"app_version"`
	Kind          string           `json:"kind"`
	RowCounts     map[string]int64 `json:"row_counts"`
	AuditHeadHash string           `json:"audit_head_hash,omitempty"`
}

// StoreVerifyResult summarizes standalone SQLite backup verification results.
type StoreVerifyResult struct {
	File            string           `json:"file"`
	Path            string           `json:"path"`
	OK              bool             `json:"ok"`
	IntegrityCheck  string           `json:"integrity_check"`
	ForeignKeyCheck string           `json:"foreign_key_check"`
	SHA256          string           `json:"sha256"`
	SHA256Prefix    string           `json:"sha256_prefix"`
	Bytes           int64            `json:"bytes"`
	SchemaVersion   int              `json:"schema_version"`
	RowCounts       map[string]int64 `json:"row_counts"`
	CheckedAt       string           `json:"checked_at"`
	Simulated       bool             `json:"simulated"`
}

// StoreRestoreResult reports the outcome of a validated SQLite restore operation.
type StoreRestoreResult struct {
	RestoredFile  string `json:"restored_file"`
	RestoredPath  string `json:"restored_path"`
	PreRestoreDir string `json:"pre_restore_dir"`
	RestoredAt    string `json:"restored_at"`
}

func activeStoreHandle() (string, *Store, error) {
	mu.RLock()
	key, s := current, appStore
	mu.RUnlock()
	if s != nil {
		return key, s, nil
	}
	ensured, err := ensureNativeStore()
	if err != nil {
		return key, nil, err
	}
	return key, ensured, nil
}

func toStoreBackupRecord(entry store.BackupEntry) StoreBackupRecord {
	rowCounts := entry.RowCounts
	if rowCounts == nil {
		rowCounts = map[string]int64{}
	}
	return StoreBackupRecord{
		File:          entry.File,
		Path:          entry.Path,
		CreatedAt:     entry.CreatedAt.In(model.Shanghai).Format(time.RFC3339),
		Bytes:         entry.Bytes,
		SchemaVersion: entry.SchemaVersion,
		SHA256:        entry.SHA256,
		AppVersion:    entry.AppVersion,
		Kind:          entry.Kind,
		RowCounts:     rowCounts,
		AuditHeadHash: entry.AuditHeadHash,
	}
}

func canonicalPathOrMissing(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	var tail []string
	cur := abs
	for {
		resolved, err := filepath.EvalSymlinks(cur)
		if err == nil {
			for i := len(tail) - 1; i >= 0; i-- {
				resolved = filepath.Join(resolved, tail[i])
			}
			return resolved, nil
		}
		if !os.IsNotExist(err) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return abs, nil
		}
		tail = append(tail, filepath.Base(cur))
		cur = parent
	}
}

func isAllowedBackupDir(candidate, defaultDir string) bool {
	absCandidate, err := filepath.Abs(candidate)
	if err != nil {
		return false
	}
	if info, err := os.Lstat(absCandidate); err == nil && info.Mode()&os.ModeSymlink != 0 {
		return false
	}
	realCandidate, err := canonicalPathOrMissing(absCandidate)
	if err != nil {
		return false
	}
	realDefault, err := canonicalPathOrMissing(defaultDir)
	if err != nil {
		return false
	}
	return realCandidate == realDefault
}

// ListBackups lists verified snapshots in the managed backup and pre-restore directories.
func (StoreService) ListBackups() ([]StoreBackupRecord, error) {
	logCall("Store.ListBackups")
	mu.RLock()
	key := current
	mu.RUnlock()
	if key == "demo" {
		return []StoreBackupRecord{}, nil
	}
	_, s, err := activeStoreHandle()
	if err != nil || s == nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	dbPath := s.Path()
	if dbPath == "" || dbPath == ":memory:" {
		return []StoreBackupRecord{}, nil
	}
	entries, err := store.ListBackups(dbPath)
	if err != nil {
		return nil, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	out := make([]StoreBackupRecord, 0, len(entries))
	for _, entry := range entries {
		out = append(out, toStoreBackupRecord(entry))
	}
	return out, nil
}

// Backup creates a consistent SQLite snapshot in the store's default backup directory.
func (StoreService) Backup(dir string) (StoreBackupRecord, error) {
	logCall("Store.Backup")
	mu.RLock()
	key := current
	mu.RUnlock()
	if key == "demo" {
		return StoreBackupRecord{}, app.NewError(model.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行备份")
	}
	_, s, err := activeStoreHandle()
	if err != nil || s == nil {
		return StoreBackupRecord{}, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	dbPath := s.Path()
	if dbPath == "" || dbPath == ":memory:" {
		return StoreBackupRecord{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持文件备份")
	}
	targetDir := store.DefaultBackupDir(dbPath)
	if trimmed := strings.TrimSpace(dir); trimmed != "" {
		if !isAllowedBackupDir(trimmed, targetDir) {
			return StoreBackupRecord{}, app.NewError(model.CodeInvalidArgument, false, "仅允许备份到默认托管备份目录")
		}
	}
	m, err := s.Backup(targetDir)
	if err != nil {
		obs.Default().Logger("store").Warn("store_backup_failed",
			slog.String("event", "store_backup_failed"),
			slog.String("error", err.Error()),
		)
		return StoreBackupRecord{}, app.NewError(model.CodeStorageUnavailable, true, err.Error())
	}
	kind := "manual"
	if m.Migration != nil {
		kind = "migration"
	}
	rowCounts := m.RowCounts
	if rowCounts == nil {
		rowCounts = map[string]int64{}
	}
	obs.Default().Logger("store").Info("store_backup_created",
		slog.String("event", "store_backup_created"),
		slog.String("file", m.File),
		slog.Int64("bytes", m.Bytes),
		slog.Int("schema_version", m.SchemaVersion),
		slog.String("sha256_prefix", m.SHA256[:min(8, len(m.SHA256))]),
	)
	return StoreBackupRecord{
		File:          m.File,
		Path:          m.Path,
		CreatedAt:     m.CreatedAt.In(model.Shanghai).Format(time.RFC3339),
		Bytes:         m.Bytes,
		SchemaVersion: m.SchemaVersion,
		SHA256:        m.SHA256,
		AppVersion:    m.AppVersion,
		Kind:          kind,
		RowCounts:     rowCounts,
		AuditHeadHash: m.AuditHeadHash,
	}, nil
}

// Verify performs standalone SHA-256, SQLite integrity_check, and foreign_key_check
// verification against an allowed snapshot file.
func (StoreService) Verify(backupPath string) (StoreVerifyResult, error) {
	logCall("Store.Verify")
	_, s, err := activeStoreHandle()
	if err != nil || s == nil {
		return StoreVerifyResult{}, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	dbPath := s.Path()
	if dbPath == "" || dbPath == ":memory:" {
		return StoreVerifyResult{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持备份校验")
	}
	resolved, err := store.ResolveAllowedBackupPath(dbPath, backupPath)
	if err != nil {
		return StoreVerifyResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	rep, err := store.VerifyDetailed(resolved)
	if err != nil {
		obs.Default().Logger("store").Warn("store_backup_verify_failed",
			slog.String("event", "store_backup_verify_failed"),
			slog.String("file", filepath.Base(resolved)),
			slog.String("error", err.Error()),
		)
		return StoreVerifyResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	prefix := rep.SHA256[:min(8, len(rep.SHA256))]
	obs.Default().Logger("store").Info("store_backup_verified",
		slog.String("event", "store_backup_verified"),
		slog.String("file", rep.File),
		slog.Int64("bytes", rep.Bytes),
		slog.Int("schema_version", rep.SchemaVersion),
		slog.String("sha256_prefix", prefix),
	)
	return StoreVerifyResult{
		File:            rep.File,
		Path:            rep.Path,
		OK:              rep.OK,
		IntegrityCheck:  rep.IntegrityCheck,
		ForeignKeyCheck: rep.ForeignKeyCheck,
		SHA256:          rep.SHA256,
		SHA256Prefix:    prefix,
		Bytes:           rep.Bytes,
		SchemaVersion:   rep.SchemaVersion,
		RowCounts:       rep.RowCounts,
		CheckedAt:       ledgerClock().In(model.Shanghai).Format(time.RFC3339),
		Simulated:       false,
	}, nil
}

// Restore validates an allowed backup snapshot, writes a pre-restore checkpoint,
// and atomically replaces the live database contents.
func (StoreService) Restore(backupPath string) (StoreRestoreResult, error) {
	logCall("Store.Restore")
	mu.RLock()
	key := current
	mu.RUnlock()
	if key == "demo" {
		return StoreRestoreResult{}, app.NewError(model.CodePermissionDenied, false, "演示数据模式为只读，请切换到真实数据后再执行恢复")
	}
	_, s, err := activeStoreHandle()
	if err != nil || s == nil {
		return StoreRestoreResult{}, app.NewError(model.CodeStorageUnavailable, true, "SQLite 账本尚未就绪")
	}
	dbPath := s.Path()
	if dbPath == "" || dbPath == ":memory:" {
		return StoreRestoreResult{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持备份恢复")
	}
	resolved, err := store.ResolveAllowedBackupPath(dbPath, backupPath)
	if err != nil {
		return StoreRestoreResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	if err := s.Restore(resolved); err != nil {
		obs.Default().Logger("store").Warn("store_restore_failed",
			slog.String("event", "store_restore_failed"),
			slog.String("file", filepath.Base(resolved)),
			slog.String("error", err.Error()),
		)
		return StoreRestoreResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	preRestoreDir := store.PreRestoreDir(dbPath)
	obs.Default().Logger("store").Info("store_restored",
		slog.String("event", "store_restored"),
		slog.String("file", filepath.Base(resolved)),
		slog.String("pre_restore_dir", preRestoreDir),
	)
	return StoreRestoreResult{
		RestoredFile:  filepath.Base(resolved),
		RestoredPath:  resolved,
		PreRestoreDir: preRestoreDir,
		RestoredAt:    ledgerClock().In(model.Shanghai).Format(time.RFC3339),
	}, nil
}
