# W6 Craft Polish：图表色彩系统、图标体系与去 AI 化文案（2026-11-29）

## 1. 背景与目标

在完成 W5 现金流引擎与报销闭环后，本次 W6 打磨聚焦前端视觉秩序、图表辨识度、图标系统统一以及全应用文案去 AI 化：

- 消除“现金跑道”“可用零花”“压力场景推演”等生硬机器翻译/AI 腔文案，改为贴合个人记账直觉的自然中文表达；
- 引入 8 色克制的编辑杂志感分类语义色板（`--cat-1..8` 与 `--cat-1-bg..8-bg`），并在明暗双主题下保持对比度与柔和边界；
- 用统一的带色底圆角图标容器 `CategoryIconBadge` 贯通分类表格、编辑弹窗、明细抽屉、构成柱状图/环形图/变化对比、象限/帕累托/树图及侧边栏商户分布；
- 优化中文字体回退栈（`Hiragino Sans GB`、`Noto Sans SC`）、`text-rendering: optimizeLegibility` 与等宽数字排版，保持字号阶梯与按钮高度契合既有 layout/a11y 契约。

## 2. 色彩与排版系统（CSS Tokens）

1. **`web/src/style.css`**：
   - `--font-sans` 增加 `"Hiragino Sans GB", "Noto Sans SC"`，增强 macOS 与 Linux/Windows 中文混排观感；
   - `html` 启用 `text-rendering: optimizeLegibility`，`.num` 显式启用 `font-feature-settings: "tnum" 1`；
   - `--chart-1..5` 从灰阶升级为 5 档低饱和编辑级图表色（琥珀棕、鼠尾草绿、钴蓝、赤陶橘、冷灰），同时新增 `--cat-1..8` 与浅底 `--cat-1-bg..8-bg`（明暗模式双套校准）。
2. **`web/src/lib/chart-theme.ts` 与 `web/src/lib/category-palette.ts`**：
   - `ChartTheme` 增加 `categories: string[]` 读取 `--cat-1..8`；
   - 新增 `resolveCategoryColorIndex`、`resolveCategoryTokens`、`isUncategorizedCategory`，按内置分类 ID、图标语义与名称哈希确定性映射至 0–7 号色槽（未分类稳定落在中性 7 号槽）。

## 3. 图标体系与图表一致性

1. **`web/src/lib/categories.ts` 与 `web/src/components/yunshu/CategoryIconBadge.tsx`**：
   - 在 `CATEGORY_ICON_CHOICES` 扩充 `flame`、`droplets`、`keyround`、`package`、`sparkles`、`umbrella`、`handheart`、`chartline` 8 枚生活场景图标；
   - 新建 `CategoryIconBadge`（`xs`/`sm`/`md`/`lg`），全部通过 `var(--cat-N)` / `var(--cat-N-bg)` 渲染（零 hex 字面量，兼容 `hex` 与 `visual` 门禁）。
2. **`编辑分类 · 居住` 等分类工作流**：
   - `CategoryFormDialog.tsx`：标题使用实时 `CategoryIconBadge`，顶部新增「图标与图表色预览」实时预览条，图标分组筛选胶囊加入 Lucide 图标，选中态高亮对应分类语义色；
   - `CategoryDetailDrawer.tsx`、`CategoryManagementPanel.tsx`、`CategoryArchiveDialog.tsx`、`CategoryMergeDialog.tsx` 全面接入 `CategoryIconBadge`。
3. **侧边栏「本月该类主要商户」与多图表统一**：
   - `SidebarAnalyticsWidgets.tsx`：「本月该类主要商户」标题加入 `Store` 图标，每行商户接入 `BrandIcon`，进度条使用所属分类语义色；「当日分类分布」接入 `CategoryIconBadge`；
   - `StructureBarsView`、`StructureDonutView`、`StructureDeltaView`、`ParetoChart`、`QuadrantScatter`、`TrendChart`、`EchartsPanels`、`CategoryInsightsCharts` 统一使用 `--cat-1..8` 与 `CategoryIconBadge`/`BrandIcon`，避免多图表色彩错位。

## 4. 全应用去 AI 化文案改造

- **路由与导航（`web/src/App.tsx`、`app/model/model.go`、`web/src/lib/search.ts`）**：`现金跑道` 改为 `压力测试`，同步 Go/前端路由标签一致性测试（`TestPageSetMatchesWebview`）。
- **压力测试页（`ShockRunway.tsx`、`ShockRunwayChart.tsx`）**：`现金跑道` → `资金可撑月数`、`红线` → `资金吃紧`、`基线` → `当前基准`、`压力场景` → `压力推演`、`还能撑` → `预计可撑`、`跑道延长 +X 月` → `可多撑 +X 月`。
- **今日页余钱条（`cashflow-view.ts`、`CashflowRunwayStrip.tsx`）**：`可用零花` → `未来 N 天可用余钱`，解释文案替换为「扣掉待付房租与固定订阅后的安全余量」，计算公式收拢至 `title` 悬浮提示，空状态原因补全中文说明。
- **报销与分类页（`ReimbursementDrawer.tsx`、`Categories.tsx`）**：`报销冲抵中心` → `报销与垫付管理`，`毛支出/净支出` → `含报销总支出/个人实际支出`，`核心构成 (80% 线)` → `核心支出集中度`，`多月结构变化` → `近几个月分类变化`。

## 5. 验证清单

- Go 路由一致性与 6 模块门禁：`gofmt`、`TestPageSetMatchesWebview`、`./tools/gate/run.sh --only contracts`；
- 前端测试与构建：`bun run typecheck`、`bun test`、`bun run build:web`；
- 无头浏览器审计：`a11y-audit.mjs --dark`、`layout-audit.mjs --dark`、`mobile-audit.mjs`、`m4-interaction-audit.mjs --dark`。
