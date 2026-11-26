# 云枢第二轮代码 Review（2026-11-26）

审阅基线为 `5ec6cb1` 之后合入的原生壳、对象存储备份、冲突 UI、安全区门禁证明和 macOS 打包元数据，当前 checkout 为 `wt/review2`。备份结论按实现与恢复入口核对，前端结论按 Go 绑定返回值、渲染逻辑和浏览器审计核对。

## 1. 备份加解密正确性

审阅了 `internal/backup/crypto.go:27-72` 的随机 salt、Argon2id 参数校验和派生逻辑，`internal/backup/backup.go:143-158` 的分块循环，`internal/backup/backup.go:190-222` 的 AAD、nonce、AES-256-GCM，`internal/backup/backup.go:257-303` 的 manifest 校验和认证。

- nonce 在 `internal/backup/backup.go:203-207` 由 `crypto/rand.Read` 逐块生成，没有计数器或明文派生。AAD 在 `internal/backup/backup.go:190-192` 同时绑定 backup ID、块序号、备份类型和 base ID。换块、重排或跨备份使用块时，AAD 或 manifest 密文哈希会失败。
- salt 在 `internal/backup/crypto.go:31-40` 由 `crypto/rand.Read` 生成 16 字节，默认 Argon2id 为 16 MiB、2 次、1 路。派生 key 在 `internal/backup/crypto.go:48-69` 只留在内存，创建、验证和恢复结束均通过 `zeroBytes` 清理，未写入 manifest 或日志。参数强度列为 P2，当前配置偏向可用性。
- 分块循环在 `internal/backup/backup.go:143-160` 覆盖最后一块和空输入。原实现把空块的 `nonce + tag` 判为截断，`decryptChunk` 的边界已在 `internal/backup/backup.go:219-222` 修为严格小于。现在空库可生成、验证和恢复。
- manifest 的明文元数据仍包含时间、总字节数、块大小、块数和密文哈希，位置为 `internal/backup/backup.go:33-45`。没有商户名、金额、账目行或明文摘要内容。时间分布和大小侧信道属于设计上的 P2 泄露。
- **P1 空库恢复错误。** 修复位置为 `internal/backup/backup.go:219-222`。验证方式为新增 `internal/backup/backup_test.go:140-159` 的空输入 Verify/Restore 往返测试，`go test ./backup` 通过。
- **P0 manifest 未认证导致错误数据成功。** 原 manifest 可被对象写权限攻击者缩短、改块引用或改明文摘要后重新计算公开审计哈希。修复位置为 `internal/backup/backup.go:45` 增加 `manifest_mac`，`internal/backup/backup.go:167-170` 创建时用派生 key 计算，`internal/backup/backup.go:279-303` 验证，`internal/backup/backup.go:258-275` 强制 canonical chunk key。验证方式为 `internal/backup/backup_test.go:162-224` 的跨 backup manifest 和 manifest 元数据篡改测试。旧 manifest 没有 MAC 时仍可列出并做对象级 verify，但带助记词的 verify/restore 会明确要求重新创建备份，回归在 `internal/backup/backup_test.go:270-296`。

## 2. 加密与对象存储威胁模型

审阅了 `internal/backup/backup.go:239-275` 的 manifest 读取、`internal/backup/backup.go:346-362` 的对象读取、`internal/backup/backup.go:486-507` 的审计链，以及 `internal/backup/object_store.go:50-181` 的 LocalObjectStore 和 `internal/backup/object_store.go:197-375` 的 S3 适配器。

- 删除部分对象：**被挡住**。`readChunk` 在 `internal/backup/backup.go:346-362` 对 Get 错误、声明大小和实际大小均返回错误，Restore 不会发布临时文件。现有 `internal/backup/backup_test.go:126-137` 覆盖缺失 backup，新增空库测试覆盖成功边界，缺失中间块仍缺专门回归测试。
- 跨备份替换某块：**被挡住**。manifest 块 key 在 `internal/backup/backup.go:270-275` 必须是当前 backup ID 的 canonical key，`internal/backup/backup.go:328-334` 检查密文 SHA，`internal/backup/backup.go:394-396` 再由 AAD 做 GCM 认证。替换成另一份合法密文会先过不了 SHA 或再过不了 AAD。
- 重排分块：**被挡住**。`internal/backup/backup.go:270-275` 要求 `Index == i` 且 key 与序号一致，`internal/backup/backup.go:394-396` 还把序号放入 AAD。修改 manifest 顺序或 key 都会失败。现有测试没有单独的重排夹具，代码门禁已覆盖路径。
- 旧 manifest 配新对象：**被挡住**。`internal/backup/backup.go:239-253` 现在检查请求路径 ID 与 manifest.BackupID 一致，`internal/backup/backup.go:279-300` 用助记词派生 key 认证整个 manifest。新增 `internal/backup/backup_test.go:162-193` 证明把第一份 manifest 放进第二份目录会失败。
- LocalObjectStore 的 key traversal 在 `internal/backup/object_store.go:50-88` 被拒绝，写入使用临时文件后 rename 的原子发布在 `internal/backup/object_store.go:91-125`。S3 请求通过 `fullKey` 和 `validateObjectKey`，没有看到把助记词或派生 key放入对象请求的路径。

## 3. 恢复演练有效性

审阅了 `internal/backup/backup.go:305-344` 的 Verify、`internal/backup/backup.go:365-440` 的 Restore/RestoreToFile、`cmd/yunshu/backup.go:87-110` 的 verify CLI 和 `cmd/yunshu/backup.go:153-187` 的 restore CLI。

- `backup verify` 无助记词时下载每个对象并检查声明大小和密文 SHA，见 `internal/backup/backup.go:321-329`。带助记词时还做 manifest MAC、GCM 解密、明文字节数和 SHA-256，见 `internal/backup/backup.go:310-341`。CLI 的 `plaintext_checked` 输出在 `cmd/yunshu/backup.go:93-98` 与实际分支一致，没有把对象存在误报成明文验证。
- Restore 现在先验证 manifest MAC 和 `VerifyAuditChain`，见 `internal/backup/backup.go:373-383`，再逐块下载、验 hash、解密并校验明文摘要，见 `internal/backup/backup.go:386-407`。`RestoreToFile` 只在临时文件完成后 rename，见 `internal/backup/backup.go:417-439`。
- **P1 恢复审计链缺失。** 修复位置为 `internal/backup/backup.go:378-383`，并让 `RestoreToFile` 返回已经完成校验的 manifest，避免再次读取可被替换的 manifest。新增 `internal/backup/backup_test.go:226-268` 篡改上一份审计事件后恢复失败。
- 五类原有演练实际覆盖一份非空往返、对象无明文、无本地状态换机派生、密文末字节篡改和显式审计链，入口为 `internal/backup/backup_test.go:21-89`。此前没有空库、缺中间块、跨备份拼接和恢复入口审计测试，本轮已补空库、跨 manifest、manifest 篡改和恢复审计。测试没有模拟真正断电或网络中途恢复。
- 目标已存在时，CLI 在 `cmd/yunshu/backup.go:172-180` 先复制为 `<db>.pre-restore`，随后用 rename 覆盖目标。目标不存在则直接安装。没有交互确认参数，属于现有 CLI 合约的覆盖语义，需调用方在生产流程中明确目标路径。

## 4. 冲突数据诚实 UI

审阅了 `web/src/components/yunshu/sync/conflict-context.tsx:99-145`、`internal/syncclient/client.go:1563-1607`、`web/src/components/yunshu/sync/conflict-model.ts:190-200` 和 `web/src/components/yunshu/sync/conflict-model.ts:341-374`。

- 三方值直接来自 `Sync.conflicts()` 返回的 `FieldConflict.base_value/local_value/remote_value`，`buildConflictView` 在 `web/src/components/yunshu/sync/conflict-model.ts:345-355` 没有按标签推断或补默认值。当前值摘要取 `merged_snapshot`，见 `web/src/components/yunshu/sync/conflict-model.ts:194-196`，字段胜出标记取后端 winner，输掉一侧显示“被覆盖”。
- Go 侧 `Conflicts` 使用 `WithReadTx` 查询真实 `sync_conflicts` 行，见 `internal/syncclient/client.go:1565-1607`。生产写入使用 `upsertConflictTx(*sql.Tx)`，见 `internal/syncclient/apply.go:803-830`，不是前端内存拼接。
- `local_snapshot`、`remote_snapshot`、`merged_snapshot` 经 `asRecord` 做对象且非数组校验，见 `web/src/components/yunshu/sync/conflict-model.ts:190-196`。形状错误降级为实体 ID 或空摘要，不崩溃。`conflicting_fields` 的卡片展开仍依赖后端数组契约，位置为 `web/src/components/yunshu/sync/ConflictReviewSheet.tsx:280`、`472`，列为 P2 测试缺口。
- “接受现状”写入浏览器 localStorage，见 `web/src/components/yunshu/sync/conflict-store.ts:95-132`，不会写账本。刷新/新 store 的持久化测试在 `web/src/components/yunshu/sync/conflict-model.test.ts:120-137`，UI 同时标明这是本机确认状态。
- 本项没有 P0/P1。Malformed snapshot 的运行时降级已覆盖，尚未有畸形 conflicting_fields 的浏览器夹具。

## 5. 原生壳改造后的契约一致性

审阅了 `app/pages/host.go:30-72`、`app/pages/host.go:98-100`、`web/src/App.tsx:48-78`、`app/page_set_test.go:18-70`、`app/main.go:64-75` 和 `web/src/pages/Today.tsx:117,771`。

- 原生侧只创建一个全宽 WebView，`Ensure` 的背景色和 `Switch` 的 hash 导航在 `app/pages/host.go:30-72`。`RouteURL` 明确返回 `/#/route`，见 `app/pages/host.go:98-100`，与 `App.tsx` 的 `location.hash` 读取一致。
- Native route 集合与 web NAV 数量、键和值逐项比较，测试在 `app/page_set_test.go:18-47`。当前九路由来自 `web/src/App.tsx:48-68`，测试会在集合或标签不一致时失败。原生快捷键仍通过同一个 host 切换。
- 今日页改走 webview 后仍有 CSV 导入入口，见 `web/src/pages/Today.tsx:117,771`。`app/main.go:60-67` 仍绑定 Importer，窗口 `StateKey: "main"`、最小 900×600 和初始 1280×840 仍在 `app/main.go:64-67`，WebView 深色背景在 `app/pages/host.go:46`。
- 本项没有 P0/P1。已有 parity/page-set 测试覆盖路由和共享绑定，未做真实 macOS 窗口点击级回归，属于运行环境限制。

## 6. 金额全为整数分

审阅了 `internal/syncclient/types.go:101-115` 的冲突快照类型、`internal/syncclient/apply.go:803-830` 的 JSON 持久化、`internal/backup/backup.go:33-45` 的 manifest 和 `web/src/components/yunshu/sync/conflict-model.ts:149-157,199-223` 的金额渲染。

- 新 Go 账本金额字段仍为整数 minor units。备份 manifest 没有金额字段，只有字节数和 hash。冲突快照是 JSON unknown，不能把它当作已经验证的整数金额。
- **P1 前端金额精度/类型误导。** 原逻辑接受任意 finite JavaScript number，浮点或超过 `Number.MAX_SAFE_INTEGER` 会被 `money()` 当作分并可能四舍五入。修复位置为 `web/src/components/yunshu/sync/conflict-model.ts:149-157`，金额字段现在必须是安全整数，否则显示“金额数据异常”；摘要的 `num` 在 `web/src/components/yunshu/sync/conflict-model.ts:199-200` 也只接受安全整数。回归断言在 `web/src/components/yunshu/sync/conflict-model.test.ts:105-108`，`bun test src/components/yunshu/sync/conflict-model.test.ts` 为 10 pass。
- 其他报表中的 float 是比例、利率或图形坐标，不承载金额字段。本轮没有把这些比例改成整数。

## 7. 写操作事务原子性与无物理删除

审阅了 `internal/syncclient/apply.go:803-830`、`internal/syncclient/client.go:1565-1607`、`internal/store/restore.go:89-175`、`internal/backup/backup.go:410-440` 和 `cmd/yunshu/backup.go:153-187`。

- 冲突记录写入通过 `upsertConflictTx` 的同一 `*sql.Tx`，读取通过 `WithReadTx`，没有前端接受操作绕过事务。接受状态只写 localStorage，位置为 `web/src/components/yunshu/sync/conflict-store.ts:95-132`。
- 恢复不是逐行 SQL 写入，而是 `internal/store/restore.go:148-175` 的 SQLite snapshot/backup 安装，备份对象恢复由临时文件和 rename 完成，见 `internal/backup/backup.go:417-439`。`RemoveAll` 只清理临时 staging，见 `internal/store/restore.go:103`，没有新代码物理删除账目行。
- 目标覆盖语义和 `.pre-restore` 保护见 `cmd/yunshu/backup.go:172-180`。失败发生在 rename 前不会替换目标，恢复成功后会留下可回退的 sidecar。
- 本项没有 P0/P1。是否要求交互确认属于 CLI 产品契约，当前代码没有确认开关，作为 P2/API 讨论项保留。

## P2 列表

- Argon2id 默认 16 MiB、2 次、1 路，移动端成本与抗穷举强度需要产品基线。
- manifest 暴露总字节数、块数和创建时间，存在大小与时间侧信道。
- 冲突展开卡片假定 `conflicting_fields` 是数组，缺少 malformed fixture。
- 真实 macOS WebView 点击级回归未在本机 review 命令中执行。
- restore 已存在目标没有交互确认参数，当前以 `.pre-restore` + 原子 rename 作为保护。

## 验证记录

- `internal`: `go build ./...`、`go test ./...` → `INTERNAL_OK`
- `app`: `CGO_ENABLED=0 go build ./...`、`go test ./...` → `APP_OK`
- `cmd/yunshu`: `go test ./...` → `CLI_OK`
- `cmd/yunshu-mcp`: `go test ./...` → `MCP_OK`
- `server`: `go test ./...` → `SERVER_OK`
- `web`: `bun run typecheck`、`bun run build:web` → `FE_OK`
- `web`: `mobile-audit.mjs` → `MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)`
- `web`: `a11y-audit.mjs` → `ALL_8_ROUTES_PASS`
- `web`: `layout-audit.mjs` → `LAYOUT_AUDIT_PASS`
- 备份定向回归：`go test ./backup` → `ok yunshu/internal/backup`

## 未审到的地方

本轮没有执行真实 S3/COS/OSS 云端凭据下的签名兼容性、真实 macOS 窗口人工点击、断电/网络中断恢复、跨版本旧 manifest 迁移演练，也没有将 review 范围扩展到 `5ec6cb1` 之前未改动的业务用例。旧 manifest 的迁移需要重新备份，未提供自动补 MAC 的离线迁移工具。上述项目不影响本轮已完成的本地构建、测试和静态/浏览器审计结论。
