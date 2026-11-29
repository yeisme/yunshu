# 云枢统计口径

> 本文件是所有 UI、导出、MCP 和 CLI 的唯一统计事实源。每个结果都返回 as_of、timezone=Asia/Shanghai、data_scope、coverage_state、source_refs 和 warnings。

## 1. 统一过滤器

查询先解析 from、to 为带 offset 的时间区间 [from,to)，再按 Asia/Shanghai 计算 business_date。默认 as_of 为查询开始时刻，查询执行期间不改变。账目只有 status=confirmed 才进入确认口径，pending 与 excluded 单列。direction=expense 为正支出，direction=refund 为负抵减，income 与 transfer 不进入支出。

顶层 envelope.state 只允许 complete|empty|partial|error，定义见 design/contract/CONTRACT.md。业务子项仍可使用 unavailable|not_comparable|future_only|unknown，但这些状态下沉到 payload，顶层通常为 partial；只有查询、存储或参数失败才是 error。没有来源是 empty，来源存在但时间段无账是 complete 且结果为 0。不可比不返回百分比。

多币种查询默认拒绝混合聚合并返回 YUNSHU_CURRENCY_MIXED。只有调用方传入已确认的汇率快照、汇率来源和 conversion_as_of 才可折算。第一施工切片只对同一 currency 聚合。

重复入账由 dedupe_key 和跨来源候选重复决定。已确认记录不会因查询再次去重。候选重复仍为 pending，因此不进入确认合计。

## 2. 本月已确认支出 mtd_expense

给定本地业务月 M 和 as_of，定义 month_start=当月1日00:00，period_end=min(as_of,下月1日00:00)。

公式：mtd_expense_minor = Σ signed_amount_minor。服务端先把 occurred_at 解析为带 offset 的瞬时值并派生 business_date=Asia/Shanghai 日期，再以 business_date 落在本地月 [month_start, period_end) 且 occurred_at_epoch_ms <= as_of_epoch_ms 过滤。禁止直接用 RFC3339 字符串比较跨 offset 的 occurred_at。

跨月账目按 occurred_at 转换后的 business_date 归属。未来账目不进入，即使已确认。没有来源返回 empty 与空值，不能返回 0。来源部分覆盖时返回当前已确认数和 partial，不得声称完整。

## 3. 上月同期 previous_mtd_expense

previous_start=上月1日00:00。目标结束日取上月存在的同一日时刻，若上月没有该日则取上月月末的下一日00:00，并设置 truncated=true。公式与本月相同。

若上月没有任何符合过滤条件的已确认账，返回 coverage_state=not_comparable、comparison=null。若上月有记录，delta_minor=current_minor-previous_minor，ratio=delta_minor/previous_minor 仅在 previous_minor != 0 时返回。上月为 0 时只返回 delta_minor 和“上月为 0，百分比不可用”。跨月时显示 truncated。

## 4. 日支出 daily_expense

输出本地月的每一个自然日，区分 observed|no_record|future|unavailable。observed.amount_minor 是符合 confirmed、同 currency、business_date=d、occurred_at<=as_of 的 signed_amount_minor 之和。

no_record 是来源已覆盖但当天无账，不等于未来。未来日不填金额。当前日只统计截至 as_of 的账。缺来源日返回 unavailable，不画 0。少于两个有数点时不生成趋势结论，两个点也不连线宣称趋势。

## 5. 周支出 weekly_expense

周边界为北京时间周一 00:00 到下周一 00:00。进行中周的结束为 min(as_of,next_week_start)。每周金额使用日口径相同。跨月的周不截断，结果带 month_overlap=true。无来源是 empty，来源覆盖部分是 partial。未来周只返回 future 状态，不计金额。

## 6. 六个月趋势 monthly_trend

生成包含当前月在内的六个自然月。每月公式复用 mtd_expense 的确认过滤，但已结束月结束于下月1日，当前月结束于 as_of。缺月分两种：来源覆盖且无账返回 0，来源未覆盖返回 null 和 missing_coverage。图表不得把两者画成同样的柱。

## 7. 分类构成 category_breakdown

category_minor[c] = Σ signed_amount_minor，条件是 mtd_expense 的全部过滤 + category_id=c。share[c] = category_minor[c] / total_minor。

total_minor=0 时所有 share 为 null，不返回 NaN。未归类使用虚拟 uncategorized 行，永远保留。分类排序按金额降序，金额相同按 sort_order 再按名称。分类规则变更只影响后续重算结果，历史 lineage 不被改写。

## 8. 待确认 pending_queue

pending_count = COUNT(status=pending)。金额统计按 **方向 + 币种** 分别聚合（例如 `expense` / `refund` / `income` / `transfer` 分组），**禁止把不同方向或不同币种的 pending 金额直接加总**（修复 D4）；未指定单方向且队列包含多种方向或币种时，`pending_minor` 返回 null 并在 `warnings` 中标注 `pending_mixed_directions` / `pending_mixed_currencies`，分项明细保留在队列条目与分组汇总中。金额可跨月，队列默认按发生时间排序。重复候选、来源冲突、金额推断分别保留 pending_reason。处理为 confirmed 后，确认时间进入审计，但账目发生月不改变。处理为 excluded 永不回填统计。零笔返回 cleared=true。

## 9. 来源覆盖与新鲜度 source_coverage

每个来源记录 coverage_start、coverage_end、last_success_at 和状态。查询区间被来源覆盖的来源数为分子，所需来源集合数为分母。无明确所需来源集合时不显示伪造分母，返回 coverage_state=unknown。从未成功是 never_succeeded，失败是 failed，过期阈值由来源周期或明确配置给出，缺阈值不得硬编码 35 天。

## 10. 订阅年化 subscription_annualized

周期明确时，weekly=price_minor*52、monthly=price_minor*12、quarterly=price_minor*4、half_yearly=price_minor*2、yearly=price_minor。

irregular|unknown、变额且没有确认周期时返回 null 与 period_unknown。只使用已确认扣费序列。未来预计扣费不进入年化合计。跨币种订阅分别输出，不做隐式换算。取消待结束仍计入已发生历史，结束后新扣费只进入异常候选。

## 11. 订阅生命周期与每次成本

当前周期是上次已确认扣费时间到下一次已观察或有充分证据的预计时间。只有至少两次相邻扣费且周期差异在容差内才生成预计时间，单次扣费不知道周期时返回 unknown。cost_per_use = confirmed_period_price_minor / accepted_usage_count，accepted_usage_count=0 时返回 null 和 no_usage_data，不返回无穷大。利用率标签未填写时散点 X 值为 null，不进“贵且没用”区域。

## 12. 资产市值 asset_market_value

market_value_minor = quantity_decimal * price_decimal * scale。实际实现必须使用定点运算和明确舍入模式。价格、数量、估值时间和价格来源缺任一项，返回 unavailable。超过 stale_after_seconds 返回 stale 并保留最后观测值，但 UI 与 Agent 必须标 stale。不同币种禁止直接求和，净资产和损益暂为待定。

## 13. 读数聚合 reading_aggregate

体重、睡眠、饮水、运动和体检读数只使用 quality=observed AND status=accepted。缺测日不插值。时间窗口按北京时间自然日，跨月窗口以查询区间为准。平均值为 Σ value / count，中位数要求至少 5 个观测，7 日均线要求窗口内至少 3 个观测，否则 null 与 insufficient_data。estimated 仅在显式请求时纳入，并在结果中标记。

睡眠时长跨午夜按来源提供的开始/结束时间计算，缺任一端则不推算。体检参考范围来自记录本身，缺范围不判越界。越界只创建提示级事件单，不输出医学结论。

## 14. 设备状态 device_health

设备只有连续 3 次探测失败才是 offline。失败次数不足时是 degraded 或 unknown，探测间隔由来源返回。备份新鲜度使用最后成功时间和配置阈值，阈值缺失为 unknown。磁盘使用率仅在 total_bytes>0 且 used_bytes<=total_bytes 时计算。未来探测时间不算成功，缺读数不补 0。

## 15. 结果可追溯要求

每个聚合结果必须返回构成记录 ID 或可查询的 source_refs，并返回 formula_id、formula_version、as_of、timezone、data_scope、coverage_state、warnings。导出和 Agent 报告必须复用同一快照，不能在调用方重新算比例或补缺失。

## 16. 摊销支出 amortized_expense

摊销只生成分配视图，不改变现金制的 mtd_expense。对一个已确认源账 e 和包含 n 个自然日的闭区间 [start_date,end_date]，直线法先计算 q=floor(e.amount_minor/n)，将 r=e.amount_minor-q*n 分配给最后一个切片。

公式：slice[i].amount_minor = q + (i=n-1 ? r : 0)，且 Σ slice[i].amount_minor = e.amount_minor。

period_start、period_end 按北京时间自然日切分，跨月账按切片日期进入摊销月报。未来切片可以出现在计划和订阅提醒，但不得进入现金制本月支出。源账缺失、excluded、currency 不同或日期范围无效时返回 unavailable，不生成部分切片。自定义法必须返回 schedule_hash、舍入余数和每个切片的 source_refs。摊销结果的 data_scope 必须标 amortized_confirmed，不可与 confirmed_only 现金合计相加。

## 17. 口径版本和快照

每次聚合固定 formula_id、formula_version、as_of 和输入筛选器。相同快照的 UI、导出、MCP 和 CLI 必须得到相同记录集合与金额。公式升级不得静默改写历史报告，旧报告保留其 formula_version 并能重新定位 source_refs。原有现金口径固定为 `agg-v1`，本文第 18–19 节新增口径不得改动 `agg-v1` 既有行为。

## 18. 报销净支出与在途应收口径（`agg-net-reimb-v1`）

Envelope 新增可选参数 `basis: "gross" | "net_of_reimbursement"`，默认 `gross`（即保持既有 `agg-v1` 的 `mtd_expense` 不变）；使用 `net_of_reimbursement` 时 `formula_id` 标为 `agg-net-reimb-v1`：

- `gross_spend`：等于 §2 已确认 `mtd_expense`，原始 `ledger_entries` 永不被报销状态原地改写。
- `reimbursable(period)`：关联到符合 period、已确认、`direction='expense'` 账目的生效申领项 `claimed_minor` 之和（已移除墓碑项及所属申领状态为 `rejected` / `written_off` 的项不计入）。同笔账目所有生效申领 `Σ claimed_minor <= amount_minor`，超额返回 `YUNSHU_REIMBURSEMENT_EXCEEDED`。
- `net_personal_spend = gross_spend - reimbursable`；若申领后续变为 `rejected` 或 `written_off`，相应金额自动回流为个人净支出，形成「垫付 -> 结清或核销」闭环。
- 收入与结清不重复计账：在 `net_of_reimbursement` 口径下，已通过 `reimbursement_settlement` 链接到申领的入账金额不计入个人收入。
- 在途应收（`in_transit_receivable`）：仅统计 `submitted` / `partially_settled` 申领的 `Σ claimed_minor - Σ settled_minor`，独立展示于应收栏目，**禁止并入流动现金余额或 Safe-to-Spend**。

## 19. 现金流预测与 Safe-to-Spend 边界

- **严格事实边界**：Safe-to-Spend（`safe_to_spend`）与 30/90 日现金流预测只读取已确认账户余额快照（`account_balance_snapshot`）、定期收支与活跃订阅事实；预测结果标为 `projected` / `observed` / `partial` / `unavailable`，**绝不进入或改写已确认/本月已发生账目（`mtd_expense` 等）聚合**。
- **无锚点与缺口降级**：缺失未过期余额快照时状态为 `empty` / `unavailable`，`AmountMinor == nil`（禁止以 0 冒充未知）；存在 `irregular` / 未知周期订阅或混币种时，顶部或子项标记 `partial` 并附 `period_unknown` / `currency_mixed` warning，同时保留完整 `formula` 与 `refs` 供 AI 副驾与导出逐字溯源。
- **确定性**：同一 `as_of`、同一已确认快照与定期计划集合下，预测序列与性质守恒（`Σ(inflow - outflow) == closing(last) - L0`）必须逐字节可复现，禁止浮点计算。
