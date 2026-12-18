# 云枢 Yunshu `v1.0.0` 全端「去 AI 味」设计规范与真组件复用规格

> **已被 [UI-SYSTEM-V3](../spec/UI-SYSTEM-V3.md) 取代（2026-12-17）。** 去 AI 味原则并入 V3 §3 禁止清单与 UI-BEAUTY-V1 §G。

> 本规范为 `v1.0.0` 旗舰重铸的唯一视觉与文案契约，同时约束 **桌面端应用（`web/src/**`）** 与 **GitHub Pages 多页互动展厅（`web/showcase/**`）**，并作为 Phase 3 Herdr Agy 独立质检评审的逐条判定红线。

---

## 一、什么叫「AI 味」，以及必须根除的 8 条反模式

当前开源与商业前端里最容易让人一眼识破的「AI 生成感」，并非来自某个单一颜色，而是 **措辞、排版、装饰、假组件** 四者叠加产生的模板气味。`v1.0.0` 全端必须逐条清除：

| # | AI 味反模式（禁止出现） | 云枢 `v1.0.0` 替代准则（必须做到） |
| :--- | :--- | :--- |
| 1 | **全大写中英拼接眉标**：`INTERACTIVE EXPERIENCE · 体验工坊`、`BENCHMARK · 50,000 条账目实测`、`AGENT-FIRST · ...` | 改用纯中文短节名或极简编号索引（如 `票根与卡包`、`账本引擎`、`接入方式`），零无意义全大写英文装饰行 |
| 2 | **AI 营销套话**：`赋能`、`闭环`、`矩阵`、`壁垒`、`革命性`、`新一代`、`博物馆级`、`一站式`、`买断级桌面视觉工艺`、`脏活累活` | 改用克制、具体、面向真实用户的工程师中文（说清事实与数字，例如“本机单文件 SQLite，5 万条账目 0.56ms 查出”、“先入待审队列，确认后才进报表”） |
| 3 | **Sparkles 魔法星标泛滥**：在标题、新建按钮、自动分类、预算卡片旁堆砌 `Sparkles` 图标 | 清除全部装饰性 `Sparkles` 图标，改用真实语义图标（`SlidersHorizontal`、`Receipt`、`Layers`、`CalendarClock`、`Landmark`、`Compass`、`Bookmark`）；仅允许保留 `EntityAvatar` 用户自定义图标库里名为 `sparkles` 的心愿条目 |
| 4 | **公式化 4 格 Bento + 01/02 编号卡片墙**：每页都用居中 H2 + 3 行灰字副标 + 2×2 圆角卡片 + `01 / 02` 方块徽章 | 采用 **Swiss-Chinese 编辑部不对称网格（Editorial Grid）**：左文右图/左索引右实操、极细 1px 水平分割线（`border-border`）、大幅留白呼吸感，让真实产品组件自己说话 |
| 5 | **背景光晕球 & 廉价渐变**：Hero 顶部浮一大片彩色 `radial-gradient` 雾气或霓虹高光 | 回归云枢原生材质：**温润宣纸浅色 `#f6f5f1`** 与 **深邃石墨炭黑 `#0b0d11`**，层次仅由纸面明度差、1px 发丝线（Hairline）与克制投影构建 |
| 6 | **徽章与胶囊泛滥**：每个卡片顶上都挂 2–3 个圆角 `pill` 徽章，指标卡里数字旁硬塞彩色小标签 | 每屏同类强调胶囊严格克制；数字本身靠 `font-variant-numeric: tabular-nums`、字号对比与对齐建立层次，不靠满屏彩色胶囊抢戏 |
| 7 | **在官网里手写低配假组件**：用几行 CSS 伪造 3D 卡片或假终端冒充真实产品 | GitHub Pages 展厅直接编译并挂载 `web/src/components/yunshu/*` **真实 React 组件**（真实 3D 票根、真实卡包、真实 90 天断轴图、真实桑基图、真实帕累托与热力图、真实三端 Agent 配置器） |
| 8 | **在正式软件界面里常驻「演示数据 / 演示沙盒」**：顶部黄标「演示数据 · 非真实」、侧栏切换沙盒开关、空态劝用户“先用演示数据看看” | 正式桌面端 / CLI / MCP **100% 清除演示数据模式与提示**；新用户打开即面对干净的真实本地 SQLite 账本，提供清晰、克制的首次使用入口（新建账户、记第一笔、导入 CSV、签发 Agent 密钥） |

---

## 二、云枢 `v1.0.0` 品牌气质定义：Quiet Craft Instrument

- **色彩基准**：严格复用 `web/src/style.css` 令牌：
  - 浅色宣纸：`--background: #f6f5f1`、`--card: #ffffff`、`--foreground: #141519`、`--muted-foreground: #61646f`、强调钴蓝 `#0066e6`
  - 深邃石墨：`--background: #0b0d11`、`--card: #151922`、`--foreground: #f4f5f7`、`--muted-foreground: #969eae`、强调钴蓝 `#4da3ff`
- **字体与数字**：全站金额、延迟、百分比强制 `tabular-nums`；优先系统原生中文黑体 + 离线 SIL OFL 1.1 字体族（`Inter / Noto Sans SC / LXGW WenKai / JetBrains Mono`），零外部 CDN 阻塞。
- **版本口径**：全项目重启为 **`v1.0.0`**。所有页面、关于卡片、侧边栏版本号、CLI/MCP 协议、文档与官网均统一标示 `1.0.0`，绝不出现 `v2.x`、`v2.2`、`v2.3`。

---

## 三、桌面端应用（`web/src/**`）去 AI 味精修契约

1. **零演示痕迹（配合 Phase 1A）**：
   - 删除 `DemoDataBanner.tsx`、删除 `WorkspaceAccountMenu.tsx` 中的「演示沙盒 / 演示数据」切换与文案、删除 `App.tsx` 的 `toggle-dataset` 快捷键。
   - 重写 `RealLedgerOnboardingCard.tsx` 与 `TodayOnboarding.tsx`：移除「体验完整演示沙盒 / 先用演示数据看看」入口与 `Sparkles` 图标；改造成极简安静的 **真实账本起步卡**（4 个实干入口：新建账户、记一笔支出、导入微信/支付宝/银行 CSV、配置本地 Agent 密钥）。
2. **清除装饰性 `Sparkles` 与套话**：
   - 清理以下 10 处非心愿图标的 `Sparkles` 引用，替换为准确语义图标：
     * `web/src/pages/RecurringHub.tsx`（替换为 `CalendarClock` / `Repeat`）
     * `web/src/pages/Goals.tsx`（导航锚点「概览」替换为 `Compass`）
     * `web/src/components/yunshu/budget/CashflowCenterCard.tsx`（替换为 `Activity` / `TrendingUp`）
     * `web/src/components/yunshu/onboarding/RealLedgerOnboardingCard.tsx`（替换为 `BookOpen` / `Landmark`）
     * `web/src/components/yunshu/balance/UnifiedAccountWizard.tsx`（替换为 `SlidersHorizontal`）
     * `web/src/components/yunshu/subscription/SubscriptionFormDialog.tsx`（替换为 `Repeat`）
     * `web/src/components/yunshu/investment/InstrumentCreateDialog.tsx`（替换为 `TrendingUp`）
     * `web/src/components/yunshu/timeline/TimelineAnalyticsDashboard.tsx`（替换为 `Layers`）
     * `web/src/components/yunshu/goal/GoalVisionCover.tsx`（替换为 `Bookmark`）
     * `web/src/components/yunshu/EntityIconPicker.tsx`（“自动”项替换为 `Wand` 以外的 `SlidersHorizontal` / `Compass`）
   - 清理 `AboutLicenseCard.tsx`、`RealLedgerOnboardingCard.tsx`、`CategoryRulesPanel.tsx`、`Categories.tsx`、`AgentsHub.tsx` 中的 `工作台 / 闭环 / 矩阵` 等堆砌套话（注：仅改用户可见文案，保留内部注释、测试断言兼容与合法数学术语「星期热力图 / 月度热力表」）。
3. **硬契约零破坏**：
   - `web/src/components/**` 0 硬编码 hex/rgba/Tailwind 调色板类；0 裸 `outline-none`；`fontSizes <= 8`；`nestedCards === 0`；`cardWalls === 0`；`spinners === 0`；全部 8/8 契约与明暗 4×2 项 CDP 审计全绿。

---

## 四、GitHub Pages 真组件直连・多页炫技展厅（`web/showcase/**`）规格

彻底淘汰旧的静态手写 `site/`，改用 `web/vite.showcase.config.ts`（`base: "/yunshu/"`）直接导入并运行云枢真实生产组件，打造 **5 个独立可深链的交互页面（Hash SPA：`#/`, `#/passes`, `#/charts`, `#/agent`, `#/download`）**：

### 全局顶栏与「实时调色仪器条（Live Instrument Dock）」
- **极简顶栏**：瓷釉印章图标 + `云枢` `1.0.0` | 5 页主导航（`概览` / `票根与卡包` / `图表实验室` / `Agent 连接` / `下载`）| 右侧 `⌘K` 命令唤起按钮、浅/深切换、GitHub 链接。
- **炫技亮点 1 — 全局实时仪器控制台（Compact Craft Bar）**：
  - 无需跳转设置页，访客可在展厅中随时切换 **浅色宣纸 / 深邃石墨**、切换云枢 **8 套真实 WCAG AA 强调色**（钴蓝 / 群青 / 松绿 / 琥珀 / 紫檀 / 墨黑 / 苍松 / 陶土）、切换 **隐私金额遮罩（`****`）**、切换 **动效手感（克制 / 弹性）**，实时驱动整站全部真实云枢组件重绘！

### 5 个展厅页面内容与真实复用清单

1. **`#/` 概览（Editorial Home）**
   - **左文右器非对称首屏**：左侧克制大字标题（「把账本留在自己电脑里，把琐事交给 AI Agent」）、极简两行说明、主下载按钮（按访客 OS 自动识别 macOS / Linux / Windows）与「进入互动展厅」入口；右侧直接挂载 **真实可交互的 `SubscriptionTicketDeck` 精选预览卡组**，首屏即能动手拨动，零静态假图占位。
   - **真实数据条带（Hairline Strip）**：4 列发丝线排版（非圆角卡片墙）展示 50,000 条 SQLite 实测核心数据：`0.56 ms` 金额筛选（`1,526×`）、`68` 工具 Stdio MCP、`int64` 整数分 + SHA-256 哈希链、`847 KiB` 零 ECharts 纯原生 SVG。
   - **四页互动导航画廊**：用真实组件缩略交互入口引导进入 `#/passes`、`#/charts`、`#/agent`、`#/download`。

2. **`#/passes` 票根与卡包（真实物理手感专场）**
   - **核心展品 1**：直接挂载云枢真实的 **`SubscriptionTicketDeck`** + **`DateRulerScrubber`**（12 张真实生活订阅票根：Netflix、中国联通、ChatGPT Plus、iCloud+、腾讯云轻量、Apple Music、GitHub Copilot、Spotify、京东 PLUS、百度网盘、宽带与个人域名，含同日 3 项聚簇、涨价首期微标、试用转正与金额不定状态；支持点击、滑动拖拽、底部日期标尺拖曳与键盘 `← / →` 物理弹簧切换）。
   - **核心展品 2**：直接挂载云枢真实的 **`InteractiveCardWallet`**（Apple Wallet 风格 3D 瓷釉实体卡包：招商银行信用卡、工商银行储蓄卡、全币种 Visa、微信零钱通、支付宝余额宝，点击任意卡片平滑抽拉展开，查看多币种汇率快照与本期账单，联动全局隐私遮罩）。

3. **`#/charts` 图表实验室（零 ECharts 原生 SVG 炫技专场）**
   - **核心展品 1**：直接挂载真实 **`LedgerDailyChart`**（`web/src/components/yunshu/charts/LedgerCharts.tsx`），内置真实 90 天逐日消费 + 大额房租尖峰，访客可现场点击 **`断轴缩放 | 原比例`** 实时观察坐标轴与断口斜线形变，悬停查看零位移磨砂明细浮窗。
   - **核心展品 2**：直接挂载真实 **`NetWorthChart`**（净值成长曲线 + 磨砂浮窗）与 **`CashFlowSankeyChart`**（月度收入 → 固定支出 / 日常消费 / 储蓄投资流向桑基图，悬停高亮链路）。
   - **核心展品 3**：直接挂载真实 **`ParetoChart`**（80/20 支出集中度曲线）与 **`WeekdayHeatmap`**（分类 × 星期消费热力表，支持行内分布 / 全局峰值切换）。
   - **底部性能实测清单**：以极简工程表格（非彩色进度条墙）呈现 50,000 条真实 SQLite 账目 6 项冷/热压测前后对比。

4. **`#/agent` Agent 连接与审阅台**
   - **核心展品 1**：直接挂载真实 **`AgentWorkflowTemplatesCard`**（升级支持 **`macOS | Linux | Windows`** 三端，含 Claude Desktop / Cursor / Codex CLI / 飞书 + DeepSeek 真实配置与一键复制）。
   - **核心展品 2**：**真实快捷键核对队列体验台**（支持真实键盘 `J` / `K` 选中待审条目、`C` 确认入账、`X` 驳回草稿，顶部显示 Argon2id 密钥、R/D/C 权限分级与 SHA-256 哈希链实时追加记录，全程用云枢原生令牌，零假终端皮肤）。
   - **全局 `⌘K / Ctrl K` 命令跳转面板**：在任意展厅页按 `⌘K` / `Ctrl K` 均可呼出简洁键盘面板，秒跳 5 个展厅路由或触发切换主题/强调色/隐私遮罩。

5. **`#/download` 三端发行与架构（`v1.0.0`）**
   - 清晰三栏排版覆盖 **macOS（Universal Apple Silicon + Intel DMG / `.app.zip` / CLI & MCP）**、**Linux（`amd64` & `arm64` `.tar.gz` + `install.sh` / `.deb` / `.rpm` / `PKGBUILD` / CLI & MCP）**、**Windows（`amd64` NSIS `.exe` / 便携 `.zip`）**，所有下载链接直指 `v1.0.0` GitHub Release。
   - 附带一键复制 `xattr -cr /Applications/云枢.app`、Linux `tar -xzf && ./install.sh`、`SHA256SUMS.txt` 校验指令与纯 Go `CGO_ENABLED=0` 架构说明。

### 展厅数据隔离红线
- 展厅样例数据**仅存放在 `web/showcase/fixtures/`**；生产构建（`bun run build:web` 与 `mygo build`）绝不引用 `web/showcase/` 下任何文件；展厅 UI 中绝不出现「演示数据 · 非真实」黄标。

---

## 五、Phase 3 Herdr Agy 独立「去 AI 味」审查 12 项验收红线

Agy QA 工作区必须逐项核验并给出 PASS/FAIL 证据，任一 FAIL 退回修正：
1. **零版本残余**：全仓库用户可见代码、构建配置、CLI/MCP 响应、文档与官网均显示 `1.0.0`，无残留 `v2.2` / `v2.3`。
2. **零生产演示数据**：`go list -deps ./web ./cmd/yunshu ./cmd/yunshu-mcp` 不含 `testfixture`；`web/src/` 无 `DemoDataBanner`、无 `演示数据` / `演示沙盒`、无 `toggle-dataset`。
3. **零装饰性 `Sparkles`**：桌面端与官网均无装饰性 `Sparkles` 魔法星标。
4. **零 AI 英文 Kicker 与营销套话**：官网与桌面端均无 `ALL-CAPS · 中文` 模板眉标，无「赋能 / 闭环 / 壁垒 / 博物馆级 / 革命性 / 新一代」套话。
5. **真实组件直连**：GitHub Pages `#/passes` 运行真实 `SubscriptionTicketDeck` + `InteractiveCardWallet`，`#/charts` 运行真实 `LedgerDailyChart` + `NetWorthChart` + `CashFlowSankeyChart` + `ParetoChart` + `WeekdayHeatmap`，`#/agent` 运行真实 `AgentWorkflowTemplatesCard`。
6. **炫技交互实测通过**：主题切换、8 套强调色实时重绘、隐私遮罩、3D 票根拖动/切换、卡包抽拉展开、90 天断轴切换、`J/K/C/X` 审核、`⌘K` 命令面板全部真实交互无报错。
7. **明暗对比度与留白呼吸感**：2× Retina 截图人工视觉审查浅色宣纸与深邃石墨双态均清晰通透、层次分明、无卡片套卡片、无文字截断。
8. **移动端零溢出**：`390×844` 视口下展厅 5 路由与桌面端移动审计均满足 `scrollWidth <= innerWidth`。
9. **三端跨编译与打包全绿**：macOS (`universal`)、Linux (`amd64` + `arm64`, `.tar.gz`/`.deb`/`.rpm`/`PKGBUILD`)、Windows (`amd64`, `.exe`/`.zip`) 均 `CGO_ENABLED=0` 构建成功且脚本 `bash -n` 通过。
10. **桌面端全量门禁**：`CGO_ENABLED=0 ./tools/gate/run.sh` 浅色全绿 + 4 项深色 CDP 审计全绿 + 8/8 契约全绿。
11. **隐私卫生**：全仓提交零 `/Users/<user>` 个人路径与密钥泄漏。
12. **本机真实账本完好**：`~/Library/Application Support/Yunshu/yunshu.db` SHA-256 与基线 `9e0927e4feb8af1270fb7148c1454403849161d7bfa74dd23a0020f8c5fbbbca` 100% 一致。
