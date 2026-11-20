# 参考系 03 · shadcn/ui 风格规格（官方令牌，非仿制）

> 来源：官方色板 `https://ui.shadcn.com/r/colors/neutral.json` + 官方 `apps/v4/app/globals.css`（462 行）实抓，2026-11-20。
> 主人 2026-11-20 18:51 指定：**要 shadcn 风格**。本文是照抄规格，不是"参考气质"。
> 与 `02-visual-language.md`（macOS 原生感）的关系：**shadcn 优先**。冲突时以本文为准。

---

## 1. shadcn 的视觉本质（四条，别搞错）

1. **中性灰阶**：整站只有灰（`oklch(x 0 0)`，色度=0）+ 一个 `--primary`（默认是近黑，不是蓝）。
2. **极小圆角**：`--radius: 0.625rem` = **10px**；`sm` 6px、`md` 8px、`lg` 10px、`xl` 14px。
3. **边框是一等公民**：所有分组靠 `--border`（`oklch(0.922 0 0)` ≈ `#EBEBEB`）1px 描边，**几乎不用阴影**（阴影只用于 popover/dialog）。
4. **密度高、留白均匀**：间距是 0.25rem（4px）的倍数，组件内边距常见 12/16/24；正文 `text-sm`（14px），辅助 `text-xs`（12px）。

**反直觉但关键**：shadcn 的主色是黑（`primary: oklch(0.205 0 0)`），**蓝只是 ring/focus 与图表可选色**。上一版我把蓝当主色大面积用，方向就错了。

---

## 2. 令牌表（直接抄，无需换算）

### 亮色

| token | 值 | 用途 |
|---|---|---|
| `--background` | `oklch(1 0 0)` = `#FFFFFF` | 页面底 |
| `--foreground` | `oklch(0.145 0 0)` = `#252525` | 主文字 |
| `--card` | `#FFFFFF` | 卡片底 |
| `--muted` | `oklch(0.97 0 0)` = `#F6F6F6` | 次级底、hover |
| `--muted-foreground` | `oklch(0.556 0 0)` = `#8D8D8D` | 辅助文字 |
| `--border` | `oklch(0.922 0 0)` = `#EBEBEB` | 所有描边 |
| `--ring` | `oklch(0.708 0 0)` = `#B3B3B3` | focus ring |
| `--primary` | `oklch(0.205 0 0)` = `#333333` | **主按钮/强调（黑）** |
| `--primary-foreground` | `oklch(0.985 0 0)` = `#FAFAFA` | 主按钮文字 |
| `--secondary` | `oklch(0.97 0 0)` = `#F6F6F6` | 次按钮 |
| `--destructive` | `oklch(0.577 0.245 27.325)` ≈ `#E7000B` | 危险/异常 |

### 暗色

| token | 值 |
|---|---|
| `--background` | `oklch(0.145 0 0)` = `#252525` |
| `--foreground` | `oklch(0.985 0 0)` = `#FAFAFA` |
| `--muted` | `oklch(0.269 0 0)` = `#444444` |
| `--muted-foreground` | `oklch(0.708 0 0)` = `#B3B3B3` |
| `--border` | `oklch(1 0 0 / 10%)` = 白 10% |
| `--primary` | `oklch(0.922 0 0)` = `#EBEBEB`（**暗色下主色变白**） |

### 图表色（monochrome 序列，shadcn 官方 chart-1~5）

| token | 值 | 层级 |
|---|---|---|
| `chart-1` | `oklch(0.87 0 0)` = `#DFDFDF` | 最浅 |
| `chart-2` | `oklch(0.556 0 0)` = `#8D8D8D` | |
| `chart-3` | `oklch(0.439 0 0)` = `#6F6F6F` | |
| `chart-4` | `oklch(0.371 0 0)` = `#5D5D5D` | |
| `chart-5` | `oklch(0.269 0 0)` = `#444444` | 最深 |

**关键决定**：图表**默认全灰阶**（chart-1~5 是明度梯度，不是彩色）。需要"强调一项目"时才用 `--primary`（黑）或 `--destructive`（红）。这正好符合我们「拒绝平淡同色柱」的需求——靠**明度梯度 + 徽章 + 差值**表达胜负，而不是靠彩虹色。

---

## 3. 排版

| 用途 | 类名 | 值 |
|---|---|---|
| 页面标题 | `text-2xl font-semibold` | 24px / 600 / -0.02em |
| 区块标题 | `text-base font-medium` | 16px / 500 |
| 正文 | `text-sm` | 14px / 1.5 |
| 辅助/标签 | `text-xs` | 12px / 1.5 |
| 大数字（本应用特有） | `text-5xl font-semibold tabular-nums` | 48px / 600 |
| 数字一律 | `tabular-nums` + 右对齐 | |

**字重只有三档**：400 / 500 / 600。不用 700（shadcn 不用粗黑）。

---

## 4. 组件规格（照抄）

| 组件 | 规格 |
|---|---|
| **Button（default）** | 高 36px，px 16，圆角 `md`(8px)，`bg-primary text-primary-foreground`，`text-sm font-medium`，hover `opacity-90` |
| **Button（outline）** | 同上但 `bg-background border border-input`，hover `bg-muted` |
| **Button（ghost）** | 无底无边框，hover `bg-muted` |
| **Card** | `bg-card border border-border rounded-lg`，**无阴影**，内边距 24（`p-6`） |
| **Card 头** | 标题 `text-base font-medium` + 描述 `text-sm text-muted-foreground`，底部 `border-b` 可选 |
| **Input** | 高 36px，圆角 `md`，`border-input`，focus 出 `ring-2 ring-ring` |
| **Badge** | 高 22px，px 8，圆角 `full`，`text-xs font-medium`，变体：default(黑)/secondary(灰)/outline(边框)/destructive(红) |
| **Table** | 表头 `text-xs text-muted-foreground font-medium`，行 `border-b border-border`，行高 44（`h-11`），单元格 px 12 |
| **Tabs** | 底部 1px 指示条（`bg-foreground`），选中 `text-foreground`，未选 `text-muted-foreground` |
| **Separator** | 1px `bg-border` |
| **Progress** | 高 8px，圆角 full，轨道 `bg-muted`，条 `bg-primary` |
| **Sidebar（本应用需要）** | 宽 240px，`bg-background border-r border-border`，项高 36，圆角 `md`，选中 `bg-muted text-foreground`（**不是蓝**） |
| **Dialog / Popover** | 圆角 `lg/xl`，`shadow-lg`（**唯一允许用阴影的地方**），overlay `bg-black/50` |
| **Tooltip** | `bg-primary text-primary-foreground text-xs rounded-md px-2 py-1` |

---

## 5. 间距与网格

- 基础单位 **4px**；常用 8 / 12 / 16 / 24 / 32 / 48。
- 页面容器：`max-w-[1200px] mx-auto px-6`（内容不无限拉伸）。
- 卡片间距 `gap-4`（16）或 `gap-6`（24）；卡片内 `p-6`。
- 段落内 `space-y-2`（8）；表单 `space-y-4`（16）。

---

## 6. 本项目怎么用（把 shadcn 套到账本上）

| 我们的元素 | shadcn 对应 |
|---|---|
| 主数字 ¥1,197.50 | `text-5xl font-semibold tabular-nums`，**黑色**，不用蓝 |
| 「不可比」徽章 | `Badge variant="outline"` + `text-muted-foreground` |
| 「待确认」徽章 | `Badge variant="destructive"`（唯一红色使用处） |
| 日支出柱 | `chart-5`（最深）实心；未来日用 `chart-1` 虚框；累计线 `chart-3` |
| 周对比条 | 已结 `chart-5`／进行中 `chart-2`／无记录 outline |
| 分类构成条 | `chart-3`，选中项 `chart-5` |
| 主 CTA（核对） | `Button` default（**黑底白字**） |
| 次操作（导出/刷新） | `Button variant="ghost" size="icon"` |
| 侧栏 | 240px，选中 `bg-muted` |
| 表格 | 行高 44，`text-sm`，金额 `tabular-nums text-right` |

---

## 7. 禁止清单（shadcn 没有的东西，别加）

- ❌ 渐变、玻璃拟态、发光
- ❌ 大圆角（>14px 除了 badge 的 full）
- ❌ 彩色图标、彩色卡片背景
- ❌ 卡片阴影（除 dialog/popover）
- ❌ 粗黑体（>600）
- ❌ 蓝色大按钮（shadcn 主按钮是黑）
- ❌ 斑马纹表格
- ❌ emoji

---

## 8. 与「macOS 原生感」的取舍

shadcn 是 Web 审美，macOS 是原生审美。本项目**跑在桌面窗口里**，所以：

- **窗口外框**（交通灯、圆角、标题栏）保留 macOS 做法 → 像原生 App
- **窗口内**全部用 shadcn 令牌与组件 → 内容区像现代 Web 应用

这个组合是刻意的：外框让它是"Mac 上的应用"，内部让它是"现代、克制、密度高的界面"。
