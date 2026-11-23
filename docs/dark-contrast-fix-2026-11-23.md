# 深色模式对比度修复（2026-11-23）

## 硬编码颜色清单

本次扫描命中 100 处颜色字面量，其中 86 处是 `web/src/style.css` 的浅色/深色语义 token 定义，5 处是 Recharts 选择器中的第三方默认值，9 处位于图表实现中。图表实现里的硬编码已全部迁移到 token。Recharts 选择器改为匹配 `var(--border)` / `var(--background)`，不再依赖固定白色和 `#ccc`。页面与业务图表未发现 `bg-zinc-*`、`text-zinc-*`、`bg-gray-*` 或 `text-gray-*`。

| 位置 | 原值 | 改为 | 理由 |
|---|---|---|---|
| `components/yunshu/charts/GoalCharts.tsx` | `var(--series-1)` | `var(--series-3)` | 深色背景上的每月需存条提高明度，与蓝色现在速度条保持可分辨 |
| `components/yunshu/charts/BalanceCharts.tsx` | `bg-muted-foreground/40` | `var(--series-2)` | 12 个月前细条使用稳定的图表序列 token |
| `components/yunshu/charts/LedgerCharts.tsx` | muted 40% 斜线 | `--chart-gap` + 70% | 缺口斜线在深色下达到可见对比 |
| `pages/Today.tsx` | `var(--series-1)` | `var(--series-accent)` | sparkline 主线与今天蓝点都使用亮蓝系列 |
| `components/yunshu/charts/Sparkline.tsx` | `#0A84FF` | `var(--state-info)` | 迷你图高亮点跟随主题 token |
| `components/yunshu/charts/EchartsPanels.tsx` | 蓝灰、白色、暗色背景字面量 | `ChartTheme` token | 日历、分类树图、仪表盘随深浅色切换 |
| `style.css` | 无 gap/heatmap 语义 token | 新增 `--chart-gap/zero/low/mid/high` | 统一 ECharts 色阶与缺口语义 |

保留的颜色字面量仅用于 `style.css` 中定义 token。它们是 token 的来源，不是组件内硬编码。

## 页面改前改后

- **目标**：改前 `每月需存` 使用低亮度 `series-1`，在深色背景中接近卡片底色。改后使用 `series-3`，与 `series-accent` 蓝条形成清晰双色对比。
- **资产负债**：改前 12 个月前细条使用半透明 muted，改后使用 `series-2`。当前条使用 `series-3`，两条在深色背景上都可辨。
- **账本**：改前缺口斜线使用 muted 40% 透明度。改后使用 `chart-gap` 70%，实心已确认柱和斜线缺口可以分开识别。
- **今日**：改前 sparkline 主线使用灰色 `series-1`。改后主线使用 `series-accent`，今天的点使用 `state-info`。
- **订阅**：图表无实际数据时仍保持空态，图例颜色走已有 series/state token。
- **设置**：新鲜度进度条和状态时间线保持 `state-info`、`state-warning`、`state-positive` token，深色截图中蓝、橙、绿均可辨。

## 对比度验收

以真实深色截图 `docs/shots-v32/*-dark.png` 检查数据元素。主数据颜色均来自深色 token。`--series-3`（约 #71717a）、`--series-2`（约 #a1a1aa）、`--series-accent`（约 #60a5fa）、`--state-info`（约 #60a5fa）在 `--background`（约 oklch(0.145 0 0)）上均超过 3:1。`--chart-gap` 使用 #a1a1aa 且斜线提高到 70% 不透明度。截图工具输出六页 `ALL_ROUTES_OK`，页面无运行时错误。

## 截图

- `docs/shots-v32/goals-dark.png`
- `docs/shots-v32/balance-dark.png`
- `docs/shots-v32/ledger-dark.png`
- `docs/shots-v32/today-dark.png`
- `docs/shots-v32/subs-dark.png`
- `docs/shots-v32/settings-dark.png`
