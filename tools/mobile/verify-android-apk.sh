#!/usr/bin/env bash
# Verify a MyGo-built Yunshu APK really contains the Jetpack Glance widgets we
# staged (design doc §4.5.5 / F11).
#
# Checks:
#   1. the five widget receivers are declared in AndroidManifest.xml
#   2. QuickEntryTileService exists and holds BIND_QUICK_SETTINGS_TILE
#   3. the widget classes (incl. WidgetDisplayLogic) are in the dex
#   4. every yunshu_widget_* xml resource survives resource shrinking
#   5. manifest minSdk == 26
#   6. the signer certificate SHA-256 matches YUNSHU_ANDROID_CERT_SHA256
#   7. the APK stays under 80MB (warning only)
#
# Environment:
#   APKANALYZER                    apkanalyzer binary override (`.sh` stubs are run
#                                  through bash, so tests can inject fakes)
#   APKSIGNER                      apksigner binary override
#   ANDROID_HOME / ANDROID_SDK_ROOT  used to locate cmdline-tools + build-tools
#   YUNSHU_ANDROID_CERT_SHA256     expected signer digest; unset = skip (warn)
set -euo pipefail

MIN_SDK_EXPECTED=26
MAX_APK_BYTES=$((80 * 1024 * 1024))

USAGE() {
  cat <<'EOF'
Usage: tools/mobile/verify-android-apk.sh <apk> [more.apk ...]

Assert receivers, classes, resources, minSdk and signer fingerprint of a
Yunshu Android APK. Exits 1 if any assertion fails.
EOF
}

if [[ $# -lt 1 || "$1" == "-h" || "$1" == "--help" ]]; then
  USAGE
  [[ $# -ge 1 ]] || exit 2
  exit 0
fi

log() { printf '[verify-android-apk] %s\n' "$*"; }
warn() { printf '[verify-android-apk] WARN: %s\n' "$*" >&2; }

resolve_sdk() {
  if [[ -n "${ANDROID_HOME:-}" && -d "${ANDROID_HOME}" ]]; then
    printf '%s\n' "${ANDROID_HOME}"
    return 0
  fi
  if [[ -n "${ANDROID_SDK_ROOT:-}" && -d "${ANDROID_SDK_ROOT}" ]]; then
    printf '%s\n' "${ANDROID_SDK_ROOT}"
    return 0
  fi
  return 1
}

SDK_DIR="$(resolve_sdk || true)"

if [[ -n "${APKANALYZER:-}" ]]; then
  ANALYZER="${APKANALYZER}"
elif [[ -n "${SDK_DIR}" && -x "${SDK_DIR}/cmdline-tools/latest/bin/apkanalyzer" ]]; then
  ANALYZER="${SDK_DIR}/cmdline-tools/latest/bin/apkanalyzer"
else
  ANALYZER="$(command -v apkanalyzer || true)"
fi
[[ -n "${ANALYZER}" ]] || { echo "error: apkanalyzer not found (set APKANALYZER or ANDROID_HOME)" >&2; exit 2; }

if [[ -n "${APKSIGNER:-}" ]]; then
  SIGNER_BIN="${APKSIGNER}"
elif [[ -n "${SDK_DIR}" && -d "${SDK_DIR}/build-tools" ]]; then
  SIGNER_BIN="$(find "${SDK_DIR}/build-tools" -maxdepth 2 -name apksigner -type f 2>/dev/null | sort -V | tail -n 1 || true)"
else
  SIGNER_BIN="$(command -v apksigner || true)"
fi

# Support stub analyzers used by the negative test: run *.sh stubs through bash.
run_analyzer() {
  if [[ "${ANALYZER}" == *.sh ]]; then
    bash "${ANALYZER}" "$@"
  else
    "${ANALYZER}" "$@"
  fi
}

REQUIRED_RECEIVERS=(
  app.yunshu.widgets.QuickSpendWidgetReceiver
  app.yunshu.widgets.BudgetRunwayWidgetReceiver
  app.yunshu.widgets.UpcomingBillsWidgetReceiver
  app.yunshu.widgets.QuickCapsuleWidgetReceiver
  app.yunshu.widgets.PanoramaWidgetReceiver
)
REQUIRED_CLASSES=(
  app.yunshu.widgets.WidgetDisplayLogic
  app.yunshu.widgets.QuickSpendGlanceWidget
  app.yunshu.widgets.BudgetRunwayGlanceWidget
  app.yunshu.widgets.UpcomingBillsGlanceWidget
  app.yunshu.widgets.QuickCapsuleGlanceWidget
  app.yunshu.widgets.PanoramaGlanceWidget
)
REQUIRED_XML_RESOURCES=(
  yunshu_widget_quick_spend
  yunshu_widget_budget
  yunshu_widget_upcoming
  yunshu_widget_capsule
  yunshu_widget_panorama
)

FAILURES=0
record_failure() {
  printf '[verify-android-apk] FAIL: %s\n' "$*" >&2
  FAILURES=$((FAILURES + 1))
}

normalize_sha256() {
  tr 'A-Z' 'a-z' | tr -d ':' | tr -d ' '
}

verify_apk() {
  local apk="$1"
  log "---- ${apk}"

  if [[ ! -f "${apk}" ]]; then
    record_failure "apk not found: ${apk}"
    return 0
  fi

  local manifest dex_pkgs xml_names min_sdk
  if ! manifest="$(run_analyzer manifest print "${apk}" 2>&1)"; then
    record_failure "apkanalyzer manifest print failed for ${apk}: ${manifest}"
    return 0
  fi
  if ! dex_pkgs="$(run_analyzer dex packages --defined-only "${apk}" 2>&1)"; then
    record_failure "apkanalyzer dex packages failed for ${apk}: ${dex_pkgs}"
    return 0
  fi
  if ! xml_names="$(run_analyzer resources names --type xml --config default "${apk}" 2>&1)"; then
    record_failure "apkanalyzer resources names failed for ${apk}: ${xml_names}"
    return 0
  fi
  min_sdk="$(run_analyzer manifest min-sdk "${apk}" 2>/dev/null || true)"

  # 1. receivers
  local receiver
  for receiver in "${REQUIRED_RECEIVERS[@]}"; do
    if printf '%s' "${manifest}" | grep -q "${receiver}"; then
      log "receiver ok: ${receiver}"
    else
      record_failure "missing receiver in manifest: ${receiver}"
    fi
  done

  # 2. quick settings tile
  if printf '%s' "${manifest}" | grep -q 'QuickEntryTileService'; then
    log "tile service ok: QuickEntryTileService"
  else
    record_failure "missing QuickEntryTileService in manifest"
  fi
  if printf '%s' "${manifest}" | grep -q 'BIND_QUICK_SETTINGS_TILE'; then
    log "tile permission ok: BIND_QUICK_SETTINGS_TILE"
  else
    record_failure "missing android.permission.BIND_QUICK_SETTINGS_TILE for QuickEntryTileService"
  fi

  # 3. dex classes
  local cls
  for cls in "${REQUIRED_CLASSES[@]}"; do
    if printf '%s' "${dex_pkgs}" | grep -q "${cls}\$"; then
      log "class ok: ${cls}"
    elif printf '%s' "${dex_pkgs}" | grep -q "${cls}"; then
      log "class ok: ${cls}"
    else
      record_failure "missing class in dex: ${cls}"
    fi
  done

  # 4. widget xml resources
  local res
  for res in "${REQUIRED_XML_RESOURCES[@]}"; do
    if printf '%s' "${xml_names}" | grep -q "${res}"; then
      log "resource ok: ${res}"
    else
      record_failure "missing xml resource: ${res}"
    fi
  done

  # 5. minSdk
  if [[ "${min_sdk//[!0-9]/}" == "${MIN_SDK_EXPECTED}" ]]; then
    log "minSdk ok: ${MIN_SDK_EXPECTED}"
  else
    record_failure "minSdk expected ${MIN_SDK_EXPECTED}, got '${min_sdk}'"
  fi

  # 6. signer fingerprint (skipped when the repo variable is absent)
  local expected="${YUNSHU_ANDROID_CERT_SHA256:-}"
  if [[ -z "${expected}" ]]; then
    warn "YUNSHU_ANDROID_CERT_SHA256 is not set; skipping signer verification"
  elif [[ -z "${SIGNER_BIN}" ]]; then
    record_failure "apksigner not found but YUNSHU_ANDROID_CERT_SHA256 is set"
  else
    local certs actual
    if ! certs="$("${SIGNER_BIN}" verify --print-certs "${apk}" 2>&1)"; then
      record_failure "apksigner verify failed for ${apk}"
    else
      actual="$(printf '%s' "${certs}" | grep -i 'SHA-256 digest' | head -n 1 | sed 's/.*: *//' | normalize_sha256)"
      if [[ -z "${actual}" ]]; then
        record_failure "could not read signer SHA-256 digest from apksigner output"
      elif [[ "${actual}" == "$(printf '%s' "${expected}" | normalize_sha256)" ]]; then
        log "signer ok: sha256 ${actual}"
      else
        record_failure "signer fingerprint mismatch: apk=${actual} expected=$(printf '%s' "${expected}" | normalize_sha256)"
      fi
    fi
  fi

  # 7. size budget (warning only)
  local size
  size="$(wc -c < "${apk}" | tr -d ' ')"
  if [[ "${size}" -gt "${MAX_APK_BYTES}" ]]; then
    warn "apk is $((size / 1024 / 1024))MB, above the 80MB budget"
  else
    log "size ok: $((size / 1024 / 1024))MB"
  fi
}

for apk in "$@"; do
  verify_apk "${apk}"
done

if [[ "${FAILURES}" -ne 0 ]]; then
  printf '[verify-android-apk] %d assertion(s) failed\n' "${FAILURES}" >&2
  exit 1
fi

log "all assertions passed"
