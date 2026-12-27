#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WEB_DIR="${ROOT_DIR}/web"
WIDGET_SRC_DIR="${ROOT_DIR}/mobile/android-widget"
STAGE_SCRIPT="${ROOT_DIR}/tools/mobile/stage-android-widgets.sh"
HOST_MAIN="${ROOT_DIR}/web/.mygo/android/mygo/src/main"
# MyGo writes APKs to <web>/build/android/<slug>-<version>.apk (mygo.config.ts out: "build").
OUT_DIR="${ROOT_DIR}/web/build/android"
ARTIFACT_TYPE="apk"
CHECK_ONLY=0
DRY_RUN=0
TMP_GRADLE_HOME=""

cleanup_tmp_gradle_home() {
  if [[ -n "${TMP_GRADLE_HOME}" && -d "${TMP_GRADLE_HOME}" ]]; then
    rm -rf "${TMP_GRADLE_HOME}"
  fi
}
trap cleanup_tmp_gradle_home EXIT

usage() {
  cat <<'EOF'
Usage: tools/mobile/build-android.sh [options]

Options:
  --apk           Build Android APK package (default)
  --aab           Build Android App Bundle (.aab) for Play Store
  --out <dir>     Expected MyGo output directory (default: web/build/android)
  --check-only    Verify toolchain, SDK/NDK, widget sources, and staging target writability
  --dry-run       Print planned commands (including the staging plan) without building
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

resolve_mygo() {
  if command -v mygo >/dev/null 2>&1; then
    command -v mygo
    return 0
  fi
  # web/node_modules/.bin/mygo comes from the pinned mygo-cli dev dependency.
  if [[ -x "${WEB_DIR}/node_modules/.bin/mygo" ]]; then
    printf '%s\n' "${WEB_DIR}/node_modules/.bin/mygo"
    return 0
  fi
  return 1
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

MISSING_PREREQS=0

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

  if resolve_mygo >/dev/null 2>&1; then
    log "Found mygo: $(resolve_mygo)"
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

  if [[ ! -f "${STAGE_SCRIPT}" ]]; then
    echo "  [MISS] widget staging script missing at ${STAGE_SCRIPT}" >&2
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

  MISSING_PREREQS="${missing}"
  if [[ "${missing}" -ne 0 ]]; then
    if [[ "${DRY_RUN}" -eq 1 ]]; then
      log "WARN: prerequisites incomplete (dry-run continues; a real build would abort)"
    else
      fail "Android build prerequisites are incomplete. See mobile/README.md for setup instructions."
    fi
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
    log "Checking widget staging target writability..."
    if [[ "${DRY_RUN}" -eq 0 ]]; then
      "${STAGE_SCRIPT}" --check-only
    else
      log "(dry-run) ${STAGE_SCRIPT} --check-only"
    fi
    log "Prerequisite check passed."
    exit 0
  fi

  log "Step 1/3: Building web frontend assets..."
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    (cd "${WEB_DIR}" && bun run build)
  else
    log "(dry-run) (cd ${WEB_DIR} && bun run build)"
  fi

  # MyGo's project() writer only creates template files at build start and never
  # deletes ours, so staging into the generated :mygo module before `mygo build`
  # is enough (replaces the removed dist/mobile/android/overlay copy step).
  log "Step 2/3: Staging Jetpack Glance widgets into the MyGo :mygo module..."
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    "${STAGE_SCRIPT}" --src "${WIDGET_SRC_DIR}" --host "${HOST_MAIN}"
  else
    "${STAGE_SCRIPT}" --src "${WIDGET_SRC_DIR}" --host "${HOST_MAIN}" --dry-run
  fi

  log "Step 3/3: Building MyGo Android package (platform=android, format=${ARTIFACT_TYPE})..."
  local mygo_bin
  mygo_bin="$(resolve_mygo)" || fail "mygo CLI not found (run: cd web && bun install)"
  local mygo_args=(build -platform android)
  if [[ "${ARTIFACT_TYPE}" == "aab" ]]; then
    mygo_args+=(-aab)
  fi
  local init_script="${ROOT_DIR}/tools/mobile/yunshu-android-init.gradle"
  local proguard_rules="${WIDGET_SRC_DIR}/proguard-rules.pro"
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    local real_gradle_home="${GRADLE_USER_HOME:-${HOME}/.gradle}"
    mkdir -p "${real_gradle_home}/caches" "${real_gradle_home}/wrapper"
    TMP_GRADLE_HOME="$(mktemp -d)"
    local entry base script
    for entry in "${real_gradle_home}"/*; do
      [[ -e "${entry}" ]] || continue
      base="$(basename "${entry}")"
      [[ "${base}" == "init.d" ]] && continue
      ln -s "${entry}" "${TMP_GRADLE_HOME}/${base}"
    done
    mkdir -p "${TMP_GRADLE_HOME}/init.d"
    if [[ -d "${real_gradle_home}/init.d" ]]; then
      for script in "${real_gradle_home}/init.d"/*; do
        [[ -e "${script}" ]] && ln -s "${script}" "${TMP_GRADLE_HOME}/init.d/$(basename "${script}")"
      done
    fi
    if [[ -f "${init_script}" ]]; then
      cp "${init_script}" "${TMP_GRADLE_HOME}/init.d/99-yunshu-glance.gradle"
    fi
    local app_ver contract_hash commit_sha build_date updater_ldflags
    app_ver="$(node -e 'const s=require("fs").readFileSync(process.argv[1],"utf8"); console.log((s.match(/\bversion:\s*"([^"]+)"/)||[])[1]||"1.0.0")' "${WEB_DIR}/mygo.config.ts")"
    contract_hash="$(node "${ROOT_DIR}/tools/update/contract-hash.mjs")"
    commit_sha="$(git -C "${ROOT_DIR}" rev-parse --short HEAD 2>/dev/null || echo dev)"
    build_date="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
    updater_ldflags="-X yunshu/internal/updater.EngineVersion=${app_ver} -X yunshu/internal/updater.BuiltInWebVersion=${app_ver} -X yunshu/internal/updater.RPCContractHash=${contract_hash} -X yunshu/internal/updater.BuildCommit=${commit_sha} -X yunshu/internal/updater.BuildDate=${build_date}"
    (
      cd "${WEB_DIR}"
      GRADLE_USER_HOME="${TMP_GRADLE_HOME}" \
      GRADLE_OPTS="${GRADLE_OPTS:+${GRADLE_OPTS} }-Dorg.gradle.daemon=false" \
      MYGO_LDFLAGS="${MYGO_LDFLAGS:+${MYGO_LDFLAGS} }${updater_ldflags}" \
      YUNSHU_ANDROID_PROGUARD_RULES="${proguard_rules}" \
      "${mygo_bin}" "${mygo_args[@]}"
    )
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
    cleanup_tmp_gradle_home
    TMP_GRADLE_HOME=""
  else
    log "(dry-run) (cd ${WEB_DIR} && YUNSHU_ANDROID_PROGUARD_RULES=${proguard_rules} ${mygo_bin} ${mygo_args[*]})"
  fi

  log "Android build complete. Expected artifact: ${OUT_DIR}/yunshu-<version>.${ARTIFACT_TYPE}"
  if [[ "${DRY_RUN}" -eq 0 ]]; then
    local found
    found="$(find "${OUT_DIR}" -maxdepth 1 -name "*.${ARTIFACT_TYPE}" -print 2>/dev/null | head -n 1 || true)"
    if [[ -n "${found}" ]]; then
      log "Artifact: ${found}"
    else
      fail "no .${ARTIFACT_TYPE} produced under ${OUT_DIR}"
    fi
  fi
}

main
