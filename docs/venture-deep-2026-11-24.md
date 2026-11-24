# 云枢事业模块深化交付报告（2026-11-24）

- **任务**：`T-yunshu-v53-a1-venture`
- **基准提交**：`59daf03`
- **依据规范**：`spec/UI-BEAUTY-V1.md`、`spec/venture-pnl.md`、`docs/ui-audit-v2-2026-11-24.md`
- **改动边界（严格隔离）**：仅修改/新增以下路径，未触碰任何其他并行任务文件：
  - `web/src/lib/ventures.ts`
  - `web/src/pages/Ventures.tsx`
  - `web/src/components/yunshu/VentureDetailSheet.tsx`
  - `web/src/components/yunshu/VentureAttributionControl.tsx`
  - `docs/shots-v51/venture-month-report-export.png`
  - `docs/shots-v51/venture-attribution-edit.png`
  - `docs/shots-v51/venture-unattributed.png`
  - `docs/shots-v51/venture-empty.png`
  - `docs/venture-deep-2026-11-24.md`

---

## 一、五项能力实现与关键设计判断

| 能力项 | 实现路径与核心行为 | 关键设计判断 |
| --- | --- | --- |
| **1. 月报 Markdown 导出** | 在 `web/src/lib/ventures.ts` 新增 `formatMonthlyReportMarkdown()`；在 `VentureDetailSheet.tsx` 月报区顶部增加「导出 Markdown」动作栏，使用 `new Blob([markdown], { type: "text/markdown;charset=utf-8" })` + `a[download]` 触发下载，并通过 `aria-live="polite"` 播报文件名与状态。 | 受并行隔离边界约束，不修改 `VentureMonthlyReportPanel.tsx`。`VentureDetailSheet` 通过拦截传入的 `onAnnounce` 事件（`已切换至 YYYY-MM 事业月报`）同步当前选中月份，保证切换任意历史月份后导出对应月份的 `.md`（`real` 模式实时读取 `Ventures.venturePnLOf` / `VenturePnLOfWithOutput`）。 |
| **2. 归因编辑弹窗与跨事业校验** | 关联清单每行「改比例」升级为「编辑」按钮，打开 `<EditAttributionDialog>` 弹窗可改 `role`（`cost` / `revenue` / `both` / `shared`）、`share_bp`（0%–100%）与备注；使用 `validateCrossVentureShare` 实时校验同一对象跨事业 `Σshare_bp ≤ 100%`（超限时展示 `role="alert"` 与 `aria-invalid` 明确报错并禁用保存）；保存后同步刷新 P&L 与 `real` 缓存。同步升级 `VentureAttributionControl.tsx`（账本/订阅反向挂载入口）支持 `role` + `share_bp` 编辑、跨事业校验与 `real` 模式共享缓存。 | 将行内 `改比例` 升级为模态表单，同时修复 `ventures.ts` 中 `deriveVenturePnl` 与 `deriveMonthlyReport` 对 `role="both"` 口径不对称的问题（避免单笔金额既加收入又加成本导致净收益相互抵消）。 |
| **3. 顶部「N 项待归因」入口** | 在 `web/src/lib/ventures.ts` 新增 `detectUnattributedCandidates()`；在 `VentureDetailSheet.tsx` 顶部渲染折叠式「N 项待归因」入口（无待归因项时不占位），展开后支持行内切换 `role`、填写百分比（受剩余可分配上限约束）并一键「快速挂载 / 确认归因」。 | 坚持 `spec/venture-pnl.md §8` 诚实原则：**绝不自动改写 P&L**，仅做高置信候选提示（包括：已设 `role` 但 `share_bp=0` 的项、未挂且剩余可分摊 `>0` 的相关软件/云服务订阅、`self_use` 主力设备、非工资副业收入及关键词命中账目）。对变额订阅（如 `腾讯云`）诚实展示 `变额 · 最近 ¥93.50`，绝不显示假 `¥0.00`。 |
| **4. 回本进度可视化** | 在 `web/src/lib/ventures.ts` 新增 `derivePaybackBarLayout()`，在 `VentureDetailSheet.tsx` 抽取共用组件 `<PaybackProgressBar />` 并复用于 `Ventures.tsx` 卡片与详情抽屉：标出「还差 ¥X / 已回本 · 超出 ¥X」、`100%` 垂直基准线；已回本超出 `100%` 时按比例扩展刻度（如 `224%` 对应 `250%` 满槽），`0–100%` 本金段采用浅绿、`>100%` 超额段采用深绿，并保留成本为 `0` 时虚线中性槽与 `—`。 | 卡片与详情抽屉共享同一 `<PaybackProgressBar />`，并移除抽屉内原先重复的纯文字状态行，避免同屏出现两遍回本百分比与状态。全部色阶使用 `var(--state-positive)`、`color-mix` 与 `var(--series-accent)`，无渐变与硬编码色值。 |
| **5. 空态具体引导** | 在 `Ventures.tsx` 重构 `<VenturesEmptyGuide />`：讲清「账本分类只能看花在哪，事业横切维度才能核算投入是否赚回来」，以 **B站大会员（60% 归视频创作、40% 个人追番）** 为例说明分摊价值，并提供 3 个一键预填模板（「视频创作」「独立开发工具」「技术专栏连载」）与「新建第一个事业」主按钮。 | 不在界面残留开发态「预览空态」按钮；在 `real` 数据集（初始 0 事业）下自然触发真实空态。 |

---

## 二、机器验收与真浏览器 CDP 实测证据

### 1. Typecheck / Build / 约束核对

```text
$ export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH; cd /Users/yeshugen/workspace/yunshu/web && bun run typecheck && bun run build:web >/tmp/v53a1.log 2>&1 && echo BUILD_OK
BUILD_OK

$ cd /Users/yeshugen/workspace/yunshu && grep -rqE 'download|Blob' web/src/components/yunshu/VentureDetailSheet.tsx && echo EXPORT_IMPL
EXPORT_IMPL

$ cd /Users/yeshugen/workspace/yunshu && test $(ls docs/shots-v51/venture-*.png 2>/dev/null | wc -l) -ge 4 && echo SHOTS_4PLUS
SHOTS_4PLUS
```

### 2. 无头 Chrome CDP 全流程交互实测（`CONSOLE_ERRORS: 0`）

```text
OVERVIEW_AUDIT_1440: {"mainCount":1,"h1Count":1,"overflow1440":false,"bars":["已回本 · 超出 ¥2,001.00累计回收 224%0%100% 基准250%","还差 ¥736.80已回收 57%0%100% 基准线","还差 ¥294.00已回收 33%0%100% 基准线"],"nestedButtons":0,"svgsMissingHidden":0}
OVERFLOW_1100: false
UNATTRIBUTED_TEST: {"before":"6 项待归因个人域名、阿里云 等快速挂载","after":"5 项待归因个人域名、腾讯云 等收起","live":"已将「阿里云」按 80%（成本）挂入「独立开发工具」"}
ATTRIBUTION_EDIT_TEST: {"errText":"跨事业分摊超限：该对象在其他事业已占 20%，当前最多还可分配 80%（所有事业合计不能超过 100%）","saveDisabledOnErr":true,"liveAfterEdit":"已更新「百度网盘」归因：分摊费用 · 80%","rowHas80AndShared":true,"pnlChanged":true}
ZERO_SHARE_SURFACED: 3 项待归因B站大会员、Dropbox 等快速挂载
EXPORT_MARKDOWN_TEST: {"suggestedFilename":"视频创作-2026-11-月报.md","liveAfterExport":"已导出 视频创作 2026-11 月报 Markdown（视频创作-2026-11-月报.md）","hasTitle":true,"hasRevenueSection":true,"hasCostSection":true,"hasPayback":true,"mdBytes":1959}
EMPTY_STATE_TEST: {"hasBilibiliExample":true,"hasWhyGuidance":true,"hasThreePresets":true}
EMPTY_PRESET_PREFILL: 视频创作
CONSOLE_ERRORS: 0
```

### 3. CDP 实拍截图清单（4 张）

1. `docs/shots-v51/venture-month-report-export.png`：事业月报标签页与「导出 Markdown」归档栏（含 `已导出` 状态、收入/成本明细、产出单位经济）。
2. `docs/shots-v51/venture-attribution-edit.png`：关联清单「编辑」弹窗，含 `role` 选择器、`share_bp` 滑杆/快捷比例与实时跨事业超限报错（`20% + 90% = 110% > 100%`）。
3. `docs/shots-v51/venture-unattributed.png`：「独立开发工具」顶部「6 项待归因」展开面板与行内快速挂载（含变额订阅诚实金额 `变额 · 最近 ¥93.50` 与 100% 基准线回本条 `还差 ¥736.80`）。
4. `docs/shots-v51/venture-empty.png`：切换「真实数据」后 0 事业空态（B站大会员示例 + 3 个可预填建账模板）。

---

## 三、已知风险与后续边界

1. **`real` 模式下 `VentureAttributionControl` 与月度产出持久化**：`VentureAttributionControl` 已接入 `useRealVentures` 与 `VenturesApi.linkSubjectDetail` / `unlinkSubject`，在浏览器预览垫片（`mygo-preview.ts`）中 `real` 账本初始记录数为 0，需在桌面端真 SQLite 账本有导入流水时进一步回归联动标签；此外 `real` 模式月度产出数仍仅在当前会话透传 `VenturePnLOfWithOutput`（后端尚未落表）。
2. **演示会话跨标签页隔离**：`demo` 模式归因改动保存在内存响应式 store 中，刷新页面会重置为初始演示基线。
