package main

import (
	"context"
	"encoding/json"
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
	if sub != "verify" && sub != "restore" && sub != "list" && sub != "create" {
		fmt.Fprintf(stderr, "未知 backup 子命令 %q\n", args[0])
		return cli.ExitInvalidInput
	}
	fs := flag.NewFlagSet("backup "+sub, flag.ContinueOnError)
	fs.SetOutput(stderr)
	var dir, id, mnemonic, kind, baseID string
	var schemaVersion, chunkSize, keep int
	var yes bool
	fs.StringVar(&dir, "dir", "", "local object root")
	fs.StringVar(&id, "id", "", "backup id")
	fs.StringVar(&mnemonic, "mnemonic", "", "recovery mnemonic")
	fs.StringVar(&kind, "kind", backup.KindFull, "full or incremental")
	fs.StringVar(&baseID, "base-id", "", "base backup id")
	fs.IntVar(&schemaVersion, "schema-version", 0, "schema version")
	fs.IntVar(&chunkSize, "chunk-size", 0, "chunk size")
	fs.IntVar(&keep, "keep", 10, "retention")
	fs.BoolVar(&yes, "yes", false, "confirm restore")
	if err := fs.Parse(args[1:]); err != nil || strings.TrimSpace(dir) == "" {
		if err == nil {
			fmt.Fprintln(stderr, "--dir is required")
		}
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
	fail := func(err error) int {
		if jsonOut {
			_ = json.NewEncoder(stdout).Encode(map[string]any{"error": err.Error(), "verified": false})
		} else {
			fmt.Fprintln(stderr, err)
		}
		return cli.ExitInvalidInput
	}
	emitJSON := func(v any) int {
		if err := json.NewEncoder(stdout).Encode(v); err != nil {
			return cli.ExitInvalidInput
		}
		return cli.ExitOK
	}
	switch sub {
	case "list":
		items, err := manager.List(ctx)
		if err != nil {
			return fail(err)
		}
		if jsonOut {
			return emitJSON(items)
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
		if err := manager.Verify(ctx, id, mnemonic); err != nil {
			return fail(err)
		}
		checked := strings.TrimSpace(mnemonic) != ""
		if jsonOut {
			return emitJSON(map[string]any{"backup_id": id, "verified": true, "plaintext_checked": checked})
		}
		fmt.Fprintf(stdout, "BACKUP_OK %s plaintext_checked=%t\n", id, checked)
		return cli.ExitOK
	case "create":
		if strings.TrimSpace(mnemonic) == "" {
			fmt.Fprintln(stderr, "--mnemonic is required")
			return cli.ExitInvalidInput
		}
		if strings.TrimSpace(dbPath) == "" {
			if dbPath, err = cli.DefaultDBPath(); err != nil {
				return fail(err)
			}
		}
		st, err := store.OpenStore(dbPath)
		if err != nil {
			return fail(err)
		}
		tmp, err := os.MkdirTemp("", "yunshu-backup-source-")
		if err != nil {
			_ = st.Close()
			return fail(err)
		}
		defer os.RemoveAll(tmp)
		manifest, err := st.Backup(tmp)
		if cErr := st.Close(); err == nil {
			err = cErr
		}
		if err != nil {
			return fail(err)
		}
		created, err := manager.CreateFromFile(ctx, manifest.Path, backup.CreateOptions{Mnemonic: mnemonic, Kind: kind, BaseID: baseID, SchemaVersion: schemaVersion, ChunkSize: chunkSize})
		if err != nil {
			return fail(err)
		}
		if jsonOut {
			return emitJSON(created)
		}
		fmt.Fprintf(stdout, "BACKUP_CREATED %s kind=%s chunks=%d\n", created.BackupID, created.Kind, len(created.Chunks))
		return cli.ExitOK
	default: // restore
		if !yes {
			fmt.Fprintln(stderr, "restore requires --yes because it replaces the database")
			return cli.ExitPermissionDenied
		}
		if id == "" || strings.TrimSpace(mnemonic) == "" || strings.TrimSpace(dbPath) == "" {
			fmt.Fprintln(stderr, "restore requires --db, --id, and --mnemonic")
			return cli.ExitInvalidInput
		}
		stageDir, err := os.MkdirTemp("", "yunshu-restore-decrypt-")
		if err != nil {
			return fail(err)
		}
		defer os.RemoveAll(stageDir)
		if err := os.Chmod(stageDir, 0700); err != nil {
			return fail(err)
		}
		tmpPath := filepath.Join(stageDir, "decrypted.db")
		manifest, err := manager.RestoreToFile(ctx, id, mnemonic, tmpPath)
		if err != nil {
			return fail(err)
		}
		if _, err := store.RestoreFromSnapshotFile(ctx, dbPath, tmpPath, manifest.CreatedAt); err != nil {
			return fail(err)
		}
		pre := store.PreRestoreDir(dbPath)
		if jsonOut {
			return emitJSON(map[string]any{"backup_id": manifest.BackupID, "restored_to": dbPath, "pre_restore_dir": pre, "verified": true})
		}
		fmt.Fprintf(stdout, "BACKUP_RESTORED %s target=%s pre_restore_dir=%s\n", manifest.BackupID, dbPath, pre)
		return cli.ExitOK
	}
}
