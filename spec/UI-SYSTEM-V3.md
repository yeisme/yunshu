# 云枢 UI 系统规范 V3：「器物台」（UI-SYSTEM-V3）

> 版本：V3.0 · 日期：2026-12-17 · 分支：`feat/ui-system-v3`
> 演进说明：**已由 [UI-SYSTEM-V4.md](./UI-SYSTEM-V4.md)（「器物书斋 · Song Editorial Craft」，2026-12-18）正式演进并取代**。V4 完整保留本文确立的台面/器物/浮层三层纪律、动效词汇、光与节律、反文字墙与工程门禁，并将器物材质扩展为 6 材、新增 `FolioBook` 三介质书册引擎与全站九大模块器物大一统契约；本文保留作为 V3 历史基线存档。
> 原地位：全站唯一 UI 规范（V3 期），取代 `UI-BEAUTY-V1`（除 §C 状态契约、§G 去 AI 味文案规则仍有效）、`UI-TACTILE-V1`、`UI-SPATIAL-V2`、`LAYOUT-SYSTEM-V1`、`docs/v100-de-ai-craft-spec.md`。数据口径与屏幕契约仍以 `spec/aggregation.md`、`spec/ui-contract.md` 为准。
> 代码落点：`web/src/components/yunshu/kit/`（台面）、`web/src/components/yunshu/objects/`（器物）、`web/src/styles/{objects,kit,motion}.css`、`web/src/style.css` token。

---

## 0. 为什么要 V3

V3 之前五套方向互相叠加：安静仪器（发丝线）、触感材质（宣纸漆盘，白名单只给 `#/subs`）、空间 Bento、布局系统、去 AI 味工艺，再加未落规范的「手绘 3D 斜面 / 蓝图底纹 / 收藏卡」实验。结果是：两套容器并存、分段控件六种写法、空态四套实现、圆角约 17 种、阴影 48 种；只有订阅票根有艺术动效，且数据一少就消失；提示文案把任意多个对象拼成一句话。V3 用**一套语言、一套组件、一套动效词汇**收口。

---

## 1. 设计语言：三层，各司其职

| 层 | 是什么 | 用在哪 | 规则 |
|---|---|---|---|
| **台面 Desk** | 安静的仪器底座：不透明平涂表面、发丝线分组、单一强调色，数字是排版主角 | 列表、表格、图表、表单、设置 | 台面保持平涂，列表留白速写与账页纸纹见 [V4](UI-SYSTEM-V4.md#11-账页和印版) |
| **器物 Artifact** | 每个模块一个「实物」主角，全部由同一个器物引擎渲染 | 模块首屏 Hero、检视器顶部、空态 | 材质只有纸 / 珐琅 / 瓷；品牌只给色相，明度由主题锁死 |
| **浮层 Overlay** | 抽屉、检视器、弹层、移动端 Dock | 唯一允许毛玻璃的层 | `prefers-reduced-transparency` 回退不透明 |

朱砂只用于「印」（落印、标尺针、今日下划线）；斜纹有方向：`/` = 数据缺口（未知 ≠ 0），`\` = 尚未发生。

## 2. 模块主角器物

| 路由 / 页签 | 主角器物 | 画幅 / 材质 | 有数据时 | 空态（幽灵器物） |
|---|---|---|---|---|
| 总览 | 本月账页 + 日格 | 纸 + 瓷 | 本月支出大数滚动 + 节奏判断；31 格日历：有覆盖实心（深浅=金额）、缺口 `/`、未来 `\`、今日朱砂下划线；**取代覆盖环与缺口长句** | 幽灵账页 + 导入 / 记一笔 |
| 流水 | 小票 | 纸，齿孔边 | 检视器顶部小票，翻面看来源与口径，确认落印「已确认」；待确认是小票叠；移动端左滑确认 / 作废 | 幽灵小票叠 + 导入 |
| 账户 | 卡包 | 横幅 · 珐琅 | 卡组翻卡；信用卡显示额度条与到期 | 幽灵卡包 + 添加账户 |
| 投资 | 持仓凭证 | 竖幅 · 纸 | 按市值排序，翻面看交易记录 | 幽灵凭证 + 新建标的 |
| 周期 · 订阅 | 票根 | 竖幅 · 纸（品牌色相） | **始终显示全部未结束订阅**，按下次扣费排序；30 天窗口在标尺上高亮；周期未知盖章而不是丢弃 | 幽灵票根 + 新建 / 导入识别 |
| 周期 · 分期 | 还款券簿 | 横幅 · 纸 | 每期一张券；提前还款试算时撕下的券数 = 缩短期数 | 默认参数，永不空 |
| 周期 · 目标 | 愿景卡 | 竖幅 · 纸 | 1 个目标也显示舞台 | 幽灵愿景卡 + 新建目标 |
| 规划 · 分类与预算 | 预算信封 | 横幅 · 纸 | 已用填充、超支红线、「今」刻度 | 幽灵信封 + 设预算 |
| Agent | 钥匙卡 | 横幅 · 珐琅 | 翻面看权限范围，吊销落印 | 幽灵钥匙卡 + 创建密钥 |
| 规划 · 现金流 / 规则、设置 | 台面（无器物） | — | 统一 Section / Panel | EmptyState |

器物引擎（`objects/ObjectDeck`）：桌面为 3D 透视扇形（左右各露 3 张），手机为全宽轮播；拖动、滚轮、方向键、日期标尺共享一条 scrub channel，引擎直接写 DOM，落位时才提交 React 选中项；只有主卡是按钮。

## 3. 动效词汇（全站只有这些）

唯一开关：`useMotionMode()`（expressive / subtle / reduced；系统「减弱动态」永远优先）。

| 时刻 | 触发 | 表现 | subtle | reduced | 实现 |
|---|---|---|---|---|---|
| 入场 Enter | 进入路由、区块首次出现、切换页签 | 8px 上浮 + 淡入，40ms 交错，最多 6 段 | 4px | 无 | `styles/motion.css`、`kit/useEnterOnChange` |
| 发牌 Deal | 器物组首次挂载 | 卡从叠中依次落位 ≤ 480ms | 无过冲 | 直接落位 | `objects.css` |
| 翻阅 Scrub | 拖、滚轮、方向键、标尺 | 弹簧跟手、惯性投射 | 缓出 | 直接切换 | `objects/scrub-channel.ts` |
| 翻面 Flip | 点折角、翻面按钮或卡片 | 三维翻面 440ms，保留背页来源与明细 | 180ms | 直接切面 | `objects/FlipCard` |
| 落印 Stamp | 确认、已扣、还款、达成、吊销 | 朱砂印压下 | 无微旋 | 直接出现 | `RubberStamp`（`objects` 以 `Stamp` 导出） |
| 补间 Tween | 数据变化 | 数字滚动；条 / 环 / 日格 / 折线绘制 ≤ 300ms | 缩短 | 直接落位 | `AnimatedAmount` 等 |
| 空闲 Idle | 主角器物静止 ≥ 1.5s | 悬浮 ≤ 3px + 倾角 ≤ 0.6°，周期 7s；光泽约 9s 扫过一次 | 关 | 关 | `objects/useIdleMotion` + `objects.css` |
| 微交互 | 按压、悬停、选中 | 按压缩放（0.97 / 图标 0.92 / 通栏 0.99）90ms，主按钮加涟漪；器物悬停倾斜 ≤ 4°（仅 `pointer: fine`）；SubNav 胶囊、侧栏书签卡弹簧滑动 | 幅度减半 | 关 | `styles/shell.css`、`lib/motion/desk-light.ts` |

**空闲微动硬约束**：每屏只有当前主角器物会动；只动 `translate` / `rotate` / `transform` / `opacity`（纯合成层）；不在视口内、窗口隐藏、指针悬停 / 按下 / 拖动、键盘或滚轮操作时立即暂停（`animation-play-state: paused`，不回弹），交互结束 1.5s 后恢复；列表行、表格、图表、文字永不空闲动。

**禁止**：首屏自动轮播、轮询刷新动画、跑马灯、彩纸、渐变流光文字、打字机 / 乱码文字效果、呼吸光晕、glow 阴影、转圈加载器（用骨架屏）。

### 3.1 光：一盏台灯 + 一束指光（`styles/shell.css`、`lib/motion/desk-light.ts`）

整台只有两个光源，所有「光感」都从这里派生，不在组件里另起光效：

| 光源 | 表现 | 约束 |
|---|---|---|
| 台灯 Lamp | 壳层背景左上方静态环境光（亮色为纸面提亮，暗色为强调色 8%），右上一点强调色余光；玻璃顶栏 / 侧栏透出它形成纵深 | 静态、不呼吸、只铺第一屏高度随页面滚走；`prefers-contrast: more` 关闭 |
| 指光 Pointer | 指针附近 180px（`--light-reach`）内的台面面板描边被同一个光心照亮，相邻面板沿缝隙连成一片；可点卡片 / Hero / 账户卡在指针下方另有 5% 柔光 | 仅 `(hover: hover) and (pointer: fine)`；每帧 ≤ 1 次 rAF，只写面板自身的 `--lx/--ly`（`@property inherits:false`，不波及子树）；不触发布局；悬停弹层、指针离窗、页面隐藏、reduced 档时熄灭；subtle 档只留描边光 |

被照亮的面板：`.ys-spatial-card`、`.ys-spatial-hero`、`.today-split`、`.ys-kpi-strip`、`.ys-account-tile`、侧栏胶囊、顶栏搜索胶囊。面板已占用 `::before` / `::after` 的自动跳过。

### 3.2 节律：层级越远、面积越大，动得越慢

| 层级 | 入场 | 退场 | 曲线 |
|---|---|---|---|
| Tooltip | 120ms | 80ms | 入 `--ease-emphasized` / 出 `--ease-exit` |
| 菜单 / 选择 / 弹层 / 日期 | 170ms | 110ms | 同上，从触发点 `transform-origin` 展开 |
| 对话框（含命令面板、悬浮检视器） | 240ms，6px 上浮 + 缩放 | 150ms | 同上 |
| 抽屉 / 侧边检视器 | 320ms 滑入 | 200ms | 同上 |

时长令牌：`--dur-overlay-{xs,sm,md,lg}`、`--dur-exit-{xs,sm,md,lg}`（subtle 档 md/lg 缩短）。tw-animate-css 的 `animate-in/out` 统一由 `[data-slot]` 覆盖 `--tw-animation-duration` / `--tw-ease`，组件里不再写 `duration-*`。退场 ≈ 入场 × 0.6、用加速曲线离开。

开场顺序：侧栏胶囊（480ms 横移淡入）→ 顶栏（240ms，延迟 40ms）→ 正文区块 40ms 交错 → 移动端 Dock 最后从底部落位。路由切换只重播正文入场，壳层不重播。

### 3.3 区域交互语言（不同区域不共用一种 hover）

| 区域 | 语言 | 选中 / 切换 | 悬停 | 按压（触屏同） |
|---|---|---|---|---|
| 侧栏 | 书签 | 薄荷底色滑到当前条目，设置入口使用相同底色 | 浅底 + 图标右倾 1.5px | 缩放 0.97 |
| 顶栏 | 玻璃 | 路由切换时标题 3px 上浮 + 去模糊换场 | 搜索胶囊提亮描边 | 胶囊 0.985 |
| 台面面板 | 指光 | — | 描边被指光照亮（不位移，保持安静） | — |
| 可点卡片 | 浮起 | — | 上浮 2px + `--shadow-raised` + 柔光 | 回落 + 0.995 |
| 器物 | 倾斜 + 光泽 | 卡组弹簧翻阅 | 倾斜 ≤ 4° | 见 §3 |
| 列表行 | 整行底色 | 当前行用中性底色，勾选用复选框，键盘焦点保留完整轮廓。禁止单侧色条、装饰孔和选中阴影 | 整行底色淡入，不改变尺寸和位置 | 加深 |
| 控件 | 按压 | SubNav 胶囊滑动、开关拇指真弹簧 | 底色 140ms | 缩放 + 主按钮 / 危险按钮涟漪（按下点扩散，键盘从中心） |
| 菜单项 | 高亮 | — | 底色 90ms 淡入 | 加深 |

### 3.4 状态（关键交互必须齐全）

| 状态 | 表现 | 实现 |
|---|---|---|
| 加载 | 整页骨架 `PageSkeleton`（120ms 后才淡入，快加载不闪）；骨架块一道流光；按钮 `aria-busy="true"` 时一道流光扫过、光标 progress、不按禁用变灰 | `kit/PageSkeleton`、`[data-slot="skeleton"]`、`[aria-busy="true"]` |
| 空 | `EmptyState` 图标 → 标题 → 说明 → 操作依次浮现；有器物的模块用幽灵器物 | `.ys-empty`、`GhostDeck` |
| 错误 | 错误提示落下后左右定格一次（≤ 3px，不弹跳）；校验失败的输入框轻推 2px | `.ys-alert-in`、`[aria-invalid="true"]` |
| 成功 | 上浮落定 + 正向色描边环收拢一次，图标先缩后定；重复成功（保存并继续）每次都重播 | `.ys-feedback-success`（以 `key` 重挂载） |
| 焦点 | 2px 焦点环；侧栏 / 分段 / Dock / 列表行的环出现时从 6px 外收拢 | `ys-focus-settle` |
| 禁用 | 半透明 + 去饱和，不响应按压 / 涟漪 / 指光 | `[data-slot="button"]:disabled` |

## 4. Token 刻度（`web/src/style.css`）

| 类别 | 刻度 | 说明 |
|---|---|---|
| 圆角 | **6 / 10 / 14 / 20 / full** | `rounded-sm` 6 · `rounded-md` 10（按钮、输入、分段）· `rounded-lg`/`xl` 14（面板、提示）· `rounded-2xl`+ 20（器物、浮层）；页面层禁止任意值 `rounded-[…]` |
| 阴影 | `--shadow-panel` / `--shadow-raised` / `--shadow-object` / `--shadow-overlay` | 旧名 `--shadow-card`、`-card-hover`、`-model-bevel`、`-sheet` 为别名，P5 删除 |
| 字号 | **11 / 12 / 14 / 16 / 20 / 30**（+ 器物展示数 40） | `text-2xs`（11px，无行高）、`text-xs`、`text-sm`、`text-base`、`text-xl`、`text-3xl`、`text-display`；禁 10 / 13 / 15 / 18px；字重只用 400 / 500 / 600 |
| 动效 | `--dur-press 90` · `--dur-micro 140` · `--dur-panel 200` · `--dur-enter 240` · `--dur-tween 280` · `--dur-deal 480` · `--dur-idle 7s`；`--ease-standard` · `--ease-emphasized` · `--ease-spring-*`（`linear()` 真弹簧） | 旧 `--m-*` 为别名，P5 删除 |
| 颜色 | shadcn 语义色 + `--state-*`（positive / negative / warning / info / neutral 及 `-bg`）+ 材质色（`--paper*`、`--seal-ink*`、`--enamel-*`、`--porcelain*`） | 组件里禁止 hex / rgb / Tailwind 调色板类；图表配色收敛为 `--cat-1..8` + 灰阶 + 强调色（P5） |
| 图标 | lucide，描边 1.75 + 品牌徽记 | 禁止手绘抖动滤镜、Sparkles、emoji |
| 焦点 / 按压 | 一种焦点环（2px ring + offset）、一种按压（缩放 `--press-scale` 0.97 / 图标 0.92 / 通栏 0.99；主按钮加涟漪） | 不用 `translate-y-px`：`translate` 常被用来定位（`-translate-y-1/2`），按压时会跳 |
| 光 / 节律 | `--light-reach` · `--light-edge` · `--light-fill` · `--lamp-*`；`--dur-overlay-*` · `--dur-exit-*` · `--ease-exit` · `--dur-ripple` | 见 §3.1–§3.2，定义在 `styles/shell.css` |

## 5. 组件（每类需求只有一个）

| 职责 | 组件 | 取代 |
|---|---|---|
| 分组 | `Section`（唯一区块标题）、`Panel`（唯一卡片容器，内边距三档 20/16 · 16/12 · 0） | `SpatialCard` 页面级用法、手写 `rounded-xl border bg-card`、`INNER_CARD_RESET` |
| 二级切换 | `SubNav`（顶栏插槽 sm 与页内 md 共用） | `SpatialSegmentedControl`（已转发到 SubNav）、`ToggleGroup segmented`、手写胶囊、下划线 tabs |
| 提示 | `Notice`：一行结论 + ≤ 3 个要点 chip +「+N」+ 可展开详情；tone = info / warning / negative / positive / neutral | 手写横幅、Today 琥珀摘要、成败同色 banner |
| 空态 | `EmptyState`（8 种 variant 语义不变）+ `artifact` → 幽灵器物 `GhostDeck` | `SpatialEmptyState`、两个同名 `ChartEmptyState`、手写虚线框 / 裸 `<p>` |
| 列表文案 | `formatList(items, { max: 3 })` →「A、B、C 等 7 项」 | 所有无上限 `.join("、" / "；" / " · ")` |
| 器物 | `ObjectDeck`、`GhostDeck`、`FlipCard`、`ObjectSurface`、`AmbientGlow`、`useIdleMotion`、`Stamp` | 票根 / 目标舞台 / 卡包各自的叠放与切换实现 |
| 入场 | `styles/motion.css`（路由区块自动入场）、`useEnterOnChange`（页签内容不重挂载时） | App.tsx 手写 WAAPI、`ys-recurring-stage-enter` |
| 加载 | `PageSkeleton`（路由分包 / 账本未就绪）、`Skeleton`（流光由 `shell.css` 驱动） | 单块 `Skeleton h-96` 占位、`animate-pulse` |
| 光 / 涟漪 | `installDeskLight()`（App 挂一次；组件不另写光效与涟漪） | `SpotlightCard`、`RippleSurface` 一类逐组件实现 |

兼容规则：现有 `data-testid` 值一律保留（审计脚本依赖）；改 `ys-*` 类名时同步改断言它们的测试。

## 6. 反文字墙与空态规则

1. 任何「把一组对象说成一句话」的提示都用 `Notice`：结论 ≤ 2 行，要点每条 ≤ 20 字，`[data-notice]` 内单段文字 ≤ 80 字。
2. 来源覆盖：手工记账按业务日建源（`src_manual_<日期>`），UI 必须用 `lib/coverage-summary.ts` 合并为一个逻辑来源且不算滞后；对比期（上月同期）缺口与本月缺口分开表述；本月覆盖率由逐日 state 计算。
3. 区块描述一行；多分句口径说明进「详情」或 tooltip；键位提示进快捷键帮助。
4. 有主角器物的模块，空态必须是幽灵器物（同画幅、同姿态、发牌入场）；任何模块都不得渲染空白框或只剩表头的表格。
5. 主角组件不得因数据少而 `return null`：1 个目标、0 个预计扣费、0 个账户都有对应形态。

## 7. 页面骨架

每个路由首屏自上而下：①（可选）`Notice` 一条 → ② 主角器物 Hero（器物 + 主数）→ ③ `Section` 区块（发丝线分组）→ ④ 检视器 / 抽屉（浮层）。顶栏是唯一 `<h1>`；二级切换只在顶栏插槽（≥ lg）或页内 `SubNav`（< lg）出现一次。

## 8. 门禁

| 检查 | 位置 | 内容 |
|---|---|---|
| hex / visual / frontend-craft 契约 | `tools/gate/contracts/` | 禁 hex、TSX 内渐变 / glow / emoji、转圈加载器、裸 outline-none；P5 新增：禁 `.join("、")` 等无上限拼句、禁 `{false && ` 死分支、禁页面层 `rounded-[` |
| 布局审计 | `web/tools/layout-audit.mjs` | 字号 ≤ 8、面板内边距 ≤ 3、按钮高度 ≤ 4、嵌套卡片 0；P5 新增 `[data-notice]` 段落长度与首屏器物存在性 |
| 移动端 / 可达性 | `mobile-audit.mjs`、`a11y-audit.mjs` | 390 / 360 零横向溢出、触控热区、亮暗双主题 |
| 截图 | `web/tools/shoot-v3.mjs` | Go 预览服务器（种子 / `--empty` 空库）× 亮暗 × 1440 / 390 整页截图，基线在 `docs/shots-v3-baseline/` |
| 壳层光与节律 | `web/tools/shell-motion-audit.mjs`（`--dark`、`--shots <dir>`） | 指光点亮 / 联动 / 熄灭、`--lx` 不继承、指针移动零布局且每次样式重算 < 1.5ms、空闲只剩主角器物动画、涟漪、书签卡落位、标题换场、浮层时长、骨架流光、减弱动态零动画、平板 834 / 手机 390 零溢出且触摸不亮 |

## 9. 迁移状态

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 未提交实验入库为检查点 `7c18bfe`；`feat/ui-system-v3`；78 张基线截图 | 完成 |
| P1 | token 收敛、回滚实验皮肤；器物引擎与 kit；票根改走引擎；SubNav 统一；入场动效；coverage-summary 与 `source_type`；本规范；死代码与未采纳动效原语清理（原计划 P5，提前完成）；动效预览新增「器物与台面」演示 | 完成，待评审（2026-12-17） |
| P1.5 | 壳层「光与节律」：台灯 + 指光、浮层时长阶梯、区域交互语言（侧栏书签卡、顶栏标题换场、墨染行、按压缩放 + 涟漪）、状态词汇（整页骨架、流光、空态递进、错误定格、成功落定、焦点收拢、忙碌按钮）；`shell-motion-audit` | 完成，待评审（2026-12-17） |
| P2 | 总览（账页 + 日格 + Notice）、周期（订阅卡组常驻、幽灵卡组、目标舞台 ≥1、还款券簿） | 待开始 |
| P3 | 账户卡包、流水小票、投资凭证 | 待开始 |
| P4 | 规划（预算信封）、Agent 钥匙卡、设置台面 | 待开始 |
| P5 | 文字墙全站清扫、旧 token 别名删除、门禁新增、文档收口 | 待开始 |
