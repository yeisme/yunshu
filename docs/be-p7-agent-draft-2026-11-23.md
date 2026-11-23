# BE-P7：Agent 记账草稿、人工票据与事务提交

任务 `T-yunshu-v38-agent-draft`。本次交付的是 `internal/store` 的本地记账写入能力，不是 MCP 服务或自动确认权限。

## Schema v5 与状态机

`schema_v5.sql` 增加 `agent_draft` 和调用方幂等键映射 `agent_draft_request_key`。`migration_v5.sql` 安装待处理过期索引。v4→v5 沿用迁移前一致性备份与事务；旧账目、审计、ReviewQueue 和票据不回填、不改写。新库直接初始化到 v5。

```text
proposed (rev=1) ── 人工确认并发票 ──> awaiting_confirmation (rev=2) ── commit ──> applied (rev=3)
   └─ reject / expire ──> rejected / expired <── reject / expire ────────────┘
```

- Go 方法和 SQLite 触发器双重守卫，合法跃迁恰好加 1；禁止跳过票据、重复发票、变更冻结 payload/actor/ticket、删除草稿或改写终态。非法状态为 `YUNSHU_INVALID_DRAFT_STATE`；缺票或错票为 `YUNSHU_CONFIRMATION_REQUIRED`；过期为 `YUNSHU_DRAFT_EXPIRED`；revision 或已展示的账户/分类快照变了为 `YUNSHU_REVISION_CONFLICT`。
- 30 分钟从提议时计算，发票不延长。`ExpireDrafts()` 扫描 `proposed`/`awaiting_confirmation`；`Migrate` 完成后会调用，发票、提交和拒绝也检查期限，不依赖清扫时机。清扫不写账，不回滚已应用历史。相同输入的提议重放返回原草稿及其终态，不替旧票续期。
- `ProposeDraft` 校验设计 §2.2 的 16 项目录和 R/D/C；R 工具与 R actor 不能写，C 工具不能走提议直接执行。只启用 `yunshu.ledger.draft`，目录识别不等于授权其他写能力。`DraftActor` 必须由上层提供已认证的主体及有效权限，不能取自请求 body；整个票据签发方法不得暴露给 Agent。账户/分类有效性、币种、日期、整数金额和重复候选在发票/提交时重新检查。
- `IssueDraftTicket` 是本地 UI/可信本地进程边界，必须由操作者批准冻结摘要后调用；可传入人实际看到的 draft revision。32 字节随机 token 仅返回给可信调用方，数据库只保存 SHA-256。票据摘要绑定 draft、tool、payload、actor、entrypoint、C、revision、目标快照和到期时间。`CommitDraft` 使用 token、ID、期望 revision 和快照交叉校验。

## 幂等、审计、事务

提议的 `idempotency_key` 从 `digestJSON([]any{actor, tool, input})` 生成；哈希前将时间按 UTC 比较、去除请求键，落库时仍保留原时间 offset。相同 actor/入口/工具/规范化内容返回原草稿。可额外传 16–200 字符请求键；同作用域重用键但输入不同，返回 `YUNSHU_IDEMPOTENCY_CONFLICT`。业务匹配 `dedupe_key` 不用请求键冒充。正式账目的业务日由 SQLite 写路径按北京时间派生，来源覆盖仅记单个实际业务日。

`CommitDraft` 在 `_txlock=immediate` 下调用 `applyLedgerDraft`，写入来源、不可变 lineage、正式账和 metadata，追加 `audit_events`，随后以 `WHERE state='awaiting_confirmation' AND revision=?` 完成终态和回执写入。任一错误均回滚。已提交的同一票据和同一 revision 只反序列化 `receipt_json`，即使重启或超过原 TTL 也不重复写。错 token 即便在终态也不能取回执。

审计用 `permission_used=C`、提议 actor、原入口、draft ID/账目 ID及证据引用、before/after hash、期望 revision 和幂等键；新增记录的 before 是 `sha256(JSON null)`，不是省略。复用现有追加审计的链头和哈希算法（仅增加可预分配 audit ID 以绑定回执）；审计不可修改或删除。原子性测试的 `BEFORE INSERT ON audit_events` 触发器先确认**同一事务已插入 confirmed 账目**，再注入 `RAISE(ABORT, ...)`；然后断言所有业务与审计写入均回滚，draft 仍 awaiting，移除故障后原票成功重试。

## 与 ReviewQueue 的关系和暂不开放项

Review 是**人审核已存在的 pending 账目**，可批量审批/确认/排除/改分类；Agent draft 是**尚未形成任何账目的写提议**，审批后才新增正式记录。两者共享 revision/摘要/随机 token 和追加审计模式，但分开持久化票据：`review_ticket` 绑定已存在的 pending 集合，不能替 Agent draft 授权。没有改动 `IssueReviewTicket` 或 `CommitReview`。

尚未实现 MCP/CLI 暴露、真实本地确认对话框、认证和资源 scope 适配、查询/取消 UI；未启用订阅生命周期、异常处置、冲销、摊销、投资对账写入。订阅/异常只保留 target 类型与目录项，没有写 handler，因此失败关闭；应在独立状态机与事件/来源验收后开放。未部署定时器，当前有启动清扫、按需清扫与硬期限检查。未提供审计全链扫描或票据原文恢复：不持久化明文票据，丢失票据可拒绝或等待过期，不会被自动重签。

## 实际验收

`cd internal && CGO_ENABLED=0 go test -count=1 -v ./store -run '^TestDraft'` 关键输出：

```text
DRAFT_IDEMPOTENT same_proposal=true same_receipt_after_reopen=true entries=1 audit_events=1
DRAFT_REVISION_CONFLICT YUNSHU_REVISION_CONFLICT draft_revision=true target_snapshot=true
DRAFT_TICKET_REQUIRED YUNSHU_CONFIRMATION_REQUIRED missing=true wrong_token=true cross_draft=true digest_only=true
DRAFT_TRANSITION_REJECTED YUNSHU_INVALID_DRAFT_STATE direct_jump=true duplicate_issue=true terminal=true
DRAFT_EXPIRED ttl=30m swept=2 lazy_expired=1 replay_sweep=0 new_business_rows=0
DRAFT_ATOMIC_ROLLBACK injected=after_ledger_insert ledger=0 metadata=0 lineage=0 sources=0 audit=0 receipt=none ticket_retry=success
DRAFT_AUDIT_COMPLETE actor_type=agent actor_id=agent_test permission_used=C before_hash=true after_hash=true prev_event_hash_matches=true immutable=true
DRAFT_PERMISSIONS YUNSHU_PERMISSION_DENIED read_tool=true read_actor=true C_requires_ticket=true registry=16
DRAFT_TWO_WRITERS one_entry=true one_audit=true caller_key_conflict=true
DRAFT_PAYLOAD_VALIDATION strict_json=true amount_required=true duplicate_rechecked_at_commit=true
DRAFT_MIGRATION_OK v4_to_v5=true verified_pre_upgrade_backup=true startup_expiry=true idempotent=true
PASS
```

并发提交与原子性故障用例重复 20 次，输出 `DRAFT_REPEAT_20_OK`。`internal` 无 cgo 全测与 `go vet ./store` 通过；Web 和 native 均构建与全测通过，机器断言输出 `SCHEMA_V5`、`DRAFT_TABLE`、`THREE_METHODS`、`WEB_OK`、`APP_OK`、`TESTS_6PLUS`。
