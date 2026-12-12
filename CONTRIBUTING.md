# 贡献指南（Contributing）

感谢关注云枢（yunshu）。为保证账本数据口径、跨平台稳定性与前端视觉一致性，请按以下流程与规范参与贡献。

## 开发环境准备（Development Setup）

1. **安装前置工具**：
   - Go 1.27+
   - Bun 1.4.5+
   - Node.js 26+
   - Google Chrome 或 Chromium（运行本地 CDP 无头审计需要；自定义浏览器路径可设置 `CHROME_BIN`）
2. **安装前端依赖**：
   ```bash
   cd web && bun install --frozen-lockfile
   ```
3. **启用仓库 Git Hooks**：
   ```bash
   git config core.hooksPath .githooks
   ```
   也可运行 `bash tools/gate/setup-hooks.sh` 完成配置（linked worktree 共享同一配置）：
   - `pre-commit`：拒绝构建产物（`web/build/`、`web/dist/`、`web/dist-pages/`）、本地编译二进制（`server/yunshud*`、`cmd/yunshu/yunshu*`、`cmd/yunshu-mcp/yunshu-mcp*`）、本地账本与归档（`*.db*`、`*.sqlite*`、`*.ysarchive.zip`）、超过 5 MB 的暂存文件、凭据文件（`.env*` 除 `.env.example`、`*.pem`、`*.key`、`id_rsa`、`id_ed25519`、`*.p12`、`*.pfx`）及未执行 `gofmt` 的 Go 源码，并运行 `./tools/gate/run.sh --fast`。
   - `pre-push`：向 `main` 推送时在当前工作树自动运行完整门禁。

## 分支与隔离 Worktree 工作流（Workflow & Isolated Worktree Conventions）

- **从 `main` 拉取任务分支**：禁止在 `main` 上直接提交，建议在隔离的 Git worktree 中使用独立分支（如 `wt/<slug>`）进行开发。
- **严格限定写域**：每次任务仅修改与当前任务直接相关的文件（allowed-file scoping），不要顺带改动无关源码或配置。
- **本地门禁验证**：
  - 快速自检：`./tools/gate/run.sh --fast`（5 个核心 Go 模块 `gofmt + vet` + 前端 `typecheck` + 9 项契约检查）或 `--only go,contracts`。
  - 完整门禁：`./tools/gate/run.sh`（覆盖 5 个核心 Go 模块含 `server`、前端构建与测试、4 项浅色 CDP 审计、9 项契约检查；附加 `--dark` 或 `--both-themes` 可并行跑暗色/双主题 CDP 审计）。
- **开具 PR 凭证与提交 PR**：
  使用门禁脚本记录改动范围与完整门禁结果：
  ```bash
  ./tools/gate/pr-open.sh <task-id> --allowed "path/a,path/b" --local
  ```
  去掉 `--local` 可在本地条件就绪时推送分支并创建 PR。
- **CI 合并条件**：Pull Request 必须通过 GitHub Actions 的 `gate` 汇总检查（要求 `go`、`fe`（含 GitHub Pages Showcase 校验）、`audits`（亮+暗双主题）、`contracts`、`windows-go` 与 `docker-smoke` 全部成功）。

## 代码规范与仓库契约（Code Conventions）

仓库门禁（`tools/gate/contracts/`）会自动拦截以下硬性约束的违例：

1. **整数最小币种单位**：
   - 所有金额存储与计算一律使用 `int64` 整数 `minor`（例如分），禁止使用浮点数表示或计算金额（由 `money` 契约守卫）。
2. **显式时钟与固定业务时区**：
   - 测试与业务服务应注入显式时钟，不要隐式读取墙钟；业务日统一锚定 `Asia/Shanghai`（`model.Shanghai`），禁止在业务与测试逻辑中使用 `time.Local`（由 `timezone` 契约守卫）。
3. **前端零硬编码十六进制颜色与工艺守卫**：
   - 前端源码（`web/src/`）中禁止出现任何 `#RGB`、`#RRGGBB`、`#RGBA`、`#RRGGBBAA` 字面量；所有颜色 Token 统一定义于 `web/src/style.css`，组件内通过语义 CSS 变量或 Tailwind 语义类引用（由 `hex` 契约守卫）。
   - 同时由 `frontend-craft` 契约在提交前静态拦截裸 `outline-none`、转圈加载器（`animate-spin` / `Loader2`）、`dangerouslySetInnerHTML`、弹层硬编码 `max-w-*` 以及已下线的「一句话记账/快记」前端 UI 回归。
4. **账目不可物理删除**：
   - 已确认账目记录禁止执行物理 `DELETE`，纠错必须通过追加冲正条目实现（由 `ledger-delete` 契约守卫）。
5. **跨平台（CRLF 安全）Go 测试**：
   - CI 会在 Linux 与 Windows 环境运行全量 5 个核心 Go 模块（`web`、`internal`、`cmd/yunshu`、`cmd/yunshu-mcp`、`server`）的 `gofmt + build + vet + test`（全程 `CGO_ENABLED=0`）。编写 Go 测试时请确保路径拼接、换行符比较（兼容 `\r\n` 与 `\n`）与临时文件行为在 macOS / Linux / Windows 下均一致可靠。
