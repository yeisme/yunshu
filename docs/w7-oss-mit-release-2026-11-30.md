# W7-1 · 开源 MIT 发布文档与 Dependabot 清理交付记录（2026-11-30）

- **Task ID**: `T-yunshu-w7-oss-mit`
- **分支**: `wt/oss-mit-release`
- **任务目标**: 完成云枢（yunshu）开源发布基础文件（MIT License、公开版 README、贡献指南、安全政策），移除未使用的陈旧锁文件 `web/pnpm-lock.yaml`（以消除 GitHub Dependabot alert #1 `minimatch`），并通过完整门禁与 `pr-open.sh --local` 交付。

## 1. 变更清单（仅限任务允许写域）

| 路径 | 变更类型 | 说明 |
| --- | --- | --- |
| `LICENSE` | 新增 | 标准 OSI MIT License 文本，版权归属 `Copyright (c) 2026 yeisme`。 |
| `README.md` | 重写 | 面向公开 GitHub 仓库的中文主页：补充 CI 与 MIT License 徽章、纯本地优先记账与财务工作台定位、Go 核心 + 纯 Go SQLite（`modernc.org/sqlite`，Schema v10）+ React 19 / TypeScript + MyGo 桌面/Web 壳 + CLI（`cmd/yunshu`）+ 21 工具 MCP 服务器（`cmd/yunshu-mcp`）+ 可选 E2EE 同步服务端（`server/cmd/yunshud`）说明、8 个核心目录架构表、前置依赖（Go 1.27+ / Bun 1.4.5+ / Node.js 26+）、快速开始命令及文档/规范链接。 |
| `CONTRIBUTING.md` | 新增 | 记录开发环境准备（Go / Bun / Node / Chrome、`git config core.hooksPath .githooks`）、隔离 worktree 分支与写域规范、`./tools/gate/run.sh` 与 `pr-open.sh --local` 门禁流程、CI `gate` 合并要求，以及核心代码契约（整数分金额、显式时钟与 `Asia/Shanghai`、组件零硬编码十六进制颜色、账目禁删、Windows 跨平台 CRLF 安全测试）。 |
| `SECURITY.md` | 新增 | 概述本地 SQLite + SHA-256 不可变审计链与备份校验、`yunshud` 客户端零知识 E2EE（Argon2id + `AES-256-GCM` + 平台钥匙串托管）、`yunshu-mcp` `R`/`D`/`C` 权限分级与一次性确认令牌机制，以及通过 GitHub Security Advisories 私密披露漏洞的流程。 |
| `web/pnpm-lock.yaml` | 删除 | 执行 `git rm web/pnpm-lock.yaml` 移除未使用锁文件（仓库实际使用 `web/bun.lock`），清理 GitHub Dependabot alert #1（`minimatch`）。 |
| `docs/w7-oss-mit-release-2026-11-30.md` | 新增 | 本交付文档，记录变更范围、隐私/锁文件核查及门禁验证结果。 |

## 2. 核查与门禁验证结果

### 2.1 锁文件使用核查

运行 `rg -n 'bun\.lock' .github/ tools/` 验证工作流与工具引用：
- `.github/workflows/ci.yml:68` 使用 `hashFiles('web/bun.lock')`
- `.github/workflows/package.yml:34` 使用 `hashFiles('web/bun.lock')`
- 仓库未引用 `web/pnpm-lock.yaml`，删除后无回归影响。

### 2.2 个人路径隐私自检

对 `LICENSE`、`README.md`、`CONTRIBUTING.md`、`SECURITY.md` 执行检查：

```bash
rg -n '/Users/|~/yunwan|~/workspace|yeshugen' LICENSE README.md CONTRIBUTING.md SECURITY.md
```

结果：无任何匹配项（`HYGIENE_OK`）。

### 2.3 完整门禁实测（`./tools/gate/run.sh`）

在清理 `web/pnpm-lock.yaml` 与写入 4 份开源文档后，运行完整本地门禁：

```text
[OK] fe (23516 ms) typecheck 通过，test 通过，build:web 通过
[OK] go (25601 ms) 6/6 模块 gofmt+build+vet+test 通过
[OK] audits (79335 ms) 5/5 CDP 审计通过
[OK] contracts (2696 ms) 8/8 契约通过
gate OK (104948 ms) · .gate/report.json
```

### 2.4 本地 PR 凭证生成

提交上述 6 个路径后执行：

```bash
./tools/gate/pr-open.sh T-yunshu-w7-oss-mit \
  --allowed "LICENSE,README.md,CONTRIBUTING.md,SECURITY.md,web/pnpm-lock.yaml,docs/w7-oss-mit-release-2026-11-30.md" \
  --local
```

用于复核完整门禁并生成 `.gate/pr.json`。
