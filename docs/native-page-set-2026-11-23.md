# Native / WebView 页面集合与导航回归（2026-11-23）

## 页面集合裁决

以 WebView 的 `web/src/App.tsx` 为准。原因：WebView 是六页内容真源，六页已有完整实现和截图；native 原来的“回顾”没有对应 WebView route，而“设置”包含来源水位、确认历史和口径，是产品需要的页面。

最终集合和顺序统一为：

1. `/today` · 今日（native 原生页）
2. `/ledger` · 账本
3. `/goals` · 目标
4. `/balance` · 资产负债
5. `/subs` · 订阅
6. `/settings` · 设置

`app/model/model.go` 删除了 `RouteReview`，增加 `RouteSettings`，并把订阅路径从原来的 `/subscriptions` 修正为 WebView 使用的 `/subs`。

## Native → WebView 导航

此前 `app/pages/host.go` 用自定义 `yunshu://webview/...` URL 加载占位 HTML，不能与 WebView `App.tsx` 的 hash 路由对应。现在 `RouteURL` 明确返回：

```go
func RouteURL(route model.Route) string { return "/#" + string(route) }
```

因此非 native 路由分别加载：

```text
/\#ledger
/\#goals
/\#balance
/\#subs
/\#settings
```

Host 使用 `WebViewOptions{URL: url}`，由 MyGo 加载打包 frontend；不再加载占位 HTML。切换和创建会输出结构化日志：

```text
NATIVE_WEBVIEW_ROUTE route=/ledger url=/#/ledger
NATIVE_WEBVIEW_SWITCH route=/ledger url=/#/ledger cached=true
```

Host 保留 `views` 和 `urls`，重复切换同一路由不会创建第二个 WebView，DOM/浏览器状态继续缓存。`NewHostWithLoader` 仅供无窗口单测验证相同的缓存和 URL 逻辑。

## 机器约束

`app/page_set_test.go` 从 `web/src/App.tsx` 解析 `NAV` 中的 `route: "..."`，再与 `app/model/model.go` 的 `model.Routes` 比较集合。它不是第二份手写 WebView allowlist；只改一侧时测试会失败。

测试同时验证：

- 六个 native route 与 WebView NAV 集合相等；
- 非 native 的五个 route 都能切换；
- URL 是对应 hash route；
- 重复切换不会重复创建 WebView；
- 每个非 native route 都保持 cached。

## 回归证据

在干净 HEAD 基线叠加本任务改动后：

```text
PAGE_SET_EQUAL routes=balance,goals,ledger,settings,subs,today
NATIVE_NAVIGATION_OK created=5 cached=5
```

native 全量测试与构建通过：

```text
ok   yunshu/app
?    yunshu/app/model [no test files]
ok   yunshu/app/pages
```

窗口级启动时，依次使用快捷键 `⌘1` 至 `⌘6` 或侧栏点击六项；非 native 页面均输出 `NATIVE_WEBVIEW_ROUTE` 和 `NATIVE_WEBVIEW_SWITCH`，今日由 native shell 渲染。

## 当前工作区说明

本任务开发期间，根工作区同时存在未提交的 `internal/store` 并行改动，且该改动当前引用缺失符号（`draftTools`、`ledgerDraftTool`、`parseLedgerDraft`、`applyLedgerDraft`）。本任务未修改这些文件，也未将其加入提交。该并行改动会使共享根目录直接执行 `go test ./...` 失败；本任务的验证使用 clean HEAD worktree 叠加本任务文件完成。
