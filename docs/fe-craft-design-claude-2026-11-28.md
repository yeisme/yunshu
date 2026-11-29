# 云枢前端工艺设计提案（Claude · 2026-11-28）

> Track FE-Claude · 分支 `wt/fe-claude-craft` · 写域 `web/src/`、`web/vite.config.ts`、本文件
>
> 参照系：Copilot Money（一句话回答「我还好吗」）、Linear（1px 发丝线、克制字阶、键盘优先、深色层次）、
> Monarch（渐进披露、不堆仪表盘）、Stripe（tabular 数字、金额列对齐、有目的的微状态）。
> 所有改动都必须先过云枢硬契约：零字面色、零渐变/glow/emoji、零转圈、六档字号、浮层 `size` 档位、卡片 16/24px、不嵌套卡片、图标 `aria-hidden`、单 h1、不跳级、移动端零溢出。

## 0. 结论先行

| 交付 | 结果 |
| --- | --- |
| 备份与恢复 | `BackupSection` 改用类型化 `Store.*` 绑定，删除裸 `getRuntime().call("Store.*")` 与过时的「后端未接入」横幅；真实账本 / 演示只读两种模式分明；列表、校验结果、恢复确认框都给出关键表记录数。新增 `lib/backup.ts`（纯函数）+ 36 条测试。 |
| Vite 8 分包 | `build.rolldownOptions.output.codeSplitting.groups`（Rolldown 原生 API，`rollupOptions`/`manualChunks` 在 Vite 8 已弃用）。`Categories-*.js` **771.56 kB → 198.94 kB**（gzip 242.72 → 51.85 kB），入口 `index-*.js` 314.65 → 60.85 kB，构建零警告。 |
| CategoryCharts 模块化 | 2,473 行单文件 → 17 行门面 + `category/charts/` 11 个模块（最大 530 行），公开符号与 props 完全不变；纯几何/格式规则抽成 `chart-math.ts` 并补 13 条测试。 |
| 工艺打磨 | Today 新增「与上月同期比」结论行 + 待确认金额，右栏标题/覆盖环/待处理队列与左栏口径统一；账本单一焦点环、选中竖线、例外才出状态胶囊、30 天图撑满卡片；分类 tooltip 键值对齐、收入视角配色修正、金额列统一两位小数；深色浮层抬高一阶、分段控件选中态不再「下沉」。来源：一轮代码审视 + 一轮独立视觉评审（62 张截图，见 §1.7）。 |

## 1. 现状审视（Critique）

审视方式：通读 `web/src` 相关代码，并用 CDP 在 1440×900（浅/深）与 390×844 下对未改动的基线构建截图（演示数据集与 `?dataset=real` 预览两种）。以下只记录看到或读到的事实。

### 1.1 Today：有数字，没有「结论」

- 主指标「本月已确认支出 ¥7,524.71」下方只有一行灰色小字「较10-01 至 10-30 +6.6%」：没有语气色、没有方向图标，「较」后还缺空格；用户要自己判断 +6.6% 是好是坏——这正是 Copilot「Am I okay?」要消灭的认知成本。
- 「待确认 25 笔」只给笔数。真正需要知道的是**有多少钱还在合计之外**（演示数据为 ¥5,913.93），而 `Ledger.Today.pending.amount_minor` 早已返回却没有被展示。
- 数据依据是现成的：`comparison` 是 Go 侧 `internal/ledger.Compare()` 计算的「本月至今 vs 上月同一跨度」（aggregation §3），有 `comparable / zero_base / not_comparable` 三态，不需要编造预算，也不需要外推。

### 1.2 账本：对齐好，状态层次弱

- 金额列已经右对齐、tabular-nums、排序图标前置（Stripe 式），这是现有的好底子，不应重做。
- 键盘游标只有一圈 2px 蓝色外描边、没有底色；鼠标悬停却有 `bg-muted/50`——两种「当前行」语言不一致。
- 选中行（打开详情抽屉时）只有 `bg-muted`，抽屉遮住半屏后难以定位是哪一行；Linear 的做法是在行首加一条强调色竖线。
- 金额与商户同为正文字重，扫读时金额列不够「站得出来」。

### 1.3 设置 · 备份与恢复：一块过时的警告横幅

- Wave 2A 已经在 `web/src/mygo.ts` 生成了 `Store.listBackups / backup / verify / restore`，预览运行时也已模拟，但 `BackupSection` 仍通过 `globalThis.mygo.call("Store.*")` 裸调用，并在预览下**直接判定为未接入**，显示「后端未接入：Store.Backup / Verify / Restore 尚未注册到 MyGo 运行时」——这在今天是错误信息。
- `Settings.tsx` 为概览条「上次备份」又做了一份同样的裸调用探测；两份状态互不同步：点「立即备份」后概览条不会更新。
- 恢复失败的错误写在弹窗**背后**的区块里（用户看不到）；错误上下文文案还复制成了「创建本地快照备份」。
- 没有任何地方告诉用户快照里**有什么**：`row_counts` 被完全忽略，覆盖前无法核对「这份快照里到底有几笔账」。

### 1.4 分类图表：单文件 2,473 行

- `CategoryCharts.tsx` 同时承载 5 个图表家族、4 + 4 种视图模式、窄屏散点标签避让算法与热力色阶；`heatCellStyle` 被趋势矩阵和星期热力两处共用，却埋在文件中段。
- 「增量 = 红、降幅 = 绿」的配色在多处硬编码为支出视角；在「收入」方向下（`suite.direction === "income"`），排行条的较上期差额与帕累托速览会把**收入增加**画成红色。
- 五个 Recharts tooltip 各自手写容器，「名称 / 笔数 / 金额 / 占比」挤在一两行字符串里，数值不对齐。
- 若干内嵌开关（排序分段、月份列头、排除离群）在桌面端只有约 20px 高。

### 1.5 包体：一个 771 kB 的路由块

基线 `bun run build:web` 输出（节选，单位 kB）：

| 产物 | 体积 | gzip |
| --- | ---: | ---: |
| `Categories-CAMHtnCf.js` | 771.56 | 242.72 |
| `CartesianChart-DHlq98vR.js` | 330.02 | 98.18 |
| `index-BvZxCbMs.js` | 314.65 | 97.51 |
| `Settings-D15Pa1GD.js` | 167.85 | 43.16 |
| `EmptyState-Cav8QQRs.js` | 121.28 | 42.88 |
| `brands-D3m_e5Xx.js` | 103.99 | 43.04 |

并伴随 `(!) Some chunks are larger than 500 kB after minification` 警告。用临时分析配置导出 chunk → module 映射后确认：`Categories` 块里有 echarts（≈788 kB 未压缩）+ zrender（≈381 kB）。echarts 已经是 `echarts/core` 按需注册（日历、热力、矩形树、仪表、桑基 + SVG 渲染器全部在用），体积是真实需要，不是误打包。

### 1.6 已经做对、不应折腾的部分

- 全局 `:focus-visible` 焦点环系统（含 `tr[tabindex]` 内描边）与跳到正文链接。
- `KpiStrip` / `KpiCell` 发丝线指标条取代卡片墙；Settings 用 `FLAT_SECTION_CLS` 把子区块融进 1px 分区。
- 深色表面阶梯 canvas 0.145 < card 0.205，发丝线 `oklch(1 0 0 / 10%)`；Subs、Categories 深色截图层次清楚。
- 缺口 = 斜线、不补 0；未知 = 「—」不冒充 0 的数据诚实原则，贯穿所有页面。

### 1.7 第二轮：独立视觉评审（实现中途）

主体改动完成后，另起一轮不看实现思路的视觉评审：对 HEAD 构建在 1440（浅/深）、390、360 下截取 62 张图（含焦点态、选中态、放大裁切），并用 `getComputedStyle` 复核。确认的问题按影响排序：

| # | 问题（看到的事实） | 位置 |
| --- | --- | --- |
| 1 | 原生控件同时吃到全局 `:focus-visible` 外描边与 Tailwind `ring-2`，叠成约 4px 的粗蓝带 | 账本复选框、待确认行、表头排序、事业页 |
| 2 | `divide-y` 发丝线落在 6px 圆角行上，两端向上「勾起」 | Today 两个列表、账本待确认队列 |
| 3 | 深色下手写分段控件的选中片是 `bg-background`（比轨道更黑），读起来像凹陷而不是凸起 | Today、账本、设置历史/诊断、净资产图 |
| 4 | 账本待确认队列金额没有正负号，与下方表格「−¥」不一致；选中/游标底色比悬停还浅 | `Ledger.tsx` 待确认队列 |
| 5 | Today 右栏待处理队列「金额 → 状态」与左栏「状态 → 金额」反序，两列金额不共用右缘；跨年日期只写「12-01」，在 11 月底读起来像下个月 | Today 右栏 |
| 6 | 账本表每一行已确认都挂绿色胶囊，50 个相同胶囊淹没了真正需要注意的待确认/排除行 | 账本表状态列 |
| 7 | Today 深色下发丝线三种权重（14% / 10% / 8%），竖分隔线明显更亮 | `--today-line`、`border-border/80` |
| 8 | 「近 30 天每日」卡被右侧 Top 8 卡拉高，图下留出约 180px 空白 | 账本图表区 |
| 9 | 右栏标题写「存在缺口」，图例却说「部分来源滞后（非全缺口）」，覆盖环是平静的蓝色 100% | Today 右栏 |
| 10 | 商户 Top 8 的极小值是一根 4×10px 竖胶囊叠在 4×4px 圆点上，读成「!」 | 账本商户对比条 |
| 11 | 分类排行右对齐金额列混用「+¥1,004」与「+¥3,728.16」 | 分类结构视图 |
| 12 | 小契约问题：「单日峰值断口标注」图例与「有数据」样例完全相同；窄屏 h1 渲染为 18px（不在六档字号内）；明细抽屉翻页按钮 28px（不在按钮档位内）；空账本「记一笔」按钮配的是上传箭头 | `SparseChart`、`App`、`ChartDetailSheet`、`EmptyState` |

十二项全部采纳，落点见 §3.4。评审同时确认了应保留的部分：全局焦点环系统、金额单元格（右对齐 + tabular + 真负号）、发丝线指标条、数据诚实原则、窄屏 44px 行高与隐藏已确认徽标。

## 2. 设计原则（落到云枢契约里的具体规则）

1. **先结论后数字（Copilot）**：每个主数字下面只放一句带语气色的判断 + 一句事实依据；判断只来自 Go 已算出的口径，不外推、不编预算；未知就说「暂不可比」。
2. **一种「当前」语言（Linear）**：悬停、键盘游标共用 `bg-muted/50`；选中额外一条 2px `var(--ring)` 竖线；焦点外描边保留（无障碍底线）。
3. **金额是一等公民（Stripe）**：金额列 `num` + 右对齐 + `font-medium`；tooltip 一律「色块 · 名称 … 数值」两端对齐，标题行携带合计。
4. **渐进披露（Monarch）**：备份区先回答「我受保护吗」，再给列表；记录数用小标签，完整分解留到确认框。
5. **语气色跟随方向**：增减配色由 `deltaTone(delta, direction)` 统一决定——支出增加 = negative，收入增加 = positive。
6. **契约内取舍**：不新增字号（六档已满）、按钮高度只用 24/32px 两档、不引入卡片嵌套（弹窗内用分隔线分组而不是卡中卡）、所有颜色走语义 token。

## 3. 交付方案

### 3.1 备份与恢复（`lib/backup.ts`、`BackupSection.tsx`、`Settings.tsx`、`lib/go.tsx`）

**纯函数层 `lib/backup.ts`**（只有 `import type`，测试不依赖运行时）：

| 函数 | 作用 | 关键边界 |
| --- | --- | --- |
| `formatBackupSize(bytes)` | 二进制单位，KB 一位小数、MB/GB 两位 | 先舍入再进位（1048575 B → `1.00 MB`，不出现 `1024.0 KB`）；负数/NaN/∞ → `—`；0 → `0 B` |
| `backupKindLabel(kind)` | `manual` 手动快照 / `pre_restore` 恢复前留存 / `migration` 迁移前快照 | 未知值与原型键（`toString`）→ 中性「快照」，用 `Object.hasOwn` 判定 |
| `summarizeRowCounts(rowCounts)` | 账目 · 订阅 · 目标 · 账户 · 规则五类关键表 + 其余表合计 | Go 侧行数覆盖**所有** SQLite 表；账户同时存在规范表 `account` 与旧镜像 `ledger_accounts`（`normalize.go` 读取并集），取两者较大值：迁移前后都准确且不重复计数；负数/小数/非数字条目忽略而不是强转；缺表不出 0 标签，真实的 0 保留 |
| `shortSha256(sha)` | 前 8 位小写十六进制 | 接受 `sha256:` 前缀；非十六进制 → `—` |
| `verifyCheckRows` / `isCheckOk` | integrity_check、foreign_key_check、SHA-256 三项判定 | SHA 与清单不一致时标红并注明「与清单不一致」 |
| `formatBackupTime` / `backupAgeLabel` | 「11-28 09:30」与「今天 / 昨天 / 8 天前」 | 统一按 Asia/Shanghai 墙钟：Go 写 +08:00、浏览器预览写 UTC，两者读数一致；未来时间返回 null，绝不显示「明天」 |
| `backupProtection` | 「我受保护吗」一句话 | 演示模式原文显示 `当前为演示数据模式（只读）— 切换至真实账本后可执行本地快照写入与恢复`；真实账本无快照 = 警示；超过 7 天未备份 = 提醒 |

**数据流**：`Settings.tsx` 用 `useGo(() => Store.listBackups(), [dataset, version])` 读一次快照列表，概览条「上次备份」与 `BackupSection` 共用同一份状态；备份成功后 `reload()`，恢复成功后调用新的 `useWorkspace().refresh()`（重读 `Workspace.info()` 并 `version + 1`），所有页面的 `useGo(..., [version])` 随之重新读取被替换的数据库。

**两种模式**：

| | 真实账本 `dataset === "real"` | 演示只读（其余数据集） |
| --- | --- | --- |
| 状态条 `backup-backend-status` | 「已有本地恢复点 · 最近一次 11-28 09:30（今天）· 共 N 份快照」/ 无快照警示 / 超 7 天提醒 | 演示只读原文 + 「仍可校验演示快照；立即备份与恢复写入已停用」 |
| 立即备份 `backup-now-btn` | `Store.backup("")`，成功后显示文件、大小、schema、SHA-256 | 停用（`aria-label` 说明原因） |
| 校验 `backup-integrity-btn` / `verify-backup-*` | `Store.verify(path)`：三项检查对齐成表 + 记录数标签；行内出现「已校验」微状态 | 同样可用（预览运行时模拟，结果注明「预览运行时模拟」） |
| 恢复 `restore-backup-*` → `restore-confirm-dialog` | 后果警示 → 快照元数据 → **记录数分解** → `.pre-restore` 保护说明 → 勾选确认 → `Store.restore(path)` | 同一弹窗作为「恢复步骤预览」：可核对记录数，勾选框与提交按钮停用 |

- 恢复失败的错误改为渲染在弹窗内（`role="alert"`），恢复进行中禁止关闭弹窗。
- 读取列表失败时显示 `sync_failed` 横幅与重试，不保留旧列表（ui-contract §1）。
- 所有既有 `data-testid` 原样保留：`backup-integrity-btn`、`backup-now-btn`、`backup-integrity-result`、`backup-list`、`verify-backup-${file}`、`restore-backup-${file}`、`restore-confirm-dialog`、`restore-ack-checkbox`、`restore-confirm-submit`、`backup-backend-status`（现在承载模式状态条，附 `data-mode`）。`layout-audit` 依赖演示模式下「恢复」按钮能打开确认框，因此该按钮在演示模式保持可点、只停用真正的写入。

**代码评审后补上的状态边界**（独立评审逐条复现后修复）：

- 校验失败时清掉该快照上一次的「通过」结果面板，避免旧的绿色结论留在失败提示旁边。
- 列表读取失败只显示错误横幅（同一 `backup-backend-status`，`data-tone="error"`），快照数显示「—」，不再同时给出「还没有快照」的空态。
- 备份或恢复失败后同样重读列表：失败可能发生在写入之后（例如已生成 `.pre-restore` 留存），列表必须反映磁盘上的真实状态；恢复失败时弹窗保持打开并显示错误。
- `useWorkspace()` 的 `setDataset` 与新增 `refresh` 共用一个递增序号：只有最后发起的那次 `Workspace.info()` 读取能写回状态，切换数据集与恢复后刷新交错时不会被旧响应覆盖。
- 列表 React key 用唯一的 `path`，测试 id 仍用 `file`；忙碌中的按钮可访问名称随状态变化（「正在校验…」「正在备份当前数据库」）。

### 3.2 Vite 8 生产分包（`web/vite.config.ts`）

Vite 8 用 Rolldown 打包，`build.rollupOptions` 与 `output.manualChunks` 都已标注 `@deprecated`，因此直接使用原生 `build.rolldownOptions.output.codeSplitting.groups`（已对 `vite.config.ts` 单独跑过 `tsc` 类型检查）。

| 分组 | 匹配 | 优先级 | 加载时机 |
| --- | --- | ---: | --- |
| `vendor-react` | react、react-dom、scheduler | 50 | 首屏 |
| `vendor-ui` | radix-ui、@radix-ui/*、cmdk、vaul + cn、clsx、class-variance-authority、tailwind-merge | 40 | 首屏 |
| `vendor-icons` | lucide-react、simple-icons | 30 | 首屏 |
| `vendor-recharts` | recharts、d3-*、victory-vendor | 20 | 图表路由按需 |
| `vendor-echarts` ×2 | zrender（11）/ echarts（10） | 11 / 10 | 分类路由按需 |

两个关键设计点：

1. **首屏组优先级必须高于按需组**。分组会递归捕获依赖；第一版把 recharts 放在前面时，`clsx` 被吸进 `vendor-recharts`，而每个 shadcn 变体都经 `class-variance-authority` 引用 `clsx`——结果入口块静态引入了 407 kB 的图表库。现在类名工具由 `vendor-ui` 先行捕获，分析脚本确认首屏静态闭包中不含任何 echarts/recharts 块。
2. **echarts 不靠调高阈值**。echarts + zrender 压缩后约 540 kB，仍会触发 500 kB 警告。没有调大 `chunkSizeWarningLimit`，而是用两个同名分组在包边界确定性地拆成两个 `vendor-echarts-*` 块：zrender（渲染器）以更高优先级先被捕获，echarts 组无法再把它当依赖吸走。比 `maxSize` 启发式更稳定，缓存边界可预期。

首屏代价（同一分析脚本、gzip -9）：首屏静态闭包由 35 个块 / 347.2 kB gzip 变为 29 个块 / 349.0 kB gzip（+0.5%，少 6 个请求）——radix/lucide 中原本只在懒路由使用的少量模块进入首屏 vendor 块，换来稳定的长缓存 vendor 边界。

### 3.3 CategoryCharts 模块化（`components/yunshu/category/charts/`）

```text
category/CategoryCharts.tsx      17 行门面：与改造前完全相同的公开符号与 props
category/charts/
  chart-math.ts            纯规则：deltaTone、phoneCellAmount、sparklineSegments、roundedMedian、layoutScatterLabels（+ chart-math.test.ts）
  primitives.tsx           共享视觉：heatCellStyle / HeatScaleLegend、DELTA_* 语气映射、toggleChipClass、ChartTooltipCard / ChartTooltipRow
  StructureChart.tsx       结构视图分发（空态、树图）+ 排序状态
  StructureBarsView.tsx    排行与环比条
  StructureDeltaView.tsx   增减归因发散条
  StructureDonutView.tsx   环形构成（悬停联动）
  ParetoChart.tsx          帕累托曲线 + ParetoHighlights 速览
  TrendChart.tsx           多月趋势（堆叠 / 占比 / 折线对比）+ TrendCompareChips
  TrendMatrixView.tsx      分类 × 月份演变矩阵
  WeekdayHeatmap.tsx       星期热力 + WeekdayCellDrillList
  QuadrantScatter.tsx      频次 × 均价四象限散点
```

- 门面导出 `CategoryStructureChart`、`CategoryParetoChart`、`CategoryMonthlyTrendChart`、`CategoryWeekdayHeatmap`、`CategoryQuadrantScatter`、`WeekdayCellDrillList` 与 `StructureViewMode`、`TrendViewMode`；`category/index.ts` 与 `Categories.tsx` 零改动。
- 热力等级改用分析层已有的 `ratioToHeatLevel`（同一组阈值，改为导出），不再复制一份。
- 原散点的标签避让几何（x0 = 4 + 56、y1 = 265 − 10 − 30、半径公式）原样保留，改由 `PLOT` 常量与图表 margin 共用一处定义，避免两边漂移。
- 所有 `data-testid`（`category-bars-view`、`bars-sort-*`、`category-bar-row-*`、`category-delta-view`、`category-donut-view`、`category-pareto-chart`、`category-monthly-trend`、`trend-compare-*`、`category-month-matrix`、`category-weekday-heatmap`、`heatmap-norm-*`、`category-quadrant-scatter`、`scatter-*`）与 `data-mobile-scroll` 保留。

### 3.4 工艺打磨

| 屏幕 | 改动 | 依据 |
| --- | --- | --- |
| Today | 主指标下新增 `today-pace-verdict` 结论行：语气色 + 趋势图标 + 「比上月同期多/少 x%」，下一行给出上月同期金额与差额；±5% 内为持平，> +20% 为警示色 | `lib/today-pace.ts`（13 条测试）；只消费 `comparison`，`zero_base`/`not_comparable` 明说不可比 |
| Today | 上月同期为 0 或净退款（`previous_minor ≤ 0`，Go 的 `signed()` 会扣减退款）时不给百分比、不给语气色，只写「上月同期为 0 / 为净退款」；方向一律取差额符号 | 评审发现：负基数会让 `ratio` 符号反转，把「多花了」说成「少花了」；已加回归测试 |
| Today | 「待确认」显示待核对金额「¥5,913.93 待核对 · 不计入合计」+ 琥珀色提示点 | `pending.amount_minor` |
| Today | 隐私遮罩下结论行只保留百分比、待确认去掉金额 | 与 `PRIVACY_MASK_TEXT` 一致，`paceVerdict/pendingSummary` 的 `hideAmounts` 有测试 |
| Today | 发丝线统一为一种权重：`--today-line: var(--border)`，`border-border/80`、`divide-border/80` → 全实色；删掉被 `.today-main/.today-side` 覆盖的冗余分栏工具类（计算样式前后一致：24px / 24px / 1px） | §1.7 #7 |
| Today / 账本 | 列表行（Today 最近账目与待处理队列、账本待确认队列）去掉圆角，`divide-y` 发丝线直到两端；悬停变成整行矩形（Linear） | §1.7 #2；`.today-entry-row` 类名保留（布局/移动审计依赖） |
| Today | 右栏标题按事实区分「存在缺口 / 来源滞后」；覆盖环在日缺口**或**来源滞后时转琥珀（数字仍只表达业务日覆盖率），环的可访问名称附「N 个来源滞后」 | §1.7 #9 |
| Today | 待处理队列改为「状态 → 金额」，金额 `min-w-20 text-sm` 与最近账目共用右缘（两列金额右缩进同为 6px）；与截至日不同年的日期写全「2025-12-01」 | §1.7 #5 |
| Today | 待处理金额带正负号：队列合并抽成纯函数 `lib/today-pending.ts`（7 条测试），用账目列表里的同一条权威行补齐 Go `PendingItem` 缺少的 `direction`/分类；顺带修掉旧合并的隐患——账目列表还在加载时，没有 `status` 的队列项会被当作「已处理」过滤掉，右栏瞬间显示「今日无待处理事项」、待确认计数少算 | §1.7 #5；未匹配到的条目原样保留、不臆造方向 |
| 账本 | 键盘游标与悬停共用 `bg-muted/50`；选中行首格内侧 2px `var(--ring)` 竖线；金额列 `font-medium` | Linear 选中语言 / Stripe 金额列 |
| 账本 | 去掉复选框、表头排序、事业页按钮上叠加的 `ring-2`，只留全局 2px 外描边；待确认行按钮用 `-outline-offset-2` 内描边 | §1.7 #1 |
| 账本 | 待确认队列金额改用 `MoneyCell`（带方向符号、弱化色）；勾选 = 同款 2px 竖线，游标 = `bg-muted/65` + 1px 内环，两者都强于悬停 | §1.7 #4；保留 `data-kbd-focused`、`data-selected`、`pending-row-*` |
| 账本 | 状态列：已确认只写灰色「已确认」文字，胶囊只留给待确认 / 排除 / 作废等例外 | §1.7 #6（窄屏原本就隐藏已确认徽标） |
| 账本 | 「近 30 天每日」新增 `fill` 模式：卡片内容区 `flex-1`，图表以 220px 为最小高度随卡片拉伸（1440 下 220 → 425px，图下只剩卡片内边距）；Top 8 变矮时两卡同步回落，不会「卡住」 | §1.7 #8；1024 / 390 下仍为 220px |
| 账本 | 商户对比条放进 `bg-muted` 轨道（与分类排行同一条形语言），极小值读作短条而不是「!」 | §1.7 #10 |
| 账本 | 空账本「记一笔」按钮配 `Plus`：`EmptyState` 新增 `actionIcon` 覆盖项 | §1.7 #12 |
| 分类 | tooltip 统一为 `ChartTooltipCard`：标题携带合计，键值两端对齐、色块对应系列 | Stripe 式对齐 |
| 分类 | 收入视角下增减配色修正：排行条较上期差额、帕累托速览、演变矩阵近月偏离（增减归因视图原本已区分方向，现与其余视图统一走 `deltaTone`） | `deltaTone` + 13 条 `chart-math` 测试 |
| 分类 | 右对齐金额列（排行、增减归因、帕累托速览、环形图例）统一用 `money()` 两位小数，不再混用 `moneyLabel()` 的整数/小数 | §1.7 #11 |
| 分类 | 排序分段、月份列头、排除离群开关补到 ≥ 24px 热区 | WCAG 2.5.8 / 契约 §4 |
| 设置 | 备份区「我受保护吗」状态条、行内「已校验」微状态、记录数小标签、确认框记录数分解 | 见 3.1 |
| 分段控件 | 深色下选中片加 `dark:bg-foreground/15`（Today、账本、设置历史 ×2、诊断 ×2、净资产图），与 `ui/toggle-group` 已有做法一致 | §1.7 #3 |
| 全局深色层次 | `.dark --popover` 0.205 → 0.235：浮层（弹窗、抽屉、菜单、图表提示）比所覆盖的卡片高一阶；仍介于 card 0.205 与 muted 0.269 之间，强调色预设的对比度校验区间不变 | 深色下阴影几乎不可见，原先浮层与卡片同为 0.205，只靠 10% 白发丝线分隔 |
| 浮层内表面 | `ChartDetailSheet` 与 5 个表单弹窗的吸底操作栏 `bg-background` → `bg-popover`；详情抽屉与下钻列表内的分组框去掉 `bg-card` | 原先深色下操作栏是比浮层更暗的一条「洞」，内嵌分组框像下沉的井；现在浮层是单一表面，只用 1px 发丝线分组（浅色下三者同为白色，无视觉变化） |
| 浮层导航 | `ChartDetailSheet` 上一条/下一条按钮 28px → `size="icon-sm"`（32px，与关闭按钮同档） | §1.7 #12；按钮高度仍只有 24/32 两档 |
| 顶栏 h1 | 窄屏 18px → 16px（`text-base`），桌面保持 20px：两档都在六档字号内；实测 360px 下「资产负债」「现金跑道」不截断（20px 会截断 2px） | §1.7 #12；`mobile-audit` 要求 h1 不截断 |
| 图例 | 「单日峰值断口标注」样例内画出与柱顶同款的斜向断口（`-rotate-6 bg-background`），与「有数据」可区分 | §1.7 #12 |

## 4. 契约自查

- 零字面色：新代码只用语义类与 `var(--token)`（`shadow-[inset_2px_0_0_var(--ring)]`、`bg-positive-bg`、`text-info-text` 等）；`hex`/`visual` 契约与 a11y 静态扫描通过（`staticColors=0`）。
- 无渐变 / glow / emoji / 转圈；忙碌态用文字「正在备份…」「校验中…」。注意 `visual` 契约按文本扫描 tsx 中的 ` from-`/` to-`/` via-`，注释里也不能出现这些片段。
- 字号：桌面实测仍是 11/12/14/16/20/30 六档；窄屏 h1 由 18px 收回 16px，窄屏也不再出现第七档。按钮高度仍是 24/32px 两档（浮层翻页按钮从 28px 收回 32px）；弹窗 `size="sm"`；卡片内边距仍是 16/24px；备份区与弹窗内用分隔线分组，没有卡中卡。
- 焦点：只保留全局 2px `:focus-visible` 外描边，去掉叠加的 `ring-2`；行内用 `-outline-offset-2` 内描边；没有新增裸 `outline-none`。
- 所有新图标 `aria-hidden="true"`；新增的 `<h3>`（已有快照）位于 `<h2>`（备份与恢复）之下，不跳级；全站仍只有顶栏一个 `<h1>`。
- 窄屏：结论行、记录数标签、校验表都 `flex-wrap` / `min-w-0`，390×844 与 360×780 无溢出；360px 下顶栏 h1 实测不截断。

## 5. 验证记录

全部改动完成后，在 `web/` 内按任务卡顺序原样执行（2026-11-29，本机 macOS，Bun 1.4.5，Vite 8.3.8 / Rolldown 1.2.19）：

| 步骤 | 结果 |
| --- | --- |
| `bun run typecheck` | exit 0 |
| `bun test` | exit 0 · 121 pass / 0 fail · 461 expect · 14 个文件（本次新增 `backup` 36、`today-pace` 13、`today-pending` 7、`chart-math` 13 条） |
| `bun run build:web` | exit 0 · **零警告**（无 `Some chunks are larger than 500 kB`） |
| `node tools/a11y-audit.mjs` / `--dark` | exit 0 / 0 · `ALL_9_ROUTES_PASS` · skipLink / focusRing / reducedMotion PASS · `staticColors=0` |
| `node tools/layout-audit.mjs` / `--dark` | exit 0 / 0 · 字号 6 种 `[11, 12, 14, 16, 20, 30]px` · 按钮 2 种 `[24, 32]px`、undersized 0 · 嵌套卡片 0 · 转圈 0 |
| `node tools/mobile-audit.mjs` | exit 0 · `MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)` · 控制台错误 0 |
| `node tools/conflict-audit.mjs` | exit 0 · `CONFLICT_AUDIT_PASS (25 checks)`（含 360 窄屏 tap<24 = 0） |
| `node tools/m4-interaction-audit.mjs` / `--dark` | exit 0 / 0 · `M4_INTERACTION_AUDIT_PASS (8/8)`（含账本键盘分拣与撤销、隐私遮罩、0 运行时错误） |
| 门禁静态契约（`tools/gate/sections/contracts.mjs` 直接调用） | 7/7：money、visual、hex、ledger-delete、timezone、routes、spec-sync |

`ls -lhS dist/assets/ | head -n 15`（最终构建）：

```text
total 7024
-rw-r--r--@ 1 staff   398K vendor-recharts-DoRPAeYc.js
-rw-r--r--@ 1 staff   355K vendor-echarts-DSQ6gKwG.js
-rw-r--r--@ 1 staff   230K go-snapshot-0kvnxOyC.js
-rw-r--r--@ 1 staff   214K vendor-react-C1iE8mnY.js
-rw-r--r--@ 1 staff   206K vendor-ui-D7jP-3Cg.js
-rw-r--r--@ 1 staff   194K Categories-Dj6HEEjM.js
-rw-r--r--@ 1 staff   178K vendor-echarts-KwWbRANJ.js
-rw-r--r--@ 1 staff   171K Settings-osnvtcmD.js
-rw-r--r--@ 1 staff   170K index-BY-2mns-.css
-rw-r--r--@ 1 staff   140K entry-BR2qdFeM.js
-rw-r--r--@ 1 staff   138K vendor-icons-CwYWvjIj.js
-rw-r--r--@ 1 staff   135K entry-service-CK-SImdc.js
-rw-r--r--@ 1 staff   118K Ventures-DhqQEbaI.js
-rw-r--r--@ 1 staff    89K Subs-D_mIGXH3.js
```

（`ls` 的 KiB 取整；下表取 Vite 构建日志的 kB 精确值。）

**分包前后（Vite 构建日志，kB / gzip kB）**：

| 产物 | 改造前 | 改造后 | 说明 |
| --- | ---: | ---: | --- |
| `Categories-*.js` | **771.56 / 242.72** | **198.94 / 51.85** | echarts + zrender 移出，−74% |
| `index-*.js`（入口） | 314.65 / 97.51 | 60.85 / 17.68 | react / radix / 类名工具移入长缓存 vendor 块 |
| `CartesianChart-*.js` | 330.02 / 98.18 | — | 并入 `vendor-recharts` |
| `EmptyState-*.js` | 121.28 / 42.88 | 32.19 / 10.89 | lucide 移入 `vendor-icons` |
| `brands-*.js` | 103.99 / 43.04 | 21.04 / 7.40 | simple-icons 移入 `vendor-icons` |
| `Settings-*.js` | 167.85 / 43.16 | 175.05 / 44.92 | +7.2 kB：备份区的记录数、校验表与恢复核对（真实功能增量） |
| `vendor-recharts-*.js` | — | 407.48 / 115.42 | 图表路由按需 |
| `vendor-echarts-*.js` ×2 | — | 363.34 / 121.85 + 182.01 / 61.53 | 仅分类路由按需；单块均 < 500 kB |
| `vendor-react-*.js` | — | 218.75 / 68.27 | 首屏 |
| `vendor-ui-*.js` | — | 210.79 / 67.68 | 首屏 |
| `vendor-icons-*.js` | — | 141.53 / 54.09 | 首屏 |

**手工回归**（CDP 驱动本地构建，浅/深色）：

- 真实账本预览（`?dataset=real`）：立即备份 → 概览条「上次备份」同步更新；勾选确认前提交按钮停用；恢复后列表新增 `pre_restore` 留存；无控制台错误。360px 下恢复确认框无溢出。
- 顶栏 h1：360 / 390 / 1440 下「资产负债」「现金跑道」字号 16 / 16 / 20px，均不截断。
- Today 右栏：待处理队列金额与最近账目金额右缩进同为 6px；跨年项显示「2025-12-01」；来源滞后时覆盖环为琥珀、可访问名称「业务日覆盖：100%，1 个来源滞后」。
- 账本图表区：1440 下两卡同为 648px，日柱图 425px；隐藏 Top 8 的 5 行后两卡同步回落到 444px、日柱图回到 220px；1024 / 390 下日柱图 220px。
- 分栏清理前后 `.today-main` 右内边距、`.today-side` 左内边距与左边框的计算样式完全一致（24px / 24px / 1px，浅深两色）。

完整门禁（`./tools/gate/pr-open.sh … --local` 内部的 `tools/gate/run.sh`：fe、go、audits、contracts）在提交后运行，结果写入 `.gate/pr.json`（不入库）。

## 6. 风险与后续

- **row_counts 的账户口径**：取 `account` 与 `ledger_accounts` 较大值，在「部分迁移」的中间态可能低估；彻底解决需要 Go 侧在 manifest 中直接写入规范化后的领域计数。
- **待处理队列缺少方向**：Go 的 `model.PendingItem`（Today 信封的 `PendingPayload.items`）没有 `direction`/`status`。Today 现在用账目列表里的同一条记录补齐；仍未匹配到的条目（账目列表未加载完，或不在返回范围内）金额不带符号——没有臆造为支出，因为 `PendingQueue()` 并不只收支出。后续应在 Go 侧（本任务写域之外）给 `PendingItem` 补 `direction`，前端合并即可退化为纯计数对齐。
- **演示数据时间**：演示快照的创建时间（11-30）晚于本机时钟时，相对时间返回 null 只显示绝对时间，这是有意为之。
- **首屏 +0.5% gzip**：若以后懒路由独占的 radix 组件变多，可给 `vendor-ui` 加 `tags: ["$initial"]` 只收首屏模块。
- **pace 阈值**（±5% / +20%）是展示层约定，未来若引入预算口径，应以预算剩余替换同比结论。
- **覆盖环语义**：现在颜色表达「需要留意」（日缺口或来源滞后），数字仍是业务日覆盖率；若产品希望把滞后来源折算进比例，需要 Go 侧给出按来源加权的口径，前端不自行推算。
