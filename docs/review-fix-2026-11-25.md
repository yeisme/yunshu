# Yunshu Review and Fix 2026-11-25

## Review scope and result

本轮 review 覆盖 CLI 完整命令树、internal/app 查询与工作流边界，以及 web、app、MCP、server 的构建和测试入口。基线 `eb613c1` 的既有测试均通过，发现并修复两项跨命令数据完整性问题。

## P1

### P1-1 异常详情与确认错误地只查首页

- 问题：`findAnomaly` 固定使用 `PageSize: 500`，第 501 条及之后的异常会被误判为不存在，`anomaly show` 和 `anomaly confirm` 都受影响。
- 修复：沿 `NextCursor` 持续读取异常分页，直到命中目标或分页结束。查询仍复用 `App.QueryAnomalies` 的排序、过滤和游标校验。
- 文件：`cmd/yunshu/complete.go`
- 验证：`go test ./...`（`yunshu/cmd/yunshu` passed），并通过完整模块验收。

### P1-2 摊销预览缓存未绑定数据库

- 问题：进程级预览缓存只使用 `preview_hash`，同一 CLI 进程切换 `--db` 时可能把数据库 A 的预览提交到数据库 B。
- 修复：缓存键加入规范化数据库绝对路径，默认数据库路径也统一解析后再读写。跨数据库的同名 hash 现在互不命中。
- 文件：`cmd/yunshu/complete.go`
- 回归测试：`cmd/yunshu/complete_regression_test.go` 覆盖数据库隔离键。
- 验证：`go test ./...`（`yunshu/cmd/yunshu` passed）。

## P2

未发现需要在本轮修改的可复现 P2 缺陷。已有错误映射、空结果和格式化路径继续由现有测试覆盖。

## 验证证据

以下命令均在本 worktree 执行并通过。

```text
web:   ok yunshu; ok yunshu/internal/syncclient/e2e; WEB_OK
app:   APP_OK
mcp:   ok yunshu/cmd/yunshu-mcp; MCP_OK
cli:   ok yunshu/cmd/yunshu; CLI_OK
server: ok yunshu/server/cmd/yunshud; ok yunshu/server/internal/auth; ok yunshu/server/internal/httpmw; ok yunshu/server/internal/store; ok yunshu/server/internal/sync; SERVER_OK
frontend: tsc --noEmit; FE_BUILD_OK
audits: ALL_8_ROUTES_PASS; LAYOUT_AUDIT_PASS; AUDITS_OK
git diff --check: passed
```

回归测试文件检查：`REGRESSION_TESTS_2`（`cmd/yunshu/complete_test.go` 与 `cmd/yunshu/complete_regression_test.go`）。

## 交付状态

文档、修复、回归测试和全模块验证已完成，提交 SHA 见最终提交记录。
