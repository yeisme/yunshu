# Track B2 (`yunshu-be`): Real SQLite Store Backup / Verify / Restore Bindings

- **Date**: 2026-11-28
- **Branch**: `wt/be-store-backup-bindings`
- **Scope**: `internal/store/`, `app/`, `web/store_bindings.go`, `web/store_bindings_test.go`, `web/main.go`, `web/src/mygo.ts`, `web/src/lib/mygo-preview.ts`, `docs/be-store-backup-2026-11-28.md`

## 1. Summary of Changes

### 1.1 `internal/store/` (`internal/store/backup_manage.go` & `internal/store/backup_manage_test.go`)
- Added `(s *Store) Path() string` (acquires `s.mu` safely, returns `""` on `nil` receiver).
- Added `DefaultBackupDir(dbPath string) string` (`filepath.Join(filepath.Dir(dbPath), "backups")`) and `PreRestoreDir(dbPath string) string` (`dbPath + ".pre-restore"`).
- Added `BackupEntry` and `ListBackups(dbPath string) ([]BackupEntry, error)`:
  - Scans `DefaultBackupDir` and `PreRestoreDir`, ignoring missing directories (`os.ErrNotExist`).
  - Accepts only regular `.db` files matching `backupName` paired with regular `<path>.json` manifests validated via `readManifest`.
  - Labels `kind` as `"pre_restore"`, `"migration"`, or `"manual"`, clones `row_counts`, sorts newest-first (`CreatedAt` desc, `SchemaVersion` desc, `backupSequence` desc, `Path` desc), and always returns a non-nil slice.
- Added `VerifyReport` and `VerifyDetailed(path string) (VerifyReport, error)`:
  - Validates `<path>.json` manifest via `readManifest`, stages an isolated copy via `stageSnapshot("", absPath, false)` (`PRAGMA integrity_check`, `PRAGMA foreign_key_check`, SHA-256, byte count, `schema_version`, `row_counts`, `audit_head_hash`), cleans up staging with `defer`, and reports `OK: true`, `IntegrityCheck: "ok"`, `ForeignKeyCheck: "ok"`.
- Added `ResolveAllowedBackupPath(dbPath, candidate string) (string, error)`:
  - Rejects empty paths, `:memory:`, non-matching filenames, symlinks (on `.db` or `.db.json`), and any path resolving outside `DefaultBackupDir(dbPath)` or `PreRestoreDir(dbPath)` via `filepath.EvalSymlinks`.
- Preserved strict `contracts/timezone` compliance: zero `time.Now()` or `time.Local` calls in `internal/store/`.

### 1.2 Identical `Store` Service Bindings (`web/store_bindings.go`, `app/store_bindings.go`, `web/main.go`, `app/main.go`)
- Exposed `StoreService` registered as `"Store"` in both `web/main.go` (`mygo.BindAs("Store", StoreService{})`) and `app/main.go` (`mygo.BindAs("Store", StoreService{})`), avoiding collision with `type Store = store.Store` in `web/store.go` / `app/store.go` and maintaining `TestNativeWebBindingNamespaceParity`.
- Implemented identical methods & JSON contracts (`StoreBackupRecord`, `StoreVerifyResult`, `StoreRestoreResult`):
  - `Store.ListBackups`: returns non-nil `[]StoreBackupRecord{}` in `demo` / `:memory:`; returns sorted snapshots in `real`.
  - `Store.Backup(dir)`: rejects `demo` (`YUNSHU_PERMISSION_DENIED`) and `:memory:` (`YUNSHU_INVALID_ARGUMENT`); allows empty `dir` or canonical match to `DefaultBackupDir(s.Path())`; calls `s.Backup` and logs structured `obs.Default().Logger("store")` events.
  - `Store.Verify(backupPath)`: resolves candidate via `store.ResolveAllowedBackupPath`, calls `store.VerifyDetailed`, stamps `CheckedAt` via `ledgerClock()` in `model.Shanghai` (`RFC3339`), `SHA256Prefix` (8 chars), and `Simulated: false`.
  - `Store.Restore(backupPath)`: rejects `demo` (`YUNSHU_PERMISSION_DENIED`) and `:memory:`; resolves candidate via `store.ResolveAllowedBackupPath`, executes `s.Restore` (creating `.pre-restore` checkpoint before replacing), and returns `StoreRestoreResult`.

### 1.3 Generated TypeScript Client & Browser Preview (`web/src/mygo.ts`, `web/src/lib/mygo-preview.ts`)
- Regenerated `web/src/mygo.ts` via `bun run generate` (`mygo generate`), emitting `StoreBackupRecord`, `StoreVerifyResult`, `StoreRestoreResult`, and `export const Store = { backup, listBackups, restore, verify } as const`.
- Added browser preview handlers in `web/src/lib/mygo-preview.ts` for `"Store.ListBackups"`, `"Store.Backup"`, `"Store.Verify"` (`simulated: true`), and `"Store.Restore"` with dataset-isolated state and `demo` read-only permission enforcement.

## 2. Verification Results

All checks ran after final edits on `wt/be-store-backup-bindings`:

1. `(cd internal && go test -race ./store/...)`:
   - `ok yunshu/internal/store 34.142s`
2. `(cd web && go test -race ./...)`:
   - `ok yunshu 11.074s`
   - `ok yunshu/internal/syncclient/e2e 18.772s`
3. `(cd app && go test -race ./...)`:
   - `ok yunshu/app 10.235s`
   - `ok yunshu/app/pages 1.249s`
   - (`TestNativeWebBindingNamespaceParity` passed)
4. `(cd web && bun run typecheck && bun test && bun run build:web)`:
   - `tsc --noEmit` exit 0
   - `bun test`: `52 pass, 0 fail, 279 expect() calls` across 10 files
   - `vite build`: `dist/` built cleanly (`3361 modules transformed`, built in `501ms`)
5. `./tools/gate/run.sh --only go,contracts`:
   - `[OK] go (21138 ms) 6/6 模块 build+vet+test 通过`
   - `[OK] contracts (1816 ms) 7/7 契约通过`
   - `gate OK (22959 ms) · .gate/report.json`
