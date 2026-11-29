# Wave 4 — CI Windows 矩阵、`gofmt` 全模块门禁与演示测试隔离（`W4-6`）

- 分支：`wt/cicd-windows-web`
- 作用域：`.github/workflows/ci.yml`、`tools/gate/sections/go.mjs`、`app/parity_test.go`、`cmd/yunshu-mcp/spec_sync_test.go`、`cmd/yunshu-mcp/tools.go`、`server/internal/auth/auth.go`、`docs/w4-cicd-hardening-2026-11-29.md`

## 1. 交付内容

1. **Windows CI 矩阵补全 `web` 模块**（[`.github/workflows/ci.yml`](file:///Users/yeshugen/workspace/yunshu/.github/workflows/ci.yml)）：
   - 将 `windows-go` 作业的 `matrix.module` 扩展为 `[internal, web, app, cmd/yunshu, cmd/yunshu-mcp, server]`。
   - 已核实 `web/` 仅通过 `//go:embed mock/plan.json` 嵌入仓库内静态测试数据，无 `web/dist` 构建前置依赖，可在干净检出上直接执行 Windows `go build`/`go vet`/`go test`。
2. **`gofmt -l` 全模块强制门禁**（[`tools/gate/sections/go.mjs`](file:///Users/yeshugen/workspace/yunshu/tools/gate/sections/go.mjs)）：
   - 仅对遗留的 3 个非 `internal` 文件执行纯格式化（`cmd/yunshu-mcp/spec_sync_test.go`、`cmd/yunshu-mcp/tools.go`、`server/internal/auth/auth.go`），零语义改动。
   - 在 `go.mjs` 中为 6 个 Go 模块统一前置执行 `gofmt -l .`（忽略 `node_modules/`），任何未格式化 Go 文件均直接阻断 `--only go`（含 `--fast`）并输出具体文件列表。
3. **`TestNativeWebDemoParity` 宿主账本路径隔离**（[`app/parity_test.go`](file:///Users/yeshugen/workspace/yunshu/app/parity_test.go)）：
   - 在 `TestNativeWebDemoParity` 中于 `buildForDataset` 之后、`localToday` 打开存储之前调用 `isolatedLedgerPath(t, root)`，使 `go test ./app` 再也不会触碰或意外升级宿主用户的 `~/Library/Application Support/Yunshu/yunshu.db`（确保后续 `W5-1` `schemaVersion = 8` 演进互不污染）。

## 2. 实测验证输出

```text
$ (cd web && GOOS=windows go build ./... && GOOS=windows go vet ./... && GOOS=windows go test -c -o /dev/null ./...)
WEB_WINDOWS_CHECK_OK

$ (cd app && go test -race -v -run TestNativeWebDemoParity ./...)
=== RUN   TestNativeWebDemoParity
    parity_test.go:232: DEMO_PARITY_EQUAL mtd=752471 mtd_entries=39 pending=25 all_entries=477
--- PASS: TestNativeWebDemoParity (2.39s)
PASS
ok  	yunshu/app	3.939s

$ ./tools/gate/run.sh --only go,contracts
[OK] go (7790 ms) 6/6 模块 gofmt+build+vet+test 通过
[OK] contracts (2171 ms) 8/8 契约通过
gate OK (9966 ms) · .gate/report.json
```
