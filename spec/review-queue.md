# 人工确认队列施工规则

本文补充 spec/domain-model.md §2.2–§2.3、spec/aggregation.md §8、spec/BACKEND-V18.md §5.2–§5.5，冻结 pending、ReviewQueue、ConfirmationTicket 和 revision。

## 1. pending_reason 五类

| reason | 进入条件 | 证据 | 默认动作 |
|---|---|---|---|
| missing_evidence | 缺来源、时间、金额或证明 | lineage、locator、缺失字段 | 请求补证据 |
| amount_inferred | OCR/STT/规则推断金额 | extractor、confidence、原文 hash | 人工填写/确认 |
| source_conflict | 多来源金额、方向、时间或商户冲突 | source_refs、字段差异 | 选择来源/拆分 |
| duplicate_candidate | dedupe 或跨来源候选命中 | 原 entry、score、refs | 合并/保留/排除 |
| invalid_mapping | 列映射、分类、账户或币种非法 | mapping、raw_row、字段错误 | 修映射重试 |

只有这五个字符串能写 pending_reason。其他原因映射为 invalid_mapping 或 error code。

## 2. ReviewQueue 字段

| 字段 | 类型 | 约束 |
|---|---|---|
| review_id | TEXT | PK，review_ 前缀 |
| draft_id | TEXT | NOT NULL |
| import_job_id | TEXT | 可空，手工补录为空 |
| pending_reason | ENUM | 五类之一，与 draft 一致 |
| status | ENUM | pending、approved、rejected、expired |
| confidence | DECIMAL | 0 到 1，未知 null |
| evidence_refs | JSON | 至少一项或 missing |
| assigned_to | TEXT | 可空 |
| revision | INTEGER | 正整数 |
| created_at/updated_at | TIMESTAMP | NOT NULL |

ReviewQueue 不是统计事实源。pending 和 approved 都不进入 confirmed aggregation。

## 3. 状态转换与 revision

pending → approved、pending → rejected、pending → expired、approved → ticket_issued、approved → rejected。每次转换提交 expected_revision，成功 revision 恰好加 1 并写 audit。冲突返回 YUNSHU_REVISION_CONFLICT。重复 idempotency_key 返回原 receipt，不重复加 revision。rejected/expired 重新处理必须创建新 review_id。

## 4. 确认、排除、改分类

确认事务必须校验 ticket、draft revision、actor、reason、summary_hash，然后把 status 改 confirmed、清空 pending_reason、写 confirmed_at、revision 加 1，并写 receipt 和 audit。任一步失败全部 rollback。

排除必须提供 excluded_reason=duplicate|not_personal|user_excluded|reversed，改 status=excluded、清空 pending_reason、revision 加 1、写 audit。excluded 永不进入确认聚合。

改分类只改 category_id 和 revision，不自动 confirmed。分类不存在返回 YUNSHU_NOT_FOUND。invalid_mapping 改分类后仍需新 ticket 或重新审阅。

## 5. 批量原子性

批量 ticket 必须绑定固定 draft_ids、每条 expected_revision 和 summary_hash。批量确认和批量排除默认 all-or-nothing，任一条不存在、冲突、过期或无权，整个事务 rollback。UI 发送具体 ID 快照，不能发送动态查询条件。部分成功只允许发生在 preview，不允许发生在 confirmation commit。

## 6. 过期与审计

ReviewQueue TTL 默认 30 天，过期只改 expired，不删除。ConfirmationTicket TTL 默认 10 分钟，过期票据不能接受，必须重新预览。审计至少包含 audit_id、trace_id、actor_type、actor_id、entrypoint、action、resource_ids、before_hash、after_hash、evidence_refs、idempotency_key、expected_revision、occurred_at。审计与状态更新同一事务追加。

## 7. 排序

队列按 reason 优先级、occurred_at、created_at、review_id 稳定排序。优先级固定 source_conflict、duplicate_candidate、amount_inferred、missing_evidence、invalid_mapping。缺 occurred_at 排最后。

## 8. ConfirmationTicket 字段

| 字段 | 类型 | 规则 |
|---|---|---|
| ticket_id | TEXT | PK |
| draft_ids | JSON | 固定快照 |
| token_hash | TEXT | 只存 hash |
| summary_hash | TEXT | 用户看到的摘要 hash |
| expected_revisions | JSON | 每个 draft 一项 |
| actor_id | TEXT | 必填 |
| entrypoint | TEXT | native、webview、cli、mcp |
| expires_at | TIMESTAMP | 晚于 issued_at |
| status | TEXT | issued、accepted、expired、revoked、consumed |

accept 时重新计算 summary_hash。摘要变化返回 revision conflict 并签发新票据。

## 9. 八个测试用例

| # | 输入 | 期望 |
|---:|---|---|
| 1 | missing_evidence pending | 进 ReviewQueue，不进 mtd |
| 2 | amount_inferred pending | 显示 confidence/evidence |
| 3 | 旧 expected_revision | conflict，数据库不变 |
| 4 | 过期 ticket | error，不写 confirmed |
| 5 | 批量两条一条冲突 | 两条都不变 |
| 6 | 排除 duplicate_candidate | excluded + reason=duplicate |
| 7 | 改分类不确认 | category 改，仍 pending |
| 8 | 相同 key 重试 | 原 receipt，revision 不增 |

## 10. 现 spec 冲突

| 现 spec 说什么 | 本文说什么 | 建议 |
|---|---|---|
| ui-contract 只描述 pending.count/amount | 本文要求逐条 reason、revision、evidence | 下一轮补 review rows |
| domain-model 允许 excluded→pending | 本文要求新 review_id | 保留领域状态机，队列对象重建 |
| BACKEND-V18 有 approved→ticket_issued | 本文明确 approved 不改变 ledger status | 分离 queue approval 与 confirm |
| agent-api C 权限只写确认 | 本文要求 ticket、revision、summary_hash | MCP 复用确认服务 |

## 11. 测试命令

go test ./web -run 'Test.*Review|Test.*Confirm|Test.*Revision|Test.*Batch' -count=1

## 11. ConfirmationTicket 字段

| 字段 | 类型 | 规则 |
|---|---|---|
| ticket_id | TEXT | PK |
| draft_ids | JSON | 固定快照 |
| token_hash | TEXT | 只存 hash |
| summary_hash | TEXT | 摘要 hash |
| expected_revisions | JSON | 每个 draft 一项 |
| actor_id | TEXT | 必填 |
| entrypoint | TEXT | native、webview、cli、mcp |
| expires_at | TIMESTAMP | 晚于 issued_at |
| status | TEXT | issued、accepted、expired、revoked、consumed |

accept 时重新计算 summary_hash。摘要变化返回 revision conflict 并签发新票据。

## 12. 审计和批量测试

确认事件必须含 before_hash、after_hash、ticket_id、draft_ids、actor_id、reason、evidence_refs、receipt_id。排除事件含 excluded_reason。改分类事件含 category_before、category_after、expected_revision。

| # | 输入 | 期望 |
|---:|---|---|
| 9 | 零 draft 批量确认 | INVALID_ARGUMENT，无 receipt |
| 10 | 三条中一条 revision 冲突 | 三条都不提交 |
| 11 | 同 ticket 重试 | 原 receipt，revision 不增 |
| 12 | ticket 过期 | expired，不写账 |
| 13 | 另一用户已确认 | 旧 ticket 整体冲突 |
| 14 | expired review 重开 | 新 review_id |
| 15 | 改分类 | category 改，仍 pending |
| 16 | excluded duplicate | excluded_reason=duplicate |

## 13. 现实现差异

当前 domain-model 已定义 ledger pending/confirmed/excluded 和 expected_revision，但 web/ 的 binding 尚未提供本 spec 的 ConfirmationTicket、批量 ticket 或持久化 ReviewQueue。该差异只记录，不在本任务改代码。
