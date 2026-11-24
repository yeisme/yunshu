# 设置页重做与全局交互打磨报告（`T-yunshu-v64-t2-settings`）

> 日期：2026-11-24 · 依据规范：`spec/UI-BEAUTY-V1.md`、`web/src/style.css`、`web/src/lib/theme.tsx`
> 作用域：`web/src/pages/Settings.tsx`、`web/src/components/yunshu/settings/PolicySection.tsx`、`docs/shots-v53b/*.png`、本报告（严格不触碰 `style.css` / `theme.tsx` / `App.tsx` / `index.html` 与其余设置子组件）

---

## 一、三分区架构与去卡片墙理由

原设置页将「数据来源 / 归类规则 / 确认历史 / 归类覆盖 / 口径说明 / 外观 / 导出 / 备份」以 8 张圆角卡片平铺为两列长墙，导致高频的「外观」埋在右列中段、17 行来源与估值清单占满首屏、低频的「口径」与规则噪声过大。

本轮按操作频率与任务心智重组为三分区，采用**顶部横向 Tab 栏**而非左侧二次锚点导航：

1. **为什么不用左侧锚点导航**：云枢壳层本身已有 `224px` 固定主侧栏；在 `1100×800` 视口下 `<main>` 可用宽度为 `828px`，若在设置页内再嵌二级左栏（约 `180px`），会形成「双侧栏挤压」，导致 `SourcesSection` 三栏水位行、`ExportSection` 格式/范围组合与 `BackupSection` 快照行折行截断。顶部 3 Tab（`常用 / 数据 / 高级`）让 1100px 与 1440px 均保有完整内容宽度，并通过 `role="tablist"` +  roving `tabIndex` + `ArrowLeft/ArrowRight/Home/End` 实现标准 WAI-ARIA 键盘切换。
2. **三区职责划分**：
   - **常用**：置顶高频「外观」（主题 / 强调色 / 密度）、紧随「数据来源状态摘要」（异常项直达下钻，全量明细按需展开）与诚实「同步状态」占位（本地 SQLite 手动导入 + 禁用态后台同步开关）。
   - **数据**：收敛 B3 已实现的「导出账本」与「备份与恢复」，单列通栏排布、1px 发丝线分隔。
   - **高级**：收敛低频维护项「归类规则与本月覆盖」「口径六条」「确认历史」，默认全部折叠。
3. **去卡片墙实现（不修改子组件源码）**：`AppearanceSection`、`PolicySection` 与摘要区直接采用纯灰阶表面 + `1px` 发丝线；对未在作用域内的复用子组件（`SourcesSection` / `ExportSection` / `BackupSection` / `RulesSection` / `CoverageSection` / `HistorySection`），在 `Settings.tsx` 外层通过直接子选择器 `[&>[data-slot=card]]` 剥离多余圆角框与阴影，使整页视觉统一为安静克制的 macOS 偏好面板，同时保持左侧垂直边缘对齐到同一基准线。

---

## 二、外观控件设计与 T1 主题引擎协同

位于 [PolicySection.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/settings/PolicySection.tsx) 的 `AppearanceSection` 改为**左标签、右控件**的水平键值行布局（非竖排卡片）：

1. **主题模式（可视化界面缩略块）**：
   - 提供「跟随系统 / 浅色 / 深色」三个 `role="radio"` 可视化缩略预览，每块绘制微型侧栏、顶栏、KPI 格与柱状图剪影；「跟随系统」采用左右 50/50 浅深分屏 + 居中 `1px` 发丝线。
   - **零硬编码色技巧**：深色缩略复用 `.dark` 类作用域原生令牌；浅色缩略在浅色宿主下取 `--background/--sidebar/--muted`，在深色宿主下通过 `--text-on-accent` 与 `color-mix(in oklab, ...)` 反相派生真实亮色缩略，避免深色模式下「浅色预览块」变黑，且全程不出现任何 `#hex` 或 `rgb()` 字面量。
2. **强调色（5 色圆点，选中带勾）**：
   - 5 个预设（`系统蓝 / 青 / 绿 / 橙 / 紫`）采用 `36×36px`（`size-9`）按钮热区包裹 `24×24px`（`size-6`）色点，色值优先引用 T1 令牌 `var(--accent-preset-*, fallback)`；选中态内部勾选图标使用 `text-primary-foreground`（随 T1 `--accent-user-fg` 在浅色取白、深色取深炭黑，保证深色亮绿/亮琥珀下仍满足高对比度）。
3. **界面密度（舒适 / 紧凑，带节拍示意）**：
   - 两档选项分别配 3 宽行（`24px · 标准`）与 4 紧行（`16px · 高密`）微型行距示意，直观传达空间节奏差异。
4. **与 T1 的安全兼容桥接**：
   - 通过 `readExtendedTheme(useTheme())` 探测 `accent / setAccent / density / setDensity / resetAppearance`：当 T1 已接入（当前工作区已实测联动）时全部立即生效并展示 `⌘⇧L` 快捷键提示与按需出现的「恢复默认」按钮；若本提交在无 T1 扩展的分支单独构建，仍可通过 `tsc --noEmit` 并将未接入控件安全降级为 `disabled`（附 `// TODO(T1)` 标记）。
5. **即时生效与无障碍播报**：
   - 全页无「保存」按钮；三组 `radiogroup` 均支持方向键 `←/→` 切换并移动焦点，所有变更通过唯一 `aria-live="polite"` 区域播报（避免组件与页面双播报重复）。

---

## 三、顶部「设置概览」条

位于 [Settings.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/pages/Settings.tsx) 页顶的 `<nav aria-label="当前设置概览">` 在 `1100px` 与 `1440px` 下均以单行 5 格发丝线平铺：

| 概览格 | 实时展示 | 点击跳转与焦点落点 |
|---|---|---|
| **主题** | `浅色 · 跟随系统` / `深色 · 固定` | 切至「常用」并定位聚焦到当前主题单选块 |
| **强调色** | 实时色点 + 预设名（如 `系统蓝` / `绿`） | 切至「常用」并定位到强调色控件 |
| **密度** | `舒适` / `紧凑` | 切至「常用」并定位到界面密度控件 |
| **数据源** | 账单正常数 + 琥珀滞后计数（如 `2/3 正常 · 1 滞后`） | 切至「常用」并定位到数据来源状态摘要 |
| **上次备份** | 与 `BackupSection` 同步探测 `Store.ListBackups`（未接入演示态标 `11-30 08:00 演示`，真实未接入标 `未接入`） | 自动切至「数据」分区并定位到「备份与恢复」 |

---

## 四、折叠与渐进披露策略

1. **常用区 · 数据来源**：首屏默认呈现「三格健康计数条（账单来源 / 资产估值 / 负债接入）+ 仅列出需关注的异常项（如微信账单缺 5 天、住房公积金超阈值 7 天）」，点按任意异常项直接拉起 `ChartDetailSheet` 查明细；完整 13 项来源与估值水位清单通过「查看全部（13 项）」按需展开，既守住首屏密度（`UI-BEAUTY-V1.md` §B），又零信息损失。
2. **高级区 · 三项默认折叠**：
   - **归类规则**：收起态显示 `归类规则 · 点此展开` 与实时摘要（`已生效 42 条 · 本月已归类 100.0% · 未归类 ¥0.00 · 2 项待手动`），展开后呈现扁平化的分类覆盖条与规则清单。
   - **口径六条**：收起态明确显示 `口径六条 · 点此展开` 与核心摘要；展开后由原 6 张双列卡片改为 `01–06` **6 行发丝线紧凑列表**，并修复 `asOf` 恰为 `23:59` 时旧文案「是现在（23:59），不是 23:59」的语义拗口问题。
   - **确认历史**：沿用 `HistorySection` 默认折叠态并剥离外框，展开呈现时间线。
   - 折叠触发器均遵循 W3C APG 手风琴规范（`<h2><button aria-expanded aria-controls>`），不出现 `<h2>` 嵌在 `<button>` 内的非法结构。

---

## 五、真实 CDP 截图与自动化验证（`docs/shots-v53b/`）

基于 `web/dist` + 本地 HTTP 服务 + Headless Chrome（DPR=2）实拍 6 张截图，全程 `consoleErrors = []`，全部状态 `h1=1`、`headingSkips=0`、`nestedButtons=0`、`badSvg=0`、`overflow=0`：

| 截图 | 视口与状态 | 验证要点 |
|---|---|---|
| [settings-overview.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v53b/settings-overview.png) | 1440×900 · 浅色 · 常用 | 单行 5 格概览条、三区 Tab、外观三项控件与数据来源摘要（2 条异常项直达）同屏呈现，左边缘严格对齐 |
| [settings-appearance.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v53b/settings-appearance.png) | 1440×900 · 深色 + 绿强调色 + 紧凑密度 | 实测深色切换、绿强调色联动（缩略预览、勾选、Tab 下划线、顶栏圆点同步变绿）、紧凑密度生效及「恢复默认」出现；深色宿主下浅色预览块保持真实亮色 |
| [settings-data.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v53b/settings-data.png) | 1440×900 · 浅色 · 数据 | 经点击概览条「上次备份」跳转进入；导出账本与备份恢复去外框后以 1px 发丝线自然衔接 |
| [settings-advanced-collapsed.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v53b/settings-advanced-collapsed.png) | 1440×900 · 浅色 · 高级（默认折叠） | 归类规则、`口径六条 · 点此展开`、确认历史三项均默认收起，单屏 `900px` 无冗余滚动、摘要信息完整 |
| [settings-advanced-expanded.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v53b/settings-advanced-expanded.png) | 1440×900 · 浅色 · 高级（口径展开） | 展开后呈 `01–06` 紧凑 6 行发丝线列表（非 6 张卡片），`aria-live` 播报「已展开全部 6 条口径说明」 |
| [settings-1100.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v53b/settings-1100.png) | 1100×800 · 浅色 · 窄屏 | `scrollWidth=1100 === clientWidth=1100` 零横向溢出，5 格概览条单行无截断，缩略块比例稳定 |

### 自动化门禁结果
- `bun run typecheck && bun run build:web`：`BUILD_OK`（零 TypeScript / Vite 错误）。
- `node tools/a11y-audit.mjs`（浅色）与 `node tools/a11y-audit.mjs --dark`（深色）：8 路由全部 `PASS`（`ALL_8_ROUTES_PASS`、`staticColors=0`、`skipLink=PASS`、`focusRing=PASS`、`reducedMotion=PASS`）。
- 额外展开态核查：高级区展开「归类规则 + 口径六条 + 确认历史」、常用区展开全部 `13` 项来源与估值明细时均 `overflow=0`、`consoleErrors=[]`。

---

## 六、已知局限与后续建议

1. **确认历史折叠按钮视觉轻微异构**：因本轮严格禁止修改 `HistorySection.tsx`，高级区前两项（「归类规则」「口径六条」）使用整行可点触发条，而第三项「确认历史」沿用其内置的右侧 `outline` 小按钮；若后续放开 `HistorySection.tsx` 作用域，可将三者折叠触发器统一为同一套整行交互。
2. **同步状态与真实备份仍待后端服务接线**：当前「后台定时同步」为明确标注规划中的禁用占位，「上次备份」在无 `Store.ListBackups` MyGo 绑定时按演示/真实模式诚实降级展示，待后端注册 `Store` 绑定后自动切换为真实本地快照时间。
