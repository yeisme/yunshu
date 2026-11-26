# 云枢原生壳验收记录 · 2026-11-26

## 结论

两个侧栏已经消除。原生窗口现在只承载一个全宽 WebView，侧栏、标题栏、数据集切换和页面内容全部由网页统一渲染，`Categories` 与 `Shock` 也可从网页侧栏进入。

## 变更

- `app/shell.go` 删除原生 `sidebar()`、原生标题栏、原生数据集徽标、`IsNative` 分支和 Today 原生渲染路径。⌘1 到 ⌘9 只向共享 WebView 的 hash 路由发送切换。
- `app/pages/host.go` 改为单 WebView 宿主。网页点击和原生快捷键共用 `location.hash`。
- `app/pages/today.go` 删除原生 Today 绘制，仅保留测试与数据对账需要的纯函数。
- `app/import_csv.go` 删除原生 CSV 对话框控件。网页导入向导和 Go 绑定仍保留。
- `app/model/model.go` 将页面集合对齐为九个路由，并删除 `IsNative()`。
- `app/page_set_test.go`、`app/parity_test.go` 改为校验网页路由集、外壳路由集、单 WebView 宿主和 MyGo 命名空间。
- 原生壳注册网页所需的 `Ledger`、`Subscriptions`、`Goals`、`Accounts`、`Ventures`、`LedgerEnvelope`、`PlannerEnvelope`、`BalanceSheetEnvelope`、`WorkspaceEnvelope`、`Planner`、`BalanceSheet`、`Workspace`、`Importer`、`AgentWriteService`、`Sync` 命名空间。

## 路由与绑定契约

| 网页路由 | 原生外壳路由 | 网页页面 | 绑定状态 |
| --- | --- | --- | --- |
| `/today` | `/today` | Today | 一致，共享 `LedgerEnvelope.Today` |
| `/ledger` | `/ledger` | Ledger | 一致，共享 `Ledger` 与 `LedgerEnvelope` |
| `/categories` | `/categories` | Categories | 一致，本次补齐 |
| `/goals` | `/goals` | Goals | 一致，共享 `Goals` 与 `Planner` |
| `/ventures` | `/ventures` | Ventures | 一致，共享 `Ventures` |
| `/balance` | `/balance` | AssetsLiabilities | 一致，共享 `BalanceSheet` 与 `BalanceSheetEnvelope` |
| `/shock` | `/shock` | ShockRunway | 一致，本次补齐，共享 `PlannerEnvelope` |
| `/subs` | `/subs` | Subs | 一致，共享 `Subscriptions` |
| `/settings` | `/settings` | Settings | 一致，共享 `Workspace`、`Accounts`、`Sync`、`Importer` 等 |

`Envelope` 继续来自 `internal/model` 的共享定义。数据集切换通过 `Workspace.Info` 与 `Workspace.SetDataset`，主题仍由网页 `theme` 模块管理，原生壳不再绘制第二份标题或主题状态。

## 构建

命令

```text
export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH
cd /Users/yeshugen/.herdr/worktrees/yunshu/wt-native-shell/app
CGO_ENABLED=0 go build ./... && echo APP_BUILD_OK
```

结果

```text
APP_BUILD_OK
```

原生应用产物

```text
/Users/yeshugen/.herdr/worktrees/yunshu/wt-native-shell/app/build-native/darwin-arm64/Yunshu.app
```

主可执行文件大小为 `23,911,616 bytes`。打包日志显示 `Yunshu.app 22.8 MB`。

测试命令

```text
cd /Users/yeshugen/.herdr/worktrees/yunshu/wt-native-shell/app
go test ./...
```

结果

```text
ok   yunshu/app
?    yunshu/app/model [no test files]
ok   yunshu/app/pages
```

## 原生窗口截图

截图均来自打包后的 Yunshu 原生窗口，九张对应网页的九个路由。

- [Today](shots-native/today.png)
- [Ledger](shots-native/ledger.png)
- [Categories](shots-native/categories.png)
- [Goals](shots-native/goals.png)
- [Ventures](shots-native/ventures.png)
- [AssetsLiabilities](shots-native/balance.png)
- [ShockRunway](shots-native/shock.png)
- [Subscriptions](shots-native/subs.png)
- [Settings](shots-native/settings.png)

⌘1 到 ⌘9 已在原生窗口中逐页切换验证。Accessibility 树显示每页只有网页的一个 `主导航` 和一个网页标题栏，`Categories`、`ShockRunway` 均可打开。

## 启动日志

演示数据集启动

```text
NATIVE_WEBVIEW_READY route=/today url=/#/today
NATIVE_WINDOW_SHOWN id=1 title="云枢" size=1280x840
bound call Ledger.Entries (dataset=demo)
bound call Ledger.Today (dataset=demo)
NATIVE_WEBVIEW_ROUTE route=/categories url=/#/categories
NATIVE_WEBVIEW_ROUTE route=/shock url=/#/shock
```

真实数据集空库启动

```text
NATIVE_WEBVIEW_READY route=/today url=/#/today
NATIVE_WINDOW_SHOWN id=1 title="云枢" size=1280x840
bound call Ledger.Entries (dataset=real)
bound call Ledger.Today (dataset=real)
```

真实数据集使用隔离空库启动，没有显示演示数据金额。空态由网页 Today 页面渲染。

## 未修与边界

- 没有修改 `web/src/`。网页业务、样式和数据服务的后续问题留给前端任务。
- 主题状态仍属于网页运行时，没有新增原生主题桥接。
- 直接执行 `screencapture -x` 的 agent shell 返回 `could not create image from display`。本目录截图来自原生窗口的 CUA 捕获并转为 PNG，没有使用网页 CDP 截图。若验收要求截图文件必须由 `screencapture` 命令直接生成，需要在拥有 WindowServer 截图权限的真机终端重新采集。
- 本次没有在真实 iOS 壳或移动设备上运行。桌面 macOS 原生窗口和打包产物已验证。
