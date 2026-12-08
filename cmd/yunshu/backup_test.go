package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"yunshu/internal/testfixture"

	"yunshu/internal/backup"
	"yunshu/internal/cli"
	"yunshu/internal/store"
)

func seedEntryCSV(t *testing.T, dbPath, line string) {
	t.Helper()
	code, _, errOut := completeTestRunDB(t, dbPath, "ledger", "add", "--amount", line, "--date", "2026-11-25", "--merchant", "测试商户", "--yes", "--json")
	if code != 0 {
		t.Fatalf("ledger add failed code=%d err=%s", code, errOut)
	}
}

func TestCLIBackupRestoreLiveOpenStoreAndPreRestoreDir(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "yunshu.db")
	objDir := filepath.Join(dir, "encrypted-objects")
	const mnemonic = "test-mnemonic-alpha-beta-gamma-delta"

	// Open a live "desktop" handle and seed initial row.
	desktopStore, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer desktopStore.Close()
	if err := desktopStore.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
		t.Fatal(err)
	}
	initialCount, err := desktopStore.CountEntries()
	if err != nil || initialCount == 0 {
		t.Fatalf("initialCount = %d, err=%v", initialCount, err)
	}

	// Create encrypted backup via CLI.
	var createOut, createErr bytes.Buffer
	code := runBackupCommand(ctx, []string{"create", "--dir", objDir, "--mnemonic", mnemonic, "--chunk-size", "65536"}, dbPath, true, &createOut, &createErr)
	if code != cli.ExitOK {
		t.Fatalf("backup create failed code=%d out=%s err=%s", code, createOut.String(), createErr.String())
	}
	var created backup.Manifest
	if err := json.Unmarshal(createOut.Bytes(), &created); err != nil {
		t.Fatalf("decode created manifest: %v (%s)", err, createOut.String())
	}

	// Take a standalone desktop backup and mutate live DB twice so we exercise
	// existing PreRestoreDir + open desktop handle concurrency.
	desktopBackup, err := desktopStore.Backup(store.DefaultBackupDir(dbPath))
	if err != nil {
		t.Fatal(err)
	}
	seedEntryCSV(t, dbPath, "99.00")
	mutatedCount, err := desktopStore.CountEntries()
	if err != nil || mutatedCount != initialCount+1 {
		t.Fatalf("mutatedCount = %d, want %d (err=%v)", mutatedCount, initialCount+1, err)
	}

	// First run a desktop restore (which creates <db>.pre-restore as a directory).
	if err := desktopStore.Restore(desktopBackup.Path); err != nil {
		t.Fatalf("desktop Restore failed: %v", err)
	}
	seedEntryCSV(t, dbPath, "188.00")

	// While desktopStore remains OPEN, run CLI encrypted restore.
	var restoreOut, restoreErr bytes.Buffer
	code = runBackupCommand(ctx, []string{"restore", "--dir", objDir, "--id", created.BackupID, "--mnemonic", mnemonic, "--yes"}, dbPath, true, &restoreOut, &restoreErr)
	if code != cli.ExitOK {
		t.Fatalf("CLI backup restore failed code=%d out=%s err=%s", code, restoreOut.String(), restoreErr.String())
	}
	var restoreResp struct {
		BackupID      string `json:"backup_id"`
		RestoredTo    string `json:"restored_to"`
		PreRestoreDir string `json:"pre_restore_dir"`
		Verified      bool   `json:"verified"`
	}
	if err := json.Unmarshal(restoreOut.Bytes(), &restoreResp); err != nil {
		t.Fatalf("decode restore response: %v (%s)", err, restoreOut.String())
	}
	if !restoreResp.Verified || restoreResp.BackupID != created.BackupID || restoreResp.PreRestoreDir != store.PreRestoreDir(dbPath) {
		t.Fatalf("unexpected restore response: %+v", restoreResp)
	}

	// Assert <db>.pre-restore is a DIRECTORY (never a regular file) with both checkpoints.
	preInfo, err := os.Lstat(store.PreRestoreDir(dbPath))
	if err != nil || !preInfo.IsDir() {
		t.Fatalf("expected %s to be a directory, got info=%v err=%v", store.PreRestoreDir(dbPath), preInfo, err)
	}
	entries, err := store.ListBackups(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	preRestoreCount := 0
	for _, e := range entries {
		if e.Kind == "pre_restore" {
			preRestoreCount++
		}
	}
	if preRestoreCount < 2 {
		t.Fatalf("expected >=2 pre_restore checkpoints coexisting cleanly, got %d (%+v)", preRestoreCount, entries)
	}

	// Verify already-open live desktop handle immediately sees restored rows (no stale inode).
	afterCount, err := desktopStore.CountEntries()
	if err != nil || afterCount != initialCount {
		t.Fatalf("live desktopStore count after CLI restore = %d, want %d (err=%v)", afterCount, initialCount, err)
	}

	// Verify subsequent desktop restore STILL succeeds without collision.
	var newestPre string
	for _, e := range entries {
		if e.Kind == "pre_restore" {
			newestPre = e.Path
			break
		}
	}
	if err := desktopStore.Restore(newestPre); err != nil {
		t.Fatalf("desktop restore after CLI restore failed: %v", err)
	}
	finalCount, err := desktopStore.CountEntries()
	if err != nil || finalCount != initialCount+1 {
		t.Fatalf("finalCount after desktop restore = %d, want %d (err=%v)", finalCount, initialCount+1, err)
	}
}

func TestCLIBackupRestoreRejectsWrongMnemonicAndTamperedChunk(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "yunshu.db")
	objDir := filepath.Join(dir, "encrypted-objects")
	const mnemonic = "test-mnemonic-secure-words"

	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Seed(testfixture.HistoricalSample().SeedData()); err != nil {
		t.Fatal(err)
	}
	initialCount, err := st.CountEntries()
	if err != nil {
		t.Fatal(err)
	}

	var createOut, createErr bytes.Buffer
	code := runBackupCommand(ctx, []string{"create", "--dir", objDir, "--mnemonic", mnemonic}, dbPath, true, &createOut, &createErr)
	if code != cli.ExitOK {
		t.Fatalf("create failed: %d %s", code, createErr.String())
	}
	var created backup.Manifest
	if err := json.Unmarshal(createOut.Bytes(), &created); err != nil {
		t.Fatal(err)
	}

	// Mutate live DB so we can verify failed restores do NOT modify it.
	seedEntryCSV(t, dbPath, "55.00")

	// Wrong mnemonic fails cleanly.
	var out, errOut bytes.Buffer
	code = runBackupCommand(ctx, []string{"restore", "--dir", objDir, "--id", created.BackupID, "--mnemonic", "wrong-mnemonic", "--yes"}, dbPath, true, &out, &errOut)
	if code == cli.ExitOK || !strings.Contains(out.String(), `"verified":false`) {
		t.Fatalf("expected failure on wrong mnemonic, got code=%d out=%s", code, out.String())
	}
	if n, err := st.CountEntries(); err != nil || n != initialCount+1 {
		t.Fatalf("wrong mnemonic mutated live db: count=%d err=%v", n, err)
	}

	// Tamper chunk file and confirm restore rejects cleanly.
	if len(created.Chunks) == 0 {
		t.Fatal("expected at least 1 chunk")
	}
	chunkRel := strings.TrimPrefix(created.Chunks[0].Key, "/")
	chunkPath := filepath.Join(objDir, filepath.FromSlash(chunkRel))
	chunkBytes, err := os.ReadFile(chunkPath)
	if err != nil {
		t.Fatalf("read chunk %s: %v", chunkPath, err)
	}
	chunkBytes[len(chunkBytes)-1] ^= 0xff
	if err := os.WriteFile(chunkPath, chunkBytes, 0600); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	errOut.Reset()
	code = runBackupCommand(ctx, []string{"restore", "--dir", objDir, "--id", created.BackupID, "--mnemonic", mnemonic, "--yes"}, dbPath, false, &out, &errOut)
	if code == cli.ExitOK {
		t.Fatalf("expected tampered chunk restore to fail, got OK")
	}
	if n, err := st.CountEntries(); err != nil || n != initialCount+1 {
		t.Fatalf("tampered chunk mutated live db: count=%d err=%v", n, err)
	}
}
