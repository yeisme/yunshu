# 记一笔弹窗交互与右侧边栏美化及分析能力报告（T-yunshu-v68-modal-sidebar-lab）

- 日期：2026-11-24
- 仓库：`/Users/yeshugen/workspace/yunshu`（基线 `1cecde9`）
- 规范对齐：`spec/UI-BEAUTY-V1.md`、`spec/LAYOUT-SYSTEM-V1.md`
- 截图目录：`docs/shots-v56/`（10 张真浏览器 2× DPR CDP 截图）

---

## 一、设计目标与核心改造

针对主人原话与现场问题截图（右侧边栏下半空白、开发者术语 `confirmation_token / expected_revision`、原始技术 ID `Ledger.Entries · led_demo_0405` 裸露、底部仅有「只读预览，暂无写操作」），完成三项系统级重构：

### 1. 记一笔 & 编辑账目：改为居中模态弹窗（`EntryFormDialog`）
- **文件**：`web/src/components/yunshu/entry/EntryFormDialog.tsx`（`EntryFormSheet.tsx` 保留兼容别名导出）。
- **弹窗规范**：采用 `DialogContent size="lg"`（`640px`，严格遵循 `LAYOUT-SYSTEM-V1` 三档浮层宽度，零 `max-w-*` 散装覆写），在 `1440×900` 视口实测 `640×656px` 居中无滚动条、零水平偏移；空表单点击遮罩可关闭，已输入或提交中自动启用 `preventOutsideClose` 防止误触丢失；支持 `Esc` 关闭、焦点精确归还触发元素、`⌘↵ / Ctrl+Enter` 快捷保存。
- **高频录入体验**：
  - **四向分段切换**（支出 / 收入 / 退款 / 转账 + Lucide 方向图标，`role="radiogroup"` 方向键切换）。
  - **Hero 30px 整数分金额输入**：保留纯 `BigInt` 整数分解析与千分位实时格式化，提示文案改为人话「精确到分 · 整数存储」。
  - **商户快捷补全 + 常用分类自动推荐**：输入支持历史 Top 20 商户 `<datalist>`，新增模式下方提供 5 个高频商户快捷芯片；点击芯片（如「盒马鲜生」）自动填入商户并依据历史自动推荐最常用分类（「餐饮」）。
  - **11 项可视化图标分类网格**：以发丝线图标芯片替代深层下拉，`Tab / 方向键` 可达；右侧业务日期附带「今天 / 昨天」一键切换。
  - **连续记账闭环**：底部提供「保存并继续」（提交后不关弹窗、顶部绿色行内 `aria-live="polite"` 播报并累计连续记账笔数）与主按钮「记一笔」；编辑模式保留「修改前后对比」实时 diff 面板与人话审计说明（彻底移除 `expected_revision` / `entry_id` 开发者标题）。
  - **跨场景预填**：支持 `initialMerchant` / `initialDate` / `initialCategoryId`，从每日分析或商户分析侧边栏一键「补记该日一笔」「记一笔该商户」直达预填弹窗。

### 2. 右侧边栏全面美化与动作补完（`EntryDetailDrawer` + `ChartDetailSheet`）
- **文件**：`web/src/components/yunshu/entry/EntryDetailDrawer.tsx`、`web/src/components/yunshu/ChartDetailSheet.tsx`。
- **统一覆盖全部入口**：`Today`（最近账目 + 待处理队列）、`Ledger`（待确认队列 + 全部流水表）、`GlobalSearchPalette`（`⌘K` 搜索账目）全部收敛至同一套 `EntryDetailDrawer`（`size="md"` = `448px`）。
- **彻底解决截图四大痛点**：
  1. **消灭下半空白**：以「品牌身份头 → 30px 金额与状态 → 2×2 图标化核心属性 → 事实核对信号 → 3 格核心指标 → 商户单笔走势图 → 本月分类占比与 Top 3 商户 → 同商户近期记录 → 事业分摊 → 默认折叠来源区」建立清晰纵向节拍。
  2. **消灭开发者语言**：移除全部 `confirmation_token`、`expected_revision`、`Ledger.Entries · led_demo_xxx` 正文露出；改为人话状态说明（如「待确认（来源不一致）· 暂不计入本月合计，核对后可一键确认入账」）。
  3. **来源与编号默认折叠**：`CollapsibleSourceDisclosure` 默认仅显示「来源与版本 · 1 条凭据 · 第 1 版」，点击展开才显示账目编号、一键复制按钮、来源渠道与计入规则。
  4. **底部与行内真正可执行动作**：
     - 待确认账目底部提供系统蓝主按钮 **「确认入账」**（直连 `confirmEntries`），点击后侧边栏内实时切换为「已确认」、更新统计指标、播报 `aria-live` 结果；
     - 未作废账目支持 **行内 1 键改分类**（直连 `updateEntry`）、**「编辑」**（拉起 `EntryFormDialog`）、**「作废」**（拉起 `EntryVoidDialog`）；
     - 共享基底 `ChartDetailSheet` 移除「只读预览，暂无写操作」负面占位，默认折叠来源区并为 `breakdown` 明细自动渲染可视化占比条。

### 3. 右侧边栏数据分析引擎与可视化组件
- **纯整数分派生引擎**：`web/src/lib/derive/entry-analytics.ts`（`deriveEntryAnalytics` / `deriveDayAnalytics` / `deriveMerchantDrillAnalytics`），全部金额以整数分计算，样本不足或未知严格返回 `null` 并渲染 `—`，零编造数字、零 AI 空话。
- **侧边栏图表与图标组件**：`web/src/components/yunshu/sidebar/SidebarAnalyticsWidgets.tsx` 与 `DrilldownAnalyticsPanels.tsx`：
  - `SidebarMetricStrip`：3 格图标化发丝线指标条（同商户累计、较商户均值偏差与频次、占本月分类占比与排名）；
  - `SidebarSignalList`：确定性事实核对信号（疑似 7 日内重复、待确认入账对月度总额精确影响、高于/低于商户历史均价、近似月度周期、首次出现商户、未归类提醒）；
  - `MerchantTrendChart`：纯 SVG + CSS 变量柱线走势微图（含均值虚线参考线、待确认虚线框、当前笔系统蓝高亮；仅 1 笔时诚实展示单笔基准）；
  - `CategorySharePanel`：本月分类堆叠占比条、同类分位排名及本月该类 Top 3 商户横向对比条；
  - `DayDetailPanel` & `MerchantDetailPanel`：升级 `Today` 与 `Ledger` 的每日柱图下钻与商户对比下钻，支持在侧边栏内点击任意流水直接切入该笔 `EntryDetailDrawer`，形成连贯分析闭环。

---

## 二、真浏览器交互实测与审计结果

### 1. E2E 交互断言（headless Chrome CDP @ `1440×900`）
```json
{"name":"Create modal centered & clean","width":640,"height":656,"centerOffset":0,"fitsViewport":true,"hasDevJargon":false}
{"name":"Create modal inline validation","ok":true}
{"name":"Create modal save-and-continue","clicked":true,"stayOpenNotice":true}
{"name":"Pending entry sidebar analytics & actions","width":448,"hasAnalytics":true,"hasConfirmBtn":true,"hasEditBtn":true,"hasDevJargon":false}
{"name":"One-click confirm inside right sidebar","ok":true}
{"name":"Edit modal from sidebar with live diff","ok":true}
{"name":"Day drilldown analytics sidebar","clickedDay":true,"hasDayPanel":true}
{"name":"Merchant drilldown analytics sidebar","clickedMerchant":true,"hasMerchantPanel":true}
```

### 2. 构建、无障碍与布局门禁
- `bun run typecheck && bun run build:web`：`BUILD_OK`（零报错）
- `node tools/a11y-audit.mjs`（浅色）：`ALL_8_ROUTES_PASS`（`staticColors=0`, `outlineNone=0`, `svgsWithoutHidden=0`, `nestedButtons=0`, `horizontalOverflow=0`）
- `node tools/a11y-audit.mjs --dark`（深色）：`ALL_8_ROUTES_PASS`
- `node tools/layout-audit.mjs`：`LAYOUT_AUDIT_PASS`（`drawerWidths=3 [384,448,640px] rawOverrides=0`, `cardPaddings=2 [16px,24px]`, `sectionGaps=1 [16px]`, `fontSizes=6 [11,12,14,16,20,30px]`, `buttonSizes=2 [24,32px] undersized=0`, `nestedCards=0`, `cardWalls=0`, `spinners=0`；`Today ChartDetailSheet (md)` 焦点归还 `focusReturned=true`）

---

## 三、截图清单（`docs/shots-v56/`，10 张真浏览器 2× DPR 截图）

1. `01-create-entry-modal-light.png`：今日页点击「记一笔」打开居中模态弹窗（浅色，640px 无滚动条）
2. `02-create-entry-modal-dark.png`：账本页深色「记一笔」弹窗（点击「盒马鲜生」芯片自动推荐「餐饮」分类 + 输入金额 `128.50`）
3. `03-create-entry-modal-validation.png`：弹窗行内表单校验错误态（红框 + 行内中文提示，无浏览器 alert）
4. `04-sidebar-pending-analytics-light.png`：待确认账目「盒马鲜生」右侧边栏（含待确认入账影响、低均价信号、3 格指标、6 笔趋势图、分类占比与一键「确认入账 / 编辑 / 作废」）
5. `05-sidebar-pending-confirmed-live.png`：在侧边栏内直接点击「确认入账」后的实时更新态（状态切换已确认、绿色播报条、同商户累计与分类排名即时刷新）
6. `06-sidebar-confirmed-analytics-dark.png`：今日页深色「淘宝」已确认账目右侧边栏（深色图表对比度与交互分类选择）
7. `07-sidebar-analytics-scroll-bottom.png`：右侧边栏下半区（本月同类 Top 3 商户、同商户近期记录、事业分摊及展开后的来源核验区）
8. `08-sidebar-day-analytics.png`：今日页日支出柱点击下钻「每日分析」侧边栏（3 格摘要 + 当日分类图标分布条 + 可点击流水 +「补记该日一笔」）
9. `09-sidebar-merchant-analytics.png`：账本页商户对比点击下钻「自如」商户分析侧边栏（近 30 天对比 + 8 笔趋势图 +「记一笔该商户」）
10. `10-edit-entry-modal-diff.png`：由右侧边栏点击「编辑」拉起的居中编辑弹窗（展示实时「修改前后对比」发丝线 diff 面板）

---

## 四、最薄弱环节与后续建议

- **预览态样本截断边界**：在无 Go 桌面运行时的浏览器预览中，流水分析基于最近 60 笔快照推导；当接入真实 SQLite 全量账本时，`deriveEntryAnalytics` 会自动基于完整历史计算更精准的周期与分位值，但目前在无真 Go 后端写库环境下未回放并发 `YUNSHU_REVISION_CONFLICT` 错误恢复路径（代码侧已保留完整版本冲突检测与「刷新最新数据」恢复按钮）。
- **行内改分类聚焦视觉**：打开右侧边栏时 Radix 自动将首个键盘焦点落在「分类」行内下拉上（浅蓝焦点环），键盘可达性极佳；若希望视觉首帧更静默，后续可将首焦移至只读标题节点（`tabIndex={-1}`）而保留 Tab 第一跳进入分类下拉。
