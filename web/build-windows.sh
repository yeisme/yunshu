#!/bin/bash
# 构建 Windows 版（可在 macOS 上交叉构建，无需 cgo 与 Windows 机器）。
#
# 为什么需要这个脚本而不是直接 mygo build：
# makensis 生成 NSIS 安装包时按当前 locale 读生成的 .nsi 脚本。LANG 为空时
# 它按 C locale 解析，遇到应用名里的中文（云枢）会报
#   Bad text encoding: installer.nsi:4
# 然后中止。设成 UTF-8 locale 即可。本脚本把它固定下来，避免依赖调用者的
# shell 环境。
set -euo pipefail

cd "$(dirname "$0")"

export PATH="/opt/homebrew/bin:$HOME/.bun/bin:$PATH"
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
export CGO_ENABLED=0

ARCH="${1:-amd64}"
out="build/windows-${ARCH}"
mkdir -p build
stage=$(mktemp -d "$PWD/build/.windows-tools.XXXXXX")
trap 'rm -rf "$stage"' EXIT

if ! command -v makensis >/dev/null 2>&1; then
  echo "缺少 makensis，安装 NSIS 安装包需要它：brew install makensis" >&2
  echo "继续构建，只会产出 exe，不产出安装包。" >&2
fi

echo "构建 windows/${ARCH}（LANG=${LANG}）"
GOOS=windows GOARCH="$ARCH" go -C ../cmd/yunshu build -o "$stage/yunshu-cli.exe" .
GOOS=windows GOARCH="$ARCH" go -C ../cmd/yunshu-mcp build -o "$stage/yunshu-mcp.exe" .
# mygo 成功后会替换整个目标目录，再把两个独立命令行工具与离线字体开源许可证放到桌面程序旁。
node_modules/.bin/mygo build -platform "windows/${ARCH}"
mv "$stage/yunshu-cli.exe" "$stage/yunshu-mcp.exe" "$out/"
cp ../THIRD_PARTY_FONT_LICENSES.md "$out/THIRD_PARTY_FONT_LICENSES.md"

echo "产物大小（字节）与 SHA-256"
for artifact in "$out"/*; do
  [[ -f "$artifact" ]] || continue
  wc -c "$artifact"
  shasum -a 256 "$artifact"
done
