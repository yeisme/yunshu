# 云枢验证门禁

在仓库根目录运行。PATH 需要包含 Node.js、Go（版本见各模块的 `go.mod`）和 Bun。首次检出后在 `web/` 运行 `bun install --frozen-lockfile`。审计脚本使用 Node.js 的内置 WebSocket，建议使用 Node.js 22 或更新版本。

| 命令 | 用途 |
| --- | --- |
| `./tools/gate/run.sh` | 合并前检查。并行检查五个核心 Go 模块（含 `server`）和前端，再跑九条契约与依赖本次 `web/dist` 的四个 CDP 审计。 |
| `./tools/gate/run.sh --fast` | 提交前检查。执行五模块的 `gofmt + go vet`、前端 `typecheck` 和九条 `contracts`，报告中将审计标记为 `skipped by --fast`。 |
| `./tools/gate/run.sh --only contracts` | 单独执行九条契约检查（含 `frontend-craft` 与全量 `web/src` `hex` 检查），无需前端构建。 |
| `./tools/gate/run.sh --only audits --dark` | 复用单个共享 Go Preview Server 并行运行四个暗色主题 CDP 审计；加 `--both-themes` 可顺序跑完亮+暗双主题共 8 项审计。 |
| `./tools/gate/run.sh --only go,fe` | 按逗号分隔的 section 名称运行指定检查。单独运行 `--only audits` 时需要已有 `web/dist/index.html`。可用 `--only fe,audits` 先重建。 |

任一 section 失败时退出 1，全部已执行的检查通过时退出 0。每次运行写入 `.gate/report.json`，报告包含 `startedAt`、`durationMs`、`ok` 和 `sections`。每段有 `name`、`ok`、`ms`、`detail`、`items`；跳过时 `ok` 为 `null`，失败时为 `false`。加 `--json` 可在 stdout 获取与报告文件一致的 JSON，诊断日志仍可从 stderr 读取。

## 新增 section

在 `tools/gate/sections/<name>.mjs` 增加文件。runner 自动加载选中的文件。文件名应与唯一标识 `name` 一致。一个最小示例如下。

```js
export const name = "example";
export const parallelGroup = 2;
export const needsBuild = false;

export async function run(ctx) {
  const { code, stdout, stderr, ms } = await ctx.run(["node", "--version"]);
  const ok = code === 0;
  return {
    ok,
    detail: ok ? "Node.js 可用" : "Node.js 检查失败",
    items: [{ name: "node", ok, ms, output: stdout + stderr }],
  };
}
```

- `parallelGroup` 按数值升序执行，同组调用通过 `Promise.all` 并行。前端构建在第 1 组。依赖 `web/dist` 的段设置 `needsBuild = true`，使用第 2 组或更晚；与构建组冲突时 runner 会延后依赖方。若本次选中了 `fe`，依赖段要求本次构建成功且生成 `web/dist/index.html`。
- `ctx` 提供绝对路径 `root`、解析后的 `args`（`fast`、`only`、`json`）、本次运行结束后会清理的 `tmpDir`、写入 stderr 的 `log(msg)` 和 `run(cmd, opts)`。命令支持参数数组或 shell 字符串，返回 `{ code, stdout, stderr, ms }`。可选 `cwd` 默认为仓库根目录，相对路径以仓库为基准。可选 `env` 合并到当前环境，`timeoutMs` 超时返回 124。
- section 返回 `{ ok, detail, items }`。用布尔值 `ok` 表示检查结果，`detail` 写单行摘要。可省略 `items`。填写细项时使用 `{ name, ok, ms, output }` 并保留失败输出。运行时日志使用 `ctx.log`，以便 stdout 保持可解析。
- 用 `--only <name>` 单独检查新段，再跑默认模式验证与其他段的编排。

## 契约检查

`sections/contracts.mjs` 在第 2 组并行执行 `contracts/` 下的九条检查（`money`、`visual`、`hex`、`ledger-delete`、`timezone`、`routes`、`spec-sync`、`binding-parity`、`frontend-craft`）。可从仓库根目录用 `node tools/gate/contracts/<name>.mjs` 单跑某条检查。基础契约背景见 [七条契约与验证记录](../../docs/gate-contracts-2026-11-27.md)。

## Git hooks

运行 `bash tools/gate/setup-hooks.sh`，可重复执行。它设置 `core.hooksPath=.githooks`，该配置由同一仓库的 linked worktree 共享。

- **pre-commit** 检查暂存区的文件路径、blob 大小和 Go 格式，再运行 `--fast`。拒绝 `web/build/`、`web/dist/`、`web/dist-pages/` 产物、本地编译二进制（`server/yunshud*`、`cmd/yunshu/yunshu*`、`cmd/yunshu-mcp/yunshu-mcp*`）、本地数据库/归档（`*.db*`、`*.sqlite*`、`*.ysarchive.zip`）、超过 5 MB（5,000,000 字节）的文件，以及凭据文件名（`.env*` 除 `.env.example`、`*.pem`、`*.key`、`id_rsa`、`id_ed25519`、`*.p12`、`*.pfx`）。
- **pre-push** 仅在任一推送目标是 `refs/heads/main` 时对当前工作树运行完整门禁。推送其他分支会提示并放行。

`git commit --no-verify` 和 `git push --no-verify` 可以绕过本地 hooks。门禁读取当前工作树，CI 应在干净的检出中对实际待合并的提交运行完整门禁，作为最后一道检查。

## macOS 和 Linux 的 Chrome

默认使用 macOS 的 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`。如果该文件不存在，会依次探测 `/usr/bin/google-chrome` 和 `/usr/bin/chromium`。自定义安装时可提前设置 `CHROME_BIN`，例如 `CHROME_BIN=/usr/bin/chromium ./tools/gate/run.sh`。缺少浏览器或单条审计超过 180 秒会使门禁失败。

## 门禁框架初次验证记录

在 macOS arm64 上使用 Node.js 26.13.1、Bun 1.4.5 和 Go 1.27.4 实跑。完整门禁退出 0，总耗时 101.131 秒。

```text
$ ./tools/gate/run.sh
[WARN] contracts: skipped: optional contracts.mjs is missing
[OK] fe (21202 ms) typecheck 通过，build:web 通过
[OK] go (24163 ms) 6/6 模块 build+vet+test 通过
[OK] audits (76961 ms) 4/4 CDP 审计通过
[SKIP] contracts (0 ms) skipped: optional contracts.mjs is missing
gate OK (101131 ms) · .gate/report.json
```

快速门禁退出 0，总耗时 1.301 秒。单段运行也退出 0，JSON 模式的 stdout 可直接解析，且内容与报告文件一致。

```text
$ ./tools/gate/run.sh --fast
[WARN] contracts: skipped: optional contracts.mjs is missing
[OK] fe (1299 ms) typecheck 通过
[OK] go (1050 ms) 6/6 模块 vet 通过
[SKIP] audits (0 ms) skipped by --fast
[SKIP] contracts (0 ms) skipped: optional contracts.mjs is missing
gate OK (1301 ms) · .gate/report.json

$ ./tools/gate/run.sh --only go
[OK] go (3504 ms) 6/6 模块 build+vet+test 通过
gate OK (3505 ms) · .gate/report.json

$ bash tools/gate/run.sh --only go --json 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin); print("JSON_OK", d.get("ok"))'
JSON_OK True
```

反例在隔离的本地检出中执行。加入一个必败测试后，门禁退出 1，终端与报告均指向 `internal`。以下为输出摘录。

```text
./tools/gate/run.sh --only go exit=1
[FAIL] go (25313 ms) 5/6 模块 build+vet+test 通过
  [FAIL] internal (22469 ms)
$ go test ./... (exit 1)
--- FAIL: TestGateProbe (0.00s)
    gate_probe_test.go:6: gate negative probe
gate FAIL (25315 ms) · .gate/report.json
GO_FAILURE_REPORT_OK
```

在 `web/src` 加入类型错误后，两条前端命令均执行并报错。

```text
./tools/gate/run.sh --only fe exit=1
[FAIL] fe (1435 ms) typecheck 失败，build:web 失败
  [FAIL] typecheck (863 ms)
$ bun run typecheck (exit 1)
src/gate_probe.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.
  [FAIL] build:web (573 ms)
$ bun run build:web (exit 1)
src/gate_probe.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.
gate FAIL (1437 ms) · .gate/report.json
FE_FAILURE_REPORT_OK
```

两次运行 setup 均成功。普通提交被拦截，同一暂存文件通过 `--no-verify` 在隔离检出中提交。

```text
$ bash tools/gate/setup-hooks.sh
core.hooksPath=.githooks
$ bash tools/gate/setup-hooks.sh
core.hooksPath=.githooks
$ git commit -m "test: gofmt hook probe"
pre-commit: staged Go source needs gofmt: internal/gate_gofmt_probe.go
git commit exit=1
$ git commit --no-verify -m "test: gofmt hook probe"
[wt/gate-core 99324cd] test: gofmt hook probe
 1 file changed, 3 insertions(+)
 create mode 100644 internal/gate_gofmt_probe.go
git commit --no-verify exit=0
```

另实测以下暂存区拦截均退出 1。大小检查时，工作区副本已改小，暂存 blob 仍为 5,000,001 字节。

```text
pre-commit: staged build artifact under web/build/: web/build/gate-probe.txt
pre-commit: staged credential filename: web/.env
pre-commit: staged file exceeds 5 MB (5000001 bytes): web/gate-probe-size.txt
```

验收脚本在当前 worktree 运行通过。以下为输出摘录。

```text
$ bash /tmp/chk-gate.sh "$PWD"
GATE_FILES_OK
$ bash /tmp/chk-gate-run.sh "$PWD"
--- full gate ---
exit=0 duration=85s
gate OK (85044 ms) · .gate/report.json
report ok= True sections= ['fe', 'go', 'audits', 'contracts']
GATE_RUN_OK
```
