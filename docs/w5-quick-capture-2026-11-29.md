# Wave 5 RFC-3: 确定性离线自然语言快记引擎（`W5-3`）

- 分支：`wt/data-quick-capture`
- 作用域：`internal/importsvc/quickcapture.go`、`internal/importsvc/quickcapture_test.go`、`internal/importsvc/testdata/quickcapture/`、`docs/w5-quick-capture-2026-11-29.md`

## 1. 实现摘要

- **纯确定性离线解析器**（[`internal/importsvc/quickcapture.go`](file:///Users/yeshugen/workspace/yunshu/internal/importsvc/quickcapture.go)）：
  - 零网络调用、零 LLM、零浮点运算、零 `time.Now()` / `time.Local`；全部日期运算基于注入的 `asOf.In(model.Shanghai)`。
  - 先经 `norm.NFKC` 规范化全角数字/符号（如 `１８．５` -> `18.5`、`￥` -> `¥`），按空白及 `,` / `，` / `、` 切分并精确计算 `QuickCaptureToken.Start` / `End` rune 偏移。
  - **日期槽**：支持 `今天` / `昨天` / `前天` / `大前天`、`周X` / `星期X` / `礼拜X`（不晚于今天的最近一天）、`上周X`（含 `上周日`/`上周天`）、`N号`/`N日`、`M月N日`、`YYYY-MM-DD`、`YYYY/MM/DD`；未来日期严格拒绝并返回 `YUNSHU_INVALID_ARGUMENT`。纯日期输入统一生成 `<BusinessDate>T12:00:00.000+08:00` 与 `warnings: ["time_inferred=day"]`。
  - **金额槽**：要求有且仅有 1 个金额 token；支持 `¥`/`￥`/`$` 前缀、`元`/`块` 后缀及 `N块M` 口语；使用 `strconv.ParseInt` 整数缩放与上界校验，超出小数位返 `YUNSHU_AMOUNT_PRECISION`，int64 溢出返 `YUNSHU_AMOUNT_OVERFLOW`，负数返 `YUNSHU_INVALID_ARGUMENT`。
  - **方向与币种**：默认 `expense`；支持 `income`（`收入`/`工资`/`奖金`）、`refund`（`退款`）、`transfer`（`转账`/`还信用卡`/`还款`）；支持显式 ISO 币种（含 `JPY`/`KRW` 零小数位）与 `$`（`USD`），不执行隐式汇率换算。
  - **商户、分类规则与备注**：首剩余 token 经别名归一作为商户名；复用 `store.MatchClassificationRule(rules, merchant, "quick_capture")`，冲突时保持 `CategoryID`/`RuleID` 为空并附加 `"rule_conflict"`；无规则命中时按剩余 token 唯一匹配分类名；其余 token 保留在 `Note`。

## 2. 黄金向量与测试覆盖

- [`internal/importsvc/testdata/quickcapture/`](file:///Users/yeshugen/workspace/yunshu/internal/importsvc/testdata/quickcapture/) 收录 10 条 RFC-3 黄金向量（`01-yesterday.json` ~ `10-two-amounts.json`）。
- [`internal/importsvc/quickcapture_test.go`](file:///Users/yeshugen/workspace/yunshu/internal/importsvc/quickcapture_test.go) 覆盖：
  - `TestQuickCaptureGoldenVectors`（10/10 子测试）
  - `TestQuickCaptureRulesConflictAndCategoryFallback`（规则唯一命中、冲突降级与精确分类回退）
  - `TestQuickCaptureValidationAndRuneOffsets`（溢出、三位小数精度、缺失、空串、负数及 rune 起止偏移与 `OccurredAt` 验证）
  - `TestQuickCaptureDateAndCurrencyEdges`（`周五`、`上周五`、`上周日`、`N号`、`M月N日`、`YYYY/MM/DD`、`￥18.5`、`USD`、`$20`、`JPY`、未来日期拒收）
  - `TestQuickCaptureNoPanicOnArbitraryUTF8` 与 `FuzzQuickCapture`（20s 模糊测试）

## 3. 实测验证输出

```text
$ (cd internal && go build ./... && go vet ./... && GOOS=windows go vet ./importsvc/... && go test -race -v ./importsvc/ -run TestQuickCapture)
=== RUN   TestQuickCaptureGoldenVectors (0.00s) ... PASS (10/10)
=== RUN   TestQuickCaptureRulesConflictAndCategoryFallback ... PASS
=== RUN   TestQuickCaptureValidationAndRuneOffsets ... PASS (5/5)
=== RUN   TestQuickCaptureDateAndCurrencyEdges ... PASS (11/11)
=== RUN   TestQuickCaptureNoPanicOnArbitraryUTF8 ... PASS
PASS
ok  	yunshu/internal/importsvc	1.553s

$ (cd internal && go test ./importsvc/ -run '^$' -fuzz FuzzQuickCapture -fuzztime 20s)
fuzz: elapsed: 21s, execs: 1170368 (0/sec), new interesting: 110 (total: 291)
PASS
ok  	yunshu/internal/importsvc	21.551s
```
