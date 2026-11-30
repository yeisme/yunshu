#!/usr/bin/env bash
set -euo pipefail

# Spawn an isolated Herdr Git worktree workspace and start a role-matched coding agent.
# Keeps focus in the caller workspace (--no-focus) and prints a JSON summary on stdout.

export PATH="/opt/homebrew/bin:$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"

ROLE=""
BRANCH=""
BASE="main"
LABEL=""
AGENT_NAME=""
AGENT_KIND="auto"
CODEX_MODEL="gpt-6.2-astra"
CODEX_EFFORT="xhigh"
INSTALL_WEB=0
PROMPT_FILE=""

usage() {
  cat <<'EOF'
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
EOF
}

require_value() {
  local flag="$1"
  local value="${2:-}"
  if [[ -z "$value" || "$value" == -* ]]; then
    echo "error: missing value for $flag" >&2
    exit 2
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --role)
      require_value "$1" "${2:-}"
      ROLE="$2"
      shift 2
      ;;
    --branch)
      require_value "$1" "${2:-}"
      BRANCH="$2"
      shift 2
      ;;
    --base)
      require_value "$1" "${2:-}"
      BASE="$2"
      shift 2
      ;;
    --label)
      require_value "$1" "${2:-}"
      LABEL="$2"
      shift 2
      ;;
    --agent-name)
      require_value "$1" "${2:-}"
      AGENT_NAME="$2"
      shift 2
      ;;
    --agent-kind)
      require_value "$1" "${2:-}"
      AGENT_KIND="$2"
      shift 2
      ;;
    --codex-model)
      require_value "$1" "${2:-}"
      CODEX_MODEL="$2"
      shift 2
      ;;
    --codex-effort)
      require_value "$1" "${2:-}"
      CODEX_EFFORT="$2"
      shift 2
      ;;
    --install-web)
      INSTALL_WEB=1
      shift
      ;;
    --prompt-file)
      require_value "$1" "${2:-}"
      PROMPT_FILE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$ROLE" in
  fe|arch|be|data|sec|cicd|qa|custom) ;;
  "")
    echo "error: --role is required" >&2
    usage >&2
    exit 2
    ;;
  *)
    echo "error: invalid --role: $ROLE (expected fe|arch|be|data|sec|cicd|qa|custom)" >&2
    exit 2
    ;;
esac

if [[ -z "$BRANCH" ]]; then
  echo "error: --branch is required" >&2
  usage >&2
  exit 2
fi

case "$AGENT_KIND" in
  auto|claude|codex|agy|none) ;;
  *)
    echo "error: invalid --agent-kind: $AGENT_KIND (expected auto|claude|codex|agy|none)" >&2
    exit 2
    ;;
esac

LABEL="${LABEL:-yunshu-${ROLE}}"
AGENT_NAME="${AGENT_NAME:-$LABEL}"

if [[ -n "$PROMPT_FILE" && ! -f "$PROMPT_FILE" ]]; then
  echo "error: --prompt-file does not exist: $PROMPT_FILE" >&2
  exit 2
fi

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
if [[ "$INSTALL_WEB" -eq 1 ]]; then
  command -v bun >/dev/null 2>&1 || { echo "error: bun binary not found in PATH for --install-web" >&2; exit 1; }
fi

resolve_agent_kind() {
  local role="$1"
  local requested="$2"
  if [[ "$requested" != "auto" ]]; then
    printf '%s' "$requested"
    return 0
  fi
  case "$role" in
    fe|arch)
      printf 'claude'
      ;;
    be|data|sec)
      printf 'codex'
      ;;
    cicd|qa|custom)
      printf 'agy'
      ;;
  esac
}

pane_is_at_shell() {
  local pane_id="$1"
  herdr pane process-info --pane "$pane_id" 2>/dev/null | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      try {
        const obj = JSON.parse(raw);
        const procs = (obj.result && obj.result.process_info && obj.result.process_info.foreground_processes) || [];
        if (procs.length === 0) process.exit(1);
        const shells = new Set(["zsh", "bash", "fish"]);
        const allShell = procs.every((p) => {
          const name = String(p.name || p.argv0 || "").replace(/^-/, "").split("/").pop();
          return shells.has(name);
        });
        process.exit(allShell ? 0 : 1);
      } catch {
        process.exit(1);
      }
    });
  '
}

wait_for_shell_prompt() {
  local pane_id="$1"
  herdr pane wait-output "$pane_id" --regex 'yunshu|wt-|web|server|[%$❯>]' --timeout 15000 >/dev/null 2>&1 || true
  local attempt=0
  local max_attempts=30
  while (( attempt < max_attempts )); do
    if pane_is_at_shell "$pane_id"; then
      return 0
    fi
    sleep 0.3
    attempt=$((attempt + 1))
  done
  return 1
}

echo "[herdr] creating worktree branch '$BRANCH' from '$BASE' (label=$LABEL, role=$ROLE) ..." >&2
CREATE_JSON="$(herdr worktree create \
  --workspace "$HERDR_WORKSPACE_ID" \
  --branch "$BRANCH" \
  --base "$BASE" \
  --label "$LABEL" \
  --no-focus \
  --trust-repository)"

PARSED_FIELDS="$(printf '%s' "$CREATE_JSON" | node -e '
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", () => {
    const obj = JSON.parse(raw);
    const r = (obj && obj.result) || obj || {};
    const ws =
      r.workspace_id ||
      (r.workspace && r.workspace.workspace_id) ||
      (r.worktree && r.worktree.open_workspace_id) ||
      r.open_workspace_id ||
      "";
    const path =
      r.path ||
      (r.worktree && r.worktree.path) ||
      (r.workspace && r.workspace.cwd) ||
      r.cwd ||
      "";
    const pane =
      r.pane_id ||
      (r.root_pane && r.root_pane.pane_id) ||
      (r.pane && r.pane.pane_id) ||
      (r.workspace && r.workspace.root_pane && r.workspace.root_pane.pane_id) ||
      (r.tab && r.tab.root_pane && r.tab.root_pane.pane_id) ||
      "";
    process.stdout.write([ws, path, pane].map((v) => String(v || "")).join("\t"));
  });
')"

IFS=$'\t' read -r NEW_WS WORKTREE_PATH PANE_ID <<< "$PARSED_FIELDS"

if [[ -z "$NEW_WS" ]]; then
  echo "error: failed to extract workspace_id from 'herdr worktree create' output" >&2
  exit 1
fi

if [[ -z "$PANE_ID" || -z "$WORKTREE_PATH" ]]; then
  PANE_FALLBACK="$(herdr pane list --workspace "$NEW_WS" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      const obj = JSON.parse(raw);
      const panes = (obj.result && obj.result.panes) || [];
      const first = panes[0] || {};
      process.stdout.write([first.pane_id || "", first.cwd || ""].join("\t"));
    });
  ')"
  IFS=$'\t' read -r FALLBACK_PANE FALLBACK_PATH <<< "$PANE_FALLBACK"
  PANE_ID="${PANE_ID:-$FALLBACK_PANE}"
  WORKTREE_PATH="${WORKTREE_PATH:-$FALLBACK_PATH}"
fi

if [[ -z "$WORKTREE_PATH" ]]; then
  WORKTREE_PATH="$(herdr worktree list --workspace "$HERDR_WORKSPACE_ID" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      const obj = JSON.parse(raw);
      const items = (obj.result && obj.result.worktrees) || [];
      const hit = items.find((w) => w.open_workspace_id === process.argv[1]);
      process.stdout.write((hit && hit.path) || "");
    });
  ' "$NEW_WS")"
fi

if [[ -z "$WORKTREE_PATH" || -z "$PANE_ID" ]]; then
  echo "error: unable to resolve worktree path ('$WORKTREE_PATH') or root pane_id ('$PANE_ID') for workspace $NEW_WS" >&2
  exit 1
fi

if [[ "$INSTALL_WEB" -eq 1 ]]; then
  if [[ ! -d "$WORKTREE_PATH/web" ]]; then
    echo "error: --install-web requested but '$WORKTREE_PATH/web' does not exist" >&2
    exit 1
  fi
  echo "[herdr] installing web dependencies in $WORKTREE_PATH/web ..." >&2
  (cd "$WORKTREE_PATH/web" && bun install --frozen-lockfile) >&2
fi

RESOLVED_KIND="$(resolve_agent_kind "$ROLE" "$AGENT_KIND")"

if ! wait_for_shell_prompt "$PANE_ID"; then
  echo "error: pane $PANE_ID did not reach interactive shell prompt" >&2
  exit 1
fi

if [[ "$RESOLVED_KIND" != "none" ]]; then
  case "$RESOLVED_KIND" in
    claude)
      echo "[herdr] exporting Claude Code timeout env in $PANE_ID ..." >&2
      herdr pane run "$PANE_ID" 'export CLAUDE_STREAM_IDLE_TIMEOUT_MS=900000 API_TIMEOUT_MS=3000000' >/dev/null
      sleep 0.3
      wait_for_shell_prompt "$PANE_ID" || true
      echo "[herdr] starting claude agent '$AGENT_NAME' in $PANE_ID (--model opus --effort high) ..." >&2
      herdr agent start "$AGENT_NAME" --kind claude --pane "$PANE_ID" --timeout 90000 -- \
        --model opus --effort high >/dev/null
      ;;
    codex)
      echo "[herdr] starting codex agent '$AGENT_NAME' in $PANE_ID (-m $CODEX_MODEL, effort=$CODEX_EFFORT) ..." >&2
      herdr agent start "$AGENT_NAME" --kind codex --pane "$PANE_ID" --timeout 90000 -- \
        -m "$CODEX_MODEL" -c "model_reasoning_effort=\"$CODEX_EFFORT\"" >/dev/null
      ;;
    agy)
      echo "[herdr] starting agy orchestrator agent '$AGENT_NAME' in $PANE_ID (Gemini 4 Neon (High)) ..." >&2
      herdr agent start "$AGENT_NAME" --kind agy --pane "$PANE_ID" --timeout 90000 -- \
        --model gemini-pro-orchestrator-neon \
        --settings '{"orchestrator":{"planner":"Gemini 4 Neon (High)"}}' >/dev/null
      ;;
  esac
fi

if [[ -n "$PROMPT_FILE" ]]; then
  if [[ "$RESOLVED_KIND" == "none" ]]; then
    echo "[warn] --prompt-file ignored because resolved agent_kind is 'none'" >&2
  else
    TRIGGER_TEXT="Read ${PROMPT_FILE} completely and execute inside ${WORKTREE_PATH}. Finish with pr-open.sh --local."
    echo "[herdr] sending prompt trigger to '$AGENT_NAME' ..." >&2
    herdr agent prompt "$AGENT_NAME" "$TRIGGER_TEXT" >/dev/null
  fi
fi

node -e '
  const summary = {
    workspace_id: process.argv[1],
    pane_id: process.argv[2],
    path: process.argv[3],
    branch: process.argv[4],
    base: process.argv[5],
    role: process.argv[6],
    label: process.argv[7],
    agent_name: process.argv[8],
    agent_kind: process.argv[9]
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
' "$NEW_WS" "$PANE_ID" "$WORKTREE_PATH" "$BRANCH" "$BASE" "$ROLE" "$LABEL" "$AGENT_NAME" "$RESOLVED_KIND"
