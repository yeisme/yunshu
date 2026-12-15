#!/usr/bin/env bash
# Stage mobile/android-widget into the MyGo-generated :mygo Android library module.
#
# MyGo's project() writer only creates template files at build start and never
# deletes extra files, so pre-creating our own package/resource files *before*
# `mygo build` is enough for Gradle to pick them up (see design doc §4.5.3 /
# F10). This replaces the old `dist/mobile/android/overlay` copy step.
#
# Contract:
#   - Kotlin sources land in <host>/java/app/yunshu/widgets/  (test/ never copied)
#   - res/xml, res/drawable land in the matching host resource dirs
#   - res/values/strings.xml is renamed to yunshu_widget_strings.xml so it does
#     not overwrite the host's own strings.xml
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC_DIR="${YUNSHU_ANDROID_WIDGET_SRC:-${ROOT_DIR}/mobile/android-widget}"
HOST_MAIN="${YUNSHU_ANDROID_HOST_MAIN:-${ROOT_DIR}/web/.mygo/android/mygo/src/main}"
DRY_RUN=0
CHECK_ONLY=0
QUIET=0

usage() {
  cat <<'EOF'
Usage: tools/mobile/stage-android-widgets.sh [options]

Stage mobile/android-widget sources into the MyGo-generated :mygo module
(web/.mygo/android/mygo/src/main) before `mygo build`.

Options:
  --src <dir>      Widget source directory (default: mobile/android-widget)
  --host <dir>     Host main source set (default: web/.mygo/android/mygo/src/main)
  --check-only     Validate source tree and staging target writability, stage nothing
  --dry-run        Print the staging plan without touching the filesystem
  --quiet          Only print errors
  -h, --help       Show this help message

Environment:
  YUNSHU_ANDROID_WIDGET_SRC   Same as --src
  YUNSHU_ANDROID_HOST_MAIN    Same as --host
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --src)
      [[ $# -ge 2 ]] || { echo "error: --src requires a directory argument" >&2; exit 2; }
      SRC_DIR="$2"; shift 2 ;;
    --host)
      [[ $# -ge 2 ]] || { echo "error: --host requires a directory argument" >&2; exit 2; }
      HOST_MAIN="$2"; shift 2 ;;
    --check-only) CHECK_ONLY=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --quiet) QUIET=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

log() {
  [[ "${QUIET}" -eq 1 ]] || printf '[stage-android-widgets] %s\n' "$*"
}

fail() {
  printf '[stage-android-widgets] ERROR: %s\n' "$*" >&2
  exit 1
}

[[ -d "${SRC_DIR}" ]] || fail "widget source directory not found: ${SRC_DIR}"

JAVA_DIR="${HOST_MAIN}/java/app/yunshu/widgets"
XML_DIR="${HOST_MAIN}/res/xml"
DRAWABLE_DIR="${HOST_MAIN}/res/drawable"
VALUES_DIR="${HOST_MAIN}/res/values"

# Never stage test sources: they must stay out of the app APK.
collect_kotlin() {
  local file
  for file in "${SRC_DIR}"/*.kt; do
    [[ -f "${file}" ]] && printf '%s\n' "${file}"
  done
  if [[ -d "${SRC_DIR}/logic" ]]; then
    for file in "${SRC_DIR}/logic"/*.kt; do
      [[ -f "${file}" ]] && printf '%s\n' "${file}"
    done
  fi
  return 0
}

KOTLIN_LIST="$(collect_kotlin)"
[[ -n "${KOTLIN_LIST}" ]] || fail "no Kotlin sources found under ${SRC_DIR}"
KOTLIN_COUNT="$(printf '%s\n' "${KOTLIN_LIST}" | wc -l | tr -d ' ')"

XML_LIST="$(find "${SRC_DIR}/res/xml" -maxdepth 1 -name '*.xml' 2>/dev/null | sort || true)"
DRAWABLE_LIST="$(find "${SRC_DIR}/res/drawable" -maxdepth 1 -name '*.xml' 2>/dev/null | sort || true)"
XML_COUNT="$(printf '%s' "${XML_LIST}" | grep -c . || true)"
DRAWABLE_COUNT="$(printf '%s' "${DRAWABLE_LIST}" | grep -c . || true)"
STRINGS_FILE="${SRC_DIR}/res/values/strings.xml"

log "source: ${SRC_DIR}"
log "host  : ${HOST_MAIN}"
log "plan  : ${KOTLIN_COUNT} kotlin, ${XML_COUNT} res/xml, ${DRAWABLE_COUNT} res/drawable, strings.xml -> res/values/yunshu_widget_strings.xml"
log "test/ sources are excluded by contract"

if [[ "${CHECK_ONLY}" -eq 1 ]]; then
  [[ -f "${STRINGS_FILE}" ]] || fail "missing widget strings resource: ${STRINGS_FILE}"
  # The staging target itself does not exist before the first `mygo build`, so
  # probe the nearest existing ancestor for writability.
  probe="${HOST_MAIN}"
  while [[ ! -d "${probe}" ]]; do
    parent="$(dirname "${probe}")"
    [[ "${parent}" == "${probe}" ]] && fail "cannot resolve an existing ancestor of ${HOST_MAIN}"
    probe="${parent}"
  done
  [[ -w "${probe}" ]] || fail "staging target is not writable: ${probe}"
  log "check-only passed (staging target writable via ${probe})"
  exit 0
fi

if [[ "${DRY_RUN}" -eq 1 ]]; then
  log "(dry-run) rm -rf ${JAVA_DIR} ${XML_DIR}/yunshu_widget_*.xml ${DRAWABLE_DIR}/ic_ys_*.xml ${VALUES_DIR}/yunshu_widget_strings.xml"
  log "(dry-run) mkdir -p ${JAVA_DIR} ${XML_DIR} ${DRAWABLE_DIR} ${VALUES_DIR}"
  printf '%s\n' "${KOTLIN_LIST}" | while read -r file; do
    log "(dry-run) cp ${file} -> ${JAVA_DIR}/$(basename "${file}")"
  done
  if [[ -n "${XML_LIST}" ]]; then
    printf '%s\n' "${XML_LIST}" | while read -r file; do
      log "(dry-run) cp ${file} -> ${XML_DIR}/$(basename "${file}")"
    done
  fi
  if [[ -n "${DRAWABLE_LIST}" ]]; then
    printf '%s\n' "${DRAWABLE_LIST}" | while read -r file; do
      log "(dry-run) cp ${file} -> ${DRAWABLE_DIR}/$(basename "${file}")"
    done
  fi
  log "(dry-run) cp ${STRINGS_FILE} -> ${VALUES_DIR}/yunshu_widget_strings.xml"
  exit 0
fi

[[ -f "${STRINGS_FILE}" ]] || fail "missing widget strings resource: ${STRINGS_FILE}"

# Drop previously staged copies so removed upstream files cannot linger.
rm -rf "${JAVA_DIR}"
rm -f "${XML_DIR}"/yunshu_widget_*.xml 2>/dev/null || true
rm -f "${DRAWABLE_DIR}"/ic_ys_*.xml 2>/dev/null || true
rm -f "${VALUES_DIR}/yunshu_widget_strings.xml" 2>/dev/null || true

mkdir -p "${JAVA_DIR}" "${XML_DIR}" "${DRAWABLE_DIR}" "${VALUES_DIR}"

printf '%s\n' "${KOTLIN_LIST}" | while read -r file; do
  cp "${file}" "${JAVA_DIR}/"
done
if [[ -n "${XML_LIST}" ]]; then
  printf '%s\n' "${XML_LIST}" | while read -r file; do
    cp "${file}" "${XML_DIR}/"
  done
fi
if [[ -n "${DRAWABLE_LIST}" ]]; then
  printf '%s\n' "${DRAWABLE_LIST}" | while read -r file; do
    cp "${file}" "${DRAWABLE_DIR}/"
  done
fi
cp "${STRINGS_FILE}" "${VALUES_DIR}/yunshu_widget_strings.xml"

staged_kotlin="$(find "${JAVA_DIR}" -maxdepth 1 -name '*.kt' | wc -l | tr -d ' ')"
staged_xml="$(find "${XML_DIR}" -maxdepth 1 -name 'yunshu_widget_*.xml' | wc -l | tr -d ' ')"
log "staged ${staged_kotlin} kotlin files -> ${JAVA_DIR}"
log "staged ${staged_xml} widget xml files -> ${XML_DIR}"
log "staged strings -> ${VALUES_DIR}/yunshu_widget_strings.xml"

if [[ "${staged_kotlin}" -ne "${KOTLIN_COUNT}" ]]; then
  fail "kotlin staging mismatch: expected ${KOTLIN_COUNT}, found ${staged_kotlin}"
fi

log "done"
