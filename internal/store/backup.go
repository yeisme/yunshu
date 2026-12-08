package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
)

const DefaultBackupRetention = 10

// BackupAppVersion defaults to the current app version; packagers can override
// it with -ldflags '-X yunshu/internal/store.BackupAppVersion=...'.
var BackupAppVersion = "1.0.0"

type Manifest struct {
	SchemaVersion    int                `json:"schema_version"`
	CreatedAt        time.Time          `json:"created_at"`
	SHA256           string             `json:"sha256"`
	Bytes            int64              `json:"bytes"`
	RowCounts        map[string]int64   `json:"row_counts"`
	DomainCounts     map[string]int64   `json:"domain_counts,omitempty"`
	AppVersion       string             `json:"app_version"`
	File             string             `json:"file"`
	Path             string             `json:"-"`
	Migration        *MigrationManifest `json:"migration,omitempty"`
	AuditHeadHash    string             `json:"audit_head_hash,omitempty"`
	AttachmentHashes map[string]string  `json:"attachment_hashes,omitempty"`
}

type MigrationManifest struct {
	FromVersion int       `json:"from_version"`
	ToVersion   int       `json:"to_version"`
	StartedAt   time.Time `json:"started_at"`
}

var backupName = regexp.MustCompile(`^yunshu-v[1-9][0-9]*-[0-9]{8}T[0-9]{6}(?:-([0-9]+))?\.db$`)

// SetBackupRetention changes this handle's rotation limit (manual and migration
// backups each rotate within their own directory). Restore points do not rotate.
func (s *Store) SetBackupRetention(n int) error {
	if n < 1 {
		return errors.New("backup retention must be positive")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.backupRetention = n
	return nil
}

func (s *Store) retention() int {
	if s.backupRetention > 0 {
		return s.backupRetention
	}
	return DefaultBackupRetention
}

// Backup captures a consistent SQLite snapshot, even while another connection
// writes in WAL mode. The JSON sidecar is published last, as the completion marker.
func (s *Store) Backup(dir string) (Manifest, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.checkpointTruncate(context.Background(), false); err != nil {
		return Manifest{}, err
	}
	return s.backup(context.Background(), s.db, dir, s.retention(), nil)
}

func (s *Store) backup(ctx context.Context, reader *sql.DB, dir string, keep int, migration *MigrationManifest) (Manifest, error) {
	if dir == "" {
		return Manifest{}, errors.New("backup directory is required")
	}
	dir, err := filepath.Abs(dir)
	if err != nil {
		return Manifest{}, err
	}
	if err = ensureBackupDir(dir); err != nil {
		return Manifest{}, err
	}
	stage, err := os.MkdirTemp(dir, ".pending-backup-")
	if err != nil {
		return Manifest{}, err
	}
	defer os.RemoveAll(stage)
	path := filepath.Join(stage, "snapshot.db")
	// VACUUM INTO reads through SQLite, so committed WAL pages are included;
	// copying the live database file would omit them or produce a torn snapshot.
	if _, err = reader.ExecContext(ctx, `VACUUM INTO ?`, path); err != nil {
		return Manifest{}, fmt.Errorf("snapshot: %w", err)
	}
	if err = syncPrivateFile(path); err != nil {
		return Manifest{}, err
	}
	m, err := inspectSnapshot(ctx, path)
	if err != nil {
		return Manifest{}, err
	}
	m.SHA256, m.Bytes, err = fileDigest(path)
	if err != nil {
		return Manifest{}, err
	}
	m.CreatedAt = s.now().UTC()
	m.AppVersion = BackupAppVersion
	m.Migration = migration
	if migration != nil && m.SchemaVersion != migration.FromVersion {
		return Manifest{}, fmt.Errorf("snapshot schema v%d, expected v%d", m.SchemaVersion, migration.FromVersion)
	}
	if err = publishBackup(dir, stage, path, &m); err != nil {
		return Manifest{}, err
	}
	if keep > 0 {
		if err = pruneBackups(dir, keep); err != nil {
			return m, fmt.Errorf("backup published at %s; rotation failed: %w", m.Path, err)
		}
	}
	return m, nil
}

func publishBackup(dir, stage, path string, m *Manifest) error {
	base := fmt.Sprintf("yunshu-v%d-%s", m.SchemaVersion, m.CreatedAt.Format("20060102T150405"))
	for n := 0; ; n++ {
		m.File = base + ".db"
		if n > 0 {
			m.File = fmt.Sprintf("%s-%d.db", base, n)
		}
		m.Path = filepath.Join(dir, m.File)
		// Link is atomic and does not overwrite an existing backup in the same second.
		err := os.Link(path, m.Path)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return err
		}
		break
	}
	if err := writeManifest(stage, m); err != nil {
		_ = os.Remove(m.Path)
		return err
	}
	return syncDir(dir)
}

func writeManifest(stage string, m *Manifest) error {
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(stage, "manifest.json")
	if err = os.WriteFile(path, append(raw, '\n'), 0600); err != nil {
		return err
	}
	if err = syncPrivateFile(path); err != nil {
		return err
	}
	return os.Link(path, m.Path+".json")
}

func readManifest(path string) (Manifest, error) {
	var m Manifest
	f, err := os.Open(path + ".json")
	if err != nil {
		return m, fmt.Errorf("manifest: %w", err)
	}
	defer f.Close()
	const maxManifest = 4 << 20
	raw, err := io.ReadAll(io.LimitReader(f, maxManifest+1))
	if err != nil {
		return m, err
	}
	if len(raw) > maxManifest {
		return m, errors.New("manifest too large")
	}
	if err = json.Unmarshal(raw, &m); err != nil {
		return m, fmt.Errorf("manifest: %w", err)
	}
	hash, err := hex.DecodeString(m.SHA256)
	if err != nil || len(hash) != sha256.Size || m.SchemaVersion < 1 || m.CreatedAt.IsZero() || m.AppVersion == "" || m.Bytes <= 0 || m.RowCounts == nil || m.File != filepath.Base(path) {
		return m, errors.New("invalid backup manifest")
	}
	return m, nil
}

func fileDigest(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	return hex.EncodeToString(h.Sum(nil)), n, err
}

func checkDigest(path string, m Manifest) error {
	hash, n, err := fileDigest(path)
	if err != nil {
		return err
	}
	if hash != m.SHA256 || n != m.Bytes {
		return errors.New("backup sha256 or byte count mismatch")
	}
	return nil
}

// Verify checks a standalone backup and its adjacent <path>.json manifest.
// Validate and query the same private file, even if rotation or an external
// process replaces the original filename concurrently.
func Verify(path string) error {
	_, cleanup, err := stageSnapshot("", path, false)
	if cleanup != nil {
		cleanup()
	}
	return err
}

func verifySnapshot(path string, m Manifest) error {
	if err := checkDigest(path, m); err != nil {
		return err
	}
	actual, err := inspectSnapshot(context.Background(), path)
	if err != nil {
		return err
	}
	if actual.SchemaVersion != m.SchemaVersion || actual.AuditHeadHash != m.AuditHeadHash || !maps.Equal(actual.RowCounts, m.RowCounts) {
		return errors.New("backup schema version, row counts or audit head do not match manifest")
	}
	if m.DomainCounts != nil && !maps.Equal(actual.DomainCounts, m.DomainCounts) {
		return errors.New("backup domain counts do not match manifest")
	}
	return nil
}

func inspectSnapshot(ctx context.Context, path string) (Manifest, error) {
	var m Manifest
	// An exported backup is a standalone file. Ignore adjacent WAL/journal files,
	// so only the exact bytes covered by the digest can enter verification.
	db, err := sql.Open("sqlite", sqliteFileURI(path, "mode=ro&immutable=1"))
	if err != nil {
		return m, err
	}
	defer db.Close()
	if err = checkSQLite(ctx, db); err != nil {
		return m, err
	}
	m.SchemaVersion, err = readSchemaVersion(db)
	if err != nil || m.SchemaVersion < 1 {
		return m, fmt.Errorf("backup schema_version invalid (%d): %v", m.SchemaVersion, err)
	}
	names, err := sqliteTables(ctx, db)
	if err != nil {
		return m, err
	}
	m.RowCounts = make(map[string]int64, len(names))
	for _, name := range names {
		count, err := countSnapshotRows(ctx, db, name)
		if err != nil {
			return m, err
		}
		m.RowCounts[name] = count
		if name == "audit_events" && count > 0 {
			if err = db.QueryRowContext(ctx, `SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1`).Scan(&m.AuditHeadHash); err != nil {
				return m, err
			}
		}
	}
	m.DomainCounts, err = computeDomainCounts(ctx, db, m.RowCounts)
	if err != nil {
		return m, err
	}
	return m, nil
}

func computeDomainCounts(ctx context.Context, db *sql.DB, rowCounts map[string]int64) (map[string]int64, error) {
	domainCounts := make(map[string]int64)
	direct := []struct {
		domain string
		table  string
	}{
		{"ledger_entries", "ledger_entries"},
		{"subscriptions", "subscriptions"},
		{"goals", "goals"},
		{"categories", "category"},
		{"ventures", "venture"},
		{"classification_rule", "classification_rule"},
		{"planning_tasks", "planning_tasks"},
		{"category_budgets", "category_budgets"},
		{"reimbursement_claims", "reimbursement_claim"},
		{"assets", "assets"},
		{"liabilities", "liabilities"},
	}
	for _, item := range direct {
		if n, ok := rowCounts[item.table]; ok {
			domainCounts[item.domain] = n
		}
	}
	if n, ok := rowCounts["account"]; ok {
		domainCounts["accounts"] = n
	} else if n, ok := rowCounts["ledger_accounts"]; ok {
		domainCounts["accounts"] = n
	}
	if _, ok := rowCounts["attachment_link"]; ok {
		var active int64
		if err := db.QueryRowContext(ctx, `SELECT count(*) FROM attachment_link WHERE removed_at IS NULL`).Scan(&active); err != nil {
			return nil, err
		}
		domainCounts["attachments"] = active
	}
	return domainCounts, nil
}

func countSnapshotRows(ctx context.Context, db *sql.DB, name string) (int64, error) {
	// SQL parameters cannot occupy a table identifier. Ask SQLite to quote the
	// catalogue name as an identifier (doubling all embedded double quotes).
	var query string
	if err := db.QueryRowContext(ctx, `SELECT format('SELECT count(*) FROM main."%w"', ?)`, name).Scan(&query); err != nil {
		return 0, err
	}
	var count int64
	err := db.QueryRowContext(ctx, query).Scan(&count)
	return count, err
}

func sqliteTables(ctx context.Context, db *sql.DB) ([]string, error) {
	rows, err := db.QueryContext(ctx, `SELECT name FROM sqlite_schema WHERE type='table' AND substr(name,1,7)<>'sqlite_' ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			return nil, err
		}
		names = append(names, name)
	}
	return names, rows.Err()
}

type sqliteChecker interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func checkSQLite(ctx context.Context, q sqliteChecker) error {
	var result string
	if err := q.QueryRowContext(ctx, `PRAGMA integrity_check`).Scan(&result); err != nil {
		return fmt.Errorf("integrity_check: %w", err)
	}
	if result != "ok" {
		return fmt.Errorf("integrity_check: %s", result)
	}
	rows, err := q.QueryContext(ctx, `PRAGMA foreign_key_check`)
	if err != nil {
		return fmt.Errorf("foreign_key_check: %w", err)
	}
	defer rows.Close()
	if rows.Next() {
		var table, parent string
		var row sql.NullInt64
		var fk int
		if err = rows.Scan(&table, &row, &parent, &fk); err != nil {
			return err
		}
		return fmt.Errorf("foreign_key_check: %s references %s (constraint %d)", table, parent, fk)
	}
	return rows.Err()
}

func pruneBackups(dir string, keep int) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var backups []Manifest
	for _, e := range entries {
		if !e.Type().IsRegular() || !strings.HasSuffix(e.Name(), ".db.json") {
			continue
		}
		name := strings.TrimSuffix(e.Name(), ".json")
		if !backupName.MatchString(name) {
			continue
		}
		path := filepath.Join(dir, name)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		m, err := readManifest(path)
		if err != nil {
			continue
		}
		m.Path = path
		backups = append(backups, m)
	}
	sort.Slice(backups, func(i, j int) bool {
		a, b := backups[i], backups[j]
		if !a.CreatedAt.Equal(b.CreatedAt) {
			return a.CreatedAt.After(b.CreatedAt)
		}
		if a.SchemaVersion != b.SchemaVersion {
			return a.SchemaVersion > b.SchemaVersion
		}
		return backupSequence(a.File) > backupSequence(b.File)
	})
	for _, old := range backups[min(keep, len(backups)):] {
		// Only remove recognized manifest/database pairs, never arbitrary files.
		for _, path := range []string{old.Path + ".json", old.Path} {
			if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
	}
	return syncDir(dir)
}

func backupSequence(file string) int {
	match := backupName.FindStringSubmatch(file)
	if len(match) < 2 {
		return 0
	}
	n, _ := strconv.Atoi(match[1])
	return n
}

// Sync newly created directory entries, not just the files within them.
func ensureBackupDir(dir string) error {
	var missing []string
	for p := dir; ; p = filepath.Dir(p) {
		_, err := os.Stat(p)
		if err == nil {
			break
		}
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		missing = append(missing, p)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	for i := len(missing) - 1; i >= 0; i-- {
		if err := syncDir(filepath.Dir(missing[i])); err != nil {
			return err
		}
	}
	return nil
}

func syncPrivateFile(path string) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	if err = f.Chmod(0600); err != nil {
		return err
	}
	return f.Sync()
}

func syncDir(path string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}
