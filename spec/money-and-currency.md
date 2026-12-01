# 金额与币种施工规则

本文补充 spec/domain-model.md §1、§2.1 与 spec/aggregation.md §1、§2、§7、§10、§16。旧 spec 只写原则时，以本文的可判定规则为准。

## 1. amount_minor 字段

- amount_minor 是有符号 64 位存储容器，业务写入必须 >=0，方向由 direction 表达。
- 最大值为 9,223,372,036,854,775,807。解析、乘法、分摊和汇率换算必须 checked arithmetic。
- 任一中间结果溢出返回 YUNSHU_AMOUNT_OVERFLOW，整行不入账，不能截断或取模。
- 输入使用 decimal parser，不使用 binary float。0.1+0.2 表达式必须拒绝。
- currency 必须是 ISO 4217 大写三字母。首版现金制只聚合同一币种，默认 CNY。
- amount_minor=0 是真实零额，不能表达缺失。缺失使用 null 或 pending_reason=amount_inferred。

## 2. 负数方向矩阵

| 输入语义 | 存储 amount_minor | direction | 进入支出聚合 | signed_amount |
|---|---:|---|---|---:|
| 消费 | 正整数 | expense | 是 | +amount_minor |
| 退款 | 正整数 | refund | 是 | -amount_minor |
| 收入 | 正整数 | income | 否 | 0 |
| 转账 | 正整数 | transfer | 否 | 0 |
| 零额调整 | 0 | expense/refund | 按 direction | 0 |
| 缺失金额 | null/不建账 | pending | 否 | 不定义 |
| 负号消费输入 | 绝对值 | refund 或待定 | 仅方向明确时 | 依 direction |

明确 direction 与符号冲突时进入 pending_reason=source_conflict。不得仅凭负号确认退款，除非来源规则明确规定负数表示退款。

## 3. 舍入和分摊

- 元转分最多两位小数，少一位右补零，超过两位返回 YUNSHU_AMOUNT_PRECISION。
- 直线摊销 q=floor(amount_minor/n)，r=amount_minor-q*n，前 n-1 片 q，最后一片 q+r，切片之和必须等于源账。
- 按比例分摊先 floor 每片 exact，余数按最大余数法分配，余数相同按 source_ref 稳定排序。
- 汇率换算为 round_half_away_from_zero(source_minor*rate_num/rate_den)。
- 百分比展示最多两位小数，比较和存储使用未舍入 decimal。除数为 0 返回 null。
- rounded result 必须记录 rounding_mode、rate_ref 或 schedule_hash。

## 4. 多币种和汇率

- 单 currency 查询遇到其他币种返回 YUNSHU_CURRENCY_MIXED，不能丢弃后声称 complete。
- 不允许隐式 1:1 换算；查询时不自动取倒数，也不经第三币种做三角换算（反向汇率须单独录入并确认快照）。
- 只有同时提供已确认快照的 rate_ref、rate_timestamp、stale_after_seconds、conversion_as_of、rate_num、rate_den 才可折算；统一使用字段名 rate_ref（取消旧称 rate_source）。
- 取 rate_timestamp <= conversion_as_of 的最新 (base_currency, quote_currency) 快照；缺失时目标金额为 null 并写 warning `fx_missing:<BASE>/<QUOTE>`。
- 当 conversion_as_of - rate_timestamp > stale_after_seconds 时视为过期，不得用于换算，目标金额为 null 并写 warning `fx_stale:<snapshot_id>`。
- conversion_as_of 晚于查询 as_of 时返回 YUNSHU_INVALID_ARGUMENT。
- 显式传入 reporting_currency 时逐笔折算：全部成功为 complete，部分成功为 partial（未折算项保留并逐条写 warnings，禁止静默丢弃），全部失败为 error。
- 汇率快照字段、rate_ref、rate_timestamp 与所用 snapshot_id 进入 refs，历史报告保存原 snapshot。
- 首版不做实时汇率抓取，只接受手工录入或对账单导入并经人工确认的不可变快照（修正通过追加新快照完成，禁止原地 UPDATE/DELETE）。

### 4.1 精确整数换算与 ISO 4217 小数位指数（e）

| 币种代码（currency） | 小数位指数 e | 最小单位 |
|---|---:|---|
| CNY、USD、EUR、GBP、HKD、SGD、AUD、CAD、CHF | 2 | 分 / cent |
| JPY、KRW | 0 | 日元 / 韩元 |
| KWD、BHD、OMR | 3 | 费尔斯 / 第纳尔分 |

换算必须使用 `big.Int` 精确整数运算（禁止 float64），按 half_away_from_zero 舍入：

```text
target_minor = round_half_away_from_zero( source_minor * rate_num * 10^e_quote / (rate_den * 10^e_base) )
```

中间结果或最终 target_minor 超出有符号 int64 范围时返回 YUNSHU_AMOUNT_OVERFLOW。

### 4.2 逐笔结算（Per-Entry Settlement，v11）

外币账目的原始金额（`ledger_entries.amount_minor` + `currency`）永远不可变；银行/发卡行实际扣款金额或人工确认的汇率换算结果作为**独立的追加记录**存入 `entry_settlement`，不改写原账目行。

| 字段 | 约束 |
|---|---|
| settlement_id | `stl_<id>` 主键，不可变 |
| entry_id | 外键 → `ledger_entries.entry_id` |
| settlement_currency | ISO 4217 三字母（通常为 CNY），可与原币种不同 |
| settlement_amount_minor | INTEGER，`>= 0`，按 settlement_currency 的 e 取最小单位 |
| settlement_mode | `actual_billed`（账单实扣金额，原样记录）或 `fx_snapshot`（按已确认快照换算，`fx_snapshot_id` 必填） |
| settlement_date | `YYYY-MM-DD`，结算所依据的业务日（Asia/Shanghai） |
| fx_snapshot_id | 可空外键 → `fx_rate_snapshot`；`fx_snapshot` 模式必填，`actual_billed` 模式可空 |
| effective_rate_num / effective_rate_den | 均 `> 0`；有效汇率 = `target_minor·10^e_src / (source_minor·10^e_tgt)`，用 `big.Int` 做 GCD 约分（禁止 float64），约分后超出 int64 返回 YUNSHU_AMOUNT_OVERFLOW |
| rate_ref / source_ref | 汇率或账单来源引用（如卡账单号、快照 rate_ref） |
| audit_id | 外键 → `audit_events`，每次写入必有审计事件 |
| created_at / superseded_at / superseded_by | 追加时间；被替换时一次性写入 superseded_at 与 superseded_by |

规则：

- **actual_billed**：以账单实扣金额为准，不重新取整；`effective_rate_*` 由原始金额与实扣金额反推（如 USD 99.00 → CNY 718.24 = 17956/2475）。
- **fx_snapshot**：`settlement_amount_minor = ConvertMinor(原始金额, 快照 rate_num, rate_den)`（§4.1 舍入规则），`effective_rate_*` 等于快照汇率约分。
- **只追加**：禁止 DELETE；UPDATE 仅允许把 `superseded_at` / `superseded_by` 由 NULL 一次性置值。更正以新增记录并替换旧记录完成，历史记录与审计链完整保留。
- 同一账目同一 `settlement_currency` 至多一条 active（`superseded_at IS NULL`）结算；应用层在写入新结算时替换该账目所有现行结算，保证每笔账目最多一条现行结算。
- **有效 CNY 金额**：`currency = CNY` → `amount_minor`；否则若现行结算币种为 CNY → `settlement_amount_minor`；否则为“未结算外币”，仍遵守 §4 首条（单币种聚合返回 YUNSHU_CURRENCY_MIXED，禁止隐式折算）。已结算为 CNY 的外币账目在 Today / 月度支出 / 分类 / 趋势 / 月度复盘 / 报销基数中按 CNY 计入。

### 4.3 按业务日取历史汇率（Per-Entry Business-Date Lookup）

- `LookupSnapshotForDate(base, quote, business_date)`：取 `rate_timestamp <= business_date 当日结束（Asia/Shanghai 23:59:59.999999999）` 的最新已确认 (base, quote) 快照；无快照 → null（`fx_missing`）；`end_of_business_date - rate_timestamp > stale_after_seconds` → 过期，返回快照但标记 `fx_stale`，不得用于换算。
- `FXConversionInput.business_date` 可选；提供时该笔使用**自己业务日**的快照（如 2026-11-05 与 2026-11-27 的两笔 USD 各用当日汇率），缺省时沿用请求级 `conversion_as_of`（完全向后兼容）。
- 仍禁止倒数与三角换算；FX.ConvertCurrentMonth 对每笔外币账目传入其 business_date。

## 5. 金额边界矩阵

| 条件 | 必须行为 |
|---|---|
| 超 int64 | YUNSHU_AMOUNT_OVERFLOW |
| 超两位小数 | YUNSHU_AMOUNT_PRECISION |
| 小写 currency | 拒绝或显式规范化，不能静默混用 |
| amount_minor<0 | storage rejected |
| refund | amount_minor 正数、direction=refund |
| 缺金额 | null/pending，不写 0 |
| 缺汇率 | partial/error，不能 1:1 |
| 除零 | ratio=null |
| 分摊余数 | 最后切片或最大余数法，合计守恒 |
| NaN/Infinity | YUNSHU_INVALID_ARGUMENT |

## 6. 十个金额解析测试

| # | 输入 | 期望 |
|---:|---|---|
| 1 | -88.00，无 direction | 仅在来源规则允许时转 8800/refund |
| 2 | ¥1,088.00 | amount_minor=108800 |
| 3 | 88 | amount_minor=8800 |
| 4 | 0.1 | amount_minor=10 |
| 5 | 0.1+0.2 | 拒绝表达式 |
| 6 | 88.999 | YUNSHU_AMOUNT_PRECISION |
| 7 | 92233720368547758.07 | int64 最大值，允许 |
| 8 | 92233720368547758.08 | YUNSHU_AMOUNT_OVERFLOW |
| 9 | -0.00 | 数值 0，不是缺失 |
| 10 | 空字符串 | pending/失败报告，不写 0 |

## 7. 施工级接口

Money 必须含 Minor int64 和 Currency string。ParseMoney 接收原始字符串、默认币种和来源方向，Error 非空时不得返回部分 Money。聚合函数接收带币种 Money，不接收裸 int64。

汇率 snapshot 字段为 rate_ref、rate_timestamp、conversion_as_of、rate_num、rate_den、rounding_mode。conversion_as_of 晚于查询 as_of 返回 YUNSHU_INVALID_ARGUMENT。

## 8. 实现验收

- 任一转换前后断言整数合计守恒。
- overflow 测试确认数据库没有新增 entry。
- CNY 与 USD 混合查询返回 YUNSHU_CURRENCY_MIXED。
- 缺汇率确认目标金额 null 且有 warning。
- 退款和同额消费净支出为 0，两个 source_refs 均保留。

## 9. 现 spec 冲突

| 现 spec 说什么 | 本文说什么 | 建议 |
|---|---|---|
| domain-model.md 说 INTEGER 且方向另存 | 本文明确 int64 上限和 checked arithmetic | Store 补 overflow 测试 |
| aggregation.md 只说首版 CNY | 本文规定混币种拒绝，折算需 snapshot | Binding 禁止隐式汇率 |
| aggregation.md 未规定按比例余数归属 | 本文规定最大余数法和稳定排序 | schedule 保存 rounding metadata |
| agent-api.md 只规定整数分 | 本文补充解析、精度和错误码 | CLI/MCP 复用 parser |

## 10. 测试命令

go test ./web -run 'Test.*Amount|Test.*Currency|Test.*Rounding' -count=1

## 11. 施工级金额接口

~~~go
type Money struct {
    Minor int64
    Currency string
}
type ParseMoneyResult struct {
    Money *Money
    Raw string
    Warning *string
    Error *ServiceError
}
~~~

ParseMoney 接收原始字符串、默认币种和来源方向。Error 非空时不得返回部分 Money。Money.Minor 永远非负。聚合函数接收带币种 Money，不接收裸 int64。

## 12. 汇率快照

| 字段 | 类型 | 约束 |
|---|---|---|
| snapshot_id | TEXT | `fx_<id>` 主键，不可变 |
| base_currency | TEXT | ISO 4217 三字母，且 base_currency <> quote_currency |
| quote_currency | TEXT | ISO 4217 三字母 |
| rate_ref | TEXT | 必填（替代旧称 rate_source） |
| rate_timestamp | TIMESTAMP | 必填，RFC 3339 带偏移 |
| stale_after_seconds | INTEGER | >0，超期即判过期且不参与换算 |
| conversion_as_of | TIMESTAMP | 查询时指定，不晚于查询 as_of |
| rate_num | INTEGER | >0（1 主单位 base 折合 rate_num/rate_den 主单位 quote） |
| rate_den | INTEGER | >0 |
| rounding_mode | TEXT | half_away_from_zero |

conversion_as_of 晚于查询 as_of 返回 YUNSHU_INVALID_ARGUMENT。历史报告保留原 snapshot；快照禁止 UPDATE/DELETE 或隐式求倒/三角套算。

## 13. 额外解析测试

| # | 输入 | direction | 期望 |
|---:|---|---|---|
| 11 | +88.00 | expense | 8800 |
| 12 | +88.00 | income | 8800，不进支出 |
| 13 | ¥-88.00 | refund | 正 8800，退款 |
| 14 | 1,000.10 | expense | 100010 |
| 15 | 1. | expense | 100 |
| 16 | .10 | expense | 10，若 parser 允许 |
| 17 | 1e3 | expense | 拒绝科学计数法 |
| 18 | NaN | expense | 拒绝 |
| 19 | 92233720368547758.08 | expense | overflow |
| 20 | 0.00 | expense | 非空指针 0 |

## 14. 不变量和差异

- 任何摊销 schedule 的切片和必须等于源账。
- 任何汇率换算必须可由 rate_ref、rate_num、rate_den 重放。
- 任何负数都不能写入 amount_minor。
- web/import.go 当前 parseAmountMinor 已处理符号和小数，但新错误码、checked multiplication 和多币种转换仍待实现。
- 该差异只记录，不在本任务改代码。
