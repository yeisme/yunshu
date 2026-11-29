package main

import "yunshu/internal/desktop"

// StoreService exposes real SQLite backup, integrity verification, and restore
// bindings to the desktop frontend (Settings -> Advanced -> 数据备份与恢复).
type StoreService struct{}

// The record types are declared here, over the internal/desktop structs, because
// mygo generate copies type doc comments only from packages that declare bound
// methods; this keeps their JSDoc in web/src/mygo.ts.

// StoreBackupRecord describes a persisted SQLite backup snapshot and its manifest.
type StoreBackupRecord desktop.StoreBackupRecord

// StoreVerifyResult summarizes standalone SQLite backup verification results.
type StoreVerifyResult desktop.StoreVerifyResult

// StoreRestoreResult reports the outcome of a validated SQLite restore operation.
type StoreRestoreResult desktop.StoreRestoreResult

// ListBackups lists verified snapshots in the managed backup and pre-restore directories.
func (StoreService) ListBackups() ([]StoreBackupRecord, error) {
	logCall("Store.ListBackups")
	records, err := shared.ListBackups()
	if records == nil {
		return nil, err
	}
	out := make([]StoreBackupRecord, len(records))
	for i, record := range records {
		out[i] = StoreBackupRecord(record)
	}
	return out, err
}

// Backup creates a consistent SQLite snapshot in the store's default backup directory.
func (StoreService) Backup(dir string) (StoreBackupRecord, error) {
	logCall("Store.Backup")
	record, err := shared.Backup(dir)
	return StoreBackupRecord(record), err
}

// Verify performs standalone SHA-256, SQLite integrity_check, and foreign_key_check
// verification against an allowed snapshot file.
func (StoreService) Verify(backupPath string) (StoreVerifyResult, error) {
	logCall("Store.Verify")
	result, err := shared.Verify(backupPath)
	return StoreVerifyResult(result), err
}

// Restore validates an allowed backup snapshot, writes a pre-restore checkpoint,
// and atomically replaces the live database contents.
func (StoreService) Restore(backupPath string) (StoreRestoreResult, error) {
	logCall("Store.Restore")
	result, err := shared.Restore(backupPath)
	return StoreRestoreResult(result), err
}
