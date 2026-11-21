# 云枢前后端数据契约

任务编号：T-yunshu-v15-contract

本文件冻结 route intent、data envelope、coverage state 和 formula version。native UI 与 webview 必须消费同一份契约。前端不能根据页面形态重新解释状态，Go 服务不能针对某个 UI 另造响应外壳。

## 1. 契约范围

### 1.1 事实来源

| 来源 | 作用 | 本契约如何使用 |
|---|---|---|
| spec/domain-model.md | 实体字段、状态机和空值约束 | intent 入参和 data 字段引用它 |
| spec/aggregation.md | 金额、时间、覆盖和公式口径 | formula、refs、warnings 的解释引用它 |
| spec/ui-contract.md | 屏幕所需字段和空态文案 | 页面 intent 的返回 payload 引用它 |
| web/ledger.go | 当前 Ledger 方法和 Meta 雏形 | 作为现有实现差异的基线 |
| web/src/mygo.ts | 生成的 TypeScript 服务和类型 | 作为 IPC 兼容性差异的基线 |
| yunwan archive portable/ | 已删除 webapp 的口径实现 | vectors.md 的 source 和期望值来源 |

### 1.2 适用边界

- 契约适用于 Go binding、native UI、webview IPC、导出、MCP 和 CLI 的查询结果。
- 本文件冻结查询契约，不定义数据库迁移，也不改变领域字段。
- 写操作必须另行定义 command receipt。本轮只覆盖查询 intent 和 Planner.Simulate 这种纯函数调用。
- data 的具体类型由 intent 决定。相同 intent 的四种状态使用同一个 data schema。
- 新 Envelope 的 data payload 不再重复携带旧的 Meta。fixture 中的 TodayData.mtd 只保留业务字段，顶层 envelope 承担 request_id、state、as_of、coverage、formula、refs、warnings 和 error。
- 不知道、未覆盖、未配置和错误不能用数字零代替。

## 2. 术语

| 术语 | 定义 |
|---|---|
| intent | 前端表达的业务查询意图，不等同于 HTTP 路径 |
| route | native router 或深链使用的页面位置，例如 /today |
| envelope | 所有查询返回的统一外壳 |
| payload | envelope.data 中与 intent 对应的业务结果 |
| coverage | 数据源覆盖日期、缺口和来源的结构化说明 |
| formula | 结果所使用的公式族和主版本标识 |
| ref | 能定位到输入记录、来源或规划快照的证据引用 |
| empty | 查询成功但没有任何可用记录或来源 |
| zero | 有完整来源覆盖且结果数值确实为零，属于 payload 内的数值结果 |

## 3. Route intent 总表

下表是前端可请求的语义 intent。方法名是当前 Go binding 的实际依赖。新方法表示接入存储层后应补充的稳定方法，当前可以由已有方法或 mock 适配器承载。

| intent | 入参 schema | 返回 payload | 当前 Go 方法 | 新方法 |
|---|---|---|---|---|
| ledger.mtd_expense | {currency: Currency, as_of?: RFC3339} | MtdExpense | Ledger.MonthSpend() | 否 |
| ledger.comparison | {currency: Currency, as_of?: RFC3339} | Comparison | Ledger.Compare() | 否 |
| ledger.daily_spend | {month: YYYY-MM, currency: Currency, as_of?: RFC3339} | DailyPoint[] | Ledger.DailyExpense() | 否 |
| ledger.weekly_spend | {month: YYYY-MM, currency: Currency, as_of?: RFC3339} | WeekPoint[] | Ledger.WeeklyExpense() | 否 |
| ledger.monthly_trend | {months: 6, currency: Currency, as_of?: RFC3339} | MonthPoint[] | Ledger.MonthlyTrend() | 否 |
| ledger.category_totals | {month: YYYY-MM, currency: Currency, as_of?: RFC3339} | CategoryShare[] | Ledger.CategoryBreakdown() | 否 |
| ledger.recent | {limit: INTEGER 1..100, as_of?: RFC3339} | EntryRow[] | Ledger.Entries("", "", "all", limit) | 推荐 Ledger.Recent(limit) |
| ledger.pending | {as_of?: RFC3339} | PendingQueue | Ledger.PendingQueue() | 否 |
| ledger.entries_page | {from?: DATE, to?: DATE, status?: EntryStatus, limit?: INTEGER, cursor?: TEXT} | EntriesPage | Ledger.Entries(from,to,status,limit) | cursor 版需新增 |
| ledger.today | {currency: Currency, as_of?: RFC3339} | TodayData | Ledger.Today() | 否 |
| review.summary | {from: DATE, to: DATE, currency: Currency} | ReviewSummary | 无 | 是，接存储层前新增 |
| subscriptions.list | {status?: TEXT, renews_before?: DATE} | SubscriptionPage | 无 | 是，接订阅存储层时新增 |
| planner.goals | {as_of?: DATE} | GoalsScreen | Planner.Goals() | 否 |
| planner.simulate | {goal_id: ID, pace_minor: INTEGER, annual_rate: DECIMAL} | SimulateResult | Planner.Simulate(goalID,paceMinor,annualRate) | 否 |
| balance.snapshot | {as_of?: DATE, currency: Currency} | BalanceSheetScreen | BalanceSheet.Snapshot() | 否 |
| workspace.info | {} | WorkspaceInfo | Workspace.Info() | 否 |
| workspace.set_dataset | {key: TEXT} | WorkspaceInfo | Workspace.SetDataset(key) | 仅 mock，生产移除 |
| source.coverage | {from: DATE, to: DATE} | SourceCoverage | Today 内嵌 source_coverage | 推荐 Workspace.SourceCoverage |

### 3.1 入参公共类型

| 类型 | 定义 | 校验 |
|---|---|---|
| ID | TEXT | 非空，使用领域前缀，例如 led_、goal_ |
| Currency | TEXT | ISO 4217 大写三字母，首版只允许 CNY |
| DATE | YYYY-MM-DD | 按 Asia/Shanghai 业务日解析 |
| RFC3339 | 带 offset 的时间戳 | 必须包含 offset，服务端固定快照时刻 |
| EntryStatus | all、pending、confirmed、excluded | 未知值返回 YUNSHU_INVALID_ARGUMENT |
| cursor | opaque TEXT | 只由服务端签发，客户端不得解码或拼接 |

### 3.2 入参边界

- from 和 to 的业务日期查询使用闭区间语义，服务内部转换为下一个业务日的半开区间。
- from > to 返回 error envelope，错误码为 YUNSHU_INVALID_RANGE。
- as_of 为空时服务在查询开始时固定一次，后续计算不得重新取当前时间。
- as_of 之后的账目不进入已发生统计。未来日可在 payload 中标记 future。
- 多币种查询默认拒绝混合聚合，返回 YUNSHU_CURRENCY_MIXED，不能隐式换算。
- limit 缺省使用 intent 的默认值，超出最大值返回 YUNSHU_INVALID_ARGUMENT，不能静默截断为另一值。
- planner.simulate 不写入数据。pace_minor < 0 或 annual_rate 不在 [0,3] 返回 error。

## 4. Data Envelope 规范

### 4.1 规范结构

所有查询返回下列 JSON 结构。字段名使用 snake_case。Go 泛型表达为 Envelope[T any]，TypeScript 表达为 Envelope<T>。

~~~go
type Envelope[T any] struct {
    RequestID string   `json:"request_id"`
    State     string   `json:"state"`
    Data      *T       `json:"data"`
    AsOf      string   `json:"as_of"`
    Timezone  string   `json:"timezone"`
    DataScope string   `json:"data_scope"`
    Coverage  Coverage `json:"coverage"`
    Formula   string   `json:"formula"`
    Refs      []string `json:"refs"`
    Warnings  []string `json:"warnings"`
    Error     *Error   `json:"error"`
}

type Coverage struct {
    CoveredDays   int              `json:"covered_days"`
    MissingRanges []DateRange      `json:"missing_ranges"`
    Sources       []CoverageSource `json:"sources"`
}

type Error struct {
    Code      string `json:"code"`
    Message   string `json:"message"`
    Retryable bool   `json:"retryable"`
}
~~~

AsOf 是 RFC3339 字符串而不是 JSON number。Data 在 error 状态必须为 null。其他状态必须存在并符合 intent 的 payload schema。Error 在 complete、empty、partial 状态必须为 null。

### 4.2 字段级约束

| 字段 | 类型 | 必填 | 约束 |
|---|---|---:|---|
| request_id | TEXT | 是 | req_ 前缀，单次请求唯一，重试使用新 ID |
| state | ENUM | 是 | 仅 complete、empty、partial、error |
| data | object/null | 是 | error 为 null，其余状态按 intent schema |
| as_of | RFC3339 | 是 | 服务端固定查询快照时间，带 +08:00 或原始 offset |
| timezone | TEXT | 是 | v1 固定 Asia/Shanghai |
| data_scope | TEXT | 是 | 机器可读的日期、来源和筛选范围摘要 |
| coverage | Coverage | 是 | 四态都必须存在，error 可为已知覆盖或空覆盖 |
| formula | TEXT | 是 | 见第 6 节版本规则 |
| refs | array of TEXT | 是 | 无引用时为 []，不得为 null |
| warnings | array of TEXT | 是 | 无警告时为 []，不得把错误码藏在 warning |
| error | Error/null | 是 | 仅 error 状态非 null |

### 4.3 Coverage 结构

所有绑定使用下表，废弃别名在 service 边界拒绝。

| code | retryable | 语义 |
|---|---:|---|
| YUNSHU_INVALID_ARGUMENT | 否 | 字段、日期或枚举非法 |
| YUNSHU_INVALID_RANGE | 否 | from 晚于 to |
| YUNSHU_NOT_FOUND | 否 | 资源不存在 |
| YUNSHU_PERMISSION_DENIED | 否 | capability 或 scope 不允许 |
| YUNSHU_CONFIRMATION_REQUIRED | 否 | 需要人工确认票据 |
| YUNSHU_REVISION_CONFLICT | 否 | expected revision 已变化 |
| YUNSHU_IDEMPOTENCY_CONFLICT | 否 | 同 key 输入不同 |
| YUNSHU_IDEMPOTENCY_IN_PROGRESS | 是 | 相同写请求处理中 |
| YUNSHU_AUTH_INVALID_TOKEN | 否 | token 无效、过期或撤销 |
| YUNSHU_CURRENCY_MIXED | 否 | 混币种且无汇率快照 |
| YUNSHU_STORAGE_BUSY | 是 | SQLite 暂时锁定 |
| YUNSHU_STORAGE_UNAVAILABLE | 是 | 存储不可用 |
| YUNSHU_IMPORT_RETRYABLE | 是 | 临时导入失败 |
| YUNSHU_FORMULA_UNSUPPORTED | 否 | 无法重放历史公式 |

~~~json
{
  "covered_days": 21,
  "missing_ranges": [
    {"from": "2026-11-19", "to": "2026-11-21", "reason": "source_lag"}
  ],
  "sources": [
    {
      "source_id": "src_alipay",
      "name": "支付宝",
      "status": "stale",
      "coverage_start": "2026-11-01",
      "coverage_end": "2026-11-18",
      "last_success_at": "2026-11-18T09:00:00+08:00"
    }
  ]
}
~~~

covered_days 是查询范围内被来源覆盖的自然日数量，不是账目数量。missing_ranges.to 为包含端点的业务日。多个来源同日覆盖只计一天。没有可判定覆盖时为 0，不能用负数或 null 表示未知。

Coverage 的字段级定义如下。

| 类型 | 字段 | 类型 | 约束 |
|---|---|---|---|
| DateRange | from | DATE | 缺口起始日，包含端点 |
| DateRange | to | DATE | 缺口结束日，包含端点，不能早于 from |
| DateRange | reason | TEXT | source_lag、not_configured、import_failed 或稳定扩展码 |
| CoverageSource | source_id | TEXT | 引用 domain-model source.source_id |
| CoverageSource | name | TEXT | 展示名，不能作为稳定 ID |
| CoverageSource | status | ENUM | active、stale、failed、never_succeeded |
| CoverageSource | coverage_start | DATE/null | null 表示没有可证明的起始覆盖 |
| CoverageSource | coverage_end | DATE/null | null 表示没有可证明的结束覆盖 |
| CoverageSource | last_success_at | RFC3339/null | 最近一次成功导入或探测 |

覆盖计算按业务日去重。查询范围没有来源时 covered_days=0、missing_ranges=[]、sources=[]，外层 state 负责区分 empty 与 error。

## 5. 四态语义

### 5.1 complete

complete 表示查询成功，所需来源覆盖了请求范围，payload 可以完整解释请求。结果为数值 0 时仍然是 complete，只要来源完整。coverage.missing_ranges 必须为空。

### 5.2 empty

empty 表示查询成功，但没有任何可用来源或没有可供该 intent 返回的记录。空库的 data 仍保持 schema，金额字段使用 null，列表使用空数组。empty 不是“合计为零”。例如没有账单时 mtd.total_minor=null，而来源覆盖完整但本月无确认支出时 state=complete 且 mtd.total_minor=0。

### 5.3 partial

partial 表示查询成功且有部分数据，但至少一个请求范围或所需来源存在缺口。payload 只计算已覆盖部分，缺口不能补零。coverage.missing_ranges 至少有一个元素，warnings 必须说明来源或时间范围。

### 5.4 error

error 表示查询没有产生可供 UI 使用的结果。data=null，error.code 是稳定机器码，error.retryable 说明是否可以在不改变请求的情况下重试。错误不能降级为 warning，也不能返回上次成功数据伪装成 complete。

### 5.5 empty 与 0 的类型区分

金额结果统一使用可空整数：total_minor: INTEGER | null。状态判定由 envelope.state 和字段值共同完成：

| 情况 | envelope.state | total_minor | 解释 |
|---|---|---:|---|
| 没有来源 | empty | null | 不知道，不是零 |
| 来源完整且无确认账 | complete | 0 | 已覆盖，真实为零 |
| 来源缺三天 | partial | 非空或 null | 只代表已覆盖部分 |
| 查询失败 | error | null | data 整体为 null |

所有语言的类型必须保留这个区分。Go 使用 *int64 或等价 nullable type，TypeScript 使用 number | null。禁止使用 0、空字符串或空数组去编码缺失金额。

## 6. Formula 版本规则

### 6.1 canonical 格式

formula 使用 family-vmajor 格式。首版约定如下：

| family | 覆盖范围 | 当前值 |
|---|---|---|
| agg | Ledger 的现金制和来源覆盖聚合 | agg-v1 |
| plan | Goals 和 Simulate | plan-v1 |
| balance | 资产负债和净值快照 | balance-v1 |
| workspace | 数据集和来源元数据 | workspace-v1 |
| review | review.summary 新方法 | review-v1，待实现 |

intent 本身标识具体公式，例如 ledger.mtd_expense 固定使用 agg-v1。调用方不能传入 formula 覆盖服务端选择。

### 6.2 何时升版本

- 改变纳入或排除的状态、方向、时间边界、币种规则或缺口处理时，主版本加一。
- 改变四舍五入、摊销分配、复利、汇率或排序且会改变既有结果时，主版本加一。
- 只增加 refs、warnings、日志字段，且不改变 payload 数值或状态时，不升 formula 主版本。
- 修复只影响实现错误但会改变历史结果时，必须升主版本并保留旧版本重算能力。
- 新增字段但不改变现有字段语义时，可以在同一主版本增加兼容字段，并在契约 changelog 记录。

### 6.3 旧版本数据处理

- 历史报告、导出和缓存保存生成时的 formula，不能静默改写为当前版本。
- 读取旧版本时，服务必须能按旧公式重放，或者返回 YUNSHU_FORMULA_UNSUPPORTED 的 error envelope。
- UI 可以同时展示不同 formula 的结果，但不得把不同版本直接相加或比较。
- 向量索引必须记录 expected formula。升级时先复制向量到新版本，再运行新旧差异审计。
- web/src/mygo.ts 当前的 formula_id 与 formula_version 是旧 Meta 形状，迁移时按第 7 节映射，不能由前端拼接猜测。

## 7. 当前实现差异清单

以下差异只记录，不在本任务修改 web/。

| # | 位置 | 现状 | 契约要求 | 影响 |
|---:|---|---|---|---|
| 1 | web/model.go:9-19、web/src/mygo.ts:268-279 | 使用 Meta 嵌套对象，字段是 coverage_state 等旧形状 | 查询外层必须是 Envelope<T>，顶层字段为 state/data/coverage/formula/refs/warnings | native 和 webview 不能直接按新契约解码 |
| 2 | Meta.CoverageState | 允许 unavailable、not_comparable、future_only | envelope.state 只有四态 | 需要把比较不可比、未来点等状态下沉到 payload |
| 3 | Meta | 没有 coverage.covered_days、missing_ranges、结构化 sources | 必须返回 Coverage 对象 | partial 无法机器计算缺口 |
| 4 | Meta | formula_id 与 formula_version 分成两个字段 | 使用 canonical formula | 版本映射需由 Go 侧完成 |
| 5 | Meta | source_refs、warnings 在 meta 内 | 移到 envelope 的 refs、warnings | 前端读取路径需要改 |
| 6 | web/ledger.go:24-31 | dataset.meta 接受 coverage 字符串和 refs/warnings | 需要构造四态 Envelope 和 Coverage | 现有方法仍返回旧 shape |
| 7 | web/src/mygo.ts:457-524 | 14 个服务方法只返回旧 payload 类型 | intent 表还需要 recent、source.coverage、review、subscriptions | 后续需要补 typed bindings |
| 8 | MtdExpense | empty 使用 meta.coverage_state=empty 和 total_minor=null | 使用 state=empty、data.total_minor=null | empty 与零的判定暂由页面读取旧 meta |
| 9 | Planner | 规划快照使用 formula_version=v10.1 | 统一为 plan-v1 | 需要建立旧版本映射 |
| 10 | 错误返回 | Go binding 通过 error 返回，成功 JSON 没有稳定 error object | error state 必须带 code、message、retryable | IPC 失败暂不能直接作为 fixture 回放 |

### 7.1 Payload 去重规则

现有 web/src/mygo.ts 将 Meta 嵌在 MtdExpense、EntriesPage、GoalsScreen、BalanceSheetScreen 和 TodayScreen 中。新契约迁移后，所有这些屏幕的 data payload 删除嵌套 Meta，使用顶层 Envelope 的同一份元数据。这样 native 和 webview 不会出现两个可能不一致的 formula 或 coverage。迁移期间如果旧 binding 仍返回嵌套 Meta，适配层必须把它提升到顶层，并拒绝同时保留两个来源。

## 8. 兼容与迁移约定

- 迁移期服务可以同时提供旧 Meta 和新 Envelope，但同一方法不得在同一请求中混用两种 shape。
- native 与 webview 先消费 fixtures，再切换到新绑定。fixtures 的字段顺序不重要，字段存在和类型重要。
- 旧 coverage_state=unavailable 映射到 payload 子项的 state=unavailable，顶层 envelope 使用 partial 并写入 warnings。只有查询、存储或参数真正失败时才使用顶层 error。
- 旧 not_comparable、future_only 保留在 Comparison、DailyPoint、MonthPoint 等 payload 的 state 字段。
- 旧 formula_id/formula_version 映射表必须由 Go 服务维护，前端不得依据字符串前缀推导。
- 任何新 intent 必须同时提供 complete、empty、partial、error 的 fixture 或明确说明某态不适用并由契约评审批准。

## 9. Fixture 使用规则

- design/contract/fixtures/complete.json 是 ledger.today 的完整响应样例。
- empty.json 使用同一 payload schema，证明空库不是金额零。
- partial.json 使用同一 payload schema，证明三天来源缺口不被填零。
- error.json 的 data 必须为 null，错误码和 retryable 必须可被客户端直接读取。
- 前端 mock 只能替换整个 envelope，不能只替换 data 而丢失 state、coverage 或 formula。
- fixture 的 request_id 是稳定样例值，不作为生产 ID 复用。

## 10. 验收清单

- [ ] 所有 intent 在表中有入参、payload 和 Go 方法映射。
- [ ] envelope.state 只出现四个值。
- [ ] empty 与 complete + zero 有独立 fixture 和独立类型判定。
- [ ] partial 至少有一个 missing range，且 payload 没有将缺口补零。
- [ ] error data 为 null，error code 和 retryable 可解析。
- [ ] formula 版本规则能解释现有 2026-11.1 和 v10.1 的迁移。
- [ ] 79 组向量都能追溯到归档函数、Go 方法和 expected 条件。
- [ ] web/src/mygo.ts 的十处差异已登记，后续任务负责实现迁移。

## 11. 后续施工入口

下一个任务应先实现 Go 侧 Envelope 适配层和 Coverage 计算，再重新生成 web/src/mygo.ts。完成后用 fixtures 做 native/webview 解码测试，随后把 vectors.md 中标记为“需改写”的行迁移到 Go table tests。不要先改 UI 组件，否则两条路径会继续读取旧 Meta。
