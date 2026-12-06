# 云枢 v1.5 账本性能审查与压测设计

基线为本地 v1.5.0 提交 5923491。复核对象是本地 SQLite → Go 快照 → MyGo → React 的今日、账本和搜索路径。

## 修改契约

- 在 SQLite 读事务内核对本连接提交、其他连接提交和数据版本。同一北京时间业务日复用只读行数据，每次读取返回该次查询的精确截止时间。跨日重读按日截止的汇率，提交、恢复和账本切换保留各自的失效边界。
- 已确认支出按业务区间读取，包含等于截止瞬间的流水。分类明细采用同一快照里的分类名称并保留已归档分类的历史贡献。老库沿用其已有分类口径。
- 全局搜索优先匹配分，相同匹配分的账目按发生瞬间由新到旧。结果上限只限制展示条数，分组总数仍应准确。
- 使用临时库和合成流水测量。数据准备、索引构造和计时查询分别记录，浏览器预览与原生 SQLite 路径分别验收。

## 实测与用户影响

本机 Apple M4、macOS arm64、Go 1.27.4、Bun 1.4.5。Go 基准沿用仓库的临时文件库和 50,000 笔流水、50,000 条审计事件夹具。Go 的 B/op 是每次操作累计分配，JSON 字节数是未压缩数据长度。表内延迟各有不同的计时边界。

| 路径 | 条件 | 结果 |
|---|---|---|
| Store.Dataset | 基线，同日时钟每次加 1 ns，4 次 | 156.69 ms/op，193,972,100 B/op。固定时刻另测为 21.18 µs/op |
| Store.Dataset | 修复后，同日预热后时钟每次加 1 ns，4 次 | 9.90 µs/op，2,024 B/op。相同截止时刻为 7.89 µs/op |
| Store.Dataset | 修复后，往返两个业务日，4 次 | 173.41 ms/op，194,008,062 B/op；切换截止日仍重建全量快照 |
| Entries → JSON | 已有快照，分别投影和编码 50 / 50,000 行，各 4 次 | 18,449 / 18,197,863 字节，0.074 / 41.15 ms/op，全量分配 194,720,128 B/op |
| SQLite WAL | 两个独立读句柄连续取快照，一个写句柄提交 40 笔，写间隔 5 ms | 写 p50 0.99 ms、p95 2.79 ms、最大 3.30 ms；读写 busy 均为 0。仅采到 4 次读，范围不足以估稳定尾延迟 |
| 全局搜索 | 5,000 / 50,000 / 250,000 条，同商户全命中；建索引一次，预热 10 次，计时 100 次 | 建索引 6.9 / 51.0 / 246.7 ms；查询 p95 0.85 / 10.80 / 42.55 ms。5 万笔旧版 p95 为 9.23 ms，但第一条返回了最旧账目；本次修复纠正顺序并限制候选内存，数据未显示查询加速 |
| Chromium 生产构建 | 新文档启动“今日”，预制 5 万条已确认行，进入账本，等首批表格行和两次动画帧 | 3 次为 1574 / 1256 / 1273 ms，最长主线程任务 897 / 622 / 636 ms。每次只调一次流水列表并渲染 50 行 |

浏览器注入发生在预览桥的返回端，行数组计时前已建好。此测试包括路由代码加载、其他预览 RPC、表格建模与绘制，未计入真实 SQLite、Go JSON 和原生 WebView 解码。搜索的 Bun 基准排除了 React、150 ms 防抖和首次打开面板时的多项读取。二者不可相加推算原生时延。

## 后端审查

1. **同日重复读。** 桌面的 activeReader 使用注入的时钟，真实运行时每次取得新 instant。缓存原来把纳秒也当成行集的版本。现在同一业务日、同一数据库版本可共享底层有序流水；每个调用保留自己的精确截止时刻。单连接事务内仍读 data_version 和 total_changes，并比较本地提交计数。回滚、跨连接写入、备份恢复、跨日汇率及向过去回查均有测试。写入后的首次读取仍会与同句柄上的其他操作竞争 Store 互斥锁。
2. **分类和周汇总。** 真实库的行指向自定义分类时，旧版月总额包含该笔，分类构成遗漏该笔，流水显示“未归类”。现在在同一事务读取分类目录，归档历史同样使用持久化名称。分类构成对本期和上期各归集一次；日期窗口在排好序的 instant 上二分定位。周一零点原先在覆盖判断中落入空区间，现与金额统计共同包含截止瞬间。测试包含跨 offset，以及截止后 1 ns 的未来流水。
3. **优先减少快照重建后的读放大。** 先从账本列表接入分页和独立摘要。单句柄只有一个连接，简单扩大连接池会改变锁、临时对象和连接级版本指标的含义。以 WAL 混合负载记录写等待、CPU 和内存后再评估连接策略。
4. **同步服务单独验收。** Push 在事务内处理幂等键、实体修订和 change_log；Pull 以用户和 seq 游标取数，默认及上限均为 500。HTTP push 还有 1 MiB 请求体限制。现有服务测试覆盖两设备竞争、重放、分页及批次回滚。持续吞吐、积压追平时间仍需实测。[同步实现](../server/internal/sync/sync.go) · [HTTP 入口](../server/internal/sync/http.go)

## 前端架构与改造顺序

| 优先级 | 用户路径与原因 | 下一步和完成条件 |
|---|---|---|
| P1 | 今日、账本、分类、订阅、设置和全局搜索均有无上限的 Ledger.entries 调用。账本的 TanStack Table 先计算整表行模型，再截取 50 行；桌面“显示全部”能挂载全部匹配行 | 增加共用的桌面绑定，复用 App.QueryEntries 的 keyset 查询。展示 DTO 另补账户/分类名称、附件计数等字段。先交付一页 50 行、全局总数和独立摘要，再切换列表；搜索、分组、排序、图表、凭据筛选和批量选择必须在完整结果集上保持语义。用同一快照比对全量与逐页拼接的 ID、金额和顺序，覆盖同一毫秒多行。默认列表 JSON 目标 ≤100 KiB |
| P1 | 今日同时读取 envelope、全流水、现金流、个人摘要等。Web 壳的 PersonalBrief 内部又取 Workspace.Info 与 Ledger.Today；页面主要取提示与待确认数。Go 缓存只省加载，不能消除重复聚合、编码与 JS 对象分配 | 把总览、覆盖、最近流水和提示放在固定 as_of 的首屏读模型；下钻按日期或 ID 取。每次 intent 记录 RPC 次数与返回字节，确保桌面与预览的估值提醒和失败状态均有对应输出 |
| P1 | 账本页原按 14/30/90 天图表的选择改变“近 30 天”KPI，前期分母取本期 Top 8 商户，漏掉上期独有和无名商户。原始外币单位也能参与人民币汇总 | 已拆开固定 30 天 KPI 与图表视窗，用全体前期支出比较、扣减退款、使用已有人民币结算金额。缺换算的窗口显示原因，混方向/币种的待确认与排除队列保留笔数。后续将概览、下钻和前端其他派生层统一到 Go，同批测试覆盖未结算、默认汇率、负净支出与部分覆盖 |
| P2 | 全局搜索首次打开并发取多域数据，结果等 Promise.all 返回；每一查询仍扫描本地索引。25 万笔仅建索引就约 247 ms。匹配后只展示前 12 条 | 现已按分数和精确发生时刻保留靠前候选。下一步先显示命令/页面，再填充搜索到的实体。对高频账目查询优先使用有界 Go 查询，保留当前状态、币种、附件与金额筛选和总匹配数。连续输入、关闭、切换账本后须丢弃旧请求结果 |
| P2 | 九个路由使用 lazy，但本次构建的 HTML 直接引用或预加载 29 个 JS 文件，共 1,708,046 字节，逐文件 gzip 约 529 KB。含 ChartDetailSheet、entry、search 等。预览适配和纯预览判断也在同一模块 | 用产物依赖图与 Chrome trace 确认入口依赖，再把搜索面板、预览处理器和重型表单按实际打开时机加载。验证快捷键首次唤起、抽屉接续焦点与真实 MyGo 启动；以首屏实际请求和主线程执行时间验收 |
| P2 | WorkspaceProvider 的 version 让多个页面资源一起失效；useGo 有晚响应清理，但发请求时保留旧 data。账本甚至存在同一页重复使用全行数组做推导的路径 | 已延迟账户分析抽屉计算，缓存账本日期/商户派生，对批量勾选用 Set。后续按 profile、dataset、资源、版本、过滤条件划分读缓存；分清“同账本刷新”和“切换账本”，以带延迟的 A → B → A 切换验收首帧、金额、错误和打开的详情 |

代码入口：[账本快照](../internal/store/store.go) · [分页读接口](../internal/app/query_entries.go) · [工作区与读取 Hook](../web/src/lib/go.tsx) · [今日](../web/src/pages/Today.tsx) · [账本列表](../web/src/components/yunshu/entry/EntryLedgerTable.tsx) · [全局搜索面板](../web/src/components/yunshu/search/GlobalSearchPalette.tsx)

## 可重跑的测量

在仓库根执行以下命令。Go 夹具位于 b.TempDir()，前端数据在内存构造。报告保留机器、提交、Go/Bun/Chrome 版本、数据规模、冷热状态、样本数与失败数。

~~~sh
(cd internal && CGO_ENABLED=0 GOFLAGS=-p=4 go test -run '^$' -bench '^BenchmarkStoreDatasetCached$' -benchtime=4x -count=1 ./store)
(cd internal && CGO_ENABLED=0 GOFLAGS=-p=4 go test -run '^$' -bench '^BenchmarkStoreJournalModeCompare$/^WAL$/^concurrent$/^r2$' -benchtime=1x ./store)
(cd web && bun tools/search-bench.ts 5000 && bun tools/search-bench.ts 50000 && bun tools/search-bench.ts 250000)
(cd web && bun run build:web)
python3 -m http.server 64104 --bind 127.0.0.1 --directory web/dist
~~~

保留静态服务，另开终端。每轮改变 run 参数以创建新的文档，避免 hash 跳转继续使用旧 JS。默认桌面视口即可。页面测试结束后关闭会话和静态服务。

~~~sh
for trial in 1 2 3; do
  agent-browser --session yunshu-render open "http://127.0.0.1:64104/?dataset=demo&run=$trial#/today" || exit 1
  agent-browser --session yunshu-render wait '[data-testid="today-workbench"]' || exit 1
  agent-browser --session yunshu-render eval --stdin < web/tools/ledger-render-bench.js || exit 1
done
agent-browser --session yunshu-render close
CGO_ENABLED=0 GOFLAGS=-p=4 ./tools/gate/run.sh
~~~

## 下一轮验收负载

以下是建议预算。先在同一台参考机上固定版本与电源模式；按每个场景单独统计。冷启动每档至少 30 次，热请求至少 1,000 次，另做 30 分钟持续负载。小样本只报告原始值。

| 场景 | 数据与操作 | 观测和通过条件 |
|---|---|---|
| 账本生命周期 | 5k / 50k / 250k，有效跨越 24 个月；固定种子涵盖 70% 确认及各 10% 待处理、排除、作废；包含退款、同瞬间流水、归档分类、外币结算和缺汇率 | 分开计冷启动、热读、写后首次读。Go 基准用 benchmem 与 CPU/heap profile；原生壳分段记 SQLite、投影、序列化、桥传输、首批可操作。50k 暖路由 p95 目标 ≤250 ms，主线程单任务目标 ≤50 ms；总金额、计数、缺口、游标和审计错一项即失败 |
| UI 交互及内存 | 搜索输入、清空、换 scope；账本键盘导航、筛选、按分类分组、打开账户抽屉；桌面与窄屏，20 轮路由往返与账本切换 | 记录每次输入到稳定结果的时长（含防抖）、长任务、DOM 行数及清理后的 heap。目标输入到结果 p95 ≤250 ms，50k 常见查询纯计算 p95 ≤16 ms。等待清理后 heap 持续单调增长需查 retained objects；切换后出现上一账本结果即失败 |
| SQLite 多入口 | 同文件 1 个桌面读 + 1 个 MCP 读 + 1 个 CLI 写；再叠加 1k / 10k CSV 导入。写入按实际到达时刻排队，记录队列等待，避免超时后减少发送量掩盖积压 | 记录 attempts / success / busy、事务 p50/p95/p99、WAL 峰值、检查点耗时、读后可见性。50k 短写 p95 ≤50 ms，正常负载 busy=0。重试复用原幂等键；最终记录数、总金额、修订及审计链全部对账 |
| 私有同步服务 | 临时本地服务与合成密文，2 / 5 / 20 个设备。批次 1 / 50 / 500 项，同时遵守 1 MiB 请求体限制。加入中断重连、旧游标和同一请求重放；预置 10k 变更测追平 | 记录 push/pull p95/p99、每秒成功变更、积压与收敛时间。初始目标是同机 5 设备、50 项批次 p95 ≤200 ms。预期 409 单列，意外 5xx、漏 seq、同键重复提交或未收敛即失败 |

原生 WebView、高容量真实同步、Windows/低内存设备和持续负载属于下一轮验收。当前机器的预览与微基准仅作为这四条负载的起始基线。


---

## 第二轮改造与四大压测实测报告（v1.5 续期）

基线为 `a21299d`；本轮在 `review/ledger-performance-v15` 上依次完成 **Step 1（账本游标分页与独立摘要，`a571bf7`）**、**Step 2（今日去全量读、有界渐进搜索、`useGo` 切账本隔离、重型弹窗懒加载与浏览器交互压测，`41a2911`）** 与 **Step 3（5k/50k/250k 账本生命周期、SQLite WAL 多入口、多设备同步三大 Go 压测并修复内嵌 `synchub` 1 MiB 推送体 413 边界，`c45920a`）**。全部测量均使用隔离临时库与内存合成夹具，未触碰本机真实账本。

### 核心改造前后实测对比

| 指标 | 改造前基线（`a21299d`） | 改造后实测（`0f65aa0`） | 变化 |
|---|---:|---:|---|
| 50k 账本首页传输体积（JSON） | 18,197,863 B（全量 50k 行） | **22,888 B**（50 行分页 `17,576 B` + 摘要 `5,312 B`） | **-99.87%**（远低于 `≤ 100 KiB`） |
| 50k 账本路由首批 50 行可见（Chromium 3 次） | 1,574 / 1,256 / 1,273 ms | **680 / 655 / 658 ms** | **-48% ~ -57%** |
| 50k 账本最长主线程长任务（Chromium 3 次） | 897 / 622 / 636 ms | **80 / 86 / 84 ms**（压测单次 `79 ms`） | **-86% ~ -91%** |
| 入口脚本 + modulepreload 总体积（未压缩） | 27 文件 · 1,710,076 B | **22 文件 · 1,292,744 B**（入口主脚本 `105,723 → 67,661 B`） | **-417,332 B（-24.4%）** |
| 前端单测覆盖 | 476 pass | **489 pass / 0 fail**（77 文件，4,750 断言） | +13 项分页/切账本/搜索单测 |

### 四大压测场景实测数据（Apple M4 · macOS arm64 · Go 1.27.4 · Bun 1.4.5 · Chrome 158）

#### 1. 账本生命周期压测（`internal/desktop/perf_stress_test.go`）

| 规模 | 冷读 ms | 同日 +1 ns 热读 ms | 写后首读 ms | 50 行分页 ms / 字节 | 独立摘要 ms / 字节 | 游标逐页全量对账 | 审计链 |
|---:|---:|---:|---:|---:|---:|---|---|
| 5,000 | 27.66 | 0.036 | 29.07 | 1.60 / **18,416 B** | 24.11 / **4,522 B** | 101 页 · 5,001 行零差错 | valid（25） |
| 50,000 | 332.54 | 0.125 | 305.36 | 5.31 / **18,450 B** | 266.09 / **4,666 B** | 1,001 页 · 50,001 行零差错 | valid（25） |
| 250,000 | 1,737.81 | 0.102 | 1,649.68 | 30.64 / **18,458 B** | 1,602.16 / **4,769 B** | 5,001 页 · 250,001 行零差错 | valid（25） |

Go 50k 基准：`BenchmarkDesktopLedgerPage50k = 4.64 ms/op (79,406 B/op, 1,506 allocs/op)`；`BenchmarkDesktopEntriesSummary50k = 196.65 ms/op (50,356 B/op, 941 allocs/op)`。

#### 2. UI 交互与内存回归压测（`web/tools/ui-stress-bench.mjs`）

- **全局搜索（15 轮连续输入 + 15 次延迟旧响应注入）**：`stale = 0`，`p50 = 174.4 ms`，`p95 = 180.1 ms`（含 150 ms 防抖，远优于 `≤ 250 ms`）；命令与 6 项快捷动作在后端未返回前即时呈现。
- **50k 账本表格交互（筛选 / 排序 / 分组 / 翻页 / 账户抽屉）**：渲染 DOM 行峰值 `100` 行，最长主线程任务 `68 ms`。
- **20 轮全路由往返（120 次跳转）+ 20 次 `demo ↔ real` 切账本**：`stale = 0`，GC 后 JS Heap 第 1 轮 `46.92 MB` → 第 10 轮 `50.95 MB` → 第 20 轮 `51.75 MB`（10→20 轮仅增 `+1.56%`，远低于 `+20%` 警戒线），`consoleErrors = 0`。

#### 3. SQLite WAL 多入口混合压测（`internal/store/wal_stress_test.go`）

同一临时 WAL 文件库并发运行桌面读 + MCP 读 + 40 笔到达队列 CLI 写（幂等键重试）+ 1k / 10k 批量导入：

| 批量导入 | CLI 写成功 / busy | 写服务 p50 / p95 / p99 ms | 队列等待 p50 / p95 ms | WAL 峰值 | 检查点 ms | 桌面 / MCP 并发读 | 终态对账 & 审计链 |
|---:|---|---:|---:|---:|---:|---:|---|
| 1,000（4 批） | **40 / 40 · busy 0** | 2.02 / 3.54 / 832.98 | 879.46 / 914.73 | 8.20 MiB | 3.42 | 37,263 / 1,096 | 1,040 行 · 1,057 审计全验 |
| 10,000（40 批） | **40 / 40 · busy 0** | 1.79 / 1,433.67 / 4,055.07 | 7,865.21 / 7,900.90 | 77.74 MiB | 10.96 | 220,867 / 6,547 | 10,040 行 · 10,201 审计全验 |

#### 4. 私有同步服务多设备压测（`internal/synchub/sync_stress_test.go` & `server/internal/sync/sync_stress_test.go`）

压测中同步捕获并修复了内嵌 `synchub` `/v1/sync/push` 未严格执行 1 MiB 请求体上限的问题（原沿用 4 MiB 通用上限，现精确放行 `1,048,576 B`、对第 `1,048,577 B` 返回 `HTTP 413`）。

| 服务 | 设备 × 批次 | Push p95 / p99 ms | Pull p95 / p99 ms | 吞吐（changes/s） | 10k 积压追平 | 异常 5xx / 漏 seq / 重复提交 | 最终收敛 |
|---|---|---:|---:|---:|---:|---:|---|
| 内嵌 SyncHub | 2 × 50 | 4.79 / 4.79 | 3.45 / 3.45 | 17,800.6 | — | 0 / 0 / 0 | 2/2 |
| 内嵌 SyncHub | 5 × 50 | **13.65 / 13.65** | **9.47 / 24.20** | **15,992.4** | — | 0 / 0 / 0 | 5/5 |
| 内嵌 SyncHub | 20 × 50 | 76.52 / 93.44 | 51.13 / 89.62 | 9,930.6 | — | 0 / 0 / 0 | 20/20 |
| 内嵌 SyncHub | 20 × 500 + 10k 积压 | 400.77 / 497.46 | 91.15 / 167.02 | 10,596.5 | **63.80 ms** | 0 / 0 / 0 | 20/20（cursor 40,001） |
| 独立 `yunshud` | 5 × 50 | **21.28 / 22.37** | **18.76 / 24.55** | **10,274.8** | — | 0 / 0 / 0 | 5/5 |
| 独立 `yunshud` | 20 × 50 | 56.45 / 79.33 | 51.34 / 67.17 | 10,165.7 | — | 0 / 0 / 0 | 20/20 |

### 第二轮一键复跑命令

~~~sh
# 1. Go 四大压测（默认快速冒烟去掉 YUNSHU_STRESS=1）
(cd internal && YUNSHU_STRESS=1 CGO_ENABLED=0 GOFLAGS=-p=4 go test -v -timeout 15m -run TestStressLedgerLifecycleScale ./desktop)
(cd internal && YUNSHU_STRESS=1 CGO_ENABLED=0 GOFLAGS=-p=4 go test -v -timeout 15m -run TestStressSQLiteWALMultiEntrypoint ./store)
(cd internal && YUNSHU_STRESS=1 CGO_ENABLED=0 GOFLAGS=-p=4 go test -v -timeout 15m -run TestStressSyncHubMultiDevice ./synchub)
(cd server   && YUNSHU_STRESS=1 CGO_ENABLED=0 GOFLAGS=-p=4 go test -v -timeout 15m -run TestStressServerSyncMultiDevice ./internal/sync)
(cd internal && CGO_ENABLED=0 GOFLAGS=-p=4 go test -run '^$' -bench 'BenchmarkDesktop(LedgerPage|EntriesSummary)50k' -benchmem -benchtime=4x -count=1 ./desktop)

# 2. 前端构建 + UI 交互与内存压测
(cd web && bun run build:web && node tools/ui-stress-bench.mjs)
~~~

### 残余可继续深挖项（留作后续迭代）
- 50k/250k 账本下 `EntriesSummary` 仍对快照做全量扫描（50k 约 `197 ms`，250k 约 `1.60 s`），后续可按 `(month, status, currency)` 维护增量月度汇总物化缓存，将其压至 `< 5 ms`；
- 10k 批量导入期间 SQLite 单写者串行化导致并发 CLI 写尾延迟上升（`queue p95 ≈ 7.9 s`），后续可将超大批量导入拆分为更小事务分片并在分片间让出写锁；
- 50k 浏览器首屏渲染主线程最长任务已从 `897 ms` 降至 `79–86 ms`，进一步逼近 `≤ 50 ms` 可将 `LedgerCharts` ECharts 初始化延后至 `requestIdleCallback` / 下一帧。
