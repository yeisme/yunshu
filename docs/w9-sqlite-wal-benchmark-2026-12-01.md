# W9：SQLite DELETE 与 WAL + synchronous=FULL 的 5 万行读写对比（2026-12-01）

- **依据**：`docs/architecture-product-roadmap-claude-2026-11-29.md §3.3`（“先测量，再切换”）；承接 `docs/w4-sqlite-v7-2026-11-29.md §7` 的 WAL 初测。
- **基线**：`main` @ `4a232a5`，分支 `wt/w9-wal-bench`。**未改任何生产代码**；`OpenStore` 仍是 DELETE 模式。
- **新增**：`internal/store/wal_bench_test.go`（`BenchmarkStoreJournalModeCompare`、`TestWALCheckpointAndRestoreSidecarCheck`），复用 `store_bench_test.go` 的 5 万行夹具与辅助函数。
- **结论一句话**：**建议切换到 `journal_mode=WAL` + `synchronous=FULL`**。长读与提交并发时，提交 p50 从 135–560 ms 降到 0.6–3 ms；空闲提交没有可测差异；代价是需要补齐 §4 的四项配套（checkpoint、`RestoreTo` 评审、恢复后重新启用 WAL、本地文件系统限定）。

## 1. 环境与方法

| 项         | 值                                                                                                                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 硬件       | Apple M4，10 核，16 GiB，macOS 26.6.2                                                                                                                                                                                   |
| 工具链     | go1.27.4 darwin/arm64，`modernc.org/sqlite v1.62.0`（纯 Go，`CGO_ENABLED=0`）                                                                                                                                           |
| 夹具       | `buildBenchFixture`：5 万条账目（70% confirmed）+ 5 万条审计事件 + 约 40 个分类；每个子用例用 `VACUUM INTO` 复制一份独立文件，WAL 用例再对文件执行 `PRAGMA journal_mode=WAL`（持久写在库头）                            |
| 连接       | `store.OpenMaintenance`：与生产 `OpenStore` 同一组 DSN 参数（`foreign_keys(1)`、`busy_timeout(5000)`、`_txlock=immediate`、`MaxOpenConns(1)`），不迁移                                                                  |
| 持久化等级 | 每个子用例开始前断言 `PRAGMA synchronous = 2`（FULL），DELETE 与 WAL 两种模式相同；WAL **没有**降到 NORMAL                                                                                                              |
| 读         | `Store.Dataset(asOf)`：一次只读事务读取全部账目、来源、账户（约 130–165 ms）                                                                                                                                            |
| 写         | `App.RecordEntry`（一次提交含账目、元数据、审计、变更日志），每轮 40 次，间隔 5 ms                                                                                                                                      |
| 并发       | `concurrent/rN`：写者一个独立句柄；`N` 个读者各自独立句柄，**连续不间断**地循环 `Dataset`（长读事务），模拟桌面 + MCP 与 CLI 写入共享同一个库文件                                                                       |
| 指标       | `write-{p50,p95,p99,max}-ms`、`write-busy`（`busy_timeout` 用尽的 `YUNSHU_STORAGE_BUSY` 次数）、`dataset-{p50,p95}-ms` / `dataset-busy` / `dataset-samples`、`wal-bytes`（用例结束时 `-wal` 文件大小，checkpoint 之前） |

命令（任务指定）：

```bash
(cd internal && go test ./store -run '^$' -bench '^BenchmarkStoreJournalModeCompare$' -benchtime=3x -count=1 -v)
```

每个用例 3 次迭代 × 40 次提交 = 每行 120 个提交样本。`write-busy` 和 `dataset-busy` 在所有用例里都是 0（见 §3）。

## 2. 实测数据

### 2.1 主结果（上面命令的一次完整运行，`ok yunshu/internal/store 40.627s`）

时间单位 ms；`ns/op` 是每次迭代（40 次提交 + 间隔）的总耗时。

| 用例                        | 模式     |  提交 p50 | 提交 p95 | 提交 p99 | 提交 max |           读 p50 |   读 p95 | 读样本数 | busy（写 / 读） | `-wal` 大小 |
| --------------------------- | -------- | --------: | -------: | -------: | -------: | ---------------: | -------: | -------: | --------------- | ----------: |
| `dataset-read`（读单独）    | DELETE   |         — |        — |        — |        — | 151.4（`ns/op`） |        — |        — | —               |           — |
| `dataset-read`（读单独）    | WAL+FULL |         — |        — |        — |        — | 128.5（`ns/op`） |        — |        — | —               |           — |
| `write-commit`（写单独）    | DELETE   |      1.67 |     4.89 |    22.04 |    31.01 |                — |        — |        — | 0 / —           |           0 |
| `write-commit`（写单独）    | WAL+FULL |      1.56 |     3.49 |     4.46 |     6.30 |                — |        — |        — | 0 / —           |     4.1 MiB |
| `concurrent/r1`（1 个长读） | DELETE   | **134.8** |    183.4 |    192.1 |    366.9 |            141.1 |    167.7 |      102 | 0 / 0           |           0 |
| `concurrent/r1`（1 个长读） | WAL+FULL |  **0.59** |     1.64 |     2.44 |     4.74 |            134.6 |    149.7 |        7 | 0 / 0           |     9.1 MiB |
| `concurrent/r2`（2 个长读） | DELETE   | **134.7** |    186.6 |    191.8 |    197.3 |            149.5 | **1186** |      118 | 0 / 0           |           0 |
| `concurrent/r2`（2 个长读） | WAL+FULL |  **0.76** |     2.97 |     4.47 |     6.34 |            159.7 |    221.5 |       12 | 0 / 0           |    10.5 MiB |

迭代总耗时（`ns/op`）：`concurrent/r1` DELETE 4.99 s，WAL 0.32 s；`concurrent/r2` DELETE 4.99 s，WAL 0.33 s。

### 2.2 重复性：`-count=3`（同一命令加 `-count=3`，`ok yunshu/internal/store 157.254s`）

这一轮运行时同一台机器上还有其他 swarm 工作进程在编译和跑测试，绝对值比 §2.1 慢，**只看量级与方向**。三次运行的范围（最小–最大）：

| 用例            | 模式     |  提交 p50 |  提交 p95 |   提交 max |             读 p50 |   读 p95 |
| --------------- | -------- | --------: | --------: | ---------: | -----------------: | -------: |
| `dataset-read`  | DELETE   |         — |         — |          — | 292–323（`ns/op`） |        — |
| `dataset-read`  | WAL+FULL |         — |         — |          — | 146–168（`ns/op`） |        — |
| `write-commit`  | DELETE   | 1.97–3.49 | 3.75–5.78 | 6.46–17.36 |                  — |        — |
| `write-commit`  | WAL+FULL | 1.37–2.07 | 3.05–4.02 | 5.44–10.78 |                  — |        — |
| `concurrent/r1` | DELETE   |   186–343 |   338–561 |    441–660 |            214–415 |  317–624 |
| `concurrent/r1` | WAL+FULL | 0.57–0.63 | 1.60–2.21 |  2.55–3.21 |            131–133 |  134–164 |
| `concurrent/r2` | DELETE   |   136–186 |   237–340 |    343–347 |            198–228 | 827–1409 |
| `concurrent/r2` | WAL+FULL | 1.09–1.39 | 2.25–3.19 | 4.84–13.67 |            236–292 |  259–315 |

所有 6 个 `concurrent` 运行里 `write-busy = 0`、`dataset-busy = 0`。

### 2.3 读法

1. **长读与提交并发时差两个数量级**。DELETE 模式下写者要等读事务释放共享锁：提交 p50 约等于一次完整 `Dataset` 读（~135 ms），最慢 660 ms。WAL 模式读写互不阻塞：p50 0.57–1.4 ms，max ≤ 13.7 ms。
2. **空闲提交没有可测差异**。`write-commit` 在两种模式下 p50 都是 1.4–3.5 ms，各自的运行间波动大于模式间差异。W4 文档里“WAL 空闲提交快一倍”（1.57 vs 3.06 ms）在本次复测里没有稳定复现，不应当作切换理由。
3. **读本身不会因 WAL 变快**。单独读 129–168 ms，DELETE 151–323 ms（噪声很大），量级相同；WAL 的收益在于不被写者挡住。DELETE 下两个连续读者时，读 p95 达到 0.8–1.4 s（读者被写者的待决锁饿住），WAL 下 p95 为 0.22–0.32 s。
4. **读样本数不能横向比较**：WAL 下 40 次提交 0.3 s 就做完，读者只来得及读 7–12 次；DELETE 下每轮要 5 s，读者读了 100 多次。
5. **本次基准中没有出现 `YUNSHU_STORAGE_BUSY`**。读者只做 ~140 ms 的 `Dataset`，远小于 `busy_timeout(5000)`，所以代价全部体现为延迟，而不是错误。W4 的基准里 `ListCategories` 读者在 DELETE 下出现了 5 s 超时的忙错误（`docs/w4-sqlite-v7-2026-11-29.md §7`），那是更重的读负载；两者并不矛盾。
6. **WAL 文件在连续读者下不会被回收**：读者连续持有读快照时自动 checkpoint 无法推进，`-wal` 在 120 个提交（3 次迭代 × 40 次，2 个连续读者）后涨到约 19.9 MB（`-count=3` 三次均为 19.8–19.9 MB，约 165 KB / 提交；无读者的 `write-commit` 约 35 KB / 提交，大 4–5 倍）。生产里读者是短事务，不会长期不间断；但这正是 §4 需要显式 `wal_checkpoint(TRUNCATE)` 的原因。

## 3. 单元测试 `TestWALCheckpointAndRestoreSidecarCheck`

普通 `go test` 约 0.2–0.3 s（实测 0.21 / 0.28 / 0.25 s），`-race` 下 1.16 s。它在一个很小的库上固定下面几个事实：

| #   | 断言                                                                                          | 实测                                                                                                                                                                                                                                                                                                       |
| --- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 生产默认：`journal_mode=delete`、`synchronous=2`                                              | 通过                                                                                                                                                                                                                                                                                                       |
| 2   | 另一个原始句柄执行 `PRAGMA journal_mode=WAL` 后，Store 句柄在**下一次读之后**看到 `wal` / `2` | 通过。注意：`PRAGMA journal_mode` 在不加锁时由 pager 回答，长期持有的句柄读之前仍报 `delete`（首次运行因此失败，已写进测试注释）                                                                                                                                                                           |
| 3   | 5 次提交后 `-wal` 非空、`-shm` 存在                                                           | 通过                                                                                                                                                                                                                                                                                                       |
| 4   | `PRAGMA wal_checkpoint(TRUNCATE)` 清空 WAL，账目数仍为 5                                      | **第一次调用返回 `busy=1 log=189 checkpointed=189`**（帧都已写回，但无法重置日志；`busy_timeout(5000)` 时会阻塞整 5 s）。**紧接着重试返回 `0/0/0`，`-wal` 为 0 字节**。（临时实验，不在提交的测试里：先关闭 Store 句柄再 checkpoint，第一次就成功。）所以调用方必须检查 busy 标志，`err == nil` 不等于成功 |
| 5   | 有 2 次提交仍在 WAL 里时 `Store.Backup`（`VACUUM INTO`）包含这 2 条                           | 通过：备份含 7 条，且 `store.Verify` 通过                                                                                                                                                                                                                                                                  |
| 6   | 活的 WAL 库（`-wal` 非空、另有句柄打开）上 `Store.Restore(备份)`                              | **成功**，账目数 10 → 7，日志模式保持 `wal`，`<库>.pre-restore` 里生成了回滚快照                                                                                                                                                                                                                           |
| 7   | `RestoreTo(不存在的库, 备份)` 且旁边有残留 `-wal` / `-shm` / `-journal`                       | **均被拒绝**：`existing sidecar <path>-wal`（`-shm`、`-journal` 同样），且没有创建目标库                                                                                                                                                                                                                   |
| 8   | `RestoreTo(不存在的库, 备份)` 且无 sidecar                                                    | 成功，账目数 7；**新建出来的库日志模式是 `delete`**（备份是 `VACUUM INTO` 的产物，不带 WAL 标志）                                                                                                                                                                                                          |

## 4. `RestoreTo` 与 sidecar 评审（roadmap §3.3 第 4 项）

路线图写的是 `restore.go:77`，当前代码已移到 `internal/store/restore.go:63`（调用点）与 `:164`（`checkNoSidecars`）。结论：

1. **`checkNoSidecars` 应当保留，不需要为 WAL 放宽。** 它只在目标库文件**不存在**时才运行（`RestoreTo` 先 `Lstat(path)`，已存在则走 `OpenMaintenance` + `Restore`，由 SQLite 自己做 WAL 恢复，测试 #6 已验证）。正常关闭的 WAL 库没有 sidecar（最后一个连接关闭会 checkpoint 并删除）；崩溃后 `-wal` 与主库同时存在，也不会触发这个检查。能触发它的只有“主库没了、孤儿 `-wal` 还在”：此时拒绝是对的，因为 WAL 靠自身 salt 与校验和判断帧是否有效，不记录属于哪个主库，把孤儿 WAL 套到刚恢复的库上有被回放的风险。
2. **恢复到新路径得到的是 DELETE 模式库**（测试 #8）。切到 WAL 后，`OpenStore` 必须在每次打开时重新启用 WAL（`PRAGMA journal_mode=WAL` 对已是 WAL 的库是无操作），不能只在首次迁移时做一次。
3. **`Store.Restore` 对 WAL 库已经可用**（测试 #6）：`installSnapshot` 用 SQLite 备份 API 写回，日志模式保持 `wal`，回滚快照 `.pre-restore` 仍由 `VACUUM INTO` 生成，天然包含未 checkpoint 的帧。
4. **备份路径已经对 WAL 安全**：`Store.backup` 用 `VACUUM INTO`（测试 #5）。仍然不能直接 `cp` 活库文件（现有 `docs/backup-restore-2026-11-22.md` 已写明）。

## 5. 建议

**切换到 `journal_mode=WAL` + `synchronous=FULL`**。理由：数据显示桌面 / CLI / MCP 并发时提交延迟下降两个数量级，且持久化等级不降（账本不接受断电丢最后一笔事务，保持 FULL）。条件（实现时一并交付，由后续任务做，不在本任务范围）：

1. **启用点**：`OpenStore` 的 DSN 加 `_pragma=journal_mode(WAL)&_pragma=synchronous(2)`，显式写出 FULL（实测默认值就是 2，但不要依赖默认）。`OpenMaintenance` 不改变日志模式（它是“不升级不创建”的维护入口），在 DELETE / WAL 两种库上都能工作。
2. **checkpoint**：在备份前、`Restore` 前和 `Close` 时，**在 Store 自己的连接上**（持 `s.mu`）执行 `PRAGMA wal_checkpoint(TRUNCATE)`，检查返回的 busy 标志，忙则短重试并最终放弃而不是阻塞 5 s；测试 #4 表明从第二个句柄发起会遇到第一次 busy。
3. **sidecar**：保留 `checkNoSidecars`（§4.1）；`docs/backup-restore-2026-11-22.md` 补一句“WAL 库旁有 `-wal` / `-shm` 是正常的，恢复到新路径前必须确认它们属于同一个已不存在的库”。
4. **文件系统**：WAL 依赖共享内存，不适用于网络文件系统。数据目录是 macOS / Windows 的本地用户目录，满足；若将来允许把库放到网络盘，需要回退到 DELETE。
5. **回滚方案**：`PRAGMA journal_mode=DELETE` 可在所有连接关闭后随时切回，库文件格式不变（schema 版本不受影响）。

## 6. 验证

| 命令                                                                                                               | 结果                                      |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| `(cd internal && go test ./store -run '^$' -bench '^BenchmarkStoreJournalModeCompare$' -benchtime=3x -count=1 -v)` | PASS，`ok yunshu/internal/store 40.627s`  |
| 同上加 `-count=3`                                                                                                  | PASS，`ok yunshu/internal/store 157.254s` |
| `(cd internal && go test -race ./store -run TestWALCheckpointAndRestoreSidecarCheck -v)`                           | PASS（1.16 s）                            |
| `(cd internal && go test ./store -run TestWALCheckpointAndRestoreSidecarCheck -v -count=1)`                        | PASS（0.21 / 0.28 / 0.25 s）              |
| `(cd internal && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go test -c -o /dev/null ./store)`                         | exit 0                                    |
| `gofmt -l internal/store`、`go vet ./store`                                                                        | 无输出                                    |

基准用例互不共享文件：每个叶子用例用自己的 `b.TempDir()`，所以 `-count>1` 也安全（首版用共享目录，`-count=3` 时 `VACUUM INTO` 报 `output file already exists`，已修正）。
