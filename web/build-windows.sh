#!/bin/bash
# 构建 Windows 版（支持 macOS 交叉编译、Ubuntu Linux CI 交叉编译以及 Windows 原生构建，
# 全程 CGO_ENABLED=0，无需 cgo）。
#
# 固定 UTF-8 locale：makensis 生成 NSIS 安装包时按当前 locale 读取 .nsi，
# 若 locale 为 C 会因中文应用名（云枢）报 "Bad text encoding" 错误。
# 无论是否安装 makensis，都会产出便携版压缩包 yunshu-windows-${ARCH}.zip
# （含 云枢.exe、yunshu-cli.exe、yunshu-mcp.exe、THIRD_PARTY_FONT_LICENSES.md）及 SHA-256 清单；
# 安装了 makensis 时同步产出 NSIS 安装程序。
set -euo pipefail

cd "$(dirname "$0")"

export PATH="/opt/homebrew/bin:$HOME/.bun/bin:$PATH"
export CGO_ENABLED=0

APP_VERSION=$(node -e 'const s=require("fs").readFileSync("mygo.config.ts","utf8"); console.log((s.match(/version:\s*"([^"]+)"/)||[])[1]||"1.0.0")')
CONTRACT_HASH=$(node ../tools/update/contract-hash.mjs)
BUILD_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo "dev")
BUILD_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
UPDATER_LDFLAGS="-X yunshu/internal/updater.EngineVersion=${APP_VERSION} -X yunshu/internal/updater.BuiltInWebVersion=${APP_VERSION} -X yunshu/internal/updater.RPCContractHash=${CONTRACT_HASH} -X yunshu/internal/updater.BuildCommit=${BUILD_COMMIT} -X yunshu/internal/updater.BuildDate=${BUILD_DATE}"
export MYGO_LDFLAGS="${MYGO_LDFLAGS:+${MYGO_LDFLAGS} }${UPDATER_LDFLAGS}"

if [[ "$(uname -s)" == "Darwin" ]]; then
  export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
elif command -v locale >/dev/null 2>&1 && locale -a 2>/dev/null | grep -qi '^en_US\.utf-\?8$'; then
  export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
else
  export LANG=C.UTF-8 LC_ALL=C.UTF-8
fi

ARCH="${1:-amd64}"
if [[ $# -gt 0 ]]; then
  shift
fi
case "$ARCH" in
  amd64|x86_64) ARCH="amd64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *)
    echo "不支持的 Windows 架构: $ARCH（仅支持 amd64 / arm64）" >&2
    exit 2
    ;;
esac

sha256_file() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$@"
  else
    sha256sum "$@"
  fi
}

make_zip_archive() {
  local src_dir="$1"
  local zip_dest="$2"
  rm -f "$zip_dest"
  # Set the ZIP UTF-8 flag for 云枢.exe so Windows extracts the original name.
  if command -v python3 >/dev/null 2>&1; then
    python3 - "$src_dir" "$zip_dest" <<'PY'
import os, sys, zipfile
src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for root, _, files in os.walk(src):
        for name in sorted(files):
            full = os.path.join(root, name)
            rel = os.path.relpath(full, src)
            zf.write(full, rel)
PY
  elif command -v powershell.exe >/dev/null 2>&1; then
    local ps_src="$src_dir"
    local ps_dst="$zip_dest"
    if command -v cygpath >/dev/null 2>&1; then
      ps_src=$(cygpath -w "$src_dir")
      ps_dst=$(cygpath -w "$zip_dest")
    fi
    powershell.exe -NoProfile -Command "Compress-Archive -Path '${ps_src}\\*' -DestinationPath '${ps_dst}' -Force"
  else
    echo "错误：打包 $zip_dest 需要 python3 或 powershell.exe。" >&2
    exit 1
  fi
}

out="build/windows-${ARCH}"
mkdir -p build
stage=$(mktemp -d "$PWD/build/.windows-tools.XXXXXX")
trap 'rm -rf "$stage"' EXIT

if ! command -v makensis >/dev/null 2>&1; then
  echo "提示：未检测到 makensis（macOS 可执行 brew install makensis，Ubuntu 可执行 sudo apt-get install -y nsis）。" >&2
  echo "继续构建：将产出 云枢.exe、CLI/MCP 与便携包 yunshu-windows-${ARCH}.zip，跳过 NSIS 安装包。" >&2
fi

echo "构建 windows/${ARCH}（CGO_ENABLED=${CGO_ENABLED}，LANG=${LANG}）"
GOOS=windows GOARCH="$ARCH" go -C ../cmd/yunshu build -trimpath -ldflags "-s -w ${UPDATER_LDFLAGS}" -o "$stage/yunshu-cli.exe" .
GOOS=windows GOARCH="$ARCH" go -C ../cmd/yunshu-mcp build -trimpath -ldflags "-s -w ${UPDATER_LDFLAGS}" -o "$stage/yunshu-mcp.exe" .

# mygo 成功后会替换整个目标目录，再把 CLI/MCP 与离线字体开源许可证放到桌面程序旁。
if [[ -x "node_modules/.bin/mygo" ]]; then
  node_modules/.bin/mygo build -platform "windows/${ARCH}" "$@"
elif [[ -x "node_modules/.bin/mygo.exe" ]]; then
  node_modules/.bin/mygo.exe build -platform "windows/${ARCH}" "$@"
else
  bunx mygo build -platform "windows/${ARCH}" "$@"
fi

mv "$stage/yunshu-cli.exe" "$stage/yunshu-mcp.exe" "$out/"
cp ../THIRD_PARTY_FONT_LICENSES.md "$out/THIRD_PARTY_FONT_LICENSES.md"

desktop_exe="$out/云枢.exe"
if [[ ! -s "$desktop_exe" ]]; then
  echo "错误：未找到构建产物 $desktop_exe" >&2
  exit 1
fi

portable_stage="$stage/portable"
mkdir -p "$portable_stage"
cp "$desktop_exe" "$portable_stage/云枢.exe"
cp "$out/yunshu-cli.exe" "$portable_stage/yunshu-cli.exe"
cp "$out/yunshu-mcp.exe" "$portable_stage/yunshu-mcp.exe"
cp "$out/THIRD_PARTY_FONT_LICENSES.md" "$portable_stage/THIRD_PARTY_FONT_LICENSES.md"

portable_zip="$PWD/$out/yunshu-windows-${ARCH}.zip"
make_zip_archive "$portable_stage" "$portable_zip"

sums_file="$out/SHA256SUMS-windows-${ARCH}.txt"
rm -f "$sums_file"

echo "产物大小（字节）与 SHA-256："
(
  cd "$out"
  for artifact in *; do
    [[ -f "$artifact" ]] || continue
    [[ "$artifact" == SHA256SUMS*.txt ]] && continue
    bytes=$(wc -c < "$artifact" | tr -d ' ')
    line=$(sha256_file "$artifact")
    printf '%s\n' "$line" >> "SHA256SUMS-windows-${ARCH}.txt"
    printf '%12s  %s\n' "$bytes" "$line"
  done
)
echo "便携包已生成：$out/yunshu-windows-${ARCH}.zip"
echo "校验清单已写入：$sums_file"
