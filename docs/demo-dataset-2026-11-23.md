# 云枢演示数据集（2026-11-23）

## 数据集构成

`internal/ledger/dataset.go` 的 `Demo()` 使用固定种子 `20261123`，每次进程生成结果一致，便于截图和回归测试。数据截至 `2026-11-30 23:59 +08:00`，覆盖 2025-12 至 2026-11 共 12 个完整月。

- 477 笔流水，44 个商户，12 个月；每月 38–40 笔（包含工资/奖金等收入流水）。
- 支出覆盖十个系统分类：居住、餐饮、交通、订阅、云服务、软件、购物、健康、家庭、其他；另保留少量未归类记录用于待处理队列。
- 居住包含自如、国家电网、季度物业费；订阅/云服务/软件包含 Netflix、Spotify、iCloud、爱奇艺、B 站大会员、网易云音乐、百度网盘、WPS、Notion、Adobe（及 JetBrains/Setapp）、阿里云、腾讯云、Cloudflare、Vercel。
- 高频生活消费包含楼下面馆、盒马鲜生、麦当劳、星巴克、美团外卖、公司食堂、滴滴、地铁、京东、淘宝、山姆会员店、优衣库、快递、停车等。
- 每月工资入账 24,000 元；另有季度奖金。资产负债页使用现有演示规划快照，包含现金、货基、指数基金、公积金、房贷与信用卡等。
- 演示规划目标为春节旅行、首付、通勤用车，来自 `mock/plan.json`，每个目标在快照中录制 0、当前 pace、所需月存三档试算。

### 状态与缺口

当前实际状态分布（完整 475 笔，包括收入流水）：

| 状态 | 笔数 | 占比 | 说明 |
| --- | ---: | ---: | --- |
| confirmed | 437 | 91.61% | 已确认，可进入汇总 |
| pending | 25 | 5.24% | 缺证据 8、金额推断 9、来源冲突 8 |
| excluded | 15 | 3.14% | 重复、非个人、用户排除 |

微信来源在 2026-03-09 至 2026-03-15 留出同步缺口，并在 2026-11-26 后停止覆盖；所以 `Ledger.Today` 是 partial，设置页能看到 3 个来源中 2 个完整水位。缺口不补零，也不把未知金额计入确认汇总。

## 快照覆盖

`web/src/lib/go-snapshot.json` 的 `_comment` 明确标注“由 Go 服务真实产出，非手写”。文件包含 `real` 与 `demo` 两套数据集；两套各录制以下 10 个方法：

- `Workspace.Info`
- `Ledger.Today`
- `Ledger.Entries`
- `Ledger.MonthSpend`
- `Ledger.Compare`
- `Ledger.DailyExpense`
- `Ledger.CategoryBreakdown`
- `Ledger.MonthlyTrend`
- `Ledger.PendingQueue`
- `Ledger.WeeklyExpense`

公共规划/资产方法也录制在同一文件：`Planner.Goals`、`Planner.Simulate`、`BalanceSheet.Snapshot`。`Planner.Simulate` 对每个目标保存 3 个 pace（0、当前 pace、目标所需月存）。订阅页从完整的 `Ledger.Entries` 加载演示档案，并额外展示 GitHub Copilot、Microsoft 365、Dropbox 等声明式周期资料；这些档案明确标注“演示”，不伪造 Go 响应。

浏览器预览默认为 `demo`；顶部数据集切换仍可切回 `real`。六个页面的正文顶部在 demo 下显示“演示数据 · 非真实”，与顶栏切换控件区分，避免把演示内容误认成用户真实账本。

## 重新录制

```sh
cd /Users/yeisme/workspace/yunshu/web
go run . snapshot src/lib/go-snapshot.json
```

该命令依次切换 `real`、`demo`，调用上面的 Ledger/Workspace 服务，再录制 Planner 和 BalanceSheet 服务；不会读取或修改用户 SQLite 数据。录制后可检查：

```sh
cd /Users/yeisme/workspace/yunshu
python3 -c "import json; d=json.load(open('web/src/lib/go-snapshot.json')); print(len(d['demo']), len(d['demo']['Ledger.Entries']['rows']))"
```

截图预览：

```sh
cd web
bun run dev:web
node tools/shoot-pages.mjs --out ../docs/shots-v32
node tools/shoot-pages.mjs --dark --out ../docs/shots-v32
```

截图工具会覆盖 `docs/shots-v32/{today,ledger,goals,balance,subs,settings}{,-dark}.png`，共 12 张。默认演示模式由 `web/src/lib/mygo-preview.ts` 的 `dataset = "demo"` 保证；实际 MyGo 应用默认数据集由 `web/mockdata.go` 的 `current = "demo"` 保证。

## 截图清单

浅色：
- `docs/shots-v32/today.png`
- `docs/shots-v32/ledger.png`
- `docs/shots-v32/goals.png`
- `docs/shots-v32/balance.png`
- `docs/shots-v32/subs.png`
- `docs/shots-v32/settings.png`

深色：
- `docs/shots-v32/today-dark.png`
- `docs/shots-v32/ledger-dark.png`
- `docs/shots-v32/goals-dark.png`
- `docs/shots-v32/balance-dark.png`
- `docs/shots-v32/subs-dark.png`
- `docs/shots-v32/settings-dark.png`

页面密度验收：今日为 11 月确认支出 ¥7,524.71、39 笔、24 个有支出日；账本为 477 笔完整流水、44 个商户；订阅页显示 12 个订阅/固定周期商户；设置显示 3 个来源且 2/3 已覆盖；目标显示 3 个目标；资产负债显示 11 项资产与 4 项负债。
