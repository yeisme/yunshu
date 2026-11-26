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
: "${LANG:=en_US.UTF-8}"
export LANG
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

ARCH="${1:-amd64}"

if ! command -v makensis >/dev/null 2>&1; then
  echo "缺少 makensis，安装 NSIS 安装包需要它：brew install makensis" >&2
  echo "继续构建，只会产出 exe，不产出安装包。" >&2
fi

echo "构建 windows/${ARCH}（LANG=${LANG}）"
node_modules/.bin/mygo build -platform "windows/${ARCH}"

echo
echo "产物："
ls -la "build/windows-${ARCH}/"
