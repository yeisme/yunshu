# 9 路由 CDP 覆盖（`categories`）与持久化归类规则工作台 E2E 审计报告

- **任务 ID**: `T-yunshu-qa-categories-rules-cdp`
- **日期**: 2026-11-28
- **Worktree / 分支**: `/Users/yeshugen/workspace/wt-qa-categories-rules-cdp` (`wt/qa-categories-rules-cdp`)
- **基线提交**: `66c1267` (`Merge wt/gate-wire-m4`)
- **写域声明**: 严格仅修改/新增 `web/tools/`（`a11y-audit.mjs`、`layout-audit.mjs`、`m4-interaction-audit.mjs`）与 `docs/qa-categories-rules-cdp-2026-11-28.md`，未改动 `web/src/` 及其他任何路径（`.gate/pr.json` 由 `tools/gate/pr-open.sh --local` 生成）。

---

## 1. 新增覆盖范围摘要

### 1.1 `a11y-audit.mjs` 与 `layout-audit.mjs` 扩展至全部 9 个路由
- 在 [`web/tools/a11y-audit.mjs`](file:///Users/yeshugen/workspace/wt-qa-categories-rules-cdp/web/tools/a11y-audit.mjs) 与 [`web/tools/layout-audit.mjs`](file:///Users/yeshugen/workspace/wt-qa-categories-rules-cdp/web/tools/layout-audit.mjs) 的 `ROUTES` 中新增 `["categories", "分类"]`（位于 `["ledger", "账本"]` 之后），与前端全部 9 个路由（`today`、`ledger`、`categories`、`goals`、`ventures`、`balance`、`shock`、`subs`、`settings`）对齐。
- 将两个脚本顶部注释中的 `8 个路由` 更新为 `9 个路由`，并将 `web/tools/a11y-audit.mjs` 的成功输出标识由 `ALL_8_ROUTES_PASS` 更新为 `ALL_9_ROUTES_PASS`。
- 实测 `categories` 路由在浅色与深色模式下无障碍与布局指标全部一次通过（`h1Count=1`、`nestedButtons=0`、`svgsWithoutHidden=0`、`hardcodedColors=0`、`outlineNone=0`、`horizontalOverflow=0`、`cards=8`、`cardPads=24px`、`secGaps=16`、`btnH=24,32`、`nest=0`、`walls=0`），未在 `web/src/pages/Categories.tsx` 中发现缺陷。

### 1.2 `m4-interaction-audit.mjs` 新增用例 7（持久化归类规则工作台）
- 在 [`web/tools/m4-interaction-audit.mjs`](file:///Users/yeshugen/workspace/wt-qa-categories-rules-cdp/web/tools/m4-interaction-audit.mjs) 中新增 **用例 7：持久化归类规则工作台**（原运行时控制台与异常检查顺延为 **用例 8**，总断言计数更新为 `8/8`）：
  1. 导航至 `/#/categories`，等待 `[data-testid="categories-page"]` 与 `[data-testid="categories-tab-rules"]`，点击切换至「归类与规则」分区并等待 `[data-testid="persisted-rules-workbench"]` 与 `[data-testid="rules-create-btn"]` 就绪。
  2. 点击 `[data-testid="rules-create-btn"]`，等待 `[data-testid="rule-create-dialog"]` 打开。
  3. **空值负向校验**：在 `[data-testid="rule-matcher-value-input"]` 为空时点击 `[data-testid="rule-form-submit"]`，验证 `[data-testid="rule-matcher-value-error"]` 渲染且弹窗保持打开不关闭。
  4. **试跑影响预览校验**：确认 `[data-testid="rule-category-select"]` 已选中有效分类，通过 CDP `Input.insertText` 向 `[data-testid="rule-matcher-value-input"]` 输入 `"星巴克"`，点击 `[data-testid="rule-preview-btn"]`，验证 `[data-testid="rule-preview-matched"]` 更新为 `"11 笔"` 且无 `[data-testid="rule-preview-error"]`、无 `console.error` 或未捕获异常。
  5. **干净关闭**：发送 `Escape` 键，验证 `[data-testid="rule-create-dialog"]` 彻底消失。

---

## 2. 完整验证命令与实测输出

执行目录：`/Users/yeshugen/workspace/wt-qa-categories-rules-cdp/web`

### 2.1 无障碍审计（浅色 & 深色：`node tools/a11y-audit.mjs && node tools/a11y-audit.mjs --dark`）— 退出码 `0`

```text
A11Y AUDIT (light) @ http://127.0.0.1:62063
route      h1Count nestedButtons svgsWithoutHidden hardcodedColors outlineNone horizontalOverflow status
today            1             0                 0               0           0                  0 PASS
ledger           1             0                 0               0           0                  0 PASS
categories       1             0                 0               0           0                  0 PASS
goals            1             0                 0               0           0                  0 PASS
ventures         1             0                 0               0           0                  0 PASS
balance          1             0                 0               0           0                  0 PASS
shock            1             0                 0               0           0                  0 PASS
subs             1             0                 0               0           0                  0 PASS
settings         1             0                 0               0           0                  0 PASS
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_9_ROUTES_PASS
A11Y AUDIT (dark) @ http://127.0.0.1:62237
route      h1Count nestedButtons svgsWithoutHidden hardcodedColors outlineNone horizontalOverflow status
today            1             0                 0               0           0                  0 PASS
ledger           1             0                 0               0           0                  0 PASS
categories       1             0                 0               0           0                  0 PASS
goals            1             0                 0               0           0                  0 PASS
ventures         1             0                 0               0           0                  0 PASS
balance          1             0                 0               0           0                  0 PASS
shock            1             0                 0               0           0                  0 PASS
subs             1             0                 0               0           0                  0 PASS
settings         1             0                 0               0           0                  0 PASS
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_9_ROUTES_PASS
```

### 2.2 布局与交互统一审计（浅色 & 深色：`node tools/layout-audit.mjs && node tools/layout-audit.mjs --dark`）— 退出码 `0`

```text
=== Yunshu Layout Audit (light) @ http://127.0.0.1:62496 ===
route      | cards | cardPads       | secGaps     | fontSizes           | btnH       | nest | walls
-----------+-------+----------------+-------------+---------------------+------------+------+------
today      |     0 |                | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
ledger     |     4 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
categories |     8 | 24px           | 16          | 11,12,14,16,20,30   | 24,32      |    0 |     0
goals      |     3 | 24px           | 16          | 11,12,14,16,30      | 24,32      |    0 |     0
ventures   |     0 |                | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
balance    |     5 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
shock      |     5 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
subs       |     2 | 16px           | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
settings   |     0 |                |             | 11,12,14,16         | 32         |    0 |     0

=== Interactive Drawer & Dialog Checks ===
- Today ChartDetailSheet (md): width=448px size=md rightEdge=0px escCloses=true focusReturned=true
- VentureDetailSheet (lg): width=640px size=lg rightEdge=0px escCloses=true focusReturned=true
- Balance TableRow Enter -> Detail (md): width=448px size=md rightEdge=0px escCloses=true focusReturned=true
- Settings Restore Confirm (sm): width=384px size=sm rightEdge=0px escCloses=true outsideBlocked=true

=== Threshold Summary ===
PASS | 抽屉/浮层宽度种类        |  3 (≤ 3) | static=[lg,md,sm] runtime=[384,448,640px] rawOverrides=0
PASS | 卡片内边距种类          |  2 (≤ 2) | [16px, 24px]
PASS | 区块间距种类           |  1 (≤ 3) | [16px]
PASS | 字号种类             |  6 (≤ 6) | [11px, 12px, 14px, 16px, 20px, 30px]
PASS | 按钮尺寸种类           |  2 (≤ 4) | [24px, 32px] undersized=0
PASS | 嵌套卡片数            |  0 (= 0) | 0
PASS | 连续同级卡片≥3组数       |  0 (= 0) | 0
PASS | 转圈加载器数量          |  0 (= 0) | static=0
LAYOUT_AUDIT_PASS
=== Yunshu Layout Audit (dark) @ http://127.0.0.1:62861 ===
route      | cards | cardPads       | secGaps     | fontSizes           | btnH       | nest | walls
-----------+-------+----------------+-------------+---------------------+------------+------+------
today      |     0 |                | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
ledger     |     4 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
categories |     8 | 24px           | 16          | 11,12,14,16,20,30   | 24,32      |    0 |     0
goals      |     3 | 24px           | 16          | 11,12,14,16,30      | 24,32      |    0 |     0
ventures   |     0 |                | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
balance    |     5 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
shock      |     5 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
subs       |     2 | 16px           | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
settings   |     0 |                |             | 11,12,14,16         | 32         |    0 |     0

=== Interactive Drawer & Dialog Checks ===
- Today ChartDetailSheet (md): width=448px size=md rightEdge=0px escCloses=true focusReturned=true
- VentureDetailSheet (lg): width=640px size=lg rightEdge=0px escCloses=true focusReturned=true
- Balance TableRow Enter -> Detail (md): width=448px size=md rightEdge=0px escCloses=true focusReturned=true
- Settings Restore Confirm (sm): width=384px size=sm rightEdge=0px escCloses=true outsideBlocked=true

=== Threshold Summary ===
PASS | 抽屉/浮层宽度种类        |  3 (≤ 3) | static=[lg,md,sm] runtime=[384,448,640px] rawOverrides=0
PASS | 卡片内边距种类          |  2 (≤ 2) | [16px, 24px]
PASS | 区块间距种类           |  1 (≤ 3) | [16px]
PASS | 字号种类             |  6 (≤ 6) | [11px, 12px, 14px, 16px, 20px, 30px]
PASS | 按钮尺寸种类           |  2 (≤ 4) | [24px, 32px] undersized=0
PASS | 嵌套卡片数            |  0 (= 0) | 0
PASS | 连续同级卡片≥3组数       |  0 (= 0) | 0
PASS | 转圈加载器数量          |  0 (= 0) | static=0
LAYOUT_AUDIT_PASS
```

### 2.3 移动端与同步冲突审阅审计（`node tools/mobile-audit.mjs && node tools/conflict-audit.mjs`）— 退出码 `0`

```text
=== Yunshu Mobile Audit (light) @ http://127.0.0.1:63077 · iPhone 390×844 + 360×780 ===
view                 scrollX oob390 oob360  offX390 offX360  squeeze  header  tap<24  input<16  text<11  a11y  tabbar  clear  err
today                    0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
ledger                   0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
categories               0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
categories/manage        0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
categories/rules         0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
goals                    0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
ventures                 0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
balance                  0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
shock                    0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
subs                     0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
settings                 0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
settings/data            0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
settings/advanced        0/0      0      0        0       0        0      ok       0         0        0     0      ok     ok    0
...
MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)
=== Yunshu Conflict Review Audit @ http://127.0.0.1:63814 ===
...
CONFLICT_AUDIT_PASS (25 checks)
```

### 2.4 M4 交互 E2E 审计（浅色 & 深色：`node tools/m4-interaction-audit.mjs && node tools/m4-interaction-audit.mjs --dark`）— 退出码 `0`

```text
=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:63964 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
PASS   | 1. 隐私遮罩 (privacy-toggle-btn)      | maskedCount=13 kpiBullets=true restoredYen=true
PASS   | 2. 快捷键帮助窗 (?)                     | opened=true sections=4 kbd=22 escClosed=true
PASS   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=5 >500=12 待确认=12 escClosed=true
PASS   | 4. 账本键盘分拣与 4 秒延时撤销                | focused=pending-row-led_demo_0404 banner=true undone=true restored=true (待确认队列（25 笔）)
PASS   | 5. 资产过期快速盘点弹窗                     | rows=11 hasStale=true escClosed=true
PASS   | 6. CSV 导入样本与模板流程                  | step2=true step3=true notice=true escClosed=true
PASS   | 7. 持久化归类规则工作台                     | valErr=true matched=11 笔 escClosed=true
PASS   | 8. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_PASS (8/8)
=== Yunshu M4 Interaction CDP Audit (dark) @ http://127.0.0.1:64076 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
PASS   | 1. 隐私遮罩 (privacy-toggle-btn)      | maskedCount=13 kpiBullets=true restoredYen=true
PASS   | 2. 快捷键帮助窗 (?)                     | opened=true sections=4 kbd=22 escClosed=true
PASS   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=5 >500=12 待确认=12 escClosed=true
PASS   | 4. 账本键盘分拣与 4 秒延时撤销                | focused=pending-row-led_demo_0404 banner=true undone=true restored=true (待确认队列（25 笔）)
PASS   | 5. 资产过期快速盘点弹窗                     | rows=11 hasStale=true escClosed=true
PASS   | 6. CSV 导入样本与模板流程                  | step2=true step3=true notice=true escClosed=true
PASS   | 7. 持久化归类规则工作台                     | valErr=true matched=11 笔 escClosed=true
PASS   | 8. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_PASS (8/8)
```

### 2.5 反例验证（不可达端口：`node tools/m4-interaction-audit.mjs --base http://127.0.0.1:19999`）— 退出码 `1`

```text
=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:19999 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
FAIL   | 1. 隐私遮罩 (privacy-toggle-btn)      | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/today
FAIL   | 2. 快捷键帮助窗 (?)                     | opened=false sections=0 kbd=0 escClosed=true
FAIL   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=0 >500=0 待确认=0 escClosed=true
FAIL   | 4. 账本键盘分拣与 4 秒延时撤销                | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/ledger
FAIL   | 5. 资产过期快速盘点弹窗                     | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/balance
FAIL   | 6. CSV 导入样本与模板流程                  | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/ledger
FAIL   | 7. 持久化归类规则工作台                     | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/categories
PASS   | 8. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_FAIL (1. 隐私遮罩 (privacy-toggle-btn), 2. 快捷键帮助窗 (?), 3. ⌘K 命令面板与谓词/快捷操作, 4. 账本键盘分拣与 4 秒延时撤销, 5. 资产过期快速盘点弹窗, 6. CSV 导入样本与模板流程, 7. 持久化归类规则工作台)
NEG_EXIT=1
```
