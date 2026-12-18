#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WEB_DIR="${ROOT_DIR}/web"
WIDGET_SRC_DIR="${ROOT_DIR}/mobile/ios-widget/YunshuWidgets"
OUT_DIR="${ROOT_DIR}/dist/mobile/ios"
TARGET_MODE="simulator"
DISABLE_WEB_OTA=0
CHECK_ONLY=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: tools/mobile/build-ios.sh [options]

Options:
  --simulator       Build for iOS Simulator (default)
  --device          Build signed archive for physical iOS device
  --app-store       Disable runtime Web UI OTA (-X yunshu/internal/updater.DisableWebOTA=1) for App Store review compliance
  --out <dir>       Output directory (default: dist/mobile/ios)
  --check-only      Verify toolchain and widget sources without compiling
  --dry-run         Print planned commands without executing build steps
  -h, --help        Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --simulator) TARGET_MODE="simulator"; shift ;;
    --device) TARGET_MODE="device"; shift ;;
    --app-store) TARGET_MODE="device"; DISABLE_WEB_OTA=1; shift ;;
    --out)
      [[ $# -ge 2 ]] || { echo "error: --out requires a directory argument" >&2; exit 2; }
      OUT_DIR="$2"
      shift 2
      ;;
    --check-only) CHECK_ONLY=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

log() {
  printf '[yunshu-ios] %s\n' "$*"
}

fail() {
  printf '[yunshu-ios] ERROR: %s\n' "$*" >&2
  exit 1
}

check_prereqs() {
  local missing=0

  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "  [MISS] macOS is required to build iOS apps and WidgetKit extensions" >&2
    missing=1
  else
    log "Host OS: macOS ($(sw_vers -productVersion 2>/dev/null || echo unknown))"
  fi

  for bin in go bun; do
    if command -v "$bin" >/dev/null 2>&1; then
      log "Found ${bin}: $(command -v "$bin")"
    else
      echo "  [MISS] ${bin} is not installed on PATH" >&2
      missing=1
    fi
  done

  if command -v mygo >/dev/null 2>&1; then
    log "Found mygo: $(command -v mygo)"
  else
    echo "  [MISS] mygo CLI not found (install via: go install github.com/egoist/mygo/cmd/mygo@v0.10.0)" >&2
    missing=1
  fi

  if command -v xcodebuild >/dev/null 2>&1 && xcodebuild -version >/dev/null 2>&1; then
    log "Found Xcode: $(xcodebuild -version | head -n 1)"
  else
    echo "  [MISS] Full Xcode.app with xcodebuild is required (check xcode-select -p)" >&2
    missing=1
  fi

  if [[ ! -d "${WIDGET_SRC_DIR}" ]]; then
    echo "  [MISS] iOS widget sources missing at ${WIDGET_SRC_DIR}" >&2
    missing=1
  else
    local swift_count
    swift_count="$(find "${WIDGET_SRC_DIR}" -maxdepth 1 -name '*.swift' | wc -l | tr -d ' ')"
    log "Found iOS WidgetKit extension sources (${swift_count} Swift files) at ${WIDGET_SRC_DIR}"
  fi

  if [[ "${missing}" -ne 0 ]]; then
    fail "iOS build prerequisites are incomplete. See mobile/README.md for setup instructions."
  fi
}

run_cmd() {
  log "Running: $*"
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    "$@"
  fi
}

main() {
  log "Validating iOS build prerequisites (mode=${TARGET_MODE})..."
  check_prereqs

  if [[ "${CHECK_ONLY}" -eq 1 ]]; then
    log "Prerequisite check passed."
    exit 0
  fi

  run_cmd mkdir -p "${OUT_DIR}/YunshuWidgets"

  log "Step 1/3: Building web frontend assets..."
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    (cd "${WEB_DIR}" && bun run build)
  else
    log "(dry-run) (cd ${WEB_DIR} && bun run build)"
  fi

  log "Step 2/3: Building MyGo iOS app (platform=ios, target=${TARGET_MODE}, disable_web_ota=${DISABLE_WEB_OTA})..."
  local app_ver contract_hash commit_sha build_date updater_ldflags
  app_ver="$(node -e 'const s=require("fs").readFileSync(process.argv[1],"utf8"); console.log((s.match(/\bversion:\s*"([^"]+)"/)||[])[1]||"1.0.0")' "${WEB_DIR}/mygo.config.ts")"
  contract_hash="$(node "${ROOT_DIR}/tools/update/contract-hash.mjs")"
  commit_sha="$(git -C "${ROOT_DIR}" rev-parse --short HEAD 2>/dev/null || echo dev)"
  build_date="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  updater_ldflags="-X yunshu/internal/updater.EngineVersion=${app_ver} -X yunshu/internal/updater.BuiltInWebVersion=${app_ver} -X yunshu/internal/updater.RPCContractHash=${contract_hash} -X yunshu/internal/updater.BuildCommit=${commit_sha} -X yunshu/internal/updater.BuildDate=${build_date}"
  if [[ "${DISABLE_WEB_OTA}" -eq 1 ]]; then
    updater_ldflags="${updater_ldflags} -X yunshu/internal/updater.DisableWebOTA=1"
  fi
  local mygo_args=(build -platform ios)
  if [[ "${TARGET_MODE}" == "simulator" ]]; then
    mygo_args+=(-sim)
  fi
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    (cd "${WEB_DIR}" && MYGO_LDFLAGS="${MYGO_LDFLAGS:+${MYGO_LDFLAGS} }${updater_ldflags}" mygo "${mygo_args[@]}")
  else
    log "(dry-run) (cd ${WEB_DIR} && MYGO_LDFLAGS=\"${updater_ldflags}\" mygo ${mygo_args[*]})"
  fi

  log "Step 3/3: Staging YunshuWidgets WidgetKit extension bundle..."
  run_cmd cp -R "${WIDGET_SRC_DIR}/." "${OUT_DIR}/YunshuWidgets/"

  log "iOS build & WidgetKit staging complete -> ${OUT_DIR}"
  log "Next: Attach ${OUT_DIR}/YunshuWidgets as a Widget Extension target with App Group group.app.yunshu.mobile (see mobile/README.md)."
}

main
