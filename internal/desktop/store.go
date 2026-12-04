package desktop

import (
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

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
	DomainCounts  map[string]int64 `json:"domain_counts,omitempty"`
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
	DomainCounts    map[string]int64 `json:"domain_counts,omitempty"`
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

func isMemoryPath(dbPath string) bool { return dbPath == "" || dbPath == ":memory:" }

func sha256Prefix(sum string) string { return sum[:min(8, len(sum))] }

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
		DomainCounts:  maps.Clone(entry.DomainCounts),
		AuditHeadHash: entry.AuditHeadHash,
	}
}

// canonicalPathOrMissing resolves symlinks in the longest existing prefix of
// path and re-appends the components that do not exist yet.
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

// isAllowedBackupDir reports whether candidate names the managed backup
// directory itself. A symlink at candidate is rejected even when it points
// at the managed directory.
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

// ListBackups lists verified snapshots in the managed backup and pre-restore
// directories, newest first. The demo dataset and in-memory stores have none.
func (s *Service) ListBackups() ([]StoreBackupRecord, error) {
	if s.rt.Dataset() == DatasetDemo {
		return []StoreBackupRecord{}, nil
	}
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return nil, errStoreNotReady()
	}
	dbPath := st.Path()
	if isMemoryPath(dbPath) {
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

// Backup creates a consistent SQLite snapshot in the store's managed backup
// directory. A non-empty dir must name that directory.
func (s *Service) Backup(dir string) (StoreBackupRecord, error) {
	if s.rt.Dataset() == DatasetDemo {
		return StoreBackupRecord{}, errDemoReadOnly("备份")
	}
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return StoreBackupRecord{}, errStoreNotReady()
	}
	dbPath := st.Path()
	if isMemoryPath(dbPath) {
		return StoreBackupRecord{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持文件备份")
	}
	targetDir := store.DefaultBackupDir(dbPath)
	if trimmed := strings.TrimSpace(dir); trimmed != "" {
		if !isAllowedBackupDir(trimmed, targetDir) {
			return StoreBackupRecord{}, app.NewError(model.CodeInvalidArgument, false, "仅允许备份到默认托管备份目录")
		}
	}
	log := s.logs().Logger("store")
	m, err := st.Backup(targetDir)
	if err != nil {
		log.Warn("store_backup_failed",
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
	log.Info("store_backup_created",
		slog.String("event", "store_backup_created"),
		slog.String("file", m.File),
		slog.Int64("bytes", m.Bytes),
		slog.Int("schema_version", m.SchemaVersion),
		slog.String("sha256_prefix", sha256Prefix(m.SHA256)),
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
		DomainCounts:  maps.Clone(m.DomainCounts),
		AuditHeadHash: m.AuditHeadHash,
	}, nil
}

// Verify performs standalone SHA-256, SQLite integrity_check, and
// foreign_key_check verification against an allowed snapshot file. It is
// read-only, so it also runs in the demo dataset.
func (s *Service) Verify(backupPath string) (StoreVerifyResult, error) {
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return StoreVerifyResult{}, errStoreNotReady()
	}
	dbPath := st.Path()
	if isMemoryPath(dbPath) {
		return StoreVerifyResult{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持备份校验")
	}
	resolved, err := store.ResolveAllowedBackupPath(dbPath, backupPath)
	if err != nil {
		return StoreVerifyResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	log := s.logs().Logger("store")
	rep, err := store.VerifyDetailed(resolved)
	if err != nil {
		log.Warn("store_backup_verify_failed",
			slog.String("event", "store_backup_verify_failed"),
			slog.String("file", filepath.Base(resolved)),
			slog.String("error", err.Error()),
		)
		return StoreVerifyResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	prefix := sha256Prefix(rep.SHA256)
	log.Info("store_backup_verified",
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
		DomainCounts:    maps.Clone(rep.DomainCounts),
		CheckedAt:       s.now().In(model.Shanghai).Format(time.RFC3339),
		Simulated:       false,
	}, nil
}

// Restore validates an allowed backup snapshot, writes a pre-restore
// checkpoint, and atomically replaces the live database contents.
func (s *Service) Restore(backupPath string) (StoreRestoreResult, error) {
	if s.rt.Dataset() == DatasetDemo {
		return StoreRestoreResult{}, errDemoReadOnly("恢复")
	}
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return StoreRestoreResult{}, errStoreNotReady()
	}
	dbPath := st.Path()
	if isMemoryPath(dbPath) {
		return StoreRestoreResult{}, app.NewError(model.CodeInvalidArgument, false, "内存数据库不支持备份恢复")
	}
	resolved, err := store.ResolveAllowedBackupPath(dbPath, backupPath)
	if err != nil {
		return StoreRestoreResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	log := s.logs().Logger("store")
	if err := st.Restore(resolved); err != nil {
		log.Warn("store_restore_failed",
			slog.String("event", "store_restore_failed"),
			slog.String("file", filepath.Base(resolved)),
			slog.String("error", err.Error()),
		)
		return StoreRestoreResult{}, app.NewError(model.CodeInvalidArgument, false, err.Error())
	}
	preRestoreDir := store.PreRestoreDir(dbPath)
	log.Info("store_restored",
		slog.String("event", "store_restored"),
		slog.String("file", filepath.Base(resolved)),
		slog.String("pre_restore_dir", preRestoreDir),
	)
	return StoreRestoreResult{
		RestoredFile:  filepath.Base(resolved),
		RestoredPath:  resolved,
		PreRestoreDir: preRestoreDir,
		RestoredAt:    s.now().In(model.Shanghai).Format(time.RFC3339),
	}, nil
}
