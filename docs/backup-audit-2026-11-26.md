# 云枢备份攻击审计（2026-11-26）

## 范围与基线

审计对象是 `internal/backup/` 的本地对象存储、加密分块、manifest、恢复和审计链。攻击均使用本地文件系统对象存储，不需要云凭据。审计基于主线 `8aa4fdc`，本 worktree 另有提交 `9d79e37`，加入 manifest 路径 ID 校验、缺块错误定位和对应回归测试。

主线合并前后的三处修复均已复核。manifest MAC 已存在，空明文分块允许恰好为 nonce 加 tag 的长度，`Restore` 在写目标前校验审计链。

## 八条攻击

### 1. 重排分块

把同一备份的 `000000.bin` 和 `000001.bin` 内容互换，key 保持不变，再调用 `Restore`。

```text
ATTACK1_REORDER backup=bkp_dd81c2d5004617b7d777875dbf3955ac err=backup chunk 0 ciphertext sha256 mismatch out_bytes=0
```

结果为 **挡住**。密文哈希首先发现内容与 manifest 不符。若攻击者同时修改公开的 `cipher_sha256`，manifest MAC 会拒绝修改，分块 AAD 也绑定了 backup ID、分块序号、类型和 base ID。

### 2. 跨备份拼接

把备份 B 的第一个分块放入备份 A 的同名对象位置，manifest 和 key 不变。

```text
ATTACK2_CROSS_SPLICE A=bkp_fa255d164081c5072263408eb949c912 B=bkp_e88618d514891ecabb60a5ed81f08555 err=backup chunk 0 ciphertext sha256 mismatch out_bytes=0
```

结果为 **挡住**。未经修改的 manifest 先在密文哈希层失败。修改 manifest 的分块引用或哈希需要 recovery phrase 计算 MAC，无法绕过完整性校验。

### 3. manifest 与备份不匹配

把 A 的 manifest 放到 B 的目录，再请求 B 的 backup ID。

```text
ATTACK3_MANIFEST_MISMATCH A=bkp_a542cdb8bcf3f50f4feb5305b2a538dc B=bkp_63f7336195373530bb054841b601e45f err=backup manifest id mismatch: requested bkp_63f7336195373530bb054841b601e45f, manifest bkp_a542cdb8bcf3f50f4feb5305b2a538dc out_bytes=0
```

结果为 **挡住**。`readManifest` 现在比较请求 ID 与 manifest 内部 `BackupID`。这是本次 worktree 的 P1 修复，避免通过目录替换恢复另一份合法数据。

### 4. 删除中间分块

删除第 1 块后调用 `Restore` 和 `Verify`。

```text
ATTACK4_DELETE_MIDDLE backup=bkp_d3257f5cf6e807756bdb3d9780ecb034 err=backup chunk 1 (.../chunks/000001.bin): open .../000001.bin: no such file or directory out_bytes=1024
ATTACK4_VERIFY same missing chunk 1 error
```

结果为 **挡住**。错误明确指出第 1 块，且恢复返回错误，不会报告成功。直接的流式 `Restore` 在发现缺块前已经向 writer 写出第 0 块的 1024 字节。CLI 使用的 `RestoreToFile` 写入临时文件，只有全量成功才替换目标，因此不会发布残缺目标文件。

### 5. 篡改单字节

分别修改密文头、正文和 tag。为测试能否越过外层哈希，夹具同时改写 `CipherSHA256`，但没有 recovery phrase 来重算 manifest MAC。

```text
POST_ATTACK5 pos=0 err=backup manifest authentication failed
POST_ATTACK5 pos=20 err=backup manifest authentication failed
POST_ATTACK5 pos=1051 err=backup manifest authentication failed
```

结果为 **挡住**。三处分别对应 nonce/header、正文和 tag，manifest MAC 在解密前拒绝了伪造的密文哈希。独立的 GCM 夹具在可重算测试 MAC 的条件下，三处均返回 `backup chunk 0 authentication failed: cipher: message authentication failed`，底层认证也覆盖三处。

### 6. 修改 manifest 的明文摘要

把 `PlaintextSHA256` 改成 64 个零，再恢复。

```text
POST_ATTACK6 restore_err=backup manifest authentication failed bytes=0
```

结果为 **挡住**。MAC 覆盖明文摘要，恢复在写出任何明文前失败。没有 recovery phrase 的对象完整性验证仍只检查对象和密文哈希，这是 `backup verify` 的无助记词模式，不宣称完成明文校验。

### 7. 重放旧备份当作新备份

先生成 2026-01-01 的 `old-data`，再生成 2026-02-01 的新备份，恢复旧 backup ID。

```text
POST_ATTACK7 restore_err=<nil> data="old-data" created=2026-01-01T00:00:00Z latest=<new backup id> audit=<nil>
```

结果为 **挡住（按设计允许旧备份）**。显式指定旧 backup ID 可以恢复合法旧数据，返回的 manifest 保留旧的 `CreatedAt` 和 ID，审计链校验通过，流程没有伪装成最新备份。这不是漏洞，恢复流程应由调用方记录所选时间点和 RPO。

没有 `manifest_mac` 的旧版 manifest 会返回：

```text
legacy backup manifest is not authenticated; create a new backup
```

这意味着升级后旧 manifest 仍可列出，也可做无助记词的对象检查，但不能安全地 `Verify` 明文或 `Restore`。已有无 MAC 备份因此需要重新创建，属于明确的安全迁移代价。

### 8. manifest 大小和时间侧信道

实测 manifest 和对象只暴露加密外的元数据，输出包含：

```text
plaintext_bytes=2500
created_at=2026-01-01T00:00:00Z
kind=full
schema_version=7
chunk_size=1024
chunks=3
CipherBytes=1052,1052,480
```

同时可见 `backup_id`、`base_id`、`plaintext_sha256`、KDF 算法、内存/时间/并行度、salt、审计 ID、时间戳、事件哈希和 `manifest_mac`。看不到 merchant、amount 或 note 明文。

结果为 **部分挡住**。账目明文没有泄露，且对象大小和时间本来就在威胁模型中。实际泄露比“只观察大小和时间”更具体，攻击者可以得到精确明文字节数、分块数和最后一块大小，并通过长度、SHA-256 相等性、schema 和时间关联推断记录规模或批次关系。金额不会直接可读，但长度模式可能提供量级线索。

## 附加验证

### 恢复演练是否真的在恢复

没有发现只检查对象存在就跳过解密的路径。

- `Verify` 在有助记词时从 `backup.go:311-349` 逐块读取，检查密文长度和 SHA-256，执行 AES-GCM 解密，并累计明文字节数和 SHA-256。
- `Restore` 在 `backup.go:371-413` 先验证 manifest MAC，再执行 `VerifyAuditChain`，随后逐块检查密文哈希、GCM、明文长度和明文 SHA-256。
- `RestoreToFile` 在 `backup.go:416-449` 使用临时文件，`Restore` 成功后才 rename 到目标路径。
- 无助记词的 `Verify` 只做对象和密文层检查，这是 CLI 合约明确允许的模式，不是一次明文恢复演练。

直接向任意 `io.Writer` 调用 `Restore` 仍是流式接口，后续块失败时可能已有前缀写入。CLI 的文件恢复路径通过临时文件保持目标文件原子替换。

### 删除关键断言的测试实验

在 detached 临时 worktree 中运行：

```text
git worktree add --detach /tmp/yunshu-assert HEAD
cd /tmp/yunshu-assert/internal && go test ./backup -run TestBackupRoundtripNoPlaintextNewDeviceTamperAndAudit -count=1 -v
PASS
ROUNDTRIP_OK backup_id=... bytes=...; NO_PLAINTEXT_OK; NEWDEVICE_OK; TAMPER_REJECTED; AUDIT_CHAIN_OK
```

分别删除以下断言后，测试仍然通过：

- `bytes.Equal(restored.Bytes(), plain)` 的恢复内容断言
- 扫描对象内容的无明文断言
- 篡改后 `Verify` 必须报错的断言

无明文版本需保留 `_ = body` 才能隔离“删除断言”本身，避免局部变量未使用导致编译失败。实验说明这些断言各自负责的性质不会被其他断言替代，删除后测试会绿但对应性质不再受测。它们不是会自动证明自身存在的元测试，后续应保留独立断言或增加针对性测试。

## manifest MAC 复核

- **跨用途复用**：`Create` 在 `backup.go:167` 直接把 Argon2id 派生的同一个 `key` 用于分块 AES-GCM 和 `manifestMAC`。`manifestMAC` 在 `backup.go:282-295` 使用该 key 做 HMAC-SHA256，没有 HKDF 或域分离。当前攻击没有从复用中得到可利用结果，属于密码学隔离不足的 P2，后续协议版本应使用独立的加密与 MAC 子密钥。
- **覆盖范围**：`manifestMAC` 复制完整 `Manifest`，只把 `ManifestMAC` 清空，再对 JSON 编码结果做 HMAC。因此覆盖 manifest 中的版本、ID、时间、类型、base ID、schema 版本、明文大小和摘要、chunk size、整个 `Chunks` 数组（包括块数、顺序、每个 chunk key 和密文哈希）、KDF 参数和 audit 字段。修改 `CreatedAt`、`SchemaVersion`、`PlaintextBytes`、`PlaintextSHA256`、`ChunkSize`、chunk `CipherSHA256`、KDF memory、`Audit.PrevHash` 或 `Audit.EventHash` 的实测结果均为 `backup manifest authentication failed bytes=0`。
- **比较方式**：`verifyManifestMAC` 在 `backup.go:297-308` 使用 `hmac.Equal`（`backup.go:305`），且 manifest 校验先拒绝非 64 字节的非空 MAC，所以进入比较的两个十六进制 MAC 长度一致，比较为常数时间。
- **结构性约束**：`validateManifest` 在 `backup.go:257-279` 还强制 audit 内部 ID/时间一致，并强制每个 chunk key 为当前 backup ID 下的预期序号路径。

## 分级与处理

### 已修复的 P0/P1

- P0 manifest 未认证。主线加入 `manifest_mac`，恢复和带助记词的 verify 先认证 manifest，阻止缩短、重排、换块引用、修改明文摘要和修改审计字段。
- P1 空备份恢复。GCM 截断判断改为小于 nonce 加 tag，空明文分块可以恢复。
- P1 恢复缺少审计链校验。`Restore` 在任何目标写入前执行 `VerifyAuditChain`。
- P1 manifest 路径和内部 ID 不一致。本 worktree 在 `readManifest` 增加 ID 比较，并补回归测试。
- 缺块错误定位。`readChunk` 错误包含 chunk index 和 object key，并补回归测试。

### P2

- 分块加密和 manifest HMAC 复用同一 Argon2id 派生 key，缺少域分离。
- manifest 精确暴露明文字节数、分块布局、时间、schema、 lineage 和可用于关联的摘要。现状符合“允许观察大小和时间”的基础威胁模型，但设计文档应明确这些额外元数据。
- `Restore(io.Writer)` 是流式输出，后续块失败时 writer 可能已收到前缀。文件恢复路径已经通过临时文件避免发布部分结果。
- 无助记词 `Verify` 不解密，只能证明对象和密文层完整。CLI 合约已有该语义，设计文档应避免把它写成完整恢复验证。
- 审计链的首个保留事件是 retention anchor，合法旧备份重放不会被 freshness gate 拒绝。运维记录需要保存恢复所选的 backup ID 和时间点。

## 对 `spec/backup-v1.md` 的修正建议

不修改该设计文档，本审计建议后续补充以下准确表述：

1. 明确 `manifest_mac` 的字段覆盖、带助记词的 `Verify`/`Restore` 认证顺序，以及无 MAC 旧 manifest 只能列出和做对象层检查，必须重新创建才能恢复。
2. 明确当前实现复用同一个派生 key 做 AES-GCM 和 HMAC，或在下一个 manifest 版本中改为域分离的子密钥。
3. 将 metadata 泄露写完整，包含精确 `PlaintextBytes`、chunk 数和尾块大小、schema/类型/base 关系、时间、摘要关联性、KDF 参数和审计元数据。
4. 将“认证失败不会写入目标”限定为 CLI/`RestoreToFile` 的最终目标文件不会被替换。底层 `Restore(io.Writer)` 可能在后续块失败前已经写出前缀。
5. 说明 `backup verify` 无助记词只做对象和密文校验，有助记词才做 manifest MAC、GCM 和明文摘要校验。恢复演练仍应以 `RestoreToFile` 和目标库完整性检查为准。
