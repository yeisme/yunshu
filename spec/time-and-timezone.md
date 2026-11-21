# 时间与时区施工规则

本文补充 spec/domain-model.md §2.1 的 occurred_at、business_date，并补充 spec/aggregation.md §1–§6。旧 spec 只提供原则时，以本文的可判定规则为准。

## 1. 字段级契约

| 字段 | 类型 | 必填 | 规则 |
|---|---|---:|---|
| occurred_at | TIMESTAMP | 是 | RFC3339，必须带 offset，精度至少毫秒 |
| business_date | DATE | 是 | 服务端按 Asia/Shanghai 从 occurred_at 派生 |
| as_of | TIMESTAMP | 是 | intent 开始时固定一次 |
| timezone | TEXT | 是 | IANA 名称，首版输出 Asia/Shanghai |
| source_timestamp | TEXT | 否 | 保留原始时间文本，供 lineage 取证 |

occurred_at 表示绝对 instant。数据库可以内部规范化 UTC，但对外和 lineage 必须保留带 offset 的 RFC3339。不得只存本地墙上时间。

## 2. business_date 算法

当输入 occurred_at=t 时必须依次执行：

1. ParseRFC3339(t)，失败返回 YUNSHU_INVALID_ARGUMENT。
2. 得到 instant I，忽略输入字符串前十位的日期。
3. 将 I 转换到 IANA zone Asia/Shanghai。
4. 取转换后的本地年月日作为 business_date。
5. 忽略客户端 business_date，写入服务端派生值。

伪代码：

instant = ParseRFC3339(occurred_at)
local = instant.In(Asia/Shanghai)
business_date = local.Format(2006-01-02)

时间比较必须比较 instant，不比较带不同 offset 的字符串字典序。排序、future 判断和 dedupe 使用完整 RFC3339Nano。

## 3. 跨月、跨年与未来

- 2026-10-31T19:12:00Z 等于北京时间 2026-11-01T03:12:00+08:00，归入 2026-11-01。
- 2026-11 月区间为 [2026-11-01T00:00:00+08:00, 2026-12-01T00:00:00+08:00)。
- 2026-12-31T16:00:00Z 等于 2027-01-01T00:00:00+08:00，归入 2027-01 月。
- 未来判定基准是查询快照 as_of 的 instant，不是今天 00:00。
- occurred_at > as_of 不进入已发生统计，payload 可标 future。
- occurred_at == as_of 允许进入已发生统计。
- 同一 intent 所有聚合共用一个 as_of，即使执行跨越秒边界。
- 导入不能把当前系统时间写成 occurred_at。缺失时间失败或进入 pending_reason=missing_evidence。

## 4. 夏令时与 IANA

Asia/Shanghai 在首版规则中无夏令时，不能把固定 UTC+08:00 推广到海外来源。海外无 offset 的本地时间必须同时提供 source_timezone，且必须是 IANA 名称。

- DST 跳过的本地时间解析失败并进入失败报告。
- DST 重复的本地时间没有 offset 或 fold 选择时拒绝。
- CST、PST 等缩写不能作为唯一时区依据。
- UI 首版只显示 Asia/Shanghai business_date，海外 zone 只用于来源解析。

## 5. 精度和丢失 offset

- Go 使用 time.Time，序列化使用 RFC3339Nano。
- 输入只有秒时纳秒为零，输入有微秒或纳秒时不得截断。
- UI 可以隐藏毫秒，但排序、去重、future 判断使用完整 instant。
- 历史无 offset 时间不能自动补 +08:00，必须标 timezone_missing。
- dedupe_key 使用 canonical instant，不使用原始格式文本。
- 系统时钟回拨时，单个 intent 仍使用首次固定 as_of。

## 6. 规则矩阵

| 条件 | 必须行为 |
|---|---|
| 缺 offset | error，YUNSHU_INVALID_ARGUMENT |
| RFC3339 解析失败 | 导入行失败，不创建 ledger_entry |
| 客户端日期不一致 | 忽略客户端值并重算 |
| 晚于 as_of | 不进已发生合计，标 future |
| 等于 as_of | 可进入已发生合计 |
| 跨月查询 | 先转 Asia/Shanghai，再按 business_date 分桶 |
| 跨年查询 | 以本地月份起止计算 |
| 无 offset 且无 source_timezone | pending_reason=missing_evidence |
| DST 重复无 offset/fold | 拒绝，不猜 instant |

## 7. 八个边界测试

| # | 输入 | 条件 | 期望 |
|---:|---|---|---|
| 1 | 2026-10-31T19:12:00Z | Asia/Shanghai | business_date=2026-11-01 |
| 2 | 2026-11-30T15:59:59Z | Asia/Shanghai | business_date=2026-11-30 |
| 3 | 2026-11-30T16:00:00Z | Asia/Shanghai | business_date=2026-12-01 |
| 4 | 2026-12-31T16:00:00Z | Asia/Shanghai | business_date=2027-01-01 |
| 5 | 2026-11-21T14:59:59+08:00 | as_of=15:00 | 已发生 |
| 6 | 2026-11-21T15:00:01+08:00 | as_of=15:00 | future，不入合计 |
| 7 | 2026-11-21T15:00:00+08:00 | as_of=15:00 | 已发生 |
| 8 | 2026-11-21 15:00:00 | 无 source_timezone | error 或 pending，不补 offset |

## 8. 施工检查表

| 检查点 | 必须结果 |
|---|---|
| Z、+00:00、+08:00 表达同一 instant | business_date 相同 |
| 月初前一秒、月初零点、月末最后毫秒 | 分桶边界正确 |
| 查询执行中时钟变化 | future 数量不变 |
| 解析失败行 | 含 locator、原文 hash、错误原因 |
| 无 offset 输入 | 不得成功写入 ledger_entry |
| as_of 相等 | 允许纳入，且响应 refs 保留 |
| DST gap | 不选择邻近分钟 |
| DST fold | 无 fold 时拒绝 |

## 9. 现 spec 冲突

| 现 spec 说什么 | 本文说什么 | 建议 |
|---|---|---|
| domain-model.md 只说 TIMESTAMP 带 offset | 本文明确至少毫秒和完整 instant | Store 层补精度测试 |
| aggregation.md 未明确忽略客户端 business_date | 本文要求服务端重算 | 迁移时拒绝客户端覆盖 |
| aggregation.md 有半开区间，部分代码用 as_of+1ns | 本文固定 as_of，等于 as_of 可入统计 | service 层统一转换 |
| ui-contract.md 未定义无 offset 输入 | 本文要求 source_timezone 或拒绝 | 导入层返回明确原因 |

## 10. 测试命令

go test ./web -run 'Test.*Time|Test.*BusinessDate|Test.*Future' -count=1

验收输出必须逐项列出八个边界用例，全部通过后才接入新导入入口。

## 11. 时间接口形状

~~~go
type TimeContext struct {
    AsOf time.Time
    BusinessZone string
    SourceZone *string
}
type ParsedTimestamp struct {
    Instant time.Time
    Original string
    OriginalOffsetMinutes int
    BusinessDate string
}
~~~

- TimeContext.BusinessZone 必须等于 Asia/Shanghai，除非 intent 明确声明受支持的 IANA zone。
- ParsedTimestamp.Original 不可覆盖，OriginalOffsetMinutes 用于取证。
- repository 必须接收 TimeContext 或已解析的半开区间，禁止在 SQL 中使用机器本地时区函数。
- 所有失败都带 source_ref、locator、原始文本 hash、错误码和 retryable=false。

## 12. 更多边界测试

| # | 输入 | 期望 |
|---:|---|---|
| 9 | 2026-11-21T06:00:00Z | business_date=2026-11-21 |
| 10 | 2026-11-21T16:00:00Z | business_date=2026-11-22 |
| 11 | 2026-02-28T16:00:00Z | business_date=2026-03-01 |
| 12 | 2028-02-29T15:59:59Z | business_date=2028-02-29 |
| 13 | 2028-02-29T16:00:00Z | business_date=2028-03-01 |
| 14 | 2026-11-21T07:00:00+01:00 | business_date=2026-11-21 |
| 15 | 2026-11-21T23:59:59.999+08:00 | 当日最后毫秒 |
| 16 | 2026-11-22T00:00:00+08:00 | 次日零点 |

## 13. 不变量

- 同一 instant 的所有合法 offset 表示必须得到同一 business_date。
- business_date 只能由 occurred_at 派生，数据库触发器或 service 必须拒绝客户端覆盖。
- 单一响应中的 as_of、timezone 和 future 判断必须一致。
- 未来账目可以显示提醒，但不能改变 confirmed-only 聚合。
- 时间修正使用新 lineage、revision 和 audit，不更新原始文本。

## 14. 现实现差异

web/store.go 当前 normalizeEntry 使用 time.Parse(RFC3339) 并派生 cst business_date。它没有在文档证据中保证纳秒保留、source_timezone 或 DST fold 处理。该差异只记录，不在本任务改代码。
