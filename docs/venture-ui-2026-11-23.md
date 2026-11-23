# 事业损益前端 V2 实现说明（2026-11-23）

> 任务：`T-yunshu-v44-venture-fe` · 依据：`spec/venture-pnl.md`、`design/tokens-v18.md`

## 1. 前后端解耦与数据层策略

检查 `web/src/mygo.ts` 后确认后端 `Venture` 绑定尚未合入，且本轮范围排除改动 `web/src/mygo.ts`。为此我们在 `web/src/lib/ventures.ts` 建立本地领域类型、P&L 纯计算函数与响应式会话状态层（`useSyncExternalStore`）：

- **字段 1:1 对齐 `spec/venture-pnl.md` §2–§3**：`venture_id`、`kind`、`status`、`revenue_target_minor`、`link_id`、`subject_kind`、`subject_id`、`role`、`share_bp`、`attribution` 等键名保持与后端预期契约一致。
- **跨三页实时联动**：在「事业」「账本」「订阅」三页共享同一本地 Store，且预置演示关联直接绑定到演示账本中的真实条目/订阅（如 `B站大会员` `led_demo_0452`、`Adobe` `led_demo_0457`、`JetBrains` `led_demo_0448`、`Notion` `led_demo_0455`、`百度网盘`、`Vercel`、`Cloudflare`、`GitHub Copilot`）。
- **后续接入真实 Go 绑定**：只需将 `useVentures` 与 `ventureActions` 内部替换为 `mygo.ts` 的 `Venture.*` 调用，并关闭 `isMock` 演示横幅即可，无需改写页面或抽屉组件。

## 2. 页面与组件结构

| 文件 | 职责 |
|---|---|
| `web/src/App.tsx` | 侧栏「规划」组在「目标」之后新增「事业」入口，挂载 `#/ventures` 懒加载路由 |
| `web/src/pages/Ventures.tsx` | 事业总览页：演示数据声明条、顶部汇总条（合计净收益 + N 已回本 / M 投入期）、事业损益卡片网格、空态与新建事业对话框 |
| `web/src/components/yunshu/VentureDetailSheet.tsx` | 复用 `ChartDetailSheet` 实现事业详情抽屉（四区 + 月报预览 + 挂载/改比例/取消挂载 + 状态切换） |
| `web/src/components/yunshu/charts/VenturePnlChart.tsx` | Recharts 双色月度损益柱状图：收入向上（`--state-positive`）、成本向下（`--state-negative`）、对称 Y 轴使零轴居中 |
| `web/src/components/yunshu/VentureAttributionControl.tsx` | 账本行详情抽屉内的「归属事业」编辑区块 + 订阅卡片/清单的「事业名 · X%」标签与三态分摊编辑器 |
| `web/src/components/yunshu/ChartDetailSheet.tsx` | 仅向后兼容地扩展可选 `className` 属性（默认保持 `sm:max-w-md`），让事业详情抽屉可使用 `sm:max-w-xl` |
| `web/src/components/yunshu/EntriesTable.tsx` | 行详情接入 `EntryVentureSection`，行内商户旁透出 `VentureEntryTags` |
| `web/src/pages/Subs.tsx` | 生命周期清单、提醒列表与 `SubDetail` 接入 `VentureSubscriptionTags` 与 `SubscriptionVentureSection` |

## 3. 详情抽屉四区设计

复用 `ChartDetailSheet`，避免另造抽屉组件：

1. **顶部大数字**：累计净收益（正绿负红 + 涨跌图标，不单靠颜色）、累计收入/成本、回本进度条与诚实文案、预计回本日期（近 3 月均净收益 ≤ 0 时诚实写「暂无法推算」），以及本月单位经济（支持手动补录产出数）。
2. **月度损益柱状图**：按月展示收入（正轴，绿）与成本（负轴，红），通过对称上下限让 `y = 0` 轴严格居中；悬停提示列出月度收支、净收益与产出单期成本状态。
3. **成本构成**：订阅 / 设备摊销 / 一次性 三项各自的折算金额、占比与进度条，并附收入来源分布标签（创作激励 / 充电与赞赏 / 商单等）。
4. **关联清单**：逐行列出挂载的订阅、账目与资产摊销，强制显示 `share_bp` 百分比与「按 X% 计入事业成本/收入」，支持行内改比例与取消挂载；底栏提供「挂一笔账到事业」「月报预览」与状态切换。

## 4. 诚实性约束核对

1. **显式 `share_bp`，不静默 100%**：关联清单每行均显示「名称 · X% 计入（按 X% 计入事业成本/收入）」；即使 100% 也明确写出 `按 100% 计入`；新增/编辑归属强制校验同一标的跨事业 `Σ share_bp ≤ 10000`（如演示中「百度网盘」50% 归视频创作 + 20% 归技术专栏 = 70% ≤ 100%）。
2. **产出数缺失不估算**：未填写产出数的事业（如演示中的「独立开发工具」「技术专栏连载」）明确展示「未记录产出数，无法计算单期成本」。
3. **投入期理性表达**：回本进度 `< 100%` 时显示「还在投入期，已回收 X%」，如实展示负净收益，不粉饰也不制造焦虑。
4. **演示数据显式标记**：`Ventures.tsx` 顶部固定呈现「演示数据 · 后端 Venture 绑定待接入」状态条（不依赖 `workspace.dataset`），详情证据区与反向归属区同样标明演示态；并支持一键「预览空态」校验空态引导文案。
5. **零硬编码颜色**：全部颜色走 `style.css` 与 `design/tokens-v18.md` 的语义变量（`text-positive`、`text-negative`、`--state-positive`、`--state-negative`、`--series-1/2/3`、`--series-accent` 等）。

## 5. 已知风险与待接项

- **数据持久化**：后端 `Venture` Go 服务与 `mygo.ts` 绑定尚未合入，当前增删改仅保留在前端内存会话中，刷新页面会重置为演示初始态。
- **账本与订阅重复计费防护**：演示数据同时挂了「B站大会员」订阅与 11 月单笔账单用于展示账本/订阅双向归属，计算层通过 `isEntryMirrorOfSubscription` 避免演示汇总双计；待后端落地后应由 Go 侧统一口径（按订阅周期或按确认账目单口径归集）。
