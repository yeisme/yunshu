# Shock Runway（压力测试 / 现金流跑道）前端实现说明（2026-11-23）

> 任务：`T-yunshu-v45-shock-fe` · 对应后端：`T-yunshu-v45-shock-be`（`plan-shock-v1`）

## 1. 页面入口与模块划分

- **路由与侧栏入口**（`web/src/App.tsx`、`web/src/lib/icons.ts`）：在侧栏「规划」组、`资产负债` 之后新增「压力测试」（`#/shock`，图标 `ShieldAlert`），懒加载 `web/src/pages/ShockRunway.tsx`。
- **主页面**（`web/src/pages/ShockRunway.tsx`）：直接调用 `web/src/mygo.ts` 已生成的只读绑定 `PlannerEnvelope.previewShockRunway(input)`（未修改 `web/src/mygo.ts`、`internal/` 或 `app/`），随顶栏数据集切换（`real` / `demo`）自动重算。
- **24 个月余额走势图**（`web/src/components/yunshu/charts/ShockRunwayChart.tsx`）：复用 Recharts + `useChartTheme()`，严格使用 `web/src/style.css` 语义 token（零硬编码颜色、零新增依赖）。
- **浏览器预览垫片**（`web/src/lib/shock-preview.ts`、`web/src/lib/mygo-preview.ts`）：为非 MyGo 桌面窗口（`dev:web` / CDP 浏览器预览）补齐 `PlannerEnvelope.PreviewShockRunway` 与 `Planner.PreviewShockRunway` 回放处理器，算法与口径逐行对齐 `internal/planning/shock.go` 及 `shock_baseline.go`，输入全部来自 `go-snapshot.json`。在 MyGo 桌面应用内运行时跳过垫片直连 Go。

## 2. 交互与三项压力滑杆

1. **收入中断时长**：`0` – `12` 个月（步长 `1` 月），中断期内按刚性月支出消耗流动资产。
2. **一次性大额支出**：`¥0` – `¥200,000`（步长 `¥5,000`，以整数分 `one_off_minor` 传给后端），直接扣减起始可动用流动资产。
3. **固定成本上涨**：`0%` – `50%`（步长 `1%`，`fixed_cost_pct`），按分四舍五入上浮刚性月支出。
4. **顶部快捷预设**：提供「零冲击」「收入中断 6 月」「断收 6 月 + 5 万冲击」「重置」，与滑杆/削减勾选框完全双向同步。
5. **可削减支出清单 & 可推迟目标**：
   - 展示后端返回的 `cuttable_list`（购物、非刚性订阅、云服务订阅、软件）及月均金额，每项可独立勾选（`role="checkbox"`），实时更新已选数量、月度可省总额并重调后端试算。
   - 展示 `deferrable_goals`（仅非死线且允许延后的目标），并提供跳转至 `#/goals` 的入口。
6. **复用 `ChartDetailSheet`**：点击走势图任意月份或「查看假设与证据」「口径与来源」，打开现有右侧 `ChartDetailSheet`，呈现逐月余额表、全部计算假设、`coverage.sources` 来源覆盖区间、警示信息与 `formula: plan-shock-v1`。

## 3. 诚实性、空态与 UI-BEAUTY-V1 对齐

- **单 `<h1>` / 单 `<main>` 与首屏克制**：页面内使用 `<h2>` 紧凑预设行 + 单一琥珀演示胶囊（「演示数据 · 估算非真实账户」），不再堆叠全宽 50px 橙色横幅或主区大块橙色警告卡；完整风险披露、6 条计算假设与来源覆盖统一收纳进 `ChartDetailSheet`。
- **可访问性与无障碍**：四格结果 KPI 外层配置 `aria-live="polite"`，装饰图标统一 `aria-hidden`，零裸写 `outline-none`，`1100px` 窄屏零横向溢出。
- **数据不足绝不伪造数字**：当工作区切换至 `真实数据`（`dataset=real`）或后端返回 `state === "empty"` / `unavailable_cause` 时，隐藏全部 KPI 数值、日期与图表，渲染 `EmptyState` 明确展示后端原因（如「真实账本尚未接入可动用资产、月供和必要订阅的规划快照；不会用演示数据代替」），并提供「切换到演示数据试算」与「查看缺失原因与口径」。
- **不编造恢复后结余增长**：若后端返回 `runway_months === null`（24 个月内不会见底），KPI 显示「未耗尽 / 24 月内无」，走势图在收入恢复后以水平线保守持平，并说明「不假设额外结余或投资收益」。

## 4. 真实浏览器 CDP 截图清单（`docs/shots-v45/`）

通过本地 Headless Chrome（CDP 协议直连，零额外依赖）对真实构建产物 `web/dist` 执行 DOM 点击交互并截屏（控制台 0 报错）：

| 截图 | 对应状态 | 关键视觉验证 |
|---|---|---|
| `docs/shots-v45/01-zero-shock.png` | 零冲击（深色） | 演示数据横幅、跑道「未耗尽」、月缺口 ¥0.00、可动用资产 ¥66,300、可削减清单与可推迟目标 |
| `docs/shots-v45/02-income-stop-6m.png` | 收入中断 6 月（深色） | 滑杆移至 6 个月、月缺口更新为 ¥5,345.92/月、曲线在前 6 个月下降并标出「中断结束 (6月)」参考线 |
| `docs/shots-v45/03-cuts-selected.png` | 收入中断 6 月 + 勾选削减项（深色） | 勾选「购物」「非刚性订阅」，显示「已选 2/4 · 省 ¥948.71/月」与「已计入削减」徽章 |
| `docs/shots-v45/04-severe-light.png` | 断收 6 月 + 5 万冲击 + 刚性 +15%（浅色） | 有限跑道 `2.7 个月`、具体见底日期 `2027-02-10`、红色高风险徽章与浅色主题对比度 |
| `docs/shots-v45/05-severe-with-sheet.png` | 强冲击 + 复用 `ChartDetailSheet`（深色） | 右侧抽屉完整呈现风险披露、6 条计算假设、来源覆盖明细与 `plan-shock-v1` 证据 |
| `docs/shots-v45/06-empty-insufficient-data.png` | 切换「真实数据」空态（深色） | `state=empty`，展示「数据不足，无法计算现金流跑道」，零假数字 |

## 5. 已知局限与后续项

- **演示快照恢复后正结余**：当前共享演示基线月收入（¥24,000）远高于总月流出（¥10,910.79），因此在演示数据下单独勾选削减项只改变恢复后月净支出并更新「已选削减」汇总，不会把本已「未耗尽」的跑道再延长；仅在赤字基线下 `runway_extension_months` / `prevents_depletion` 才会产生有限增量（UI 已完整接入该字段）。
- **浏览器预览垫片同步维护**：`web/src/lib/shock-preview.ts` 是 `internal/planning/shock.go` 在浏览器预览态的镜像，后续若 Go 公式演进需同步更新预览快照或改为录制的真实 Go 响应网格。
