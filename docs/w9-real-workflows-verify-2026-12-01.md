# W9：真实库克隆上的报销全流程与中文方向 CSV 导入核验（2026-12-01）

- **基线**：`main` @ `4a232a5`（分支 `wt/w9-wal-bench`）。本任务只写文档与 `internal/store/wal_bench_test.go`，未改任何生产代码。
- **结论一句话**：`GreenCloudVPS ¥331.65` 的报销全流程（创建 → 加项 → 提交 → 回款 → 核销）在真实库克隆上全部通过，审计链保持有效；D7（`支出` / `收入` 方向）已修好，但同一条导入链路在**提交**阶段暴露一个**新的真实缺陷**（§3.2，F2）：模板里的 `支付方式` 一类账户列会让 `CommitImport` 报 `CHECK constraint failed: account_id GLOB 'acct_?*'`。

## 1. 隔离方法与零污染证据

| 项       | 做法 / 结果                                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 克隆     | `sqlite3 "$HOME/Library/Application Support/Yunshu/yunshu.db" ".backup /tmp/yunshu-w9-real.db"`，只读源库；克隆为 schema v10，493 条账目、0 张报销单、42 条审计事件。                             |
| 探针位置 | 探针放在 `/tmp/w9probe/probe_test.go`，用 `go test -overlay` 以虚拟文件 `internal/store/zz_w9_probe_test.go` 编译运行，**从未写入 git 工作树**；`W9_REAL_DB` 必须以 `/tmp/` 开头，否则 `t.Skip`。 |
| 实库未变 | 运行结束后实库 `yunshu.db` 的修改时间仍是 `Nov 30 10:09`，`ledger_entries=493`、`reimbursement_claim=0`、`audit_events=42`，与克隆时一致；旁边没有 `-wal` / `-shm` 文件。                         |
| 克隆终态 | `PRAGMA integrity_check` = `ok`，`PRAGMA foreign_key_check` 无输出；`ledger_entries` 500、`audit_events` 70、`reimbursement_claim` 1、`reimbursement_settlement` 1（全部是下文操作的结果）。      |
| 清理     | `/tmp/yunshu-w9-real.db*`、`/tmp/w9probe/`、`/tmp/w9dbg/` 均已删除。                                                                                                                              |

## 2. 报销全流程（`GreenCloudVPS ¥331.65`）

目标账目：`led_req_999845ac1f93`，`GreenCloudVPS`，`33165` 分，`CNY`，`expense`，`confirmed`，业务日 `2026-11-29`，账户 `acct_cmb_card`，分类 `cat_cloud`。

> 任务说明里的方法名是 `AddReimbursementClaimItem` / `SubmitReimbursementClaim` / `SettleReimbursementClaim`；代码里实际是 `AddReimbursementItem` / `TransitionReimbursementClaim(target_status=submitted)` / `RecordReimbursementSettlement`（`internal/app/reimbursement.go`）。

### 2.1 步骤与结果

|   # | 调用                                                                                                                                                    | 结果                                                                                                      |
| --: | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
|   0 | `VerifyAuditChain`                                                                                                                                      | `valid=true`，`count=42`，`head=sha256:ddaccb91…c1975f4`                                                  |
|   1 | `CreateReimbursementClaim`（`GreenCloudVPS 11月报销 (W9 clone)`，CNY）                                                                                  | `status=draft`，`revision=1`，`rc_req_98ed0ebafbf0`                                                       |
|   2 | `AddReimbursementItem`（`claimed_minor=33165`）                                                                                                         | `revision=2`，`claimed_minor=33165`                                                                       |
|  2n | 同一账目再次加项（`claimed_minor=1`）                                                                                                                   | `YUNSHU_REIMBURSEMENT_EXCEEDED`：累计有效申领 33166 分超出原账可报上限 33165 分                           |
|   3 | `TransitionReimbursementClaim`（`submitted`，`submitted_on=2026-11-30`）                                                                                | `status=submitted`，`revision=3`，`remaining_minor=33165`                                                 |
|   4 | `RecordEntry` + `ConfirmEntries`：在**克隆**里新建一条已确认收入 `led_req_94ca4dad94bc`（`income`，33165，`acct_cmb_card`，`公司报销款 GreenCloudVPS`） | `confirmed`                                                                                               |
|  4n | 核销 33166 分                                                                                                                                           | `YUNSHU_REIMBURSEMENT_EXCEEDED`：累计核销 33166 分超出原账可核销上限 33165 分                             |
|  4n | 用支出账目 `led_req_999845ac1f93` 当回款                                                                                                                | `YUNSHU_INVALID_ARGUMENT`：结清回款仅支持 income 或 transfer，当前 direction=expense                      |
|   5 | `RecordReimbursementSettlement`（33165，`settled_on=2026-11-30`）                                                                                       | `status=settled`，`revision=4`，`settled_minor=33165`，`remaining_minor=0`，`rs_req_3ed1b7f20fe7`         |
|  5r | 同一幂等键重放                                                                                                                                          | `idempotent_replay=true`，无新行                                                                          |
|   6 | `VerifyAuditChain`                                                                                                                                      | `valid=true`，`count=48`，`head=sha256:04f706f6…e0d2d1d`（新增 6 条：创建、加项、提交、录入、确认、核销） |

最终快照：`items=1`（`claimed_minor=33165`，币种 CNY，商户 `GreenCloudVPS`），`settlements=1`（`entry_direction=income`），`claimed=settled=33165`，`remaining=0`。

### 2.2 `ComputeReimbursementBasis`（`period=2026-11`，`currency=CNY`）

> **F1（需要知道的真实数据现象，符合 spec，不是缺陷）**：真实库 2026-11 有 1 条已确认的 USD 支出（`9900` = $99.00）。按 `spec/money-and-currency.md §4`，单币种口径遇到其他币种返回 `YUNSHU_CURRENCY_MIXED`，所以**真实库此刻对 2026-11 调用报销口径，gross 与 net 两种都直接报错**：
>
> ```text
> YUNSHU_CURRENCY_MIXED: 账期 2026-11 存在非 CNY 币种账目 USD
> ```
>
> 为了仍然比较两种口径，**只在克隆里**把这条 USD 账目改为 `excluded / not_personal`（`ledger_entries` 的 CHECK 只接受 `duplicate|not_personal|user_excluded|reversed`；审计链不依赖这张表的行，仍然有效）。下表是该反事实条件下的数值，单位分。报销口径的 `ComputeReimbursementBasis` 目前没有 `reporting_currency` 参数，用户只要在某月同时有 CNY 与 USD 已确认账目，这个月就拿不到报销口径。这是 W8 FX 之后的产品缺口（见 §5 建议），不是 W9 引入的。

| 阶段           | basis                | gross_spend | reimbursable | net_personal_spend |  gross_income | settled_income_excluded | net_personal_income | in_transit | active / settled |
| -------------- | -------------------- | ----------: | -----------: | -----------------: | ------------: | ----------------------: | ------------------: | ---------: | ---------------- |
| 流程前         | gross                |   1,018,132 |            0 |          1,018,132 |     3,624,680 |                       0 |           3,624,680 |          0 | 0 / 0            |
| 流程前         | net_of_reimbursement |   1,018,132 |            0 |          1,018,132 |     3,624,680 |                       0 |           3,624,680 |          0 | 0 / 0            |
| 草稿（已加项） | gross                |   1,018,132 |       33,165 |      **1,018,132** |     3,624,680 |                       0 |           3,624,680 |          0 | 1 / 0            |
| 草稿（已加项） | net_of_reimbursement |   1,018,132 |       33,165 |        **984,967** |     3,624,680 |                       0 |           3,624,680 |          0 | 1 / 0            |
| 已提交         | gross                |   1,018,132 |       33,165 |          1,018,132 |     3,624,680 |                       0 |           3,624,680 | **33,165** | 1 / 0            |
| 已提交         | net_of_reimbursement |   1,018,132 |       33,165 |            984,967 |     3,624,680 |                       0 |           3,624,680 | **33,165** | 1 / 0            |
| 已核销         | gross                |   1,018,132 |       33,165 |      **1,018,132** | **3,657,845** |                  33,165 |       **3,657,845** |          0 | 0 / 1            |
| 已核销         | net_of_reimbursement |   1,018,132 |       33,165 |        **984,967** | **3,657,845** |                  33,165 |       **3,624,680** |          0 | 0 / 1            |

读法：

- gross 口径永远不扣报销：支出不变（1,018,132），收入在回款入账后涨 33,165（3,624,680 → 3,657,845）。
- net 口径支出少 33,165（984,967），并把已核销回款从个人收入里剔除，所以回款后个人收入回到原值 3,624,680。两个口径相差的两个数字正好等于 `33165`，且核销后 `in_transit` 归 0。
- `confirmed_expense_count` 全程 50，没有因为报销单改动。

## 3. 微信 / 支付宝 / 招行 CSV：中文方向导入

链路与向导一致：`DetectCSVFormat`（`importsvc.Importer.DetectCSV` 的同一实现）→ `Importer.ConfigureMapping(det.SuggestedMapping)` → `Importer.PreviewCSV(det.CleanedCSV)` → `Importer.CommitImport`。样本是新写的，商户名都带 `W9` 前缀，样本均不在仓库里。

### 3.1 D7 结论：方向已修好，全部通过

| 样本                              | 识别          | 方向映射列 | 草稿（商户 / 方向 / 分 / 状态）                                                                                     | 失败行 |
| --------------------------------- | ------------- | ---------- | ------------------------------------------------------------------------------------------------------------------- | ------ |
| 微信（含 6 行前导说明）           | `wechat` 0.98 | `收/支`    | W9瑞幸咖啡 `expense` 1900 · W9张三 `income` 2000 · W9招商银行(1234) `transfer` 10000（`/` 中性行） · 全部 `pending` | 0      |
| 支付宝（含前导说明与 `不计收支`） | `alipay` 0.98 | `收/支`    | W9星巴克 `expense` 3200 · W9王五 `income` 300000 · W9花呗 `transfer` 100000（`不计收支`） · 全部 `pending`          | 0      |
| 招行带中文方向列                  | `cmb` 0.95    | `交易类型` | W9快捷支付 `expense` 8800 · W9转入 `income` 6600 · 全部 `pending`                                                   | 0      |

`YUNSHU_INVALID_MAPPING`（D7 原报错）没有在任何方向值上复现。这部分与既有回归 `TestCSVChineseDirection`（`internal/importsvc/csv_direction_test.go`）一致。

### 3.2 F2（真实缺陷，需要修）：带账户列的模板在 `CommitImport` 失败

| 样本                                                                    | 预览             | `CommitImport` 结果                                                                                                                                |
| ----------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 微信                                                                    | 3 条草稿，0 失败 | **失败**：`YUNSHU_IMPORT_RETRYABLE: commit CSV preview: constraint failed: CHECK constraint failed: account_id GLOB 'acct_?*' (275)`，`imported=0` |
| 支付宝                                                                  | 3 条草稿，0 失败 | **同上**                                                                                                                                           |
| 招行信用卡（`交易日,记账日,交易摘要,人民币金额,卡号末四位,交易地金额`） | 2 条草稿，0 失败 | **同上**                                                                                                                                           |
| 招行借记卡（无账户列）                                                  | 2 条草稿，0 失败 | 成功：`imported=2 pending=2`；再提交一次 `imported=0 duplicates=2`                                                                                 |
| 招行带中文方向列（无账户列）                                            | 2 条草稿，0 失败 | 成功：`imported=2 pending=2`；再提交一次 `imported=0 duplicates=2`                                                                                 |

**与数据无关，可在全新库复现**（`store.OpenStore(t.TempDir()+"/fresh.db")`）：

```go
det := importsvc.DetectCSVFormat(wechat)           // wechat 样本：支付方式列值 "零钱"，"/"
imp := importsvc.NewImporter(s)
imp.ConfigureMapping(det.SuggestedMapping)         // Account = "支付方式"
p, _ := imp.PreviewCSV(det.CleanedCSV)             // 草稿 account_id = "零钱" / "/"
_, err := imp.CommitImport(p)                      // YUNSHU_IMPORT_RETRYABLE ... account_id GLOB 'acct_?*'
```

把 `mapping.Account` 清空后同一批数据 `imported=2`。

**根因**（文件:行）：

1. `internal/store/import.go:274`：`invalidAccount := !legacy && account != "" && !strings.HasPrefix(account, "acct_")`。`legacy=true` 时原始标签 `零钱` 直接成为 `AccountID`，不会像严格路径那样回落到 `defaultCSVAccount`（`internal/store/normalize.go:5`）。
2. `legacy=true` 的入口：`internal/store/job.go:417-423`（`previewCSV` 调用 `beginJob(..., true)` 与 `parse(..., true)`），被 `internal/importsvc/legacy.go:42`（向导 / `Importer.PreviewCSV`）、`app/import_csv.go:17`（桌面端 `PreviewCSVFile`）、`web/main.go:152`（`import-csv` 命令）使用。
3. 提交时 `internal/store/import.go:503` 的 `INSERT INTO ledger_accounts` 违反 `internal/store/schema_v3.sql:18` 的 `CHECK (account_id GLOB 'acct_?*')`，整批回滚，返回可重试错误，用户重试永远失败。

**严格路径无此问题**：`store.Importer.BeginJob` → `Parse` → `Commit`（`legacy=false`）对同一微信样本给出 `account_id=acct_csv_cny_<hash>`、`pending_reason=invalid_mapping`，`imported=2 pending=2`。

**为什么现有测试没抓到**：`TestCSVChineseDirection` 只做 detect + preview，没有 `CommitImport`；D7 修复前微信 / 支付宝行在方向这一步就失败了，这个账户问题被挡在后面。

**建议修复（不在本任务范围内）**：legacy 路径在 `import.go:274` 与严格路径一致，非 `acct_` 前缀一律回落 `defaultCSVAccount`（保留 `invalid_mapping` 的待确认原因只在严格路径要求）；补一个对微信 / 支付宝 / 招行信用卡样本做 `CommitImport` 的回归，并断言 `ledger_accounts` 新行以 `acct_` 开头。

### 3.3 F3（产品语义，按设计，建议在评审时明确）：招行带符号金额的方向

没有方向列的银行模板按金额符号决定方向（`spec/money-and-currency.md §6 #1`：负数只转 `refund`；已有测试 `bank templates` 钉住了这个行为），全部 `pending` 等待人工确认：

| 招行样本 | 原始                                  | 草稿             |
| -------- | ------------------------------------- | ---------------- |
| 借记卡   | `-1,234.50`（京东快捷支付，资金流出） | `refund` 123450  |
| 借记卡   | `3000.00`（工资代发，资金流入）       | `expense` 300000 |

招行借记卡常见导出里流出为负，所以这类对账单会被**整体反向**起草（信用卡样本只用来验证提交机制，其符号是假设的，没有拿它下结论）。这些草稿都不会自动确认，也不影响账本金额合计，但待确认队列里每一行都要手工改方向。这不是 D7 复现，也没有违反既有 spec，只是实际银行导出与 spec 的符号假设相反；是否为招行模板加“金额符号反向”的来源规则，建议在导入评审时决定。

## 4. 验证命令

```bash
# 探针（临时，用后即删；不在 git 里）
W9_REAL_DB=/tmp/yunshu-w9-real.db go test -vet=off -overlay /tmp/w9probe/overlay.json ./store -run 'TestW9Reimbursement|TestW9CSV' -v -count=1
```

- `TestW9Reimbursement`：PASS（0.02 s）。
- `TestW9CSV` 的 5 个子用例：PASS；其中微信 / 支付宝 / 招行信用卡的 `COMMIT` 行记录了 F2 的错误。
- `TestW9CSVFreshLegacyRepro`：全新库复现 F2，并证实清空 `Account` 映射后成功。
- `TestW9CSVStrictPath`：严格路径提交成功。

## 5. 给协调者的待办

| 优先级 | 项                                        | 动作                                                                                                                                                            |
| ------ | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1     | F2：legacy CSV 提交在带账户列模板上必失败 | 起一个修复任务（`internal/store/import.go:274` + `CommitImport` 回归测试，覆盖微信 / 支付宝 / 招行信用卡）                                                      |
| P2     | F1：多币种月份拿不到报销口径              | 给 `ReimbursementBasisQuery` 增加 `reporting_currency`（沿用 W8 FX 快照与 `fx_missing` / `fx_stale` 警告），或在 UI 明确提示“该月含 USD，请先换算 / 单币种查看” |
| P2     | F3：招行符号方向                          | 评审是否加来源规则；在此之前向导需提示“方向请在待确认队列核对”                                                                                                  |
