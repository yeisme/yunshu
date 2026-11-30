# W7-3 Craft Polish v2：分类徽章收口与剩余文案去工程化（2026-11-30）

任务 `T-yunshu-w7-fe-polish`，分支 `wt/fe-craft-polish-v2`。

## 1. 背景与目标

W6 引入 `CategoryIconBadge`（`var(--cat-N)` / `var(--cat-N-bg)` 淡底 + 语义色线描图标）后，仍有 7 处界面直接调用 `resolveCategoryIcon` 渲染灰色裸图标，同一分类在不同入口长得不一样。本次把这 7 处收口到徽章，并清掉界面上残留的工程/AI 腔文案（SQLite 规则引擎、基线、推演、主题引擎等）。

不改动 `CategoryIconBadge.tsx` 本身、顶层 `NAV` 标签、任何 `data-testid` 与 `m4-interaction-audit.mjs` 守护文案。

## 2. 分类图标徽章收口

全部改为 `<CategoryIconBadge categoryId=… iconKey=… size="xs" />`（20px 底板、12px 图标，`aria-hidden`）。

| 文件 | 位置 | 原渲染 | 说明 |
| --- | --- | --- | --- |
| `entry/PendingBatchBar.tsx` | 批量改分类弹窗的分类下拉项 | 16px 灰图标 | 「未归类」项同步换成未归类徽章，否则该行文字比其余行左移 4px；移除不再使用的 `ICONS` 导入 |
| `entry/EntryFormDialog.tsx` | 记一笔表单的分类单选网格（`role="radio"`） | 14px 图标，选中时变色 | `categoryGridItems` 由携带图标组件改为携带 `badgeCategoryId` + `iconKey`；选中态仍由按钮的 `border-ring` 与 `aria-checked` 表达；移除 `ICONS` 导入 |
| `entry/EntryDetailDrawer.tsx` | 明细抽屉「分类」格的快速改分类下拉 | 14px 灰图标 | 「未归类」项补未归类徽章，与批量改分类下拉一致；未归类账目的触发器显示琥珀色徽章 |
| `category/CategoryRulesPanel.tsx` | 未归类账目列表的「选分类」下拉项 | 12px 灰图标 | 禁用的「未归类」占位项保持纯文字（见下） |
| `category/RuleFormDialog.tsx` | 规则表单「目标分类」下拉项 | 14px 灰图标 | `resolveCategoryIcon` 导入改为 `import type { ManagedCategory }` |
| `category/charts/TrendMatrixView.tsx` | 分类 × 月份矩阵行头 | 14px 灰图标 | 保留 `max-md:hidden`（窄屏首列吸附，不显示图标），沿用 `StructureDonutView` 的同款写法 |
| `category/charts/WeekdayHeatmap.tsx` | 分类 × 星期热力行头 | 14px 灰图标 | 保留 `!isMobile` 条件 |

收口后 `rg -n 'resolveCategoryIcon' web/src/` 只剩 `lib/categories.ts`（定义）、`CategoryIconBadge.tsx` 与 `SidebarAnalyticsWidgets.tsx` 的 `getCategoryIcon` 兼容导出。

### 取舍说明

- **未归类徽章用 `"uncategorized"` 哨兵 id。** 表单值 `UNCATEGORIZED_VALUE` 是 `"__uncategorized__"`，图标与配色解析（`resolveCategoryIcon`、`isUncategorizedCategory`）只认 `"uncategorized"`；传错会落到「其他」图标。没有从 `@/lib/derive/category-analytics` 引 `UNCATEGORIZED_ID`：该模块目前只随分类页加载，为一个字符串常量把它拉进账本侧的 chunk 不划算。三处调用点均有一行注释说明两者区别。
- **「未归类」何时给徽章。** 它是可选的同级选项时（批量改分类、抽屉快速改分类、记一笔网格）给未归类徽章，保证列表文字对齐。`CategoryRulesPanel` 里它是禁用的当前值占位，且这个列表本身全是未归类账目；给它加徽章会让每一行的触发器都带一个琥珀色徽章，属于重复噪音，因此保持纯文字。
- **尺寸预算。** 记一笔网格桌面端 6 列：640px 弹窗去掉内边距后网格宽 592px，单格约 92px，徽章加间距占 24px 后名称可用约 50px，4 个汉字（48px）放得下；390px 手机 3 列，名称可用约 72px。现有分类在两种宽度下实测均无省略。各下拉触发器（桌面实测 32–36px 高）容纳 20px 底板，不改变高度。

## 3. 文案去工程化

| 文件 | 原文 | 改为 |
| --- | --- | --- |
| `pages/Ledger.tsx` | 报销闭环（工具条按钮） | 报销与垫付 |
| `category/PersistedRulesWorkbench.tsx`、`category/CategoryRulesPanel.tsx` | 已持久化规则（SQLite 规则引擎） | 自动归类规则 |
| `category/RuleFormDialog.tsx` | 保存后写入 SQLite 规则引擎与审计链 | 保存后写入本地规则并记录变更历史 |
| `category/CategoryDetailDrawer.tsx` | 标出参考红线 | 标出月度上限线 |
| `charts/ShockRunwayChart.tsx` | 刚性月支出基线 | 固定月支出 |
| `charts/ShockRunwayChart.tsx` | 缺少可动用资产或刚性支出基线 | 缺少可动用资产或固定月支出数据 |
| `charts/ShockRunwayChart.tsx` | 当前推演剩余资产（图表系列名） | 推演后可用资产 |
| `charts/ShockRunwayChart.tsx` | 当前推演（图例） | 模拟走势 |
| `pages/ShockRunway.tsx` | 逐月余额推演（下钻标题） | 逐月余额变化 |
| `pages/AssetsLiabilities.tsx` | 按当前优先级推演 / 推演按当前优先级 | 按当前顺序估算 |
| `sidebar/DrilldownAnalyticsPanels.tsx` | 暂无日均基线 | 暂无日均参考 |
| `entry/EntryDetailDrawer.tsx` | 暂无月度基线 | 暂无月度参考 |
| `settings/PolicySection.tsx` | 待主题引擎（T1）接入后开放切换（强调色、密度两处说明） | 当前固定默认设置，后续版本开放切换 |
| `settings/PolicySection.tsx` | （待主题引擎启用）（两处 `aria-label`） | （暂未开放） |
| `settings/PolicySection.tsx` | 等待主题引擎接入密度变量 | 暂未开放切换 |

`当前推演剩余资产` 先于其子串 `当前推演` 按整行替换，未产生「模拟走势剩余资产」这类连带误改。以上原文均未出现在测试或审计脚本中。

## 4. 有意未改动

- `settings/RulesSection.tsx:108` 的说明仍含「已持久化规则写入 SQLite 规则引擎」，该文件不在本任务写域，留待后续。
- `EntryDetailDrawer.tsx` 在不可改分类时的只读分支仍用 `getCategoryIcon` 渲染裸图标；它不属于本次列出的 7 处 `resolveCategoryIcon` 调用点。若要统一，需要同时传入 `icon_key`，否则自定义分类的配色会与下拉项不一致。
- 开发注释（`ReimbursementDrawer.tsx` 文件头、`PersistedRulesWorkbench.tsx` / `CategoryRulesPanel.tsx` 文档块、`PolicySection.tsx` 的 `TODO(T1)`）不对用户展示，保持原技术表述。

## 5. 验证

均在最终代码上执行。

| 检查 | 结果 |
| --- | --- |
| `bun run typecheck` | 0 错误 |
| `bun test` | 135 通过 / 0 失败（18 个文件） |
| `bun run build:web` | 通过，无 chunk 告警 |
| `./tools/gate/run.sh --only contracts` | 8/8 契约通过 |
| `a11y-audit.mjs --dark` | `ALL_9_ROUTES_PASS`，`staticColors=0` |
| `layout-audit.mjs --dark` | 字号 6 种 `[11,12,14,16,20,30]px`，按钮高度 `[24,32]px`，undersized 0，嵌套卡片 0，同级卡片墙 0 |
| `mobile-audit.mjs` | 13 个视图，溢出 0、越界 0、挤压 0 |
| `m4-interaction-audit.mjs --dark` | 9/9（含规则工作台「请选择目标分类」与待确认队列用例） |

另用一次性 CDP 脚本（未入库）截图核对了审计不会打开的状态：记一笔分类网格（桌面明暗、390px）、矩阵与热力行头、规则表单 / 抽屉 / 批量改分类三个展开的下拉，以及抽屉触发器的已归类与未归类两种状态。徽章对齐、无裁切、无省略，控制台 0 错误。
