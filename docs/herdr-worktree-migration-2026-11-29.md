# Herdr `worktree` + 三运行时混合编排迁移交付记录（2026-11-29）

- **Task ID**: `T-yunshu-herdr-worktree-workflow`
- **Worktree**: `/Users/yeshugen/.herdr/worktrees/yunshu/wt-herdr-worktree-workflow`
- **Branch**: `wt/herdr-worktree-workflow`
- **Strict Write Scope**: `tools/herdr/`, `docs/herdr-orchestration.md`, `docs/herdr-worktree-migration-2026-11-29.md`

---

## 1. 交付摘要

### 1.1 新增 `tools/herdr/worktree-spawn.sh`（可执行）
- 支持完整 CLI 参数：`--role`、`--branch`、`--base`（默认 `main`）、`--label`（默认 `yunshu-<role>`）、`--agent-name`（默认 `<label>`）、`--agent-kind`（默认 `auto`）、`--codex-model`（默认 `gpt-6.2-astra`）、`--codex-effort`（默认 `xhigh`）、`--install-web`、`--prompt-file`、`-h/--help`。
- 参数校验（非法 `--role`、缺失 `--branch`、非法 `--agent-kind`、缺失 `--prompt-file` 文件）以退出码 `2` 拒绝；环境守卫要求 `HERDR_ENV=1` 与 `HERDR_WORKSPACE_ID` 非空（否则退出码 `1`）。
- 调用 `herdr worktree create --workspace "$HERDR_WORKSPACE_ID" --branch "$BRANCH" --base "$BASE" --label "$LABEL" --no-focus --trust-repository`，解析新工作区 `workspace_id`、`path` 与根 `pane_id`（不足时回退 `herdr pane list` / `herdr worktree list`），绝不抢焦点。
- 可选 `--install-web` 在 `<worktree>/web` 执行 `bun install --frozen-lockfile`。
- `--agent-kind auto` 三运行时映射：
  - `fe` / `arch` -> `claude`：先在窗格 Shell 执行 `export CLAUDE_STREAM_IDLE_TIMEOUT_MS=900000 API_TIMEOUT_MS=3000000`，再以 `--model opus --effort high` 拉起。
  - `be` / `data` / `sec` -> `codex`：以 `-m "$CODEX_MODEL" -c "model_reasoning_effort=\"$CODEX_EFFORT\""` 拉起。
  - `cicd` / `qa` / `custom` -> `agy`：以 `--model gemini-pro-orchestrator-neon --settings '{"orchestrator":{"planner":"Gemini 4 Neon (High)"}}'` 拉起。
- 等待交互式 Shell 提示符就绪后调用 `herdr agent start`，若指定 `--prompt-file` 则发送 `Read <path> completely and execute inside <worktree>. Finish with pr-open.sh --local.`，最后在 `stdout` 输出结构化 JSON 摘要（`workspace_id`、`pane_id`、`path`、`branch`、`base`、`role`、`label`、`agent_name`、`agent_kind`）。

### 1.2 新增 `tools/herdr/worktree-cleanup.sh`（可执行）
- 支持 `--workspace <id>`（必填）、`--branch <name>`（移除 worktree 后执行 `git branch -d`）、`--force`（透传给 `herdr worktree remove`）、`-h/--help`。
- 强制护栏（退出码 `2`）：拒绝移除总控工作区（匹配 `$HERDR_WORKSPACE_ID` 或 `herdr worktree list` 中的主工作区 / 非 linked worktree），拒绝删除或移除受保护分支 `main`、`wt/ciflow`、`wt/prflow`。

### 1.3 更新 `docs/herdr-orchestration.md`
- 将 **`herdr worktree` + 三运行时混合舰队**确立为主工作流，明确总控工作区 `wY` 保持干净 **1 Tab × 1 Pane**。
- 明确三运行时角色矩阵与并发预算说明（Claude Code 并发 `<= 2` 以避免网关 `429` 限流；重型 Go/TS 批量实现交由 Codex `gpt-6.2-astra` `xhigh`；CI/CD 与 QA 交由 `agy` Orchestrator Gemini 4 Neon High）。
- 完整记录 `worktree-spawn.sh` / `worktree-cleanup.sh` 用法与护栏，并将 `tools/herdr/setup-tabs.sh` 保留为清晰的 Legacy 单工作区多 Tab 备选章节。

---

## 2. 本地验证记录

```text
=== 1. bash -n ===
SYNTAX_OK
=== 2. worktree-spawn.sh --help ===
Usage: tools/herdr/worktree-spawn.sh --role <role> --branch <branch-name> [options]

Options:
  --role <fe|arch|be|data|sec|cicd|qa|custom>  Task role (required)
  --branch <branch-name>                       Git branch name for the new worktree (required)
  --base <ref>                                 Base Git ref (default: main)
  --label <workspace-label>                    Herdr workspace label (default: yunshu-<role>)
  --agent-name <name>                          Herdr agent name (default: <label>)
  --agent-kind <auto|claude|codex|agy|none>    Agent runtime kind (default: auto)
  --codex-model <slug>                         Codex model slug (default: gpt-6.2-astra)
  --codex-effort <level>                       Codex reasoning effort (default: xhigh)
  --install-web                                Run bun install --frozen-lockfile in <worktree>/web
  --prompt-file <path>                         Send initial task trigger reading <path>
  -h, --help                                   Show this help
=== 3. worktree-cleanup.sh --help ===
Usage: tools/herdr/worktree-cleanup.sh --workspace <id> [options]

Options:
  --workspace <id>   Target Herdr worktree workspace ID (required)
  --branch <name>    Optional local branch to delete with 'git branch -d' after removal
  --force            Pass --force to 'herdr worktree remove'
  -h, --help         Show this help
=== 4. Negative validation checks ===
error: invalid --role: bogus (expected fe|arch|be|data|sec|cicd|qa|custom)
error: refusing to remove coordinator workspace 'wY' (matches HERDR_WORKSPACE_ID)
error: --branch is required
error: invalid --agent-kind: invalid (expected auto|claude|codex|agy|none)
error: refusing to delete protected branch 'wt/ciflow'
error: refusing to delete protected branch 'wt/prflow'
error: must run inside a Herdr-managed pane (HERDR_ENV=1)
rc_bogus=2 rc_cleanup_coord=2 rc_missing_branch=2 rc_bad_kind=2 rc_ciflow=2 rc_prflow=2 rc_env=1
ALL_ASSERTIONS_PASSED
```
