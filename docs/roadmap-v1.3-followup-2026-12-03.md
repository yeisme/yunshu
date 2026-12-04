# 云枢（Yunshu）v1.3+ 后续路线图与可行性探索设计（2026-12-03）

> **文档性质**：基于本地已完成的 `v1.2.0` 基线（`HEAD = a79b94b`）所做的探索式路线规划与多方案可行性评估。**本文档不锁死单一架构终局，不修改任何应用代码、Schema、门禁或实时数据库**。
>
> **证据标注约定**：文中「`（已核实）`」指本次直接读取 `/Users/yeshugen/workspace/yunshu` 源码或门禁产物确认的事实；「`（推断）`」或「`（待实测）`」指基于代码结构推论、尚待基准或真机实验验证的判断。

---

## 0. 结论先行与 `v1.2.0` 基线盘点（已核实）

### 0.1 仓库、打包与门禁基线

| 维度 | `v1.2.0` 实态（已核实） | 关键锚点与备注 |
| --- | --- | --- |
| **Git 分支与远端状态** | 本地 `main` 领先 `origin/main`（`405d803`，`v1.1.0` PR #15）2 个未推送提交：`01f65b2`（116 文件）与 `a79b94b`（`chore: bump version to v1.2.0`） | 仅本地完成，`origin/main` 仍停在 `405d803`；未获用户明确确认前禁止 `git push` 或发版 |
| **本地构建产物** | `/Applications/云枢.app`（`1.2.0`）、`web/build/darwin-arm64/yunshu-1.2.0-arm64.dmg` | 本地 macOS arm64 可运行产物 |
| **全量门禁基线** | `ORIGINAL_REQUEST.md` 记录 `v1.2.0` 全量 `./tools/gate/run.sh` 4/4 PASS：`fe`（typecheck + `build:web` + 53 文件 387/387 测试）、`go`（6 模块 890/890 测试）、`contracts`（8/8）、`audits`（5/5 CDP） | 注：磁盘最新 `.gate/report.json`（`2026-12-03T10:41:08Z`）为一次 `--fast` 运行快照（`fe` 仅 typecheck、`go` 仅 `gofmt+vet`、`contracts` 8/8、`audits` 跳过） |
| **Schema 与存储** | `schemaVersion = 19`；`OpenStore` 启用 `WAL + synchronous(2) + foreign_keys(1) + busy_timeout(5000) + _txlock=immediate`、`SetMaxOpenConns(1)` | `internal/store/store.go:26,169-175`；`checkpointTruncate(ctx, strict)` 区分备份/关闭（`strict=false`）与恢复（`strict=true`） |
| **多账本（Profiles）** | `internal/profiles/manager.go` + `lock_{unix,windows}.go` 管理默认原地库与隔离 Profile SQLite | `web/main.go:81` 已接入 `shared.SetProfileStoreSwitcher(...)`；`app/main.go` 尚未接入 |
| **桌面共享层与双壳** | `internal/desktop/` 共 20 个非测试文件、无构建约束；`{web,app}/{app_bindings,sync_bindings,diagnostics,store_bindings}.go` 逐字节一致 | `web/src/mygo.ts` 导出 **30** 个服务命名空间；`web/main.go` 调用 `mygo.Bind*` **29** 次（`Ventures` 经 `web/venture.go`）；`app/main.go` 调用 `mygo.BindAs` **31** 次（含 `Ventures` 与原生 `TodayService`） |
| **离线渲染（Render）** | `internal/render/types.go:9-18` 内置 **10** 个 Editorial Studio SVG/@2x PNG 视图 | `monthly_overview`、`category_breakdown`、`cashflow_trend`、`balance_sheet`、`shock_runway`、`goals_progress`、`subscriptions_calendar`、`ventures_overview`、`budget_health`、`annual_review` |
| **MCP 工具面** | `cmd/yunshu-mcp/tools.go:320-374` 共 **52** 个工具：**25 `R`** / **22 `D`** / **5 `C`**；`backup.restore` 与 `archive.restore` 显式拒绝且受 `TestSpecToolCatalogMatchesCode` 守卫 | 四维权限交集（`Role ∩ TokenScope ∩ ResourceScope ∩ ActionRisk/Transport`，`remote` 仅限 `R`：`protocol.go:135-145`）；`UntrustedText`；`strictInt64`；加密 Agent Auth 保险库（含 Kill Switch） |
| **CLI 命令面** | `cmd/yunshu/complete.go:136-165` 暴露 27 组顶层命令（`auth`、`import`、`ledger`、`subscription`、`anomaly`、`amortization`、`investment`、`report`、`profile`、`budget`、`annual`、`tasks`、`proxy`、`render`、`fx`、`settlement`、`balance`、`goals`、`shock`、`attachments`、`archive`、`audit`、`backup`、`conflicts`、`serve`、`today`、`version` + 别名） | `internal/cli/cli.go` 与 `cmd/yunshu/complete.go` 仍为双路由结构；缺少 `quick-capture` 与 `sync` 顶层命令 |
| **同步与代理** | `internal/synchub/`（`yunshu serve` + `yunshu-sync://v1` 配对 URI）、`internal/syncclient/`（Argon2id + AES-GCM + OS Keychain/DPAPI 托管 + 3-way LWW）、`internal/netproxy/`（`sync_proxy.json` `0600` 原生多代理） | **硬性禁令**：已彻底移除并禁止 `tg://socks` / `yunshu-proxy://` 等代理链接导入/分享噱头；同步当前仅覆盖 **6** 类业务实体 + `sync_conflict` |
| **Web UI 路由** | `web/src/App.tsx:82-92` 共 **9** 个路由 + 全路由上下文 `FloatingQuickDock` | `today`、`ledger`、`ventures`、`shock`、`categories`、`subs`、`goals`、`balance`、`settings` |

### 0.2 2026-11-29 架构蓝图（`docs/architecture-product-roadmap-claude-2026-11-29.md`）承接核对矩阵

| 11-29 蓝图提案 | `v1.2.0` 状态（已核实） | 现存具体锚点与遗留缺口 |
| --- | --- | --- |
| WAL + `synchronous=FULL` + Checkpoint | **已落地** | `internal/store/store.go:169` 启用 `WAL + synchronous(2)`，`wal_bench_test.go` 已入仓 |
| `mcp_workflows.go` 拆分 & `internal/desktop` 共享层 | **已落地** | 4 对绑定文件受 `tools/gate/contracts/binding-parity.mjs` 字节一致性守卫 |
| RFC-1（现金流/Safe-to-Spend）、RFC-2（报销）、RFC-3（快记）、RFC-4（FX 快照） | **已落地** | Schema v8–v11 落库；遗留：快记 `web/src/lib/quick-capture.ts:32` 使用 `"quick_capture_unverified"` 与 `internal/store/app_schema.go:25` 5 值 CHECK 需核对对齐；`investment` 仍无 C 级确认 |
| `entity_appearance`、预算、年度回顾、规划任务时间轴 | **已落地** | Schema v15–v19；`planning_tasks` / `category_budgets` / `AnnualReviewPanel.tsx` 已上线 |
| 原生多代理（`internal/netproxy/`） | **已落地** | `ProxyProfile`、`BypassPrivateLAN`（含 Tailscale CGNAT `100.64.0.0/10`）、`RelayAuthRequest` 已上线 |
| **D4：`PendingQueue` 跨方向/跨币种求和** | **仍未关闭** | `spec/aggregation.md:51` 已定义按方向+币种分组及 `pending_minor` 返回 `null` 规则，但实现层 `internal/model/model.go:172`（仍为非空 `int64`）与 `internal/ledger/ledger.go:341`（`q.AmountMinor += e.AmountMinor`）尚未对齐 |
| **Manifest `domain_counts`** | **仍未关闭** | `internal/store/backup.go:29-41` `Manifest` 仅有物理表 `RowCounts`，无领域级 `domain_counts`；前端 `web/src/lib/backup.ts` 仍依赖表名启发式 |
| **`Store.Dataset(asOf)` 快照缓存** | **仍未关闭** | `internal/store/store.go:629-668` 每次调用全表读取 `ledger_entries`/`sources`/`accounts`/`fx_default_rates` 并重建快照 |
| **残余 `{web,app}` 壳绑定去重** | **部分未关闭** | 4 对受门禁文件已相同，但 `{web,app}/{ledger,ledger_envelope,planner,venture,workspace,import,store,profile_bindings}.go` 仍各自维护；`app/main.go` 缺少 `SetProfileStoreSwitcher` |
| **时间卫生收口** | **部分未关闭** | `cmd/yunshu/complete.go:92` nil clock 回退裸 `time.Now`（未转 `model.Shanghai`）；`cmd/yunshu-mcp/protocol.go:265` 已归一化至 `model.Shanghai`；`tools/gate/contracts/go-source/main.go:72` 仅扫描 `internal` 且 R2 #4 禁止修改 `tools/gate/` |

### 0.3 `v1.2.0` 新增域间结构性断层（已核实）

1. **同步实体覆盖断层（Sync Coverage Lag）**：Schema 已演进至 v19，但 `internal/syncclient/apply.go:79-120,185-250` 仅序列化并落盘 **6 类实体**（`ledger_entry`、`subscription`、`goal`、`account`、`venture`、`category`）与 `sync_conflict`。v8–v19 新增的 **15+ 张核心业务表**（`planning_tasks`、`planning_subtasks`、`category_budgets`、`reimbursement_claim*`、`fx_rate_snapshot`、`fx_default_rates`、`account_balance_snapshot`、`recurring_cashflow`、`assets`、`liabilities`、`asset_valuation_history`、`attachment_blob`/`attachment_link`、`entity_memo`、`entity_appearance`、`planning_baseline`、`entry_settlement`、`classification_rule`）均无法跨设备同步。
2. **混合版本同步静默漂移（Mixed-Version Skew）**：`internal/syncclient/apply.go:251-254` 对未知未来 `entity_type` 仅将其原样存入 `sync_entity_state` 并推进 `last_pulled_seq`，不回填业务表。若旧版（如 `v1.2.0`）节点先拉取了新版节点推送的实体，该旧节点日后升级到 `v1.3+` 时不会自动补水历史业务表，形成「同步光标已过、本地视图缺失」的隐蔽静默断层。
3. **冲突解决「脑裂」（Conflict Split-Brain）**：`ConflictReviewSheet.tsx:28,150` 与 `conflict-context.tsx:74` 的「接受现状」只写浏览器 `localStorage`（`yunshu.sync.conflictAcks.v1`），既不触发后端 `sync_conflicts.status='accepted'` 审计留痕（该能力仅存在于 CLI/MCP `conflicts.accept`，未绑定到 `internal/desktop/sync.go`），也不支持对自动 LWW 胜出结果的逐字段反向覆写。
4. **D→C MCP 闭环不对称与人机交接断点**：MCP 中 `reimbursement.draft_settlement`、`fx.draft_snapshot`、`amortization.draft_apply`、`investments.reconcile_draft` 仅有 D 级起草工具，无对应 C 级确认工具；桌面端也缺少待确认 Agent 草稿收件箱，用户仍需跳出对话流复制令牌或切 CLI 完成确认。
5. **多 Profile 与同步/原生壳割裂**：`syncclient/schema.go:13` 的 `sync_state` 主键硬编码 `profile_id = 'default'`，跨 Profile 切换与 Keychain 凭据命名空间未形成统一编排；`app/main.go` 亦未绑定 `SetProfileStoreSwitcher`。

---

## 1. 团队评估与优先级建议（P0 / P1 / P2）

> 评估原则：**账本可信度与数据不丢（Integrity） > 跨端核心闭环（Leverage） > 增量规划与体验深化（Depth）**。以下分级仅确立依赖先后与起步楔子，具体技术路线仍由 §2–§5 的决策触发条件决定。

| 优先级 | 主题 | 核心依据与依赖链 | 建议切入顺序（条件触发） |
| --- | --- | --- | --- |
| **P0 · 正确性与闭环补齐** | 1. 修复 D4 `PendingQueue` 跨方向/混币求和（对齐 `spec/aggregation.md:51`，调整 `internal/model/model.go:172` 与 `internal/ledger/ledger.go:341`）与 `quick_capture` `pending_reason` 契约对齐（`web/src/lib/quick-capture.ts:32` vs `internal/store/app_schema.go:25`）<br>2. 补齐 Backup `Manifest.domain_counts`（`internal/store/backup.go:29-41`）<br>3. 消除 `PolicySection.tsx` 过期 `TODO(T1)`、统一 `cmd/yunshu/complete.go:92` 时钟注入、补齐 `app/main.go` Profile 切换器<br>4. 打通桌面端 `Sync.AcceptConflict` 后端持久化（消灭 `localStorage` 脑裂） | **风险最低、信任收益最高**：D4 导致多币种或待确认退款出现错误合计金额；冲突脑裂导致跨浏览器/重装后冲突已读态丢失；这些缺陷不依赖新 Schema 演进，应先于一切功能扩展作为 `v1.2.1` 基线加固 | 无外部条件阻塞，建议作为 **Phase 1（`v1.2.1`）** 立即启动 |
| **P1 · 高价值跨端与协同演进** | 1. **多设备同步实体扩容与防漂移**：覆盖 v8–v19 业务表（优先 `planning_tasks`、`category_budgets`、`reimbursement_*`、`fx_*`、`assets`/`liabilities`、`classification_rule`），并封堵 `apply.go:251-254` 混合版本回填缺口与多 Profile Keychain 隔离<br>2. **Sync Hub 协同体验补全**：将服务端已有的 `/v1/devices` 与 `/v1/auth/sessions` 接入 `SyncSection.tsx`；补充 `yunshu sync` CLI、二维码/mDNS 配对或后台增量调度<br>3. **MCP D→C 闭环与 Agent-UI 协同**：补全 `reimbursement`/`fx`/`amortization`/`investment` C 级确认与 `budgets`/`rules`/`goals` 工具；探索桌面「Agent 待确认收件箱」或 MCP `resources`/`prompts` | 同步断层是目前 `v1.2.0` 最大的产品落差——用户在一台电脑上规划的 `planning_tasks` 与 `category_budgets` 无法同步到另一台电脑；MCP 缺 D→C 闭环直接打断「本地 AI 副驾」完整工作流。依赖 P0 冲突后端确认底座先合入 | 根据 §2（AI 宿主要求）与 §3（多设备同步模型选择）决策触发后，进入 **Phase 2（`v1.3`）** |
| **P2 · 深度规划、性能与工程鲁棒性** | 1. **规划与资产深度**：`planning_tasks` 资金目标接入 `CashflowRunwayStrip`、预算结转/多币种、投资盈亏/税负净口径报表<br>2. **热路径性能与组件拆分**：`Store.Dataset(asOf)` 缓存/下推、大文件拆分（`balance_sheet.go` 77 KB、`VentureAnalyticsCharts.tsx` 83 KB、`SyncSection.tsx` 71 KB）<br>3. **Render Gallery 与 CDP 全覆盖**：桌面统一导出 10+ 张 Render 图表，扩展 `m4-interaction-audit.mjs` 覆盖 `v1.2.0` 新交互面 | 属于高复利体验演进与大账本规模扩展；需以实测基准（如 5 万行账本耗时）与用户对多币种/投资的使用频率作为触发门槛，避免过早引入复杂度 | 待 Phase 2 数据跨端统一且有实测瓶颈数据时，进入 **Phase 3（`v1.4`）** |

---

## 2. 方向一：AI 与 MCP 生态深化（多方案可行性对比）

### 2.0 现状锚点与明确拒绝边界（已核实）

- **代码锚点**：`cmd/yunshu-mcp/tools.go:320-374` 注册 52 工具（25R / 22D / 5C），`protocol.go:135-213` 强制执行四维权限交集与 `remote` 仅读守卫，`protocol.go:534` 仅声明 `capabilities.tools`（`ListChanged: false`）；`internal/agentauth/` + `internal/desktop/agent_auth.go` 管理加密令牌库与全局 `kill_switch`；`internal/app/confirmation.go` 管理 `app_workflow_drafts` 与 `app_confirmation_tokens`。
- **现存缺口**：(1) `reimbursement.draft_settlement`、`fx.draft_snapshot`、`amortization.draft_apply`、`investments.reconcile_draft` 有 D 无 C；(2) `budgets` 写操作、`goals.simulate/coordinate`、`ventures.*`、`rules.*`、`import.*`、`profile.*`、`assets/liabilities` CRUD 未入 MCP；(3) 缺 MCP `resources` / `prompts`；(4) 缺桌面端 Agent 草稿收件箱与每 Key 速率/调用遥测；(5) `cmd/yunshu-mcp/protocol.go:265` 仍有一处 nil-clock 回退。
- **明确拒绝边界（Anti-Patterns）**：
  1. **绝不在 `yunshu` 二进制内嵌非确定性 LLM 推理引擎或第三方云端模型 SDK**：保持 MCP 作为唯一 AI 边界，由外部宿主（Claude Desktop、Cursor、本地 Ollama Bridge 等）驱动推理，云枢只输出带 `formula` 与 `refs` 的确定性结果（`docs/architecture-product-roadmap-claude-2026-11-29.md` §5.1）。
  2. **绝不绕过 C 级一次性人工确认令牌与 `expected_revision`**：任何确认态变更均不可靠「Agent 自审通过」自动入账。

### 2.1 竞争方案对比

#### Option A：纯无头外挂协议闭环（Headless Protocol Closure）
- **核心机制与代码触点**：保持云枢对 AI 流程完全无头。在 `cmd/yunshu-mcp/` 与 `internal/app/` 补全 4 个缺失的 C 级确认工具（`reimbursement.confirm_settlement`、`fx.confirm_snapshot`、`amortization.confirm_apply`、`investments.confirm_reconcile`），增量暴露 `budget.set/copy`、`rules.*`、`goals.simulate/coordinate`、`ventures.*`、`assets/liabilities` 工具；同时扩展 `protocol.go:338,490-544` 的 `initialize` 能力声明，新增只读 MCP `resources`（如 `yunshu://today`、`yunshu://budgets/current`、`yunshu://pending-confirmations`）与 MCP `prompts`（如月结盘点、报销核销、预算超支诊断模板），复用 `UntrustedText` 包装（`tools.go:60-82`）。
- **优势与适用场景**：架构最轻、零桌面 UI 侵入、与 `agentauth` 四维权限模型天然兼容；外部 MCP 宿主能直接拉取结构化上下文并完成完整「查询→起草→确认」回路。
- **代价、风险与反模式**：C 级令牌仍需用户在 CLI 或外挂脚本里手动核对签发，对于非 CLI 重度用户而言交互割裂；工具数若膨胀至 70+，部分上下文窗口较小的客户端会出现工具选择退化（需配合 `AllowedTools` 裁剪）。

#### Option B：桌面端确定性「Agent 待确认收件箱」协同桥（Desktop Agent Inbox Bridge）
- **核心机制与代码触点**：外部 MCP 宿主仍作为唯一智能生产者，但扩展 `internal/app/confirmation.go` 与 `internal/desktop/agent_auth.go`，允许 D 级工具在产出 `app_workflow_drafts` 时附带可渲染的摘要卡片（含 `render.chart` 视图引用、影响金额与 `expected_revision`），写入本地待审队列；在桌面端 `web/src/components/yunshu/` 新增「Agent 待办收件箱」（含徽标提醒与 `AgentAccessSection.tsx` 联动），用户在桌面 UI 一键点击「核验并确认」时由桌面端签发并消费 C 级令牌（调用 `AgentWriteService`），同时记录按 `key_id` 维度的调用计数与限流指标（`internal/agentauth/`）。
- **优势与适用场景**：彻底消除「复制 token → 切终端跑 CLI 确认」的断层，把人类守门（Human-in-the-loop）体验收口到原生桌面端；图形化 Diff + `UntrustedText` 隔离展示比终端纯文本更防误确认与提示注入。
- **代价、风险与反模式**：需跨 Go（`app` → `desktop` → `{web,app}` 绑定）与 React（`mygo.ts` codegen + `a11y/layout/mobile` 三审计）协同改造；必须严格校验「UI 展示的金额/对象与 `confirmation_token` 绑定哈希逐字节一致」，防止 TOCTOU 替换攻击。

#### Option C：本地声明式 Playbook / Trigger 自动化引擎（Local Deterministic Automation）
- **核心机制与代码触点**：在 `internal/app/` 或新包 `internal/automation/` 引入纯确定性、无模型的规则触发引擎（以 `actor_type='scheduler'` 运行在共享逻辑中），支持三类本地事件源：(1) 账单导入完成钩子（如触发 `reimbursement_settlement` 候选匹配）；(2) 周期调度（如月初提醒复制上月预算、每晚汇总待确认队列）；(3) 阈值告警（如 `budget.status` 达 `warn_pct`、`fx_rate_snapshot` 或资产估值 `stale_after_seconds` 超期）。命中后仅生成 `pending` 草稿、规划任务（`planning_tasks`）或桌面提示，绝不越权确认。同时补全桌面通知/摘要与 `cmd/yunshu` 子命令。
- **优势与适用场景**：不依赖外部 AI 客户端是否开启即可提供稳定、可重放的日常财务巡检与草稿预准备；所有规则纯 Go 逻辑，零模型幻觉与零联网风险。
- **代价、风险与反模式**：需要持久化规则配置与去重状态（大概率触发 Schema v20+ 或配置文件存储）；若在桌面后台常驻轮询，需严格遵守注入时钟与 SQLite 单连接并发礼仪（避免阻塞备份恢复）。

### 2.2 多维评估与决策触发条件

| 评估维度 | Option A（纯无头 MCP 闭环） | Option B（桌面 Agent Inbox 桥） | Option C（本地声明式 Playbook） |
| --- | --- | --- | --- |
| **可行性** | 高（全仓已有 52 工具与令牌机制） | 中高（后端草稿表已备，需补 UI 队列） | 中（需定义规则 DSL 与调度生命周期） |
| **工作量** | 小–中（Go + Spec + CLI 对齐） | 中–大（Go + Desktop 绑定 + UI + CDP） | 大（引擎 + 存储 + UI 管理 + 防重放） |
| **工程/安全风险** | 低（现有 `AuthorizeTool` 覆盖） | 中（需防确认界面与 token 目标错配） | 中（后台任务与 SQLite 锁竞争、规则误触发） |
| **Schema 影响** | 无（复用 `app_workflow_drafts` / `app_confirmation_tokens`） | 轻（`app_workflow_drafts` 增可选展示摘要字段或状态过滤索引） | 中（需规则定义/执行历史表，或独立 JSON 状态） |
| **Binding & MCP 影响** | MCP 工具扩容 + `resources`/`prompts`；Binding 零改动 | 新增 `AgentWriteService` / `AgentAuth` 收件箱方法 + `mygo.ts` 变更 | 新增自动化管理 Binding 与可选 MCP `automation.*` 工具 |
| **Gate 影响** | `spec-sync.mjs` 与 `TestSpecToolCatalogMatchesCode` 必改 | 同左 + 需过 `binding-parity` 与 5 项 CDP 审计 | 需严守 `timezone.mjs`（注入时钟）与 `money.mjs` |

- **客观决策触发条件（Decision Triggers）**：
  - **触发 A**：若日常主要通过 Claude Code / Cursor / Codex 等外部 MCP 客户端交互、且希望以最小成本实现全功能 AI 操作闭环 → **优先 Option A**。
  - **触发 B**：若高频使用外部 Agent 起草操作（如批量快记、报销结清、汇率录入），但明确拒绝在聊天窗外手动敲 CLI 确认命令 → **在 Option A 的 D→C 补齐之上叠加 Option B**。
  - **触发 C**：若用户期望「不开任何 AI 客户端也能自动完成导入后配对、预算预警与月初结转草稿」 → **启用 Option C**（并保持与 Option B 共用同一套待确认收件箱）。

---

## 3. 方向二：多设备同步与数据互通（多方案可行性对比）

### 3.0 现状锚点、专题约束与拒绝边界（已核实）

- **代码锚点**：
  - `internal/synchub/handler.go:65-87` 已完整提供 `/v1/auth/{register,login,refresh,logout,me,sessions,sessions/revoke}`、`/v1/devices`、`/v1/devices/register`、`/v1/devices/{id}/revoke` 与 `/v1/sync/{push,pull,state,status}`；`pairing.go` 生成无密钥 `yunshu-sync://v1?data=...`。
  - `internal/syncclient/apply.go:79-120,185-254` 仅处理 `ledger_entry`、`subscription`、`goal`、`account`、`venture`、`category` 6 类业务实体及 `sync_conflict`；**251–254 行** `default:` 分支把未知未来 `entity_type` 写入 `sync_entity_state` 并放行 `last_pulled_seq` 前进。
  - `internal/syncclient/schema.go:13` `sync_state` 主键默认 `profile_id = 'default'`；凭据通过 `custody_{darwin,windows,other}.go` 写入 OS Keychain/DPAPI（以服务/账号粒度托管）。
  - `web/src/components/yunshu/sync/ConflictReviewSheet.tsx:28,150` 与 `conflict-context.tsx:74` 将「接受现状」保存在 `localStorage`（`yunshu.sync.conflictAcks.v1`），未调用后端 `sync_conflicts` 持久化或覆写接口。
  - `internal/store/backup.go:29-41` `Manifest` 缺乏 `domain_counts`；`internal/netproxy/` 维护本机 `sync_proxy.json` (`0600`)，允许列表 `RelayAuthRequest` 仅中继 `/v1/auth/*` 与 `/v1/sync/state`。
- **明确拒绝边界**：
  1. **绝不提出、设计或恢复 `tg://socks`、`yunshu-proxy://` 等代理链接导入/分享噱头**：代理配置仅保留结构化的 `netproxy.ProxyProfile`、`sync_proxy.json` (`0600`) 与设置弹窗/CLI/MCP 表单。
  2. **绝不破坏服务端盲加密前提**：服务端/Hub 永远只存密文信封，不存储明文业务字段、不建服务端明文检索索引。

### 3.1 竞争方案对比

#### Option A：类型化逐实体扩展 + 双向冲突覆写闭环（Typed Full-Domain LWW + Override）
- **核心机制与代码触点**：
  1. **实体扩容**：`internal/syncclient/outbox.go:106-112` 已查询并推送全量 `changelog` 行，且 `planning_task`、`planning_subtask`、`budget`、`fx_default_rate`、`fx_rate_snapshot`、`reimbursement_claim`、`asset`、`liability`、`entry_settlement`、`planning_baseline` 与 `classification_rule` **已在 `internal/app/` 发出 `appendChangelog(...)`**；真正缺少 `changelog` 钩子的是 `entity_appearance`、`entity_memo`、`attachment_link`/`attachment_blob`、`account_balance_snapshot` 与 `recurring_cashflow`（位于 `internal/store/{appearance,attachments,cashflow}.go` / `internal/app/{appearance,attachments}.go`）。因此改造重点在于：(a) 为上述 5 类缺口实体补齐 `changelog` 写入；(b) 在 `internal/syncclient/apply.go` + `merge.go` 分批增加 Go 强类型编解码与 SQL 落盘分支：Batch 1 覆盖 `classification_rule`、`category_budgets`、`planning_tasks`、`planning_subtasks`、`entity_appearance`、`fx_default_rates`、`fx_rate_snapshot`；Batch 2 覆盖 `reimbursement_claim*`、`assets`、`liabilities`、`asset_valuation_history`、`account_balance_snapshot`、`recurring_cashflow`、`entry_settlement`、`entity_memo`、`planning_baseline`（严格按外键拓扑序落盘并遵守 `ledger_entries` 禁删触发器）。
  2. **混合版本漂移治理**：在 `sync_entity_state` 增加 `hydrated_at` / `min_schema_version` 标记（或本地版本升级迁移钩子）：当节点升级后发现 `sync_entity_state` 存在 `hydrated_at IS NULL` 且当前版本已认识的 `entity_type` 时，自动从 `base_snapshot_json` 本地重放水合到业务表，彻底消除 `apply.go:251-254` 的升级后历史漏同步。
  3. **多 Profile 与 Keychain 隔离**：将 `custody_{darwin,windows,other}.go` 的钥匙串 Account Key 从单一全局改为按 `profile_id`（或规范化 DB 指纹）分命名空间存储；明确 `sync_state` 虽每库一表但必须绑定 `profile_id` 元数据校验，防止切换 Profile 后串用另一账本的 `wrapped_data_key` 或 `server_url`。
  4. **冲突双向闭环**：在 `internal/desktop/sync.go` 与 `{web,app}/sync_bindings.go` 暴露 `AcceptConflict`（写回 `sync_conflicts.status='accepted'`）及 `OverrideConflictField`（按字段选 local/remote 生成新本地修订并追加 `audit_events` + `changelog` 推向远端），让 `ConflictReviewSheet.tsx` 彻底摆脱 `localStorage` 脑裂。
- **优势与适用场景**：全字段受 Go 编译期类型检查与外键触发器保护，3-way LWW 合并颗粒度精确到字段，无跨表语义失真；双端全表真实同步。
- **代价、风险与反模式**：每新增一张业务表（v20+）都要同步改 `apply.go` / `merge.go` / changelog 提取，维护线性增长；`attachment_blob`（大体积二进制图片/PDF）直接走 JSON changelog 同步会撞破 `synchub/handler.go:24` 的 `maxRequestBodyBytes = 4 MiB` 限制（需单独分块或排除在 JSON changelog 之外）。

#### Option B：版本化通用信封 + 能力协商增量同步 + 局域网发现 UX（Capability-Negotiated Envelope & Pairing UX）
- **核心机制与代码触点**：
  1. **协议与版本协商**：在 `synchub` `/v1/sync/{push,pull,state}` 与 `syncclient` 引入 `SyncEnvelopeV2`（携带 `schema_version`、`entity_type`、`dependency_rank`、`required_capabilities`），客户端握手时上报本地支持的 `entity_types` 集合；`syncclient` 将未知或暂缺前置外键依赖的记录落入显式 `sync_deferred_queue`（而非直接丢进 `apply.go:251-254` 后忽略），待升级或父实体抵达后按拓扑序重放。
  2. **UX 配对与设备/会话治理**：前端 `SyncSection.tsx` 接入 Hub 已实现但未暴露的 `GET /v1/devices`、`POST /v1/devices/{id}/revoke`、`GET /v1/auth/sessions`、`POST /v1/auth/sessions/revoke`（经 `internal/desktop/sync_hub.go` 或扩展 `SyncHub` 绑定），提供设备上下线列表与一键踢出；增加 `yunshu-sync://v1` 本地二维码渲染（零外部联网 SVG QR）及可选局域网 mDNS/DNS-SD（`_yunshu-sync._tcp`）发现与后台定时/聚焦增量 `PushPull` 调度；命令行补全 `cmd/yunshu/sync.go`。
- **优势与适用场景**：从机制上根治新旧版本设备混用（如 macOS 主机已升 v1.3、备用机仍停 v1.2）时的数据错序与漏水合问题；大幅降低局域网多设备配对、会话审计与吊销的操作门槛。
- **代价、风险与反模式**：需同步改动 `internal/synchub` 与 `server/` 协议契约；mDNS 跨子网/企业 Wi-Fi 易受组播隔离失效且在部分 OS 需额外权限或纯 Go UDP 广播维护，必须作为「手工地址与配对码之外的辅助发现」而非唯一通道；与 `netproxy` 的关系需确保局域网 mDNS 探测绝不走外部代理。

#### Option C：核心账本实时同步 + 快照/中继/开放格式分层互通（Tiered Sync + Interop Packages）
- **核心机制与代码触点**：
  1. **同步分层**：保持 `syncclient` 实时 LWW 专注核心高频流水与规划实体（6 类基础 + `planning_tasks`/`category_budgets`/`classification_rule`/`fx_*`），不强求把大体积 `attachment_blob`、历史 `asset_valuation_history` 或冷数据全部塞入 4 MiB JSON 增量流。
  2. **跨设备/跨生态互通包**：优先落地 `internal/store/backup.go:29-41` 的 `Manifest.domain_counts`（消除 `web/src/lib/backup.ts` 表名启发式），并扩展 `.ysarchive.zip` 支持「按时间/Profile/含附件」增量/全量可校验迁移包（含 `Manifest.AttachmentHashes` 增量去重）；在 `internal/importsvc/` 增加 **Beancount / QIF / 通用双栏复式记账文本** 双向导出与导入适配器，补全 `cmd/yunshu/quick_capture` CLI 与前端 `QuickCapture`（核对对齐 `internal/store/app_schema.go:25` `pending_reason` 枚举）。
  3. **跨网段直连与诊断**：保留 `internal/netproxy/` 现有结构化 SOCKS5/HTTP/HTTPS 代理，增加对 Tailscale/WireGuard CGNAT（`100.64.0.0/10`）连通性诊断提示与可选自签/本机局域网 TLS/mTLS 证书向导（仍不引入任何外部云中继或禁用代理 URI）。
- **优势与适用场景**：工程复杂度最可控，绕开 4 MiB 请求体限制与大附件 CRDT 难题；同时显著增强「本地优先账本在外部工具（Beancount/纯文本归档）间的数据主权与可迁移性」。
- **代价、风险与反模式**：非实时同步层的实体（例如纯靠归档包搬运的附件或历史快照）在双机并发修改下只能依赖单向/全量合并而非毫秒级 LWW；不能单独解决多设备日常规划协同的实时性诉求。

### 3.2 多维评估与决策触发条件

| 评估维度 | Option A（全实体类型化 LWW） | Option B（版本信封 + 设备/发现 UX） | Option C（分层同步 + 开放格式互通） |
| --- | --- | --- | --- |
| **可行性** | 高（沿用现有 `syncclient` 架构） | 中（需协议协商与调度器） | 高（各组件解耦，渐进交付） |
| **工作量** | 大（15+ 实体逐一映射与外键测试） | 大（协议升级 + Hub/UI 设备管理 + mDNS） | 中（分散在 `backup.go`、`importsvc/`、UI） |
| **工程/数据风险** | 中高（外键死锁、4 MiB 附件上限、混合版本） | 中（mDNS 跨网段边界、多 Profile 密钥切换） | 低（各格式与归档有离线 SHA-256 校验） |
| **Schema 影响** | 中（`sync_entity_state` 水合标记；业务表不变） | 中（`sync_deferred_queue` + 协议版本号） | 轻（`Manifest` JSON 增量扩展，表结构零改或微改） |
| **Binding & MCP 影响** | `Sync` 增 `AcceptConflict` / `OverrideConflict`；`Profiles` × `Sync` 状态联动 | `SyncHub` 增 `ListDevices/RevokeDevice/ListSessions/RevokeSession` | `Importer`/`Store` 增开放格式与校验字段；CLI 补 `sync`/`quick-capture` |
| **Gate 影响** | 极重（`ledger-delete`、`binding-parity`、`conflict-audit.mjs`） | 重（`binding-parity`、`a11y/mobile-audit`） | 轻–中（`spec-sync`、`money`） |

- **客观决策触发条件（Decision Triggers）**：
  - **前提公共底座**：无论选 A/B/C 哪条主线，`Sync.AcceptConflict` 消灭 `localStorage` 脑裂、`Profiles` × Keychain 凭据隔离、`/v1/devices` 与 `/v1/auth/sessions` 接入 `SyncSection.tsx`、`Manifest.domain_counts` 均可作为**正交前置模块**先行合入。
  - **触发 A**：若用户日常在 2 台以上同级别桌面设备高频并行编辑预算、规划任务、报销与资产估值 → **采用 Option A**（配 Option B 的延迟水合队列防混合版本漂移）。
  - **触发 B**：若频繁出现主备机版本不一致、多人/多设备频繁配对与吊销需求、或需要非技术友好型局域网零配置发现 → **优先 Option B** 协议与设备管理升级。
  - **触发 C**：若主要是一台主力机 + 偶发备份迁移/附件归档，且更看重 Beancount 等开源纯文本记账生态互操作 → **优先 Option C**。

---

## 4. 方向三：财务规划与分析深度（多方案可行性对比）

### 4.0 现状锚点（已核实）

- `internal/planning/` 包含 `cashflow.go`、`coordinate.go`、`shock.go`、`shock_baseline.go`、`venture.go`、`planner.go`，其中 `Forecast` 汇总账户余额快照、订阅、负债和 `recurring_cashflow`，但**未接入** Schema v19 `planning_tasks.target_amount_minor`/`due_date`。
- `internal/app/budgets.go` 与 `BudgetManagementSection.tsx` 支撑 `category_budgets`（Schema v18，目前为 CNY-only 月度限额与复制上月）。
- `internal/app/mcp_workflows_investment.go:18-120` 仅提供只读 `QueryInvestmentPositions` 与起草 `DraftInvestmentReconcile`，**缺少 `ConfirmInvestmentReconcile`**、未实现已实现/未实现盈亏与股息/分红流水关联，且前端无独立投资持仓调账面板。
- `internal/app/annual_review.go` 与 `AnnualReviewPanel.tsx` 支持年度回顾 PNG/MD 导出，但尚无 `basis: net_of_reimbursement` 报销净口径切换与自由职业/副业季度预估税额视图。
- `internal/ledger/ledger.go:341` D4 跨方向/混币 `PendingQueue` 相加缺陷仍在。

### 4.1 竞争方案对比

#### Option A：跨域统一规划引擎联动（Unified Planning Engine Coupling）
- **核心机制与代码触点**：在 `internal/planning/cashflow.go` 与 `coordinate.go` 建立统一资金占用模型：(1) 引入 `IncludePlanningTasks` 开关，将 `planning_tasks` 中未完成且含 `target_amount_minor` + `due_date` 的任务按到期日映射为计划流出/预留项，直接参与 `SafeToSpend` 与 `ShockRunway` 跑道扣减；(2) 扩展 `category_budgets`（Schema v20 迁移）支持 `currency` 字段与可选 `rollover_mode`（`none | carry_positive | cap`），允许把剩余可用预算作为现金流预测上限或安全边际；(3) 同步清理 `internal/ledger/ledger.go:341` D4（对齐 `spec/aggregation.md:51` 已定义的按方向+币种分组及单币种守卫）。
- **优势与适用场景**：把「记账（`ledger`）— 预算（`budgets`）— 里程碑任务（`planning_tasks`）— 自由可支配（`SafeToSpend`）」真正串成一条闭环资金驾驶舱，让 `Today` 与 `#/goals` 时间轴上的资金承诺产生真实财务约束。
- **代价、风险与反模式**：模型耦合度提升，若 `planning_tasks` 与 `goals` 各自同时配置 `target_amount_minor` 极易造成**重复预留（Double Counting）**；必须引入显式归属规则（如按 `subject_kind='goal'` 去重扣减）和新的 `warnings` 枚举；且预算增加多币种与结转必须全量遵循 `int64 *_minor` 与显式 `fx_rate_snapshot`（禁止隐式汇率）。

#### Option B：独立垂直模块深化——投资对账闭环与净口径/税务报表（Vertical Module Depth）
- **核心机制与代码触点**：保持现有现金流与预算模型轻耦合，集中补全两条高含金量垂直能力：(1) **投资闭环**：在 `internal/app/mcp_workflows_investment.go` 实现 `ConfirmInvestmentReconcile`（复用 `checkTokenNotReusedOrInvalidTx` 与 `asset_valuation_history`）、新增成本基准（Cost Basis）与持仓收益率计算（严格基于 `big.Int` 有理数，不出现 float 金额）、股息/分红账目与资产关联、以及 `Today` 页面过期估值提醒（基于 `StaleCount`）与前端调账抽屉；(2) **税务与净口径增强**：在 `internal/app/annual_review.go` 与 `ExportSection` 开放 `basis: "gross" | "net_of_reimbursement"` 口径切换、个人/副业（`ventures`）可抵扣凭证完整度检查（联动 `attachment_link`）以及可配置的阶梯/定率预留税款测算器。
- **优势与适用场景**：高复用现成表结构（`assets`、`asset_valuation_history`、`reimbursement_claim*`、`attachment_link`），无需推翻规划核心算法；显著提高投资账户记账人与自由职业/副业用户（即 `Ventures` 重度用户）的年度复盘与报税实用性。
- **代价、风险与反模式**：投资估值仍需严格坚持「人工/对账单确认快照，不接入不可审计的野鸡实时爬虫或引导金融产品」，对高频交易用户手工录价仍有操作成本；税务测算须明确标注「辅助估算，非税务申报依据」以免误导。

#### Option C：零新增写表——只读衍生分析与 Render Studio 视图扩展（Zero-Write Read-Only Analytics & Render）
- **核心机制与代码触点**：暂不发起 Schema v20 写迁移，聚焦纯读计算与离线图表输出：在 `internal/planning/` 与 `internal/app/domain_queries.go` 新增只读对比投影（计划任务 vs 实际月均储蓄偏差、订阅年化膨胀率、未结清报销账龄分布、估值过期清单）；在 `internal/render/types.go` 将内置视图从 10 个扩展至 13 个（新增 `planning_tasks`、`reimbursements`、`tax_summary` 或 `net_worth_attribution`），并在 CLI `yunshu render` 与 MCP `render.chart` 自动透传。
- **优势与适用场景**：零 Schema 迁移风险、零同步协议兼容负担、与当前 `v1.2.0` 数据库完全前后兼容；非常适合快速验证分析口径是否真正对用户有用。
- **代价、风险与反模式**：无法承载需要持久化的新状态（如跨月预算结转余额、已确认投资调账记录）；属于「展示层与指标层增强」，不能替代缺失的业务写入闭环。

### 4.2 多维评估与决策触发条件

| 评估维度 | Option A（规划/预算/任务联动） | Option B（投资闭环 + 净口径/税务） | Option C（零写表只读 + Render 扩容） |
| --- | --- | --- | --- |
| **可行性** | 中（需防 Goal 与 Task 重复计提） | 高（后端表结构几乎全部就绪） | 极高（纯读路径 + 现有 Render 管线） |
| **工作量** | 大（Schema v20 + 规划算法 + Spec + UI） | 中–大（App + MCP + 新 UI 抽屉） | 小–中（Go 只读聚合 + SVG/PNG 模板） |
| **工程/口径风险** | 中高（重复扣减与多币种聚合边界） | 低–中（股息归属与成本基准边界） | 极低（不影响现有账本写入与状态机） |
| **Schema 影响** | 有（Schema v20：`category_budgets` 多币种/结转） | 无或极轻（`assets`/`reimbursement_*`/`attachment_link` 已就绪） | 零（不改 Schema v19） |
| **Binding & MCP 影响** | `Planner`/`Budgets` 签名扩容 + `budget.set` 入 MCP | 补齐 `investments.confirm_reconcile` + `AnnualReview` 口径参数 | `Render` 视图枚举扩容；MCP `render.views` 自动体现 |
| **Gate 影响** | `spec-sync`、`money`、`m4-interaction-audit` | `TestSpecToolCatalogMatchesCode`、`money`、`a11y/layout` | 需验证新 Render 视图暗黑/浅色与脱敏 `--redact` |

- **客观决策触发条件（Decision Triggers）**：
  - **触发 A**：若日常深度依赖 `Today` Safe-to-Spend 决策日常消费上限，且已在 `#/goals` 时间轴录入大量带金额/到期日的 `planning_tasks` → **优先 Option A**。
  - **触发 B**：若持有多类证券/基金资产或频繁开展副业（`Ventures`）与报销（`Reimbursements`），苦于「投资只能草稿不能确认、年报看不到净口径与凭据缺口」 → **优先 Option B**。
  - **触发 C**：若希望在最小改动半径内先扩充复盘图表与 CLI/MCP 洞察卡片、快速试错指标口径后再决定是否固化进 Schema v20 → **先以 Option C 作为探路楔子**。

---

## 5. 方向四：桌面 UX 与工程鲁棒性（多方案可行性对比）

### 5.0 现状锚点（已核实）

- **性能与大文件热点**：`internal/store/store.go:629-668` `Store.Dataset(asOf)` 每次调用开启只读事务全量加载 `ledger_entries`、`sources`、`accounts` 及 `fx_default_rates` 并构造 `ledger.Dataset`；后端大文件集中于 `internal/app/balance_sheet.go`（~77 KB）、`reimbursement.go`（~55 KB）、`entry.go`（~53 KB）、`category.go`（~49 KB）、`venture.go`（~48 KB）、`classification_rule.go`（~46 KB）；前端集中于 `web/src/components/yunshu/charts/VentureAnalyticsCharts.tsx`（~83 KB）、`settings/SyncSection.tsx`（~71 KB）、`timeline/PlanningTimelineView.tsx`（~42 KB）。
- **跨壳与代码卫生**：4 对受门禁文件逐字节一致，但 `{web,app}/{ledger,ledger_envelope,planner,venture,workspace,import,store,profile_bindings}.go` 仍分壳维护；`app/main.go` 未接 `SetProfileStoreSwitcher`；`cmd/yunshu/complete.go:92` nil clock 回退裸 `time.Now`；`PolicySection.tsx:398,399,466,487,792` 遗留 5 处过期 `TODO(T1)` 注释；`internal/cli/cli.go` 与 `cmd/yunshu/complete.go` 双路由器并存。
- **测试与渲染暴露**：`tools/gate/sections/audits.mjs` 运行 5 项 CDP 审计，但 `v1.2.0` 新增互动组件（`PlanningTimelineView`、`GoogleTaskChecklist`、`SyncProxyDialog`、`SyncHubHostCard`、`AnnualReviewPanel` PNG 导出）交互深度覆盖不足；桌面 UI 仅 `AnnualReviewPanel.tsx` 接出了 PNG 导出，其余 9 个 `internal/render` 视图未在桌面端统一展示。

### 5.1 竞争方案对比

#### Option A：存储与前端热路径性能优先（Hot-Path Caching & Bundle Splitting）
- **核心机制与代码触点**：
  1. **Go 侧快照缓存 / 查询下推**：在 `internal/store/store.go` 为 `Store.Dataset(asOf)` 增加基于「SQLite `PRAGMA data_version` + 本进程写入纪元（`writeEpoch`）+ `as_of` 日期键」的只读 LRU/单槽缓存（命中直接复用不可变 `Dataset`，跨进程写入由 `data_version` 自动失效，写后立即 bump `writeEpoch`）；同步评估将高频聚合（如 `Today` KPI、分类统计）逐步下推为 SQL 聚合而非全量加载 `d.entries`。
  2. **单体模块化拆解**：按 11-29 蓝图 §4.2 的零 diff 机械拆分法拆分 `internal/app/balance_sheet.go` 等 50 KB+ 文件与前端 `VentureAnalyticsCharts.tsx`、`SyncSection.tsx`、`PlanningTimelineView.tsx`，并对重图表子组件实施路由内按需 `lazy()` 分包，压缩首屏 JS 解析开销。
- **优势与适用场景**：当个人账本积累到 2 万–10 万行以上时，直接决定 `Today`、`Ledger` 切换与 `Planner` 的交互帧率；同时降低 AI/开发者后续阅读与并行改动的上下文冲突率。
- **代价、风险与反模式**：`Dataset` 缓存若失效条件遗漏（如忽略了另一个进程 `yunshu-mcp` 或 `yunshu` CLI 的并发写入），会导致桌面读取陈旧视图——**必须用 `PRAGMA data_version` + 实测并发双进程写入回归测试守卫，不可仅靠进程内布尔标志**。

#### Option B：跨壳一致性与故障自愈收口（Shell Parity, Hygiene & Recovery Hardening）
- **核心机制与代码触点**：
  1. **双壳完全收口**：将 `{web,app}` 之外的残余 8 对壳包装文件中可共用逻辑下沉 `internal/desktop/`，并在 `app/main.go` 接入 `shared.SetProfileStoreSwitcher(...)`；逐步将 `internal/cli/cli.go` 遗留子命令收敛进 `cmd/yunshu/` 单一路由器。
  2. **卫生与时钟契约清理**：消除 `PolicySection.tsx:398,399,466,487,792` 的过期 `TODO(T1)`（若 `theme.tsx` 已实现则清理注释与死守卫，未实现则显式转正为产品开关或移除失效分支）；将 `cmd/yunshu/complete.go:92` 改为显式 `.In(model.Shanghai)`（不触动 `tools/gate/contracts/go-source/timezone.go`，因 `main.go:72` 仅扫描 `internal` 且 R2 #4 禁止修改 `tools/gate/`）。
  3. **故障恢复与自愈演练**：补全 `Manifest.domain_counts`（`internal/store/backup.go`）；加固 `sync_outbox` 部分批次推送失败/幂等重放、WAL `ErrCheckpointBusy` 重试退避与恢复前预检指引；补齐 Windows 交叉编译与 DPAPI/OCR 退化路径的静态/单测验证。
- **优势与适用场景**：消灭双壳（Web 壳 vs 原生 `app/` 壳）与双 CLI 入口长期演进中的隐性行为漂移，大幅提升「异常断电 / 跨进程占锁 / 恢复失败」场景下的抗毁性与可维护性。
- **代价、风险与反模式**：几乎全是内部结构与可靠性收益，终端用户短期视觉感知不强；绑定文件移动时需极度小心 `mygo generate` 的注释与参数名提取机制（`docs/architecture-product-roadmap-claude-2026-11-29.md` §3.1 已核实机制约束）。

#### Option C：交互质量、CDP 全量回归与离线 Render 画廊深化（UX Polish, CDP Coverage & Render Gallery）
- **核心机制与代码触点**：
  1. **离线 Render Studio 桌面画廊**：在桌面端（例如 `Settings` 或 `Reports/Export` 抽屉，**不改动 `NAV[].label` 顶级导航**）新增「财务简报画廊」，统一暴露 `internal/render` 全部 10+ 视图的 SVG 预览、深/浅色主题切换、脱敏导出（`--redact`）与 @2x PNG 一键保存（复用 `AnnualReviewPanel.tsx` 与 `desktop` 渲染绑定）。
  2. **CDP 审计深度扩容**：扩展 `web/tools/m4-interaction-audit.mjs` 与相关回归用例（在不破坏 `tools/gate/` 核心契约的前提下于 `web/tools/` 增补断言），覆盖 `PlanningTimelineView` 拖拽/筛选、`GoogleTaskChecklist` 子任务联动、`SyncProxyDialog` 表单校验与连通测试、`SyncHubHostCard`、`AnnualReviewPanel` 导出；同时补充深色模式（`--dark`）与 `360px/390px` 窄屏全态覆盖。
- **优势与适用场景**：直击用户桌面端高频交互打磨，让已经投入大量工程成本建成的 10 套 Editorial Studio 离线视图真正被桌面端日常消费（不再只藏在 CLI/MCP 里），并用真实无头 Chrome 锁死 `v1.2.0+` 复杂交互不退化。
- **代价、风险与反模式**：新增 UI 画廊必须零违例通过 `a11y-audit.mjs`（0 硬编码色值、0 无 ring `outline-none`）、`layout-audit.mjs`（禁 `Loader2`/`animate-spin`/原始 `sm:max-w-*`）与 `mobile-audit.mjs`；CDP 审计扩容若不控并发与超时可能拉长 `./tools/gate/run.sh` 耗时。

### 5.2 多维评估与决策触发条件

| 评估维度 | Option A（热路径缓存与拆分） | Option B（跨壳一致、卫生与自愈） | Option C（Render 画廊与 CDP 扩容） |
| --- | --- | --- | --- |
| **可行性** | 高（`data_version` 机制成熟） | 高（可增量逐项清理） | 高（后端 10 视图已存在） |
| **工作量** | 中（缓存 + 50k 行压测 + 拆分） | 中（分散在双壳、CLI、Backup） | 小–中（前端画廊弹窗 + 测试脚本） |
| **工程/回归风险** | 中（跨进程缓存一致性需严测） | 低–中（`mygo.ts` 零 diff 守卫） | 低（只读展示与自动化回归） |
| **Schema 影响** | 零 | 零（`Manifest` JSON 增量） | 零 |
| **Binding & MCP 影响** | 零或极轻（`mygo.ts` 保持兼容） | `{web,app}` 残余对去重；`Store` 增 `domain_counts` | `Desktop` 暴露统一 `RenderChart`/`RenderViews`（若未暴露） |
| **Gate 影响** | 显著缩短测试/运行延迟，无新增规则冲突 | `timezone.mjs`、`binding-parity.mjs`、`go test -race` | `a11y/layout/mobile/m4-interaction-audit.mjs` |

- **客观决策触发条件（Decision Triggers）**：
  - **触发 A**：当 `wal_bench_test.go` 或用户真实库（> 1 万条流水）实测 `Store.Dataset(asOf)` 单次耗时 > 50 ms 或页面切换出现可见卡顿 → **优先触发 Option A**。
  - **触发 B**：作为跨入下一阶段大特性（如 §3 同步扩容）前的稳态清理，或准备推广原生 `app/` 壳使用 → **优先触发 Option B**。
  - **触发 C**：若希望在最小架构风险下快速提升桌面端可见交付感、让非 CLI 用户也能用上全部 10 张财务简报并加固回归网 → **优先触发 Option C**。

---

## 6. 分阶段可落地任务拆解与客观验收标准（Phased Roadmap）

> 以下任务卡按 **Phase 1（`v1.2.1` 基线加固）→ Phase 2（`v1.3` 协同与 MCP 闭环主线）→ Phase 3（`v1.4` 深度规划与工程扩展）** 编排。Phase 2 与 Phase 3 严格挂接 §2–§5 的**决策触发条件**，同一 Phase 内不同任务卡的**预期写域保持互斥（Disjoint File Ownership）**，便于按 `herdr` worktree 并行调度。
>
> **跨端绑定生成约定（R2 #10）**：派生文件 `web/src/mygo.ts` **不归属任何单个并行 worktree 的预期写域**；各 Go 绑定/模型卡在各自 worktree 内完成 Go 侧改动后，由集成步骤统一执行一次 `(cd web && bun run generate)` 重新生成并提交 `web/src/mygo.ts`，彻底避免并行分支冲突。

### Phase 1：`v1.2.1` 正确性修复、卫生收口与同步底座对齐（无方向锁死，建议立即执行）

| 任务卡 | 优先级 | 前置依赖与决策触发 | 预期写域（Disjoint） | 具体改动范围（Schema / App / Desktop / MCP / CLI / Web / Spec） | 客观验收标准与精确验证命令 |
| --- | --- | --- | --- | --- | --- |
| **P1-1 · D4 PendingQueue 与 QuickCapture 枚举对齐** | **P0** | 无（缺陷修补） | `internal/model/model.go`、`internal/ledger/`、`web/contract_vectors_test.go`、`web/src/lib/today-pending.ts`、`web/src/pages/Today.tsx`、`web/src/lib/quick-capture.ts`、`web/src/lib/quick-capture.test.ts`（`spec/aggregation.md` 只读校对无漂移） | **Model/Ledger/Web**：`spec/aggregation.md:51` 已定义 §8 规则（`pending_mixed_directions`/`pending_mixed_currencies`、`pending_minor` 返回 `null`），无需改写 Spec；调整 `internal/model/model.go:172`（`PendingQueue.AmountMinor` 改为可空或新增分组汇总）与 `internal/ledger/ledger.go:341` 按方向+币种分组及单币种守卫；同步更新 `web/contract_vectors_test.go:109-111`、`web/src/lib/today-pending.ts` / `Today.tsx`；核对并统一 `web/src/lib/quick-capture.ts:32` 与 `internal/store/app_schema.go:25` 的 `pending_reason` 枚举并补 `quick-capture.test.ts` 用例 | 1. 新增单测覆盖退款+支出混加、多币种 `PendingQueue` 行为与 QuickCapture 合法入库。<br>2. `(cd internal && go test -race ./ledger/ -run TestPendingQueue -v)`<br>3. `(cd web && go test -race ./... && bun run typecheck && bun test)`<br>4. `node tools/gate/contracts/spec-sync.mjs && node tools/gate/contracts/money.mjs` |
| **P1-2 · Backup Manifest `domain_counts` 与自愈加固** | **P0** | 无（11-29 蓝图遗留） | `internal/store/backup.go`、`internal/store/backup_test.go`、`internal/desktop/store.go`、`{web,app}/store_bindings.go`、`web/src/lib/backup.ts` | **Store/Desktop/Web**：在 `Manifest` 增加独立 `domain_counts map[string]int64`；`VerifyDetailed` 对存在 `domain_counts` 的备份做比对，兼容无此字段的旧备份；透传至 `StoreBackupRecord`/`StoreVerifyResult`；`web/src/lib/backup.ts` 优先消费 `domain_counts` 并保留旧启发式回退 | 1. 新旧 Manifest 校验双路径测试全绿。<br>2. `(cd internal && go test -race ./store/ ./desktop/ -run 'TestBackup|TestVerify')`<br>3. `node tools/gate/contracts/binding-parity.mjs`<br>4. `(cd web && bun run typecheck && bun test src/lib/backup*)` |
| **P1-3 · 冲突后端 `AcceptConflict` 闭环（消灭 `localStorage` 脑裂）** | **P0** | 无（同步交互主线前置底座） | `internal/desktop/sync.go`、`{web,app}/sync_bindings.go`、`web/src/components/yunshu/sync/` | **Desktop/Bindings/Web**：在 `internal/desktop/sync.go` 增加 `SyncAcceptConflicts`（调用 `syncclient` 将 `sync_conflicts.status` 置为 `'accepted'` 并记录操作审计）；同步更新 `{web,app}/sync_bindings.go`；`conflict-context.tsx` 与 `ConflictReviewSheet.tsx` 改由后端持久化状态源驱动（移除或降级 `localStorage` 仅作离线兜底） | 1. `{web,app}/sync_bindings.go` 保持逐字节一致。<br>2. 重开页面后冲突已读状态从 SQLite 持久化读回。<br>3. `(cd internal && go test -race ./desktop/ ./syncclient/)`<br>4. `(cd web && bun run build:web) && node web/tools/conflict-audit.mjs && node tools/gate/contracts/binding-parity.mjs` |
| **P1-4 · 时间契约、过期注释与双壳/Profile 卫生收口** | **P1** | **依赖**：P1-2、P1-3 合入后执行 | `cmd/yunshu/complete.go`、`cmd/yunshu-mcp/protocol_test.go`、`app/main.go`、`web/src/components/yunshu/settings/PolicySection.tsx`（**禁止改动 `tools/gate/`**） | **CLI/MCP-Test/App/Web**：`cmd/yunshu/complete.go:92` 回退时钟归一化至 `model.Shanghai`；`cmd/yunshu-mcp/protocol.go:265` 已归一化至 `model.Shanghai`，在 `protocol_test.go` 补齐 nil-clock 注入回归测试（`tools/gate/contracts/go-source/main.go:72` 仅扫描 `internal` 且 R2 #4 禁止改 `tools/gate/`）；将 `app/main.go` 接入 `SetProfileStoreSwitcher`；清理 `PolicySection.tsx:398,399,466,487,792` 过期 `TODO(T1)` | 1. `(cd cmd/yunshu && go test -race ./... ) && (cd cmd/yunshu-mcp && go test -race ./...)`<br>2. `(cd app && go test -race ./...)`<br>3. `node tools/gate/contracts/timezone.mjs`<br>4. `(cd web && bun run build:web) && node web/tools/a11y-audit.mjs && node web/tools/layout-audit.mjs` |

### Phase 2：`v1.3` 协同与 MCP 闭环主线（按决策触发条件启用）

> **调度前提**：Phase 1 全绿合入（含统一 `bun run generate` 刷新 `web/src/mygo.ts`）；且团队根据真实使用场景触发对应选项开关。

| 任务卡 | 优先级 | 前置依赖与决策触发 | 预期写域（Disjoint） | 具体改动范围（Schema / App / Desktop / MCP / CLI / Web / Spec） | 客观验收标准与精确验证命令 |
| --- | --- | --- | --- | --- | --- |
| **P2-1 · 同步实体扩容、混合版本防漂移与多 Profile 密钥隔离** | **P1** | **依赖**：P1-3。<br>**触发**：§3 Option A 或 Option B（多设备编辑 v8–v19 实体） | `internal/syncclient/`、`internal/synchub/`（若选 B 含协议版本）、`internal/profiles/`、`internal/store/appearance.go`、`internal/store/attachments.go`、`internal/store/cashflow.go`、`internal/app/appearance.go`、`internal/app/attachments.go`、`spec/auth-sync-v19.md`、`spec/CONFLICT-RESOLUTIONS.md` | **SyncClient/Store/App/Profiles/Spec**：为尚缺钩子的 `entity_appearance`、`entity_memo`、`attachment_link`/`attachment_blob`、`account_balance_snapshot`、`recurring_cashflow` 补齐 `changelog` 写入（其余 11 类 v8–v19 实体已在 `internal/app/` 发出 `appendChangelog`）；分批补全 `syncclient/apply.go` + `merge.go` 强类型水合；新增 `hydrated_at` / 延迟队列修复 `apply.go:251-254` 混合版本升级漏同步；为 `custody_{darwin,windows,other}.go` 增加 `profile_id` 命名空间隔离与 `sync_state` 校验 | 1. 新增双端并发修改 + 混合版本（旧拉新后升级再重放）+ 多 Profile 切换不串密钥测试。<br>2. `(cd internal && go test -race ./syncclient/ ./synchub/ ./profiles/ ./store/ ./app/)`<br>3. `(cd internal && GOOS=windows go vet ./syncclient/ ./profiles/)` |
| **P2-2 · Hub 设备/会话管理、冲突字段覆写与 CLI `sync`** | **P1** | **依赖**：P1-3，与 P2-1 协调接口。<br>**触发**：§3 Option B 协同 UX 升级 | `internal/desktop/sync_hub.go`、`{web,app}/sync_bindings.go`、`web/src/components/yunshu/settings/SyncSection.tsx`、`web/src/components/yunshu/sync/`、`cmd/yunshu/sync.go` | **Desktop/Web/CLI**：将 `synchub/handler.go` 已有的 `/v1/devices`、`/v1/devices/{id}/revoke`、`/v1/auth/sessions`、`/v1/auth/sessions/revoke` 接入 `SyncHub` 绑定与 `SyncSection.tsx`（含无外部联网配对二维码及可选 mDNS 发现）；支持在 `ConflictReviewSheet` 对单字段反向覆写；新增 `cmd/yunshu/sync.go`（`status\|push-pull\|pair`） | 1. 仅使用结构化配置，**0 处 `tg://socks` / `yunshu-proxy://`**。<br>2. `(cd cmd/yunshu && go test -race ./...)`<br>3. `(cd web && bun run build:web) && node web/tools/mobile-audit.mjs && node web/tools/conflict-audit.mjs`<br>4. `node tools/gate/contracts/binding-parity.mjs` |
| **P2-3 · MCP D→C 协议闭环 + `resources`/`prompts` 扩展** | **P1** | **依赖**：P1-4。<br>**触发**：§2 Option A（外部 AI 客户端闭环优先） | `internal/app/mcp_workflows_*.go`、`cmd/yunshu-mcp/`、`spec/agent-api.md` | **App/MCP/Spec**：补全 `reimbursement.confirm_settlement`、`fx.confirm_snapshot`、`amortization.confirm_apply`、`investments.confirm_reconcile`（均强制单次 C 级令牌 + `expected_revision` + `ledger` 不可变）；新增 `budgets`/`rules`/`goals` 工具；`protocol.go` 实现 MCP `resources/list\|read` 与 `prompts/list\|get` | 1. 更新 `spec/agent-api.md` 后 `TestSpecToolCatalogMatchesCode` 通过；`backup.restore`/`archive.restore` 仍被拒绝。<br>2. `(cd cmd/yunshu-mcp && go test -race ./...)`<br>3. `(cd internal && go test -race ./app/)`<br>4. `node tools/gate/contracts/spec-sync.mjs` |
| **P2-4 · 桌面端「Agent 待确认收件箱」协同桥** | **P1** | **依赖**：P2-3。<br>**触发**：§2 Option B（避免用户跳 CLI 手动贴确认令牌） | `internal/app/confirmation.go`、`internal/desktop/agent_auth.go`、`{web,app}/app_bindings.go`、`web/src/components/yunshu/settings/AgentAccessSection.tsx`、`web/src/components/yunshu/agent/` | **App/Desktop/Web**：暴露待确认草稿查询与「UI 核验并确认」方法（校验摘要哈希与 `confirmation_token` 目标一致）；`AgentAuth` 增 per-key 调用计数；前端新增收件箱抽屉/面板并在 `UntrustedText` 隔离模式下展示商号/备注 | 1. 恶意商户名提示注入与过期/跨对象令牌重放红队单测通过。<br>2. `(cd internal && go test -race ./desktop/ ./app/)`<br>3. `(cd web && bun run build:web) && node web/tools/a11y-audit.mjs && node web/tools/layout-audit.mjs` |

### Phase 3：`v1.4` 深度规划、性能优化与高阶体验（按实测/触发条件启用）

| 任务卡 | 优先级 | 前置依赖与决策触发 | 预期写域（Disjoint） | 具体改动范围（Schema / App / Desktop / MCP / CLI / Web / Spec） | 客观验收标准与精确验证命令 |
| --- | --- | --- | --- | --- | --- |
| **P3-1 · 规划资金联动（Task→Cashflow & 预算多币种/结转）** | **P2** | **依赖**：P1-1、P2-1。<br>**触发**：§4 Option A（规划时间轴重度使用） | `internal/store/schema_v20.sql`、`internal/store/migration_v20.sql`、`internal/store/migration.go`、`internal/store/store.go`（`schemaVersion = 20` 声明）、`internal/planning/`、`internal/app/budgets.go`、`spec/aggregation.md`、`web/src/components/yunshu/budget/` | **Schema v20 / Planning / Web**：`category_budgets` 增加 `currency` 与 `rollover_mode`；`Forecast` 接入 `planning_tasks.target_amount_minor` 并防 Goal/Task 重复计提；全流程仅用 `int64 *_minor` 与显式 `fx_rate_snapshot` | 1. 性质测试与防重复扣减测试向量全绿。<br>2. `(cd internal && go test -race ./planning/ ./app/ ./store/)`<br>3. `node tools/gate/contracts/money.mjs && node tools/gate/contracts/spec-sync.mjs` |
| **P3-2 · 投资 P&L/UI 与年报净口径/税务估算** | **P2** | **依赖**：P2-3（若含投资确认）。<br>**触发**：§4 Option B | `internal/app/annual_review.go`、`internal/app/mcp_workflows_investment.go`、`web/src/components/yunshu/AnnualReviewPanel.tsx`、`web/src/components/yunshu/balance/` | **App/Web**：投资持仓补全 Cost Basis、已实现/未实现收益（`big.Int` 有理数）与前端调账/过期估值卡片；`AnnualReview` 新增 `net_of_reimbursement` 开关、凭据缺失扫描与副业预估税率测算 | 1. 未知估值仍保持 `null`（绝不伪装为 0）；金额无 float 运算。<br>2. `(cd internal && go test -race ./app/)`<br>3. `(cd web && bun test)` |
| **P3-3 · 开放格式互通（Beancount/QIF）与离线 Render 画廊** | **P2** | **触发**：§3 Option C & §5 Option C | `internal/importsvc/`、`internal/render/`、`web/src/components/yunshu/render/`、`cmd/yunshu/complete.go` | **Importsvc/Render/Web**：双向 Beancount/QIF 导入导出适配器；`internal/render` 视情况扩充 `planning_tasks`/`reimbursements` 视图；桌面端增加统一 Render 简报画廊弹窗（不改 `NAV[].label`） | 1. 往返导入导出金额精度与时区全等测试；脱敏模式 `--redact` 验证。<br>2. `(cd internal && go test -race ./importsvc/ ./render/)`<br>3. `(cd web && bun run build:web) && node web/tools/a11y-audit.mjs && node web/tools/mobile-audit.mjs` |
| **P3-4 · `Store.Dataset` 缓存、大文件拆分与全量 CDP 扩容** | **P2** | **依赖**：P3-1、P3-2 合入后执行（避免 `store.go`/`app/` 碰撞）。<br>**触发**：§5 Option A（5 万行基准实测耗时超阈值） | `internal/store/store.go`、`internal/store/wal_bench_test.go`、`internal/app/{entry,category,venture,classification_rule,subscription}.go`、`web/src/components/yunshu/charts/`、`web/tools/m4-interaction-audit.mjs` | **Store/App/Web/Tools**：基于 `PRAGMA data_version` + `writeEpoch` 实现 `Dataset(asOf)` 缓存并附跨进程失效测试；按零 diff 机械拆分指定 50 KB+ 单体文件（不触碰 `budgets.go`/`annual_review.go`/`mcp_workflows_investment.go`）并保持 `go doc -all` 一致；扩充 `m4-interaction-audit.mjs` 覆盖 `v1.2.0+` 互动面与深色模式 | 1. 附 5 万行前/后基准耗时与跨进程写入失效实测日志。<br>2. `./tools/gate/run.sh`（全量 `fe + go + contracts + audits` 4/4 PASS） |

---

## 7. 仓库不变量与禁止清单（R2 Compliance Checklist）

任何后续依据本路线图展开的设计评审、Worktree 派单与代码落地，**必须逐条通过下表 10 项不可协商的仓库红线**：

| # | 仓库不变量（R2） | 强制约束与验证方法 |
| --- | --- | --- |
| **1** | **绝不触碰实时用户数据库** | 禁止在开发、测试或脚本中打开、读取或修改 `/Users/yeshugen/Library/Application Support/Yunshu/yunshu.db`；测试一律使用 `t.TempDir()` 或 `:memory:` |
| **2** | **未获确认禁止远程推送或发版** | 本地 `main`（`01f65b2`、`a79b94b`）保持仅本地状态；未经用户明确确认，严禁 `git push` 或创建 GitHub Release |
| **3** | **严禁代理链接导入/分享噱头** | **绝不**提出、设计或重新引入 `tg://socks`、`yunshu-proxy://` 或任何类似代理 URI 链接导入/分享功能；代理配置严格限定为结构化 `netproxy.ProxyProfile`、`sync_proxy.json`（`0600`）与 UI/CLI/MCP 表单 |
| **4** | **顶级导航与门禁脚本稳定** | 禁止修改 `web/src/App.tsx:82-92` 的 `NAV[].label`（受 `routes.mjs` 与 `TestPageSetMatchesWebview` 守卫）；禁止修改 `tools/gate/` 门禁基建逻辑 |
| **5** | **双壳绑定字节一致 & 无条件编译隔离** | `{web,app}/{app_bindings,sync_bindings,store_bindings,diagnostics}.go` 必须维持逐字节相同（`tools/gate/contracts/binding-parity.mjs`）；`internal/desktop/` 严禁出现 `//go:build` 或 `_*OS.go` 平台文件 |
| **6** | **确定性 `int64` 整数金额** | Go 侧所有金额字段必须为 `int64` 且以 `_minor` 结尾；严禁使用 float 处理货币金额，汇率/收益率换算需用 `big.Int`（受 `money.mjs` & `money-frontend.mjs` 守卫） |
| **7** | **时区与时钟注入契约** | `timezone` 契约检查范围内禁止直接调用 `time.Now()` 或引用 `time.Local`；必须通过注入时钟计算，业务日统一归算至 `model.Shanghai`（`Asia/Shanghai`） |
| **8** | **不可变账本（Immutable Ledger）** | 已确认 `ledger_entries` 永远不可物理删除（`ledger-delete.mjs` + SQLite trigger）或静默覆盖；纠错必须走冲正（`ReverseLedgerEntry`）或仅追加链接表 |
| **9** | **前端无障碍、布局与移动端契约** | `a11y-audit.mjs`（扫描 `web/src/` 下 `.ts/.tsx/.css`，仅排除规定白名单：0 个 `#RRGGBB` 十六进制字面量、0 个 Tailwind 色板类如 `bg-zinc-*`、0 个 `rgb()/rgba()`、0 个不带 `focus-visible:ring-*` 的 `outline-none`）；`layout-audit.mjs`（禁 `"animate-spin"` / `"Loader2"` 及 `<DialogContent>`/`<SheetContent>`/`<ChartDetailSheet>` 上的原始 `sm:max-w-*`，统一 `size="sm\|md\|lg"`）；`mobile-audit.mjs`（`390px`/`360px` 视口下触控目标 `>= 24px` 且 `0px` 横向溢出） |
| **10** | **规格与 Codegen 同步** | 任何 Schema / 领域接口 / MCP 工具 / 绑定变更，必须同步更新 `spec/*.md`（通过 `spec-sync.mjs` 与 `TestSpecToolCatalogMatchesCode`）、重跑 `(cd web && bun run generate)` 同步 `web/src/mygo.ts`，并在合入前通过完整 `./tools/gate/run.sh` |
