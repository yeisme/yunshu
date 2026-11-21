# 云枢领域模型

> 所有字段均为逻辑存储定义。TEXT 表示 UTF-8 字符串，INTEGER 表示有界 64 位整数，BOOLEAN 表示布尔值，TIMESTAMP 表示带 offset 的 RFC 3339 时间，DATE 表示业务日，JSON 表示经过 schema 校验的对象。除非另有说明，主键为 TEXT NOT NULL。

## 1. 公共约束

| 字段 | 类型 | 约束 |
|---|---|---|
| id | TEXT | PRIMARY KEY，不可变，域前缀唯一 |
| created_at | TIMESTAMP | NOT NULL，写入时生成 |
| updated_at | TIMESTAMP | NOT NULL，只能增加 |
| revision | INTEGER | NOT NULL DEFAULT 1，正整数，乐观锁 |
| source_refs | JSON | NOT NULL，至少一个来源引用或显式空原因 |
| metadata | JSON | NOT NULL DEFAULT {}，只存扩展字段 |

所有金额字段成对定义。amount_minor INTEGER NOT NULL，必须 >= 0。currency TEXT NOT NULL，必须匹配 ISO 4217 大写三字母。方向另存枚举，不能用负数表达方向。

## 2. 账目 ledger_entry

### 2.1 字段

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| entry_id | TEXT | PRIMARY KEY，格式 led_... |
| occurred_at | TIMESTAMP | NOT NULL，原始发生时间，保留 offset |
| business_date | DATE | NOT NULL，按 Asia/Shanghai 从 occurred_at 派生，不接受客户端覆盖 |
| amount_minor | INTEGER | NOT NULL，>= 0，最小货币单位 |
| currency | TEXT | NOT NULL，ISO 4217，第一施工切片只对 CNY 汇总 |
| direction | TEXT | NOT NULL，expense|income|refund|transfer |
| account_id | TEXT | NOT NULL，引用 account.account_id |
| category_id | TEXT | 可空，引用 category.category_id，空值显示未归类 |
| merchant_name | TEXT | 可空，规范化前原名另存于 lineage |
| note | TEXT | 可空，输入按 untrusted_text 处理 |
| status | TEXT | NOT NULL，pending|confirmed|excluded |
| pending_reason | TEXT | pending 时必填，missing_evidence|amount_inferred|source_conflict|duplicate_candidate|invalid_mapping |
| confirmed_at | TIMESTAMP | confirmed 时必填，其余为空 |
| excluded_reason | TEXT | excluded 时必填，duplicate|not_personal|user_excluded|reversed |
| dedupe_key | TEXT | NOT NULL，保留来源指纹、金额、业务日、商户规范名组成的匹配指纹，不设全局 UNIQUE |
| match_fingerprint | TEXT | NOT NULL，非唯一索引，跨来源疑似重复进入 pending |
| external_ref | TEXT | 可空，同来源外部引用；非空时与 source_id 组成硬幂等键 |
| import_batch_id | TEXT | 可空，手工补录为空，导入记录必填 |
| lineage_id | TEXT | NOT NULL，引用 lineage_record.lineage_id |
| external_ref | TEXT | 可空，同来源内唯一 |

### 2.2 约束

- amount_minor=0 允许退款或零额调整，但不能用零额表达缺失。
- direction=expense 才进入支出聚合。refund 作为负向抵减，仍保留正的 amount_minor。
- status=pending 与 status=excluded 永不进入确认合计。
- occurred_at 在当前查询时刻之后的账目不进入已发生统计。未来账目可进入提醒，但必须标 future。
- 原始金额、原始商户、原始行不能覆盖写入。修正通过新 lineage 或状态事件完成。同来源 external_ref 重放不得新建第二条确认账；跨来源相似记录必须保留并进入 duplicate_candidate pending。

### 2.3 状态机

~~~text
pending -> confirmed       用户提供证据或修正字段
pending -> excluded        用户标重复/不计入
confirmed -> excluded      发现重复或撤销，必须写原因
excluded -> pending         只有重新审查流程可恢复，保留原 excluded 事件
confirmed -> confirmed      允许幂等重复请求，revision 不重复递增
~~~

任何状态转换要求 expected_revision。转换事件必须记录 actor_type、reason、occurred_at 和 audit_id。

## 3. 账户 account

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| account_id | TEXT | PRIMARY KEY，格式 acct_... |
| name | TEXT | NOT NULL，同一 owner 下唯一，长度 1–120 |
| account_type | TEXT | NOT NULL，bank|card|wallet|cash|service|investment|other |
| institution | TEXT | 可空，来源机构显示名 |
| currency | TEXT | NOT NULL，默认账目货币，ISO 4217 |
| last4 | TEXT | 可空，仅允许 4 位数字，默认不向 Agent 暴露 |
| status | TEXT | NOT NULL，active|archived |
| source_id | TEXT | 可空，引用来源 |
| opened_on | DATE | 可空，不猜未知日期 |
| closed_on | DATE | 可空，必须不早于 opened_on |

账户归属是单用户 profile。多用户共享、权限成员和家庭账户为待定，不在本规格发明字段。

## 4. 分类 category

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| category_id | TEXT | PRIMARY KEY，格式 cat_... |
| name | TEXT | NOT NULL，同 owner 唯一，长度 1–64 |
| kind | TEXT | NOT NULL，expense|income|transfer |
| is_system | BOOLEAN | NOT NULL，系统十类为 true |
| sort_order | INTEGER | NOT NULL，非负整数 |
| status | TEXT | NOT NULL，active|archived |

首版系统分类沿用 docs/03 的十类。自定义分类是否开放属于待定，不能因为 UI 有规则管理就自动承诺。

## 5. 归类规则 classification_rule

| 字段 | 类型 | 约束 |
|---|---|---|
| rule_id | TEXT | PRIMARY KEY |
| matcher_type | TEXT | NOT NULL，merchant_exact|merchant_contains|source_exact |
| matcher_value | TEXT | NOT NULL，非空，按 Unicode 规范化 |
| category_id | TEXT | NOT NULL，引用分类 |
| priority | INTEGER | NOT NULL，越小越先，非负 |
| enabled | BOOLEAN | NOT NULL DEFAULT TRUE |
| confirmed_count | INTEGER | NOT NULL DEFAULT 0，非负 |
| created_by | TEXT | NOT NULL，user|system |
| revision | INTEGER | NOT NULL DEFAULT 1 |

冲突规则按优先级、创建时间、精确匹配优先级解决。仍无法唯一命中时账目保持未归类，并进入待确认原因 invalid_mapping。

## 6. 订阅 subscription

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| subscription_id | TEXT | PRIMARY KEY，格式 sub_... |
| merchant_name | TEXT | NOT NULL |
| plan_name | TEXT | 可空，未知不猜 |
| currency | TEXT | NOT NULL |
| price_minor | INTEGER | 可空，未知周期或变额时为空 |
| billing_period | TEXT | NOT NULL，weekly|monthly|quarterly|half_yearly|yearly|irregular|unknown |
| period_days | INTEGER | 可空，>0，只在观察到具体周期时写入 |
| started_on | DATE | 可空，未知时为空而非推测 |
| trial_until | DATE | 可空，必须不早于 started_on |
| next_renewal_at | TIMESTAMP | 可空，只有周期证据足够才生成 |
| next_amount_minor | INTEGER | 可空，预计金额不进入已发生合计 |
| cancel_effective_at | TIMESTAMP | 可空 |
| lifecycle_status | TEXT | NOT NULL，trial|active|cancelled_pending_end|suspected_stopped|ended |
| utilization_label | TEXT | 可空，frequent|occasional|unused，未标记不计算利用率 |
| revision | INTEGER | NOT NULL DEFAULT 1 |

状态机：trial -> active -> cancelled_pending_end -> ended。active -> suspected_stopped 仅在连续两期缺扣且用户确认前；重新扣款可回到 active 并产生异常候选。cancelled_pending_end 在付费期结束前仍可用。已退仍扣必须创建异常事件单。

## 7. 事件单 event_case

界面称“异常”，数据层称事件单，以避免与账目事件混淆。

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| case_id | TEXT | PRIMARY KEY，格式 case_... |
| kind | TEXT | NOT NULL，threshold|duplicate|unknown_merchant|amount_change|source_gap|cancelled_but_charged|expiry_risk|offline|backup_stale|capacity_projection|reading_out_of_range |
| domain | TEXT | NOT NULL，money|subscription|device|reading|asset |
| severity | TEXT | NOT NULL，urgent|attention|notice |
| detected_at | TIMESTAMP | NOT NULL |
| status | TEXT | NOT NULL，detected|open|resolved|ignored|observing|archived |
| dedupe_key | TEXT | NOT NULL，同一未关闭问题唯一 |
| summary | TEXT | NOT NULL，可读短句 |
| related_entry_ids | JSON | NOT NULL DEFAULT [] |
| related_entity_refs | JSON | NOT NULL DEFAULT [] |
| evidence_refs | JSON | NOT NULL，至少一项或 missing |
| observe_until | TIMESTAMP | 可空，observing 时必填 |
| resolution_reason | TEXT | resolved|ignored 时必填 |
| resolved_at | TIMESTAMP | resolved|ignored|archived 时必填 |
| revision | INTEGER | NOT NULL DEFAULT 1 |

状态机：detected -> open -> resolved|ignored|observing；observing -> open 在复查条件仍成立时发生；resolved|ignored -> archived 至少 30 天后。重复检测只追加证据，不新建相同 dedupe_key 的开放事件单。

## 8. 资产 asset

资产模型只保留接口需要的事实，不承诺第一版投资执行。

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| asset_id | TEXT | PRIMARY KEY，格式 ast_... |
| asset_type | TEXT | NOT NULL，security|cash|property|other |
| account_id | TEXT | NOT NULL，引用账户，必须为 investment 或 cash 类型 |
| symbol | TEXT | 可空，证券资产建议填交易代码 |
| quantity_decimal | TEXT | 可空，定点数量，禁止浮点序列化 |
| cost_minor | INTEGER | 可空，成本货币最小单位 |
| market_value_minor | INTEGER | 可空，估值时点金额 |
| currency | TEXT | NOT NULL |
| valuation_at | TIMESTAMP | 可空，与估值同时存在 |
| price_source | TEXT | 可空，来源引用，不可伪装实时 |
| stale_after_seconds | INTEGER | 可空，>0 |
| valuation_status | TEXT | NOT NULL，observed|stale|unavailable|pending |
| source_refs | JSON | NOT NULL |

没有价格源时 market_value_minor 必须为空并返回 unavailable。跨币种市值、交易损益和净资产聚合为待定。

## 9. 设备 device

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| device_id | TEXT | PRIMARY KEY，格式 dev_... |
| name | TEXT | NOT NULL，长度 1–120 |
| device_type | TEXT | NOT NULL，server|nas|phone|computer|other |
| endpoint_ref | TEXT | 可空，不保存明文凭据 |
| status | TEXT | NOT NULL，active|paused|retired |
| last_probe_at | TIMESTAMP | 可空 |
| last_success_at | TIMESTAMP | 可空 |
| consecutive_failures | INTEGER | NOT NULL DEFAULT 0，非负 |
| backup_last_success_at | TIMESTAMP | 可空 |
| disk_used_bytes | INTEGER | 可空，非负 |
| disk_total_bytes | INTEGER | 可空，正数且不小于 used |
| source_refs | JSON | NOT NULL |

设备离线判定采用 plan-v6 的连续 3 次失败，探测间隔不由本模型强行规定。磁盘容量推算没有来源时状态为 unavailable。

## 10. 读数 reading

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| reading_id | TEXT | PRIMARY KEY，格式 rd_... |
| metric | TEXT | NOT NULL，weight|sleep_duration|sleep_start|exercise|water|lab_value|other |
| value_decimal | TEXT | 可空，定点值，未知时为空 |
| unit | TEXT | NOT NULL，如 kg、minute、ml |
| observed_at | TIMESTAMP | NOT NULL |
| device_id | TEXT | 可空，引用设备或采集端 |
| reference_range_low | TEXT | 可空，必须与 high 同时存在 |
| reference_range_high | TEXT | 可空，必须不小于 low |
| quality | TEXT | NOT NULL，observed|estimated|invalid |
| status | TEXT | NOT NULL，accepted|pending|excluded |
| source_refs | JSON | NOT NULL |

estimated 读数不得进入需要实测证据的默认聚合，除非查询显式请求并在结果中标记。健康阈值不由云枢解释成医学结论，越界只创建提示级事件单。

## 11. 来源、凭据、导入批次和审计

### source

source_id TEXT PRIMARY KEY，name TEXT NOT NULL，source_type TEXT NOT NULL（csv|ofx|health_connect|probe|manual|other），last_success_at TIMESTAMP，coverage_start DATE，coverage_end DATE，status TEXT NOT NULL（active|stale|failed|never_succeeded），credential_ref TEXT 可空，metadata JSON NOT NULL。

### lineage_record

lineage_id TEXT PRIMARY KEY，source_id TEXT NOT NULL，content_hash TEXT NOT NULL，locator TEXT NOT NULL（文件行、JSON path 或外部引用），raw_label TEXT 可空，imported_at TIMESTAMP NOT NULL，immutable BOOLEAN NOT NULL DEFAULT TRUE。相同 source_id + content_hash + locator 幂等。

### import_batch

import_batch_id TEXT PRIMARY KEY，source_id TEXT NOT NULL，file_name TEXT 可空，file_hash TEXT 可空，encoding TEXT 可空，status TEXT NOT NULL（preview|applied|failed|rolled_back），row_count INTEGER NOT NULL DEFAULT 0，accepted_count INTEGER NOT NULL DEFAULT 0，pending_count INTEGER NOT NULL DEFAULT 0，duplicate_count INTEGER NOT NULL DEFAULT 0，error_count INTEGER NOT NULL DEFAULT 0，started_at TIMESTAMP NOT NULL，finished_at TIMESTAMP。

### audit_event

audit_id TEXT PRIMARY KEY，trace_id TEXT NOT NULL，actor_type TEXT NOT NULL（user|agent|scheduler|system|rule），actor_id TEXT NOT NULL，entrypoint TEXT NOT NULL（ui|mcp|cli|scheduler），action TEXT NOT NULL，resource_type TEXT NOT NULL，resource_ids JSON NOT NULL，permission_used TEXT NOT NULL，idempotency_key TEXT 可空，before_hash TEXT 可空，after_hash TEXT 可空，evidence_refs JSON NOT NULL，prev_event_hash TEXT 可空，event_hash TEXT NOT NULL，occurred_at TIMESTAMP NOT NULL。

审计记录追加写入，任何确认、反向记录、订阅变更、异常处置和 Agent 调用必须有审计事件。

## 12. 摊销切片 amortization_slice

摊销是账目在统计期间的分配视图，不是新的现金流账目。每个切片都引用一个已确认源账，不能独立改变现金合计。

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| slice_id | TEXT | PRIMARY KEY，格式 am_... |
| source_entry_id | TEXT | NOT NULL，引用 confirmed ledger_entry |
| period_start | DATE | NOT NULL |
| period_end | DATE | NOT NULL，必须不早于 period_start |
| amount_minor | INTEGER | NOT NULL，非负，按同一货币分配 |
| currency | TEXT | NOT NULL，必须等于源账 currency |
| method | TEXT | NOT NULL，straight_line|custom |
| schedule_hash | TEXT | NOT NULL，预览与应用幂等 |
| remainder_minor | INTEGER | NOT NULL DEFAULT 0，只允许最后切片承接舍入余数 |
| status | TEXT | NOT NULL，preview|applied|voided |
| source_refs | JSON | NOT NULL，包含源账和预览快照 |

所有切片 amount_minor 之和必须等于源账 amount_minor。未来期间可出现在提醒或摊销预览，不能进入现金制已发生支出。源账被 excluded 后，相关 applied 切片只能标 voided 并保留审计，不能静默删除。

## 13. 关系完整性

账目到账户、分类、来源、lineage 和导入批次使用外键或等价存在性检查。订阅通过 merchant_name、source_refs 和观察到的账目序列关联账目，但关联不能覆盖账目的 account_id。事件单的 related_entry_ids、related_entity_refs 和 evidence_refs 必须引用存在对象或显式标记 missing。设备与读数的 device_id 可空，空值代表手工来源，不代表读数为零。
