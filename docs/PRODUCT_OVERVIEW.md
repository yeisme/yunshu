# 云枢 Yunshu v1.0.0

云枢用本机 SQLite 记录个人收支、账户余额、订阅和预算。首次打开桌面端，从新建账户或导入 CSV 开始。想先看票根、图表与连接配置，可以打开浏览器里的互动展厅。[在线互动展厅](https://yeisme.github.io/yunshu/)

## 从第一笔记录开始

1. 新建账户，填写币种与余额。手动记一笔支出，或导入银行、微信和支付宝账单。
2. 在待确认队列核对日期、金额、账户和分类。可附加票据，再确认入账。
3. 在今日概览检查本月收支。周期视图列出扣款日期，预算视图按分类汇总支出，资产视图显示净值变化。

## 接入本地工具

「Agent 与连接」提供 macOS、Linux、Windows 三组配置，可用于 Claude、Cursor、Codex CLI 或处理飞书账单的脚本。CLI 和 MCP 使用各自签发的密钥；MCP 通过标准输入输出传输请求。用 CLI 添加支出时可以先预览，提交后仍可在桌面端核对。接口支持按权限读取、写入草稿和确认操作。[接口与权限说明](../spec/agent-api.md)

SQLite 使用 WAL 处理并发读写。金额使用整数最小货币单位，已确认记录用于报表，审计事件按哈希串联。可以在设置中导出备份，通过备份清单核对文件大小和 SHA-256。只读分析可用标准 SQLite 工具打开账本。

## 桌面发行

| 平台 | 安装 |
| --- | --- |
| macOS 13 及以上 | 打开 Universal DMG，将云枢拖入「应用程序」，或解压应用 ZIP。桌面、CLI 与 MCP 均覆盖 Apple Silicon 和 Intel。 |
| Linux amd64 / arm64 | 用系统包管理器安装 DEB 或 RPM。也可从 tar.gz 提取 install.sh，以当前用户安装。Arch Linux 可用同架构的 PKGBUILD 和压缩包运行 makepkg。 |
| Windows x64 | 运行 NSIS 安装程序，或解压便携 ZIP 后运行「云枢.exe」。便携目录含 CLI 和 MCP。 |

每版附带 SHA-256 校验清单。桌面端随附 Inter、JetBrains Mono、Noto Sans SC、LXGW WenKai 和 Noto Serif SC 五套离线字体。[安装与默认账本路径](../README.md) · [v1.0.0 发行页](https://github.com/yeisme/yunshu/releases/tag/v1.0.0) · [字体授权](../THIRD_PARTY_FONT_LICENSES.md)
