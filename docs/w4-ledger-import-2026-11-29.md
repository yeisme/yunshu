# W4-3：PendingItem.Direction（RFC-5.2a）、预算可支配守卫（D2）、中文 CSV 方向（D7）（2026-11-29）

- **Task ID**：`T-yunshu-w4-ledger-import`
- **分支**：`wt/be-pending-direction`
- **写域（严格）**：`internal/model/model.go`、`internal/ledger/`、`internal/store/import.go`、`internal/store/import_test.go`、`internal/importsvc/`、`web/src/mygo.ts`、`web/src/lib/today-pending.ts`、`web/src/lib/today-pending.test.ts`、本文
- **依据**：`docs/architecture-product-roadmap-claude-2026-11-29.md` §2 RFC-5.2(a)、§3.5（D2、D7）、§5 W4-3；`docs/fe-craft-design-claude-2026-11-28.md` §6

## 0. 结论

| 项 | 结果 |
| --- | --- |
| RFC-5.2(a) | `model.PendingItem` 新增 `Direction`（`json:"direction,omitempty"`），`Dataset.PendingQueue()` 填 `e.Direction`。`web/src/mygo.ts` 只多 `direction?: string;` 一行。前端合并改为「Go 给的方向优先，缺失才向账目列表借」。 |
| D2 | 可支配额 ≤ 0 时 `Budget` 返回 `unavailable`、`ratio: null`，不再产生 ±Inf / NaN，`encoding/json` 不再失败。 |
| D7 | 路线图里是「推断」，本轮先用测试**证实**：真实形状的微信 / 支付宝账单经 `DetectCSV → ConfigureMapping → PreviewCSV` 全部 0 条草稿，每一行都是 `YUNSHU_INVALID_MAPPING`（字段 `direction`）。新增唯一的方向规范化函数后两类账单正常出草稿，符号规则（spec §2）不变。 |
| 门禁 | 见 §4：任务卡验证命令全部通过；`pr-open.sh --local` 生成 `.gate/pr.json`，`gate.ok: true`。 |

新测试（均先红后绿，红态输出见 §4.1）：`TestPendingQueueDirection`、`TestBudgetZeroDisposable`（`internal/ledger`），`TestCSVChineseDirectionMatrix`（`internal/store`），`TestCSVChineseDirection`（`internal/importsvc`），以及 `web/src/lib/today-pending.test.ts` 新增 4 条。

## 1. RFC-5.2(a)：`PendingItem.Direction`

### 1.1 Go

- `internal/model/model.go`：`PendingItem` 在 `Currency` 之后加 `Direction string \`json:"direction,omitempty"\``。字段顺序与 `LedgerEntry` / `EntryRow` 一致（金额、币种、方向）。
- `internal/ledger/ledger.go`：`PendingQueue()` 构造 `PendingItem` 时填 `Direction: e.Direction`。`Today()`（`TodayScreen`）、`todayEnvelope()`（`TodayPayloadFromLegacy` → `PendingPayload.items`）、`Workspace.PersonalBrief().today` 都复用这一份 items，无需另改。
- `web/*.go`、`app/*.go` 不用改：两个壳的 `PendingQueue` / `TodayScreen` 都是 `model` 类型的别名。
- **与路线图文字的差异**：路线图 RFC-5.2a 写的是 `json:"direction"`、`direction: string;`。本卡明确要求 `omitempty` / `direction?: string;`，按本卡执行。可选类型如实描述了旧快照（`web/src/lib/go-snapshot.json`）里没有该字段的情况，前端因此必须处理缺失。Go 侧每条真实账目都有方向，所以线上 JSON 实际总会带这个键。
- **D4 刻意不动**：`q.AmountMinor += e.AmountMinor` 仍不分方向、不分币种相加。`TestPendingQueueDirection` 把这个现状钉住（注释指向 D4），Wave 5 先在 `spec/aggregation.md` §8 定口径，再有意识地改这条断言。另有 `web/contract_aggregation_vectors_test.go` 的 V052 向量（`PendingQueue().AmountMinor == 100499`）在本轮验证中照常通过。

`TestPendingQueueDirection` 覆盖：expense / income / refund / transfer 四种待确认行各自带对的方向；confirmed、excluded 行不进队列；`Today()` 与 `todayEnvelope()` 的 items 与 `PendingQueue()` 完全一致；编码后四种方向都在 JSON 里，空方向时键被省略。

### 1.2 codegen

```text
$ (cd web && bun run generate) && git diff web/src/mygo.ts
@@ -1270,6 +1270,7 @@ export interface PendingItem {
   merchant_name: string | null;
   amount_minor: number;
   currency: string;
+  direction?: string;
   pending_reason: string;
 }
```

字段上的 Go 注释没有进 JSDoc：`internal/model` 没有绑定方法，mygo 不会读它的类型文档（`LedgerEntry.direction` 早有同样的注释，也没有 JSDoc）。

### 1.3 前端 `web/src/lib/today-pending.ts`

运行时有两种队列项：

| 运行环境 | Today 读到的 `pending.items` | 有没有 `direction` |
| --- | --- | --- |
| 真实应用（MyGo） | `LedgerEnvelope.Today` → `ContractToday` → `contractPending()` 的 `EntryRow` | 有（一直有） |
| 浏览器预览 / 截图 / CDP 审计 | `mygo-preview.ts` 用 `go-snapshot.json` 里旧的 `Ledger.Today` 拼出的 `PendingItem` | 旧快照里没有 |

合并规则只改方向的取值，其余逻辑不变：

- `direction = item.direction || row.direction`：Go 给了非空方向就用它；为空或缺失（旧快照）才借账目列表里同一条记录的方向。
- 没有匹配行时仍原样保留，不臆造方向；分类（图标用）仍从匹配行补齐；匹配行已不是 pending 时仍移出队列并扣减计数；本会话新建的待确认项仍补到队首。

当前提交的快照没有 `direction`，所以预览和 CDP 审计走的仍是回退路径，表现与改动前一致。真实应用里两边方向本来就一致，只有两次请求之间的短暂窗口可能不同。

新增测试（只用 `.toBe()` / `.toEqual()`）：Go 方向优先且分类仍补齐；账目列表未加载时原样返回、方向不丢；旧快照缺方向或为空串时逐条回退（新旧混排）；带方向的项在本会话被确认后照常移出。`goItem` 改为构造带类型的 `PendingItem`，生成类型里的 `direction?` 因此受 `tsc` 检查。

## 2. D2：可支配额非正时的预算守卫

- **问题**：`disposable := *d.incomeMinor - d.debtServiceMinor` 之后直接 `float64(spent) / float64(disposable)`。可支配额为 0 时得到 +Inf（有支出）、NaN（无支出）或 -Inf（净退款），`json.Marshal` 报 `unsupported value`，整个 `TodayScreen` / 旧 Today 信封 / `PersonalBrief` 都编码失败；为负时比值符号反转，读起来像「花得少」。
- **可达性**：`incomeMinor` 是包内字段，只有 `Demo()` 设置；真实库走 `NewSnapshot()`，这个值为 nil，所以当前发版数据集碰不到。这是潜伏缺陷，一旦接入真实收入口径就会触发。测试用 Demo 把月供调到等于收入，从头到尾复现。
- **修复**（`internal/ledger/ledger.go`）：`disposable <= 0` 时返回 `State: "unavailable"`、`DisposableMinor: &disposable`、`SpentMinor: &spent`、`Ratio: nil`、`Basis: d.incomeBasis`、`UnavailableCause: "工资入账扣除月供后可支配额为零或负数，算不出支出占比"`。依据 spec/money-and-currency.md §3（除数为 0 返回 null）和 §5（除零 → `ratio=null`）。
- `SpentMinor` 在这条不可用路径上也保留：支出是已知的观测值，按 `model` 的约定「null 表示未知，从不表示 0」，不应抹成 null。原有「没有工资类入账」路径不变（测试同样覆盖）。
- 文案沿用现有措辞：「工资入账」「月供」「可支配额」「算不出」。
- 可支配额 > 0 时结果与原来逐位相同（`ratio = spent / disposable`，必为有限值）。

`TestBudgetZeroDisposable`：可支配额为 0（三种支出符号）、为负、为正共 5 个子用例，每个都断言字段和 `json.Marshal` 成功，不可用时断言 `"ratio":null`；外加缺收入口径路径不变、Demo 端到端 `json.Marshal(d.Today())` 与 `json.Marshal(d.todayEnvelope())` 成功。

## 3. D7：微信 / 支付宝中文方向

### 3.1 根因（已证实）

1. `DetectCSVFormat` 识别出 `wechat` / `alipay` 模板后，把 `SuggestedMapping.Direction` 指向 `收/支` 列（`internal/importsvc/csv_detect.go` 的 wechat / alipay 分支）。
2. 导入向导（`ImportWizardDialog.tsx` → `import-preview.ts`）把建议映射交给 `Importer.ConfigureMapping`，再对 `cleaned_csv` 调 `PreviewCSV`。`CleanedCSV` 只切掉前导说明行，不改单元格。
3. `draftCSV` 原来对方向只做 `strings.ToLower`，对中文是空操作，再要求必须是四个英文值之一。结果 `支出` / `收入` / `不计收支` / `/` 每一行都报 `YUNSHU_INVALID_MAPPING`（`direction`），一张微信或支付宝账单一条草稿都出不来。

为什么一直没暴露：浏览器预览的镜像引擎 `web/src/lib/import-preview.ts` 的 `normalizeDirection` 早已接受 `支出 / 消费 / 收入 / 入账 / 退款 / 转账 / 不计收支`，截图和 `dev:web` 都是好的，只有真实 Go 路径坏。

### 3.2 修复

`internal/store/import.go` 新增唯一的规范化函数 `normalizeCSVDirection`，`draftCSV` 改为调用它（第三方来源的方向文本只在这里进入系统；MCP、手工录入、草稿校验接收的都是规范枚举，不需要它）：

| 单元格（NFKC + trim + 小写后精确匹配） | 方向 | 依据 |
| --- | --- | --- |
| 空 | 由符号推断（原规则） | spec/import-pipeline.md §3：缺失时「来源规则或 expense」 |
| `expense`、`支出`、`消费` | expense | 微信、支付宝 `收/支` |
| `income`、`收入`、`入账` | income | 微信、支付宝 `收/支` |
| `refund`、`退款` | refund | |
| `transfer`、`转账`、`不计收支`、`中性交易`、`/` | transfer | 支付宝中性行写 `不计收支`；微信中性行（充值 / 提现 / 理财通 / 零钱通 / 信用卡还款，汇总里叫「中性交易」）在 `收/支` 写 `/`。资金在本人账户之间移动，既不是支出也不是收入（spec/money-and-currency.md §2 转账行） |
| 其他任何值 | 整行失败 `YUNSHU_INVALID_MAPPING`（`direction`） | 不猜：`其他`、`支出/收入`、`支付成功` 等 |

Go 接受的集合包含前端镜像的全部值，所以浏览器预览能过的方向，真实应用一定也能过。之后的规则一行没改：明确方向与负号冲突 → `source_conflict`，即使来源标了 confirmed 也不确认；明确 `退款` + 负号 → 正额退款；无方向 + 负号 → 只起草为 refund 并保持待确认（strict 任务里是 `amount_inferred`）。失败码、字段和优先级（金额错误先于方向错误，方向错误先于币种错误）不变。

### 3.3 测试

- `TestCSVChineseDirectionMatrix`（store）：一份 22 行 CSV 同时走旧适配器 `PreviewCSV` 和 strict `BeginJob + Parse`，逐行断言方向、金额、状态、`pending_reason`，失败行断言 `code = YUNSHU_INVALID_MAPPING`、`field = direction`。覆盖上表所有标签、全角 `／` 与全角空格、大写英文、与 confirmed 的组合、四种符号冲突 / 不冲突、空方向正负两种，以及三种未知标签。
- `TestCSVChineseDirection`（importsvc，端到端）：
  - **微信**：16 行前导说明、`¥` 金额、交易单号带尾随 `\t`。6 行分别得到 expense / income / transfer（`/` 零钱提现）/ expense（转账给好友，来源记「支出」）/ income（美团退款，来源记「收入」）/ expense，全部 pending。`SuggestPairs` 把两条美团 ¥30 识别为 `refund_pair`。
  - **支付宝**：新版「电子客户回单」前导、表头带尾随逗号（13 列）。得到 expense / income / transfer（花呗还款）/ transfer（退款，来源记「不计收支」），全部 pending。
  - **银行模板（回归护栏）**：工行分列收支、工行单列带符号金额（只起草为 refund、保持 pending）、建行、中行都没有方向列，方向由符号决定。改动前后都通过。

### 3.4 已知语义（按来源原样，复核时处理）

- 微信把退款记成 `收入`，所以起草为 income。同商户同额的一出一进会被 `SuggestPairs` 标成 `refund_pair`，在复核里提示。
- 支付宝把退款记成 `不计收支`，所以起草为 transfer，不抵减支出，由复核改成 refund。
- 以上都是待确认草稿，不进已确认合计。要按 `交易分类=退款` / `交易状态=退款成功` 自动识别退款，需要一条明确的来源规则，属于产品决定，本卡不做。

## 4. 验证记录

macOS arm64，Go 1.27.4、Bun 1.4.5、Node.js 26.13.1。

### 4.1 先红（修复前，测试已就位）

```text
--- FAIL: TestPendingQueueDirection
    pending queue directions = map[p_expense: p_income: p_refund: p_transfer:] (count 4), want map[p_expense:expense …]
--- FAIL: TestBudgetZeroDisposable/zero_disposable,_spend_would_be_+Inf      (State:observed，Ratio 为 +Inf)
--- FAIL: TestBudgetZeroDisposable/zero_disposable,_no_spend_would_be_NaN
--- FAIL: TestBudgetZeroDisposable/zero_disposable,_net_refund_would_be_-Inf
--- FAIL: TestBudgetZeroDisposable/negative_disposable_would_invert_the_ratio
    demo budget = {State:observed …}
--- FAIL: TestCSVChineseDirectionMatrix
    legacy "支出" 19.00: got draft=false … failure={… Code:YUNSHU_INVALID_MAPPING Field:direction Message:invalid direction …}
    legacy: drafts=3 failures=19
    strict: drafts=3 failures=19
--- FAIL: TestCSVChineseDirection/wechat   drafts = [] failures = 6 × {Code:YUNSHU_INVALID_MAPPING Field:direction}
--- FAIL: TestCSVChineseDirection/alipay   drafts = [] failures = 4 × {Code:YUNSHU_INVALID_MAPPING Field:direction}
--- PASS: TestCSVChineseDirection/bank_templates   （回归护栏，改动前后都应通过）
bun test src/lib/today-pending.test.ts
(fail) Go 已给方向：以 Go 为准…          Expected: "income"  Received: "expense"
(fail) 旧快照缺方向（或为空串）：逐条回退…  Expected: ["refund", …]  Received: ["expense", …]
 9 pass / 2 fail
```

### 4.2 后绿

```text
--- PASS: TestPendingQueueDirection
    PENDING_DIRECTION_OK {"entry_id":"older",…,"currency":"","pending_reason":""}   ← 空方向时省略键
--- PASS: TestBudgetZeroDisposable（5 个子用例）
    {"state":"unavailable","disposable_minor":0,"spent_minor":523400,"ratio":null,"basis":"测试口径","unavailable_cause":"工资入账扣除月供后可支配额为零或负数，算不出支出占比"}
    {"state":"unavailable","disposable_minor":-31079,"spent_minor":523400,"ratio":null,…}
    {"state":"observed","disposable_minor":2268921,"spent_minor":523400,"ratio":0.23068233755163797,…}
--- PASS: TestCSVChineseDirectionMatrix
    CSV_DIRECTION_MATRIX cases=22 legacy_drafts=19 strict_drafts=19
--- PASS: TestCSVChineseDirection（wechat / alipay / bank_templates）
bun test src/lib/today-pending.test.ts → 11 pass / 0 fail
```

### 4.3 任务卡验证命令

按任务卡原样执行（`-count=1`，每步记录退出码），全部退出 0：

```text
$ (cd internal && go build ./... && go vet ./... && go test -race ./model/ ./ledger/ ./store/ ./importsvc/)
ok  	yunshu/internal/model	1.344s
ok  	yunshu/internal/ledger	1.636s
ok  	yunshu/internal/store	21.450s
ok  	yunshu/internal/importsvc	2.106s
$ for m in web app cmd/yunshu cmd/yunshu-mcp server; do (cd "$m" && go build ./... && go vet ./... && go test -race ./...); done
ok  	yunshu	7.581s                                   # web（含 V051/V052 聚合向量、Envelope 平价）
ok  	yunshu/internal/syncclient/e2e	13.048s
ok  	yunshu/app	7.854s                               # 含 native ↔ web 绑定平价
ok  	yunshu/app/pages	1.900s
ok  	yunshu/cmd/yunshu	5.718s
ok  	yunshu/cmd/yunshu-mcp	8.678s
ok  	yunshu/server/cmd/yunshud	13.107s
ok  	yunshu/server/internal/auth	66.731s
ok  	yunshu/server/internal/httpmw	2.391s
ok  	yunshu/server/internal/store	2.939s
ok  	yunshu/server/internal/sync	65.422s
$ (cd web && bun run generate && bun run typecheck && bun test && bun run build:web)
  ✓ src/mygo.ts is up to date
$ tsc --noEmit
 125 pass
 0 fail
Ran 125 tests across 14 files.
✓ 3375 modules transformed.
✓ built in 394ms
$ ./tools/gate/run.sh --only go,fe,contracts
[OK] go (20578 ms) 6/6 模块 build+vet+test 通过
[OK] fe (5413 ms) typecheck 通过，test 通过，build:web 通过
[OK] contracts (1635 ms) 7/7 契约通过
gate OK (22218 ms) · .gate/report.json
```

另外单独跑过：`node tools/gate/contracts/timezone.mjs` → `[OK] timezone`，`node tools/gate/contracts/money.mjs` → `[OK] money`；`gofmt -l` 对本卡触及的四个 Go 包为空（`internal/app/domain_queries.go`、`internal/app/goal.go` 仍有输出，是既有的 D8，归 W4-9）。

完整门禁（含 5 个 CDP 审计）由收尾的 `./tools/gate/pr-open.sh … --local` 运行，结果写入 `.gate/pr.json`。

## 5. 新发现与后续（本卡未改）

1. **建行 / 中行模板的币种（新发现，与 D7 同类）**：两个模板把 `Currency` 映射到 `币别` / `币种` 列，值是 `人民币`。`draftCSV` 只接受 ISO 4217 代码，所以按建议映射导入时**每一行**都报 `YUNSHU_INVALID_MAPPING`（`currency`）；用户只能在映射步骤取消币种列。`TestCSVChineseDirection/bank_templates` 把这个现状写成断言（并说明失败字段从不是 `direction`），修复时改这条断言即可。没有在本卡修：中文币种名到 ISO 代码的对照表属于 spec/money-and-currency.md §1、§5（「显式规范化」）的口径，应先由规格侧（W5-7）定表，再改 `draftCSV`。
2. **预览镜像与 Go 的对齐（`yunshu-fe`）**：`import-preview.ts` 的 `normalizeDirection` 还不认 `中性交易` 和 `/`，浏览器预览会把微信中性行报成失败，而真实应用现在能导入。下一张前端卡应照 §3.2 的表补齐。
3. **重新生成预览快照（`yunshu-fe`）**：`bun run snapshot` 重新生成 `web/src/lib/go-snapshot.json` 之后，预览里的 `PendingItem` 才会带 `direction`。那时 `mergePendingQueue` 可以按路线图退化成纯计数对齐。需要注意：预览会话里若改了某条待确认账目的方向，Go 方向优先会让 Today 队列显示快照里的旧方向，到时要决定会话内覆盖是否优先。
4. **预算空态文案（`yunshu-fe`）**：`EchartsPanels.tsx` 的不可用空态标题固定为「缺少收入口径，算不出占比」，`unavailable_cause` 只显示在副文案。可支配额非正时标题不准确，可改为优先显示 `unavailable_cause`。
5. **旧 CSV 适配器的账户值**：微信模板把 `Account` 映射到 `支付方式`。旧路径（`legacy=true`）保留原值，`零钱`、`/`、`招商银行(1234)` 会直接成为 `account_id`；strict 路径会改用默认账户并标 `invalid_mapping`。这是原有行为，与方向无关。
6. **银行带符号金额**：没有方向列的银行导出里，负数通常表示借记（支出），现规则只能把它起草成 refund（待确认，不会被确认）。按 spec §2「来源规则明确规定」的思路，需要按模板声明符号含义。
7. **D4**：待确认金额跨方向、跨币种相加，按路线图留在 Wave 5。
8. **时区契约**：本卡没有新增 `time.Now` / `time.Local`（`node tools/gate/contracts/timezone.mjs` → `[OK] timezone`）。`internal/importsvc/legacy.go` 里两处已在白名单的 `time.Now`（`recordAudit`、`randomToken`）未触碰；去掉它们需要给旧 Importer 注入时钟，`internal/` 其余白名单项也都在本卡写域之外。
