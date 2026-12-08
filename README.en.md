# Yunshu v1.0.0

Yunshu keeps spending, subscriptions, budgets and assets in a local SQLite ledger. Start by creating an account, then record an expense or import a bank, WeChat Pay or Alipay CSV. Review pending entries before including them in reports.

[简体中文](README.md) · [Interactive showcase](https://yeisme.github.io/yunshu/) · [Product overview](docs/PRODUCT_OVERVIEW.md) · [Changelog](CHANGELOG.md)

## Install the desktop app

Download the package for your OS and the matching `SHA256SUMS.txt`. Compare the SHA-256 of each downloaded file with its entry in the manifest before installing it. [v1.0.0 release](https://github.com/yeisme/yunshu/releases/tag/v1.0.0)

| System | Installation |
| --- | --- |
| macOS 13 or later | Apple Silicon and Intel use the same `yunshu-1.0.0.dmg`. Open it and drag 云枢 to Applications, or extract the matching `.app.zip`. |
| Linux amd64 or arm64 | On Debian or Ubuntu run `sudo apt install ./yunshu_1.0.0_amd64.deb`. On Fedora run `sudo dnf install ./yunshu-1.0.0-1.x86_64.rpm`. For ARM choose the `arm64` DEB or `aarch64` RPM. Launch Yunshu from the applications menu. |
| Windows x64 | Run `yunshu-1.0.0-windows-amd64-setup.exe`. For a portable installation, extract `yunshu-windows-amd64.zip` into a folder and open 云枢.exe. The ZIP also includes the CLI and MCP server. |

For a per-user Linux installation, install GTK 3 and WebKitGTK 4.1 through your distribution. For arm64, change the architecture in the archive name below.

```sh
archive=yunshu-1.0.0-linux-amd64.tar.gz
tar -xzf "$archive" install.sh
sh ./install.sh "$archive"
```

On Arch Linux, place the archive and the matching `PKGBUILD-amd64` or `PKGBUILD-arm64` in the same directory. Run `makepkg -p PKGBUILD-amd64 -si`, substituting the arm64 filename on ARM.

## Ledger and command-line tools

| System | Default database |
| --- | --- |
| macOS | `~/Library/Application Support/Yunshu/yunshu.db` |
| Linux | `~/.config/Yunshu/yunshu.db`, or `$XDG_CONFIG_HOME/Yunshu/yunshu.db` if set |
| Windows | `%APPDATA%\Yunshu\yunshu.db` |

Export backups from the desktop app. The CLI and MCP server accept `--db` to select a database. Amounts use integer minor units, so CNY 38.50 is stored as 3850. Use `sqlite3 -readonly` for queries. Submit changes through Yunshu to record them in its audit log.

Install the standalone Linux tools in a directory on your PATH. For example, with `~/.local/bin` on PATH, run the following.

```sh
mkdir -p ~/.local/bin
install -m 755 yunshu-linux-amd64 ~/.local/bin/yunshu
install -m 755 yunshu-mcp-linux-amd64 ~/.local/bin/yunshu-mcp
yunshu ledger add --amount 38.50 --merchant "Lunch" --dry-run
```

On macOS, install `yunshu-darwin-universal` as `yunshu` and `yunshu-mcp-darwin-universal` as `yunshu-mcp`. In Agent 与连接, issue a key for the CLI or MCP, copy the configuration for your OS and enter the installed path. MCP clients connect over standard input and output. After checking a ledger preview, replace `--dry-run` with `--yes` to save the pending entry. [CLI and MCP reference](spec/agent-api.md)

## Build from source

Use Go 1.27.3, Bun 1.4.5 and Node.js 26. Run `bun install --frozen-lockfile` in `web/` first. From the repository root, choose one packaging command. The output is under `web/build/`. Creating a DMG requires macOS. Creating the Windows installer requires NSIS.

```sh
bash web/build-macos.sh universal
bash web/build-linux.sh amd64
bash web/build-windows.sh amd64
```

Run `CGO_ENABLED=0 ./tools/gate/run.sh` to check the Go modules, frontend, browser interactions and repository contracts. [Gate guide](tools/gate/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Font licenses](THIRD_PARTY_FONT_LICENSES.md)
