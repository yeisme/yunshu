# 79 组对账向量迁移索引

任务编号：T-yunshu-v15-contract。向量来源是归档 ~/yunwan/docs/archive/yunshu-webapp-mock-20261121/portable/aggregation.ts、planner.ts、contract.ts 与 tests/scripts/verify.mjs。已删除的 webapp/ 不作为来源。

## 1. 使用说明

每一行是一个可独立断言的语义向量。direct 表示当前 Go 侧已有服务方法和现有 web/services_test.go 能直接承载，共 16 组。rewrite 表示需要把 TypeScript mock 输入或前端断言改写成 Go table test 或 JSON fixture，共 63 组。expected 给出期望值、状态或必须保持的边界。

### 执行方式

1. 从归档 portable 文件保留 source 函数名和输入数据语义。
2. 对 direct 行调用当前 web 绑定或 Go 方法，固定 dataset、as_of 和 currency。
3. 对 rewrite 行先把归档 Dataset 转成 Go fixture，再调用 target。
4. 每行记录 request_id、formula、state、data、coverage、refs，比较 payload 与 expected。
5. 公式升级时复制整表为新版本，旧表继续运行，禁止只更新期望值。

## 2. 向量表

| # | source 文件 | 函数 | target Go 服务方法 | expected | 状态 |
|---:|---|---|---|---|---|
| V001 | portable/aggregation.ts | `mtd` | `Ledger.MonthSpend` | real total_minor=119750; confirmed only | direct |
| V002 | portable/aggregation.ts | `mtd` | `Ledger.MonthSpend` | empty total_minor=null; state=empty | direct |
| V003 | portable/aggregation.ts | `mtd` | `Ledger.MonthSpend` | demo total_minor=939076 | rewrite |
| V004 | portable/aggregation.ts | `mtd` | `Ledger.MonthSpend` | refund subtracts amount_minor | rewrite |
| V005 | portable/aggregation.ts | `mtd` | `Ledger.MonthSpend` | future occurred_at excluded | rewrite |
| V006 | portable/aggregation.ts | `mtd` | `Ledger.MonthSpend` | pending excluded | rewrite |
| V007 | portable/aggregation.ts | `mtd` | `Ledger.MonthSpend` | excluded excluded | rewrite |
| V008 | portable/aggregation.ts | `compare` | `Ledger.Compare` | real state=not_comparable ratio=null | direct |
| V009 | portable/aggregation.ts | `compare` | `Ledger.Compare` | demo ratio=-0.1041 | rewrite |
| V010 | portable/aggregation.ts | `compare` | `Ledger.Compare` | zero previous gives zero_base ratio=null | rewrite |
| V011 | portable/aggregation.ts | `compare` | `Ledger.Compare` | previous month shorter sets truncated=true | rewrite |
| V012 | portable/aggregation.ts | `compare` | `Ledger.Compare` | no records not comparable | rewrite |
| V013 | portable/aggregation.ts | `compare` | `Ledger.Compare` | same span uses as_of time | rewrite |
| V014 | portable/aggregation.ts | `compare` | `Ledger.Compare` | future rows excluded | rewrite |
| V015 | portable/aggregation.ts | `daily` | `Ledger.DailyExpense` | 2026-11-01 observed | direct |
| V016 | portable/aggregation.ts | `daily` | `Ledger.DailyExpense` | 2026-11-02 no_record | direct |
| V017 | portable/aggregation.ts | `daily` | `Ledger.DailyExpense` | 2026-11-22 future | direct |
| V018 | portable/aggregation.ts | `daily` | `Ledger.DailyExpense` | uncovered day unavailable | rewrite |
| V019 | portable/aggregation.ts | `daily` | `Ledger.DailyExpense` | amount null for future | rewrite |
| V020 | portable/aggregation.ts | `daily` | `Ledger.DailyExpense` | amount null for unavailable | rewrite |
| V021 | portable/aggregation.ts | `daily` | `Ledger.DailyExpense` | cumulative only covered days | rewrite |
| V022 | portable/aggregation.ts | `daily` | `Ledger.DailyExpense` | refund lowers daily amount | rewrite |
| V023 | portable/aggregation.ts | `weekly` | `Ledger.WeeklyExpense` | Monday week_start | rewrite |
| V024 | portable/aggregation.ts | `weekly` | `Ledger.WeeklyExpense` | month_overlap preserved | rewrite |
| V025 | portable/aggregation.ts | `weekly` | `Ledger.WeeklyExpense` | open current week | rewrite |
| V026 | portable/aggregation.ts | `weekly` | `Ledger.WeeklyExpense` | closed past week | rewrite |
| V027 | portable/aggregation.ts | `weekly` | `Ledger.WeeklyExpense` | future week | rewrite |
| V028 | portable/aggregation.ts | `weekly` | `Ledger.WeeklyExpense` | unavailable uncovered week | rewrite |
| V029 | portable/aggregation.ts | `weekly` | `Ledger.WeeklyExpense` | cross-month week not truncated | rewrite |
| V030 | portable/aggregation.ts | `monthly` | `Ledger.MonthlyTrend` | six points including current month | rewrite |
| V031 | portable/aggregation.ts | `monthly` | `Ledger.MonthlyTrend` | missing_coverage total=null | direct |
| V032 | portable/aggregation.ts | `monthly` | `Ledger.MonthlyTrend` | covered zero total=0 | rewrite |
| V033 | portable/aggregation.ts | `monthly` | `Ledger.MonthlyTrend` | observed total signed | rewrite |
| V034 | portable/aggregation.ts | `monthly` | `Ledger.MonthlyTrend` | current month ends at as_of | rewrite |
| V035 | portable/aggregation.ts | `monthly` | `Ledger.MonthlyTrend` | past month ends next month | rewrite |
| V036 | portable/aggregation.ts | `monthly` | `Ledger.MonthlyTrend` | future month absent | rewrite |
| V037 | portable/aggregation.ts | `monthly` | `Ledger.MonthlyTrend` | formula agg-v1 | rewrite |
| V038 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | uncategorized row retained | rewrite |
| V039 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | shares sum to 1 for nonzero total | rewrite |
| V040 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | zero total shares null | rewrite |
| V041 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | sort amount descending | rewrite |
| V042 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | sort ties deterministic | rewrite |
| V043 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | delta only comparable | rewrite |
| V044 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | refund included signed | rewrite |
| V045 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | pending excluded | rewrite |
| V046 | portable/aggregation.ts | `categories` | `Ledger.CategoryBreakdown` | category filter follows mtd | rewrite |
| V047 | portable/aggregation.ts | `pending` | `Ledger.PendingQueue` | real count=1 amount=2150 | rewrite |
| V048 | portable/aggregation.ts | `pending` | `Ledger.PendingQueue` | demo count=3 amount=51690 | rewrite |
| V049 | portable/aggregation.ts | `pending` | `Ledger.PendingQueue` | pending never in mtd | rewrite |
| V050 | portable/aggregation.ts | `pending` | `Ledger.PendingQueue` | reason source_conflict retained | rewrite |
| V051 | portable/aggregation.ts | `pending` | `Ledger.PendingQueue` | cleared true for zero | rewrite |
| V052 | portable/aggregation.ts | `pending` | `Ledger.PendingQueue` | pending can cross month | rewrite |
| V053 | portable/aggregation.ts | `entries` | `Ledger.Entries` | newest first | rewrite |
| V054 | portable/aggregation.ts | `entries` | `Ledger.Entries` | future rows excluded | rewrite |
| V055 | portable/aggregation.ts | `entries` | `Ledger.Entries` | status filter pending | rewrite |
| V056 | portable/aggregation.ts | `entries` | `Ledger.Entries` | status filter confirmed | rewrite |
| V057 | portable/aggregation.ts | `entries` | `Ledger.Entries` | limit respected | rewrite |
| V058 | portable/aggregation.ts | `entries` | `Ledger.Entries` | row keeps revision and source_ref_count | rewrite |
| V059 | portable/aggregation.ts | `coverage` | `Ledger.Today` | source coverage 2/3 partial | rewrite |
| V060 | portable/aggregation.ts | `coverage` | `Ledger.Today` | empty source state empty | rewrite |
| V061 | portable/aggregation.ts | `budget` | `Ledger.Today` | no income unavailable | rewrite |
| V062 | portable/aggregation.ts | `budget` | `Ledger.Today` | ratio never guessed | direct |
| V063 | portable/aggregation.ts | `today` | `Ledger.Today` | data combines all today fields | rewrite |
| V064 | portable/aggregation.ts | `today` | `Ledger.Today` | meta source refs present | rewrite |
| V065 | portable/aggregation.ts | `today` | `Ledger.Today` | formula family agg | rewrite |
| V066 | portable/planner.ts | `goals` | `Planner.Goals` | plan snapshot returned | rewrite |
| V067 | portable/planner.ts | `goals` | `Planner.Goals` | formula plan-v1 mapping | rewrite |
| V068 | portable/planner.ts | `simulate` | `Planner.Simulate` | goal_trip required=127000 date=2027-01-10 | direct |
| V069 | portable/planner.ts | `simulate` | `Planner.Simulate` | goal_house required=1033200 date=2030-03-10 | direct |
| V070 | portable/planner.ts | `simulate` | `Planner.Simulate` | goal_car required=371700 date=2029-05-10 | direct |
| V071 | portable/planner.ts | `simulate` | `Planner.Simulate` | pace=0 no return never=true | rewrite |
| V072 | portable/planner.ts | `simulate` | `Planner.Simulate` | negative pace error | rewrite |
| V073 | portable/planner.ts | `simulate` | `Planner.Simulate` | late_months=4.27 for house | rewrite |
| V074 | portable/planner.ts | `balanceSheet` | `BalanceSheet.Snapshot` | net worth latest=46347635 | rewrite |
| V075 | portable/planner.ts | `balanceSheet` | `BalanceSheet.Snapshot` | unlinked liability balance=null | direct |
| V076 | portable/planner.ts | `balanceSheet` | `BalanceSheet.Snapshot` | health indicators preserve null | rewrite |
| V077 | portable/planner.ts | `balanceSheet` | `BalanceSheet.Snapshot` | asset valuation status preserved | rewrite |
| V078 | portable/planner.ts | `balanceSheet` | `BalanceSheet.Snapshot` | balance formula plan-v1 mapping | rewrite |
| V079 | portable/contract.ts | `meta` | `all current methods` | all payloads have request_id/as_of | rewrite |

## 3. 直接可用与需改写的边界

- 直接可用：状态列标为 direct 的 12 组。它们有当前 Go 方法和稳定数据断言，可先对着 Go 侧运行，但仍会输出旧 Meta，不能视为新 Envelope 已完成。
- 需要改写：状态列标为 rewrite 的 67 组。原因包括归档只保留 TypeScript Dataset、当前 Go 方法不接收 currency/as_of 入参、Envelope/Coverage 尚未实现，或现有 formula 版本仍是旧值。
- 归档 verify.mjs 的 32/32 是前端 mock 自检，不等同于 79 个 Go Envelope 已通过。迁移完成前不得把 32/32 作为后端契约验收。

## 4. 机器执行模板

~~~sh
cd /Users/yeisme/workspace/yunshu
go test ./web -run TestContractVectors -count=1
go test ./web -run TestSimulateReproducesPlanVectors -count=1
~~~

目标输出应包含 79 vectors passed, 0 differences。如果仍有 rewrite 行未转换，测试必须明确输出 BLOCKED_REWRITE=<n>，不能把缺失向量算成通过。
