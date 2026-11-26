# 云枢图标体系（2026-11-26）

任务 T-yunshu-v90-icon，分支 `wt/icon`。写域：`design/app-icon`、`web/resources`、`web/mygo.config.ts`、`docs`。

## 1. 结论

- 主图标从「一张手工缩放的 PNG」改成 **token → 生成器 → 全套产物 → 构建 → 校验** 的体系。`node design/app-icon/make-icons.mjs` 一条命令生成全部产物（约 1 秒，零依赖，Node 与 Bun 都能跑）；`--check` 检查产物是否和 token 一致；`--verify` 做结构验证与系统工具交叉验证。
- 查出上一轮交付物的一个实际缺陷：`icon-1024.png` 与 `web/resources/icon.png` 的**四角是不透明白色**，构建出的 `AppIcon.icns` 每一层的 (0,0) 像素都是 `[255,255,255,255]`。同时它是满铺图，没有 macOS 的留白和投影。已按 Big Sur 模板重做。
- **icns 仍是 8 层，不是 10 层。** 我先做了 10 层（加 16/32 像素的 1x 层 `ic04 ic05`），实测发现 macOS 26 会把这两层画坏（图标外圈出一圈亮边），于是改回 8 个 PNG 层，并加了回归哨兵。证据见 §7.2。数量与上一版相同，但每层都按自己的像素尺寸单独绘制并对齐像素格。
- 新增：菜单栏模板图、Windows `.ico`（10 个尺寸，含对 exe 内嵌图标的 PE 解析验证）、开发版图标 `icon-dev.png`、DMG 底图与换底图工具、安装包文件名 `yunshu-0.2.0-arm64.dmg`。
- **没有验证到的**（详见 §14）：Dock 与 DMG 窗口在 Finder 里的真实观感（本机没有图形会话）；mygo 0.10 无法接入自绘的 Windows ico（需要写域之外的 `.syso`）。

## 2. 上一轮遗留的问题与处理

| # | 问题 | 证据 | 处理 |
| --- | --- | --- | --- |
| 1 | 主图四角是不透明白色 | 基线构建的 `AppIcon.icns` 用 `iconutil` 抽出的 1024 / 128 / 32 三层，(0,0) 都是 `[255,255,255,255]`；`icon-1024.png` 的 `sips` 属性 `hasAlpha: no` | 重新渲染，所有产物四角 α=0，`--verify` 逐层检查 |
| 2 | 满铺、无留白无投影 | Apple 自己的 Calculator 在 128px 下本体占 104px（81.2%），本图占满 128px | Big Sur 模板：1024 画布里本体 824px，边距 100px，连续曲率外形，投影 |
| 3 | 小尺寸靠缩放，发糊 | mygo 对 icon.png 做面积平均，Windows 16px 层的蓝轴发暗发虚（见 §9） | 尺寸档 + 像素对齐，按尺寸单独渲染 |
| 4 | DMG 是默认样式 | mygo 的 `.DS_Store`：窗口 660×400，白底，无底图；配置项只有 `dmgTitle` | 底图 + 构建后换底图工具（§10） |
| 5 | 缺菜单栏模板图 | 仓库里没有 | 18px / 36px 模板图（§8） |
| 6 | 缺 Windows ico 验证 | 没人看过 exe 里实际嵌了什么 | 读 exe 的 PE 资源并校验（§9） |
| 7 | DMG 文件名是 `yun-shu-0.2.0-arm64.dmg` | 上一轮改显示名为「云枢」后，mygo 自动转成拼音 | `slug: "yunshu"`，与 bundle id、Go 模块名一致 |

## 3. 体系总览

```
design/app-icon/tokens.json ─► make-icons.mjs ─► design/app-icon/*  与  web/resources/*
        单一数据源              lib/geometry   版面解算：尺寸档、像素对齐、连续曲率外形
                                lib/raster     精确面积覆盖的抗锯齿光栅器（无超采样，结果逐位可复现）
                                lib/render     master / macos / glyph 三种外形
                                lib/containers icns / ico 读写，exe 的 PE 资源解析
                                lib/png        PNG 编解码        lib/svg  矢量输出
                                lib/sheet      评审总览图        lib/dmg-art  DMG 底图
                                lib/system-render.swift  让 macOS 自己渲染 app 图标（--system-render 用）
                                └─ --check（比对漂移）/ --verify（结构与交叉验证）

web/mygo.config.ts  (macos.icon / resourcesExclude / slug) ─► mygo build ─► 云枢.app + yunshu-0.2.0-arm64.dmg
design/app-icon/style-dmg.mjs ─► 构建之后给 DMG 换底图（lib/dsstore、lib/alias、lib/finder-bits.swift）
```

产物只由生成器写出，**不要手改**。要改图标就改 `tokens.json`，然后重新生成。

## 4. Design tokens

`design/app-icon/tokens.json`。长度默认是 1024 设计网格单位。

| 分组 | token | 值 | 说明 |
| --- | --- | --- | --- |
| color | `plate` | `#1C1C1E` | 底板，Apple 深灰，无渐变 |
| color | `axis` | `#0A84FF` | 蓝轴，与 `design/tokens-v18.md` 的 `color.system-blue` 同值 |
| color | `bar-1` `bar-2` `bar-3` | `#F2F2F7` `#A1A1A6` `#636366` | 三条横杠，逐级变暗 |
| color | `axis-dev` | `#FF9F0A` | 开发版把蓝轴换成橙色 |
| color | `hairline` / `shadow` / `template-ink` | `#FFFFFF` / `#000000` / `#000000` | 发丝线、投影、菜单栏模板图的墨色 |
| alpha | `hairline` | 0.09 | 发丝线不透明度 |
| alpha | `template-bars` | `[1, 0.72, 0.46]` | 模板图三条横杠的 alpha，保留递减层次 |
| glyph | `stroke-axis` `stroke-bar` | 64 / 80 | 蓝轴与横杠的粗细 |
| glyph | `gap` `pitch` | 36 / 220 | 轴到横杠的间距、横杠间距 |
| glyph | `length` | `[352, 252, 162]` | 三条横杠的长度 |
| plate | `radius` `hairline-width` | 228 / 2 | 满铺图的圆角半径、发丝线宽 |
| macos | `body` `radius-ratio` `smoothing` | 824 / 0.225 / 0.6 | Big Sur 本体边长、圆角比例、连续曲率平滑度 |
| macos | `shadow` | dy 10 / blur 22 / opacity 0.3 | 投影 |
| tiers | 4 档 | 见 §5 | 尺寸档 |
| icns | `layers` `forbidden-types` | 8 层 / `ic04 ic05 icp4 icp5` | 见 §7.2 |
| ico | `sizes` | 16 20 24 32 40 48 64 96 128 256 | 见 §9 |
| menubar | `sizes` `fill` | 18、36 / 0.86 | 见 §8 |
| dmg | `window` `icon-size` `app` `applications` `background` `arrow` | 见 §10 | 沿用 mygo 的版式，只换底图 |

字形的完整几何由 `glyph` 与 `plate` 推出：字形在 1024 网格里居中，包围盒 452×520，起点 (286, 252)，与上一轮定稿的 `icon-source.svg` 逐点一致。

## 5. 尺寸档与像素对齐

小尺寸不能把大图缩小，那样细杠会落在两个像素之间，发虚。tier 规则：在像素格上取整、设最小笔画与最小间距，字形略放大。

| 档 | 适用像素 | 本体占比 | 字形缩放 | 像素对齐 | 最小笔画 / 间距 | 发丝线 | 投影系数 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `16` | ≤ 16 | 0.875 | 1.3 | 是 | 2 / 1 | 无 | 0 |
| `32` | ≤ 32 | 0.86 | 1.2 | 是 | 2 / 1 | 无 | 0.6 |
| `64` | ≤ 64 | 0.83 | 1.1 | 是 | 3 / 2 | 无 | 0.85 |
| `128` | 其余 | 0.8047（824/1024） | 1.0 | 否 | – | 有 | 1 |

由 `layoutFor()` 解算出的真实版面（像素）：

| 外形 | 画布 | 档 | 本体 | 蓝轴宽 | 横杠高 | 横杠间距 | 三条长度 | 字形包围盒 | 对齐 | 投影 α | 发丝线 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| macos | 32 | 32 | 27.5 | 2 | 3 | 7 | 11 / 8 / 5 | 14×17 | 是 | 0.18 | 无 |
| macos | 64 | 64 | 53.1 | 4 | 5 | 13 | 20 / 14 / 9 | 26×31 | 是 | 0.26 | 无 |
| macos | 128 | 128 | 103 | 6.4 | 8.0 | 22.1 | 35.4 / 25.3 / 16.3 | 45.5×52.3 | 否 | 0.30 | 无 |
| macos | 256 | 128 | 206 | 12.9 | 16.1 | 44.3 | 70.8 / 50.7 / 32.6 | 90.9×104.6 | 否 | 0.30 | 有 |
| macos | 1024 | 128 | 824 | 51.5 | 64.4 | 177.0 | 283.3 / 202.8 / 130.4 | 363.7×418.4 | 否 | 0.30 | 有 |
| master | 16 | 16 | 16 | 2 | 2 | 4 | 7 / 5 / 3 | 10×10 | 是 | – | 无 |
| master | 24 | 32 | 24 | 2 | 2 | 6 | 10 / 7 / 5 | 13×14 | 是 | – | 无 |
| master | 32 | 32 | 32 | 2 | 3 | 8 | 13 / 9 / 6 | 16×19 | 是 | – | 无 |
| master | 48 | 64 | 48 | 3 | 4 | 11 | 18 / 13 / 8 | 23×26 | 是 | – | 无 |
| master | 64 | 64 | 64 | 4 | 6 | 15 | 24 / 17 / 11 | 30×36 | 是 | – | 无 |
| glyph | 18 | menubar | – | 2 | 2 | 7 | 10 / 8 / 5 | 13×16 | 是 | – | 无 |
| glyph | 36 | menubar | – | 4 | 5 | 13 | 21 / 15 / 10 | 27×31 | 是 | – | 无 |

`master` 是满铺外形（Windows、Linux、mygo 默认图标源），`macos` 是 Big Sur 模板，`glyph` 只有字形（菜单栏）。

## 6. 产物矩阵

| 产物 | 路径 | 谁用 | 随应用发布 |
| --- | --- | --- | --- |
| 矢量源 | `design/app-icon/icon-source.svg` | 设计师 / 评审 | – |
| 满铺主图 1024 | `design/app-icon/icon-1024.png`、`web/resources/icon.png` | mygo：Windows exe 图标、Linux、iOS / Android 源 | 是（25 KB，mygo 默认行为，未排除） |
| macOS 模板 1024 | `design/app-icon/icon-macos-1024.png` | 评审 | – |
| **macOS icns（8 层）** | `web/resources/icons/AppIcon.icns` | `mygo.config.ts` 的 `macos.icon` | 作为 `Contents/Resources/AppIcon.icns` 与 DMG 卷图标 |
| 开发版图标 | `web/resources/icon-dev.png` | `mygo dev` 的「云枢 Dev」 | 否（`resourcesExclude`） |
| Windows ico | `web/resources/icons/icon.ico` | 设计交付物、验证基准（mygo 暂不能接入，见 §9） | 否（`resourcesExclude`） |
| 菜单栏模板图 | `web/resources/tray/trayTemplate.png`（18×18）、`trayTemplate@2x.png`（36×36） | 将来的 `mygo.NewTray` | 是 |
| DMG 底图 | `design/app-icon/dmg/background.png`（660×400）、`background@2x.png`（1320×800，144dpi）、`preview.png`（评审预览） | `style-dmg.mjs` | – |
| 评审总览 | `design/app-icon/icon-sizes.png` | 评审（Dock 前后对比、各尺寸档、菜单栏、Windows 任务栏） | – |
| 系统渲染对比 | `design/app-icon/evidence/system-render-before-after.png` | 证据（§7.3） | – |

`mygo.config.ts` 的相关改动：

```ts
slug: "yunshu",                                   // 安装包文件名用 ASCII，不再被转成 yun-shu
resourcesExclude: ["icon-dev.png", "icons"],      // 只有 tray/ 进应用包
macos: {                                          // 键名从 macOS 改成 mygo 类型声明里的 macos
  icon: "resources/icons/AppIcon.icns",
  ...
```

## 7. macOS：Dock 模板与 icns

### 7.1 Big Sur 模板

1024 画布，本体 824×824，四周留白 100px；外形是连续曲率圆角方形（半径 185.4，平滑度 0.6，Figma「corner smoothing」同一数学）；投影向下 10px、模糊 22px、不透明度 0.3；沿用上一轮的发丝线描边。外形的几何由 `squirclePath()` 生成，每个角是 贝塞尔 → 圆弧 → 贝塞尔，与直边 G1 连续。

渲染器的正确性用两个独立来源核对：`icon-source.svg` 由 macOS 的 `sips` 单独渲染，与 `icon.png` 的平均差 0.006（最大 17，仅边缘抗锯齿）；系统渲染的 128px 本体是 104px，与 Calculator 一致，见 §7.3。

### 7.2 为什么 icns 是 8 层，不含 16 / 32 像素的 1x 层

mygo 默认生成的 icns 也是 8 层（`ic11 ic12 ic07 ic13 ic08 ic14 ic09 ic10`），源码注释说它故意不写 `icp4 icp5`，因为 IconServices 会把这两层读坏。我起初以为用 `iconutil` 同款的 `ic04 ic05`（ARGB 格式）可以补全成 10 层，并做到了与 `iconutil` 写出的 chunk **字节完全一致**。再用 macOS 自己的 IconServices（`NSWorkspace.icon(forFile:)`）画这个 app 的 32px 图标，发现带这两层时图标周围会多出一圈亮边：

| icns 的构成 | 系统渲染 32px，第 16 行红色通道 x=0..8 | 观感 | 与本体系渲染的平均差 |
| --- | --- | --- | --- |
| 8 个 PNG 层（本方案） | `0,0,0,77,28,28,28,28,28` | 深色底板，干净 | 17.6 |
| 另加 `ic04 ic05`（iconutil 写法，直通 alpha） | `0,0,0,223,208,207,114,28,28` | 底板外圈亮边 | 58.2 |
| 另加 `ic04 ic05`（预乘 alpha） | `0,0,0,223,208,207,110,28,28` | 同上 | – |
| 另加 `icp4 icp5`（PNG 载荷） | `0,0,0,223,187,90,51,51,51` | 亮边加噪点 | – |
| 32px 层本体占比改为 0.8047 / 0.83，或去掉投影（仍带 `ic05`） | `…223,208,207,…` | 仍有亮边 | – |

结论：问题出在这些 1x 层本身，与外形、投影、alpha 约定都无关。系统在需要 1x 的 16 / 32 像素时，会用 `ic11` / `ic12` 缩小得到，所以不需要它们。`tokens.json` 的 `icns.forbidden-types` 把这四种类型列为禁用，`--verify` 会检查，另有 `--system-render` 哨兵（§13）。

这一条是实测推翻了我最初的设计（「10 层更全」），层数没有增加，但 8 层是对的。

### 7.3 与 Apple 对照、前后对比

用 `lib/system-render.swift` 让 macOS 自己画 app 的图标（对象是用 mygo 在临时目录里构建的**上一轮提交 `4ca202c` 原样**和本次构建）：

| | 128px 本体 | 64px 本体 | 32px 本体 |
| --- | --- | --- | --- |
| Apple Calculator（参照） | 104px = 81.2% | – | – |
| 上一轮（4ca202c） | 104px = 81.2% | 52px | 26px |
| 本次 | 104px = 81.2% | 52px | 26px |

![系统渲染前后对比](../design/app-icon/evidence/system-render-before-after.png)

上排是上一轮，下排是本次，列为 32 / 64 / 128 像素。要实事求是地说：**在 macOS 26.6.2 上，128px 几乎看不出差别**，因为 macOS 26 会把满铺且不合规的旧图标自己重新遮罩、缩到 81.2%，把白角藏掉了。本次的差别在 64px 及以下：字形更大更粗（尺寸档生效），蓝轴更实。白角问题在 macOS 26 之前没有这层系统兜底（应用声明的最低系统是 13.0），这一点本机无法复现，属于推断，没有验证。

### 7.4 开发版图标

`mygo dev` 构建「云枢 Dev」（identifier `app.yunshu.desktop.dev`），它的图标取自 `icon-dev.png`（若存在），**不读 `macos.icon`**。所以 `icon-dev.png` 本身做成 macOS 模板，并把蓝轴换成橙色 `#FF9F0A`，开发版与正式版在 Dock 里一眼可辨。它不进正式包。

## 8. 菜单栏模板图

mygo 的 `Tray`（`mygo.NewTray(mygo.TrayOptions{Icon, IconIsTemplate})`）在 macOS 上把图标高度固定为 18pt，`IconIsTemplate` 让系统按菜单栏亮暗着色。所以提供 36px（2x）和 18px（1x）两个尺寸，纯黑 + alpha：

- 字形沿用主图的「蓝轴 + 三条递减横杠」，高度占 0.86，在像素格上取整（18px：轴 2、杠 2、间距 7；36px：轴 4、杠 5、间距 13）；
- 三条横杠的 alpha 为 1 / 0.72 / 0.46，保留递减层次，轴 alpha 为 1；
- `--verify` 检查每个可见像素的 RGB 都是 (0,0,0)，可见像素占 10%–50%。

使用方式（应用目前没有菜单栏图标，这里只交付资源）：

```go
dir, _ := mygo.App.Path(mygo.PathResources)
png, _ := os.ReadFile(filepath.Join(dir, "tray", "trayTemplate@2x.png"))
tray, _ := mygo.NewTray(mygo.TrayOptions{ID: "yunshu", Icon: png, IconIsTemplate: true, ToolTip: "云枢"})
```

## 9. Windows ico

`web/resources/icons/icon.ico` 有 10 个 PNG 载荷层：16 20 24 32 40 48 64 96 128 256，对应 Windows 在 100% / 125% / 150% / 200% 缩放下取的 16·32·48、20·40、24·48、32·64。16 到 64 的层按 §5 的尺寸档逐个对齐像素。`--verify` 检查：项数、每项声明尺寸 = PNG 实际尺寸 = token、必需尺寸齐全、256 的头部尺寸字节为 0、所有层四角透明。

**对 exe 内嵌图标的验证。** 在 `web` 下交叉编译 `windows/amd64`，用 PE 资源解析器读出 `RT_GROUP_ICON`：

```
cd web && node_modules/.bin/mygo build -platform windows/amd64 -skip-build-command -skip-installer -o /tmp/icon-win-build
node design/app-icon/make-icons.mjs --verify --exe "/tmp/icon-win-build/windows-amd64/云枢.exe"
```

结果：1 个图标组，7 个 PNG 层（16 24 32 48 64 128 256），32bpp，每层四角 α=0。这说明 icon.png 不再带白角后，Windows 图标是干净的。

**没有做成的部分。** mygo 的 exe 图标是对 `icon.png` 做面积平均得到的 7 个层，不是 `icon.ico`。把两者放在一起看（评审时用 `swift` 与 PE 解析取出）：mygo 的 16px 层蓝轴发暗（1.1px 的笔画横跨两个像素，各占一半），24px 层的蓝轴发虚；自绘的层是 2px 的实蓝轴和清晰的三条杠。要让 exe 用自绘的 ico，唯一的办法是在 Go 主包目录（`web/`）放一个自己的 `.syso`，而 mygo 在发现用户的 `.syso` 后会**整体放弃自己生成的 Windows 资源**（含清单与版本信息），需要一并提供。这在写域（`web/` 根目录）之外，也不是一个改配置能解决的事，所以没有做，留作后续。

## 10. DMG

mygo 0.10 自己写 `.DS_Store`：窗口 660×400，图标 128，app 在 (180,190)，Applications 链接在 (480,185)，白色背景，卷图标取 app 的 `AppIcon.icns`。配置项只有 `dmgTitle`，**没有底图钩子**，所以做成构建之后的一步。

底图：660×400（1x）与 1320×800（2x，144dpi）。浅色 `#F5F5F7` 的扁平底（无渐变，符合 UI-BEAUTY-V1），两个图标槽位之间一支 system-blue 箭头，用与主图横杠同一语言的圆头线段画成。浅底是因为 Finder 的图标名称是系统渲染的黑字。2x 用**单张 144dpi 的 PNG**，用 AppKit 读出来是 660×400pt 的一张 Retina 图；`tiffutil -cathidpicheck` 拼的多图 TIFF 会丢掉 dpi，AppKit 把第二张当成 1320×800pt，所以不用。

```
cd web && bun run build
node ../design/app-icon/style-dmg.mjs build/darwin-arm64/yunshu-0.2.0-arm64.dmg      # 原地替换；失败时原文件不动
node ../design/app-icon/style-dmg.mjs --inspect build/darwin-arm64/yunshu-0.2.0-arm64.dmg
```

流程：ULMO → UDRW → 挂载 → 写 `.background/background.png` 和新的 `.DS_Store`（含 `icvp.backgroundImageAlias`、`pBBk` bookmark）→ 卸载 → 压缩回 ULMO。`.app` 的字节不动，签名不受影响。输入 DMG 若带签名，工具拒绝执行，除非加 `--sign "<identity>"`（换底图会使签名与公证票据失效）。

**验证到的**（`style-dmg.mjs` 自检，对象是本次构建出的真实 DMG）：

- `.DS_Store` 写入器是 mygo 的 `dsstore.go` 的移植，对 mygo 默认记录重建得到的文件与构建出的 DMG 里那份 **16388 字节逐字节一致**（包括二进制 plist 的对象共享规则）；
- 输出 DMG：窗口 660×400、图标 128、两个图标位置、`Applications` 链接、`.VolumeIcon.icns` 与 app 的 `AppIcon.icns` 字节一致都保留；
- 底图文件与 `background@2x.png` 字节一致；
- **alias 与 bookmark 由 macOS 自己的 Alias Manager 解析**（`CFURLCreateBookmarkDataFromAliasRecord` 转换后解析），并且在**换挂载点重新挂载**后仍能解析到底图。第一次写出的 alias 不能被解析，原因是 alias 记录里的日期是**本地时间**的 1904 纪元秒数，我写成了 UTC，差一个时区；改正后才通过；
- 输出 DMG 里 `云枢.app` 的 `codesign --verify --deep --strict` 通过；
- 工具结束后没有残留挂载。

**没有验证到的**：Finder 窗口真正画出来的样子。本机命令行会话是 `Background` 类型，Finder 窗口不可达，所以没办法截图。alias 与 bookmark 失效时窗口退回 mygo 默认的白底，不会比现在更糟。另外：Finder 的图标名称颜色由系统决定，深色模式下可能是白字落在浅底上；只测了 mygo 默认的 HFS+（mygo 在 HFS+ 失败时才改用 APFS，工具里对 APFS 写了 `BD` 签名，没有实测）。

## 11. 命令速查

```
node design/app-icon/make-icons.mjs                      # 生成全部产物（写盘）
node design/app-icon/make-icons.mjs --check              # 不写盘，逐像素比对产物与 token，漂移时退出 1
node design/app-icon/make-icons.mjs --verify             # --check + 结构验证 + iconutil 交叉验证
node design/app-icon/make-icons.mjs --verify --svg       # 再用 sips 独立渲染 icon-source.svg 与 icon.png 比对
node design/app-icon/make-icons.mjs --verify --app web/build/darwin-arm64/云枢.app [--system-render]
node design/app-icon/make-icons.mjs --verify --exe /path/to/云枢.exe
node design/app-icon/style-dmg.mjs <dmg>                 # 给 mygo 构建出的 DMG 换底图
```

`--check` 比对的是**解码后的像素**，不是文件字节，所以不同版本的 zlib 压出不同字节也不会误报。非 macOS 上依赖系统工具的检查会显示 `SKIP`。

## 12. 维护手册

- **改颜色或字形**：改 `tokens.json` → `node design/app-icon/make-icons.mjs` → `--verify` → `bun run build`。
- **加一个尺寸**：Windows 加到 `ico.sizes`；macOS 的层由 `icns.layers` 决定，新增类型必须先确认不在 `forbidden-types` 里，并用 `--verify --app … --system-render` 看系统怎么画。
- **改尺寸档**：改 `tiers`，在 `icon-sizes.png`（评审总览）里看 16 / 32 / 64 的像素放大图，再跑 `--verify`。
- **往 `web/resources/` 加文件**：这个目录会整个拷进应用包。不该发布的要加进 `mygo.config.ts` 的 `resourcesExclude`。
- **不要**在 `web/resources/` 下建名为 `macos`、`win32`、`mac` 之类的目录，mygo 会当成写错的平台目录。

## 13. 验证记录（本机真实输出）

构建：

```
$ export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH; cd web && bun run build >/tmp/icon-build.log 2>&1 && echo BUILD_OK
BUILD_OK
  ✓ Built 云枢 0.2.0 in 9.1s
    build/darwin-arm64/  云枢.app 19.2 MB   yunshu-0.2.0-arm64.dmg 5.6 MB
```

从包内抽出 icns 数层数（验收脚本）：

```
$ bash /tmp/chk-icon-artifacts.sh <repo>
APP=web/build/darwin-arm64/云枢.app ICNS_LAYERS=8
ICNS_LAYERS_OK
```

`make-icons.mjs --verify --svg --app web/build/darwin-arm64/云枢.app --system-render`：**49 通过 / 0 失败**，其中包括：

- 13 个产物与 token 渲染一致；
- app 内 `AppIcon.icns` 与 `web/resources/icons/AppIcon.icns` 字节一致（79018 字节，mygo 原样拷入，没有重采样）；
- `iconutil` 抽出 8 层，每层与 token 渲染逐像素一致（最大差 0.00），1024 层四角透明；
- 每个 PNG 层与 `iconutil` 自己打包的同类型 chunk 像素一致（8/8），层类型集合一致；
- 不含 `ic04 ic05 icp4 icp5`；
- 系统渲染与本体系渲染的平均差：128px 4.20、64px 5.51、32px 17.60，均在阈值内（阈值按 macOS 26.6.2 标定：干净 17.6，带 `ic04 ic05` 的亮边版 58.2）；
- `icon-source.svg` 由 `sips` 独立渲染，与 `icon.png` 平均差 0.006。

Windows exe（`--exe`）：1 个图标组，7 个层，每层 PNG 实际尺寸等于声明尺寸，四角 α=0。

DMG（`style-dmg.mjs`）：输入 5 项 + 输出 7 项，共 12 项检查全部通过。

## 14. 已知限制与后续

1. **自绘 Windows ico 没有接入 exe**：需要在 `web/` 放自己的 `.syso`（连同清单和版本信息），超出写域。现状是 exe 用 mygo 对 `icon.png` 面积平均出的 7 层，16 与 24 像素偏糊。
2. **DMG 与 Dock 的真实观感没有在 Finder / Dock 里看过**：本机没有图形会话。已验证的是文件结构、alias 与 bookmark 能被系统解析、签名完好；Dock 一侧用 macOS 自己的 IconServices 渲染作为代理。`NSWorkspace` 只认绝对路径，传相对路径会静默返回通用文档图标（我踩过一次，那次数据已作废）。
3. **macOS 13–15 上白角问题的修复没法在本机验证**（本机是 macOS 26.6.2，系统会自己重新遮罩）。
4. `style-dmg.mjs` 不接进 `bun run build`（`package.json` 不在写域），需要构建之后手动运行。
5. `icon.png`（25 KB）仍随应用发布，mygo 的默认行为，没有任何运行时代码读它，可以排除，但收益很小，没有动。
6. iOS / Android 构建也读 `icon.png`；iOS 会被 mygo 展平成不透明图，透明角如何展平没有检查，不在本任务范围。
7. `web/README.md` 里仍写 `Yunshu.app`，不在写域。
