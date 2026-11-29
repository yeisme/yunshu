# 错误与降级施工规则

本文补充 design/contract/CONTRACT.md §5–§6、spec/ui-contract.md §1、spec/agent-api.md 错误返回，冻结四态在 native Today、webview、CLI、MCP 和 Agent 中的表现。

## 1. 四态消费者矩阵

| state | native Today | webview | CLI | MCP | Agent |
|---|---|---|---|---|---|
| complete | 显示数字、图表、as_of | 完整表格/图表 | exit 0 | isError=false | 可基于 refs 结论 |
| empty | 空态和导入动作，金额 null | 空表/空图和配置动作 | exit 0 | 保留空 payload | 只能说明无来源/记录 |
| partial | 已覆盖数据、缺口提示、图表断线 | null/hatch，不补 0 | exit 0 + warnings | structured warnings | 必须带缺口 |
| error | 错误和 retryable 重试，不显示旧数 | error boundary 和重试 | 非零退出 | isError=true | 不编造答案 |

外层只允许四态。Comparison not_comparable、DailyPoint future/unavailable、MonthPoint missing_coverage 属于 data 内部状态。

## 2. 错误码表

| code | 类别 | retryable | 文案 | 审计 |
|---|---|---:|---|---:|
| YUNSHU_INVALID_ARGUMENT | 4xx | 否 | 输入格式不正确 | 是 |
| YUNSHU_INVALID_RANGE | 4xx | 否 | 日期范围不正确 | 是 |
| YUNSHU_CURRENCY_MIXED | 4xx | 否 | 范围包含多个币种 | 是 |
| YUNSHU_AMOUNT_OVERFLOW | 4xx | 否 | 金额超可存储范围 | 是 |
| YUNSHU_AMOUNT_PRECISION | 4xx | 否 | 小数位超过两位 | 是 |
| YUNSHU_NOT_FOUND | 4xx | 否 | 找不到记录 | 是 |
| YUNSHU_PERMISSION_DENIED | 4xx | 否 | 当前入口无权限 | 是 |
| YUNSHU_REVISION_CONFLICT | 409 | 否 | 数据已变化，请重新打开 | 是 |
| YUNSHU_IDEMPOTENCY_CONFLICT | 409 | 否 | 请求编号用于另一输入 | 是 |
| YUNSHU_DUPLICATE | 409 | 否 | 发现重复，等待确认 | 是 |
| YUNSHU_STORAGE_BUSY | 503 | 是 | 存储正在忙，请重试 | 是 |
| YUNSHU_STORAGE_UNAVAILABLE | 503 | 是 | 暂时读不到本地数据 | 是 |
| YUNSHU_IMPORT_RETRYABLE | 503 | 是 | 导入暂时失败，请重试 | 是 |
| YUNSHU_FORMULA_UNSUPPORTED | 422 | 否 | 无法重放历史公式 | 是 |
| YUNSHU_DEDUPE_COLLISION | 422 | 否 | 去重指纹冲突，需人工处理 | 是 |
| YUNSHU_REIMBURSEMENT_EXCEEDED | 422 | 否 | 报销申领或结清金额超过允许上限 | 是 |

错误对象必须含 code、message、retryable。retryable=true 只能表示同一输入可安全重试。日志不得写原图、音频全文、token 或完整账目行。

## 3. empty、zero 与 Go 类型

~~~go
type Envelope[T any] struct {
    State string
    Data *T
    AsOf time.Time
    Coverage Coverage
    Formula string
    Refs []string
    Warnings []string
    Error *ServiceError
}
type MtdExpense struct { TotalMinor *int64; Currency string; EntryCount int64 }
~~~

state=empty 时 TotalMinor 必须 nil。state=complete 且来源完整无账时 TotalMinor 必须是非空指针指向 0。state=partial 的金额只表达已覆盖部分。不能用 0 表示未知。

## 4. partial 图表降级

- daily、weekly、monthly 缺口点保留 state 和 null amount。
- 折线遇 null 必须断线，不能连接缺口两侧。
- 柱状图缺口用 hatch 或空柱并显示 warning，不能显示 0 高度柱。
- 分类份额只对已覆盖总额计算并显示 partial badge。
- tooltip 必须说明 covered/unavailable/future。
- 只有 complete 允许生成趋势结论，partial 只能说已覆盖区间。
- native 与 webview 使用同一 payload state，不各自补点。

## 5. 重试、缓存和未知结果

retryable error 只在相同 input、相同 idempotency_key 下重试。revision conflict、permission denied、invalid argument 不重试。outcome_unknown 先查 receipt/audit。客户端超时不等于失败，不能直接二次写入。旧缓存只能标 stale，不能包装为 complete。

## 6. 错误对象与日志

ServiceError 必须含 Code、Category、Message、Retryable、RequestID 和非敏感 Details。Details 只能有 source_id、field、retry_after_ms、migration_id 等诊断值。未知 state 或 error code 按 error 处理并记录兼容 warning。

## 7. 八个测试用例

| # | 输入 | 期望 |
|---:|---|---|
| 1 | complete + total=0 | 显示 0，不显示 empty |
| 2 | empty + total=null | 显示导入/配置动作 |
| 3 | partial + missing range | 图表断线，warning 含范围 |
| 4 | error retryable=true | 重试，CLI 非零 |
| 5 | error retryable=false | 不自动重试 |
| 6 | revision conflict | 数据库不变，写审计 |
| 7 | stale cache + new error | 只能标 stale |
| 8 | MCP error | isError=true 且保留 code |

## 8. 现 spec 冲突

| 现 spec 说什么 | 本文说什么 | 建议 |
|---|---|---|
| aggregation 外层允许 unavailable、not_comparable、future_only | 本文外层固定四态，特殊状态下沉 data | 迁移保留 payload state |
| ui-contract 只写失败文案 | 本文要求 code、retryable、审计 | UI 用 message，机器用 code |
| contract fixture 是顶层 state/data | web/src/mygo.ts 仍是嵌套 Meta | adapter 统一提升 Meta |
| agent-api 只写 isError | 本文要求结构化 code/retryable | MCP adapter 不能丢错误字段 |

## 9. 测试命令

go test ./web -run 'Test.*Envelope|Test.*Degrade|Test.*Error' -count=1

## 9. ServiceError 接口

~~~go
type ServiceError struct {
    Code string
    Category string
    Message string
    Retryable bool
    RequestID string
    Details map[string]string
}
~~~

Details 只能包含 source_id、field、retry_after_ms、migration_id 等非敏感值。unknown state 或 code 必须按 error 处理并记录兼容 warning。

## 10. 降级决策顺序

先判断 error，error 时 data=nil。再判断 coverage，存在缺口只能 partial 或 empty。再判断 nullable 值，null 是未知，0 是真实零。最后选择文案和重试动作，文案不能改变 state。

## 11. 额外消费者测试

| # | 输入 | native | webview | CLI | MCP/Agent |
|---:|---|---|---|---|---|
| 9 | retryable storage busy | 重试 | boundary 重试 | 非零/可重试 | 不重复写 |
| 10 | permission denied | 权限提示 | 禁用动作 | 非零 | 拒绝 tool |
| 11 | unknown state | error | error boundary | 非零 | 拒绝结论 |
| 12 | partial + null point | hatch/断线 | hatch/断线 | warning | 带缺口 |
| 13 | stale cache + error | stale 提示 | stale 提示 | stale 标记 | 不当 complete |
| 14 | outcome_unknown | 查 receipt | 查 receipt | 查 audit | 停止重试 |
| 15 | formula unsupported | 人工处理 | error boundary | 非零 | 不重算 |
| 16 | currency mixed | 输入错误 | 输入错误 | 非零 | 拒绝调用 |

## 12. 现实现差异

当前 web/model.go 的 Meta 使用旧 coverage_state 和 error return，不提供顶层 ServiceError。该差异已在 design/contract/CONTRACT.md 登记，本文件只补消费者行为。

## 13. Wave 5 汇率、快记与报销降级契约

- **显式汇率折算降级（RFC-4）**：默认单币种查询遇混币仍返回 `YUNSHU_CURRENCY_MIXED`。仅在调用方显式指定 `reporting_currency` 时执行逐笔折算：全量成功为 `complete`；存在未命中快照或过期快照时保留未折算明细并将顶层置为 `partial`，`warnings` 分别记录 `fx_missing:<BASE>/<QUOTE>` 与 `fx_stale:<snapshot_id>`（过期快照绝不参与换算，目标金额为 `null`）；全部待折算明细均无法换算时为 `error`（附诊断 warnings，不丢弃数据）。
- **确定性快记降级（RFC-3）**：快记解析纯离线执行且不猜测。纯日期输入统一生成 `<BusinessDate>T12:00:00.000+08:00` 与 `warnings: ["time_inferred=day"]`；规则冲突时保留分类为空并附加 `warnings: ["rule_conflict"]`；未来日期、负数金额或非单一金额返回 `YUNSHU_INVALID_ARGUMENT`，超小数位返回 `YUNSHU_AMOUNT_PRECISION`，int64 溢出返回 `YUNSHU_AMOUNT_OVERFLOW`，且草稿保持 `pending` 等待人工确认。
- **报销闭环校验（RFC-2）**：同笔支出所有生效申领额之和超过原账额、或申领结清额超过已申领额时返回 `YUNSHU_REIMBURSEMENT_EXCEEDED`；未凭汇率快照跨币种关联返回 `YUNSHU_CURRENCY_MIXED`。
