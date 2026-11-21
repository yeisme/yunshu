# 云枢后端 V18 单一入口规格

任务编号：T-yunshu-v18-backend-spec

本文件是后端施工的 delta spec。旧的 spec/domain-model.md、spec/aggregation.md、spec/ui-contract.md 和 spec/agent-api.md 继续拥有原有领域与口径定义。本文件规定 SQLite 扩展、分层接口、事务、导入审核、Agent 写操作和四类消费者的接线方式。

## 1. 读取规则与当前实现差异

### 1.1 规范优先级

1. design/contract/CONTRACT.md 冻结 Envelope、四态、coverage 和 formula。
2. spec/domain-model.md 冻结已有实体字段和状态机。
3. spec/aggregation.md 冻结金额、时间、缺口和来源计算。
4. 本文件补充存储、服务、写操作、迁移和观测性。
5. 当前 web/ 代码是实现基线，不得被文档描述误报为已完成能力。

### 1.2 差异清单

| 区域 | 当前实现 | V18 目标 | 状态 |
|---|---|---|---|
| schema | v1 有 ledger_entries、sources、accounts、categories、import_batches、lineage | 加入订阅、目标、资产、负债、读数、异常和审计 | 待施工 |
| store | Store 单连接、事务、Migrate、Entries、Dataset | Repository 接口和可测试事务边界 | 部分完成 |
| import | CSV PreviewCSV/CommitImport，pending 与 dedupe 已有 | CSV、图片、语音统一 ImportJob/ReviewQueue | CSV 已有，其余待施工 |
| envelope | Meta 嵌套在 payload，coverage_state 超过四态 | 顶层 Envelope[T]，四态固定 | 差异已冻结 |
| native | native shell 已有路由和 Today 骨架 | 通过 binding 使用同一 SQLite service | 未完成 |
| webview | React 页面通过生成 mygo.ts | 只消费 Envelope，不直接读 SQL | 部分完成 |
| agent | design 文档有 16 个工具和权限 | 领域 draft/ticket/commit 落库 | 未完成 |
| backup | schema_version 单调迁移 | manifest、hash、恢复演练 | 未完成 |

## 2. 数据层 delta

### 2.1 既有表保持不变

ledger_entries 保持 domain-model.md §2.1 的 18 个字段。既有约束继续生效。

- entry_id TEXT PRIMARY KEY，格式 led_ 前缀。
- occurred_at TIMESTAMP NOT NULL，business_date 由服务端按 Asia/Shanghai 派生。
- amount_minor INTEGER NOT NULL CHECK amount_minor >= 0。
- currency TEXT NOT NULL，首版聚合只允许同币种。
- direction 为 expense、income、refund、transfer。
- status 为 pending、confirmed、excluded。
- dedupe_key TEXT NOT NULL，作为跨来源匹配指纹时不得设全局唯一。
- 同来源硬幂等由 `UNIQUE(source_id, external_ref)`（external_ref 非空时）保证，跨来源候选使用非唯一 `match_fingerprint` 索引并进入 pending。
- lineage_id REFERENCES lineage_records，lineage 不可更新和删除。

既有 ledger_sources、ledger_accounts、ledger_categories、import_batches、lineage_records 和 ledger_entry_metadata 不删除。任何新增外键必须先通过现有数据完整性检查。

### 2.2 新增实体字段表

| 实体 | 字段 | 类型 | 约束 |
|---|---|---|---|
| subscription | subscription_id | TEXT | PK，sub_ 前缀 |
| subscription | account_id | TEXT | 可空，FK account；未绑定账户不得填假值 |
| subscription | source_id | TEXT | NOT NULL，FK source |
| subscription | merchant_name | TEXT | NOT NULL |
| subscription | plan_name | TEXT | 可空，未知不填空字符串 |
| subscription | price_minor | INTEGER | 可空，未知或变额不填 0 |
| subscription | currency | TEXT | ISO 4217 |
| subscription | billing_period | TEXT | weekly、monthly、quarterly、half_yearly、yearly、irregular、unknown |
| subscription | next_renewal_at | TIMESTAMP | 可空，未知不猜 |
| subscription | lifecycle_status | TEXT | trial、active、cancelled_pending_end、suspected_stopped、ended |
| subscription | revision | INTEGER | NOT NULL，正整数 |
| goal | goal_id | TEXT | PK，goal_ 前缀 |
| goal | name | TEXT | NOT NULL |
| goal | currency | TEXT | ISO 4217 |
| goal | target_date | DATE | NOT NULL |
| goal | funds_needed_by | DATE | NOT NULL，不能晚于 target_date 除非有 reason |
| goal | target_amount_minor | INTEGER | 可空，目标未知不填零 |
| goal | priority_rank | INTEGER | NOT NULL，非负且同 owner 唯一 |
| goal | status | TEXT | draft、active、paused、achieved、converted、overdue、cancelled |
| goal | source_id | TEXT | 可空，FK source |
| asset | asset_id | TEXT | PK，ast_ 前缀 |
| asset | asset_type | TEXT | security、cash、property、other |
| asset | account_id | TEXT | NOT NULL，FK account |
| asset | asset_class | TEXT | 可空，cash、fixed_income、equity、mixed、locked、self_use |
| asset | quantity_decimal | TEXT | 可空，定点字符串 |
| asset | market_value_minor | INTEGER | 可空，缺价格时 null |
| asset | currency | TEXT | ISO 4217 |
| asset | valuation_status | TEXT | observed、stale、unavailable、pending |
| asset | valuation_at | TIMESTAMP | 可空 |
| asset | valuation_source_id | TEXT | 可空，FK source |
| liability | liability_id | TEXT | PK，lia_ 前缀 |
| liability | account_id | TEXT | 可空，FK account |
| liability | liability_type | TEXT | mortgage、auto_loan、credit_card、consumer_loan、bnpl、other |
| liability | principal_minor | INTEGER | 可空，未知不填 0 |
| liability | billed_minor | INTEGER | 可空，已出账金额 |
| liability | unbilled_minor | INTEGER | 可空，未出账金额 |
| liability | unbilled_known | BOOLEAN | NOT NULL，未知未出账时为 false |
| liability | currency | TEXT | ISO 4217 |
| liability | link_status | TEXT | linked、manual、unlinked |
| liability | due_on | DATE | 可空 |
| health_reading | reading_id | TEXT | PK，rd_ 前缀 |
| health_reading | source_id | TEXT | NOT NULL，FK source |
| health_reading | metric | TEXT | weight、sleep_duration、sleep_start、exercise、water、lab_value、other |
| health_reading | observed_at | TIMESTAMP | NOT NULL |
| health_reading | value_decimal | TEXT | 定点字符串，不能用 float 存金额或读数 |
| health_reading | unit | TEXT | NOT NULL |
| health_reading | quality | TEXT | observed、estimated、invalid |
| health_reading | status | TEXT | accepted、pending、excluded |
| event_case | case_id | TEXT | PK，case_ 前缀 |
| event_case | kind | TEXT | threshold、duplicate、unknown_merchant、amount_change、source_gap、cancelled_but_charged、expiry_risk、offline、backup_stale、capacity_projection、reading_out_of_range、goal_deadline、goal_shortfall、goal_conversion |
| event_case | status | TEXT | detected、open、resolved、ignored、observing、archived |
| event_case | severity | TEXT | urgent、attention、notice |
| event_case | resource_refs | JSON | NOT NULL，至少一个可定位引用 |
| event_case | detected_at | TIMESTAMP | NOT NULL |
| event_case | revision | INTEGER | NOT NULL |
| audit_events | audit_id | TEXT | PK，aud_ 前缀，不复用 |
| audit_events | trace_id | TEXT | NOT NULL |
| audit_events | actor_type | TEXT | user、agent、scheduler、system、rule |
| audit_events | actor_id | TEXT | NOT NULL |
| audit_events | entrypoint | TEXT | native、webview、cli、mcp、import |
| audit_events | action | TEXT | NOT NULL，稳定动作名 |
| audit_events | resource_refs | JSON | NOT NULL |
| audit_events | permission_used | TEXT | NOT NULL |
| audit_events | idempotency_key | TEXT | 可空，写操作必填 |
| audit_events | expected_revision | INTEGER | 可空，变更操作必填 |
| audit_events | evidence_refs | JSON | NOT NULL |
| audit_events | prev_event_hash | TEXT | 链首为空，其余必填 |
| audit_events | event_hash | TEXT | NOT NULL，SHA-256 |
| audit_events | occurred_at | TIMESTAMP | NOT NULL |

### 2.3 导入和审核实体

| 实体 | 字段 | 类型 | 约束 |
|---|---|---|---|
| import_job | import_job_id | TEXT | PK，job_ 前缀 |
| import_job | source_id | TEXT | NOT NULL，FK source |
| import_job | kind | TEXT | csv、image、voice |
| import_job | content_hash | TEXT | NOT NULL，sha256:hex |
| import_job | status | TEXT | queued、parsing、drafted、reviewing、committed、failed、cancelled |
| import_job | row_count | INTEGER | NOT NULL，非负 |
| import_job | accepted_count | INTEGER | NOT NULL，非负 |
| import_job | duplicate_count | INTEGER | NOT NULL，非负 |
| import_job | error_count | INTEGER | NOT NULL，非负 |
| import_job | extractor | TEXT | 可空，csv_parser、ocr、stt |
| import_job | extractor_version | TEXT | 可空 |
| import_job | created_at | TIMESTAMP | NOT NULL |
| review_queue | review_id | TEXT | PK，review_ 前缀 |
| review_queue | import_job_id | TEXT | NOT NULL，FK import_job |
| review_queue | draft_id | TEXT | NOT NULL |
| review_queue | status | TEXT | pending、approved、rejected、expired |
| review_queue | confidence | DECIMAL | 0 到 1，未知为 null |
| review_queue | evidence_refs | JSON | NOT NULL |
| review_queue | assigned_to | TEXT | 可空 |
| review_queue | revision | INTEGER | NOT NULL |
| confirmation_ticket | ticket_id | TEXT | PK，ticket_ 前缀 |
| confirmation_ticket | draft_id | TEXT | NOT NULL |
| confirmation_ticket | token_hash | TEXT | NOT NULL，只存 hash |
| confirmation_ticket | actor_id | TEXT | NOT NULL |
| confirmation_ticket | entrypoint | TEXT | native、webview、cli、mcp |
| confirmation_ticket | permission_level | TEXT | R、D、C |
| confirmation_ticket | summary_hash | TEXT | NOT NULL |
| confirmation_ticket | expected_revision | INTEGER | NOT NULL |
| confirmation_ticket | expires_at | TIMESTAMP | NOT NULL |
| confirmation_ticket | status | TEXT | issued、accepted、expired、revoked、consumed |
| confirmation_ticket | created_at | TIMESTAMP | NOT NULL |

### 2.4 外键、索引和唯一约束

| 表 | 外键 | 必需索引 | 唯一约束 |
|---|---|---|---|
| ledger_entries | account_id、category_id、import_batch_id、lineage_id | business_date、status、account_id、match_fingerprint | UNIQUE(source_id, external_ref)（external_ref 非空） |
| subscriptions | account_id、source_id | lifecycle_status、next_renewal_at | source_id + merchant_name + plan_name |
| goals | source_id | status、target_date、priority_rank | 部分唯一 priority_rank WHERE status IN (active,overdue) |
| assets | account_id、valuation_source_id | valuation_status、valuation_at | account_id + asset_id |
| liabilities | account_id | link_status、due_on | liability_id |
| health_readings | source_id | metric + observed_at、status | source_id + observed_at + metric |
| event_cases | resource_refs 不建关系 FK | status + severity、detected_at | open dedupe_key |
| audit_events | 无跨域强 FK，保留 resource_refs | trace_id、occurred_at、action | event_hash、idempotency_key + action |
| import_jobs | source_id | status、content_hash | content_hash + source_id |
| review_queue | import_job_id | status、assigned_to | import_job_id + draft_id |
| confirmation_tickets | draft_id | status、expires_at | token_hash、draft_id + issued |

所有连接必须执行 PRAGMA foreign_keys=ON。目标唯一性使用部分唯一索引 goals_active_priority(priority_rank) WHERE status IN (active,overdue)，不得把 priority_rank 与 status 组成全局唯一约束。删除策略默认 RESTRICT。需要保留历史的实体使用 archived、ended 或 excluded 状态，不用物理删除。

## 3. Go 四层接口

### 3.1 Domain 类型

Domain 包不依赖 database/sql、MyGo、MCP 或 CLI。

~~~go
type IntentContext struct {
    RequestID string
    AsOf time.Time
    Timezone string
    DataScope string
    Formula string
}

type Envelope[T any] struct {
    RequestID string
    State string
    Data *T
    AsOf string
    Timezone string
    DataScope string
    Coverage Coverage
    Formula string
    Refs []string
    Warnings []string
    Error *Error
}

type ServiceError struct {
    Code string
    Message string
    Retryable bool
}
~~~

State 只允许 complete、empty、partial、error。Domain 返回 error 不能被 binding 静默转成 partial。

### 3.2 Store 和 Repository

~~~go
type Tx interface { Commit() error; Rollback() error }
type LedgerRepository interface {
    Insert(ctx context.Context, tx Tx, entry LedgerEntry) (bool, error)
    Get(ctx context.Context, entryID string) (LedgerEntry, error)
    Page(ctx context.Context, q EntryQuery) (EntriesPageData, error)
    CountByDedupe(ctx context.Context, dedupeKey string) (int, error)
}
type SourceRepository interface {
    Get(ctx context.Context, id string) (Source, error)
    Coverage(ctx context.Context, q CoverageQuery) (Coverage, error)
}
type ImportRepository interface {
    CreateJob(ctx context.Context, job ImportJob) error
    UpdateJob(ctx context.Context, id string, patch JobPatch) error
    GetReview(ctx context.Context, id string) (ReviewItem, error)
}
type AuditRepository interface {
    Append(ctx context.Context, event AgentAudit) error
    Head(ctx context.Context) (string, error)
    Verify(ctx context.Context, from, to time.Time) error
}
~~~

Repository 不返回 UI 文案，不做金额聚合，不接受任意 SQL。所有写入方法必须显式接收 transaction 或由 UnitOfWork 提供事务。

### 3.3 Domain service

~~~go
type LedgerService interface {
    MtdExpense(ctx context.Context, in MtdExpenseInput) (Envelope[MtdExpense], error)
    Today(ctx context.Context, in TodayInput) (Envelope[TodayData], error)
    EntriesPage(ctx context.Context, in EntriesPageInput) (Envelope[EntriesPageData], error)
    Draft(ctx context.Context, in DraftLedgerInput) (Envelope[LedgerDraft], error)
    Confirm(ctx context.Context, in ConfirmInput) (Envelope[CommitReceipt], error)
}
type ImportService interface {
    Preview(ctx context.Context, in ImportInput) (Envelope[ImportPreview], error)
    Commit(ctx context.Context, in TicketCommitInput) (Envelope[CommitReceipt], error)
    Status(ctx context.Context, jobID string) (Envelope[ImportJobStatus], error)
}
type PlanningService interface {
    Goals(ctx context.Context, in GoalsInput) (Envelope[GoalsScreen], error)
    Simulate(ctx context.Context, in SimulateInput) (Envelope[SimulateResult], error)
}
type BalanceService interface {
    Snapshot(ctx context.Context, in BalanceInput) (Envelope[BalanceSheetScreen], error)
}
~~~

Service 层固定 as_of 一次，选择 formula，调用 aggregation，计算 coverage，并把 refs 和 warnings 放入同一 Envelope。任何服务不得把空结果降级成 0。

### 3.4 Binding 层

MyGo、CLI 和 MCP adapter 只做参数解析、permission 检查、request_id 传递、service 调用、Envelope 序列化和 transport error 映射。它们不能直接调用 Repository，也不能重新计算 amount_minor、ratio、net worth 或 annualized。

| Binding | 同步接口 | 异步接口 | 错误映射 |
|---|---|---|---|
| native | Today、Workspace、ticket 读取 | Import、backup、restore | 保留 code/retryable |
| webview | 页面 query、列表分页 | 图片/语音 job status | 只消费 Envelope |
| CLI | query、draft、confirm | import、backup、audit verify | 非零退出码对应稳定 code |
| MCP | read tools、draft | long job、audit query | MCP error 与 service error 双层保留 |

## 4. 查询、事务和幂等

### 4.1 查询快照

每个 intent 在 service 入口生成或校验 as_of。所有 repository 查询使用同一 snapshot context。查询结果带 formula、coverage、refs 和 warnings。跨服务组合时禁止分别取当前时间。

### 4.2 事务边界

- 单条 entry confirm：一个事务写状态、revision、receipt、audit。
- CSV 批量 commit：一个 import batch 事务，行级失败进入 failure report，整体规则由 ImportJob 冻结。
- 图片/语音：解析不持有数据库事务，只有 ticket commit 持有短事务。
- schema migration：独占迁移锁，备份在事务外，schema_version 在事务内最后写入。
- audit append：与业务写入同一事务，不能先写业务再异步补 audit。
- backup：暂停 writer 后执行一致性快照，恢复必须停 writer 并校验。

### 4.3 幂等键规则

- 所有外部写操作必须带 idempotency_key，长度 16 至 200 个 ASCII 字符。
- 服务按 actor_id + entrypoint + action + idempotency_key 建唯一键。
- 相同 key、相同 canonical input 返回原 receipt，不重复写入。
- 相同 key、不同 input_hash 返回 YUNSHU_IDEMPOTENCY_CONFLICT。
- retryable 错误可以用同一 key 重试。outcome_unknown 必须先查 receipt 和 AgentAudit。
- dedupe_key 处理内容重复，idempotency_key 处理请求重放，两者不能互相替代。

### 4.4 错误码

| code | retryable | 语义 |
|---|---:|---|
| YUNSHU_INVALID_ARGUMENT | 否 | 字段、日期或枚举非法 |
| YUNSHU_INVALID_RANGE | 否 | from 晚于 to |
| YUNSHU_CURRENCY_MIXED | 否 | 未提供汇率快照的混币种聚合 |
| YUNSHU_NOT_FOUND | 否 | 资源不存在 |
| YUNSHU_PERMISSION_DENIED | 否 | capability 不允许 |
| YUNSHU_REVISION_CONFLICT | 否 | expected_revision 不匹配 |
| YUNSHU_IDEMPOTENCY_CONFLICT | 否 | 同 key 的输入不同 |
| YUNSHU_DUPLICATE | 否 | 已有相同来源记录 |
| YUNSHU_STORAGE_BUSY | 是 | SQLite 暂时锁定 |
| YUNSHU_STORAGE_UNAVAILABLE | 是 | 存储暂时不可用 |
| YUNSHU_IMPORT_RETRYABLE | 是 | 临时解析或下载错误 |
| YUNSHU_FORMULA_UNSUPPORTED | 否 | 无法重放历史公式 |

## 5. 状态机

### 5.1 ImportJob

~~~text
queued -> parsing -> drafted -> reviewing -> committed
queued -> cancelled
parsing -> failed -> queued
reviewing -> failed
reviewing -> cancelled
~~~

retry 使用新 attempt_id，原 job 保留。进入 committed 的条件是所有可提交 draft 已有 ticket，计数可解释，batch 事务成功。失败不能伪装成 committed。

### 5.2 ReviewQueue

~~~text
pending -> approved -> ticket_issued -> removed
pending -> rejected
pending -> expired
approved -> rejected
~~~

approved 只表示人工完成内容审核，仍需 ConfirmationTicket。ReviewQueue 永不直接改变 confirmed ledger。

### 5.3 ConfirmationTicket

~~~text
issued -> accepted -> consumed
issued -> expired
issued -> revoked
~~~

ticket 绑定 draft_id、summary_hash、expected_revision、actor_id、entrypoint、permission_level 和 expires_at。任何 draft 字段或 revision 变化都使旧 ticket 无效。同一 idempotency_key 重放返回原 receipt。

### 5.4 AgentAudit

~~~text
created -> chained
chained -> superseded
~~~

AgentAudit 是 append-only。撤销写新事件引用原 audit_id，不能删除或覆盖原事件。event_hash 等于 SHA-256(canonical_json(event_without_event_hash) 加 prev_event_hash)。

### 5.5 Ledger draft

~~~text
pending -> confirmed
pending -> excluded
confirmed -> excluded
excluded -> pending
~~~

状态转换要求 expected_revision、reason、actor 和 audit。confirmed 记录不能由 Agent 直接覆盖。

## 6. 导入、lineage 和人工确认

### 6.1 CSV

CSV adapter 使用现有 ImportMapping、PreviewCSV 和 CommitImport，但外层必须创建 ImportJob。每行保存 raw_row、locator、file_hash、source_id、lineage_id。解析失败留在 failure report，不进入 ledger。

### 6.2 图片

图片默认本地处理。数据库与 audit_events 永不保存原图正文。票据原图进入本地加密对象存储，默认保留 30 天，确认时可选择立即删除。只保存 content_hash、mime、尺寸、capture 时间和 storage_ref。OCR 结果是 draft candidate，字段 confidence 和 evidence_ref 逐字段保存。低置信度、金额方向不明、重复候选一律 pending。删除动作写入 audit_events。

### 6.3 语音

语音先生成短期 job。STT 原文只存在本地临时目录，数据库与 audit_events 不保存音频正文。解析后的金额、日期、商户、分类和 confidence 写 draft。确认或取消后 24 小时清除，离线未确认任务最多保留 7 天后自动删除，删除动作由 audit_events 追溯。

### 6.4 dedupe 与 lineage

lineage 记录 source_id、content_hash、locator、raw_label、raw_row、imported_at。lineage immutable。dedupe_key 按 source、amount、business_date、规范化商户和外部引用构造。重复候选进入 ReviewQueue，不能覆盖 confirmed。

### 6.5 confirmation

用户在 native、webview、CLI 或 MCP 看到同一 draft 摘要、证据和影响范围后，才能接受 ticket。commit 事务同时更新 ledger status、revision、receipt、ImportJob 计数和 AgentAudit。任何一步失败整体 rollback。

## 7. 迁移、备份和恢复兼容矩阵

| 来源版本 | 目标版本 | 兼容方式 | 允许操作 | 回滚 |
|---|---|---|---|---|
| schema v1 | v2 source/account/category 索引 | expand，旧读兼容 | 只读和 CSV | 恢复 v1 备份 |
| v2 | v3 ImportJob/ReviewQueue | adapter 双写 job | preview、pending | 关闭新 adapter |
| v3 | v4 Envelope adapter | binding 双读 | 只读 | feature flag 回旧 Meta |
| v4 | v5 subscription/goal | 空表先行 | 只读 intent | 禁用 intent |
| v5 | v6 asset/liability | 外键和 valuation source | 展示来源 | 恢复备份 |
| v6 | v7 health/anomaly | quality/status 审核 | 读数和提示 | 禁用读数 intent |
| v7 | v8 agent_audit/ticket | append-only 旁路 | draft、confirm | draft 过期，历史不回滚 |

每次迁移前写 manifest：migration_id、from_version、to_version、db_hash_before、backup_ref、started_at。每次迁移后写 db_hash_after、row_counts、foreign_key_check、integrity_check 和 audit_head_hash。schema_version 只在事务成功后递增。

## 8. 四类消费者共享契约

### 8.1 native

native 只调用 Go binding。Today 使用同步 read intent，导入、备份和恢复使用异步 job。native 显示四态 envelope，并将 retryable 映射为重试动作。native 不打开 SQLite 文件，不读 repository。

### 8.2 webview

webview 通过生成的 typed IPC 调 service。页面只能使用 data 字段和 envelope 元数据，不能从 rows 重新计算总额。图表只消费已聚合序列。路由 intent 由 native owner 下发。

### 8.3 CLI

CLI 的 json 输出与 Envelope 相同。查询使用 R 权限，draft 使用 D 权限，confirm 使用 C 权限。命令退出码必须保留错误码语义，retryable 只允许有限重试。

### 8.4 MCP

MCP tools/list 公布 inputSchema、readOnlyHint、destructiveHint、idempotentHint、permission_level 和 confirmation 要求。MCP adapter 只调用 service，不直接 SQL。stdio/loopback 默认，本地 token capability 仍必检。

## 9. 取舍、待定和 v1 不做

### 9.1 v1 明确不做

- PostgreSQL、云端多主同步、跨设备实时冲突合并。
- 自动投资交易、自动调仓、券商下单和资金划转。
- 无确认批量提交、任意 SQL、Agent 直接写库。
- 健康医疗诊断、风险医学结论和自动处方。
- 把 mock Planner 快照解释为真实投资建议。

### 9.2 云端视觉识别

默认本地优先，因为票据原图和语音包含高敏感信息，本地路径不需要上传，也能在离线状态保留 pending。只有本地 OCR 失败、用户显式开启、设备已配对、数据完成脱敏并展示费用与隐私提示时，才允许云端识别。云端结果仍只能进入 draft，不能自动 confirmed。

### 9.3 能算与只能展示

| 数据 | v1 可计算 | v1 只能展示来源 |
|---|---|---|
| 目标 | progress、remain、required_monthly、projected_date、feasibility | 未提供现金流和收益假设时的“能否买得起”结论 |
| 投资 | 已有数量和价格快照的 market_value、net_worth 组成 | 缺价格源、stale 或跨币种时的收益、未来回报和交易建议 |
| 负债 | 已确认余额、短期到期和债务服务比 | unlinked balance、未知利率下的真实利息和偿还建议 |
| 健康读数 | observed accepted 的均值、中位数和窗口聚合 | 医疗诊断、异常病因和治疗建议 |
| 异常 | duplicate、coverage_gap、stale 等规则事件 | 自动判定用户意图或自动修复 |

### 9.4 待定项

- 多用户家庭账户的 owner/member 权限模型。
- 远程配对设备撤销和密钥轮换 API。
- 图片原文是否允许用户主动保留，以及加密存储格式。
- 跨币种汇率 provider、快照保存和历史重算策略。
- health_reading 的单位换算表和实验室参考区间来源。

## 10. 观测性与完成定义

### 10.1 日志字段

request_id、trace_id、intent、actor_type、entrypoint、formula、state、duration_ms、retry_count、source_refs、error_code、migration_id。日志禁止完整票据原图、音频原文和未经脱敏的账单全文。

### 10.2 审计字段

AgentAudit 必须包含 audit_id、trace_id、actor_type、entrypoint、action、resource_refs、idempotency_key、expected_revision、permission_used、evidence_refs、prev_event_hash、event_hash 和 created_at。

### 10.3 备份恢复验收

恢复顺序固定为：停 writer → 恢复 DB → PRAGMA integrity_check → PRAGMA foreign_key_check → schema_version → entry count/hash → audit hash chain → aggregation fixtures。目标 RPO 不超过 24 小时、RTO 不超过 30 分钟。未完成演练前只能称为开发备份。

### 10.4 完成清单

- [ ] schema v2-v8 每步有 migration manifest、备份和回滚证据。
- [ ] Repository 不暴露任意 SQL，service 统一输出 Envelope。
- [ ] 所有导入类型进入 ImportJob、ReviewQueue 和 pending。
- [ ] ConfirmationTicket 与业务事务同提交，AgentAudit append-only。
- [ ] native、webview、CLI、MCP 使用同一字段、formula 和错误码。
- [ ] backup/restore 有真实命令输出和聚合 fixture 对账。

## 11. 后续施工任务

下一项最应该派的工程任务是 P1/P2 存储安全与 source-account-category 迁移适配器。它应只负责备份 manifest、迁移 checksum、外键对账和 repository 读路径，不同时改 Envelope 或 UI。完成后再派 P5 Envelope adapter，使 native 和 webview 真正共享 SQLite-backed service。
