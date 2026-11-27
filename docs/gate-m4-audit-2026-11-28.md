# Phase 3：接入 `m4-interaction-audit.mjs` 至默认门禁（2026-11-28）

- **Task ID**: `T-yunshu-gate-wire-m4`
- **Branch**: `wt/gate-wire-m4`
- **Allowed Write Scope**: `tools/gate/sections/audits.mjs`、`docs/gate-m4-audit-2026-11-28.md`

## 改动摘要

- 修改 `tools/gate/sections/audits.mjs` 的 `scripts` 数组，将 `"m4-interaction-audit.mjs"` 接入默认并行 CDP 审计集合：
  ```js
  const scripts = ["a11y-audit.mjs", "layout-audit.mjs", "mobile-audit.mjs", "conflict-audit.mjs", "m4-interaction-audit.mjs"];
  ```
- 保持 `audits.mjs` 其余并行调度、Chrome 探测、180s 超时与汇总格式不变；门禁通过时汇报 `5/5 CDP 审计通过`。

## 正例验证：`./tools/gate/run.sh`

完整门禁退出 `0`（总耗时 `92098 ms`），`audits` 报告 `5/5 CDP 审计通过`：

```text
[OK] fe (9910 ms) typecheck 通过，test 通过，build:web 通过
[OK] go (16449 ms) 6/6 模块 build+vet+test 通过
[OK] audits (75644 ms) 5/5 CDP 审计通过
[OK] contracts (2875 ms) 7/7 契约通过
gate OK (92098 ms) · .gate/report.json
```

`.gate/report.json` 中 `audits` 五项子审计耗时与 `m4-interaction-audit.mjs` 实跑明细：

```text
SECTION audits: ok=True ms=75644 detail=5/5 CDP 审计通过
  ITEM a11y-audit.mjs: ok=True ms=13490
  ITEM layout-audit.mjs: ok=True ms=13856
  ITEM mobile-audit.mjs: ok=True ms=75643
  ITEM conflict-audit.mjs: ok=True ms=15232
  ITEM m4-interaction-audit.mjs: ok=True ms=7048

$ node tools/m4-interaction-audit.mjs (exit 0)
=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:56103 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
PASS   | 1. 隐私遮罩 (privacy-toggle-btn)      | maskedCount=13 kpiBullets=true restoredYen=true
PASS   | 2. 快捷键帮助窗 (?)                     | opened=true sections=4 kbd=22 escClosed=true
PASS   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=5 >500=12 待确认=12 escClosed=true
PASS   | 4. 账本键盘分拣与 4 秒延时撤销                | focused=pending-row-led_demo_0404 banner=true undone=true restored=true (待确认队列（25 笔）)
PASS   | 5. 资产过期快速盘点弹窗                     | rows=11 hasStale=true escClosed=true
PASS   | 6. CSV 导入样本与模板流程                  | step2=true step3=true notice=true escClosed=true
PASS   | 7. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_PASS (7/7)
```

## 反例阻断证据

在隔离检查中指向不可达端口执行 `cd web && node tools/m4-interaction-audit.mjs --base http://127.0.0.1:59999`，脚本立即以非零退出码 `1` 失败，证明 M4 交互回归或页面异常时会在 `audits.mjs`（`ok: passed === scripts.length`）中切实阻断门禁：

```text
=== Yunshu M4 Interaction CDP Audit (light) @ http://127.0.0.1:59999 ===
status | case                              | detail
-------+-----------------------------------+------------------------------------------------
FAIL   | 1. 隐私遮罩 (privacy-toggle-btn)      | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:59999/#/today
FAIL   | 2. 快捷键帮助窗 (?)                     | opened=false sections=0 kbd=0 escClosed=true
FAIL   | 3. ⌘K 命令面板与谓词/快捷操作                | actions=0 >500=0 待确认=0 escClosed=true
FAIL   | 4. 账本键盘分拣与 4 秒延时撤销                | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:59999/#/ledger
FAIL   | 5. 资产过期快速盘点弹窗                     | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:59999/#/balance
FAIL   | 6. CSV 导入样本与模板流程                  | Navigation failed (net::ERR_CONNECTION_REFUSED) for http://127.0.0.1:59999/#/ledger
PASS   | 7. 运行时控制台与异常检查                    | 0 errors
M4_INTERACTION_AUDIT_FAIL (1. 隐私遮罩 (privacy-toggle-btn), 2. 快捷键帮助窗 (?), 3. ⌘K 命令面板与谓词/快捷操作, 4. 账本键盘分拣与 4 秒延时撤销, 5. 资产过期快速盘点弹窗, 6. CSV 导入样本与模板流程)
NEG_PROBE_EXIT=1
```
