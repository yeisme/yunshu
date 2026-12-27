# 云枢 Art-3 设计与施工规范：翻面卡背精雕、手绘图标、留白收紧与全站动效升级（2026-12-27）

> **基线**：`main @ b2496fb`
> **目标**：针对内网实测截图暴露的三大核心体验短板进行精准升级，同时严格遵守仓库全部静态契约（10/10 contracts：0 硬编码 hex/rgba、0 装饰性 `Sparkles`、0 裸 `outline-none`、0 `animate-spin`/`Loader2`、不改 `NAV[].label`、不增新动效依赖、完整支持 `prefers-reduced-motion` 与 `html[data-motion]` 三档）。

---

## 一、截图诊断与设计核心原则

1. **翻面后留白过多、图标单薄（实测图 1）**：
   - 总览薄荷卡背面（`MonthNote`）仅有 4 行收支文字，下半张卡 45% 空洞；
   - 天蓝卡背面（`DailyNote`）在 0–1 笔时下半部分空洞，缺少手绘图标与结构层次；
   - 蜜桃卡背面（`ReviewNote`）当全部待核对项属同一币种/方向时只有 1 行 + 孤立小印章，下方 60% 空洞；
   - 账户卡包、投资持仓凭证、Agent 钥匙卡背面可进一步用 `ink-icons` 手绘墨迹图标与紧凑分段收紧留白。
2. **账户与净值页宽屏与单点态留白过大（实测图 2）**：
   - 账户卡包区宽屏中央单张 340px 卡两侧大片白底，需补充精致卡包舞台氛围或紧凑纵高与侧翼信息/更饱满的多卡展开视觉；
   - 「净值曲线」在仅有 1–2 个估值点时（`NetWorthChart.tsx:383`）撑出巨大空盒，应改为紧凑型「首期基准盘点碑」（带手绘 `ink-icons` + 资产/负债构成条 + 明确高度收敛），不再拉出大片死白。
3. **翻页 / 跳转 / 全站 UI 动效体系不连贯**：
   - `NavigationMotion.tsx` 中的 `PageTransitionStage` 已实现但尚未接入 `App.tsx` 主路由，导致切页生硬无方向感；
   - 侧栏导航激活项、二级 `SubNav` 切换缺少顺滑的液态/墨迹指示滑移；
   - `FlipCard` 3D 翻面缺少随旋转角度变化的折页扫光与落纸沉降感，背面内容与朱砂印章（`.ys-note-seal`）缺少落印微交错入场；
   - `ObjectDeck` 切卡/展开与列表交互需要更细腻、可中断的物理微动效（严格纯合成层 `transform` + `opacity`，零 CLS、零新库）。

---

## 二、Lane A 施工规格：`wt/art3-flipbacks-density`（翻面卡背、手绘图标与留白收紧）

### 独占写域（严禁越界修改 Lane B 文件）
- `web/src/components/yunshu/today/SummaryLeaf.tsx`
- `web/src/components/yunshu/today/TodayOverview.tsx`
- `web/src/components/yunshu/today/TodayOverview.test.tsx`
- `web/src/components/yunshu/balance/WalletCardDeck.tsx`
- `web/src/components/yunshu/balance/WalletCardDeck.test.tsx`
- `web/src/components/yunshu/charts/NetWorthChart.tsx`
- `web/src/components/yunshu/investment/HoldingCertificateDeck.tsx`
- `web/src/components/yunshu/investment/HoldingCertificateDeck.test.tsx`
- `web/src/components/yunshu/agent/AgentKeyDeck.tsx`
- `web/src/components/yunshu/agent/AgentKeyDeck.test.tsx`
- `web/src/pages/AssetsLiabilities.tsx`
- `web/src/styles/ledger-day.css`
- `web/src/styles/stationery.css`
- `docs/design-art3-flipbacks-and-motion-2026-12-27.md`

### 具体改造要求（Step 1..5）

1. **总览三张翻面卡背面（`SummaryLeaf.tsx` + `TodayOverview.tsx` + `ledger-day.css` + `stationery.css`）**：
   - **全部采用 `@/lib/ink-icons` 手绘墨迹图标**（绝不引入 `lucide-react` 裸图标）：
     - `MonthNote`（薄荷卡背面）：
       - 顶部标题左侧加 `Journal` / `BookOpen` 墨迹图标；
       - 每行 `<NoteLine>` 支持可选 `icon?: ReactNode`，分别配：`TrendingUp`（收入）、`TrendingDown`（支出）、`RotateCcw`（退款）、`Wallet`（收支结余）；
       - **填补下半张留白**：在 `<dl>` 与 `.ys-note-footer` 之间增加紧凑的「本月收支结构条 + 关键摘要胶囊行」（纯 token 色彩）：
         - 一条 6px 高圆角双段比例条（支出占收入比例，无收入时隐藏；隐私遮罩时等宽灰条且不暴露真实比例）；
         - 紧跟一行 2–3 枚紧凑指标摘要（如「日均支出」、「已确认 N 笔」或「支出/收入占比」），并用淡雅低透明度双色手绘版画（`StationeryPrint` 或 `.ys-note-watermark`，受 `html[data-paper="off"]` 隐藏控制）压在右下留白处；
       - 严格保证三张背面卡片在所有桌面/移动宽度下 `.ys-note-footer` 底部基线对齐且**不溢出、不出现内部滚动条**（普通数据下）。
     - `DailyNote`（天蓝卡背面）：
       - 标题左侧加 `ReceiptText` 墨迹图标；
       - 每条明细前根据方向/状态显示对应 `ink-icons` 图标（支出 `TrendingDown` / 收入 `TrendingUp` / 退款 `RotateCcw` / 待确认 `ClockAlert`）；
       - 当明细 1–2 笔时，在明细与底栏之间补充当日简洁摘要带（总笔数 / 覆盖状态票签），0 笔时让 `.ys-note-ticket` 票券带锯齿孔与 `Plane` 印版居中舒展、视觉重心均衡。
     - `ReviewNote`（蜜桃卡背面）：
       - 标题左侧加 `ClockAlert`（有待核对）或 `CircleCheck`（已清零）墨迹图标；
       - 每条分组前加方向墨迹图标；
       - **填补单分组留白**：当 `groups.length <= 2` 且 `pending.count > 0` 时，展示紧凑的「核对进度摘要带」（已入账 vs 待核对比例条 + 印章样式 `.ys-note-review-stamp` + 一键「前往逐笔核对 →」按钮），让蜜桃卡背面和正面一样饱满、有层次。
   - **背面落纸微动效衔接**：给 `.ys-summary-note` 内部子块（`.ys-note-body`, `.ys-note-meter`, `.ys-note-footer`, `.ys-note-seal`）添加轻量 `.ys-note-stagger` CSS 类，当 `[data-open="true"]` 时以 40–100ms 轻柔淡入落印（`prefers-reduced-motion` / `data-motion="reduced"` 立即显示）。

2. **账户卡包与净值页留白收紧（`WalletCardDeck.tsx` + `NetWorthChart.tsx` + `AssetsLiabilities.tsx`）**：
   - **`WalletCardDeck.tsx`**：
     - 收紧宽屏卡包区垂直冗余留白（`py` 与舞台高度更紧凑，让下方净值 KPI 行与图表在 1440×900 一屏内展示得更完整）；
     - 升级卡片背面（`backFace`）图标体系：各行信息（校准状态、余额来源、关联资产、账单日/还款日、最近估值时间）统一配语义 `ink-icons` 小图标（`Scale`、`Landmark`、`CalendarClock`、`Clock`、`ShieldCheck`）；当处于「未校准」或信息较少时，展示清晰的紧凑校准指引条（无大块死白）。
   - **`NetWorthChart.tsx`（关键！解决图 2 左下大块留白）**：
     - 当 `points.length < 3`（如只有 1 个首期估值点）时，不再渲染撑高到 240px+ 的巨大空白框，而是渲染紧凑型「首期基准盘点卡」（高度自适应 `min-h-0`、带 `Compass`/`Scale` 手绘墨迹图标、展示当前基准日 + 资产/负债/净值三项横向对比刻度条 + 提示“补充更多月末估值后自动绘出趋势曲线”），彻底消除图 2 中那块尴尬的大片空白！
   - **`AssetsLiabilities.tsx`**：
     - 检查顶部 4 枚 KPI 卡片（净值 / 资产 / 负债 / 四项健康指标）的 `ink-icons` 统一与内边距紧凑度，减少无效纵向空隙。

3. **投资持仓凭证 & Agent 钥匙卡背面精修（`HoldingCertificateDeck.tsx` + `AgentKeyDeck.tsx`）**：
   - 为背面信息行补齐统一尺寸（`size-3.5`、`strokeWidth={1.75}`）的 `@/lib/ink-icons` 图标，收紧上下留白与行间距，确保双主题（亮/暗）对比度均 ≥ 4.5:1 且无硬编码色值。

4. **测试覆盖**：
   - 更新并扩充 `TodayOverview.test.tsx`、`WalletCardDeck.test.tsx`、`HoldingCertificateDeck.test.tsx`、`AgentKeyDeck.test.tsx`，新增正例（背面图标、收支占比条、单分组蜜桃卡摘要带、单点净值卡紧凑渲染）与反例（隐私遮罩隐藏真实比例/金额、空数据不崩、零硬编码 hex）。

### Lane A 实现口径与本地复核

- **本月收支**采用账册中的支出总额，退款单列。日均支出按截至日的本月已过天数计算，四舍五入到分。支出超过收入时，条宽止于 100%，文字保留实际占比。无收入时改列覆盖天数，无法计价时保留缺项提示。
- **当日与核对**区分读取失败、未覆盖、空记录和缺失明细。核对进度采用全账本已入账笔数除以已入账与待核对笔数之和。分组不完整时只展示已知总数。长金额和多币种分组可撑开整行，背面无内部滚动区。
- **净值盘点**在没有快照时保留空态。一至两期按所有可见资产、负债、净值的最大绝对值共用刻度，金额保留正负号和分位。可切换计算口径、打开快照和盘点凭据，三期起展示曲线。
- **隐私与动效**在遮罩下将收支和核对进度显示为等宽中性条，隐藏金额、真实比例、授信刻度和尾号。正常动效的四档延迟为 40、60、80、100 ms，轻微动效减半。系统或应用选择减少动态时直接显示，关闭纸张效果时隐藏印版。
- **渲染复核**使用隔离的模拟账本，未连接用户数据库。Chromium 检查了 320–1680 px 的 110 组常规布局和 20 组边界数据。离屏 WKWebView 在亮暗主题下检查了 72 组总览、42 组卡包和 12 组资产页布局，均未发现内容溢出。1440 px 下的单点净值区在两种引擎中分别高 202 px 和 198 px。持仓与钥匙卡背面文字和图标的 Chromium 采样对比度最低为亮色 5.91∶1、暗色 6.16∶1。检查范围限于前端组件和页面，未运行完整原生客户端。

---

## 三、Lane B 施工规格：`wt/ui-motion-transitions`（翻页/跳转动画与全站 UI 动效升级）

### 独占写域（严禁越界修改 Lane A 文件）
- `web/src/App.tsx`
- `web/src/components/yunshu/motion/NavigationMotion.tsx`
- `web/src/components/yunshu/motion/NavigationMotion.test.tsx`
- `web/src/components/yunshu/kit/SubNav.tsx`
- `web/src/components/yunshu/objects/FlipCard.tsx`
- `web/src/components/yunshu/objects/ObjectDeck.tsx`
- `web/src/styles/motion.css`
- `web/src/styles/objects.css`
- `web/src/styles/shell.css`
- `web/src/styles/kit.css`

### 具体改造要求（Step 1..5）

1. **主路由方向性跳转动画（`App.tsx` + `NavigationMotion.tsx` + `motion.css`）**：
   - 根据 `NAV` 主导航顺序（`overview -> ledger -> accounts -> investments -> recurring -> planning -> agents -> settings`）计算切页方向：`nextIdx > prevIdx` 为 `"forward"`，`nextIdx < prevIdx` 为 `"back"`，同页/首次加载为 `"fade"`；
   - 在 `App.tsx` 主页面内容区域正式接入 `PageTransitionStage`（`routeKey={route}`，`direction={routeDirection}`），并避免与 `#main > * > *` 的 `ys-enter-rise` 双重叠画冲突（统一由 `motion.css` 协调：路由页面容器轻盈方向滑入 + 内部顶层区块柔和微交错，总耗时 ≤ 280ms，绝不阻塞交互或造成页面闪白/布局抖动）；
   - **侧栏导航激活指示条平滑滑移（`App.tsx` + `shell.css`）**：利用已有 `sidebarIndicator` ref，在切换路由时以 `transform: translate3d(0, y, 0)` + `scaleY` 平滑滑移到目标导航项（`prefers-reduced-motion` / `data-motion="reduced"` 直接瞬移）。

2. **二级导航 `SubNav` 滑动指示器与内容切换过渡（`SubNav.tsx` + `kit.css`）**：
   - 为 `SubNav` 增加纯合成层滑动激活底栏/药丸指示器（使用 `ResizeObserver` / `useLayoutEffect` 测量当前激活 tab 的 `offsetLeft` & `offsetWidth`，驱动 `transform: translate3d(x, 0, 0)` 与 `width` 或 `scaleX` 平滑过渡，180ms `--ease-spring-glide`）；
   - 按下态增加轻微触觉缩放（`scale(0.98)` 90ms），键盘 `focus-visible` 轮廓保持完整可见；
   - `prefers-reduced-motion: reduce` / `html[data-motion="reduced"]` 禁用位移动画，保持即时响应。

3. **3D 翻面与切卡物理质感升级（`FlipCard.tsx` + `ObjectDeck.tsx` + `objects.css`）**：
   - **`FlipCard` 折页动态光影 & 轻抬落纸**：
     - 翻转期间（`[data-turning="true"]` 或基于 `[data-flipped]` 过渡态）在正反两面增加克制的纯合成层扫光高光与折影加深（使用 CSS token，禁止 hardcode hex/rgba），模拟厚卡纸在台灯下翻转的真实物理光感；
     - 严格保留 WebKit / WKWebView 零透穿防线（不加会破坏 `backface-visibility: hidden` 的 `overflow: hidden` 到 3D 旋转层）。
   - **`ObjectDeck` 切卡弹性与展开微动效**：
     - 优化切卡过渡曲线与前后卡片深度缩放/倾角回弹，新增键盘/按钮切卡时的方向感弹性节奏；
     - 展开/收起卡包（如账户卡包「收起卡包 / 展开卡包」）保持平滑不生硬。
   - **折角 `.ys-fold-print` 交互反馈与弹窗/抽屉微动效（`motion.css` + `shell.css` + `kit.css`）**：
     - 完善顶部操作按钮、卡片链接箭头（hover 时 `ArrowUpRight` 轻移 `translate(1.5px, -1.5px)`）、列表行选中高亮与微交互反馈，全部只动 `transform` / `opacity` / `color` / `background-color`；
     - 严格遵守 `yeisme-ui-motion-quality`：不使用无限循环弹跳/闪烁、不用 `scale(0)`、所有新增动效在 `html[data-motion="subtle"]` 自动减半并在 `html[data-motion="reduced"]` 与 `@media (prefers-reduced-motion: reduce)` 完全关闭位移。

4. **测试覆盖**：
   - 扩充 `NavigationMotion.test.tsx`（方向计算、forward/back/fade 状态、reduced-motion 关闭动画）；
   - 新增/补充测试验证 `SubNav` 滑动指示器不破坏 ARIA `tablist/tab` 语义与焦点、`FlipCard` 正反面 `inert`/`aria-hidden` 正确切换、以及零硬编码 hex 与零裸 `outline-none`。

---

## 四、统一验收红线（两条泳道各自必须贴出真实命令输出）

每条泳道提交前必须在其 worktree 内实测并回报以下结果（全部 exit 0）：
1. `(cd web && bun run typecheck)`
2. `(cd web && bun test)`
3. `(cd web && bun run build:web)`
4. `./tools/gate/run.sh --only contracts`（10/10 静态契约全绿）
5. `git status -sb && git diff --stat`（确认严格落在独占写域内，零越界修改）
