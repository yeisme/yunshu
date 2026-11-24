# 四页版式密度与信息层级重做报告（`T-yunshu-v55-a3-pages`）

> 日期：2026-11-24 · 依据规范：`spec/UI-BEAUTY-V1.md`、`docs/ui-audit-v2-2026-11-24.md`
> 作用域：`web/src/pages/{Today,Ledger,Subs,Settings}.tsx`、`web/src/components/yunshu/settings/`、`docs/shots-v51c/pages-*.png`、本报告

---

## 一、四页核心改造与判断说明

### 1. Today（[Today.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/pages/Today.tsx)）
- **右栏单一纵向节奏**：将原本横跨分栏上方的 `partial` 橙色覆盖条收进右栏顶部（`RightRailSummary`），形成「顶部摘要 → 来源覆盖（`CoverageRing`）→ 待处理队列（`PendingQueuePanel`）」单一 `divide-y` 纵向节奏（`!gap-0` 消除旧版 `gap-4 + pb-5 + py-5` 双重留白）。
- **去掉重复说明**：`RightRailSummary` 仅在一处点名滞后来源与缺口日期区间（如微信账单覆盖至 `11-25`、`11-26 至 11-30` 未覆盖）；`CoverageRing` 删除重复副标题与重复黄色来源列表，仅保留业务日覆盖环与来源状态计数（`2/3 正常 · 1 滞后`）。
- **最近账目入口**：`RecentEntries` 右上角新增语义化 `<a href="#/ledger">`「查看全部」链接，主区上移约 52px，1100×800 首屏即可看到「最近账目」首行。
- **结构判断**：仅对 `partial` 态将摘要收进右栏，`error` 与 `empty` 仍保留页面顶部整行警报/引导条，避免数据故障被挤入侧栏。

### 2. Ledger（[Ledger.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/pages/Ledger.tsx)）
- **1100px 下改 2 列 KPI**：KPI 网格从 `sm:grid-cols-3` 改为 `sm:grid-cols-2 xl:grid-cols-3`，主指标「近 30 天已确认」在 `< xl` 下使用 `sm:col-span-2 xl:col-span-1` 占满第一行，次级指标「待确认」「不计入」并列第二行，既避免 1100px 下 3 列挤压撞字，又避免 2 列网格出现右下空洞。
- **待确认保持折叠 + 展开态按原因筛选**：折叠态仍保留前 3 笔摘要与「展开 25 笔待确认」按钮；展开态保留顶部原因分布统计并新增「按原因筛选」`<Select>`（`全部原因` / `缺证据` / `金额推断` / `来源冲突` / `疑似重复`），筛选切换同步写入 `aria-live="polite"` 播报；收起时重置筛选为 `all`。

### 3. Subs（[Subs.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/pages/Subs.tsx)）
- **四张 KPI 卡两行紧凑布局 + 「这几天要你决定的」提到首屏**：移除原 4 张 `p-6` 五层长脚注卡，重构为首屏双栏顶区：左侧 `2×2` 两行紧凑 KPI 卡（高 `72–76px`），右侧直接置顶「这几天要你决定的」（按紧急度 `after_cancel → trial_convert → manual → price_up` 排序，默认展示前 3 项并支持展开全部 6 项，单行/双行数字在 1100px 下无省略号截断）。
- **44px 甘特行高且不修改 `charts/`**：严格遵守作用域限制，未改动 `web/src/components/yunshu/charts/LifecycleGantt.tsx`，通过在 `Subs.tsx` 外层容器使用任意子选择器将 `[role="option"]` 行高精确约束为 `44px`（`h-11 min-h-11 py-1`）并收紧卡片内距；在 1440×900 视口下全部 12 个订阅（`ganttTop=358` 至 `ganttBottom=886`）及图例完整落在一屏之内；在 1100×800 下整张甘特卡片高 `730px`、首屏即现 10 项且零横向溢出。

### 4. Settings（[Settings.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/pages/Settings.tsx)、[settings/](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/settings/SourcesSection.tsx)）
- **顶部摘要与严格分组**：`Settings.tsx` 新增顶部健康摘要条，与 `SourcesSection.tsx` 共同明确划分「账单来源」「资产估值」与「负债接入」分组并加组标题与状态计数；资产估值行也支持独立按钮下钻 `ChartDetailSheet`。
- **统一覆盖口径行**：`SourcesSection.tsx` 为每条已连接账单来源独立成行显示 `覆盖到 MM-DD（缺 N 天）`（未连接显示 `覆盖到 —（未连接）`，资产估值行显示 `覆盖到 MM-DD（缺 N 天）`），无截断。
- **双区块默认收起 + 去 AI 图标**：`HistorySection.tsx` 与 `PolicySection.tsx` 默认收起为单行摘要并支持键盘可达的展开/收起（`aria-expanded`、`aria-controls`、`aria-live="polite"`）；`RulesSection.tsx` 移除 `Sparkles` 图标改为 `GitBranch`。

---

## 二、真浏览器 CDP 截图与遥测结果（`docs/shots-v51c/`）

使用 `web/dist` + 本地 HTTP 服务 + Headless Chrome 158（DPR=2）实拍 5 张截图，全部 `consoleErrors = []`：

| 截图 | 视口 | `scrollWidth / clientWidth` | 关键实测指标 |
|---|---|---:|---|
| [pages-today-1100.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v51c/pages-today-1100.png) | 1100×800 | `1100 / 1100` | 右栏 3 块纵向合并（`today-coverage-summary → today-rings → today-pending`）；「最近账目」含 `#/ledger`「查看全部」链接；`h1=1`、`nestedButtons=0` |
| [pages-ledger-1100.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v51c/pages-ledger-1100.png) | 1100×800 | `1100 / 1100` | KPI 2 列布局（顶卡宽 828px，下排两卡各 406px 同高齐平）；展开态实测 `25 → 缺证据 8` 笔筛选可用 |
| [pages-subs-1100.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v51c/pages-subs-1100.png) | 1100×800 | `1100 / 1100` | 2×2 紧凑 KPI（高 76/72px）+「这几天要你决定的」置顶首屏；12 个甘特行均严格 `44px` |
| [pages-settings-1100.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v51c/pages-settings-1100.png) | 1100×800 | `1100 / 1100` | 「账单来源」「资产估值」分组清晰；每条来源均显示 `覆盖到 MM-DD（缺 N 天）`；确认历史与口径默认收起 |
| [pages-subs-light.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v51c/pages-subs-light.png) | 1440×900 | `1440 / 1440` | 12 个订阅甘特 `ganttTop=358`、`ganttBottom=886`（`< 900px`），全 12 行与图例首屏完整可见 |

此外，全站无障碍审计 `node tools/a11y-audit.mjs`（浅色与 `--dark` 深色）8 路由全部 `PASS`（`h1Count=1`、`nestedButtons=0`、`svgsWithoutHidden=0`、`hardcodedColors=0`、`outlineNone=0`、`horizontalOverflow=0`）。

---

## 三、已知边界与风险提示

1. **Setting 在 1100px 维持单列**：因 `SourcesSection` 每行含「来源名 + 水位条 + 状态」三栏，若在 1100px（主区 828px）强拆双列会把左侧压到 ~358px 导致 `覆盖到 MM-DD（缺 N 天）` 折行或截断，故保留 `xl:grid-cols-2` 断点；代价是确认历史与口径需在 1100px 向下滚动查看，但因二者默认已收起，整页高度显著缩短。
2. **甘特行高通过外层 CSS 选择器控制**：未修改 `charts/LifecycleGantt.tsx` 源码，依赖其 `[role="option"]` 与内部 `.text-sm` / `.text-xs` 结构在 `Subs.tsx` 约束 `44px` 行高；若后续 `LifecycleGantt.tsx` 重构 DOM 类名，需同步改为显式 `compact` prop。
