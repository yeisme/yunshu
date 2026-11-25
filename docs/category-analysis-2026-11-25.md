# 分类多维图表分析与分类管理设计报告（T-yunshu-v69-category-analysis）

- 日期：2026-11-25
- 仓库与分支：`/Users/yeshugen/workspace/yunshu-s3-crud`（`wt/s3-crud`，基线 `2cbe04c`）
- 规范对齐：`spec/UI-BEAUTY-V1.md`、`spec/LAYOUT-SYSTEM-V1.md`
- 允许路径范围：`internal/app`、`web/src`、`docs/shots-v57`、`docs/category-analysis-2026-11-25.md`
- 截图目录：`docs/shots-v57/`（12 张真浏览器 2× DPR CDP 截图）

---

## 一、核心设计判断与信息架构

原有界面仅在「设置」页有一条「本月归类覆盖」占比条，既缺乏针对分类的纵向与交叉维度洞察，也无法新增、重命名、排序、归档或合并分类（且设置页写死「固定 10 类（第一版不做自定义）」）。本次设计做出四项关键判断：

1. **新增独立一级工作区 `#/categories`（「分类」），挂在左侧导航「钱」分组下紧邻「账本」**
   - 没有把 6 种分类图表和分类 CRUD 硬塞进「账本」页（避免冲淡流水核对主任务），也没有深埋进「设置 → 高级」（分类分析与管理属于高频消费分析与账目治理动作）。
   - 页内用无边框底部系统蓝指示线的三段 Tab 切分工作心智：**「图表分析」** / **「分类管理」** / **「归类与规则」**，并在「账本」页顶部加「分类分析」入口、「设置 → 分类与归类规则」加「管理分类与图表」跳转、全局 `⌘K` 注册「分类分析与管理」。
2. **严守金额整数分与数据覆盖诚实语义**
   - 全部聚合与差值计算使用 `int64` / `number` 整数分（`minor`），展示端仅在最后格式化；未归类、环比上期未覆盖、未覆盖月份均返回 `null` 并渲染 `—` 或 `.hatch` 灰色斜线占位，绝不把未知显示成 `0`。
   - 待确认（`pending`）与已作废（`voided`）账目绝不混入主图总额；待确认笔数与金额在 KPI 与下钻侧栏中独立提示。
3. **不改动 `internal/store` 也能为分类写操作提供完整乐观锁 + 哈希链审计**
   - 为严格守住本轮路径边界（不碰 `internal/store` 表结构迁移），`internal/app/category.go` 直接复用现有 `category`、`ledger_categories`、`changelog`、`audit_events`、`app_idempotency` 五张表，将分类版本号原子派生自 `changelog`（`SELECT COALESCE(MAX(revision), 1) FROM changelog WHERE entity_type = 'category' AND entity_id = ?`），并在 `audit.go` 扩展 `VerifyAuditChain` 同时校验 `entry.*` 与 `category.*` 事件的 SHA-256 哈希链。
4. **单色克制 + 灰阶发丝线 + 单一系统蓝，拒绝彩色糖果饼图与卡片墙**
   - 全部图表遵循「最大项/选中项用 `--primary` 系统蓝，其余项用 6 级中立灰阶 + 线型/斜线纹理区分」，无渐变、无发光、无玻璃拟态、无 Emoji（内置 43 个精选 Lucide 线性图标）。
   - 分类管理列表采用表头 + 发丝线表格（`0` 卡片墙、`0` 嵌套卡片），全部弹窗与右侧抽屉复用 `LAYOUT-SYSTEM-V1` 规范三档宽度（`sm=384px` / `md=448px` / `lg=640px`）。

---

## 二、后端 Go 用例层改造（`internal/app`）

### 1. 分类全生命周期写用例（`internal/app/category.go`）
全部写操作走 `WithWriteTx`，强制 `idempotency_key`（重放同结果、参数不同报 `YUNSHU_IDEMPOTENCY_CONFLICT`）、乐观锁 `expected_revision`（版本冲突报 `YUNSHU_REVISION_CONFLICT`）、写 `changelog` 与 SHA-256 哈希链 `audit_events`（任一步失败整事务回滚）：

- `GetCategory` / `ListCategories`：返回分类基础元数据、从 `changelog` 派生的 `revision`，以及当前已确认/待确认笔数与确认总额（`int64` 分）。
- `CreateCategory`（`category.create`）：同方向（`expense` / `income` / `transfer`）重名防重、同步 `INSERT OR IGNORE INTO ledger_categories` 保障所有历史与现有账本外键可用。
- `UpdateCategory`（`category.update`）：修改名称、说明、分组、预算提示或排序值，审计记录精确 before/after 哈希。
- `ArchiveCategory` / `RestoreCategory`（`category.archive` / `category.restore`）：**禁止物理删除**，禁止归档系统内置分类（`YUNSHU_PERMISSION_DENIED`）；已归档分类禁止新建归入。
- `MergeCategory`（`category.merge`）：高风险迁移用例——同事务把源分类下所有未作废账目迁移至目标分类（目标必须同方向且未归档），逐笔递增 `ledger_entry_metadata.revision`、同步 `review_queue.revision`、写 `changelog` 并为每笔迁移账目写入链式 `entry.edit` 审计事件（已确认账目标记 `permission_used="C"`，其余 `"D"`），末尾写入 `category.merge` 总审计记录；可选在同事务归档源分类。
- `ReorderCategories`（`category.reorder`）：批量重排 `sort_order`，校验全量 `expected_revision`，任一项冲突整体回滚。

### 2. 分类聚合分析用例（`internal/app/category_analytics.go`）
- `(*App).CategoryAnalytics(ctx, q)` 在单次 `WithReadTx` 快照内执行纯 `int64` 分统计：
  - 仅聚合 `status = 'confirmed'` 的主总额与环比，单独输出 `pending_count` / `pending_minor`；
  - 计算 `uncategorized_ratio_bp`（总额为 0 时返回 `nil`）、帕累托 Top 3 占比、每类 Top 商户分布；
  - 月度趋势序列以月度覆盖表核验：未覆盖月份严格返回 `covered: false, total_minor: nil`。

### 3. 混合审计链校验与测试（`internal/app/audit.go`、`internal/app/category_test.go`）
- 扩展 `VerifyAuditChain` 以统一验证 `entry.*`、`category.*` 交叉写入时的连续 `prev_hash -> event_hash` SHA-256 哈希链。
- 新增 8 组 Go 单元测试（含注入写审计失败时的 `MergeCategory` 整事务回滚、并发版本冲突回滚、纯整数分覆盖缺口测试），`internal/app` 全部 23 项测试全绿通过。

---

## 三、前端图表分析、下钻抽屉与分类管理（`web/src`）

### 1. 纯整数分分析引擎与全局分类 Store
- **`web/src/lib/derive/category-analytics.ts`**：支持 5 个时间窗（本月 / 近 3 个月 / 近 6 个月 / 近 12 个月 / 全部）与方向切换（支出 / 收入），输出：
  - 核心 KPI（已确认总额、活跃分类数、Top 3 集中度、归类覆盖率与跨方向待归类提醒）；
  - 分类结构明细（含上期对比环比，若上期未覆盖则为 `null`）；
  - 帕累托累计占比与 80% 阈值线、赫芬达尔-赫希曼集中度指数（HHI）；
  - 多月趋势矩阵（按覆盖月份标记，缺失月份 `null`）；
  - Top 8 分类 × 周一至周日 7 天消费热力矩阵与周末占比；
  - 频次 × 客单价四象限散点坐标（中位数十字参考线）；
  - 单分类下钻分析（`deriveCategoryDrilldownAnalytics`：单月走势、Top 5 商户、周内节律、确定性事实核对信号、近期明细）。
- **`web/src/lib/categories.ts`**：基于 `useSyncExternalStore` 的响应式分类仓库，运行时优先探测桌面 MyGo `Category.*` 绑定；无桌面绑定时在浏览器预览态使用与 `internal/app` 契约完全同构的本地镜像层（同样执行 `idempotency_key`、`expected_revision`、禁止物理删除/禁止归档内置分类、合并时实时投影所有流水行与审计日志）。

### 2. 六维可视化图表套件（`web/src/components/yunshu/category/CategoryCharts.tsx`）
1. **分类占比结构图（三视图切换）**：
   - **排行条（默认）**：图标 + 金额 + 占比 + 笔数 + 较上期环比徽章 + 灰阶/主蓝发丝线进度条；
   - **矩形树图（Treemap）**：接入 ECharts `CategoryTreemap`，按面积直觉对比量级；
   - **圆环图（Donut）**：交互式灰阶+系统蓝多段环图，悬停/点击实时联动中心指标与列表行。
2. **帕累托二八集中度图（`ComposedChart`）**：金额柱 + 累计占比系统蓝折线 + 80% 虚线参考线 + HHI 集中度指标 + 4 条可点击「关键结构特征」摘要（头部核心分类、累计 80% 门槛、客单价最高类、频次最高类），与左侧结构卡保持视觉高度平衡。
3. **月度演变趋势图（三模式切换）**：
   - **金额堆叠**：Top 5 分类 + 其余堆叠柱，缺失月份用 `.hatch` 斜线槽占位，单 X 轴确保月份刻度清晰可读；
   - **占比漂移（100% 归一）**：消除总额波动，专门观察各类占比结构迁移；
   - **多类折线对比**：勾选 1–3 个分类直接同屏折线对比，附均值虚线。
4. **分类 × 星期消费热力矩阵（`CategoryWeekdayHeatmap`）**：Top 8 分类 × 周一至周日 7 格热力色阶，附右侧周末占比与底部日合计；点击任意有数据格子即在下方展开该「分类 × 星期」的真实账目下钻清单。
5. **频次 × 客单价四象限气泡图（`CategoryQuadrantScatter`）**：横轴笔数、纵轴均价、气泡面积映射总金额，中位数虚线自然划出「高频高额 / 低频大额 / 高频小额 / 低频低额」四象限，下方配可点击分类芯片直达下钻。
6. **单分类右侧下钻抽屉（`CategoryDetailDrawer`，`size="md"` = `448px`）**：点击任意图表中的分类均可滑出，包含 3 格指标条、确定性事实核对信号、纯 SVG 月度趋势微图（含均值虚线与未覆盖斜线）、Top 5 商户条、周内节奏微柱、可点击直达 `EntryDetailDrawer` 的近期账目，以及「记一笔该分类」「管理此分类」快捷操作。

### 3. 分类管理、合并审计与归类规则工作台
- **`CategoryManagementPanel.tsx`**：搜索、方向筛选、显示已归档开关；发丝线表支持行内 ↑↓ 调序、分析下钻、编辑、合并、归档/恢复（内置分类锁定不可归档），底部提供可折叠的「分类变更审计轨迹」（展示 `audit_id`、版本号、迁移与修改摘要）。
- **`CategoryFormDialog.tsx`**（`size="md"` = `448px`）：新建/编辑分类，支持 24 枚 Lucide 图标网格单选、同方向重名校验、编辑实时前后 diff 预览，静默按钮忙碌态（零转圈）。
- **`CategoryMergeDialog.tsx`**（`size="sm"` = `384px` + `preventOutsideClose`）：展示待迁移已确认/待确认笔数与总额；当涉及已确认账目时强制勾选「已确认账目将逐笔留审计」复选框才解锁合并确认。
- **`CategoryRulesPanel.tsx`**：升级原设置页静态占位条为可点击分类占比条；内置「未归类待清理」工作台（当前示例数据存在 14 笔收入尚未建立收入分类，工作台自动检测并给出「+ 新建收入分类」一键入口，建立后立即可归类）；同时呈现同商户分类冲突提醒、高置信品牌归类建议（一键批量应用）及已沉淀商户规则表。
- **全站实时联动**：改造 `entry-service.ts`、`EntryFormDialog.tsx`、`EntryDetailDrawer.tsx`、`PendingBatchBar.tsx`、`RulesSection.tsx`、`SidebarAnalyticsWidgets.tsx`、`Ledger.tsx`、`App.tsx`、`search.ts`——新增、重命名、归档或合并分类后，记一笔弹窗、单笔详情抽屉、待确认批处理栏、账本流水、设置页与搜索全部即时同步。

---

## 四、真实校验与实测证据

### 1. Go 后端静态检查与单元测试
```text
$ cd /Users/yeshugen/workspace/yunshu-s3-crud/internal && CGO_ENABLED=0 go vet ./app/... && CGO_ENABLED=0 go test -v ./app/...
PASS
ok  	yunshu/internal/app	(23 tests passed, 0 failed)
```
涵盖 `TestListCategoriesSeededAndAggregates`、`TestCreateCategoryIdempotencyDuplicateAndLedgerCategoriesSync`、`TestUpdateCategoryAndRevisionConflict`、`TestArchiveRestoreCategoryAndRecordEntryGuard`、`TestMergeCategoryMigratesEntriesAuditsAndRollsBackOnAuditFailure`、`TestReorderCategoriesAtomicBatchAndConflictRollback`、`TestCategoryAnalyticsPureInt64CoverageAndMerchants`、`TestVerifyAuditChainAcrossMixedEntryCategoryAndMergeEvents` 等全部 23 项测试。

### 2. Bun 前端单测、类型检查与产物构建
```text
$ cd /Users/yeshugen/workspace/yunshu-s3-crud/web && bun test src/lib/derive/category-analytics.test.ts src/lib/today-zero.test.ts
 7 pass
 0 fail
 43 expect() calls
Ran 7 tests across 2 files.

$ bun run typecheck && bun run build:web >/tmp/v69.log 2>&1 && echo BUILD_OK
$ tsc --noEmit
BUILD_OK
```

### 3. 全站无障碍（浅色 + 深色）与布局系统门禁
```text
$ node tools/a11y-audit.mjs
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_8_ROUTES_PASS

$ node tools/a11y-audit.mjs --dark
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_8_ROUTES_PASS

$ node tools/layout-audit.mjs
PASS | 卡片内边距种类          |  2 (≤ 2) | [16px, 24px]
PASS | 区块间距种类           |  1 (≤ 3) | [16px]
PASS | 字号种类             |  6 (≤ 6) | [11px, 12px, 14px, 16px, 20px, 30px]
PASS | 按钮尺寸种类           |  2 (≤ 4) | [24px, 32px] undersized=0
PASS | 嵌套卡片数            |  0 (= 0) | 0
PASS | 连续同级卡片≥3组数       |  0 (= 0) | 0
PASS | 转圈加载器数量          |  0 (= 0) | static=0
LAYOUT_AUDIT_PASS
```

### 4. `#/categories` 真浏览器 CDP 专项审计（浅色 / 深色 / 1100px 窄屏 / 交互闭环）
- 控制台报错与未捕获异常：`0`
- 三 Tab（图表分析 / 分类管理 / 归类与规则）及深色、窄屏巡检：`h1Count=1, headingSkips=0, nestedButtons=0, svgsWithoutHidden=0, nestedCards=0, cardWalls=0, cardPaddings=["24px"], fontSizes=[11,12,14,16,20,30], buttonHeights=[24,32], undersizedButtons=0, spinners=0, overflow=0`
- 浮层尺寸与真实 CRUD 交互实测：
  - `CategoryDetailDrawer`：`width=448px`
  - `CategoryFormDialog`（新建分类「咖啡饮品」并落审计）：`width=448px`，表格行 `10 → 11` 实时刷新，审计轨迹新增 `category.create`
  - `CategoryMergeDialog`（将「咖啡饮品」合并至「餐饮」）：`width=384px`，存在强制审计确认框 `hasAck=true`

---

## 五、真浏览器 2× DPR 截图清单（`docs/shots-v57/`，共 12 张）

1. `01-categories-analytics-top-light.png`：分类分析主视图上半区（浅色，KPI 摘要 + 分类占比排行条 + 帕累托二八曲线与关键结构特征）
2. `02-categories-analytics-bottom-light.png`：分类分析主视图下半区（浅色，月度金额堆叠趋势图 + 分类×星期消费热力矩阵 + 频次×客单价四象限气泡图）
3. `03-categories-treemap-share-dark.png`：深色模式下切换为「矩形树图（ECharts Treemap）」与「100% 占比漂移趋势」
4. `04-categories-donut-compare-light.png`：浅色模式下切换为「圆环图」与「多类折线对比（餐饮 / 居住 / 交通）」
5. `05-categories-detail-drawer-light.png`：点击「餐饮」分类拉出的右侧下钻分析抽屉（448px，3 格指标 + 核对信号 + 月度趋势微图 + Top 5 商户 + 周内分布）
6. `06-categories-heatmap-drill-dark.png`：深色模式下点击「餐饮 × 周六」热力格展开的实时账目下钻明细
7. `07-categories-manage-light.png`：分类管理工作台（浅色，10 项系统分类发丝线表、排序/分析/编辑/合并/归档动作与默认折叠审计轨迹）
8. `08-categories-create-modal-light.png`：点击「新建分类」弹出的 448px 居中模态弹窗（24 枚 Lucide 图标网格 + 方向选择）
9. `09-categories-manage-after-crud-dark.png`：新建自定义分类「咖啡饮品」后深色管理列表与展开的审计轨迹（可见 `category.create` 审计编号与版本 `v1`）
10. `10-categories-merge-confirm-modal.png`：分类合并高风险确认弹窗（384px，受影响已确认/待确认账目预览 + 目标分类选择 + 归档选项）
11. `11-categories-rules-coverage-light.png`：「归类与规则」工作台（可点击分类覆盖占比条 + 14 笔未归类收入工作台与「+ 新建收入分类」引导 + 品牌规则建议）
12. `12-categories-narrow-1100-light.png`：`1100×820` 窄桌面视口自适应排布（零水平溢出、图表与标签完整可读）

---

## 六、最薄弱环节与后续建议

1. **桌面 Go 运行时绑定（`web/app_bindings.go` / `web/src/mygo.ts`）尚未桥接**
   - 因本轮允许路径明确限定在 `internal/app` 与 `web/src`，未修改仓库外围的 `web/app_bindings.go`（MyGo 绑定桥接层）。当前后端 `internal/app` 全部分类读写与聚合用例已完备并经 23 项 Go 单测验证，前端 `web/src/lib/categories.ts` 也已预留对 `mygo.Category.*` 的运行时探测；但尚未通过真 Go 桌面端联调端到端 SQLite 写入，浏览器预览仍运行在契约同构的内存镜像层上（刷新页面后浏览器预览里的自定义分类改动不会持久化到磁盘）。
   - **后续动作**：在允许改动 `web/app_bindings.go` 与 `internal/store` 的独立 PR 中暴露 `Category.*` 方法并按需为 `category` 表补充 `icon_key` 持久化列，即可零重写接通真库。
2. **自定义分类图标持久化仅在前端层**
   - 现有 `category` 表不含 `icon_key` 字段，因此本次用户在弹窗中选择的 43 枚 Lucide 图标暂存于前端状态与关键词映射表，后端表结构未做迁移。
3. **E2E 自动化审计脚本覆盖范围**
   - 既有 `tools/a11y-audit.mjs` 与 `tools/layout-audit.mjs` 固定扫描原始 8 条路由（本轮不可改 `web/tools/`）；针对新增 `#/categories` 路由已通过独立真浏览器 CDP 脚本完整跑通全部无障碍与布局规则检查（零违规），后续可将其正式并入 `web/tools/` 路由清单。
