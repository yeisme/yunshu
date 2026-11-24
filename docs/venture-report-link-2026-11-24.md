# 云枢事业月报与真实模式挂账交付报告（2026-11-24）

- **任务**：`T-yunshu-v51-venture-report-link`
- **基准提交**：`cb05299`（补齐 `docs/ui-polish-v2-2026-11-24.md` 遗留项 1）
- **依据文档**：`spec/venture-pnl.md` §3、§4.3、§6；`web/src/mygo.ts` `Ventures.*` 全部绑定签名。
- **改动边界**：仅修改 `web/src/**`、`docs/shots-v49/*.png` 与本报告，未改动 `internal/`、`app/`、`spec/`、`web/*.go`、`web/src/mygo.ts`。

---

## 一、事业月报实现（spec §4.3）

在 `VentureDetailSheet` 顶部引入双 Tab（`损益概览` / `事业月报（近 6 月）`），并保留底部操作栏「事业月报 / 返回概览」一键切换；月报主体抽离为独立组件 `web/src/components/yunshu/VentureMonthlyReportPanel.tsx`，模型派生位于 `web/src/lib/ventures.ts`：

| 区块 | 口径与交互实现 | 数据来源 |
| --- | --- | --- |
| 最近 6 个完整月切换 | `recentCompleteMonths(asOfMonth, 6)` 生成倒序 6 个月按钮组（如 `2026-11` 至 `2026-06`），切换后通过 `aria-live="polite"` 播报。 | `demo`：本地 `deriveMonthlyReport` 同步派生；`real`：按 `monthDateRange(month)` 实时调用 `Ventures.venturePnLOf` / `Ventures.venturePnLOfWithOutput`。 |
| 收入段 | 展示本月事业收入合计，并列出每笔 `role=revenue/both` 关联项（商户/标签、来源徽章、原额、折算额及显式 `按 X% 计入`）。 | 同上。 |
| 成本段 | 展示本月事业成本合计，按「订阅 / 设备摊销 / 一次性」三桶拆分并列明每项 `按 X% 计入` 与折算前后金额。 | 同上。 |
| 结果行 | 上行突出展示本月净收益（正绿负红 + 方向图标），下行并排展示累计回本进度与累计净收益，窄抽屉内不折行不重叠。 | 同上。 |
| 产出数与单位经济 | 有产出数时展示 `N 期 · 单期成本 ¥X / 单期收入 ¥Y`；无产出数时严格显示「未记录产出数，无法计算单期成本」，绝不编数字；支持就地记录/清空月度产出数。 | `demo` 写本地 store；`real` 传入 `Ventures.venturePnLOfWithOutput`。 |
| 复制月报文本 | 提供「复制月报文本」按钮，生成符合 `spec/venture-pnl.md` §4.3 结构的纯文本（含 `navigator.clipboard` + 离屏 textarea 回退），复制后经 `aria-live="polite"` 播报。 | `formatMonthlyReportText(report)`。 |
| 空月态 | 当某月无任何归属收入或成本（例如 `独立开发工具` 切换至成立前的 `2026-06`）时，显示「本月未记录任何归属该事业的收入或成本」，并诚实保留累计回本/净收益与纯文本。 | `report.is_empty === true`。 |

---

## 二、真实模式挂账与取消挂载对话框

抽离独立模块 `web/src/components/yunshu/VentureLinkDialog.tsx`（含 `VentureLinkDialog` 与 `UnlinkConfirmDialog`），并接入 `Ventures.tsx` 与 `VentureDetailSheet.tsx`：

1. **对象检索与选择（`subject_kind` = `entry | subscription | asset`）**：
   - 打开对话框后并行拉取 `Ledger.entries`、`deriveSubscriptions` 与 `BalanceSheet.snapshot()` 构造候选列表，支持按名称/ID 实时搜索筛选；`real` 模式下如列表无匹配亦支持直接填写 `subject_id`。
2. **四角色与 `share_bp` 滑杆**：
   - 支持 `cost / revenue / both / shared` 四种角色；使用 shadcn `Slider`（`0%–100%`，步进 `5%`）联动快捷比例按钮（`0%`–`100%`）与数字输入框，实时显示「按 X% 计入事业成本/收入」（`0%` 显示「按 0% 计入（不归事业）」）及折算金额。
3. **后端提交与刷新**：
   - `dataset === "real"` 时：备注为空调用 `Ventures.linkSubject(ventureId, subjectKind, subjectId, role, shareBp)`；填写了备注则调用 `Ventures.linkSubjectDetail({ venture_id, subject_kind, subject_id, role, share_bp, attribution, note })` 以完整保留备注；行内「改比例」同样打通真实绑定。
   - 提交中按钮禁用并显示「提交中…」，成功/失败均通过 `aria-live="polite"` 播报，并触发 `loadRealVentures()` 刷新事业总览与月报 P&L。
   - `dataset === "demo"` 时：保持本地会话态，并在标题与提交按钮明确标明「演示数据」。
4. **取消挂载二次确认（`UnlinkConfirmDialog`）**：
   - 点击关联清单的「取消挂载」先弹出破坏性二次确认对话框，展示对象名、类型、编号与当前 `share_bp`；确认后 `real` 模式调用 `Ventures.unlinkSubject(ventureId, subjectKind, subjectId)` 并刷新 P&L，`demo` 模式调用 `ventureActions.removeLink`。
5. **表单可访问性**：
   - 所有选择框、搜索框、滑杆、数字输入与备注均绑定显式 `<label htmlFor>` 或 `aria-label`；对话框采用固定头部 + 内部滚动表单 + 底部固定操作栏，1100×820 视口下不裁切按钮；支持 `Esc` 关闭与 Radix 焦点回收。

---

## 三、跨事业分摊校验实现（Σ share_bp ≤ 10000）

- 在 `web/src/lib/ventures.ts` 新增统一纯函数 `validateCrossVentureShare(allLinks, params)`：
  - `real` 模式下，`Ventures.tsx` 并行调用全部事业的 `Ventures.listVentureLinks(venture_id)` 汇总跨事业关联清单 `realAllLinks` 传入抽屉与对话框；`demo` 模式下传入完整 `demoStore.links`。
  - 对 `subscription` 统一做 `subscriptionSlug` 规范化，避免订阅展示名与派生 ID 大小写/空格差异导致漏检。
  - 在候选列表中即时标出「他事业已占 X%」徽标；当 `usedElsewhereBp + shareBp > 10000` 时，前端**实时拦截**：弹出 `role="alert"` 明确错误（「跨事业分摊超限：该对象在其他事业已占 X%，当前最多还可分配 Y%（所有事业合计不能超过 100%）」）并禁用提交按钮，不向后端发送非法写入。

---

## 四、真浏览器 CDP 交互验收与截图（`docs/shots-v49/`）

通过生产构建产物（`web/dist`）+ 无头 Chromium CDP 完整执行鼠标点击、滑杆拖动、复制文本、跨事业超限拦截、演示挂账/取消挂载二次确认与 `real` 数据集创建/挂账流程，全程 **`CONSOLE_ERRORS = 0`**：

```text
REPORT_VIDEO: {"live":"已复制 视频创作 2026-11 月报文本","plaintext":"视频创作 · 2026-11 月报（演示数据）\n收入 ¥1,240（创作激励 ¥980 · 按 100% 计入 + 充电/赞赏 ¥260 · 按 100% 计入）\n成本 ¥236（B站大会员 60% ¥15 + Adobe 100% ¥88 + 百度网盘 50% ¥13 + 麦克风与补光灯套件（12月摊销） 100% ¥120）\n净收益 +¥1,005 ｜ 回本进度 224% ｜ 累计净 +¥2,001\n4 期视频 · 单期成本 ¥59 / 单期收入 ¥310","monthBtns":["2026-11","2026-10","2026-09","2026-08","2026-07","2026-06"],"overflow":false}
INDIE_NO_OUTPUT_HONEST: true
EMPTY_MONTH_TEXT: "本月未记录任何归属该事业的收入或成本..."
CROSS_VENTURE_CHECK: {"error":"跨事业分摊超限：该对象在其他事业已占 70%，当前最多还可分配 30%（所有事业合计不能超过 100%）","submitDisabled":true}
SHARE_60_DISCLOSURE: 按 60% 计入事业成本
DIALOG_1100_OVERFLOW: false
DEMO_LINK_SUBMIT: {"linkCountBefore":10,"linkCountAfter":11,"live":"已将「淘宝」按 60% 挂入「独立开发工具」（演示数据）"}
DEMO_UNLINK_CONFIRM: {"linkCountAfterUnlink":10,"live":"已从「独立开发工具」取消挂载「淘宝」"}
REAL_MODE_SHEET: {"live":"已将「招行 · 活期」挂入「独立播客与视频」（按 60% 计入）","linkRows":1,"hasLocalLedgerText":true,"hasShare60":true}
CONSOLE_ERRORS: 0
```

### 截图清单（6 张）

1. `docs/shots-v49/ventures-month-report-light.png`（1440×900 浅色：视频创作 2026-11 月报，含收入/成本拆分、产出单位经济、已复制状态）
2. `docs/shots-v49/ventures-month-report-dark.png`（1440×900 深色：视频创作 2026-11 月报）
3. `docs/shots-v49/ventures-empty-month.png`（1440×900 浅色：独立开发工具切换至 2026-06 空月态与诚实纯文本）
4. `docs/shots-v49/ventures-link-dialog.png`（1440×900 浅色：挂账对话框，选中账目并将 `share_bp` 滑杆调至 60%）
5. `docs/shots-v49/ventures-link-dialog-1100.png`（1100×820 窄屏：挂账对话框底部操作栏固定无裁切、无横向溢出）
6. `docs/shots-v49/ventures-detail-sheet-real.png`（1440×900 浅色：`real` 数据集创建事业并经 `Ventures.linkSubject` 按 60% 挂入真实资产后的详情抽屉）

---

## 五、遗留与风险说明

1. **`real` 模式下的月度产出数持久化**：当前 Go 后端 `Ventures.VenturePnLOfWithOutput(ventureID, from, to, outputCount)` 按查询参数接收产出数，尚无 `venture_output` 持久化表；因此 `real` 模式下用户在月报里记录的产出数保存在当前页面会话状态并透传给 `VenturePnLOfWithOutput`，刷新应用后不会自动恢复，需后续后端补表持久化。
2. **反向入口（账本行 / 订阅详情）**：`VentureAttributionControl.tsx` 中 `EntryVentureSection` 与 `SubscriptionVentureSection` 仍服务于演示分摊；本轮聚焦补齐 `VentureDetailSheet` 的 `real` 挂账与取消挂载闭环，账本/订阅页反向入口的 `real` 写入可作为下一轮平滑复用 `Ventures.linkSubject` / `unlinkSubject` 接入。
3. **浏览器预览中的 `real` 模式验证**：无头 Chrome CDP 在 `mygo-preview.ts` 垫片下验证了 `real` 模式完整调用链（`CreateVenture` → `LinkSubject` → `ListVentureLinks` → `VenturePnLAll` / `VenturePnLOf`），真实 Wails/MyGo 桌面 SQLite 落盘需在桌面端真库下做一次回归确认。
