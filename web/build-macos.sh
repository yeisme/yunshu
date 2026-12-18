#!/bin/bash
# 构建 macOS 版桌面应用（云枢.app / DMG）及随附命令行工具（yunshu / yunshu-mcp），
# 校验 AppIcon.icns 与 THIRD_PARTY_FONT_LICENSES.md 已打包进 .app/Contents/Resources/，
# 并生成相对路径 SHA-256 校验清单供商业分发与 GitHub Release 使用。
set -euo pipefail

cd "$(dirname "$0")"

export PATH="/opt/homebrew/bin:$HOME/.bun/bin:$PATH"
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
export CGO_ENABLED=0

APP_VERSION=$(node -e 'const s=require("fs").readFileSync("mygo.config.ts","utf8"); console.log((s.match(/version:\s*"([^"]+)"/)||[])[1]||"1.0.0")')
CONTRACT_HASH=$(node ../tools/update/contract-hash.mjs)
BUILD_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "dev")
BUILD_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
UPDATER_LDFLAGS="-X yunshu/internal/updater.EngineVersion=${APP_VERSION} -X yunshu/internal/updater.BuiltInWebVersion=${APP_VERSION} -X yunshu/internal/updater.RPCContractHash=${CONTRACT_HASH} -X yunshu/internal/updater.BuildCommit=${BUILD_COMMIT} -X yunshu/internal/updater.BuildDate=${BUILD_DATE}"
export MYGO_LDFLAGS="${MYGO_LDFLAGS:+${MYGO_LDFLAGS} }${UPDATER_LDFLAGS}"

ARCH="${1:-$(uname -m)}"
if [[ $# -gt 0 ]]; then
  shift
fi
case "$ARCH" in
  arm64|aarch64) ARCH="arm64" ;;
  x86_64|amd64) ARCH="amd64" ;;
  universal) ;;
  *)
    echo "不支持的 macOS 架构: $ARCH（仅支持 arm64 / amd64 / universal）" >&2
    exit 2
    ;;
esac

out="build/darwin-${ARCH}"
app_bundle="$out/云枢.app"
app_resources="$app_bundle/Contents/Resources"
mkdir -p build
stage=$(mktemp -d "$PWD/build/.macos-tools.XXXXXX")
trap 'rm -rf "$stage"' EXIT

echo "构建 darwin/${ARCH}（CGO_ENABLED=${CGO_ENABLED}）"
if [[ "$ARCH" == universal ]]; then
  lipo_tool=$(command -v lipo || command -v llvm-lipo || xcrun --find lipo 2>/dev/null) || {
    echo "Universal packaging requires lipo or llvm-lipo. Install Xcode Command Line Tools or LLVM." >&2
    exit 1
  }
fi

for tool in yunshu yunshu-mcp; do
  if [[ "$ARCH" == universal ]]; then
    for slice in arm64 amd64; do
      GOOS=darwin GOARCH="$slice" go -C "../cmd/$tool" build -trimpath -ldflags "-s -w ${UPDATER_LDFLAGS}" -o "$stage/$tool-$slice" .
    done
    "$lipo_tool" -create "$stage/$tool-arm64" "$stage/$tool-amd64" -output "$stage/$tool"
    "$lipo_tool" "$stage/$tool" -verify_arch arm64 x86_64
  else
    GOOS=darwin GOARCH="$ARCH" go -C "../cmd/$tool" build -trimpath -ldflags "-s -w ${UPDATER_LDFLAGS}" -o "$stage/$tool" .
  fi
done

if [[ -x "node_modules/.bin/mygo" ]]; then
  node_modules/.bin/mygo build -platform "darwin/${ARCH}" "$@"
else
  bunx mygo build -platform "darwin/${ARCH}" "$@"
fi

mv "$stage/yunshu" "$stage/yunshu-mcp" "$out/"

if [[ ! -d "$app_resources" ]]; then
  echo "错误：未找到应用资源目录 $app_resources" >&2
  exit 1
fi

# Verify the signed bundle as packaged in the DMG.
cmp resources/icons/AppIcon.icns "$app_resources/AppIcon.icns"
cmp ../THIRD_PARTY_FONT_LICENSES.md "$app_resources/THIRD_PARTY_FONT_LICENSES.md"
cp ../THIRD_PARTY_FONT_LICENSES.md "$out/THIRD_PARTY_FONT_LICENSES.md"

sums_file="$out/SHA256SUMS-macos-${ARCH}.txt"
rm -f "$sums_file"

echo "已校验应用包资源："
echo "  - $app_resources/AppIcon.icns ($(wc -c < "$app_resources/AppIcon.icns" | tr -d ' ') bytes)"
echo "  - $app_resources/THIRD_PARTY_FONT_LICENSES.md ($(wc -c < "$app_resources/THIRD_PARTY_FONT_LICENSES.md" | tr -d ' ') bytes)"

echo "产物大小（字节）与 SHA-256："
(
  cd "$out"
  for artifact in *; do
    [[ -f "$artifact" ]] || continue
    [[ "$artifact" == SHA256SUMS*.txt ]] && continue
    bytes=$(wc -c < "$artifact" | tr -d ' ')
    line=$(shasum -a 256 "$artifact")
    printf '%s\n' "$line" >> "SHA256SUMS-macos-${ARCH}.txt"
    printf '%12s  %s\n' "$bytes" "$line"
  done
  shasum -a 256 -c "SHA256SUMS-macos-${ARCH}.txt"
)
echo "校验清单已写入：$sums_file"
