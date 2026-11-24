# 云枢同步服务端（`yunshud`）设计规格与验收证据

> 日期：2026-11-24 · 任务：`T-yunshu-v62-s6-sync-server` · 基线：`c875aa4`
> 模块：`server/`（独立 `go.mod`，`module yunshu/server`，纯 Go `modernc.org/sqlite`，`CGO_ENABLED=0` 零 cgo 依赖，不触碰前端）

> **规格说明**：委托提及的 `spec/auth-sync-v19.md` 在当前仓库 `HEAD c875aa4` 中尚未存在，因此本轮依据委托要求并严格对齐既有 `spec/BACKEND-V18.md` 与 `spec/agent-api.md` 的硬规则（单事务、幂等键、禁止物理删除、hash-chained 审计、错误码规范）收敛出以下契约与实现。

---

## 1. 模块布局与关键架构判断

```text
server/
  go.mod                                   # 仅 2 个直接依赖：golang.org/x/crypto, modernc.org/sqlite
  go.sum
  migrations/
    001_init.sql                           # 完整建表 + 不可变/禁删触发器
    embed.go                               # //go:embed 001_init.sql（单真相源）
  cmd/yunshud/
    main.go                                # 监听校验、路由注册、中间件装配、优雅关闭
    main_test.go                           # 端到端 HTTP 集成与日志脱敏测试
  internal/
    store/
      store.go                             # 纯 Go SQLite（WAL、foreign_keys=ON、BEGIN IMMEDIATE）、迁移、哈希链审计
      store_test.go
    auth/
      auth.go                              # 注册、登录、刷新轮换、撤销、改密码、email_token、email+IP 锁定
      http.go                              # /v1/auth/* HTTP handler
      weakpasswords.go                     # 密码强度校验 + 10,000 条弱密码字典校验
      weak_passwords_10k.txt.gz            # 内嵌 10,000 条常见弱密码（gzip ~31 KB）
      auth_test.go
    sync/
      sync.go                              # 单事务 Push（幂等 + base_revision + sync_entity + change_log + audit）、Pull、State
      http.go                              # /v1/sync/push|pull|state HTTP handler
      sync_test.go
    httpmw/
      middleware.go                        # Bearer 鉴权、1 MiB 请求体限制、每用户 60 req/min 限流、无密日志、loopback 校验
      middleware_test.go
```

### 关键工程判断

1. **按用户独立单调 `seq`（`user_sync_state.last_seq`）**：相比全局自增 `AUTOINCREMENT`，每用户独立序列避免跨租户写入频率泄露且保证单用户 `change_log` 无空洞。
2. **登录锁定持久化到 SQLite（`login_attempt`）**：按 `normalized_email|client_ip` 计数，连续 5 次失败锁 15 分钟，进程重启不丢失锁定状态；不存在的邮箱仍执行 dummy bcrypt cost=12 比对以抑制账号枚举时序差异。
3. **E2E 零知识托管**：注册时存储客户端密文 `wrapped_data_key` 与 `kdf_params_json`，登录/刷新时原样回传供第二台设备（Mac mini ↔ MacBook Air）本地派生 KEK 解包；改密码支持同步提交重新包裹后的 `wrapped_data_key`。
4. **数据库级禁删守卫**：不仅在应用层拒绝 `op="delete"`（强制 `op="void"` 记录状态变更），更在 `001_init.sql` 对 `app_user`、`device`、`session`、`sync_entity`、`change_log`、`audit_events` 安装 `BEFORE DELETE` 触发器（并对 `change_log` / `audit_events` 安装 `BEFORE UPDATE` 触发器）。
5. **密码策略采用 NIST SP 800-63B 导向**：`>=10` 字符、`<=72` 字节（防 bcrypt 静默截断）、内嵌 10,000 条弱密码字典（含中英常见口令与键盘序列）、禁止单字符重复/顺序串/包含邮箱用户名；允许高熵长短语通过，不做低价值的强制符号拼凑。
6. **v1 硬性 Loopback 限制**：启动阶段解析 `-addr`/`YUNSHUD_ADDR`，拒绝 `0.0.0.0`、空 host 或任意非 loopback 地址并直接以退出码 2 退出。

---

## 2. 数据库表结构（`server/migrations/001_init.sql`）

连接参数固定：`PRAGMA foreign_keys=ON`、`PRAGMA busy_timeout=5000`、文件库启用 `PRAGMA journal_mode=WAL` 与 `synchronous=NORMAL`、写事务 `_txlock=immediate`、`MaxOpenConns=1`。

| 表名 | 角色 | 关键列与约束 | 不可变 / 禁删策略 |
|---|---|---|---|
| `schema_migrations` | 迁移版本 | `version PK`, `name`, `applied_at` | 幂等增量 |
| `app_user` | 账号主表 | `user_id (usr_*)`, `email UNIQUE CHECK(lower(trim))`, `password_hash (bcrypt cost=12)`, `wrapped_data_key`, `kdf_params_json`, `status (active\|locked\|disabled)`, `email_verified_at`, `password_changed_at` | `BEFORE DELETE` 禁删 |
| `device` | 设备表 | `device_id (dev_*)`, `user_id FK`, `name`, `platform`, `public_key`, `status (active\|revoked)`, `last_seen_at`, `revoked_at` | `BEFORE DELETE` 禁删 |
| `session` | 会话表 | `session_id (ses_*)`, `user_id FK`, `device_id FK`, `access_token_hash UNIQUE (64 hex)`, `refresh_token_hash UNIQUE (64 hex)`, `access_expires_at (15m)`, `refresh_expires_at (30d)`, `status (active\|revoked\|rotated)` | 只存 SHA-256；`BEFORE DELETE` 禁删 |
| `email_token` | 邮箱一次性令牌 | `token_id (etk_*)`, `user_id FK`, `purpose (verify_email\|reset_password\|change_email)`, `token_hash UNIQUE (64 hex)`, `expires_at`, `consumed_at` | 只存 SHA-256；单次消费 |
| `login_attempt` | 登录失败锁定 | `attempt_key PK (email\|ip)`, `failed_count`, `first_failed_at`, `last_failed_at`, `locked_until` | 登录成功后清理 |
| `user_sync_state` | 用户同步游标 | `user_id PK FK`, `last_seq >= 0`, `last_pushed_at`, `updated_at` | 事务内递增 |
| `sync_entity` | 实体当前版本头 | `PK(user_id, entity_type, entity_id)`, `revision > 0`, `status (active\|voided)`, `ciphertext`, `nonce`, `key_version`, `last_seq`, `last_device_id FK` | `BEFORE DELETE` 禁删；作废=`voided` |
| `change_log` | 变更日志 | `change_id (chg_*)`, `UNIQUE(user_id, seq)`, `device_id FK`, `entity_type`, `entity_id`, `op (create\|update\|upsert\|void)`, `revision`, `status`, `ciphertext`, `nonce`, `key_version`, `idempotency_key` | `BEFORE UPDATE/DELETE` 严格只追加 |
| `sync_idempotency` | Push 幂等回执 | `PK(user_id, idempotency_key)`, `request_hash (64 hex)`, `response_json`, `first_seq`, `last_seq` | 同 key 同荷载重放原回执；异荷载 `409` |
| `audit_events` | 哈希链审计日志 | `audit_seq AUTOINCREMENT`, `audit_id (aud_*)`, `user_id`, `device_id`, `actor_type`, `actor_id`, `action`, `resource_refs_json`, `idempotency_key`, `before_hash`, `after_hash`, `prev_event_hash`, `event_hash UNIQUE` | `BEFORE UPDATE/DELETE` 严格只追加 |

---

## 3. HTTP 端点契约

### 公共安全约定
- **鉴权**：除 `/healthz` 及公开账号入口（`/v1/auth/register`、`/v1/auth/login`、`/v1/auth/refresh`、`/v1/auth/email-tokens/consume`）外，全部端点（包括 `/v1/sync/*` 与 `/v1/auth/logout|password|sessions*`）强制校验 `Authorization: Bearer <access_token>`，失败返回 `401 YUNSHU_AUTH_INVALID_TOKEN`。
- **请求体上限**：`1,048,576` 字节（1 MiB），同时拦截显式 `Content-Length` 与流式超限，返回 `413 YUNSHU_PAYLOAD_TOO_LARGE`。
- **速率限制**：滑动窗口 **60 req/min**（认证请求按 `user_id`，未认证请求按来源 IP），超限返回 `429 YUNSHU_RATE_LIMITED` + `Retry-After`。
- **日志脱敏**：结构化 JSON 日志仅输出 `request_id`、`method`、`path`、`status`、`bytes`、`duration_ms`、`remote_ip`、`user_id`、`device_id`，绝不记录 `Authorization`、密码、token、`wrapped_data_key`、密文 `ciphertext` 或查询参数。

### 端点总表

| 方法与路径 | 鉴权 | 请求关键字段 | 成功响应 | 典型错误码 |
|---|---|---|---|---|
| `GET /healthz` | 无 | — | `200` `{ok, service, version, schema_version, time}` | `503 YUNSHU_STORAGE_UNAVAILABLE` |
| `POST /v1/auth/register` | 无 | `email`, `password`, `wrapped_data_key`, `kdf_params?` | `201` `{user_id, email, wrapped_data_key, kdf_params, status, created_at}` | `400 YUNSHU_WEAK_PASSWORD` / `409 YUNSHU_EMAIL_EXISTS` |
| `POST /v1/auth/login` | 无 | `email`, `password`, `device_id?`, `device_name?`, `device_platform?` | `200` `{user_id, device_id, session_id, access_token, refresh_token, token_type, expires_in: 900, access_expires_at, refresh_expires_at, wrapped_data_key, kdf_params}` | `401 YUNSHU_AUTH_INVALID_CREDENTIALS` / `429 YUNSHU_AUTH_LOCKED` |
| `POST /v1/auth/refresh` | 无 | `refresh_token` | `200` 轮换签发新 `access_token` + `refresh_token`（旧 session 标 `rotated`） | `401 YUNSHU_AUTH_INVALID_TOKEN` |
| `POST /v1/auth/logout` | Bearer | — | `200` `{ok: true, session_id, status: "revoked"}` | `401` |
| `GET /v1/auth/sessions` | Bearer | — | `200` `{sessions: [...]}`（不含任何 token hash） | `401` |
| `POST /v1/auth/sessions/revoke` | Bearer | `session_id?`, `reason?` | `200` `{ok: true, session_id, status: "revoked"}` | `401` / `404 YUNSHU_NOT_FOUND` |
| `POST /v1/auth/password` | Bearer | `current_password`, `new_password`, `wrapped_data_key?`, `kdf_params?` | `200` `{ok: true, revoked_sessions}`（原子撤销该用户全部活跃 session） | `400 YUNSHU_WEAK_PASSWORD` / `401` |
| `POST /v1/auth/email-tokens/consume` | 无 | `token`, `purpose?` | `200` `{ok: true, user_id}` | `401 YUNSHU_AUTH_INVALID_TOKEN` |
| `POST /v1/sync/push` | Bearer | `idempotency_key`（必填，也支持 `Idempotency-Key` header）, `changes: [{entity_type, entity_id, op, base_revision, ciphertext, nonce?, key_version?, client_updated_at?}]` | `200` `{idempotency_key, replayed, server_seq, audit_id, applied: [{change_id, entity_type, entity_id, op, revision, seq, status}]}` | `400 YUNSHU_PHYSICAL_DELETE_FORBIDDEN` / `409 YUNSHU_REVISION_CONFLICT`（附 `server_revision`, `server_seq`, `conflicts[]`）/ `409 YUNSHU_IDEMPOTENCY_CONFLICT` / `413` |
| `GET /v1/sync/pull` | Bearer | query: `after=<seq>=0`, `limit=1..500`（默认 500） | `200` `{changes: [...], next_seq, server_seq, has_more}` | `400 YUNSHU_INVALID_ARGUMENT` / `401` |
| `GET /v1/sync/state` | Bearer | — | `200` `{user_id, server_seq, total_entities, active_entities, voided_entities, entity_counts, last_pushed_at, device_count}` | `401` |

---

## 4. 验收测试覆盖与真实输出（共 26 个测试，`internal/*` 含 24 个）

### 12 项必测映射表

| # | 必测场景 | 对应测试函数 | 结论 |
|---|---|---|---|
| 1 | 注册 → 登录 → 拿 token | `internal/auth/auth_test.go::TestRegisterLoginAndTokenIssuance` | PASS（校验小写归一化、bcrypt cost=12、sha256-only 落库、`wrapped_data_key` 透传） |
| 2 | 错误密码 5 次 → 锁定 | `internal/auth/auth_test.go::TestLoginFiveFailuresLockoutEmailIP` | PASS（1-4 次 401，第 5 次 429 锁 15 分钟，正确密码同 IP 仍锁，异 IP 不受影响，15m 后自动解锁） |
| 3 | 弱密码 → 拒绝 | `internal/auth/auth_test.go::TestWeakPasswordRejected` | PASS（10 个子用例：字典规模 10,000、<10 字符、常见字典口令、拼音口令、重复/顺序串、含邮箱、超 72B） |
| 4 | 邮箱重复 → 409 | `internal/auth/auth_test.go::TestDuplicateEmailReturns409` | PASS（大小写/首尾空格变体均返回 `409 YUNSHU_EMAIL_EXISTS`） |
| 5 | push 新建 → pull 能拉到 | `internal/sync/sync_test.go::TestPushCreateAndPullRetrieves` | PASS（Mac mini 推 -> MacBook Air 拉 -> `/v1/sync/state` 核对） |
| 6 | 同 `idempotency_key` 重推 → 只 1 条 changelog | `internal/sync/sync_test.go::TestPushIdempotencyReplaySingleChangelog` | PASS（重放 `replayed:true`、`change_log=1`、`audit=1`；同 key 异荷载返回 `409`） |
| 7 | `base_revision` 不匹配 → 409 | `internal/sync/sync_test.go::TestPushBaseRevisionMismatchReturns409` | PASS（返回 `409 YUNSHU_REVISION_CONFLICT` + `server_revision: 2` + `conflicts[]`） |
| 8 | 两设备并发 push → 最终一致 | `internal/sync/sync_test.go::TestTwoDevicesConcurrentPushConverge` | PASS（并发不相交写入 + 并发同实体竞争 1 胜 1 冲突 -> 拉取合并 rebase 到 rev=3 -> 两端状态与审计链完全一致） |
| 9 | token 过期 → 401 | `internal/auth/auth_test.go::TestExpiredAccessTokenReturns401` | PASS（14m59s 有效，15m01s 返回 `401`） |
| 10 | 撤销 session → 401 | `internal/auth/auth_test.go::TestRevokedSessionReturns401` | PASS（撤销后 access 与 refresh 立即 `401`） |
| 11 | 改密码 → 旧 session 全失效 | `internal/auth/auth_test.go::TestChangePasswordRevokesAllSessions` | PASS（双设备 2 个 session 全撤销，旧密码失败，新密码登录取回重包裹 `wrapped_data_key`） |
| 12 | 请求体超限 → 413 | `internal/httpmw/middleware_test.go::TestBodyLimitExceeding1MBReturns413` | PASS（显式 `Content-Length` 与流式 `-1` 均返回 `413`） |

额外补充测试（14 个）：`TestStoreMigrateIdempotentAndSchema`、`TestStoreNoPhysicalDeleteTriggers`、`TestStoreAuditChainIntegrityAndRollback`、`TestRefreshTokenRotation`、`TestEmailTokenLifecycle`、`TestPushRejectsPhysicalDeleteAllowsVoid`、`TestPullPaginationHasMoreAndNextSeq`、`TestPushAtomicThreeWayRollback`、`TestSyncRequiresIdempotencyKey`、`TestRateLimit60PerMinutePerUser`、`TestValidateLoopbackAddr`、`TestRequestLoggerRedactsSecrets`、`TestServerHealthzAndBearerEnforcement`、`TestServerFullFlowAndSecretFreeLogs`。

### 实测命令输出

```text
$ cd /Users/yeshugen/workspace/yunshu/server && CGO_ENABLED=0 go build ./... && CGO_ENABLED=0 go vet ./... && CGO_ENABLED=0 go test -count=1 -v ./...
=== RUN   TestServerHealthzAndBearerEnforcement
--- PASS: TestServerHealthzAndBearerEnforcement (0.00s)
=== RUN   TestServerFullFlowAndSecretFreeLogs
--- PASS: TestServerFullFlowAndSecretFreeLogs (0.91s)
PASS
ok  	yunshu/server/cmd/yunshud	1.751s
=== RUN   TestRegisterLoginAndTokenIssuance
--- PASS: TestRegisterLoginAndTokenIssuance (0.42s)
=== RUN   TestLoginFiveFailuresLockoutEmailIP
--- PASS: TestLoginFiveFailuresLockoutEmailIP (1.85s)
=== RUN   TestWeakPasswordRejected
    --- PASS: TestWeakPasswordRejected/too_short_9_chars (0.00s)
    --- PASS: TestWeakPasswordRejected/top10k_1234567890 (0.00s)
    --- PASS: TestWeakPasswordRejected/top10k_password123 (0.00s)
    --- PASS: TestWeakPasswordRejected/top10k_qwertyuiop (0.00s)
    --- PASS: TestWeakPasswordRejected/top10k_chinese_pinyin (0.00s)
    --- PASS: TestWeakPasswordRejected/top10k_case_insensitive (0.00s)
    --- PASS: TestWeakPasswordRejected/repeated_chars (0.00s)
    --- PASS: TestWeakPasswordRejected/sequential_ascii (0.00s)
    --- PASS: TestWeakPasswordRejected/contains_email_local (0.00s)
    --- PASS: TestWeakPasswordRejected/exceeds_bcrypt_72_bytes (0.00s)
--- PASS: TestWeakPasswordRejected (0.00s)
=== RUN   TestDuplicateEmailReturns409
--- PASS: TestDuplicateEmailReturns409 (0.22s)
=== RUN   TestExpiredAccessTokenReturns401
--- PASS: TestExpiredAccessTokenReturns401 (0.65s)
=== RUN   TestRevokedSessionReturns401
--- PASS: TestRevokedSessionReturns401 (0.42s)
=== RUN   TestChangePasswordRevokesAllSessions
--- PASS: TestChangePasswordRevokesAllSessions (1.46s)
=== RUN   TestRefreshTokenRotation
--- PASS: TestRefreshTokenRotation (0.43s)
=== RUN   TestEmailTokenLifecycle
--- PASS: TestEmailTokenLifecycle (0.20s)
PASS
ok  	yunshu/server/internal/auth	6.027s
=== RUN   TestBodyLimitExceeding1MBReturns413
--- PASS: TestBodyLimitExceeding1MBReturns413 (0.00s)
=== RUN   TestRateLimit60PerMinutePerUser
--- PASS: TestRateLimit60PerMinutePerUser (0.00s)
=== RUN   TestValidateLoopbackAddr
--- PASS: TestValidateLoopbackAddr (0.00s)
=== RUN   TestRequestLoggerRedactsSecrets
--- PASS: TestRequestLoggerRedactsSecrets (0.00s)
PASS
ok  	yunshu/server/internal/httpmw	1.473s
=== RUN   TestStoreMigrateIdempotentAndSchema
--- PASS: TestStoreMigrateIdempotentAndSchema (0.00s)
=== RUN   TestStoreNoPhysicalDeleteTriggers
--- PASS: TestStoreNoPhysicalDeleteTriggers (0.00s)
=== RUN   TestStoreAuditChainIntegrityAndRollback
--- PASS: TestStoreAuditChainIntegrityAndRollback (0.00s)
PASS
ok  	yunshu/server/internal/store	1.165s
=== RUN   TestPushCreateAndPullRetrieves
--- PASS: TestPushCreateAndPullRetrieves (0.77s)
=== RUN   TestPushIdempotencyReplaySingleChangelog
--- PASS: TestPushIdempotencyReplaySingleChangelog (0.84s)
=== RUN   TestPushBaseRevisionMismatchReturns409
--- PASS: TestPushBaseRevisionMismatchReturns409 (0.62s)
=== RUN   TestTwoDevicesConcurrentPushConverge
--- PASS: TestTwoDevicesConcurrentPushConverge (0.63s)
=== RUN   TestPushRejectsPhysicalDeleteAllowsVoid
--- PASS: TestPushRejectsPhysicalDeleteAllowsVoid (0.62s)
=== RUN   TestPullPaginationHasMoreAndNextSeq
--- PASS: TestPullPaginationHasMoreAndNextSeq (0.63s)
=== RUN   TestPushAtomicThreeWayRollback
--- PASS: TestPushAtomicThreeWayRollback (0.60s)
=== RUN   TestSyncRequiresIdempotencyKey
--- PASS: TestSyncRequiresIdempotencyKey (0.62s)
PASS
ok  	yunshu/server/internal/sync	7.228s
?   	yunshu/server/migrations	[no test files]
```

---

## 5. 启动命令与运行参数

```bash
export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH
cd /Users/yeshugen/workspace/yunshu/server

# 默认监听 127.0.0.1:8787，数据库默认位于 ~/Library/Application Support/Yunshu/yunshud.db
CGO_ENABLED=0 go run ./cmd/yunshud

# 指定端口与数据库文件（也支持环境变量 YUNSHUD_ADDR / YUNSHUD_DB）
CGO_ENABLED=0 go run ./cmd/yunshud -addr 127.0.0.1:8787 -db /tmp/yunshud.db

# 试图绑定非 loopback 地址（如 0.0.0.0:8787）会被立即拒绝（exit 2）
CGO_ENABLED=0 go run ./cmd/yunshud -addr 0.0.0.0:8787
```

支持 `SIGINT` / `SIGTERM` 优雅关闭（10 秒排空连接并安全关闭 SQLite）。

---

## 6. `curl` 端到端示例

```bash
BASE=http://127.0.0.1:8787

# 1) 健康检查
curl -sS "$BASE/healthz"

# 2) 注册（上传客户端加密的 wrapped_data_key）
curl -sS -X POST "$BASE/v1/auth/register" \
  -H 'Content-Type: application/json' \
  -d '{
    "email": "Owner@Yunshu.App",
    "password": "maple-harbor-quartz-791!",
    "wrapped_data_key": "v1:aes256gcm:Y2lwaGVyLWtleQ==",
    "kdf_params": {"alg": "argon2id", "m": 65536, "t": 3, "p": 1}
  }'

# 3) 登录拿 access_token（15m）与 refresh_token（30d）
LOGIN=$(curl -sS -X POST "$BASE/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d '{
    "email": "owner@yunshu.app",
    "password": "maple-harbor-quartz-791!",
    "device_name": "MacBook Air",
    "device_platform": "macos"
  }')
ACCESS_TOKEN=$(echo "$LOGIN" | python3 -c 'import sys,json; print(json.load(sys.stdin)["access_token"])')

# 4) 推送变更（幂等键必填 + base_revision 乐观锁 + 单事务写 sync_entity/change_log/audit_events）
curl -sS -X POST "$BASE/v1/sync/push" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "idempotency_key": "push-air-20261124-0001",
    "changes": [{
      "entity_type": "ledger_entry",
      "entity_id": "led_demo_001",
      "op": "create",
      "base_revision": 0,
      "ciphertext": "ZW5jcnlwdGVkLXBheWxvYWQ=",
      "nonce": "bm9uY2Ux",
      "key_version": 1
    }]
  }'

# 5) 拉取增量变更
curl -sS "$BASE/v1/sync/pull?after=0&limit=500" \
  -H "Authorization: Bearer $ACCESS_TOKEN"

# 6) 查看同步状态
curl -sS "$BASE/v1/sync/state" \
  -H "Authorization: Bearer $ACCESS_TOKEN"

# 7) 改密码（自动撤销该用户全部活跃 session，支持同步更新 wrapped_data_key）
curl -sS -X POST "$BASE/v1/auth/password" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "current_password": "maple-harbor-quartz-791!",
    "new_password": "cobalt-lantern-spruce-482!",
    "wrapped_data_key": "v1:aes256gcm:cmV3cmFwcGVkLWtleQ=="
  }'
```

### 真实启动与实测响应摘录（2026-11-24）

```text
GET  /healthz         -> {"ok":true,"schema_version":1,"service":"yunshud","time":"2026-11-24T10:36:28.786147Z","version":"0.1.0"}
POST /v1/auth/register -> 201 {"user_id":"usr_1ed23294...","email":"owner@yunshu.app",...}
POST /v1/auth/login    -> 200 {"device_id":"dev_54186255...","expires_in":900,"wrapped_data_key":"v1:aes256gcm:Y2lwaGVyLWtleQ==", ...}
POST /v1/sync/push     -> 200 {"idempotency_key":"smoke-push-20261124-0001","replayed":false,"server_seq":1,"audit_id":"aud_4ee4f6e3...","applied":[...]}
GET  /v1/sync/pull     -> 200 {"changes":[...],"next_seq":1,"server_seq":1,"has_more":false}
GET  /v1/sync/state    -> 200 {"user_id":"usr_1ed23294...","server_seq":1,"total_entities":1,"active_entities":1,"voided_entities":0,"entity_counts":{"ledger_entry":1},"last_pushed_at":"2026-11-24T10:36:29.361722Z","device_count":1}
```

---

## 7. 已知薄弱点与后续演进建议

1. **内存限流器**：60 req/min 滑动窗口当前驻留进程内存，重启清零；v1 单机 loopback 足够，但若未来水平扩展或多进程部署需下沉到 SQLite/外部存储。
2. **邮件发送与 `email_token` 发放**：表结构与 `IssueEmailToken` / `ConsumeEmailToken` 完整落库且测试通过，但 v1 loopback 无 SMTP 通道，未对外暴露“无验证发放邮箱令牌”的公网入口（待接入正式发信或 Tailscale/LAN 配对流程后接线）。
3. **跨设备真正互通的传输层**：v1 按要求硬锁定 `127.0.0.1` 不对外；Mac mini ↔ MacBook Air 实机跨机同步时，建议通过 Tailscale/SSH 隧道转发至 `127.0.0.1:8787`，或在 v2 引入 TLS + 显式 `--allow-tailnet` 白名单后再放开监听地址。
4. **弱密码字典来源**：内嵌 10,000 条弱密码字典基于常见泄露口令、拼音口令、键盘序列与年份日期模式确定性生成（避免引入未审计外部二进制文件），后续可直接替换为官方 SecLists `10-million-password-list-top-10000.txt` 重新压缩，无需改任何代码。
