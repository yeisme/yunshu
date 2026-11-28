# 云枢（Yunshu）Herdr 多 Tab 统筹调度架构与演进路线

> 面向 `yunshu` 全栈仓的多终端 Agent 协作拓扑：总控独占统筹调度、`frontend` / `backend` / `cicd` / `qa` 四条并行工作流各自锁定严格写域与隔离 Git worktree，辅以无 Agent 运行时观察台，并支持按需一键拉起 4 个专业扩展 Tab。

---

## 1. 工作区拓扑总览（Workspace `wY`）

日常常驻 **6 个 Core Tab**：

| Tab # | 标签名 | 布局与比例 | 窗格职责 | 常驻 Agent | 严格写域（Write Scope） |
| --- | --- | --- | --- | --- | --- |
| 1 | `统筹调度` | 左 64% / 右 36% | 左：`总控调度`；右：`调度终端` | 当前主控 Agent | 任意汇总整合、`.gate/` 审计、`pr-merge.sh` 唯一合并 |
| 2 | `前端开发` | 左 62% / 右 38% | 左：前端 Agent（仓根，聚焦 `web/src/**`）；右：`前端验证 (vite/bun)`（`web/`） | `yunshu-fe` | `web/src/**`、`web/index.html`（禁止手改自动生成的 `web/src/mygo.ts`） |
| 3 | `后端开发` | 左 62% / 右 38% | 左：后端 Agent（仓根）；右：`后端验证 (go/codegen)` | `yunshu-be` | `internal/**`、`app/**`、`web/*.go`、`cmd/**`、`server/**`、`web/src/mygo.ts`（codegen） |
| 4 | `CI/CD 门禁` | 左 58% / 右 42% | 左：CI/CD Agent（仓根）；右：`门禁与CI (gate/gh)` | `yunshu-cicd` | `.github/workflows/**`、`.githooks/**`、`tools/gate/**` |
| 5 | `质检审计` | 左 58% / 右 42% | 左：质检 Agent（仓根）；右：`审计与契约 (cdp/contracts)` | `yunshu-qa` | `web/tools/*-audit.mjs`、`tools/gate/contracts/**`、测试与验收文档 |
| 6 | `运行时联调` | 左上 / 右 / 左下（3 分屏） | `Web/桌面预览` · `同步服务 (yunshud)` · `日志与 CLI/MCP 探针` | 无（纯观察/进程） | 只读观察与交互调试，不托管写代码 Agent |

---

## 2. 按需扩展 Tab 矩阵（Tabs 7–10）

当进入专项深水区时，可通过脚本一键拉起（不会抢占当前焦点）：

| Tab 标签 | `--preset` | 布局职责 | 可选 Agent | 典型触发场景 |
| --- | --- | --- | --- | --- |
| `数据实验` | `data-lab` | 左：解析 Agent / 右：`testdata` 与解析样本回归 | `yunshu-data` | 扩充工行/建行/中行/招行/PDF 账单解析规则、校准边界日期/多币种与转账退款配对算法 |
| `跨端发布` | `release` | 左：打包 Agent / 右：`bun run build` 与产物验签 | `yunshu-rel` | macOS DMG / Windows NSIS-EXE 构建、MyGo `Info.plist` / Tray 图标 / Tag Release 验签 |
| `产品设计` | `product` | 左：规格同步 Agent / 右：`spec/` 与 `design/` 对照 | `yunshu-ux` | 修订 `spec/*.md` 事实源、`docs/ui-contract` 契约、对齐 `design/refs` 像素规范 |
| `安全同步` | `security` | 左：安全 Agent / 右：`server` 同步压测与红队检查 | `yunshu-sec` | E2E 密文同步冲突注入、Keychain 托管边界、MCP C-level Token 与 Prompt 注入红队测试 |

一键管理脚本见 [setup-tabs.sh](file:///Users/yeshugen/workspace/yunshu/tools/herdr/setup-tabs.sh)：

```bash
# 仅补全核心 5 个开发 Tab（幂等，已存在自动跳过，默认不自动拉起额外 Agent）
./tools/herdr/setup-tabs.sh --preset core

# 按双 Planner Orchestrator 矩阵拉起核心开发 Agent（yunshu-fe 用 Claude Opus 5.5，其余用 Gemini 4 Neon）
./tools/herdr/setup-tabs.sh --preset core --agent-kind agy

# 优雅退出并按最新模型/Planner 重配已存在 Preset 窗格中的 Agent（全程 --no-focus，不抢焦点）
./tools/herdr/setup-tabs.sh --preset core --agent-kind agy --reconfigure-agents

# 覆盖默认 Orchestrator 模型与 Planner（示例）
./tools/herdr/setup-tabs.sh --preset core --agent-kind agy \
  --orchestrator-model gemini-pro-orchestrator-neon \
  --fe-planner "Claude Opus 5.5 (High)" \
  --default-planner "Gemini 4 Neon (High)" \
  --reconfigure-agents

# 按需拉起指定扩展 Tab 并启动 agy Agent（支持 codex / claude / agy）
./tools/herdr/setup-tabs.sh --preset data-lab --agent-kind agy
./tools/herdr/setup-tabs.sh --preset release --agent-kind agy
./tools/herdr/setup-tabs.sh --preset all --agent-kind none
```

### 双 Planner Orchestrator 模型矩阵（`--agent-kind agy`）

`tools/herdr/setup-tabs.sh` 为 `agy` Agent 统一注入 Orchestrator 执行模型与按角色分流的 Planner 配置：

| Agent 角色 | 所属 Tab | `--model` 参数 | `--settings` 注入参数 |
| --- | --- | --- | --- |
| `yunshu-fe` | `前端开发` | `gemini-pro-orchestrator-neon` | `'{"orchestrator":{"planner":"Claude Opus 5.5 (High)"}}'` |
| `yunshu-be`、`yunshu-cicd`、`yunshu-qa` | `后端开发`、`CI/CD 门禁`、`质检审计` | `gemini-pro-orchestrator-neon` | `'{"orchestrator":{"planner":"Gemini 4 Neon (High)"}}'` |
| `yunshu-data`、`yunshu-rel`、`yunshu-ux`、`yunshu-sec` | 扩展 Tab（`data-lab`/`release`/`product`/`security`） | `gemini-pro-orchestrator-neon` | `'{"orchestrator":{"planner":"Gemini 4 Neon (High)"}}'` |

#### 新增调度参数说明

- `--orchestrator-model <model-id>`：指定传给 `agy --model` 的编排执行模型（默认 `gemini-pro-orchestrator-neon`）。
- `--fe-planner <planner-name>`：指定 `yunshu-fe` 使用的 Planner（默认 `Claude Opus 5.5 (High)`）。
- `--default-planner <planner-name>`：指定除 `yunshu-fe` 外其余 Agent 使用的 Planner（默认 `Gemini 4 Neon (High)`）。
- `--reconfigure-agents`：布尔开关（默认关闭）。当 `--agent-kind != none` 时，脚本在确保所选 `--preset` 的 Tab 全部存在后，遍历该 preset 下的 Agent 窗格：若当前前台进程不是 `zsh`/`bash`/`fish`，依次发送 `ctrl+d`、等待 `0.4s`、再发送 `ctrl+d` 并等待返回交互式 Shell（超时时回退为 `ctrl+c` + 双 `ctrl+d`），随后调用 `maybe_start_agent` 以当前 `--orchestrator-model` 与对应 Planner 重新拉起。全程保持 `--no-focus`，不抢占 Herdr 当前焦点。

---

## 3. 总控统筹调度协议（结合 `docs/dev-workflow.md`）

严格遵循 [dev-workflow.md](file:///Users/yeshugen/workspace/yunshu/docs/dev-workflow.md) 的分支与门禁契约：

1. **任务隔离（Worktree + Write Scope）**：
   - 总控或子 Agent 先从 `main` 创建独立 worktree（`herdr worktree create --branch wt/<slug> --base main --no-focus`），严格禁止多名 Agent 直接在同一脏工作区混合改代码。
   - **前后端跨端契约交接律**：Go/MyGo 绑定变更必须由 `后端开发`（`yunshu-be`）先修改 Go 签名并执行 `cd web && bun run generate` 提交新 `web/src/mygo.ts`，再解锁 `前端开发`（`yunshu-fe`）接入 UI，消除并行写冲突。
2. **标准派单 Task Card 模板**（总控通过 `herdr agent prompt <target> ... --wait` 下发）：
   - `Task ID`: 如 `T-yunshu-be-rules-01`
   - `Worktree & Branch`: 明确目录与 `wt/<slug>`
   - `Allowed Write Scope`: 如 `internal/store/,internal/app/,app/,web/app_bindings.go`
   - `Goal & Acceptance`: 目标边界、必填测试与反例证据要求
   - `Verification Command`: 明确 `go test -race` / `bun test` / `./tools/gate/run.sh` 与 `docs/*.md` 交付记录
3. **独立交叉审查与唯一合入**：
   - 开发 Agent 在干净 worktree 完成 `./tools/gate/pr-open.sh <task-id> --allowed ... --local` 生成 `.gate/pr.json`。
   - 总控可派 `yunshu-qa` 读取 diff 与 `.gate/pr.json` 做独立审计复核。
   - 总控在接收 worktree 通过唯一合入入口 `./tools/gate/pr-merge.sh wt/<slug>` 校验 4 道门禁并完成 `--no-ff` 合入。

### 总控常用 `herdr` 调度速查

```bash
# 1. 查看所有工作区与 Agent 在线状态（idle/working/blocked/done）
herdr tab list --workspace "$HERDR_WORKSPACE_ID"
herdr agent list

# 2. 向指定专科 Agent 下发任务并等待回合结束（绝不抢焦点）
herdr agent prompt yunshu-be "<Task Card...>" --wait --timeout 180000

# 3. 查阅某窗格近期未折行日志或处理阻塞弹窗
herdr agent read yunshu-be --source recent-unwrapped --lines 120
herdr pane read <pane_id> --source recent-unwrapped --lines 120
```

---

## 4. 云枢下一阶段深度演进路线（按 Tab 分发需求池）

### P0：当前工作区收口与基线整顿（`统筹调度`）
- 将本轮已全部通过 `./tools/gate/run.sh` 的 M1–M4 工作区变更按语义拆分为清晰提交并合入主线规范。
- 清理已合入的历史 worktree（如 `wt/ciflow`、`wt/prflow`），确保后续并行 Agent 均从干净最新的 `main` 拉起任务分支。

### Track A：`CI/CD 门禁`（`yunshu-cicd`）深化
现状分析（基于 [.github/workflows/ci.yml](file:///Users/yeshugen/workspace/yunshu/.github/workflows/ci.yml) 与 [.github/workflows/package.yml](file:///Users/yeshugen/workspace/yunshu/.github/workflows/package.yml)）：
1. **消除 `gate` Job 重复构建与耗时翻倍**：当前 `ci.yml` 在 `go`/`fe`/`audits` 并行完成后，终态 `gate` Job 又从零执行整套 `./tools/gate/run.sh`，耗时额外增加 ~5 分钟；可补跑 `contracts` 段并将前置三段设为强汇总门禁或复用已验证产物，节省 45%+ CI 时长。
2. **补齐单测与竞态检测缺口**：`fe` Job 目前仅运行 `typecheck` 和 `build:web`，未执行 `bun test`（含 41 条搜索、品牌、桑基图、订阅日历与同步冲突单测）；`go` 矩阵未开启 `-race` 数据竞争检测。需补充 `bun test` 与核心 Go 模块 `-race` 测试。
3. **补齐安全扫描与多平台覆盖**：增加 `govulncheck` / `bun pm audit` 依赖漏洞检查与 Windows 构建/测试验证，打通 `spec/windows-support-v1.md` 契约闭环。
4. **自动化版本发布流**：`package.yml` 推送 `v*` tag 目前只上传 workflow artifact，可补全 `softprops/action-gh-release`（或 `gh release create`）自动发布签名摘要（`SHA256SUMS.txt`）与 macOS DMG/ZIP。

### Track B：`后端开发`（`yunshu-be`）深化
1. **持久化自动归类规则引擎**：新增 SQLite `classification_rule` 表（商户精确/前缀/正则规则、目标分类、启用状态、命中计数与审计链），让 Ledger 一键归类、导入自动匹配与设置页规则面板真正读写同一持久真相源。
2. **多银行与对账单深度解析（联动 `数据实验`）**：在微信/支付宝/招行基础上扩展工行/建行/中行及常见信用卡 CSV/OFX 解析、跨期退款匹配与转账对消规则。
3. **自动定时加密备份与灾备演练**：基于现有 `internal/backup` 补齐按日/关闭前自动增量备份、保留策略轮转及备份完整性校验命令，与 `cmd/yunshu` 和 `cmd/yunshu-mcp` 同步打通 M1–M4 新绑定接口。

### Track C：`前端开发`（`yunshu-fe`）深化
1. **归类规则工作台闭环**：规则新建/编辑/排序/冲突消解前先支持「基于历史流水试跑预览（命中 X 笔、改写 Y 笔）」，确认后带审计留痕写回后端。
2. **备份管理与恢复向导**：在设置页完善自动备份策略配置、本地快照选择、恢复前只读摘要对比与风险确认弹窗。
3. **大数据量性能与桌面通知**：对 `EntriesTable` 与长期净值/热力图引入虚拟滚动与按需懒加载优化；接入 macOS 原生系统通知（到期未续订提醒、同步冲突与资产超期盘点），保持克制不轰炸。

### Track D：`质检审计`（`yunshu-qa`）深化
1. **M4 交互回归自动化**：在 `web/tools/` 增补 CDP 端到端行为脚本，真实覆盖 `⌘⇧P` 隐私遮罩切换、`?` 快捷键帮助窗、`⌘K` 谓词过滤（`>500 待确认`）、待确认 `j/k/c/x` + 4 秒撤销取消与确认提交、资产快速盘点以及微信/支付宝 CSV 自动识别与配对建议披露。
2. **Dark Mode 全路由与品牌对比度审计**：将 `a11y-audit` 与 `layout-audit` 扩展至暗色模式覆盖率检查，验证所有 130+ `BrandIcon` 背景在浅/深双主题下均满足 WCAG AA 文本对比度。
