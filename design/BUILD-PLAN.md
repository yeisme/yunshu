# 云枢 MyGo 双形态施工方案

任务编号：T-yunshu-v13-buildplan

本方案把现有 MyGo 桌面工程收敛为 native UI 与 webview 的可施工分工，定义共享数据、路由、状态保持、性能预算、重复工程收口和阶段验收。本文只写设计与施工方案，不修改实现代码。

## 0. 三行结论

1. 这项工作是把已经能运行的 MyGo web 工程收敛成一个有明确边界的双形态桌面产品，并给出可以逐阶段验收的施工顺序。
2. 当前权威运行工程是 web/。它有四个 Go 绑定服务和 React 19 页面。webapp/ 是 React 18 + Vite 的重复工程，包含可迁移的对账向量和前端口径实现。
3. 采用单窗口、native 路由统筹、Today 与系统集成使用 native，其余复杂数据密集页面保留 webview，所有业务数据都经同一组 Go 服务，最后归档并删除重复工程。

## 1. 目标、约束与术语

### 1.1 目标

- 让第一次接手的人知道每一个页面属于哪一种 UI 形态。
- 让 native 与 webview 使用同一份数据和同一套统计口径。
- 让窗口切换、深链、通知点击和浏览器预览有明确的状态规则。
- 让施工人员可以用命令验证每个阶段是否完成。
- 提前暴露 MyGo native 绘图、路由和 webview 状态保留的技术风险。

### 1.2 范围约束

- 本轮只交付 design/BUILD-PLAN.md。
- 不修改 web/、webapp/、docs/ 或 spec/。
- 不重新设计业务字段、统计公式或视觉基准。
- 不把设计稿中的 Android 或移动端页面直接当成本阶段桌面实现范围。
- 不让 native 和 webview 各自发展第二套生产 aggregation 实现。

### 1.3 术语

| 术语 | 定义 |
|---|---|
| native UI | MyGo 的 Go ui 包渲染的 GPU 原生界面，不启动 webview |
| webview | MyGo 窗口中的浏览器渲染面，承载现有 React 页面 |
| Go service | web/main.go 通过 mygo.Bind 暴露的业务服务 |
| route owner | 持有主窗口当前路径、查询参数和历史栈的唯一模块 |
| data envelope | 业务响应中携带请求、时间、覆盖度、公式版本和告警的统一外壳 |
| web surface | 按路径创建并长期保留的 webview 内容实例 |

## 2. 已确认现状

### 2.1 权威工程 web/

- web/go.mod 使用 Go 1.27.3 和 github.com/egoist/mygo v0.10.0。
- web/main.go 第 24 至 41 行绑定 Ledger、Planner、BalanceSheet、Workspace，然后创建 StateKey 为 main 的窗口。
- web/main.go 当前窗口入口为 URL 根路径，由同一窗口加载页面。
- web/src/App.tsx 第 13 至 39 行已有 Today、Goals、AssetsLiabilities、Ledger 和 Placeholder 的懒加载路由。
- web/src/mygo.ts 是生成的类型化 IPC 客户端，前端页面通过它调用 Go 绑定。
- web/package.json 已有 build、generate、build:web、typecheck 和 check 命令。
- web/README.md 第 70 至 105 行说明页面使用生成的 typed client 调 Go，并支持 Go snapshot 回放。
- web/README.md 第 120 至 141 行列出了业务组件、Recharts、ECharts 和 SparseChart。

### 2.2 重复工程 webapp/

- webapp/ 是 React 18 + Vite 工程，拥有自己的页面、组件、mock、aggregation 和 planner。
- webapp/src/lib/aggregation.ts 逐函数移植了 Go 口径，适合作为迁移向量和差异检测来源。
- webapp/src/lib/planner.ts 移植了规划模拟向量。
- webapp/scripts/verify.mjs 检查字段契约、今日口径、planner 验收向量和净值。
- 现有记录显示 Go 与前端有 79 组对账向量、0 组差异。施工时必须把这些向量变成 web/ 的 Go 测试或 JSON fixture。

### 2.3 MyGo 官方能力核对

- docs/native.md 说明 native UI 使用 GPU 绘制，macOS 使用 Metal，不启动 webview。
- docs/ui/README.md 说明一个窗口可以混合 native UI 和 webview。
- native 布局包含 ui.Row、ui.Column、ui.Grid，语义接近 flexbox 和 CSS grid。
- ui.List 和 ui.Table 只构建可见行，支持虚拟化相关能力，适合长表。
- github.com/egoist/mygo/ui/chart 提供坐标轴、Line、Area、Pie、Sector、SliceAt 和 MinMax 等能力。
- ui.Element.Draw 和 ui.Painter 提供 FillPath、StrokePath、SVG path、渐变和命中测试。
- ui.NewTester 支持无窗口查找文字、点击、输入、滚动、按键、暗色切换、resize、无障碍树和 snapshot。
- mygo.Theme.IsDark、OnUpdated、SetSource 支持系统主题跟随。
- ui.Router 支持 path、query、history、back 和 forward。mygo.App.OnOpenURL 可接收 mygo:// 深链。
- webview 应在窗口创建时建立，隐藏时保留 DOM、滚动位置和页面状态，不能在 view frame 中反复创建。

# A. 双形态分工

## A.1 一句话结论表

| 页面或能力 | 形态 | 一句话理由 |
|---|---|---|
| 今日 /today | native | 高频打开、数据量小、需要秒开且适合系统级反馈 |
| 应用壳、侧栏、工具栏 | native | 路由、快捷键和窗口级状态必须由宿主统一控制 |
| 菜单栏、托盘菜单 | native | 直接接入 macOS 系统生命周期，不依赖网页加载 |
| 通知、通知点击后的确认浮层 | native | 系统通知和短操作需要低延迟、可预测焦点 |
| 文件选择、导入确认、危险操作确认 | native | 使用原生对话框和键盘可达的短流程 |
| 账本 /ledger | webview | 分组、筛选、编辑和虚拟滚动复杂度高，复用现有 web 代码 |
| 回顾 /review | webview | 多筛选、对比和可组合图表依赖浏览器生态 |
| 订阅 /subscriptions | webview | 生命周期表、分组和批量操作已有 React 组件基础 |
| 目标 /goals | webview | 规划表单、时间轴和多状态面板已有 React 组件 |
| 资产负债 /balance | webview | 图表密集，需要保留 ECharts、Recharts 和 3D 交互 |
| 多维表格视图 | webview | 分组、筛选、虚拟列、拖拽列和视图配置不应在 Go 重写 |
| 复杂图表 | webview | ECharts/Recharts 已覆盖 tooltip、缩放和组合图层 |
| Three.js 三维视图 | webview | 需要 WebGL、动态资源和相机交互 |
| Quick Look 预览 | native 宿主加 webview 内容 | 宿主管理窗口和焦点，内容复用网页预览 |

## A.2 明确边界

- native 负责应用壳、Today、系统集成和短流程反馈。
- webview 负责表格、复杂筛选、富交互图表、3D 和已有 React 页面。
- native 不复制 Ledger、Planner 或 BalanceSheet 的统计公式。
- webview 不直接读取本地文件或绕过 IPC 访问另一份数据。
- 同一页面不会同时出现两套生产计算结果。若 native 叠加 webview 浮层，数值仍来自同一个 Go 响应。

## A.3 统一数据路径

1. Go service 是业务数据的唯一事实源。
2. native Today 直接调用同一个 Go service 方法。
3. webview 通过生成的 web/src/mygo.ts 类型化 IPC 调用同一个方法。
4. Go service 返回同一份字段、同一份公式版本和同一份覆盖度状态。
5. native 和 webview 不得在生产路径中各自实现 aggregation。
6. webapp/ 的 aggregation 只在迁移期作为对账参考，收口后不再运行。

## A.4 统一响应外壳

所有查询响应必须带有以下语义字段。真实 Go 字段名若由生成器转换，必须在契约映射表中登记。

| 字段 | 类型 | 约束 | 用途 |
|---|---|---|---|
| request_id | TEXT | NOT NULL，单次请求唯一 | 关联日志、重试和 UI 状态 |
| as_of | TEXT RFC3339 | NOT NULL | 说明统计截止时刻 |
| timezone | TEXT IANA | NOT NULL | 解释日期边界 |
| data_scope | TEXT | NOT NULL | 说明 workspace、账户和筛选范围 |
| state | TEXT | enum complete/partial/empty/error | 顶层 Envelope 四态 |
| coverage | OBJECT | covered_days/missing_ranges/sources | 说明来源是否完整 |
| formula | TEXT | NOT NULL | canonical 口径版本 |
| refs | ARRAY<TEXT> | 可为空 | 指向账目、读数或导入批次 |
| warnings | ARRAY<TEXT> | 可为空 | 展示缺口、延迟或重复风险 |
| error | OBJECT/null | error 时必填 | code、message、retryable |

## A.5 路由与深链

- route owner 是 native 宿主的 ui.Router。
- webview 只接收当前路径和查询参数，不拥有主窗口 history。
- 推荐深链格式如下。

~~~text
mygo://today
mygo://ledger
mygo://ledger/entry/led_123
mygo://review?from=2026-11-01&to=2026-11-30
mygo://subscriptions?renews_before=2026-12-31
mygo://goals/goal_trip
mygo://balance
~~~

- OnOpenURL 收到深链后先解析、校验参数，再交给 route owner。
- 不存在的实体打开对应页面的 empty/error 状态，并保留原始深链在日志中。
- 通知点击、菜单项、快捷键和网页内部导航都调用同一个 navigate(intent) 入口。
- 单窗口换内容是默认路径。只有 Quick Look 或需要独立生命周期的导入流程才新建窗口。

## A.6 窗口状态保持

- webview handle 在 window 创建时建立，按路由缓存。
- 路由离开时隐藏 webview，不销毁 DOM。
- 每个 web surface 保留滚动位置、筛选条件、表格列状态、图表缩放和 3D camera。
- Go 数据变更通过事件或显式 invalidation 使可见 surface 重新查询。
- 路由 intent 带有 source、request_id 和可选 focus，避免通知点击覆盖用户正在编辑的表格。
- 程序重启时只恢复最近路由和非敏感 UI 偏好。编辑中的未提交表单恢复策略仍为待定，需产品拍板。

# B. Native Today 施工方案

## B.1 组件树伪代码

Today native 的施工布局采用 64%/36% 发丝线双栏。左栏放本月已确认支出、同期比较、sparkline 和最近 3–6 笔，右栏放分类占比细环、来源覆盖或待确认队列。预算、收入、应急金和长期目标没有 v1 真实口径，在对应数据可用前显示 unavailable，不得替换主 KPI。

以下伪代码表达责任和数据边界，不是可直接编译的实现。

~~~go
func (app *DesktopApp) view(c *ui.Context) {
    ui.Row(c).Fill().AlignItems(ui.Stretch).Children(func() {
        app.sidebar(c)
        ui.Column(c).Grow(1).AlignItems(ui.Stretch).Children(func() {
            app.toolbar(c)
            switch app.router.Path() {
            case "/today":
                app.todayNative(c)
            default:
                ui.WebView(c, app.webSurface(app.router.Path())).Grow(1)
            }
        })
    })
}

func (app *DesktopApp) todayNative(c *ui.Context) {
    state := app.todayState()
    ui.Scroll(c).Children(func() {
        ui.Column(c).Padding(24).Gap(16).Children(func() {
            app.todayHeader(c, state)
            ui.Row(c).Gap(12).Children(func() {
                app.kpiCard(c, "本月支出", state.monthSpend)
                app.kpiCard(c, "可用余额", state.availableBalance)
                app.kpiCard(c, "待处理", state.pendingCount)
            })
            ui.Row(c).Gap(16).Children(func() {
                app.spendSparkline(c, state.spendSeries)
                app.categoryDonut(c, state.categorySlices)
            })
            app.recentEntries(c, state.recentEntries)
            app.todayActions(c, state.actions)
            app.coverageNotice(c, state.coverage)
        })
    })
}
~~~

## B.2 组件责任

- AppShell 负责根布局、窗口尺寸和 route owner。
- Sidebar 负责导航 intent，不直接写 history。
- Toolbar 负责 workspace、日期范围、刷新和系统菜单入口。
- TodayHeader 负责 as_of、timezone 和数据覆盖状态。
- KpiCard 负责标题、主数字、单位、比较徽章、加载态和空态。
- SparklineCard 负责短序列图，不负责聚合。
- CategoryDonutCard 负责分类切片显示，不负责计算百分比。
- RecentEntries 只显示最多三笔，点击后发送 ledger entry intent。
- CoverageNotice 负责 complete、partial、empty、error 四态。
- ActionBar 负责导入、打开账本、打开回顾等 route intent。

## B.3 数据输入与缺字段行为

| Today 区块 | Go service 入口 | 必填字段 | 缺字段或失败时 |
|---|---|---|---|
| 本月支出 KPI | Ledger.MonthSpend | amount_minor、currency、as_of、formula | 显示破折号和数据不足，不显示 0 |
| 本月已确认支出 KPI | Ledger.MonthSpend | amount_minor、currency、as_of、formula | v1 无预算/收入口径，不显示可支配结余或储蓄率 |
| 待处理徽章 | Workspace.Pending | pending_count、source_refs | 显示破折号，保留刷新动作 |
| 支出 sparkline | Ledger.DailySpend | date、amount_minor、state | 缺失日期为 gap，不插入零 |
| 分类 donut | Ledger.CategoryTotals | category_id、label、amount_minor | 无分类显示未分类，无数据显示 empty |
| 最近三笔 | Ledger.Recent | entry_id、occurred_at、merchant、amount_minor、status | 缺商户显示未命名 |
| 来源提示 | 所有查询 envelope | state、coverage、warnings、refs | partial 显示提示条，error 显示重试 |

## B.4 Widget 组合

- 外层使用 ui.Row 和 ui.Column。Today 不使用普通 Scroll 承载无限列表。
- KPI 卡使用 ui.Column、圆角背景、标题文本、主数字文本、对比徽章和辅助文本。
- 主数字字号为 30 DIP，区块标题 16 DIP，正文 14 DIP，辅助文本 12 DIP。
- 徽章使用带颜色语义的 ui.Label 或同等文本元素，颜色来自既有设计 token。
- 最近三笔是固定短列表，可以使用 ui.Column。将来超过 50 行时改用 ui.List。
- 交互动作使用 ui.Button，动作只发 route intent 或调用明确的 Go command。
- 每个卡片提供可访问名称，数字和单位不能只依赖颜色表达。

## B.5 Native 图表结论

结论：native 可以画 Today 所需的 sparkline 和环形进度，不需要因为缺少绘图能力而退回 webview。

官方依据如下。

- MyGo UI chart 文档提供 chart.NewTime、chart.NewBand、chart.Line、chart.Pie、chart.Sector、chart.SliceAt 和 chart.MinMax。
- MyGo drawing 文档提供 ui.Element.Draw、ui.Painter、FillPath、StrokePath、SVG path parsing、渐变、虚线和 hit testing。
- 官方 UI README 将 chart 和 drawing 作为 native UI 能力的一部分。

施工选择如下。

- sparkline 使用 time/band scale 加 line mark。缺口用 NaN 或 null 形成断线。
- 环形进度使用 Pie 和 Sector。百分比先由 Go aggregation 计算，native 只负责布局和绘制。
- 长序列先由 Go 返回 MinMax 降采样结果，Today 不携带原始百万点。
- 需要品牌化路径时实现最小 ui.Element.Draw 自绘组件，并覆盖点击命中测试。
- 如果 MyGo v0.10.0 的 chart API 与官方 main 分支有偏差，P1 先编译 spike。未确认前不得承诺签名兼容。

## B.6 Liquid Glass、字体和主题

- Liquid Glass 只用于通知 popover、popover menu、toolbar accessory、短确认 HUD 和 Quick Look 浮层。
- 正文、KPI 卡、表格背景、主图表容器保持不透明，保证数字对比度和截图稳定性。
- 字号阶梯固定为 30/16/14/12 DIP。字体家族跟随现有品牌 token，native 与 webview 使用同一组字重和颜色语义。
- 主题默认 ThemeSystem。监听 mygo.Theme.OnUpdated，收到变化后刷新 native 状态和 webview 的 prefers-color-scheme。
- 不在 native 侧复制一套深色颜色常量。颜色从共享 token 生成，缺 token 时记录待定项。

## B.7 无窗口测试

测试对象是 view 和状态转换，不启动真实窗口。

~~~go
func TestTodayShowsPendingAndCoverage(t *testing.T) {
    app := newTestApp(todayFixture())
    tt := ui.NewTester(app.view, 900, 640)
    if err := tt.FindText("本月支出"); err != nil { t.Fatal(err) }
    if err := tt.FindText("数据不足"); err != nil { t.Fatal(err) }
    if err := tt.Click("打开账本"); err != nil { t.Fatal(err) }
    if got := app.router.Path(); got != "/ledger" { t.Fatalf("route=%s", got) }
}
~~~

必须覆盖以下测试矩阵。

| 测试 | 断言 |
|---|---|
| complete fixture | KPI、sparkline、donut 和最近三笔出现 |
| empty fixture | 显示空态，金额不伪装成零 |
| partial fixture | 显示 coverage notice 和 source warning |
| error fixture | 显示重试，错误不会被吞掉 |
| dark mode | ThemeSystem 切换后文字和浮层对比度满足 token |
| resize | 900x640 和窄窗口下无布局崩溃 |
| button route | 点击每个 Today 动作只产生一个 route intent |
| accessibility | 主数字、单位、徽章和图表有可读名称 |
| snapshot | complete、empty、partial、dark 四个稳定快照 |

# C. Webview 侧施工方案

## C.1 分层边界

保留 web/src 的 pages、components、charts、lib 四层，并把边界写成以下规则。

- pages 只负责路由页面编排、查询调用和页面级状态。
- components 只负责可复用展示和交互，不复制统计公式。
- charts 只接收已聚合的序列和 token，不直接读取账目原始数组。
- lib/api 只包裹生成的 mygo.ts 客户端，禁止绕过 IPC 请求本地 mock。
- lib/format 负责金额、日期、缺口和多币种显示，不改变数值。
- lib/route 只解析 native 下发的 route intent，不创建第二个主窗口 history。
- lib/telemetry 记录 request_id、route、formula、state、coverage 和耗时，不记录完整敏感账目。

## C.2 页面边界

- Ledger 保留表格分组、筛选、排序、列宽、编辑和虚拟滚动。
- Review 保留跨月比较、分类 drill-down、tooltip 和导出入口。
- Subscriptions 保留续费周期、提醒、分组和批量状态修改。
- Goals 保留规划向量、可行性状态、时间轴和解释面板。
- Balance 保留资产负债图、投资市值和 3D 入口。
- Placeholder 页面只能作为明确的 loading、empty 或 unsupported 页面，不能长期承载未定义业务。

## C.3 图表性能预算

| 项目 | 预算 | 失败处理 |
|---|---:|---|
| 首屏同时可见图表 | 最多 6 个 | 其余图表进入 viewport 再挂载 |
| 单个折线原始点 | 最多 10,000 个 | Go 侧按窗口返回 MinMax 或分桶序列 |
| 单个分类图 | 最多 100 类 | 其余合并为其他，保留 source_refs |
| 图表初次渲染 | p95 不超过 250 ms | 打开性能日志并降级动画 |
| 滚动帧率 | p95 至少 50 FPS，目标 60 FPS | 关闭 tooltip 跟随和非必要动画 |
| 3D 页面进入 | p95 不超过 1,000 ms | 显示 2D 精确读数和可重试占位 |
| 单页面图表 bundle | 初始加载不超过 250 kB gzip | 通过 route-level split 延迟加载 |

- ECharts 和 Recharts 组件在 unmount 时清理 observer、resize listener 和实例。
- 图表动画在数据超过 2,000 点时默认关闭。
- 先使用服务端聚合和窗口查询，再考虑前端采样。
- 预算验证使用 Playwright 或 CDP trace，不能只看开发者主观感受。

## C.4 Three.js 动态加载

- Three.js、控制器、后处理和场景资源只在 balance 或明确的 3D route 中 dynamic import。
- 首屏 Today、Ledger 和 Review 不得因为 3D 依赖进入初始 chunk。
- 进入 3D 页面前先加载 2D summary，加载失败时保留 2D summary。
- 离开页面释放 renderer、geometry、material、texture 和 event listener。
- 保存 camera、zoom、selected entity 作为 web surface state，回到页面时恢复。
- Three.js 版本和本地 vendor/CDN 三级降级规则沿用 visual-v10-3d 的既有设计，不在本方案重新定义。

## C.5 Native 与 webview 跳转

- native router 接收所有用户意图，再更新当前路由。
- route owner 根据路径显示 native Today 或对应 web surface。
- webview 内部链接通过桥接事件上报 navigate(intent)，不得直接修改宿主 history。
- webview surface 创建一次，路由隐藏只改变可见性。
- route intent 必须可序列化，字段至少包含 path、query、source、request_id 和 optional focus。
- 窗口关闭时保存最近路由、surface state 版本和滚动位置。版本不兼容时丢弃旧 state 并记录 warning。

# D. 重复工程收口

## D.1 结论

保留 web/ 作为唯一可发布工程。webapp/ 归档后删除，不继续并行维护。归档保留它的对账向量、planner vectors、字段契约 diff 和验证脚本思路，不能把 React mock 数据当生产事实源。

当前仓库状态补充：并行提交 fbdc163 已先行删除 webapp/，且没有建立 archive/yunshu-v11-webapp-reference 标签。若施工从当前 HEAD 开始，先用父提交读取迁移材料，再执行本节的对账门禁。

~~~sh
cd /Users/yeisme/workspace/yunshu
mkdir -p web/scripts web/testdata/migration
git show fbdc163^:webapp/src/lib/aggregation.ts > web/testdata/migration/aggregation-reference.ts
git show fbdc163^:webapp/src/lib/planner.ts > web/testdata/migration/planner-reference.ts
git show fbdc163^:webapp/scripts/verify.mjs > web/scripts/verify-contract.mjs
pnpm --dir web run check
~~~

如果归档标签仍需建立，应在恢复材料并完成 79/79 对账后，从包含 webapp/ 的提交创建标签。不得把当前没有 webapp/ 的 HEAD 误标为归档来源。

## D.2 迁移清单

| 来源 | 迁移目标 | 验收 |
|---|---|---|
| 归档 portable/aggregation.ts | web/ Go table tests 或 JSON fixtures | 79 组结果逐字段相等 |
| 归档 portable/planner.ts | web/ planner tests 或 fixtures | G3-G5 向量逐字段相等 |
| 归档 tests/verify.mjs | web/scripts/verify-contract.mjs 或 Go test | 字段、口径、计划和净值检查可重复 |
| webapp/src/lib/contract.ts | 生成 binding 的契约测试 | 缺字段时构建或测试失败 |
| webapp/src/lib/format.ts | web 侧展示工具 | 格式化不改变 service 数值 |
| webapp/src/components | 只挑选 web 工程缺失的通用 UI | 每个迁移组件有页面引用和测试 |

## D.3 可执行收口命令序列

以下命令在确认迁移提交已经合并后执行。命令不会在本方案提交中运行。

~~~sh
cd /Users/yeisme/workspace/yunshu

# 1. 建立可回滚标签
git tag archive/yunshu-v11-webapp-reference <commit-containing-webapp>

# 2. 复制向量和验证逻辑到 web 的迁移分支，逐项运行
git show <commit-containing-webapp>:webapp/scripts/verify.mjs > web/scripts/verify-contract.mjs
mkdir -p web/testdata/migration
git show <commit-containing-webapp>:webapp/src/lib/aggregation.ts > web/testdata/migration/aggregation-reference.ts
git show <commit-containing-webapp>:webapp/src/lib/planner.ts > web/testdata/migration/planner-reference.ts
pnpm --dir web run check
node web/scripts/verify-contract.mjs

# 3. 删除重复工程，形成独立删除提交
# 当前 HEAD 已无 webapp/。删除提交由历史任务保留，不能在当前工作树重复执行。

# 4. 删除后的全量验证
pnpm --dir web run check

# 5. 需要回滚时恢复删除提交
git revert <webapp-delete-commit>
# 或从归档标签恢复指定路径
git restore --source=archive/yunshu-v11-webapp-reference -- webapp  # 仅在隔离迁移 worktree 恢复
~~~

## D.4 收口闸门

- webapp/ 已从当前工作树删除，79 组向量必须从归档提交或 $HOME/yunwan/docs/archive/yunshu-webapp-mock-20261121/ 恢复后迁移；不得再对当前目录执行 find webapp 或 pnpm --dir webapp。
- 没有确认 Go service 输出和 UI contract 字段一致前，不把 mock API 接回生产页面。
- 删除必须是单独提交，方便回滚和审查。
- 归档标签必须在删除提交前创建，并记录到发布记录。
- 删除后根仓库的唯一前端入口是 web/。

# E. 施工顺序与验收

## E.1 阶段总览

| 阶段 | 范围 | 产出 | 依赖 | 估算 |
|---|---|---|---|---:|
| UI-P0 | 基线与契约冻结 | route、envelope、fixture 清单 | 无 | 1 人日 |
| UI-P1 | native shell spike | 壳、路由、chart 编译样例 | UI-P0 | 1.5 人日 |
| UI-P2 | native Today | KPI、短列表、sparkline、donut | UI-P1 | 2.5 人日 |
| UI-P3 | webview surface split | 页面 surface 缓存和桥接 | UI-P0、UI-P1 | 1.5 人日 |
| UI-P4 | 深链和状态 | OnOpenURL、通知、恢复 | UI-P2、UI-P3 | 1.5 人日 |
| UI-P5 | 图表与 3D 性能 | 预算、dynamic import、trace | UI-P3 | 2 人日 |
| UI-P6 | archive vector consolidation | 归档向量迁移与删除验证 | UI-P0、UI-P3 | 2 人日 |
| UI-P7 | 发布验收 | 端到端、可访问性、回滚演练 | UI-P2–UI-P6 | 1.5 人日 |

基线施工总量为 11.5 人日，另预留 2 人日处理 native chart API 版本差异和 3D 生命周期问题。总计划为 13.5 人日。

## E.2 UI-P0 基线与契约冻结

范围：从 spec/domain-model.md 和 spec/aggregation.md 生成查询字段清单，确定 route intent、data envelope、coverage state、formula version，并把归档中的 79 组向量列成迁移索引。当前工作树没有 webapp/。

可验收产出：一份可审查的 route/envelope 表，complete、empty、partial、error 四套 fixture，79 组向量的 source、target、expected hash。

机器验收命令：

~~~sh
cd /Users/yeisme/workspace/yunshu
pnpm --dir web run typecheck
test -f web/src/mygo.ts && echo P0_TYPED_CLIENT_OK
find "$HOME/yunwan/docs/archive/yunshu-webapp-mock-20261121" -type f \( -name '*aggregation*' -o -name '*planner*' \) | sort
~~~

期望输出：

~~~text
P0_TYPED_CLIENT_OK
webapp/src/lib/aggregation.ts
webapp/src/lib/planner.ts
~~~

## E.3 UI-P1 Native shell spike

范围：建立 native root、sidebar、toolbar、router 和 webview placeholder，编译一张 line chart 和一个 sector chart，验证 ThemeSystem、OnOpenURL 和 NewTester。

可验收产出：/today 显示 native placeholder，/ledger 显示 webview placeholder，chart 包在锁定 MyGo 版本编译通过，深色切换和无窗口点击测试通过。

机器验收命令：

~~~sh
cd /Users/yeisme/workspace/yunshu/web
go test ./...
go vet ./...
pnpm run typecheck
~~~

期望输出：

~~~text
ok   yunshu  (cached)
~~~

## E.4 UI-P2 Native Today

范围：接入 Ledger、BalanceSheet、Workspace 查询，完成 KPI、徽章、coverage notice、最近三笔和两个小图，加入 empty、partial、error 和 dark mode 状态。

可验收产出：Today 不加载 webview 也能显示 complete fixture，缺数据不会显示伪造的零，sparkline 缺口断开，donut 总额和 Go fixture 一致，按钮进入正确的 webview 路由。

机器验收命令：

~~~sh
cd /Users/yeisme/workspace/yunshu/web
go test ./... -run 'Today|Native|Coverage'
~~~

期望输出：

~~~text
ok   yunshu  ...
TODAY_SNAPSHOT_OK
~~~

## E.5 UI-P3 Webview surface split

范围：在 window 创建时建立 Ledger、Review、Subscriptions、Goals、Balance surface。隐藏 surface 时保留 DOM、滚动、筛选、图表实例和 3D camera，由 native router 注入 route intent。

可验收产出：从 Ledger 切到 Today 再返回，筛选和滚动位置保持；重复切换不会创建第二个 surface；webview 内部导航不会绕过 native route owner。

机器验收命令：

~~~sh
cd /Users/yeisme/workspace/yunshu/web
pnpm run build
pnpm run check
~~~

期望输出：

~~~text
built
ok   yunshu
~~~

## E.6 UI-P4 深链、通知与状态恢复

范围：接入 mygo:// URL parser、OnOpenURL、通知 action 和快捷键，定义无效实体、未知 query 和版本不兼容 state 的处理。

可验收产出：每个深链例子打开正确页面，ledger/entry/unknown 显示 empty/error 而不崩溃，通知点击包含 source 和 request_id，重启后恢复最近路由。

机器验收命令：

~~~sh
cd /Users/yeisme/workspace/yunshu/web
go test ./... -run 'DeepLink|Route|State'
~~~

期望输出：

~~~text
ok   yunshu  ...
~~~

## E.7 UI-P5 图表与 3D 性能

范围：对所有图表加入 viewport lazy mount、dispose 和数据点预算，Three.js 改为 route-level dynamic import，建立 CDP trace 和 3D 进入性能样本。

可验收产出：首屏不包含 Three.js chunk，六个以内首屏图表 p95 首次渲染不超过 250 ms，2,000 点以上图表关闭动画，3D 离开页面释放资源并在回到页面时恢复 camera。

机器验收命令：

~~~sh
cd /Users/yeisme/workspace/yunshu
pnpm --dir web run build
find web -type f \( -name '*.js' -o -name '*.map' \) -print0 | xargs -0 grep -l 'three' || true
~~~

期望输出：

~~~text
✓ built
# 只有 balance 相关的 route chunk 命中 three
~~~

## E.8 UI-P6 archive vector consolidation

范围：从归档恢复 aggregation、planner 向量和 contract 检查，运行 Go 对账并记录 79/79 结果。webapp/ 已删除，不再执行目录内脚本。

可验收产出：79/79 对账通过且 0 差异，web 的 Go tests 和 typed client check 通过，删除提交只包含 webapp 删除和已迁移 fixture，归档标签可恢复完整 webapp。

机器验收命令：

~~~sh
cd /Users/yeisme/workspace/yunshu
node web/scripts/verify-contract.mjs
pnpm --dir web run check
git show --stat --format='%h %s' <webapp-delete-commit>
git ls-tree -r --name-only archive/yunshu-v11-webapp-reference -- webapp | head  # 只读归档，不读当前工作树
~~~

期望输出：

~~~text
79/79 passed, 0 differences
ok   yunshu
<sha> chore: 归档并删除重复 webapp 工程 ...
webapp/README.md
~~~

## E.9 UI-P7 发布验收

范围：真机启动、深链、通知、主题、无障碍、snapshot、性能和回滚演练，并确认旧 docs/spec 未被实现阶段误改。

可验收产出：Yunshu.app 启动后 Today 非空，Ledger、Review、Goals、Balance 和 3D 页面可达，所有 route intent 有日志关联，发布包可在归档标签恢复 webapp 的情况下重建。

机器验收命令：

~~~sh
cd /Users/yeisme/workspace/yunshu
pnpm --dir web run check
git diff --quiet HEAD -- web/ app/ internal/ && echo SOURCES_UNTOUCHED
~~~

期望输出：

~~~text
ok   yunshu
SOURCES_UNTOUCHED
RELEASE_ACCEPTED
~~~

## E.10 风险排序

| 风险 | 严重度 | 触发条件 | 处理 |
|---|---|---|---|
| Go 与前端口径漂移 | P0 | 两边重新计算同一指标 | 只允许 Go service 生产计算，79 组归档向量进入 Go tests |
| 路由双写 | P1 | React hash 和 native router 同时改主路由 | native router 唯一拥有 history |
| webview 被反复重建 | P1 | 切换页面后滚动、筛选和 3D camera 丢失 | 创建时建立 surface，切换只隐藏 |
| MyGo chart 版本差异 | P1 | main 文档 API 与 v0.10.0 不同 | P1 编译 spike，失败则使用 Painter 自绘或 webview 图表 |
| 3D bundle 污染首屏 | P1 | Three.js 进入主 chunk | route-level dynamic import 和 bundle CI 门禁 |
| partial 被显示为 0 | P0 | 缺数据被 aggregation 当零 | envelope.state、null 和 UI empty/partial 分支强制区分 |
| 主题对比度不足 | P2 | native token 与 web token 不一致 | 共享 token 生成和暗色 snapshot |
| 删除 webapp 过早 | P1 | 向量尚未迁移 | 归档标签、79/79 门禁、独立删除提交 |

## E.11 待定项

- 未提交表单在进程重启后的恢复策略需要产品决定。
- native chart API 在锁定的 MyGo v0.10.0 中的精确包路径和绘制签名需要 P1 编译结果确认。
- 菜单栏图标、通知权限文案和系统快捷键冲突处理需要发布前确认。
- 多币种汇率数据来源不在本方案扩域，沿用 spec 的待定状态，直到业务 owner 提供来源和更新时间约束。
- 3D 页面是否允许在低功耗设备上默认关闭动画，需要性能 trace 后决定。

## E.12 最大技术风险

最大技术风险是双形态之间出现两个路由状态和两个统计实现。native 能够绘图本身不是主要阻塞。若 Go service、native Today、React 页面和历史 webapp 同时计算同一个口径，任何一处更新都可能让用户看到不同的本月支出或净值。施工顺序必须先冻结 envelope、formula version、route owner 和迁移向量，再做视觉实现。

## 4. 官方文档出处

- MyGo native overview：https://raw.githubusercontent.com/egoist/mygo/main/docs/native.md
- MyGo UI overview：https://raw.githubusercontent.com/egoist/mygo/main/docs/ui/README.md
- MyGo chart：https://raw.githubusercontent.com/egoist/mygo/main/docs/ui/chart.md
- MyGo drawing：https://raw.githubusercontent.com/egoist/mygo/main/docs/ui/drawing.md
- MyGo testing：https://raw.githubusercontent.com/egoist/mygo/main/docs/ui/testing.md
- MyGo performance：https://raw.githubusercontent.com/egoist/mygo/main/docs/ui/performance.md
- MyGo webview：https://raw.githubusercontent.com/egoist/mygo/main/docs/ui/web-view.md
- MyGo navigation：https://raw.githubusercontent.com/egoist/mygo/main/docs/ui/navigation.md
- MyGo styling：https://raw.githubusercontent.com/egoist/mygo/main/docs/ui/styling.md

## 5. 施工完成定义

- [ ] web/ 是唯一可发布业务工程。
- [ ] Today native 页面通过同一 Go service 显示完整、空、部分和错误状态。
- [ ] Ledger、Review、Subscriptions、Goals、Balance 和 3D 页面在 webview 中可达。
- [ ] 主窗口只有一个 route owner，所有深链和通知点击都经过它。
- [ ] 79 组迁移向量在 Go 测试或 fixture 中通过。
- [ ] 首屏 bundle、图表帧率、3D 动态加载和资源释放有机器证据。
- [ ] webapp 归档标签存在，删除提交可独立回滚。
- [ ] 发布验收包括真机启动、主题、无障碍、深链和 snapshot。
