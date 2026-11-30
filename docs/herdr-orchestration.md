# 云枢（Yunshu）Herdr `worktree` 统筹调度与三运行时混合编排架构

> 面向 `yunshu` 全栈仓的主推协作模式：**每任务独立 `herdr worktree` 隔离工作区 + 三运行时混合舰队（Tri-Runtime Hybrid Fleet）**。每个任务独享独立 Git worktree、任务分支与干净的根窗格，彻底告别单工作区多 Tab/多窗格堆叠；总控工作区 `wY` 始终保持干净的 **1 Tab × 1 Pane**。

---

## 1. 主架构：`herdr worktree` 隔离拓扑与三运行时角色矩阵

### 1.1 干净的总控工作区（Coordinator `wY`）

- **总控工作区 `wY` 常驻 1 Tab × 1 Pane**：仅用于统筹派单、状态巡检、交叉审计复核与 `pr-merge.sh` 唯一合入，不在 `wY` 内平铺大量长期开发窗格。
- **按任务拉起独立 worktree 工作区**：每个开发/审计/基建任务通过 [worktree-spawn.sh](../tools/herdr/worktree-spawn.sh) 从 `main`（或指定 `--base`）拉起独立 Git worktree 与专属 Herdr 工作区（含 `--no-focus`，绝不抢占当前焦点），任务收口合入后通过 [worktree-cleanup.sh](../tools/herdr/worktree-cleanup.sh) 回收工作区与本地分支。

### 1.2 三运行时混合舰队（Tri-Runtime Role Mapping）

`tools/herdr/worktree-spawn.sh` 在 `--agent-kind auto`（默认）下按任务 `--role` 自动分派最匹配的执行运行时：

| `--role` | 职责域 | 解析运行时 (`--agent-kind`) | 启动命令与模型配置 | 典型写域（Write Scope） |
| --- | --- | --- | --- | --- |
| `fe`, `arch` | 前端精工与全产品架构 | 原生 **Claude Code** (`claude`, Claude Opus 5.5 High) | 先在窗格 Shell 执行 `export CLAUDE_STREAM_IDLE_TIMEOUT_MS=900000 API_TIMEOUT_MS=3000000`，再以 `--model opus --effort high` 拉起 | `web/src/**`、`web/index.html`、`docs/`、`spec/` |
| `be`, `data`, `sec` | 后端、数据解析与安全同步 | **Codex CLI** (`codex`) | `-m gpt-6.2-astra -c 'model_reasoning_effort="xhigh"'`（支持 `--codex-model` / `--codex-effort` 覆盖） | `internal/**`、`app/**`、`cmd/**`、`server/**`、`web/*.go`、`web/src/mygo.ts` |
| `cicd`, `qa`, `custom` | CI/CD 门禁、质检审计与自定义任务 | **`agy` Orchestrator** (`agy`, Gemini 4 Neon High) | `--model gemini-pro-orchestrator-neon --settings '{"orchestrator":{"planner":"Gemini 4 Neon (High)"}}'` | `.github/workflows/**`、`tools/**`、`web/tools/*-audit.mjs`、`docs/` |

### 1.3 并发预算约束（Concurrency Budget）

- **Claude Code 并发上限 `<= 2`**：同时在线的原生 Claude Code（`fe` / `arch`）会话严格控制在 **2 个以内**，避免触发 API 网关并发限制（HTTP `429`）。
- **重型 Go / TypeScript 批量实现优先交由 Codex**：大规模后端模块、数据解析规则、安全红队与批量 TypeScript 改造由 Codex CLI（`gpt-6.2-astra` + `xhigh`）承担高吞吐并行执行。
- **CI/CD、QA 审计与跨模块编排交由 `agy` Orchestrator**：利用 `gemini-pro-orchestrator-neon` + `Gemini 4 Neon (High)` planner 驱动门禁收敛、CDP 审计与文档收口。

---

## 2. Worktree 生命周期脚本：`worktree-spawn.sh` 与 `worktree-cleanup.sh`

### 2.1 拉起隔离任务工作区：`tools/herdr/worktree-spawn.sh`

```bash
# 1. 前端任务：自动解析为 Claude Code (opus / high)，预装 web 依赖并下发任务卡
./tools/herdr/worktree-spawn.sh \
  --role fe \
  --branch wt/fe-rules-workbench \
  --install-web \
  --prompt-file /tmp/yunshu-task-fe.md

# 2. 后端任务：自动解析为 Codex CLI (gpt-6.2-astra / xhigh)
./tools/herdr/worktree-spawn.sh \
  --role be \
  --branch wt/be-import-rules \
  --prompt-file /tmp/yunshu-task-be.md

# 3. CI/CD 或 QA 任务：自动解析为 agy Orchestrator (Gemini 4 Neon High)
./tools/herdr/worktree-spawn.sh \
  --role cicd \
  --branch wt/herdr-worktree-workflow \
  --prompt-file /tmp/yunshu-task-cicd-w3.md

# 4. 仅创建隔离 worktree 工作区而不启动 Agent
./tools/herdr/worktree-spawn.sh \
  --role custom \
  --branch wt/manual-probe \
  --agent-kind none
```

#### 参数说明（`worktree-spawn.sh`）

- `--role <fe|arch|be|data|sec|cicd|qa|custom>`（必填）：任务角色；非法值直接以退出码 `2` 拒绝。
- `--branch <branch-name>`（必填）：新建 worktree 分支名；缺失以退出码 `2` 拒绝。
- `--base <ref>`（默认 `main`）：创建 worktree 的基线引用。
- `--label <workspace-label>`（默认 `yunshu-<role>`）：Herdr 工作区显示标签。
- `--agent-name <name>`（默认 `<label>`）：注册到 Herdr 的唯一 Agent 名称。
- `--agent-kind <auto|claude|codex|agy|none>`（默认 `auto`）：显式指定或按 `--role` 自动映射运行时；非法值退出码 `2`。
- `--codex-model <slug>`（默认 `gpt-6.2-astra`）：覆盖 Codex 模型。
- `--codex-effort <level>`（默认 `xhigh`）：覆盖 Codex `model_reasoning_effort`。
- `--install-web`（可选开关）：在 `<worktree>/web` 执行 `bun install --frozen-lockfile`。
- `--prompt-file <path>`（可选）：等待 Agent 就绪后通过 `herdr agent prompt` 发送触发指令：`Read <path> completely and execute inside <worktree>. Finish with pr-open.sh --local.`。
- `-h, --help`：输出帮助并退出 `0`。

#### 运行保障与输出契约

- **环境守卫**：要求 `HERDR_ENV=1` 且 `HERDR_WORKSPACE_ID` 非空（缺少环境返回 `1`；参数错误返回 `2`）。
- **绝不抢焦点**：内部调用 `herdr worktree create --workspace "$HERDR_WORKSPACE_ID" --branch "$BRANCH" --base "$BASE" --label "$LABEL" --no-focus --trust-repository`。
- **JSON 摘要输出（stdout）**：进度日志输出至 `stderr`，最终向 `stdout` 输出结构化 JSON，包含 `workspace_id`、`pane_id`、`path`、`branch`、`base`、`role`、`label`、`agent_name`、`agent_kind`。

### 2.2 安全回收工作区：`tools/herdr/worktree-cleanup.sh`

```bash
# 合入完成后回收任务 worktree 并删除本地已合入分支
./tools/herdr/worktree-cleanup.sh --workspace w41 --branch wt/herdr-worktree-workflow

# 强制移除存在未提交残留文件的临时 worktree
./tools/herdr/worktree-cleanup.sh --workspace w42 --force
```

#### 参数与安全护栏（`worktree-cleanup.sh`）

- `--workspace <id>`（必填）：待移除的 Herdr worktree 工作区 ID。
- `--branch <name>`（可选）：在 `herdr worktree remove` 成功后执行 `git branch -d <name>` 删除本地分支。
- `--force`（可选）：透传 `--force` 给 `herdr worktree remove`。
- `-h, --help`：输出帮助并退出 `0`。
- **强制护栏（退出码 `2` 拒绝）**：
  - 拒绝移除总控工作区本身（`--workspace` 匹配 `$HERDR_WORKSPACE_ID`，或经 `herdr worktree list` 识别为主工作区 / 非 linked worktree）。
  - 拒绝删除或移除受保护分支：`main`、`wt/ciflow`、`wt/prflow`。

---

## 3. 总控统筹调度协议（结合 `docs/dev-workflow.md`）

严格遵循 [dev-workflow.md](./dev-workflow.md) 的分支与门禁契约：

1. **拉起隔离任务区（Worktree + Write Scope）**：
   - 总控在干净的 `wY`（1 Tab × 1 Pane）中调用 `tools/herdr/worktree-spawn.sh` 从 `main` 拉起独立任务 worktree 与角色匹配 Agent，严格禁止多名 Agent 在同一工作区混合改代码。
   - **前后端跨端契约交接律**：Go/MyGo 绑定变更必须由后端角色（`be`）先修改 Go 签名并执行 `cd web && bun run generate` 提交新 `web/src/mygo.ts`，再解锁前端角色（`fe`）接入 UI，消除并行写冲突。
2. **标准派单 Task Card 要素**（通过 `--prompt-file` 或 `herdr agent prompt <target> ... --wait` 下发）：
   - `Task ID`：如 `T-yunshu-be-rules-01`
   - `Worktree & Branch`：明确工作区目录与 `wt/<slug>`
   - `Allowed Write Scope`：如 `internal/store/,internal/app/,app/,web/app_bindings.go`
   - `Goal & Acceptance`：目标边界、必填测试与反例证据要求
   - `Verification Command`：明确 `go test -race` / `bun test` / `./tools/gate/run.sh` 与 `docs/*.md` 交付记录
3. **本地门禁、交叉审查与唯一合入**：
   - 开发 Agent 在干净 worktree 完成 `./tools/gate/pr-open.sh <task-id> --allowed ... --local` 生成 `.gate/pr.json`。
   - 总控可派 `qa` 角色工作区读取 diff 与 `.gate/pr.json` 做独立审计复核。
   - 总控在主仓库通过唯一合入入口 `./tools/gate/pr-merge.sh wt/<slug>` 校验 4 道门禁并完成 `--no-ff` 合入。
   - 合入完成后调用 `./tools/herdr/worktree-cleanup.sh --workspace <ws_id> --branch wt/<slug>` 回收工作区与分支。

### 总控常用 `herdr` 调度速查

```bash
# 1. 查看所有 worktree 工作区与 Agent 在线状态（idle/working/blocked/done）
herdr worktree list --cwd "$(pwd)"
herdr agent list

# 2. 向指定任务 Agent 下发补充指令并等待回合结束（绝不抢焦点）
herdr agent prompt yunshu-be "<Task Card...>" --wait --timeout 180000

# 3. 查阅某任务 Agent / 窗格近期未折行日志或处理阻塞弹窗
herdr agent read yunshu-be --source recent-unwrapped --lines 120
herdr pane read <pane_id> --source recent-unwrapped --lines 120
```

---

## 4. 旧版单工作区多 Tab 方案（Legacy：`tools/herdr/setup-tabs.sh`）

> **说明**：[setup-tabs.sh](../tools/herdr/setup-tabs.sh) 保留为 **Legacy 单工作区多 Tab 备选方案**，适用于需要在单个工作区内临时平铺多 Tab 的场景；日常多任务并行推荐统一使用第 1–2 节的 `herdr worktree` 隔离工作流。

### 4.1 6 个 Core Tab 与 4 个按需扩展 Tab

| Tab # | 标签名 | `--preset` | 窗格职责 | 常驻 Agent | 严格写域（Write Scope） |
| --- | --- | --- | --- | --- | --- |
| 1 | `统筹调度` | — | 左：`总控调度`；右：`调度终端` | 主控 Agent | 任意汇总整合、`.gate/` 审计、`pr-merge.sh` |
| 2 | `前端开发` | `core` | 左：前端 Agent；右：`前端验证 (vite/bun)` | `yunshu-fe` | `web/src/**`、`web/index.html` |
| 3 | `后端开发` | `core` | 左：后端 Agent；右：`后端验证 (go/codegen)` | `yunshu-be` | `internal/**`、`app/**`、`web/*.go`、`cmd/**`、`server/**`、`web/src/mygo.ts` |
| 4 | `CI/CD 门禁` | `core` | 左：CI/CD Agent；右：`门禁与CI (gate/gh)` | `yunshu-cicd` | `.github/workflows/**`、`.githooks/**`、`tools/gate/**` |
| 5 | `质检审计` | `core` | 左：质检 Agent；右：`审计与契约 (cdp/contracts)` | `yunshu-qa` | `web/tools/*-audit.mjs`、`tools/gate/contracts/**`、测试与验收文档 |
| 6 | `运行时联调` | `core` | `Web/桌面预览` · `同步服务 (yunshud)` · `日志与 CLI/MCP 探针` | 无（纯观察） | 只读观察与交互调试 |
| 7 | `数据实验` | `data-lab` | 左：解析 Agent / 右：`testdata` 样本回归 | `yunshu-data` | 银行/PDF 账单解析与配对算法 |
| 8 | `跨端发布` | `release` | 左：打包 Agent / 右：`bun run build` 与产物验签 | `yunshu-rel` | macOS DMG / Windows NSIS 构建验签 |
| 9 | `产品设计` | `product` | 左：规格同步 Agent / 右：`spec/` 与 `design/` 对照 | `yunshu-ux` | `spec/*.md`、`docs/ui-contract` |
| 10 | `安全同步` | `security` | 左：安全 Agent / 右：`server` 同步压测与红队检查 | `yunshu-sec` | E2E 同步冲突、Keychain 与 MCP 安全审计 |

```bash
# 仅补全核心 5 个开发 Tab（幂等，已存在自动跳过，默认不自动拉起额外 Agent）
./tools/herdr/setup-tabs.sh --preset core

# 按双 Planner Orchestrator 矩阵拉起核心开发 Agent
./tools/herdr/setup-tabs.sh --preset core --agent-kind agy

# 优雅退出并按最新模型/Planner 重配已存在 Preset 窗格中的 Agent（--no-focus）
./tools/herdr/setup-tabs.sh --preset core --agent-kind agy --reconfigure-agents

# 按需拉起指定扩展 Tab
./tools/herdr/setup-tabs.sh --preset data-lab --agent-kind agy
./tools/herdr/setup-tabs.sh --preset all --agent-kind none
```

### 4.2 Legacy `--agent-kind agy` 双 Planner 矩阵

| Agent 角色 | 所属 Tab | `--model` 参数 | `--settings` 注入参数 |
| --- | --- | --- | --- |
| `yunshu-fe` | `前端开发` | `gemini-pro-orchestrator-neon` | `'{"orchestrator":{"planner":"Claude Opus 5.5 (High)"}}'` |
| `yunshu-be`、`yunshu-cicd`、`yunshu-qa` | `后端开发`、`CI/CD 门禁`、`质检审计` | `gemini-pro-orchestrator-neon` | `'{"orchestrator":{"planner":"Gemini 4 Neon (High)"}}'` |
| `yunshu-data`、`yunshu-rel`、`yunshu-ux`、`yunshu-sec` | 扩展 Tab（`data-lab`/`release`/`product`/`security`） | `gemini-pro-orchestrator-neon` | `'{"orchestrator":{"planner":"Gemini 4 Neon (High)"}}'` |

- `--orchestrator-model <model-id>`：传给 `agy --model`（默认 `gemini-pro-orchestrator-neon`）。
- `--fe-planner <planner-name>`：`yunshu-fe` 使用的 Planner（默认 `Claude Opus 5.5 (High)`）。
- `--default-planner <planner-name>`：其余 Agent 使用的 Planner（默认 `Gemini 4 Neon (High)`）。
- `--reconfigure-agents`：遍历所选 `--preset` 下的 Agent 窗格，优雅发送 `ctrl+d`（超时回退 `ctrl+c` + 双 `ctrl+d`）回到交互式 Shell 后按当前配置重新拉起，全程 `--no-focus`。

---

## 5. 云枢下一阶段深度演进路线（按角色工作区派单池）

### P0：工作区基线与隔离迁移收口（`coordinator` / `cicd`）
- 完成向 `worktree-spawn.sh` + `worktree-cleanup.sh` 的编排迁移，保持总控工作区 `wY` 精简为 1 Tab × 1 Pane。
- 清理已合入的历史 worktree，确保后续并行任务均从干净最新的 `main` 拉起独立分支。

### Track A：`cicd`（`yunshu-cicd`）深化
基于 [.github/workflows/ci.yml](../.github/workflows/ci.yml) 与 [.github/workflows/package.yml](../.github/workflows/package.yml)：
1. **消除 `gate` Job 重复构建与耗时翻倍**：复用前置 `go`/`fe`/`audits` 验证结果并补跑 `contracts` 段，节省 45%+ CI 时长。
2. **补齐单测与竞态检测缺口**：为 `fe` Job 补充 `bun test`，为 `go` 矩阵补充 `-race` 数据竞争检测。
3. **补齐安全扫描与多平台覆盖**：增加 `govulncheck` / `bun pm audit` 依赖漏洞检查与 Windows 构建/测试验证，打通 `spec/windows-support-v1.md` 契约闭环。
4. **自动化版本发布流**：`package.yml` 推送 `v*` tag 时自动生成 `SHA256SUMS.txt` 并发布 macOS DMG/ZIP。

### Track B：`be` / `data`（`yunshu-be` / `yunshu-data`）深化
1. **持久化自动归类规则引擎**：新增 SQLite `classification_rule` 表（商户精确/前缀/正则规则、目标分类、启用状态、命中计数与审计链）。
2. **多银行与对账单深度解析**：扩展工行/建行/中行及常见信用卡 CSV/OFX 解析、跨期退款匹配与转账对消规则。
3. **自动定时加密备份与灾备演练**：基于 `internal/backup` 补齐增量备份、保留策略轮转与完整性校验命令，打通 `cmd/yunshu` 与 `cmd/yunshu-mcp` 绑定。

### Track C：`fe`（`yunshu-fe`）深化
1. **归类规则工作台闭环**：规则编辑/排序/冲突消解前支持历史流水试跑预览，确认后带审计留痕写回后端。
2. **备份管理与恢复向导**：完善自动备份策略配置、本地快照选择、恢复前只读摘要对比与风险确认弹窗。
3. **大数据量性能与桌面通知**：对 `EntriesTable` 与长期净值/热力图引入虚拟滚动与按需懒加载优化；接入 macOS 原生系统通知。

### Track D：`qa`（`yunshu-qa`）深化
1. **M4 交互回归自动化**：扩展 `web/tools/` CDP 端到端行为脚本，覆盖快捷键、谓词过滤、待确认撤销与导入配对披露。
2. **Dark Mode 全路由与品牌对比度审计**：将 `a11y-audit` 与 `layout-audit` 扩展至暗色模式覆盖率检查，验证浅/深双主题下均满足 WCAG AA 对比度。
