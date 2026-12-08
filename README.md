<div align="center">

<img src="docs/assets/yunshu-icon.png" width="112" height="112" alt="云枢 Yunshu Icon" />

# 云枢 · Yunshu

**本地优先 · Agent 驱动的新一代个人财富工作台**

**简体中文** · [English](README.en.md) · [在线交互体验页](https://yeisme.github.io/yunshu/) · [产品总览](docs/PRODUCT_OVERVIEW.md) · [更新日志](CHANGELOG.md)

[![Release v2.3.0](https://img.shields.io/badge/Release-v2.3.0-2563EB?style=flat-square)](https://github.com/yeisme/yunshu/releases)
[![CI](https://github.com/yeisme/yunshu/actions/workflows/ci.yml/badge.svg)](https://github.com/yeisme/yunshu/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-111827?style=flat-square)](https://github.com/yeisme/yunshu/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-16A34A?style=flat-square)](LICENSE)
[![SQLite FTS5](https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-0F766E?style=flat-square)](#2-100-本地极速引擎)
[![68 MCP Tools](https://img.shields.io/badge/MCP-68%20Tools-7C3AED?style=flat-square)](spec/agent-api.md)

<br />

<img src="docs/assets/hero-recurring-dark.jpg" width="100%" alt="云枢 Yunshu — 3D 品牌订阅票根与周期决策工作台（深色模式）" />

<sub><i>图：3D 品牌订阅票根与弹簧动效标尺、同日多订阅与待决策动态（演示沙盒数据，100% 本地 Go SQLite 驱动）</i></sub>

</div>

---

## 为什么是云枢？(Why Yunshu)

传统个人记账工具长期分裂在两个极端：**云端 SaaS** 要求注册账号、托管财务隐私并靠年费锁定数据；**手工表格** 虽然自由，却录入繁琐且难以接入现代 AI Agent 工作流。

**云枢（Yunshu）** 把数据主权彻底交还给本机单文件 SQLite，把繁琐记账与票据整理交给外部 AI Agent（Claude / Codex / DeepSeek / 飞书机器人），把最终拍板权与买断级桌面视觉工艺留给人类。

| 维度 | 传统云端记账 App | 云枢 Yunshu `v2.3.0` |
| :--- | :--- | :--- |
| **数据主权** | 强制注册账号，账本锁死在厂商云端 | **100% 本机单文件 SQLite（Schema v23）**，零云端依赖，随时只读 SQL 直查与 `.ysarchive.zip` 离线全量归档 |
| **AI 协作范式** | 封闭内置聊天框，重复收订阅/API 费 | **Agent-First 开放底座**：68 工具 Stdio MCP Server + 原生 `yunshu` CLI + 人类待审队列 |
| **账本精度与风控** | 浮点误差、自动入账难以追责 | **全链路 `int64` 整数分（`amount_minor`）** + `Asia/Shanghai` 固定切日 + SHA-256 防篡改审计链 |
| **性能与离线体验** | 重型 Electron、网页卡顿、依赖在线字体 CDN | **纯 Go（`CGO_ENABLED=0`）+ 原生 WebView**，5 万条流水 `< 1 ms` 检索，零 ECharts/Recharts，5 套离线商用字体 |
| **跨平台桌面工艺** | 模板化图表堆砌、表单臃肿 | **OKLCH 3D 品牌票根**、零频闪磨砂浮窗、月度热力日历、macOS Dock 与 Windows 11 原生级细节 |

---

### 1. Agent-First 原生记账闭环

云枢不内置昂贵的封闭 AI 付费框，而是提供工业级本地连接枢纽（独立 **`Agent 与连接`** 工作台）：

- **68 工具标准 MCP Server（`yunshu-mcp`）**：纯本机 Stdio 直连，原生适配 Claude Desktop、Claude Code、Codex CLI、Cursor 等客户端，覆盖流水、账户、多币种汇率、投资组合、周期订阅、预算现金流、多目标统筹、归类规则、异常巡检与加密归档。
- **原生命令行工具（`yunshu`）**：面向终端脚本与自动化工作流（如 **飞书 + DeepSeek**），支持 `--json`、`--dry-run` 与双模远程票据归档 `yunshu ledger attach --url <url> --mode archive|link`（`archive` 经 Go 后端严格 SSRF 防护抓图落盘，`link` 保留外链并支持一键转存本地）。
- **四重人类防线**：
  1. **Argon2id 密钥保险箱**：按 MCP / CLI 渠道签发独立 Key，支持暂停、吊销与一键全局熔断（Kill Switch）；
  2. **R / D / C 权限隔离**：只读（`R`）、草稿写入（`D`）、高风险确认（`C`）严格分离，`C` 级操作强制要求一次性人工确认令牌；
  3. **待人类审阅队列**：Agent 写入默认进入 `pending` 队列，不污染已确认报表，支持键盘 `J / K / C / X` 极速核对；
  4. **14 日可观测性看板**：按日写入/调用柱图、分密钥统计与只追加操作审计轨迹一目了然。

<details open>
<summary><b>一键接入：Claude Desktop / Codex CLI / 飞书 + DeepSeek 工作流示例</b></summary>

#### Claude Desktop / Cursor / Claude Code（`claude_desktop_config.json` / `.mcp.json`）

```json
{
  "mcpServers": {
    "yunshu": {
      "command": "/usr/local/bin/yunshu-mcp",
      "args": ["--db", "~/Library/Application Support/Yunshu/yunshu.db"],
      "env": {
        "YUNSHU_AGENT_KEY": "<在云枢「Agent 与连接」签发的 ys_mcp_... 密钥>"
      }
    }
  }
}
```

> Windows 用户将 `command` 设为 `yunshu-mcp.exe`（或完整路径 `C:\\Program Files\\Yunshu\\yunshu-mcp.exe`），`--db` 设为 `%APPDATA%\\Yunshu\\yunshu.db`（或省略 `--db` 自动定位默认账本）。

#### Codex CLI 一行注册

```bash
codex mcp add yunshu --env YUNSHU_AGENT_KEY="<ys_mcp_...>" -- \
  yunshu-mcp --db "~/Library/Application Support/Yunshu/yunshu.db"
```

#### 飞书 + DeepSeek (`dsh`) 日常自动记账闭环

```bash
export YUNSHU_AGENT_KEY="<ys_cli_...>"

# 1. 写入待审阅队列（纯整数分 3850 = ¥38.50，不绕过人类确认）
yunshu ledger add \
  --amount-minor 3850 --currency CNY --direction expense \
  --merchant "星巴克" --occurred-at "2026-12-08T12:30:00+08:00" \
  --note "飞书消息 · DeepSeek 结构化提取"

# 2. 附挂远程票据链接并经 SSRF 防护自动落盘归档（也可使用 --mode link）
yunshu ledger attach \
  --entry "<返回的 entry_id>" \
  --url "https://files.example.com/receipts/2026-12-08.jpg" \
  --mode archive --role receipt
```

</details>

---

### 2. 100× 本地极速引擎

基于纯 Go SQLite（`modernc.org/sqlite`，`CGO_ENABLED=0`）深度调优：`WAL` 模式、`64 MiB` 页缓存、`256 MiB` mmap、`FTS5 Trigram` 全文索引与 7 条覆盖复合索引。以下为 **50,000 条真实体量账目** 的实测前后对比：

| 压测场景（50,000 条 SQLite 账目） | 优化前（热） | 云枢实测（冷 / 热） | 提速倍数 | 核心优化 |
| :--- | ---: | ---: | ---: | :--- |
| `SearchFast(">500")`（18,085 命中） | `848.34 ms` | **`0.75 / 0.56 ms`** | **1,526×** | 覆盖索引 `idx_ledger_occurred_amt` |
| `SearchFast("阿里云")`（223 命中） | `89.64 ms` | **`1.03 / 0.60 ms`** | **148.4×** | SQLite FTS5 Trigram 全文索引 |
| `SearchFast("星巴克")`（672 命中） | `70.28 ms` | **`1.79 / 0.84 ms`** | **83.4×** | SQLite FTS5 Trigram 全文索引 |
| `CalendarMonth("2026-11")`（30 天热力聚合） | `48.82 ms` | **`0.69 / 0.79 ms`** | **71.4×** | 覆盖索引单次分组聚合 |
| 40K 已确认流水全表分页（200 页） | `15,823 ms` | **`713 / 670.6 ms`** | **23.6×** | 消除 200 次 TEMP B-TREE 排序 |
| `SubscriptionForecastFast` | *新增直查* | **`0.102 / 0.038 ms`** | **38 µs 热响应** | 零流水扫描周期索引 |

- **零重型图表库**：彻底移除 `echarts` 与 `recharts`，全站 100% 由轻量级纯原生无障碍 SVG 引擎驱动，前端非字体构建产物仅 **`847 KiB` gzip**。
- **极简架构底座**：`v2.2.0` 净删 **81,008 行**历史冗余代码与假预览模拟器，所有测试与 CDP 审计均由真实 Go SQLite 服务驱动。

---

### 3. 博物馆级桌面视觉工艺

- **品牌全卡 3D 订阅票根**：OKLCH WCAG AA（`>= 4.5:1`）品牌渐变、实体半圆票根缺口与撕裂虚线、同日多订阅聚簇芯片、物理弹簧多帧跳转动画与宽屏滚动决策流。
- **零频闪悬浮图表系统**：全站净值曲线、90 天智能断轴日支出、帕累托分类归因、14 日 Agent 柱图均配备边缘防裁切磨砂浮窗（`0px` 布局位移）。
- **月度热力日历与多目标规划**：4 级 OKLCH 消费热力图 + 零消费冷静日、月度现金流瀑布、多目标资金池冲突统筹与 360 期房贷/分期试算。
- **macOS & Windows 原生级细节**：透明连续曲率瓷釉印章图标（Icon C）、macOS 原生明暗分屏主题缩略图、跨平台快捷键自适应（`⌘K / ⌘V` ↔ `Ctrl K / Ctrl+V`），内置 5 套离线 **SIL OFL 1.1** 商用字体（零外部 CDN 请求）。

---

### 4. 100% 本地数据主权

- **单文件 SQLite + 纯整数分会计口径**：全链路以 `int64` 最小货币单位（`amount_minor`）计算，原生支持人民币、美元、港币、欧元、日元等多币种原币入账与结算汇率锁定。
- **防篡改审计与可验证归档**：内置仅追加 SHA-256 哈希链（`audit_events` + `VerifyAuditChain`）、已确认账目禁物理删除保护（仅允许冲正），支持一键导出含数据库、票据证据与校验清单的 `.ysarchive.zip` 离线归档包。
- **隔离演示沙盒**：首次启动无需配置即可一键切换 12 个月完整演示沙盒体验全部功能，与真实账本物理隔离。

---

## 界面实拍画廊（Visual Showcase）

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/hero-recurring-light.jpg" alt="同日多订阅 3D 品牌票根（浅色）" />
      <br />
      <b>周期与目标（浅色）</b>：同日 3 项多订阅聚簇、中国联通 3D 实体票根、×3 标尺角标与滚动决策流
    </td>
    <td width="50%">
      <img src="docs/assets/hero-agents-light.jpg" alt="独立 Agent 与连接工作台" />
      <br />
      <b>Agent 与连接枢纽</b>：14 日写入趋势整数柱图、飞书 + DeepSeek CLI 与 Claude MCP 密钥审计
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/hero-overview-dark.jpg" alt="总览页面（深色）" />
      <br />
      <b>财务总览（深色）</b>：零依赖原生 SVG 智能断轴日支出、100% 来源覆盖环与待确认队列
    </td>
    <td width="50%">
      <img src="docs/assets/hero-planning-light.jpg" alt="规划与工具 — 月度现金流瀑布与分类归因" />
      <br />
      <b>规划与工具</b>：实时月度现金流瀑布、消费偏离提醒与帕累托核心支出集中度分析
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/hero-accounts-hover.jpg" alt="账户与净值 — 磨砂悬浮浮窗" />
      <br />
      <b>账户与净值</b>：净值曲线与零频闪磨砂明细浮窗、多资产类别堆叠与多币种敞口视图
    </td>
    <td width="50%">
      <img src="docs/assets/hero-settings-dark.jpg" alt="设置 — macOS 原生明暗主题与离线字体" />
      <br />
      <b>系统级偏好设置</b>：macOS 原生明/暗/跟随系统窗体预览、自定义强调色与 5 套离线商用字体
    </td>
  </tr>
</table>

---

## 安装与快速开始（Install & Quickstart）

### 方式一：下载预编译发行版（推荐）

前往 [GitHub Releases](https://github.com/yeisme/yunshu/releases) 下载对应平台产物，并可对照同目录 `SHA256SUMS.txt` 校验完整性：

#### macOS（Apple Silicon / Intel）

1. 下载 `yunshu-<version>-arm64.dmg`（或 `.app.zip`），将 **`云枢.app`** 拖入 `/Applications`。
2. **首次打开提示（开源未公证构建）**：社区开源发行版采用 Ad-hoc 签名，未经过 Apple 付费公证；若 macOS Gatekeeper 提示「已损坏」或「无法验证开发者」，在终端执行一次以下命令即可正常启动：
   ```bash
   xattr -cr /Applications/云枢.app
   ```
3. 如需配套终端与 MCP 工具，下载 `yunshu-darwin-arm64` 与 `yunshu-mcp-darwin-arm64`：
   ```bash
   mkdir -p ~/.local/bin
   mv yunshu-darwin-arm64 ~/.local/bin/yunshu
   mv yunshu-mcp-darwin-arm64 ~/.local/bin/yunshu-mcp
   chmod +x ~/.local/bin/yunshu ~/.local/bin/yunshu-mcp
   ```

#### Windows（x64）

1. 下载安装包 **`yunshu-<version>-windows-amd64-setup.exe`**，或免安装便携版 **`yunshu-windows-amd64.zip`**（内含 `云枢.exe`、`yunshu-cli.exe`、`yunshu-mcp.exe` 与 `THIRD_PARTY_FONT_LICENSES.md`）。
2. **首次运行提示（SmartScreen）**：未购买商业 EV 代码签名证书的开源构建可能触发 Windows Defender SmartScreen 提示，点击「**更多信息（More info）** → **仍要运行（Run anyway）**」即可。
3. 将解压后的 `yunshu-cli.exe` 与 `yunshu-mcp.exe` 所在目录加入系统 `PATH`，即可在 PowerShell / Claude Desktop / Codex CLI 中直接调用。

#### 默认本机账本路径

| 平台 | 默认账本路径（可通过 `--db` 或 `YUNSHU_DB` 覆盖） |
| :--- | :--- |
| **macOS** | `~/Library/Application Support/Yunshu/yunshu.db` |
| **Windows** | `%APPDATA%\Yunshu\yunshu.db` |
| **Linux** | `~/.config/Yunshu/yunshu.db` |

---

### 方式二：从源码构建（Build from Source）

#### 前置依赖

- **Go**：`1.27.3+`（全程 `CGO_ENABLED=0` 纯 Go 构建，无需 C 编译器）
- **Bun**：`1.4.5+`（管理 `web/bun.lock` 前端依赖与单测）
- **Node.js**：`26+`（运行统一验证门禁与无头 Chrome CDP 审计）
- **可选**：`makensis`（NSIS，用于生成 Windows `.exe` 安装程序；无此工具也可产出便携版 `.zip`）

#### 开发预览与打包

```bash
# 1. 安装前端依赖并启动 Web 开发服务器
cd web && bun install --frozen-lockfile && bun run dev:web

# 2. 启动 MyGo 原生桌面端开发模式
cd web && bun run dev

# 3. 一键打包 macOS 桌面应用 + DMG + CLI + MCP（自动嵌入字体许可证）
cd web && bash ./build-macos.sh

# 4. 一键交叉打包 Windows x64 桌面应用 + NSIS 安装包 + CLI + MCP（CGO_ENABLED=0）
cd web && bash ./build-windows.sh amd64
```

#### 运行统一验证门禁与单测

```bash
# 全量门禁：4 个 Go 模块（CGO_ENABLED=0）+ 前端 typecheck/test/build + 4 项真 Go CDP 审计 + 8 项仓库契约
./tools/gate/run.sh

# 快速门禁（适合开发过程中秒级回归）
./tools/gate/run.sh --fast

# 单独运行 Go 模块测试（遵循纯 Go SQLite 约定：始终 CGO_ENABLED=0，不使用 -race）
cd internal && CGO_ENABLED=0 go test ./...
```

---

## 仓库架构（`v2.3.0` Repository Architecture）

| 目录 | 职责说明 |
| :--- | :--- |
| `internal/` | Go 领域核心：纯 Go SQLite 存储（Schema v23，WAL + FTS5）、整数分账本与多币种引擎、周期订阅与现金流规划、房贷试算、Argon2id Agent 密钥保险箱、SSRF 远程票据归档、SHA-256 防篡改审计链与 `.ysarchive.zip` 备份恢复，以及共享桌面绑定层（`internal/desktop`） |
| `web/` | React 19 + TypeScript + Tailwind CSS v4 前端工作台、零依赖原生 SVG 图表库、MyGo 跨平台桌面壳（`web/main.go`、`web/tray.go`、`web/mygo.config.ts`）、真实 Go HTTP RPC 预览服务（`web/cmd/preview`）与 4 项无头 Chrome CDP 审计脚本（`web/tools/`） |
| `cmd/yunshu/` | 原生命令行工具（支持人类可读与 `--json` 输出、`--dry-run` 预演、远程票据 `ledger attach --url` 与密钥管理） |
| `cmd/yunshu-mcp/` | 68 工具标准 Stdio MCP Server（R / D / C 分级权限隔离、一次性人工确认令牌与资源级访问控制） |
| `spec/` | 领域模型、金额/时区/聚合口径与 Agent API（CLI / MCP）权威规格文档 |
| `tools/gate/` | 本地统一验证门禁（`run.sh`、3 泳道 DAG 并行调度、8 项自动化仓库契约守卫与 Git Hooks） |
| `docs/` | 产品总览（[PRODUCT_OVERVIEW.md](docs/PRODUCT_OVERVIEW.md)）、视觉参考系与发版展示素材（`docs/assets/`） |

---

## 离线字体授权与开源文档（Licenses & Docs）

云枢内置 **Inter**、**JetBrains Mono**、**Noto Sans SC（思源黑体）**、**LXGW WenKai（霞鹜文楷）** 与 **Noto Serif SC（思源宋体）** 共 5 套 **SIL OFL 1.1** 开源商用字体（零外部字体 CDN 请求），并自动随 macOS / Windows 发行包附带完整许可证档案。

- [产品总览与商业规格](docs/PRODUCT_OVERVIEW.md)
- [版本更新日志](CHANGELOG.md)
- [Agent API（CLI & 68 MCP Tools）规格](spec/agent-api.md)
- [验证门禁与契约守卫说明](tools/gate/README.md)
- [第三方离线字体许可证（SIL OFL 1.1）](THIRD_PARTY_FONT_LICENSES.md)
- [贡献指南](CONTRIBUTING.md)
- [安全模型与负责任漏洞披露](SECURITY.md)
- [开源许可（MIT License）](LICENSE)

---

<div align="center">

<sub>Built with pure Go (<code>CGO_ENABLED=0</code>), SQLite WAL + FTS5, React 19, and native SVG craft. Licensed under the <a href="LICENSE">MIT License</a>.</sub>

</div>
