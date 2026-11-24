# 云枢前端账目增删改与批量确认接入报告（T-yunshu-v66-entry-forms）

> 日期：2026-11-24 · 分支：`main` · 范围：`web/src/components/yunshu/entry/`、`web/src/pages/Ledger.tsx`、`web/src/pages/Today.tsx`、`docs/shots-v55/`、`docs/entry-forms-2026-11-24.md`

## 1. 概述与架构取舍

本轮将 S1 交付的四个后端写绑定（`web/src/mygo.ts`）完整接入前端界面，覆盖**记一笔、编辑账目、作废账目、待确认队列批量操作**四类交互，全程遵守 `spec/LAYOUT-SYSTEM-V1.md` 与 `spec/UI-BEAUTY-V1.md`（抽屉宽度严格 `md=448px`、破坏性二次确认弹窗 `sm=384px + preventOutsideClose`、零转圈加载器、零浮点金额运算、零嵌套交互元素）。

### 关键判断与边界说明
1. **关于 `spec/auth-sync-v19.md`**：当前仓库（`HEAD b79fdf9`）中不存在该文件。写接口领域模型直接以已生成绑定 `web/src/mygo.ts`（`WriteRequest` / `WriteResult` / `EntrySnapshot`）与 S1 用例层 `internal/app/entry.go`、`internal/app/errors.go` 为唯一事实源。
2. **不越界修改共享只读组件**：
   - `web/src/components/yunshu/EntriesTable.tsx` 与 `web/src/components/yunshu/StatusBadge.tsx` 均不在允许修改路径内。因此在 `web/src/components/yunshu/entry/EntryLedgerTable.tsx` 封装可写账本表格，保留原表全部搜索、分组、排序与键盘导航能力，并新增行级操作菜单（hover + 键盘 Tab 可达）与详情抽屉内的编辑/作废按钮；作废态复用 `<StatusBadge status="excluded" label="已作废" />` 渲染。
   - `web/src/lib/mygo-preview.ts` 同样超出修改范围且未注册四个写方法。沿用 B1 导入向导（`import-preview.ts`）的成熟模式，在 `entry-service.ts` 中区分运行时：桌面 MyGo 环境下直接调用 `Ledger.createEntry / updateEntry / voidEntry / confirmEntries`；浏览器纯静态预览模式（`isPreview()`）走内存会话镜像（`useSyncExternalStore`），严格复现整数校验、`pending` 入账、`expected_revision` 冲突与连续审计链编号，确保真实 CDP 点击测试可端到端跑通。
3. **无障碍零嵌套按钮**：重构 `Ledger.tsx` 的待确认队列行结构，从原来的整行 `<button>` 拆分为外层 `<div>` + 左侧 `<input type="checkbox">` + 右侧详情 `<button>`，避免嵌套交互控件，保证 `a11y-audit.mjs` 的 `nestedButtons=0`。

---

## 2. 四个写接口接入方式

所有写逻辑收敛在 `web/src/components/yunshu/entry/entry-service.ts`，由三个 UI 模块消费：

| 后端绑定 (`web/src/mygo.ts`) | 封装服务 | 前端入口 | 交互与状态流转 |
|---|---|---|---|
| `Ledger.createEntry(req)` | `createEntry` | `Today.tsx`（顶部「记一笔」按钮）、`Ledger.tsx`（顶部「记一笔」按钮）→ `EntryFormSheet (mode="create")` | 强制 `status: "pending"`、`pending_reason: "missing_evidence"`；成功后关闭抽屉、刷新列表与汇总，并通过 `aria-live="polite"` 播报「已记一笔 ¥X.XX 商户（已加入待确认，确认后才计入合计）」。 |
| `Ledger.updateEntry(id, req)` | `updateEntry` | `EntryLedgerTable` 行操作菜单「编辑账目」/ 详情抽屉「编辑」→ `EntryFormSheet (mode="edit")`；以及待确认队列「批量改分类」 | 预填当前值并实时渲染「原值 → 新值对比」；若 `status === "confirmed"`，顶部展示琥珀色审计提示「这笔已确认，修改会留下审计记录」；提交携带 `expected_revision`；批量改分类仅改 `category_id`，不自动把 `pending` 变为 `confirmed`。 |
| `Ledger.voidEntry(id, req)` | `voidEntry` | `EntryLedgerTable` 行操作菜单「作废账目」/ 详情抽屉「作废」→ `EntryVoidDialog`；以及待确认队列「批量排除」 | 二次确认弹窗（`size="sm"` 384px，`preventOutsideClose`），明示「作废后仍可在审计记录里查到，不会物理删除」；携带 `expected_revision` 与可选 `reason`；完成后行仍保留在表格中并切换为「已作废」，不再计入支出合计。 |
| `Ledger.confirmEntries(ids, req)` | `confirmEntries` | `Ledger.tsx` 待确认队列多选 + `PendingBatchBar`（「批量确认」） | 单次批量调用 `Ledger.confirmEntries(ids, req)`（单事务原子确认）；按钮忙碌态显示静态 `<Clock>` + 进度文案（无 `animate-spin`）；成功后清空选中、刷新列表与近 30 天统计，并播报确认笔数、合计与连续审计链编号范围。 |

### 模块清单
- `web/src/components/yunshu/entry/entry-service.ts`：纯整数金额解析、北京时间日期工具、Top 20 商户与账户推导、`idempotency_key` 生成、`YUNSHU_*` 错误解析、四接口调用与预览会话镜像。
- `web/src/components/yunshu/entry/EntryFormSheet.tsx`：`md` (448px) 新增/编辑右侧抽屉，含千分位金额、方向、北京时间业务日期、Top 20 商户 `<datalist>`、图标+名称分类下拉、账户下拉、多行备注、来源说明/修改原因、已确认警告与实时 Diff 面板。
- `web/src/components/yunshu/entry/EntryVoidDialog.tsx`：`sm` (384px) 作废二次确认弹窗（禁止点击遮罩误关）。
- `web/src/components/yunshu/entry/PendingBatchBar.tsx`：视口底部固定操作条（选中时主内容自动加 `pb-24` 不遮挡列表），含批量确认、批量改分类弹窗与批量排除二次确认弹窗。
- `web/src/components/yunshu/entry/EntryLedgerTable.tsx`：带行操作菜单（hover + `focus-within` 键盘可达）与详情抽屉编辑/作废入口的账本表格。
- `web/src/components/yunshu/entry/index.ts`：统一导出入口。

---

## 3. 纯整数金额处理（零浮点）

`parseYuanToMinor(raw)`、`formatMinorForInput(minor)` 与 `formatMinorPlain(minor)`（`entry-service.ts`）全程使用**字符串正则校验 + `BigInt` 整数算术**（包括 `BigInt(abs) / 100n` 与 `% 100n`），全链路（输入解析、千分位格式化、账本表格金额搜索过滤）均不出现浮点乘除：
1. 去除千分位逗号、空格与 `¥/￥` 符号；
2. 拒绝负数、科学计数法、超过两位小数及非法字符，返回具体中文行内错误（如「金额必须大于 0」「金额最多保留两位小数（精确到分）」）；
3. 将整数部与右补齐至两位的分数部直接用 `BigInt(intPart) * 100n + BigInt(fracPart)` 合并为分；
4. 校验 `minor > 0n` 且不超过 `Number.MAX_SAFE_INTEGER`，避免 `0.1 + 0.2` 或 `19.99 * 100 = 1998.9999999999998` 精度漂移。

输入框在用户输入时实时格式化千分位（`formatYuanTyping`），失焦时规范为两位小数（`formatMinorForInput`），字段右上角实时展示整数分预览（如 `将以 128850 分提交`）。账本表金额过滤同时支持 `1288.50` 与 `1,288.50` 两种格式。

---

## 4. `idempotency_key` 生成与防重策略

1. **格式**：`generateIdempotencyKey(action)` 生成 `ui_<action>_<timestamp_base36>_<random_hex>`（优先 `crypto.getRandomValues`），长度严格落在 16–200 可见 ASCII 范围内并携带语义前缀（`create` / `edit` / `void` / `confirm` / `batch_cat` / `batch_void`）。
2. **同一意图固定、失败重试复用**：打开抽屉或弹窗时生成一次并存入 `useRef`；若提交期间遭遇网络抖动或重复点击，一方面按钮立即 `disabled` + `aria-busy="true"` 拦截双击，另一方面失败后直接重试会复用同一 `idempotency_key`，由后端 S1 幂等表保证不重复入账。
3. **编辑轮换**：用户在表单中修改任意字段时调用 `resetIdempotency()` 刷新 key，避免已变更载荷误命中旧幂等结果；编辑自定义 SQLite 账户时保留原账户选项（`保持原账户`），避免误覆盖账户字段。
4. **批量操作**：批量确认按当前选中集合签名（`entry_id:revision` 排序串）固定 `batchConfirmKeyRef`，瞬态失败重试复用同一幂等键，成功或选区变化自动轮换；批量改分类与批量排除逐笔生成独立 `idempotency_key` 并携带单笔 `expected_revision`。

---

## 5. 版本冲突与后端错误码透传

`parseEntryApiError(err)` 统一解析后端 `YUNSHU_*` 错误（兼容字符串、JSON 对象与 `Error.message`）：
- **`YUNSHU_REVISION_CONFLICT`**：识别 `isRevisionConflict = true`，向用户明确展示「这笔账已被其他操作修改，请刷新后重试（YUNSHU_REVISION_CONFLICT）」，并在抽屉错误区、作废弹窗错误区以及账本批量操作横幅中均提供「刷新最新数据」按钮，一键触发列表重新拉取。
- **其余 `YUNSHU_*` 错误码**（如 `YUNSHU_INVALID_ARGUMENT`、`YUNSHU_IDEMPOTENCY_CONFLICT`、`YUNSHU_PERMISSION_DENIED`、`YUNSHU_NOT_FOUND`、`YUNSHU_DUPLICATE`、`YUNSHU_STORAGE_BUSY`、`YUNSHU_AUDIT_WRITE_FAILED` 等）：全部翻译为可读中文提示并**原样附带 `（YUNSHU_*）` 错误码**，绝不静默吞错或替换为模糊的「操作失败」。
- **键盘无障碍**：新增/编辑抽屉与作废二次确认弹窗均包裹 `<form onSubmit>` 支持 `Enter` 提交、`Esc` 取消与顺序 `Tab` 导航；关闭抽屉自动归还焦点。

---

## 6. 真实 CDP 交互验证与 8 张截图说明

使用独立 Headless Chrome CDP 脚本对构建产物 `web/dist` 执行**真实鼠标点击、输入、表单提交、DOM 断言与截图**（1440×900 @2x），全部流程无报错通过：

| 截图文件 (`docs/shots-v55/`) | 覆盖场景与实测验证点 |
|---|---|
| `entry-create-form-error.png` | 打开 `md` (448px) 记一笔抽屉，输入金额 `0`、留空商户点击提交：行内展示具体错误「金额必须大于 0」「请填写商户名称」，不弹 `alert`。 |
| `entry-create-form.png` | 填入金额 `1,288.50`（右上实时显示 `将以 128850 分提交`）、商户「腾讯云」（含历史 Top 20 商户 `<datalist>`）、分类「云服务」、备注与来源说明，底部明示待确认语义。 |
| `ledger-with-new-entry.png` | 真实点击提交后抽屉关闭，顶部 `aria-live` 横幅播报「已记一笔 ¥1,288.50 腾讯云（已加入待确认，确认后才计入合计）」，待确认队列计数从 `25 笔 → 26 笔`，新账置顶且未计入近 30 天已确认合计。 |
| `entry-edit-form.png` | 点击表格已确认行 `led_demo_0460`（淘宝）操作菜单 →「编辑账目」：顶部展示琥珀色已确认审计警告，修改金额为 `168.80` 并新增备注与修改原因，底部完整呈现「原值 → 新值对比（共 2 项变更：金额 ¥177.30 → ¥168.80、备注 — → 核对发票更正金额）」。真实保存后提示第 2 版更新成功。 |
| `entry-void-confirm.png` | 点击另一行 `led_demo_0459`（楼下面馆）操作菜单 →「作废账目」：打开 `sm` (384px) 二次确认弹窗，显示「作废后仍可在审计记录里查到，不会物理删除」、商户/金额/业务日期/版本摘要与作废原因输入框。 |
| `pending-batch-selected.png` | 确认作废后（横幅播报已作废且保留在表中标为「已作废」，不计入/已作废由 15 笔升至 16 笔），勾选待确认队列 3 笔账目：视口底部弹出固定操作条「已选 3 笔 · 合计 ¥1,383.80」及「批量确认 / 批量改分类 / 批量排除 / 取消」，底部留白不遮挡列表。 |
| `batch-confirm-result.png` | 真实点击「批量确认」：浮动条消失，顶部横幅播报「已批量确认 3 笔（合计 ¥1,383.80），已计入统计」与 3 条连续审计链编号（`aud_prev_0004 … aud_prev_0006`），待确认队列由 `26 → 23 笔`，近 30 天已确认合计由 `¥7,487.71` 立即升至 `¥8,776.21`，商户 Top 8 实时刷新。 |
| `entry-create-dark.png` | 深色模式（`today` 页）点击「记一笔」入口，打开 448px 深色抽屉填写 `88.00 腾讯云` 并真实提交，验证今日页写入与 `aria-live` 播报正常。 |

---

## 7. 自动化校验结果

- `bun run typecheck && bun run build:web`：通过（0 TypeScript 错误，Vite 生产构建 434ms 完成）。
- `node tools/a11y-audit.mjs`（浅色 & `--dark` 深色）：8 个路由全部 `PASS`（`h1Count=1, nestedButtons=0, svgsWithoutHidden=0, hardcodedColors=0, outlineNone=0, horizontalOverflow=0, staticColors=0` → `ALL_8_ROUTES_PASS`）。
- `node tools/layout-audit.mjs`：`LAYOUT_AUDIT_PASS`（浮层宽度 3 种 `[384, 448, 640px]` `rawOverrides=0`、卡片内边距 2 种、区块间距 1 种、字号 6 种、按钮高度 2 种、嵌套卡片 0、转圈加载器 0）。
- 纯整数元转分与错误码解析单元测试：`INTEGER_MONEY_AND_ERROR_TESTS_OK`。
- CDP 真实交互回归：`ALL_CDP_INTERACTIVE_FLOWS_PASS`（8/8 截图生成并通过人工逐张目检）。
