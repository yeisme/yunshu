# 云枢（yunshu）

[![CI](https://github.com/yeisme/yunshu/actions/workflows/ci.yml/badge.svg)](https://github.com/yeisme/yunshu/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

云枢是一个**纯本地优先的个人记账与财务工作台（Local-First Personal Finance & Ledger Workbench）**，面向高确定性与数据自主权设计：

- **纯本地核心账本**：Go 领域核心 + 纯 Go SQLite（`modernc.org/sqlite`，Schema v10），单机单库运行，采用 `int64` 整数最小币种单位（`minor`）、`Asia/Shanghai` 业务日切日与仅追加 SHA-256 审计链。
- **桌面与 Web 工作台**：React 19 + TypeScript + Vite + Tailwind CSS 前端界面，搭配 MyGo 桌面/Web 壳（`app/` 与 `web/`）。
- **原生自动化接口**：内置本地 CLI（`cmd/yunshu`）与 21 工具 MCP 服务器（`cmd/yunshu-mcp`），默认本机 stdio 通信，实行读（`R`）/ 草稿（`D`）/ 确认（`C`）三级权限隔离与一次性人工确认令牌。
- **可选端到端加密同步**：配套自托管同步服务端（`server/cmd/yunshud`），客户端使用 Argon2id + AES-256-GCM 进行零知识密钥封装与盲同步，服务端仅存储不透明密文。

## 仓库结构（Repository Architecture）

| 目录 | 职责 |
| --- | --- |
| `internal/` | Go 领域核心：SQLite 存储（Schema v10）、账本聚合、规划引擎、账单导入、加密备份、E2EE 同步客户端与共享桌面绑定层（`internal/desktop`） |
| `app/` | 原生桌面应用入口（MyGo 桌面壳与绑定） |
| `web/` | React 19 + TypeScript 前端源码、MyGo Web 壳以及 CDP 无头浏览器审计脚本（`web/tools/`） |
| `cmd/yunshu/` | 本地命令行工具（支持人类可读与 `--json` 输出、`--dry-run` 预演及 `--confirm` 提交） |
| `cmd/yunshu-mcp/` | MCP 服务器（21 个工具，覆盖账本、订阅、异常、摊销、投资、报表、审计、备份与冲突处置） |
| `server/` | 可选自托管端到端加密同步服务端（`server/cmd/yunshud` 与数据库迁移脚本） |
| `spec/` | 领域模型、金额/时区/聚合口径、Agent API、同步协议、备份与 UI 规格文档 |
| `tools/gate/` | 本地统一验证门禁（`run.sh`、8 项仓库契约检查、`pr-open.sh` / `pr-merge.sh` 与 Git hooks 配置） |

## 前置依赖（Prerequisites）

- **Go**：1.27+（各模块 `go.mod` 要求 `go 1.27.3`）
- **Bun**：1.4.5+（前端使用 `web/bun.lock` 管理依赖）
- **Node.js**：26+（用于门禁编排与 CDP 无头 Chrome 审计；完整门禁需本机安装 Google Chrome / Chromium）

## 快速开始（Quickstart）

### 1. 前端 Web 预览

```bash
cd web && bun install --frozen-lockfile && bun run dev:web
```

### 2. 桌面 / MyGo 构建与前端打包

```bash
cd web && bun run build:web
```

MyGo 桌面端运行、打包与绑定生成脚本（`bun run dev`、`bun run build`、`bun run generate`）定义于 `web/package.json`。

### 3. 运行完整验证门禁

```bash
./tools/gate/run.sh
```

完整门禁并行执行 6 个 Go 模块测试（`web`、`internal`、`app`、`cmd/yunshu`、`cmd/yunshu-mcp`、`server`）、前端 `typecheck` / `test` / `build:web`、5 项无头 Chrome CDP 审计与 8 项仓库契约检查。

### 4. 单独运行 Go 测试示例

```bash
cd internal && go test -race ./...
```

## 文档与规范（Documentation & Specs）

- [文档总纲](docs/README.md)
- [Agent API 与 CLI / MCP 规范](spec/agent-api.md)
- [验证门禁说明](tools/gate/README.md)
- [贡献指南](CONTRIBUTING.md)
- [安全模型与漏洞披露](SECURITY.md)

## 开源许可（License）

本项目采用 [MIT License](LICENSE) 开源许可。
