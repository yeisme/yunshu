# 云枢 SQLite 备份、校验与恢复（2026-11-22）

本工具不会打开默认用户路径，也不会主动升级 schema。`DB` 必须是操作者核实过的数据库绝对路径。Web 与 native 共用 `mygo.PathUserData/Yunshu` 应用目录下的 `yunshu.db`（以实际 MyGo 路径配置为准）。备份含真实账目和原始证据，请将目录设为仅操作者可访问；如需异地保护，用加密存储。

## 三条命令

从仓库的 `internal/` 目录运行。用实际路径设置 `DB`、`BACKUP_DIR` 和 `SNAPSHOT`；`SNAPSHOT` 是第一条命令 JSON 输出里的 `path`。

```sh
CGO_ENABLED=0 go run ./store/cmd/yunshu-backup backup -db "$DB" -dir "$BACKUP_DIR" -keep 10
CGO_ENABLED=0 go run ./store/cmd/yunshu-backup verify -backup "$SNAPSHOT"
CGO_ENABLED=0 go run ./store/cmd/yunshu-backup restore -db "$DB" -backup "$SNAPSHOT"
```

**恢复前必须退出 Web、native、导入程序及其他数据库客户端，并暂停定时任务。** 如果目标库已损坏、无法为它生成 `.pre-restore`，不要覆盖它；把 `-db` 改为同目录下一个不存在的文件（且没有同名 WAL/SHM/journal），先恢复到新路径。校验失败不会替换当前库；对已存在库使用 SQLite 事务式替换，不用 `rename` 把打开的连接留在旧 inode 上。恢复 v1/v2/v3 后，先在兼容版本中核对，再决定是否启动会自动升级的新版程序。

## 文件与保留策略

- `VACUUM INTO` 从 SQLite 读取一致视图，包含已提交、尚未 checkpoint 的 WAL 数据。不要 `cp` 正在使用的数据库文件，即使同时拷贝 `-wal` 也不是同一时点。
- 备份名如 `yunshu-v4-20261122T201500.db`，时间使用 UTC，同秒冲突加序号。相邻的 `.db.json` 是完成标记，含文件名、schema 版本、创建时间、SHA-256、字节数、应用版本和逐表行数；有审计数据时附链头哈希，迁移快照另附来源/目标版本与开始时间。必须作为一对保存。工具需要支持硬链接和文件/目录同步的本地文件系统；工具生成后再将成对快照转存到异地。
- 每个目录默认按创建时间保留最近 10 份，手动备份可用 `-keep N`，Go 调用可用 `SetBackupRetention(N)`。每个源库请单独使用一个目录。没有配套 manifest 的文件不参与轮换。
- 自动迁移快照存放在 `<数据库路径>.migration-backups/`。已存在的 v1、v2、v3 库分别在升级该步前备份；空库初始化不生成无数据备份。每一步独立事务，最后写 `schema_version`。任一步失败时回滚该步、保留该步前的快照并返回恢复命令。整轮升级成功后才轮换迁移快照，中途失败不会按数量删减。
- 替换前的快照存放在 `<数据库路径>.pre-restore/`，不参加自动轮换。若恢复后才发现选错时点，可以把这里的一对文件作为 `SNAPSHOT` 再执行恢复。确认回退不再需要后再清理。
- 应在批量导入、账目清理或规则批改、升级应用、跨设备搬库前手动备份；不应把“只有迁移时才备份”当作日常计划。

## 恢复演练与指标

1. 对近期备份执行 `verify`；保留输出、快照时间和开始计时。故意损坏一份**演练副本**，确认 `verify` 和 `restore` 均拒绝。
2. 在隔离目录和停止写入的前提下，将正常快照恢复到新路径，或用演练库验证 `.pre-restore` 可回退。工具先校验 manifest，再将快照复制到私有临时路径，校验精确字节数与 SHA-256，执行 `PRAGMA integrity_check`、`PRAGMA foreign_key_check`，最后对上 schema、逐表行数和已有审计链头才写目标。这里复制的是已经封存的快照，不是生产正在写的文件。
3. 对账：在恢复库确认 schema、已确认/待确认行数、代表性流水和聚合；核对审计链头与恢复点记录（若该 schema 有审计表）。记录故障前最后确认的条目与恢复后的差异。生产数据仍需使用实际账本和兼容应用独立演练；本任务未读写实际用户账本。
4. **RPO 目标 ≤ 24 小时**：需每天有经校验、在主机故障后仍可访问的备份，实际 RPO 取决于最近可恢复快照。**RTO 目标 ≤ 30 分钟**：从停写/开始恢复到校验、对账并恢复服务。工具不自动调度异地备份；临时库 smoke tests 不代表生产 RPO/RTO 已达标。
