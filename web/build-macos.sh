#!/bin/bash
# 构建 macOS 版桌面应用（云枢.app / DMG）及随附命令行工具（yunshu / yunshu-mcp），
# 并自动把离线字体第三方许可证 THIRD_PARTY_FONT_LICENSES.md 打包进 .app/Contents/Resources/。
set -euo pipefail

cd "$(dirname "$0")"

export PATH="/opt/homebrew/bin:$HOME/.bun/bin:$PATH"
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
export CGO_ENABLED=0

ARCH="${1:-$(uname -m)}"
case "$ARCH" in
  arm64|aarch64) ARCH="arm64" ;;
  x86_64|amd64) ARCH="amd64" ;;
esac

out="build/darwin-${ARCH}"
app_resources="$out/云枢.app/Contents/Resources"
mkdir -p build
stage=$(mktemp -d "$PWD/build/.macos-tools.XXXXXX")
trap 'rm -rf "$stage"' EXIT

echo "构建 darwin/${ARCH}（CGO_ENABLED=${CGO_ENABLED}）"
GOOS=darwin GOARCH="$ARCH" go -C ../cmd/yunshu build -o "$stage/yunshu" .
GOOS=darwin GOARCH="$ARCH" go -C ../cmd/yunshu-mcp build -o "$stage/yunshu-mcp" .

node_modules/.bin/mygo build -platform "darwin/${ARCH}"
mv "$stage/yunshu" "$stage/yunshu-mcp" "$out/"

if [[ -d "$app_resources" ]]; then
  cp ../THIRD_PARTY_FONT_LICENSES.md "$app_resources/THIRD_PARTY_FONT_LICENSES.md"
fi
cp ../THIRD_PARTY_FONT_LICENSES.md "$out/THIRD_PARTY_FONT_LICENSES.md"

echo "产物大小（字节）与 SHA-256"
for artifact in "$out"/*; do
  [[ -f "$artifact" ]] || continue
  wc -c "$artifact"
  shasum -a 256 "$artifact"
done
