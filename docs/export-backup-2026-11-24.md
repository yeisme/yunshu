# 导出与备份恢复 UI 报告（`T-yunshu-v59-b3-export`）

> 日期：2026-11-24 · 依据规范：`spec/UI-BEAUTY-V1.md`、`docs/backup-restore-2026-11-22.md`
> 作用域：`web/src/components/yunshu/settings/ExportSection.tsx`、`web/src/components/yunshu/settings/BackupSection.tsx`、`web/src/pages/Settings.tsx`、`docs/shots-v52c/*.png`、本报告

---

## 一、实现功能与架构设计

### 1. 导出账本（[ExportSection.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/settings/ExportSection.tsx)）
- **三种格式**：支持 `CSV`（UTF-8 BOM + RFC 4180 转义 + 公式前缀防护）、`JSON`（含 `schema: "yunshu-export-v1"`、统计摘要与完整账目数组）和 `Markdown 月报`（收支汇总、分类明细表、商户 Top 10、来源覆盖区间）。
- **时间范围与校验**：提供「本月 / 上月 / 近 3 月 / 自定义」四档范围切换；选择「自定义」时展开起止日期输入框，非法区间（`from > to`）触发 `role="alert"` 并禁用下载。
- **导出口径与预估行数**：默认只导出「已确认」账目，提供「含待确认账目」`Switch` 开关与对应口径文字说明；下载前在三栏摘要条实时展示「预估行数 / 已确认支出 / 待确认」（例如演示数据集本月已确认：CSV `41 行 / 40 笔`，切换为 Markdown 月报后动态更新为 `51 行 / 40 笔`），空结果时显示 `—` 不伪造 0。
- **本地下载与播报**：通过 `new Blob([...], { type })` + `<a download={fileName}>` 触发本地保存并在 `setTimeout` 后释放 ObjectURL，同步通过 `role="status"` 与 `aria-live="polite"` 播报文件名、笔数、预估行数与字节大小。

### 2. 备份与恢复（[BackupSection.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/components/yunshu/settings/BackupSection.tsx)）
- **后端绑定探测与诚实降级**：组件挂载时探测 `globalThis.mygo?.call("Store.ListBackups")`。由于当前桌面端 `web/main.go` 与 `web/src/mygo.ts` 尚未注册 `Store` 服务绑定，「立即备份」按钮明确标示为 `立即备份（后端未接入）` 并设为 `disabled`，顶部显示 `Store.Backup / Verify / Restore` 未接入提示与等效 `yunshu-backup` CLI 命令。
- **备份列表与口径区分**：列示备份文件名、创建时间、字节大小、`schema_version` 与 `SHA-256` 前 8 位；在 `dataset === "real"` 且未接入后端时保持诚实空态不构造假快照；在 `dataset === "demo"` 预览下展示标注「演示快照（非真实本地 .db）」的演练快照清单。
- **完整性校验**：点击顶部「完整性校验」或单行「校验」，接入后端时调用 `Store.Verify`，未接入时在演示预览中展示规范 `PRAGMA integrity_check: ok`、`foreign_key_check: ok` 与 `SHA-256` 校验结果条（明确注明演练模式）。
- **恢复二次确认与保护说明**：点击「恢复」打开 `<Dialog>` 二次确认弹窗，以红色警报框明确提示「**警告：恢复会覆盖当前数据**」，详述恢复前自动通过 `VACUUM INTO` 备份当前库至 `.pre-restore/` 目录（不参与轮换）的保护流程，核对目标快照文件名/时间/大小/Schema/SHA-256 后须勾选确认框才激活提交；后端未接入时提交按钮保持禁用并给出停写后 CLI 恢复指引。

### 3. 设置页挂载（[Settings.tsx](file:///Users/yeshugen/workspace/yunshu/web/src/pages/Settings.tsx)）
- 将 `ExportSection` 与 `BackupSection` 挂载至设置页右栏 `AppearanceSection` 下方，补齐 1440px 双栏右栏纵向平衡，1100px 单栏与 1440px 双栏下均零横向溢出。

---

## 二、真浏览器 CDP 截图与审计验证（`docs/shots-v52c/`）

| 截图 | 验证内容 | 实测关键状态 |
|---|---|---|
| [export-panel.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v52c/export-panel.png) | 导出面板与下载反馈 | 1440×900 完整展示格式、时间范围、口径开关、预估 `41 行 / 40 笔`、`¥7,524.71` 及导出成功状态条 |
| [export-format-select.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v52c/export-format-select.png) | 格式下拉展开 | `<Select>` 列出 `CSV 表格`、`JSON 数据包`、`Markdown 月报` 三项可切换选项 |
| [backup-list.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v52c/backup-list.png) | 备份列表与完整性校验 | 展示「立即备份（后端未接入）」禁用态、`integrity_check: ok` 校验结果条与 3 条快照（时间/大小/schema/sha256 前 8 位） |
| [restore-confirm.png](file:///Users/yeshugen/workspace/yunshu/docs/shots-v52c/restore-confirm.png) | 恢复二次确认弹窗 | 完整呈现「恢复会覆盖当前数据」警报、`.pre-restore/` 恢复前自动备份说明、快照元信息、二次勾选框与禁用提交按钮 |

- 全程浏览器 `consoleErrors = []`，1440px 与 1100px 视口 `scrollWidth === clientWidth`（零横向溢出）。
- `node tools/a11y-audit.mjs`（浅色与 `--dark` 深色）8 路由全部 `PASS`（`h1Count=1`、`nestedButtons=0`、`svgsWithoutHidden=0`、`hardcodedColors=0`、`outlineNone=0`、`horizontalOverflow=0`）。

---

## 三、已知限制与后续建议

1. **后端 `Store` MyGo 绑定尚未暴露**：目前 `web/main.go` 仅绑定了 `Ledger / Planner / BalanceSheet / Workspace / Importer / AgentWriteService`，未暴露 `Store.Backup / ListBackups / Verify / Restore`，因此界面中「立即备份」与「确认恢复」在真实模式下处于明确禁用态，需后续在 Go 侧补充服务绑定并重新生成 `web/src/mygo.ts`。
2. **自定义时间范围未做服务端分页导出**：当前导出直接消费已加载的 `Ledger.entries("", "", "all", 0)` 行集；若未来真实账本账目突破数万条，建议将 CSV/JSON/Markdown 生成逻辑下沉到 Go 侧流式写文件。
