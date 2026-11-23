# Native / WebView 演示数据一致性回归（2026-11-23）

## 切换方式

native 使用环境变量 `YUNSHU_DATASET`：

```sh
YUNSHU_DATASET=demo go run ./app
YUNSHU_DATASET=real  go run ./app
```

不设置时显式默认为 `demo`。`app/today_service.go` 的 `newLocalToday()` 只接受 `demo` / `real`，其它值直接报错；`demo` 使用共享层 `ledger.Demo()` 的固定生成数据，`real` 使用 `internal/store` 的 SQLite。

native 窗口标题行显示数据集：

- demo：`演示数据 · 非真实`（warning 色）
- real：`真实数据`

因此 demo 状态不是只写日志，用户在 native 今日页窗口内可以直接看到披露标记。

## 共享实现

native 的 `localToday.query()` 在 demo 模式调用：

```go
ledger.TodayEnvelope(ledger.ReaderFunc(func(time.Time) (*ledger.Dataset, error) {
    return demoDataset, nil
}), demoDataset.AsOf())
```

web binding 和 native 都走 `internal/ledger.TodayEnvelope`，没有复制汇总逻辑。demo 查询固定使用 `Demo().AsOf()`，避免 native 刷新时钟和 WebView 快照的 as-of 不一致。

CSV 导入始终通过 `store.OpenStore` 写 SQLite。demo 查询从不可变的 `demoDataset` 读取，所以导入不会修改生成数据。

## Parity 结果

`app/parity_test.go` 现在包含三类端到端测试：

1. `TestNativeWebTodayParity`：真实 SQLite fixture，覆盖 empty / complete / partial / error，并逐字段比较 native envelope 与独立构建的 web binding。
2. `TestNativeWebDemoParity`：把 web binding 临时复制到测试目录，分别编译 `demo` 默认版本；逐字段比较完整 envelope（排除每次读取独立生成的 `request_id`），并断言关键事实。
3. `TestDemoImportDoesNotPolluteGeneratedDataset`：demo 模式导入 CSV 后，demo payload 和 477 笔生成流水保持不变；同一份 CSV 在 real SQLite 路径可见。

Demo parity 的关键断言和实测输出：

```text
DEMO_PARITY_EQUAL mtd=752471 mtd_entries=39 pending=25 all_entries=477
```

对应展示值：

- MTD：`¥7,524.71`
- 本月确认支出笔数：39
- pending：25
- 全部 demo entries：477
- demo merchant / month：44 / 12（由共享 `ledger.Demo()` 保持）

逐字段比较包含 envelope 的 `state`、`data`、`as_of`、`timezone`、`data_scope`、`coverage`、`formula`、`refs`、`warnings`、`error`；`request_id` 只断言两次读取独立，不要求相等。

真实数据回归仍保留并通过：

```text
PARITY_EQUAL state=empty mtd=null mtd_count=0 pending=0 covered_days=0 gaps=0 daily_points=0
PARITY_EQUAL state=complete mtd=¥0.00 mtd_count=0 pending=18 covered_days=17 gaps=0 daily_points=30
PARITY_EQUAL state=partial mtd=¥1,246.89 mtd_count=16 pending=1 covered_days=17 gaps=2 daily_points=30
PARITY_EQUAL state=error mtd=null mtd_count=0 pending=0 covered_days=0 gaps=0 daily_points=0
PARITY_SAME_SQLITE_FILE_OK fixture=testdata/e2e/tencent.csv native_imported=18 web_binding=LedgerEnvelope.Today
```

## 导入污染验证

测试命令：

```sh
cd app
CGO_ENABLED=0 go test ./... -run TestDemoImportDoesNotPolluteGeneratedDataset -v
```

关键输出：

```text
DEMO_IMPORT_ISOLATED demo_entries=477 real_imported=1 real_mtd=1234
```

含义：演示模式导入确实写入真实 SQLite（`real_mtd=1234`，即 ¥12.34），但 demo 仍是同一份只读生成数据，entries 仍为 477，查询前后 payload 不变。切到 `YUNSHU_DATASET=real` 可看到导入账；切回 `YUNSHU_DATASET=demo` 看不到它。

## 窗口级验证

通过以下方式启动 native：

```sh
YUNSHU_DATASET=demo YUNSHU_NATIVE_WINDOW_LOG=1 go run ./app
```

`YUNSHU_NATIVE_WINDOW_LOG=1` 会输出窗口 shown 和 native 页面结构摘要；摘要包含 demo 的 MTD、笔数、覆盖、pending 以及 `import_button=CSV`。窗口内标题行同时显示 `演示数据 · 非真实`。关闭窗口后进程退出。

无图形环境时可以用同一生产 provider 的 headless 证据验证：

```sh
YUNSHU_DATASET=demo go run ./app today 2026-11-30T23:59:00+08:00
```

输出的 envelope 与上面的 `DEMO_PARITY_EQUAL` 一致。
