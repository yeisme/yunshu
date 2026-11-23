# Shock Runway 后端（压力测试 / 现金流跑道预览）

任务 `T-yunshu-v45-shock-be`。补全 `internal/planning/shock_test.go`（10 项测试）、恢复 `web/planner.go` 的 `PreviewShockRunway` 绑定及 `web/src/mygo.ts` 生成产物，保留 `shock.go` / `shock_baseline.go` 既有公式未改动。

## 一、计算公式（`internal/planning/shock.go`）

输入 `ShockInput`（只读预览，绝不持久化或修改账本/订阅/目标）：
- `income_stop_months` ∈ `[0, 12]`：收入中断月数 `N`
- `one_off_minor` ≥ `0`：一次性冲击金额（分）
- `fixed_cost_pct` ∈ `[0, 50]`：固定/刚性成本上浮百分比 `p`
- `cut_categories`：可选独立削减分类开关（允许集：`cat_subscription`、`cat_cloud`、`cat_software`、`cat_shopping`，禁止重复）

核心公式：

```text
刚性上浮 delta       = b.rigid/100 * p + (b.rigid%100 * p + 50) / 100   // 整数按分四舍五入
冲击后刚性月支出     = b.rigid + delta
冲击后可动用流动资产 = max(0, b.liquid - one_off_minor)
常规月净消耗 normalNet = b.outflow + delta - b.income - Σ(已选削减分类月均支出)
展示月缺口           = N > 0 ? 冲击后刚性月支出 : max(0, normalNet)
```

两阶段跑道 `shockMonths(liquid, normalNet, rigid, N)`：
1. `liquid == 0` → `0`（当即见底，`depletion_date = as_of`）
2. `N > 0 && liquid / rigid < N` → `liquid / rigid`（在收入中断期内按刚性支出耗尽）
3. 否则 `remaining = liquid - N * rigid`：
   - `remaining == 0` → `N`
   - `normalNet <= 0` → `+Inf`（抗过中断期后恢复正结余，不耗尽）
   - `normalNet > 0` → `N + remaining / normalNet`

见底日期与 24 个月上限：
- `rawMonths` 为有限值时，`runway_months` 四舍五入保留 1 位小数（`roundShock`）；`+Inf` 时 `runway_months = null`。
- `rawMonths > 24`（含 `+Inf`）：`depletion_date = null`，`depletion_note = "24 个月内不会见底"`。
- `rawMonths <= 24`：以 `Asia/Shanghai` 的 `as_of` 为锚点，整月按日历月对齐（大月末自动夹紧至当月最后一天，如 `2026-01-31 + 1m = 2026-02-28`），小数月乘以下一个锚定区间天数向下取整。

削减项评估（`shockCuts`）：
- 对每个候选分类独立计算「启用 vs 未启用」的 `runway_extension_months`（按 `monthly_minor` 降序、同额按 `category` 升序）。
- 当某分类削减将原本有限的 runway 转为 `+Inf` 时，标记 `prevents_depletion = true` 且 `runway_extension_months = null`。

## 二、基线假设与诚实性约束（`internal/planning/shock_baseline.go`）

1. **演示与真实数据严格隔离**：`workspace=real` 时走 `ForLiveShock(asOf)`，返回 `state = "empty"`、`data_scope = "plan; dataset=real; currency=CNY"`，明确提示「真实账本尚未接入可动用资产、月供和必要订阅的规划快照；不会用演示数据代替」。
2. **缺失基线不伪造数字**：`liquid <= 0`、`rigid <= 0`、缺失 `HealthMetrics.now`、或分类月均之和超出 `outflow - rigid` 时，均返回 `state = "empty"`、`runway_months = null`、`depletion_date = null` 及 `unavailable_cause`。
3. **演示口径**：`liquid`/`outflow`/`income`/`debt_service` 取自 `HealthMetrics.now`；居住与可削减分类取近 6 个完整月全来源覆盖的 CNY 已确认净支出均值，覆盖缺口不补零并在 `coverage.missing_ranges` 与 `warnings` 中显式披露（`state = "partial"`）。
4. **必要订阅保守认定**：仅认明确必要分类 `cat_subscription_essential`，不按商户名猜测。
5. **可延后目标**：仅列出 `date_flexibility != "fixed" && max_delay_months > 0` 的目标。

## 三、MyGo 绑定与 Envelope

`web/planner.go` 暴露两套只读入口（随当前工作区 `real`/`demo` 自动路由），并已运行 `bun run generate` 同步到 `web/src/mygo.ts`：
- `Planner.previewShockRunway(in: ShockInput): Promise<ShockResult>`
- `PlannerEnvelope.previewShockRunway(in: ShockInput): Promise<EnvelopeShockResult>`（`formula = "plan-shock-v1"`，非法参数返回 `state = "error"` 与 `YUNSHU_INVALID_ARGUMENT`）

## 四、测试输出

`cd internal && CGO_ENABLED=0 go test -count=1 -v ./planning -run '^TestShock'`（10 项全通过）：

```text
=== RUN   TestShockZeroShock
    shock_test.go:83: ZERO_SHOCK_OK demo_state=partial demo_note="24 个月内不会见底" burn_runway=5.0
--- PASS: TestShockZeroShock (0.00s)
=== RUN   TestShockIncomeStop6Months
    shock_test.go:124: INCOME_STOP_6M_OK deplete_during=4.0 (2027-03-21) survive_then_burn=9.0 (2027-08-21)
--- PASS: TestShockIncomeStop6Months (0.00s)
=== RUN   TestShockOneOff50000Yuan
    shock_test.go:165: ONE_OFF_50K_OK demo_liquid=1630000 det_runway=3.0 wiped_date=2026-11-21
--- PASS: TestShockOneOff50000Yuan (0.00s)
=== RUN   TestShockFixedCostUp15Percent
    shock_test.go:200: FIXED_COST_15PCT_OK rigid=460005 base_runway=5.7 hiked_runway=5.0 nostop_gap=260001
--- PASS: TestShockFixedCostUp15Percent (0.00s)
=== RUN   TestShockZeroLiquidReturnsEmpty
    shock_test.go:237: ZERO_LIQUID_EMPTY_OK state=empty cause="没有可用的流动资产数据，无法计算 runway"
--- PASS: TestShockZeroLiquidReturnsEmpty (0.00s)
=== RUN   TestShockCutCategoriesExtendRunway
    shock_test.go:289: CUT_EXTEND_OK uncut=10.0 with_shop=20.0 both_note="24 个月内不会见底"
--- PASS: TestShockCutCategoriesExtendRunway (0.00s)
=== RUN   TestShockDepletionDateAnchoring
    shock_test.go:314: DEPLETION_DATE_OK jan31_plus_1m=2026-02-28 nov21_plus_2.5m=2027-02-05
--- PASS: TestShockDepletionDateAnchoring (0.00s)
=== RUN   TestShockBeyond24MonthsNoDepletion
    shock_test.go:341: BEYOND_24M_OK runway_25_date=null note="24 个月内不会见底" boundary_24_date=2028-11-21
--- PASS: TestShockBeyond24MonthsNoDepletion (0.00s)
=== RUN   TestShockInputValidationAndEnvelope
    shock_test.go:373: VALIDATION_ENVELOPE_OK invalid_cases=7 formula=plan-shock-v1 scope=plan; dataset=demo; currency=CNY
--- PASS: TestShockInputValidationAndEnvelope (0.00s)
=== RUN   TestShockLiveDatasetNeverMixesDemo
    shock_test.go:394: LIVE_HONEST_EMPTY_OK state=empty scope=plan; dataset=real; currency=CNY
--- PASS: TestShockLiveDatasetNeverMixesDemo (0.00s)
PASS
ok  	yunshu/internal/planning	0.698s
```

全仓验证：
- `cd internal && CGO_ENABLED=0 go test -count=1 ./...` → PASS
- `cd web && bun run generate && bun run typecheck && go build ./... && go test -count=1 ./...` → PASS
- `cd app && CGO_ENABLED=0 go build ./... && CGO_ENABLED=0 go test -count=1 ./...` → PASS
