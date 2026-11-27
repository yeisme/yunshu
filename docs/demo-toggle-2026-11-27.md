# 演示数据开关验收

## 方向

采用方向 1。桌面从「设置 → 数据」进入，手机从「更多 → 设置 → 数据」进入。两端共用数据分区首行的开关，可以点击整行或用键盘操作。顶栏留给页面标题、搜索和外观。开启演示时，`DemoDataBanner` 在固定顶栏显示琥珀色「演示数据 · 非真实」，手机也显示完整文案。单一徽章在滚动时一直可见，符合 `UI-BEAUTY-V1` §D.2 的披露位置要求。

MyGo 启动时先选真实账本，显式 `?dataset=demo` 仍可用于预览。无 MyGo 的浏览器保持默认回放演示快照，CDP 验证从 `?dataset=real` 开始。设置开关调用既有 `Workspace.SetDataset`，成功后按数据集重建页面和搜索状态。设置保留「数据」分区与开关焦点。浏览器内新建的事业记录和关联按数据集存放。

## CDP 截图

桌面使用 1440×900，手机使用 390×844 CSS 视口。截图来自 Chrome 对本 worktree `web/dist` 的浏览器回放。

### 真实数据顶栏

![真实数据的账本顶栏，只显示搜索和外观按钮](demo-toggle-2026-11-27/real-ledger-desktop.png)

### 演示模式顶栏

![演示数据账本的顶栏显示琥珀色非真实提示](demo-toggle-2026-11-27/demo-ledger-desktop.png)

### 新入口

![桌面设置数据分区，演示数据开关关闭](demo-toggle-2026-11-27/settings-data-desktop.png)

![手机设置数据分区，演示开关开启，顶栏显示非真实提示](demo-toggle-2026-11-27/demo-settings-mobile.png)

## 验证记录

| 命令或操作 | 实测结果 |
|---|---|
| `cd web && bun run typecheck` | `TC_OK` |
| `cd web && bun run build:web` | `FE_BUILD_OK` |
| `cd web && node tools/a11y-audit.mjs` | `ALL_8_ROUTES_PASS` |
| `cd web && node tools/layout-audit.mjs` | `LAYOUT_AUDIT_PASS` |
| `cd web && node tools/mobile-audit.mjs` | `MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)` |
| `cd web && go test ./... -run 'TestWorkspaceSwitchDoesNotCopyDemoIntoStore\|TestS3BindingsEndToEndAndDemoIsolation\|TestSyncBindingsDemoIsolationAndReadQueries' -count=1` | `ok yunshu` |
| CDP 桌面按空格开启、关闭 | 开关 `false → true → false`，徽章随之出现、消失，分区保持选中，焦点回到 `demo-dataset-switch` |
| CDP 手机从「更多」进入设置，再触摸开关 | 返回真实模式后徽章计数为 `0`，视口宽度和文档宽度均为 `390px` |
| CDP 浏览器回放 `real → demo → real` | 账目行数 `0 → 477 → 0`，演示中创建的会话事业记录 `0 → 1 → 0` |

## 既有规划快照限制

`web/planner.go` 的 `Planner.Goals` 和 `BalanceSheet.Snapshot` 仍共用固定演示规划服务，浏览器回放也保留这两个共享响应。CDP 确认切回 `real` 后仍可调用到该快照。设置的来源概览已避免在真实模式读取演示资产估值。目标、资产负债及使用这些绑定的其他功能仍需接入真实来源或显示明确空态，涉及本任务写域之外的代码。因此本次可确认账本切换与会话状态清理，全站演示数据隔离仍有未满足项。
