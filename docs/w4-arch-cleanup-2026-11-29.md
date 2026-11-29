# Wave 4 收口：MCP 时钟注入（`W4-4`）、双单体机械拆分（`W4-9`）与 `gofmt` 清理（`D8`）

- 分支：`wt/arch-wave4-finish`
- 作用域：`cmd/yunshu-mcp/main.go`、`internal/app/app.go`、`internal/app/app_test.go`、`internal/app/{domain_queries,query_*,reports*}.go`、`internal/app/goal.go`、`internal/syncclient/{client,session,transport,outbox,pull,remote_apply,status}.go`、`tools/gate/contracts/go-source/timezone.go`、`docs/w4-arch-cleanup-2026-11-29.md`

## 1. `W4-4`：消除 `internal/app/app.go` 最后一处 `time.Now`

- **MCP 显式注入时钟**（[`cmd/yunshu-mcp/main.go`](file:///Users/yeshugen/workspace/yunshu/cmd/yunshu-mcp/main.go)）：两处 `app.New(...)` 调用（临时确认令牌签发与常驻 MCP Server 实例化）均改为显式传入 `app.WithClock(time.Now)`。
- **去除 `app.New` 隐式墙钟回退**（[`internal/app/app.go`](file:///Users/yeshugen/workspace/yunshu/internal/app/app.go)）：移除 `New` 中的 `clock: time.Now,`；`now()` 在未注入时钟时显式 panic，保证无时钟读路径（如 `app.New(nil).GetEntry`、`cmd/yunshu-mcp/c_level_test.go` 的只读审计查询）仍可安全执行，而任何依赖业务时钟的写操作在未传 `app.WithClock` 时立刻暴露问题（[`internal/app/app_test.go`](file:///Users/yeshugen/workspace/yunshu/internal/app/app_test.go) 新增 `TestAppRequiresExplicitClockOnClockDependentCalls`）。
- **清理门禁白名单**（[`tools/gate/contracts/go-source/timezone.go`](file:///Users/yeshugen/workspace/yunshu/tools/gate/contracts/go-source/timezone.go)）：删除失效的 `{"internal/app/app.go", "New", "clock:       time.Now,"}` 豁免项，满足 `contracts/timezone` 对未命中白名单条目的零容忍校验。

## 2. `W4-9` + `D8`：机械拆分对比与 `gofmt`

| 文件组 | 拆分前（行） | 拆分后（行） | 说明 |
|---|---:|---:|---|
| `internal/syncclient/client.go` | 1,674 | 1,752（7 个文件，最大 385） | `client.go`（320）、`session.go`（224）、`transport.go`（111）、`outbox.go`（327）、`pull.go`（128）、`remote_apply.go`（385）、`status.go`（257）；`New`/`flushOutboxLocked`/`clearStaleOutboxLocked` 保留于 `client.go` 以匹配路径白名单契约 |
| `internal/app/domain_queries.go` | 1,548 | 1,637（8 个文件，最大 367） | `domain_queries.go`（87，保留 `DefaultPageSize`/`MaxPageSize` 常量组与路径锚定的 `ReportSnapshot`）、`query_common.go`（215）、`query_entries.go`（283）、`query_subscriptions.go`（190）、`query_audit.go`（173）、`reports.go`（102）、`reports_ledger.go`（367）、`reports_holdings.go`（220） |
| `D8` 格式债务 | `internal/` 2 个未格式化文件 | 0 个（`gofmt -l internal/` 为空） | 对 `internal/app/goal.go`、`domain_queries.go` 及全部新建/修改 Go 文件执行 `gofmt -w` |

## 3. 实测验证输出

```text
$ (cd internal && go doc -all ./syncclient | diff -u /tmp/w4fin/baseline/godoc-head/syncclient.darwin.all.txt -)
# 无输出（SYNC_GODOC_IDENTICAL）

$ (cd internal && go doc -all ./app | diff -u /tmp/w4fin/baseline/godoc-head/app.darwin.all.txt -)
# 无输出（APP_GODOC_IDENTICAL）

$ test -z "$(gofmt -l internal/)" && echo "GOFMT_INTERNAL_EMPTY"
GOFMT_INTERNAL_EMPTY

$ (cd internal && go build ./... && go vet ./... && GOOS=windows go vet ./... && go test -race -count=1 ./app/... ./syncclient/...)
ok  	yunshu/internal/app	15.735s
ok  	yunshu/internal/syncclient	13.940s

$ ./tools/gate/run.sh --only go,contracts
[OK] go (20512 ms) 6/6 模块 build+vet+test 通过
[OK] contracts (2148 ms) 8/8 契约通过
gate OK (22665 ms) · .gate/report.json
```
