#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WEB_DIR="${ROOT_DIR}/web"
WIDGET_SRC_DIR="${ROOT_DIR}/mobile/android-widget"
OUT_DIR="${ROOT_DIR}/dist/mobile/android"
ARTIFACT_TYPE="apk"
CHECK_ONLY=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: tools/mobile/build-android.sh [options]

Options:
  --apk           Build Android APK package (default)
  --aab           Build Android App Bundle (.aab) for Play Store
  --out <dir>     Output directory (default: dist/mobile/android)
  --check-only    Verify toolchain, SDK/NDK, and Glance widget sources without compiling
  --dry-run       Print planned commands without executing build steps
  -h, --help      Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apk) ARTIFACT_TYPE="apk"; shift ;;
    --aab) ARTIFACT_TYPE="aab"; shift ;;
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
  printf '[yunshu-android] %s\n' "$*"
}

fail() {
  printf '[yunshu-android] ERROR: %s\n' "$*" >&2
  exit 1
}

resolve_android_sdk() {
  if [[ -n "${ANDROID_HOME:-}" && -d "${ANDROID_HOME}" ]]; then
    printf '%s\n' "${ANDROID_HOME}"
    return 0
  fi
  if [[ -n "${ANDROID_SDK_ROOT:-}" && -d "${ANDROID_SDK_ROOT}" ]]; then
    printf '%s\n' "${ANDROID_SDK_ROOT}"
    return 0
  fi
  for candidate in "${HOME}/Library/Android/sdk" "${HOME}/Android/Sdk"; do
    if [[ -d "${candidate}" ]]; then
      printf '%s\n' "${candidate}"
      return 0
    fi
  done
  return 1
}

resolve_android_ndk() {
  local sdk_dir="$1"
  if [[ -n "${ANDROID_NDK_HOME:-}" && -d "${ANDROID_NDK_HOME}" ]]; then
    printf '%s\n' "${ANDROID_NDK_HOME}"
    return 0
  fi
  if [[ -n "${sdk_dir}" && -d "${sdk_dir}/ndk" ]]; then
    local latest
    latest="$(ls -1 "${sdk_dir}/ndk" 2>/dev/null | sort -V | tail -n 1 || true)"
    if [[ -n "${latest}" && -d "${sdk_dir}/ndk/${latest}" ]]; then
      printf '%s\n' "${sdk_dir}/ndk/${latest}"
      return 0
    fi
  fi
  return 1
}

check_prereqs() {
  local missing=0

  for bin in go bun java; do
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

  local sdk_dir=""
  if sdk_dir="$(resolve_android_sdk)"; then
    log "Found Android SDK: ${sdk_dir}"
  else
    echo "  [MISS] Android SDK not found (set ANDROID_HOME or ANDROID_SDK_ROOT)" >&2
    missing=1
  fi

  local ndk_dir=""
  if ndk_dir="$(resolve_android_ndk "${sdk_dir}")"; then
    log "Found Android NDK: ${ndk_dir}"
  else
    echo "  [MISS] Android NDK not found (set ANDROID_NDK_HOME or install via sdkmanager)" >&2
    missing=1
  fi

  if [[ ! -d "${WIDGET_SRC_DIR}" ]]; then
    echo "  [MISS] Android Glance widget sources missing at ${WIDGET_SRC_DIR}" >&2
    missing=1
  else
    local kt_count xml_count
    kt_count="$(find "${WIDGET_SRC_DIR}" -name '*.kt' | wc -l | tr -d ' ')"
    xml_count="$(find "${WIDGET_SRC_DIR}/res" -name '*.xml' 2>/dev/null | wc -l | tr -d ' ')"
    log "Found Android Glance widgets (${kt_count} Kotlin files, ${xml_count} XML resources) at ${WIDGET_SRC_DIR}"
  fi

  if [[ "${missing}" -ne 0 ]]; then
    fail "Android build prerequisites are incomplete. See mobile/README.md for setup instructions."
  fi
}

run_cmd() {
  log "Running: $*"
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    "$@"
  fi
}

main() {
  log "Validating Android build prerequisites (artifact=${ARTIFACT_TYPE})..."
  check_prereqs

  if [[ "${CHECK_ONLY}" -eq 1 ]]; then
    log "Prerequisite check passed."
    exit 0
  fi

  local overlay_kotlin="${OUT_DIR}/overlay/src/main/kotlin/app/yunshu/widgets"
  local overlay_res="${OUT_DIR}/overlay/src/main/res"
  run_cmd mkdir -p "${overlay_kotlin}" "${overlay_res}"

  log "Step 1/3: Building web frontend assets..."
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    (cd "${WEB_DIR}" && bun run build)
  else
    log "(dry-run) (cd ${WEB_DIR} && bun run build)"
  fi

  log "Step 2/3: Staging Android Jetpack Glance widget sources and XML metadata overlay..."
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    cp "${WIDGET_SRC_DIR}"/*.kt "${overlay_kotlin}/"
    cp -R "${WIDGET_SRC_DIR}/res/." "${overlay_res}/"
  else
    log "(dry-run) copy ${WIDGET_SRC_DIR}/*.kt -> ${overlay_kotlin}/ and res/ -> ${overlay_res}/"
  fi

  log "Step 3/3: Building MyGo Android package (platform=android, format=${ARTIFACT_TYPE})..."
  local app_ver contract_hash commit_sha build_date updater_ldflags
  app_ver="$(node -e 'const s=require("fs").readFileSync(process.argv[1],"utf8"); console.log((s.match(/\bversion:\s*"([^"]+)"/)||[])[1]||"1.0.0")' "${WEB_DIR}/mygo.config.ts")"
  contract_hash="$(node "${ROOT_DIR}/tools/update/contract-hash.mjs")"
  commit_sha="$(git -C "${ROOT_DIR}" rev-parse --short HEAD 2>/dev/null || echo dev)"
  build_date="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  updater_ldflags="-X yunshu/internal/updater.EngineVersion=${app_ver} -X yunshu/internal/updater.BuiltInWebVersion=${app_ver} -X yunshu/internal/updater.RPCContractHash=${contract_hash} -X yunshu/internal/updater.BuildCommit=${commit_sha} -X yunshu/internal/updater.BuildDate=${build_date}"

  local mygo_args=(build -platform android)
  if [[ "${ARTIFACT_TYPE}" == "aab" ]]; then
    mygo_args+=(-aab)
  fi
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    (cd "${WEB_DIR}" && MYGO_LDFLAGS="${MYGO_LDFLAGS:+${MYGO_LDFLAGS} }${updater_ldflags}" mygo "${mygo_args[@]}")
    if [[ "${ARTIFACT_TYPE}" == "apk" && -n "${MYGO_UPDATER_PRIVATE_KEY:-}" ]]; then
      local built_apk
      built_apk="$(find "${WEB_DIR}/build" -maxdepth 3 -name '*.apk' | head -n 1 || true)"
      if [[ -n "${built_apk}" ]]; then
        node "${ROOT_DIR}/tools/update/sign-manifest.mjs" \
          --mode android \
          --apk "${built_apk}" \
          --out "${OUT_DIR}/update-android.json" \
          --version "${app_ver}" \
          --cert-sha256 "${ANDROID_SIGNING_CERT_SHA256:-}"
        log "Signed Android update manifest -> ${OUT_DIR}/update-android.json"
      fi
    fi
  else
    log "(dry-run) (cd ${WEB_DIR} && MYGO_LDFLAGS=\"${updater_ldflags}\" mygo ${mygo_args[*]})"
  fi

  log "Android build & Glance widget overlay staging complete -> ${OUT_DIR}"
}

main
