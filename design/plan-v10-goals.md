# 云枢 v10：目标驱动财务规划（给后端的规格）

> 委托：T-yunshu-v10-goals · 视觉稿：`design/visual-v10/`（5 屏 + 16 张 CDP 截图）· 基准：`design/visual-v5/`、`design/visual-v6/`（只读）
> 2026-11-21 · 本文是能直接实现的规格：字段、公式、判定表、阈值和验收向量。视觉稿里的每个数字都由 `visual-v10/src/engine-*.js` 按本文公式算出，§11 的验收向量就是从它导出的。
> 先写结论，再写理由；没把握的集中在 §12。

---

## 0. 结论先行

1. **目标（goal）是一个新实体，但它不产生任何「已发生」的数字。** 侧栏新开一组「规划 · 还没发生的」，和「钱 · 已经发生的」分开。计划、预计、假设收益永远不进账本、回顾、今日的任何合计。
2. **倒推的默认口径是 0% 收益（储蓄口径）。** 「每月需存」只用目标金额、资金到位日、已存的钱和确定的自动来源（公积金）来算。收益只回答另一个问题：按你实际能存的速度，要多少年化才够。云枢不会为了让目标「可行」去假设收益。
3. **一句话倒推公式：每月需存 = ⌈(资金需求 − 已付 − 已存 − 自动来源 × n) ÷ n⌉，n = 从下一个存入日到资金到位日之间的存入次数。** 预计达成日是反过来解：按当前速度逐月累加，第一次 ≥ 资金需求的那个存入日。
4. **可行性三档按「容量」判，不按「速度」判。** 容量 = 可支配结余按优先级逐月分配给各目标后，这个目标能分到多少。三档：轻松达成 / 需调整 / 不现实，另有第四态「数据不足」（收入或支出不满 3 个完整月）。真实数据今天就处在第四态。
5. **应急金是地基，不是目标。** 每个存入日先把应急金补到 6 个月（开销 + 月供），剩下的才按优先级分给目标；划给目标的钱不算应急金。
6. **负债健康四个指标，阈值都写依据：** 负债率 50% / 70%、月供收入比 30% / 50%（税后到手）、应急金 6 / 3 个月、流动性比例 2 / 1 倍。买房、买车目标的可行性会把「买入后」的四个指标一起算进来。
7. **车是会贬值的自用资产，车贷是负债。** 车按折旧模型计入净值，但不算流动资产、不进应急金；买车目标是消费型目标，达成那天净值会因为税费保险立刻下降，云枢提前算给你看。
8. **投资按「钱什么时候要用」分四桶，只给资产类别的上下限：** 现金（6 个月内）/ 稳健（6 个月–2 年）/ 平衡（2–5 年）/ 成长（5 年以上）。每个目标的权益上限 = min(桶上限, 你能接受的推迟换算出的亏损预算)。不推荐产品、不预测收益、不承诺不亏。

---

## 1. 我改写或否决的委托要求

| # | 委托原文 | 我的处理 | 理由与替代 |
|---|---|---|---|
| 1 | 「≤2 个月（现金/货基）、1 年（稳健）、3 年（平衡）、5 年+（成长）」 | **改成连续边界：< 6 个月 / 6 个月–2 年 / 2–5 年 / ≥ 5 年** | 原写法有空档（2 个月到 1 年、1 到 3 年落在哪？）。边界也偏短：半年内要用的钱连短债的小幅回撤都不该承担，所以现金桶放宽到 6 个月。分桶按「距资金到位日」而不是「距死线」。 |
| 2 | 「每月需存多少」（未说收益） | **默认 0% 收益倒推；收益只作反算** | 用假设收益算需存，等于用预测让目标变得好看。0% 名义收益大致相当于「现金收益抵掉通胀」，最保守、不依赖任何预测。界面可切 2% / 4% 试算，但超过桶上限的选项置灰，选了收益的结论最多是「需调整」。 |
| 3 | 「可行性三档」 | **三档之外加「数据不足」** | 判定需要 ≥ 3 个完整月的收入和支出。真实数据只有 11 月 20 天的支出、没有收入，硬给三档就是编。`goals.html#real` 画了这个状态。 |
| 4 | 「死线」 | **拆成两个日期：资金到位日 `funds_needed_by` 和死线 `target_date`** | 买房要网签前一个月首付到位，旅行要出发前一周付尾款。所有倒推按资金到位日算；时间轴上晚于到位日标黄，晚于死线标红。 |
| 5 | 「按紧迫度排序」 | **定义为余量比 = (资金到位日 − 预计达成日) ÷ (资金到位日 − 今天)，升序** | 只按日期排，2 个月后、略有余量的旅行会排在严重落后的买车前面。余量比把「落后多少」和「还剩多久」放在一起。 |
| 6 | 「分期」 | **解释为「首付 + 贷款」型（kind=financed）** | 对买房买车，「分期」的真实含义是：存的是首付和税费，剩下的变成一笔未来负债。周期性（recurring）另作一类，按 sinking fund 每期重建。 |
| 7 | 「车是负债还是资产？给立场」 | **会贬值的自用资产；车贷是负债；买车是消费型目标** | 见 §6.4。只说「车是负债」会让净值少算一笔能卖钱的东西；只说「车是资产」会让人以为买车不亏。两边都写清楚。 |
| 8 | 「新增口径必须先在 aggregation.md 有定义」 | **本轮不能改 spec/（委托边界）；§10 给出要追加到 `spec/aggregation.md §18–§27`、`domain-model.md §14–§17`、`ui-contract.md §8` 的原文** | 两条要求冲突时守硬边界。按 SPEC-INDEX §4「改 plan-v6 新域：先补 domain、aggregation、ui-contract 三份证据，再进入施工」，合并前这五屏只是视觉稿，不构成施工授权。另外 SPEC-INDEX C6 把资产/投资列为待定，本模块要主人批准后才进施工切片。 |

---

## 2. 在四层结构里的位置

沿用 plan-v6 §1 的「记录 / 口径 / 异常 / 和钱的关联」：

| 层 | 规划域 |
|---|---|
| 记录 | 一次划拨（goal_contribution）· 一次估值（valuation）· 一次还款（ledger_entry 关联 liability） |
| 口径 | 进度只算已确认的划拨和已付账目；估值必须有来源和时间，过期标 stale、不补算；倒推按 0% 收益 |
| 异常 / 提醒 | 目标落后、健康指标越线是异常候选；降档、再平衡、估值过期是提醒（§9） |
| 和钱的关联 | 可支配结余来自账本的已确认收入和支出；已付订金、机票是账本里的已确认账目 |

信息架构：侧栏新增一组「规划 · 还没发生的」：目标（含详情）、时间轴、资产负债、配置。和「钱 · 已经发生的」分组，就是为了让「计划 ≠ 已发生」在导航层就看得见。

---

## 3. 实体与字段

类型约定同 `spec/domain-model.md`：金额 `*_minor` INTEGER + currency；比例、利率用定点 TEXT（下文写作 DECIMAL，scale 6）；禁止浮点。

### 3.1 目标 goal

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| goal_id | TEXT | PK，`goal_...` |
| name | TEXT | NOT NULL，1–60 |
| kind | TEXT | NOT NULL，`one_time` 一次性 / `financed` 首付+贷款 / `recurring` 周期性 |
| category | TEXT | NOT NULL，`housing` / `vehicle` / `travel` / `education` / `other`（只影响图标和默认值） |
| currency | TEXT | NOT NULL，ISO 4217；第一版只允许 CNY |
| target_amount_minor | INTEGER | one_time / recurring 必填，> 0 |
| price_minor | INTEGER | financed 必填，总价 |
| down_ratio | DECIMAL | financed 必填，(0,1]；写入时校验不低于用户填写的政策下限（政策值不内置，见 §12） |
| extra_costs | JSON | `[{label, amount_minor, basis: estimate|quote|contract}]`，税费、装修、保险等，basis=estimate 时界面标「估」 |
| loan_plan | JSON | financed 必填：`[{name, principal_minor, annual_rate, term_months, method: annuity|equal_principal, rate_source}]`，Σprincipal = price − 首付 |
| target_date | DATE | NOT NULL，死线 |
| funds_needed_by | DATE | NOT NULL，资金到位日，≤ target_date；默认 target_date − lead_days |
| lead_reason | TEXT | 可空，例如「网签前一个月首付到位」 |
| date_flexibility | TEXT | NOT NULL，`fixed` / `soft` / `flexible` |
| max_delay_months | INTEGER | soft 必填（≥ 0）；fixed 视为 0 |
| priority_rank | INTEGER | NOT NULL，活跃目标内唯一，1 最高；结余按它分配 |
| risk_bucket_override | TEXT | 可空，只允许比期限推出的桶更保守 |
| target_mix | JSON | `{cash, fixed, equity}` 百分比整数，和为 100，必须落在桶区间内 |
| cancellable | BOOLEAN | NOT NULL |
| cancel_fee_minor | INTEGER | 可空，取消要付的钱（退票费等） |
| pace_planned_minor | INTEGER | 可空，用户承诺的每月划拨额（不足 3 个月实际记录时用） |
| recurrence | JSON | recurring 必填：`{period: yearly|quarterly|monthly, next_target_date}` |
| status | TEXT | NOT NULL，见 §3.7 |
| achieved_at / cancelled_at | TIMESTAMP | 对应状态必填 |
| converted_asset_id | TEXT | 可空，达成后转成的资产（设备、车、房） |
| revision、created_at、updated_at、source_refs、metadata | — | 公共字段 |

### 3.2 资金来源 goal_allocation

一分钱只属于一处：同一资产被多个目标划拨时，Σ固定额 ≤ 该资产估值，且 `mode=whole` 的资产不能再被别的目标划拨。

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| allocation_id | TEXT | PK，`gal_...` |
| goal_id | TEXT | NOT NULL；应急金用保留 id `goal_emergency` |
| asset_id | TEXT | NOT NULL |
| mode | TEXT | NOT NULL，`whole` 整个资产 / `fixed` 固定金额 |
| amount_minor | INTEGER | mode=fixed 必填 |
| usage_constraint | TEXT | 可空，例如 `housing_only`（公积金） |
| auto_inflow_minor | INTEGER | 可空，确定的自动流入（公积金月缴存），只能来自对账单证据 |
| since、until | DATE | 生效区间 |

### 3.3 划拨记录 goal_contribution

`contribution_id`、`goal_id`、`from_asset_id`、`to_asset_id`（可空，虚拟划拨时与 from 相同）、`amount_minor`、`occurred_at`、`status`（pending|confirmed|reversed）、`ledger_entry_id`（真实转账时关联账目）。**当前速度**只用 confirmed 记录（G5）。

### 3.4 负债 liability（新实体）

| 字段 | 类型 | 约束与含义 |
|---|---|---|
| liability_id | TEXT | PK，`lia_...` |
| type | TEXT | NOT NULL，`mortgage` / `auto_loan` / `credit_card` / `consumer_loan` / `bnpl`（花呗白条）/ `other` |
| account_id | TEXT | 可空，关联账户 |
| link_status | TEXT | NOT NULL，`linked` / `manual` / `unlinked`；unlinked 的余额为 NULL，**不是 0** |
| principal_minor | INTEGER | 可空，当前剩余本金 |
| billed_minor / unbilled_minor | INTEGER | 信用卡、花呗：已出账 / 未出账 |
| unbilled_known | BOOLEAN | NOT NULL；false 时界面必须标「不含未出账」 |
| annual_rate | DECIMAL | 可空；分期类另存 `fee_rate_monthly`，APR 由 G8 计算，不接受手填 |
| repayment | JSON | `{method, payment_minor, first_payment_on, term_months, payments_made}` |
| due_on | DATE | 可空，本期到期日 |
| origin_goal_id | TEXT | 可空，由目标达成产生的贷款 |
| as_of、source_refs | — | 余额的时点与证据 |

### 3.5 资产 asset 的扩展（domain-model §8）

在现有字段上增加：`asset_class`（`cash` / `fixed_income` / `equity` / `mixed` / `locked` / `self_use`）、`liquidity`（`t0` / `t1` / `t3` / `t7` / `maturity` / `locked` / `illiquid`）、`maturity_on`、`valuation_source`（`statement` 对账单 / `nav` 基金净值 / `market` 行情 / `amortized` 摊销余额 / `depreciation_model` 折旧模型 / `self_estimate` 自估 / `broker_quote` 中介报价 / `appraisal` 评估报告）、`valuation_confidence`（low|medium|high）、`depreciation`（JSON，自用资产）、`cost_minor`。`mixed`（混合型基金）必须由用户填权益占比，否则不进偏离计算并给 warning。

### 3.6 规划假设 planning_assumption

所有假设成套、带版本：`assumption_set_id`、`ef_months=6`、`buffer=1.2`、`red_line=0.08`、`equity_stress=0.40`、`bucket_table`（§7 的表）、`health_thresholds`（§6 的表）、`drift={abs:5, rel:0.25}`、`effective_from`、`source_note`。每个结果返回它用的 `assumption_set_id`，改假设不改历史报告（同 aggregation §17）。

### 3.7 目标状态机

```text
draft ──启用──▶ active ──资金够了──▶ achieved ──买入/消费──▶ converted（转成资产或账目）
  │               │  ├─暂停──▶ paused ──恢复──▶ active
  │               │  └─过了资金到位日还不够──▶ overdue（必须选：推迟 / 降额 / 取消，不自动处理）
  └─删除          └─取消──▶ cancelled（划拨的钱回到「未分配」；已付不可退部分留在账本）
```

---

## 4. 倒推公式（G1–G12）

### 4.0 数值约定

- 金额整数分；比例与利率 DECIMAL(scale 6)；中间结果用十进制定点，最终金额按下文规则取整，**不得用二进制浮点**。
- 时间：业务日按 Asia/Shanghai；月份差用「日差 ÷ 30.4375」只用于显示，计算一律按存入日序列。
- 规划收益的年→月换算：`i = (1 + r)^(1/12) − 1`（复利等价）。贷款按银行惯例：`i = 年利率 ÷ 12`。
- 每个结果返回 `formula_id`、`formula_version`、`as_of`、`assumption_set_id`、`data_scope=plan`、`coverage_state`、`source_refs`、`warnings`。

### G1 资金需求 goal_cash_need

- one_time / recurring：`need = target_amount + Σ extra_costs`
- financed：`down = round(price × down_ratio)`，`need = down + Σ extra_costs`，`loan_total = price − down`
- 贷款部分不进资金需求，进 G7 和健康指标。

### G2 进度 goal_progress

`saved = Σ 划拨资产当前估值`（whole 取全额，fixed 取 min(额度, 估值)）；`paid = Σ 关联到该目标的已确认账目`（订金、机票）；`progress = saved + paid`；`remain = max(0, need − progress)`；`pct = min(1, progress / need)`。估值 stale 时照用最后值并返回 warning `valuation_stale`；任何一项 unavailable 时 coverage_state=partial，不补 0。

### G3 存入日序列 contribution_schedule

`d_1` = as_of 之后第一个「每月 contribution_day（默认 10 日）」，之后逐月；`n = #{d_k ≤ funds_needed_by}`。n=0 时没有分期可言，返回 `lump_sum = remain` 和 `no_contribution_left`。

### G4 每月需存 goal_required_monthly（倒推，核心）

```text
r = 0（默认）：  pmt = ⌈ (need − paid − saved − auto × n) ÷ n ⌉
r > 0（试算）：  f = (1+i)^n，A = (f − 1) ÷ i
               pmt = ⌈ (need − paid − saved × f − auto × A) ÷ A ⌉
```

`auto` = 确定的自动流入（公积金月缴存），只来自对账单证据。取整：向上到元（100 分）。结果 ≤ 0 返回 0 和 `already_covered`。

### G5 预计达成日 goal_projected_date

`pace` = 近 3 个完整月 confirmed 划拨的月均（`pace_source=observed`）；不足 3 个月用 `pace_planned`（`pace_source=planned`，界面写「你的计划」）；两者都没有返回 `unavailable`。

```text
bal_0 = saved；对 k = 1, 2, …（上限 720）：bal_k = bal_{k−1} × (1+i) + pace + auto
预计达成日 = d_k，k = 第一个满足 bal_k ≥ need − paid 的 k
pace + auto ≤ 0 且无收益时：返回 null 和 never（不是「很久以后」）
late_months = (预计达成日 − funds_needed_by) ÷ 30.4375（显示用）
```

### G6 所需年化 goal_required_return

给定每月实际能存的序列 `c_1..c_n`（按速度时全相同；按容量时取 G10 的分配序列），求最小 r 使 `FV(r) = saved × (1+i)^n + Σ (c_k + auto)(1+i)^(n−k) ≥ need − paid`。FV(0) 已够返回 0；r 在 [0, 300%] 上二分 64 次；300% 仍不够返回 `> 300%`。r* 只用于判定和显示，**不回写到任何预计里**。

### G7 贷款 loan_payment

- 等额本息：`pmt = round(P × i ÷ (1 − (1+i)^(−n)))`，`i = 年利率 ÷ 12`；总利息 = pmt × n − P（末期轧差）。
- 等额本金：首月 = `round(P ÷ n + P × i)`，逐月递减 `P ÷ n × i`；总利息 = `P × i × (n+1) ÷ 2`。
- 剩余本金（已还 k 期）：`B_k = P(1+i)^k − pmt × ((1+i)^k − 1) ÷ i`。
- `rate_source` 必填（合同 / 银行审批 / 用户估计），用户估计时界面标「假设」。

### G8 分期实际年化 installment_apr

花呗、信用卡分期按「月费率 f × 原始本金」收费、本金逐月减少：解 `1 = (1/n + f) × (1 − (1+i)^(−n)) ÷ i`，`APR = 12 × i`。例：f=0.6%、n=12 → 名义 7.2%，实际 **13.03%**。界面只显示 APR，不显示「月费率 0.6%」这种会让人低估成本的数字。

### G9 可支配结余 monthly_surplus

`surplus = income − expense − debt_service`
- income：近 6 个完整月已确认工资类收入均值（税后到手）；不足 3 个完整月 → `insufficient_data`。
- expense：近 6 个完整月已确认支出均值，**排除**还本金（transfer）、目标划拨和已识别的一次性大额（> 单月均值 3 倍且用户确认为一次性）。
- debt_service：下一个存入日所在月要还的月供（liability.repayment），不重复计入已在 expense 里的利息账目（按 ledger_entry 关联去重）。

### G10 容量计划 capacity_plan（逐月瀑布）

对每个存入日 d_k（从 d_1 起，默认模拟到最远死线 + 24 个月）：

1. `surplus_k` = G9，但 debt_service 用当月实际要还的（现有负债到期即停；已达成的 financed 目标从购买次月起加上新贷款）；买房后的下一个月起 expense 去掉房租、加上物业维修预留。
2. **地基**：`ef_target_k = 6 × (expense_k + debt_service_k)`，先补应急金 `min(缺口, 可用)`。
3. **第一轮**：按 priority_rank，每个未完成目标拿 `min(G4 的 pmt, 剩余需求, 可用)`。
4. **第二轮**：还有剩余时，按优先级补给「落后」的目标（累计分到 < 累计应分，或已过资金到位日仍未完成）。
5. 入账：`bal += 分到 + auto`；`bal ≥ need` 时记 `done = d_k`，`buy = max(done, funds_needed_by)`。
6. 剩下的是「没分出去」，累计计入可动用现金。

输出每月分配表、每个目标的 done / buy、`avg_ratio = 平均(该目标拿钱前的可用 ÷ pmt)`（只统计资金到位日之前的月份）。**容量计划不假设收益、不含市值变动。**

### G11 可行性 goal_feasibility → §5

### G12 紧迫度 goal_urgency

`urgency = (funds_needed_by − 预计达成日[G5]) ÷ (funds_needed_by − as_of)`；预计为 never 时 −∞。升序排列，越负越靠前。

---

## 5. 可行性三档（+ 数据不足）判定表

按顺序判，命中即停：

| 步 | 条件 | 结论 |
|---|---|---|
| 0 | 收入或支出不满 3 个完整月，或目标资金估值 unavailable | **数据不足**（只显示 G4，不显示三档） |
| 1 | G10 容量计划按期（done ≤ funds_needed_by）且 avg_ratio ≥ 1.2 | **轻松达成** |
| 2 | 按期，但 avg_ratio < 1.2 | **需调整**（偏紧：收入少一点或多一笔开销就会晚） |
| 3 | 不按期，但「晚的月数 ≤ max_delay_months」或「容量序列下的 r* ≤ min(桶上限, 8%)」 | **需调整** |
| 4 | 不按期，推迟和收益单独都救不回 | **不现实** |
| 5 | financed 目标：买入后（G10 的 buy 次月）四个健康指标有红 | 强制 **不现实** |
| 6 | financed 目标：买入后有黄 | 轻松 → **需调整** |

- **桶上限**（规划最多敢假设的年化，不是预测）：现金 0%、稳健 2%、平衡 4%、成长 6%；**绝对红线 8%**：任何期限所需年化 > 8% 都不靠收益救。
- 每个非「轻松」结论必须附**至少一条单独有效的杠杆**（引擎 `levers()`）：把速度提到需存 / 每月多存 / 推迟到 X / 降首付比例到 Y（并给新月供）/ 降预算到 Z / 和前一个目标换优先级（并给对方的后果）/ 用掉允许的推迟（每月需存降到多少）。云枢只算，不替用户选。
- 依据：「按期 + 20% 余量」对应收入波动 10–15% 时仍能按期；8% 红线高于国内宽基指数长期年化的常见区间，靠它补缺口等于赌行情。

---

## 6. 资产负债与健康指标（H1–H5）

### 6.1 净值 net_worth（H1）

`净值 = Σ 资产估值 − Σ 负债余额`。规则：
- 资产按估值来源取值；`self_use` 资产（房、车、设备）计入净值，但不进 H4、H5。
- unlinked 负债余额为 NULL：净值照算，但 coverage_state=partial，界面写「白条未接入：不知道 ≠ 0」。
- 曲线：每月末快照 + 今天；任何一项 stale 或缺失的快照画空心点，悬停写明是哪一项。
- 变化拆分：`Δ净值 = 结余（含公积金缴存、还掉的本金）+ 市值变动 − 折旧`，市值变动 = 期末估值 − 期初估值 − 期间净投入。
- 多币种：沿用 aggregation §12，不同币种不直接相加，第一版只支持 CNY。

### 6.2 四个健康指标与阈值

| 指标 | 公式 | 绿 | 黄 | 红 | 依据 |
|---|---|---|---|---|---|
| 负债率 H2 | 负债 ÷ 资产 | < 50% | 50–70% | ≥ 70% | 国内金融理财师教材的家庭「负债比率」参考上限 50%；70% 时资产跌 30% 净值归零（d 为负债率时，资产跌 1−d 即资不抵债） |
| 月供收入比 H3 | 每月要还的钱 ÷ 税后到手收入 | < 30% | 30–50% | ≥ 50% | 美国房贷常用 28/36 规则的住房线约 30%；原银监会《商业银行房地产贷款风险管理指引》（2004）要求月房产支出与收入比 ≤ 50%、月所有债务支出与收入比 ≤ 55%——那是银行能借给你的上限，不是健康线 |
| 应急金 H4 | 未划给目标的现金类 ÷ (月均支出 + 月供) | ≥ 6 个月 | 3–6 | < 3 | 理财教材流动性比率参考 3–6 个月；单一收入来源取上限 |
| 流动性比例 H5 | 未划给目标的现金类 ÷ 短期负债（信用卡含未出账 + 花呗白条 + 消费贷余额） | ≥ 2 倍 | 1–2 | < 1 | 借用企业流动比率 2:1 的经验值；< 1 说明手上的钱还不清短期债，通常在滚动借 |

- **为什么用税后到手收入**：账本能看到的工资是到手数；比按税前算更严（同一笔月供，比例更高）。
- **为什么房贷车贷的分期本金不进 H5**：它们由收入偿还，已在 H3 里；放进 H5 会让所有有房贷的人永远红，指标就失去区分度。
- 每个指标返回 `now`、`after_<goal>`（G10 中该目标 buy 的次月），界面并排显示「现在 / 买车后 / 买房后」。

### 6.3 诚实底线（每个数字的出处）

- 房产估值标来源：成交价 → 之后必须是 self_estimate / broker_quote / appraisal 之一，并显示时间和「每低 10%，负债率 +x 个百分点」。
- 投资市值标更新时间：基金按净值日，超过 `stale_after`（默认 3 个交易日）标黄，沿用最后值，不外推。
- 公积金按对账单，超过 45 天标过期；**不替用户推算之后的缴存**。
- 负债标是否含未出账；分期显示 APR（G8）；未接入的写「未接入」。
- 设备按摊销余额（aggregation §16 的切片累计），写「不是二手价」。

### 6.4 车和房的立场

- **房、车 = 自用资产**：计入净值（房按 §6.3；车按折旧模型，演示假设第一年 20%、之后每年 12%，可改），不进流动资产、应急金和流动性比例，也不能被划拨给其他目标。
- **贷款 = 负债**：全额计入负债，月供进 H3。
- **买车是消费型目标**：购置税、保险、上牌是费用不是资产，达成当天净值下降这部分；之后按月折旧。目标详情的风险提示提前给出这两个数（演示：¥12,600 和第一年约 ¥30,000）。
- **买房后**：房租从支出里去掉，物业维修预留加上，G10 和 H3、H4 都用调整后的数。

---

## 7. 投资分层（I1–I4）

### 7.1 四个期限桶（只给资产类别区间）

| 桶 | 距资金到位 | 现金类 | 固收类 | 权益类 | 亏损预算 | 规划最多假设 | 流动性 |
|---|---|---|---|---|---|---|---|
| 现金 | < 6 个月 | 80–100% | 0–20%（到期日早于到位日） | 0% | ≈ 0 | 0% | T+0 / T+1 |
| 稳健 | 6 个月–2 年 | 10–40% | 60–90% | 0–10% | ≤ 4% | 2% | ≤ T+3 |
| 平衡 | 2–5 年 | 5–20% | 50–90% | 0–30% | ≤ 12% | 4% | ≤ T+7 |
| 成长 | ≥ 5 年 | 0–10% | 20–60% | 30–70% | ≤ 28% | 6% | 可锁定 |

**为什么这样分**：
1. 分桶依据是「这笔钱什么时候要用」，不是「你的风险偏好」。同一个人，旅行基金和养老金必须放在不同桶里。
2. 权益上限 = 亏损预算 ÷ 40%（压力回撤假设：A 股宽基在 2008、2015、2021–2024 都出现过超过 40% 的回撤，恢复期以年计）。亏损预算的意思是「这一层最多亏多少，你还能靠推迟一两个月、几个月补回来」。
3. 平衡桶和更短的桶，权益下限是 0：存得够就不必冒险。成长桶下限 30%，因为五年以上全放现金会被通胀侵蚀；这仍以用户实际的风险承受力为准，可以 override 得更保守。
4. 固收的回撤通常几个月能修复，所以稳健桶以固收为主；现金桶连这个也不承担。

### 7.2 每个目标的权益上限（I2）

`equity_cap = min(桶上限, ⌊ max_delay_months × (pmt + auto) ÷ (0.40 × saved) × 100 ⌋)`

- 第二项是「你能接受推迟 N 个月，那 N 个月的存款就是你能承受的最大亏损」。fixed 目标（旅行）max_delay=0 → 上限 0，不论期限。
- 随着 saved 增长第二项下降，所以越接近资金到位日上限越低；与桶的阶梯取低（`investment-plan.html` 的下滑路径图）。

### 7.3 偏离与再平衡（I3）

- 用户在桶区间内选 `target_mix`；公积金（locked）按固收计。
- 触发：某类 `|实际 − 目标| ≥ 5 个百分点`，或 `≥ 目标值的 25%`（且至少 1 个百分点）——常见的 5/25 再平衡规则。
- 动作只给两种算法结果，不交易：卖出金额 `= 权益 − 目标% × 总额`；或「新存款全放低配类别」需要的月数 `= ⌈(权益 ÷ 目标% − 总额) ÷ (pmt + auto)⌉`。优先建议后者。
- 检查时点：每个存入日；不在别的时候打扰。

### 7.4 降档（I4）

资金到位日前 60 / 24 / 6 个月分别跨入平衡 / 稳健 / 现金桶。跨桶前 1 个月提醒，给出届时的权益上限对应金额（按 G10 预计的余额）。

### 7.5 边界（写进界面，不只写在这里）

不推荐具体基金、股票、理财产品或代码；不预测收益；不承诺任何配置不亏损；不自动交易；不会为了让目标可行而调高收益假设。区间里的收益率都是规划假设。

---

## 8. 屏幕 → 接口（ui-contract 增补草案）

| 屏 | 请求 | 关键返回 |
|---|---|---|
| goals | `GET /ui/goals?as_of=` | `goals[]{goal_id, name, kind, progress(G2), need, required_monthly(G4), pace{v, source}, projected(G5), urgency(G12), feasibility{tier, reasons[], levers[]}}`、`waterfall{surplus, rows[]{goal_id, required, allocated}}`、`foundation{ef_months, target}`、`data_readiness{income_months, expense_months}` |
| goal-detail | `GET /ui/goals/{id}` + `POST /plan/simulate` | 详情同上 + `sources[]`（含估值来源与 stale）、`loans[]`（G7）、`post_health`；`simulate{pace, r}` 返回 `{projected, late_months, required_return, tier, impact_on_lower[]}` —— **滑块每次拖动只调 simulate，不落库** |
| assets-liabilities | `GET /ui/balance-sheet?as_of=` | `assets[]{class, valuation{value, source, at, stale}}`、`liabilities[]{balance or null, unbilled_known, apr}`、`net_worth_series[]{d, nw, flags[]}`、`health{now, after[]}` |
| investment-plan | `GET /ui/allocation?as_of=` | `buckets[]`、`goals[]{bucket, mix_actual, mix_target, equity_cap{bucket, loss}, drift[]}`、`reminders[]` |
| timeline | `GET /ui/timeline?scenario=plan|car_first|no_car` | `rows[]`（目标、负债、计划贷款）、`months[]`（G10 分配表）、`chain[]` |

滑块的前端实现见 `visual-v10/README.md`；后端只需保证 simulate 是纯函数、同输入同输出（同 aggregation §17 快照规则）。

---

## 9. 异常与提醒

沿用 plan-v6 §3 第 2 条「异常要你判断，提醒到点自己过去」：

| 类型 | 通道 | 条件 | 严重度 |
|---|---|---|---|
| `goal_behind` 目标落后 | 异常 | 连续 2 个存入日实际划拨 < pmt，且 G5 预计晚于 funds_needed_by + max_delay | 注意 |
| `goal_overdue` 过了到位日 | 异常 | 状态进入 overdue | 紧急（需要你选推迟 / 降额 / 取消） |
| `health_red` 健康指标进红 | 异常 | H2–H5 任一为红（现在，不是预测） | 注意 |
| `valuation_stale` 估值过期 | 提醒 | 超过 stale_after | — |
| `allocation_drift` 偏离 | 提醒 | 5/25 触发 | — |
| `glide_due` 该降档了 | 提醒 | 跨桶前 1 个月 | — |
| `deadline_near` 资金到位日临近 | 提醒 | 30 天前 / 7 天前 | — |

`event_case.domain` 增加 `plan`；`kind` 增加上表前三项。预测出来的「买入后会进红」不建异常，只进可行性理由。

---

## 10. 要同步改的规格（变更传播，SPEC-INDEX §4）

本轮不改 spec/，以下是合并时要追加的内容清单：

1. `spec/domain-model.md`：新增 §14 goal、§15 goal_allocation 与 goal_contribution、§16 liability、§17 planning_assumption；§8 asset 增加 §3.5 的字段；§7 event_case 增加 domain=plan 与三个 kind。
2. `spec/aggregation.md`：新增 §18 goal_cash_need（G1）、§19 goal_progress（G2）、§20 goal_required_monthly（G3+G4）、§21 goal_projected_date 与 goal_required_return（G5+G6）、§22 loan_payment 与 installment_apr（G7+G8）、§23 monthly_surplus（G9）、§24 capacity_plan（G10）、§25 goal_feasibility（§5 判定表）、§26 net_worth 与 health_metrics（H1–H5）、§27 allocation（I1–I4）。每节照本文写 formula_id、输入、取整、缺口行为。§12「净资产和损益暂为待定」改为引用 §26，损益仍待定。
3. `spec/ui-contract.md`：新增 §8 规划域五屏（本文 §8 的表），并写明 `data_scope=plan` 的数字不得与 `confirmed_only` 合计相加。
4. `spec/agent-api.md`：新增只读工具 `goals.list`、`goals.simulate`、`balance_sheet.get`；写操作（建目标、划拨）走草稿 + 确认。
5. `docs/SPEC-INDEX.md`：C6 冲突补一句「v10 规划域的资产负债为只读规划视图，不做投资执行」；§6 待定清单增加「政策参数（首付下限、税费）来源」「收入口径」。
6. `docs/07-roadmap-v2.md`：放进待定切片，进入施工的门槛 = 3 个完整月收入与支出 + 至少一个资产估值来源。

---

## 11. 验收向量（演示数据，后端照此对账）

输入见 `visual-v10/src/engine-data.js`。as_of = 2026-11-21，存入日每月 10 日，d_1 = 2026-12-10。金额单位：分。

| 编号 | 公式 | 输入要点 | 期望输出 |
|---|---|---|---|
| V1 | G9 | 收入 2,400,000；支出 960,000；月供 = 消费贷 114,999 + 花呗分期 16,080 | surplus = **1,308,921** |
| V2 | G4 旅行 | need 1,600,000；已付 486,000；已存 860,000；资金到位 2027-01-15 → n=2 | pmt = **127,000**；r=2% 时 125,500 |
| V3 | G5 旅行 | pace 200,000（planned） | 预计 **2027-01-10**，早 5 天 |
| V4 | G4 买房 | need = 66,000,000 + 3,000,000 + 12,000,000 = 81,000,000；已存 36,440,000；公积金 auto 240,000；到位 2029-10-31 → n=35 | pmt = **1,033,200**；r=2% 时 937,600 |
| V5 | G5/G6 买房 | pace 900,000（observed）+ auto 240,000 | 预计 **2030-03-10**（晚 4.27 个月）；按期所需年化 **2.80%** |
| V6 | G4/G5 买车 | need = 6,000,000 + 1,260,000 = 7,260,000；已存 2,800,000；n=12 | pmt = **371,700**；pace 150,000 → 预计 2029-05-10（晚 17.5 个月），所需年化 75.1% |
| V7 | G10 当前顺序（旅行 1、房 2、车 3） | 同上 | 旅行 done 2027-01-10；房 done **2029-10-10**、avg_ratio **1.183**；车 done **2028-02-10**（晚 2.60 个月）、avg_ratio 0.736；车买入次月补应急金 724,296 |
| V8 | G11 | max_delay：旅行 0 / 房 6 / 车 1 | 旅行 **轻松达成**；房 **需调整**（余量 18% < 20%，买后负债率 66.0%、月供收入比 37.7% 进黄）；车 **不现实**（晚 2.6 > 1 个月，容量下所需年化 29.05% > 稳健桶 2%） |
| V9 | G10 车排到房前 | 顺序 旅行、车、房 | 车 done 2027-11-10（按期）；房 done 2029-10-10、avg_ratio 1.037 |
| V10 | G10 不买车 | 顺序 旅行、房 | 房 avg_ratio 1.349；买房后月供收入比 **26.63%** |
| V11 | G7 | 公积金贷 60,000,000 @2.6% 360 期；商贷 94,000,000 @3.05% 360 期；车贷 9,000,000 @4% 36 期 | 月供 **240,204 / 398,847 / 265,716**；总利息 26,473,440 / 49,584,920 / 565,776；等额本金首月 296,667 / 500,028 / 280,000 |
| V12 | G8 | 月费率 0.6%，12 期 | APR **13.03%** |
| V13 | H1–H5 现在 | 资产 48,425,705；负债 2,078,070；未划拨现金类 6,630,000；月流出 1,091,079 | 净值 **46,347,635**；负债率 4.29%；月供收入比 5.46%；应急金 **6.08** 个月；流动性 3.19 倍 |
| V14 | H4 买车后 | 车贷开始的次月 2028-03-10 | 应急金 **5.44** 个月（黄）；月供收入比 11.07% |
| V15 | I2/I3 买房 | 权益 11,640,000 / 总额 36,440,000 = 31.94%；目标 25% | 桶上限 30%，亏损预算项 52%（不约束）；触发偏离；卖出 **2,530,000** 或新存款约 **8** 个月回到 25% |
| V16 | G12 | — | 车 −1.455、房 −0.121、旅行 +0.091 → 排序 车、房、旅行 |

---

## 12. 我最没把握的三件事

1. **「容量」依赖的收入口径。** 可行性全靠 G9 的可支配结余，而它要 ≥ 3 个完整月的工资收入和支出。年终奖、报销、副业、家里给的钱该不该算收入、怎么平滑，我只定了「近 6 个完整月工资类均值」，没有覆盖不规律收入（自由职业会被系统性低估或高估）。真实数据今天连 1 个完整月都没有，第一次能给出三档结论最早在 2027-03。
2. **阈值和政策参数的来源。** 负债率 50/70、月供收入比 30/50、应急金 6/3、流动性 2/1 都有依据，但都是「教材参考值 / 监管上限 / 经验值」的组合，不是针对一个人的最优解；首付比例下限、契税、新能源购置税、公积金提取规则因城市和年份而变，我只让用户填、不内置——这意味着界面上的「政策下限校验」要等有可信来源才能做。A 股「40% 压力回撤」也是一个刻意保守的单一数字。
3. **容量计划是一个确定性模拟。** 它不含收入波动、市值波动、利率变化，也没有概率区间；「余量 ≥ 20%」只是对波动的粗糙代理。我刻意没做蒙特卡洛：一是会引入收益分布假设（等于预测），二是「80% 概率达成」这种数字很容易被读成承诺。代价是对长期目标（买房）的判断偏粗；如果主人想要区间，下一步更诚实的做法是只对收入做压力测试（−10% / −20%），而不是对收益做分布。

其他风险：目标多了以后，逐月瀑布对优先级非常敏感（演示里买车是否「不现实」完全取决于排在买房前还是后），界面必须一直把「这是按你现在的优先级」写出来，时间轴页的情景切换就是为此存在的。
