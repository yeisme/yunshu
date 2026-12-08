# 云枢规格冲突裁决记录

依据 design/ys-review-consistency.md，以下逐条记录 C01–C20 的裁决、改动与可判定结果。

## P0 裁决

### C01 定位边界
严重度：P0。裁决：以 docs/00-positioning.md 的单人桌面财务核心为 v1 真源，理由是产品宪法先于扩展视觉稿。
改动：docs/00-positioning.md §4 拆为“v1 财务切片不做”和“永不做”。v1 暂不承诺预算、资产规划、投资、跨域、移动优先。永不做云端托管钱数据、自动支付或交易、多人共享和无证据聊天助手。
判定：扩展能力必须通过真实来源、证据和恢复验收门。

### C02 功能数量与 Agent
严重度：P0。裁决：以 docs/06-features.md 的 F1–F14 和 spec/agent-api.md 为准，理由是功能清单是用户可验收范围。
改动：功能标题改为 14 项，调研对齐表改为保留 14 项。Agent 只查询或生成草稿，不能自动确认。
判定：标题数量与 F1–F14 相等，AI 不新增聊天式入口。

### C03 subscription 可空性与状态
严重度：P0。裁决：以 spec/domain-model.md 为准，理由是未知价格必须保持 null，不能假填零。
改动：BACKEND-V18 将 account_id、plan_name、price_minor 改为可空，状态恢复为 trial、active、cancelled_pending_end、suspected_stopped、ended。
判定：未知价格序列化为 null，枚举之外的 paused 和 cancelled_pending 被拒绝。

### C04 异常实体
严重度：P0。裁决：以 event_case 领域模型为准，理由是六态生命周期和 observing 复查具有业务语义。
改动：BACKEND-V18 改为 event_case、case_、完整 kind、urgent/attention/notice 和 detected/open/resolved/ignored/observing/archived。
判定：observing 可回 open，resolved 或 ignored 只能在归档条件满足后 archived。

### C05 健康读数
严重度：P0。裁决：以 spec/domain-model.md reading/rd_ 字段为准，理由是 sleep_duration 与 sleep_start 必须分别聚合。
改动：后端恢复 rd_ 前缀、拆分 sleep 指标、quality=observed/estimated/invalid、status=accepted/pending/excluded，缺值为 null。
判定：sleep_duration 和 sleep_start 不可互换，invalid 不进入默认实测聚合。

### C06 资产与负债
严重度：P0。裁决：合并 domain-model 与 plan-v10-goals 的事实字段，理由是 H5 和短期负债需要出账/未出账拆分。
改动：主键统一 ast_/lia_，资产补 asset_type，负债补 principal_minor、billed_minor、unbilled_minor、unbilled_known。
判定：unbilled_known=false 时不能把未出账金额渲染成 0。

### C07 去重与状态复审
严重度：P0。裁决：状态机以 domain-model 为准，去重拆为来源硬幂等和跨来源匹配，理由是跨来源重复必须能进入 pending。
改动：domain-model 与 BACKEND-V18 删除全局 dedupe_key UNIQUE，改 UNIQUE(source_id, external_ref) 与非唯一 match_fingerprint；docs/03、docs/04 说明 excluded 到 pending 只能显式重审并追加审计。
判定：同源重放返回原 receipt，跨源相似记录各自保留并进入 duplicate_candidate。

### C08 目标唯一索引
严重度：P0。裁决：以 plan-v10-goals 的七态目标为准，理由是历史目标可重复完成或取消。
改动：BACKEND-V18 使用部分唯一 priority_rank WHERE status IN (active,overdue)，禁止 UNIQUE(priority_rank,status)，补齐 draft/active/paused/achieved/converted/overdue/cancelled。
判定：历史 achieved 目标可共享 rank，active 和 overdue 目标不可共享 rank。

### C09 Envelope 外壳
严重度：P0。裁决：以 design/contract/CONTRACT.md 顶层 Envelope[T] 为唯一真源，理由是四类消费者必须解码同一外壳。
改动：契约补 timezone、data_scope；BACKEND-V18、ui-contract、agent-api、BUILD-PLAN 改为顶层 state/data/coverage/formula/refs/warnings/error，禁止嵌套 meta。
判定：同一响应不能同时有 payload.meta 和顶层 coverage/formula。

### C10 错误码
严重度：P0。裁决：以 CONTRACT.md §4.5 单一错误码表为准，理由是错误码必须跨消费者稳定。
改动：统一 INVALID_ARGUMENT、PERMISSION_DENIED、CONFIRMATION_REQUIRED、REVISION_CONFLICT、IDEMPOTENCY_CONFLICT、IDEMPOTENCY_IN_PROGRESS、AUTH_INVALID_TOKEN 等代码。
判定：旧 VALIDATION_、PERMISSION_SCOPE_、CONFLICT_REVISION_CHANGED 别名不再输出。

### C11 黄金 fixture
严重度：P0。裁决：以 CONTRACT.md 和 aggregation 数学语义为准，理由是 fixture 是可直接回放的冻结证据。
改动：complete 按 11-01/03/05 拆日并按 cat_cloud=117600、uncategorized=2150；empty 删除 no_record、伪观察和 amount_minor=0；partial 删除重复 source_coverage/budget 并补 timezone/data_scope。
判定：所有 fixture 可 JSON 解析，empty 只用 null、空数组和“还没有账单”表达空库。

## P1 裁决

### C12 跨月过滤
严重度：P1。裁决：以 aggregation 的 business_date 语义为准，理由是 RFC3339 字符串在不同 offset 下不可直接比较。
改动：先解析瞬时值、派生 Asia/Shanghai business_date，再用 epoch_ms <= as_of_epoch_ms 过滤；docs/06 的新鲜度改为来源配置窗口。
判定：UTC 10-31 19:12 转北京 11-01 后计入 11 月。

### C13 unavailable 下沉
严重度：P1。裁决：顶层四态以 CONTRACT 为准，业务不可用状态下沉 payload，理由是单资产无价格源不能令整屏 error。
改动：aggregation、CONTRACT、ui-contract 规定 unavailable/not_comparable/future_only/unknown 在 payload，顶层 partial 带 warnings；error 只表示查询、存储或参数失败。
判定：单个估值不可用时仍显示其他已覆盖数据。

### C14 Today 指标
严重度：P1。裁决：布局采纳 64%/36% 双栏，指标回到 v1 已有支出口径，理由是 v1 没有预算与收入。
改动：BUILD-PLAN 的 Today 以本月已确认支出、同期比较、sparkline、最近 3–6 笔、分类细环和待处理队列为主；预算、收入、应急金、储蓄率只能显示 unavailable。
判定：无收入字段时不会出现可支配结余伪数字。

### C15 视觉 token
严重度：P1。裁决：以 design/tokens-v18.md 为视觉真源，理由是 native/webview 必须共享 token。
改动：毛玻璃仅允许系统 popover/HUD/Quick Look 且 reduced-transparency 回退；主金额统一 30px/600；state.info 不再引入第二个交互蓝；账目分类保持十类。
判定：正文与 KPI 不透明，焦点蓝唯一为 #0A84FF。

### C16 阶段编号
严重度：P1。裁决：工程阶段采用 BE-P0..P8 与 UI-P0..P7，路线证据门优先，理由是后端和前端不能共用裸 P 编号。
改动：docs/08 使用 BE 前缀并把最小 audit_events 提前到 schema v2/v3；BUILD-PLAN 使用 UI 前缀，BE-P6 受 R7 真实样本门禁。
判定：每个阶段引用可唯一定位后端或前端。

### C17 账目分类
严重度：P1。裁决：账目分类以 docs/03 固定十类为准，理由是目标分类属于独立命名空间。
改动：tokens-v18 移除 cat.travel/cat.education，新增 goal_cat.*。
判定：cat.* 不会出现目标专用 travel/education。

### C18 审计字段
严重度：P1。裁决：以 domain-model 的审计超集为准，理由是 scheduler/rule 也需要可追溯。
改动：BACKEND-V18 统一 audit_events，补 actor_id、五态 actor_type、permission_used、before_hash、after_hash、resource_refs、expected_revision。
判定：所有写操作审计都能定位 actor、权限、前后哈希和证据。

## P2 裁决

### C19 原图与音频留存
严重度：P2。裁决：以 backend-agent-design 的分级 TTL 为准，理由是核账需要短期回放证据。
改动：本裁决要求后续实现保持数据库与审计无原文，本地加密对象存储票据原图默认 30 天、音频确认或取消后 24 小时清除、离线超时 7 天自动删。
判定：TTL 删除可由 audit 追溯，数据库不保存原图和音频正文。

### C20 webapp 归档
严重度：P2。裁决：以 BUILD-PLAN §D.1 的仓史事实为准，理由是当前工作树已无 webapp。
改动：BUILD-PLAN 的 P0/P6 说明从归档目录或包含 webapp 的提交恢复向量，验收不再执行当前目录 find webapp 或 pnpm --dir webapp。
判定：web/ 是唯一发布工程，归档只作为迁移证据来源。

## 后续代码同步清单

1. 实现新的 Envelope[T] 字段，包括 timezone、data_scope、顶层 error 和 Coverage。
2. SQLite 迁移 dedupe_key、match_fingerprint、source_id/external_ref 与 goals 部分索引。
3. 对齐 subscription、event_case、health_reading、asset、liability、audit_events 字段和枚举。
4. aggregation 使用 business_date 与 epoch_ms 过滤，并把 unavailable 下沉 payload。
5. Today native 使用支出口径与 64%/36% 布局，移除预算和收入伪指标。
6. 导入和 Agent 写路径补齐审计、TTL、确认票据和统一错误码。

---

## v1.3 同步冲突裁决与覆盖补充（`P2-1` / `P2-2`）

### S01 混合版本与外键顺序到达（Deferred Hydration）
- 裁决：拉取远端变更时，未知 `entity_type` 或父外键尚未到达的实体（如 `planning_subtask` 早于 `planning_task`、`budget`/`classification_rule` 早于 `category`、`account_balance_snapshot` 早于 `account`）不得阻断游标推进，必须在 `sync_entity_state` 保留 `base_snapshot_json` 且 `hydrated_at = NULL`。
- 判定：`syncclient.New` 与 `Pull` 结束后执行 `RehydrateDeferredEntities`，按 `category -> account -> planning_task -> planning_subtask -> others` 拓扑序补写业务表并填回 `hydrated_at`。

### S02 自然键幂等收敛（`entity_appearance` / `entity_memo`）
- 裁决：双端并发为同一 `(entity_type, entity_id)` 新建外观或备注时，主键 `appearance_id`/`memo_id` 可能不同；远端回放必须按自然键 `ON CONFLICT(entity_type, entity_id) DO UPDATE` 收敛，禁止因随机主键差异触发 `UNIQUE` 冲突。

### S03 逐字段覆盖裁决（`OverrideConflictFields`）
- 裁决：用户在 `recorded`/`accepted` 冲突上调用 `OverrideConflictFields` 选择各字段保留 `local` 或 `remote` 后，合并快照通过 `applyEntitySnapshotTx` 写入本地业务表（不标记 `sync_applied_changelog_seqs` 屏蔽），同时追加 `op = 'update'` 出站 `changelog` 与 `sync.conflict.override` 审计事件，并将冲突状态置为 `overridden`，以便下次 `Push` 自动收敛远端；任何情况下禁止物理删除 `ledger_entries`。
