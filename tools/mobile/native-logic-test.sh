#!/usr/bin/env bash
# Run the pure display-state logic of the native widgets against the shared
# cross-platform vectors generated from internal/widgets (design doc §6.4 Lane 8).
#
#   kotlin  mobile/android-widget/logic/*.kt + testdata/widgets/generated/DisplayStateVectors.kt
#           + mobile/android-widget/test/*.kt  (compiled with kotlinc, run with java -jar)
#   swift   mobile/ios-widget/YunshuWidgets/WidgetDisplayLogic.swift
#           + testdata/widgets/generated/DisplayStateVectors.swift
#           + mobile/ios-widget/YunshuWidgets/Tests/*.swift (swiftc -parse-as-library)
#
# Missing inputs are skipped with a notice so this lane can land before the
# Android/iOS lanes produce their logic files. Set YUNSHU_NATIVE_LOGIC_STRICT=1
# to turn that skip into a failure.
#
# Environment:
#   KOTLINC            kotlinc binary (skips the pinned download)
#   KOTLIN_VERSION     compiler version to download (default 2.0.21)
#   KOTLIN_CACHE_DIR   download/extract cache (default ${TMPDIR:-/tmp}/yunshu-kotlin)
#   YUNSHU_NATIVE_LOGIC_STRICT  1 = fail when logic sources are absent
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ANDROID_LOGIC_DIR="${ROOT_DIR}/mobile/android-widget/logic"
ANDROID_TEST_DIR="${ROOT_DIR}/mobile/android-widget/test"
IOS_LOGIC_DIR="${ROOT_DIR}/mobile/ios-widget/YunshuWidgets"
IOS_TEST_DIR="${IOS_LOGIC_DIR}/Tests"
VECTOR_DIR="${ROOT_DIR}/testdata/widgets/generated"
KOTLIN_VERSION="${KOTLIN_VERSION:-2.0.21}"
# Pinned SHA-256 of kotlin-compiler-2.0.21.zip from the official JetBrains release
# (https://github.com/JetBrains/kotlin/releases/download/v2.0.21/kotlin-compiler-2.0.21.zip.sha256).
KOTLIN_SHA256="${KOTLIN_SHA256:-0352c0a45bd22f80f6b26e485cd04da8047baa5de54865281fb9f89a4a7bcf2a}"
KOTLIN_CACHE_DIR="${KOTLIN_CACHE_DIR:-${TMPDIR:-/tmp}/yunshu-kotlin}"
WORK_DIR=""

usage() {
  cat <<'EOF'
Usage: tools/mobile/native-logic-test.sh <kotlin|swift>

Compile and run the native widget display-state logic against the shared
DisplayStateVectors golden vectors.
EOF
}

log() { printf '[native-logic-test] %s\n' "$*"; }
fail() { printf '[native-logic-test] ERROR: %s\n' "$*" >&2; exit 1; }

cleanup() {
  if [[ -n "${WORK_DIR}" && -d "${WORK_DIR}" ]]; then
    rm -rf "${WORK_DIR}"
  fi
}
trap cleanup EXIT

skip_or_fail() {
  local message="$1"
  if [[ "${YUNSHU_NATIVE_LOGIC_STRICT:-0}" == "1" ]]; then
    fail "${message} (strict mode)"
  fi
  log "SKIP: ${message}"
  exit 0
}

list_files() {
  # list_files <dir> <glob>
  local dir="$1" pattern="$2"
  [[ -d "${dir}" ]] || return 0
  find "${dir}" -maxdepth 1 -name "${pattern}" -type f 2>/dev/null | sort
}

ensure_work_dir() {
  WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/yunshu-native-logic.XXXXXX")"
}

resolve_kotlinc() {
  if [[ -n "${KOTLINC:-}" ]]; then
    [[ -x "${KOTLINC}" ]] || fail "KOTLINC is set but not executable: ${KOTLINC}"
    printf '%s\n' "${KOTLINC}"
    return 0
  fi
  if command -v kotlinc >/dev/null 2>&1; then
    command -v kotlinc
    return 0
  fi

  local zip="${KOTLIN_CACHE_DIR}/kotlin-compiler-${KOTLIN_VERSION}.zip"
  local home="${KOTLIN_CACHE_DIR}/kotlinc"
  if [[ ! -x "${home}/bin/kotlinc" ]]; then
    mkdir -p "${KOTLIN_CACHE_DIR}"
    if [[ ! -f "${zip}" ]]; then
      log "downloading kotlin-compiler-${KOTLIN_VERSION}.zip" >&2
      curl -fsSL --retry 3 -o "${zip}.part" \
        "https://github.com/JetBrains/kotlin/releases/download/v${KOTLIN_VERSION}/kotlin-compiler-${KOTLIN_VERSION}.zip"
      mv "${zip}.part" "${zip}"
    fi
    local actual
    actual="$(shasum -a 256 "${zip}" 2>/dev/null | awk '{print $1}' || sha256sum "${zip}" | awk '{print $1}')"
    if [[ "${actual}" != "${KOTLIN_SHA256}" ]]; then
      rm -f "${zip}"
      fail "kotlin compiler checksum mismatch: got ${actual}, expected ${KOTLIN_SHA256}"
    fi
    command -v unzip >/dev/null 2>&1 || fail "unzip is required to extract the Kotlin compiler"
    rm -rf "${home}"
    unzip -q "${zip}" -d "${KOTLIN_CACHE_DIR}"
    [[ -x "${home}/bin/kotlinc" ]] || fail "kotlin compiler extraction failed: ${home}/bin/kotlinc missing"
  fi
  printf '%s\n' "${home}/bin/kotlinc"
}

run_kotlin() {
  local logic_files test_files vector_files
  logic_files="$(list_files "${ANDROID_LOGIC_DIR}" '*.kt')"
  test_files="$(list_files "${ANDROID_TEST_DIR}" '*.kt')"
  vector_files="$(list_files "${VECTOR_DIR}" 'DisplayStateVectors.kt')"

  if [[ -z "${logic_files}" && -z "${test_files}" && -z "${vector_files}" ]]; then
    skip_or_fail "no Kotlin widget logic, tests, or vectors (mobile/android-widget/{logic,test}, testdata/widgets/generated)"
  fi
  if [[ -z "${logic_files}" ]]; then
    skip_or_fail "no Kotlin widget logic sources in ${ANDROID_LOGIC_DIR}"
  fi
  if [[ -z "${test_files}" ]]; then
    skip_or_fail "no Kotlin widget logic tests in ${ANDROID_TEST_DIR}"
  fi
  if [[ -z "${vector_files}" ]]; then
    skip_or_fail "no generated Kotlin vectors in ${VECTOR_DIR}"
  fi

  command -v java >/dev/null 2>&1 || fail "java is required to run the compiled Kotlin tests (set JAVA_HOME to a JDK 17+)"
  java -version >/dev/null 2>&1 || fail "no working Java runtime found (set JAVA_HOME to a JDK 17+)"
  local kotlinc_bin
  kotlinc_bin="$(resolve_kotlinc)"

  ensure_work_dir
  local jar="${WORK_DIR}/widget-logic-tests.jar"
  local sources
  sources="$(printf '%s\n%s\n%s\n' "${logic_files}" "${vector_files}" "${test_files}")"

  log "compiling with ${kotlinc_bin}"
  local kotlinc_log="${WORK_DIR}/kotlinc.log"
  # shellcheck disable=SC2086
  if ! "${kotlinc_bin}" ${sources} -include-runtime -d "${jar}" > "${kotlinc_log}" 2>&1; then
    grep -v '^warning:' "${kotlinc_log}" >&2 || true
    fail "kotlinc compilation failed"
  fi
  [[ -f "${jar}" ]] || fail "kotlinc did not produce ${jar}"

  log "running Kotlin widget logic tests"
  if grep -q 'package app\.yunshu\.widgets\.test' ${test_files} 2>/dev/null; then
    java -cp "${jar}" app.yunshu.widgets.test.DisplayLogicTestKt
  else
    java -jar "${jar}"
  fi
}

run_swift() {
  local logic_files test_files vector_files
  logic_files="$(list_files "${IOS_LOGIC_DIR}" 'WidgetDisplayLogic.swift')"
  test_files="$(list_files "${IOS_TEST_DIR}" '*.swift')"
  vector_files="$(list_files "${VECTOR_DIR}" 'DisplayStateVectors.swift')"

  if [[ -z "${logic_files}" && -z "${test_files}" && -z "${vector_files}" ]]; then
    skip_or_fail "no Swift widget logic, tests, or vectors (mobile/ios-widget/YunshuWidgets, testdata/widgets/generated)"
  fi
  if [[ -z "${logic_files}" ]]; then
    skip_or_fail "no Swift widget logic sources in ${IOS_LOGIC_DIR}/WidgetDisplayLogic.swift"
  fi
  if [[ -z "${test_files}" ]]; then
    skip_or_fail "no Swift widget logic tests in ${IOS_TEST_DIR}"
  fi
  if [[ -z "${vector_files}" ]]; then
    skip_or_fail "no generated Swift vectors in ${VECTOR_DIR}"
  fi

  command -v xcrun >/dev/null 2>&1 || fail "xcrun is required (macOS with Xcode command line tools)"

  ensure_work_dir
  local bin="${WORK_DIR}/widget-logic-tests"
  local sources
  sources="$(printf '%s\n%s\n%s\n' "${logic_files}" "${vector_files}" "${test_files}")"

  log "compiling with xcrun swiftc"
  # shellcheck disable=SC2086
  xcrun swiftc -parse-as-library -O -o "${bin}" ${sources}
  [[ -x "${bin}" ]] || fail "swiftc did not produce ${bin}"

  log "running Swift widget logic tests"
  "${bin}"
}

MODE="${1:-}"
case "${MODE}" in
  kotlin) shift; run_kotlin ;;
  swift) shift; run_swift ;;
  -h|--help|"") usage; [[ -n "${MODE}" ]] || exit 2; exit 0 ;;
  *) echo "error: unknown mode: ${MODE}" >&2; usage >&2; exit 2 ;;
esac
