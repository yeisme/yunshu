#!/usr/bin/env bash
set -euo pipefail

# Safely remove a task Herdr Git worktree workspace and optionally delete its local branch.
# Refuses to remove the coordinator workspace or protected branches (main, wt/ciflow, wt/prflow).

export PATH="/opt/homebrew/bin:$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"

TARGET_WORKSPACE=""
BRANCH=""
FORCE=0
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

usage() {
  cat <<'EOF'
Usage: tools/herdr/worktree-cleanup.sh --workspace <id> [options]

Options:
  --workspace <id>   Target Herdr worktree workspace ID (required)
  --branch <name>    Optional local branch to delete with 'git branch -d' after removal
  --force            Pass --force to 'herdr worktree remove'
  -h, --help         Show this help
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

is_protected_branch() {
  case "${1:-}" in
    main|wt/ciflow|wt/prflow)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --workspace)
      require_value "$1" "${2:-}"
      TARGET_WORKSPACE="$2"
      shift 2
      ;;
    --branch)
      require_value "$1" "${2:-}"
      BRANCH="$2"
      shift 2
      ;;
    --force)
      FORCE=1
      shift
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

if [[ -z "$TARGET_WORKSPACE" ]]; then
  echo "error: --workspace is required" >&2
  usage >&2
  exit 2
fi

if [[ -n "${HERDR_WORKSPACE_ID:-}" && "$TARGET_WORKSPACE" == "$HERDR_WORKSPACE_ID" ]]; then
  echo "error: refusing to remove coordinator workspace '$TARGET_WORKSPACE' (matches HERDR_WORKSPACE_ID)" >&2
  exit 2
fi

if [[ -n "$BRANCH" ]] && is_protected_branch "$BRANCH"; then
  echo "error: refusing to delete protected branch '$BRANCH'" >&2
  exit 2
fi

if [[ "${HERDR_ENV:-}" != "1" ]]; then
  echo "error: must run inside a Herdr-managed pane (HERDR_ENV=1)" >&2
  exit 1
fi

command -v herdr >/dev/null 2>&1 || { echo "error: herdr binary not found in PATH" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "error: node binary not found in PATH" >&2; exit 1; }

# Best-effort check against live Herdr worktree metadata so primary or protected worktrees cannot be removed.
if WT_LIST_JSON="$(herdr worktree list --cwd "$REPO_ROOT" 2>/dev/null)"; then
  GUARD_CHECK="$(printf '%s' "$WT_LIST_JSON" | node -e '
    let raw = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => (raw += d));
    process.stdin.on("end", () => {
      try {
        const target = process.argv[1];
        const obj = JSON.parse(raw);
        const r = obj.result || {};
        if (r.source && r.source.source_workspace_id === target) {
          process.stdout.write("coordinator");
          return;
        }
        const items = r.worktrees || [];
        const hit = items.find((w) => w.open_workspace_id === target);
        if (!hit) {
          process.stdout.write("ok");
          return;
        }
        if (hit.is_linked_worktree === false) {
          process.stdout.write("primary");
          return;
        }
        if (hit.branch === "main" || hit.branch === "wt/ciflow" || hit.branch === "wt/prflow") {
          process.stdout.write("branch:" + hit.branch);
          return;
        }
        process.stdout.write("ok");
      } catch {
        process.stdout.write("ok");
      }
    });
  ' "$TARGET_WORKSPACE")"

  case "$GUARD_CHECK" in
    coordinator|primary)
      echo "error: refusing to remove primary/coordinator workspace '$TARGET_WORKSPACE'" >&2
      exit 2
      ;;
    branch:*)
      echo "error: refusing to remove workspace '$TARGET_WORKSPACE' checked out on protected branch '${GUARD_CHECK#branch:}'" >&2
      exit 2
      ;;
  esac
fi

REMOVE_ARGS=(worktree remove --workspace "$TARGET_WORKSPACE" --trust-repository)
if [[ "$FORCE" -eq 1 ]]; then
  REMOVE_ARGS+=(--force)
fi

echo "[herdr] removing worktree workspace '$TARGET_WORKSPACE' ..." >&2
herdr "${REMOVE_ARGS[@]}" >/dev/null

BRANCH_DELETED=0
if [[ -n "$BRANCH" ]]; then
  echo "[herdr] deleting local branch '$BRANCH' ..." >&2
  git -C "$REPO_ROOT" branch -d "$BRANCH" >&2
  BRANCH_DELETED=1
fi

node -e '
  const summary = {
    workspace_id: process.argv[1],
    removed: true,
    forced: process.argv[2] === "1",
    branch: process.argv[3] || null,
    branch_deleted: process.argv[4] === "1"
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
' "$TARGET_WORKSPACE" "$FORCE" "$BRANCH" "$BRANCH_DELETED"
