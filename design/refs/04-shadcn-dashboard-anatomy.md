# 参考系 04 · shadcn 官方 dashboard-01 结构实录（照抄用）

> 来源：官方 registry 实拉 `https://ui.shadcn.com/r/styles/new-york/dashboard-01.json`（2026-11-20，76KB / 11 文件）
> 这不是截图猜的，是官方源码结构。抄结构、抄类名、抄层级，不要抄"感觉"。

---

## 1. 页面骨架（page.tsx 原文结构）

```
SidebarProvider
├── AppSidebar variant="inset"        ← 侧栏用 inset 变体（有内缩圆角）
└── SidebarInset
    ├── SiteHeader
    └── div.flex.flex-1.flex-col
        └── div.@container/main
            └── div.flex.flex-col.gap-4.py-4.md:gap-6.md:py-6
                ├── SectionCards        ← KPI 卡片组
                ├── div.px-4.lg:px-6
                │   └── ChartAreaInteractive   ← 交互式面积图
                └── DataTable           ← 数据表
```

抄的三条：
1. **纵向只有一个主轴**：KPI → 图 → 表，从上到下，不做左右分栏（官方 dashboard 也不分栏）
2. 间距用 `gap-4 → md:gap-6`、`py-4 → md:py-6`（16 → 24）
3. 容器查询 `@container/main`，卡片网格按主区宽度断点（不是按视口）

---

## 2. KPI 卡片（section-cards.tsx 原文要点）

**容器**：`grid grid-cols-1 @xl/main:grid-cols-2 @5xl/main:grid-cols-4 gap-4 px-4 lg:px-6`
→ 1/2/4 列随宽度变；每卡 `bg-gradient-to-t from-primary/5 to-card`（**极淡的自上而下渐变，这是 shadcn 官方 dashboard 的签名细节**），`shadow-xs`

**单卡结构**：
```
Card
├── CardHeader.relative
│   ├── CardDescription              ← 标签，text-sm text-muted-foreground
│   ├── CardTitle                    ← text-2xl font-semibold tabular-nums（@[250px]:text-3xl）
│   └── div.absolute.right-4.top-4
│       └── Badge variant=outline  ← 趋势：图标 + 百分比，rounded-lg text-xs
└── CardFooter.flex-col.items-start.gap-1.text-sm
    ├── div.flex.gap-2.font-medium   ← 一句结论 + TrendingUpIcon
    └── div.text-muted-foreground    ← 一句补充说明
```

**这就是「不丑」的秘密**：每张卡都有 **label → 大数字 → 趋势徽章 → 一句结论 → 一句注脚** 五层，且趋势徽章浮在右上角不占布局。

---

## 3. 图表（chart-area-interactive.tsx）

- 用 Recharts 的面积图，卡片包裹（`Card` + `CardHeader` + `CardContent`）
- 顶部有 `Tabs`（90 天 / 30 天 / 7 天）+ `Select` 切换指标
- 面积图双系列（desktop / mobile），带 `ChartTooltip`、`ChartLegend`
- 颜色通过 `--chart-1` ~ `--chart-5` CSS 变量

---

## 4. 数据表（data-table.tsx）

- TanStack Table + 拖拽排序 + 复选框选择
- 表头 `text-xs text-muted-foreground`，行 `border-b`，拖拽把手在最左
- 表上方有筛选/列显示菜单（`DropdownMenu`）

---

## 5. 顶栏（site-header.tsx）

- 左：面包屑/SidebarTrigger；右：搜索、操作按钮（ghost icon 按钮）
- 高约 56px，底部 `border-b`

---

## 6. 官方图表实现要点（chart-area-interactive.tsx 实读）

```tsx
<Card>
  <CardHeader>            // 标题 + 描述 + 右上角 ToggleGroup(90d/30d/7d) + Select(指标)
  <CardContent>
    <ChartContainer config={chartConfig} className="aspect-auto h-[250px] w-full">
      <AreaChart data={chartData}>
        <defs>            // 每个系列一个 linearGradient，从 var(--color-X) 0.8 到 0.1
        <CartesianGrid vertical={false} />        // ★ 只画水平网格线
        <XAxis dataKey="date" tickLine={false} axisLine={false}
               tickMargin={8} minTickGap={32}
               tickFormatter={...}                 // 日期格式化
        <ChartTooltip cursor={false} content={<ChartTooltipContent indicator="dot" />} />
        <Area dataKey="mobile" type="natural" fill="url(#fillMobile)"
              stroke="var(--color-mobile)" stackId="a" />
        <Area dataKey="desktop" type="natural" fill="url(#fillDesktop)"
              stroke="var(--color-desktop)" stackId="a" />
      </AreaChart>
    </ChartContainer>
```

**抄这五条**：
1. **`CartesianGrid vertical={false}`** —— 只画水平线（跟我 02 图表语法一致，互相印证）
2. **`tickLine={false} axisLine={false}`** —— 去掉轴线与刻度线，只留文字
3. **面积用渐变**（系列色 0.8 → 0.1 透明）—— 这是 shadcn 图表的签名，不是纯色填充
4. 图表高度固定 `h-[250px]`，宽 `w-full`，`aspect-auto`
5. 交互控件放**卡片右上角**（ToggleGroup 切时间范围 + Select 切指标），不放在图表下方

---

## 7. 直接把官方结构映射到云枢（施工映射表）

| 官方 dashboard-01 | 云枢「今日」页 |
|---|---|
| SectionCards（4 张小 KPI 卡） | 本月已确认支出 / 待确认笔数 / 已确认笔数 / 来源覆盖 —— 4 张小卡 |
| CardTitle text-2xl~3xl tabular-nums | 主数字 ¥1,197.50（**不是 56px 而是 30-36px**，shadcn 不做巨字） |
| Badge 浮右上角 + 趋势图标 | 「不可比」outline 徽章 / 「+14.6%」在真有时才出现 |
| CardFooter 一句结论 + 一句注脚 | 「上月无记录，暂不可比」+「现金制 · 已确认」 |
| ChartAreaInteractive（面积图） | 日支出面积图（或柱+面积），右上角 ToggleGroup 切「本月/上月/近 90 天」 |
| DataTable | 最近入账表（日期/商户/分类/金额，行高 44，border-b） |
| SiteHeader | 顶栏：今日 / 刷新 / 搜索 ⌘K |

**最关键的一条**：shadcn 的 dashboard 是**从上到下单列流**（KPI 行 → 图 → 表），不是左右分栏。上一版我做左右分栏 + 右侧证据栏，那是 macOS 原生思路，不是 shadcn。
