# Windows 支持设计 v1

## 范围

云枢 Windows 版沿用现有 Go + MyGo + SQLite 架构。MyGo 不需要 cgo，`modernc.org/sqlite` 是纯 Go SQLite 实现，因此桌面壳和同步客户端可以从 macOS 交叉构建为 `windows/amd64`。Windows 的凭据存储单独编译进 `internal/syncclient/custody_windows.go`，不会把 macOS 的 `/usr/bin/security` 路径带进 Windows 二进制。

凭据后端按平台拆分如下。

| 平台 | 实现 | `TokenCustody.Mode()` | 持久化边界 |
| --- | --- | --- | --- |
| Darwin | `custody_darwin.go`，macOS 登录 Keychain | `keychain` | 通过 `/usr/bin/security` 读写，refresh token 不进文件或 SQLite |
| Windows | `custody_windows.go`，Windows DPAPI | `windows_dpapi` | `CryptProtectData` 绑定当前 Windows 用户，密文写入当前用户 registry，refresh token 不进文件或 SQLite |
| 其他 | `custody_other.go` | `unsupported_platform` | 拒绝持久化，避免静默降级为明文文件 |

Windows registry 的 service 和 account 只用于生成 SHA-256 子键、值名和 DPAPI optional entropy。registry 中保存的值是 DPAPI 密文，删除和读取缺失项分别保持与现有 KeychainStore 一致的幂等和 `ErrKeychainItemNotFound` 语义。access token 仍只驻留进程内存。

同步客户端在没有显式配置时也按编译目标填充设备元数据。Darwin 默认 `macos`，Windows 默认 `windows`，其他平台默认 `other`，所以 Windows 注册不会伪装成 macOS 设备。

## 构建

在 macOS 工作站上执行以下命令可以做交叉编译和桌面打包。

```sh
export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH
cd internal
GOOS=windows GOARCH=amd64 go build ./syncclient/

cd ../web
bun run build
node_modules/.bin/mygo build -platform windows/amd64
```

`web/resources/icon.png` 是现有 1024×1024 应用图标。MyGo 的 Windows `winres` 阶段从这个 PNG 派生 PE 图标资源和 `.ico`，NSIS 通过 `makensis` 生成安装包。macOS 工作站需要先安装 `makensis`，例如 `brew install makensis`。构建输出位于 `web/build/windows-amd64/`，其中包括 `云枢.exe` 和 `yunshu-setup-0.2.0-amd64.exe`，具体文件名以 MyGo 当前版本输出为准。

## 差异和诚实边界

Windows 使用 DPAPI 的用户配置文件绑定，复制 registry 密文到另一个 Windows 用户不能解密。卸载应用不会替用户删除 registry 项，登出路径会调用 `KeychainStore.Delete` 清理当前账户的密文。

本设计和 macOS 交叉构建只能证明源码可编译、资源可打包以及安装器脚本可生成，不能证明 Windows 真机上的 WebView、DPAPI 用户配置文件迁移、安装/卸载快捷方式和系统缩放行为。没有 Windows 真机、真实 DPAPI 轮换和安装器执行日志前，发布状态必须继续标注为“Windows 构建可用，真机验收未完成”。
