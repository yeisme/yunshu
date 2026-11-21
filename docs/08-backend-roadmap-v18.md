# 云枢后端施工路线图 v18

任务编号：T-yunshu-v18-backend-spec

## 0. 施工目标与当前边界

本路线把 SQLite 持久化、CSV 导入、统一数据契约、native/webview 消费边界和 Agent 写操作收敛成可执行的后端计划。文档只规划施工，不修改生产代码。

当前权威工程是 web/。commit a9375e6 已加入 SQLite store、schema v1、CSV preview/commit 和 lineage。commit d666352 验证了 native chart 能力，commit a1a8e05 加入 native shell。契约冻结在 design/contract/CONTRACT.md 和四套 fixture。native shell 仍没有真正复用 web 的 SQLite DB，这一点保持为未完成差距。

### 当前实现证据

| 层 | 已有实现 | 证据 | 当前限制 |
|---|---|---|---|
| SQLite | schema_version、ledger_entries、ledger_sources、ledger_accounts、ledger_categories、import_batches、lineage_records、metadata | web/schema.sql、web/store.go | schema v1 只覆盖账目与导入基础 |
| 导入 | CSV header mapping、preview draft、file hash、dedupe_key、lineage、commit transaction | web/import.go、web/import_test.go | 图片/语音尚未进入统一 ImportJob |
| 聚合 | Ledger 月、日、周、月趋势、分类、pending、Today | web/ledger.go、spec/aggregation.md | 返回旧 Meta，不是新 Envelope |
| Binding | Ledger、Planner、BalanceSheet、Workspace、Importer | web/main.go、web/src/mygo.ts | native shell 尚未调用同一 DB binding |
| Agent | MCP/CLI/Skill 的设计和权限等级 | design/agent-integration.md、design/backend-agent-design.md | 领域写接口尚未落地 |
| 迁移 | Store.Migrate 使用 schema_version 和单事务 | web/store.go | 只有 v1，没有分阶段备份与恢复门禁 |

## 1. 阶段依赖总表

| 阶段 | 目标 | 依赖 | 迁移策略 | 回滚点 | 机器验收 |
|---|---|---|---|---|---|
| BE-P0 | 现状基线与契约接线 | 无 | 只读盘点，不写库 | 不产生 schema 变更 | go test、fixture JSON 校验 |
| BE-P1 | 存储安全基线 | BE-P0 | schema v1 原样备份，新增 backup manifest；最小 audit_events 进入 schema v2 | 恢复 v1 DB 与 manifest | integrity_check、foreign_key_check |
| BE-P2 | 账户/分类/来源归一化 | BE-P1 | expand，新增表和索引，双读旧 ledger | 删除未引用新表，保留原 ledger | FK、唯一键、行数和 hash 对账 |
| BE-P3 | ImportJob/ReviewQueue 与审计统一导入 | BE-P1、BE-P2 | expand/contract，旧 CSV 适配器写新 job，补齐 audit_events | 切回 CSV adapter，pending 不丢 | preview、retry、dedupe、确认测试 |
| BE-P4 | Domain/Repository/Service/Binding 分层 | BE-P2、BE-P3 | 先旁路读取，再切 binding | binding 回退旧 service | 同快照聚合逐字段相等 |
| BE-P5 | Envelope 与双形态共享服务 | BE-P4 | 旧 Meta adapter 与 v1 Envelope 双读 | feature flag 回旧 Meta | 四 fixture 解码和错误快照 |
| BE-P6 | 目标/资产/负债/读数/事件单实体 | BE-P2、BE-P4、R7 门 | 每实体一迁移，外键先行；只有 R7 真实来源样本评审通过才解锁 | 关闭 intent，保留表和备份 | checksum、FK、聚合不变式 |
| BE-P7 | Agent draft→ticket→commit | BE-P3、BE-P4、BE-P5 | 新表旁路写 draft，确认后事务提交 | 未确认 draft 过期，不回滚历史 | 幂等、revision、审计链 |
| BE-P8 | 观测性与恢复演练 | BE-P1–BE-P7 | append-only audit、backup manifest、metrics | 最近校验通过的备份恢复 | restore smoke、RPO/RTO |

依赖主线为 BE-P0 → BE-P1 → BE-P2 → BE-P3 → BE-P4 → BE-P5 → BE-P7 → BE-P8。BE-P6 在 BE-P4 后并行，但受 R7 真实来源门禁，不能阻塞账本和导入上线。

## 2. BE-P0 基线与契约接线

### 范围

- 将 design/contract/CONTRACT.md 作为 route intent、Envelope、四态和 formula 的唯一入口。
- 记录当前 Meta 与新 Envelope 的差异，不在本阶段改 UI。
- 固定 as_of、timezone=Asia/Shanghai、data_scope 和 formula 映射表。
- 从 SQLite v1 读取 ledger_entry、source、account 的字段对照。

### 迁移策略

BE-P0 不执行 schema 写入。读取现有数据库的 schema_version、表名、行数和 PRAGMA integrity_check，输出 manifest。每个快照同时记录 DB 文件 hash、formula、as_of 和 source refs。

### 数据不变式

- ledger_entry 的 18 个字段和 domain-model 字段名不变。
- amount_minor >= 0，方向由 direction 表达。
- confirmed 和 refund 的 signed 金额与 spec/aggregation.md 一致。
- pending、excluded 永不进入确认合计。
- lineage_records 不可更新或删除。

### 回滚与验收

回滚只删除 BE-P0 生成的 manifest，不触碰用户 DB。

~~~sh
cd /Users/yeisme/workspace/yunshu/web
go test ./...
python3 -c 'import json,glob; [json.load(open(f)) for f in glob.glob("../design/contract/fixtures/*.json")]; print("FIXTURES_OK")'
~~~

## 3. BE-P1 存储安全基线

### 范围

- 备份 SQLite 文件和 schema_version manifest。
- 固定单连接写入、foreign_keys、busy_timeout 和事务超时。
- 为每次迁移生成 migration_id、from_version、to_version、started_at、finished_at、db_hash_before、db_hash_after。
- 对备份执行 PRAGMA integrity_check、PRAGMA foreign_key_check。

### 迁移策略

迁移采用 expand/contract。先新增结构和索引，禁止在同一版本删除旧字段。每次迁移在单独事务中执行，成功后再写 schema_version。迁移前先做冷备份，备份 hash 写入 manifest。失败时 rollback 事务并保留失败日志。

### 回滚策略

- 事务内失败：SQL rollback，schema_version 保持旧值。
- 提交后发现逻辑错误：停止新 writer，恢复最近通过 integrity_check 的备份，记录 restore audit。
- 不用 down migration 覆盖数据。需要回滚 schema 时恢复备份并重放之后确认的 append-only audit。

### 验收

~~~sh
cd /Users/yeisme/workspace/yunshu/web
go test ./... -run 'TestStoreMigration|TestStoreReopen|TestStoreReadFailure'
~~~

不变式是 schema_version 单调递增、旧表行数不减少、外键无孤儿、同一 backup manifest 的 hash 可复算。

## 4. BE-P2 账户、分类、来源归一化

### 范围与顺序

1. source：先建立 source_id 和覆盖时间，因为所有导入与 coverage 都依赖它。
2. account：再建立 account_id、currency、source_id 外键，ledger_entry.account_id 必须可解析。
3. category：建立 category_id、kind、sort_order，允许账目 category_id 为空表示未归类。
4. subscription、goal 等依赖 source/account/category 的实体延后到 BE-P6。

### 迁移策略

扫描现有 ledger_entries 的 account_id、category_id、lineage_id，缺失引用先进入 migration_review_queue，不猜造实体。已有 source 和 account 通过唯一业务键映射，冲突停止迁移。新表采用 CREATE TABLE、外键和唯一索引，旧读取继续可用，校验通过后切换 repository。

### 回滚策略与验收

回滚删除未被 ledger_entries 引用的新行和索引，不删除原始 lineage。若已补齐外键数据，回退只切读路径，保留表供审计。

~~~sh
sqlite3 YUNSHU_DB 'PRAGMA foreign_key_check; PRAGMA integrity_check;'
go test ./... -run 'TestStore|TestRealSnapshot|TestDemo'
~~~

验收不变式包括：COUNT ledger_entries 不变，SUM amount_minor 不变，COUNT DISTINCT dedupe_key 不变，所有 account/category/source FK 可解析，same snapshot 的聚合 hash 不变。

## 5. BE-P3 ImportJob、ReviewQueue 与统一导入

### 入口统一

CSV、图片和语音都先创建 ImportJob。现有 PreviewCSV 变成 adapter，图片 OCR 和语音 STT 只负责产生候选字段，不能直接写 ledger_entries。

统一流水线为：capture → normalize → lineage → dedupe → draft → review queue → confirmation ticket → commit。每一步写 job 状态和 audit event。

### 导入字段与来源 lineage

- 数据库与 audit_events 永不保存原图或音频原文。票据原图进入本地加密对象存储，默认保留 30 天，确认时可选择立即删除；音频确认或取消后 24 小时清除，离线未确认任务最多保留 7 天后自动删除。删除动作写入 audit_events，可追溯但不保留正文。
- OCR/STT 结果保存 extractor、extractor_version、confidence、raw_label 和字段级 evidence_ref。
- 每个候选账目必须带 source_id、lineage_id、import_batch_id、dedupe_key 和原始 locator。
- 同 source 的 external_ref 重复直接标为 duplicate_candidate，不能覆盖已确认记录。
- dedupe_key 重放返回原 entry_id 或原 draft_id，不能创建第二条账。

### 人工确认

pending 不进入 confirmed aggregation。用户确认时提交 expected_revision、confirmation_token、idempotency_key 和 reason。成功后同一事务写 ledger_entries 状态、revision、receipt 和 AgentAudit/人工 audit。失败时整个事务回滚。

### 迁移与回滚

先让旧 CSV 入口适配 ImportJob，保持 PreviewCSV 和 CommitImport 兼容。新图片/语音入口 feature flag 默认关闭。新流水线失败可切回 CSV adapter，已创建的 pending draft 保留，不删除 lineage。

### 验收命令

~~~sh
cd /Users/yeisme/workspace/yunshu
go test ./web -run 'TestCSV|TestImport|TestCommit|TestDedupe'
~~~

不变式是 import_job.accepted_count + duplicate_count + error_count <= row_count，任何 confirmed entry 都有 lineage，任一 source/external_ref 不会产生两个不同 entry_id。

## 6. BE-P4 四层切分与查询边界

### 四层职责

- Domain：纯 Go 类型、状态机、不依赖 SQLite、UI 或 MCP。
- Store/Repository：事务、SQL、索引、游标和 schema 版本。只返回领域对象或 storage error。
- Domain service：组合 repository 和 aggregation，固定 as_of、formula、coverage，输出 Envelope。
- Binding：MyGo、CLI、MCP 的薄适配器，只做参数校验、权限、序列化和 transport error 映射。

所有钱相关查询只能走 aggregation。Binding 不得相加 amount_minor，native/webview 不得按行重算总额，CLI/MCP 不得复制比例、摊销或净值公式。

### 同步与异步边界

- 同步：小型只读 intent、单条 draft 校验、confirmation ticket 读取，超时目标 3 秒。
- 异步：CSV/图片/语音解析、批量导入、备份、恢复、长查询和重算。返回 job_id，前端通过 query/status 或事件读取。
- 所有异步结果也使用 complete/empty/partial/error envelope。job 本身状态另外使用 queued/running/succeeded/failed/cancelled。

### 验收

~~~sh
cd /Users/yeisme/workspace/yunshu/web
pnpm run typecheck
go vet ./...
go test ./... -run 'TestRealSnapshot|TestDemoIsComparable|TestSimulate'
~~~

## 7. BE-P5 Envelope 与双形态共享服务

native 与 webview 都调用同一个 domain service。native 不直接打开 SQLite 文件，webview 不直接访问 SQL。两者只看到 binding 返回的 Envelope。

- complete：数据完整，允许显示数字。
- empty：查询成功但没有来源或记录，金额为 null，不显示 0。
- partial：有缺口，只显示已覆盖部分并展示 coverage.missing_ranges。
- error：data=null，显示错误和 retryable，不能展示旧缓存伪装成功。
- formula 不由客户端传入，服务端根据 intent 返回 canonical 版本。

版本兼容采用双阶段：先生成新 Envelope adapter，旧 Meta 仍由 compatibility adapter 提供只读；所有新页面先消费 fixtures，再切换 binding。确认新页面稳定后移除旧 Meta。禁止一份响应同时保留两套可变元数据。

### native 与 webview 的边界

native 负责 Today、壳和系统短流程。webview 负责账本、回顾、订阅、目标和 3D。共享字段包括 request_id、as_of、state、coverage、formula、refs、warnings、error。路由由 native owner 控制，webview 通过 intent 事件返回。

### 验收

~~~sh
cd /Users/yeisme/workspace/yunshu
for f in design/contract/fixtures/*.json; do python3 -c "import json;json.load(open('$f'))"; done
grep -q Envelope design/contract/CONTRACT.md && echo ENVELOPE_SPEC_OK
~~~

## 8. BE-P6 新实体扩展

BE-P6 按依赖顺序加入 subscription、goal、asset、liability、health_reading、event_case。每一张表先只读，写入口在对应状态机和审计验收完成后打开。audit_events 已在 schema v2/v3 建立。

### 依赖顺序

source → account/category → subscription/goal → asset/liability → health_reading → anomaly → agent_audit。

audit_events 可以在 BE-P3 补齐完整字段，但最小表在 BE-P1/schema v2 已建立。subscription 依赖 source/account；goal 依赖 currency、target_date 和可选 asset；asset/liability 依赖 account 和 valuation/source；health_reading 依赖 source 与 measurement metadata；event_case 依赖 ledger/subscription/asset/reading refs。

### 验收

每个实体迁移都必须通过：表存在、外键检查、唯一约束检查、fixture decode、旧聚合快照 hash 不变。单实体失败只关闭该 intent，不阻断已有 ledger 查询。

## 9. BE-P7 Agent/MCP/CLI 写操作

写操作固定为 draft → confirmation ticket → commit 三步。

1. draft 在事务中校验字段、权限、dedupe 和 expected_revision，写入不可计入合计的 draft 或 ReviewQueue。
2. confirmation ticket 绑定 draft_id、revision、actor、entrypoint、permission_level、摘要 hash、过期时间和一次性 token。
3. commit 再次检查 token、revision、idempotency_key 和权限，在一个数据库事务中写正式状态、receipt 和 AgentAudit。

MCP、CLI 和内置 Agent 共享同一 domain service 与 tool registry。MCP 默认 stdio/loopback，CLI 默认本地 profile，远程必须显式配对。Agent 不得直接写 SQLite。

## 10. BE-P8 观测性、备份与恢复

### 必记字段

每次请求记录 request_id、trace_id、intent、actor_type、entrypoint、formula、state、duration_ms、retry_count、source_refs、error_code。日志不记录票据原图、音频原文、完整敏感账目。

每次写操作记录 AgentAudit 或人工 audit，包括 audit_id、resource_ids、idempotency_key、expected_revision、permission_used、evidence_refs、prev_event_hash、event_hash。

### 重试规则

- 只对 retryable storage busy、网络下载和临时 OCR/STT 错误重试。
- 使用指数退避和同一 idempotency_key。
- 不重试 invalid argument、permission denied、revision conflict、duplicate confirmed。
- 重试后 outcome_unknown 必须先查询 receipt/audit，再决定是否重发。

### 备份恢复

- 备份前暂停 writer，执行 SQLite online backup 或一致性快照。
- 备份包含 DB、schema_version、migration manifest、formula map 和 audit head hash。
- 恢复后依次执行 integrity_check、foreign_key_check、audit hash chain、entry count/hash、聚合 fixture。
- v1 目标是 RPO ≤ 24 小时、RTO ≤ 30 分钟，达到前不宣称生产恢复能力。

## 11. 风险与下周施工

| 风险 | 触发 | 应对 |
|---|---|---|
| native shell 与 DB 脱节 | native 自己读 mock 或独立文件 | BE-P5 先接 binding，禁止 native 读 SQLite |
| 新旧 Meta 并存漂移 | 页面读取不同元数据 | 单一 Envelope adapter，fixture 门禁 |
| 导入自动确认误记账 | OCR/STT 直接写 confirmed | BE-P3 所有非人工输入默认 pending |
| schema 迁移丢数据 | down migration 或半提交 | expand/contract、冷备份、hash 对账 |
| Agent 越权写库 | MCP/CLI 绕过 service | token capability、confirmation ticket、审计 |
| 视觉识别隐私和成本 | 云端默认上传票据 | 本地优先，云端需显式 opt-in 和脱敏 |

下周优先顺序：先实现 BE-P1 备份 manifest 与 BE-P2 source/account/category 对账脚本，再做 BE-P5 Envelope adapter。不要先做 3D、自动投资交易或云端视觉识别。

## 12. v1 明确不做

- 不做 PostgreSQL/云端多主同步。SQLite 单机优先，避免冲突合并和远程凭据依赖。
- 不做自动投资交易、自动调仓和券商下单。只能导入持仓、展示来源和提示 stale。
- 不做云端视觉识别默认路径。默认本地 OCR/识图，云端只在用户显式开启、脱敏和确认后使用。
- 不做健康医疗诊断。只存 accepted reading、聚合读数和来源，不能下医学结论。
- 不做端到端家庭共享权限、跨设备实时同步和离线冲突合并。
- 不做任意 SQL、任意 MCP 写库和无确认批量提交。
- 不做把 mock Planner 快照当真实投资建议。

## 13. 完成定义

- [ ] 每个 schema 迁移有 from/to、manifest、backup、rollback 和 checksum。
- [ ] 所有生产查询从 aggregation 返回 Envelope，binding 不重算金额。
- [ ] CSV、图片、语音都进入 pending 和 ReviewQueue，confirmed 只经 ticket。
- [ ] native、webview、CLI、MCP 消费同一字段和 formula。
- [ ] AgentAudit 链可验证，备份恢复演练有命令输出。
- [ ] 资产、负债、目标、健康读数的“能算”和“只能展示”边界写入服务测试。
