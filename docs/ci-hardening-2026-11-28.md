# CI/CD 门禁与发布流水线加固（2026-11-28）

- **Task ID**: `T-yunshu-cicd-hardening`
- **Branch**: `wt/cicd-hardening`
- **Allowed Write Scope**: `.github/workflows/`、`tools/gate/`、`docs/ci-hardening-2026-11-28.md`

## 改动摘要

### 1. 前端门禁接入单元测试（`tools/gate/sections/fe.mjs`）
- `--fast` 模式保持仅运行 `["bun", "run", "typecheck"]`（item `typecheck`），确保 pre-commit 快速路径不变。
- 全量模式顺序执行三项检查：
  1. `typecheck`：`["bun", "run", "typecheck"]`
  2. `test`：`["bun", "test"]`（`web/package.json` 未定义 `test` script，直接调用 `bun test` 而非 `bun run test`）
  3. `build:web`：`["bun", "run", "build:web"]`
- `detail` 汇总所有子项状态（如 `typecheck 通过，test 通过，build:web 通过`），任一子项非零退出均使 `fe` section 与整体门禁失败退出。

### 2. CI 工作流加固（`.github/workflows/ci.yml`）
- **`go`（`ubuntu-latest` 矩阵）**：保留 `[web, internal, app, cmd/yunshu, cmd/yunshu-mcp, server]` 六模块，执行 `go build ./... && go vet ./... && go test -race ./...` 启用竞态检测。
- **`fe`（`ubuntu-latest`）**：顺序执行 `bun install --frozen-lockfile`、`bun run typecheck`、`bun test`、`bun run build:web`，并上传 `web-dist` artifact。
- **`audits`（`ubuntu-latest`）**：继续基于 `fe` 产出的 `web-dist` 安装 Chrome Stable 与 `fonts-noto-cjk` 并运行 `./tools/gate/run.sh --only audits`（单次重试兜底）。
- **新增 `contracts`（`ubuntu-latest`）**：安装 Go（`web/go.mod`）与 Node `26.13.1`，运行 `./tools/gate/run.sh --only contracts` 独立验证七条架构与规范契约。
- **新增 `windows-go`（`windows-latest` 矩阵）**：覆盖 `[internal, app, cmd/yunshu, cmd/yunshu-mcp, server]` 五个非桌面壳模块，使用 `pwsh` 执行 `go build ./... && go vet ./... && go test ./...`，覆盖 `spec/windows-support-v1.md` 后台、MCP 与 CLI 的跨平台编译与单测保障。
- **重构终态 `gate` job**：保留精确名称 `gate` 与 `if: ${{ !cancelled() }}` 以兼容 `main` 分支保护，将 `needs` 扩展为 `[go, fe, audits, contracts, windows-go]`。不再重复 checkout 或重新下载 Chrome 耗时重跑整套 10 分钟门禁，而是通过 `env:` 校验 5 个上游 job 均为 `success` 并写入 `$GITHUB_STEP_SUMMARY` 汇总表；任一上游非 `success` 即显式失败退出 `1`。

### 3. macOS 打包与 Tag 自动发版（`.github/workflows/package.yml`）
- 顶层保持最小权限 `permissions: contents: read`，仅在 `package` job 上声明 `permissions: contents: write`。
- 在 `Verify and stage the app and DMG` 中使用相对文件名在 `$RUNNER_TEMP/yunshu-macos` 下生成 `SHA256SUMS.txt`（`shasum -a 256 "云枢.app.zip" "$dmg_name" > SHA256SUMS.txt`）并就地执行 `shasum -a 256 -c SHA256SUMS.txt` 自检；`actions/upload-artifact@v7` 会一并上传包体与 `SHA256SUMS.txt`。
- 新增 `if: startsWith(github.ref, 'refs/tags/v')` 的 `Publish GitHub Release for version tag` 步骤，通过 `GH_TOKEN: ${{ github.token }}` 调用 `gh release create "$GITHUB_REF_NAME" "$RUNNER_TEMP/yunshu-macos"/* --generate-notes --verify-tag` 自动发布 Release 并附带包体与 `SHA256SUMS.txt`。

---

## 本地验证与正/反例证据

### 1. YAML 语法与结构断言（Ruby + Python PyYAML）
使用 Ruby 2.6 (`YAML.load_file`) 与 Python 3.14 (`yaml.safe_load`) 同时校验 `.github/workflows/ci.yml` 与 `.github/workflows/package.yml`：

```text
=== 1. Ruby YAML check ===
RUBY_YAML_OK
=== 2. Python PyYAML check ===
PYTHON_YAML_OK
```

断言覆盖：`ci.yml` job 顺序 `[go, fe, audits, contracts, windows-go, gate]`、`gate.name == "gate"`、`gate.needs` 完整五项、`windows-go` 五模块矩阵；`package.yml` 顶层 `contents: read`、job 级 `contents: write` 及 tag 发布条件表达式。

### 2. 正例门禁实跑
1. 快速门禁 `./tools/gate/run.sh --fast`（`fe` 仅运行 `typecheck`）：
```text
[OK] fe (1649 ms) typecheck 通过
[OK] go (1357 ms) 6/6 模块 vet 通过
[OK] contracts (1516 ms) 7/7 契约通过
[SKIP] audits (0 ms) skipped by --fast
gate OK (3169 ms) · .gate/report.json
FAST_FE: True typecheck 通过 ['typecheck']
```

2. 前端全量门禁 `./tools/gate/run.sh --only fe`（确认包含 `bun test` 41 pass 且退出 0）：
```text
[OK] fe (2916 ms) typecheck 通过，test 通过，build:web 通过
gate OK (2917 ms) · .gate/report.json
FULL_FE: True typecheck 通过，test 通过，build:web 通过 [('typecheck', True, 602), ('test', True, 183), ('build:web', True, 2130)]
--- bun test output ---
$ bun test (exit 0)
bun test v1.4.5 (a7733435c)
...
 41 pass
 0 fail
 230 expect() calls
Ran 41 tests across 9 files. [177.00ms]
```

3. 契约门禁 `./tools/gate/run.sh --only contracts`：
```text
[OK] contracts (1554 ms) 7/7 契约通过
gate OK (1558 ms) · .gate/report.json
```

### 3. 反例阻断证据（临时失败用例）
在 `web/src/__gate_neg_probe__.test.ts` 写入仅含 `expect(1).toBe(2)` 的合法 TypeScript 测试（确保 `typecheck` 与 `build:web` 通过，仅 `bun test` 失败），通过 `trap` 保证命令退出后立即删除临时文件。执行 `./tools/gate/run.sh --only fe` 结果如下：

```text
[FAIL] fe (1621 ms) typecheck 通过，test 失败，build:web 通过
  [FAIL] test (109 ms)
$ bun test (exit 1)
bun test v1.4.5 (a7733435c)

src/__gate_neg_probe__.test.ts:
1 | import { describe, expect, test } from "bun:test";
2 | 
3 | describe("gate negative probe", () => {
4 |   test("intentionally fails to verify fe gate blocks pipeline", () => {
5 |     expect(1).toBe(2);
                  ^
error: expect(received).toBe(expected)

Expected: 2
Received: 1

      at <anonymous> (/Users/yeshugen/.herdr/worktrees/yunshu/wt-cicd-hardening/web/src/__gate_neg_probe__.test.ts:5:15)
(fail) gate negative probe > intentionally fails to verify fe gate blocks pipeline [0.10ms]
...
1 tests failed:
(fail) gate negative probe > intentionally fails to verify fe gate blocks pipeline [0.10ms]

 41 pass
 1 fail
 231 expect() calls
Ran 42 tests across 10 files. [102.00ms]
gate FAIL (1622 ms) · .gate/report.json
NEG_PROBE_EXIT=1
NEG_REPORT: False False typecheck 通过，test 失败，build:web 通过 [('typecheck', True), ('test', False), ('build:web', True)]
```

清理临时文件 `web/src/__gate_neg_probe__.test.ts` 后复跑 `./tools/gate/run.sh --only fe` 恢复退出 0：

```text
[OK] fe (1564 ms) typecheck 通过，test 通过，build:web 通过
gate OK (1565 ms) · .gate/report.json
```

---

## 诚实验证边界
- 本地 macOS arm64 已实跑 YAML 语法/结构解析、前端全量/快速门禁（含 `bun test` 正反例）、Go `-race`（`cmd/yunshu`）、契约检查及 `pr-open.sh` 全量门禁。
- GitHub Actions 托管环境中的 `windows-latest` 矩阵（`windows-go`）及 `macos-latest` tag 触发 `gh release create` 步骤已完成语法与权限/条件静态校验，实际云端 runner 执行将在 PR 与版本 tag 推送到 GitHub 后触发验证。
