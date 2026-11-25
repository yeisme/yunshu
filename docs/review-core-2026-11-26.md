# Yunshu 核心逻辑 Review（2026-11-26）

范围限定在 `server/`、`internal/syncclient/`、`internal/app/`、`internal/store/` 以及认证与同步共享逻辑，未修改前端。上一轮 CLI review 的结论作为背景，本轮补审 server、syncclient、app 的事务、审计、幂等、密钥和并发边界。

## 1 金额整数（分）

`internal/app/entry.go:41` 将写入金额定义为 `int64 amount_minor`，`internal/app/entry.go:394` 拒绝非正数，`internal/app/entry.go:573` 将同一整数写入账目快照，`internal/store/app_schema.go:17` 和 `internal/store/app_schema.go:34` 由 SQLite 约束金额为整数且不得为负。订阅、目标、事业和账户的金额字段也使用 `int64`，例如 `internal/app/subscription.go:355`、`internal/app/goal.go:350`、`internal/app/venture.go:362`、`internal/app/account.go:300`。

本项没有发现浮点金额或单位换算导致的 P0/P1。同步客户端的合并层使用 `json.Number` 保留整数精度，见 `internal/syncclient/merge.go:33` 和 `internal/syncclient/merge.go:298`。金额整数校验由入口和数据库双重执行，保持当前实现。

## 2 事务原子性

应用写入在一笔 SQLite 事务内完成。`internal/app/entry.go:478` 开始 `WithTx`，`internal/app/entry.go:652` 写审计，`internal/app/entry.go:678` 写 changelog，`internal/app/entry.go:700` 写幂等回执，任一步返回错误都会回滚。

同步服务的 push 也把幂等检查、版本检查、实体、变更日志、用户序列、审计和回执放入同一事务。证据位于 `server/internal/sync/sync.go:250`、`server/internal/sync/sync.go:285`、`server/internal/sync/sync.go:346`、`server/internal/sync/sync.go:423`、`server/internal/sync/sync.go:430` 和 `server/internal/sync/sync.go:467`。认证刷新同样在 `server/internal/auth/auth.go:696` 至 `server/internal/auth/auth.go:769` 内完成旧会话旋转、新会话插入、设备触达和审计。

本项没有发现可复现的 P0/P1。回归覆盖 server store 的原子回滚测试、server sync 的原子 push 测试和 internal app 的审计失败回滚测试。

## 3 幂等与版本

应用层先通过 `internal/app/entry.go:231` 查询 `(action,idempotency_key)`，哈希不一致返回冲突，命中则返回原始回执。`internal/app/entry.go:810` 检查账目 revision，`internal/app/entry.go:902` 使用 revision CAS 更新元数据，`internal/app/entry.go:911` 检查受影响行数。作废路径在 `internal/app/entry.go:1047` 做版本检查，`internal/app/entry.go:1068` 和 `internal/app/entry.go:1077` 做同样的 CAS。

服务端在 `server/internal/sync/sync.go:251` 先查回执，`server/internal/sync/sync.go:259` 拒绝相同 key 的不同 payload，`server/internal/sync/sync.go:314` 校验 base revision，`server/internal/sync/sync.go:381` 再以旧 revision 条件更新实体。客户端在 `internal/syncclient/client.go:538` 先 flush 已落盘 outbox，`internal/syncclient/client.go:772` 以相同 idempotency key 保存请求，直到 `internal/syncclient/client.go:855` 收到 ACK 才删除批次。

本项没有发现可复现的 P0/P1。版本冲突仍保留本地 changelog，冲突处理入口为 `internal/syncclient/client.go:1418` 至 `internal/syncclient/client.go:1438`。

## 4 密钥不落盘与 keychain

客户端 schema 明确不包含 access token、refresh token、master key 或 plaintext data key，见 `internal/syncclient/schema.go:8` 至 `internal/syncclient/schema.go:28`。data key 只存于带锁的内存 KeyRing，`internal/syncclient/crypto.go:264`、`internal/syncclient/crypto.go:277`、`internal/syncclient/crypto.go:348` 分别定义、写入和清理边界。加密使用实体、ID 和 key version 绑定的 AAD，见 `internal/syncclient/crypto.go:45` 和 `internal/syncclient/crypto.go:315`。

refresh token 仅交给 KeychainStore，`internal/syncclient/custody.go:216` 定义 custody，`internal/syncclient/custody.go:242` 写入 keychain，`internal/syncclient/custody.go:296` 读取，`internal/syncclient/custody.go:315` 注销时清理。客户端登录只把 wrapped data key 和 KDF 参数写进 `sync_state`，见 `internal/syncclient/client.go:243` 和 `internal/syncclient/client.go:280`。

本项没有发现 P0/P1。现有验证覆盖内存 keychain、KeyRing lock、AES-GCM AAD 和数据库 schema 检查。

## 5 confirmation_token 重放与令牌

令牌签发先校验人工 actor 和本机入口，见 `internal/app/confirmation.go:366` 至 `internal/app/confirmation.go:384`，再把 token hash、目标、revision、摘要和过期时间写入 `app_confirmation_tokens`，见 `internal/app/confirmation.go:409` 至 `internal/app/confirmation.go:429`。验证路径在 `internal/app/confirmation.go:510` 查询 hash，`internal/app/confirmation.go:542` 拒绝已消费令牌，`internal/app/confirmation.go:548` 拒绝过期令牌，`internal/app/confirmation.go:554` 校验动作和对象，`internal/app/confirmation.go:528` 校验 revision 和当前摘要。消费使用 `internal/app/confirmation.go:539` 的 `consumed_at IS NULL` CAS。

本轮修复一个 P1 审计缺口。此前人工令牌签发成功后没有进入审计链，无法证明谁为哪个 revision 签发了 C 级能力。现在 `internal/app/confirmation.go:433` 至 `internal/app/confirmation.go:463` 在同一事务内写 `confirmation.token_issued`，只记录 token ID、目标和摘要，不记录 bearer secret。事务失败时 token 行和审计行一起回滚。

回归验证包括一次性令牌重复确认、过期令牌、revision 冲突、错误对象绑定和全链审计校验。审计链复算逻辑见 `internal/app/audit.go:277` 至 `internal/app/audit.go:309`。

## 6 delete 与无物理删除

账目作废路径只更新状态，不删除 `ledger_entries`，见 `internal/app/entry.go:1066` 至 `internal/app/entry.go:1087`。数据库触发器拒绝账目物理删除并要求作废时间，见 `internal/store/app_schema.go:78` 至 `internal/store/app_schema.go:88`。changelog 和审计表分别由 `internal/store/app_schema.sql:24` 至 `internal/store/app_schema.sql:28`、`internal/store/schema.sql:168` 至 `internal/store/schema.sql:171` 保护为追加和不可删除。

服务端同步层拒绝 `delete`、`hard_delete`、`remove`、`purge`，见 `server/internal/sync/sync.go:188` 至 `server/internal/sync/sync.go:202`。远端状态只允许 `void` 形成 `voided` 记录，客户端 outbox 也把 void 作为状态变更处理，见 `internal/syncclient/client.go:656` 至 `internal/syncclient/client.go:684`。

事业关联的 unlink 是显式业务语义，应用层在 `internal/app/venture.go:1127` 至 `internal/app/venture.go:1197` 先保存 before link、审计和 changelog，再删除当前关联行。它不删除事业主体或账目历史。本项没有发现超出既有 unlink 语义的 P0/P1。

## 7 并发竞态

应用 Store 的写事务由 `internal/store/tx.go:10` 至 `internal/store/tx.go:28` 串行保护，业务 revision CAS 仍在 SQL 层执行。同步服务 push 在同一事务内先读版本，之后在 `server/internal/sync/sync.go:381` 以旧 revision 条件更新，并在 `server/internal/sync/sync.go:393` 检查影响行数。refresh 旋转在 `server/internal/auth/auth.go:730` 至 `server/internal/auth/auth.go:739` 以 active 条件单次消费 refresh token。

本轮修复一个 P1 一致性窗口。此前 pull 先独立读取 `server_seq`，再独立读取 `change_log`，并发 push 时返回体的序列和变更列表可能来自不同时间点。新增 `server/internal/store/store.go:193` 的只读快照事务，`server/internal/sync/sync.go:501` 至 `server/internal/sync/sync.go:541` 在同一快照读取序列和变更，`server/internal/sync/sync.go:572` 至 `server/internal/sync/sync.go:620` 也让 state 汇总保持同一快照。

本轮同时修复一个与并发审计相关的 P1。远端账目快照缺少时间、状态、source 或默认字段时，原实现会在 `internal/syncclient/apply.go:419` 至 `internal/syncclient/apply.go:464` 静默改写本地值，但 `applyEntitySnapshotTx` 会对改写前的副本计算 after hash，形成审计摘要与实际落库状态不一致。现在 `internal/syncclient/apply.go:185`、`internal/syncclient/apply.go:199`、`internal/syncclient/apply.go:232` 以指针传递并回收规范化后的快照，`internal/syncclient/apply.go:400`、`internal/syncclient/apply.go:602`、`internal/syncclient/apply.go:723` 的默认值会进入同一份审计快照，事业的默认 created_at 也在 `internal/syncclient/apply.go:725` 至 `internal/syncclient/apply.go:730` 回写。这样既保留旧快照兼容，又不再出现摘要漂移。

## 怎么修

- 为 server store 增加只读快照事务，并让 sync pull/state 的关联读取都使用该事务。
- 让 syncclient 的账目、订阅、事业 apply 通过指针回写规范化快照，再计算 after hash。
- 在人工令牌写入同一事务内追加不含 secret 的 `confirmation.token_issued` 审计事件。

## 验证

- `cd server && go test ./...` 通过。
- `cd internal && go test ./...` 通过。
- `git diff --check` 通过。

## 回归

本轮运行了 server sync/auth/store、internal app/store/syncclient 的完整 Go 测试和 race 测试。最终验收命令的真实结果如下。

- `SEVEN_ITEMS_WITH_REFS`，七项缺失为无，引用数为 97。
- `WEB_OK`、`APP_OK`、`MCP_OK`、`CLI_OK`、`SERVER_OK`、`FE_BUILD_OK`。
- `CHANGED_GO_FILES_5`，说明本次确实修改了 Go 文件。
- `FRONTEND_UNTOUCHED`，本次提交未触碰前端。

没有留下未完成项。
