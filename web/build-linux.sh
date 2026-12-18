#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export CGO_ENABLED=0
# Keep macOS extended attributes out of archives read by Linux tar.
export COPYFILE_DISABLE=1

APP_VERSION=$(node -e 'const s=require("fs").readFileSync("mygo.config.ts","utf8"); console.log((s.match(/version:\s*"([^"]+)"/)||[])[1]||"1.0.0")')
CONTRACT_HASH=$(node ../tools/update/contract-hash.mjs)
BUILD_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "dev")
BUILD_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
UPDATER_LDFLAGS="-X yunshu/internal/updater.EngineVersion=${APP_VERSION} -X yunshu/internal/updater.BuiltInWebVersion=${APP_VERSION} -X yunshu/internal/updater.RPCContractHash=${CONTRACT_HASH} -X yunshu/internal/updater.BuildCommit=${BUILD_COMMIT} -X yunshu/internal/updater.BuildDate=${BUILD_DATE}"
export MYGO_LDFLAGS="${MYGO_LDFLAGS:+${MYGO_LDFLAGS} }${UPDATER_LDFLAGS}"

arch=${1:-amd64}
if (( $# )); then shift; fi
case "$arch" in
  amd64|arm64) ;;
  *) echo "Expected Linux architecture amd64 or arm64, got $arch" >&2; exit 2 ;;
esac

out="$PWD/build/linux-$arch"
mkdir -p build
stage=$(mktemp -d "$PWD/build/.linux-tools.XXXXXX")
trap 'rm -rf "$stage"' EXIT
for tool in yunshu yunshu-mcp; do
  GOOS=linux GOARCH="$arch" go -C "../cmd/$tool" build -trimpath -ldflags "-s -w ${UPDATER_LDFLAGS}" -o "$stage/$tool-linux-$arch" .
done
node_modules/.bin/mygo build -platform "linux/$arch" "$@"

cd "$out"
# MyGo uses the slug "yunshu" for the GUI. Keep the separate CLI arch-qualified.
mv "$stage/yunshu-linux-$arch" "$stage/yunshu-mcp-linux-$arch" .
test -x yunshu
test -s install.sh
cmp ../../../THIRD_PARTY_FONT_LICENSES.md THIRD_PARTY_FONT_LICENSES.md

shopt -s nullglob
archives=(yunshu-*-linux-"$arch".tar.gz)
debs=(*.deb)
rpms=(*.rpm)
icons=(yunshu-*x*.png)
[[ ${#archives[@]} == 1 && ${#debs[@]} == 1 && ${#rpms[@]} == 1 && ${#icons[@]} -gt 0 ]] || {
  echo "Missing or ambiguous Linux package files in $out" >&2; exit 1;
}
archive=${archives[0]}
# makepkg extracts the archive before package(). Carry its icon inputs and
# the offline installer inside that same download on both architectures.
gzip -dc "$archive" > "$stage/desktop.tar"
tar -rf "$stage/desktop.tar" install.sh "${icons[@]}"
gzip -n -c "$stage/desktop.tar" > "$archive"
if command -v sha256sum >/dev/null; then sha=(sha256sum); else sha=(shasum -a 256); fi
digest=$("${sha[@]}" "$archive")
awk -v archive="$archive" -v digest="${digest%% *}" '
  /^source=/ { print "source=(" archive ")"; source++; next }
  /^sha256sums=/ { print "sha256sums=(" digest ")"; sums++; next }
  { print }
  END { if (source != 1 || sums != 1) exit 1 }
' PKGBUILD > "$stage/PKGBUILD"
mv "$stage/PKGBUILD" PKGBUILD

manifest="SHA256SUMS-linux-$arch.txt"
"${sha[@]}" "$archive" "${debs[0]}" "${rpms[0]}" PKGBUILD "yunshu-linux-$arch" \
  "yunshu-mcp-linux-$arch" yunshu install.sh THIRD_PARTY_FONT_LICENSES.md > "$manifest"
"${sha[@]}" -c "$manifest"
