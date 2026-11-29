# 设置页备份与恢复 UX（`BackupSection`）CDP E2E 审计报告

- **任务 ID**: `T-yunshu-qa-backup-e2e`
- **日期**: `2026-11-29`
- **Worktree / 分支**: `/Users/yeshugen/.herdr/worktrees/yunshu/wt-qa-backup-e2e` (`wt/qa-backup-e2e`)
- **基线提交**: `c3f1b62` (`Merge wt/fe-claude-craft`)
- **写域声明**: 严格仅修改/新增 [`web/tools/m4-interaction-audit.mjs`](file:///Users/yeshugen/.herdr/worktrees/yunshu/wt-qa-backup-e2e/web/tools/m4-interaction-audit.mjs) 与 [`docs/qa-backup-e2e-2026-11-29.md`](file:///Users/yeshugen/.herdr/worktrees/yunshu/wt-qa-backup-e2e/docs/qa-backup-e2e-2026-11-29.md)，未改动 `web/src/` 及其他任何受追踪路径（`.gate/pr.json` 由 `tools/gate/pr-open.sh --local` 生成）。

---

## 1. 新增覆盖范围摘要

### 1.1 `m4-interaction-audit.mjs` 新增用例 8（设置页备份与恢复 UX）
在 [`web/tools/m4-interaction-audit.mjs`](file:///Users/yeshugen/.herdr/worktrees/yunshu/wt-qa-backup-e2e/web/tools/m4-interaction-audit.mjs) 中新增 **用例 8：设置页备份与恢复 UX**（原运行时控制台与异常检查顺延为 **用例 9**，头部注释与总断言计数同步更新为 `9/9`）：

1. **导航与「数据」分页就绪**：导航至 `/#/settings`，等待 `[data-testid="settings-tablist"]` 与 `[data-testid="settings-tab-data"]`，点击切换至「数据」分页并等待 `[data-testid="settings-panel-data"]`、`[data-testid="backup-list"]`、`[data-testid="backup-backend-status"]`、`[data-testid="backup-now-btn"]`、`[data-testid="backup-integrity-btn"]` 与 `[data-testid^="restore-backup-"]` 全部就绪且无 `aria-busy="true"`。
2. **只读演示保护与废弃文案清除断言**：
   - 验证 `[data-testid="backup-backend-status"]` 不包含旧版回退文案 `"后端未接入"`。
   - 验证 `data-mode="demo"` 且状态文本明确包含 `"演示数据"` 与 `"只读"`，同时 `[data-testid="backup-now-btn"]` 在演示模式下保持 `disabled`、快照列表条目数 `> 0`。
3. **快照完整性校验流程**：点击 `[data-testid="backup-integrity-btn"]`，等待 `[data-testid="backup-integrity-result"]` 出现并校验 `data-ok="true"`，结果面板包含 `integrity_check` 与 `foreign_key_check`，且快照列表中出现 `"已校验"` 状态标签。
4. **恢复确认弹窗与写操作只读保护**：点击首个 `[data-testid^="restore-backup-"]`，等待 `[data-testid="restore-confirm-dialog"]` 与 `[data-testid="restore-confirm-submit"]` 打开；验证弹窗展示快照文件元数据（`.db` 文件名、`schema v`、`SHA-256`）与 `[data-testid="restore-row-counts"]` 各表记录数明细（`3` 张表），并断言 `[data-testid="restore-confirm-submit"]` 与 `[data-testid="restore-ack-checkbox"]` 在演示只读模式下均处于 `disabled` 状态。
5. **干净关闭与零错误检查**：发送 `Escape` 键确认 `[data-testid="restore-confirm-dialog"]` 彻底关闭，且全程 `0` 条 `console.error` 或未捕获页面异常。

---

## 2. 完整验证命令与实测输出

执行目录：`/Users/yeshugen/.herdr/worktrees/yunshu/wt-qa-backup-e2e/web`

### 2.1 前端构建与 M4 交互 E2E 审计（浅色 & 深色：`bun run build:web && node tools/m4-interaction-audit.mjs && node tools/m4-interaction-audit.mjs --dark`）— 退出码 `0`

```text
$ tsc --noEmit && vite build
✓ 3375 modules transformed.
✓ built in 396ms

=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:62516 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
PASS   | 1. 隐私遮罩 (privacy-toggle-btn)      | maskedCount=13 kpiBullets=true restoredYen=true
PASS   | 2. 快捷键帮助窗 (?)                     | opened=true sections=4 kbd=22 escClosed=true
PASS   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=5 >500=12 待确认=12 escClosed=true
PASS   | 4. 账本键盘分拣与 4 秒延时撤销                | focused=pending-row-led_demo_0404 banner=true undone=true restored=true (待确认队列（25 笔）)
PASS   | 5. 资产过期快速盘点弹窗                     | rows=11 hasStale=true escClosed=true
PASS   | 6. CSV 导入样本与模板流程                  | step2=true step3=true notice=true escClosed=true
PASS   | 7. 持久化归类规则工作台                     | valErr=true matched=11 笔 escClosed=true
PASS   | 8. 设置页备份与恢复 UX                    | mode=demo nowDisabled=true verified=true rowTables=3 restoreDisabled=true escClosed=true
PASS   | 9. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_PASS (9/9)

=== Yunshu M4 Interaction CDP Audit (dark) @ http://127.0.0.1:62586 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
PASS   | 1. 隐私遮罩 (privacy-toggle-btn)      | maskedCount=13 kpiBullets=true restoredYen=true
PASS   | 2. 快捷键帮助窗 (?)                     | opened=true sections=4 kbd=22 escClosed=true
PASS   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=5 >500=12 待确认=12 escClosed=true
PASS   | 4. 账本键盘分拣与 4 秒延时撤销                | focused=pending-row-led_demo_0404 banner=true undone=true restored=true (待确认队列（25 笔）)
PASS   | 5. 资产过期快速盘点弹窗                     | rows=11 hasStale=true escClosed=true
PASS   | 6. CSV 导入样本与模板流程                  | step2=true step3=true notice=true escClosed=true
PASS   | 7. 持久化归类规则工作台                     | valErr=true matched=11 笔 escClosed=true
PASS   | 8. 设置页备份与恢复 UX                    | mode=demo nowDisabled=true verified=true rowTables=3 restoreDisabled=true escClosed=true
PASS   | 9. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_PASS (9/9)
```

### 2.2 全套无障碍、布局、移动端与同步冲突审阅审计（`node tools/a11y-audit.mjs && node tools/layout-audit.mjs && node tools/mobile-audit.mjs && node tools/conflict-audit.mjs`）— 退出码 `0`

```text
A11Y AUDIT (light) @ http://127.0.0.1:62694
route      h1Count nestedButtons svgsWithoutHidden hardcodedColors outlineNone horizontalOverflow status
today            1             0                 0               0           0                  0 PASS
ledger           1             0                 0               0           0                  0 PASS
categories       1             0                 0               0           0                  0 PASS
goals            1             0                 0               0           0                  0 PASS
ventures         1             0                 0               0           0                  0 PASS
balance          1             0                 0               0           0                  0 PASS
shock            1             0                 0               0           0                  0 PASS
subs             1             0                 0               0           0                  0 PASS
settings         1             0                 0               0           0                  0 PASS
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_9_ROUTES_PASS

=== Yunshu Layout Audit (light) @ http://127.0.0.1:62844 ===
- Today ChartDetailSheet (md): width=448px size=md rightEdge=0px escCloses=true focusReturned=true
- VentureDetailSheet (lg): width=640px size=lg rightEdge=0px escCloses=true focusReturned=true
- Balance TableRow Enter -> Detail (md): width=448px size=md rightEdge=0px escCloses=true focusReturned=true
- Settings Restore Confirm (sm): width=384px size=sm rightEdge=0px escCloses=true outsideBlocked=true
LAYOUT_AUDIT_PASS

=== Yunshu Mobile Audit (light) @ http://127.0.0.1:62973 · iPhone 390×844 + 360×780 ===
MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)

=== Yunshu Conflict Review Audit @ http://127.0.0.1:64018 ===
CONFLICT_AUDIT_PASS (25 checks)
```

### 2.3 反例验证（不可达端口：`node tools/m4-interaction-audit.mjs --base http://127.0.0.1:19999`）— 退出码 `1`

```text
=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:19999 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
FAIL   | 1. 隐私遮罩 (privacy-toggle-btn)      | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/today
FAIL   | 2. 快捷键帮助窗 (?)                     | opened=false sections=0 kbd=0 escClosed=true
FAIL   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=0 >500=0 待确认=0 escClosed=true
FAIL   | 4. 账本键盘分拣与 4 秒延时撤销                | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/ledger
FAIL   | 5. 资产过期快速盘点弹窗                     | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/balance
FAIL   | 6. CSV 导入样本与模板流程                  | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/ledger
FAIL   | 7. 持久化归类规则工作台                     | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/categories
FAIL   | 8. 设置页备份与恢复 UX                    | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:19999/#/settings
PASS   | 9. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_FAIL (1. 隐私遮罩 (privacy-toggle-btn), 2. 快捷键帮助窗 (?), 3. ⌘K 命令面板与谓词/快捷操作, 4. 账本键盘分拣与 4 秒延时撤销, 5. 资产过期快速盘点弹窗, 6. CSV 导入样本与模板流程, 7. 持久化归类规则工作台, 8. 设置页备份与恢复 UX)
NEG_EXIT=1
```
