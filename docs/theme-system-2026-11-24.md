# 云枢主题与外观系统重构报告（2026-11-24）

- **任务**：`T-yunshu-v63-t1-theme`
- **依据规范**：`spec/UI-BEAUTY-V1.md`、`docs/a11y-tokens-2026-11-24.md`
- **隔离范围**：仅改动 `web/index.html`、`web/src/lib/theme.tsx`、`web/src/style.css`、`web/src/App.tsx`（顶栏外观控制中心与壳层过渡/密度挂载）、`docs/shots-v53a/`（10 张 CDP 实拍截图）与本报告；未触碰并行任务的 `Settings.tsx`、`PolicySection.tsx`、`chart-theme.ts` 及后端文件。

---

## 一、五项改造与关键设计判断

| 改造项 | 实现要点 | 关键设计判断（含对原需求的主动优化） |
|---|---|---|
| **1. 消灭 FOUC 首屏白闪** | 在 `web/index.html` `<head>` 最前插入 `<meta name="color-scheme" content="light dark">`、同步内联 `<script>`（读取 `yunshu.theme` / `prefers-color-scheme`、`yunshu.accent`、`yunshu.density`，立即写 `html.dark`、`colorScheme`、`data-accent`、`--accent-user`、`data-density` 与 `data-theme-boot="1"`）及关键首屏 `<style>`（匹配 `oklch(0.145 0 0)`）。 | 不只预置深浅色，还一并同步预置 `accent` 与 `density`，避免强调色回闪和紧凑模式布局偏移（CLS）；通过 `data-theme-boot="1"` 屏蔽首次落屏过渡、首帧 `requestAnimationFrame` 后解除，杜绝冷启动白向黑渐变闪烁。 |
| **2. 平滑主题过渡** | `style.css` 对 `html`、`body` 添加 `transition: background-color 160ms ease, color 160ms ease`，对顶层三处壳层表面（`.yunshu-shell`、`.yunshu-sidebar`、`.yunshu-topbar`）添加 `160ms ease` 色彩/边框过渡；零通配 `*` 过渡，完全不干扰 Recharts/ECharts 图表动画。 | `ThemeProvider` 改用 `useLayoutEffect` + setter 内即时写 DOM，修复原先 `useEffect` 晚于 `useChartTheme()` 渲染导致的图表主题滞后一帧问题；`@media (prefers-reduced-motion: reduce)` 实测将 `html` 过渡压缩至 `0.01ms`（`1e-05s`），`@media (prefers-reduced-transparency: reduce)` 将外观浮层与 HUD 提示回退为不透明 `var(--popover)`。 |
| **3. `⌘⇧L` 快捷键 + 轻量 HUD 提示** | 全局监听 `Meta/Ctrl + Shift + L` 循环切换 `light → dark → system`；切换后即时在顶部居中展示轻量胶囊 HUD（`role="status"`、`aria-live="polite"`），停留 `2000ms` 后 `150ms` 淡出并清空；聚焦 `input` / `textarea` / `select` / `contenteditable` / `[role="textbox"]` 时静默忽略。 | 将持久化 `aria-live="polite"` 容器常驻挂载于 DOM（而非随提示动态创建），确保屏幕阅读器可靠播报；同时将顶栏原先 3 枚分散的深浅色图标收拢为 1 枚 macOS 风格「外观控制中心」触发器（带实时强调色状态点），为 1100px 窄屏顶栏腾出空间，并在浮层内提供主题模式、强调色、界面密度、`⌘⇧L` 提示与「恢复默认」全套键盘可达控制（`←/→` 漫游、`Esc` 关闭并精确回收焦点）。 |
| **4. 5 预设强调色 + 双模式 WCAG AA 校准** | 在 `style.css` 定义 5 组浅/深成对语义令牌 `--accent-preset-{blue,cyan,green,amber,purple}` 与 `--accent-user-fg`，`theme.tsx` 写入 `data-accent` + `document.documentElement.style.setProperty("--accent-user", "var(--accent-preset-<id>)")`，`--primary`、`--primary-foreground`、`--ring`、`--sidebar-primary`、`--sidebar-ring`、`--series-4`（`--series-accent`）统一引用 `var(--accent-user, ...)`，持久化至 `localStorage['yunshu.accent']`。 | **主动推翻「JS 直接写原始 Hex」方案**：实测原始 `#8B5CF6` 在深色卡片 `#171717` 仅 `4.23:1`（muted 仅 `3.57:1`），`#0A84FF` 在深色 muted 仅 `4.15:1`；在浅色主按钮白字下 `#0A84FF`/`#0EA5E9`/`#22C55E`/`#F59E0B` 更是只有 `3.65 / 2.77 / 2.28 / 2.15:1`，且 JS/内联 Hex 会触发 `a11y-audit.mjs` 硬编码色门禁。改用浅/深双校准 CSS 令牌后，5 色在浅/深所有表面与按钮前景色全部 ≥ `4.56:1`，且静态与 DOM 硬编码色均为 `0`。同时在 `parseAccent` 中兼容别名（`indigo→purple`、`teal→green`、`orange→amber`），与并行设置的选项双向互通。 |
| **5. 界面密度两档（`comfortable` / `compact`）** | 定义 `--density-pad`（`24px→16px`）、`--density-gap`（`16px→12px`）、`--density-row-min-h`（`44px→36px`）、`--density-leading`（`1.5→1.375`）、`--density-main-pad`（`24px→16px`），由 `html[data-density="compact"]` 驱动卡片内边距、区块间距、表格行距与设置行距，持久化至 `localStorage['yunshu.density']`。 | 严格守住 `UI-BEAUTY-V1.md` §F.9 交互热区下限：紧凑模式下行高最低保持 `36px`（`2.25rem`），既明显提升首屏信息密度，又不牺牲触控与可读性，且无需修改任意业务页面文件即可跨全站 8 页生效。 |

---

## 二、FOUC 实测前后对比（真实 Headless Chrome CDP）

测试方式：同源预置 `localStorage['yunshu.theme'] = 'dark'`，模拟系统为 `prefers-color-scheme: light`（验证用户偏好优先且不闪白），将主 JS Bundle 延迟 `450ms` 以确定性捕获 React 水合前的真实首帧（`140ms` 处拍屏并读取计算样式）：

| 指标 | 修复前（`theme-fouc-before.png`） | 修复后（`theme-fouc-after.png`） |
|---|---|---|
| `html.classList.contains('dark')` | `false` | `true` |
| `html.style.colorScheme` | `""` | `"dark"` |
| `data-accent` / `data-density` | `undefined` / `undefined` | `"blue"` / `"comfortable"` |
| `getComputedStyle(html).backgroundColor` | `rgba(0, 0, 0, 0)`（浏览器绘制纯白底） | `oklch(0.145 0 0)`（精确 `#0A0A0A` 深色画布） |
| `#root` 子节点数（首帧时点） | `0`（React 尚未水合） | `0`（React 尚未水合，但首帧已无白闪） |
| 实拍首帧视觉结果 | 整屏 `#FFFFFF` 纯白闪烁 | 整屏 `#0A0A0A` 稳定深色，零白闪 |

---

## 三、过渡参数、快捷键与交互实测

- **过渡参数**：`html` 与 `body` 实测 `transitionProperty: "background-color, color"`、`transitionDuration: "0.16s, 0.16s"`；首帧后 `data-theme-boot` 已清除（`null`）；`prefers-reduced-motion: reduce` 下实测 `transitionDuration: "1e-05s"`（`0.01ms`，PASS）。
- **`⌘⇧L` 循环与提示**：
  - `light → dark`：按键后 `204ms` 内渲染 `[data-testid="theme-toast"]`，内容「`已切换到深色` `⌘⇧L`」，所在容器 `aria-live="polite"`，`localStorage['yunshu.theme'] === "dark"`；`2350ms` 后自动淡出并卸载（`toastDismissedAfter2s: true`）。
  - `dark → system`：提示「`已切换到跟随系统（当前浅色）` `⌘⇧L`」。
  - `system → light`：提示「`已切换到浅色` `⌘⇧L`」。
- **输入框防抢占**：打开 `⌘K` 全局搜索并确认焦点位于 `<input>`（`focusedTag: "INPUT"`），派发 `⌘⇧L` 后 `yunshu.theme` 保持 `"light"` 不变（`ignored: true`）。
- **外观浮层键盘回收**：打开 `[data-testid="appearance-popover"]` 后按 `Escape`，焦点精确回到 `[data-testid="appearance-trigger"]`（`popoverEscFocusReturned: true`）。

---

## 四、5 强调色对比度实测表（Chrome 实际渲染像素 WCAG 2.1）

所有色值均经 headless Chrome `getComputedStyle` + `canvas` sRGB 采样计算，并同步校验 `--primary === --ring === --series-4 === --accent-user`（全部 `syncOk: true`）以及 `aria-checked="true"` 与中文 `aria-label`：

### 1. 深色模式（目标：相对背景 ≥ 4.5:1，按钮文字 `--accent-user-fg: #0A0A0A`）

| 预设 | `aria-label` | 原始参考色（深色问题） | 深色校准值 | vs Canvas (`#0A0A0A`) | vs Card (`#171717`) | vs Subtle (`#1C1D20`) | vs Muted (`#262626`) | vs 按钮文字 (`#0A0A0A`) | 结论 |
|---|---|---|---|---|---|---|---|---|---|
| `blue`（默认） | 强调色：系统蓝 | `#0A84FF`（muted 仅 4.15:1） | `#409CFF` | **6.99:1** | **6.33:1** | **5.95:1** | **5.35:1** | **6.99:1** | PASS |
| `cyan` | 强调色：青 | `#0EA5E9` | `#38BDF8` | **9.24:1** | **8.37:1** | **7.87:1** | **7.06:1** | **9.24:1** | PASS |
| `green` | 强调色：绿 | `#22C55E` | `#4ADE80` | **11.36:1** | **10.29:1** | **9.67:1** | **8.68:1** | **11.36:1** | PASS |
| `amber` | 强调色：橙 | `#F59E0B` | `#FBBF24` | **11.86:1** | **10.74:1** | **10.10:1** | **9.07:1** | **11.86:1** | PASS |
| `purple` | 强调色：紫 | `#8B5CF6`（card 仅 4.23:1） | `#A78BFA` | **7.27:1** | **6.59:1** | **6.19:1** | **5.56:1** | **7.27:1** | PASS |

### 2. 浅色模式（按钮文字 `--accent-user-fg: #FFFFFF`，全部同步达 WCAG AA ≥ 4.5:1）

| 预设 | `aria-label` | 浅色校准值 | vs Canvas (`#FFFFFF`) | vs Subtle (`#FAFAFA`) | vs Muted (`#F5F5F5`) | vs 按钮文字 (`#FFFFFF`) | 结论 |
|---|---|---|---|---|---|---|---|
| `blue`（默认） | 强调色：系统蓝 | `#006CE0` | **4.97:1** | **4.77:1** | **4.56:1** | **4.97:1** | PASS |
| `cyan` | 强调色：青 | `#0369A1` | **5.93:1** | **5.68:1** | **5.44:1** | **5.93:1** | PASS |
| `green` | 强调色：绿 | `#15803D` | **5.02:1** | **4.81:1** | **4.60:1** | **5.02:1** | PASS |
| `amber` | 强调色：橙 | `#B45309` | **5.02:1** | **4.81:1** | **4.61:1** | **5.02:1** | PASS |
| `purple` | 强调色：紫 | `#7C3AED` | **5.70:1** | **5.46:1** | **5.23:1** | **5.70:1** | PASS |

---

## 五、密度档位规格与三页实测（Today / Ledger / Settings）

| Token | 舒适（`comfortable`） | 紧凑（`compact`） | 说明 |
|---|---|---|---|
| `--density-pad` | `1.5rem`（24px） | `1rem`（16px） | 卡片内边距 `p-6 → p-4`、Today 双栏内距 |
| `--density-gap` | `1rem`（16px） | `0.75rem`（12px） | 区块与网格间距 `gap-4 → gap-3` |
| `--density-row-min-h` | `2.75rem`（44px） | `2.25rem`（36px） | 列表行最小高度（守住 ≥ 36px 热区底线） |
| `--density-leading` | `1.5` | `1.375` | 正文行高略微收紧 |
| `--density-main-pad` | `1.5rem`（24px） | `1rem`（16px） | 主工作区外边距 |

三页实测（含 `1440×900` 与 `1100×820` 双视口溢出检测及卡片重叠检测）：

| 页面 | 舒适高度 (`scrollHeight`) | 紧凑高度 (`scrollHeight`) | 卡片内边距变化 | `1440px` 溢出 | `1100px` 溢出 | 卡片重叠数 | 持久化刷新恢复 |
|---|---|---|---|---|---|---|---|
| **Today** | `1117px` | `1031px`（−86px） | 双栏内距 `24px → 16px` | `0` | `0` | `0` | PASS |
| **Ledger** | `3719px` | `3595px`（−124px） | `24px → 16px`（7 张卡） | `0` | `0` | `0` | PASS |
| **Settings** | `1061px` | `1021px`（−40px） | 行距 `16px → 12px` | `0` | `0` | `0` | PASS |

---

## 六、自动化门禁实跑输出

- `bun run typecheck && bun run build:web >/tmp/t1.log 2>&1 && echo BUILD_OK` → `BUILD_OK`
- `grep -qE 'prefers-color-scheme|localStorage' index.html && echo FOUC_GUARD` → `FOUC_GUARD`
- `node tools/a11y-audit.mjs`（浅色）→ `ALL_8_ROUTES_PASS`（`staticColors=0`, `skipLink=PASS`, `focusRing=PASS`, `reducedMotion=PASS`）
- `node tools/a11y-audit.mjs --dark`（深色）→ `ALL_8_ROUTES_PASS`（`staticColors=0`, `skipLink=PASS`, `focusRing=PASS`, `reducedMotion=PASS`）
- `test $(ls docs/shots-v53a/*.png 2>/dev/null|wc -l) -ge 8 && echo SHOTS_8` → `SHOTS_8`（实产 10 张）

---

## 七、实拍截图清单（`docs/shots-v53a/`，共 10 张）

1. `theme-fouc-before.png` — 修复前深色偏好冷启动首帧（纯白闪烁实证）
2. `theme-fouc-after.png` — 修复后深色偏好冷启动首帧（`#0A0A0A` 深色画布，零白闪）
3. `theme-light.png` — Today 浅色模式（含顶栏外观触发器与实时强调色点）
4. `theme-dark.png` — Today 深色模式
5. `theme-accent-blue.png` — 浅色模式 + 顶栏外观控制中心展开（系统蓝选中）
6. `theme-accent-purple.png` — 深色模式 + 顶栏外观控制中心展开（紫 `#A78BFA` 选中，品牌徽章/覆盖环/浮层控件联动）
7. `theme-density-comfortable.png` — Ledger 舒适密度（卡片 `24px`、间距 `16px`）
8. `theme-density-compact.png` — Ledger 紧凑密度（卡片 `16px`、间距 `12px`，首屏完整露出近 30 天柱图坐标轴与 4 个商户）
9. `theme-density-compact-settings.png` — Settings 紧凑密度（与并行设置重构协同、无溢出无重叠）
10. `theme-switch-toast.png` — 按下 `⌘⇧L` 切换至深色后的顶部 HUD 提示「`已切换到深色` `⌘⇧L`」

---

## 八、已知局限与最弱一环

1. **JS 采样图表的强调色实时热更新滞后**：`web/src/lib/chart-theme.ts` 不在本轮修改范围内，其 `useChartTheme()` 目前仅以 `[resolved]` 为 `useMemo` 依赖；因此纯 CSS 变量驱动的控件与图表（按钮、焦点环、滑块、品牌徽章、Today 覆盖环/折线、顶栏状态点）在切换强调色时**瞬时生效**，而 ECharts / Recharts 中经由 JS 缓存 `t.accent` 的画布图表要待深浅色切换或路由重挂载后才重采样（后续在 `chart-theme.ts` 补上 `accent` 依赖即可 1 行收口）。
2. **与并行设置页色板枚举的完全收敛**：并行任务在 `PolicySection.tsx` 中维护了一份独立强调色列表（`blue / indigo / teal / amber / graphite`），本轮已通过 `theme.tsx` 的 `parseAccent` 别名映射保证双向兼容不报错，但「青 / 石墨」两项命名需在两路合并后统一改为直接消费 `theme.tsx` 导出的 `ACCENT_PRESETS`。
