package store

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// BackupEntry describes a verified snapshot file and its adjacent JSON manifest.
type BackupEntry struct {
	File          string           `json:"file"`
	Path          string           `json:"path"`
	CreatedAt     time.Time        `json:"created_at"`
	Bytes         int64            `json:"bytes"`
	SchemaVersion int              `json:"schema_version"`
	SHA256        string           `json:"sha256"`
	AppVersion    string           `json:"app_version"`
	Kind          string           `json:"kind"`
	RowCounts     map[string]int64 `json:"row_counts"`
	DomainCounts  map[string]int64 `json:"domain_counts,omitempty"`
	AuditHeadHash string           `json:"audit_head_hash,omitempty"`
}

// VerifyReport holds detailed verification output for a standalone backup snapshot.
type VerifyReport struct {
	File            string           `json:"file"`
	Path            string           `json:"path"`
	OK              bool             `json:"ok"`
	IntegrityCheck  string           `json:"integrity_check"`
	ForeignKeyCheck string           `json:"foreign_key_check"`
	SHA256          string           `json:"sha256"`
	Bytes           int64            `json:"bytes"`
	SchemaVersion   int              `json:"schema_version"`
	RowCounts       map[string]int64 `json:"row_counts"`
	DomainCounts    map[string]int64 `json:"domain_counts,omitempty"`
	AuditHeadHash   string           `json:"audit_head_hash,omitempty"`
}

// Path returns the store's backing SQLite path safely under lock.
func (s *Store) Path() string {
	if s == nil {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.path
}

// DefaultBackupDir returns the managed manual backup directory alongside dbPath.
func DefaultBackupDir(dbPath string) string {
	return filepath.Join(filepath.Dir(dbPath), "backups")
}

// PreRestoreDir returns the pre-restore checkpoint directory for dbPath.
func PreRestoreDir(dbPath string) string {
	return dbPath + ".pre-restore"
}

// ListBackups scans DefaultBackupDir and PreRestoreDir for valid Yunshu backups,
// returning them sorted newest-first. Missing directories are ignored.
func ListBackups(dbPath string) ([]BackupEntry, error) {
	out := []BackupEntry{}
	trimmed := strings.TrimSpace(dbPath)
	if trimmed == "" || trimmed == ":memory:" {
		return out, nil
	}
	absDB, err := filepath.Abs(trimmed)
	if err != nil {
		return nil, err
	}

	dirs := []struct {
		path       string
		preRestore bool
	}{
		{path: DefaultBackupDir(absDB), preRestore: false},
		{path: PreRestoreDir(absDB), preRestore: true},
	}

	for _, dir := range dirs {
		entries, err := os.ReadDir(dir.path)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return nil, err
		}
		for _, entry := range entries {
			name := entry.Name()
			if !backupName.MatchString(name) {
				continue
			}
			fullPath := filepath.Join(dir.path, name)
			info, err := os.Lstat(fullPath)
			if err != nil || !info.Mode().IsRegular() {
				continue
			}
			mInfo, err := os.Lstat(fullPath + ".json")
			if err != nil || !mInfo.Mode().IsRegular() {
				continue
			}
			m, err := readManifest(fullPath)
			if err != nil {
				continue
			}
			kind := "manual"
			if dir.preRestore {
				kind = "pre_restore"
			} else if m.Migration != nil {
				kind = "migration"
			}
			rowCounts := maps.Clone(m.RowCounts)
			if rowCounts == nil {
				rowCounts = map[string]int64{}
			}
			out = append(out, BackupEntry{
				File:          m.File,
				Path:          fullPath,
				CreatedAt:     m.CreatedAt,
				Bytes:         m.Bytes,
				SchemaVersion: m.SchemaVersion,
				SHA256:        m.SHA256,
				AppVersion:    m.AppVersion,
				Kind:          kind,
				RowCounts:     rowCounts,
				DomainCounts:  maps.Clone(m.DomainCounts),
				AuditHeadHash: m.AuditHeadHash,
			})
		}
	}

	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if !a.CreatedAt.Equal(b.CreatedAt) {
			return a.CreatedAt.After(b.CreatedAt)
		}
		if a.SchemaVersion != b.SchemaVersion {
			return a.SchemaVersion > b.SchemaVersion
		}
		seqA, seqB := backupSequence(a.File), backupSequence(b.File)
		if seqA != seqB {
			return seqA > seqB
		}
		return a.Path > b.Path
	})

	return out, nil
}

// VerifyDetailed validates a standalone backup snapshot and its manifest on an
// isolated staged copy, returning SQLite integrity/FK checks and snapshot stats.
func VerifyDetailed(path string) (VerifyReport, error) {
	if strings.TrimSpace(path) == "" {
		return VerifyReport{}, errors.New("backup path is required")
	}
	absPath, err := filepath.Abs(path)
	if err != nil {
		return VerifyReport{}, err
	}
	m, err := readManifest(absPath)
	if err != nil {
		return VerifyReport{}, err
	}
	staged, cleanup, err := stageSnapshot("", absPath, false)
	if cleanup != nil {
		defer cleanup()
	}
	if err != nil {
		return VerifyReport{}, err
	}
	actual, err := inspectSnapshot(context.Background(), staged)
	if err != nil {
		return VerifyReport{}, err
	}
	digest, size, err := fileDigest(staged)
	if err != nil {
		return VerifyReport{}, err
	}
	rowCounts := maps.Clone(actual.RowCounts)
	if rowCounts == nil {
		rowCounts = map[string]int64{}
	}
	return VerifyReport{
		File:            m.File,
		Path:            absPath,
		OK:              true,
		IntegrityCheck:  "ok",
		ForeignKeyCheck: "ok",
		SHA256:          digest,
		Bytes:           size,
		SchemaVersion:   actual.SchemaVersion,
		RowCounts:       rowCounts,
		DomainCounts:    maps.Clone(actual.DomainCounts),
		AuditHeadHash:   actual.AuditHeadHash,
	}, nil
}

// ResolveAllowedBackupPath ensures candidate refers to a regular backup file
// matching backupName inside DefaultBackupDir(dbPath) or PreRestoreDir(dbPath).
func ResolveAllowedBackupPath(dbPath, candidate string) (string, error) {
	trimmedDB := strings.TrimSpace(dbPath)
	if trimmedDB == "" || trimmedDB == ":memory:" {
		return "", errors.New("backup operations require a file-backed database")
	}
	trimmedCandidate := strings.TrimSpace(candidate)
	if trimmedCandidate == "" || trimmedCandidate == ":memory:" {
		return "", errors.New("backup path is required")
	}
	absDB, err := filepath.Abs(trimmedDB)
	if err != nil {
		return "", err
	}
	absCandidate, err := filepath.Abs(trimmedCandidate)
	if err != nil {
		return "", err
	}
	if !backupName.MatchString(filepath.Base(absCandidate)) {
		return "", fmt.Errorf("invalid backup filename: %s", filepath.Base(absCandidate))
	}
	info, err := os.Lstat(absCandidate)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("backup path must be a regular file: %s", absCandidate)
	}
	realFile, err := filepath.EvalSymlinks(absCandidate)
	if err != nil {
		return "", err
	}
	if !backupName.MatchString(filepath.Base(realFile)) {
		return "", fmt.Errorf("invalid resolved backup filename: %s", filepath.Base(realFile))
	}
	realInfo, err := os.Lstat(realFile)
	if err != nil {
		return "", err
	}
	if !realInfo.Mode().IsRegular() {
		return "", fmt.Errorf("resolved backup path must be a regular file: %s", realFile)
	}
	if mInfo, mErr := os.Lstat(realFile + ".json"); mErr == nil {
		if !mInfo.Mode().IsRegular() {
			return "", fmt.Errorf("backup manifest must be a regular file: %s.json", realFile)
		}
	} else if !errors.Is(mErr, os.ErrNotExist) {
		return "", mErr
	}

	realDir := filepath.Dir(realFile)
	for _, allowed := range []string{DefaultBackupDir(absDB), PreRestoreDir(absDB)} {
		resolvedAllowed, err := filepath.EvalSymlinks(allowed)
		if err != nil {
			continue
		}
		if realDir == resolvedAllowed {
			return realFile, nil
		}
	}
	return "", fmt.Errorf("backup path outside allowed directories: %s", candidate)
}
