# 图表下钻交互基座 · 2026-11-23

本轮建立 `ChartDetailSheet` 统一抽屉。它复用 Radix `Sheet`，从右侧打开，桌面宽度为 `sm:max-w-md`，窄屏占满宽度。抽屉固定包含标题区、明细区、来源与证据区、动作区。证据缺失时显示「无来源可追」，明细缺口显示「无数据，非 0」。关闭时阻止 Radix 默认焦点跳转，并把焦点归还给触发元素。

## 十个入口

| # | 入口 | 点什么 | 看到什么 | 数据来源 |
|---:|---|---|---|---|
| 1 | 今日 | 点击“日支出”区域 | 该业务日的全部流水，包含商户、金额、状态，并显示覆盖状态 | `Ledger.Entries` 按 `business_date` 过滤 |
| 2 | 今日 | 点击最近账目行 | 该账目的金额、分类、状态、发生时间和账目编号 | 现有 `EntriesTable` 账目字段 |
| 3 | 账本 | 点击近 30 天每日柱图 | 该日流水和覆盖缺口。没有流水时写「无数据，非 0」 | `Ledger.DailyExpense` + `Ledger.Entries` |
| 4 | 账本 | 点击商户 Top 8 横条 | 该商户近 30 天流水与日期金额明细 | `Ledger.Entries` 按 merchant 过滤 |
| 5 | 目标 | 点击“到位日 vs 预计达成”时间轴 | 每个目标的预计达成日、资金到位日、分期数和可行性里程碑 | `Planner.Simulate` / `Planner.Goals` |
| 6 | 目标 | 点击“每月需存 vs 现在速度”双条 | 每个目标的需存金额、当前速度，以及收入、支出、月供的口径证据 | `Planner.Goals.profile` |
| 7 | 资产负债 | 点击净值曲线 | 月末净值、资产、负债和与上月的差额归因 | `BalanceSheet.Snapshot` |
| 8 | 资产负债 | 点击资产构成条 | 资产估值、估值来源、估值时间和过期天数 | `BalanceSheet.Snapshot.assets` |
| 9 | 订阅 | 点击生命周期甘特行 | 单个订阅的扣费史、周期推断、涨价记录和状态 | 现有 `Ledger.Entries` 推导的订阅数据 |
| 10 | 设置 | 点击来源水位区 | 来源同步状态、最后成功时间、覆盖区间和缺口段 | `Workspace.Info` / `Ledger.Today.source_coverage` |

## 诚实性规则

- 任何缺失覆盖、没有流水或没有估值的下钻，都显示「无数据，非 0」，不会把未知转成零值。
- 每个抽屉的证据区至少标出调用或派生来源。无法建立来源引用时显示「无来源可追」。
- 预计扣费、目标达成日和资产估值不会因为缺口被补成预测数字。

## 截图

- 今日：`docs/shots-v40/today-drawer.png`、`today-light-drawer.png`、`today-narrow-drawer.png`、`today-dark-drawer.png`
- 账本：`docs/shots-v40/ledger-drawer.png`、`ledger-light-drawer.png`、`ledger-dark-drawer.png`
- 目标：`docs/shots-v40/goals-light-drawer.png`、`goals-dark-drawer.png`、`goals-narrow.png`
- 资产负债：`docs/shots-v40/assets-light-drawer.png`
- 订阅：`docs/shots-v40/subs-light-drawer.png`
- 设置：`docs/shots-v40/settings-light-drawer.png`、`settings-dark-drawer.png`

其中深色截图至少两张，窄屏截图为 `today-narrow-drawer.png`、`today-narrow-dark.png` 和 `goals-narrow.png`。
