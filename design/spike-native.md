# MyGo native UI 可行性 spike

> 任务：T-yunshu-v16-native-spike
> 目的：在当前 macOS 机器上验证 MyGo `ui` 原生窗口、chart/drawing 绘制和 Go 绑定服务是否能作为云枢 P1 native shell 的前置条件。
> 范围：只包含 `spike/native/` 独立 Go 模块和本结论文档，没有改动 `web/`。

## 1. 先给结论

**能做。** 在当前机器上，MyGo v0.10.0 的 native UI spike 可以编译，`CGO_ENABLED=0` 也可以编译，原生窗口进程可以启动并持续存活，`ui` 包可以显示 KPI 文本、使用 `chart.Line` 绘制 sparkline，并使用 `ui.Path.Circle`、`Trim`、`Painter.StrokePath` 绘制 84% 环形进度。

这证明 P1 的“native shell + 今日页 KPI/轻量图表”方向可行。

绑定服务也能接入 native 程序。`mygo.Bind(MetricsService{})` 在 native 程序中注册了服务，native view 与绑定服务共享同一个 Go 方法和真实口径 payload。官方 `mygo.Bind` 的调用面是前端页面 IPC，因此本 spike 不声称 `ui` view 直接经过 JavaScript IPC 调用绑定服务。若 P1 要求 native view 通过异步 IPC 获取数据，需要再定义 native 状态更新桥接，当前不影响“服务可绑定 + native 可使用同一服务”的结论。

## 2. 环境和基线

当前工作区是 `/Users/yeisme/workspace/yunshu` 的 `main` 分支。`web/` 存在其他并行任务的未提交改动，包括 `web/go.mod`、`web/go.sum`、`web/main.go`、`web/mockdata.go`、`web/workspace.go`、`web/import.go`、`web/schema.sql` 和测试文件。本 spike 没有编辑这些文件。

仓库根目录没有 `go.mod`、`package.json` 或根测试清单，因此根目录测试/构建基线输出是：

```text
NO_ROOT_TEST_MANIFEST
NO_ROOT_BUILD_MANIFEST
```

现有 `web/` 模块使用 `github.com/egoist/mygo v0.10.0`。spike 在 `spike/native/go.mod` 中独立声明同一版本，因此没有通过修改 `web/go.mod` 来验证。

## 3. spike 内容

目录如下：

```text
spike/native/
├── go.mod
├── go.sum
├── main.go
└── main_test.go
```

`main.go` 的界面包含：

| 界面元素 | 实际值 | 实现 |
|---|---:|---|
| 本月已确认 | ¥1,197.50 | `119750` 整数分，经 `formatCNY` 格式化 |
| 日支出 sparkline | 1088 / 88 / 21.5 元 | `[]int64{108800, 8800, 2150}`，经 `chart.Linear` 映射 |
| 目标进度 | 84% | `float32(0.84)`，`Path.Trim(0, progress)` |

数据由 `MetricsService.Snapshot()` 返回。native view 直接调用同一服务方法，`mygo.Bind(service)` 同时将该服务注册到 MyGo IPC 绑定表。

## 4. 实际采用的 API 签名

以下签名来自本机 `/Users/yeisme/go/pkg/mod/github.com/egoist/mygo@v0.10.0` 源码，并与 GitHub 官方文档/示例交叉核对。

### 4.1 Native window and view

```go
func View(view func(c *Context)) *Content
func Column(c *Context) Element
func Text(c *Context, s string) Element
func (e Element) Children(fn func()) Element
func (e Element) Draw(fn func(p *Painter, r Rect)) Element
func (e Element) Width(v float32) Element
func (e Element) Height(v float32) Element
func (e Element) Radius(r ...float32) Element
func NewWindow(opts WindowOptions) *Window
func (a *Application) Run() error
```

实际代码片段：

```go
mygo.App.WhenReady(func() {
    mygo.NewWindow(mygo.WindowOptions{
        Title: "云枢 Native Spike", Width: 480, Height: 560,
        Content: ui.View(app.view),
    })
})
if err := mygo.App.Run(); err != nil {
    log.Fatal(err)
}
```

官方 native 文档说明 `ui` 不启动 webview，MyGo 在 macOS 上使用 Metal 绘制。当前 spike 运行在 `darwin/arm64`，Go 版本为 `go1.27.4`。

### 4.2 Chart API

```go
func NewLinear(lo, hi float64) Linear
func Extent(values ...float64) (lo, hi float64)
func (s Linear) At(v float64) float32
func (s Linear) Span(a, b float64) Span
func Plot(c *ui.Context, axes Axes, build func(area ui.Element)) ui.Element
func Line(r ui.Rect, xs, ys []float32, k Curve) *ui.Path
func Area(r ui.Rect, xs, lo, hi []float32, k Curve) *ui.Path
func Pie(values []float64, pad float64) []Slice
```

本 spike 真实调用的是：

```go
chart.Plot(c, chart.Axes{}, func(area ui.Element) {
    area.Draw(func(p *ui.Painter, r ui.Rect) {
        p.StrokePath(chart.Line(r, x, yFractions, chart.CurveMonotone), 3, theme.Accent)
    })
}).Height(150)
```

这里的 `chart.Line` 返回 `*ui.Path`，必须在 `Element.Draw` 中通过 `Painter.StrokePath` 描边。文档提到的 `chart.Pie` 是切片几何生成函数，当前版本没有名为 `chart.Donut` 的高层 widget。

### 4.3 Drawing API

```go
func (p *Painter) StrokePath(path *Path, width float32, c Color)
func (p *Painter) FillPath(path *Path, c Color)
func (p *Painter) Line(x0, y0, x1, y1, width float32, c Color)
func (p *Painter) Text(x, y float32, s string, size float32, c Color)
func (p *Painter) AnimationFrame()
func (p *Painter) AnimationFrameRate(fps float32)
func (p *Path) Circle(cx, cy, r float32) *Path
func (p *Path) Trim(from, to float32) *Path
func (p *Path) FillRule(r FillRule) *Path
```

实际环形进度片段：

```go
background := (&ui.Path{}).Circle(cx, cy, radius)
p.StrokePath(background, 12, theme.Border)
progressPath := (&ui.Path{}).Circle(cx, cy, radius).Trim(0, progress)
p.StrokePath(progressPath, 12, theme.Accent)
```

这条路径把背景圆和截断后的进度圆分开绘制，进度值 `0.84` 直接作为 `Trim` 的终点。

### 4.4 Go binding API

```go
func Bind(services ...any)
func BindAs(name string, service any)
```

MyGo 源码对 `Bind` 的说明是“把导出方法暴露给前端”，参数和结果跨 IPC 用 JSON 编码，方法在独立 goroutine 执行。`MetricsService.Snapshot() Metrics` 满足可 JSON 编码的普通值要求。

## 5. 四项验证

### 5.1 `go build ./...`

原命令：

```sh
cd /Users/yeisme/workspace/yunshu/spike/native && timeout 240 go build ./... && echo NATIVE_BUILD_OK
```

真实输出：

```text
NATIVE_BUILD_OK
```

额外运行：

```sh
cd /Users/yeisme/workspace/yunshu/spike/native && CGO_ENABLED=0 timeout 240 go build -o /tmp/yunshu-native-spike-nocgo ./... && echo NATIVE_NO_CGO_BUILD_OK
```

真实输出：

```text
NATIVE_NO_CGO_BUILD_OK
```

结论是当前 spike 的构建链路不要求 cgo。MyGo 依赖包含 `purego`，但本程序未依赖需要外部 C 编译器的路径。这个结论只针对当前 macOS/arm64、Go 1.27.4 和 MyGo v0.10.0 组合。

### 5.2 `go run .` 和窗口进程

原命令：

```sh
cd /Users/yeisme/workspace/yunshu/spike/native && go run .
```

该命令没有 stdout 日志，因为 MyGo 的事件循环正常运行时不打印启动消息。PTY 会话保持运行，随后使用已编译二进制做更容易测量的证据：

```sh
cd /Users/yeisme/workspace/yunshu/spike/native
./yunshu-native-spike
```

进程存活证据：

```text
yeisme 61882 ... ./yunshu-native-spike
RUNNING_PID=61882
ELAPSED_MS=1016
```

在同一 macOS 会话中运行 `screencapture -x /tmp/yunshu-native-spike/native-binary.png`，真实输出为：

```text
/tmp/yunshu-native-spike/native-binary.png: PNG image data, 3840 x 2160, 8-bit/color RGBA, non-interlaced
```

截图捕获的是当前桌面整体，spike 窗口被其他前台窗口遮挡，因此不能把该 PNG 当作 spike UI 的视觉验收截图。进程存活和窗口事件循环是本次可复现的运行证据。

启动时间使用已编译二进制、后台启动后等待 1 秒探测进程，测得 `ELAPSED_MS=1016`。这个数字包含固定的 1 秒探测窗口，不是精确冷启动耗时。正式性能结论需要应用包和专用窗口检测。

### 5.3 Chart API 实际签名

本机源码 `ui/chart/chart.go` 的实际签名与文档一致：

```go
func Plot(c *ui.Context, axes Axes, build func(area ui.Element)) ui.Element
func Line(r ui.Rect, xs, ys []float32, k Curve) *ui.Path
func Pie(values []float64, pad float64) []Slice
```

本机源码 `ui/api_gen.go` 与 `ui/paint.go` 的实际签名是：

```go
func (_handle Element) Draw(fn func(p *Painter, r Rect)) Element
func (p *Painter) StrokePath(path *Path, width float32, c Color)
func (p *Painter) Text(x, y float32, s string, size float32, c Color)
```

编译成功证明这些 API 在当前版本可用，而不是仅存在于网页文档。

### 5.4 与 `web/` 共存

spike 自己的模块文件：

```text
module yunshu-native-spike
go 1.27.3
require github.com/egoist/mygo v0.10.0
```

`web/go.mod` 仍然是独立模块 `module yunshu`，也要求 MyGo v0.10.0。两个目录分别执行 `go build` 时各自读取自己的 `go.mod` 和 `go.sum`，不会把 spike 的依赖追加到 `web/go.mod`。本轮 `git diff -- web/` 只显示任务开始前的并行改动，没有由 spike 产生的 web 文件修改。

因此，两个 Go 模块可以共存。建议后续继续保持独立 module，不把 spike 变成根 workspace，避免改变现有 web 工程的依赖解析。

## 6. 性能和体积

| 指标 | 实测 | 口径 |
|---|---:|---|
| 原生二进制大小 | 20,921,138 bytes，约 20 MiB | `stat -f '%z bytes' yunshu-native-spike` |
| 构建耗时 | 约 1 秒级增量构建 | `go build ./...`，本机已有模块缓存 |
| 进程启动探测 | 1,016 ms | 包含固定 1 秒 sleep，不等于冷启动 |
| 窗口事件循环 | 进程持续存活 | `ps`/`pgrep` 观察到 `./yunshu-native-spike` |
| cgo | 未要求 | `CGO_ENABLED=0 go build` 通过 |

20 MiB 对前置 spike 可接受，但不能直接当成最终 `.app` 体积。正式包还会包含图标、签名、Info.plist、资源和可能的前端 bundle。

## 7. 文档与实际差异

1. 官方 native 文档展示 `ui.View`、`ui.Column`、`ui.Text` 和 `mygo.NewWindow`，当前 v0.10.0 源码签名一致。
2. 官方 chart 文档展示 `chart.Plot`、`chart.Line`、`chart.Area` 和 `chart.Pie`，当前源码签名一致。
3. 环形进度不是一个叫 `chart.Donut` 的组件。实际做法是 `ui.Path.Circle` 加 `Trim` 和 `Painter.StrokePath`，这是文档 drawing 能力支持的低层组合。
4. `mygo.Bind` 的官方说明是前端 IPC binding。native view 可以和服务共享 Go 方法，也可以在程序启动时注册绑定，但没有本 spike 所需的“native view 直接调用 JS IPC”语义。
5. `go run .` 不会自动提供 packaged-app 的 macOS 通知能力。通知不是本 spike 目标，不能用这个 spike 推断通知 API 的生产分发行为。
6. 文档说明 GPU 绘制，当前 spike 没有做帧时间 profiling。不能从本次编译和进程存活证据推断复杂 Today 页已经达到目标帧率。

## 8. 对 P1/P2 计划的影响

### P1

P1 的 native shell 前置条件已满足。4 人日的估算可以保留，前提是 P1 只承诺：窗口壳、KPI、sparkline、环形进度、共享 Go 口径服务和基础键盘/无障碍验证。当前 spike 已证明这些关键技术链路能在本机编译和运行。

P1 不应把 `mygo.Bind` 误写成 native view 的数据读取机制。native view 应直接接入领域服务或通过明确的 Go 状态桥接刷新；Web view 才使用 MyGo 生成的 TypeScript IPC client。

### P2

P2 可以继续保留 native Today，复杂账本、导入、报告和设置继续使用 webview。原因不是 native 不能画图，而是 chart 的 mark/layout、表格、文本编辑和复杂交互的施工成本还没有在这个最小 spike 中验证。

P2 需要增加三个前置验收：

1. 使用真实 Store 查询替换 `MetricsService.Snapshot`，验证异步刷新不会阻塞 UI 线程。
2. 用 `chart.Select` 和键盘焦点验证 sparkline 的可访问性与下钻。
3. 用打包 `.app` 实测冷启动、窗口截图和二进制体积，避免把本次 1 秒探测值当成性能基线。

如果这三个验收有一个失败，Today 仍可回退到 webview，但当前证据没有要求修改 P1/P2 的总体双形态方案。

## 9. 可复现命令

```sh
cd /Users/yeisme/workspace/yunshu/spike/native
go mod tidy
go test ./...
timeout 240 go build ./...
CGO_ENABLED=0 timeout 240 go build -o /tmp/yunshu-native-spike-nocgo ./...
go run .
```

仓库验收断言对应输出如下：

```text
SPIKE_EXISTS
NATIVE_BUILD_OK
USES_MYGO_UI
DRAWS_CHART
BINDS_SERVICE
CONCLUSION_OK
WEB_UNTOUCHED
```

前六项和 `CONCLUSION_OK` 在提交前按用户给定的原命令重新运行并通过。`WEB_UNTOUCHED` 原命令没有输出，因为任务开始前 `web/` 与 `design/contract/` 已有并行任务未提交改动。提交路径检查仍确认本次提交没有夹带这些目录，详见最终回报。
