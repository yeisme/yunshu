# Windows CI 兼容性修复（2026-11-30）

## 1. 背景

仓库公开并触发 PR #1 GitHub Actions `CI` 后，`fe`、`contracts`、`audits`、Linux 全部 6 个 `go` 模块及 `windows-go (server)` 均已通过；仅 `windows-go` 下其余 5 个模块因 Windows 路径、换行符与可执行文件扩展名差异失败。

## 2. 根因与修复

1. **SQLite `file:` URI 盘符解析错误（`invalid uri authority: C:`）**
   - `internal/store/store.go`（`sqliteFileURI`）与 `server/internal/store/store.go`（`Open`）此前直接将 `filepath.ToSlash(path)` 传入 `url.URL{Scheme: "file", Path: ...}`，导致 Windows 绝对路径 `C:/...` 被序列化为 `file://C:/...`（把 `C:` 解析为 URI authority）。
   - 修复：若 `filepath.ToSlash(path)` 不以 `/` 开头，先补前导 `/`，生成标准的 `file:///C:/...`。同时在 `internal/store/normalize_test.go` 统一改用 `sqliteFileURI`，并在 `internal/store/store_test.go` 新增 `TestSqliteFileURI` 单测覆盖 POSIX 与 Windows 盘符路径。

2. **目录句柄 `Sync()` 在 Windows 下报错（`Access is denied.`）**
   - `internal/store/backup.go` 中 `syncDir(path)` 对 `os.Open(dir)` 调用 `f.Sync()`；Windows 不支持对目录句柄执行 `FlushFileBuffers`。
   - 修复：在 `runtime.GOOS == "windows"` 时直接返回 `nil`。

3. **嵌入式 SQL 与 Markdown 规范在 Windows 下的 CRLF 兼容**
   - `internal/store/migrate_v3.go`（`v3LedgerDDL`）按字面 `\n` 匹配 `//go:embed schema.sql`；
   - `cmd/yunshu/spec_sync_test.go`（`commandGroups`）与 `cmd/yunshu-mcp/spec_sync_test.go`（`specToolCatalog`）按 `\n` 解析 `spec/agent-api.md`。
   - 修复：在匹配和正则切分前先执行 `strings.ReplaceAll(..., "\r\n", "\n")`。

4. **Windows NTFS 非法文件名**
   - `app/parity_test.go`（`TestNativeCSVSummaryUsesCommittedRowsNotExistingQueue`）使用的测试文件名 `"name,with\nnewline.csv"` 含换行符，在 NTFS 上非法。
   - 修复：在 `runtime.GOOS == "windows"` 时改用 `"name,with space.csv"`。

5. **测试子进程编译产物缺少 `.exe` 后缀**
   - `app/shared_db_test.go`、`app/parity_test.go`、`cmd/yunshu/main_test.go`、`cmd/yunshu-mcp/server_test.go`、`cmd/yunshu-mcp/c_level_test.go`、`internal/syncclient/syncclient_test.go`、`web/internal/syncclient/e2e/syncclient_e2e_test.go` 中调用 `go build -o <bin>` 时未加 `.exe` 扩展名，Windows 下 `exec.Command` 查找失败。
   - 修复：当 `runtime.GOOS == "windows"` 时统一追加 `".exe"`。

6. **Windows 8.3 短路径导致文件身份字符串比较失败**
   - `internal/store/store_test.go` 中 `TestStoreUsesMyGoUserData` 此前直接比对 SQLite `PRAGMA database_list` 返回路径与 `filepath.EvalSymlinks(dir)` 字符串是否相等；Windows Runner 上 `TEMP` 含 8.3 短名 `RUNNER~1` 而长路径为 `runneradmin`。
   - 修复：改用 `os.Stat` 与 `os.SameFile` 校验二者指向同一物理文件。

## 3. 验证记录

- `internal/store`：`go test ./store -v -run TestSqliteFileURI` 通过；
- `windows/amd64` 交叉验证：6 个 Go 模块均通过 `GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./... && go vet ./... && go test -exec=true ./...`；
- 本地完整门禁：`./tools/gate/pr-open.sh T-yunshu-fix-windows-ci --local`（`fe`、`6/6 go`、`5/5 audits`、`8/8 contracts`）全部通过。
