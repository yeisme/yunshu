# Phase 2 交付记录：产品交互二次打磨与 CI/CD、门禁约束全面加固（2026-12-12）

## 1. 交付范围概览

本次变更基于 `main`（`799587e`）在独立任务分支 `feat/phase2-polish-and-cicd-hardening` 上实施，涵盖三个工作流：

### A. 产品体验与交互打磨
- **目标愿景 3D 卡组移动端手势滑切（`web/src/pages/Goals.tsx`、`web/src/style.css`）**
  - 修复此前 `< 640px` 隐藏 `.ys-deck-nav-btn` 后移动端无法直观切换目标的体验断层；
  - 升级为移动端 84% 宽卡 3D 露边横向轮播，接入 `PointerEvents` 跟手拖拽、首尾橡皮筋阻尼（`clampWithRubber`）、按单次翻页 `±1` 夹紧的惯性投射（`resolveGoalSwipeTarget`）与 `touch-action: pan-y`（不干扰纵向滚动），并标注 `data-mobile-scroll="goals-floating-stage"`；
  - 补充 `ArrowLeft` / `ArrowRight` / `Home` / `End` 键盘导航与 `GoalsFloatingStage.test.tsx` 单测。
- **暗色模式视觉对比度修复（`web/src/components/yunshu/goal/GoalVisionCover.tsx`）**
  - 修复视觉抽检发现的暗色模式对比度缺陷：为目标愿景封面右上角「更换画面 / 灵感图集」悬浮按钮显式声明 `dark:bg-card dark:hover:bg-accent`，避免 `Button variant="outline"` 的半透明 `dark:bg-input/30` 在浅色插画上导致白字难以辨识。
- **账户卡包栈键盘穿梭与微交互（`web/src/components/yunshu/balance/InteractiveCardWallet.tsx`）**
  - 新增 `ArrowUp` / `ArrowDown` / `Home` / `End` / `Escape` 键盘导航（`resolveNextWalletCardId`）、`aria-live="polite"` 状态播报、展开态顶部「收起」快捷按钮及 `InteractiveCardWallet.test.tsx` 单测。
- **遗留 v1 认证死代码清理**
  - 删除全仓零引用的 928 行 `web/src/components/yunshu/settings/AuthDialog.tsx`；
  - 移除 `web/src/main.tsx` 与 `web/src/App.test.tsx` 中已无消费方的 `<AuthProvider>` 外壳（保留底层 `auth-{crypto,vault,client}.ts` 及对应密码学单测）。

### B. CI/CD、Docker 与发布流水线修复加固
- **修复 `deploy/Dockerfile` 静默空构建 Bug + 新增 `.dockerignore`**
  - 修复原先 `bun run build || mkdir -p /src/web/dist` 在 Alpine 容器中误调 `mygo build` 必定失败并静默产出空 `/opt/yunshu/web/dist` 的严重缺陷，改为严格 `bun install --frozen-lockfile` + `bun run build:web && test -s /src/web/dist/index.html`；
  - 新增根目录 `.dockerignore` 阻断宿主机 `web/node_modules`、`.git`、本地数据库与二进制进入构建上下文。
- **`.github/workflows/ci.yml` 全面补强**
  - `go` 与 `windows-go` 矩阵补入 `server`（全量 5 核心模块：`web`、`internal`、`cmd/yunshu`、`cmd/yunshu-mcp`、`server`）及 `server/go.mod` / `server/go.sum` 缓存键；
  - Linux 与 Windows Go Job 均增加 `gofmt -l .` 强校验；
  - `fe` Job 补入 GitHub Pages Showcase 门禁（`bunx tsc -p showcase/tsconfig.json && bun run build:pages`）；
  - `audits` Job 暗色模式改为调用 `./tools/gate/run.sh --only audits --dark`（共享单 Go Preview Server + 4 审计并行）；
  - `contracts` Job 补全 `.github/workflows/pages.yml`、`deploy/docker-compose.yml` YAML 校验与 `.githooks/pre-{commit,push}` `bash -n` 校验；
  - 新增 `docker-smoke` 并发 Job 并纳入 `gate` 必过汇总。
- **`.github/workflows/pages.yml` 与 `.github/workflows/package.yml`**
  - `pages.yml` 与 `package-linux` 补齐 `~/.bun/install/cache` 缓存；
  - `package.yml` 新增 `verify-release-meta`（推 `v*` tag 时校验与 `web/mygo.config.ts` 的 `version` 一致）与 `package-yunshud`（`CGO_ENABLED=0` 跨平台产出 Linux amd64/arm64、macOS arm64/amd64、Windows amd64 与 `SHA256SUMS-yunshud.txt` 并合入统一 GitHub Release）。

### C. 门禁运行器、静态契约、Git Hooks 与移动端 CDP 审计加固
- **卫生防线**：`.gitignore` 补入 `server/yunshud`、`server/yunshud.exe`、`server/yunshu-hub-data/`、`web/dist-pages/`（并清除工作区残留的 31.6 MB 未追踪二进制 `server/yunshud`）；`.githooks/pre-commit` 升级拦截前端构建目录、本地二进制、`*.db*`/`*.sqlite*`/`*.ysarchive.zip` 及扩展凭据文件名。
- **门禁与 Go 契约**：`tools/gate/sections/go.mjs` 与 `tools/gate/contracts/go-source/main.go` 将 `server` 升格为核心必检模块（`timezone.go` 为 `server/cmd/yunshud/main.go` 的 2 处 `model.Shanghai` 时钟默认注入点登记精确白名单）；`tools/gate/pr-open.sh` 与 `tools/gate/pr-merge.sh` 必过段补齐 `contracts`；`tools/gate/run.mjs` 与 `tools/gate/sections/audits.mjs` 新增 `--dark` / `--both-themes`。
- **静态前端契约**：`tools/gate/contracts/hex.mjs` 扩展至全量 `web/src`；新增第 9 条契约 `tools/gate/contracts/frontend-craft.mjs`（快速阶段静态拦截裸 `outline-none`、`animate-spin`/`Loader2`、`dangerouslySetInnerHTML`、弹层原始 `max-w-*` 与已下线的「一句话记账/快记」/ `parseQuickCapture` 前端 UI 回归）。
- **移动端 CDP 审计（`web/tools/mobile-audit.mjs`）**：`SUB_VIEWS` 新增 `settings/profiles`；交互实测新增「快速记一笔抽屉」、「订阅全屏卡组 + 3D 翻面」与「目标舞台真实触控横滑（`1 / 3 → 2 / 3`）」。
- **文档同步**：更新 `CONTRIBUTING.md` 与 `tools/gate/README.md` 与实际 5 核心 Go 模块、9 条契约、双主题审计与新 Hooks 规则对齐。

## 2. 验证证据摘要

- Shell 与 YAML 校验：`bash -n`（7 个构建/Hook/PR 脚本）与 `ruby -ryaml`（`ci.yml`、`package.yml`、`pages.yml`、`deploy/docker-compose.yml`）全通过；
- 反例探测：隔离 `/tmp` 测试验证 `frontend-craft.mjs` 精确捕获 6 类违例、`.githooks/pre-commit` 精确拦截 7 类违禁暂存路径；
- `yunshud` 跨平台交叉编译：`CGO_ENABLED=0` 产出 5 平台二进制并通过 `shasum -a 256 -c` 校验（宿主机无 Docker/nerdctl 守护进程，`docker build` 由 CI `docker-smoke` 接力实测）；
- Showcase 与全量门禁：`bunx tsc -p showcase/tsconfig.json && bun run build:pages` 与 `./tools/gate/run.sh --both-themes`（5/5 Go 模块 `gofmt+build+vet+test`、`615/615` 前端单测、9/9 静态契约、8/8 亮/暗双主题 CDP 审计）全部退出 0。
