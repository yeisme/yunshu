# 云枢 · 桌面应用（MyGo）

用 [egoist/mygo](https://github.com/egoist/mygo) 的 **web 模板**生成（`bunx mygo-cli init -template web web`）：Go 侧把服务 `mygo.Bind` 给页面，`mygo generate` 生成带类型的 TypeScript 客户端 `src/mygo.ts`。页面是 Vite + React + shadcn/ui，在 MyGo 窗口（macOS WKWebView）里跑，打成一个几 MB 的 `.app`。

本轮做了：Go 口径服务（内存 mock）、今日 / 目标 / 资产负债三页，以及 9 个业务组件。品牌徽记 42 个，图标映射 137 个；图表有 Recharts 5 类、ECharts 3 类，外加独立的稀疏图 SparseChart。

| 今日（演示数据） | 今日（真实快照：稀疏） |
|---|---|
| ![](docs/screenshots/today-demo-1440.png) | ![](docs/screenshots/today-real-1440.png) |
| **目标** | **资产负债** |
| ![](docs/screenshots/goals-1440.png) | ![](docs/screenshots/assets-liabilities-1440.png) |

另有深色与 420 宽截图：`docs/screenshots/today-demo-dark.png`、`today-real-420.png`。

## 怎么跑

```bash
bun install
bun run dev        # mygo dev：起 Vite，编译 Go，打开 MyGo 窗口，热更新
bun run build      # mygo build：build/darwin-arm64/Yunshu.app + .dmg
bun run dev:web    # 纯浏览器预览（没有 Go 桥，回放录下的 Go 响应，见下）
bun run generate   # Go 方法签名改了以后重新生成 src/mygo.ts
bun run snapshot   # 重录浏览器预览用的 Go 响应：go run . snapshot src/lib/go-snapshot.json
bun run check      # tsc --noEmit + go vet + go test
```

环境要求：Go ≥ 1.27、bun ≥ 1.4。本机是 `brew install oven-sh/bun/bun` 装的 bun 1.4.5。

## 版本（全部是 npm / Go 公开包）

| 层 | 包 | 版本 |
|---|---|---|
| 桌面框架 | github.com/egoist/mygo · mygo-cli · mygo-runtime | 0.10.0 |
| Go | go | 1.27.4 |
| 构建 | vite · typescript（严格模式，含 `noUncheckedIndexedAccess`） | 8.3.8 · 7.0.2 |
| UI | react · react-dom | 19.3.1 |
| 样式 | tailwindcss · @tailwindcss/vite · tw-animate-css | 4.3.5 · 4.3.5 · 1.4.0 |
| 组件 | shadcn CLI（preset `radix-vega`，neutral）· radix-ui · cmdk · vaul · cn | 4.23.0 · 1.8.1 · 1.1.1 · 1.1.2 · 0.5.2 |
| 表格 | @tanstack/react-table | 8.21.3 |
| 图表 | recharts（版本由 shadcn chart 锁定）· echarts（按需注册、SVG 渲染） | 3.8.0 · 6.1.0 |
| 图标 | lucide-react · simple-icons | 1.77.0 · 16.38.0 |

## 目录（模板既有约定：Go 与前端同在 web/ 根，前端代码在 src/）

```
web/
├── main.go            模板入口：Bind 四个服务、开窗口（+ `snapshot` 子命令）
├── model.go           口径类型（字段名 = spec/domain-model.md / aggregation.md / ui-contract.md）
├── plan_types.go      目标、负债、健康指标类型（design/plan-v10-goals.md §3、§8）
├── ledger.go          Ledger 口径服务：本月、同期、日/周/月、分类、待确认、流水、Today
├── planner.go         Planner（Goals / Simulate）与 BalanceSheet（Snapshot）
├── workspace.go       Workspace：当前数据集（真实快照 / 演示数据）
├── mockdata.go        内存 mock：真实 4 条账单 + 确定性生成的半年演示账本
├── mock/plan.json     目标与资产负债的演示快照（由 design/visual-v10 引擎导出，= plan §11 验收向量）
├── services_test.go   Go 单测：口径规则 + Simulate 复现 V2–V6、V13
├── snapshot.go        录 Go 真实响应给浏览器预览
├── mygo.config.ts     模板配置（bindings: src/mygo.ts，frontendDist: dist）
├── components.json    shadcn CLI 配置
└── src/
    ├── mygo.ts                 mygo generate 生成，勿手改
    ├── main.tsx · App.tsx      入口与外壳（侧栏、数据集切换、深浅色）
    ├── style.css               Tailwind v4 + shadcn 令牌（refs/03）+ 语义色（refs/05）
    ├── components/ui/          shadcn CLI 生成的 24 个组件
    ├── components/yunshu/      业务组件（9 个 + EntriesTable）
    │   └── charts/             Recharts 与 ECharts 图
    ├── pages/                  Today · Goals · AssetsLiabilities · Ledger · Placeholder
    └── lib/                    format · brands · icons · theme · chart-theme · go（调用 hook）· mygo-preview
```

## 前端怎么调 Go

Go 侧（`ledger.go`）：

```go
// Today is GET /ui/today (ui-contract §2): one call for everything the today page shows.
func (Ledger) Today() (TodayScreen, error) { ... }
```

`mygo generate` 生成（`src/mygo.ts`）：

```ts
export const Ledger = {
  today: bind<[], TodayScreen>("Ledger.Today", () => []),
  entries: bind<[string, string, string, number], EntriesPage>("Ledger.Entries", ...),
  ...
}
```

页面（`src/pages/Today.tsx`、`Goals.tsx`）：

```ts
const today = useGo(() => Ledger.today(), [version]);              // 数据集切换后 version+1，重新调 Go
Planner.simulate(goalId, pace, 0).then(setRes);                    // 目标页滑块：每次拖动调一次 Go，不落库
```

已绑定的方法：

- `Ledger`：Today、MonthSpend、Compare、DailyExpense、WeeklyExpense、MonthlyTrend、CategoryBreakdown、PendingQueue、Entries
- `Planner`：Goals、Simulate
- `BalanceSheet`：Snapshot
- `Workspace`：Info、SetDataset

`bun run dev` 时，Go 日志会打出每个真实调用（`bound call Ledger.Today (dataset=real)`）。

**浏览器预览**：纯浏览器里没有 `window.mygo`，`src/lib/mygo-preview.ts` 会装一个垫片，回放 `go run . snapshot` 录下的同一批 Go 服务的真实响应。这样截图、`dev:web` 都不靠手写数据，界面也会标「浏览器预览」。在 MyGo 窗口里，这个垫片不会被加载。

## 数据：两个 mock 数据集（都在 Go 内存里）

- **真实快照**（默认）：2026-11-20 导入的 4 条腾讯云账单。本月 ¥1,197.50，其中待确认 ¥21.50 不计入；上月无记录，显示「不可比」；6–10 月来源未覆盖，画成缺口；没有收入口径，所以「占可支配」显示「算不出」。
- **演示数据**：按 v10 演示画像（月均支出约 ¥9,600 含房租）确定性生成，时间从 2026-05-01 到 2026-11-21。可比月份、有 3 笔待确认，微信账单只覆盖到 11-18，所以来源是 2/3（部分覆盖）。
- **目标 / 资产负债**：返回 `design/visual-v10` 规划引擎导出的快照，数值等于 `design/plan-v10-goals.md` §11 的验收向量（V2–V16）。`Simulate`（G3/G4/G5）在 Go 里现算，单测核对 V2–V6。

口径纪律都在 Go 里实现，组件不重算金额：

- 只计 confirmed；pending 与 excluded 单列。
- 北京时间切日；退款是负向抵减。
- 未知是 null 不是 0；上月无记录不给百分比。
- 来源未覆盖的日、月是缺口，不画成 0。

## 组件库（src/components/yunshu）

| 组件 | 主要 props | 说明 |
|---|---|---|
| `KpiCard` | `label, icon, value, badge, conclusion, footnote, visual, unknown` | 五层：label → 大数字 → 右上徽章 → 结论 → 注脚；`visual` 槽放 sparkline / donut |
| `DeltaBadge` | `state: up\|down\|flat\|not_comparable, deltaMinor, ratio, reason, upIsGood` | 色 + 图标 + 文字三编码；不可比时不出百分比；`deltaStateOf(comparison)` 直接吃口径结果 |
| `GoalProgressRing` | `pct, paidPct, size, stroke, tone, label, sublabel` | 「已完成」实弧（已付更深 + 已存）+「还差」虚线弧 |
| `HealthGauge` | `title, formula, format, green, red, higherIsBetter, max, points[]` | 红黄绿阈值条 + 每个时点一个游标，下方「现在 / 买车后 / 买房后」三列 |
| `SparseChart` | `points[]{key,label,state,value,note,highlight}, height, format, valueLabels, shareBase` | 五态：observed 实心、open 进行中虚线、no_record 断线、future 虚框、gap 缺口斜线；`sparseBarShape()` 把同一语法给 Recharts 用（含超大柱断口） |
| `BrandIcon` | `merchant, categoryId, size, match` | 三级降级：simple-icons 图形 → 品牌色首字 → 分类图标；title 写识别路径 |
| `StatusBadge` | `status: confirmed\|pending\|anomaly\|future\|no_record\|excluded, reason, compact` | 五态（+ 不计入），图标 + 文字，pending_reason 翻成中文 |
| `EmptyState` | `variant: no_source\|empty_period\|unavailable\|not_configured, title, description, actionLabel, onAction` | 图标 + 标题 + 说明 + 一个动作，对应 ui-contract 的 coverage_state |
| `MoneyCell` | `minor, currency, direction, signed, whole, muted, struck` | 右对齐、tabular-nums、分转元；非 CNY 打 ISO 代码；null 显示「—」 |
| `EntriesTable` | `rows: EntryRow[], pageSize` | TanStack Table：排序、搜索、状态筛选、列显隐、按分类分组（组内只合计已确认） |

**图表**：

- Recharts：日支出柱 + 累计面积（双轴，`DailySpendChart`）、分类横条、净值曲线（资产在 0 上、负债在 0 下）、sparkline、donut。
- ECharts：逐日日历热力、分类树图、占可支配仪表盘（`EchartsPanels`，只在今日页按需加载）。
- 周对比与近 6 月用 `SparseChart`。
- 所有图都有空态、稀疏态、hover tooltip，数值精度到分（整元时省 `.00`）。
- 主题从 shadcn 令牌派生；深浅色跟随 `prefers-color-scheme`，也可手动固定。

## 品牌与图标

**品牌**（`src/lib/brands.ts`，42 个）：

- 27 个用 simple-icons 的真实品牌 path：微信、支付宝、淘宝、阿里云、百度、美团、山姆、麦当劳、星巴克、Apple、Apple Music、iCloud、Netflix、Spotify、哔哩哔哩、网易云音乐、抖音、小米、华为、QQ、12306、携程、知乎、微博、小红书、快手、字节跳动。
- 15 个 simple-icons 没收录（多为国内品牌），走第 2 级「品牌色 + 首字」：腾讯云、滴滴、京东、盒马、Adobe、爱奇艺、优酷、Keep、WPS、拼多多、中国移动、国家电网、自如、招商银行、瑞幸。
- **识别链**：`normalizeMerchant` 先做 NFKC、小写，去「有限公司 / 科技 / 旗舰店 / 括号」等后缀；然后依次试精确（品牌名或键）→ 别名 → 模糊（包含任一名字、≥2 字、最长者胜）。都不中就是 none，BrandIcon 降到分类图标。只在本机识别，商户名不出网。

**图标**（`src/lib/icons.ts`）：`design/visual-v9/icons-gallery.html` 的 138 个 symbol，去重后 137 个，全部按 lucide-react 1.77 的真实导出核对过，没有缺失。`ICONS` 按用途分组（导航、状态、趋势、数据、动作、分类、资产、主题），页面按用途取图标。

## 和委托原文不一样的地方（以及为什么）

1. **结构跟 MyGo 模板走**：前端代码在 `src/`，不是 web 根下的 `components/`、`lib/`、`pages/`。锁文件是 `bun.lock`（模板用 bun）。
2. **React 19 而不是 18**：当前 shadcn CLI 生成的组件不再用 forwardRef，依赖 React 19「ref 是普通 prop」。在 18 下，Radix 的 `asChild` 触发器（tooltip、下拉菜单）会拿不到 DOM 引用。
3. **mock 在 Go 里，不在 `lib/mock.ts`**：按纠正后的要求，数据由 Go 服务给。前端唯一的数据文件是浏览器预览回放用的 Go 响应录音。
4. **没有引 Three.js**：这三页没有 3D 视图。3D 页留到需要时再按需 dynamic import。
5. **TanStack Table 锁在 v8**：npm latest 已是 v9，API 不同；委托写的是 v8。
6. **shadcn 初始化用 `npx` 并去掉代理变量跑**：bun 和 CLI 自带的代理 agent 连 `ui.shadcn.com/init` 都会被断开；Node 直连正常。生成物仍是官方 CLI 写的。
7. **没有 ESLint**：模板不带。用 `tsc` 严格模式 + `noUnused*` + `go vet` + `go test` 做 `bun run check`。

## 最没把握的三件事

1. **口径层在 Go 里重写了一遍**（`ledger.go`）。规则照 spec 写，也有单测，但真正的后端如果另有实现，两边必须用同一组验收向量对账，否则会出现「前端预览对、后端不对」。
2. **目标与资产负债是快照，不是 Go 现算**：只有 Simulate（G3–G5）在 Go 里。容量计划 G10、可行性 G11、买后健康指标来自 v10 设计引擎的导出值，改目标参数不会联动。
3. **签名与权限**：`mygo build` 目前是 ad-hoc 签名。没有 Apple 证书时，每次构建 macOS 都会重新询问权限；公证、自动更新都还没配置（mygo.config.ts 里 identifier 仍是 com.example.yunshu）。
