# Yunshu v0.3.0 Phase D · Taste-Skill 2.5.1 核心壳层、账户切换与全局命令检索

> 日期：2026-12-01 · 分支：`wt/v03-taste-shell` · 范围：核心壳层、外观令牌、工作区/账户切换器、富账户下拉、品牌图标、升级快捷键与 `⌘K` 命令检索

## 1. Taste-Skill 2.5.1 视觉与动效令牌

- **画布与双层级表面**（[web/src/style.css](file:///Users/yeshugen/workspace/yunshu/web/src/style.css)）：
  - 浅色画布采用微暖宣纸色调 `--background: oklch(0.988 0.002 85)` 与 `--sidebar: oklch(0.982 0.002 85)`，与纯白 `--card` 形成克制的双层级对比，不使用毛玻璃或三层嵌套卡片。
  - 深色模式卡片（`.dark [data-slot="card"]` / `.dark .ys-card-surface`）增加 `1px` 顶部内嵌高光 `inset 0 1px 0 0 oklch(1 0 0 / 7%)`。
- **动效令牌与微交互工具类**：
  - `--m-in: 150ms`、`--m-out: 120ms`、`--m-press: 90ms`、`--m-panel: 200ms`、`--m-ease: cubic-bezier(0.2, 0.8, 0.2, 1)`、`--m-ease-enter: cubic-bezier(0.22, 1, 0.36, 1)`。
  - 提供 `.ys-card-interactive`（悬停 `translateY(-2px)`）、`.ys-media-zoom`（框内 `1.025x` 放大）、`.ys-btn-tactile`（按压 `0.985` 回弹）及 `.ys-kbd`（纯 CSS token 触感键帽），并在 `@media (prefers-reduced-motion: reduce)` 中统一关闭位移与动画。
- **三组编辑风强调色预设**（[web/src/lib/theme.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/lib/theme.tsx) & `style.css`）：
  - `ink`（墨石黑）、`pine`（松烟青）、`terracotta`（陶土金），连同既有 5 预设在 `AppearanceMenu` 中采用 `4×2` 网格排布。
  - 实测 WCAG AA 对比度（浅色 / 深色）：
    - `ink`：浅色 vs fg `17.49:1` / bg `16.92:1` / muted `16.04:1`；深色 vs fg `15.29:1` / bg `15.29:1` / muted `11.69:1`
    - `pine`：浅色 vs fg `7.65:1` / bg `7.40:1` / muted `7.01:1`；深色 vs fg `11.03:1` / bg `11.03:1` / muted `8.43:1`
    - `terracotta`：浅色 vs fg `6.23:1` / bg `6.03:1` / muted `5.72:1`；深色 vs fg `10.44:1` / bg `10.44:1` / muted `7.98:1`

## 2. 侧栏工作区与身份切换器（`WorkspaceAccountMenu`）

- 新增 [WorkspaceAccountMenu.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/WorkspaceAccountMenu.tsx) 并接入 [App.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/App.tsx) 侧栏底部与窄屏「更多」抽屉底部（保留 `data-testid="sidebar-runtime-status"` / `mobile-runtime-status`，移除原有 `MyGo · go_version · platform` 工程文案）。
- 支持：
  1. 一键切换 `真实账本` ↔ `演示数据`（`useWorkspace().setDataset` + `⌘⇧D`）；
  2. 云同步身份展示与管理（已登录邮箱/设备/退出、离线降级重连、本地模式跳转设置）；
  3. 默认偏好支付账户固定（持久化至 `localStorage["yunshu.default_account_id"]`，内嵌 `AccountSelect`）；
  4. 快捷跳转账户管理（`#settings-accounts`）、外观设置面板与快捷键指南。
- 严格保留 `NAV[].label` 原样不变，通过 `app/page_set_test.go` 原生路由对账。

## 3. 品牌图标扩展与富账户选择器（`AccountSelect`）

- **品牌库扩展**（[brands.ts](file:///Users/yeshugen/workspace/yunshu/web/src/lib/brands.ts)、[brands.test.ts](file:///Users/yeshugen/workspace/yunshu/web/src/lib/brands.test.ts)、[icons.ts](file:///Users/yeshugen/workspace/yunshu/web/src/lib/icons.ts)）：
  - 新增并强化 `hsbc`（汇丰，`simple-icons` 矢量）、`standardchartered`（渣打）、`amex`（American Express，`simple-icons` 矢量）、`jcb`、`cgb`（广发）、`dbs`（星展）、`schwab`（嘉信）、`tiger`（老虎），并将 `airchina`、`ceair`、`csair` 升级为官方矢量路径。
  - 在 `ICONS` 中新增 `account` 语义映射组。
- **富账户选择器**（[AccountSelect.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/account/AccountSelect.tsx)）：
  - 基于 Popover + Command 实现本地实时检索，按类型分组（`银行卡 / 信用卡 / 电子钱包 / 投资 / 现金 / 服务与云账户 / 其他账户`）。
  - 展示 `BrandIcon`、账户名、`···· last4`、币种徽标、`已停用`徽标及底部 `+ 新建账户` 内建创建弹窗。
  - 已接入 [SubscriptionFormDialog.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/subscription/SubscriptionFormDialog.tsx) 与 [Ledger.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/pages/Ledger.tsx) 流水筛选栏。
  - 在 [AccountsSection.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/account/AccountsSection.tsx) 顶部新增币种与账户类型结构条，并在账户行右侧展示已确认支出的按账户占比迷你进度条。

## 4. 升级快捷键与 `⌘K` 全局命令检索

- **双键 Go-To 和弦与工作区快捷键**（[shortcuts.ts](file:///Users/yeshugen/workspace/yunshu/web/src/lib/shortcuts.ts)、[App.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/App.tsx)）：
  - 支持 `g` + `t/l/c/s/g/b/v/r/,`（900ms 和弦窗口，非编辑焦点且无打开模态框时生效，附底部和弦提示胶囊），以及 `⌘⇧D`（切换数据集）与 `⌘⇧A`（打开工作区切换器）。
  - 升级 [ShortcutHelpDialog.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/ShortcutHelpDialog.tsx)：实时搜索过滤、`.ys-kbd` 触感键帽、`g` 跳转速查条、当前页面快捷键高亮徽标及键位模式指示。
- **`⌘K` 索引、前缀作用域与右侧微预览**（[search.ts](file:///Users/yeshugen/workspace/yunshu/web/src/lib/search.ts)、[search.test.ts](file:///Users/yeshugen/workspace/yunshu/web/src/lib/search.test.ts)、[GlobalSearchPalette.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/search/GlobalSearchPalette.tsx)）：
  - 新增索引账户（含品牌别名与尾号）、分类与工作区/系统命令。
  - 支持作用域过滤胶囊与前缀语法：`@` 账户、`#` 分类、`$` 外币/金额（不破坏 `>500` 金额门槛解析）、`>` 命令。
  - 在 `md+` 桌面宽屏渲染右侧实时微预览面板。

## 5. 门禁与验证摘要

- `bun run typecheck`、`bun test`、`bun run build:web` 全通过。
- 契约检查 `hex`、`visual`、`routes` 等 8/8 通过（`web/src/components/**/*.tsx` 零 `#hex` 硬编码，零内联 `rgb(...)`）。
- 5 项 CDP 审计（`a11y-audit`、`a11y-audit --dark`、`layout-audit`、`conflict-audit`、`mobile-audit`、`m4-interaction-audit`）全通过。
- 运行 `./tools/gate/pr-open.sh T-yunshu-v03-taste-shell --allowed ... --local` 生成 `.gate/pr.json`（`gate.ok == true`）。
