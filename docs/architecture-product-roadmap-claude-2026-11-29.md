# 云枢架构与产品路线蓝图（Claude · 2026-11-29）

> Track ARCH-Claude（`yunshu-arch`）· 分支 `wt/arch-claude-refactor` · 基线 `c3f1b62`
>
> 写域：`internal/desktop/`、`internal/app/`、`{web,app}/{app_bindings,sync_bindings,diagnostics,store_bindings,main}.go`、本文件。`web/src/` 零改动。
>
> 读法：§1–§3 是产品与架构判断，§4 是本轮已落地的 Phase-1 重构，§5 把后续工作拆成可直接派发的 herdr worktree 任务卡，§6 是可复现的验证记录。文中「已核实」指本轮读代码或运行命令确认过；「推断」指从代码读出但未运行验证。

## 0. 结论先行

| 交付 | 结果 |
| --- | --- |
| `internal/desktop/` 共享绑定层 | 新包 783 行：`Runtime`（4 个方法）+ `Service` + 泛型 `Query` / `Command` / `CommandOn`。15 个测试（752 行），`-race` 连跑 3 次通过，语句覆盖率 91.1%；`GOOS=windows go vet` 与测试二进制编译通过。 |
| `web/` ↔ `app/` 绑定去重 | 四对文件 2,035 → 842 行（−1,193，−58.6%）。两份之间的漂移从 49 行降到 **0**：四对文件逐字节相同（`cmp`）。46 个绑定方法每个只剩「`logCall` + 一次委托」。两个壳唯一的差异是各自 `main.go` 里的一个 `shellStore()`。 |
| `mcp_workflows.go` 拆分 | 2,835 行 → 103 行中枢 + 5 个领域文件（最大 605 行）。`go doc -all` 导出 API 逐字节相同；2,630 行非空代码原样搬移（逐行多重集校验）。 |
| 保护性检查 | `(cd web && bun run generate)` 输出 `src/mygo.ts is up to date`，`git diff web/src/` 为空。`app` 16/16，含 `TestNativeWebBindingNamespaceParity`。`internal/desktop`、`internal/app` 非测试代码中 `time.Now()` 调用与 `time.Local` 均为 0。`./tools/gate/run.sh --only go,contracts`：go 6/6，contracts 7/7。 |
| 测试数 | 顶层测试 280 → 295（+15，全部来自 `internal/desktop`），六个模块 `-race` 全绿；子测试 181 → 181。 |
| 蓝图 | 护城河矩阵；5 份 RFC（Safe-to-Spend 与现金流、报销闭环、确定性快记、汇率快照、MCP 副驾与跨边界修复）；全仓审计（9 项缺陷与卫生问题：8 项已核实，1 项为推断待测）；Wave 4 / Wave 5 任务卡。 |

## 1. 竞争定位与护城河矩阵

### 1.1 前提：个人工作台，不是市场产品

`docs/market-research-2026-11-25.md` 把云枢定义为「只服务当前用户本人，不承担商业化、获客、定价或市场分发目标」。因此这里的「护城河」不是获客壁垒，而是**商业记账 App 因其商业模式结构性做不到、云枢已经用代码和门禁锁死的信任属性**。对标的用处只有一个：决定借什么、不借什么。

### 1.2 产品形态对照（公开资料归纳）

图例：● 内建　◐ 部分或可选　○ 没有　? 未核实。竞品格为截至 2026 年中的公开资料归纳，未经实测；引用前派 `yunshu-ux`（`--preset product`）逐项复核。

| 维度 | 云枢 | Monarch | Copilot | Lunch Money | Kubera | Actual Budget | 钱迹 | 一木记账 | 鲨鱼记账 | 随手记 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 数据所在 | ● 本机 SQLite | 云端 | 云端 | 云端 | 云端 | ● 本地优先 | 云端 | 云端 | 云端 | 云端 |
| 同步加密 | ● 客户端端到端，服务端只存密文 | ○ | ○ | ○ | ○ | ◐ 可选 E2EE | ○ | ○ | ○ | ○ |
| 变现方式 | 无 | 订阅 | 订阅 | 订阅 | 订阅 | 开源免费 | 会员，主打无广告 | 会员 | 广告 + 会员去广告 | 会员 + 广告 / 金融导流 |
| 银行聚合 | ○（刻意不做） | ● | ● | ● | ● | ◐ 可选 | ○ | ○ | ○ | ? |
| 自动化接口 | ● CLI + MCP（C 级确认） | ? | ? | ● 公开 REST API | ? | ◐ Node API | ○ | ○ | ○ | ○ |
| 多币种 | ◐ 拒绝隐式换算（RFC-4 补全） | ? | ? | ● 自动汇率换算 | ● | ? | ? | ? | ? | ? |
| 国内账单导入 | ● 微信 / 支付宝 / 招行 / 工行 / 建行 / 中行模板 | ○ | ○ | ○ | ○ | ○ | ● | ? | ? | ● |
| 报销 / 垫付 | ○（RFC-2） | ? | ? | ? | ○ | ○ | ◐ 报销标记（需复核） | ? | ? | ◐ 报销账本模板（需复核） |

### 1.3 云枢的工程护城河：每条都有代码锚点

| 护城河 | 强制点（已核实） | 会破坏它的需求 | 守卫 |
| --- | --- | --- | --- |
| 本地 SQLite 所有权 | `store.OpenStore` 只用每用户目录，单连接（`internal/store/store.go:68-102`） | 任何「必须上云才能用」的功能 | 网络只用于同步（§3.4） |
| 仅追加 SHA-256 审计链 | `audit_events` 不可变触发器（`internal/store/schema.sql:168-171`）、账目禁删触发器（`internal/store/app_schema.go:78-81`）、`App.VerifyAuditChain`（`internal/app/audit.go:375`）、备份 manifest 的 `audit_head_hash`、门禁契约 `ledger-delete` | 「直接 UPDATE 改错账」 | 冲正走 `ReverseLedgerEntry`（`internal/app/mcp_workflows_ledger.go`）；RFC-2 用链接表而不是改账 |
| int64 `minor` 确定性金额 | `amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0)`（`app_schema.go:17`），`parseAmountMinor` 用 `big.Int` 防溢出（`internal/store/import.go:89-125`），门禁契约 `money` / `money-frontend` | 预测、汇率里出现 float | RFC-1、RFC-4 全程整数或有理数运算 |
| 未知 ≠ 0 | 四态 Envelope（`internal/model/envelope.go:3-8`），`spec/aggregation.md:9,21,33,41`，`spec/error-and-degradation.md:54,117` | 「先显示 0 再说」 | 每份 RFC 都给出缺数据时的状态与 `warnings` |
| 客户端盲同步 | Argon2id 派生 + 数据密钥封装（`internal/syncclient/argon2id.go`、`crypto.go`），服务端只存不透明密文（`server/migrations/001_init.sql`） | 服务端搜索、服务端分类 | 一切计算在本机 |
| 零广告、零导流 | 无广告 SDK；章程禁止「无来源的 AI 结论」（`docs/market-research-2026-11-25.md` §五） | 理财产品推荐 | 不接第三方推荐 |
| 原生 CLI / MCP 自动化 | `cmd/yunshu`（非测试 1,895 行）、`cmd/yunshu-mcp` 的 11 个工作流工具（`cmd/yunshu-mcp/tools_workflows.go:14-24`）、一次性确认令牌（`internal/app/confirmation.go`、`checkTokenNotReusedOrInvalidTx`） | 让 Agent 不经人确认就写账 | C 级令牌单次有效，并绑定动作、对象与版本 |
| 中国语境 | `model.Shanghai`（`internal/model/model.go:253`）+ 门禁契约 `timezone`；国内账单模板（`internal/importsvc/csv_detect.go`） | 依赖机器本地时区 | `time.Local` 由门禁禁止 |

### 1.4 借什么、不借什么

- **借**：Copilot / PocketGuard 类「还能花多少」的单一结论数，以及 Monarch / Simplifi 类前瞻现金流 → RFC-1；钱迹、随手记的报销 / 垫付 → RFC-2；国内 App 的一句话记账 → RFC-3，但必须确定性、离线；Lunch Money、Kubera 的多币种 → RFC-4，但只用显式快照；Monarch、Copilot 的 AI 助手 → RFC-5，但所有数字都来自确定性工具。
- **不借**：第三方银行聚合（国内没有开放银行接口，且要把凭据交给第三方）；云端模型推断分类（不可解释、不可回放）；广告与金融导流；游戏化打卡；任何隐式汇率换算。

## 2. 下一代产品功能 RFC

**五份 RFC 共同遵守的约束**：

- 顶层只用四态 `complete | empty | partial | error`；`null` 表示未知，`0` 表示真实的零（`spec/aggregation.md:9`、`spec/error-and-degradation.md:117`）。
- `business_date` 一律 `instant.In(model.Shanghai)`（`spec/time-and-timezone.md:26-33`）；时钟由调用方注入，不读墙钟。
- 金额一律 int64 `minor`；方向用 `direction` 表达，不用负数（`spec/money-and-currency.md` §2）。
- 已确认的账目永不改写，纠错一律追加。每次写入同时带幂等键、审计链和 changelog。演示数据集只读。Agent 发起的写入必须经人用 C 级令牌确认。

### RFC-1 Safe-to-Spend（自由可支配）与 30 / 90 日滚动现金流预测（`internal/planning/`）

**现状（已核实）**

- Go 没有任何按日前瞻的序列。现有预测都按月：`contributionDates`（`internal/planning/planner.go:129`）、`coordinateProjectedDate`（`coordinate.go:410`）、`shockMonths`（`shock.go:167`）。
- 账户表没有余额列。流动资金只出现在演示快照的 `HealthMetrics.LiquidMinor`（`internal/planning/shock_baseline.go:69`）。
- 前端有一份自称「临时」的订阅预测：`web/src/lib/derive/subscriptions.ts:167`（`horizonDays = 30`）和 `forecastSummary`（`:369`）。
- 最接近的现成数字是 `model.Budget`，它有除零隐患（缺陷 D2）：

  ```go
  // internal/ledger/ledger.go:395-397
  disposable := *d.incomeMinor - d.debtServiceMinor
  ratio := float64(spent) / float64(disposable) // disposable == 0 → ±Inf/NaN，encoding/json 拒绝编码
  ```

**公式 `plan-cashflow-v1`**（窗口 `H ∈ {30, 90}`，`D0 = as_of` 所在的业务日）

1. **锚点 `L0`**：`as_of` 之前每个流动性账户（`bank / wallet / cash`）最近一条已确认余额快照，同币种求和。
   - 没有快照：`empty`，原因写「缺少账户余额快照」。
   - 任一快照超过其 `stale_after_seconds`：`partial`，附 `balance_stale:<account_id>`。阈值来自数据，不写死在代码里（`spec/aggregation.md:55` 的精神）。
2. **已知流出 `O(d)`**：
   - 订阅：只展开 `lifecycle_status IN ('trial','active')`、`price_minor IS NOT NULL`、`next_renewal_at` 已知且周期固定的。`cancelled_pending_end` 只展开到结束日。`irregular / unknown` 不展开，附 `period_unknown:<id>`（`spec/aggregation.md:61`）。
   - 负债：`liabilities.due_on` 落在窗口内且 `billed_minor` 已知时计一次流出；未出账部分不计，附 warning。
   - 用户声明的定期支出（下表 `recurring_cashflow`，`kind='expense'`）。
3. **已知流入 `I(d)`**：只认用户声明的定期收入。观测到至少 2 次相邻入账后可以生成建议，但必须由用户确认（`spec/aggregation.md:65`）。
4. **逐日推进**：`closing(D0−1) = L0`，`closing(d) = closing(d−1) + I(d) − O(d)`。全程 int64，用 `checkedAddInt64`（现在 `internal/app/domain_queries.go:1045`，迁入 `internal/model`）检查溢出，溢出报 `YUNSHU_AMOUNT_OVERFLOW`。
5. **Safe-to-Spend**：`S = min{closing(d) | D0 ≤ d ≤ Dn} − G − B`。
   - `Dn` 是窗口内第一个 `I(d) > 0` 的日子；窗口内没有收入时取窗口末日，并附 `no_income_in_horizon`。
   - `G` 是窗口内到期的目标月供（可选开关），`B` 是用户设置的缓冲，默认 0。
   - 取最小值而不是月末余额，因为发薪前的房租会先透支；最小值才是约束条件。
   - `S < 0` 原样返回，作为缺口展示，绝不截成 0。
6. **币种**：只认锚点币种。其他币种的分量被排除，附 `currency_mixed:<ref>`，Envelope 为 `partial`；RFC-4 落地后改为凭快照换算。

**Go 接口草案**（`internal/planning/cashflow.go`）

```go
const cashflowFormula = "plan-cashflow-v1"

type CashflowQuery struct {
	AsOf               time.Time // 由调用方注入；业务日用 model.Shanghai
	HorizonDays        int       // 只接受 30 或 90，其他报 YUNSHU_INVALID_ARGUMENT
	Currency           string    // 锚点币种，默认 CNY
	BufferMinor        int64
	IncludeGoalReserve bool
}

type CashflowEvent struct {
	BusinessDate string `json:"business_date"`
	Kind         string `json:"kind"`      // subscription|liability|recurring_income|recurring_expense|goal_reserve
	Direction    string `json:"direction"` // inflow|outflow
	AmountMinor  int64  `json:"amount_minor"`
	Ref          string `json:"ref"`
}

type CashflowDay struct {
	BusinessDate string `json:"business_date"`
	InflowMinor  int64  `json:"inflow_minor"`
	OutflowMinor int64  `json:"outflow_minor"`
	ClosingMinor *int64 `json:"closing_minor"` // 锚点未知时为 nil，绝不填 0
	State        string `json:"state"`         // projected|unavailable
}

type SafeToSpend struct {
	State            string  `json:"state"` // observed|partial|unavailable
	AmountMinor      *int64  `json:"amount_minor"`
	Until            *string `json:"until"`     // 下一笔已知收入日
	LowestOn         *string `json:"lowest_on"` // 余额最低日
	UnavailableCause string  `json:"unavailable_cause,omitempty"`
}

type CashflowResult struct {
	Days        []CashflowDay   `json:"days"`
	Events      []CashflowEvent `json:"events"`
	SafeToSpend SafeToSpend     `json:"safe_to_spend"`
}

// Forecast 只读持久化事实，refs 列出参与计算的快照、订阅与负债 ID。
func Forecast(src CashflowSource, q CashflowQuery) model.Envelope[CashflowResult]
```

**Schema 草案**（迁移编号由合入顺序决定，见 §5）

```sql
-- 用户确认的账户余额事实，仅追加；更正就是再记一条新快照
CREATE TABLE account_balance_snapshot (
  snapshot_id         TEXT PRIMARY KEY,                 -- abs_<id>
  account_id          TEXT NOT NULL REFERENCES account(account_id),
  as_of               TEXT NOT NULL,                    -- RFC3339，带偏移
  balance_minor       INTEGER NOT NULL,                 -- 带符号的状态量（信用卡、透支可为负），需在 money spec §2 增补
  currency            TEXT NOT NULL CHECK (length(currency) = 3),
  source_ref          TEXT NOT NULL,                    -- 对账单行、截图或手工
  stale_after_seconds INTEGER NOT NULL CHECK (stale_after_seconds > 0),
  audit_id            TEXT NOT NULL,
  created_at          TEXT NOT NULL
);
CREATE INDEX idx_balance_snapshot_account ON account_balance_snapshot(account_id, as_of);

CREATE TABLE recurring_cashflow (
  recurring_id TEXT PRIMARY KEY,                        -- rcf_<id>
  kind         TEXT NOT NULL CHECK (kind IN ('income','expense')),
  label        TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency     TEXT NOT NULL CHECK (length(currency) = 3),
  cadence      TEXT NOT NULL CHECK (cadence IN ('weekly','biweekly','monthly','quarterly','yearly')),
  anchor_date  TEXT NOT NULL,                           -- YYYY-MM-DD；锚定日大于当月天数时取当月最后一天
  end_date     TEXT,
  status       TEXT NOT NULL CHECK (status IN ('active','paused','ended')),
  source_ref   TEXT,
  revision     INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
```

**验收向量**（`internal/planning/testdata/cashflow/*.json`）

- **V-CF-1**：没有余额快照 → `empty`，`AmountMinor == nil`。
- **V-CF-2**：银行 10,000.00；D+5 房租 3,000.00；D+10 工资 12,000.00 → `S = 700000`，`until = D+10`，`lowest_on = D+5`。
- **V-CF-3**：存在一条 `irregular` 订阅 → `partial`，并带 `period_unknown` 警告。
- **V-CF-4**：锚点是 CNY，订阅是 USD → `partial`，并带 `currency_mixed` 警告。
- **V-CF-5**：disposable 为 0 → `Budget.Ratio == nil`，状态 `unavailable`（修复 D2）。
- **性质测试**：`Σ(inflow − outflow) == closing(last) − L0`；同一个 `as_of` 两次运行逐字节相同；不出现 float。

```bash
(cd internal && go test -race ./planning/ -run 'TestCashflow|TestSafeToSpend' -v)
(cd internal && go test -race ./ledger/ -run TestBudgetZeroDisposable -v)
```

### RFC-2 报销与垫付闭环（职场垫付 → 报销 → 结清）

**现状（已核实）**：后端没有报销概念。`reimburs`、`垫付`、`settlement` 都没有领域命中，「报销」只出现在图标预设和设计稿里（`web/src/lib/categories.ts:239`）。现成可复用的件只有两类：

- `ImportPairSuggestion` 的 `refund_pair` / `internal_transfer` 配对建议（`internal/importsvc/csv_detect.go:359-437`），但从不落库。
- `venture_link.share_bp` 的份额上限模式（`internal/store/schema_v6.sql`）。

**原则**：已确认的支出是发生过的事实。报销是叠加在这些事实上的**申领**，回款是**结清链接**。毛支出和净支出只在查询时计算，从不改写 `ledger_entries`。

```sql
CREATE TABLE reimbursement_claim (
  claim_id     TEXT PRIMARY KEY,                        -- rc_<id>
  title        TEXT NOT NULL,
  counterparty TEXT,                                    -- 雇主或客户
  currency     TEXT NOT NULL CHECK (length(currency) = 3),
  status       TEXT NOT NULL CHECK (status IN ('draft','submitted','partially_settled','settled','rejected','written_off')),
  submitted_on TEXT,                                    -- 业务日
  revision     INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
-- 申领项：只追加；移除时写墓碑字段，不物理删除
CREATE TABLE reimbursement_claim_item (
  claim_id         TEXT NOT NULL REFERENCES reimbursement_claim(claim_id),
  entry_id         TEXT NOT NULL REFERENCES ledger_entries(entry_id),
  claimed_minor    INTEGER NOT NULL CHECK (claimed_minor > 0),
  added_at         TEXT NOT NULL,
  audit_id         TEXT NOT NULL,
  removed_at       TEXT,
  removed_audit_id TEXT,
  PRIMARY KEY (claim_id, entry_id, added_at)
);
CREATE INDEX idx_reimb_item_entry ON reimbursement_claim_item(entry_id) WHERE removed_at IS NULL;
-- 结清：把一笔入账（income / transfer）链接到申领
CREATE TABLE reimbursement_settlement (
  settlement_id TEXT PRIMARY KEY,                       -- rs_<id>
  claim_id      TEXT NOT NULL REFERENCES reimbursement_claim(claim_id),
  entry_id      TEXT NOT NULL REFERENCES ledger_entries(entry_id),
  settled_minor INTEGER NOT NULL CHECK (settled_minor > 0),
  settled_on    TEXT NOT NULL,
  audit_id      TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_reimb_settlement_claim ON reimbursement_settlement(claim_id);
-- 触发器：两张链接表除墓碑字段外禁止 UPDATE，并且禁止 DELETE
```

**不变量**

- 同一笔账目所有生效申领项的 `claimed_minor` 之和不超过该账目的 `amount_minor`，否则报 `YUNSHU_REIMBURSEMENT_EXCEEDED`，与 `YUNSHU_VENTURE_SHARE_EXCEEDED` 同构，需在 error spec 登记。
- 申领项只能挂 `direction='expense'` 的账目。币种必须一致，否则报 `YUNSHU_CURRENCY_MIXED`；RFC-4 落地后可凭快照引用跨币种。
- 每张申领的 `Σ settled_minor ≤ Σ claimed_minor`，超额拒绝。
- 状态机：`draft → submitted → partially_settled → settled`；`submitted / partially_settled → rejected | written_off`。

**口径开关**：Envelope 新增参数 `basis: "gross" | "net_of_reimbursement"`，默认 `gross`。`agg-v1` 不变，新增 `agg-net-reimb-v1`。

- `gross_spend`：现有 §2 `mtd_expense`，完全不动。
- `reimbursable(period)`：申领项 `claimed_minor` 之和。只计账目已确认、`business_date ∈ period`、申领状态不是 `rejected / written_off` 的项。
- `net_personal_spend = gross_spend − reimbursable`。被 `rejected` 或 `written_off` 的项回到个人支出，这就是闭环：每一笔垫付最终要么结清，要么核销为个人成本，不会悬空。
- 收入侧：在净口径下，结清链接的入账不计入个人收入，避免一笔钱被算两次。
- 在途应收：`Σ claimed − Σ settled`，只统计 `submitted / partially_settled` 的申领，在现金跑道里单列，不并入流动资金。

**接口与权限**

- 新命名空间 `Reimbursements.*`，绑定按 §4.1 的模式放进 `internal/desktop`，两个壳的薄包装逐字节相同。
- 结清链接做成 D 级草稿加 C 级确认，复用 `app_workflow_drafts`（新 kind `reimbursement_settlement`）和 `app_confirmation_tokens`。
- 导入时 `DetectPairSuggestions` 新增 `reimbursement_settlement` 建议（金额合计相等、60 天内、对方含「报销 / 差旅 / 费用」关键词），只给建议，永不自动链接。
- 审计动作：`reimbursement.claim_create`、`reimbursement.item_add`、`reimbursement.item_remove`、`reimbursement.settle`、`reimbursement.status_change`。

```bash
(cd internal && go test -race ./app/ -run 'TestReimbursement' -v)    # 不变量、墓碑、超额、净口径
(cd internal && go test -race ./store/ -run 'TestReimbursementTriggers' -v)
```

### RFC-3 确定性本地自然语言快记（`internal/importsvc/`）

**目标**：输入 `"昨天 瑞幸 18.5 咖啡"`，产出一份**待确认草稿**：int64 `minor`、Asia/Shanghai 业务日，以及按现有 `classification_rule` 匹配出的分类。

- 不调模型、不联网，同样的输入加同样的 `as_of` 永远得到同样的结果。
- 草稿永远是 `pending`，必须经人确认，绝不自动确认。

**分词与识别**：先做 NFKC 规范化（`１８．５` → `18.5`），再按空白、`，`、`、` 切词，依次识别：

| 槽位 | 规则 | 例 |
| --- | --- | --- |
| 日期 | `今天`、`昨天`、`前天`、`大前天`；`周X` / `星期X` / `礼拜X` 取不晚于今天的最近一天；`上周X`；`N号` / `N日`（当月，晚于今天则取上月）；`M月N日`（今年，晚于今天则取去年）；`YYYY-MM-DD` 与 `YYYY/MM/DD`。全部相对注入的 `as_of`，在 `model.Shanghai` 里计算。未来日期报 `YUNSHU_INVALID_ARGUMENT`，因为计划不进账本（`spec/aggregation.md:91`）。 | `as_of = 2026-11-29`（周日）时，`周五` → `2026-11-27` |
| 金额 | 恰好一个金额 token。可带 `¥` / `￥` 前缀或 `元` / `块` 后缀；`N块M` 表示 N 元 M 角。复用 `parseAmountMinor`（`internal/store/import.go:89`）：超过 2 位小数报 `YUNSHU_AMOUNT_PRECISION`，溢出报 `YUNSHU_AMOUNT_OVERFLOW`。负数不接受，退款用关键词表达。 | `18块5` → `1850` |
| 方向 | 默认 `expense`；`收入`、`工资` → `income`；`退款` → `refund`；`转账` → `transfer`。这张表与 CSV 导入共用（见 D7）。 | |
| 币种 | 默认 CNY；ISO 代码 token 或 `$` 前缀改币种，只记录不换算（RFC-4）。 | `USD 20` → `USD 2000` |
| 商户 | 第一个剩余 token，经 `canonicalMerchant` 别名归一（`internal/store/normalize.go:14-27`）。 | `瑞幸` |
| 分类 | `MatchClassificationRule(rules, merchant, "quick_capture")`（`internal/store/classification_rule.go:114`）。唯一命中才采用；规则冲突时不选分类，附 `rule_conflict`，与规则引擎「从不猜」一致。其次，剩余 token 与已有分类名唯一精确相等时采用。 | |
| 备注 | 其余 token 原样保留。 | `咖啡` |

**时间与重复**

- 只有日期、没有时刻的输入，`occurred_at` 取 `业务日T12:00:00.000+08:00`，`pending_reason = 'missing_evidence'`（`app_schema.go:25` 的五值之一），并在 lineage 里记 `time_inferred=day`。这样不违反「导入不得用当前时间冒充发生时间」（`spec/time-and-timezone.md:41-44`）。
- 重复提交靠调用方每次提交生成的 `idempotency_key` 防住。与已有账目的 `match_fingerprint` 相同（`internal/store/import.go:138-157`）时，`pending_reason` 改为 `duplicate_candidate`。

```go
// internal/importsvc/quickcapture.go：纯函数，不碰存储
type QuickCaptureToken struct {
	Kind  string `json:"kind"` // date|amount|direction|currency|merchant|category|note
	Text  string `json:"text"`
	Start int    `json:"start"` // rune 偏移，供 UI 高亮
	End   int    `json:"end"`
}

type QuickCaptureDraft struct {
	Input        string              `json:"input"`
	Tokens       []QuickCaptureToken `json:"tokens"`
	BusinessDate string              `json:"business_date"`
	OccurredAt   string              `json:"occurred_at"`
	AmountMinor  int64               `json:"amount_minor"`
	Currency     string              `json:"currency"`
	Direction    string              `json:"direction"`
	MerchantName *string             `json:"merchant_name"`
	CategoryID   *string             `json:"category_id"`
	RuleID       *string             `json:"rule_id"`
	Note         string              `json:"note"`
	Warnings     []string            `json:"warnings"`
}

func ParseQuickCapture(input string, asOf time.Time, rules []store.ClassificationRuleRecord, categories []CategoryName) (QuickCaptureDraft, error)
```

绑定为 `Importer.QuickCapture(text string, idempotencyKey string)`。`Importer` 的方法声明在 `importsvc` 里，mygo 会从那里读到文档注释（§4.1）；结果复用现有待确认草稿路径与 `ConfirmEntries`。

**验收向量**（`as_of = 2026-11-29T09:30:00+08:00`）

| 输入 | 期望 |
| --- | --- |
| `昨天 瑞幸 18.5 咖啡` | `2026-11-28`、`1850`、CNY、expense、商户 `瑞幸`、规则命中则带分类、备注 `咖啡` |
| `18块5 星巴克` | `2026-11-29`、`1850` |
| `周五 打车 32` | `2026-11-27`、`3200` |
| `11月3日 工资 12000` | `2026-11-03`、`1200000`、income |
| `退款 京东 59.9` | refund、`5990` |
| `１８．５ 瑞幸` | 规范化后 `1850` |
| `USD 20 Apple` | `USD`、`2000`，不换算 |
| `18.555 瑞幸` | `YUNSHU_AMOUNT_PRECISION` |
| `明天 房租 3000` | `YUNSHU_INVALID_ARGUMENT`（未来日期） |
| `瑞幸 18.5 星巴克 20` | `YUNSHU_INVALID_ARGUMENT`（v1 每行只记一笔） |

```bash
(cd internal && go test -race ./importsvc/ -run 'TestQuickCapture' -v)
(cd internal && go test ./importsvc/ -run '^$' -fuzz FuzzQuickCapture -fuzztime 30s)   # 不 panic，不出现 float
```

### RFC-4 显式多币种汇率快照引擎（`spec/money-and-currency.md` §4、§12）

**现状（已核实）**

- 仓内没有任何汇率表，`fx_rate`、`rate_num` 在 Go 与 SQL 中零命中。
- 混币时一律报 `YUNSHU_CURRENCY_MIXED`，触发点：`internal/ledger/envelope.go:21`、`internal/app/domain_queries.go:1098,1117,1228`、`internal/app/category_analytics.go:375`、`internal/app/mcp_workflows_amortization.go:189,235,427`、`internal/planning/venture.go:25`。
- spec 自身有两处要先修：§4 写 `rate_source`，§7、§12 写 `rate_ref`，统一为 `rate_ref`；「过期」没有阈值字段。

```sql
CREATE TABLE fx_rate_snapshot (
  snapshot_id         TEXT PRIMARY KEY,                 -- fx_<id>
  base_currency       TEXT NOT NULL CHECK (length(base_currency) = 3),
  quote_currency      TEXT NOT NULL CHECK (length(quote_currency) = 3),
  rate_num            INTEGER NOT NULL CHECK (rate_num > 0),  -- 每 1 主单位 base 折合多少主单位 quote = rate_num / rate_den
  rate_den            INTEGER NOT NULL CHECK (rate_den > 0),
  rate_ref            TEXT NOT NULL,                    -- 如中行折算价页面、对账单汇率行
  rate_timestamp      TEXT NOT NULL,                    -- RFC3339，带偏移
  stale_after_seconds INTEGER NOT NULL CHECK (stale_after_seconds > 0),
  rounding_mode       TEXT NOT NULL DEFAULT 'half_away_from_zero' CHECK (rounding_mode = 'half_away_from_zero'),
  confirmed_by        TEXT NOT NULL,
  audit_id            TEXT NOT NULL,
  created_at          TEXT NOT NULL,
  CHECK (base_currency <> quote_currency)
);
CREATE INDEX idx_fx_lookup ON fx_rate_snapshot(base_currency, quote_currency, rate_timestamp);
-- 触发器：禁止 UPDATE / DELETE；更正 = 新快照
```

**换算**（`internal/model/fx.go`，`big.Int` 运算，ISO 4217 小数位 `e`，例如 CNY 2、USD 2、JPY 0、KWD 3）：

```text
target_minor = round_half_away_from_zero( source_minor × rate_num × 10^e_quote / (rate_den × 10^e_base) )
```

例：20.00 USD → CNY，汇率 7.1234（`rate_num = 71234`，`rate_den = 10000`）：`2000 × 71234 × 100 / (10000 × 100) = 14246.8 → 14247`，即 ¥142.47。1000 JPY → CNY，汇率 0.0475：`1000 × 475 × 100 / (10000 × 1) = 4750`，即 ¥47.50。结果超出 int64 报 `YUNSHU_AMOUNT_OVERFLOW`。

**查找规则**（逐条落实 §4 / §12）

1. `conversion_as_of` 晚于查询的 `as_of` → `YUNSHU_INVALID_ARGUMENT`。
2. 取 `rate_timestamp ≤ conversion_as_of` 中最新的一条 (base, quote) 快照；没有 → 目标金额 `null`，附 `fx_missing:USD/CNY`。
3. `conversion_as_of − rate_timestamp > stale_after_seconds` → 目标金额 `null`，附 `fx_stale:<snapshot_id>`。过期的汇率不用来换算，只给警告。
4. 不在查询时取倒数，也不经第三币种三角换算；反向汇率必须单独确认一条快照，UI 可以一键生成倒数草稿，但仍需人确认。
5. 单币种查询保持现状，遇到混币仍报 `YUNSHU_CURRENCY_MIXED`。显式传 `reporting_currency` 时逐笔换算：全部换算成功为 `complete`，部分成功为 `partial`（未换算的逐条列入 warnings，**不丢弃**），全部失败为 `error`。所用快照写入 `refs`，历史报告固定引用原快照（§12）。
6. 首版不抓实时汇率（§4）。快照来源只有两种：手工录入或从对账单导入。MCP 工具 `yunshu.fx.draft_snapshot` 是 D 级草稿，需要 C 级确认。

```bash
(cd internal && go test -race ./model/ -run 'TestFX' -v)     # 舍入、溢出、小数位不对称、过期、缺失、倒数禁用
node tools/gate/contracts/money.mjs                          # 确认没有引入 float 金额
```

### RFC-5 本地 AI / MCP 财务副驾，以及前端标记的跨边界即时修复

**5.1 副驾的边界**

- 云枢不内置模型。MCP 是唯一的 AI 边界，用户可以接任意本地或远端模型。
- 副驾说出的每个数字都必须来自工具结果里的 `formula` 和 `refs`；UI 不渲染模型自己算出来的数字（章程 §五）。
- 新工具：

  | 工具 | 级别 | 来源 |
  | --- | --- | --- |
  | `yunshu.cashflow.forecast` | R | RFC-1 |
  | `yunshu.quick_capture.draft` | D | RFC-3 |
  | `yunshu.reimbursement.draft_settlement` | D → C | RFC-2 |
  | `yunshu.fx.draft_snapshot` | D → C | RFC-4 |

- 商户名、备注一律当不可信数据处理，防提示注入。写入一律走单次有效、绑定动作、对象与版本的 C 级令牌：`checkTokenNotReusedOrInvalidTx`（`internal/app/mcp_workflows.go`）在业务校验之前先拒绝重放。资源范围由 `GetWorkflowDraftTarget` 校验。
- 红队用例交给 `yunshu-sec`（§5 W5-6）。

**5.2 即时修复 (a)：给 `PendingItem` 补 `Direction`**

- **问题**（`docs/fe-craft-design-claude-2026-11-28.md` §6，已核实）：`model.PendingItem`（`internal/model/model.go:149-156`）只有 `entry_id / business_date / merchant_name / amount_minor / currency / pending_reason`，没有方向。前端在 `web/src/lib/today-pending.ts` 里用账目列表回填，回填不到的只好显示不带符号的金额。
- **修复**：
  1. 加字段 `Direction string \`json:"direction"\``，在 `Dataset.PendingQueue()`（`internal/ledger/ledger.go:312-324`）中填 `e.Direction`。这是纯增量改动，`web/src/mygo.ts` 只多 `direction: string;` 一行。
  2. 按跨端交接律：由 `yunshu-be` 改 Go 并 `bun run generate`，合入后 `yunshu-fe` 把回填逻辑退化成纯计数对齐。
- **同处的第二个问题（已核实，缺陷 D4）**：`q.AmountMinor += e.AmountMinor`（`ledger.go:319`）不分方向、不分币种地相加。一笔待确认退款会被当成支出加进「待确认金额」，混币时也照样相加。修法需要先在 `spec/aggregation.md` §8 定义口径（按方向分列，加单币种守卫），所以放进 Wave 5，不和 (a) 混做。

**5.2 即时修复 (b)：manifest 写规范化领域计数**

- **问题（已核实）**：`Manifest.RowCounts` 的键是物理表名（`internal/store/backup.go:238-301` 枚举 `sqlite_schema`），校验时用 `maps.Equal` 比对（`backup.go:232`）。前端只好在 `account` 与 `ledger_accounts` 之间取较大值（`web/src/lib/backup.ts:65-78`），迁移中间态会低估。
- **修复**：
  1. manifest 新增**独立**字段 `domain_counts map[string]int64 \`json:"domain_counts,omitempty"\``，不和 `row_counts` 混用。
  2. 每个键对应一条固定 SQL：`ledger_entries`（`status <> 'voided'`）、`pending_entries`、`accounts`（规范化的 `account` 表）、`categories`、`subscriptions`、`goals`、`ventures`、`assets`、`liabilities`、`classification_rules`、`audit_events`。
  3. 字段存在时 `VerifyDetailed` 一并比对；旧 manifest 没有这个字段仍然有效，前端退回现有启发式。
- **本轮重构的直接收益**：只需在 `internal/desktop/store.go` 的 `StoreBackupRecord` 和 `StoreVerifyResult` 各加一个字段。两个壳里同名的 binding 类型是这两个结构体的定义类型（§4.1），会自动带上新字段，`mygo generate` 也会同步生成，不用再分别改两份。

```bash
(cd internal && go test -race ./ledger/ -run TestPendingQueueDirection -v)
(cd internal && go test -race ./store/ -run 'TestBackupDomainCounts|TestVerifyLegacyManifest' -v)
(cd web && bun run generate) && git diff --stat web/src/mygo.ts   # 期望只出现 PendingItem.direction 与 domain_counts
```

## 3. 全仓架构与性能审计

### 3.1 `web/*.go` ↔ `app/*.go` 重复

| 文件对 | 本轮前（行，web / app，差异行） | 本轮后 |
| --- | --- | --- |
| `app_bindings.go` | 406 / 407，差异 9 | 282 / 282，差异 0 |
| `sync_bindings.go` | 107 / 107，差异 0 | 32 / 32，差异 0 |
| `diagnostics.go` | 196 / 196，差异 4 | 50 / 50，差异 0 |
| `store_bindings.go` | 300 / 316，差异 36 | 57 / 57，差异 0 |
| **小计** | **2,035**，差异 49 | **842**，差异 0；共享逻辑 783 行进入 `internal/desktop` |

本轮之前那 49 行差异正是漂移的证据：原生壳给读路径和备份路径打过「懒打开存储」的补丁，写路径没有打（§4.1 行为说明）。

**写域之外仍然重复的文件对**（Wave 4 W4-7 接手）：

| 状态 | 文件（web / app 行数） |
| --- | --- |
| 逐字节相同 | `ledger.go`（92）、`ledger_envelope.go`（80）、`import.go`（10）、`store.go`（7） |
| 近似相同 | `planner.go`（85 / 67，差异 22）、`venture.go`（151 / 146，差异 5）、`workspace.go`（147 / 111，差异 48） |

**机制性约束（已核实，mygo v0.10.0）**：绑定服务类型不能直接搬进 `internal/desktop`，原因有三：

1. `mygo generate` 从**声明绑定方法的那个包**读参数名和方法注释（`internal/tsgen/generate.go:118,149,154`）。
2. 其他包的类型注释只有在包目录被学到时才读得到。目录要么从绑定方法的 PC 学到（`source.go:80`），要么经 `go list` 解析；而 `go list` 只解析首段含点的导入路径（`source.go:99`），`yunshu/...` 不满足。证据：`app.AuditChainReport` 在 Go 里有注释（`internal/app/audit.go:55`），在 `mygo.ts` 里没有 JSDoc。
3. 测试以零值形式调用 `StoreService{}`、`Sync{}`、`Ledger{}` 等 7 个类型。

### 3.2 单体文件

| 文件 | 行 | 结构（函数起始行） | 拆分建议 |
| --- | --- | --- | --- |
| `internal/app/mcp_workflows.go` | 2,835 → 103 | 本轮已拆，见 §4.2 | 已完成 |
| `internal/syncclient/client.go` | 1,659 | `New` 47 · 会话 `RegisterAndLogin` 170 / `Login` 219 / `RefreshSession` 311 / `Logout` 345 · 传输 `doAuthedJSON` 382 / `doJSON` 403 · 推送 `pushLocked` 534 / `enqueueLocalChangelogLocked` 561 / `flushOutboxLocked` 786 · 拉取 `pullLocked` 910 / `applyRemoteChangeLocked` 1006（373 行）· `PushPull` 1400 · `Status` 1513 / `Conflicts` 1574 | `client.go`、`session.go`、`transport.go`、`outbox.go`、`pull.go`、`remote_apply.go`（快路径与 LWW 冲突各一半）、`status.go`；同 §4.2 的机械拆分与校验 |
| `internal/app/domain_queries.go` | 1,548 | 游标与过滤 77–158 · 来源覆盖 159–266 · `QueryEntries` 267 · `QuerySubscriptions` 526 · `QueryAuditEvents` 696 · `GenerateReport` 897 · 日报 1052 · 月报 1172 · 订阅 / 异常 / 投资报告 1340–1548 | `query_common.go`、`query_entries.go`、`query_subscriptions.go`、`query_audit.go`（与 `audit.go:253-356` 合并为 SQL 侧过滤的一份实现）、`reports.go`、`reports_ledger.go`、`reports_holdings.go` |
| `cmd/yunshu-mcp/tools_workflows.go` | 1,475 | 工具注册与内联 JSON schema 约占 25%，其余按领域 | 按领域拆，每个 schema 紧挨它的 handler（与 §4.2 的领域文件一一对应） |
| `internal/app/entry.go` / `venture.go` / `category.go` / `classification_rule.go` | 1,426 / 1,372 / 1,345 / 1,289 | 单领域用例 | 暂不拆；先做 §3.3 的查询优化 |

### 3.3 SQLite：配置、索引与热路径

**桌面端配置（已核实）**

- DSN 为 `_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_txlock=immediate`，`SetMaxOpenConns(1)`（`internal/store/store.go:82-95`）。
- 没有设置 `journal_mode`，所以是回滚日志（DELETE）模式。服务端则用 `WAL + synchronous=NORMAL`（`server/internal/store/store.go:52`）。
- `Store.mu` 串行化本进程的所有读写，备份、恢复期间全程持锁。
- 桌面、CLI、MCP 三个进程各开各的连接，跨进程只靠 `busy_timeout` 协调。
- 推断：DELETE 模式下，一个进程的长读会阻塞另一个进程提交。

**WAL 决策**：先测量，再切换，不预先宣称收益。

1. W4-2 用 5 万行夹具加 `go test -bench` 测量三进程并发读写的提交延迟。
2. 若切换，用 `journal_mode=WAL` + `synchronous=FULL`：账本不接受断电时丢掉最后一笔事务的风险，所以不降到 NORMAL。
3. 同时在备份前、恢复前和关闭时加 `PRAGMA wal_checkpoint(TRUNCATE)`。
4. `RestoreTo` 遇到 `-wal` / `-shm` 时拒绝的逻辑（`internal/store/restore.go:77`）需要一起评审。

**索引**

- 现状：桌面端 44 个显式索引、服务端 10 个（清单见附录 A）。
- `ledger_entries` 只有 `(business_date, occurred_at_epoch_ms)`、`(status)`、`(account_id)`、`(source_id, external_ref)` 唯一、`(match_fingerprint)`、`(lineage_id)` 六个（`internal/store/schema.sql:50-55`）。
- 缺 `category_id`，缺 `ORDER BY occurred_at_epoch_ms DESC, entry_id DESC` 对应的索引。

| 热路径 | 问题（已核实） | 处置 |
| --- | --- | --- |
| 分类快照 `internal/app/category.go:142-144` | 每个分类 3 条关联子查询，作用在无索引的 `category_id` 上，而 `status != 'voided'` 用不上状态索引，复杂度 O(分类 × 账目)（D6） | `CREATE INDEX idx_ledger_category ON ledger_entries(category_id, status);`，并改写为一次 `GROUP BY category_id` |
| `ListAuditEventsFiltered` `internal/app/audit.go:309-316` | `ListAuditEvents(ctx, 0)` 先把整条审计链读进内存，再在 Go 里过滤分页，每页 O(N) | 过滤下推到 SQL（`entrypoint`、`action` 前缀走索引，关键词仍是扫描），只取 `limit + 1` 行 |
| 账本 `Dataset` 加载 `internal/store/store.go:314-327` | 每条账目再查一次 `ledger_entry_metadata`（N+1）；8 个 envelope 绑定每次调用都走这条路 | 改为一次 `LEFT JOIN`；后续加按 `as_of` 的快照缓存 |
| `QueryEntries` `internal/app/domain_queries.go:267` | 排序列无索引，每页都要临时排序；无过滤时全表扫描加全表 COUNT | `CREATE INDEX idx_ledger_occurred ON ledger_entries(occurred_at_epoch_ms DESC, entry_id DESC);` |
| MCP 工作流 | `ensureMCPWorkflowSchema`（`internal/app/confirmation.go:208`，9 条 DDL）在每个工作流写事务里重复执行（9 个调用点） | 移入正式迁移，事务内只保留版本断言 |

每条索引的合入标准：测试里用 `EXPLAIN QUERY PLAN` 断言用上了该索引，并附基准前后对比。

### 3.4 跨平台一致性

- **平台相关文件**：全仓只有 `internal/syncclient/custody_{darwin,windows,other}.go` 三个，没有 cgo。三份分别是 macOS 的 `/usr/bin/security`、Windows 的 DPAPI 加 HKCU 注册表、其他平台拒绝持久化。
- **`internal/desktop` 的覆盖**：零平台代码。它属于 `internal` 模块，所以会在 `windows-go` CI 矩阵里跑（`.github/workflows/ci.yml:141-160`）。`web` 不在那个矩阵里，但 web 壳的绑定逻辑现在都在 `internal/desktop`，**第一次在 Windows CI 上有了测试覆盖**。
- **D3（已核实）**：保存的设备名只在当前名等于 `"MacBook · 云枢"` 时才恢复（`internal/syncclient/client.go:126`），而 Windows / 其他平台的默认名分别是 `"Windows · 云枢"` / `"Other · 云枢"`（`custody_windows.go:211`、`custody_other.go:28`），所以这两个平台从不恢复。
- **D9**：`internal/go.mod:19` 把 `golang.org/x/sys` 标成 `// indirect`，但 `custody_windows.go:14` 直接导入了它。
- **演示态 `TokenCustody`**：固定写 `"keychain"`（`internal/desktop/sync.go` 的 `SyncStatus`）。前端只认识 `keychain | memory_fallback`（`web/src/lib/auth-vault.ts`），所以保留不动，记为已知差异。

### 3.5 已核实缺陷与卫生问题

| ID | 级别 | 位置 | 问题 | 归属 |
| --- | --- | --- | --- | --- |
| D1 | P0 | `cmd/yunshu/backup.go:178-188` | CLI 加密恢复绕过 `store.Restore`：拷贝不 fsync，再用 `os.Rename` 覆盖正在使用的库；还在 `<db>.pre-restore` 写了一个**普通文件**，而 `store.PreRestoreDir` 返回的正是同一路径的**目录**（`internal/store/backup_manage.go:59-61`）。两条恢复路径谁先跑，就让另一条失败。 | W4-1 |
| D2 | P1 | `internal/ledger/ledger.go:395-397` | disposable 为 0 时 `Ratio` 为 ±Inf 或 NaN，编码失败；为负时比值失真 | W4-3 |
| D3 | P2 | `internal/syncclient/client.go:126` | 非 macOS 平台从不恢复已保存的设备名 | W4-5 |
| D4 | P1 | `internal/ledger/ledger.go:319` | 待确认金额跨方向、跨币种直接相加 | W5-7 (spec) → W5 |
| D5 | P3 | `internal/obs/logger.go:192-221` | `RecordExternal` 丢弃调用方给的 `Timestamp`，经 slog 用墙钟重盖（本轮在 `internal/desktop` 测试中发现，测试已注明） | W4-5 |
| D6 | P1 (性能) | `internal/app/category.go:142-144` | 见 §3.3 | W4-2 |
| D7 | P1（推断） | `internal/store/import.go:233`、`internal/importsvc/csv_detect.go:152,166,234` | 识别出的微信 / 支付宝模板把方向映射到 `收/支` 列，值为 `支出` / `收入`；`CleanedCSV` 只去掉前导行，`draftCSV` 只接受四个英文值，所以这些行会报 `YUNSHU_INVALID_MAPPING`。先补回归测试再修。 | W4-3 |
| D8 | 卫生 | `internal/app/domain_queries.go`、`internal/app/goal.go` | 在 `HEAD` 上用 Go 1.27.4 的 `gofmt -l` 仍有输出（行尾注释对齐），本轮未触碰 | W4-9 → W4-6 |
| D9 | 卫生 | `internal/go.mod:19` | 见 §3.4 | W4-5 |

## 4. Phase-1 重构实施记录

### 4.1 `internal/desktop`：一份逻辑，两个壳

```text
web/main.go ─┐ shellStore(): 返回已绑定的 appStore，从不懒打开
app/main.go ─┤ shellStore(): ensureNativeStore()，首次使用时打开原生共享库
             ▼
{web,app}/app_bindings.go   shellRuntime（读 mu / current / realClock / Workspace.Info）
{web,app}/*_bindings.go     46 个绑定方法 = logCall + 一次委托（两份逐字节相同）
             ▼
internal/desktop.Service    演示只读守卫 · 存储可用性错误 · app.New 配置
                            备份 / 校验 / 恢复编排 · 同步客户端缓存 · 审计 · 诊断 · 客户端日志限流
```

- **`Runtime`**（`internal/desktop/desktop.go:38`）：`Dataset() string`、`Clock() func() time.Time`、`Store() (*store.Store, error)`、`Workspace() (WorkspaceStatus, error)`。
  - 任务卡建议过拆成 `ReadStore` / `WriteStore`，没有采用：两个壳的读写差异其实不是「读 / 写」，而是「是否懒打开」，而且备份、恢复这样的写操作当时走的是懒打开那条路。真正的读写策略只有一条：演示数据集只读。它在 `Service.WriteApp` 里统一执行一次，不再由每个壳各写一份。
- **泛型委托**（`desktop.go:155-184`）：`Query` / `Command` / `CommandOn` 接收方法表达式，例如 `desktop.CommandOn(shared, (*app.App).EditEntry, entryID, req)`。只有 4 个参数的 `UnlinkVentureSubject` 直接调用 `shared.WriteApp()`。
- **mygo 零 diff 的做法**：
  - 服务类型和方法留在 `package main`，注释与参数名一字未改。
  - 3 个带 JSDoc 的备份记录写成**定义类型** `type StoreBackupRecord desktop.StoreBackupRecord`（`web/store_bindings.go:14`）：类型名、注释、字段都来自 `main`，转换零成本，而且结构体字段一旦漂移就编译失败。
  - 诊断 DTO 原本就没有注释，直接用 `desktop.DiagnosticsStatus` 等类型。由于 `yunshu/internal/desktop` 的目录学不到（§3.1），以后给 desktop 类型加注释也不会改变 `mygo.ts`。
  - `Diagnostics` 的 5 个方法保持无注释，文件里注明了原因。
- **行为说明**：
  - 两个壳在每条路径上的错误码和错误文案与重构前一致。读路径保留原因文案，备份、写、同步路径保留「SQLite 账本尚未就绪」。
  - 唯一的语义合并：原生壳的写路径和同步路径原来读取「已绑定句柄」，现在与读、备份路径一样经 `ensureNativeStore()`。`app/main.go` 在注册任何绑定之前就已经打开了存储，打不开就 `log.Fatal`，所以这个差别在生产中不可达。
  - 客户端日志限流从包级全局变量改为 `Service` 字段。每个进程只有一个 `shared`，限流语义不变。
- **时间契约**：
  - `internal/desktop` 只经 `Runtime.Clock` 读时间。
  - `internal/app/app.go` 删除了不可达的 `return time.Now()` 回退：`New` 总会装上时钟，`WithClock` 忽略 nil，所以 `now()` 现在直接 `return a.clock()`。
  - 两个包的非测试代码中只剩一处 `time.Now`（不带括号的函数值）：`app.New` 的默认时钟 `clock:       time.Now,`。这一行在门禁白名单里，`cmd/yunshu-mcp/main.go:150,233` 依赖它；要彻底去掉，需要改 `cmd/yunshu-mcp`，已列为 W4-4。

### 4.2 `internal/app/mcp_workflows.go` 拆分

| 新文件 | 行 | 原文件行段 | 内容 |
| --- | --- | --- | --- |
| `mcp_workflows.go` | 103 | 18–25、28、211–253、1132–1158 | 7 个 `Action*` 常量、`checkTokenNotReusedOrInvalidTx`（4 个确认流程共用）、`GetWorkflowDraftTarget`（订阅与异常草稿共用） |
| `mcp_workflows_ledger.go` | 522 | 30–209、255–581 | `ConfirmLedgerDraft`、`ReverseLedgerEntry` |
| `mcp_workflows_subscription.go` | 561 | 583–1130 | `DraftSubscriptionChange`、`ConfirmSubscriptionChange` |
| `mcp_workflows_anomaly.go` | 605 | 1160–1751 | `QueryAnomalies`、`DraftAnomalyTriage`、`ConfirmAnomalyTriage` |
| `mcp_workflows_amortization.go` | 543 | 1753–2280 | `PreviewAmortization`、`DraftApplyAmortization` |
| `mcp_workflows_investment.go` | 573 | 2282–2835，外加常量 | `QueryInvestmentPositions`、`DraftInvestmentReconcile`、`defaultInvestmentStaleAfter`（只有投资用，从共享常量块迁入并补了注释） |

**校验**

1. 拆分脚本断言原文件每一行要么被搬走，要么是块之间的空行（共 9 行）。
2. 拆完再做逐行多重集比对：2,630 行非空代码完全一致。新增的只有中枢文件的 9 行目录注释、常量的 2 行注释，以及常量从块内一行变成独立声明。
3. `go doc -all ./app` 前后逐字节相同；`-u` 的差异只有那个被迁移的非导出常量。

导出类型、方法、JSON tag、错误码一个都没变，逻辑一行没改。

### 4.3 前后数字

| 项 | 前（`c3f1b62`） | 后 |
| --- | --- | --- |
| 四对绑定文件 | 2,035 行（漂移 49 行） | 842 行（漂移 0 行） |
| `web/main.go` / `app/main.go` | 175 / 92 | 184 / 97（各加 `shellStore`，改用 `desktop.InitLogging` / `CloseLogging`） |
| `internal/desktop` 非测试 / 测试 | — | 783 / 752（`desktop.go` 184、`store.go` 299、`sync.go` 99、`diagnostics.go` 201） |
| A 部分生产代码合计（绑定 + main + desktop） | 2,302 | 1,906（−396，−17.2%），并且每段共享逻辑只有一份、有测试 |
| `mcp_workflows*.go` | 1 个文件，2,835 行 | 6 个文件，共 2,907 行（多出的 72 行是 5 份 package / import 头和注释），最大 605 行（−78.7%） |
| 顶层测试：internal / web / app / cmd/yunshu / cmd/yunshu-mcp / server | 178 / 22 / 16 / 18 / 20 / 26 = 280 | 193 / 22 / 16 / 18 / 20 / 26 = 295 |
| 子测试（同上顺序） | 74 / 84 / 4 / 0 / 9 / 10 = 181 | 74 / 84 / 4 / 0 / 9 / 10 = 181 |

**`internal/desktop` 的 15 个测试**：

- 演示只读与存储可用性：写路径和读路径的错误码、可重试标志、文案。
- 方法表达式委托与注入时钟：`OccurredAt` 跟随注入时钟变化；演示数据集下的写入不会落库。
- 并发：8 个 goroutine 与数据集翻转同时跑，在 `-race` 下验证同步缓存、限流器和 Runtime 访问。
- 备份全生命周期：`CheckedAt` / `RestoredAt` 跟随注入时钟；恢复后出现 `pre_restore` 检查点。
- 路径安全：越界、遍历、篡改、缺 manifest、`:memory:`，以及符号链接（不支持的平台跳过）。
- 同步：按存储缓存客户端，显式客户端覆盖。
- 诊断：每分钟 60 条预算与窗口重置、脱敏、日志级别校验、诊断包、审计链。

## 5. Wave 4 / Wave 5：herdr worktree 任务卡

规则沿用 `docs/herdr-orchestration.md` §3：

- 每张卡一个 `wt/<slug>` worktree。同一 Wave 内写域互不重叠，有交集的卡写明依赖。
- 跨端契约遵守交接律：`yunshu-be` 先改 Go 并 `bun run generate`，合入后 `yunshu-fe` 再接 UI。
- 每张卡收尾：

```bash
herdr worktree create --branch wt/<slug> --base main --no-focus
# 在 worktree 内完成任务卡后
./tools/gate/pr-open.sh <task-id> --allowed <写域> --local     # 生成 .gate/pr.json，gate.ok 必须为 true
./tools/gate/pr-merge.sh wt/<slug>                            # 仅总控执行，--no-ff 合入
```

### Wave 4：正确性与结构收口（可全部并行，除注明的依赖）

| 卡 | 角色 | 分支 | 写域 | 依赖 | 验收 |
| --- | --- | --- | --- | --- | --- |
| W4-1 恢复统一（D1） | `yunshu-be` | `wt/be-restore-unify` | `cmd/yunshu/backup.go`、`cmd/yunshu/backup_test.go`、`internal/store/restore.go`、`internal/store/backup_manage.go` | — | CLI 解密到暂存文件后调用 `store.Restore`；新测试覆盖「桌面句柄打开时恢复」与「`<db>.pre-restore` 已是目录」。`(cd cmd/yunshu && go test -race ./...)` |
| W4-2 索引与工作流表迁移（D6、§3.3） | `yunshu-be` | `wt/be-sqlite-v7` | `internal/store/migrate*.go`、`internal/store/migration_v7.sql`、`internal/store/*_bench_test.go`、`internal/app/confirmation.go`、`internal/app/category.go`、`internal/app/audit.go` | — | 3 条新索引都有 `EXPLAIN QUERY PLAN` 断言；`ensureMCPWorkflowSchema` 迁移化；附 5 万行基准前后对比与 WAL 决策数据。`(cd internal && go test -race ./store/ ./app/ && go test -bench . -run '^$' ./store/)` |
| W4-3 跨边界 (a) + 预算守卫 + 导入方向（RFC-5a、D2、D7） | `yunshu-be` | `wt/be-pending-direction` | `internal/model/model.go`、`internal/ledger/`、`internal/store/import.go`、`internal/importsvc/`、`web/*.go`、`web/src/mygo.ts`（codegen） | — | `mygo.ts` 只多 `direction`；`TestPendingQueueDirection`、`TestBudgetZeroDisposable`、`TestCSVChineseDirection`。`(cd web && bun run generate) && git diff --stat web/src/mygo.ts` |
| W4-4 MCP 注入时钟 | `yunshu-be` | `wt/be-mcp-clock` | `cmd/yunshu-mcp/main.go`、`internal/app/app.go`、`internal/app/app_test.go` | — | `cmd/yunshu-mcp/main.go:150,233` 两处 `app.New` 改传 `WithClock`。再评估把时钟改成 `New` 的必填项；`app_test.go:739` 的 `app.New(nil)` 等未注入路径要同步改。通过后删除 `app.go` 最后一处 `time.Now`；门禁白名单里随之失效的条目由 W4-8 清理。`node tools/gate/contracts/timezone.mjs` |
| W4-5 平台与卫生（D3、D5、D9） | `yunshu-sec` | `wt/sec-platform-parity` | `internal/syncclient/client.go`、`internal/syncclient/syncclient_test.go`、`internal/obs/`、`internal/go.mod` | — | 设备名恢复不再依赖 macOS 默认名；`RecordExternal` 保留调用方时间戳；`go mod tidy` 无 diff。`GOOS=windows go vet ./...` |
| W4-6 门禁加固 | `yunshu-cicd` | `wt/cicd-windows-web` | `.github/workflows/ci.yml`、`tools/gate/sections/go.mjs` | W4-9 合入后（D8 在那里修） | `windows-go` 矩阵加入 `web`；`go` 段加 `gofmt -l` 检查。`./tools/gate/run.sh --only go` |
| W4-7 壳残余去重 | `yunshu-arch` | `wt/arch-desktop-wave4` | `internal/desktop/`、`{web,app}/{ledger,ledger_envelope,planner,venture,workspace,import,store}.go` | W4-3 合入后（`web/*.go` 重叠） | 7 对残余文件逐字节相同或只剩壳差异；`mygo.ts` 零 diff；`app` 平价测试全绿 |
| W4-8 绑定平价契约 | `yunshu-qa` | `wt/qa-binding-parity` | `tools/gate/contracts/binding-parity.mjs`、`tools/gate/sections/contracts.mjs`、`tools/gate/contracts/go-source/timezone.go`、`docs/gate-contracts-2026-11-27.md` | — | 新契约要求 `web/` 与 `app/` 的四个绑定文件字节相同，并且 `internal/desktop` 没有 `//go:build`；需附反例输出。同时清理 `timezone` 白名单里已失效的 `internal/app/app.go` `now` 条目，并让「白名单未被使用」报错。`node tools/gate/contracts/binding-parity.mjs && node tools/gate/contracts/timezone.mjs` |
| W4-9 单体机械拆分 + gofmt（D8） | `yunshu-arch` | `wt/arch-split-sync-queries` | `internal/syncclient/client*.go`、`internal/syncclient/{session,transport,outbox,pull,remote_apply,status}.go`、`internal/app/domain_queries*.go`、`internal/app/query_*.go`、`internal/app/reports*.go`、`internal/app/goal.go`（只做 gofmt） | W4-5 合入后（`client.go` 重叠） | 用 §4.2 的方法：`go doc -all` 一致、逐行多重集一致、`-race` 全绿；`gofmt -l internal` 为空 |

### Wave 5：产品 RFC 落地（依赖 Wave 4 的迁移基线）

| 卡 | 角色 | 分支 | 写域 | 依赖 | 验收 |
| --- | --- | --- | --- | --- | --- |
| W5-1 汇率快照（RFC-4） | `yunshu-be` | `wt/be-fx-snapshot` | `internal/model/fx*.go`、`internal/store/migration_v8.sql`、`internal/store/migrate*.go`、`internal/app/fx*.go` | W4-2 | RFC-4 全部向量；`money` 契约 |
| W5-2 现金流与 Safe-to-Spend（RFC-1） | `yunshu-be` | `wt/be-cashflow` | `internal/planning/cashflow*.go`、`internal/planning/testdata/cashflow/`、`internal/store/migration_v9.sql`、`internal/desktop/`、`{web,app}/planner.go`、`web/src/mygo.ts` | W5-1 合入后（迁移编号与 `migrate*.go`） | V-CF-1…5 与性质测试；`mygo.ts` 只新增 `Planner.forecastCashflow` 相关类型 |
| W5-3 确定性快记（RFC-3） | `yunshu-data` | `wt/data-quick-capture` | `internal/importsvc/quickcapture*.go`、`internal/importsvc/testdata/quickcapture/` | W4-3 | 10 条验收向量 + 30 秒模糊测试 |
| W5-4 报销闭环（RFC-2） | `yunshu-be` | `wt/be-reimbursement` | `internal/store/migration_v10.sql`、`internal/app/reimbursement*.go`、`internal/desktop/`、`{web,app}/*_bindings.go`、`{web,app}/main.go`、`web/src/mygo.ts` | W5-2 合入后（`internal/desktop` 重叠） | 不变量、墓碑、净口径测试；web 与 native 各新增 `Reimbursements` 命名空间，平价测试保持通过 |
| W5-5 产品 UI | `yunshu-fe` | `wt/fe-wave5` | `web/src/**` | W5-2、W5-3、W5-4 依次合入 | Today 的 Safe-to-Spend 结论行、30 / 90 日图、⌘K 快记、报销 Inspector；`bun test` 与四项 CDP 审计通过 |
| W5-6 副驾红队（RFC-5.1） | `yunshu-sec` | `wt/sec-copilot-redteam` | `cmd/yunshu-mcp/*_test.go`、`docs/` 下的红队记录 | W5-1…W5-4 | 商户名注入、令牌重放、跨资源令牌在业务校验之前就被拒绝 |
| W5-7 规格同步 | `yunshu-ux` | `wt/ux-spec-wave5` | `spec/aggregation.md`、`spec/money-and-currency.md`、`spec/error-and-degradation.md`、`spec/agent-api.md` | 与 W5-1 同时开始 | §4 / §12 命名统一与小数位表；`agg-net-reimb-v1`；`YUNSHU_REIMBURSEMENT_EXCEEDED`；待确认金额口径（D4） |

**角色映射**：`yunshu-fe`、`yunshu-be`、`yunshu-cicd`、`yunshu-qa` 是常驻 Tab；`yunshu-data`、`yunshu-rel`、`yunshu-ux`、`yunshu-sec` 是扩展 Tab（`--preset data-lab | release | product | security`）；`yunshu-arch` 即本轨道。

## 6. 验证记录

环境：macOS arm64，Go 1.27.4，Bun（`web/node_modules` 已安装）。以下命令均在本 worktree 根目录运行，输出为原文摘录。

```text
$ export PATH="/opt/homebrew/bin:$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"
$ (cd web && bun run generate)
  ○ Generating the TypeScript client
  ✓ src/mygo.ts is up to date
$ git diff web/src/            # 空

$ for f in app_bindings.go sync_bindings.go diagnostics.go store_bindings.go; do cmp web/$f app/$f && echo "$f identical"; done
app_bindings.go identical
sync_bindings.go identical
diagnostics.go identical
store_bindings.go identical

$ for m in internal web app cmd/yunshu cmd/yunshu-mcp server; do (cd "$m" && go build ./... && go vet ./... && go test -race ./...); done
internal exit=0  · 193 PASS / 0 FAIL（含 ok yunshu/internal/desktop、ok yunshu/internal/app）
web exit=0       · 22 PASS
app exit=0       · 16 PASS（--- PASS: TestNativeWebBindingNamespaceParity；PARITY_SAME_SQLITE_FILE_OK；DEMO_PARITY_EQUAL mtd=752471）
cmd/yunshu exit=0 · 18 PASS
cmd/yunshu-mcp exit=0 · 20 PASS
server exit=0    · 26 PASS

$ (cd internal && go test -race -count=3 ./desktop/)
ok  	yunshu/internal/desktop	11.736s
$ (cd internal && go test -count=1 -cover ./desktop/)
ok  	yunshu/internal/desktop	0.782s	coverage: 91.1% of statements
$ (cd internal && GOOS=windows go vet ./desktop/ && GOOS=windows go test -c -o /dev/null ./desktop/)   # 通过

$ (cd internal && go doc -all ./app) | diff /tmp/yunshu-split/godoc-before.txt -   # 空：导出 API 逐字节一致（基线取自拆分前）

$ grep -rn 'time\.Now\|time\.Local' --include='*.go' internal/desktop internal/app | grep -v _test.go
internal/app/app.go:120:		clock:       time.Now,       # 唯一一处：白名单内的默认时钟（§4.1）

$ ./tools/gate/run.sh --only go,contracts
[OK] go (20063 ms) 6/6 模块 build+vet+test 通过
[OK] contracts (1579 ms) 7/7 契约通过
gate OK (21646 ms) · .gate/report.json
```

完整门禁（`pr-open.sh … --local` 内部运行的 `tools/gate/run.sh`，含 fe、go、audits、contracts）在提交之后执行，结果写入 `.gate/pr.json`（不入库）。

## 附录 A：索引清单摘要（已核实）

**桌面端**

| 表 | 索引列 | 位置 |
| --- | --- | --- |
| `ledger_entries` | 6 个，见 §3.3 | `internal/store/schema.sql:50-55`，`internal/store/app_schema.go:40-45` 重建 |
| `subscriptions` | `(lifecycle_status)`、`(next_renewal_at)` | `schema.sql:80-81` |
| `audit_events` | `(trace_id)`、`(action)`、`(occurred_at)`，以及 `event_hash`、`(idempotency_key, action)` 两个唯一约束 | |
| `changelog` | `(entity_type, entity_id, seq)`、`(occurred_at)`、`(audit_id)` | `internal/store/app_schema.sql:20-22` |
| `classification_rule` | `(enabled, priority, matcher_type)` | `app_schema.sql:67` |
| `review_queue` | 部分唯一 `(draft_id)` | |
| 工作流表 | 4 个 | `internal/app/confirmation.go:128,148,204,205` |
| `sync_conflicts` | 2 个 | `internal/syncclient/schema.go:75-76` |

**服务端**：10 个，见 `server/migrations/001_init.sql`，`change_log(user_id, seq)` 支撑拉取分页。

**推断为未被查询使用**（grep 级）：`idx_changelog_occurred`、`idx_changelog_audit`、`audit_events_trace`、`audit_events_occurred`、`idx_app_idempotency_created`。W4-2 用查询计划确认后再决定是否删除。
