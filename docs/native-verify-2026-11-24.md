# Yunshu native 真机验收

## 固定提交与隔离

- 主仓库 HEAD：`22430975352ffb5aa60ec7b072328c6e503d8dd4`
- 隔离目录：`/tmp/yunshu-native-verify-1795494278`
- 隔离副本通过 `git clone /Users/yeshugen/workspace/yunshu ...` 创建，并 checkout 到上述提交。
- 主仓库没有运行 go 或 bun 构建命令。主仓库只写入本目录和 `docs/shots-v50/`。

## 基线

在隔离副本执行：

```text
export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH
cd /tmp/yunshu-native-verify-1795494278/web
bun install --frozen-lockfile
go build ./...
go test ./...
bun run typecheck
```

结果：`382 packages installed`，web Go 构建和测试通过，TypeScript 输出 `$ tsc --noEmit`。

隔离副本的 app 基线命令如下：

```text
cd /tmp/yunshu-native-verify-1795494278/app
CGO_ENABLED=0 go build ./...
CGO_ENABLED=0 go test ./...
```

构建通过，测试已有失败：

```text
--- FAIL: TestPageSetMatchesWebview (0.00s)
页面集合数量不一致: native=7 web=8 (map[balance:true goals:true ledger:true settings:true shock:true subs:true today:true ventures:true])
FAIL
yunshu/app FAIL
```

该失败来自既有 Shock 路由与 native route 集合不同，本任务禁止修改 app 业务代码，因此保留并记录。

## 构建与签名

先按 web 入口执行了用户要求的构建：

```text
cd /tmp/yunshu-native-verify-1795494278/web
bun run build
```

真实输出包含：

```text
✓ Built Yunshu 0.1.0 in 13.4s
build/darwin-arm64/
  Yunshu.app                16.0 MB
  yunshu-0.1.0-arm64.dmg     4.9 MB
```

为验收 native Today shell，又在隔离副本创建临时 `app/mygo.config.ts`，将 `frontendDist` 指向 `../web/dist`，随后执行：

```text
cd /tmp/yunshu-native-verify-1795494278/app
../web/node_modules/.bin/mygo build --skip-build-command --skip-dmg -o build-native
```

该命令使用 `app/main.go` 生成真正的 native shell，输出：

```text
✓ Built Yunshu 0.1.0 in 5.8s
build-native/darwin-arm64/
  Yunshu.app    19.2 MB
```

最终验收 bundle 位于隔离副本的 `web/build/darwin-arm64/Yunshu.app`，大小与签名如下：

```text
46M  /tmp/yunshu-native-verify-1795494278/web/build/darwin-arm64/Yunshu.app
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=54795 flags=0x2(adhoc)
CandidateCDHash sha256=586cb022e3350138fa9ff761372a7f42cfd884ae
Signature=adhoc
TeamIdentifier=not set
Sealed Resources version=2 rules=13 files=2
```

这是 macOS ad-hoc 签名，没有 Apple Developer Team ID 或公证签名。

## demo 真机运行

启动命令：

```text
YUNSHU_DATASET=demo YUNSHU_NATIVE_WINDOW_LOG=1 \
  /tmp/yunshu-native-verify-1795494278/web/build/darwin-arm64/Yunshu.app/Contents/MacOS/Yunshu
```

等待 8 秒后采集 stdout，原文如下：

```text
2026/11/24 12:47:03 NATIVE_WEBVIEW_ROUTE route=/ledger url=/#/ledger
2026/11/24 12:47:03 NATIVE_WEBVIEW_ROUTE route=/goals url=/#/goals
2026/11/24 12:47:03 NATIVE_WEBVIEW_ROUTE route=/ventures url=/#/ventures
2026/11/24 12:47:03 NATIVE_WEBVIEW_ROUTE route=/balance url=/#/balance
2026/11/24 12:47:03 NATIVE_WEBVIEW_ROUTE route=/subs url=/#/subs
2026/11/24 12:47:03 NATIVE_WEBVIEW_ROUTE route=/settings url=/#/settings
2026/11/24 12:47:03 NATIVE_TODAY_VIEW state=complete as_of=2026-11-30T23:59:00+08:00 kpi="¥7,524.71" mtd_count=39 comparison="↑ 涨" daily_points=30 coverage_days=30 missing_ranges=0 pending=25 recent_rendered=3 import_button=CSV
2026/11/24 12:47:03 NATIVE_WINDOW_SHOWN id=1 title="云枢" size=1280x840
2026/11/24 12:47:04 NATIVE_TODAY_VIEW state=complete as_of=2026-11-30T23:59:00+08:00 kpi="¥7,524.71" mtd_count=39 comparison="↑ 涨" daily_points=30 coverage_days=30 missing_ranges=0 pending=25 recent_rendered=3 import_button=CSV
```

断言结果是 state 非 error，KPI 为 `¥7,524.71`，pending 为 25，recent 为 3。进程已 kill，并执行 `pkill -f Yunshu.app` 收尾。

## real 真机运行

启动命令：

```text
YUNSHU_DATASET=real YUNSHU_NATIVE_WINDOW_LOG=1 \
  /tmp/yunshu-native-verify-1795494278/web/build/darwin-arm64/Yunshu.app/Contents/MacOS/Yunshu
```

原始 stdout 如下：

```text
2026/11/24 12:47:53 NATIVE_WEBVIEW_ROUTE route=/ledger url=/#/ledger
2026/11/24 12:47:53 NATIVE_WEBVIEW_ROUTE route=/goals url=/#/goals
2026/11/24 12:47:53 NATIVE_WEBVIEW_ROUTE route=/ventures url=/#/ventures
2026/11/24 12:47:53 NATIVE_WEBVIEW_ROUTE route=/balance url=/#/balance
2026/11/24 12:47:53 NATIVE_WEBVIEW_ROUTE route=/subs url=/#/subs
2026/11/24 12:47:53 NATIVE_WEBVIEW_ROUTE route=/settings url=/#/settings
2026/11/24 12:47:53 NATIVE_TODAY_VIEW state=empty message="还没有账单"
2026/11/24 12:47:53 NATIVE_WINDOW_SHOWN id=1 title="云枢" size=1280x840
2026/11/24 12:47:53 NATIVE_TODAY_VIEW state=empty message="还没有账单"
```

real 数据集正常启动，没有崩溃，也没有显示 demo 数字。进程已 kill，并执行 `pkill -f Yunshu.app` 收尾。

## 截图

- [native-demo.png](shots-v50/native-demo.png) 是 demo 全屏截图，包含 1280×840 云枢窗口。
- [native-demo-window.png](shots-v50/native-demo-window.png) 是按 4K Retina 屏幕中 1280×840 窗口的 2×像素区域裁剪的 demo 窗口截图。
- [native-real.png](shots-v50/native-real.png) 是 real 全屏截图。
- [native-real-window.png](shots-v50/native-real-window.png) 是 real 窗口裁剪截图。

截图采集成功。辅助功能定位尝试返回 `System Events (-1743)` 未授权，因此没有使用窗口 API 定位，改用全屏截图加固定窗口区域裁剪。裁剪结果已用图像检查确认窗口内容完整。

## native 与 webview 数字一致性

本次 Today 真机验收没有发现 native 显示与 webview 数据不一致。demo native 截图中的 `¥7,524.71`、待处理 25 条和最近 3 笔与 `NATIVE_TODAY_VIEW` 原文一致。real 两侧均为空态，没有假数字可比较。非 Today 的 webview 路由只验证了启动日志中的路由创建，没有逐页进入比对数字。

## 交付文件校验

```text
native-demo.png         1.3M
native-demo-window.png  239K
native-real.png         1.2M
native-real-window.png  135K
```
