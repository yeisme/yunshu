# 统一导入流水线施工规则

本文补充 spec/domain-model.md §11 的 source、lineage、import_batch，spec/BACKEND-V18.md §2.3、§6，以及 design/agent-integration.md 的导入草案。

## 1. ImportJob 字段与状态

| 字段 | 类型 | 规则 |
|---|---|---|
| import_job_id | TEXT | PK，job_ 前缀 |
| source_id | TEXT | NOT NULL，必须存在于 source |
| kind | ENUM | csv、image、voice |
| content_hash | TEXT | sha256:hex |
| status | ENUM | created、parsing、previewed、committed、failed、cancelled |
| row_count | INTEGER | >=0 |
| accepted_count | INTEGER | >=0 |
| pending_count | INTEGER | >=0 |
| duplicate_count | INTEGER | >=0 |
| error_count | INTEGER | >=0 |
| extractor | TEXT | csv_parser、ocr、stt 或 null |
| extractor_version | TEXT | 非 csv 必填 |
| created_at/finished_at | TIMESTAMP | 终态写 finished_at |

状态为 created → parsing → previewed → committed。created → cancelled，parsing → failed → parsing，previewed → failed/cancelled。created 不能读候选，parsing 不能 commit，previewed 冻结 draft 和失败报告，committed 只在事务成功后写入。failed 必须有 error_code，cancelled 不得写 confirmed。重试使用新 attempt_id，不重复创建 draft。

## 2. 统一步骤

CSV、图片、语音均执行 capture → hash → parse → normalize → lineage → dedupe → draft → ReviewQueue → ConfirmationTicket → commit。

capture 记录 kind、mime、size、captured_at、storage_ref。parse 产生字段级 evidence_ref。normalize 使用时间和金额 spec。lineage 记录 source_id、content_hash、locator、raw_label、raw_row、imported_at。非人工结果默认 pending。ticket/commit 才能 confirmed。

## 3. CSV 列映射

| 字段 | 必需 | 候选列 | 缺失行为 |
|---|---:|---|---|
| date/occurred_at | 是 | date、occurred_at、日期、交易日期、时间 | 整行失败 |
| amount | 是 | amount、金额、交易金额 | 整行失败 |
| merchant | 是 | merchant、merchant_name、商户、交易对方 | 整行失败 |
| currency | 否 | currency、币种 | 默认 CNY 并 warning |
| direction | 否 | direction、方向 | 来源规则或 expense |
| status | 否 | status、状态 | 默认 pending |
| account | 否 | account_id、账户 | account_missing pending |
| external_ref | 否 | external_ref、流水号 | 不报错 |
| note | 否 | note、备注 | null |

列名 trim 后做 Unicode NFKC 匹配。一个规范字段命中多个列返回 YUNSHU_DUPLICATE_MAPPING。未知列保留 raw_row。

## 4. 失败行报告

每行必须有 row、locator、code、field、message、retryable、raw_hash。失败行不创建 ledger_entry，不进入 confirmed 合计，计入 error_count。重试不得重复写成功行。

示例：

{"row":12,"locator":"csv:line:12","code":"YUNSHU_AMOUNT_PRECISION","field":"amount","message":"金额超过两位小数","retryable":false,"raw_hash":"sha256:..."}

## 5. dedupe_key 算法

canonical_source=source_id；canonical_amount=amount_minor 十进制；canonical_date=服务端 business_date；canonical_merchant=Unicode NFKC、trim、折叠空白、Unicode 小写。external_ref 存在时追加规范值。

dedupe_key = SHA256(join("|", source_id, canonical_amount, business_date, canonical_merchant, external_ref_or_empty))

字段内部出现分隔符时先转义。命中 confirmed 生成 duplicate_candidate，不覆盖原记录。命中 pending 复用原 draft 并追加 lineage evidence。不同 source_id 不直接合并。canonical 字段不同而 hash 相同返回 YUNSHU_DEDUPE_COLLISION。

## 6. 部分提交与幂等

预览允许行级部分成功。一次 commit 对选中的 draft 使用一个数据库事务，任一步失败则整批 rollback，不产生半批 confirmed。用户只确认部分 draft 时，其余留 ReviewQueue。相同文件由 content_hash + source_id 命中原 job，返回原 receipt。相同 idempotency_key 重放返回原 receipt，input_hash 不同返回冲突。

## 7. 图片和语音差异

| 入口 | 额外字段 | 默认状态 | pending_reason |
|---|---|---|---|
| image | image_ref、ocr_engine、ocr_version、field_confidence、evidence_ref | pending | missing_evidence、amount_inferred、source_conflict |
| voice | audio_ref、stt_engine、stt_version、transcript_hash、slot_confidence | pending | missing_evidence、amount_inferred、invalid_mapping |
| csv | file_hash、row_locator、column_mapping | pending | invalid_mapping、duplicate_candidate |

原图和音频默认只保留短期 storage_ref 和 hash。confidence <0.8 必须 pending，>=0.8 也不能自动 confirmed，除非有批准的用户授权。

## 8. ReviewQueue 关系

每个需要人工处理的 draft 必须有 review_id。ReviewQueue 保存 draft_id、import_job_id、status、confidence、evidence_refs、assigned_to、revision。approved 只表示字段审阅完成，仍需 ticket。五类 pending_reason 共享队列，UI 按原因选择操作。

## 9. 计数不变式

row_count = accepted_count + pending_count + duplicate_count + error_count，除非显式加入 skipped_count。committed 计数不能在重试中减少。preview identity 由 content_hash、source_id、mapping_hash 构成。receipt 引用 job、attempt 和 draft_ids。

## 10. 八个测试用例

| # | 输入 | 期望 |
|---:|---|---|
| 1 | 合法 CSV 三行 | previewed，row_count=3，draft=3 |
| 2 | 第 2 行三位小数 | 第 2 行 error，其余可预览 |
| 3 | 同文件同 source 再导入 | 原 job/receipt，不新账 |
| 4 | dedupe 命中 confirmed | 新行 duplicate_candidate |
| 5 | commit 中途存储失败 | 整批 rollback |
| 6 | OCR confidence=0.6 | pending，保留 refs |
| 7 | 语音缺金额槽位 | amount_inferred |
| 8 | 同 key 不同 input_hash | YUNSHU_IDEMPOTENCY_CONFLICT |

## 11. 现 spec 冲突

| 现 spec 说什么 | 本文说什么 | 建议 |
|---|---|---|
| BACKEND-V18 使用 queued/parsing/drafted/reviewing | 本文使用 created/parsing/previewed | adapter 显式映射，不混用字符串 |
| domain-model 允许手工补录无 import_batch | 本文导入入口必须有 job，手工补录可例外 | 保留手工例外 |
| 当前 ImportPreview drafts 在内存 | 本文要求 job 可恢复 | 持久化前不能宣称崩溃恢复 |
| 当前 dedupe 未含 external_ref 转义 | 本文补充字段转义和外部引用 | 新版本兼容旧 key 后切换 |

## 12. 测试命令

go test ./web -run 'TestCSV|TestImport|TestDedupe|TestPreview' -count=1

## 12. 接口形状

~~~go
type ImportJob struct {
    ID string
    SourceID string
    Kind string
    ContentHash string
    Status string
    AttemptID string
}
type ImportFailure struct {
    Row int
    Locator string
    Code string
    Field string
    Message string
    Retryable bool
    RawHash string
}
~~~

- Preview 返回 ImportPreview，不能返回 confirmed entry。
- Commit 只接受 preview identity、draft_ids、ticket_ids 和 idempotency_key。
- Status 查询必须返回 job 状态、计数、attempt、warnings 和 error。
- job 完成前，消费者不能把 pending_count 当 confirmed_count。

## 13. 幂等和碰撞案例

| # | 条件 | 期望 |
|---:|---|---|
| 9 | 同 content_hash/source_id/mapping_hash | 原 preview |
| 10 | 同文件换 mapping | 新 preview identity |
| 11 | dedupe 命中 pending | 复用 draft，追加 evidence |
| 12 | dedupe 命中 confirmed | duplicate_candidate |
| 13 | hash 相同 canonical 不同 | YUNSHU_DEDUPE_COLLISION |
| 14 | commit 重试同 key | 原 receipt |
| 15 | commit 同 key 不同 input_hash | idempotency conflict |
| 16 | 一个失败行 | 其他通过行仍可 preview |

## 14. 迁移差异

当前 web/import.go 的 PreviewCSV 将 preview 保存在 Importer 内存。进程重启后不能恢复 preview，这与本 spec 的可恢复 ImportJob 不同。当前 CommitImport 已使用事务和 dedupe，但图片、语音、attempt_id、ReviewQueue 持久化尚未实现。差异不在本任务改代码。



## 15. 输入安全和资源边界

- 文件大小、图像尺寸和音频时长必须在 capture 阶段校验，超限返回 YUNSHU_INVALID_ARGUMENT。
- raw_row、OCR 文本和 STT 文本不进入普通日志，只保存 hash 和受控 storage_ref。
- storage_ref 过期时，draft 保留但状态转 missing_evidence，不删除审计。
- 解析器版本改变时生成新的 attempt_id，不覆盖旧提取结果。
- 任何 extractor 失败都必须保留 extractor_version 和 retryable 标记。
