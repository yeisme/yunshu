# W4-5 + W4-8：平台一致性、日志时间戳、go.mod 与绑定平价契约（2026-11-29）

分支 `wt/sec-platform-parity`，基线 `616736d`。覆盖任务卡 W4-5（D3、D5、D9）和 W4-8（`binding-parity` 契约、`timezone` 白名单收紧）。问题编号见 `docs/architecture-product-roadmap-claude-2026-11-29.md` §3.4、§3.5。

## 结论

- **D3**：每个平台都会恢复已保存的设备名，不再只认 macOS 默认名。显式配置的自定义名保留。
- **D5**：`obs.Manager.RecordExternal` 保留调用方传入的 `Timestamp`。环形缓冲、stderr 和磁盘 JSONL 三个出口记录同一时刻。
- **D9**：`golang.org/x/sys` 改为 `internal/go.mod` 的直接依赖，`go mod tidy -diff` 无输出。
- **新契约 `binding-parity`**：`contracts` 段从 7/7 变为 **8/8 契约通过**。
- **`timezone` 白名单**：删掉 1 条失效条目（20 → 19）。今后任何未命中的条目都会让门禁失败。
- `internal/` 的非测试代码没有新增 `time.Now` 或 `time.Local`。

## D3 设备名恢复（`internal/syncclient/client.go`）

`hydrateState` 原来只在当前名等于 `"MacBook · 云枢"` 时才恢复 `sync_state.device_name`。现在改为：

```go
if devName != "" && isPlaceholderDeviceName(c.deviceName) {
	c.deviceName = devName
}
```

`isPlaceholderDeviceName` 把以下名字视为占位名：

- 空串；
- 本平台的 `defaultDeviceName()`；
- 三个平台的默认名（`custody_darwin.go`、`custody_windows.go`、`custody_other.go`）。

三个平台的默认名都列出，所以这条规则与 GOOS 无关。本平台的 `defaultDeviceName()` 也单独比较，这样即使字面量过期，本平台的判断仍然正确。

| 已保存的名字 | 配置的 `DeviceName` | `Login(…, "")` 发送 |
| --- | --- | --- |
| 自定义名 | 空（生产调用方都不传） | 已保存的名字 |
| 自定义名 | 任一平台的默认名 | 已保存的名字 |
| 自定义名 | 自定义名 | 配置的名字 |
| 空 | 任一平台的默认名 | 配置的默认名 |
| 另一平台的默认名 | 本平台的默认名 | 已保存的名字 |

最后一行刻意沿用 HEAD 在 macOS 上的行为。服务端对已存在的 `device_id` 只更新 `last_seen_at`（`server/internal/auth/auth.go:403-417`），设备名在首次注册时就固定了。已保存的名字和已保存的 `device_id` 属于同一个设备身份。数据库换平台后继续沿用这个名字，本地记录才和服务端一致。

测试 `TestRestartRestoresSavedDeviceNameOverAnyPlatformDefault` 有 7 个子测试：

- 黑盒验证：先写入 `sync_state.device_name`，再新建客户端模拟重启，用 `httptest` 捕获 `/v1/auth/login` 请求中的 `device_name`。
- Windows 和 Other 的默认名由 `go/parser` 从各 `custody_*.go` 的 `defaultDeviceName()` 读出，因此任何主机都能覆盖这两个平台。如果有人改了默认名却没改 `client.go`，这个测试会失败。
- 「配置为空」子测试走真实的 `defaultDeviceName()`。本地是 darwin，CI 里是 ubuntu（Other）和 windows-go（Windows）。

另外，`syncclient` 的 `Login` 和 `RegisterAndLogin` 目前没有生产调用方。前端通过 `web/src/lib/auth-client.ts` 直连服务端。

## D5 `RecordExternal` 时间戳（`internal/obs/logger.go`）

`slog.Logger.Log` 在 slog 内部调用 `time.Now()` 作为记录时间，调用方的 `Timestamp` 在到达任何 handler 之前就被丢掉了。修复后分两种情况：

- **`Timestamp` 可按 RFC 3339 解析且不是零时间**：直接构造 `slog.NewRecord(at, …)`，先过 `Enabled`，再交给原来的 handler。三个出口都使用这个时刻。环形缓冲照常用 Asia/Shanghai 的 RFC3339Nano 呈现，所以 Shanghai 格式的输入会原样保留。
- **`Timestamp` 为空、无法解析或是零时间**：退回原来的 `Logger.Log`，记录的是写入时刻。零时间要单独处理：slog 内置 handler 会省略零时间，磁盘记录就会缺少 `time` 字段。

回退路径的时间仍由 slog 自己读取，本包没有新增墙钟读取。

生产效果：`desktop.LogClientEvent` 传入的是注入时钟（`internal/desktop/diagnostics.go:160-161`），这个时间现在会真正写进环形缓冲。已用 overlay 临时测试验证：旧的 `logger.go` 记下墙钟时间，修复后记下的是注入时钟。

测试 `TestRecordExternalKeepsCallerTimestamp` 覆盖：

- 过去的 Shanghai 时间戳在环形缓冲中逐字一致，stderr 和磁盘 JSON 的 `time` 是同一时刻；
- UTC 输入保留原时刻，以 +08:00 呈现；
- `""`、`"yesterday"` 和零时间都回退到写入时刻。

用 `-race -count=200` 连跑稳定通过。

## D9 `internal/go.mod`

执行 `(cd internal && go mod tidy)` 后，唯一的变化是 `golang.org/x/sys v0.49.0` 从 indirect 块移到直接依赖块（+1/−1），`go.sum` 不变。再跑 `go mod tidy -diff` 没有输出。`GOOS=windows go vet ./...` 通过。

## W4-8 `binding-parity` 契约（`tools/gate/contracts/binding-parity.mjs`）

**规则 1：四个包装文件逐字节相同。** 用 `Buffer.compare` 比较 `web/` 和 `app/` 下的 `app_bindings.go`、`sync_bindings.go`、`diagnostics.go`、`store_bindings.go`。诊断给出第一个差异所在的行，并附上两侧该行的原始内容。原始内容经 JSON 转义，CRLF、行尾空格和缺失的末尾换行都能看到。缺文件时单独报告。

**规则 2：`internal/desktop/*.go`（含 `_test.go`）不得有构建约束。**

- 文件头里的 `//go:build` 和 `// +build`（空格可省）都算。判定位置照搬 `go/build` 的 `parseFileHeader`：文件头在第一段非注释文本处结束，`/* */` 里的行不算。
- 文件名隐式约束也算：`_GOOS`、`_GOARCH`、`_GOOS_GOARCH`，后面可带 `_test`。列表取自 Go 1.27 的 `internal/syslist`。
- 和 `go/build` 一样，跟随符号链接，跳过以 `.` 或 `_` 开头的文件。
- 子目录是独立的包，不在本条范围内，平台代码可以放进带约束的子包。

验证：28 个边界用例中，涉及 `internal/desktop` 的 23 个逐一与 `go/build` 的 `Context.MatchFile` 对照，覆盖 windows/amd64、linux/amd64、linux/arm64、darwin/arm64、plan9/386 五个目标。契约标出的文件与 Go 判定为受约束的文件完全一致。

## `timezone` 白名单收紧（`tools/gate/contracts/go-source/timezone.go`）

- 在 `main`（6e0f2fa）上逐条核对了 20 条白名单。相对基线，`main` 在 `internal/` 和 `tools/gate/` 下没有改动。只有 `{"internal/app/app.go", "now", "return time.Now()"}` 未命中，因为 `9a97b84` 删掉了那行回退。该条目已删除，剩下的 19 条全部命中。
- 每个条目只豁免一处使用。以前用 map 存条目，重复条目会被悄悄合并。扫描结束后，没用上的条目会在它自己的声明行报错，门禁失败。
- 被豁免的那行即使只改了格式，也会同时报两条错：原地报 `time.Now`，白名单处报未命中。

## 反例输出

下面的文件修改都是临时的，脚本用 `trap` 保证复原。D3 和 D5 用 `go test -overlay` 换入基线版本文件，工作区不动。跑完后，`web/`、`app/` 和 `internal/desktop` 与 HEAD 一致，`client.go` 和 `timezone.go` 与备份逐字节一致。

```text
### D3：新测试 × 基线 client.go
--- FAIL: TestRestartRestoresSavedDeviceNameOverAnyPlatformDefault (0.04s)
    --- FAIL: TestRestartRestoresSavedDeviceNameOverAnyPlatformDefault/Windows_default (0.01s)
        syncclient_test.go:1281: saved "Study ThinkPad", configured "Windows · 云枢": Login sent device_name "Windows · 云枢", want "Study ThinkPad"
    --- FAIL: TestRestartRestoresSavedDeviceNameOverAnyPlatformDefault/Other_default (0.01s)
        syncclient_test.go:1281: saved "Study ThinkPad", configured "Other · 云枢": Login sent device_name "Other · 云枢", want "Study ThinkPad"
FAIL	yunshu/internal/syncclient

### D5：新测试 × 基线 logger.go
--- FAIL: TestRecordExternalKeepsCallerTimestamp (0.00s)
    obs_test.go:181: ring entries = [{Timestamp:2026-11-29T17:13:22.012946+08:00 Level:WARN Component:ui Event:render_failed Message:boom}], want one with Timestamp "2026-11-01T09:30:15.123456789+08:00"
FAIL	yunshu/internal/obs

### binding-parity：app/sync_bindings.go 的 logCall("Sync.PushPull") 改为 logCall("Sync.PushPull (native)")
$ node tools/gate/contracts/binding-parity.mjs
web/sync_bindings.go:24: [binding-parity] web/sync_bindings.go 与 app/sync_bindings.go 必须逐字节相同，第 24 行起出现差异（web "\tlogCall(\"Sync.PushPull\")\n"，app "\tlogCall(\"Sync.PushPull (native)\")\n"）；共享逻辑移入 internal/desktop，两个壳只保留相同的 logCall + 委托
[FAIL] binding-parity
exit=1

### binding-parity：在 internal/desktop/sync.go 开头加 //go:build !windows
$ node tools/gate/contracts/binding-parity.mjs
internal/desktop/sync.go:1: [binding-parity] internal/desktop 禁止构建约束（//go:build !windows）；它必须在每个平台完整编译，并由 windows-go CI 覆盖，平台代码移到带约束的包（参照 internal/syncclient/custody_*.go）
[FAIL] binding-parity
exit=1

### 两处同时改，经门禁
$ ./tools/gate/run.sh --only contracts
[FAIL] contracts (2297 ms) 7/8 契约通过
  [FAIL] binding-parity (4 ms)
web/sync_bindings.go:24: [binding-parity] …（同上）
internal/desktop/sync.go:1: [binding-parity] …（同上）
gate FAIL (2303 ms) · .gate/report.json
exit=1

### timezone：重新加回已删除的条目
$ node tools/gate/contracts/timezone.mjs
tools/gate/contracts/go-source/timezone.go:22: 白名单条目 {"internal/app/app.go", "now", "return time.Now()"} 未命中任何 time.Now；删除该条目，或在只改写了被豁免那一行时按新行文本更新它
[FAIL] timezone
exit=1

### timezone：同一条目写两遍（只有一处 time.Now）
tools/gate/contracts/go-source/timezone.go:25: 白名单条目 {"internal/syncclient/client.go", "New", "clock = time.Now"} 未命中任何 time.Now；删除该条目，或在只改写了被豁免那一行时按新行文本更新它
[FAIL] timezone
exit=1

### timezone：被豁免的 client.go:53 加行尾注释
internal/syncclient/client.go:53: 禁止直接使用 time.Now；请复用 App.now()/已注入时钟并用 model.Shanghai 计算业务日期
tools/gate/contracts/go-source/timezone.go:24: 白名单条目 {"internal/syncclient/client.go", "New", "clock = time.Now"} 未命中任何 time.Now；删除该条目，或在只改写了被豁免那一行时按新行文本更新它
[FAIL] timezone
exit=1

### 复原
4 个被临时改动的文件均与备份逐字节一致
[OK] binding-parity
[OK] timezone
```

基线版 `timezone.go` 遇到重新加回的失效条目时仍输出 `[OK]`，这正是本次要收紧的地方。

## 验证记录

环境：macOS arm64，Go 1.27.4，Node 26.13.1。所有命令都在 worktree 根目录运行。

```text
$ (cd internal && go build ./... && go vet ./... && go test -race ./syncclient/ ./obs/ ./desktop/)
ok  	yunshu/internal/syncclient	12.851s
ok  	yunshu/internal/obs	1.762s
ok  	yunshu/internal/desktop	5.723s
$ (cd internal && GOOS=windows go vet ./... && GOOS=windows go test -c -o /dev/null ./desktop/ ./syncclient/)   # exit 0
$ (cd internal && GOOS=linux go vet ./syncclient/ ./obs/ && GOOS=linux go test -c -o /dev/null ./syncclient/)   # exit 0（custody_other.go）
$ (cd internal && go mod tidy -diff)   # exit 0，无输出
$ node tools/gate/contracts/binding-parity.mjs && node tools/gate/contracts/timezone.mjs
[OK] binding-parity
[OK] timezone
$ ./tools/gate/run.sh --only go,contracts
[OK] go (13313 ms) 6/6 模块 build+vet+test 通过
[OK] contracts (1714 ms) 8/8 契约通过
gate OK (15033 ms) · .gate/report.json
```

完整门禁（含 fe、go、audits、contracts）在提交后由 `pr-open.sh … --local` 运行，结果写入 `.gate/pr.json`。

## 写域之外的后续

1. **W4-4 的写域要加上 `tools/gate/contracts/go-source/timezone.go`。** 任务卡写的是「删除 `app.go` 最后一处 `time.Now`，失效条目由 W4-8 清理」。本契约合入后，删掉 `clock:       time.Now,` 的同一个提交必须同时删除 `{"internal/app/app.go", "New", …}`，否则 `timezone` 失败。W4-9 如果把 `syncclient.New` 移出 `client.go`，也是同样的情况。
2. `docs/gate-contracts-2026-11-27.md` 和 `tools/gate/README.md` 仍写着「七条」，也没有记录 `binding-parity`。前者还列着已删除的 `app.go` `now` 条目，并说失效条目「可清理」，现在这已是强制要求。
3. `internal/desktop/diagnostics_test.go:41` 的注释（RecordExternal 会重新打时间戳）已经过时，现在可以直接断言 `Timestamp`。这属于 W4-7 的写域。
4. 所有契约脚本的单跑入口都用 `resolve(argv[1]) === fileURLToPath(import.meta.url)` 判断。经符号链接路径单跑时，脚本不输出任何内容，退出码为 0。门禁通过 `run.mjs` 直接调用 `check()`，不受影响。
5. `web/go.mod` 在基线上就不是 tidy 状态（`go mod tidy -diff` 退出 1），与本卡无关。
