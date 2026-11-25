# 同步客户端验收记录

日期：2026-11-25
范围：`internal/syncclient`、`web` 绑定与端到端同步测试

## 实现摘要

- `Push` 从本地 changelog 读取未推送变更，按批次携带 `idempotency_key`、`base_revision`，并在服务端返回 409 时保留 outbox 以便下一次补推。
- `Pull` 使用 `after=<seq>` 增量读取，解密后事务性应用本地库并推进游标。远端变更不会再次进入 Push outbox。
- `PushPull` 先推送再拉取，返回 `pushed_count`、`pulled_count`、`conflict_count`。
- 密码只在本地通过 Argon2id 派生 master key。随机 256-bit data key 以 AES-GCM 包裹后上传，实体 payload 使用 AES-256-GCM，服务器端只接收密文和 nonce。
- access token 仅保存在进程内存。refresh token 通过 `security` Keychain 适配器保存，测试使用内存 Keychain，SQLite schema 不含任何 token 列。
- 409 冲突按字段级三方合并和 LWW 处理，生成 `sync_conflict` 记录，并在审计中写入 `permission_used=sync.lww`。
- Web 暴露 `Sync.Status`、`Sync.PushPull`、`Sync.Conflicts`，绑定已写入 `web/src/mygo.ts`。

## 六项验收覆盖

| 验收项 | 测试 |
| --- | --- |
| 两份独立本地库双向同步后数据一致 | `TestTwoDatabasesPushPullConsistency` |
| 同 idempotency key 重推只写一次 | `TestSameIdempotencyKeyWritesOnce` |
| 同字段冲突后写覆盖，两边都有 conflict 和 `sync.lww` 审计 | `TestConcurrentSameFieldConflictLWWAndBothPullConflict` |
| 断网恢复后补推全部积压变更 | `TestOfflineBacklogRecoveredOnReconnect` |
| 抓包 payload 不含明文金额或备注 | `TestWireCaptureContainsNoPlaintextAmounts` |
| refresh/access token 不落盘，refresh 只从 Keychain 轮换 | `TestRefreshTokenNeverPersistedToDisk` |

测试通过真实 `yunshud` 进程（数据库为内存 SQLite）和 `httptest` wire-capturing proxy，未 mock HTTP。

## 真实双库往返输出

命令：

```text
cd /Users/yeshugen/.herdr/worktrees/yunshu/wt-s7-sync/internal
go test ./syncclient -run '^TestTwoDatabasesPushPullConsistency$' -count=1 -v
```

实际输出：

```text
=== RUN   TestTwoDatabasesPushPullConsistency
    syncclient_test.go:426: RoundTrip: A1(push=4,pull=0,conf=0) -> B1(push=2,pull=4,conf=0) -> A2(push=0,pull=2,conf=0)
--- PASS: TestTwoDatabasesPushPullConsistency (1.71s)
PASS
ok  	yunshu/internal/syncclient	2.635s
```

## 验证结果

```text
go test ./syncclient/... -count=1                 PASS
cd web && go build ./... && echo WEB_OK           WEB_OK
cd web && go test ./internal/syncclient/...       PASS
cd web && bun run typecheck                       PASS
cd web && bun run build:web                       PASS
cd web && node tools/a11y-audit.mjs               ALL_8_ROUTES_PASS
cd web && node tools/layout-audit.mjs             LAYOUT_AUDIT_PASS
```
