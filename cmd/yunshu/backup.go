package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"yunshu/internal/backup"
	"yunshu/internal/cli"
	"yunshu/internal/store"
)

func runBackupCommand(ctx context.Context, args []string, dbPath string, jsonOut bool, stdout, stderr io.Writer) int {
	if stdout == nil {
		stdout = os.Stdout
	}
	if stderr == nil {
		stderr = os.Stderr
	}
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" {
		fmt.Fprintln(stdout, "用法: yunshu backup create|list|verify|restore")
		return cli.ExitOK
	}
	sub := args[0]
	if sub == "backups" {
		sub = "list"
	}
	if sub == "verify" || sub == "restore" || sub == "list" || sub == "create" {
		return runBackupSubcommand(ctx, sub, args[1:], dbPath, jsonOut, stdout, stderr)
	}
	fmt.Fprintf(stderr, "未知 backup 子命令 %q\n", args[0])
	return cli.ExitInvalidInput
}

func runBackupSubcommand(ctx context.Context, sub string, args []string, dbPath string, jsonOut bool, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("backup "+sub, flag.ContinueOnError)
	fs.SetOutput(stderr)
	var dir, id, mnemonic, kind, baseID string
	var schemaVersion, chunkSize, keep int
	var yes bool
	fs.StringVar(&dir, "dir", "", "local object root")
	fs.StringVar(&id, "id", "", "backup id")
	fs.StringVar(&mnemonic, "mnemonic", "", "recovery mnemonic")
	fs.StringVar(&kind, "kind", backup.KindFull, "full or incremental")
	fs.StringVar(&baseID, "base-id", "", "incremental base backup id")
	fs.IntVar(&schemaVersion, "schema-version", 0, "source schema version")
	fs.IntVar(&chunkSize, "chunk-size", 0, "encrypted chunk size in bytes")
	fs.IntVar(&keep, "keep", 10, "retention count")
	fs.BoolVar(&yes, "yes", false, "confirm destructive restore")
	if err := fs.Parse(args); err != nil {
		return cli.ExitInvalidInput
	}
	if strings.TrimSpace(dir) == "" {
		fmt.Fprintln(stderr, "--dir is required")
		return cli.ExitInvalidInput
	}
	objects, err := backup.NewLocalObjectStore(dir)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	manager, err := backup.NewManager(objects)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return cli.ExitInvalidInput
	}
	manager.Retention = keep
	switch sub {
	case "create":
		return backupCreate(ctx, manager, dbPath, mnemonic, kind, baseID, schemaVersion, chunkSize, jsonOut, stdout, stderr)
	case "list":
		items, err := manager.List(ctx)
		if err != nil {
			return backupCLIError(err, jsonOut, stdout, stderr)
		}
		if jsonOut {
			return writeBackupJSON(stdout, items)
		}
		for _, item := range items {
			fmt.Fprintf(stdout, "%s\t%s\t%s\t%d chunks\n", item.BackupID, item.Kind, item.CreatedAt.Format("2006-01-02T15:04:05Z"), len(item.Chunks))
		}
		return cli.ExitOK
	case "verify":
		if id == "" {
			fmt.Fprintln(stderr, "--id is required")
			return cli.ExitInvalidInput
		}
		err := manager.Verify(ctx, id, mnemonic)
		if err != nil {
			return backupCLIError(err, jsonOut, stdout, stderr)
		}
		if jsonOut {
			return writeBackupJSON(stdout, map[string]any{"backup_id": id, "verified": true, "plaintext_checked": strings.TrimSpace(mnemonic) != ""})
		}
		fmt.Fprintf(stdout, "BACKUP_OK %s plaintext_checked=%t\n", id, strings.TrimSpace(mnemonic) != "")
		return cli.ExitOK
	case "restore":
		if !yes {
			fmt.Fprintln(stderr, "restore requires --yes because it replaces the database")
			return cli.ExitPermissionDenied
		}
		if id == "" || strings.TrimSpace(mnemonic) == "" || strings.TrimSpace(dbPath) == "" {
			fmt.Fprintln(stderr, "restore requires --db, --id, and --mnemonic")
			return cli.ExitInvalidInput
		}
		return backupRestore(ctx, manager, id, mnemonic, dbPath, jsonOut, stdout, stderr)
	default:
		return cli.ExitInvalidInput
	}
}

func backupCreate(ctx context.Context, manager *backup.Manager, dbPath, mnemonic, kind, baseID string, schemaVersion, chunkSize int, jsonOut bool, stdout, stderr io.Writer) int {
	if strings.TrimSpace(mnemonic) == "" {
		fmt.Fprintln(stderr, "--mnemonic is required")
		return cli.ExitInvalidInput
	}
	if strings.TrimSpace(dbPath) == "" {
		var err error
		dbPath, err = cli.DefaultDBPath()
		if err != nil {
			return backupCLIError(err, jsonOut, stdout, stderr)
		}
	}
	storeHandle, err := store.OpenStore(dbPath)
	if err != nil {
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	tmp, err := os.MkdirTemp("", "yunshu-backup-source-")
	if err != nil {
		storeHandle.Close()
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	defer os.RemoveAll(tmp)
	manifest, err := storeHandle.Backup(tmp)
	closeErr := storeHandle.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	created, err := manager.CreateFromFile(ctx, manifest.Path, backup.CreateOptions{Mnemonic: mnemonic, Kind: kind, BaseID: baseID, SchemaVersion: schemaVersion, ChunkSize: chunkSize})
	if err != nil {
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	if jsonOut {
		return writeBackupJSON(stdout, created)
	}
	fmt.Fprintf(stdout, "BACKUP_CREATED %s kind=%s chunks=%d\n", created.BackupID, created.Kind, len(created.Chunks))
	return cli.ExitOK
}

func backupRestore(ctx context.Context, manager *backup.Manager, id, mnemonic, dbPath string, jsonOut bool, stdout, stderr io.Writer) int {
	dir := filepath.Dir(dbPath)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	tmp, err := os.CreateTemp(dir, ".yunshu-restore-")
	if err != nil {
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	tmpPath := tmp.Name()
	if err := tmp.Close(); err != nil {
		os.Remove(tmpPath)
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	defer os.Remove(tmpPath)
	manifest, err := manager.RestoreToFile(ctx, id, mnemonic, tmpPath)
	if err != nil {
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	if existing, statErr := os.Stat(dbPath); statErr == nil && existing.Mode().IsRegular() {
		prior := dbPath + ".pre-restore"
		if err := copyFile0600(dbPath, prior); err != nil {
			return backupCLIError(fmt.Errorf("pre-restore snapshot: %w", err), jsonOut, stdout, stderr)
		}
	} else if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
		return backupCLIError(statErr, jsonOut, stdout, stderr)
	}
	if err := os.Rename(tmpPath, dbPath); err != nil {
		return backupCLIError(err, jsonOut, stdout, stderr)
	}
	if jsonOut {
		return writeBackupJSON(stdout, map[string]any{"backup_id": manifest.BackupID, "restored_to": dbPath, "verified": true})
	}
	fmt.Fprintf(stdout, "BACKUP_RESTORED %s target=%s\n", manifest.BackupID, dbPath)
	return cli.ExitOK
}

func copyFile0600(source, destination string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(destination, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func writeBackupJSON(w io.Writer, value any) int {
	if err := json.NewEncoder(w).Encode(value); err != nil {
		return cli.ExitInvalidInput
	}
	return cli.ExitOK
}

func backupCLIError(err error, jsonOut bool, stdout, stderr io.Writer) int {
	if jsonOut {
		_ = json.NewEncoder(stdout).Encode(map[string]any{"error": err.Error(), "verified": false})
	} else {
		fmt.Fprintln(stderr, err)
	}
	return cli.ExitInvalidInput
}
