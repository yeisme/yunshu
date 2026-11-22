// Command yunshu-backup provides explicit-path, non-migrating maintenance.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"

	"yunshu/internal/store"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return errors.New("usage: yunshu-backup backup|verify|restore [flags]")
	}
	fs := flag.NewFlagSet(args[0], flag.ContinueOnError)
	switch args[0] {
	case "backup":
		db := fs.String("db", "", "existing database path")
		dir := fs.String("dir", "", "dedicated backup directory")
		keep := fs.Int("keep", store.DefaultBackupRetention, "number of snapshots to retain")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() != 0 || *db == "" || *dir == "" {
			return errors.New("usage: yunshu-backup backup -db PATH -dir DIR [-keep N]")
		}
		s, err := store.OpenMaintenance(*db)
		if err != nil {
			return err
		}
		defer s.Close()
		if err = s.SetBackupRetention(*keep); err != nil {
			return err
		}
		m, err := s.Backup(*dir)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(struct {
			store.Manifest
			Path string `json:"path"`
		}{m, m.Path})
	case "verify", "restore":
		var db string
		if args[0] == "restore" {
			fs.StringVar(&db, "db", "", "target database path (stop all writers first)")
		}
		path := fs.String("backup", "", "snapshot database path (with adjacent .json manifest)")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() != 0 || *path == "" {
			return errors.New("-backup is required")
		}
		if args[0] == "verify" {
			if err := store.Verify(*path); err != nil {
				return err
			}
			fmt.Println("VERIFY_OK sha256 integrity_check foreign_key_check")
		} else {
			if err := store.RestoreTo(db, *path); err != nil {
				return err
			}
			fmt.Printf("RESTORE_OK %s\n", db)
		}
		return nil
	default:
		return fmt.Errorf("unknown command %q", args[0])
	}
}
