# 云枢七条契约门禁

`tools/gate/sections/contracts.mjs` 在第 2 组并行执行七条检查，无需 `web/dist`。完整门禁、`--fast` 和 `--only contracts` 都执行同一组检查，退出 1 表示至少一条未通过。`.gate/report.json` 中的 `items` 保留每条检查的状态、耗时和诊断。检查只使用现有 Node.js 和 Go 工具链。

从仓库根目录运行 `node tools/gate/contracts/<检查名>.mjs` 可以单独检查对应规则。

| 检查名 | 检查原理 | 实现与依据 |
| --- | --- | --- |
| `money` | Go 标准库 AST 扫描六模块的生产源码。从字段名和 JSON tag 识别金额字段，要求 `int64`、可空时 `*int64`、Go 名称带 `Minor` 后缀、已有 JSON 名称用 `*_minor`。对 Money/Amount 命名类型额外检查浮点，包括包内别名。前端扫 `.ts/.tsx` 的常用金额格式化调用和 `MoneyCell.minor`、`DeltaBadge.deltaMinor`，对可静态求值的入参用 `Number.isSafeInteger` 断言，并检查前端 JSON 快照中的 `*_minor` 值。 | `contracts/money.mjs`、`contracts/go-source/money.go`、`contracts/money-frontend.mjs` · `spec/money-and-currency.md` |
| `visual` | 扫 `web/src/**/*.tsx` 的 Tailwind 渐变工具类、CSS 渐变函数、`from-`/`via-`/`to-` 色标、含 glow 的阴影，以及 JSX 文本和字符串中的 emoji 图标。识别数值 HTML 实体与 Unicode 转义。 | `contracts/visual.mjs` · `spec/UI-BEAUTY-V1.md` §A.3 |
| `hex` | 扫 `web/src/components/**/*.tsx`，拦截三、六位 hex 及四、八位 alpha 写法，提示改用 `web/src/style.css` 的语义 token。 | `contracts/hex.mjs` · `spec/UI-BEAUTY-V1.md` |
| `ledger-delete` | 扫 `internal/` 生产 Go 字符串及 SQL 文件。跳过注释，识别换行、大小写、SQL 注释间隔和 Go 直接拼接字面量中的 `DELETE FROM`。测试文件含故意调用删除、断言数据库拒绝的用例。 | `contracts/ledger-delete.mjs` · `spec/domain-model.md` |
| `timezone` | 扫 `internal/` 生产 Go AST，识别导入别名下的 `time.Now`（包括直接引用时钟函数）和 `time.Local`，校验 `internal/model/model.go` 的共享时区。业务代码可沿用 `(*App).now()` 或所在服务已注入的时钟，并用 `model.Shanghai` 派生业务日期。 | `contracts/timezone.mjs`、`contracts/go-source/timezone.go` · `spec/time-and-timezone.md` |
| `routes` | 在 `app/` 精确执行一次 `TestPageSetMatchesWebview`，对齐 `model.Routes` 和 `web/src/App.tsx` 的集合、数量和标签。 | `contracts/routes.mjs`、`app/page_set_test.go` · `spec/native-webview-contract.md` |
| `spec-sync` | 精确执行 `TestSpecToolCatalogMatchesCode` 和 `TestSpecCLICommandTreeMatchesCode`。MCP 比工具名与权限等级，CLI 比一级命令组。三项 Go 对账测试均使用 `-count=1` 并要求目标测试自身发出通过事件。 | `contracts/spec-sync.mjs`、`cmd/yunshu-mcp/spec_sync_test.go`、`cmd/yunshu/spec_sync_test.go` · `spec/agent-api.md` |

表中的 `contracts/` 均相对于 `tools/gate/`。

## 白名单

代码中的白名单绑定到具体字段、源码片段或 SQL 语句，每个匹配最多豁免一次。原代码删改后可清理对应条目。

### 金额

- `internal/store/import.go` 的 `ImportMapping.Amount` 是 CSV 列名。金额值另由 decimal parser 解析。
- MCP 的 `ledgerDraftArgs.AmountMinor`、`subscriptionsDraftChangeArgs.PriceMinor`、`amortizationSliceArg.AmountMinor/RemainderMinor`、`observedPositionArg.MarketValueMinor` 使用已有的 `strictInt64`。包装类型内部保存 `int64`，区分缺值与真实零，并拒绝非整数字面量和溢出。
- `GoalWriteRequest.ClearTargetAmount`、`SubscriptionWriteRequest.ClearPriceMinor`、`VentureWriteRequest.ClearRevenueTarget` 和三个交易哈希输入中同名的 `bool` 表示显式清除字段。
- `Dataset.incomeBasis`、`Profile.IncomeBasis/ExpenseBasis` 是文案。认证 `Service.bcryptCost` 是 bcrypt 工作量参数。
- `TodayPayload.Budget`、`TodayData.Budget`，以及 `BalancePayload`、`BalanceSheetScreen` 和 `planFixture` 各自的 `NetWorthSeries/NetWorthChange` 是聚合容器，其字段仍逐个检查。
- `merchantAcc.amount`、`entrySpec.minor`、`shockBaseline.income`、`reviewSnapshot.Minor` 已使用 `int64`，保留现有内部命名。`VenturePnLSummary.TotalRevenue/TotalCost/TotalNet` 同样使用 `int64`，对外字段已有 `_minor` 后缀。
- `ReportSnapshot` 和 `mcpReportJSONContent` 共用六个历史 Go 字段名。`ConfirmedExpense`、`ConfirmedIncome`、`PendingAmount`、`MtdExpense`、`ActiveSubTotal`、`SecurityMarketTotal` 均限定为现有 `*int64` 类型及各自的 `*_minor` JSON tag。
- spec 单独约定 `Money.Minor` 这个 Go 字段名，允许它使用 `Minor`，仍检查其类型。

### 视觉

- `web/src/components/yunshu/charts/shared.tsx` 的两条精确 `repeating-linear-gradient` 分别绘制完全缺口与部分滞后的斜线纹理。它们实现 spec 要求的缺口标记。
- `web/src/components/yunshu/SparseChart.tsx` 的 `{isOutlier ? " ↗" : ""}` 是与金额并排的离群方向文字，采用文字箭头。仅此表达式豁免。
- hex 检查无白名单。

### 删除

| 位置 | 限定对象及条件 | 理由 |
| --- | --- | --- |
| `internal/store/expand_writers_v3.sql` | `migration_review_queue` 按 `missing_source_id` | 来源补齐后移除已解决的迁移待办。 |
| `internal/store/migrate_v3.go` | `schema_version` 限 `version=3` | 已对账的降级事务用版本 2 替换版本 3 元数据。 |
| `internal/store/venture.go` | `venture_link` 按事业、对象类型、对象 ID | 旧 Store 解除关联，只移除关联边。 |
| `internal/app/venture.go` | `venture_link` 按同一三元组 | 应用解除关联并在同一事务追加审计。 |
| `internal/syncclient/apply.go` | `venture_link` 按同一三元组 | 同步重放解除关联，移除本地关联投影。 |
| `internal/syncclient/client.go` | `sync_outbox` 按 `batch_id` | 服务端确认批次后清理发送重试队列。 |
| `internal/syncclient/client.go` | `sync_outbox` 的现有全表清理语句 | 过期批次可从 changelog 重建，原始账目和变更历史保留。 |

### 时区

每项精确匹配文件、函数和包含时钟引用的源码行。以下路径相对于 `internal/`。

- `app/app.go` 的 `New`、`now`，`store/store.go` 的 `OpenStore`、`OpenMaintenance`，`syncclient/client.go` 的 `New`，以及 `backup/backup.go` 的 `NewManager`、`now` 是既有时钟注入默认值或回退。业务层再用上海时区派生日期，备份及同步的瞬时时间用 UTC。
- `backup/object_store.go` 的 `NewS3ObjectStore`、`request`、`List` 提供 AWS 请求签名时钟，签名调用使用 UTC。
- `importsvc/legacy.go` 的 `recordAudit` 记录 UTC 审计瞬时时间。`randomToken` 和 `store/venture.go` 的 `randomVentureID` 只用 epoch 纳秒作为随机源故障时的 ID 后缀。
- `cli/cli.go` 的 `Run` 默认时钟自行转换到 `model.Shanghai`。`syncclient/apply.go` 的 `applyLedgerEntryTx` 保留现有无效远端时间回退，回退值也转到上海。
- `planning/envelope.go` 的 `GoalsEnvelope`、`SnapshotEnvelope`、`SimulateEnvelope`、`CoordinateEnvelope` 把错误响应时间交给会转换上海时区的 `ledger.ReadError`。`planning/shock.go` 的 `ShockRunwayEnvelope` 对现有错误回退同样在封装响应时归一化。

路由与 spec 对账无白名单。

## 静态检查仍待覆盖的硬约束

- 金额源代码检查覆盖可判定的数值表达式。API、动态计算或跨模块传入的任意运行值，仍需在业务入口统一校验或引入经校验的整数分类型。还需要针对 Go 溢出、负数方向矩阵、舍入、分摊守恒及跨币种聚合的行为验证。
- 视觉规则还需要行为或渲染测试覆盖运行时生成样式、数值型光晕、玻璃材质范围及透明度回退、主标题唯一性和图表缺口呈现。
- 删除扫描未追踪变量、跨常量拼 SQL、触发器级联、`DROP` 或 `REPLACE` 的删除语义。账本与审计不可变性仍需依赖 SQLite 防护和行为测试。
- 现有 `model.Shanghai` 是名为 Asia/Shanghai 的 UTC+08:00 固定时区。历史 IANA 偏移、来源 DST fold/gap、跨月分桶、导入缺时间拒绝、RFC3339Nano 精度和同一 intent 的 `as_of` 固定性需单独验证。同步中既有无效时间回退也需业务侧收敛。
- 路由测试以现有 NAV 声明的解析规则对账。路由挂载、独立 Hash 路由深链接、分组与可访问性要另测。CLI 子命令、参数和退出码，以及 MCP JSON Schema、权限执行和确认状态机，需要独立契约。

## 隔离反例验证

将源码和门禁工具复制到独立临时目录。每次只注入一条契约的违规，运行 `./tools/gate/run.sh --only contracts`，核对退出码为 1、报告中的 `contracts.ok=false`，且失败项只有被注入的契约。每轮结束后恢复临时文件。以下为实际终端输出摘录。

### 1. 金额整数分

在 `internal/model/gate_contract_probe.go` 定义 `ProbeMoney.AmountMinor float64`。在 `web/src/components/GateMoneyProbe.tsx` 渲染 `money((1 + 2) / 2)` 和 `<MoneyCell minor={Number.MAX_SAFE_INTEGER + 1} />`。

```text
$ ./tools/gate/run.sh --only contracts  # money
[FAIL] contracts (6568 ms) 6/7 契约通过
  [FAIL] money (2216 ms)
internal/model/gate_contract_probe.go:4: 金额类型 ProbeMoney.AmountMinor 包含 float32/float64；金额字段请使用 int64 和 *_minor
web/src/components/GateMoneyProbe.tsx:3: [money] money 的金额入参必须是安全整数分；转换并校验 Number.isSafeInteger，未知金额保留 null（支持可空的入口）
web/src/components/GateMoneyProbe.tsx:3: [money] MoneyCell 的金额入参必须是安全整数分；转换并校验 Number.isSafeInteger，未知金额保留 null（支持可空的入口）
gate FAIL (6714 ms) · .gate/report.json
exit=1
```

### 2. 渐变、发光和 emoji 图标

在 `web/src/components/GateVisualProbe.tsx` 第 2–4 行分别加入 `bg-gradient-to-r from-red-500 via-orange-500 to-blue-500`、`shadow-[glow_0_0_8px]` 和 `<span aria-hidden="true">🚀</span>`。

```text
$ ./tools/gate/run.sh --only contracts  # visual
[FAIL] contracts (9765 ms) 6/7 契约通过
  [FAIL] visual (862 ms)
web/src/components/GateVisualProbe.tsx:2: [visual] 禁止渐变；改用 style.css 的不透明语义表面 token（bg-gradient-to-r）
web/src/components/GateVisualProbe.tsx:2: [visual] 禁止 from-/via-/to- 渐变色标类；改用单一语义颜色 token（from-red-500）
web/src/components/GateVisualProbe.tsx:2: [visual] 禁止 from-/via-/to- 渐变色标类；改用单一语义颜色 token（via-orange-500）
web/src/components/GateVisualProbe.tsx:2: [visual] 禁止 from-/via-/to- 渐变色标类；改用单一语义颜色 token（to-blue-500）
web/src/components/GateVisualProbe.tsx:3: [visual] 禁止 glow 发光阴影；改用发丝边框或普通浮层阴影（shadow-[glow_0_0_8px]）
web/src/components/GateVisualProbe.tsx:4: [visual] 禁止 emoji 图标；使用 lucide-react 图标或文字标签（🚀）
gate FAIL (9772 ms) · .gate/report.json
exit=1
```

### 3. 组件硬编码 hex

在 `web/src/components/GateHexProbe.tsx` 第 2 行加入 `style={{ color: "#FF0000", backgroundColor: "#abc" }}`。

```text
$ ./tools/gate/run.sh --only contracts  # hex
[FAIL] contracts (5107 ms) 6/7 契约通过
  [FAIL] hex (1058 ms)
web/src/components/GateHexProbe.tsx:2: [hex] 禁止组件硬编码 #FF0000；改用 var(--语义-token) 或对应 Tailwind 语义类，颜色定义放入 web/src/style.css
web/src/components/GateHexProbe.tsx:2: [hex] 禁止组件硬编码 #abc；改用 var(--语义-token) 或对应 Tailwind 语义类，颜色定义放入 web/src/style.css
gate FAIL (5118 ms) · .gate/report.json
exit=1
```

### 4. 账本物理删除

在 `internal/store/gate_contract_probe.sql` 第 2 行加入 `DELETE FROM ledger_entries WHERE entry_id = ?;`。

```text
$ ./tools/gate/run.sh --only contracts  # ledger-delete
[FAIL] contracts (5341 ms) 6/7 契约通过
  [FAIL] ledger-delete (1408 ms)
internal/store/gate_contract_probe.sql:2: [ledger-delete] 禁止物理删除 (DELETE FROM ledger_entries WHERE entry_id = ?)；账目使用 voided 状态并保留审计，非账目清理须添加带理由的精确语句白名单。
gate FAIL (5353 ms) · .gate/report.json
exit=1
```

### 5. 时区

在 `internal/model/gate_contract_probe.go` 用 `import clock "time"` 导入别名，第 5 行调用 `clock.Now()`。

```text
$ ./tools/gate/run.sh --only contracts  # timezone
[FAIL] contracts (6512 ms) 6/7 契约通过
  [FAIL] timezone (790 ms)
internal/model/gate_contract_probe.go:5: 禁止直接使用 time.Now；请复用 App.now()/已注入时钟并用 model.Shanghai 计算业务日期
gate FAIL (6521 ms) · .gate/report.json
exit=1
```

### 6. 路由

在 `web/src/App.tsx` 的 NAV 声明中，仅把 `today` 的标签由「今日」改为「门禁探针」。

```text
$ ./tools/gate/run.sh --only contracts  # routes
[FAIL] contracts (9803 ms) 6/7 契约通过
  [FAIL] routes (9791 ms)
    app/page_set_test.go:44: 页面标签不一致: route=today native="今日" web="门禁探针"
gate FAIL (9809 ms) · .gate/report.json
exit=1
```

### 7. spec 与 CLI、MCP 对账

在 `spec/agent-api.md` 将 MCP 工具 `yunshu.ledger.draft` 的权限由 D 改为 R，并将 CLI 命令树的 `ledger` 组改为 `ledgers`。

```text
$ ./tools/gate/run.sh --only contracts  # spec-sync
[FAIL] contracts (6566 ms) 6/7 契约通过
  [FAIL] spec-sync (5927 ms)
    cmd/yunshu-mcp/spec_sync_test.go:28: tool yunshu.ledger.draft spec permission="R" code permission="D"
    cmd/yunshu/spec_sync_test.go:49: spec/code CLI command groups differ: spec=[amortization anomaly audit auth backup backups conflicts import investment ledgers report subscription today version] code=[amortization anomaly audit auth backup backups conflicts import investment ledger report subscription today version]
gate FAIL (6577 ms) · .gate/report.json
exit=1
```

全部探针撤销后，隔离副本再次退出 0。

```text
$ ./tools/gate/run.sh --only contracts
[OK] contracts (6091 ms) 7/7 契约通过
gate OK (6119 ms) · .gate/report.json
```

## 正向验收

最终使用默认临时目录和任务要求的 PATH。首次完整运行遇到磁盘空间不足的 Go 链接错误。临时目录切换后通过，最终切回默认目录复测也通过。一次早期快跑在并发验证期间耗时 36.341 秒，以下为最终复测。

### 完整门禁

```text
$ ./tools/gate/run.sh
[OK] fe (7454 ms) typecheck 通过，build:web 通过
[OK] go (50618 ms) 6/6 模块 build+vet+test 通过
[OK] audits (84514 ms) 4/4 CDP 审计通过
[OK] contracts (3746 ms) 7/7 契约通过
gate OK (135142 ms) · .gate/report.json
```

退出 0。报告中 `web`、`internal`、`app`、`cmd/yunshu`、`cmd/yunshu-mcp`、`server` 六模块的 build、vet、test 全部通过。

### 单跑契约

```text
$ ./tools/gate/run.sh --only contracts
[OK] contracts (8618 ms) 7/7 契约通过
gate OK (8628 ms) · .gate/report.json
```

退出 0，任务指定的管道校验输出 `CONTRACTS_PASS`。

### 快速门禁

```text
$ ./tools/gate/run.sh --fast
[OK] fe (2549 ms) typecheck 通过
[OK] go (2122 ms) 6/6 模块 vet 通过
[OK] contracts (3257 ms) 7/7 契约通过
[SKIP] audits (0 ms) skipped by --fast
gate OK (5849 ms) · .gate/report.json
```

退出 0，墙钟约 6 秒，小于 15 秒，任务指定的校验输出 `FAST_WITH_CONTRACTS_OK`。
