# 云枢 账号·同步·接口 架构设计（v19）

> 2026-11-24 · 主人决策：跨设备同步为目标；先做本机账号（邮箱+密码 bcrypt），OAuth 后续；增删改接口全做；CLI 与 MCP 共享领域服务层
> 本文是 v19 的设计依据。`spec/agent-api.md` 已有的 MCP/CLI 工具目录**不重复设计**，本文只补它缺的三块：**账号身份层、同步协议、写接口的领域模型**

## 0. 设计结论（先给立场）

| 问题 | 结论 | 理由 |
|---|---|---|
| 登录是门禁还是可选？ | **可选**。本地账本不需要登录就能用，登录只为同步 | 本地优先是产品定位；离线记账是刚需，不能被网络卡住 |
| 账号存哪？ | **自建 Go 同步服务**（部署在 s101 或 VPS），不用第三方 | 财务数据不出自控服务器；Google/GitHub 的 OAuth 回调在桌面端要 loopback，且国内需代理 |
| 账号形式 | **邮箱 + 密码（bcrypt cost=12）+ 会话 JWT** | 主人选的；零外部依赖，离线可验证 |
| 数据加密 | **端到端加密（E2E）**，服务器只见密文 | 财务数据是敏感信息；服务器被拖库不等于账本泄露 |
| 同步冲突 | **服务端序号 + 客户端拉取游标 + 字段级 LWW + 审计留痕** | 不引入 CRDT 复杂度；财务记录多数是追加型，冲突少 |
| 多设备 | 每设备一个 `device_id`，各自有独立推送游标 | 支持 Mac mini + MacBook Air 同时在线 |

**押注**：同步做「**日志复制 + 幂等写**」，不做「数据库双写」或「文件同步」。理由：账本已有 `audit_events` 哈希链，天然适合做变更日志；文件同步会撕裂 SQLite。

---

## 1. 账号身份层

### 1.1 为什么不放在客户端 SQLite
账号必须**全局唯一**（同一邮箱在 mini 和 Air 上是同一个账本）。放客户端会变成两台机器各自一份账号，同步时无法判定归属。

**结论**：账号只存在同步服务端；客户端只保存**会话令牌**和**本地用户 ID 映射**。

### 1.2 服务端表（PostgreSQL 或 SQLite，第一版用 SQLite 单文件）

```sql
-- 账号
CREATE TABLE app_user (
  user_id        TEXT PRIMARY KEY,          -- usr_ 前缀
  email          TEXT NOT NULL UNIQUE,       -- 小写归一化
  email_verified INTEGER NOT NULL DEFAULT 0,
  password_hash  TEXT NOT NULL,              -- bcrypt cost=12
  display_name   TEXT,
  status         TEXT NOT NULL DEFAULT 'active',  -- active|suspended|deleted
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- 设备（每台 Mac 一个）
CREATE TABLE device (
  device_id      TEXT PRIMARY KEY,           -- dev_ 前缀
  user_id        TEXT NOT NULL REFERENCES app_user(user_id),
  name           TEXT NOT NULL,              -- 「Mac mini」「MacBook Air」
  platform       TEXT NOT NULL,              -- darwin
  last_seen_at   TEXT,
  revoked_at     TEXT,
  created_at     TEXT NOT NULL
);

-- 会话（短期 access + 长期 refresh）
CREATE TABLE session (
  session_id     TEXT PRIMARY KEY,           -- ses_ 前缀
  user_id        TEXT NOT NULL REFERENCES app_user(user_id),
  device_id      TEXT NOT NULL REFERENCES device(device_id),
  access_hash    TEXT NOT NULL,              -- access token 的 sha256
  refresh_hash   TEXT NOT NULL,              -- refresh token 的 sha256
  access_expires_at  TEXT NOT NULL,          -- 15 分钟
  refresh_expires_at TEXT NOT NULL,          -- 30 天
  revoked_at     TEXT,
  created_at     TEXT NOT NULL
);

-- 邮箱验证 / 找回密码 一次性令牌
CREATE TABLE email_token (
  token_hash     TEXT PRIMARY KEY,           -- sha256(token)
  user_id        TEXT NOT NULL,
  purpose        TEXT NOT NULL,              -- verify_email|reset_password
  expires_at     TEXT NOT NULL,
  used_at        TEXT
);
```

### 1.3 密码与令牌规则（硬约束）
1. 密码 **bcrypt cost=12**，绝不存明文、绝不记日志
2. 密码强度：≥10 字符，且不是常见弱密码（本地字典前 1 万）
3. access token 15 分钟，**内存持有**，不落盘
4. refresh token 30 天，**Keychain 存储**（macOS keychain，不写文件）
5. 所有令牌服务端只存 `sha256`，泄库不可直接冒用
6. 登出 = 服务端 `session.revoked_at` + 客户端删 Keychain
7. 连续 5 次密码错误 → 锁定 15 分钟（按 email + IP）
8. 改密码 → 撤销该用户**全部** session

### 1.4 客户端落地
- 首次启动**不登录**，本地账本照常用
- 设置页「同步」区块：`未登录` → 登录/注册表单 → 登录后显示「已同步 · 设备名 · 最后同步时间」
- 令牌存 **macOS Keychain**（`security` 命令或 Go keychain 库），不落 SQLite
- 离线时用 refresh token 尝试续期；失败则降级为「只读本地 + 提示重新登录」，**不阻塞记账**

---

## 2. 同步协议

### 2.1 核心模型：变更日志（changelog）

服务端维护每个用户的**单调递增序号**：

```sql
-- 服务端：变更日志（只追加，不修改）
CREATE TABLE change_log (
  user_id     TEXT NOT NULL,
  seq         INTEGER NOT NULL,             -- 每用户从 1 开始单调递增
  entity      TEXT NOT NULL,                -- ledger_entry|subscription|goal|venture|...
  entity_id   TEXT NOT NULL,
  op          TEXT NOT NULL,                -- create|update|delete
  payload     TEXT NOT NULL,                -- 加密后的实体快照（JSON）
  revision    INTEGER NOT NULL,             -- 该实体的版本号
  device_id   TEXT NOT NULL,
  client_ts   TEXT NOT NULL,                -- 客户端时间（仅参考）
  server_ts   TEXT NOT NULL,
  PRIMARY KEY (user_id, seq)
);
CREATE INDEX idx_change_log_entity ON change_log(user_id, entity, entity_id);
```

**关键设计**：
- `seq` 是**每用户**的全局序号，不是每实体
- 客户端只需记「我拉到 seq=N 了」，下次 `pull(after=N)`
- 日志只追加，永不修改 → 天然支持「重放恢复」与「多设备追赶」

### 2.2 三个端点

```
POST /v1/sync/push      { changes: [ {entity, entity_id, op, payload, base_revision, idempotency_key} ] }
                        → { results: [ {entity_id, status, revision, seq} ], server_seq }

GET  /v1/sync/pull?after=<seq>&limit=500
                        → { changes: [...], next_seq, has_more }

GET  /v1/sync/state     → { server_seq, entity_counts, last_push_at }
```

### 2.3 冲突解决：字段级 LWW + 审计留痕

**判定顺序**（严格按此）：
1. **幂等**：同 `idempotency_key` 已处理 → 直接返回上次结果，不重复写
2. **版本检查**：客户端 `base_revision` 必须等于服务端当前 `revision`
   - 相等 → 接受，`revision+1`
   - 不等 → **冲突**
3. **冲突处理**：按字段比较，**后写覆盖先写**（LWW），但：
   - 生成一条 `conflict` 记录（含两边 before/after）
   - 在 `audit_events` 里记 `permission_used='sync.lww'`
   - 客户端拉取时显示「N 条冲突已自动合并，点此查看」

**为什么不用 CRDT**：账本是「追加为主 + 少量编辑」，CRDT 的合并语义对金额字段反而危险（两次改金额都「保留」会算出双倍）。LWW + 显式冲突记录更符合财务口径。

### 2.4 端到端加密（E2E）

```
客户端:
  master_key     = 用户密码经 Argon2id 派生的密钥（不出设备）
  data_key       = 随机 32 字节，被 master_key 包裹后上传服务器
  payload        = AES-256-GCM(data_key, 实体 JSON)
```

- 服务器**只存密文**，解密密钥永不上传
- 换设备登录：用密码解出 `master_key` → 解出 `data_key` → 能读历史
- **忘记密码 = 数据不可恢复**（这是 E2E 的代价，必须在 UI 明确警告）
- 第一版**不做**密钥托管/恢复码（避免引入新的攻击面），只在注册时强制勾选「我知道忘记密码无法恢复」

### 2.5 删除语义
- 客户端删除 = 写 `op=delete` 的日志 + 本地标 `deleted_at`
- 服务端保留日志（供其他设备同步），30 天后可清理
- **不做物理删除**（对齐口径宪法：账目不可物理删除）

---

## 3. 写接口的领域模型（增删改）

### 3.1 现状问题
现在 8 个页面**几乎全是只读**：账本能看不能加，订阅/目标/事业多数只有展示。B1 的 CSM 导入向导是唯一写入口。

### 3.2 需要的写操作（按模块）

| 模块 | 操作 | 口径约束 |
|---|---|---|
| **账目** | 新增、编辑（金额/日期/商户/分类/账户/备注）、作废（非删除）、批量确认/改分类/排除 | 已确认的账目改动必须写审计；作废保留原记录 |
| **订阅** | 新增、编辑（金额/周期/扣费日）、暂停、退订 | 退订是状态变更不是删除 |
| **目标** | 新增、编辑（金额/死线/优先级）、归档 | 归档保留历史 |
| **事业** | 新增、编辑、归档、挂载/取消挂载账目 | `share_bp` 校验 Σ≤100% |
| **账户** | 新增、编辑、停用 | 停用不删除 |
| **分类** | 新增、编辑、合并 | 合并要迁移所有引用 |

### 3.3 统一写操作契约（所有模块共用）

```go
type WriteRequest struct {
    IdempotencyKey   string  // 必填，UUID
    ExpectedRevision int64   // 必填，0 表示新建
    Actor            Actor   // user|agent，含 permission_used
}

type WriteResult struct {
    EntityID  string
    Revision  int64
    AuditID   string
    Changes   []FieldChange  // 改了什么，供 UI 展示
}
```

**硬约束**：
1. **没有 idempotency_key 的写请求直接拒绝**（防重复提交）
2. 已确认账目的编辑必须带 `expected_revision`，不匹配返回 `YUNSHU_REVISION_CONFLICT`
3. 每次写都产生 `audit_events` 一条（含 before_hash/after_hash）
4. 写操作**必须在单个事务里**完成业务变更 + 审计 + changelog 三条

### 3.4 表单交互规范（前端）
- 新增：「记一笔」按钮 → 右侧 Sheet（复用 `ChartDetailSheet` 模式），字段：金额、日期、商户（带历史补全）、分类、账户、备注、来源
- 编辑：行内「编辑」→ 同款 Sheet，但显示「原值 → 新值」对比
- 作废：二次确认，写明「作废后仍可在审计里查到」
- 批量：多选框 + 底部浮动操作条，显示「已选 N 笔 · 合计 ¥X」
- **所有表单键盘可达**，Enter 提交、Esc 取消、Tab 顺序合理

---

## 4. CLI 与 MCP 共享领域层

### 4.1 分层（关键：不重复实现）

```
┌─────────────────────────────────────────┐
│  webview (React)  │  native (MyGo)  │  CLI  │  MCP Server  │
└─────────┬─────────┴────────┬────────┴───┬──┴──────┬───────┘
          │                  │            │         │
          └──────────────────┴────────────┴─────────┘
                             │
                    ┌────────▼────────┐
                    │  application    │  ← 用例层（事务边界、权限、审计）
                    │  internal/app   │
                    └────────┬────────┘
                             │
                    ┌────────▼────────┐
                    │    domain       │  ← 实体、口径、不变量
                    │ internal/ledger │
                    │ internal/planning│
                    └────────┬────────┘
                             │
                    ┌────────▼────────┐
                    │  repository     │  ← SQLite 读写
                    │ internal/store  │
                    └─────────────────┘
```

**`internal/app` 是新增层**：今天 `web/*.go` 直接调 `internal/ledger` + `internal/store`，CLI/MCP 会重复实现事务与审计。抽 `application` 层后，四条入口共享同一套用例。

### 4.2 第一版落地顺序
1. 抽 `internal/app`（用例层）：`RecordEntry`、`EditEntry`、`VoidEntry`、`ConfirmEntries` 等
2. `web/*.go` 改调 `app`（不直接调 `store`）
3. CLI 调 `app`（`cmd/yunshu`）
4. MCP Server 调 `app`（`cmd/yunshu-mcp`，stdio）

### 4.3 CLI 与 MCP 的工具映射（对齐 `spec/agent-api.md`）
已有的 16 个工具目录**不变**，只是实现从 `store` 改为 `app`。新增写工具的映射：

| CLI | MCP | app 方法 |
|---|---|---|
| `yunshu ledger add` | `yunshu.ledger.create` | `app.RecordEntry` |
| `yunshu ledger edit <id>` | `yunshu.ledger.update` | `app.EditEntry` |
| `yunshu ledger void <id>` | `yunshu.ledger.void` | `app.VoidEntry` |
| `yunshu subscription add` | `yunshu.subscriptions.create` | `app.CreateSubscription` |
| … | … | … |

---

## 5. 实施分期

| 阶段 | 内容 | 依赖 | 预估 |
|---|---|---|---|
| **S1** | 抽 `internal/app` 用例层 + 账目增删改（含审计事务） | 无 | 3 人日 |
| **S2** | 前端「记一笔 / 编辑 / 作废 / 批量」表单与交互 | S1 | 3 人日 |
| **S3** | 订阅/目标/事业/账户/分类的增删改 | S1 | 3 人日 |
| **S4** | CLI（`cmd/yunshu`）调 app | S1 | 2 人日 |
| **S5** | MCP Server（stdio）调 app | S1 | 2 人日 |
| **S6** | 同步服务端（Go + SQLite + 账号 + changelog） | 无（可并行） | 4 人日 |
| **S7** | 客户端同步（E2E 加密 + Keychain + 增量拉取 + 冲突 UI） | S6 | 4 人日 |
| **S8** | 登录注册 UI | S6 | 1.5 人日 |

**总计约 22.5 人日**。S1–S3 与 S6 可并行（S6 是独立服务端仓库）。

---

## 6. 明确不做（第一版）

| 不做 | 理由 |
|---|---|
| OAuth（Google/GitHub/微信） | 主人定：先本机账号；且桌面端 loopback 回调 + 国内网络都是负担 |
| 家庭共享 / 多用户同账本 | 单用户定位；多租户要重做权限模型 |
| 密码恢复 / 密钥托管 | 与 E2E 冲突；引入新攻击面 |
| 实时协同（多人同时编辑） | 账本场景不需要；LWW 够用 |
| 移动端 | 桌面优先；同步协议未来可复用 |
| 云端计算（服务器算聚合） | 服务器只见密文，算不了；聚合在客户端 |

---

## 7. 验收口径

### S1–S5（写接口与 CLI/MCP）
- `app` 层每个用例有测试，覆盖事务原子性（审计失败必须回滚业务）
- 幂等：同 key 重复提交只产生一条审计
- 版本冲突：旧 revision 提交返回 `YUNSHU_REVISION_CONFLICT`
- CLI：`yunshu ledger add --json` 输出与 MCP 同结构
- MCP：`tools/list` 返回 16 个工具，`tools/call` 能读能写
- 前端：真浏览器点击「记一笔」→ 填表 → 提交 → 列表出现新记录 → 审计里有记录

### S6–S8（同步与账号）
- 两台设备（模拟）各自 push/pull，最终数据一致
- 冲突场景：两边改同一字段 → LWW 生效 + 两边都能看到冲突记录
- 断网：记账不阻塞，恢复后自动补推
- 幂等：同 idempotency_key 重推只写一次
- 加密：抓包只能看到密文，无明文金额
- 忘记密码：明确警告不可恢复

---

## 8. 风险与押注

**押注**：同步做「日志复制」，因为账本已有审计哈希链，天然是变更日志。

**最大风险**：
1. **E2E 加密与「换设备恢复」的矛盾** — 用户忘密码就永久丢数据。缓解：注册时强制勾选、提供「导出加密备份」到本地文件。
2. **`internal/app` 重构会碰所有入口** — 缓解：先加新层并让 `web` 迁过去，旧路径保留一个版本再删。
3. **同步服务端部署** — 需要一个常驻进程。缓解：先用 s101 上的 systemd 跑，单文件 SQLite 无外部依赖。

**会翻车的地方**：如果一开始就想「多用户 + 家庭共享 + 实时协同」，这个设计要推倒重来。**现在不做，是为了不在权限模型上返工。**

---

## 9. v1.3 扩展增量（Batch 1 实体 · 混合版本水合 · 多账本隔离 · 设备会话管理）

### 9.1 Batch 1 同步实体范围（10 类新增，共 16 类）
在既有 6 类实体（`ledger_entry`、`subscription`、`goal`、`account`、`venture`、`category`）基础上，Batch 1 新增以下 10 类实体的快照抽取、`changelog` 记录、类型化回放与字段级 LWW 合并：
1. `classification_rule`（受 `category` 外键拓扑约束）
2. `budget`（`category_budgets`，`scope = 'category'` 时受 `category` 拓扑约束，并按 `(scope, category_id, month)` 幂等收敛）
3. `planning_task`（`planning_tasks`）
4. `planning_subtask`（`planning_subtasks`，受 `planning_task` 外键拓扑约束）
5. `fx_default_rate`（`fx_default_rates`）
6. `fx_rate_snapshot`（`fx_rate_snapshot`，只追加不更新，远程回放时重算 `rate_timestamp_epoch_ms` 并关联本地审计事件）
7. `entity_appearance`（`entity_appearance`，由 `store.UpsertEntityAppearance` 按 `create`/`update` 写入 `changelog`；回放时按自然键 `(entity_type, entity_id)` 收敛，避免并发创建触发 `UNIQUE` 冲突）
8. `account_balance_snapshot`（`account_balance_snapshot`，只追加不更新，由 `store.InsertBalanceSnapshotTx` / `RecordBalanceSnapshot` 写入带 `audit_events` 的 `changelog`，受 `account` 拓扑约束）
9. `recurring_cashflow`（`recurring_cashflow`，由 `store.UpsertRecurringCashflowTx` 按 `create`/`update` 写入带 `audit_events` 的 `changelog`）
10. `entity_memo`（`entity_memo`，由 `store.UpsertEntityMemo` 写入 `changelog`，**严禁**将 `attachment_blob` 二进制载荷写入 `changelog`；回放时按自然键 `(entity_type, entity_id)` 收敛）

### 9.2 混合版本滞后水合（`sync_entity_state.hydrated_at`）
- `sync_entity_state` 增加 `hydrated_at TEXT`（`ensureSyncSchemaTx` 幂等迁移）。
- 已知实体且外键依赖满足时，写入业务表并记录 `hydrated_at`；若遇到未知的未来实体类型或父实体尚未到达（例如 `planning_subtask` 早于 `planning_task`、`budget`/`classification_rule` 早于 `category`、`account_balance_snapshot` 早于 `account`），保留 `base_snapshot_json` 并将 `hydrated_at` 置为 `NULL`。
- `Client.RehydrateDeferredEntities` 在 `syncclient.New` 与每次 `Pull` 结束时按拓扑序（`category` → `account` → `planning_task` → `planning_subtask` → 其他）自动重放 `hydrated_at IS NULL` 记录并补盖 `hydrated_at`。

### 9.3 多账本（Profile）Keychain 与同步状态隔离
- `syncclient.Config.ProfileID` 默认 `"default"`；`sync_state.profile_id` 与所有读写查询均按 `profile_id = ?` 隔离。
- `TokenCustody` 按 `profile_id` 隔离 Keychain 账号键：非默认账本使用 `<profileID>:<userID>:<deviceID>`；默认账本保持 `<userID>:<deviceID>` 兼容读取历史凭据。
- `desktop.Service.syncClient` 根据当前激活账本解析 `ProfileID`，账本或 store 切换时自动重建隔离的 `syncclient.Client`。

### 9.4 冲突字段覆盖与 Hub 设备/会话管理
- `Client.OverrideConflictFields(conflictID, choices)` 支持在 `recorded`/`accepted`（及后续调整）冲突上逐字段选择 `local` 或 `remote`，通过 `applyEntitySnapshotTx(..., recordSyncedChangelog=false)` 写回业务表后，额外写入一条未屏蔽的 `op='update'` 出站 `changelog` 与 `sync.conflict.override` 审计事件，并将冲突标记为 `overridden`（不可物理删除 `ledger_entries`）。
- `Client.ListDevices` / `RevokeDevice` / `ListSessions` / `RevokeSession` 通过 `syncclient` 认证传输与 Keychain refresh 轮转对接 Hub `/v1/devices`、`/v1/devices/{id}/revoke`、`/v1/auth/sessions`、`/v1/auth/sessions/revoke`。
