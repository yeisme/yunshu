# 云枢 UI 系统规范 V4：「器物书斋」（UI-SYSTEM-V4 · Song Editorial Craft）

> 版本：V4.0 · 日期：2026-12-18 · 基线：`release/v1.1.0`
> 地位：**全站唯一 UI 规范**。正式演进并取代 [UI-SYSTEM-V3.md](./UI-SYSTEM-V3.md)（完整继承 V3 的三层纪律、台面克制、动效词汇、光源节律、反文字墙与空态规则及静态门禁，并将器物层升格为「六材物理体系 + 书册出版物引擎 + 全站九大模块器物大一统」）。数据口径与屏幕契约仍以 `spec/aggregation.md`、`spec/ui-contract.md` 为准；`UI-BEAUTY-V1` §C 状态契约与 §G 去 AI 味文案规则持续有效。
> 视觉母题：东方书斋（宋版书韵、宣纸、麻布精装、朱砂印鉴）× 现代独立画报美学（Booktabs 三线账册、精密微互动与电纸书阅读器）。
> 代码落点：`web/src/components/yunshu/kit/`（台面）、`web/src/components/yunshu/objects/`（六材 `ObjectSurface` 与 `ObjectDeck` 引擎）、`web/src/components/yunshu/folio/`（`FolioBook` 三介质书册与 `EditorialMarkdown` 安全排版引擎）、`web/src/styles/{objects,folio,kit,motion,shell,remote-v3}.css`、`web/src/styles/fonts.css`、`web/src/style.css`。

---

## 0. 从 V3「器物台」到 V4「器物书斋」

V3 用「台面 / 器物 / 浮层」三层与统一组件收口了历史多套样式并存的问题，但尚有两项结构性未竟之处：

1. **长文成果与报告仍停留在朴素滚动流**：Agent 生成的财务复盘、预算方案、深度分析与核对备忘缺乏实体书册的阅读仪式感、自动分页秩序与桌面/移动自适应介质；
2. **全站器物尚未收口**：除总览、订阅与 Agent 钥匙卡外，流水小票、账户卡包、投资持仓凭证、分期还款券簿、目标愿景卡、预算信封仍未统一落位，原有 3 材（纸 / 珐琅 / 瓷）不足以表达精装装订、无眩光电纸阅读与金属装订件的物理差异。

V4 **不推翻** V3 的任何台面纪律与门禁红线，而是将器物层升级为 **6 材物理引擎**，引入通用 **FolioBook 三介质书册引擎** 与 **Song Editorial 安全 Markdown 排版引擎**，并将全站 9 大业务模块收口于同一套视觉语法与分波实施路线之中。

---

## 1. 设计宪法：三层结构各司其职

| 层 | 职责与视觉特征 | 适用区域 | 不可违背的纪律 |
|---|---|---|---|
| **台面 Desk** | 安静的矿石仪器底座：不透明平涂表面、发丝线分组、全局用户字体、单一强调色，数字是排版主角 | 顶栏、侧栏、列表、表格、图表、表单、设置、工具条 | 台面保持平涂，账单行仅在留白处淡印速写。表单不加纸纹，面板内不嵌面板；顶栏是唯一 `<h1>`；二级切换只在顶栏插槽（`≥ lg`）或页内 `SubNav`（`< lg`）出现一次 |
| **器物 Artifact** | 每个业务模块的「物理实物」主角，全部由 `ObjectSurface` 六材与两大引擎（`FolioBook` / `ObjectDeck`）及单体器物渲染 | 模块首屏 Hero、Agent 成果阅读台、检视器顶部、器物馆、空态幽灵器物 | 严格限定 6 材（`paper` / `enamel` / `porcelain` / `linen` / `eink` / `brass`）；品牌色仅提供色相，明度/对比度由主题 token 锁死；书刊装饰克制（仅双线栏框、运行页眉页脚、首章首字下沉、每页至多一枚朱砂印） |
| **浮层 Overlay** | 抽屉、检视器、弹窗、命令面板、移动端 Dock、**全屏书房精读台** | 全站唯一允许毛玻璃（`backdrop-filter`）的层 | `prefers-reduced-transparency: reduce` 强制回退为完全不透明底面；遵循统一浮层时长阶梯 |

**色彩与记号铁律（继承 V3）**：
- **朱砂（`--seal-ink` / `--folio-seal`）**：只用于「印」（落印、标尺针、今日下划线、书签丝带、章节编号眉标），绝不作为大面积常规按钮或背景铺色。
- **方向斜纹**：`/`（`-45deg`）表示**数据缺口**（未知 ≠ 0，绝不补零）；`\`（`45deg`）表示**尚未发生**（未来时段）。

---

### 1.1 账页和印版

- 账本以白色台面、墨绿文字和暖白账纸为底。总览的薄荷、天蓝、蜜桃和奶油黄分别对应本月支出、单日、核对与日历。选中列表项整行变浅，保留键盘轮廓，不加单侧色条或竖向点线。
- `RowPrint` 只使用名称与金额之间的弹性空白。剩余宽度小于 64 像素时隐藏，图案不参与读屏、搜索和命中。详情及编辑器继续显示官方商标与用户头像。服务、状态和业务语义键保持不变。
- 票签、钱包和凭证的插图分为底色、局部套色、轮廓和排线。总览、月报、单日小票共用本地手绘素材。关闭纸纹只隐藏装饰颗粒，保留表达缺口、预测和差额的纹样及文字。
- 折角有独立的 44 像素点击区域。鼠标向上或向左移动超过 34 像素才提交拖动，Esc 取消。悬停 140 毫秒，按下 90 毫秒，完整翻面 440 毫秒，轻量档 180 毫秒。减少动态时直接切面。折痕随纸旋转，只有当前一面可聚焦。
- 资金流向按原币分组，暖白横线账页上使用票签和纸带。实线表示有记录的收支，虚线表示按账户推算的差额。悬停或键盘聚焦只突出直接连接，点击落印，再次点击或 Esc 解锁。窄于 740 像素改为账户折页。详见 [UI 数据契约](ui-contract.md#41-资金流向)。
- 独立的「Agent 与连接」保留工作台、审批和连接管理。全局导航不再注册副驾按钮、侧边对话或呼出快捷键。

## 2. 六材物理材质体系（`ObjectMaterial`: 3 → 6）

`web/src/components/yunshu/objects/ObjectSurface.tsx` 导出：
- `export type ObjectMaterial = "paper" | "enamel" | "porcelain" | "linen" | "eink" | "brass";`
- `export type LinenCoverTone = "indigo" | "pine" | "hemp";`
- 可选属性 `coverTone?: LinenCoverTone`（传入时自动写入 `data-cover={coverTone}`）。

全部色值、光影与纹理均以语义 CSS Token 定义在 `web/src/style.css` 与 `web/src/styles/{objects,folio}.css` 中，TSX 中**绝对禁止**硬编码 `#hex` 或 CSS 渐变。

| 材质 ID | 中文母题 | 物理视觉特征（亮 / 暗双校准） | 关键 CSS Token | 适用器物 |
|---|---|---|---|---|
| `paper` | 宣纸 | 暖矿石棉质档案纸基 + SVG `fractalNoise` 微纤（`html[data-paper="off"]` 关闭）+ 上沿漫射高光与底边纸厚压影 | `--paper`, `--paper-deep`, `--paper-ink`, `--paper-ink-muted`, `--paper-edge`, `--grain-url` | 书册内页、订阅票根、流水小票、本月账页、持仓凭证、还款券、审批凭证 |
| `enamel` | 珐琅 | 沿用材质标识和用户选色。账户与钥匙卡使用暖纸调和的底色与手绘印版，其他表面保留釉面斜光 | `--enamel-ink`, `--enamel-ink-muted`, `--enamel-rim`, `--sheen-alpha` | 账户银行卡包、Agent 钥匙卡 |
| `porcelain` | 瓷釉 | 冷润釉白 / 深釉灰 + 细微内高光凹槽 | `--porcelain`, `--porcelain-rim`, `--porcelain-drop` | 总览日历背面、`FlipCard` 背面来源与口径层 |
| **`linen`** | 麻布精装 | 极细正交经纬织纹（2px–3px `repeating-linear-gradient`，纯不透明底）+ 盲压凹印内框（Debossed Inset Rule）；支持三套布封预设 `[data-cover="indigo"\|"pine"\|"hemp"]`（青黛 / 松墨 / 原麻） | `--linen-bg`, `--linen-deep`, `--linen-ink`, `--linen-deboss`, `--linen-stitch` | `FolioBook` 精装书封与书脊、目标愿景卡精装裱框、总览线装账页左脊、分期券簿装订根 |
| **`eink`** | 墨水屏 | 哑光磨砂机壳边框 + 内陷 1px 屏框投影 + 无眩光微颗粒冷灰/深炭屏面（`html[data-paper="off"]` 关闭噪点）+ 可调暖前光叠加（`--eink-warmth: 0..1`）；翻页仅在 `expressive` 档触发 120ms 克制墨水微闪 | `--eink-chassis`, `--eink-chassis-edge`, `--eink-screen`, `--eink-ink`, `--eink-muted`, `--eink-warmth` | `FolioBook` 电纸书阅读模式（桌面可切、`< 900px` 或窄抽屉默认承接）与材质标本台 |
| **`brass`** | 拉丝黄铜 & 丝带 | 细水平拉丝纹理 + 暖金/古铜克制高光（文字对比度全程 `≥ 4.5:1`，`prefers-reduced-transparency` 回退纯不透明底）；配套朱砂罗缎燕尾丝带书签 | `--brass-base`, `--brass-hi`, `--brass-low`, `--brass-ink`, `--brass-rim` | 预算信封黄铜绕线扣、精装书朱砂丝带书签、订阅票根/凭证装订夹与铭牌 |

### 2.1 跨波次共享工艺类（`web/src/styles/objects.css`）

为 Wave 2–4 全站器物统一沉淀以下可复用物理工艺类，避免各页面重复手写：

| 类名 | 工艺语义 | 物理细节与降级约束 |
|---|---|---|
| `.ys-perforated-top` | 顶部锯齿/齿孔边线 | 消费小票与授权笺顶部物理撕边，自适应浅/深色背景 |
| `.ys-double-frame` / `.ys-double-frame-inner` | 宋版双线栏框 | 外 1px 实线 + 3px 留白 + 内 0.5px 细线，用于扉页、愿景卡与持仓凭证 |
| `.ys-brass-button` | 黄铜绕线扣 | 圆形径向拉丝扣件，宿主 `[data-open="true"]` 时旋开 90°；减弱动态零动画 |
| `.ys-envelope-pocket` / `.ys-envelope-slip` | 预算信封口袋与抽拉内签 | 暖牛皮宣口袋（纸纹受 `data-paper="off"` 约束）+ 展开时上抽宣纸凭证签 |
| `.ys-voucher-stub`（`.is-torn`） | 分期还款券存根 | 左侧虚线撕票边；提前还款被缩短期数加 `.is-torn` 物理撕离淡出；减弱动态直接降透明度 |
| `.ys-linen-spine-edge` | 线装左脊麻布装订边 | 用于总览本月账页与凭证簿左侧 7px 麻布装订脊 |
| `.ys-vision-frame` | 麻布裱框画框 | 麻布外框衬底，仅 `(hover: hover) and (pointer: fine)` 且非减弱动态时悬停微抬 |

---

## 3. 核心引擎一：`FolioBook` 三介质书册与电纸书引擎

代码落点：`web/src/components/yunshu/folio/` 与 `web/src/styles/folio.css`。

### 3.1 三介质自适应与读写职责

| 介质 | ID | 默认触发 | 物理结构 | 交互方式 |
|---|---|---|---|---|
| **精装对开书** | `book` | 桌面视口 `≥ 900px` 且非 `compact` 模式默认 | 麻布精装外封（`.ys-folio-hardcover`）+ 左右随页码实时增减厚度的物理页叠（`.ys-folio-stack-edge`，`--stack-w`）+ 对开双页宣纸（`.ys-folio-spread`）+ 顶部悬垂朱砂丝带目录（`.ys-folio-ribbon-*`）+ 底部页叠厚度标尺（`.ys-folio-scrubber`） | 左右外侧 52px 页缘拖拽真跟手 3D 脊折翻页 + `pointer: fine` 页角微掀预告 + 点击页缘 + 标尺拖拽快翻 + 丝带章节跳转 + 键盘 `←/→/Home/End/Escape`；**正文区 100% 原生可选复制** |
| **墨水屏电纸书** | `eink` | 桌面工具条一键切换；`< 900px` 或 `compact`（如右侧抽屉）默认承接 | 哑光机壳外框（`.ys-folio-eink-device`）+ 内陷微颗粒墨水屏（`.ys-folio-eink-screen`）+ 前光暖度滑杆（`0–100` 驱动 `--eink-warmth`）+ 左右轻触翻页区（`.ys-folio-eink-tap`）与实体翻页键 | 点击左右热区 / 按键 / 键盘切页；`expressive` 档触发 120ms 墨水微闪（`.is-flashing`），`subtle`/`reduced` 档静默切页；窄屏零横向溢出 |
| **长卷滚动** | `scroll` | 工具条一键切换；进入源码编辑态时切入 | 单栏居中宣纸长卷（`.ys-folio-scroll-sheet`，行宽克制）保留完整宋版书刊排版 | 原生平滑滚动，支持全文检索（`Cmd/Ctrl+F`）、跨段复制与源码对照编辑 |

#### 月度账册

- 总览与流水共享周一起始的六行月历。选月上限为账本截止月，订阅可继续查看未来扣款。悬停 120 ms 或键盘聚焦显示当天摘要，打开日期后才查询流水。一次横滑只切换一个月，保留原生纵向滚动。
- `FolioEdition` 根据可用页宽和页高分配整行分类及来源。桌面默认暖白对开页，手机默认单页，长卷保留完整内容。月份改变时回到封面。翻页刻度预览章节，松开后提交，减弱动态时直接落页。
- 底栏并排显示收入、退款、收支结余和待确认笔数。窄屏将金额留在结算单，保留刻度和金额开关。全局隐私遮罩优先。封面用本地加算机插画，小票边缘以遮罩打孔，条形码仅作装饰。
- 月报 PNG 为 1080 × 1440，单日小票宽 1080，按笔数增高，每张最多 96 笔。每次打开默认隐藏金额。图片只接收筛选后的字段，禁用商户、账户、备注、凭证、内部标识和用户命名的分类。预览与下载共用同一份本地图片。

### 3.2 书册局部阅读作用域（字体 / 纸色 / 布封）

利用 `web/src/styles/fonts.css` 已离线打包的商业开源字体（零外部 CDN 请求）：

- **书刊字体切换 `[data-editorial-font]`**（独立于全局台面 `html[data-font]`）：
  - `serif`（默认）：`--font-folio-serif` = `"Inter", "Yunshu Noto Serif SC", ...`
  - `kai`：`--font-folio-kai` = `"Inter", "Yunshu WenKai", ...`
  - 所有财务金额、百分比、页码、凭证号统一使用 `--font-folio-num`（`"JetBrains Mono", "Inter", ...`）+ `font-variant-numeric: tabular-nums`。
- **三档纸色切换 `[data-paper-tone]`**（亮/暗 × 三纸色全部文字对比度校准 `≥ 4.5:1` WCAG AA）：
  - `xuan`（宣纸暖白，亮色默认）：`#f8f5ec` 纸底 + `#1e1b17` 松烟墨字（15.6:1）+ `#5e564b` 辅墨（6.5:1）+ `#b5382a` 朱砂（5.7:1）；
  - `eink-cool`（墨水冷纸）：`#ecebe6` 冷纸底 + `#171716` 炭墨（14.9:1）+ `#4e4e4a` 辅墨（6.9:1）+ `#942e22` 暗朱砂（6.5:1）；
  - `night-ink`（夜间松烟墨，暗色默认）：`#1e1f1d` 深墨纸底 + `#e4dfd4` 柔暖米白字（12.4:1）+ `#a49e92` 辅墨（6.2:1）+ `#e57263` 暖朱砂（5.4:1）。
- **三档麻布书封 `[data-cover]`**：`indigo`（青黛 `#29363f`）、`pine`（松墨 `#24352e`）、`hemp`（原麻 `#c6b9a2`），均满足 `≥ 8.0:1` 文本对比度。

### 3.3 纯 DOM 真跟手 3D 脊折翻页与 WebKit 零透穿防线

`folio-turn-channel.ts` 复用 `lib/motion/physics.ts` 思路，在翻页拖拽/缓动期间直接更新 DOM 合成属性，仅在落页完成时提交 React 状态：

1. **单层 3D 透视 + 确定性 90° 中点切面**：
   - 外层 `.ys-folio-stage-wrap` 设置 `perspective: 2000px`，仅翻动叶片 `.ys-folio-turning-leaf` 设置 `transform-style: preserve-3d`；
   - 正反叶片 `.ys-folio-leaf-front` / `.ys-folio-leaf-back` 强制 `transform-style: flat`、`backface-visibility: hidden`、`translateZ(1px)` 物理分离且**不设 `overflow: hidden`**（避免 WebKit 破坏 3D 背面剔除）；
   - 当进度 `p` 越过 `0.5` 时确定性切换 `data-half="first" | "second"` 显隐正反面，**在 macOS WKWebView / Safari / Chromium 下 100% 零镜像透穿**。
2. **动态折页光影**：沿 `sin(π·p)` 曲线驱动 `.ys-folio-leaf-lighting` 扫光与 `.ys-folio-under-shade` 底层露页暗影，仅改动 `transform` 与 `opacity`（纯合成层，单帧样式重算 `< 1.5ms`）。
3. **拖拽提交阈值**：释放时满足 `progress > 0.30 || velocityPxPerMs > 0.45` 提交翻页，否则阻尼回弹；外侧热区限定 `52px`，不干扰正文选择。
4. **减弱动态降级**：`html[data-motion="reduced"]` 与 `prefers-reduced-motion: reduce` 下关闭 3D 翻转、墨水微闪与过渡动画，直接瞬切页码。

### 3.4 `folio.css` 冻结类名契约

- 根与工具栏：`.ys-folio-root`, `.ys-folio-toolbar`, `.ys-folio-swatch`
- 对开书舞台：`.ys-folio-book-arena`, `.ys-folio-stage-wrap`, `.ys-folio-hardcover`, `.ys-folio-block`, `.ys-folio-stack-edge`（`.is-left`/`.is-right`, `--stack-w`）, `.ys-folio-spread`, `.ys-folio-page`（`.is-left`/`.is-right`）, `.ys-folio-under-shade`
- 3D 叶片：`.ys-folio-turning-leaf`（`.is-active`, `.dir-next`, `.dir-prev`, `[data-half="first"|"second"]`）, `.ys-folio-leaf-face`, `.ys-folio-leaf-front`, `.ys-folio-leaf-back`, `.ys-folio-leaf-lighting`
- 页缘与翘角：`.ys-folio-edge-zone`（`.is-left`/`.is-right`, `.is-disabled`）, `.ys-folio-corner-ear`
- 朱砂丝带目录：`.ys-folio-ribbon-anchor`, `.ys-folio-ribbon-btn`, `.ys-folio-ribbon-toc`（`.is-open`）, `.ys-folio-ribbon-head`, `.ys-folio-ribbon-list`, `.ys-folio-ribbon-item`（`.is-current`）
- 底部标尺：`.ys-folio-scrubber`, `.ys-folio-scrub-track`, `.ys-folio-scrub-ticks`, `.ys-folio-scrub-tick`（`.is-major`, `.is-active`）, `.ys-folio-scrub-needle`, `.ys-folio-scrub-meta`
- 墨水屏模式：`.ys-folio-eink-arena`, `.ys-folio-eink-device`, `.ys-folio-eink-bezel-top`, `.ys-folio-eink-screen`（`.is-flashing`）, `.ys-folio-eink-warmth`, `.ys-folio-eink-tap`（`.is-left`/`.is-right`）, `.ys-folio-eink-controls`, `.ys-folio-eink-warmth-ctrl`
- 长卷与沙箱：`.ys-folio-scroll-sheet`, `.ys-folio-scroll-inner`, `.ys-folio-measure-sandbox`
- 全屏精读台：`.ys-folio-fullscreen-backdrop`, `.ys-folio-fullscreen-stage`, `.ys-folio-fullscreen-topbar`
- 页面眉脚与出版物正文：`.ys-folio-page-header`, `.ys-folio-rh-chapter`, `.ys-folio-page-flow`, `.ys-folio-page-footer`, `.ys-ed-title-page`, `.ys-ed-issue-row`, `.ys-ed-seal-square`, `.ys-ed-cover-title`, `.ys-ed-cover-summary`, `.ys-ed-cover-meta`, `.ys-ed-ref-pills`, `.ys-ed-ref-pill`, `.ys-ed-colophon`, `.ys-ed-block`, `.ys-ed-h2`, `.ys-ed-h2-num`, `.ys-ed-h3`, `.ys-ed-p`（`.is-dropcap`）, `.ys-ed-kpi-strip`, `.ys-ed-kpi-cell`, `.ys-ed-kpi-label`, `.ys-ed-kpi-val`, `.ys-ed-kpi-delta`（`.is-pos`/`.is-warn`）, `.ys-ed-table-wrap`, `.ys-ed-table`（`.col-num`, `.ys-ed-table-continued`）, `.ys-ed-pullquote`, `.ys-ed-callout`, `.ys-ed-callout-tag`, `.ys-ed-callout-body`, `.ys-ed-blockquote`, `.ys-ed-figure`, `.ys-ed-figure-img`, `.ys-ed-figcaption`, `.ys-ed-list`, `.ys-ed-checklist`, `.ys-ed-check-box`（`.is-checked`）, `.ys-ed-pre`, `.ys-ed-pre-lang`, `.ys-ed-stamp-bar`, `.ys-ed-link`, `.ys-ed-hr`, `.ys-ed-inline-code`。

---

## 4. 核心引擎二：Song Editorial Markdown 排版与真实测量自动分页

代码落点：`editorial-markdown.ts`、`folio-paginator.ts`、`EditorialMarkdown.tsx`，并向下兼容 `agent/MarkdownBlock.tsx` 与既有安全测试。

### 4.1 零 `dangerouslySetInnerHTML` 安全 AST 与书刊语法

- **严格防 XSS**：全文解析为受控 React 节点树，永不使用 `dangerouslySetInnerHTML`；`sanitizeEditorialUrl` 仅允许 `https://` 或站内相对路径 `/...`，一律拒绝 `javascript:`、`vbscript:`、`data:`、`file:`、`http:`。
- **向下兼容普通 Markdown**：不含 Frontmatter 或任何扩展指令的标准 Markdown 同样自动排成扉页 + 编号章标题（`#`/`##` 均映射为 `<h2>`，守住顶栏唯一 `<h1>` 铁律）+ 首段首字下沉 + Booktabs 三线账册表（纯数值/金额列自动右对齐 `tabular-nums`）+ 引用栏 + 手账勾选清单 + 代码块。
- **轻量画报扩展指令**：
  - `:::kpi`：2–3 联等宽财务核心指标锚点带；
  - `:::pullquote`：上下极细双线大号宋体杂志引语；
  - `:::callout [标签]`：左侧朱砂竖线宣纸批注签；
  - `:::figure` / `![alt](safe-url "caption")`：相纸画框贴片与居中图注；
  - `:::stamp`：复用 `objects/Stamp` 朱砂鉴章条；
  - `---` / `:::pagebreak`：书册模式下显式换页，长卷模式下渲染优雅分节线。

### 4.2 真实离屏累积测量自动分页铁律（`folio-paginator.ts`）

1. **同态测量沙箱**：`.ys-folio-measure-sandbox` 挂载于 `.ys-folio-root` 内部，100% 继承当前书刊字体与字阶，按页累计实测 DOM 高度，数学级杜绝文字或行尾被裁切；SSR / jsdom 零高度环境下自动退化为确定性块高估算。
2. **标题防孤行（Keep-with-Next）**：`h2` / `h3` / `h4` 若与紧随其后的首个非换页块之和超出当前页剩余高度，标题随首块整体顺延至下一页顶部。
3. **原子块保护与超长续表**：`kpi`、`pullquote`、`callout`、`figure`、`code`、`stamp` 整块不可劈开；单个表格超出页高时按行自动拆分为续页，并在续页顶部重复 `<thead>` 与 `.ys-ed-table-continued`「续表」角标。
4. **对开偶数装订与阅读锚定**：`ensureEvenPages` 在总页数为奇数时自动补齐版权尾页（`.ys-ed-colophon`）；窗口缩放、字体切换或介质切换时通过 `ResizeObserver`（80ms debounce）重排，并用 `findPageIndexForBlock` 锚定原首见 `blockId`，绝不跳丢阅读位置。

---

## 5. 全站 9 大模块器物大一统版图

全站 9 大业务模块统一由「6 材 `ObjectSurface` + `FolioBook` + `ObjectDeck` + 单体器物」收口；其余纯工具模块（规划·现金流/规则、设置常规台面）保持安静 `Section` / `Panel` / `EmptyState`。

| # | 模块 / 路由 | V4 主角器物 | 材质组合 | 核心工艺与空态（幽灵器物） | 实施波次 |
|---|---|---|---|---|---|
| 1 | **Agent 成果与问答**（`AgentsHub` / `ArtifactInspectorSheet` / `AgentRunCard`） | **精装翻页书册 + 电纸书**（`FolioBook`）+ **珐琅钥匙卡** / **宣纸审批凭证** | `linen` + `paper` + `eink` + `brass` + `enamel` | 抽屉支持电纸书/长卷切换 + 一键全屏书房精读；长回答支持「展开成册」；钥匙卡与审批凭证保留 3D 翻面与朱砂落印；空态为幽灵钥匙卡 | **Wave 1** |
| 2 | **设置 · 动效预览**（`ObjectsShowcase`） | **云枢六材器物馆（Folio Gallery）** | 全部 6 材 | 升级为 4 页签展陈：精装书册样册 / 六材标本台 / 器物卡组与全站标本 / 台面与幽灵态 | **Wave 1** |
| 3 | **总览**（`Today.tsx`） | **月度账册与六行月历** | `paper` + `porcelain` + `linen` | 三张总览卡折角分别翻至收支、单日明细与待核对构成。日历背面显示来源与缺口，「本月复盘成册」打开 `FolioBook`。对开页提供月令印、加算机封面和齿孔结算单 | **Wave 2** |
| 4 | **周期 · 订阅**（`Subs.tsx`） | **齿孔订阅票根叠** | `paper` + `brass`（顶夹细节） | 按商户类型套印信封、收音机、云盘、银幕或日历。30 天日期尺联动票根与金额；空态为幽灵票根 | **Wave 2** |
| 5 | **周期 · 分期**（`RecurringHub.tsx`） | **撕票式还款券簿** | `paper` + `linen`（装订根） | 每期一张 `.ys-voucher-stub` 横幅券；提前还款试算时被缩短期数沿虚线物理撕离（`.is-torn`）；默认参数永不空 | **Wave 2** |
| 6 | **周期 · 目标**（`Goals.tsx`） | **麻布裱框愿景卡** | `linen` + `paper` | 收口进统一 `ObjectDeck`，采用 `.ys-vision-frame` + 双线内框 + 朱砂达成印（1 个目标亦完整展示舞台）；空态为幽灵愿景卡 | **Wave 2** |
| 7 | **流水**（`Ledger.tsx` / `EntryDetailDrawer.tsx`） | **齿孔消费小票（+ 待确认小票叠）** | `paper` + `porcelain`（背面口径） | 顶部 `.ys-perforated-top` 宣纸小票，3D 翻面看导入来源与命中规则，确认落朱砂印；待确认队列可翻阅；空态为幽灵小票叠 | **Wave 3** |
| 8 | **账户与净值**（`AssetsLiabilities.tsx`） | **手绘账户卡包** | `enamel` + `porcelain`（背面明细） | 横幅 `ObjectDeck` 使用发卡行色相套印拱桥，信用卡内置额度刻度与还款日朱砂标；空态为幽灵卡包 | **Wave 3** |
| 9 | **投资**（`Investments.tsx`） | **竖幅债券式持仓凭证叠** | `paper` + `brass`（铭牌号） | 按市值排序的竖幅双线复古债券凭证 `ObjectDeck`，3D 翻面查看历次交易流水；空态为幽灵凭证 | **Wave 3** |
| 10 | **规划 · 分类与预算**（`Categories.tsx` / `BudgetManagementSection.tsx`） | **资金流向账页与预算信封** | `paper`（暖牛皮宣）+ `brass`（绕线扣） | `.ys-envelope-pocket` + `.ys-brass-button` + 可抽拉 `.ys-envelope-slip` 凭证签，配「今」朱砂刻度与超支红线；空态为幽灵信封 | **Wave 4** |

---

## 6. 动效词汇、光与节律、反文字墙与空态规则（继承并扩展 V3）

唯一全局开关：`useMotionMode()`（`expressive` / `subtle` / `reduced`，系统 `prefers-reduced-motion: reduce` 永远优先）。

### 6.1 动效词汇表（V3 八词 + V4 四词）

- **继承 V3 八词**：`Enter`（入场 8px/4px/无）、`Deal`（发牌 ≤ 480ms）、`Scrub`（弹簧翻阅）、`Flip`（3D 翻面 + 90° 确定性切面）、`Stamp`（朱砂落印）、`Tween`（数字与图表补间 ≤ 300ms）、`Idle`（仅主角器物静止 ≥ 1.5s，纯合成层微浮与扫光，交互立即暂停）、`微交互`（按压缩放、主按钮涟漪、书签卡滑动、墨染行）。
- **V4 新增四词**：

| 时刻 | 触发 | expressive | subtle | reduced | 实现 |
|---|---|---|---|---|---|
| **翻页 Turn** | 页缘拖拽 / 点击 / 丝带跳转 / 键盘 | 真跟手 0°→180° 3D 脊折 + `sin(π·p)` 光影 + 阻尼落页/回弹 | 缩短时长、减弱折光幅度 | 零 3D 翻转，瞬切页码 | `folio-turn-channel.ts` + `styles/folio.css` |
| **墨水微闪 InkFlash** | 电纸书切页 | 120ms 阶跃墨水微闪（`.is-flashing`） | 关（静默切页） | 关（静默切页） | `FolioBook.tsx` + `styles/folio.css` |
| **撕券 Tear** | 分期提前还款试算 | 沿虚线位移 + 微旋淡出（`.ys-voucher-stub.is-torn`） | 仅淡出 | 直接态切换 | `styles/objects.css` |
| **解扣 Unclasp** | 点击预算信封黄铜扣 | 扣件旋开 90° + 内签弹性上抽 | 线性缓出 | 直接显隐 | `styles/objects.css` |

**全局禁令**：禁止首屏自动轮播、轮询刷新动画、跑马灯、彩纸、渐变流光文字、打字机/乱码特效、呼吸光晕、glow 阴影、转圈加载器（`animate-spin` / `Loader2`，一律改用骨架屏或静态文案）。

### 6.2 光、节律与反文字墙（完整继承 V3）

- **一盏台灯 + 一束指光**：仅壳层环境光与 `(hover: hover) and (pointer: fine)` 下的台面描边指光，单帧 ≤ 1 次 rAF，不触发布局。
- **浮层时长阶梯**：Tooltip 120/80ms · 菜单/弹层 170/110ms · 对话框与全屏精读台 240/150ms · 抽屉 320/200ms。
- **反文字墙与空态**：所有对象列表提示统一使用 `Notice`（结论 ≤ 2 行，要点 ≤ 3 条且每条 ≤ 20 字，单段 ≤ 80 字）与 `formatList(items, { max: 3 })`；有主角器物的模块空态必须为同画幅 `GhostDeck` 幽灵器物，主角组件绝不因数据少而 `return null`。

---

## 7. Token 刻度与组件唯一性（`web/src/style.css`）

- **圆角（台面 5 档）**：`6 / 10 / 14 / 20 / full`（页面层 TSX 禁写 `rounded-[...]`）。
- **阴影（4 + 1 档）**：`--shadow-panel` / `--shadow-raised` / `--shadow-object` / `--shadow-overlay` + V4 精装书封专用 `--shadow-book`。
- **字号**：台面维持 `11 / 12 / 14 / 16 / 20 / 30`（+ 器物展示数 `40`）；书册正文在 `.ys-folio-root` 出版物作用域内使用独立宋版书刊字阶（扉页 `26px`、章标题 `17px`、节标题 `14px`、正文 `13.2px / 1.82`、表注/眉脚 `10.5–11.8px`）。
- **新增 V4 Token**：
  - 麻布：`--linen-bg`, `--linen-deep`, `--linen-ink`, `--linen-deboss`, `--linen-stitch`（及 `[data-cover="indigo"|"pine"|"hemp"]`）
  - 墨水屏：`--eink-chassis`, `--eink-chassis-edge`, `--eink-screen`, `--eink-ink`, `--eink-muted`, `--eink-warmth`
  - 黄铜与信封：`--brass-base`, `--brass-hi`, `--brass-low`, `--brass-ink`, `--brass-rim`, `--envelope-kraft`, `--envelope-flap`, `--envelope-ink`, `--envelope-edge`
  - 书刊字体与三纸色：`--font-folio-serif`, `--font-folio-kai`, `--font-folio-num`, `--font-folio-editorial`（`[data-editorial-font="serif"|"kai"]`），以及 `[data-paper-tone="xuan"|"eink-cool"|"night-ink"]` 下的 `--folio-*` 语义色板。
- **唯一组件原则**：`Section` / `Panel` / `SubNav` / `Notice` / `EmptyState` / `ObjectDeck` / `GhostDeck` / `FlipCard` / `ObjectSurface` / `Stamp` / `FolioBook` / `FolioFullscreenDialog` / `EditorialBlocks`，同类职责全站仅此一份实现；既有 `data-testid` 值一律向后兼容。

---

## 8. 门禁与质量契约（Gate Contracts）

每一波合流前必须全绿通过：

| 检查项 | 命令 / 位置 | 硬性红线 |
|---|---|---|
| 零硬编码色值 | `node tools/gate/contracts/hex.mjs` | 前端 `.tsx` 零 `#hex` 字面量（含 3/4/6/8 位），全部颜色定义在 CSS token 中 |
| 视觉纯洁性 | `node tools/gate/contracts/visual.mjs` | `.tsx` 零 `bg-gradient-*` / `linear-gradient` / `from-`/`via-`/`to-` / `glow` / 字面量 emoji（统一用 `lucide-react` `strokeWidth={1.75}`） |
| 前端工艺与可达性 | `node tools/gate/contracts/frontend-craft.mjs` | 全站 `.ts`/`.tsx`/`.css` 零裸 `outline-none` / `outline: none`；零 `animate-spin` / `Loader2`；零 `dangerouslySetInnerHTML`；`<DialogContent>` / `<SheetContent>` 禁写裸 `max-w-*` |
| 类型、构建与单测 | `cd web && npm run typecheck && npm run build:web` + 单测 | TypeScript 零报错；覆盖 XSS 消毒、URL 白名单、标题防孤行、超长续表、3D 中点切面、阅读锚定与组件契约 |
| 布局、移动与无障碍 | `web/tools/layout-audit.mjs`, `mobile-audit.mjs`, `a11y-audit.mjs` | 360px / 390px 零横向溢出；亮/暗 × 三纸色全部文字对比度 `≥ 4.5:1` WCAG AA；完整键盘操控；`data-motion="reduced"` / `prefers-reduced-motion` 零动画 |
| 3D 零透穿与性能 | `web/tools/shell-motion-audit.mjs` + 亮暗/双端视觉截图验收 | 翻页单帧样式重算 `< 1.5ms`、零 layout thrashing；macOS WKWebView 与 Chromium 90° 侧身 100% 零镜像透穿 |

---

## 9. 分波实施路线（Wave 0 → Wave 4）

| 波次 | 目标与交付范围 | 状态 |
|---|---|---|
| **Wave 0** | 审美规划蓝图 + 浏览器高保真交互视觉样板（对开书 3D 脊折翻页、电纸书、三纸色、六材器物馆）定稿拍板 | 完成 |
| **Wave 1** | `UI-SYSTEM-V4.md` 规范、6 材 token 与 `ObjectSurface` 扩展、`folio.css`、`EditorialMarkdown` 与真实测量分页引擎、`FolioBook` 三介质引擎与全屏精读台、Agent 成果抽屉/问答卡片接入、六材器物馆（`ObjectsShowcase`）升级 | 进行中 |
| **Wave 2** | 总览线装双线扉页 + 「本月复盘成册」、订阅票根黄铜细节精修、分期撕票式还款券簿、目标麻布裱框愿景卡收口进 `ObjectDeck` | 规划中 |
| **Wave 3** | 流水齿孔消费小票（3D 翻面 + 朱砂落印 + 待确认叠）、账户横幅珐琅银行卡包、投资竖幅债券持仓凭证叠 | 规划中 |
| **Wave 4** | 规划黄铜绕线扣预算信封、全站「展开成册」联动、清理 V3 遗留别名、扩充 V4 动效审计与亮暗/双端视觉回归基线 | 规划中 |
