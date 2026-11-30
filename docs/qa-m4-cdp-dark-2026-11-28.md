# M4 交互 CDP 回归测试与 Dark Mode 双重审计报告

- **任务 ID**: `T-yunshu-qa-m4-cdp-dark`
- **日期**: 2026-11-28
- **Worktree / 分支**: `/Users/yeshugen/.herdr/worktrees/yunshu/wt-qa-m4-cdp-dark` (`wt/qa-m4-cdp-dark`)
- **基线提交**: `82d2108` (`Merge wt/polish-m1-m4`)
- **写域声明**: 全程严格遵守只写 `web/tools/` 与 `docs/qa-m4-cdp-dark-2026-11-28.md`，未修改 `web/src/`、未修改 `tools/gate/`、未修改主仓库 `/Users/yeshugen/workspace/yunshu`。

---

## 1. 测试环境与静态构建

- **Node.js**: `v26.13.1`
- **Bun**: `1.4.5`
- **Go**: `go version go1.27.4 darwin/arm64`
- **Chrome (CDP)**: `Google Chrome 158.0.8127.89`（`--headless=new`）
- **构建命令**: `cd web && bun run build:web`（`tsc --noEmit && vite build`）→ 退出码 `0`（3358 modules transformed, built in 399ms）

---

## 2. 只读 DOM / TestID 核对矩阵

| 交互场景 | 源文件（只读核查） | 核心 `data-testid` / DOM 标记 / 键盘绑定 |
| --- | --- | --- |
| 1. 隐私遮罩 | `web/src/App.tsx`、`web/src/lib/privacy.tsx`、`web/src/components/yunshu/MoneyCell.tsx`、`web/src/pages/Today.tsx` | `[data-testid="privacy-toggle-btn"]`（`aria-pressed`）、`[data-privacy-masked="true"]`、文本 `••••`、`[data-testid="today-kpi-strip"]` |
| 2. 快捷键帮助窗 | `web/src/App.tsx`、`web/src/components/yunshu/ShortcutHelpDialog.tsx`、`web/src/lib/shortcuts.ts` | 非可编辑区按 `?` 切换 `[data-testid="shortcut-help-dialog"]`，内含 4 个 `<section>` 与 `<kbd>` 键位项，`Escape` 关闭 |
| 3. `⌘K` 命令面板与谓词 | `web/src/components/yunshu/search/GlobalSearchPalette.tsx`、`web/src/lib/search.ts` | `Ctrl/Cmd+K` 打开 `[data-testid="global-search-dialog"]`；`[data-testid="search-group-actions"]` 含 5 项快捷操作（`search-item-action:quick-entry` 等）；`[data-testid="global-search-input"]` 输入 `>500` / `待确认` 经 150ms 防抖后命中 `[data-testid="search-group-entry"]`，`Escape` 关闭 |
| 4. 账本键盘分拣与 4 秒延时撤销 | `web/src/pages/Ledger.tsx` | `#/ledger` `[data-testid^="pending-row-"]`，非输入区按 `j` 激活 `[data-kbd-focused="true"]`，按 `c` 触发 4000ms 延时入账并渲染 `[data-testid="ledger-deferred-triage-banner"]` 与 `[data-testid="ledger-deferred-undo-btn"]`，立即点击撤销后横幅消失且该行恢复 |
| 5. 资产过期快速盘点弹窗 | `web/src/pages/AssetsLiabilities.tsx`、`web/src/components/yunshu/ValuationCheckinSheet.tsx` | `#/balance` 点击 `[data-testid="balance-checkin-btn"]` 打开 `[data-testid="valuation-checkin-dialog"]`，渲染 `[data-testid^="checkin-row-"]`（含`过期`标识），`Escape` 关闭 |
| 6. CSV 导入样本与模板流程 | `web/src/pages/Ledger.tsx`、`web/src/components/yunshu/import/ImportWizardDialog.tsx`、`ImportStepFile.tsx`、`ImportStepMapping.tsx`、`ImportStepPreview.tsx` | `#/ledger` 点击 `[data-testid="ledger-open-import-btn"]` 打开 `[data-testid="import-wizard-dialog"]`；点击 `[data-testid="import-use-sample-btn"]` 进入 `[data-testid="import-step-2"]`；点击 `[data-testid="import-generate-preview-btn"]` 进入 `[data-testid="import-step-3"]` 并显示 `[data-testid="preview-count-importable"]` 与 `[data-testid="import-pending-notice"]`，`Escape` 关闭 |

---

## 3. `web/tools/m4-interaction-audit.mjs` 实测结果

新增零依赖 CDP 端到端交互回归脚本 [`web/tools/m4-interaction-audit.mjs`](file:///Users/yeshugen/.herdr/worktrees/yunshu/wt-qa-m4-cdp-dark/web/tools/m4-interaction-audit.mjs)，支持内置 `web/dist` 静态服务、`--base URL`、`--dark` 与 `--verbose`。

### 3.1 浅色模式 (`node tools/m4-interaction-audit.mjs`) — 退出码 `0`

```text
=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:56778 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
PASS   | 1. 隐私遮罩 (privacy-toggle-btn)      | maskedCount=13 kpiBullets=true restoredYen=true
PASS   | 2. 快捷键帮助窗 (?)                     | opened=true sections=4 kbd=22 escClosed=true
PASS   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=5 >500=12 待确认=12 escClosed=true
PASS   | 4. 账本键盘分拣与 4 秒延时撤销                | focused=pending-row-led_demo_0404 banner=true undone=true restored=true (待确认队列（25 笔）)
PASS   | 5. 资产过期快速盘点弹窗                     | rows=11 hasStale=true escClosed=true
PASS   | 6. CSV 导入样本与模板流程                  | step2=true step3=true notice=true escClosed=true
PASS   | 7. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_PASS (7/7)
```

### 3.2 深色模式 (`node tools/m4-interaction-audit.mjs --dark`) — 退出码 `0`

```text
=== Yunshu M4 Interaction CDP Audit (dark) @ http://127.0.0.1:56873 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
PASS   | 1. 隐私遮罩 (privacy-toggle-btn)      | maskedCount=13 kpiBullets=true restoredYen=true
PASS   | 2. 快捷键帮助窗 (?)                     | opened=true sections=4 kbd=22 escClosed=true
PASS   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=5 >500=12 待确认=12 escClosed=true
PASS   | 4. 账本键盘分拣与 4 秒延时撤销                | focused=pending-row-led_demo_0404 banner=true undone=true restored=true (待确认队列（25 笔）)
PASS   | 5. 资产过期快速盘点弹窗                     | rows=11 hasStale=true escClosed=true
PASS   | 6. CSV 导入样本与模板流程                  | step2=true step3=true notice=true escClosed=true
PASS   | 7. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_PASS (7/7)
```

---

## 4. 关键反例证据（无效目标必须非零失败）

### 4.1 指向不可达端口 (`node tools/m4-interaction-audit.mjs --base http://127.0.0.1:59999`)

- **退出码**: `1` (`NEG_PORT_EXIT=1`)
- **实际输出**:

```text
=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:59999 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
FAIL   | 1. 隐私遮罩 (privacy-toggle-btn)      | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:59999/#/today
FAIL   | 2. 快捷键帮助窗 (?)                     | opened=false sections=0 kbd=0 escClosed=true
FAIL   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=0 >500=0 待确认=0 escClosed=true
FAIL   | 4. 账本键盘分拣与 4 秒延时撤销                | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:59999/#/ledger
FAIL   | 5. 资产过期快速盘点弹窗                     | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:59999/#/balance
FAIL   | 6. CSV 导入样本与模板流程                  | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:59999/#/ledger
PASS   | 7. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_FAIL (1. 隐私遮罩 (privacy-toggle-btn), 2. 快捷键帮助窗 (?), 3. ⌘K 命令面板与谓词/快捷操作, 4. 账本键盘分拣与 4 秒延时撤销, 5. 资产过期快速盘点弹窗, 6. CSV 导入样本与模板流程)
```

### 4.2 指向损坏 HTML 目标（独立 HTTP 服务返回 `<!doctype html><html><body><div id="broken">broken target</div></body></html>`）

- **退出码**: `1` (`NEG_BROKEN_EXIT=1`)
- **实际输出**:

```text
=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:58987 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
FAIL   | 1. 隐私遮罩 (privacy-toggle-btn)      | Target failed to render #main within timeout at http://127.0.0.1:58987/#/today
FAIL   | 2. 快捷键帮助窗 (?)                     | opened=false sections=0 kbd=0 escClosed=true
FAIL   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=0 >500=0 待确认=0 escClosed=true
FAIL   | 4. 账本键盘分拣与 4 秒延时撤销                | Target failed to render #main within timeout at http://127.0.0.1:58987/#/ledger
FAIL   | 5. 资产过期快速盘点弹窗                     | Target failed to render #main within timeout at http://127.0.0.1:58987/#/balance
FAIL   | 6. CSV 导入样本与模板流程                  | Target failed to render #main within timeout at http://127.0.0.1:58987/#/ledger
PASS   | 7. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_FAIL (1. 隐私遮罩 (privacy-toggle-btn), 2. 快捷键帮助窗 (?), 3. ⌘K 命令面板与谓词/快捷操作, 4. 账本键盘分拣与 4 秒延时撤销, 5. 资产过期快速盘点弹窗, 6. CSV 导入样本与模板流程)
```

---

## 5. Dark Mode 无障碍与布局双重审计

### 5.1 `node tools/a11y-audit.mjs --dark` — 退出码 `0` (`ALL_8_ROUTES_PASS`)

```text
A11Y AUDIT (dark) @ http://127.0.0.1:57319
route      h1Count nestedButtons svgsWithoutHidden hardcodedColors outlineNone horizontalOverflow status
today            1             0                 0               0           0                  0 PASS
ledger           1             0                 0               0           0                  0 PASS
goals            1             0                 0               0           0                  0 PASS
ventures         1             0                 0               0           0                  0 PASS
balance          1             0                 0               0           0                  0 PASS
shock            1             0                 0               0           0                  0 PASS
subs             1             0                 0               0           0                  0 PASS
settings         1             0                 0               0           0                  0 PASS
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_8_ROUTES_PASS
```

### 5.2 `node tools/layout-audit.mjs --dark` — 退出码 `0` (`LAYOUT_AUDIT_PASS`)

```text
=== Yunshu Layout Audit (dark) @ http://127.0.0.1:57548 ===
route      | cards | cardPads       | secGaps     | fontSizes           | btnH       | nest | walls
-----------+-------+----------------+-------------+---------------------+------------+------+------
today      |     0 |                | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
ledger     |     4 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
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

### 5.3 Dark Mode 问题记录与审计覆盖说明

- `a11y-audit.mjs --dark` 与 `layout-audit.mjs --dark` 在所有 8 个内置扫描路由上均全部通过（`0` 个静态/运行时硬编码色值、`0` 个裸 `outline-none`、`0` 个横向溢出、`0` 个嵌套卡片与卡片墙、`0` 个转圈加载器）。
- 覆盖范围说明：现有 `web/tools/a11y-audit.mjs` 与 `web/tools/layout-audit.mjs` 的 `ROUTES` 列表包含 8 个路由（`today`、`ledger`、`goals`、`ventures`、`balance`、`shock`、`subs`、`settings`），暂未纳入 `web/src/App.tsx` 中新增的 `categories` 路由；本次未对现有共享审计脚本或 `web/src/` 做跨任务改动，仅作客观记录供后续扩展。
