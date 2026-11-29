# Wave 4 — CLI 加密恢复统一至 `store.RestoreTo`（`W4-1` / 修复 P0 缺陷 `D1`）

- 分支：`wt/be-restore-unify`
- 作用域：`cmd/yunshu/backup.go`、`cmd/yunshu/backup_test.go`、`internal/store/restore.go`、`internal/store/backup_manage_test.go`、`docs/w4-restore-unify-2026-11-29.md`

## 1. 修复方案与根因消除

1. **统一加密快照安装入口（[`internal/store/restore.go`](file:///Users/yeshugen/workspace/yunshu/internal/store/restore.go)）**：
   - 新增 `RestoreFromSnapshotFile(ctx, dbPath, snapshotDBPath, createdAt)`（零 `time.Now()`/`time.Local` 调用）：在隔离的私有暂存目录（`0700`/`0600`）复制并 `fsync` 解密后的 SQLite 快照，运行 `inspectSnapshot`（`PRAGMA integrity_check`、`PRAGMA foreign_key_check`、拒绝高于当前 `schemaVersion` 的备份）、写入临时清单并委托给 `store.RestoreTo`。
   - 对已存在的目标库，经由 `OpenMaintenance` + `(*Store).Restore` 在 `store.PreRestoreDir(dbPath)`（`<db>.pre-restore/` 目录）生成带清单校验的 `pre_restore` 检查点，并通过 SQLite `sqlite3_backup`（`installSnapshot`）原子替换页表，保证在桌面端或 MCP 进程持有打开句柄时不产生旧 inode 撕裂。
   - 若 `<db>.pre-restore` 已被旧版遗留为普通文件，`ensureBackupDir` 明确报错拒绝，避免破坏未识别文件。
2. **CLI 加密恢复去 `os.Rename`（[`cmd/yunshu/backup.go`](file:///Users/yeshugen/workspace/yunshu/cmd/yunshu/backup.go)）**：
   - 重写 `backupRestore`：解密到私有临时目录后直接调用 `store.RestoreFromSnapshotFile(ctx, dbPath, tmpPath, manifest.CreatedAt)`，移除原有的 `copyFile0600(dbPath, dbPath+".pre-restore")` 普通文件快照与直接覆盖运行中数据库的 `os.Rename`，并在文本与 `--json` 输出中显式报告 `pre_restore_dir`。
   - 注：保留既有 `--db`、`--id`、`--mnemonic`、`--yes` 参数契约；通过 SQLite 在线替换更新现有库时保留目标文件原有 inode 与权限位。

## 2. 回归测试覆盖

- [`internal/store/backup_manage_test.go`](file:///Users/yeshugen/workspace/yunshu/internal/store/backup_manage_test.go)：
  - `TestRestoreFromSnapshotFilePreRestoreDirAndRejections`：覆盖桌面 `s.Restore` 先建 `<db>.pre-restore/` 目录、随后在活连接打开下执行 `RestoreFromSnapshotFile`、再由桌面 `s.Restore` 恢复，以及损坏快照拒收不改写活库。
  - `TestRestoreFromSnapshotFileFailsIfPreRestoreIsRegularFile`：确认 `<db>.pre-restore` 为普通文件时安全拒收。
- [`cmd/yunshu/backup_test.go`](file:///Users/yeshugen/workspace/yunshu/cmd/yunshu/backup_test.go)：
  - `TestCLIBackupRestoreLiveOpenStoreAndPreRestoreDir`：保持桌面 `*store.Store` 活句柄打开并先产生桌面恢复目录后，执行 CLI `backup restore --yes --json`，验证未关闭的活连接立即读到恢复后数据、`<db>.pre-restore` 为目录、`store.ListBackups` 可识别双端检查点且后续桌面恢复仍正常。
  - `TestCLIBackupRestoreRejectsWrongMnemonicAndTamperedChunk`：验证错误助记词与篡改加密分片均干净失败且不污染活库。

## 3. 实测验证输出

```text
$ (cd internal && go build ./... && go vet ./... && GOOS=windows go vet ./... && go test -race -v ./store/... -run 'TestRestoreFromSnapshotFile|TestListBackups')
=== RUN   TestListBackupsVerifyDetailedAndRestore ... PASS (0.91s)
=== RUN   TestRestoreFromSnapshotFilePreRestoreDirAndRejections ... PASS (1.23s)
=== RUN   TestRestoreFromSnapshotFileFailsIfPreRestoreIsRegularFile ... PASS (0.51s)
ok  	yunshu/internal/store	(4.938s uncached)

$ (cd cmd/yunshu && go build ./... && go vet ./... && GOOS=windows go vet ./... && go test -race -v ./... -run TestCLIBackupRestore)
=== RUN   TestCLIBackupRestoreLiveOpenStoreAndPreRestoreDir ... PASS (1.81s)
=== RUN   TestCLIBackupRestoreRejectsWrongMnemonicAndTamperedChunk ... PASS (0.86s)
PASS
ok  	yunshu/cmd/yunshu	4.202s

$ ./tools/gate/run.sh --only go,contracts
[OK] go (4143 ms) 6/6 模块 build+vet+test 通过
[OK] contracts (1635 ms) 8/8 契约通过
gate OK (5781 ms) · .gate/report.json
```
