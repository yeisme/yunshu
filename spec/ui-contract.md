# 云枢 UI 数据契约

> UI 只消费聚合层与领域服务返回的数据，不在组件中重算金额。所有屏幕都显示 as_of、时区、数据范围和缺口状态。

## 1. 通用响应

响应必须是 design/contract/CONTRACT.md 定义的顶层 Envelope<T>，包含 request_id、state、data、as_of、timezone=Asia/Shanghai、data_scope、coverage、formula、refs、warnings、error。禁止嵌套 meta。

顶层 error 只表示查询失败。业务子项 unavailable、not_comparable、future_only 保留在 data 内，顶层使用 partial 并显示缺口。empty 显示导入第一份动作，partial 显示已覆盖来源数。

## 2. 今日屏幕 today

请求：GET /ui/today?as_of=TIMESTAMP&currency=CNY。

| 字段 | 类型 | 必填 | 用途 |
|---|---|---:|---|
| period.label | TEXT | 是 | YYYY-MM |
| mtd.total_minor | INTEGER | 条件 | 本月确认支出 |
| mtd.currency | TEXT | 是 | 金额单位 |
| comparison.state | TEXT | 是 | comparable|not_comparable|zero_base|unavailable |
| comparison.delta_minor | INTEGER | 否 | 差值 |
| comparison.ratio | DECIMAL | 否 | 上月非零时百分比 |
| comparison.truncated | BOOLEAN | 是 | 上月较短时为 true |
| pending.count | INTEGER | 是 | 待确认笔数 |
| pending.amount_minor | INTEGER | 是 | 待确认金额 |
| daily.points[] | JSON | 是 | 每日状态与金额 |
| recent_entries[] | JSON | 是 | 最近三笔，含 entry_id、merchant、amount、status |
| source_coverage | JSON | 是 | 来源覆盖与最后成功时间 |

状态规则如下。无来源显示“还没有账单”和“导入第一份”，图表不画坐标轴。本月无账显示“本月暂无支出”，金额为 0，来源状态仍可见。上月无记录显示“上月无记录，不可比”，不显示百分比。查询失败显示“暂时读不到数据”和重试，不显示旧数字。pending.count=0 显示“清完了”，不隐藏队列入口。

### 2.1 月历与复盘的桌面读取接口

MyGo 与预览服务共用只读 RPC `Ledger.MonthReview(month)`。传入 `YYYY-MM`，空字符串取账本截止月。允许从 1900 年 1 月回看到截止月。月份非法或晚于截止月返回 `YUNSHU_INVALID_ARGUMENT`。本月按上海时间截到当前账本时刻，历史月截到次月第一天前一纳秒。切换月份时，一并更新汇率截止日。

- 返回 `month`、`as_of`、`totals`、`days`、`categories`、`comparison` 和 `coverage`。月份和每日的金额单位均为人民币分。同期比较按上月相同时间跨度计算。
- `entry_count` 仅含可折算的已确认支出及退款，收入单独计数。净支出为支出减退款，结余为收入减净支出。待确认、转账、排除项和无法折算的记录分别计数，不参与合计。作废记录不进入账册。
- `days` 只含该月自然日。前端补齐周一开头的 42 格，不在相邻月日格展示金额。每天的 `covered` 区分来源覆盖和已有记录，`state` 区分已记录、无记录、来源未覆盖和未来。缺汇率导致无法合计或无来源且无有效收支时显示「—」。
- 逐笔查询沿用 `Ledger.QueryEntriesPage`，传入所选范围和同一 `as_of`，游标翻页不变更截止时刻。图片导出不新增上传或写库接口。

### 2.2 总览背页

本月背页始终读取账本截止月份的 `MonthReview`。选中历史月时，不能取历史月数据填入本月卡片。单日背页用业务日和账本截止时间调用 `Ledger.queryEntriesPage`，按时间倒序展示最多三笔，待确认、作废和不计入项带文字说明。「查看小票」使用整日查询的总笔数。

核对卡展示全账本 `pending`。只有分组笔数之和等于总数时才展示金额。队列只返回摘要时保留与总数匹配的服务端分组，不能用可见的几行推算全量金额。没有足够信息时只显示总笔数。遮罩状态下正背面均不透露金额。

## 3. 账本屏幕 ledger

请求：GET /ui/ledger?from=TIMESTAMP&to=TIMESTAMP&status=all&keyword=&cursor=。

每行必须有 entry_id、business_date、occurred_at、merchant_name、category_name 或“未归类”、amount_minor、currency、direction、status、pending_reason、source_ref_count、revision。详情抽屉必须返回原始来源文件、locator、原始行摘要、确认历史、审计 ID 和可执行动作。

确认、标不计入、改分类都提交 expected_revision 和 idempotency_key。重复确认返回原 receipt，revision 冲突显示“数据已变化，请重新打开”。搜索无结果显示“这笔还没进账”和补录入口，补录只能创建 pending。

## 4. 回顾屏幕 review

请求：GET /ui/review?from=DATE&to=DATE&currency=CNY。

必须返回 monthly_trend[6]、category_breakdown[]、largest_entry、comparison、coverage。月趋势项包含 month、total_minor、state=observed|zero|missing_coverage|unavailable。分类项包含 category_id、name、amount_minor、share 或 null、delta_minor、direction=up|down|flat|unknown。

分类总额为 0 时份额为空。缺月显示“无数据”，有来源但零支出显示 0。回顾结论只能由返回的差值和 source_refs 生成，不允许模型或组件猜测原因。

### 4.1 资金流向

流向图读取所选范围内状态为 `confirmed`、金额为正整数的收入和支出。每次只合计一种原币，优先显示 CNY，排除转账、退款和待确认项。账户按 `EntryRow.account_name` 去除两端空白后归组，同名账户合并，缺失值单独归组。收入没有有效分类名时可沿用原账目中的付款方。仅展示有原始记录支持的相邻连接，按账户汇总的实线可下钻到对应记录。

分类统计、对比期和分类明细共用所选原币。外币不参与人民币预算比较。顶部月度现金流摘要使用账本月快照，独立于下方的区间和币种筛选。

有收入时，逐户计算「流入减流出」。正数计入留存，负数的绝对值计入缺口。差额使用虚线，标明推算，既不添加交易也不改变总额或笔数。只见支出时省去来源列和差额。隐私模式使用笔数确定顺序及尾部合并，同宽纸带隐藏金额、推算项和明细。切换月份、原币或遮罩会清空选择。

## 5. 订阅屏幕 subscriptions

请求：GET /ui/subscriptions?status=&renews_before=DATE。

列表每项包含 subscription_id、merchant_name、plan_name、price_minor、currency、billing_period、annualized_minor 或 null、next_renewal_at 或 null、next_amount_minor 或 null、lifecycle_status、utilization_label 或 null、source_refs、revision。预计字段必须带 is_forecast=true，绝不进入已发生合计。

散点坐标使用 utilization_label 映射的离散值，未评估点 x=null。周期未知只显示“周期未知”，不画单点预测。取消待结束仍显示当前付费期，结束后再扣款显示关联异常。

## 6. 跨域屏幕的待定契约

plan-v6 中的异常、身体、饮食、设备、资产、读数可以使用领域模型，但在来源适配未定前统一返回顶层 partial，业务字段保留 state=unavailable 或 empty。不得用视觉稿样例值替代真实数据。资产市值需要价格源，健康读数需要 Health Connect 映射，设备需要探针来源，缺一项就显示具体缺口和“配置来源”动作。

## 7. 交互和可访问性

状态必须使用文字加图标，不能只靠颜色。金额以原币最小整数单位传输，按币种精度显示，使用 tabular-nums 和右对齐。快捷键为 ⌘K 全局搜索、⌘F 账本过滤、Enter 处理当前待确认项、Esc 返回。所有写操作在 UI 显示影响范围、证据来源和撤销入口。
