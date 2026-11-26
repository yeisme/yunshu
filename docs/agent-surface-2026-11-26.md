# Agent surface update 2026-11-26

云枢 Agent API 新增了五个 MCP 工具。

| 工具 | 级别 | 作用 |
|---|---|---|
| `yunshu.backup.list` | R | 列出加密备份 manifest |
| `yunshu.backup.verify` | R | 校验密文，带 mnemonic 时校验明文摘要 |
| `yunshu.backup.create` | D | 从本地 SQLite 快照创建加密备份 |
| `yunshu.conflicts.list` | R | 查看同步冲突及字段级三方值 |
| `yunshu.conflicts.accept` | C | 人工复核后接受冲突记录 |

`backup.create` 是 D 级，因为它会写入对象存储并创建新的远端备份对象。请求必须携带 `idempotency_key`，同一 key 的重试返回原 manifest。`conflicts.accept` 是 C 级，因为它会改变冲突记录状态。工具要求一次性 `confirmation_token` 和 `expected_revision`，服务端同时校验目标、版本、有效期和消费状态。

CLI 增加了 `yunshu conflicts list` 和 `yunshu conflicts accept <conflict-id> --confirm <token> --expected-revision <revision>`。备份 CLI 继续提供 `backup create|list|verify|restore`，restore 需要显式 `--yes`。

`backup.restore` 没有做成 MCP 工具。它会把本地数据库整体替换，属于不可由远程 Agent 自动触发的高风险操作，因此保留在本机 CLI 并要求人工确认。

`cmd/yunshu-mcp/spec_sync_test.go` 解析 spec 的 MCP 工具表，逐项核对代码注册名与 R/D/C 权限，并明确拒绝 `backup.restore` 出现在 MCP 注册表。`cmd/yunshu/spec_sync_test.go` 解析 spec 第 4 节命令树，与 CLI 帮助中的命令组逐项对账，真实差异会使测试失败。

验证结果如下。

- `cd cmd/yunshu-mcp && go build ./... && go test ./...` 输出 `ok   yunshu/cmd/yunshu-mcp`
- `cd cmd/yunshu && go build ./... && go test ./...` 输出 `ok   yunshu/cmd/yunshu`
- 真实 stdio JSON-RPC `initialize` 与 `tools/list` 输出包含全部五个新增工具，工具总数为 `MCP_TOOLS=21`
- `/tmp/chk-agentapi.sh` 输出 `AGENT_SURFACE_OK`
- `/tmp/chk-mcp-roundtrip.sh` 输出 `MCP_TOOLS=21` 与 `MCP_ROUNDTRIP_OK`
- internal 验证输出 `INTERNAL_OK`
- server 验证输出 `SERVER_OK`
- 幂等键检查输出 `IDEMPOTENCY_PRESENT`

当前分支相对 `main` 已包含此前任务的 `internal/`、`server/`、`web/` 与 `design/` 历史改动，所以机械 scope 命令会报告 `SCOPE_LEAK`。本次提交没有修改这些目录，新增与修改文件均在 `cmd/`、`spec/` 和 `docs/`。
