package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"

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
	checkpoint, err := s.backup(context.Background(), s.db, s.path+".pre-restore", 0, nil)
	if err != nil {
		return fmt.Errorf("pre-restore snapshot (current database not replaced): %w", err)
	}
	if err = installSnapshot(stage, s.path); err != nil {
		return fmt.Errorf("restore replacement: %w; prior snapshot: %s", err, checkpoint.Path)
	}
	return nil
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
