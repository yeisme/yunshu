# 全站 UI 与布局交互统一收口报告（T-yunshu-v65-unify-layout）

- 日期：2026-11-24
- 仓库：`/Users/yeshugen/workspace/yunshu`（基线 `9a9f70c`）
- 规范文档：`spec/LAYOUT-SYSTEM-V1.md`
- 审计脚本：`web/tools/layout-audit.mjs`、`web/tools/a11y-audit.mjs`
- 截图目录：`docs/shots-v54/`（13 张真浏览器 CDP 截图）

---

## 一、规范体系要点（`spec/LAYOUT-SYSTEM-V1.md`）

1. **间距刻度（4px 网格）**：统一收敛为 `xs=4 / sm=8 / md=12 / lg=16 / xl=24 / 2xl=32` 六档；页内区块间距收口至 `gap-4`（16px），行间收口至 `gap-2`（8px）；卡片内边距严格收口为两档：`p-4`（16px，标准信息块 / KPI 格）与 `p-6`（24px，大图表与表格区块），消灭 `p-1 / p-2 / p-3 / p-5 / p-7` 及 `6/12`、`8/14`、`24/0` 零散内边距。
2. **浮层与抽屉宽度三档**：在 `SheetContent`、`DialogContent`、`ChartDetailSheet` 原语层引入强类型 `size: "sm" | "md" | "lg"` 与 `data-overlay-size` 属性，对应 `--overlay-sm: 384px`（高风险确认）、`--overlay-md: 448px`（常规详情与中等表单）、`--overlay-lg: 640px`（多步导入向导、命令搜索面板、复杂事业详情）；全面清除业务组件上的散装 `sm:max-w-*` 覆写，并删除 `ImportWizard.tsx` 旧版手写弹窗。
3. **字号六档梯级**：`11 / 12 / 14 / 16 / 20 / 30 px`（主数字 30、页标题/次级主数 20、区块标题 16、正文 14、注脚 12、微标签 11）；全面消灭 `10 / 13 / 15 / 17 / 18 / 24 px` 中间值（含 `Donut.tsx`、`Today.tsx`、`Ventures.tsx`、`Subs.tsx`、`GoalProgressRing.tsx`、`App.tsx` 等）。
4. **按钮尺寸与触控底线**：严格 `xs=24 / sm=32 / md=36 / lg=40` 四档；页内同区动作按钮统一为 `sm`（32px）；对列表行内紧凑图标按钮（`xs` / `icon-xs`，如多目标排序上下箭头）通过伪元素 `after:-inset-y-1` / `after:-inset-1` 扩展可点击热区至 `≥ 32px`，兼顾高密度排版与触控可达。
5. **消除卡片墙（发丝线优先）**：新增 `KpiStrip` + `KpiCell` 统一发丝线 KPI 容器，并在 `Goals`、`Ventures`、`Subs` 采用单表面 `1px` 发丝线网格与分区容器，将全站连续 `≥ 3` 张同级卡片的 7 处卡片墙全部归零，且**零删除任何业务指标与交互能力**。
6. **六类交互一致性**：
   - **抽屉与弹窗**：统一右侧滑入、按语义三档定宽、`Esc` 关闭、焦点自动归还触发元素；风险区分遮罩点击（高风险确认如数据库恢复/解除挂载/导入执行中强制 `preventOutsideClose`，只读详情允许点击遮罩关闭）。
   - **交互列表行**：`AssetsLiabilities`（资产表、负债表）与 `Subs`（生命周期清单）补齐统一 hover 反馈、行点击与键盘 `Enter / Space` 下钻至 `ChartDetailSheet`。
   - **空态**：全站收敛至 `EmptyState`，统一采用「还没有 X · 做什么」文案格式与至多一个主动作。
   - **加载态**：全站清除 `Loader2` 与 `animate-spin`（含 `GlobalSearchPalette`、`ImportWizard`、`StatusBadge`、`VentureLinkDialog`），统一使用 `Skeleton` + `aria-busy="true"`。
   - **错误态**：新增 `formatUserError()`，替换全站 15 处原始 `error.message` 泄漏，统一为「发生了什么 + 你能做什么」中文人话提示。
   - **异步反馈**：保持 `aria-live="polite"` 播报，视觉反馈行内化（仅跨页主题快捷键 `⌘⇧L` 保留轻量 HUD）。

---

## 二、改前 vs 改后实测对比（全站 8 路由真实 CDP）

基线于 `9a9f70c` 使用无头 Chrome CDP 在 `1440×900` 扫描 8 个路由，改后于本次改动构建产物执行 `node tools/layout-audit.mjs`：

| 维度 | 验收阈值 | 改前基线（`9a9f70c`） | 改后实测 | 结果 |
| --- | --- | --- | --- | --- |
| 抽屉/浮层宽度种类 | `≤ 3` | 5+ 种散装宽度（`sm/md/lg/xl/3xl` + 手写 modal） | **3 档**（`sm=384px`, `md=448px`, `lg=640px`，0 散装覆写） | PASS |
| 卡片内边距种类 | `≤ 2` | 6 种渲染值（`24/24`, `20/20`, `24/0`, `16/16`, `6/12`, `8/14` + 代码 `p-7`） | **2 档**（`16px`, `24px`） | PASS |
| 区块间距种类 | `≤ 3` | 5 种渲染值（`4, 8, 12, 16, 20 px`） | **1 档**（`16px`） | PASS |
| 字号种类（`#main`） | `≤ 6` | 8 种（`11, 12, 14, 16, 18, 20, 24, 30 px`；另含 `10px/13px`） | **6 档**（`11, 12, 14, 16, 20, 30 px`） | PASS |
| 按钮尺寸种类 | `≤ 4` | 2 种（`24, 32 px`，页头与区块混用 `xs/sm`，`24px` 无扩展热区） | **2 档**（`24, 32 px`，同区统一，`undersized=0`） | PASS |
| 嵌套卡片数 | `= 0` | 0 | **0** | PASS |
| 连续同级卡片 `≥ 3` 组数 | `= 0` | **7 组**（Ledger 1 / Goals 1 / Ventures 1 / Balance 1 / Shock 1 / Subs 2） | **0 组** | PASS |
| 转圈加载器（`animate-spin`） | `= 0` | 3 处（`ImportWizard`, `GlobalSearchPalette`, `StatusBadge`） | **0 处** | PASS |
| 原始 `error.message` 泄漏 | `= 0` | 15 处（8 个文件） | **0 处**（统一经 `formatUserError` 转写） | PASS |
| 无障碍审计（浅色 / 深色） | `ALL_8_ROUTES_PASS` | PASS | **浅色 & 深色均 `ALL_8_ROUTES_PASS`** | PASS |

---

## 三、`layout-audit.mjs` 与 `a11y-audit.mjs` 实测原始输出

### 1. `node tools/layout-audit.mjs`

```text
=== Yunshu Layout Audit (light) @ http://127.0.0.1:64036 ===
route      | cards | cardPads       | secGaps     | fontSizes           | btnH       | nest | walls
-----------+-------+----------------+-------------+---------------------+------------+------+------
today      |     0 |                | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
ledger     |     4 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
goals      |     3 | 24px           | 16          | 11,12,14,16,30      | 24,32      |    0 |     0
ventures   |     0 |                | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
balance    |     5 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
shock      |     5 | 24px           | 16          | 11,12,14,16,30      | 32         |    0 |     0
subs       |     2 | 16px           | 16          | 11,12,14,16,20,30   | 32         |    0 |     0
settings   |     0 |                | 16          | 11,12,14,16         | 32         |    0 |     0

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

### 2. `node tools/a11y-audit.mjs`（浅色 & 深色）

- `bun run typecheck && bun run build:web`：`BUILD_OK`（零 TypeScript 报错，零构建警告）。
- `node tools/a11y-audit.mjs`：`ALL_8_ROUTES_PASS`（`h1Count=1`, `nestedButtons=0`, `svgsWithoutHidden=0`, `hardcodedColors=0`, `outlineNone=0`, `horizontalOverflow=0`, `skipLink=PASS`, `focusRing=PASS`, `reducedMotion=PASS`, `staticColors=0`）。
- `node tools/a11y-audit.mjs --dark`：`ALL_8_ROUTES_PASS`。

---

## 四、截图清单（`docs/shots-v54/`，13 张真浏览器 2× DPR 截图）

1. `01-today-light.png`：今日页（浅色，无卡片墙发丝线布局、20/30px 统一字号）
2. `02-ledger-light.png`：账本页（浅色，3 格 `KpiStrip` 发丝线替代 3 张独立 KPI 卡）
3. `03-goals-light.png`：目标页（浅色，无外框顶部结余发丝线行 + 统筹面板 + 下方发丝线目标网格）
4. `04-ventures-light.png`：事业页（浅色，发丝线顶部汇总 + 3 列发丝线事业网格）
5. `05-balance-light.png`：资产负债页（浅色，4 格 `KpiStrip` + 可点击/键盘回车下钻表格）
6. `06-shock-light.png`：压力测试页（浅色，4 格 `KpiStrip` + 统一 `gap-4` 节奏）
7. `07-subs-light.png`：订阅页（浅色，2×2 `KpiStrip` + 统一 `p-4` 区块 + 下方合并发丝线容器）
8. `08-settings-light.png`：设置页（浅色，统一 `gap-4` + `ACCENT_PRESETS` 单源联动）
9. `09-ledger-dark.png`：账本页（深色关键页，验证深色 `KpiStrip` 发丝线与对比度）
10. `10-ventures-dark.png`：事业页（深色关键页，验证深色发丝线事业网格与正负损益色）
11. `11-drawer-md-detail.png`：`md`（448px）右侧抽屉（资产负债页点击表格行打开资产估值明细）
12. `12-drawer-lg-venture.png`：`lg`（640px）右侧抽屉（事业页打开「视频创作」损益与月报详情）
13. `13-dialog-sm-confirm.png`：`sm`（384px）高风险确认弹窗（设置 → 数据 → 备份恢复确认，验证遮罩点击防误关）

---

## 五、关键取舍与遗留说明

1. **字号 6 档取舍（保留 `20px`）**：原始委托示例列出 5 个数字（30 / 16 / 14 / 12 / 11）且要求审计 `字号种类 ≤ 6`。由于 `spec/UI-BEAUTY-V1.md` 规定全站唯一 `h1` 为 `20px`（`text-xl`）且 `Today` / `Ventures` / `Subs` 次级指标需要明确区分于 `30px` 主指标与 `16px` 区块标题，故在规范中正式确立 6 档 `{11, 12, 14, 16, 20, 30}px`，同时彻底清除 `10 / 13 / 15 / 17 / 18 / 24px`。
2. **`Goals` 行内排序按钮**：多目标优先级列表中的上移/下移图标按钮保持 `24px`（`icon-xs`）视觉高度以避免撑高行内排布，同时在 `Button` 原语层通过伪元素将可点击热区扩展至 `32×32px`；若未来做移动端触控改版，可直接升档为 `icon-sm`（32px）。
3. **预览态边界**：`layout-audit.mjs` 默认扫描浏览器预览快照（demo 数据集）；真实 SQLite 下的空态页面与写操作错误态依赖 Go 运行时绑定，已通过静态代码统一至 `EmptyState` 与 `formatUserError()`，但未在无 Go 后端环境下做真写库失败回放。
