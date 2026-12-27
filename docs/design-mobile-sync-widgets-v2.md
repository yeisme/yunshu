# 云枢（Yunshu）移动端体验、数据同步与手机小组件 v2：统一技术架构、接口契约与 Widget Visual Spec

> 撰写角色：统一架构与视觉设计（Claude Opus，Plan）
> 输入：`docs/product-mobile-sync-widgets-v2.md`（Agy 产品方案）+ 仓库现状通读（基线 `799587e`，分支 `feat/mobile-sync-widgets-v2`）
> 读者：Agy（调度）、Codex 与低档 Worker（按 Lane 施工）、Review
> 规范性：文中「必须 / 禁止 / 不得」是硬性契约，「建议」可选。字段名、错误码、文件归属和验收命令一律以本文为准；本文是本轮唯一的契约源，各 Lane 不得修改本文件。

---

## 0. 阅读指引与全局不变量

| 章节 | 内容 | 主要读者 |
| --- | --- | --- |
| §1 | 现状证据（带 `file:line`）与 18 条关键发现 | 全员 |
| §2 | 端到端架构、信任边界、写入路径矩阵、刷新链路 | 全员 |
| §3 | P0 清理修复：`MonthSpend`、「保存并直接确认」、CLI 写后刷新 | Lane 1/2/3/10/11/12 |
| §4 | 手机使用与数据同步：快记 v2、PWA 离线队列、快照 HTTP 接口、自动化令牌、Tailscale/LAN、APK CI | Lane 4–8/10/12/13 |
| §5 | Widget Visual Spec v2：Token、快照 Schema、显示状态机、6 种形态线框、三端映射 | Lane 3/13/14/15 |
| §6 | 15 条零交集施工 Lane（文件独占、依赖 DAG、步骤、测试、验收命令） | Agy、Codex |
| §7 | 全局验收、风险与回滚、ADR、未决问题 | Agy、Review |
| 附录 A/B | 需求追踪矩阵；Scriptable / HTTP Shortcuts / iOS 快捷指令 / KWGT 模板 | Lane 13、用户 |

### 0.1 全局不变量（任何 Lane 违反即判不合格）

- **I1 金额**：一律 `int64` 最小货币单位（前端为 `Number.isSafeInteger` 的整数分）。未知值用 `null`，或在 JSON 中省略 `*_minor` 键，**绝不填 0**。UI 对未知值显示 `—`、`未设预算` 或 `待记账`，不显示 `¥0.00`。浮点数只能用于视觉几何（进度条宽度），不得参与金额运算。
- **I2 隐私遮罩**：`privacy_masked=true` 时，快照 JSON 的**任意层级**都不得出现以 `_minor` 结尾的键，深链字符串中不得出现 `amount_minor=` 或 `amount=` 参数。已知金额的文本统一替换为 `maskCurrencyText(ccy)`（CNY 为 `¥••••`）；未知金额的占位文本（`—`、`未设预算`、`金额待定`）不做遮罩。比率（`*_percent`、`*_bp`）、计数、日期、名称照常保留。
- **I3 入账权限**：CSV 与银行导入、MCP、外部 Agent（包括持 agent key 鉴权的 CLI）以及自然语言文本快记，只能产生 `pending` 账目。「直接确认」只允许 `actor_type=user` 且 `entrypoint ∈ {ui, webview, native, cli}`，并且必须在**同一 SQLite 事务**内依次写入 `entry.record` 与 `entry.confirm` 两条哈希链审计事件。
- **I4 缓存**：`web/public/sw.js` 绝不缓存 `/api/` 与 `/v1/` 的响应，本轮不修改它的策略。HTTP 快照接口响应头固定为 `Cache-Control: no-store`。
- **I5 CGO**：桌面、服务端（`yunshud`）、CLI、MCP 保持 `CGO_ENABLED=0`，`ci.yml` 的 Go 矩阵不变。移动端 APK 由 MyGo 通过 NDK 以 CGO 构建，这是唯一例外，只出现在 `mobile-android.yml` 中。
- **I6 无中心化账号**：新增的「自动化令牌」由用户自己的中枢签发，服务端只存哈希，可随时撤销，不涉及任何第三方账号。
- **I7 审计与时间**：不修改不可删除触发器与审计哈希链规则。**不新增 `time.Now`**（门禁白名单 `tools/gate/contracts/go-source/timezone.go` 不属于任何 Lane）。业务日期一律使用 `Asia/Shanghai`（`model.Shanghai`）。审计事件排序一律按 `rowid`，不按 `occurred_at` 文本（应用层写 `+08:00`，存储层写 UTC）。
- **I8 依赖**：不新增 Go 第三方依赖，不新增 npm 依赖。`go.mod`、`go.sum`、`web/package.json`、`web/bun.lock` 不属于任何 Lane。
- **I9 门禁**：组件 `.tsx` 中禁止出现 hex 颜色、渐变、`from-` / `via-` / `to-` 起首的 class 词、glow 阴影和 emoji（`tools/gate/contracts/{hex,visual}.mjs`）。颜色 Token 只允许写在 `web/src/style.css` 中。

---

## 1. 现状证据与关键发现

基线验证：2026-12-15 在本 worktree 上实跑以下命令，全部通过。

- `cd internal && CGO_ENABLED=0 go test ./ledger/ ./widgets/ ./synchub/ ./syncclient/ -count=1`
- `cd internal && go test ./app/ -run 'Entry|Confirm|Record|Audit'`
- `cd cmd/yunshu && go test -run TestSpecCLICommandTreeMatchesCode`

工具链：Go 1.27.4、Bun 1.4.5、Node 26.13.1，与 CI 一致。

| # | 发现 | 证据 | 影响 | 处理 |
| --- | --- | --- | --- | --- |
| F1 | `RecordEntry` 拒绝任何非 `pending` 的初始状态；两个 UI 都把 `status: "pending"` 写死 | `internal/app/entry.go:368-370`；`web/src/components/yunshu/mobile/MobileQuickEntrySheet.tsx:104-105`；`web/src/components/yunshu/entry/EntryFormDialog.tsx:859-860` | P0-1 | §3.2 |
| F2 | 每次手工记账都 upsert 一个按天的来源 `src_manual_<date>`，`coverage_start=coverage_end=当天`。余额过账（`account_balance.go:516`）和冲销（`mcp_workflows_ledger.go:333-341` 的 `src_reversal_<date>`）同样按天建源；`ensureManualSource`（`common.go:91-99`）建出的源 coverage 为 NULL。`MonthSpend` 对每个来源都做 `CoverageEnd < asOf` 判定 | `entry.go:452-460`；`internal/ledger/ledger.go:131-137`；`coverage()` 在 `ledger.go:496-513` | 记账 N 天就产生 N 条假告警，状态被误降为 `partial` | §3.1 |
| F3 | 前端 `ledgerFreshness` 按 `coverage_end` 给手工源标「覆盖滞后」 | `web/src/lib/derive/settings.ts:61-84` | 设置页同样刷满滞后行 | §3.1 |
| F4 | `Manager.GetSnapshot` 优先返回内存缓存；冷启动时直接信任磁盘上的旧文件，不做新鲜度校验。桌面只在同步操作后刷新，本地写入（`desktop.Command`）和 CLI 写入都不刷新 | `internal/widgets/writer.go:251-274`；`internal/desktop/sync.go:157,175,196,265,281`；`sync_host.go:518`；`desktop.go:263-282` | P0-3 的根因（两处） | §3.3 |
| F5 | 小组件月度合计只累加 `currency = 报告币种` 的行，与 Today / `MonthSpend` 的「有效人民币」口径（结算价、FX 兜底汇率）不一致 | `internal/widgets/builder.go:97-104`；`internal/store/store.go:851` | 桌面主数与小组件数可能不一致 | §5.3.4 |
| F6 | 设备 access token 15 分钟过期，refresh token 有效 30 天且每次轮换；但 `mobile/README.md` §6 让 iOS 快捷指令长期持有 access token | `internal/synchub/store.go:110-111` | 自动化接入实际不可用 | §4.3.2 |
| F7 | 配对 payload 解码使用 `DisallowUnknownFields`，前端解码同样严格 | `internal/synchub/pairing.go:103-104`；`web/src/lib/pairing-uri.ts` | v2 payload **禁止新增字段**，只能通过 `urls` 的顺序表达优先级 | §4.4 |
| F8 | 客户端 `ProbeBestURL` 并发探测、先到先得，且只持久化单一 `hub_url` | `internal/syncclient/transport.go:281-337`；`client.go:136-147,315-333` | 在家用 LAN 配对后出门走蜂窝网 + Tailscale，同步失联 | §4.4.5 |
| F9 | `DiscoverLANIPs` 把所有 RFC1918 地址排在最前，包括 `docker0`、`vmnet`、`bridge` 等虚拟网卡 | `internal/synchub/netutil.go:16-75` | 二维码里塞满不可达地址 | §4.4.3 |
| F10 | MyGo 插件 `sources` 禁止 `..` 且没有 `res` 字段（`mygo@v0.10.0/cmd/mygo/mobile_plugins.go:41-66,126-139`）；插件依赖加在 `:mygo` 模块（`internal/mobile/android/mygo/build.gradle.kts:29`）；`build-android.sh` 把 Glance 源码和 `res` 拷到 `dist/mobile/android/overlay`，并未进入 Gradle 工程 | `tools/mobile/build-android.sh:152-168`；`internal/mobilebridge/mygo-plugin.json` | 现有 APK 构建要么缺类，要么 aapt2 因找不到 `@xml/yunshu_widget_*` 失败 | §4.5.3 |
| F11 | MyGo 未配置 keystore 时用 debug key 签名 | `mygo@v0.10.0/cmd/mygo/android.go:499-510,615-617` | CI 每次生成新的 debug key，手机无法覆盖升级；卸载重装会丢失本机账本 | §4.5.4 |
| F12 | `ci.yml` 的 Go 矩阵不含 `server` 模块 | `.github/workflows/ci.yml:24,164`（Linux 与 Windows 两个矩阵） | `yunshud` 改动无 CI 保护 | Lane 8 |
| F13 | iOS 锁屏的 Rectangular 与 Inline 形态显示 `safe_to_spend_text` | `mobile/ios-widget/YunshuWidgets/LockScreenWidgets.swift:50,63` | 未开遮罩时锁屏泄露金额 | §5.5.6 |
| F14 | Glance 与 WidgetKit 用的是冷灰蓝配色，与 `spec/UI-SPATIAL-V2.md` 的「纸面墨韵」不一致；两端都只按 `generated_at` 的年龄判断陈旧 | `YunshuWidgetState.kt:226-236`；`WidgetSnapshotModel.swift:46-50,288-310` | 视觉割裂；跨午夜的快照不会被判为陈旧 | §5.2、§5.4 |
| F15 | CLI 已把 `--confirm <token>` 用作 C 级确认令牌 | `cmd/yunshu/complete.go` 中的 `rootUsage` | `ledger add --confirm` 必须定义为布尔开关，并对误用给出明确报错 | §3.2.7 |
| F16 | `RealtimeWatcher.OnSynced` 已存在，但生产代码没有接线 | `internal/syncclient/realtime.go:22,172-175` | 本轮只定义 Hook 契约 | §2.3 |
| F17 | `spec-sync` 门禁要求 `spec/agent-api.md` 的「命令树」与 `rootUsage` 一致 | `cmd/yunshu/spec_sync_test.go:41-78` | 新增 `widgets` 命令组时必须同 Lane 修改 spec | Lane 11 |
| F18 | 已有测试约束快记文案与 `sw.js` 字面量：必须含「再记一笔」，禁止「保存并再记一笔」「一句话快记」 | `web/src/components/yunshu/mobile/MobilePolish.test.tsx:64-98` | Lane 7、Lane 12 必须遵守 | §4.1 |

---

## 2. 端到端系统架构

### 2.1 组件与信任边界

```mermaid
flowchart LR
  subgraph Mac["Mac mini 主机（CGO_ENABLED=0）"]
    CLI["yunshu CLI<br/>ledger add --confirm<br/>widgets refresh / status"]
    MCP["yunshu-mcp<br/>只产生 pending"]
    DESK["Desktop App（MyGo）<br/>desktop.Service"]
    DB[("SQLite 账本<br/>audit_events 哈希链<br/>changelog / app_idempotency")]
    WM["widgets.Manager v2<br/>fingerprint · debounce · lock"]
    SNAP[["widgets/widget_snapshot.json<br/>widget_refresh_state.json"]]
    HUB["synchub（桌面内嵌或 yunshud）<br/>/v1/sync/* · /v1/widgets/snapshot<br/>/v1/shortcuts/quick-capture · /v1/automation/tokens"]
    GW["rpcgateway /api/rpc/*（启用 web 时）"]
  end
  subgraph Phone["Android / iPhone"]
    PWA["PWA（HTTPS 源）<br/>IndexedDB 离线队列（AES-GCM）"]
    NATIVE["原生 App（MyGo，NDK/CGO）<br/>本机 SQLite + syncclient"]
    OSW["Glance / WidgetKit<br/>只读本机快照"]
    AUTO["KWGT · HTTP Shortcuts · Scriptable · 快捷指令<br/>自动化令牌 yst_"]
  end
  CLI -->|审计写入| DB
  MCP -->|pending| DB
  DESK -->|Command 写入| DB
  CLI -->|写后 RefreshIfChanged| SNAP
  DESK --> WM
  WM --> SNAP
  WM -->|读取与指纹| DB
  HUB -->|WidgetSnapshotFunc| WM
  GW -->|w: RecordAndConfirmEntry| DB
  PWA -->|Cookie + CSRF RPC| GW
  PWA -.->|离线暂存与幂等重放| GW
  AUTO -->|Bearer yst_ GET 快照 / POST 快记| HUB
  NATIVE <-->|E2EE push/pull + SSE| HUB
  NATIVE -->|NotifyBridge| OSW
```

| 信任边界 | 凭据 | 可访问的接口 | 禁止访问 |
| --- | --- | --- | --- |
| 本机进程（Desktop、CLI、MCP） | 文件系统；CLI 与 MCP 走 agent key 策略 | 全部应用层方法 | MCP 与 agent CLI 不能调用 `RecordAndConfirmEntry` |
| 设备会话（原生 syncclient、PWA） | access token（15 分钟）+ refresh token 轮换；PWA 用 HttpOnly Cookie，写操作另带 CSRF 请求头（`X-Yunshu-CSRF`，值为 1） | `/v1/sync/*`、`/api/rpc/*`、`/v1/widgets/snapshot`、`/v1/shortcuts/*`、`/v1/automation/tokens` | — |
| 自动化令牌 `yst_`（新增） | 长效、按 scope 授权、只存哈希、可撤销 | **只能**访问 `/v1/widgets/snapshot`（`widgets:read`）和 `/v1/shortcuts/quick-capture`（`capture:*`） | `/v1/sync/*`、`/v1/devices*`、`/v1/vault/*`、`/v1/automation/*`、`/api/*`（必须 401） |
| OS 小组件进程 | 无网络、无令牌 | 只读本机 App Group 或 `filesDir` 中的快照文件 | 任何网络调用 |

### 2.2 写入路径矩阵

| 入口 | 鉴权 | 能否直接确认 | 审计 actor / entrypoint | 快照刷新触发 |
| --- | --- | --- | --- | --- |
| 桌面 `EntryFormDialog` | 本机 | 能（开关，首次默认**关**，记住选择） | `user` / `local-user` / `webview` | `desktop.Command` 成功后 `afterWrite`，触发 `Invalidate` |
| 原生 App 快记 | 本机 | 能（默认**开**） | `user` / `local-user` / `ui` | 同上，再经 `NotifyBridge` 让 OS 小组件重载 |
| PWA 快记 | 设备会话 Cookie | 能（默认开） | `user` / `local-user` / `ui` | 中枢读取时做指纹校验；宿主订阅 `workspace_changed` 后 `Invalidate`（P1） |
| `yunshu ledger add --confirm --yes` | 本机，且未提供 agent key | 能 | `user` / `cli-user` / `cli` | CLI 进程内 `RefreshIfChanged` |
| 设置了 `YUNSHU_CLI_TOKEN` 或 `YUNSHU_AGENT_KEY` 的 CLI | agent | **不能**（退出码 3） | 同上 | 同上 |
| MCP 工具 | agent key | **不能** | `agent` / `mcp` | 中枢、桌面读取时做指纹校验 |
| quick-capture v1（`text`） | 会话，或带 `capture:pending` 的令牌 | **不能**（自然语言解析） | `user` / `ios-shortcuts` / `import` | broker 发出 `workspace_changed` |
| quick-capture v2（结构化金额） | 会话，或带 `capture:confirm` 的令牌 | 能（`confirm:true`） | `user` / `device:<id>` 或 `automation:<id>` / `native` | 同上 |
| CSV / 银行导入 | 本机 | **不能** | `import` | `afterWrite` 或读取时校验 |
| 同步远端应用 | E2EE | 不涉及（照搬对端已审计的状态） | `system` / `sync-client` / `native`（审计动作 `sync.remote_apply`） | `SyncPushPull` 后同步刷新（现有行为） |

### 2.3 快照刷新链路

```mermaid
sequenceDiagram
  autonumber
  participant UI as Desktop/原生 UI
  participant D as desktop.Service
  participant A as app.App
  participant M as widgets.Manager
  participant F as widget_snapshot.json
  participant B as NotifyBridge(OS)
  participant C as yunshu CLI
  participant H as synchub /v1/widgets/snapshot
  UI->>D: Ledger.CreateEntryConfirmed(req)
  D->>A: RecordAndConfirmEntry（单事务：record 与 confirm）
  A-->>D: RecordConfirmResult
  D->>M: Invalidate("command")（尾沿 300ms，最长 2s）
  M->>M: Fingerprint() 与 last content_rev 比较
  M->>F: 原子写入（加锁、临时文件、fsync、rename）
  M->>B: NotifyBridge(raw)（只在 content_rev 变化时调用）
  C->>A: ledger add --confirm --yes
  C->>M: RefreshIfChanged(trigger="cli:ledger add")（加锁，最多等 2s，3s 超时）
  M->>F: 原子写入与 sidecar
  H->>M: GetSnapshotForHTTP(masked)
  M->>M: Fingerprint 未变：返回缓存字节；已变：单飞重建
  H-->>H: 弱 ETag 匹配返回 304，否则 200 + no-store
```

**谁、何时刷新（规范）**

| 触发源 | 机制 | 节流 | 失败策略 |
| --- | --- | --- | --- |
| `desktop.Command` / `CommandOn` 成功（Desktop 与原生 App） | `Manager.Invalidate(reason)` | 尾沿 300ms 去抖，最长等待 2s | 记入 `RefreshStatus.LastError`，不向上抛，不影响写入结果 |
| `SyncPair` / `SyncPushPull` / `SyncDisconnect` / 冲突裁决 | 保持现有的同步 `WidgetsRefreshSnapshot` | 无 | 维持现状：忽略错误 |
| CLI 写类命令退出码为 0 | `RefreshIfChanged`（§3.3） | 跨进程锁；指纹未变则跳过 | 写 stderr 单行告警和 `.dirty` 标记，退出码不变 |
| HTTP 快照读取、桌面画廊读取 | 指纹校验后的 `GetSnapshot` | 单飞（singleflight） | 返回 503，或回退到上一次成功的字节并带 `X-Yunshu-Stale: 1` |
| 中枢 broker 的 `workspace_changed`（RPC 写、快记） | 宿主订阅后 `Invalidate("hub:<source>")`（P1） | 同 `Invalidate` | 同上 |
| `RealtimeWatcher.OnSynced`（未来接线时） | `Invalidate("realtime")` | 同上 | 同上 |
| 业务日跨午夜 | `as_of_date` 计入指纹，下次读取自动重建；OS 小组件按 §5.4 显示陈旧态 | — | — |
| App 回到前台（原生） | `WidgetsRefreshSnapshot`（建议在 P1 由原生壳触发） | — | — |

### 2.4 推荐部署拓扑：Tailscale HTTPS 作为手机 PWA 的唯一规范源

1. Mac 上的桌面 App 启动同步中枢（`:8787`，开启 web）；或者使用 `yunshud serve --ledger-db <db> --enable-web`。
2. 在 tailnet 管理台开启 MagicDNS 与 HTTPS Certificates，然后执行 `tailscale serve --bg http://127.0.0.1:8787`（具体语法以本机 `tailscale serve --help` 为准），得到 `https://<mac>.<tailnet>.ts.net`。
3. 在中枢设置中把 `public_url` 设为该 HTTPS 地址，它会成为配对 URI 的第一候选（§4.4）。
4. 手机只从这一个 HTTPS 源安装 PWA。原因：Service Worker、`crypto.subtle`（离线队列加密）和 PWA 安装都要求安全上下文；自签证书会阻止 Service Worker 注册。不同的源意味着 IndexedDB 和会话互相隔离，所以只能有一个规范源。
5. 原生 App 通过证书指纹锁定，可以继续使用任意候选（LAN 或 Tailscale IP，HTTP 或自签 HTTPS 均可）。

---

## 3. P0 清理修复契约

### 3.1 `MonthSpend()` 手工源假告警：精确规则（Lane 1）

**术语**：`source_type == "manual"` 的来源称为**事件型来源**。它记录的是「用户在某天手工记过账」，不代表某条外部数据馈送覆盖到了哪一天，因此**永远不存在滞后**。其余类型（`csv`、`ofx`、`health_connect`、`probe`、`other`）称为**馈送型来源**。

规则：

- **R1（跳过）**：`MonthSpend()` 的陈旧判定只遍历馈送型来源。事件型来源永远不产生「X 只覆盖到 YYYY-MM-DD」告警，也不会让 `coverage_state` 降为 `partial`。
- **R2（空态不变）**：`len(d.sources) == 0` 时仍返回 `empty` 和告警「还没有账单，导入第一份」，`TotalMinor = nil`。
- **R3（只有手工源）**：存在来源但馈送型来源数为 0 时，`coverage_state = "complete"`，告警为空。
- **R4（`coverage()` 一致性）**：`SourceCoverage.Required` 与 `Covered` 只统计馈送型来源；`State` 的判定顺序是：先看全部来源数为 0 → `empty`，再看 `Covered == Required`（包括两者都为 0 的情况）→ `complete`，否则 `partial`。
- **R5（展示归并）**：`SourceCoverage.Sources` 中的自动生成按日来源，按以下 ID 模式归并：
  - `^src_manual_\d{4}-\d{2}-\d{2}$` 归并成**一行**：`{source_id:"src_manual", name:"手工记账", source_type:"manual", status:"active", coverage_start:min(非空), coverage_end:max(非空), last_success_at:max(非空)}`；
  - `^src_reversal_\d{4}-\d{2}-\d{2}$` 同样归并成一行 `{source_id:"src_reversal", name:"账目冲销", …}`；
  - 其他手工源（例如用户命名的「外币卡」、`src_manual_subscriptions`）保持原样，只是不参与陈旧判定；
  - 归并行追加在全部非归并来源之后，非归并来源保持原有顺序（SQL 按 `source_id` 排序）。
- **R6（不改日覆盖）**：`covered(day)`、`coveredRange`、`DailyExpense`、`WeeklyExpense`、`MonthlyTrend`、`coverageBetween` 和所有 `Contract*` 信封**不改动**。手工源仍然参与日覆盖判定，所以记过账的日子不会变成 `unavailable`。
- **R7（前端）**：`ledgerFreshness` 中 `source_type === "manual"` 的行强制 `gapDays = 0`、`isCoverageLag = false`，不再出现 `tier_label = "覆盖滞后"`；`threshold_why` 写成「事件型来源：按最近记账时间提示，不判覆盖滞后」。`tier` 仍按 `last_success_at` 的年龄和 `SOURCE_POLICY.manual` 计算。

**规范伪代码**（`internal/ledger/ledger.go`）：

```go
func isEventSource(s model.Source) bool { return s.SourceType == "manual" }

// MonthSpend：只有循环体变化
for _, s := range d.sources {
    if isEventSource(s) {
        continue // R1
    }
    if s.CoverageEnd == nil || *s.CoverageEnd < asOfDate {
        coverage = "partial"
        warn = append(warn, s.Name+" 只覆盖到 "+deref(s.CoverageEnd))
    }
}

func (d *Dataset) coverage() model.SourceCoverage {
    sc := model.SourceCoverage{Sources: displaySources(d.sources)} // R5
    asOf := d.asOf.Format("2006-01-02")
    for _, s := range d.sources {
        if isEventSource(s) {
            continue
        }
        sc.Required++
        if s.CoverageEnd != nil && *s.CoverageEnd >= asOf {
            sc.Covered++
        }
    }
    switch {
    case len(d.sources) == 0:
        sc.State = "empty"
    case sc.Covered == sc.Required:
        sc.State = "complete" // R3、R4：只有手工源时也是 complete
    default:
        sc.State = "partial"
    }
    return sc
}
```

**单测矩阵**（新文件 `internal/ledger/manual_source_test.go`，`asOf = 2026-12-15 10:00 +08:00`，表驱动）：

| ID | 来源组合 | 期望 `coverage_state` | 期望告警 | 其他断言 |
| --- | --- | --- | --- | --- |
| M1 | 无来源 | `empty` | `["还没有账单，导入第一份"]` | `TotalMinor == nil` |
| M2 | `src_manual_2026-12-01` 至 `…-12-14`，共 14 个单日源 | `complete` | `[]` | 回归旧缺陷：旧实现产生 14 条告警 |
| M3 | 只有 `src_manual_subscriptions`（coverage 为 NULL） | `complete` | `[]` | 旧实现告警为「只覆盖到 —」 |
| M4 | csv 源覆盖到 12-15，另有 18 个单日手工源 | `complete` | `[]` | `SourceCoverage.Required == 1` |
| M5 | csv 源只覆盖到 12-10，另有手工源 | `partial` | 只有 `["招行账单 只覆盖到 2026-12-10"]` 一条 | 告警数 == 1 |
| M6 | csv 源的 `coverage_end` 为 nil | `partial` | `["X 只覆盖到 —"]` | 保持现有行为 |
| M7 | `src_reversal_2026-12-03` | `complete` | `[]` | 归并为 `src_reversal` 一行 |
| M8 | 手工源区间 06-01 至 11-25（命名源「外币卡」） | `complete` | `[]` | 不归并，保留原名 |
| M9 | 只有手工源时 `coverage()` | `State == complete` | — | `Required == 0`，`Covered == 0` |
| M10 | 归并行字段 | — | — | `coverage_start` 取最小值、`coverage_end` 取最大值、`last_success_at` 取最大值，`source_type == manual`，归并行排在末尾 |
| M11 | `DailyExpense` 中只有手工源覆盖的日子 | — | — | 状态为 `observed` 或 `no_record`，**不是** `unavailable`（R6） |
| M12 | `Today()` | 与 `MonthSpend` 一致 | `Meta.Warnings` 中没有手工源告警 | `Data.SourceCoverage.State == complete` |
| M13 | `ContractToday` 和 `ContractMonthSpend` | 与改动前一致 | — | 用现有 fixture 做回归（R6） |

前端测试（新文件 `web/src/lib/derive/settings.test.ts`）：manual 行没有「覆盖滞后」；有缺口的 csv 行仍是 `tier === "stale"` 且 `tier_label === "覆盖滞后"`；`failed` 状态优先级不变。

### 3.2 「保存并直接确认」：完整契约（Lane 2、9、10、11、12）

#### 3.2.1 语义与边界

- 「直接确认」**不是**用确认态直接插入，而是在**同一事务**内依次走完现有两步：`entry.record`（pending，rev 1）再 `entry.confirm`（confirmed，rev 2）。两条审计事件都进入哈希链，两行 changelog 都进入同步 outbox，对端按 `create` 再 `confirm` 的顺序重放。
- 适用范围：本人在桌面、手机（原生或 PWA）、本机 CLI 主动记账，以及持 `capture:confirm` 令牌的**结构化**快记。
- 不适用：自然语言文本快记、导入、MCP、agent CLI。这些路径一律走 pending。

#### 3.2.2 Go 接口（`internal/app/entry_record_confirm.go`，新文件）

```go
// ActionEntryRecordConfirm 只用作幂等命名空间。审计动作仍然是 entry.record 与 entry.confirm。
const ActionEntryRecordConfirm = "entry.record_confirm"

// RecordConfirmResult 是「保存并直接确认」的持久回执。
type RecordConfirmResult struct {
    EntryID          string        `json:"entry_id"`          // 与 WriteResult.entry_id 同名，便于前端复用
    Status           string        `json:"status"`            // 恒为 "confirmed"
    Revision         int           `json:"revision"`          // 无结算时为 2
    IdempotentReplay bool          `json:"idempotent_replay"`
    TraceID          string        `json:"trace_id"`          // 两条审计事件共享
    Entry            EntrySnapshot `json:"entry"`             // 最终确认态快照
    Record           WriteResult   `json:"record"`            // entry.record 回执（pending，rev 1）
    Confirm          WriteResult   `json:"confirm"`           // entry.confirm 回执（confirmed，rev 2）
}

// RecordAndConfirmEntry 在单个 SQLite 事务中原子执行 entry.record → [entry.settlement_record] → entry.confirm。
func (a *App) RecordAndConfirmEntry(ctx context.Context, req WriteRequest) (RecordConfirmResult, error)
```

**入参校验**：在 `RecordEntry` 全部校验的基础上增加：

- `req.Status` 只能为空或 `"confirmed"`，否则返回 `YUNSHU_INVALID_ARGUMENT`（`field=status`）。
- `req.PendingReason` 必须为空，否则返回 `YUNSHU_INVALID_ARGUMENT`（`field=pending_reason`）。内部的短暂 pending 状态固定使用 `missing_evidence`。
- 执行权限闸门（§3.2.5）。

**`inputHash`**：使用与 `RecordEntry` 相同的匿名结构体，只把 `Action` 改为 `entry.record_confirm`，并在末尾追加 `Confirm bool json:"confirm"`（恒为 true）。

#### 3.2.3 事务与双审计事件

```text
BEGIN（store.WithTx）
 1. lookupIdempotency("entry.record_confirm", K)：命中则返回已存结果，并把三个 IdempotentReplay 标志都置为 true
 2. 跨命名空间防重：若 app_idempotency 中存在 ("entry.record", K) → YUNSHU_IDEMPOTENCY_CONFLICT
 3. recordEntryTx(...)：与 RecordEntry 的事务体逐行一致（从 entry.go 抽出复用）
      upsert ledger_sources src_manual_<date>；解析或创建账户；写入 lineage_records、ledger_entries(pending)、
      ledger_entry_metadata(rev=1)、review_queue(pending)
      审计 #1 entry.record   perm=D  refs=[entry_id] evidence=[lineage_id,...] idem=K
                             before=""  after=H(pending)  trace=T  prev=H0 → E1
      changelog #1 create rev=1 idem=K payload={after}
 4. 若请求带 settlement：applyEntrySettlementTx(K#settlement)，写审计 entry.settlement_record（prev=E1 → E1'）
 5. confirmEntryTx(...)：与 ConfirmEntries 的单条循环体逐行一致（抽出复用）
      before := loadEntrySnapshot(entry_id)
      UPDATE ledger_entries status=confirmed confirmed_at=now；metadata rev=2；review_queue=confirmed
      审计 #2 entry.confirm  perm=C  refs=[entry_id] idem=K#confirm  expected_revision=1
                             before=H(before)  after=H(confirmed)  trace=T  prev=E1 或 E1' → E2
      changelog #2 confirm rev=2 idem=K payload={before, after}
 6. saveIdempotency("entry.record_confirm", K, RecordConfirmResult)
COMMIT
```

| 审计序 | `action` | `permission_used` | `idempotency_key` | `expected_revision` | `before_hash` | `after_hash` | `trace_id` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| #1 | `entry.record` | `D` | `K` | null | null | `H(snap_pending)` | `T` |
| （#1′） | `entry.settlement_record` | 由结算模块决定 | `K#settlement` | — | — | — | `T` |
| #2 | `entry.confirm` | `C` | `K#confirm` | `1` | `H(loadEntrySnapshot)` | `H(snap_confirmed)` | `T` |

**硬断言**（必须写进测试）：

- 无结算时 `#2.before_hash == #1.after_hash`，证明两条事件是连续的状态链。如果断言失败，说明快照往返（DB 写入后再读出）存在字段差异，必须修复差异本身，**不得删除这条断言**。
- `#2.prev_event_hash == #1.event_hash`；有结算时 `#2.prev_event_hash` 等于 #1′ 的 `event_hash`。
- `VerifyAuditChain` 通过。
- `TraceID`：若请求未提供 `trace_id`，在事务开始前生成一次 `"trace_" + model.NewRequestID()`，保证两条事件共享。

#### 3.2.4 幂等与跨命名空间防重

- 幂等键命名空间：只写一行 `app_idempotency(action='entry.record_confirm', key=K)`，内部步骤**不再**写 `entry.record` 或 `entry.confirm` 的幂等行。
- 双向防重：
  - `RecordAndConfirmEntry` 遇到 K 已存在于 `entry.record` → `YUNSHU_IDEMPOTENCY_CONFLICT`；
  - `RecordEntry` 遇到 K 已存在于 `entry.record_confirm` → `YUNSHU_IDEMPOTENCY_CONFLICT`（新增检查，放在 `runIdempotentTx` 的事务内）。
  - 作用：离线队列切换模式、或客户端 Bug 时，杜绝同一个键记两笔。
- 兼容性：`RecordEntry` 的 `inputHash` 结构体字段与顺序**不得改变**（用户库中已有幂等行）。Lane 2 必须在重构**之前**计算一个固定请求的 hash 值，写成 golden 常量放入测试。
- `app_idempotency` 没有清理任务（全仓 grep 不到 `DELETE FROM app_idempotency`），所以离线队列晚多久重放都安全。

#### 3.2.5 权限闸门（领域层兜底）

```go
func directConfirmAllowed(act resolvedActor) bool {
    if act.Type != "user" {
        return false
    }
    switch act.Entrypoint {
    case "ui", "webview", "native", "cli":
        return true
    }
    return false // mcp / import / scheduler
}
// 不允许时返回：
// NewError(CodePermissionDenied, false,
//     "外部 Agent / MCP / 导入渠道必须先入待确认队列，不可直接确认入账").
//     WithDetail("field", "entrypoint").WithDetail("policy", "direct_confirm_user_only")
```

CLI 在 agent 鉴权下会以 `user` / `cli` 身份落库，因此**还需要**在 CLI 层做闸门（§3.2.7）。领域闸门是最后一道防线，CLI 闸门是第一道。

#### 3.2.6 RPC、MyGo 绑定与 TS（Lane 9）

| 层 | 新增 |
| --- | --- |
| MyGo（`web/app_bindings.go`） | `func (Ledger) CreateEntryConfirmed(req app.WriteRequest) (app.RecordConfirmResult, error)`，内部调用 `desktop.Command(shared, (*app.App).RecordAndConfirmEntry, req)`。doc 注释要写清：「保存并直接确认：同一事务写入 entry.record 与 entry.confirm 两条审计事件；外部 Agent、MCP、导入渠道不可用」 |
| HTTP RPC（`internal/rpcgateway/services.go`） | `"Ledger": {…, "CreateEntryConfirmed": "w:RecordAndConfirmEntry"}` |
| TS（`web/src/mygo.ts`，**只能**由 `cd web && bun run generate` 生成） | `Ledger.createEntryConfirmed(req: WriteRequest): Promise<RecordConfirmResult>` |
| 前端服务（`entry-service.ts`） | `createEntryConfirmed(req, ctx)` |

HTTP 错误码映射沿用 `httpStatusForCode`：`PERMISSION_DENIED` → 403，`INVALID_ARGUMENT` → 400，`IDEMPOTENCY_CONFLICT` 与 `IDEMPOTENCY_IN_PROGRESS` → 409，`NOT_FOUND` → 404，`STORAGE_BUSY` → 503。

#### 3.2.7 CLI：`yunshu ledger add --confirm`（Lane 11）

```text
yunshu ledger add --amount 18.5 --merchant 瑞幸 --category cat_food --account acct_wechat --confirm [--yes] [--json]
```

- `--confirm` 是**布尔开关**，接受 `--confirm`、`--confirm=true`、`--confirm=false`。不带 `--yes` 时仍然只预览：`[DRY-RUN] 将新增 1 笔并直接确认入账：¥18.50（1850 分）…；审计：entry.record + entry.confirm`。
- 误用防护：如果出现多余的位置参数，并且该参数形如令牌（匹配 `^[A-Za-z0-9_-]{8,}$`），报错改为「`ledger add` 的 `--confirm` 是布尔开关，不需要 token（C 级确认令牌用于 subscription、anomaly 等命令）」，退出码 2。
- Agent 闸门：`cli.Options` 新增 `AgentAuthenticated bool`，由 `cmd/yunshu/complete.go` 设为 `authRes != nil && authRes.Authenticated`。当它为 true 且带 `--confirm` 时，退出码 3，错误码 `YUNSHU_PERMISSION_DENIED`，信息为「Agent 凭据推账必须先入待确认队列；请去掉 --confirm」。**检查发生在打开数据库之前**，dry-run 同样拒绝。
- `--json` 输出 Envelope，`data` 为 `RecordConfirmResult`，`refs` 为 `[entry_id, record.audit_id, confirm.audit_id, record.change_id, confirm.change_id]`。
- 人读输出：

```text
已记账并确认: led_…
  金额: ¥18.50 (1850 分) | 状态: confirmed | 版本: v2
  审计: aud_… → aud_… | 变更: chg_… (#101), chg_… (#102)
```

- 退出码沿用 `ExitCodeForError`：幂等冲突为 5，参数错误为 2，权限为 3。

#### 3.2.8 `POST /v1/shortcuts/quick-capture` v2（Lane 4 定义协议，Lane 10 实现宿主钩子）

请求体是 v1 字段的超集，仍然 `DisallowUnknownFields`：

```json
{
  "idempotency_key": "qc_01JF0X9Z4T7Q",
  "text": "瑞幸 18.5 咖啡",
  "amount_minor": 1850,
  "currency": "CNY",
  "direction": "expense",
  "category_id": "cat_food",
  "account_id": "acct_wechat",
  "merchant_name": "瑞幸",
  "note": "",
  "occurred_at": "2026-12-15T08:30:00+08:00",
  "confirm": true
}
```

| 规则 | 不满足时 |
| --- | --- |
| `idempotency_key` 必填，1–200 个可见 ASCII 字符 | 400 `YUNSHU_INVALID_ARGUMENT` |
| `text` 与 `amount_minor` **必须且只能**出现一个 | 400 `YUNSHU_INVALID_ARGUMENT`（「text 与 amount_minor 互斥」） |
| `amount_minor` 为整数且大于 0 | 400 |
| `confirm:true` 必须同时提供 `amount_minor`（自然语言解析的金额可能是推断值） | 400（「直接确认仅支持结构化金额」） |
| `confirm:true` 时调用方必须是完整设备会话，或持有 `capture:confirm` 的令牌 | 403 `YUNSHU_SCOPE_DENIED` |
| 结构化请求需要宿主挂接了结构化钩子 | 404 `YUNSHU_NOT_FOUND`（「host does not support structured capture」） |

路由规则：

- 文本路径（v1）的行为与响应**完全不变**：`entrypoint=import`，强制 pending。
- 结构化路径：`confirm` 为 true 时调用 `app.RecordAndConfirmEntry`，否则调用 `app.RecordEntry`。身份为 `actor_type=user`、`entrypoint=native`；`actor_id` 在设备会话下为 `device:<device_id>`，在令牌下为 `automation:<token_id>`；`reason` 为 `shortcuts_quick_capture_v2`。

结构化路径的响应（v1 字段的超集）：

```json
{"entry_id":"led_…","business_date":"2026-12-15","amount_minor":1850,"currency":"CNY","direction":"expense","merchant_name":"瑞幸","status":"confirmed","confirmed":true,"revision":2,"amount_text":"¥18.50","audit_ids":["aud_…","aud_…"],"idempotent_replay":false}
```

结构化路径的响应总会带上 `amount_minor`，因为调用方就是金额的提交者，不存在隐私问题。

`/v1/healthz` 的 capabilities 新增：`shortcuts.v2`（结构化钩子已挂接）、`widgets.v1`、`automation_tokens.v1`。

#### 3.2.9 UI 契约与偏好记忆

| 位置 | 开关 | 首次默认值 | 记忆位置（本设备） | 主按钮文案 |
| --- | --- | --- | --- | --- |
| 桌面 `EntryFormDialog`（只在新建模式出现） | 页脚左侧 Switch「保存后直接确认入账」，下方说明「直接计入本月统计；外部导入和 Agent 推送仍需审核」 | **关** | `localStorage["yunshu.entry.confirmOnSave.v1"] = "1"` 或 `"0"` | 开：「保存并入账」；关：「保存为待确认」 |
| 移动 `MobileQuickEntrySheet` | 底部 Switch「保存并确认入账」 | **开** | `localStorage["yunshu.mqe.v2"].confirmOnSave` | 开：「保存并入账」；关：「保存为待确认」；次按钮固定为「再记一笔」 |

外币规则（两端一致）：币种不是 CNY 且开关为开时，需要满足以下二者之一：

1. 已填写人民币结算（`settlement`）；
2. 在线状态下 `FX.lookupDateRate(currency, "CNY", date)` 能查到汇率。

二者都不满足时（包括离线），开关自动切到关，并提示「外币暂无人民币汇率：先存为待确认，补充结算后再确认」。原因：已确认但未结算的外币账目会让 Contract 信封进入 `YUNSHU_CURRENCY_MIXED`（见 `ledger_test.go:200-214` 的现有不变量）。

#### 3.2.10 测试矩阵（Lane 2，新文件 `internal/app/entry_record_confirm_test.go`）

| ID | 场景 | 断言 |
| --- | --- | --- |
| P1 | CNY 正常路径 | 结果为 `status=confirmed`、`revision=2`；新增审计恰好 2 行（按 rowid 顺序：record、confirm），`trace_id` 相同，`resource_refs=[entry_id]`；`#2.prev == #1.event_hash`；`#2.before == #1.after`；changelog 2 行（`create` rev1、`confirm` rev2，`idempotency_key` 都是 K）；`review_queue.status = confirmed`；`VerifyAuditChain` 通过 |
| P2 | 统计即时生效 | `store.Dataset(asOf).Today().Data.Mtd.TotalMinor` 增加该金额；`PendingQueue().Count` 不变 |
| P3 | 幂等重放 | 相同 K、相同请求：三个 `IdempotentReplay` 标志都为 true；审计、changelog、账目行数不变 |
| P4 | USD 带 CNY 结算 | 审计依次为 `record`、`settlement_record`、`confirm`；哈希链有效；`MonthSpend` 按结算价计入 |
| P5 | 允许的 entrypoint | `ui`、`webview`、`native`、`cli` 均成功 |
| P6 | 不传账户 | 自动创建 `acct_manual_cny`，正常确认 |
| N1 | `entrypoint=mcp`、`import`、`scheduler` | `PERMISSION_DENIED`；前后审计行数和账目行数相等 |
| N2 | `actor_type` 为 `agent`、`system`、`rule`、`scheduler` | `PERMISSION_DENIED` |
| N3 | `status="pending"` 或 `pending_reason` 非空 | `INVALID_ARGUMENT` |
| N4 | K 已被 `RecordEntry` 使用；反向情形同样测试 | `IDEMPOTENCY_CONFLICT` |
| N5 | 相同 K、不同 payload | `IDEMPOTENCY_CONFLICT` |
| N6 | 账户币种不匹配、分类停用、金额小于等于 0 | 对应错误；什么都不落库 |
| N7 | 原子性：通过 `app.WithAuditWriter` 注入「第 2 次 Append 返回错误」的写入器 | 整个事务回滚：无账目、无审计、无 changelog、无幂等行 |
| R1 | `RecordEntry` 的 `inputHash` golden 值 | 与重构前一致 |
| R2 | 现有 `RecordEntry` 与 `ConfirmEntries` 的全部测试 | 不加修改即通过 |

### 3.3 CLI 写后自动刷新快照，以及 `yunshu widgets refresh|status`（Lane 3、11）

#### 3.3.1 持久化跨进程指纹（`internal/widgets/fingerprint.go`）

```sql
SELECT
  COALESCE((SELECT rowid      FROM audit_events ORDER BY rowid DESC LIMIT 1), 0),
  COALESCE((SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1), ''),
  COALESCE((SELECT MAX(seq)   FROM changelog), 0),
  COALESCE((SELECT MAX(rowid) FROM ledger_entries), 0)
```

再加上以下非 SQL 输入，组成规范化 JSON 后取 SHA-256：

```json
{"v":1,"builder":"widgets-v2.0","audit_rowid":1234,"audit_head":"sha256:…","changelog_seq":987,"entries_rowid":5678,
 "as_of_date":"2026-12-15","currency":"CNY","masked":false,"prefs":"sha256:<规范化 prefs JSON>",
 "sync":{"mode":"paired","status":"idle","last_synced_at":"…","pending_push":0,"open_conflicts":0}}
```

- `Fingerprint.Hex` 是完整的 64 位十六进制；`content_rev = Hex[:16]`。
- `generated_at` **不进入**指纹，所以输入相同则 `content_rev` 相同，ETag 也稳定。
- 覆盖性：所有会影响快照的写入（账目、预算、订阅、周期现金流、分类、账户、FX、导入、同步应用）都会追加审计事件或 changelog。`as_of_date` 让跨午夜后自动重建；`builder` 版本号让代码升级后的缓存失效。
- 性能：5 万条账目时，p95 应小于 5ms（4 次走 rowid 或索引的查询）。

#### 3.3.2 `widgets.Manager` v2 接口（Lane 3）

```go
type ManagerOptions struct {           // 新增字段，旧字段不变
    Producer string                    // "desktop" | "yunshud" | "cli" | "mobile"，写入快照的 producer 字段
}
func (m *Manager) Fingerprint(ctx context.Context) (Fingerprint, error)
func (m *Manager) GetSnapshot(ctx context.Context) (WidgetSnapshotV1, error)        // 语义变更：先做指纹校验
func (m *Manager) Invalidate(reason string)                                        // 尾沿 300ms 去抖，最长等待 2s
func (m *Manager) RefreshIfChanged(ctx context.Context, o RefreshOptions) (RefreshOutcome, error)
func (m *Manager) SnapshotForHTTP(ctx context.Context, forceMasked bool) (HTTPSnapshot, error)
func (m *Manager) Status(ctx context.Context) (RefreshStatus, error)

type RefreshOptions struct { Trigger string; Force bool; LockWait time.Duration /*默认 2s*/ }
type RefreshOutcome struct { Changed bool; ContentRev, Path, GeneratedAt string; DurationMS int64; Snapshot WidgetSnapshotV1 }
type HTTPSnapshot   struct { Body []byte /*紧凑 JSON*/; ContentRev string; PrivacyMasked bool; GeneratedAt string }
```

- `GetSnapshot`：内存缓存的 `content_rev` 与当前指纹一致、且 `as_of_date` 是今天时，直接返回缓存；否则单飞重建。**不再**无条件信任磁盘文件，磁盘文件只用来在冷启动时比对 `content_rev`，以决定是否跳过写入。
- `Refresh` 与 `RefreshIfChanged`：`content_rev` 和已发布的一致、文件存在、且未设置 `Force` 时，跳过写文件和 `NotifyBridge`，避免 OS 小组件无谓重载。
- `SnapshotForHTTP`：`forceMasked` 为 true 且快照本身未遮罩时，调用 `ApplyPrivacyMask`，并令 `ContentRev = sha256(rev + "|m1")[:16]`。只要宿主做了遮罩，结果就必然带 `privacy_masked:true`。

#### 3.3.3 CLI 自动刷新流程（`cmd/yunshu/complete.go` 与 `widgets.go`，Lane 11）

```text
runYunshu(args) → code := 执行命令（不变）
if code == 0 && group 属于 mutatingGroups && mode != off:
    maybeRefreshWidgets(dbPath, trigger="cli:"+group+" "+sub)
return code   // 刷新结果永远不改变退出码
```

- `mutatingGroups` = 全部命令组减去 `{version, today, audit, report, balance, shock, annual, help, auth, proxy, widgets}`。dry-run 不改变指纹，所以会被自动跳过，**不需要**解析 dry-run 参数。
- `YUNSHU_WIDGETS_REFRESH`：
  - `auto`（默认）：同步执行 `RefreshIfChanged`；
  - `defer`：只创建 `widgets/widget_snapshot.dirty`；
  - `off`：什么都不做。
- `YUNSHU_WIDGETS_REFRESH_TIMEOUT`：默认 `3s`，上限 `30s`。
- 路径解析与 `widgets.NewManager` 相同：`<dir(dbPath)>/widgets/`，兼容 `--db`、`YUNSHU_DB` 和当前 profile。

#### 3.3.4 跨进程锁与防抖（`internal/widgets/lockfile.go`）

- 锁文件为 `widgets/widget_snapshot.lock`，用 `O_CREATE|O_EXCL` 以 0600 权限创建，内容为 `{"pid":…,"acquired_at":"<RFC3339>"}`。
- 等待：每 50ms 轮询，最长 `LockWait`（2s）。
- 锁的 `acquired_at` 早于注入时钟 15s 时视为陈旧锁，可强制删除后重试（**禁止**直接调用 `time.Now`）。
- 释放：只删除内容仍属于自己的锁。
- 持锁期间：计算指纹 → 与 sidecar 比较 → 需要时构建 → 原子写快照 → 原子写 sidecar。释放锁之后**再算一次指纹**，若又变化（持锁期间有新写入），最多重试 2 轮。
- 等锁超时：创建 `.dirty` 文件，在 stderr 输出 `warning [YUNSHU_WIDGETS_REFRESH_BUSY]: 快照正在被其他进程刷新，已标记待刷新`，退出码不变。
- 批量脚本：建议设置 `YUNSHU_WIDGETS_REFRESH=defer`，最后执行一次 `yunshu widgets refresh`。

#### 3.3.5 失败降级（硬约束）

1. 刷新失败**绝不**改变写命令的退出码，也**绝不**写入 stdout（`--json` 的 stdout 必须保持为一个可解析的 Envelope）。
2. stderr 只输出一行：`warning [YUNSHU_WIDGETS_REFRESH_FAILED]: <原因>（写入已成功；运行 yunshu widgets refresh 重试）`。
3. 在 sidecar 中写入 `last_error_code` 与 `last_error_at`，并创建 `.dirty`。
4. 刷新超时由 `context.WithTimeout` 控制，超时后放弃，不会留下 `.tmp` 文件（`writeBytesAtomic` 已保证）。

sidecar 文件 `widgets/widget_refresh_state.json`（权限 0600）：

```json
{"v":1,"content_rev":"9f2c4e1ab07d3355","fingerprint":"sha256:…","generated_at":"2026-12-15T10:02:11+08:00","producer":"cli","trigger":"cli:ledger add","duration_ms":48,"last_error_code":"","last_error_at":"","dirty":false}
```

#### 3.3.6 `yunshu widgets refresh|status` 命令规格

```text
yunshu widgets refresh [--force] [--timeout 5s] [--json]
yunshu widgets status  [--check] [--json]
```

| 命令 | `data`（JSON Envelope） | 退出码 |
| --- | --- | --- |
| `refresh` | `{"path":"…/widget_snapshot.json","changed":true,"content_rev":"…","generated_at":"…","privacy_masked":false,"duration_ms":52,"trigger":"manual"}` | 0；锁忙或超时返回 6（`ExitRetryable`）；存储不可用返回 6 |
| `status` | `{"path":"…","exists":true,"generated_at":"…","age_sec":125,"content_rev":"…","current_content_rev":"…","in_sync":true,"privacy_masked":false,"dirty":false,"mode":"auto","last_refresh":{"at":"…","trigger":"cli:ledger add","duration_ms":48,"error_code":""}}` | 0；带 `--check` 且 `in_sync=false` 时返回 6 |

人读输出示例：`快照已同步 · rev 9f2c4e1a · 生成于 10:02（2 分钟前）· 遮罩 关`。

`spec/agent-api.md` 的命令树新增一行 `widgets refresh|status`，`rootUsage` 同步新增（`spec-sync` 门禁要求）。

#### 3.3.7 测试矩阵

Lane 3（`internal/widgets/*_test.go`）：

- 指纹在以下情况变化：新审计事件、`MAX(changelog.seq)` 变化、跨日、遮罩切换、预设变化、同步状态变化。
- 在以下情况**不变**：只有 `generated_at` 变化、重复构建、只读查询。
- 锁：两个 goroutine 竞争时只有一个成功构建；陈旧锁（按注入时钟）可被接管；释放后的再校验能抓住持锁期间的新写入。
- `GetSnapshot`：磁盘有旧文件、数据库有新写入时，返回新数据（复现 F4 的回归用例）。
- `RefreshIfChanged`：指纹未变时 `Changed=false`，且不写文件（mtime 不变）。

Lane 11（`cmd/yunshu/widgets_test.go`）：

- `ledger add --yes` 之后 `status.in_sync == true`；dry-run 不刷新（mtime 不变）。
- `YUNSHU_WIDGETS_REFRESH=off` 时不刷新；`defer` 时只有 `.dirty`。
- 刷新失败注入（让 `widgets/` 不可写）时，退出码仍为 0，stdout JSON 可解析，stderr 含 `YUNSHU_WIDGETS_REFRESH_FAILED`。
- 无 agent key 时 `--confirm --yes` 成功，有 agent key 时退出码为 3。
- `--confirm abc123def` 给出布尔开关提示，退出码 2。
- `TestSpecCLICommandTreeMatchesCode` 通过。

---

## 4. 手机使用与数据同步契约

### 4.1 `MobileQuickEntrySheet` v2（Lane 12）

#### 4.1.1 单手信息架构（从拇指区自下而上）

```text
┌──────────────────────────────────────────┐
│ 快速记一笔                       [关闭]   │ 头部；离线队列提示行（有待回传时显示）
│ 离线 · 已暂存 2 笔，联网后自动回传        │
├──────────────────────────────────────────┤
│ [支出] [收入] [退款]                       │ 方向分段（快记中去掉「转账」）
│            ¥ 18.50              [CNY 锁]  │ Hero 金额（SpatialAmountInput）＋币种芯片
│ [¥10] [¥15] [¥20] [¥30] [¥50] [¥100]  >  │ 快捷金额芯片（横向滚动，点击即设置金额）
│ 账户 (●微信支付)(支付宝)(招行信用卡)(更多) │ 账户芯片：上次使用的排第一，带 ●
│ 分类 [餐饮][交通][购物][订阅]…（4 列×2）   │ 分类网格
│ 商户 [瑞幸______]   备注 [______]         │ 可选字段（屏宽小于 380px 时折叠到「更多 ▾」）
├──────────────────────────────────────────┤
│ 保存并确认入账  ──●  直接计入本月统计     │ 确认开关（默认开）
│ [ 再记一笔 ]            [ 保存并入账 ]    │ 底部双按钮（不低于 44px，含安全区）
└──────────────────────────────────────────┘
```

#### 4.1.2 字段与数据源

| 元素 | 规则 |
| --- | --- |
| 方向 | 只有 `expense`、`income`、`refund` 三项；`refund` 时 `is_refund=true` |
| 金额 | 使用 `parseMinorAmount(input, currency)`（按币种精度，JPY 为 0 位小数）；要求大于 0，并且不超过 `Number.MAX_SAFE_INTEGER` 与 `9_999_999_999_99`；**禁止**使用 `parseFloat` 计算金额 |
| 快捷金额芯片 | 按币种和方向存放在 `prefs.amountChips[CCY]`，单位为整数分。CNY 支出的种子值为 `[1000, 1500, 2000, 3000, 5000, 10000]`；长按芯片可编辑；点击芯片是**设置**金额而不是累加；芯片文字用 `tabular-nums` |
| 账户芯片 | 在线时数据来自 `Accounts.listAccounts`（只取 active），只缓存 `{id, name, currency}` 到 `localStorage["yunshu.mqe.v2.accounts"]`（最多 30 条，带 `fetched_at`，不含余额和尾号），离线时使用缓存。排序：上次使用、近期使用、按名称。最多显示 5 个芯片，之后是「更多」（打开可搜索的选择器）。另有一个「默认账户」芯片（`id=""`，由服务端解析为 `acct_manual_<ccy>`） |
| 币种 | 选了具体账户时，币种**锁定**为账户币种，芯片显示锁图标和提示「跟随账户币种」（服务端会拒绝币种不一致的请求）。选「默认账户」时，币种可在 `ENTRY_CURRENCY_OPTIONS` 中切换 |
| 分类 | `direction=expense` 时显示 `SYSTEM_CATEGORIES` 的前 8 个，选中项按方向记忆；收入和退款时隐藏，或用对应方向的分类 |
| 发生时间 | **以用户点击保存的时刻为准**：`occurred_at = 当前上海时间 RFC3339`（替代原先写死的 `T12:00`）。深链给了日期时取当天 12:00。离线重放**不得**改写这个时间 |
| 幂等键 | 打开面板或点击「再记一笔」重置时生成 `mqe_<uuid hex>`；同一笔重试复用同一个键 |
| 偏好 | `localStorage["yunshu.mqe.v2"] = {"v":1,"confirmOnSave":true,"lastAccountId":"acct_wechat","lastCurrency":"CNY","lastCategory":{"expense":"cat_food"},"amountChips":{"CNY":[1000,1500,2000,3000,5000,10000]}}`；读取时做 schema 校验，非法值回退到默认值 |

#### 4.1.3 状态机

```text
closed ─open(prefill)→ editing ─submit→ validating ─ok→ submitting
                          ▲                 │fail→ editing（字段错误内联显示，保留输入）
                          │                 ▼
       「再记一笔」：重置金额、商户、备注，保留方向、账户、分类和开关
                          │      submitting ─committed→ success（成功行 2.5s；keepOpen 则 reset，否则 close）
                          │                 ─queued(offline/slow)→ queued（提示「已离线暂存（待回传 N 笔）」）
                          │                 ─rejected(code)→ editing（错误内联显示，保留输入与幂等键）
```

#### 4.1.4 提交路径

统一调用 `submitCapture(method, req, {waitMs:1500})`（Lane 7 提供）：

- `method` 由开关决定：开为 `Ledger.CreateEntryConfirmed`，关为 `Ledger.CreateEntry`。
- 原生 App（`isNativeMyGo()`）：直接 RPC，不排队。
- PWA：先写 outbox。1.5s 内拿到结果显示「已入账」，否则显示「已暂存，正在后台提交」并关闭面板。

成功反馈：

- `role=status` 的提示行：「已入账 ¥18.50 · 微信支付」，或「已存为待确认」。全局隐私模式开启时金额显示为 `¥••••`。
- `navigator.vibrate?.(10)`，`prefers-reduced-motion` 时不振动。

#### 4.1.5 深链与预填

深链（`yunshu://quick-add?…` 与 `#/ledger?quick=1&…` 共用同一个解析器 `web/src/lib/quick-add-link.ts`）的参数：

- `direction`、`category`、`account`；
- `amount_minor`（整数，优先）或 `amount`（十进制字符串，兼容旧链接）；
- `currency`、`merchant`（不超过 80 字符）、`note`（不超过 200 字符）；
- `confirm=1|0`（只决定本次开关初值，不改偏好）；
- `source=widget|tile|control|shortcut|pwa`（只用于文案，例如「来自桌面组件」）。

**深链只预填，绝不自动提交**，以防其他 App 伪造链接写账。

#### 4.1.6 无障碍与测试锚点

- 方向、账户、分类都是 `role=radiogroup`，支持方向键导航；开关用 `role=switch` 并带标签；提交结果通过 `aria-live` 播报；所有触控目标不低于 44px。
- **保留**现有 test id：`mobile-quick-entry-sheet`、`mqe-amount-input`、`mqe-merchant-input`、`mqe-save-continue`、`mqe-submit`。
- 新增 test id：`mqe-direction-<d>`、`mqe-amount-chip-<minor>`、`mqe-account-chip-<id|default>`、`mqe-currency-chip`、`mqe-category-<id>`、`mqe-note-input`、`mqe-confirm-switch`、`mqe-queue-hint`、`mqe-fx-hint`。
- 文案约束（F18）：必须包含「再记一笔」；禁止出现「保存并再记一笔」「一句话记账」「一句话快记」「parseQuickCapture」「mqe-mode-quick」。

### 4.2 PWA IndexedDB 离线记账队列（Lane 7）

#### 4.2.1 适用范围与可用性判定

| 运行时 | 队列 | 判定 |
| --- | --- | --- |
| 原生 MyGo WebView（`isNativeMyGo()`） | 不启用（本机 SQLite 天然离线优先） | `reasonUnavailable="native_runtime"` |
| PWA，安全上下文，IndexedDB 可用，`crypto.subtle` 可用 | **启用**（outbox-first） | — |
| PWA，非安全上下文（`http://` 且非 localhost） | 不启用，只能直连 | `reasonUnavailable="insecure_context"`。面板常驻提示「当前连接不是 HTTPS，离线暂存不可用」，并链接到 §2.4 的引导 |
| IndexedDB 被禁用（隐私模式等） | 不启用 | `reasonUnavailable="no_indexeddb"` |

不可用时如果遇到网络错误，返回 `rejected`，错误码为 `YUNSHU_OFFLINE_UNAVAILABLE`，表单数据保留，**不静默丢单**。

#### 4.2.2 数据库 Schema（`yunshu-offline-v1`，按源隔离）

| Store | keyPath / 索引 | 内容 |
| --- | --- | --- |
| `meta` | `key` | `{key:"schema", version:1}`、`{key:"hub", hub_id, bound_at}` |
| `keys` | `id` | `{id:"qk1", key: CryptoKey(AES-GCM-256, extractable=false, ["encrypt","decrypt"]), created_at}` |
| `queue` | `id`；索引 `by_state[state, created_at]`、`by_hub[hub_id, state]` | `QueueRecordV1`，见下 |

```ts
interface QueueRecordV1 {
  id: string;                         // 等于 idempotency_key，"mqe_<32hex>"
  v: 1;
  hub_id: string;                     // 入队时从 /v1/healthz 取得的 hub_id（隔离用）
  profile_id: "default";
  origin: string;                     // location.origin
  method: "Ledger.CreateEntry" | "Ledger.CreateEntryConfirmed";
  state: "queued" | "sending" | "retry_wait" | "blocked_auth" | "conflict" | "rejected" | "done";
  attempts: number;
  next_attempt_at: number;            // epoch ms，只用于调度，不参与金额运算
  created_at: number;
  captured_at: string;                // 与 req.occurred_at 一致，RFC3339 +08:00
  last_error_code?: string;
  last_error_at?: number;
  result_entry_id?: string;
  hint: { direction: "expense" | "income" | "refund"; category_id?: string; account_id?: string }; // 明文提示：禁止含金额或商户
  iv: Uint8Array;                     // 12 字节随机
  ct: ArrayBuffer;                    // AES-GCM(JSON.stringify({args:[WriteRequest]}))
  aad: string;                        // `${hub_id}|${id}|${method}|v1`
}
```

**加密与隔离**：

- 明文 `WriteRequest`（金额、商户、备注、账户）只以 AES-GCM 密文存放。AAD 绑定 `hub_id|id|method`，防止把密文挪到别的记录上重放。
- 密钥由 `generateKey(..., extractable=false)` 生成，存在 IndexedDB。威胁模型如实说明：它能防住记录被直接读取、导出或拷贝，**不能**防住整机失陷或同源 XSS。真正的保护来自设备锁屏与系统全盘加密。
- 隔离：浏览器保证按源隔离；记录按 `hub_id` 标记，重放前比对 `/v1/healthz.hub_id`，不一致时转为 `blocked_auth`，`last_error_code` 为 `YUNSHU_HUB_MISMATCH`，需要用户在面板中处理。
- 用户主动「断开或清空」时做**加密粉碎**：先删除 `keys.qk1`，再删除所有 `queue` 记录。
- 上限 500 条，超出时拒绝入队并返回 `YUNSHU_QUEUE_FULL`（「离线暂存已满（500 笔），请联网同步后再记」）。
- 第一次入队时调用 `navigator.storage.persist()`。

#### 4.2.3 状态机与重放

```text
             submitCapture（outbox-first）
                    │ 加密写入
                    ▼
   ┌──────────► queued ──(在线，且持有 Web Lock "yunshu-offline-replay")──► sending
   │              ▲                                                        │
   │   退避到期   │    200（含 idempotent_replay）──────────────────────────┼─► done（保留 24h 或最近 50 条后删除）
   │              │                                                        │
   │          retry_wait ◄── 网络错误、5xx、429、STORAGE_BUSY/UNAVAILABLE、IDEMPOTENCY_IN_PROGRESS
   │                     ◄── 退避：2s·2^n，最大 5min，加 ±20% 抖动；有 Retry-After 时以它为准
   │                                                                         │
   └── blocked_auth ◄── 401 AUTH_INVALID / DEVICE_REVOKED（go-rpc 刷新令牌失败后）、YUNSHU_HUB_MISMATCH
         │  收到 EVENT_PWA_AUTH_READY 后回到 queued
                         conflict ◄── YUNSHU_IDEMPOTENCY_CONFLICT（需要用户处理）
                         rejected ◄── INVALID_ARGUMENT、NOT_FOUND、PERMISSION_DENIED、DUPLICATE、
                                      CURRENCY_MIXED、REVISION_CONFLICT（需要用户处理）
```

- 分类依据是错误的 `code` 而不是 HTTP 状态码。`IDEMPOTENCY_IN_PROGRESS` 也是 409，但应进入 `retry_wait`。没有响应的 `TypeError` 视为网络错误。
- 串行、FIFO（按 `created_at`），一次只发一条。
- 重放触发时机：启动且鉴权就绪、`online` 事件、`visibilitychange` 变为可见、任意 RPC 成功之后、`next_attempt_at` 定时器、用户点「立即重试」。
- 多标签页：使用 `navigator.locks.request("yunshu-offline-replay", {ifAvailable:true}, …)`。不支持时退化为 IndexedDB 租约记录（TTL 30s）。
- 崩溃恢复：启动时把 `sending` 状态超过 60s 的记录改回 `queued`（幂等，可以安全重放）。
- 重放时使用 `globalThis.mygo.callWith(method, [req])`，`req` 与入队时**逐字节一致**（输入哈希中包含 `occurred_at`、actor 等字段）。

#### 4.2.4 模块 API（`web/src/lib/offline-queue/index.ts`）

```ts
export type CaptureMethod = "Ledger.CreateEntry" | "Ledger.CreateEntryConfirmed";
export type CaptureOutcome =
  | { kind: "committed"; entryId: string; status: "pending" | "confirmed"; replay: boolean }
  | { kind: "queued"; id: string; reason: "offline" | "slow" | "retry" | "auth" }
  | { kind: "rejected"; code: string; message: string };
export function submitCapture(method: CaptureMethod, req: WriteRequest, opts?: { waitMs?: number }): Promise<CaptureOutcome>;
export interface QueueSummary {
  available: boolean; reasonUnavailable?: "insecure_context" | "no_indexeddb" | "native_runtime";
  online: boolean; total: number; queued: number; sending: number; retryWait: number;
  blockedAuth: number; needsAttention: number; nextRetryAt?: number; lastCommittedCount?: number;
}
export function useOfflineQueueSummary(): QueueSummary;          // 给状态条用（React hook）
export function startReplayer(): () => void;                      // 幂等，可重复调用
export function retryNow(): Promise<void>;
export function listItems(): Promise<QueueItemView[]>;            // 按需解密，给处理面板用
export function discardItem(id: string): Promise<void>;
export function wipeAll(): Promise<void>;                         // 加密粉碎
```

存储层抽象为 `QueueStore` 接口，提供 IndexedDB 和内存两种实现。单测使用内存实现与 Bun 内置的 `crypto.subtle`，**不新增依赖**（例如 `fake-indexeddb`）。

#### 4.2.5 顶部状态条 `OfflineQueueBar`（由 Lane 7 提供，Lane 12 在 `App.tsx` 中 `runtimeKind === "web"` 时挂载）

| 优先级 | 条件 | 文案 | 动作 | 视觉 |
| --- | --- | --- | --- | --- |
| 1 | `blockedAuth > 0` | 「需要重新连接 · N 笔待回传」 | [重新连接] 派发 `EVENT_PWA_AUTH_REQUIRED` | `--state-warning-bg`，高 44px，`aria-live=assertive` |
| 2 | `needsAttention > 0` | 「N 笔离线记录需要处理」 | [查看] 打开 `OfflineQueueSheet`，可执行「编辑后重试」（新幂等键，成功后删除旧记录）、「丢弃」（二次确认）、「复制详情」 | warning |
| 3 | 离线且 `queued > 0` | 「离线 · 已暂存 N 笔，联网后自动回传」 | — | `--muted`，高 36px，图标 `CloudOff` |
| 4 | `sending`、`retryWait` | 「正在回传 N 笔…」或「回传失败，S 秒后重试」 | [立即重试] | muted，`RefreshCw` |
| 5 | 刚回传成功 | 「已回传 N 笔」 | 3s 后自动隐藏 | `--state-success-bg` |

- 位置：吸附在移动端头部下方；层级高于内容、低于弹窗。
- **不显示金额和商户**（防窥）。
- `prefers-reduced-motion` 时不做滑入动画。

### 4.3 `GET /v1/widgets/snapshot` 与自动化令牌（Lane 4 协议，Lane 10 宿主）

#### 4.3.1 快照接口

```http
GET /v1/widgets/snapshot?masked=1 HTTP/1.1
Host: mac-mini.tailnet-1234.ts.net
Authorization: Bearer yst_<43 位 base64url>
If-None-Match: W/"ws1-41d07a9e2c55b183"
Accept-Encoding: gzip
```

| 项 | 契约 |
| --- | --- |
| 方法 | 只支持 `GET`；其他方法返回 405 `YUNSHU_INVALID_ARGUMENT` |
| 鉴权 | 三选一：① `Authorization: Bearer <access_token>`（设备会话，全部权限）；② `Bearer yst_…`（自动化令牌，需要 `widgets:read`）；③ `yunshu_session` Cookie（同源 PWA，GET 不需要 CSRF） |
| 参数 | `masked=0|1|true|false`（默认 0），其他值返回 400；未知参数一律忽略（兼容 `?_=时间戳` 这类防缓存参数） |
| 遮罩叠加 | `effective_masked = 服务端 widget_prefs.privacy_masked OR masked=1 OR token.force_masked`。**只能加遮罩，不能减**：`masked=0` 无法解除服务端遮罩 |
| 200 响应 | 正文是紧凑 JSON 形式的 `WidgetSnapshotV1`（含 v2 字段，同 §5.3）。响应头：`Content-Type: application/json; charset=utf-8`、`ETag: W/"ws1-<content_rev>"`、`Cache-Control: no-store`、`Vary: Authorization, Cookie, Accept-Encoding`、`X-Yunshu-Masked: 0|1`、`X-Content-Type-Options: nosniff`；客户端接受时 gzip |
| 304 响应 | `If-None-Match` 弱比较命中时返回，正文为空，带 `ETag`、`Cache-Control: no-store`，不压缩 |
| 限流 | 按调用方令牌桶限流（键为 `dev:<device_id>` 或 `tok:<token_id>`）：容量 6，每 10s 补 1 个；200 和 304 都计数。超限返回 429 `YUNSHU_RATE_LIMITED`，`Retry-After` 为向上取整的秒数。无效凭据沿用现有 `authRateLimiter`（同一 IP 连续 5 次失败即锁定，返回 429 `YUNSHU_AUTH_LOCKED`） |
| 错误码 | 401 `YUNSHU_AUTH_INVALID`（缺失、无效、过期、已撤销的令牌）；401 `YUNSHU_DEVICE_REVOKED`（会话所属设备被撤销）；403 `YUNSHU_SCOPE_DENIED`；404 `YUNSHU_NOT_FOUND`（「ledger is not attached」）；400；429；503 `YUNSHU_STORAGE_UNAVAILABLE`（`Retry-After: 5`）；500 `YUNSHU_INTERNAL` |
| 宿主钩子 | `Handler.SetWidgetSnapshotProvider(fn WidgetSnapshotFunc)`；未挂接时返回 404，且 healthz 不出现 `widgets.v1` |
| 性能 | 指纹未变（缓存命中）时 p95 小于 20ms；需要重建时 p95 小于 300ms（5 万条账目） |

```go
// internal/synchub/widgets_http.go（Lane 4）
type CallerIdentity struct {
    Kind        string   // "session" | "automation"
    DeviceID    string
    SessionID   string
    TokenID     string
    Scopes      []string // 会话视为拥有全部 scope
    ForceMasked bool
}
type WidgetSnapshotRequest struct { Masked bool; Caller CallerIdentity }
type WidgetSnapshotPayload struct { Body []byte; ContentRev string; PrivacyMasked bool; GeneratedAt string }
type WidgetSnapshotFunc func(ctx context.Context, req WidgetSnapshotRequest) (WidgetSnapshotPayload, error)
```

宿主实现：`desktop.Service.WidgetsHTTPSnapshot(ctx, forceMasked)` 调用 `Manager.SnapshotForHTTP`。synchub **不得** import `internal/widgets` 或 `internal/app`，以保持包分层。

#### 4.3.2 自动化令牌（解决 F6）

| 项 | 契约 |
| --- | --- |
| 格式 | `yst_` 加 `base64url(32 字节随机)`（共 43 个字符）；服务端只存 `HashToken(token)`（SHA-256 十六进制，与会话相同） |
| scope | `widgets:read`（读快照）；`capture:pending`（结构化或文本快记，强制 pending）；`capture:confirm`（隐含 pending 能力，并允许 `confirm:true`）。签发时必须显式勾选，**默认只有 `widgets:read`** |
| 选项 | `force_masked`（默认 false）；`ttl_days`：0 表示永不过期，最大 365，默认 180；`label` 长度 1–64 |
| 上限 | 每个中枢最多 20 个处于 active 状态的令牌 |
| 表 | 见下方 DDL（hub store 的 `migrate` 中追加，`CREATE TABLE IF NOT EXISTS`） |
| 绑定 | `created_by_device_id` 为签发设备。调用 `RevokeDevice(id)` 时级联撤销该设备签发的令牌；由宿主管理员签发的令牌该字段为空 |
| 接口 | `POST /v1/automation/tokens`（会话鉴权；Cookie 方式需要 CSRF）返回 201 和**仅此一次的明文**；`GET /v1/automation/tokens` 列出令牌（不含明文和哈希）；`POST /v1/automation/tokens/{token_id}/revoke` |
| 宿主 | 桌面：`SyncHost.CreateAutomationToken`、`ListAutomationTokens`、`RevokeAutomationToken`（MyGo 绑定，Lane 9）。`yunshud`：`yunshud tokens create --label KWGT --scope widgets:read [--force-masked] [--ttl-days 180]`，以及 `tokens list`、`tokens revoke <id>`（Lane 10） |
| 隔离（最关键） | 通用的 `AuthenticateRequest` **必须拒绝** `yst_` 令牌（会话查表天然查不到，但必须有测试锁死）。只有新增的 `authenticateCaller(r, scope)` 接受自动化令牌，并且只在快照接口与快记接口中使用。`rpcgateway` 的 `AuthFunc` 继续使用 `AuthenticateRequest`，因此 `/api/rpc/*` 对 `yst_` 一律返回 401 |
| 不暴露 | 自动化令牌管理**不**加入 `rpcgateway` 的 `serviceRoutes`，PWA 只能通过 `/v1/automation/tokens`（需要会话和 CSRF）管理 |

```sql
CREATE TABLE IF NOT EXISTS automation_tokens (
  token_id TEXT PRIMARY KEY CHECK (token_id GLOB 'atk_?*'),
  label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 64),
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json)),
  force_masked INTEGER NOT NULL DEFAULT 0 CHECK (force_masked IN (0,1)),
  created_by_device_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active','revoked')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL DEFAULT '',
  last_used_at TEXT NOT NULL DEFAULT '',
  last_ip TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_automation_tokens_status ON automation_tokens(status, created_at);
```

新增错误码（定义在 `internal/synchub/automation_tokens.go`）：`CodeScopeDenied = "YUNSHU_SCOPE_DENIED"`、`CodeRateLimited = "YUNSHU_RATE_LIMITED"`。客户端本地错误码（不由服务端返回）：`YUNSHU_OFFLINE_UNAVAILABLE`、`YUNSHU_QUEUE_FULL`、`YUNSHU_HUB_MISMATCH`。

#### 4.3.3 即插即用模板

完整代码见附录 B。Lane 13 在 `web/src/lib/automation-templates.ts` 中生成带真实中枢地址的版本，并在画廊中提供「复制」按钮。

| 平台 | 用途 | 令牌 scope | 遮罩建议 |
| --- | --- | --- | --- |
| iOS Scriptable | 主屏 Small、Medium，以及锁屏 Accessory 小组件 | `widgets:read` | 锁屏强制 `masked=1` |
| iOS 快捷指令 | 一键记账（POST v2） | `capture:confirm` 或 `capture:pending` | — |
| Android HTTP Shortcuts | 一键记账（POST v2）；定时 GET 快照并广播变量 | `capture:*`；`widgets:read` | 共享设备上建议开启 `force_masked` |
| Android KWGT | 通过 HTTP Shortcuts 或 Tasker 广播变量后用 `$br(yunshu, …)$` 显示（KWGT 的 `wg()` 不能设置请求头，**禁止**把令牌放进 URL） | — | — |

### 4.4 Tailscale（`100.64.0.0/10`）与 LAN 候选地址：发现与配对优先级（Lane 5、6、13）

#### 4.4.1 新包 `internal/netclass`（Lane 5）：纯函数，供 synchub 和 syncclient 共用

```go
package netclass
type Kind string
const (
    KindPublic       Kind = "public"        // 显式 public_url，且主机不是 RFC1918、不是 CGNAT
    KindTailscaleDNS Kind = "tailscale_dns" // 主机以 .ts.net 结尾
    KindTailscaleIP  Kind = "tailscale_ip"  // IPv4 属于 100.64.0.0/10
    KindLAN          Kind = "lan"           // RFC1918，且网卡不是虚拟网卡
    KindVirtual      Kind = "lan_virtual"   // RFC1918，且网卡是虚拟网卡（docker0、br-*、veth*、virbr*、vboxnet*、vmnet*、cni*、flannel*、podman*、lxcbr*、lxdbr*、vEthernet*）
    KindLoopback     Kind = "loopback"
    KindOther        Kind = "other"
)
func ClassifyHost(host, ifaceName string) Kind  // 客户端不知道网卡名时传 ""
func IsVirtualInterface(name string) bool
func IsTailscaleInterface(name string) bool     // ^(tailscale\d*|utun\d+)$
func PairingRank(k Kind, explicit bool, tailscaleIface bool) int // 中枢侧二维码排序
func RoamingRank(k Kind) int                    // 客户端持久化选址：public/tailscale_dns=0，tailscale_ip=1，lan=2，other=3，lan_virtual=8，loopback=9
```

`ClassifyHost` 的向量表 `testdata/sync/hub_url_vectors.json`（Lane 5 拥有，Lane 6 只读）至少包含以下用例：

- `192.168.1.5` 配 `en0` → `lan`；
- `172.17.0.1` 配 `docker0` → `lan_virtual`；
- `100.101.102.103` 配 `utun4` → `tailscale_ip`；
- `100.101.102.103` 不配网卡名 → `tailscale_ip`；
- `mac.tailnet-1234.ts.net` → `tailscale_dns`；
- `yunshu.example.com` → `public`；
- `127.0.0.1` → `loopback`；
- `8.8.8.8` → `other`；
- 大小写混写的 `MAC.TAILNET.TS.NET`；
- 带端口的形式，例如 `[::1]:8787`。

#### 4.4.2 中枢侧候选与排序（`internal/synchub/candidates.go`、`manager.go`、`netutil.go`）

```go
type HubURLCandidate struct {               // internal/synchub/types.go（Lane 5）
    URL            string   `json:"url"`
    Kind           string   `json:"kind"`              // netclass.Kind
    Interface      string   `json:"interface"`         // 可为空
    Rank           int      `json:"rank"`              // 越小越优先
    InPairingURI   bool     `json:"in_pairing_uri"`
    RecommendedFor []string `json:"recommended_for"`   // 取值来自 "native"、"pwa"
    SecureContext  bool     `json:"secure_context"`    // https 且主机不是裸 IP
    Note           string   `json:"note"`              // 例如「Docker 虚拟网卡，已从二维码中排除」
}
// HostStatus 与 PairingInfo 各新增：URLCandidates []HubURLCandidate `json:"url_candidates"`
```

排序规则（`PairingRank`，越小越优先）：

| Rank | 种类 | 进入配对 URI | 推荐给 |
| --- | --- | --- | --- |
| 0 | 显式 `public_url`（不论分类成 `public` 还是 `tailscale_dns`） | 是 | native；若为 https 且不是裸 IP，也推荐给 pwa |
| 1 | `tailscale_ip`，且网卡名匹配 Tailscale | 是 | native |
| 2 | `lan`（物理网卡），同级按网卡名、再按 IP 排序 | 是 | native |
| 3 | `tailscale_ip`，但网卡名不匹配（可能是运营商 CGNAT）；`Note` 写「疑似运营商 CGNAT」 | 是 | native |
| 4 | `other` | 是 | — |
| — | `lan_virtual` | **否**（在 UI 中折叠显示为「已忽略」） | — |
| — | `loopback` | 只有监听在回环地址时才出现 | — |

- 配对 URI 的 `urls` 由 `in_pairing_uri` 为真的候选按 Rank 排序后得到，**最多 4 个**。
- `HostStatus.URLs` 保持与 `urls` 相同（向后兼容）。
- `PairingPayload` 结构**不变**（F7）。

Tailscale 排在 LAN 之前的理由：它在家和在外都能连通，而 LAN 只在家里有效。两者都可达时，客户端按「漫游安全」选址（§4.4.5），并保留 LAN 作为故障切换备选。

#### 4.4.3 网卡枚举（`netutil.go`）

- 新增 `DiscoverInterfaceAddrs() []IfaceAddr{Name, IP}`，只取 IPv4，规则与现在一致：跳过 down、loopback、link-local、multicast。
- `DiscoverLANIPs` 与 `DiscoverLANURLs` 继续导出，保持兼容，内部改为调用候选排序。

#### 4.4.4 `SyncCenterSection` 与 `PwaAuthGate`（Lane 13）

- 主机面板的「可用连接地址」：
  - 每行带种类徽标：`Tailscale · 推荐`、`局域网`、`公网`、`疑似 CGNAT`；
  - `pwa` 推荐行显示「手机 PWA 用这个」；
  - 被忽略的虚拟网卡地址放进可折叠的「已忽略 N 个虚拟网卡地址」。
- PWA 就绪清单：① HTTPS 规范源（Tailscale 证书）；② web 已开启；③ 已挂接账本；④ 自动化令牌数量。缺 HTTPS 时显示 §2.4 中 `tailscale serve` 的可复制命令。
- `PwaAuthGate` 解析配对码时：
  - 如果 `window.location.origin` 在候选中（规范化后比较），直接使用当前源；
  - 否则**不发起跨源 RPC**（中枢未配置 CORS，Cookie 也是按源隔离的），改为列出候选和「在此地址打开」链接，并说明「不同地址是不同的 PWA，会话和离线暂存不共享」。

#### 4.4.5 客户端择优与故障切换（Lane 6，`internal/syncclient`）

- `ProbeRanked(ctx, urls, certFP, proxy, clock, opts) []ProbeOutcome`：
  - 并发探测，单个探测超时 3s；
  - 第一个成功之后再等 800ms 收集其他结果，整体超时 6s；
  - 只保留 `hub_id` 与预期一致的结果。
- 选择顺序：先看 `netclass.RoamingRank`（`ClassifyHost(host, "")`），再看延迟，最后看输入顺序。
- 持久化：新增表 `sync_hub_candidates(profile_id, url, kind, rank, last_ok_at, last_fail_at, fail_count, last_latency_ms, PRIMARY KEY(profile_id,url))`，追加到 `syncSchemaDDL`。`sync_state.hub_url` 写入选中的地址。
- 故障切换：
  - 只在传输层错误时触发：`net.OpError`、超时、拒绝连接、DNS 失败；
  - 对其余候选执行 `ProbeRanked`，要求同一 `hub_id`，并且证书指纹校验仍然生效；
  - 切换 `hub_url` 后，**原请求重试一次**；
  - 节流：两次故障切换至少间隔 30s；
  - **HTTP 4xx/5xx 与 TLS 指纹不一致绝不触发切换**（后者是安全事件，必须直接报错）。
- P1（可选）：当前处在低 Rank 地址、且距上次探测超过 30 分钟时，在 `PushPull` 开头后台重新探测，以便切回更好的地址。
- 绑定类型 `SyncStatus` **不加字段**，避免与 Lane 9 的代码生成耦合。

### 4.5 GitHub Actions Android APK 构建（Lane 8）

#### 4.5.1 工作流 `.github/workflows/mobile-android.yml`

```yaml
name: Mobile Android APK
"on":
  workflow_dispatch:
    inputs:
      signing:
        description: "release=使用仓库签名密钥；debug=调试签名（不可覆盖升级）"
        type: choice
        options: [release, debug]
        default: release
  push:
    branches: [main]
    paths: &mobile-paths
      - "mobile/android-widget/**"
      - "internal/mobilebridge/**"
      - "internal/widgets/**"
      - "testdata/widgets/**"
      - "web/src/**"
      - "web/mygo.config.ts"
      - "tools/mobile/**"
      - ".github/workflows/mobile-android.yml"
  pull_request:
    paths: *mobile-paths
permissions:
  contents: read
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true
jobs:
  widget-logic:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v7
        with: { persist-credentials: false }
      - name: Kotlin widget logic vs shared vectors
        run: ./tools/mobile/native-logic-test.sh kotlin
  apk:
    needs: widget-logic
    runs-on: ubuntu-latest
    timeout-minutes: 45
    # 注意：这里不设 CGO_ENABLED=0。MyGo 构建 android 时自行设置 CGO_ENABLED=1（NDK clang）。
    steps:
      - uses: actions/checkout@v7
        with: { persist-credentials: false }
      - name: Select runner-preinstalled JDK 17
        # runner 机器变量在 shell 中可见，但不在 ${{ env }} 上下文中，所以必须在 step 里导出
        run: echo "JAVA_HOME=$JAVA_HOME_17_X64" >> "$GITHUB_ENV"
      - uses: actions/setup-go@v7
        with: { go-version-file: web/go.mod, cache: true }
      - uses: actions/setup-node@v7
        with: { node-version: "26.13.1" }
      - uses: oven-sh/setup-bun@v2.2.0
        with: { bun-version: "1.4.5" }
      - name: Guard desktop/server stay CGO_ENABLED=0
        run: grep -q "CGO_ENABLED: '0'" .github/workflows/ci.yml
      - name: Pin Android SDK components (runner preinstalled SDK; no third-party actions)
        run: |
          yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --install \
            "platforms;android-35" "build-tools;35.0.0" "ndk;${ANDROID_NDK_VERSION}"
          echo "ANDROID_NDK_HOME=$ANDROID_HOME/ndk/${ANDROID_NDK_VERSION}" >> "$GITHUB_ENV"
        env:
          ANDROID_NDK_VERSION: "<由 Lane 8 填入已验证的 NDK 版本号>"
      - run: bun install --frozen-lockfile
        working-directory: web
      - name: Decode signing key (release only, never on fork PRs)
        if: ${{ (github.event_name == 'workflow_dispatch' && inputs.signing == 'release') || github.event_name == 'push' }}
        env:
          KEYSTORE_B64: ${{ secrets.YUNSHU_ANDROID_KEYSTORE_B64 }}
        run: |
          test -n "$KEYSTORE_B64" || { echo "::error::missing YUNSHU_ANDROID_KEYSTORE_B64"; exit 1; }
          echo "$KEYSTORE_B64" | base64 -d > "$RUNNER_TEMP/yunshu-release.jks"
          echo "YUNSHU_ANDROID_KEYSTORE=$RUNNER_TEMP/yunshu-release.jks" >> "$GITHUB_ENV"
      - name: Build APK
        env:
          YUNSHU_ANDROID_KEY_ALIAS: ${{ secrets.YUNSHU_ANDROID_KEY_ALIAS }}
          MYGO_ANDROID_KEYSTORE_PASSWORD: ${{ secrets.MYGO_ANDROID_KEYSTORE_PASSWORD }}
          MYGO_ANDROID_KEY_PASSWORD: ${{ secrets.MYGO_ANDROID_KEY_PASSWORD }}
          YUNSHU_ANDROID_VERSION_CODE: ${{ github.run_number }}
        run: ./tools/mobile/build-android.sh --apk
      - name: Verify APK (receivers, classes, resources, minSdk, signer)
        env:
          YUNSHU_ANDROID_CERT_SHA256: ${{ vars.YUNSHU_ANDROID_CERT_SHA256 }}
        run: ./tools/mobile/verify-android-apk.sh web/build/android/*.apk
      - name: Checksums
        run: sha256sum web/build/android/*.apk | tee web/build/android/SHA256SUMS
      - uses: actions/upload-artifact@v7
        with:
          name: yunshu-android-${{ github.sha }}
          path: |
            web/build/android/*.apk
            web/build/android/SHA256SUMS
          if-no-files-found: error
          retention-days: 14
```

- `MyGo` 的产物路径为 `<out>/android/<slug>-<version>.apk`；`mygo.config.ts` 中 `out: "build"`，所以是 `web/build/android/yunshu-1.0.0.apk`。Lane 8 必须以实际产物路径为准，并同步修改上面的 glob。
- 新增第三方 action（如果确有必要）必须 pin 到完整 commit SHA 并注释版本号。优先使用 runner 预装的 Android SDK 与 JDK 17。

#### 4.5.2 iOS 编译检查 `.github/workflows/mobile-ios-check.yml`（P1，同由 Lane 8 负责）

运行环境为 `macos-latest`，执行以下步骤：

1. 用 iOS SDK 做类型检查：`xcrun --sdk iphoneos swiftc -typecheck -parse-as-library -target arm64-apple-ios17.0 mobile/ios-widget/YunshuWidgets/*.swift`。
2. 执行 `./tools/mobile/native-logic-test.sh swift`，在 macOS 上编译运行纯 Foundation 的状态逻辑测试。

#### 4.5.3 修复构建暂存（F10，`tools/mobile/stage-android-widgets.sh`，由 `build-android.sh` 在 `mygo build` 之前调用）

```bash
# 目标：MyGo 宿主工程的 :mygo 库模块。插件依赖（Glance）和 YunshuMobilePlugin.kt 都在这个模块中。
HOST="web/.mygo/android/mygo/src/main"
rm -rf "$HOST/java/app/yunshu/widgets" "$HOST/res/xml/yunshu_widget_"*.xml "$HOST/res/drawable/ic_ys_"*.xml "$HOST/res/values/yunshu_widget_strings.xml"
mkdir -p "$HOST/java/app/yunshu/widgets" "$HOST/res/xml" "$HOST/res/drawable" "$HOST/res/values"
cp mobile/android-widget/*.kt mobile/android-widget/logic/*.kt "$HOST/java/app/yunshu/widgets/"   # 不拷贝 test/
cp mobile/android-widget/res/xml/*.xml "$HOST/res/xml/"
cp mobile/android-widget/res/drawable/*.xml "$HOST/res/drawable/" 2>/dev/null || true
cp mobile/android-widget/res/values/strings.xml "$HOST/res/values/yunshu_widget_strings.xml"     # 改名，避免覆盖宿主自带的 strings.xml
```

依据：MyGo 的 `project()` 只写模板文件，不删除额外文件；它在构建开始时创建目录树，所以在干净的 runner 上**预先创建目录**同样有效。`writeKotlin` 只清理 `dev/mygo/Plugin_*`。

另外：`.gitignore` 追加 `web/.mygo/`；删除指向 `dist/mobile/android/overlay` 的旧逻辑；`--check-only` 增加对暂存目标的写权限检查。

#### 4.5.4 签名与可升级性（F11）

- `web/mygo.config.ts` 的 `android` 段改为由环境变量驱动：

  ```ts
  ...(process.env.YUNSHU_ANDROID_KEYSTORE
    ? { keystore: process.env.YUNSHU_ANDROID_KEYSTORE, keyAlias: process.env.YUNSHU_ANDROID_KEY_ALIAS ?? "yunshu" }
    : {}),
  ...(process.env.YUNSHU_ANDROID_VERSION_CODE
    ? { versionCode: 1_000_000 + Number(process.env.YUNSHU_ANDROID_VERSION_CODE) }
    : {}),
  ```

  密码通过 MyGo 的环境变量 `MYGO_ANDROID_KEYSTORE_PASSWORD` 与 `MYGO_ANDROID_KEY_PASSWORD` 传入。
- `verify-android-apk.sh` 用 `apksigner verify --print-certs` 输出证书 SHA-256，并与仓库变量 `YUNSHU_ANDROID_CERT_SHA256` 比对；不一致时失败，确保每次产物都能覆盖升级。
- `applicationId` 来自 `identifier = app.yunshu.desktop`。**首次分发前必须冻结**，之后变更等同于一个新 App，本机账本无法迁移（见 §7.4 Q2）。
- fork 发起的 PR 拿不到 secrets：只构建、验证类和资源，产物命名为 `-debugsigned`，保留 3 天，并在 Step Summary 中标注「不可覆盖升级，勿安装」。

#### 4.5.5 `verify-android-apk.sh` 断言清单

所有检查使用 `$ANDROID_HOME/cmdline-tools/latest/bin/apkanalyzer`：

- `manifest print` 中存在以下 receiver：
  - `app.yunshu.widgets.QuickSpendWidgetReceiver`
  - `app.yunshu.widgets.BudgetRunwayWidgetReceiver`
  - `app.yunshu.widgets.UpcomingBillsWidgetReceiver`
  - `app.yunshu.widgets.QuickCapsuleWidgetReceiver`
  - `app.yunshu.widgets.PanoramaWidgetReceiver`
- 存在 `QuickEntryTileService`，并带 `BIND_QUICK_SETTINGS_TILE` 权限。
- `dex packages --defined-only` 中包含 `app.yunshu.widgets.WidgetDisplayLogic` 与各个 `*GlanceWidget` 类。
- `resources names --type xml` 中包含全部 `yunshu_widget_*`。
- `manifest min-sdk` 等于 26。
- APK 小于 80MB（超出只告警）。

---

## 5. Widget Visual Spec v2：纸面墨韵与金属仪表

### 5.1 设计原则

1. **一眼知冷暖，一键能记账**：每个形态最多 1 个主数字和 3 个次级元素，不放折线图，不堆文字。
2. **纸与墨**：
   - 浅色是温润宣纸面（`#FAF9F6`），配墨色数字（`#141519`）；
   - 深色是深邃石墨（`#151922`），配月白数字（`#F4F5F7`）；
   - 唯一的强调色是克制的钴蓝；
   - 超支用朱砂红（`#C83232`），作为「印章」式的警示，只在超支时出现。
3. **金属仪表**：精度感来自 1px 发丝边框、25%、50%、75% 刻度，以及墨色时间游标，**不用渐变、不用发光**。
4. **数字是主角**：全部金额使用等宽数字（tabular），不截断。字号按长度分档（§5.2.3）。
5. **未知不等于 0**：未知时显示温和的引导（「未设预算 · 去设置」），绝不显示 `¥0.00`。
6. **锁屏零金额**：锁屏只显示比率与计数（§5.5.6）。

### 5.2 Token（亮与暗双主题；已用 WCAG 2.x 相对亮度公式实算）

#### 5.2.1 颜色

| Token | 浅色（纸） | OKLCH | 深色（墨） | OKLCH | 用途与对比度（相对 surface / well） |
| --- | --- | --- | --- | --- | --- |
| `w.surface` | `#FAF9F6` | `oklch(0.982 0.004 91)` | `#151922` | `oklch(0.214 0.019 266)` | 组件底面 |
| `w.well` | `#F0EFE9` | — | `#1E2431` | — | 芯片与内嵌槽 |
| `w.ink` | `#141519` | `oklch(0.196 0.008 274)` | `#F4F5F7` | `oklch(0.970 0.003 265)` | 主数字与主文本：浅 17.33 / 15.84，深 16.12 / 14.24 |
| `w.ink2` | `#61646F` | `oklch(0.504 0.018 274)` | `#969EAE` | `oklch(0.698 0.025 264)` | 标签与元信息：浅 5.60 / 5.12，深 6.53 / 5.77 |
| `w.hairline` | `#E6E6E3` | — | `#2A2D35` | — | 分隔线与刻度（非文本） |
| `w.track` | `#E6E4DC` | `oklch(0.918 0.011 95)` | `#2A3140` | `oklch(0.313 0.029 265)` | 跑道底槽 |
| `w.accent` | `#0066E6` | `oklch(0.542 0.210 259)` | `#4DA3FF` | `oklch(0.705 0.159 252)` | 进度填充；深色下也作文本（6.70 / 5.92） |
| `w.accentText` | `#0058C7` | `oklch(0.488 0.188 259)` | `#4DA3FF` | — | 浅色强调文本：6.19 / 5.66 |
| `w.positive` | `#127A43` | `oklch(0.511 0.124 153)` | `#34D399` | `oklch(0.773 0.153 163)` | 收入与同步正常：浅 5.13 / 4.69，深 9.15 |
| `w.negative`（朱砂） | `#C83232` | `oklch(0.551 0.187 26)` | `#FB7185` | `oklch(0.719 0.169 13)` | 超支与冲突：浅 5.04 / 4.61，深 6.53 / 5.77 |
| `w.warning`（填充） | `#B45309` | `oklch(0.555 0.146 49)` | `#FBBF24` | `oklch(0.837 0.164 84)` | 快于时间、临期**填充**（浅色相对 well 只有 4.36，**不得用作 well 上的文本**） |
| `w.warningText` | `#9A4708` | `oklch(0.497 0.129 49)` | `#FBBF24` | — | 警示文本：浅 6.08 / 5.56，深 10.54 |
| `w.cursor` | 同 `w.ink` | — | 同 `w.ink` | — | 时间游标 |
| `w.cursorHalo` | 同 `w.surface` | — | 同 `w.surface` | — | 游标两侧各 1.5dp 光晕 |
| `w.cat1`–`w.cat8` | 沿用 `--cat-1`–`--cat-8`（浅） | — | 沿用 `--cat-1`–`--cat-8`（深） | — | 分类色点，`category_tone` 取 0–7 对应 `cat(tone+1)`；`-1`（未归类）用 `w.warning` |

**非文本对比度**（WCAG 1.4.11，要求不低于 3:1）：

- 填充相对跑道底槽：浅色 accent 4.08、positive 4.24、negative 4.17、warning 3.94；深色 4.96、6.78、4.84、7.80。
- 游标为墨色，深色模式下墨色相对填充只有 1.5–2.5:1，因此**必须**带 `w.cursorHalo`：surface 相对填充在浅色为 4.77–5.13，在深色为 6.53–10.54。游标上下各伸出跑道 4dp，伸出部分相对 surface 的对比度为 17.33（浅）和 16.12（深）。
- 强调色固定为钴蓝：OS 小组件无法跟随 App 内自定义强调色，画廊也必须使用 `--w-accent`，**不得**使用 `--primary`。

#### 5.2.2 字阶（数字一律等宽）

| Token | iOS（pt） | Android（sp，Glance） | Web 画廊（px） | 用途 |
| --- | --- | --- | --- | --- |
| `w.num.hero` | 34 semibold + `.monospacedDigit()` | 30，`FontWeight.Medium` | 34 / 600 / `tabular-nums` | Large 主数字 |
| `w.num.kpi` | 28 semibold | 26 Medium | 28 | Small、Medium 主数字 |
| `w.num.sub` | 17 semibold | 16 Medium | 17 | 今日、可花、跑道金额 |
| `w.text.title` | 13 semibold | 13 Medium | 13 / 600 | 卡片标题 |
| `w.text.body` | 13 regular | 13 Normal | 13 | 列表项 |
| `w.text.caption` | 11 medium | 11 Medium | 11 / 500 | 标签与元信息（**最小字号**） |

- 字体：iOS 使用系统字体（SF Pro 与 PingFang SC），**不用** `.rounded`，以保持克制。Android 使用系统 Roboto（数字本身就是等宽）与 Noto Sans CJK。Web 使用 `--font-sans` 加 `.num`。
- 截断：
  - 金额永不截断：iOS 使用 `.lineLimit(1).minimumScaleFactor(0.55)`；Android 和画廊使用 §5.2.3 的分档规则；
  - 商户与标题在尾部截断（`…`）；
  - 分类名最多 4 个汉字。

#### 5.2.3 金额字号分档（Android 与画廊共用，并有向量测试）

金额文本的长度 L 以 Unicode 码点计（`¥` 和千分位逗号都算 1）：

| L | 主数字字号 |
| --- | --- |
| ≤ 9 | `kpi`（26sp 或 28px） |
| ≤ 11 | 22 |
| ≤ 13 | 19 |
| 其他 | 16 |

测试向量：`¥38.50` → kpi，`¥3,251.40` → kpi，`¥13,251.40` → 22，`¥1,234,567.89` → 19，`¥12,345,678.90` → 16，`¥••••` → kpi。

#### 5.2.4 间距、圆角与动效

- 4dp 网格。内边距：Small 为 14，Medium 和 Large 为 16；iOS 使用系统默认 content margins。区块间距：8（Small）或 12（Medium、Large）。
- 圆角：
  - 外框使用系统值：Android 12 及以上用 `system_app_widget_background_radius`，更低版本回退到 20dp；iOS 由 `containerBackground` 自动处理；
  - 内部：芯片 10，内嵌槽 12，跑道和胶囊为全圆角；
  - 画廊外框：`--w-radius-frame: 22px`。
- 跑道几何：

  | 形态 | 槽高 | 游标宽 | 游标上下伸出 | 光晕 | 刻度 |
  | --- | --- | --- | --- | --- | --- |
  | Medium | 8dp | 2dp | 各 4dp | 两侧各 1.5dp | 25、50、75% 处，1dp 宽 `w.hairline`，高为槽高的一半 |
  | Large | 10dp | 2dp | 各 4dp | 两侧各 1.5dp | 同上 |

  填充最小宽度等于槽高，保证 1% 也能看到一个圆点。
- 动效：OS 小组件只使用系统过渡。画廊切换状态时用 `--m-in`（160ms）加 `--m-ease-enter`；`prefers-reduced-motion` 时瞬时切换。

### 5.3 `WidgetSnapshotV1` 的 v2 向下兼容扩展

#### 5.3.1 兼容规则

1. `schema_version` **保持为 1**。所有扩展都是加性的，旧字段的语义不变（v1 的 `safe_to_spend_*` 仍然表示 `max(0, limit − month)`）。
2. 读取方（Go 的 `UnmarshalJSON`、Kotlin 的 `optX`、Swift 的 `Codable`）忽略未知键。**Swift 新增属性必须是 Optional**，否则旧快照解码会失败。
3. 写入方的字段顺序：v1 字段的顺序不变，v2 字段**追加在各对象末尾**（`marshalOrderedObject`）。
4. 可空金额：`*_minor` 未知时**省略**（与 v1 一致）；`sync_summary.hub_reachable` 例外，未知时**显式写 `null`**。
5. **遮罩只遮已知金额**（I2）：未知时的占位文本（「未设预算」「—」「金额待定」）保留原样。这修正了 v1 把「未设预算」也替换成 `¥••••` 的问题。

#### 5.3.2 字段表（v2 新增部分；「遮罩」一列指 `privacy_masked=true` 时的处理）

| 位置 | 字段 | 类型 | 遮罩 | 语义 |
| --- | --- | --- | --- | --- |
| 根 | `content_rev` | `^[0-9a-f]{16}$` | 保留（遮罩版本取不同值） | 输入指纹（§3.3.1） |
| 根 | `timezone` | `"Asia/Shanghai"` | 保留 | — |
| 根 | `producer` | `desktop`、`yunshud`、`cli`、`mobile` | 保留 | 用于诊断 |
| 根 | `upcoming_horizon_days` | 7 或 14 | 保留 | 账单窗口 |
| `today` | `daily_allowance_minor` | int64? | **剥离** | 今日起始可花额度，`floor(max(0, limit − spent_before_today) / days_left)`，日内不变 |
| `today` | `daily_allowance_text` | string | 遮罩 | — |
| `today` | `daily_safe_minor` | int64?（可为负） | **剥离** | 今日剩余可花，等于 allowance 减今日支出；`exhausted` 时为 0 |
| `today` | `daily_safe_text` | string | 遮罩 | `¥125.44`、`-¥12.50`、`¥0.00` 或 `未设预算` |
| `today` | `daily_safe_state` | `unknown`、`available`、`over_today`、`exhausted` | 保留 | 见 §5.3.3 |
| `today` | `today_entry_count` | int | 保留 | 今日已确认的支出加退款笔数 |
| `today` | `excluded_count` | int | 保留 | 本月无法换算成报告币种、因而未计入的已确认笔数 |
| `today` | `last_account_id` / `last_account_name` | string（可为空串） | 保留（**锁屏不得展示**） | 最近一笔手工记账（`source_id` 匹配 `src_manual_[0-9]*` 中 `rowid` 最大者）所用的账户 |
| `budget` | `used_bp` | int | 保留 | `round_half_up(spent·10000 / limit)`，用 `big.Int` 计算防止溢出 |
| `budget` | `month_elapsed_bp` | int，0–10000 | 保留 | `floor(day·10000 / days_in_month)` |
| `budget` | `month_elapsed_pct` | int，0–100 | 保留 | `floor(day·100 / days_in_month)` |
| `budget` | `day_of_month` / `days_in_month` / `days_left` | int | 保留 | `days_left = days_in_month − day + 1`，含今日，至少为 1 |
| `budget` | `pace` | `unknown`、`under`、`on_track`、`ahead`、`over` | 保留 | 见 §5.3.3 |
| `budget` | `remaining_minor` | int64?（有符号） | **剥离** | `limit − spent`，负数表示已超支 |
| `budget.top_categories[]` | `used_bp`、`category_tone` | int；`-1` 到 7 | 保留 | 色调算法与 `web/src/lib/category-palette.ts` 一致 |
| `upcoming_bills[]` | `deep_link` | string | 保留（不得含金额） | `yunshu://subscriptions?id=…` 或 `yunshu://recurring?id=…` |
| `upcoming_bills[]` | `urgency` | `due_today`、`within_3d`、`later` | 保留 | `days_left` 为 0、1–3、其余 |
| `recent_entries[]` | `category_id`、`category_tone`、`occurred_at` | string、int、RFC3339 | 保留 | — |
| `quick_presets[]` | `amount_minor` | int64? | **剥离** | 预设金额。**`label` 禁止包含金额**，由 UI 自行拼接 |
| `quick_presets[]` | `account_id`、`confirm`、`category_tone` | string、bool、int | 保留 | 遮罩时 `deep_link` 必须重新生成，**不含** `amount_minor` |
| `sync_summary` | `hub_reachable` | bool 或 null | 保留 | `local_only` 时为 null；最近一次同步成功（`idle` 或 `syncing` 且有 `last_synced_at`）为 true；`error` 或 `revoked` 为 false |
| `sync_summary` | `issue` | `none`、`conflict`、`revoked`、`error`、`disconnected` | 保留 | 按冲突数大于 0、`status=revoked`、`error`、`disconnected` 的顺序判定 |

`WidgetPrefs` 的 v2 新增字段（绑定类型，由 Lane 3 修改 Go，Lane 9 负责代码生成）：

- `lock_screen_amounts`：bool，默认 false；
- `upcoming_horizon_days`：7 或 14，默认 14；
- `quick_presets[]` 增加 `amount_minor`、`account_id`、`confirm`。

#### 5.3.3 派生规则（`internal/widgets/metrics.go`，纯整数运算）

```text
day, dim := 上海日历中的 asOf；daysLeft := dim − day + 1
budgetComplete := budget.state == "complete"（报告币种下存在已启用的总预算）
usedBP   := budgetComplete ? round_half_up(spent·10000/limit) : 不输出
elapsedBP:= floor(day·10000/dim)
pace :=
  !budgetComplete             → "unknown"
  usedBP ≥ 10000              → "over"
  usedBP − elapsedBP ≥ +500   → "ahead"     （比时间快 5 个百分点以上）
  usedBP − elapsedBP ≤ −1000  → "under"
  否则                        → "on_track"
spentBeforeToday := max(0, month − today)
if !budgetComplete:                  daily_safe_state="unknown"；不输出 allowance 与 safe 两个 _minor；text="未设预算"
elif limit − spentBeforeToday ≤ 0:   allowance=0；safe=0；state="exhausted"
else: allowance = floor((limit − spentBeforeToday) / daysLeft)；safe = allowance − today
      state = safe ≥ 0 ? "available" : "over_today"
```

#### 5.3.4 金额口径与桌面对齐（F5）

- 报告币种为 CNY 时，`month_expense_minor` 与 `today_expense_minor` 改用 `store.Dataset(asOf)` 的 `Sum` 计算（有效人民币：结算价加 FX 兜底），**必须**与 `Today().Data.Mtd.TotalMinor` 相等。无法换算的条目计入 `excluded_count`。
- 报告币种不是 CNY 时，保留 v1 的同币种 SQL 路径。
- 显示层继续保留 v1 的「负数显示为 0」行为（退款大于支出时）。这是**有意保留的差异**，在测试中显式断言。

#### 5.3.5 JSON Schema（draft 2020-12，节选 v2 部分）

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://yunshu.local/schema/widget_snapshot.v1.json",
  "type": "object",
  "required": ["schema_version","generated_at","as_of_date","stale_after_sec","currency","privacy_masked","today","budget","upcoming_bills","recent_entries","quick_presets","sync_summary"],
  "properties": {
    "schema_version": {"const": 1},
    "content_rev": {"type": "string", "pattern": "^[0-9a-f]{16}$"},
    "timezone": {"const": "Asia/Shanghai"},
    "producer": {"enum": ["desktop","yunshud","cli","mobile"]},
    "upcoming_horizon_days": {"enum": [7, 14]},
    "privacy_masked": {"type": "boolean"},
    "today": {"type": "object", "properties": {
      "daily_allowance_minor": {"$ref": "#/$defs/minor"},
      "daily_safe_minor": {"type": "integer"},
      "daily_safe_text": {"type": "string"},
      "daily_safe_state": {"enum": ["unknown","available","over_today","exhausted"]},
      "today_entry_count": {"type": "integer", "minimum": 0},
      "excluded_count": {"type": "integer", "minimum": 0},
      "last_account_id": {"type": "string"},
      "last_account_name": {"type": "string"}}},
    "budget": {"type": "object", "properties": {
      "used_bp": {"type": "integer", "minimum": 0},
      "month_elapsed_bp": {"type": "integer", "minimum": 0, "maximum": 10000},
      "month_elapsed_pct": {"type": "integer", "minimum": 0, "maximum": 100},
      "day_of_month": {"type": "integer", "minimum": 1, "maximum": 31},
      "days_in_month": {"type": "integer", "minimum": 28, "maximum": 31},
      "days_left": {"type": "integer", "minimum": 1, "maximum": 31},
      "pace": {"enum": ["unknown","under","on_track","ahead","over"]},
      "remaining_minor": {"type": "integer"}}},
    "sync_summary": {"type": "object", "required": ["hub_reachable","issue"], "properties": {
      "hub_reachable": {"type": ["boolean","null"]},
      "issue": {"enum": ["none","conflict","revoked","error","disconnected"]}}}
  },
  "allOf": [{
    "if": {"properties": {"privacy_masked": {"const": true}}},
    "then": {"properties": {
      "today": {"propertyNames": {"not": {"pattern": "_minor$"}}},
      "budget": {"propertyNames": {"not": {"pattern": "_minor$"}}},
      "upcoming_bills": {"items": {"propertyNames": {"not": {"pattern": "_minor$"}}}},
      "recent_entries": {"items": {"propertyNames": {"not": {"pattern": "_minor$"}}}},
      "quick_presets": {"items": {"propertyNames": {"not": {"pattern": "_minor$"}},
                                  "properties": {"deep_link": {"not": {"pattern": "(amount_minor|amount)="}}}}}}}
  }],
  "$defs": {"minor": {"type": "integer"}}
}
```

规范化测试助手（Go、TS 各一份）：`AssertNoMinorKeys(raw)` 递归检查 JSON 中所有键都不匹配 `_minor$`，并且全文不含 `amount_minor=`。遮罩快照必须通过这项检查。

#### 5.3.6 黄金样例（Lane 3 以此为准写入 `testdata/widgets/snapshot_v2_normal.json` 与 `snapshot_v2_masked.json`；`content_rev` 和 `generated_at` 允许由测试替换为占位值）

正常态（2026-12-15，预算 ¥6,000，已用 ¥3,251.40，今日 ¥38.50）：

```json
{
  "schema_version": 1,
  "generated_at": "2026-12-15T10:02:11+08:00",
  "as_of_date": "2026-12-15",
  "stale_after_sec": 3600,
  "currency": "CNY",
  "privacy_masked": false,
  "today": {
    "state": "complete",
    "month_expense_minor": 325140, "month_expense_text": "¥3,251.40",
    "today_expense_minor": 3850, "today_expense_text": "¥38.50",
    "safe_to_spend_minor": 274860, "safe_to_spend_text": "¥2,748.60",
    "pending_count": 2,
    "daily_allowance_minor": 16394, "daily_allowance_text": "¥163.94",
    "daily_safe_minor": 12544, "daily_safe_text": "¥125.44", "daily_safe_state": "available",
    "today_entry_count": 3, "excluded_count": 0,
    "last_account_id": "acct_wechat", "last_account_name": "微信支付"
  },
  "budget": {
    "state": "complete", "limit_minor": 600000, "spent_minor": 325140, "used_percent": 54,
    "remaining_text": "剩余 ¥2,748.60",
    "top_categories": [
      {"category_id": "cat_food", "name": "餐饮", "used_percent": 82, "spent_text": "¥1,230.00", "status": "warning", "used_bp": 8200, "category_tone": 1},
      {"category_id": "cat_transport", "name": "交通", "used_percent": 35, "spent_text": "¥280.00", "status": "ok", "used_bp": 3500, "category_tone": 5},
      {"category_id": "cat_shopping", "name": "购物", "used_percent": 21, "spent_text": "¥420.00", "status": "ok", "used_bp": 2100, "category_tone": 2}
    ],
    "used_bp": 5419, "month_elapsed_bp": 4838, "month_elapsed_pct": 48,
    "day_of_month": 15, "days_in_month": 31, "days_left": 17,
    "pace": "ahead", "remaining_minor": 274860
  },
  "upcoming_bills": [
    {"id": "sub_icloud", "kind": "subscription", "title": "iCloud+ · 200GB", "due_date": "2026-12-15", "days_left": 0, "amount_minor": 2100, "amount_text": "¥21.00", "currency": "CNY", "deep_link": "yunshu://subscriptions?id=sub_icloud", "urgency": "due_today"},
    {"id": "rcf_rent", "kind": "recurring", "title": "房租", "due_date": "2026-12-17", "days_left": 2, "amount_minor": 450000, "amount_text": "¥4,500.00", "currency": "CNY", "deep_link": "yunshu://recurring?id=rcf_rent", "urgency": "within_3d"},
    {"id": "sub_netflix", "kind": "subscription", "title": "Netflix", "due_date": "2026-12-21", "days_left": 6, "amount_minor": 6800, "amount_text": "¥68.00", "currency": "CNY", "deep_link": "yunshu://subscriptions?id=sub_netflix", "urgency": "later"}
  ],
  "recent_entries": [
    {"entry_id": "led_03", "merchant": "全家便利店", "category_name": "购物", "direction": "expense", "amount_minor": 1600, "amount_text": "-¥16.00", "status": "confirmed", "business_date": "2026-12-15", "category_id": "cat_shopping", "category_tone": 2, "occurred_at": "2026-12-15T12:41:00+08:00"},
    {"entry_id": "led_02", "merchant": "地铁", "category_name": "交通", "direction": "expense", "amount_minor": 400, "amount_text": "-¥4.00", "status": "confirmed", "business_date": "2026-12-15", "category_id": "cat_transport", "category_tone": 5, "occurred_at": "2026-12-15T09:02:00+08:00"},
    {"entry_id": "led_01", "merchant": "瑞幸咖啡", "category_name": "餐饮", "direction": "expense", "amount_minor": 1850, "amount_text": "-¥18.50", "status": "confirmed", "business_date": "2026-12-15", "category_id": "cat_food", "category_tone": 1, "occurred_at": "2026-12-15T08:31:00+08:00"},
    {"entry_id": "led_00", "merchant": "盒马", "category_name": "购物", "direction": "expense", "amount_minor": 8630, "amount_text": "-¥86.30", "status": "confirmed", "business_date": "2026-12-14", "category_id": "cat_shopping", "category_tone": 2, "occurred_at": "2026-12-14T19:20:00+08:00"},
    {"entry_id": "led_p1", "merchant": "美团外卖", "category_name": "餐饮", "direction": "expense", "amount_minor": 3200, "amount_text": "-¥32.00", "status": "pending", "business_date": "2026-12-14", "category_id": "cat_food", "category_tone": 1, "occurred_at": "2026-12-14T12:10:00+08:00"}
  ],
  "quick_presets": [
    {"id": "preset_food", "label": "餐饮", "direction": "expense", "category_id": "cat_food", "deep_link": "yunshu://quick-add?direction=expense&category=cat_food&account=acct_wechat&confirm=1&source=widget", "account_id": "acct_wechat", "confirm": true, "category_tone": 1},
    {"id": "preset_coffee", "label": "咖啡", "direction": "expense", "category_id": "cat_food", "deep_link": "yunshu://quick-add?direction=expense&category=cat_food&account=acct_wechat&amount_minor=1800&confirm=1&source=widget", "amount_minor": 1800, "account_id": "acct_wechat", "confirm": true, "category_tone": 1},
    {"id": "preset_transport", "label": "交通", "direction": "expense", "category_id": "cat_transport", "deep_link": "yunshu://quick-add?direction=expense&category=cat_transport&confirm=1&source=widget", "account_id": "", "confirm": true, "category_tone": 5},
    {"id": "preset_income", "label": "记收入", "direction": "income", "category_id": "", "deep_link": "yunshu://quick-add?direction=income&confirm=1&source=widget", "account_id": "", "confirm": true, "category_tone": 6}
  ],
  "sync_summary": {"mode": "paired", "status": "idle", "last_synced_at": "2026-12-15T10:01:47+08:00", "pending_push_count": 0, "open_conflicts_count": 0, "hub_reachable": true, "issue": "none"},
  "content_rev": "9f2c4e1ab07d3355",
  "timezone": "Asia/Shanghai",
  "producer": "desktop",
  "upcoming_horizon_days": 14
}
```

> 核算：`spent_before_today = 325140 − 3850 = 321290`；`allowance = floor((600000 − 321290) / 17) = floor(278710 / 17) = 16394`；`safe = 16394 − 3850 = 12544`；`used_bp = (325140·10000 + 300000) / 600000 = 5419`（取整）；`elapsed_bp = floor(15·10000 / 31) = 4838`；两者相差 581，大于等于 500，所以 `pace = ahead`。

遮罩态（只列出差异；其余字段与正常态完全一致，`content_rev` 取不同的值）：

```json
{
  "privacy_masked": true,
  "today": {"state": "complete", "month_expense_text": "¥••••", "today_expense_text": "¥••••", "safe_to_spend_text": "¥••••", "pending_count": 2,
            "daily_allowance_text": "¥••••", "daily_safe_text": "¥••••", "daily_safe_state": "available", "today_entry_count": 3, "excluded_count": 0,
            "last_account_id": "acct_wechat", "last_account_name": "微信支付"},
  "budget": {"state": "complete", "used_percent": 54, "remaining_text": "剩余 ¥••••", "top_categories": [{"category_id": "cat_food", "name": "餐饮", "used_percent": 82, "spent_text": "¥••••", "status": "warning", "used_bp": 8200, "category_tone": 1}],
             "used_bp": 5419, "month_elapsed_bp": 4838, "month_elapsed_pct": 48, "day_of_month": 15, "days_in_month": 31, "days_left": 17, "pace": "ahead"},
  "quick_presets": [{"id": "preset_coffee", "label": "咖啡", "direction": "expense", "category_id": "cat_food", "deep_link": "yunshu://quick-add?direction=expense&category=cat_food&account=acct_wechat&confirm=1&source=widget", "account_id": "acct_wechat", "confirm": true, "category_tone": 1}],
  "content_rev": "41d07a9e2c55b183"
}
```

（上面的 `top_categories`、`quick_presets` 只展示一项以示意。黄金文件中必须包含全部条目，并逐项去掉 `_minor`。）

### 5.4 统一显示状态机（四端共享向量）

**输入**：从快照扁平化得到的字段，加上当前时间 `now`（iOS 使用 `TimelineEntry.date`）。

**规范算法**（TS、Kotlin、Swift 三处实现必须逐字等价）：

```text
base =
  snapshot 缺失、无法解析或 schema_version ≠ 1          → "unavailable"
  today.state == "empty" && budget.state == "empty"     → "empty"
  否则                                                  → "normal"
rolled_over = (base ≠ unavailable) && as_of_date ≠ shanghaiDate(now)
aged        = (base ≠ unavailable) && sync.mode == "paired" && (now − generated_at) > stale_after_sec   // 严格大于
stale       = rolled_over || aged
status_slot（优先级从高到低）=
  open_conflicts > 0          → "conflict"
  sync.status == "revoked"    → "revoked"
  sync.status == "error"      → "sync_error"
  stale                       → "stale"
  pending_push > 0 || sync.status == "syncing" → "syncing"
  sync.mode == "paired"       → "ok"
  否则                        → "none"
runway_tone =
  budget.state ≠ "complete"   → "neutral"
  used_bp ≥ 10000 或 pace == "over" → "over"     （朱砂）
  pace == "ahead"             → "warning"
  否则                        → "accent"
masked             = privacy_masked
show_pending_badge = pending_count > 0
```

本机单机（`local_only`）只按跨日判断陈旧。原因：快照发布后本机数据不会在 App 之外变化，只按年龄判断会在长时间不打开 App 时误报。HTTP 消费方（Scriptable 等）另外按「最近一次成功拉取超过 2 小时」显示「离线」（附录 B）。

**向量文件** `testdata/widgets/display_state_vectors.json`（Lane 3 拥有），至少包含以下 18 例：

| # | 用例 | 关键输入 | 期望 |
| --- | --- | --- | --- |
| 1 | `normal_local` | 单机、今日、预算正常 | `normal`、`stale=false`、`slot=none`、`tone=accent` |
| 2 | `normal_paired_ok` | 已配对、空闲、新鲜 | `slot=ok` |
| 3 | `empty` | today 与 budget 都为 empty | `base=empty` |
| 4 | `masked` | `privacy_masked=true` | `masked=true`，其余不变 |
| 5 | `rolled_over_local` | `as_of` 为昨天，单机 | `stale=true`、`slot=stale` |
| 6 | `aged_paired` | 已配对，2 小时前生成，同一天 | `stale=true` |
| 7 | `aged_local_not_stale` | 单机，5 小时前生成，同一天 | `stale=false` |
| 8 | `conflict_beats_stale` | 冲突 2 个，且已陈旧 | `slot=conflict` |
| 9 | `revoked` | `sync.status=revoked` | `slot=revoked` |
| 10 | `sync_error` | `sync.status=error` | `slot=sync_error` |
| 11 | `syncing` | `pending_push=3` | `slot=syncing` |
| 12 | `over_budget` | `used_bp=10350` | `tone=over` |
| 13 | `ahead` | `pace=ahead` | `tone=warning` |
| 14 | `no_budget` | `budget.state=partial` | `tone=neutral` |
| 15 | `unavailable` | 快照缺失 | `base=unavailable`、`stale=false`、`slot=none` |
| 16 | `pending_zero` | `pending_count=0` | 不显示徽标 |
| 17 | `boundary_exact_age` | 恰好等于 `stale_after_sec` | 不陈旧 |
| 18 | `midnight` | `now=2026-12-16T00:00:00+08:00`，`as_of=12-15` | `rolled_over=true` |

此外，`category_tone_vectors.json` 必须由 Lane 3 **运行 TS 实现**生成期望值，禁止手填。用例包括：`cat_food=1`、`cat_transport=5`、`cat_shopping=2`、`cat_housing=0`、`cat_subscription=3`、`cat_health=4`、`uncategorized=-1`、空串按 `"other"` 计算的哈希、一个自定义 ASCII id、一个含中文的 id（Go 必须按 UTF-16 码元做 FNV-1a）。

### 5.5 6 种形态的精确版式

#### 5.5.0 尺寸

| 形态 | Android（cell / 最小 dp / Glance 断点） | iOS family（参考 pt，6.1" 机型） | 画廊组件 |
| --- | --- | --- | --- |
| ① 极速记账胶囊 | 2×1、110×40；C(130×48)、W(270×48)；另有 QS 磁贴 | `systemSmall`「快捷模式」158×158；Control（iOS 18）；锁屏 `accessoryCircular` 入口 | `QuickCapsulePreview` |
| ② 今日与月度脉搏 | 2×2、110×110；S(130×110) | `systemSmall` 158×158 | `PulsePreview` |
| ③ 预算跑道与时间游标 | 4×2、250×110；M(270×110) | `systemMedium` 338×158 | `RunwayPreview` |
| ④ 即将扣款倒计时 | 4×2（另有 2×2）；S、M | `systemSmall`、`systemMedium` | `UpcomingPreview` |
| ⑤ 账本全景卡 | 4×4、250×250；L(270×250) | `systemLarge` 338×354 | `PanoramaPreview` |
| ⑥ 锁屏微件 | Android 手机无锁屏小组件，由 QS 磁贴副标题承担（只显示比率） | `accessoryCircular` 76×76、`accessoryRectangular` 172×76、`accessoryInline` | `LockScreenPreview` |

下面的线框只示意布局（CJK 字符宽度会导致对齐偏差），以尺寸表和元素表为准。图标一律使用 SF Symbols、Material vector drawable 或 lucide，**禁止 emoji**。

#### 5.5.1 ① 极速记账胶囊

```text
Android 2×1（C）                              Android 4×1（W）
╭──────────────────────────╮                 ╭──────────────────────────────────────────────╮
│ [+]  记一笔 · 微信支付    │                 │ [+] 记一笔 · 微信支付  │ 餐饮 │ 咖啡 │ 交通 │
╰──────────────────────────╯                 ╰──────────────────────────────────────────────╯
iOS systemSmall「快捷模式」（iOS 17 交互按钮）
┌────────────────────────┐
│ 记一笔 · 微信支付       │  w.text.caption、ink2
│ ┌────────┐ ┌────────┐  │
│ │ + 餐饮 │ │ + 咖啡 │  │  well 底的芯片，圆角 10，触控区不小于 44pt
│ └────────┘ └────────┘  │
│ ┌────────┐ ┌────────┐  │
│ │ + 交通 │ │ +收入  │  │  收入芯片用 w.positive 文本
│ └────────┘ └────────┘  │
└────────────────────────┘
```

| 元素 | 字段 | 点击 |
| --- | --- | --- |
| 主胶囊 | `today.last_account_name`（为空时显示「默认账户」） | `yunshu://quick-add?account=<last_account_id>&confirm=1&source=widget` |
| 预设芯片（W 与 iOS 小尺寸） | `quick_presets[0..3]`；未遮罩且 `amount_minor` 存在时芯片显示「咖啡 ¥18」 | 对应的 `deep_link`（iOS 用 `Button(intent: QuickAddAppIntent(...))`，`openAppWhenRun=true`） |

状态：胶囊本身不展示金额。`unavailable` 时显示「打开云枢完成设置」；其余状态不变化（陈旧、遮罩、冲突都不影响记账入口）。

#### 5.5.2 ② 今日与月度脉搏（2×2 / Small）：6 种状态的完整线框

```text
正常                             空态                              隐私遮罩
┌─────────────────────┐          ┌─────────────────────┐           ┌─────────────────────┐
│ 本月已支         ●  │          │ 本月                │           │ 本月已支    [锁]  ● │
│ ¥3,251.40           │ kpi      │ 待记账              │ kpi ink2  │ ¥••••               │
│ 今日 ¥38.50         │ sub      │ 开始记第一笔        │ caption   │ 今日 ¥••••          │
│ ─────────────────── │          │ ─────────────────── │           │ ─────────────────── │
│ 今日可花 ¥125.44    │ sub      │ [ + 记一笔 ]        │ 胶囊按钮  │ 今日可花 ¥••••      │
│ [2 待确认]          │ badge    │                     │           │ [2 待确认]          │
└─────────────────────┘          └─────────────────────┘           └─────────────────────┘
陈旧（跨日）                      超支预警                          同步冲突
┌─────────────────────┐          ┌─────────────────────┐           ┌─────────────────────┐
│ 本月已支   ○ 12-14  │ 空心环   │ 本月已支         ●  │           │ 本月已支  ▲ 冲突 2  │ 朱砂
│ ¥3,251.40           │ 数字转为 │ ¥6,420.00           │ kpi 朱砂  │ ¥3,251.40           │
│ 今日 —              │ ink2     │ 今日 ¥38.50         │           │ 今日 ¥38.50         │
│ ─────────────────── │          │ ─────────────────── │           │ ─────────────────── │
│ 数据截至 12-14      │ caption  │ 本月预算已用完      │ 朱砂文本  │ 今日可花 ¥125.44    │
│ 打开云枢刷新        │          │ 已超支 ¥420.00      │           │ 点按处理冲突        │
└─────────────────────┘          └─────────────────────┘           └─────────────────────┘
```

| 槽位 | 字段与规则 |
| --- | --- |
| 右上状态微灯 | `status_slot` 决定，见下表 |
| 主数字 | `today.month_expense_text`；`base=empty` 时显示「待记账」（ink2）；跨日陈旧时数字转为 ink2 |
| 次行 | `今日 ` 加 `today.today_expense_text`；跨日时显示「今日 —」（不显示昨日的今日数） |
| 可花行 | 由 `daily_safe_state` 决定：`available` 显示「今日可花 {text}」；`over_today` 显示「今日已超 {text 去掉负号}」（warningText）；`exhausted` 显示「本月预算已用完」（朱砂）；`unknown` 显示「未设预算 · 去设置」（accentText，点击进入 `yunshu://budgets`） |
| 徽标 | `pending_count > 0` 时显示「N 待确认」（warningText 加 well 底），点击进入 `yunshu://ledger?status=pending`（Android 可单独设点击区；iOS Small 整卡共用 `widgetURL`，跳 `yunshu://today`） |

状态微灯规范：

| `status_slot` | 图形 | 颜色 | Medium 及以上的文字 | 图标（SF / Material / lucide） |
| --- | --- | --- | --- | --- |
| `conflict` | 实心三角 | negative | 「冲突 N」 | `exclamationmark.triangle.fill` / `warning` / `AlertTriangle` |
| `revoked` | 实心点 | negative | 「设备已移除」 | `xmark.octagon` / `block` / `Ban` |
| `sync_error` | 实心点 | warning | 「同步异常」 | `icloud.slash` / `cloud_off` / `CloudOff` |
| `stale` | 空心环 | ink2 | 跨日显示「数据截至 MM-DD」，否则「更新于 HH:mm」 | `clock.arrow.circlepath` / `history` / `History` |
| `syncing` | 空心环 | accent | 「待同步 N」 | `arrow.triangle.2.circlepath` / `sync` / `RefreshCw` |
| `ok` | 6dp 实心点 | positive | 不显示文字 | — |
| `none` | 不显示 | — | — | — |

#### 5.5.3 ③ 预算跑道与时间游标（4×2 / Medium）：6 种状态

```text
正常（快于时间）
┌──────────────────────────────────────────────────┐
│ 预算 · 12 月                    快于时间 6%   ●  │ title；pace 文本使用 warningText
│ ¥3,251.40 / ¥6,000.00                  剩 17 天  │ sub；caption
│ ████████████████████████▌│▏░░░░░░░░░░░░░░░░░░░  │ 填充 54%（warning）；游标 48%（墨色加光晕）
│                          时间 48%                │ 游标标签，caption、ink2，水平夹紧在边界内
│ 餐饮 ▕████████▏82%   交通 ▕███▏35%   购物 ▕██▏21% │ Top 3 迷你条（槽高 4dp，分类色）
└──────────────────────────────────────────────────┘
空态（未设预算）                                   隐私遮罩
┌──────────────────────────────────────┐           ┌──────────────────────────────────────┐
│ 预算 · 12 月                      ●  │           │ 预算 · 12 月   [锁]  快于时间 6%  ●  │
│ 设置月度预算，看清花钱节奏            │           │ ¥•••• / ¥••••              剩 17 天  │
│ ░░░░░░░░░░░░░░░░│░░░░░░░░░░░░░░░░░░  │ 只有槽和  │ ████████████████████▌│▏░░░░░░░░░░░░  │ 比率保留
│                  时间 48%            │ 游标      │                      时间 48%        │
│ [ 去设置预算 ]                        │           │ 餐饮 82%   交通 35%   购物 21%        │ 金额隐藏
└──────────────────────────────────────┘           └──────────────────────────────────────┘
陈旧                                               超支                                     同步冲突
标题右侧为「○ 数据截至 12-14」；填充           填充 100%（朱砂），右端加 1dp 墨线；       标题右侧为「▲ 冲突 2」；
与游标降为 ink2；游标位置按 as_of_date         文本为「已超支 ¥420.00」（remaining_text）； 其余与正常态相同；
计算（不按今天计算）                           pace 文本为「已超预算」                     点击进入 yunshu://sync/conflicts
```

| 元素 | 规则 |
| --- | --- |
| 填充宽度 | `min(used_bp, 10000) / 10000 × 槽宽`，最小为槽高；颜色由 `runway_tone` 决定（accent、warning、negative、neutral 用 ink2） |
| 游标位置 | `month_elapsed_bp / 10000 × 槽宽`；游标标签「时间 {month_elapsed_pct}%」 |
| pace 文案 | `under` 显示「节奏宽松」（positive）；`on_track` 显示「节奏平稳」（ink2）；`ahead` 显示「快于时间 {used_pct − elapsed_pct}%」（warningText）；`over` 显示「已超预算」（negative）；`unknown` 不显示 |
| 第二行 | `spent_text`：未遮罩时由 `budget.spent_minor` 格式化，否则用 `¥••••`，后接「/ limit」；右侧「剩 {days_left} 天」 |
| Top 3 | `budget.top_categories[0..2]`；条的颜色取 `cat(tone)`；`status=exceeded` 时条为朱砂，百分比加粗 |
| 点击 | 整卡跳 `yunshu://budgets`；冲突时跳 `yunshu://sync/conflicts` |

金额文本一律使用服务端格式化好的 `*_text`。v2 快照没有 `spent_text` 字段：未遮罩时由客户端用 `spent_minor`，以纯整数格式化（各端已有 `FormatMoney` 的等价实现），遮罩时直接显示 `¥••••`。

#### 5.5.4 ④ 即将扣款倒计时（4×2 / Medium；2×2 / Small）

```text
Medium（正常）
┌──────────────────────────────────────────────────┐
│ 即将扣款 · 7 天内                     3 笔    ●  │
│ ▍iCloud+ · 200GB         今天        ¥21.00     │ due_today：左侧 3dp 竖条（warning），「今天」用 warningText
│ ▍房租                    2 天后      ¥4,500.00  │ within_3d：竖条（warning），文字用 ink
│  Netflix                 6 天后      ¥68.00     │ later：无竖条，用 ink2
└──────────────────────────────────────────────────┘
Small：只显示最近 2 笔，加「+N」
空态：「未来 7 天没有扣款」（ink2）＋「查看全部周期账单」链接
遮罩：金额列为 ¥••••；名称与倒计时保留
陈旧：标题右侧「○ 数据截至 12-14」；倒计时按 as_of_date 计算，并加「（截至 12-14）」后缀，避免误导
冲突：同状态微灯规则
```

窗口：Medium 和 Small 默认显示 7 天（从 14 天数据中客户端过滤 `days_left ≤ 7`）；Large 全景卡显示 14 天。行点击使用 `upcoming_bills[].deep_link`（Android 每行可点；iOS Medium 用 `Link`）。金额为 null（「金额待定」）时显示 ink2 文本，不做遮罩。

#### 5.5.5 ⑤ 账本全景卡（4×4 / Large）

```text
┌──────────────────────────────────────────────────┐
│ 云枢 · 12 月 15 日            [锁]   ● 已同步     │ 头部：日期、遮罩图标（仅遮罩时）、状态
│ 本月已支                          今日可花       │ caption
│ ¥3,251.40                         ¥125.44       │ hero（34）/ sub（17）
│ ████████████████████████▌│▏░░░░░░░░░░░░░░░░░░  │ 跑道（槽高 10dp）
│ 已用 54% · 时间 48% · 快于时间                    │ caption
│ ──────────────────────────────────────────────── │ hairline
│ ● 全家便利店      购物        -¥16.00    12:41   │ 最近 4 笔：色点（cat tone）、商户、分类、金额、时间
│ ● 地铁            交通         -¥4.00    09:02   │ pending 行在金额后加「待核」（warningText，caption）
│ ● 瑞幸咖啡        餐饮        -¥18.50    08:31   │
│ ● 盒马            购物        -¥86.30    昨天    │
│ ──────────────────────────────────────────────── │
│ [+ 餐饮] [+ 咖啡] [+ 交通] [+ 记一笔]            │ 预设行（well 芯片）
└──────────────────────────────────────────────────┘
```

| 状态 | 差异 |
| --- | --- |
| 空态 | hero 显示「待记账」；列表区显示「还没有流水，记下第一笔」；预设行保留 |
| 遮罩 | 所有金额为 `¥••••`；商户、时间保留；头部显示锁图标 |
| 陈旧 | 头部「○ 数据截至 12-14」；hero 与可花降为 ink2；列表保留 |
| 超支 | 跑道为朱砂；可花行按 §5.5.2 规则；hero 为朱砂 |
| 冲突 | 头部「▲ 冲突 2」，点击进入 `yunshu://sync/conflicts` |
| `excluded_count > 0` | 跑道下方加一行 caption：「另有 N 笔外币未计入」 |

#### 5.5.6 ⑥ 锁屏微件（零金额）

```text
accessoryCircular            accessoryRectangular                       accessoryInline
   ╭────╮                    ┌────────────────────────────────┐         云枢 预算 54%｜时间 48%
  │ 54% │  圆环=used          │ 预算 54% · 时间 48%            │
  │  ·  │  点=elapsed 位置    │ ███████████▌│▏░░░░░░░░░░       │  线性跑道加游标（系统着色）
   ╰────╯                    │ 待确认 2 · 同步正常             │
                             └────────────────────────────────┘
```

- **默认永远不显示金额**，与 `privacy_masked` 无关。只有 `widget_prefs.lock_screen_amounts=true` 且 `privacy_masked=false` 时，Rectangular 第三行才可以显示「今日可花 {daily_safe_text}」，并且该视图**必须**加 `.privacySensitive()`。
- 不显示 `last_account_name`、商户、账单名称。
- 颜色交给系统（vibrant 或 accented 渲染）：圆环与进度用 `.widgetAccentable()`。
- 未设预算时：Circular 显示「—」；Rectangular 显示「未设预算 · 记一笔」。
- 点击：`yunshu://quick-add?source=lock`（只打开记账，不暴露数据）。
- Android 对应：`QuickEntryTileService` 的副标题为「预算 54% · 时间 48%」（只显示比率）；未设预算时显示「快速记一笔」。

### 5.6 三端逐项映射

| 规范元素 | Android Jetpack Glance（`mobile/android-widget`） | iOS WidgetKit（`mobile/ios-widget/YunshuWidgets`） | 应用内画廊（`WidgetGalleryPreview`） |
| --- | --- | --- | --- |
| 快照来源 | `YunshuWidgetState.load(context)` 读 `filesDir/widgets/widget_snapshot.json` | `YunshuSnapshotLoader.load()` 读 App Group | `Widgets.getSnapshot()`；`coerceWidgetSnapshot` |
| v2 字段解析 | `optX` 加可空 Long；新的 data class 字段都有默认值 | 新属性全部为 Optional，靠 `Codable` 自动 `decodeIfPresent` | `WidgetSnapshotPreviewData` 扩展为可选字段 |
| 状态解析 | `logic/WidgetDisplayLogic.kt` 中的纯函数 `resolveDisplayState(input, nowEpochMs)` | `WidgetDisplayLogic.swift` 中的纯 Foundation 函数 `resolveDisplayState(_:now:)` | `web/src/lib/widget-display-state.ts` |
| 向量测试 | `testdata/widgets/generated/DisplayStateVectors.kt`，用 `kotlinc` harness 运行 | `testdata/widgets/generated/DisplayStateVectors.swift`，用 `swiftc` harness 运行 | 直接读取 JSON 向量（`bun test`） |
| 颜色 Token | `YunshuGlanceTheme.kt`：`ColorProvider(day=…, night=…)` | `YunshuPalette`：`Color(UIColor { $0.userInterfaceStyle == .dark ? … : … })` | `style.css` 中的 `--w-*`（`:root` 与 `.dark`） |
| 字阶 | `TextStyle(fontSize=…sp, fontWeight=Medium)` 加金额分档 | `.font(.system(size:weight:)).monospacedDigit()` 加 `minimumScaleFactor` | `.num` 类，配合 `--w-num-*` 与分档函数 |
| 跑道 | `YunshuRunway.kt`：`Box`（槽）叠 `Box(width=fill)`，游标用 `Row{Spacer(x); Box(5dp halo){Box(2dp ink)}}` 叠放；宽度由 `LocalSize` 计算 | `YunshuRunwayView`：`GeometryReader` 加 `Capsule` 加 `Rectangle`（光晕与游标） | `.ys-w-runway` 绝对定位，宽度用 `%` |
| 圆环（锁屏） | 无（QS 副标题） | 自绘 `Circle().trim` 加刻点，`.widgetAccentable()` | `LockScreenPreview` 中的 SVG 圆环（填充使用 CSS var） |
| 外框 | `GlanceModifier.appWidgetBackground().cornerRadius(system)` | `.containerBackground(for: .widget)` | `.ys-w-frame`（`--w-radius-frame`） |
| 点击与深链 | 整卡 `actionStartActivity(deepLinkIntent)`；行和芯片可独立点击 | Small 用 `widgetURL`；Medium、Large 用 `Link`；预设用 `Button(intent:)`（iOS 17+） | `onQuickAddDeepLink(parseQuickAddLink(...))` |
| 刷新 | `YunshuWidgetUpdater.reloadAll()`（快照写入后），再加 `updatePeriodMillis=1800000` 用于跨日翻转 | Timeline：当前一条加**下一个上海午夜**一条，`policy=.after(now+30min)` | 打开时 `getSnapshot`，按钮 `refreshSnapshot` |
| 形态与 kind | ① `QuickCapsuleWidgetReceiver`（新）加 `QuickEntryTileService`；② `QuickSpendWidgetReceiver`（S 尺寸）；③ `BudgetRunwayWidgetReceiver`（M 尺寸）；④ `UpcomingBillsWidgetReceiver`；⑤ `PanoramaWidgetReceiver`（新，L 尺寸；`BudgetRunway` 在 L 尺寸下复用同一套 composable） | ① 新增 `YunshuQuickCapsuleWidget`，加 `YunshuQuickAddControlWidget`；② `YunshuQuickSpendWidget` 的 `.systemSmall`；③ `YunshuBudgetRunwayWidget` 的 `.systemMedium`；④ `YunshuUpcomingBillsWidget`；⑤ `YunshuBudgetRunwayWidget` 的 `.systemLarge`；⑥ `YunshuLockScreenSummaryWidget` | 6 个 Preview 组件，加「状态预览」分段控件（正常、空、遮罩、陈旧、超支、冲突） |
| 兼容硬约束 | **不得改名或删除**现有 receiver 类名（否则用户已放置的组件会消失） | **不得修改**现有 `kind` 字符串 | — |

### 5.7 深链契约（v2）

| 深链 | 打开 |
| --- | --- |
| `yunshu://quick-add?…` | 快记面板（参数见 §4.1.5） |
| `yunshu://today` | 总览 |
| `yunshu://budgets` | 预算设置 |
| `yunshu://ledger?status=pending` | 流水待确认 |
| `yunshu://subscriptions?id=<id>` | 订阅详情 |
| `yunshu://recurring?id=<id>` | 周期账单详情 |
| `yunshu://sync/conflicts` | 冲突抽屉（**新增**；需要 App 的路由支持：Lane 12 负责 `App.tsx` 的 hash 映射，原生壳只需把 `yunshu://` 转成 hash） |
| `yunshu://sync/scan` | 配对扫码（现有） |

PWA 中的对应写法为 `#/ledger?quick=1&…`、`#/settings?section=sync&conflicts=1` 等。

---

## 6. 零重叠并行施工切片（Lane 1–15）

### 6.1 文件独占总表（严格零交集：同一文件只属于一个 Lane）

| Lane | 名称 | 独占文件（M=修改，N=新增） | 建议档位 |
| --- | --- | --- | --- |
| 1 | P0-2 手工源告警 | M `internal/ledger/ledger.go`；N `internal/ledger/manual_source_test.go`；M `web/src/lib/derive/settings.ts`；N `web/src/lib/derive/settings.test.ts` | pi low |
| 2 | P0-1 领域层记一笔并确认 | M `internal/app/entry.go`；N `internal/app/entry_record_confirm.go`；N `internal/app/entry_record_confirm_test.go` | codex medium，独立评审 |
| 3 | 小组件快照引擎 v2 | M `internal/widgets/{types,builder,writer,widgets_test}.go`；N `internal/widgets/{metrics,fingerprint,lockfile,tone}.go`；N `internal/widgets/{metrics,fingerprint,lockfile,tone,golden,bench}_test.go`；N `internal/widgets/cmd/widgetvectors/main.go`；N `testdata/widgets/**` | codex medium |
| 4 | 中枢 HTTP：快照、令牌、快记 v2 | M `internal/synchub/handler.go`；M `internal/synchub/store.go`；N `internal/synchub/{automation_tokens,widgets_http,quickcapture_v2,ratelimit}.go`；N `internal/synchub/{automation_tokens,widgets_http,quickcapture_v2,ratelimit}_test.go` | codex medium，安全评审 |
| 5 | 中枢候选地址 | N `internal/netclass/{netclass.go,netclass_test.go}`；M `internal/synchub/{netutil,manager,types}.go`；N `internal/synchub/candidates.go`、`candidates_test.go`；N `testdata/sync/hub_url_vectors.json` | codex medium |
| 6 | 客户端择优与故障切换 | M `internal/syncclient/{transport,client,schema}.go`；N `internal/syncclient/candidates.go`、`candidates_failover_test.go` | codex medium，独立评审 |
| 7 | PWA 离线队列 | N `web/src/lib/offline-queue/{types,store-idb,store-memory,crypto,classify,replayer,index}.ts` 与对应 `*.test.ts`；N `web/src/lib/offline-queue/sw-policy.test.ts`；N `web/src/components/yunshu/mobile/{OfflineQueueBar,OfflineQueueSheet}.tsx`、`OfflineQueueBar.test.tsx` | codex medium |
| 8 | CI、APK 与构建管线 | N `.github/workflows/{mobile-android,mobile-ios-check}.yml`；M `.github/workflows/ci.yml`；M `tools/mobile/build-android.sh`；N `tools/mobile/{stage-android-widgets,verify-android-apk,native-logic-test}.sh`；M `web/mygo.config.ts`；M `.gitignore`；M `mobile/README.md` | codex medium |
| 9 | 绑定与代码生成 | M `web/app_bindings.go`；M `web/sync_bindings.go`；M `internal/rpcgateway/services.go`；M（生成）`web/src/mygo.ts`；N `web/record_confirm_binding_test.go`；N `internal/rpcgateway/record_confirm_route_test.go` | pi low |
| 10 | 宿主接线：Desktop 与 yunshud | M `internal/desktop/{desktop,widgets,sync_host}.go`；M `internal/rpcgateway/shortcuts.go`；M `server/cmd/yunshud/main.go`；N `internal/desktop/{widgets_hooks_test,sync_host_v2_test}.go`；N `internal/rpcgateway/shortcuts_v2_test.go`；N `server/cmd/yunshud/widgets_e2e_test.go` | codex medium |
| 11 | CLI | M `internal/cli/cli.go`；N `internal/cli/ledger_add_confirm_test.go`；M `cmd/yunshu/complete.go`；N `cmd/yunshu/{widgets,widgets_test}.go`；M `spec/agent-api.md` | codex medium |
| 12 | 快记与「保存并确认」UI | M `web/src/components/yunshu/mobile/MobileQuickEntrySheet.tsx`；N `…/mobile/MobileQuickEntrySheet.test.tsx`；M `web/src/components/yunshu/entry/{EntryFormDialog.tsx,entry-service.ts}`；N `…/entry/confirm-on-save.test.ts`；N `web/src/lib/{quick-add-link,quick-entry-prefs}.ts` 与对应 `*.test.ts`；M `web/src/App.tsx` | codex medium |
| 13 | 同步中心、画廊 v2 与 Token | M `web/src/components/yunshu/sync/{SyncCenterSection.tsx,SyncCenterSection.test.tsx,PwaAuthGate.tsx}`；M `web/src/components/yunshu/mobile/{WidgetGalleryPreview.tsx,WidgetGalleryPreview.test.tsx}`；M `web/src/style.css`；N `web/src/lib/{hub-candidates,widget-display-state,automation-templates}.ts` 与对应 `*.test.ts` | codex medium |
| 14 | Android Glance v2 | M/N `mobile/android-widget/**`（含 `logic/`、`test/`、`res/drawable/`）；M `internal/mobilebridge/mygo-plugin.json` | codex medium |
| 15 | iOS WidgetKit v2 | M/N `mobile/ios-widget/**`（含 `YunshuWidgets/Tests/`） | codex medium |

**无 Lane 拥有（任何 Lane 都不得修改）**：

- `go.mod`、`go.sum`、`web/package.json`、`web/bun.lock`
- `tools/gate/**`
- `web/public/sw.js`、`web/public/manifest.webmanifest`
- `internal/model/**`、`internal/store/**`（`internal/store/store.go` 也不改）、`internal/syncclient/realtime.go`
- `cmd/yunshu-mcp/**`
- `docs/design-mobile-sync-widgets-v2.md`、`docs/product-mobile-sync-widgets-v2.md`

如果确实需要修改上述文件，**停止施工**，在 PR 描述中提交「契约变更请求」，由 Agy 协调。

### 6.2 依赖 DAG

「开工」表示可以开始写代码；「合入」表示必须在依赖合入 `feat/mobile-sync-widgets-v2` 之后再合入。

```mermaid
flowchart LR
  L1["L1 手工源"]
  L2["L2 记一笔并确认"]
  L3["L3 快照引擎"]
  L4["L4 中枢 HTTP"]
  L5["L5 中枢候选"]
  L6["L6 客户端故障切换"]
  L7["L7 离线队列"]
  L8["L8 CI/APK"]
  L9["L9 绑定与代码生成"]
  L10["L10 宿主接线"]
  L11["L11 CLI"]
  L12["L12 快记 UI"]
  L13["L13 同步中心与画廊"]
  L14["L14 Android"]
  L15["L15 iOS"]
  L5 --> L6
  L2 --> L10
  L3 --> L10
  L4 --> L10
  L2 --> L11
  L3 --> L11
  L2 --> L9
  L3 --> L9
  L5 --> L9
  L10 --> L9
  L7 --> L12
  L9 --> L12
  L9 --> L13
  L12 --> L13
  L3 --> L13
  L3 --> L14
  L8 --> L14
  L3 --> L15
  L8 --> L15
```

- **第一波（立即并行）**：L1、L2、L3、L4、L5、L7、L8（L6、L14、L15 也可以立即开工，按 DAG 合入）。
- **第二波**：L10、L11，然后是 L9。
- **第三波**：L12，然后是 L13。
- 关键路径：L4 → L10 → L9 → L12 → L13。

### 6.3 全局施工规则（每个 Lane 都必须遵守）

1. 只修改 §6.1 中本 Lane 的独占文件。新建测试文件的文件名必须唯一。
2. 遵守 §0.1 的全部不变量。Go 代码只使用注入时钟（`app.now()`、`rt.Clock()`、`r.clock`），不新增 `time.Now`。
3. 提交前必须执行本 Lane 的验收命令，以及 `./tools/gate/run.sh --fast`。合入前由 Agy 在集成分支上执行完整的 `./tools/gate/run.sh`。
4. PR 描述采用 auto-report 三段格式（结果、证据含实测退出码、风险），并列出独占文件清单。`git diff --name-only` 必须是独占清单的子集。
5. `web/src/mygo.ts` 只能由 Lane 9 通过 `cd web && bun run generate` 生成，其他 Lane 禁止手改。在 Lane 9 合入之前，前端 Lane 可以写好代码，但只有在 Lane 9 合入后 `bun run typecheck` 才必须通过。
6. 被绑定的 DTO 在 `package app` 和 `package widgets` 中，`mygo.ts` 可能缺失字段级 JSDoc（参见记忆：mygo codegen doc constraint），所以绑定方法的 doc 注释必须写全。
7. 测试中断言审计顺序一律使用 `ListAuditEvents`（按 rowid 升序），**不按** `occurred_at` 排序。

### 6.4 各 Lane 施工说明

#### Lane 1 · P0-2 手工源告警（Go 与 TS）

- **依赖**：无。
- **步骤**：
  1. 在 `ledger.go` 中新增 `isEventSource`、`displaySources`（R5 归并，用 `regexp.MustCompile` 预编译两个模式）。
  2. `MonthSpend` 跳过事件型来源（R1）。
  3. 按 R3、R4 改写 `coverage()`。
  4. 确认 R6 列出的函数一行都没改（`git diff` 自查）。
  5. 修改 `settings.ts` 的 `ledgerFreshness`（R7）。
  6. 按 §3.1 写 M1–M13 测试，以及前端测试。
- **必加测试**：
  - 正例：M2、M3、M4、M7、M8、M9、M10、M11、M12；前端 manual 行没有「覆盖滞后」。
  - 反例：M5、M6（馈送型来源仍然告警，且只告警一条）；M1（空态不变）；前端 csv 缺口行仍判滞后。
- **验收命令**：

  ```bash
  cd internal && CGO_ENABLED=0 go test ./ledger/ -run 'TestMonthSpendManual|TestSourceCoverageManual|TestDailyExpenseManual' -count=1 -v
  cd internal && CGO_ENABLED=0 go test ./ledger/ ./store/ ./app/ -count=1
  cd web && CGO_ENABLED=0 go test ./ -count=1
  cd web && bun test src/lib/derive/settings.test.ts && bun run typecheck
  ./tools/gate/run.sh --only contracts
  ```

#### Lane 2 · P0-1 领域层记一笔并确认（Go）

- **依赖**：无。
- **步骤**：
  1. **在重构之前**，写测试记录一个固定 `RecordEntry` 请求的 `inputHash` 作为 golden 常量（R1）。
  2. 从 `RecordEntry` 中抽出 `normalizeRecordInput` 与 `recordEntryTx`，从 `ConfirmEntries` 中抽出 `confirmEntryTx`。两者的公开行为必须逐字节保持不变。
  3. 在 `RecordEntry` 的事务开头加入跨命名空间防重（检查 `entry.record_confirm`）。
  4. 新建 `entry_record_confirm.go`，写入 §3.2.2–§3.2.5 的常量、类型、闸门和 `RecordAndConfirmEntry`；`TraceID` 在事务开始前生成。
  5. 编写 §3.2.10 中 P1–P6、N1–N7、R1–R2 的测试；N7 使用 `app.WithAuditWriter` 注入失败的写入器。
- **验收命令**：

  ```bash
  cd internal && CGO_ENABLED=0 go test ./app/ -run 'RecordAndConfirm|RecordEntry|ConfirmEntries|AuditChain|Idempotency' -count=1 -v
  cd internal && CGO_ENABLED=0 go build ./... && go vet ./... && go test ./... -count=1
  ./tools/gate/run.sh --only contracts
  ```

#### Lane 3 · 小组件快照引擎 v2（Go 与测试数据）

- **依赖**：无。
- **步骤**：
  1. `types.go`：按 §5.3.2 增加 v2 字段，`MarshalJSON` 把新字段追加到各对象末尾，`UnmarshalJSON` 同步解析；`hub_reachable` 用 `*bool`，并显式输出 `null`；`WidgetPrefs` 增加 v2 字段。
  2. `metrics.go`：实现 §5.3.3（`MonthCalendar`、`ElapsedBP`、`RatioBP`（用 `big.Int`）、`Pace`、`DailySafe`）。
  3. `tone.go`：移植 `resolveCategoryColorIndex`，包括 `BY_ID_OR_ICON` 中以 id 为键的子集，以及按 UTF-16 码元计算的 FNV-1a。
  4. `builder.go`：CNY 走有效人民币路径（§5.3.4）；计算 last account、`urgency`、`deep_link`、`tone`；遮罩时按 I2 重写（递归剥离 `_minor`、重建不含金额的深链、未知值不遮罩）。
  5. `fingerprint.go` 与 `lockfile.go`：实现 §3.3.1 和 §3.3.4。
  6. `writer.go`：实现 Manager v2（§3.3.2），包括 `Producer`、指纹校验的 `GetSnapshot`、`Invalidate`、`RefreshIfChanged`、`SnapshotForHTTP`、`Status` 和 sidecar。
  7. `testdata/widgets/`：两份黄金快照、`display_state_vectors.json`（§5.4 的 18 例）、`category_tone_vectors.json`（期望值由 `bun` 运行 `web/src/lib/category-palette.ts` 生成，并在 PR 中附上生成命令）、`numeric_tier_vectors.json`（§5.2.3）。
  8. `cmd/widgetvectors`：根据 JSON 生成 `testdata/widgets/generated/DisplayStateVectors.kt` 与 `.swift`。另写测试 `TestGeneratedVectorsUpToDate`，在内存中重新生成并与仓库中的文件比对。
  9. 如果现有测试 `widgets_test.go` 因「未知值不遮罩」的规则需要调整断言，必须在 PR 中逐条说明理由。
- **必加测试**：
  - 正例：黄金正常态与遮罩态逐字段比对；`month_expense_minor` 与 `store.Dataset(asOf).Today().Data.Mtd.TotalMinor` 相等（带 USD 结算的 fixture）；跨月边界（1 日、28 日、29 日、30 日、31 日，闰年 2 月）；`pace` 的四个阈值边界（+499 与 +500，−999 与 −1000）；`DailySafe` 的 4 种状态；`tone` 向量；指纹的变与不变（§3.3.7）；锁的竞争与陈旧锁接管；冷启动时磁盘旧文件加数据库新数据返回新数据（F4 回归）。
  - 反例：遮罩 JSON 通过 `AssertNoMinorKeys`，并且全文不含 `amount_minor=`；未设预算时 `daily_*_minor` 被省略，`text` 为「未设预算」，`state` 为 `unknown`（Unknown != 0）；非 CNY 报告币种仍走同币种路径；未换算条目计入 `excluded_count`。
  - 性能（报告数值，超预算需在 PR 中说明）：`BenchmarkFingerprint50k` 小于 5ms，`BenchmarkBuildSnapshot50k` 小于 250ms（热 store）。
- **验收命令**：

  ```bash
  cd internal && CGO_ENABLED=0 go test ./widgets/... -count=1 -v
  cd internal && CGO_ENABLED=0 go test ./widgets/ -run '^$' -bench 'Fingerprint50k|BuildSnapshot50k' -benchtime=20x
  cd internal && go run ./widgets/cmd/widgetvectors && git diff --exit-code ../testdata/widgets/generated
  cd internal && CGO_ENABLED=0 go build ./... && go vet ./... && go test ./... -count=1
  ```

#### Lane 4 · 中枢 HTTP：快照接口、自动化令牌、快记 v2（Go，安全关键）

- **依赖**：无。synchub 不得 import `internal/widgets` 或 `internal/app`。
- **步骤**：
  1. `store.go`：在 `migrate` 的 DDL 中追加 `automation_tokens`；实现 CRUD、`AuthenticateAutomationToken(ctx, raw, ip)`（检查 active、是否过期，并更新 `last_used_at` 与 `last_ip`），并在 `RevokeDevice` 中级联撤销。
  2. `automation_tokens.go`：定义 scope 常量、错误码、令牌生成（`crypto/rand`）、请求和响应类型。
  3. `ratelimit.go`：实现令牌桶（基于注入时钟，空闲 10 分钟回收）。
  4. `widgets_http.go`：实现 `CallerIdentity`、`authenticateCaller(r, scope)`、`handleWidgetsSnapshot`（ETag、304、`no-store`、`Vary`、遮罩叠加、限流、错误映射），以及 `SetWidgetSnapshotProvider`。
  5. `quickcapture_v2.go`：定义 `QuickCaptureV2Request` 与响应、校验矩阵（§3.2.8）、`QuickCaptureStructuredFunc`，以及 `SetQuickCaptureStructured`。
  6. `handler.go`：增加路由 `/v1/widgets/snapshot` 与 `/v1/automation/tokens[...]`；快记处理器改为解码 v2 超集后分流（文本路径保持 v1）；healthz 增加 capabilities。
- **必加测试**：
  - 正例：会话、`yst_` 令牌、Cookie 三种鉴权都返回 200；If-None-Match 命中返回 304（正文为空、没有 `Content-Encoding`）；`masked=1` 生效；令牌 `force_masked` 加 `masked=0` 仍然遮罩；令牌明文只在创建时返回一次，表中只有哈希；列表接口不含明文和哈希；结构化快记带 `confirm:true` 时调用钩子并返回 v2 响应；文本快记的响应与 v1 逐字段一致。
  - 反例：`yst_` 访问 `/v1/sync/pull`、`/v1/devices`、`/v1/automation/tokens` 都返回 401；`h.AuthenticateRequest` 对 `yst_` 返回 `ErrAuthInvalid`（锁死 rpcgateway 隔离）；只有 `widgets:read` 的令牌调用快记返回 403；只有 `capture:pending` 的令牌带 `confirm:true` 返回 403；文本加 `confirm:true` 返回 400；`text` 与 `amount_minor` 同时出现返回 400；未知字段返回 400；令牌已撤销或已过期返回 401；签发设备被撤销后其令牌返回 401；10 秒内第 7 次请求返回 429 并带 `Retry-After`；连续 5 次无效令牌触发锁定，返回 429 `YUNSHU_AUTH_LOCKED`；未挂接 provider 时返回 404 且 healthz 不含 `widgets.v1`；`masked=abc` 返回 400；POST 快照返回 405；第 21 个令牌被拒绝。
- **验收命令**：

  ```bash
  cd internal && CGO_ENABLED=0 go test ./synchub/ -run 'AutomationToken|WidgetsSnapshot|QuickCaptureV2|RateLimit|AuthenticateRequestRejectsAutomation' -count=1 -v
  cd internal && CGO_ENABLED=0 go test ./synchub/ ./rpcgateway/ -count=1
  ./tools/gate/run.sh --fast
  ```

#### Lane 5 · 中枢候选地址（Go）

- **依赖**：无。
- **步骤**：
  1. 新建纯函数包 `internal/netclass`，实现 §4.4.1。
  2. 编写 `testdata/sync/hub_url_vectors.json`。
  3. `types.go` 增加 `HubURLCandidate`，`HostStatus` 与 `PairingInfo` 增加 `URLCandidates`。
  4. `netutil.go` 增加 `DiscoverInterfaceAddrs`；保留 `DiscoverLANIPs` 与 `DiscoverLANURLs` 的签名。
  5. `candidates.go` 实现排序，并抽象一个可注入的接口枚举器以便测试。
  6. `manager.go` 中，`URLs()`、`Status()`、`PairingInfo()` 改用候选：URI 中最多 4 个，排除虚拟网卡；`PairingPayload` 结构不变。
- **必加测试**：
  - 正例：向量表全部通过；`public_url` 排第一；Tailscale 网卡的地址排在 LAN 之前；`lan_virtual` 不进入 URI；URI 最多 4 个；`HostStatus.URLs` 与 URI 中的 `urls` 一致；监听回环地址时只返回回环。
  - 反例：`EncodePairingURI` 与 `DecodePairingURI` 的 payload 字段集合与基线相同（用 `DisallowUnknownFields` 往返验证）；裸 `100.64/10` 地址加非 Tailscale 网卡时 `Note` 不为空且 Rank 为 3；IPv6 不进入候选。
- **验收命令**：

  ```bash
  cd internal && CGO_ENABLED=0 go test ./netclass/ ./synchub/ -run 'Netclass|Candidate|Pairing|URLs' -count=1 -v
  cd internal && CGO_ENABLED=0 go test ./synchub/ ./syncclient/ -count=1
  ```

#### Lane 6 · 客户端择优与故障切换（Go）

- **依赖**：开工无依赖；合入在 L5 之后（import `internal/netclass`，读取向量文件）。
- **步骤**：
  1. `schema.go` 追加 `sync_hub_candidates`。
  2. `transport.go` 中新增 `ProbeRanked`，保留 `ProbeBestURL` 作为兼容包装。
  3. `client.go` 中 `Pair` 改为调用 `ProbeRanked` 选址，并持久化全部候选。
  4. `candidates.go` 实现 `failover(ctx, state)`、`isTransportError`，以及 30 秒节流（注入时钟）。
  5. 在 `doAuthJSON`（以及 blob 与 pull 路径）的传输层错误分支中加入故障切换，并只重试一次。
- **必加测试**（使用 `httptest`，起两个 server 模拟 LAN 和 Tailscale）：
  - 正例：两个候选都可达时选择 RoamingRank 更优的那个，即使它更慢；LAN 关闭后，下一次 `PushPull` 自动切到另一个候选并成功；`sync_state.hub_url` 被更新。
  - 反例：返回 HTTP 500 时不切换；TLS 指纹不一致时不切换并报错；候选的 `hub_id` 不同则拒绝；30 秒内第二次故障不再探测；全部候选都不可达时返回原始错误；`ProbeBestURL` 的旧测试保持通过。
- **验收命令**：

  ```bash
  cd internal && CGO_ENABLED=0 go test ./syncclient/ -run 'ProbeRanked|Failover|Candidates' -count=1 -v
  cd internal && CGO_ENABLED=0 go test ./syncclient/ -count=1
  ```

#### Lane 7 · PWA 离线队列（TS）

- **依赖**：无。通过 `globalThis.mygo.callWith` 调用 RPC，不依赖生成的 `mygo.ts` 中的新方法。
- **步骤**：
  1. 编写 `types.ts`（§4.2.2）。
  2. 实现 `store-memory.ts` 与 `store-idb.ts`（`QueueStore` 接口）。
  3. 实现 `crypto.ts`（AES-GCM、AAD、不可导出密钥、加密粉碎）。
  4. 实现 `classify.ts`（错误码到状态的映射表，§4.2.3）。
  5. 实现 `replayer.ts`（Web Locks 或租约、退避与抖动、`Retry-After`、崩溃恢复、触发器）。
  6. `index.ts` 中实现 `submitCapture`（按运行时分流、outbox-first、`waitMs` 竞速）。
  7. 实现 `OfflineQueueBar`、`OfflineQueueSheet`（§4.2.5；不使用 hex，复用现有 Token）。
  8. `sw-policy.test.ts`：在 `node:vm` 中载入 `web/public/sw.js`，伪造 `self`、`caches` 和 `fetch`，断言 `/api/*` 与 `/v1/*` 的 GET 请求都**不调用** `respondWith`，也不调用 `cache.put`。
- **必加测试**：
  - 正例：离线时入队、联网后按 FIFO 重放并转为 `done`；服务端返回 `idempotent_replay:true` 时也算 `done`；`waitMs` 内拿到结果返回 `committed`，超时返回 `queued(slow)`；401 后转为 `blocked_auth`，收到 `EVENT_PWA_AUTH_READY` 后恢复；`sending` 超过 60 秒在启动时被恢复；加密往返正确；AAD 被篡改后解密失败；`wipeAll` 之后无法解密；状态条的文案与优先级正确。
  - 反例：`IDEMPOTENCY_IN_PROGRESS` 进入 `retry_wait` 而不是 `conflict`；`INVALID_ARGUMENT` 进入 `rejected`；`hint` 和状态条 DOM 中没有金额或商户；第 501 条入队返回 `YUNSHU_QUEUE_FULL`；非安全上下文下 `available=false`，网络错误返回 `rejected(YUNSHU_OFFLINE_UNAVAILABLE)`；原生运行时从不入队；`hub_id` 不一致时转为 `blocked_auth` 并记录 `YUNSHU_HUB_MISMATCH`；sw.js 不缓存 `/api/` 与 `/v1/`。
- **验收命令**：

  ```bash
  cd web && bun test src/lib/offline-queue/ src/components/yunshu/mobile/OfflineQueueBar.test.tsx
  cd web && bun run typecheck
  node tools/gate/contracts/hex.mjs && node tools/gate/contracts/visual.mjs && node tools/gate/contracts/money-frontend.mjs
  ```

#### Lane 8 · CI、APK 与构建管线（YAML、Shell、配置）

- **依赖**：无。
- **步骤**：
  1. 编写 `stage-android-widgets.sh`（§4.5.3），并改造 `build-android.sh`：删除 overlay 逻辑，先调用暂存脚本再执行 `mygo build`，产物路径以 MyGo 实际输出为准。
  2. 编写 `verify-android-apk.sh`（§4.5.5，包括证书比对）。
  3. 编写 `native-logic-test.sh`：
     - `kotlin` 模式：若 `command -v kotlinc` 找不到，则下载 JetBrains 官方 `kotlin-compiler-<VER>.zip` 并校验固定的 SHA-256；编译 `mobile/android-widget/logic/*.kt`、`testdata/widgets/generated/DisplayStateVectors.kt` 和 `mobile/android-widget/test/*.kt` 后运行 `java -jar`；
     - `swift` 模式：用 `xcrun swiftc -parse-as-library` 编译 `WidgetDisplayLogic.swift`、生成的向量文件和 `Tests/*.swift` 后运行。
  4. 编写 `mobile-android.yml`（§4.5.1）与 `mobile-ios-check.yml`（§4.5.2）。
  5. `ci.yml`：Go 矩阵（Linux 和 Windows）增加 `server`；`cache-dependency-path` 增加 `server/go.mod` 与 `server/go.sum`；contracts job 的 YAML 解析列表加入两个新工作流。
  6. `mygo.config.ts` 改为环境变量驱动的签名与 `versionCode`（§4.5.4）。
  7. `.gitignore` 增加 `web/.mygo/`。
  8. `mobile/README.md`：替换 overlay 说明；把 §6 改为「自动化令牌（`yst_`）加结构化 v2 快记」；补充 Tailscale HTTPS 部署（§2.4）。
- **必加测试**：
  - 正例：`bash -n` 检查全部脚本；`build-android.sh --check-only` 与 `--dry-run` 能打印暂存目标；在临时目录中模拟 `.mygo` 结构执行暂存，断言文件落位、`strings.xml` 被改名、`test/` 未被拷贝；YAML 能被解析。
  - 反例：`verify-android-apk.sh` 遇到缺少 receiver 的假 manifest 输出时退出 1（通过 `APKANALYZER` 环境变量注入桩脚本）；`ci.yml` 仍然包含 `CGO_ENABLED: '0'`；fork PR 不会进入签名步骤（检查 `if` 条件）。
- **验收命令**：

  ```bash
  bash -n tools/mobile/*.sh
  ruby -ryaml -e 'ARGV.each { |f| YAML.parse_file(f) }' .github/workflows/ci.yml .github/workflows/package.yml .github/workflows/mobile-android.yml .github/workflows/mobile-ios-check.yml
  ./tools/mobile/build-android.sh --dry-run
  grep -q "CGO_ENABLED: '0'" .github/workflows/ci.yml
  cd server && CGO_ENABLED=0 go build ./... && go vet ./... && go test ./... -count=1
  ./tools/gate/run.sh --only contracts
  ```

  另需在 GitHub 上手动触发一次 `mobile-android`（signing 选 release），确认产物和 `apksigner` 证书指纹一致，并把 run 链接附在 PR 中。

#### Lane 9 · 绑定与代码生成（Go 与生成的 TS）

- **依赖**：合入在 L2、L3、L5、L10 之后。
- **步骤**：
  1. `web/app_bindings.go` 增加 `Ledger.CreateEntryConfirmed`（§3.2.6，doc 注释写全）。
  2. `web/sync_bindings.go` 增加 `SyncHost.CreateAutomationToken`、`ListAutomationTokens`、`RevokeAutomationToken`，分别调用 L10 提供的 `desktop.Service` 方法。
  3. `internal/rpcgateway/services.go` 中 `Ledger` 增加 `CreateEntryConfirmed`。**不得**加入任何 SyncHost 令牌方法。
  4. 执行 `cd web && bun run generate`，只提交它产生的 `mygo.ts` 差异。
  5. 编写测试。
- **必加测试**：
  - 正例：通过 rpcgateway 用 HTTP 调用 `Ledger/CreateEntryConfirmed`，返回 200 且 `status=confirmed`；`mygo.ts` 中存在 `createEntryConfirmed`、`RecordConfirmResult`、`HubURLCandidate`、`url_candidates`、v2 的 `WidgetPrefs` 字段。
  - 反例：通过 rpcgateway 用 `entrypoint="mcp"` 调用，返回 403 `YUNSHU_PERMISSION_DENIED`；`serviceRoutes["SyncHost"]` 中没有令牌方法。
- **验收命令**：

  ```bash
  cd web && bun run generate && git diff --stat src/mygo.ts
  cd web && CGO_ENABLED=0 go test ./ -run 'RecordConfirm|Binding' -count=1 -v
  cd internal && CGO_ENABLED=0 go test ./rpcgateway/ -count=1
  cd web && bun run typecheck
  ./tools/gate/run.sh --only contracts
  ```

#### Lane 10 · 宿主接线：Desktop 与 yunshud（Go）

- **依赖**：合入在 L2、L3、L4 之后。
- **步骤**：
  1. `desktop.go`：`Command` 与 `CommandOn` 在 err 为 nil 时调用 `s.notifyWrite("command")`，内部再调用 `WidgetsInvalidate`。`notifyWrite` 必须是非阻塞的。
  2. `widgets.go`：Manager 配置 `Producer`（桌面为 `"desktop"`；`runtime.GOOS` 为 ios 或 android 时为 `"mobile"`）；新增 `WidgetsInvalidate` 与 `WidgetsHTTPSnapshot`。
  3. `sync_host.go`：在两处 `AttachShortcutsQuickCapture` 调用旁边，同时挂接 `HubHandler().SetWidgetSnapshotProvider(...)` 和 `SetQuickCaptureStructured(...)`。结构化钩子按 §3.2.8 调用 `RecordAndConfirmEntry` 或 `RecordEntry`，成功后 `Invalidate`。新增 `SyncHostCreateAutomationToken`、`SyncHostListAutomationTokens`、`SyncHostRevokeAutomationToken`。P1：订阅 broker 的 `workspace_changed`，并调用 `Invalidate("hub:"+source)`，同时提供可取消的 goroutine。
  4. `rpcgateway/shortcuts.go`：新增 `NewQuickCaptureStructuredHandler(st, clock)`，供 `yunshud` 使用。
  5. `yunshud/main.go`：在 `--ledger-db` 分支中挂接两个 provider（快照 provider 使用 `ledgerProv.desktop.WidgetsHTTPSnapshot`）；新增 `yunshud tokens create|list|revoke` 子命令（明文令牌只输出一次到 stdout，并提示「请立即保存」）。
- **必加测试**：
  - 正例：桌面通过 `Command` 记账后，在去抖超时（注入较短的 Debounce）内快照文件的 `content_rev` 发生变化；`WidgetsHTTPSnapshot(force=true)` 正文带 `privacy_masked:true`；yunshud 端到端（`onReady` 钩子）验证 GET 快照返回 200 再返回 304，结构化快记带 `confirm:true` 时账目为 confirmed，且审计中有两条事件。
  - 反例：`Command` 返回错误时不触发 `Invalidate`；未提供 `--ledger-db` 时快照接口返回 404；`tokens create` 不带 `--scope` 时默认只有 `widgets:read`；yunshud 文本快记仍为 pending。
- **验收命令**：

  ```bash
  cd internal && CGO_ENABLED=0 go test ./desktop/ ./rpcgateway/ -count=1 -v -run 'WidgetsHooks|SyncHostV2|ShortcutsV2'
  cd server && CGO_ENABLED=0 go test ./... -count=1 -v -run 'Widgets|Tokens|QuickCapture'
  cd internal && CGO_ENABLED=0 go test ./... -count=1
  ```

#### Lane 11 · CLI（Go 与 spec）

- **依赖**：合入在 L2、L3 之后。
- **步骤**：
  1. `cli.go`：`Options` 增加 `AgentAuthenticated`；`ledger add` 增加 `--confirm`（§3.2.7，包括误用提示与 dry-run 文案），并调用 `RecordAndConfirmEntry`。
  2. `complete.go`：设置 `AgentAuthenticated`；`groupTable` 增加 `widgets`；`rootUsage` 与 `groupUsage` 增加 `widgets` 一行；按 §3.3.3 实现写后刷新钩子（stderr 告警格式固定）。
  3. 新建 `widgets.go`，实现 `refresh` 与 `status`（§3.3.6）。
  4. `spec/agent-api.md`：在命令树中加入 `widgets refresh|status`；补充 `ledger add --confirm` 的说明；写明「MCP 没有直接确认能力；agent key 下的 CLI 使用 `--confirm` 会返回退出码 3」。
- **必加测试**：见 §3.3.7 中 Lane 11 部分，以及以下补充。
  - 正例：`--json` 输出的 `refs` 包含 5 个元素。
  - 反例：agent 鉴权下 dry-run 加 `--confirm` 也返回 3；`--confirm=false` 等同于不带该参数。
- **验收命令**：

  ```bash
  cd internal && CGO_ENABLED=0 go test ./cli/ -run 'LedgerAddConfirm' -count=1 -v
  cd cmd/yunshu && CGO_ENABLED=0 go test ./ -run 'Widgets|SpecCLICommandTree|LedgerAdd' -count=1 -v
  cd cmd/yunshu && CGO_ENABLED=0 go build ./... && go vet ./... && go test ./... -count=1
  ./tools/gate/run.sh --only contracts
  ```

#### Lane 12 · 快记与「保存并确认」UI（TS）

- **依赖**：合入在 L7、L9 之后。
- **步骤**：
  1. `quick-entry-prefs.ts`：实现 schema 校验的读写，以及账户缓存。
  2. `quick-add-link.ts`：用同一个解析器同时处理 `yunshu://` 与 hash 两种形式（§4.1.5）。
  3. `entry-service.ts`：增加 `createEntryConfirmed`。
  4. 按 §4.1 重写 `MobileQuickEntrySheet`：账户芯片、币种锁定、快捷金额、开关、外币规则、`submitCapture`、新的 test id。
  5. `EntryFormDialog`：只在新建模式显示开关，偏好记忆默认为关，主按钮文案联动，外币规则；附件上传逻辑沿用 `res.entry_id`。
  6. `App.tsx`：`parseQuickHash` 改为调用 `quick-add-link`；`runtimeKind === "web"` 时挂载 `OfflineQueueBar`；增加 `yunshu://sync/conflicts` 对应 hash 的映射。
- **必加测试**：
  - 正例：开关为开时调用 `Ledger.CreateEntryConfirmed`，为关时调用 `CreateEntry`；记住上次账户；选择账户后币种锁定；点击快捷金额芯片设置正确的整数分；深链预填但**不自动提交**；离线时显示「已离线暂存」；桌面开关首次默认为关并被记住。
  - 反例：外币没有汇率时开关被强制切为关，并显示 `mqe-fx-hint`；金额非法时不提交；`MobilePolish.test.tsx` 的文案约束全部通过；在快记面板中开启全局隐私后，成功提示不显示金额。
- **验收命令**：

  ```bash
  cd web && bun test src/components/yunshu/mobile/ src/components/yunshu/entry/ src/lib/quick-add-link.test.ts src/lib/quick-entry-prefs.test.ts
  cd web && bun run typecheck && bun run build:web
  ./tools/gate/run.sh --only fe,audits
  ```

#### Lane 13 · 同步中心、画廊 v2 与 Token（TS 与 CSS）

- **依赖**：合入在 L3、L9、L12 之后。
- **步骤**：
  1. `style.css`：在 `:root` 与 `.dark` 中加入 `--w-*` Token（数值严格按 §5.2.1），并新增 `.ys-w-frame`、`.ys-w-runway`、`.ys-w-cursor` 等类。
  2. `widget-display-state.ts`：实现 §5.4 和 §5.2.3 的分档函数，读取 JSON 向量做测试。
  3. `WidgetGalleryPreview`：渲染 6 种形态，加「状态预览」分段控件；遮罩逻辑改用 `maskCurrencyText` 的等价实现（按币种，不再写死 `¥`）；不使用 hex 与渐变。
  4. `hub-candidates.ts`：实现种类徽标和 PWA 推荐逻辑。
  5. `SyncCenterSection`：按 §4.4.4 改造候选列表、PWA 就绪清单和自动化令牌管理（创建时明文只显示一次，配合复制和撤销）；`parseQuickAddDeepLink` 改为调用 L12 的 `quick-add-link`。
  6. `PwaAuthGate`：按 §4.4.4 处理同源优先与候选列表。
  7. `automation-templates.ts`：用真实中枢地址生成附录 B 的模板，并在画廊中提供「复制 Scriptable 脚本」「复制 HTTP Shortcuts 配置」「复制快捷指令步骤」三个按钮。
- **必加测试**：
  - 正例：§5.4 的 18 条向量全部通过；金额分档向量通过；画廊在遮罩时没有任何 `_minor` 渲染，且显示锁图标；候选徽标与 PWA 推荐正确；同源时 `PwaAuthGate` 直接使用当前源；令牌明文只显示一次。
  - 反例：组件源码中没有 hex（沿用现有测试 `WidgetGalleryPreview.test.tsx:87`）；非同源时不发起 fetch（mock `fetch` 未被调用）；锁屏预览从不显示金额；`--w-accent` 不随用户自定义强调色变化。
- **验收命令**：

  ```bash
  cd web && bun test src/components/yunshu/sync/ src/components/yunshu/mobile/WidgetGalleryPreview.test.tsx src/lib/widget-display-state.test.ts src/lib/hub-candidates.test.ts src/lib/automation-templates.test.ts
  cd web && bun run typecheck && bun run build:web
  node tools/gate/contracts/hex.mjs && node tools/gate/contracts/visual.mjs
  ./tools/gate/run.sh --only fe,audits
  ```

  另需提交浅色与深色两组截图：画廊 6 种形态乘以 6 种状态（可用 `agent-browser` 采集）。

#### Lane 14 · Android Glance v2（Kotlin 与 XML）

- **依赖**：开工无依赖；合入在 L3（向量与黄金样例）和 L8（CI 脚本）之后。
- **目录约定**：顶层 `*.kt` 与 `logic/*.kt` 会被打进 APK；`test/*.kt` 只给 harness 使用。
- **步骤**：
  1. `logic/WidgetDisplayLogic.kt`：纯 Kotlin（不 import Android），实现 §5.4 与 §5.2.3。
  2. `test/DisplayLogicTest.kt`：`fun main()` 遍历生成的向量，失败时 `exitProcess(1)`。
  3. `YunshuWidgetState.kt`：解析 v2 字段。
  4. `YunshuGlanceTheme.kt`：§5.2 的 Token；删除旧的 `YunshuGlanceColors` 或改为它的别名。
  5. `YunshuRunway.kt`：实现 §5.6 中的跑道 composable。
  6. 实现各形态的 composable：Pulse、Runway、Panorama、Upcoming、Capsule。
  7. 新增 `QuickCapsuleGlanceWidget` 与 `PanoramaGlanceWidget`，以及 `Receivers.kt` 中的两个新 receiver。
  8. 新增 `res/xml/yunshu_widget_capsule.xml`（2×1，`minWidth` 110dp，`minHeight` 40dp，`resizeMode` 为 horizontal）与 `yunshu_widget_panorama.xml`（4×4）。
  9. 新增 `res/drawable/ic_ys_*.xml`（Material Symbols 矢量图，Apache 2.0）。
  10. `strings.xml` 补充新文案。
  11. `QuickEntryTileService` 的副标题改为只显示比率。
  12. `YunshuWidgetUpdater` 增加新组件的 `updateAll`。
  13. `mygo-plugin.json` 增加两个 receiver 的声明。
  14. **不改名**现有 receiver。
- **必加测试**：
  - 正例：Kotlin harness 跑通全部向量与分档用例；CI 上 APK 构建与 verify 通过（5 个 receiver、类、资源都存在）。
  - 反例：harness 中的锁屏与 QS 副标题函数在任何输入下都不返回含 `¥` 的字符串；遮罩快照的解析结果中所有 `*Minor` 字段都为 null。
- **验收命令**：

  ```bash
  ./tools/mobile/native-logic-test.sh kotlin
  python3 -c "import json;json.load(open('internal/mobilebridge/mygo-plugin.json'))"
  ```

  另需 GitHub Actions 中 `mobile-android` 工作流（含 `verify-android-apk.sh`）绿色，并附 run 链接。

#### Lane 15 · iOS WidgetKit v2（Swift）

- **依赖**：开工无依赖；合入在 L3、L8 之后。
- **步骤**：
  1. `WidgetDisplayLogic.swift`：纯 Foundation 实现。
  2. `Tests/DisplayLogicTests.swift`：`@main` 的 harness。
  3. `WidgetSnapshotModel.swift`：v2 字段全部为 Optional；`YunshuPalette` 使用 §5.2 的动态颜色；Timeline 增加「下一个上海午夜」条目；`isStale` 改为调用共享逻辑。
  4. `YunshuRunwayView.swift`。
  5. 各形态视图：`QuickSpendWidget` 的 Small 改为 Pulse；`BudgetRunwayWidget` 的 Medium 为 Runway、Large 为 Panorama；`UpcomingBillsWidget`。
  6. 新增 `QuickCapsuleWidget.swift`，`Button(intent:)` 仅在 iOS 17 及以上可用（`minimumSystemVersion` 已经是 17.0）。
  7. `LockScreenWidgets.swift`：零金额（§5.5.6），并加 `.privacySensitive()` 分支。
  8. `QuickAddIntent.swift` 增加 `accountId` 与 `confirm` 参数。
  9. `YunshuWidgetBundle.swift` 注册新组件。
  10. **不修改**现有 `kind` 字符串。
- **必加测试**：
  - 正例：Swift harness 跑通全部向量；iOS SDK 的 `-typecheck` 通过。
  - 反例：锁屏视图的辅助函数在 `lock_screen_amounts=false` 时不输出任何金额文本；用旧的 v1 快照 JSON（没有任何 v2 字段）解码成功（回归测试）。
- **验收命令**（macOS，或交给 CI 上的 `mobile-ios-check`）：

  ```bash
  ./tools/mobile/native-logic-test.sh swift
  xcrun --sdk iphoneos swiftc -typecheck -parse-as-library -target arm64-apple-ios17.0 mobile/ios-widget/YunshuWidgets/*.swift
  ```

---

## 7. 全局验收、风险与回滚、ADR、未决问题

### 7.1 集成验收（Agy 在 `feat/mobile-sync-widgets-v2` 全部合入后执行）

```bash
for m in internal web cmd/yunshu cmd/yunshu-mcp server; do (cd "$m" && CGO_ENABLED=0 go build ./... && go vet ./... && go test ./... -count=1) || exit 1; done
(cd web && bun install --frozen-lockfile && bun run typecheck && bun test && bun run build:web)
./tools/gate/run.sh
```

端到端剧本（真机或模拟，填写在 PR 的「证据」段）：

1. 桌面连续 3 天手工记账：Today 页不出现任何「只覆盖到」告警（P0-2）。
2. 手机 PWA（Tailscale HTTPS）在飞行模式下记 2 笔：状态条显示「已暂存 2 笔」；恢复网络后在 10 秒内显示「已回传 2 笔」；账本中有 2 笔 `confirmed`，审计各有 2 条事件；`yunshu audit verify` 通过。
3. `yunshu ledger add --amount 12 --confirm --yes` 之后，`yunshu widgets status --check` 返回 0；`curl -H 'Authorization: Bearer yst_…' https://…/v1/widgets/snapshot` 返回 200，带同一个 If-None-Match 再请求返回 304。
4. 设置 `YUNSHU_AGENT_KEY` 后，`yunshu ledger add … --confirm --yes` 的退出码为 3。
5. 打开隐私遮罩：`curl … | grep -c _minor` 输出 0。
6. 手机在家配对后切换到蜂窝网（Tailscale 开启）：下一次同步自动切换到 Tailscale 地址并成功。

### 7.2 风险与回滚

| 风险 | 缓解 | 回滚 |
| --- | --- | --- |
| `RecordEntry` 重构改变了 `inputHash` | golden 测试（R1）；只抽函数，不改结构体 | 回退 L2（加性改动，可以独立回退） |
| `MonthSpend` 语义变化影响 Contract 向量 | R6 明确不改信封；M13 回归 | 回退 L1 |
| 指纹漏掉某类写入，导致快照陈旧 | `builder` 版本号、`as_of_date`、`entries_rowid` 兜底；`widgets refresh --force`；P1 的 broker 订阅 | `YUNSHU_WIDGETS_REFRESH=off`；`GetSnapshot` 降级为无条件 `Refresh` |
| 自动化令牌被滥用 | 按 scope 授权、只存哈希、可撤销、TTL、限流、与 RPC 隔离的测试 | 撤销令牌；回退 L4 的路由（不影响同步） |
| CLI 刷新拖慢写命令 | 指纹短路、`defer` 模式、3 秒超时 | `YUNSHU_WIDGETS_REFRESH=off` |
| APK 签名丢失或泄露 | secrets 只在 push 和手动触发时使用；比对证书指纹 | 撤换 secrets；产物只保留 14 天 |
| MyGo 升级改变宿主工程结构 | `verify-android-apk.sh` 守护类与资源；MyGo 版本固定为 v0.10.0 | 固定 MyGo 版本 |
| 离线队列密钥丢失（清除站点数据） | 只有尚未回传的记录受影响；状态条提示「本机暂存已不可读」 | 无（明确告知用户「清除站点数据会丢失尚未回传的离线记录」） |

### 7.3 ADR（决策记录）

| # | 决策 | 备选方案 | 理由 |
| --- | --- | --- | --- |
| D1 | 新方法 `RecordAndConfirmEntry`，单事务内写两条审计事件 | 扩展 `CreateEntry` 的 `status`；客户端调两次 RPC | 不破坏「新增必须是 pending」这一现有不变量；原子性；权限闸门集中；离线幂等只有一个键 |
| D2 | `manual` 一律视为事件型来源；只对自动生成的按日来源做展示归并 | 按 ID 前缀判断陈旧 | 语义正确（手工源没有馈送），同时不吞掉用户命名的源 |
| D3 | 持久化指纹由审计链头、changelog 头和 entries rowid 构成 | `PRAGMA data_version`（只在进程内有效）；文件 mtime | 跨进程可比、O(1)、覆盖全部受审计的写入 |
| D4 | 引入有 scope 的长效自动化令牌 | 复用 15 分钟的 access token；把令牌放进 URL | 自动化工具无法做 refresh 轮换；令牌放进 URL 会泄露到日志 |
| D5 | HTTP 响应 `no-store` 加弱 ETag | `private, no-cache` | 不在任何缓存中落地财务明文，同时保留程序化的条件请求 |
| D6 | 配对 URI 不新增字段，用 `urls` 顺序表达优先级；客户端按漫游安全选址并持久化全部候选 | 升级到 v3 payload | 旧客户端使用 `DisallowUnknownFields` 解码；兼容零成本 |
| D7 | PWA 离线队列 outbox-first，使用 AES-GCM 与不可导出密钥；非安全上下文下禁用 | 依赖 Service Worker 的 Background Sync | iOS 不支持 Background Sync；outbox-first 能抵御关闭页面；密钥方案如实说明了威胁模型 |
| D8 | 暂存到 `.mygo/android/mygo` 模块；使用稳定签名和 `versionCode` | 修改 MyGo 插件机制 | 只有 `:mygo` 模块同时拿得到插件依赖和 `YunshuMobilePlugin`；可覆盖升级是硬需求 |
| D9 | 复用现有 kind 与 receiver，加性新增形态 | 重命名 | 改名会让用户已经放置的组件消失 |
| D10 | 锁屏默认不显示金额 | 跟随 `privacy_masked` | 锁屏处于无鉴权的物理暴露面 |
| D11 | `schema_version` 保持为 1，加性扩展并引入 `content_rev` | 升级到 v2 | 三端旧解码器无需改动即可兼容 |
| D12 | 桌面「直接确认」首次默认关闭、记住选择；移动端默认开启 | 两端都默认开启 | 尊重现有的桌面审核习惯，同时消除移动端的摩擦（产品方案 §3） |

### 7.4 未决问题（需要 Agy 或产品拍板，不阻塞开工）

- **Q1**：桌面默认值（D12）是否改为开启？只需修改常量，不影响契约。
- **Q2**：Android `applicationId` 冻结为现有的 `app.yunshu.desktop`（本文的建议），还是首发前改为 `app.yunshu.mobile`？首个 APK 分发之后**不可更改**。
- **Q3**：KWGT 广播变量的 intent extra 名称需要真机核对（附录 B.4 已标注）。如果不可用，退回到 Tasker 方案。
- **Q4**：PWA 内是否开放「为本机生成自动化令牌」（接口已具备，UI 列为 P1）？

---

## 附录 A · 需求追踪矩阵

| 产品方案条目 | 本文章节 | Lane |
| --- | --- | --- |
| P0-1 手工与移动快记被强塞待确认 | §3.2、§4.1 | 2、9、10、11、12 |
| P0-2 `MonthSpend` 手工源假告警 | §3.1 | 1 |
| P0-3 CLI 写入与同步后快照失步 | §3.3、§2.3 | 3、10、11 |
| 断层 A：快记账户、币种、快捷金额、直接确认 | §4.1 | 12 |
| 断层 B：PWA 弱网丢单 | §4.2 | 7、12 |
| 断层 C：无原生 App 拿不到快照；APK 构建流水线 | §4.3、§4.5、附录 B | 4、8、10、13 |
| 断层 D：小组件视觉、时间游标、每日可花、同步微灯 | §5 | 3、13、14、15 |
| 流程 2：零注册配对、Tailscale 与 LAN | §4.4 | 5、6、13 |
| 严格边界（不变量） | §0.1 | 全部 |

---

## 附录 B · 即插即用模板（Lane 13 在 `automation-templates.ts` 中以真实中枢地址生成）

### B.1 iOS Scriptable 小组件脚本（令牌 scope：`widgets:read`）

```js
// 云枢 · 小组件（Scriptable，v2 契约）。首次在 App 内运行：填写中枢地址与只读令牌，保存到钥匙串。
// 主屏：Small 显示脉搏，Medium 显示预算跑道；锁屏 Accessory 一律强制 masked=1，只显示比率。
const KEY_HUB = "yunshu.hub", KEY_TOKEN = "yunshu.widgets.token";
const fm = FileManager.local();
const CACHE = fm.joinPath(fm.cacheDirectory(), "yunshu-snapshot.json");
const ETAG = fm.joinPath(fm.cacheDirectory(), "yunshu-snapshot.etag");
const FETCHED = fm.joinPath(fm.cacheDirectory(), "yunshu-snapshot.fetched");
const dyn = (l, d) => Color.dynamic(new Color(l), new Color(d));
const C = {
  surface: dyn("#FAF9F6", "#151922"), well: dyn("#F0EFE9", "#1E2431"), ink: dyn("#141519", "#F4F5F7"),
  ink2: dyn("#61646F", "#969EAE"), accentText: dyn("#0058C7", "#4DA3FF"), warnText: dyn("#9A4708", "#FBBF24"),
  negative: dyn("#C83232", "#FB7185"), positive: dyn("#127A43", "#34D399"),
};

async function setup() {
  const a = new Alert();
  a.title = "配置云枢小组件";
  a.addTextField("https://<mac>.<tailnet>.ts.net", Keychain.contains(KEY_HUB) ? Keychain.get(KEY_HUB) : "");
  a.addSecureTextField("yst_…（只读令牌）", "");
  a.addAction("保存"); a.addCancelAction("取消");
  if ((await a.present()) === -1) return;
  const hub = a.textFieldValue(0).trim().replace(/\/+$/, "");
  const tok = a.textFieldValue(1).trim();
  if (!/^https?:\/\//.test(hub)) throw new Error("地址需以 https:// 开头（推荐 Tailscale HTTPS）");
  if (!/^yst_[A-Za-z0-9_-]{43}$/.test(tok)) throw new Error("令牌格式不正确");
  Keychain.set(KEY_HUB, hub); Keychain.set(KEY_TOKEN, tok);
}

function cached() { return fm.fileExists(CACHE) ? JSON.parse(fm.readString(CACHE)) : null; }
function header(res, name) {
  const h = res.headers || {};
  for (const k of Object.keys(h)) if (k.toLowerCase() === name) return h[k];
  return null;
}

async function load(masked) {
  if (!Keychain.contains(KEY_HUB) || !Keychain.contains(KEY_TOKEN)) return { error: "未配置" };
  const req = new Request(`${Keychain.get(KEY_HUB)}/v1/widgets/snapshot?masked=${masked ? 1 : 0}`);
  req.headers = { Authorization: `Bearer ${Keychain.get(KEY_TOKEN)}` };
  if (!masked && fm.fileExists(ETAG) && fm.fileExists(CACHE)) req.headers["If-None-Match"] = fm.readString(ETAG);
  req.timeoutInterval = 8;
  try {
    const body = await req.loadString();
    const code = req.response.statusCode;
    if (code === 304) { fm.writeString(FETCHED, String(Date.now())); return { snap: cached() }; }
    if (code === 200) {
      const snap = JSON.parse(body);
      if (!masked) {
        fm.writeString(CACHE, body);
        const et = header(req.response, "etag"); if (et) fm.writeString(ETAG, et);
        fm.writeString(FETCHED, String(Date.now()));
      }
      return { snap };
    }
    return { snap: masked ? null : cached(), error: `HTTP ${code}` };   // 401/403/429/5xx：退回缓存，并显示徽标
  } catch (e) {
    return { snap: masked ? null : cached(), offline: true };
  }
}

const shanghaiToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const lastFetchAgeMin = () => fm.fileExists(FETCHED) ? (Date.now() - Number(fm.readString(FETCHED))) / 60000 : Infinity;

function runway(width, usedBp, elapsedBp, tone) {   // 浮点只用于几何，不参与金额
  const dark = Device.isUsingDarkAppearance(), pick = (l, d) => new Color(dark ? d : l);
  const dc = new DrawContext(); dc.size = new Size(width, 18); dc.opaque = false; dc.respectScreenScale = true;
  const fill = tone === "over" ? pick("#C83232", "#FB7185") : tone === "warning" ? pick("#B45309", "#FBBF24") : pick("#0066E6", "#4DA3FF");
  const p = new Path(); p.addRoundedRect(new Rect(0, 5, width, 8), 4, 4); dc.addPath(p); dc.setFillColor(pick("#E6E4DC", "#2A3140")); dc.fillPath();
  const fw = Math.max(8, Math.min(width, width * Math.min(usedBp, 10000) / 10000));
  const f = new Path(); f.addRoundedRect(new Rect(0, 5, fw, 8), 4, 4); dc.addPath(f); dc.setFillColor(fill); dc.fillPath();
  const x = Math.round(width * elapsedBp / 10000);
  dc.setFillColor(pick("#FAF9F6", "#151922")); dc.fillRect(new Rect(x - 2.5, 0, 5, 18));
  dc.setFillColor(pick("#141519", "#F4F5F7")); dc.fillRect(new Rect(x - 1, 1, 2, 16));
  return dc.getImage();
}

function tone(s) {
  const b = s.budget || {};
  if (b.state !== "complete") return "neutral";
  if ((b.used_bp ?? 0) >= 10000 || b.pace === "over") return "over";
  return b.pace === "ahead" ? "warning" : "accent";
}

async function build() {
  const fam = config.widgetFamily || "medium";
  const accessory = fam.startsWith("accessory");
  const { snap, offline, error } = await load(accessory);
  const w = new ListWidget(); w.backgroundColor = accessory ? Color.clear() : C.surface;
  w.url = "yunshu://today";
  if (!snap) { const t = w.addText(error === "未配置" ? "运行脚本完成配置" : "暂时无法连接中枢"); t.textColor = C.ink2; t.font = Font.mediumSystemFont(12); return w; }
  const b = snap.budget || {}, t = snap.today || {};
  const stale = snap.as_of_date !== shanghaiToday() || lastFetchAgeMin() > 120 || offline;
  if (accessory) {   // 锁屏：零金额
    const line = b.state === "complete" ? `预算 ${b.used_percent}% · 时间 ${b.month_elapsed_pct}%` : "未设预算";
    const x = w.addText(line); x.font = Font.semiboldSystemFont(13);
    const y = w.addText(`待确认 ${t.pending_count ?? 0}${stale ? " · 未更新" : ""}`); y.font = Font.systemFont(11);
    return w;
  }
  const head = w.addText(stale ? `本月已支 · 数据截至 ${snap.as_of_date.slice(5)}` : "本月已支");
  head.font = Font.mediumSystemFont(11); head.textColor = C.ink2;
  const big = w.addText(t.state === "empty" ? "待记账" : t.month_expense_text);
  big.font = Font.semiboldSystemFont(fam === "small" ? 26 : 28); big.textColor = stale ? C.ink2 : C.ink;
  big.minimumScaleFactor = 0.55; big.lineLimit = 1;
  if (fam === "small") {
    const s = w.addText(t.daily_safe_state === "unknown" ? "未设预算" : `今日可花 ${t.daily_safe_text}`);
    s.font = Font.mediumSystemFont(13); s.textColor = t.daily_safe_state === "exhausted" ? C.negative : C.ink;
  } else {
    w.addSpacer(6);
    if (b.state === "complete") {
      w.addImage(runway(300, b.used_bp ?? 0, b.month_elapsed_bp ?? 0, tone(snap)));
      const cap = w.addText(`已用 ${b.used_percent}% · 时间 ${b.month_elapsed_pct}% · 剩 ${b.days_left} 天`);
      cap.font = Font.mediumSystemFont(11); cap.textColor = C.ink2;
    } else {
      const cap = w.addText("设置月度预算，看清花钱节奏"); cap.font = Font.mediumSystemFont(12); cap.textColor = C.accentText;
    }
  }
  if ((t.pending_count ?? 0) > 0) { const p = w.addText(`${t.pending_count} 待确认`); p.font = Font.mediumSystemFont(11); p.textColor = C.warnText; }
  if ((snap.sync_summary?.open_conflicts_count ?? 0) > 0) { const c = w.addText(`冲突 ${snap.sync_summary.open_conflicts_count}`); c.font = Font.mediumSystemFont(11); c.textColor = C.negative; }
  w.refreshAfterDate = new Date(Date.now() + 30 * 60 * 1000);
  return w;
}

if (config.runsInApp && !config.runsWithSiri) { await setup(); }
const widget = await build();
if (config.runsInWidget) Script.setWidget(widget); else await widget.presentMedium();
Script.complete();
```

### B.2 iOS 快捷指令：一键记一笔（令牌 scope：`capture:confirm`；快捷指令以明文保存令牌，丢机后请立即撤销）

1. 「要求输入」：类型为数字，提示「金额（元）」。
2. 「计算」：`输入 × 100`，然后「将数字取整」选「正常」、到个位，结果存为变量 `amount_minor`（整数分）。
3. 「从菜单中选取」：餐饮 → 文本 `cat_food`；交通 → `cat_transport`；购物 → `cat_shopping`；结果存为 `category`。
4. 「文本」：`qc_` 加上「当前日期」（自定义格式 `yyyyMMddHHmmssSSS`）加「随机数 1000–9999」，存为 `idem`。
5. 「获取 URL 内容」：
   - 地址：`https://<mac>.<tailnet>.ts.net/v1/shortcuts/quick-capture`
   - 方法：POST
   - 头部：`Authorization: Bearer yst_…`、`Content-Type: application/json`
   - 请求体（JSON）：`idempotency_key=idem`、`amount_minor=amount_minor`（数字）、`currency=CNY`、`direction=expense`、`category_id=category`、`account_id=acct_wechat`、`confirm=真`（布尔值）
6. 「获取词典值」取 `amount_text` 与 `confirmed`，再用「显示通知」输出「已入账 ¥18.50」。请求超时时请先在云枢中核对，**不要**直接重复提交。

### B.3 Android HTTP Shortcuts：「云枢 · 记一笔（直接入账）」（令牌 scope：`capture:confirm`）

- 请求：
  - 方法：POST
  - URL：`{hub}/v1/shortcuts/quick-capture`
  - 头部：`Authorization: Bearer {capture_token}`、`Content-Type: application/json`
- 变量：
  - `amount`：文本输入，提示「金额（元）」；
  - `category`：选择列表，餐饮=`cat_food`、交通=`cat_transport`、购物=`cat_shopping`；
  - `account`：选择列表，微信支付=`acct_wechat`、支付宝=`acct_alipay`。
- 执行前脚本（纯整数换算，不使用浮点；函数名以 App 内的脚本文档为准）：

  ```js
  const raw = getVariable("amount").trim();
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(raw)) { showToast("金额格式不正确"); abort(); }
  const [y, f = ""] = raw.split(".");
  setVariable("amount_minor", String(parseInt(y, 10) * 100 + parseInt((f + "00").slice(0, 2), 10)));
  setVariable("idem", "hs_" + uuidv4().replace(/-/g, ""));
  ```

- 请求体：

  ```json
  {"idempotency_key":"{idem}","amount_minor":{amount_minor},"currency":"CNY","direction":"expense","category_id":"{category}","account_id":"{account}","confirm":true}
  ```

- 成功后脚本：

  ```js
  const r = JSON.parse(response.body);
  showToast((r.confirmed ? "已入账 " : "已存待确认 ") + r.amount_text);
  ```

- 执行设置中开启「无网络时等待并重试」：变量只解析一次，因此 `idem` 保持不变，重试是幂等的。

### B.4 Android KWGT（通过 HTTP Shortcuts 定时任务广播变量；令牌 scope：`widgets:read`）

- 在 HTTP Shortcuts 中新建 GET `{hub}/v1/widgets/snapshot`，头部带 `Authorization: Bearer {widgets_token}`，设置为每 30 分钟定时执行。
- 成功后脚本：

  ```js
  const s = JSON.parse(response.body);
  const v = {
    month: s.today.month_expense_text, today: s.today.today_expense_text, safe: s.today.daily_safe_text,
    used: String(s.budget.used_percent ?? ""), elapsed: String(s.budget.month_elapsed_pct ?? ""),
    pace: s.budget.pace ?? "unknown", pending: String(s.today.pending_count), asof: s.as_of_date,
    masked: s.privacy_masked ? "1" : "0",
  };
  for (const [k, val] of Object.entries(v)) {
    sendIntent({ type: "broadcast", action: "org.kustom.action.SEND_VAR", extras: [
      { name: "org.kustom.action.EXT_NAME", value: "yunshu" },
      { name: "org.kustom.action.VAR_NAME", value: k },
      { name: "org.kustom.action.VAR_VALUE", value: val } ] });
  }
  ```

- KWGT 公式示例：
  - `$br(yunshu, month)$`
  - `今日可花 $br(yunshu, safe)$`
  - `预算 $br(yunshu, used)$% · 时间 $br(yunshu, elapsed)$%`
  - `$if(br(yunshu, pace) = ahead, "快于时间", "节奏平稳")$`
- 陈旧判断：`$if(br(yunshu, asof) != df(yyyy-MM-dd), "数据截至 " + br(yunshu, asof))$`。
- **待真机核对**（§7.4 Q3）：`org.kustom.action.*` 这组 extra 名称以 KWGT 官方文档为准。如果不可用，改用 Tasker 的 HTTP Request 动作加 Kustom Variable 插件。**禁止**通过 KWGT 的 `wg()` 带令牌访问（它不支持请求头，而令牌放进 URL 会泄露）。
