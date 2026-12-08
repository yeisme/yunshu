package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"modernc.org/sqlite"
)

// Restore replaces the contents of the current database with a verified backup.
// Stop every other application/maintenance writer first. SQLite publishes the
// replacement in one transaction and does not leave open handles on an old inode.
// This method does not migrate the restored schema.
func (s *Store) Restore(backupPath string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.path == ":memory:" {
		return errors.New("restore requires a file database")
	}
	dir := filepath.Dir(s.path)
	stage, cleanup, err := stageRestore(dir, backupPath)
	if err != nil {
		return err
	}
	defer cleanup()
	_, err = s.restoreVerifiedSnapshot(context.Background(), stage, nil)
	return err
}

func (s *Store) restoreVerifiedSnapshot(ctx context.Context, stagedDB string, beforeInstall func() error) (string, error) {
	if err := s.checkpointTruncate(ctx, true); err != nil {
		return "", err
	}
	checkpoint, err := s.backup(ctx, s.db, s.path+".pre-restore", 0, nil)
	if err != nil {
		return "", fmt.Errorf("pre-restore snapshot (current database not replaced): %w", err)
	}
	if beforeInstall != nil {
		if err := beforeInstall(); err != nil {
			return "", fmt.Errorf("pre-install hook (current database not replaced; prior snapshot: %s): %w", checkpoint.Path, err)
		}
	}
	if err := installSnapshot(stagedDB, s.path); err != nil {
		return "", fmt.Errorf("restore replacement: %w; prior snapshot: %s", err, checkpoint.Path)
	}
	s.bumpWriteEpochLocked()
	return checkpoint.Path, nil
}

// RestoreTo restores into an explicit path. An absent target is installed
// without replacing anything; use that mode to recover alongside a corrupt DB.
func RestoreTo(path, backupPath string) error {
	if path == "" {
		return errors.New("database path is required")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	if _, err = os.Lstat(path); err == nil {
		s, err := OpenMaintenance(path)
		if err != nil {
			return err
		}
		defer s.Close()
		return s.Restore(backupPath)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err = checkNoSidecars(path); err != nil {
		return err
	}
	dir := filepath.Dir(path)
	stage, cleanup, err := stageRestore(dir, backupPath)
	if err != nil {
		return err
	}
	defer cleanup()
	if err = os.Link(stage, path); err != nil {
		return err
	}
	return syncDir(dir)
}

// RestoreFromSnapshotFile validates a standalone decrypted SQLite snapshot file,
// stages it with an ephemeral Manifest in a private directory, and delegates
// installation to RestoreTo (preserving PreRestoreDir checkpoints and live ACID
// semantics).
func RestoreFromSnapshotFile(ctx context.Context, dbPath, snapshotDBPath string, createdAt time.Time) (Manifest, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	trimmedDB := strings.TrimSpace(dbPath)
	if trimmedDB == "" || trimmedDB == ":memory:" {
		return Manifest{}, errors.New("restore requires a file database path")
	}
	trimmedSnap := strings.TrimSpace(snapshotDBPath)
	if trimmedSnap == "" || trimmedSnap == ":memory:" {
		return Manifest{}, errors.New("snapshot path is required")
	}
	if createdAt.IsZero() {
		return Manifest{}, errors.New("snapshot created_at timestamp is required")
	}
	absDB, err := filepath.Abs(trimmedDB)
	if err != nil {
		return Manifest{}, err
	}
	absSnap, err := filepath.Abs(trimmedSnap)
	if err != nil {
		return Manifest{}, err
	}
	snapInfo, err := os.Lstat(absSnap)
	if err != nil {
		return Manifest{}, err
	}
	if !snapInfo.Mode().IsRegular() {
		return Manifest{}, fmt.Errorf("snapshot path must be a regular file: %s", absSnap)
	}
	if err := os.MkdirAll(filepath.Dir(absDB), 0700); err != nil {
		return Manifest{}, err
	}

	stageRoot, err := os.MkdirTemp("", ".yunshu-snapshot-restore-")
	if err != nil {
		return Manifest{}, err
	}
	defer os.RemoveAll(stageRoot)
	if err := os.Chmod(stageRoot, 0700); err != nil {
		return Manifest{}, err
	}

	stagedDB := filepath.Join(stageRoot, "snapshot.db")
	if err := copyBackupBytes(absSnap, stagedDB, snapInfo.Size()); err != nil {
		return Manifest{}, err
	}
	if err := syncPrivateFile(stagedDB); err != nil {
		return Manifest{}, err
	}
	m, err := inspectSnapshot(ctx, stagedDB)
	if err != nil {
		return Manifest{}, err
	}
	if m.SchemaVersion > schemaVersion {
		return Manifest{}, fmt.Errorf("backup schema v%d is newer than supported v%d", m.SchemaVersion, schemaVersion)
	}
	m.SHA256, m.Bytes, err = fileDigest(stagedDB)
	if err != nil {
		return Manifest{}, err
	}
	m.CreatedAt = createdAt.UTC()
	m.AppVersion = BackupAppVersion

	pubDir := filepath.Join(stageRoot, "pub")
	manifestStage := filepath.Join(stageRoot, "manifest")
	if err := ensureBackupDir(pubDir); err != nil {
		return Manifest{}, err
	}
	if err := ensureBackupDir(manifestStage); err != nil {
		return Manifest{}, err
	}
	if err := publishBackup(pubDir, manifestStage, stagedDB, &m); err != nil {
		return Manifest{}, err
	}
	if err := RestoreTo(absDB, m.Path); err != nil {
		return Manifest{}, err
	}
	m.Path = ""
	return m, nil
}

func checkNoSidecars(path string) error {
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Lstat(path + suffix); err == nil {
			return fmt.Errorf("existing sidecar %s", path+suffix)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

func stageRestore(dir, path string) (string, func(), error) {
	return stageSnapshot(dir, path, true)
}

func stageSnapshot(dir, path string, restoring bool) (staged string, cleanup func(), err error) {
	m, err := readManifest(path)
	if err != nil {
		return "", nil, err
	}
	if restoring && m.SchemaVersion > schemaVersion {
		return "", nil, fmt.Errorf("backup schema v%d is newer than supported v%d", m.SchemaVersion, schemaVersion)
	}
	stage, err := os.MkdirTemp(dir, ".restore-")
	if err != nil {
		return "", nil, err
	}
	cleanup = func() { _ = os.RemoveAll(stage) }
	defer func() {
		if err != nil {
			cleanup()
		}
	}()
	staged = filepath.Join(stage, "restore.db")
	// Only a published standalone backup is copied. Verify the staged bytes (not
	// the original path) before SQLite can read them, avoiding a validate/copy race.
	if err = copyBackupBytes(path, staged, m.Bytes); err != nil {
		return "", cleanup, err
	}
	if err = verifySnapshot(staged, m); err != nil {
		return "", cleanup, err
	}
	return staged, cleanup, nil
}

func copyBackupBytes(source, dest string, size int64) error {
	f, err := os.Open(source)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != size {
		return errors.New("backup byte count mismatch or not a regular file")
	}
	out, err := os.OpenFile(dest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	n, err := io.Copy(out, io.LimitReader(f, size))
	if err == nil && n != size {
		err = io.ErrUnexpectedEOF
	}
	if err == nil {
		err = out.Sync()
	}
	return errors.Join(err, out.Close())
}

func installSnapshot(source, dest string) error {
	ctx := context.Background()
	reader, err := sql.Open("sqlite", sqliteFileURI(source, "mode=ro&immutable=1"))
	if err != nil {
		return err
	}
	defer reader.Close()
	conn, err := reader.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	return conn.Raw(func(driver any) error {
		backuper, ok := driver.(interface {
			NewBackup(string) (*sqlite.Backup, error)
		})
		if !ok {
			return errors.New("SQLite driver does not support sqlite3_backup")
		}
		b, err := backuper.NewBackup(sqliteFileURI(dest, "mode=rw&_pragma=busy_timeout(5000)&_pragma=synchronous(FULL)"))
		if err != nil {
			return err
		}
		more, err := b.Step(-1)
		if err == nil && more {
			err = errors.New("SQLite backup did not finish replacing the destination")
		}
		return errors.Join(err, b.Finish())
	})
}
