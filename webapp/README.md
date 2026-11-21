# 云枢 webapp（v11 前端工程）

纯前端工程，**没有后端**：Vite + React 18 + TypeScript（strict）+ Tailwind CSS v4 + shadcn/ui。
三页主屏（今日 / 目标 / 资产负债）+ 只读账本页；数据来自 `src/lib/mock.ts`（字段名逐字对齐 `spec/domain-model.md`），
所有数字都由 `src/lib/aggregation.ts` 按 `spec/aggregation.md` 现算，没有手写合计。

> 与仓库里 `web/` 的关系：`web/` 是上一轮按 MyGo 模板落的 Go 桌面工程，本轮**不动它**。
> 本工程的口径层逐函数移植自 `web/ledger.go` 与 `web/planner.go`，开发时拿 `web/` 里 Go 服务录下的响应逐字段对过（79 组、0 差异）。

## 启动

```bash
pnpm install
pnpm dev        # http://localhost:5174   加 ?dataset=demo 直接看演示数据集
pnpm build      # tsc --noEmit && vite build
pnpm lint       # ESLint 9 flat config，0 error 0 warning
pnpm verify     # 32 条自检：mock 字段 ⊆ spec、今日页口径、plan-v10 验收向量
pnpm preview    # http://localhost:4174（先 build）
```

Node `^20.19 || >=22.12`（Vite 8 的要求；开发用 26.13），pnpm 12。

## 技术栈（实装版本，见 `pnpm-lock.yaml`）

| 用途 | 包 | 版本 |
|---|---|---|
| 框架 | react / react-dom | 18.3.1 |
| 构建 | vite / @vitejs/plugin-react | 8.3.8 / 6.3.0 |
| 语言 | typescript（strict + noUncheckedIndexedAccess） | 5.9.3 |
| 样式 | tailwindcss / @tailwindcss/vite / tw-animate-css | 4.3.5 / 4.3.5 / 1.4.0 |
| 组件 | shadcn CLI（radix 底座、vega 预设）/ radix-ui / cn / class-variance-authority | 4.23.0 / 1.8.1 / 0.5.2 / 0.7.1 |
| 图表 | recharts（5 类）/ echarts（3 类，按需引入） | 3.8.0 / 6.1.0 |
| 表格 | @tanstack/react-table | 8.21.3 |
| 图标 | lucide-react / simple-icons | 1.76.0 / 16.38.0 |
| 检查 | eslint / typescript-eslint / eslint-plugin-react-hooks / eslint-plugin-react-refresh | 9.39.5 / 8.73.0 / 7.1.1 / 0.5.8 |

没有 Three.js：本轮三页用不到 3D；以后要加，只许 `import()` 动态加载。

## 目录

```
src/
  main.tsx                    ThemeProvider → TooltipProvider → WorkspaceProvider → App
  App.tsx                     侧栏导航 + hash 路由（#/today #/ledger #/goals #/balance）+ 数据集 / 深浅色切换
  pages/                      Today · Goals · AssetsLiabilities · Ledger（只读）· Placeholder（订阅 / 设置，写明为什么还没做）
  components/ui/              shadcn CLI 生成的 24 个原语（CLI 所有，不手改）
  components/yunshu/          九个业务组件 + EntriesTable（TanStack）+ delta.ts
  components/yunshu/charts/   Recharts：DailySpendChart · Sparkline · Donut · CategoryBars · NetWorthChart
                              ECharts：EchartsPanels（日历热力 · 矩形树图 · 仪表盘，今日页懒加载）
  components/ThemeProvider.tsx · WorkspaceProvider.tsx
  lib/
    contract.ts               契约类型（snake_case，= spec/ui-contract.md 形状）
    mock.ts · mock-plan.json  两份数据集 + v10 规划快照
    aggregation.ts            spec/aggregation.md §1–§9：mtd / 同期比较 / 日 / 周 / 月 / 分类 / 待确认 / 覆盖 / 占可支配
    planner.ts                plan-v10 G3/G4/G5 Simulate（实时算），目标与资产负债快照
    api.ts                    页面唯一的数据入口：Ledger · Planner · BalanceSheet · Workspace
    use-api.ts · workspace.ts · theme.ts · chart-theme.ts · format.ts · brands.ts · icons.ts · utils.ts
scripts/verify.mjs            pnpm verify（借 Vite 的 SSR 加载执行 src/lib，不引新依赖）
docs/screenshots/             CDP 实截（DPR 2）：三页 × 深浅色 + 真实快照 + 420 窄屏 + 账本
```

## 数据流与换后端

```
pages ──> lib/api.ts ──> aggregation.ts / planner.ts ──> mock.ts（LedgerEntry / Account / Category / Source）
           Ledger.today()            GET /ui/today
           Ledger.entries(f,t,s,n)   GET /ui/ledger
           Planner.goals()           GET /ui/goals
           Planner.simulate(g,p,r)   POST /plan/simulate（纯计算，不落库）
           BalanceSheet.snapshot()   GET /ui/balance-sheet
```

后端就绪后只换 `api.ts` 里的实现（`fetch`），返回形状由 `contract.ts` 固定，页面和组件不用改。
每次返回都 `structuredClone` 一份，模拟过了一次网络：页面改返回值不会污染 mock。

两份数据集（右上角切换，或 `?dataset=demo`）：

- **真实快照** `real`：2026-11-20 导入的 4 条腾讯云账单。上月无记录 → 「不可比」，不出百分比；没有工资入账 → 占可支配「算不出」。
- **演示数据** `demo`：2026-05-01 起确定性生成的 476 条账目（64 位 LCG，种子 20261121，与 Go 版逐条相同），
  含 3 笔待确认、1 笔不计入、1 笔未归类，微信账单只覆盖到 11-18（来源覆盖 2/3）。

口径要点（都有断言）：只算 confirmed；退款记负；pending / excluded 永不进合计；业务日按 Asia/Shanghai；
区间 [from, to) ∩ (−∞, as_of]；没有来源覆盖的日 / 月是缺口（null），不画成 0；上月为 0 → zero_base，不给百分比。

## 九个业务组件（`src/components/yunshu/`）

| 组件 | props |
|---|---|
| `KpiCard` | `label` `value` `icon?` `badge?` `conclusion?` `footnote?` `visual?` `unknown?`（未知时显示「—」而不是 0） |
| `DeltaBadge` | `state: up\|down\|flat\|not_comparable` `deltaMinor?` `ratio?` `reason?` `upIsGood?`；`delta.ts` 的 `deltaStateOf(comparison)` 负责把口径状态翻成徽章状态 |
| `GoalProgressRing` | `pct` `paidPct?`（已付段）`size?` `stroke?` `tone?` `label?` `sublabel?` |
| `HealthGauge` | `title` `formula` `format` `green` `red` `higherIsBetter?` `max` `points: {label, date?, value, tier}[]`；游标在真实位置，标签自动推开 + 引线，不互相压 |
| `SparseChart` | `points: {key, label, state, value, note?, highlight?}[]` `format` `compactFormat?`（柱太窄放不下到分的标签时用，如 ¥1.16万；悬停仍到分）`ariaLabel` `height?` `valueLabels?` `shareBase?` `legend?`；另导出 `SparseBar` 给 Recharts `<Bar shape>` 用 |
| `BrandIcon` | `merchant` `categoryId?` `size?: sm\|md\|lg` `match?` |
| `StatusBadge` | `status: confirmed\|pending\|excluded\|anomaly\|future\|no_record` `reason?`（待确认原因译成中文）`compact?` |
| `EmptyState` | `variant: no_source\|empty_period\|unavailable\|not_configured` `title?` `description?` `actionLabel?` `onAction?` `compact?` |
| `MoneyCell` | `minor`（整数分，null = 未知）`currency?` `direction?` `signed?` `whole?` `muted?`（待确认）`struck?`（不计入） |

稀疏五态（`SparseChart` / `SparseBar` 共用）：observed 实心 · open 进行中虚线顶 · no_record 断线短横 · future 虚框 · gap 缺口斜线。
每张图都有空态、稀疏态、悬停提示，金额精确到分（轴刻度取整；柱顶标注到分，420 宽这类窄屏放不下时缩成 ¥1.16万，悬停提示始终到分）。

## 品牌识别（`src/lib/brands.ts`）

42 个品牌（27 个有 simple-icons 字形，15 个用品牌色首字，如腾讯云、京东、滴滴、拼多多、招商银行）。

识别链 `recognizeBrand(merchant)`：先规范化（NFKC、小写、去「有限公司 / 旗舰店 / 括号」等后缀与标点），然后
**精确**（品牌名或键）→ **别名**（如「财付通」→ 微信、「金拱门」→ 麦当劳）→ **模糊**（包含任一名字、≥ 2 字、最长者胜）→ **降级**（none）。
`BrandIcon` 三级显示：品牌字形 → 品牌色首字 → 分类 Lucide 图标；`title` 里写识别路径（精确 / 别名 / 模糊），方便查误识别。
图标库 `src/lib/icons.ts`：137 个语义名 → Lucide 组件。

## 关键决定

1. **React 18，不升 19。** 卡片要求 18；但 shadcn v4 生成的组件是不转发 ref 的函数组件（按 19 写的），
   在 18 下用 Radix 的 `asChild` 包它们会丢 ref（弹层定位错）。所以业务代码里不对 shadcn 组件用 `asChild`：
   列选择菜单直接把 `buttonVariants()` 给 `DropdownMenuTrigger`；数据集说明用原生 `title`。
2. **TypeScript 5.9**：typescript-eslint 8 只支持 < 6.1。
3. **业务组件放 `components/yunshu/`，不放 `components/ui/`**：`ui/` 归 shadcn CLI 管（再跑 `shadcn add` 会覆盖），
   官方 dashboard-01 也把组合件放在 `components/` 下。
4. **ECharts 按需引入 + 懒加载**：只注册热力 / 树图 / 仪表盘 + SVG 渲染器；最大块约 525 kB（gzip 178 kB，主体是 zrender），
   `chunkSizeWarningLimit` 设 600 kB 并在 `vite.config.ts` 写明原因。
5. **系统字体栈**（-apple-system / PingFang SC），删掉 shadcn init 自带的 Inter 网络字体。
6. **Fast Refresh 干净**：hook / context 放 `.ts`，Provider 放 `.tsx`；`useApi` 的 loading 由「请求键 ≠ 已落地键」推出，effect 里不同步 setState。

## 已知限制

- 账本只读：确认、标不计入、改分类要后端的 `expected_revision` 与审计，下一轮接。
- 「订阅」「设置」是占位页，页面上写明了原因（订阅识别至少要两期相邻扣费）。
- 目标与资产负债是 v10 引擎导出的快照（`mock-plan.json`），只有 Simulate 实时计算。
- 数据集切换只在内存里，刷新回到「真实快照」（用 `?dataset=demo` 固定）。
- 演示数据集 476 条里有 1 条发生在 as_of（11-21 15:00）之后，按口径不进列表，所以账本显示「共 475 笔」。
