# Herdr 双 Planner Orchestrator 编排与暗色模式 CI 审计交付记录（2026-11-28）

- **Task ID**: `T-yunshu-herdr-models-ci-dark`
- **Worktree**: `/Users/yeshugen/workspace/wt-herdr-models-ci-dark`
- **Branch**: `wt/herdr-models-ci-dark`
- **Strict Write Scope**: `tools/herdr/`, `docs/herdr-orchestration.md`, `.github/workflows/ci.yml`, `docs/ci-dark-herdr-2026-11-28.md`

---

## 1. 改动摘要

### 1.1 升级 `tools/herdr/setup-tabs.sh`
- 新增 CLI 参数解析与 `--help` 说明：
  - `--orchestrator-model <model-id>`（默认：`gemini-pro-orchestrator-neon`）
  - `--fe-planner <planner-name>`（默认：`Claude Opus 5.5 (High)`）
  - `--default-planner <planner-name>`（默认：`Gemini 4 Neon (High)`）
  - `--reconfigure-agents`（布尔开关，默认关闭）
- 更新 `maybe_start_agent`：
  - 当 `--agent-kind agy` 时，通过 `select_planner_for_agent` 为 `yunshu-fe` 选用 `$FE_PLANNER`、其余 Agent 选用 `$DEFAULT_PLANNER`，并通过 `build_agy_settings_json`（基于 `node` `JSON.stringify`）安全生成 `--settings '{"orchestrator":{"planner":"..."}}'`，以 `--model "$ORCHESTRATOR_MODEL"` 与 `--settings "$settings_json"` 拉起 `herdr agent start`。
  - 保留 `codex` / `claude` 原生拉起路径，并全程保持 `--no-focus`，不抢占 Herdr 当前焦点。
- 新增 `--reconfigure-agents` 重配逻辑：
  - 在 `create_dual_pane_tab` 中记录当前 `--preset` 涉及的全部 `"label|left_title|agent_name"` 列表（兼容新建与已存在 Tab）。
  - 在预设 Tab 全部就绪后，当 `--agent-kind != none` 时，通过 `find_agent_pane_id` 定位对应窗格，使用 `pane_is_at_shell` 检查 `herdr pane process-info --pane <pane_id>` 的 `foreground_processes` 是否已处于 `zsh`/`bash`/`fish`。
  - 若前台仍在运行旧进程，依次发送 `ctrl+d`、等待 `0.4s`、再发送 `ctrl+d`，并通过 `wait_for_shell_foreground` 等待返回 Shell 提示符；若超时则回退执行 `ctrl+c` + 双 `ctrl+d` 并再次等待；回到 Shell 提示符后调用 `maybe_start_agent` 以当前模型与 Planner 配置重新拉起。

### 1.2 更新 `docs/herdr-orchestration.md`
- 补充「双 Planner Orchestrator 模型矩阵（`--agent-kind agy`）」对照表，明确 `yunshu-fe` 与 `yunshu-be` / `yunshu-cicd` / `yunshu-qa` 及扩展 Tab Agent 各自注入的 `--model` 与 `--settings` JSON 参数。
- 补充 `--orchestrator-model`、`--fe-planner`、`--default-planner` 与 `--reconfigure-agents` 的参数说明与可复制命令示例（含 `--no-focus` 行为与优雅退出回退机制说明）。

### 1.3 升级 `.github/workflows/ci.yml`
- 在 `audits` job 中将步骤名称 `Run four CDP audits with Chrome` 更新为 `Run five CDP audits with Chrome`。
- 紧随其后新增 `Run dark-mode CDP audits with Chrome`（`working-directory: web`），顺序执行 `node tools/a11y-audit.mjs --dark`、`node tools/layout-audit.mjs --dark` 与 `node tools/m4-interaction-audit.mjs --dark`，并在首次失败时自动进行一次瞬态重试。
- 保留原有 `needs: fe`、顶层 `permissions: contents: read`、Chrome 安装步骤以及终态 `gate` 汇总门禁不变。

---

## 2. 本地验证与输出记录

### 2.1 `setup-tabs.sh` 语法、`--help` 与参数解析验证

```text
=== 1. bash -n tools/herdr/setup-tabs.sh ===
BASH_SYNTAX_OK
=== 2. bash tools/herdr/setup-tabs.sh --help ===
Usage: tools/herdr/setup-tabs.sh [options]

Options:
  --preset <core|data-lab|release|product|security|all>  Tab group to provision (default: core)
  --agent-kind <agy|codex|claude|none>                   Optional coding agent to start in agent panes (default: none)
  --orchestrator-model <model-id>                        Orchestrator model for agy agents (default: gemini-pro-orchestrator-neon)
  --fe-planner <planner-name>                            Planner for yunshu-fe agy agent (default: Claude Opus 5.5 (High))
  --default-planner <planner-name>                       Planner for all other agy agents (default: Gemini 4 Neon (High))
  --reconfigure-agents                                   Gracefully exit and restart agents in provisioned panes (requires --agent-kind != none)
  -h, --help                                             Show this help
=== 3. Negative & safe CLI flag parsing checks ===
rc_unknown=2 rc_missing_model=2 rc_bad_kind=2 rc_guard=1
CLI_NEGATIVE_AND_PARSE_OK
```

（注：为避免干扰当前运行中的实时 `wY` 工作区 Agent，未在实盘工作区触发 `--reconfigure-agents` 重启；通过 `HERDR_ENV=0` 验证全部新参数解析正确并在 `HERDR_ENV=1` 守卫处安全退出 `1`。）

### 2.2 `.github/workflows/ci.yml` Ruby YAML 结构校验

```text
=== 4. Ruby YAML validation on .github/workflows/ci.yml ===
CI_YAML_OK: audits_steps=["actions/checkout@v7", "actions/setup-node@v7", "actions/download-artifact@v8", "Install and verify Chrome", "Run five CDP audits with Chrome", "Run dark-mode CDP audits with Chrome"]
```

已断言确认：
- `permissions.contents == "read"`
- `jobs.audits.needs == "fe"`
- `Run dark-mode CDP audits with Chrome` 紧接在 `Run five CDP audits with Chrome` 之后，且 `working-directory == "web"` 并包含全部 3 项 `--dark` 审计命令
- `jobs.gate.needs == ["go", "fe", "audits", "contracts", "windows-go"]`
