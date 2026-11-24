# 云枢全站图表可读性与下钻统一报告（T-yunshu-v54-a2-charts）

- **日期**：2026-11-24
- **任务**：`T-yunshu-v54-a2-charts`
- **基线提交**：`59daf03`
- **修改范围（严格隔离）**：
  - `web/src/components/yunshu/charts/`（含新增共享底座 `shared.tsx` 与全量 14 个图表模块）
  - `web/src/components/yunshu/SparseChart.tsx`
  - `web/src/components/yunshu/ChartDetailSheet.tsx`
  - `docs/shots-v51b/charts-*.png`（6 张真实 Headless Chrome CDP 截图）
  - `docs/charts-unify-2026-11-24.md`
  - 未改动 `web/src/pages/`、`web/src/App.tsx`、`web/src/style.css` 或任何其他模块；所有既有 props（`onSelectPoint`、`onDayClick`、`onMerchantClick`、`onSelect`）保持 100% 向后兼容。

---

## 一、关键架构判断与落地清单

### 1. 统一坐标轴与零轴（`charts/shared.tsx`）
- **金额坐标轴规范 (`formatChartMoneyAxis`)**：统一以整数分输入、元展示，`0` 规范化为 `¥0`，绝对值 `≥ 10,000` 元缩写为 `¥1.2万` / `−¥1.2万`（替代此前 `moneyAxis` 丢失 `¥` 前缀与使用 ASCII `-` 号的写法）。
- **强制零轴与刻度 (`computeNiceScale`)**：所有含金额/数值纵轴的图表（`SparseChart`、`DailySpendChart`、`LedgerDailyChart`、`ShockRunwayChart`、`NetWorthChart`、`VenturePnlChart`、`ForecastBars`、`CategoryBars`、`AllocationCompare`、`RequiredVsPace`）均强制显示 `ChartUnitBar`（`单位：元` / `单位：元/月` / `单位：%`）与清晰刻度；存在负值时（`VenturePnlChart`、`NetWorthChart`）保证 `0` 刻度与 `ReferenceLine y={0}` 必现，其中 `VenturePnlChart` 采用严格对称 5 档刻度 `[-bound, -bound/2, 0, bound/2, bound]`。

### 2. 统一下钻契约与 Recharts 3 关键修复（`ChartDetailSheet.tsx` + `charts/shared.tsx`）
- **解决 Recharts 3.8 点击失效根因**：通过核验 `recharts@3.8.0` 源码（`externalEventsMiddleware.js` / `RootSurface.js`），发现 Recharts 3 的 `ComposedChart.onClick` 不再提供 `activePayload`，且将 `tabIndex="0"` 挂在 `svg.recharts-surface` 而非 `.recharts-wrapper` 上。本轮实现 `resolveRechartsClickIndex`（读取 `activeTooltipIndex` / `activeIndex` / `activeLabel`，并带无前置 hover 时的坐标兜底）与 `<Bar onClick>` 直接绑定，使直接点击任意柱/节点即可精准下钻。
- **双轨兼容回调与内置兜底 (`useChartDrilldown`)**：全部图表支持统一 `onPointSelect(index, payload: ChartDrilldownPayload)` 回调，同时保留旧回调（`onSelectPoint` / `onDayClick` / `onMerchantClick` / `onSelect`）；若调用页面未传任何下钻回调（如 `Goals`、`Balance` 净值与构成、`VenturePnlChart`、`Subs` `ForecastBars`），组件内置按单点打开 `ChartDetailSheet`。
- **通用明细 `ChartDetailSheet`**：扩展可选 `payload?: ChartDrilldownPayload | null`，未传自定义 `children` 时自动渲染「数值与单位 + 状态徽章 + 时间/数值/来源/状态/说明表 + 构成与明细列表 + 来源与证据 + 只读动作条」；缺口与未知状态明确展示 `—（无数据，非 0）`。
- **键盘与嵌套按钮防护**：所有交互图表均支持 `Tab` 聚焦、`ArrowLeft/Right/Up/Down/Home/End` 移动点位与 `Enter` / `Space` 触发下钻；通过 `useInsideButton` 探测父级 `<button>`（针对 `Subs.tsx` 包裹 `ForecastBars` 的既有结构），在内嵌场景下禁用子级焦点元素并阻断点击冒泡，保证 `nestedButtons === 0` 且点击任一日柱下钻到该具体日期而非固定第一天。

### 3. 统一缺口视觉（`GAP_PATTERN` / `GapPatternDef`）
- 定义统一斜线 + 虚线 + 琥珀边框规范 `GAP_PATTERN`、`GapPatternDef`（SVG pattern）与 `createGapPatternCanvas`（ECharts heatmap pattern），在 `SparseChart`、`DailySpendChart`、`LedgerDailyChart`、`NetWorthChart`、`ForecastBars`、`CalendarHeatmap` 中复用。
- 区分「全来源缺口（琥珀斜线 + 虚线框，不补 0）」「部分来源滞后（顶部/底带弱琥珀稀疏斜线，保留已覆盖来源实心柱）」与「来源已覆盖但无消费（底部断线短横）」。
- 消除 `DailySpendChart` 内残留的 SVG `<linearGradient>`，改用纯色半透明填充加边界描边，严格遵守禁止渐变硬规则。

### 4. 响应式（1100px 防重叠：`useContainerWidth` + `pickResponsiveIndices` + `computeTickInterval`）
- 使用 `ResizeObserver` 测量真实容器宽度并自动抽稀 X 轴刻度：在 `1100px` 视口下，两栏容器（如 `Goals`）与主副分栏（如 `Today`）均不会发生刻度撞车。
- `DeadlineTimeline` 增加右边界避让：当时间节点靠近右侧（`> 58%`）且左侧空间充足时，自动将「晚 X 个月 / 日期区间」标签翻转至点位左侧对齐并加 `bg-card/95` 背景遮罩，消除原先 `买房` 标签溢出右边界被裁切的问题。
- `NetWorthChart` 等 Recharts 图表补足右侧内边距（`margin.right = 18` + `XAxis padding`），消除最末刻度 `26/11` 末位数字被裁成 `26/1` 的问题。
- `LifecycleGantt` 动态按像素间距抽稀月份标签并与 `今天 MM-DD` 保持安全间距，同时对边缘位置做 `translate-x` 边界夹紧。

### 5. 深色模式对比度（`ensureMinContrast` + 面积图边界描边）
- 在 `useAccessibleChartTheme` 中内置纯色域解析（支持 `#hex`、`rgb()`、`oklch()`）与 WCAG 相对亮度混色守护，当暗色背景下 `series` 或语义色与卡片底色对比度低于 `3.2:1` 时自动向前景提亮，确保全部图表序列在深色背景下对比度 `≥ 3:1` 且组件内无手写色值字面量。
- `NetWorthChart` 为 5 层堆叠资产面积图与负向负债面积图全部补齐 `1.5px–1.75px` 边界描边（`stroke` 不再为 `none`），深色下各资产分层边界清晰可辨。

### 6. 空态与稀疏处理（`ChartEmptyState` + `ChartSparseSummary`）
- 数据点 `< 3` 时（所有核心图表统一阈值）切换为 `data-sparse-tier="too_sparse"` 紧凑摘要卡片/列表并保持点击下钻能力，不拉伸空坐标轴。
- 数据全空时统一展示 `无数据 · 原因`（`data-sparse-tier="empty"`、`role="status"`、`aria-live="polite"`），禁止画空坐标轴或补假 `0`。

---

## 二、真机 Headless Chrome CDP 实测与截图清单（`docs/shots-v51b/`）

运行环境：本地静态挂载 `web/dist` + `/Applications/Google Chrome.app` Headless CDP（DPR=2），全部路由 **0 console/runtime error**。

| 截图文件 | 路由与视口 | 实测验证项 |
| --- | --- | --- |
| `docs/shots-v51b/charts-today-1100.png` | `/#/today` · `1100×820` 浅色 | `SparseChart` 显式 Y 轴（`单位：元`、`¥0`/`¥1,000`/`¥2,000`）、断轴峰值 `¥3,822 ↗`、部分来源滞后琥珀斜线、X 轴不重叠；`ArrowRight + Enter` 打开 `日支出 · 2026-11-02` |
| `docs/shots-v51b/charts-shock-dark.png` | `/#/shock`（断收 6 月 + 5 万冲击）· `1440×900` 深色 | `ShockRunwayChart` Y 轴（`¥0`–`¥2万`、`单位：元`）、见底与中断结束标签错位无碰撞；`ArrowRight×2 + Enter` 打开 `逐月余额推演 · 第 2 个月`，`Escape` 后焦点精确回收至图表容器（`focusReturned: true`） |
| `docs/shots-v51b/charts-venture-pnl.png` | `/#/ventures`（详情抽屉展开）· `1440×900` 浅色 | `VenturePnlChart` 对称零轴居中（`¥2,000` / `¥1,000` / `¥0` / `−¥1,000` / `−¥2,000`）；直接点击柱体触发嵌套 `ChartDetailSheet`（`["视频创作", "事业月度损益 · 2026-08"]`） |
| `docs/shots-v51b/charts-balance-dark.png` | `/#/balance` · `1440×900` 深色 | `NetWorthChart` `¥60万`..`−¥20万` 含 `¥0` 轴、6 条面积层边界描边齐全（`areaStrokesCount: 6`）、`26/02` 与 `26/06` 琥珀虚线缺口标记、`26/11` 无裁切；`AllocationCompare` 带 `¥0`/`¥10万`/`¥20万` 刻度 |
| `docs/shots-v51b/charts-detail-sheet.png` | `/#/balance`（点击净值点下钻）· `1440×900` 深色 | `ChartDetailSheet` 通用 `payload` 渲染：`净值快照 · 2026-05-31`，完整包含时间、数值、来源、状态、构成明细与只读动作条 |
| `docs/shots-v51b/charts-goals-1100.png` | `/#/goals` · `1100×820` 深色 | 1100px 双栏下 `RequiredVsPace` 与 `DeadlineTimeline` 无横向溢出（`overflow: false`），`买房` 标签左翻避让不越界（`outRight: false`），点击目标行打开 `目标时间线 · 首套房 · 首付与税费` |

补充交互回归实测（同批次 CDP 脚本验证）：
- `/#/subs`（深色）：`nestedButtons: 0`，点击 `ForecastBars` 第 12 天柱体精准打开 `未来扣费 · 2026-12-12`（不再固定取第一天）。
- `/#/ledger`（深色）：`LedgerDailyChart` 聚焦后按 `ArrowRight + Space` 打开 `每日流水 · 2026-11-02`。

---

## 三、校验命令输出摘要

```text
$ cd /Users/yeshugen/workspace/yunshu/web && bun run typecheck && bun run build:web
BUILD_OK
$ grep -rqE 'onPointSelect' web/src/components/yunshu/charts/ && echo DRILL_API
DRILL_API
$ test $(ls docs/shots-v51b/charts-*.png 2>/dev/null | wc -l) -ge 4 && echo SHOTS_4PLUS
SHOTS_4PLUS
```
