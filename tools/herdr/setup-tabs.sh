#!/usr/bin/env bash
set -euo pipefail

# Idempotent Herdr tab & pane orchestrator for Yunshu.
# Creates specialized tabs in the active Herdr workspace without stealing focus.

export PATH="/opt/homebrew/bin:$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"

PRESET="core"
AGENT_KIND="none"
ORCHESTRATOR_MODEL="gemini-pro-orchestrator-neon"
FE_PLANNER="Claude Opus 5.5 (High)"
DEFAULT_PLANNER="Gemini 4 Neon (High)"
RECONFIGURE_AGENTS=0
PROVISIONED_AGENTS=()
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

usage() {
  cat <<'EOF'
Usage: tools/herdr/setup-tabs.sh [options]

Options:
  --preset <core|data-lab|release|product|security|all>  Tab group to provision (default: core)
  --agent-kind <agy|codex|claude|none>                   Optional coding agent to start in agent panes (default: none)
  --orchestrator-model <model-id>                        Orchestrator model for agy agents (default: gemini-pro-orchestrator-neon)
  --fe-planner <planner-name>                            Planner for yunshu-fe agy agent (default: Claude Opus 5.5 (High))
  --default-planner <planner-name>                       Planner for all other agy agents (default: Gemini 4 Neon (High))
  --reconfigure-agents                                   Gracefully exit and restart agents in provisioned panes (requires --agent-kind != none)
  -h, --help                                             Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --preset)
      PRESET="${2:-}"
      shift 2
      ;;
    --agent-kind)
      AGENT_KIND="${2:-}"
      shift 2
      ;;
    --orchestrator-model)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Missing value for --orchestrator-model" >&2
        exit 2
      fi
      ORCHESTRATOR_MODEL="$2"
      shift 2
      ;;
    --fe-planner)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Missing value for --fe-planner" >&2
        exit 2
      fi
      FE_PLANNER="$2"
      shift 2
      ;;
    --default-planner)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Missing value for --default-planner" >&2
        exit 2
      fi
      DEFAULT_PLANNER="$2"
      shift 2
      ;;
    --reconfigure-agents)
      RECONFIGURE_AGENTS=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$PRESET" in
  core|data-lab|release|product|security|all) ;;
  *)
    echo "Invalid --preset: $PRESET" >&2
    exit 2
    ;;
esac

case "$AGENT_KIND" in
  agy|codex|claude|none) ;;
  *)
    echo "Invalid --agent-kind: $AGENT_KIND" >&2
    exit 2
    ;;
esac

if [[ "${HERDR_ENV:-}" != "1" ]]; then
  echo "error: must run inside a Herdr-managed pane (HERDR_ENV=1)" >&2
  exit 1
fi

if [[ -z "${HERDR_WORKSPACE_ID:-}" ]]; then
  echo "error: HERDR_WORKSPACE_ID is empty" >&2
  exit 1
fi

command -v herdr >/dev/null 2>&1 || { echo "error: herdr binary not found in PATH" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "error: node binary not found in PATH" >&2; exit 1; }

WS="$HERDR_WORKSPACE_ID"

json_field() {
  local field_path="$1"
  node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      const obj = JSON.parse(raw);
      const val = process.argv[1].split(".").reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
      if (val === undefined || val === null) process.exit(1);
      process.stdout.write(String(val));
    });
  ' "$field_path"
}

tab_exists() {
  local want="$1"
  herdr tab list --workspace "$WS" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      const obj = JSON.parse(raw);
      const tabs = (obj.result && obj.result.tabs) || [];
      const found = tabs.some((t) => t.label === process.argv[1]);
      process.exit(found ? 0 : 1);
    });
  ' "$want"
}

wait_prompt() {
  local pane_id="$1"
  herdr pane wait-output "$pane_id" --regex 'yunshu|web|server|[%$❯>]' --timeout 15000 >/dev/null
}

print_banner() {
  local pane_id="$1"
  local msg="$2"
  wait_prompt "$pane_id"
  herdr pane run "$pane_id" "printf '%b\n' '$msg'" >/dev/null
}

select_planner_for_agent() {
  local agent_name="$1"
  if [[ "$agent_name" == "yunshu-fe" ]]; then
    printf '%s' "$FE_PLANNER"
  else
    printf '%s' "$DEFAULT_PLANNER"
  fi
}

build_agy_settings_json() {
  local planner="$1"
  node -e 'process.stdout.write(JSON.stringify({ orchestrator: { planner: process.argv[1] } }));' "$planner"
}

maybe_start_agent() {
  local agent_name="$1"
  local pane_id="$2"
  if [[ "$AGENT_KIND" == "none" ]]; then
    return 0
  fi
  wait_prompt "$pane_id"
  if [[ "$AGENT_KIND" == "agy" ]]; then
    local planner settings_json
    planner="$(select_planner_for_agent "$agent_name")"
    settings_json="$(build_agy_settings_json "$planner")"
    echo "[herdr] starting agy agent '$agent_name' in $pane_id (model=$ORCHESTRATOR_MODEL, planner=$planner) ..."
    if ! herdr agent start "$agent_name" --kind agy --pane "$pane_id" --timeout 60000 -- \
      --model "$ORCHESTRATOR_MODEL" \
      --settings "$settings_json" >/dev/null; then
      echo "[warn] agent '$agent_name' in $pane_id did not reach ready state; inspect with 'herdr agent get $agent_name'" >&2
    fi
  else
    echo "[herdr] starting $AGENT_KIND agent '$agent_name' in $pane_id ..."
    if ! herdr agent start "$agent_name" --kind "$AGENT_KIND" --pane "$pane_id" --timeout 60000 >/dev/null; then
      echo "[warn] agent '$agent_name' in $pane_id did not reach ready state; inspect with 'herdr agent get $agent_name'" >&2
    fi
  fi
}

find_agent_pane_id() {
  local tab_label="$1"
  local left_title="$2"
  local agent_name="$3"
  local tab_id
  tab_id="$(herdr tab list --workspace "$WS" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      const obj = JSON.parse(raw);
      const tabs = (obj.result && obj.result.tabs) || [];
      const tab = tabs.find((t) => t.label === process.argv[1]);
      if (!tab || !tab.tab_id) process.exit(1);
      process.stdout.write(String(tab.tab_id));
    });
  ' "$tab_label")" || return 1

  herdr pane list --workspace "$WS" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      const obj = JSON.parse(raw);
      const panes = ((obj.result && obj.result.panes) || []).filter((p) => p.tab_id === process.argv[1]);
      const match =
        panes.find((p) => p.label === process.argv[2]) ||
        panes.find((p) => typeof p.label === "string" && p.label.includes(process.argv[3])) ||
        panes[0];
      if (!match || !match.pane_id) process.exit(1);
      process.stdout.write(String(match.pane_id));
    });
  ' "$tab_id" "$left_title" "$agent_name"
}

pane_is_at_shell() {
  local pane_id="$1"
  herdr pane process-info --pane "$pane_id" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      const obj = JSON.parse(raw);
      const procs = (obj.result && obj.result.process_info && obj.result.process_info.foreground_processes) || [];
      if (procs.length === 0) process.exit(1);
      const shells = new Set(["zsh", "bash", "fish"]);
      const allShell = procs.every((p) => {
        const name = String(p.name || p.argv0 || "").replace(/^-/, "").split("/").pop();
        return shells.has(name);
      });
      process.exit(allShell ? 0 : 1);
    });
  '
}

wait_for_shell_foreground() {
  local pane_id="$1"
  local max_attempts="${2:-20}"
  local attempt=0
  while (( attempt < max_attempts )); do
    if pane_is_at_shell "$pane_id"; then
      return 0
    fi
    sleep 0.3
    attempt=$((attempt + 1))
  done
  return 1
}

graceful_exit_pane_process() {
  local pane_id="$1"
  local agent_name="$2"
  if pane_is_at_shell "$pane_id"; then
    return 0
  fi
  echo "[herdr] exiting foreground process for '$agent_name' in $pane_id ..."
  herdr pane send-keys "$pane_id" ctrl+d >/dev/null
  sleep 0.4
  herdr pane send-keys "$pane_id" ctrl+d >/dev/null
  if ! wait_for_shell_foreground "$pane_id" 20; then
    echo "[herdr] fallback ctrl+c + double ctrl+d for '$agent_name' in $pane_id ..."
    herdr pane send-keys "$pane_id" ctrl+c >/dev/null
    sleep 0.3
    herdr pane send-keys "$pane_id" ctrl+d >/dev/null
    sleep 0.4
    herdr pane send-keys "$pane_id" ctrl+d >/dev/null
    if ! wait_for_shell_foreground "$pane_id" 20; then
      echo "[warn] pane $pane_id ($agent_name) did not return to shell prompt after exit signals" >&2
      return 1
    fi
  fi
  wait_prompt "$pane_id"
}

reconfigure_provisioned_agents() {
  if [[ "$AGENT_KIND" == "none" ]]; then
    echo "[info] --reconfigure-agents skipped because --agent-kind is 'none'"
    return 0
  fi
  local entry label left_title agent_name pane_id
  for entry in "${PROVISIONED_AGENTS[@]}"; do
    IFS='|' read -r label left_title agent_name <<< "$entry"
    pane_id="$(find_agent_pane_id "$label" "$left_title" "$agent_name" || true)"
    if [[ -z "$pane_id" ]]; then
      echo "[warn] could not locate pane for '$agent_name' in tab '$label'; skipping reconfigure" >&2
      continue
    fi
    if ! graceful_exit_pane_process "$pane_id" "$agent_name"; then
      continue
    fi
    maybe_start_agent "$agent_name" "$pane_id"
  done
}

create_dual_pane_tab() {
  local label="$1"
  local left_cwd="$2"
  local right_cwd="$3"
  local ratio="$4"
  local left_title="$5"
  local right_title="$6"
  local agent_name="$7"
  local cheatsheet="$8"

  PROVISIONED_AGENTS+=("${label}|${left_title}|${agent_name}")

  if tab_exists "$label"; then
    echo "[skip] tab '$label' already exists in $WS"
    return 0
  fi

  local tab_json left_pane right_json right_pane
  tab_json="$(herdr tab create --workspace "$WS" --cwd "$left_cwd" --label "$label" --no-focus)"
  left_pane="$(printf '%s' "$tab_json" | json_field "result.root_pane.pane_id")"

  right_json="$(herdr pane split "$left_pane" --direction right --ratio "$ratio" --cwd "$right_cwd" --no-focus)"
  right_pane="$(printf '%s' "$right_json" | json_field "result.pane.pane_id")"

  herdr pane rename "$left_pane" "$left_title" >/dev/null
  herdr pane rename "$right_pane" "$right_title" >/dev/null

  print_banner "$right_pane" "$cheatsheet"
  if [[ "$AGENT_KIND" == "none" ]]; then
    print_banner "$left_pane" "\\n[${label}] ${left_title} 已就绪（未自动启动 Agent，可使用 herdr agent start ${agent_name}）"
  elif [[ "$RECONFIGURE_AGENTS" -eq 0 ]]; then
    maybe_start_agent "$agent_name" "$left_pane"
  fi
  echo "[ok] created tab '$label': left=$left_pane ($left_title) right=$right_pane ($right_title)"
}

create_runtime_tab() {
  local label="运行时联调"
  if tab_exists "$label"; then
    echo "[skip] tab '$label' already exists in $WS"
    return 0
  fi

  local tab_json p_web p_srv_json p_srv p_logs_json p_logs
  tab_json="$(herdr tab create --workspace "$WS" --cwd "$REPO_ROOT/web" --label "$label" --no-focus)"
  p_web="$(printf '%s' "$tab_json" | json_field "result.root_pane.pane_id")"

  p_srv_json="$(herdr pane split "$p_web" --direction right --ratio 0.50 --cwd "$REPO_ROOT/server" --no-focus)"
  p_srv="$(printf '%s' "$p_srv_json" | json_field "result.pane.pane_id")"

  p_logs_json="$(herdr pane split "$p_web" --direction down --ratio 0.60 --cwd "$REPO_ROOT" --no-focus)"
  p_logs="$(printf '%s' "$p_logs_json" | json_field "result.pane.pane_id")"

  herdr pane rename "$p_web" "Web/桌面预览" >/dev/null
  herdr pane rename "$p_srv" "同步服务 (yunshud)" >/dev/null
  herdr pane rename "$p_logs" "日志与 CLI/MCP 探针" >/dev/null

  print_banner "$p_web" "\\n[Web/桌面预览]\\n  bun run dev:web   # 纯前端热更预览 (Go 快照)\\n  bun run dev       # MyGo 原生桌面热更窗口"
  print_banner "$p_srv" "\\n[同步服务 yunshud]\\n  go test ./...     # server 单测\\n  go run ./cmd/yunshud  # 启动本地端到端同步服务端"
  print_banner "$p_logs" "\\n[日志与 CLI/MCP 探针]\\n  (cd cmd/yunshu && go run . audit diagnostics --log-level debug)\\n  (cd cmd/yunshu-mcp && go run . --log-level info)"

  echo "[ok] created tab '$label': web=$p_web srv=$p_srv logs=$p_logs"
}

provision_core() {
  create_dual_pane_tab \
    "前端开发" \
    "$REPO_ROOT" \
    "$REPO_ROOT/web" \
    "0.62" \
    "前端Agent (yunshu-fe)" \
    "前端验证 (vite/bun)" \
    "yunshu-fe" \
    "\\n[前端验证 vite/bun]\\n  bun run typecheck && bun test\\n  bun run build:web\\n  bun run dev:web"

  create_dual_pane_tab \
    "后端开发" \
    "$REPO_ROOT" \
    "$REPO_ROOT" \
    "0.62" \
    "后端Agent (yunshu-be)" \
    "后端验证 (go/codegen)" \
    "yunshu-be" \
    "\\n[后端验证 go/codegen]\\n  (cd internal && go test -race ./...)\\n  (cd web && bun run generate)\\n  ../tools/gate/run.sh --only go,contracts"

  create_dual_pane_tab \
    "CI/CD 门禁" \
    "$REPO_ROOT" \
    "$REPO_ROOT" \
    "0.58" \
    "CICD Agent (yunshu-cicd)" \
    "门禁与CI (gate/gh)" \
    "yunshu-cicd" \
    "\\n[门禁与 CI/CD]\\n  ./tools/gate/run.sh --fast\\n  ./tools/gate/run.sh\\n  gh run list --limit 10"

  create_dual_pane_tab \
    "质检审计" \
    "$REPO_ROOT" \
    "$REPO_ROOT" \
    "0.58" \
    "质检审查 (yunshu-qa)" \
    "审计与契约 (cdp/contracts)" \
    "yunshu-qa" \
    "\\n[CDP 审计与静态契约]\\n  ./tools/gate/run.sh --only audits,contracts\\n  node web/tools/a11y-audit.mjs\\n  node web/tools/mobile-audit.mjs"

  create_runtime_tab
}

provision_data_lab() {
  create_dual_pane_tab \
    "数据实验" \
    "$REPO_ROOT" \
    "$REPO_ROOT" \
    "0.58" \
    "数据实验Agent (yunshu-data)" \
    "样本回归 (testdata/importsvc)" \
    "yunshu-data" \
    "\\n[数据解析与样本回归]\\n  (cd internal && go test -v -race ./importsvc/... ./planning/...)\\n  ls -la testdata/"
}

provision_release() {
  create_dual_pane_tab \
    "跨端发布" \
    "$REPO_ROOT" \
    "$REPO_ROOT/web" \
    "0.55" \
    "发布工程Agent (yunshu-rel)" \
    "打包验签 (dmg/win)" \
    "yunshu-rel" \
    "\\n[跨端构建与打包验证]\\n  bun run build -skip-notarize\\n  gh workflow view package.yml"
}

provision_product() {
  create_dual_pane_tab \
    "产品设计" \
    "$REPO_ROOT" \
    "$REPO_ROOT" \
    "0.58" \
    "产品设计Agent (yunshu-ux)" \
    "规格与视觉基准 (spec/design)" \
    "yunshu-ux" \
    "\\n[规格同步与视觉基准]\\n  ./tools/gate/run.sh --only contracts\\n  ls -1 spec/ docs/SPEC-INDEX.md"
}

provision_security() {
  create_dual_pane_tab \
    "安全同步" \
    "$REPO_ROOT" \
    "$REPO_ROOT/server" \
    "0.58" \
    "安全同步Agent (yunshu-sec)" \
    "同步压测与红队 (sync/mcp)" \
    "yunshu-sec" \
    "\\n[同步 E2E 与 MCP 权限审计]\\n  go test -race ./...\\n  (cd ../cmd/yunshu-mcp && go test -v ./...)"
}

case "$PRESET" in
  core)
    provision_core
    ;;
  data-lab)
    provision_data_lab
    ;;
  release)
    provision_release
    ;;
  product)
    provision_product
    ;;
  security)
    provision_security
    ;;
  all)
    provision_core
    provision_data_lab
    provision_release
    provision_product
    provision_security
    ;;
esac

if [[ "$RECONFIGURE_AGENTS" -eq 1 ]]; then
  reconfigure_provisioned_agents
fi

echo "[done] herdr workspace $WS preset=$PRESET synced."
