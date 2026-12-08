# 云枢 Yunshu v1.0.0

云枢把收支、订阅、预算和资产记录在本机 SQLite 账本中。打开桌面应用，先新建一个账户，再记一笔支出，或导入银行、微信、支付宝的 CSV。待确认的记录可逐笔核对，确认后计入报表。

[English](README.en.md) · [在线互动展厅](https://yeisme.github.io/yunshu/) · [产品总览](docs/PRODUCT_OVERVIEW.md) · [更新日志](CHANGELOG.md)

## 安装桌面应用

从同一版发行页下载对应系统的文件和 `SHA256SUMS.txt`。核对下载文件的 SHA-256 后安装。[v1.0.0 发行页](https://github.com/yeisme/yunshu/releases/tag/v1.0.0)

| 系统 | 安装方式 |
| --- | --- |
| macOS 13 及以上 | Apple Silicon 和 Intel 共用 `yunshu-1.0.0.dmg`。打开后将「云枢」拖到「应用程序」，也可解压同版 `.app.zip`。 |
| Linux amd64 / arm64 | Debian 或 Ubuntu 用 `sudo apt install ./yunshu_1.0.0_amd64.deb`，Fedora 用 `sudo dnf install ./yunshu-1.0.0-1.x86_64.rpm`。ARM 机器选择文件名带 `arm64` 的 DEB 或 `aarch64` 的 RPM。应用从系统菜单启动。 |
| Windows x64 | 运行 `yunshu-1.0.0-windows-amd64-setup.exe`。便携版可将 `yunshu-windows-amd64.zip` 解压到同一目录，再打开「云枢.exe」。压缩包还含 CLI 和 MCP。 |

Linux 用户也可以按当前用户安装。以下为 amd64 示例，arm64 将文件名中的架构改为 `arm64`。GTK 3 与 WebKitGTK 4.1 需要由系统提供。

```sh
archive=yunshu-1.0.0-linux-amd64.tar.gz
tar -xzf "$archive" install.sh
sh ./install.sh "$archive"
```

在 Arch Linux 上，把同架构的压缩包与 `PKGBUILD-amd64` 或 `PKGBUILD-arm64` 放在同一目录，运行 `makepkg -p PKGBUILD-amd64 -si`（ARM 替换为对应文件名）。

## 本机账本与脚本

| 系统 | 默认账本 |
| --- | --- |
| macOS | `~/Library/Application Support/Yunshu/yunshu.db` |
| Linux | `~/.config/Yunshu/yunshu.db`。设置了 `XDG_CONFIG_HOME` 时使用该目录下的 `Yunshu/yunshu.db`。 |
| Windows | `%APPDATA%\Yunshu\yunshu.db` |

桌面端可以导出备份。CLI 与 MCP 可用 `--db` 指定账本。金额以最小货币单位保存，例如人民币 38.50 元存为 3850 分。只读分析可用 `sqlite3 -readonly`，记账和确认操作通过云枢执行，以便留存审计记录。

在 Linux 上可将独立工具安装到用户目录。确认 `~/.local/bin` 已加入终端的 PATH。

```sh
mkdir -p ~/.local/bin
install -m 755 yunshu-linux-amd64 ~/.local/bin/yunshu
install -m 755 yunshu-mcp-linux-amd64 ~/.local/bin/yunshu-mcp
yunshu ledger add --amount 38.50 --merchant "午餐" --dry-run
```

macOS 对应文件为 `yunshu-darwin-universal` 和 `yunshu-mcp-darwin-universal`，安装时分别命名为 `yunshu` 和 `yunshu-mcp`。在「Agent 与连接」签发 CLI 或 MCP 专用密钥，按系统复制配置，并填写工具的实际位置。MCP 通过标准输入输出连接客户端。账目预览核对无误后可用 `--yes` 保存至待确认队列。[CLI 与 MCP 接口](spec/agent-api.md)

## 从源码构建

需要 Go 1.27.3、Bun 1.4.5 和 Node.js 26。先在 `web/` 执行 `bun install --frozen-lockfile`。按目标系统选择一条构建命令，产物在 `web/build/`。生成 DMG 需要 macOS，生成 Windows 安装器需要 NSIS。

```sh
bash web/build-macos.sh universal
bash web/build-linux.sh amd64
bash web/build-windows.sh amd64
```

在仓库根目录运行 `CGO_ENABLED=0 ./tools/gate/run.sh` 检查 Go、前端、浏览器交互与仓库契约。[门禁说明](tools/gate/README.md) · [贡献指南](CONTRIBUTING.md) · [安全策略](SECURITY.md) · [MIT 许可证](LICENSE) · [随附字体的许可证](THIRD_PARTY_FONT_LICENSES.md)
