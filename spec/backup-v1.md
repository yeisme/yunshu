# 云枢对象存储备份规范 v1

状态为可执行的 v1 设计。备份数据在客户端完成加密，服务端对象存储只接触密文、大小、哈希和不含账目内容的清单。

## 1. 威胁模型

备份服务、S3/COS/OSS/MinIO 管理员和获得对象读取权限的攻击者均视为不可信。他们可以读取、复制、删除、重排或替换对象，也可以观察对象大小和时间。助记词不上传对象存储，也不写入 manifest。丢失助记词意味着无法解密，服务端不能代为恢复。端点、bucket 和对象 key 由操作者配置，备份目录权限默认 0700。

## 2. 加密边界

源 SQLite 先由 `internal/store` 生成一致性快照，再按 1 MiB 分块。每个分块使用 AES-256-GCM 独立随机 nonce，密钥由助记词与 16 字节随机 salt 经 Argon2id 派生。AAD 绑定 backup ID、分块序号、备份类型和 base ID。manifest 只保存 KDF 参数、密文哈希、大小、审计字段和由助记词派生密钥计算的 `manifest_mac`。恢复先认证 manifest，再逐块认证并校验明文 SHA-256，认证失败不会写入目标。

## 3. 助记词恢复

`GenerateMnemonic` 生成 12 个英文词，`NormalizeMnemonic` 折叠大小写和空白。设备只需拿到助记词、对象存储地址和 backup ID 即可恢复，KDF salt 随 manifest 保存。实现不会持久化助记词或派生密钥。操作者应把助记词单独保存于密码管理器或离线恢复记录，并在换机演练中验证。

## 4. 全量增量

`kind=full` 是独立可恢复快照。`kind=incremental` 必须带 `base_id`，仍使用完整明文快照输入和独立加密分块，因此 v1 的恢复不依赖 base 对象，后续可在相同 manifest 结构上加入变化分块。全量和增量共享 SHA-256、审计链和保留策略。删除 base 不会使增量无法读取。

## 5. 对象布局

对象 key 使用以下布局，manifest 最后发布作为完成标记。

```text
backups/<backup_id>/manifest.json
backups/<backup_id>/chunks/000000.bin
backups/<backup_id>/chunks/000001.bin
```

manifest 的 `chunks` 按 index 排序，记录 key、密文字节数和密文 SHA-256。LocalObjectStore 将 key 映射到私有目录并拒绝 `..` 路径。S3ObjectStore 支持 path-style 和 virtual-hosted-style URL，可连接 AWS S3、MinIO、COS、OSS 等 S3 兼容网关。

## 6. 完整性

验证分为四层。带助记词时先检查 manifest 的 `manifest_mac`，对象读取后检查 manifest 声明的密文大小和 SHA-256，AES-GCM 检查 nonce、AAD 和认证标签，恢复结束检查明文字节数和 SHA-256。manifest 的 `audit.event_hash` 是审计记录的 SHA-256，`prev_hash` 指向前一份备份事件。`VerifyAuditChain` 按创建时间重建链，缺失、篡改和重排均失败，恢复流程也会执行这一步。

## 7. 保留回收

Manager 默认保留最近 10 份 manifest，`Retention` 可调大或调小但必须至少为 1。轮换只删除完整备份目录中的 chunks 和 manifest，不删除未发布对象，也不跨 bucket 目录误删。清理失败会返回已发布 backup ID，操作者可重试清理。v1 不自动调度跨区域复制。

## 8. 成本

成本主要由密文存储字节、PUT/GET/LIST/DELETE 请求、跨区域流量和 Argon2id 本地 CPU/内存组成。1 MiB 分块限制了单次重试和内存峰值，但会增加对象数量。建议按账户设置保留数、按月评估对象数和请求量，使用 S3 生命周期规则做更长周期归档。服务端不能通过压缩或去重看到明文。

## 9. 恢复演练

五类自动测试覆盖密文往返恢复、产物无明文、换机派生、篡改检测和审计链校验。生产演练应先 `backup verify`，再恢复到新数据库路径并执行 SQLite `PRAGMA integrity_check` 与账本抽样对账，最后记录演练时间、backup ID、RPO 和 RTO。验证失败时不替换已有数据库。

## 10. 厂商抽象

`ObjectStore` 只要求 Put、Get、List、Delete。`LocalObjectStore` 用于开发、离线介质和测试，提供原子临时文件发布。`S3ObjectStore` 使用 HTTP API、分页无状态的 list-type=2 查询和可选 AWS SigV4，凭据只来自进程配置，不进入 manifest。COS、OSS、MinIO 可通过 endpoint、bucket、region、path-style 和凭据配置接入，厂商差异被收敛在适配器中。

## CLI 合约

CLI 提供四个备份子命令。

```text
yunshu backup create  --db <sqlite> --dir <object-root> --mnemonic <phrase> [--kind full|incremental] [--base-id <id>]
yunshu backup list    --dir <object-root>
yunshu backup verify  --dir <object-root> --id <backup-id> [--mnemonic <phrase>]
yunshu backup restore --db <target> --dir <object-root> --id <backup-id> --mnemonic <phrase>
```

`verify` 不提供助记词时仍能检查对象和密文哈希，提供助记词时额外检查明文摘要。`restore` 先完成全量校验，再以 0600 权限原子写入目标路径。命令支持顶层 `restore`、`verify` 和 `backups` 别名以便脚本迁移。
