//go:build !ios && !android

package store

import (
	"context"
	"database/sql"
	"errors"
	"os"

	"modernc.org/sqlite"
)

const sqliteDriverName = "sqlite"

func defaultMobileSafeUserConfigDir() (string, error) {
	return os.UserConfigDir()
}

func installSnapshot(source, dest string) error {
	ctx := context.Background()
	reader, err := sql.Open(sqliteDriverName, sqliteFileURI(source, "mode=ro&immutable=1"))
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
