# 云枢 Yunshu v2.3.0 — 产品总览

> **本地优先 · Agent 驱动的新一代个人财富工作台**
>
> 把数据主权彻底交还给用户本机 SQLite，把繁琐记账交给外部 AI Agent 与自动化工作流，把最终判断权与克制美学留给人类。

---

## 1. 产品定位与核心价值

传统个人记账软件往往在两端失衡：云端 SaaS 应用绑架个人财务隐私、靠年费订阅锁定数据；手工表格工具则录入成本高、难以接入现代 AI 工作流。

**云枢 Yunshu v2.3.0** 面向注重数据主权、跨币种资产视图与 AI 效率闭环的个人、开发者及独立创作者，提供一套**零云端依赖、原生拥抱 MCP / CLI 生态、兼顾 macOS 与 Windows 一等体验**的桌面个人财富工作台：

| 核心维度 | 传统云端记账 App | 云枢 Yunshu v2.3.0 |
| :--- | :--- | :--- |
| **数据主权** | 强制注册账号，账本托管于厂商云端 | **100% 本机单文件 SQLite（Schema v23）**，零云端锁定，随时只读 SQL 直查与 `.ysarchive.zip` 离线归档 |
| **AI 协作方式** | 封闭内置聊天框，重复付 API 费 | **Agent-First 开放接口**：68 工具 Stdio MCP Server + 原生 `yunshu` CLI，直接接入用户自己的 Claude / Codex / DeepSeek / 飞书机器人 |
| **记账精度与可信度** | 浮点估算、自动入账难以追责 | **纯整数分（`amount_minor`）零浮点误差** + **人类待确认防线** + 仅追加 SHA-256 审计链（`audit_events`） |
| **性能与离线体验** | 重型 Electron、加载慢、依赖在线字体 CDN | **SQLite WAL + FTS5 亚毫秒检索（5 万条流水 `< 1 ms`）** + `847 KiB` gzip 纯原生 SVG + 5 套离线 SIL OFL 1.1 商用字体 |
| **视觉与跨平台工艺** | 模板化图表堆砌、表单繁冗 | **瓷釉印章 Icon C** + OKLCH 3D 实体订阅票根 + 零频闪磨砂浮窗 + macOS Dock / Windows 11 原生级体验 |

---

## 2. Agent-First 生态：让外部 AI 为你打工，由你拍板入账

云枢不强迫用户购买昂贵的内置 AI 套餐，而是提供工业级的本地 Agent 连接枢纽（**「Agent 与连接」独立中心**）：

- **68 工具标准 MCP Server (`yunshu-mcp`)**：支持 Claude Desktop、Claude Code、Codex CLI、Cursor 等主流客户端 Stdio 直连，提供覆盖记账、分类、多币种结算、订阅、资产负债、预算、多目标统筹与归档的 68 项结构化工具。
- **原生命令行工具 (`yunshu`)**：面向终端用户、自动化脚本与外部机器人（如 **飞书 + DeepSeek** 消息流）：
  - `yunshu ledger add` 写入结构化账目至待审队列；
  - `yunshu ledger attach --url <url> --mode archive|link` 支持**双模远程凭证**——默认经过严格 SSRF 校验（封禁内网/回环/链路本地/元数据地址与非法跳转、20 MiB 上限与魔数校验）抓取并安全落盘本地保险库（`archive`），也支持轻量外链引用并随时一键转存本地（`promote`）。
- **跨平台一键接入模板**：内置 `macOS | Windows` 切换面板，自动输出对应系统的二进制路径、默认账本路径（`~/Library/Application Support/Yunshu/yunshu.db` 与 `%APPDATA%\Yunshu\yunshu.db`）及 Shell / PowerShell 环境变量示例。
- **四重安全与人类审阅防线**：
  - **Argon2id 加密密钥保险箱**：按渠道（MCP / CLI）签发独立密钥，支持暂停、吊销与一键全局熔断（Kill Switch）；
  - **R / D / C 权限交集模型**：读（Read）、草稿写入（Draft）、高风险确认（Confirm）严格隔离；
  - **待人类审阅队列**：Agent 写入默认进入 `pending` 队列，不污染已确认报表，支持键盘 `J / K / C / X` 极速分拣与撤销；
  - **14 日可观测性看板**：按日整数刻度写入柱图、单密钥调用统计与最新审计轨迹一目了然。

---

## 3. 100× 本机 SQLite 引擎架构

云枢采用纯 Go SQLite（`modernc.org/sqlite`，`CGO_ENABLED=0`）完成深度性能与精度重构：

- **SQLite 生产级调优**：开启 `WAL` 并发日志、`synchronous=NORMAL`、64 MiB 页缓存、256 MiB 内存映射与 7 条多维覆盖复合索引。
- **FTS5 三元组（Trigram）亚毫秒检索**：支持中英文商户名、备注、订单号与内联金额表达式（如 `>500`、`$USD`、`!待确认`、`!凭证`）。在 50,000 条真实体量账本下实测：
  - `SearchFast(">500")`：`848.34 ms → 0.56 ms`（**1,526×**）
  - `SearchFast("阿里云")`：`89.64 ms → 0.60 ms`（**148.4×**）
  - `CalendarMonth("2026-11")`：`49.23 ms → 0.69 ms`（**71.4×**）
  - `SubscriptionForecastFast`：**`0.038 ms`（38 µs 热响应）**
- **严格整数会计口径**：全链路（SQLite → Go 引擎 → 前端整数分渲染）以 `int64` 最小货币单位存储金额，原生支持人民币、美元、港币、欧元、日元（零小数）等多币种原币入账与实时/实付人民币结算锁定，统一锚定 `Asia/Shanghai` 业务日切日。
- **本机离线票据识别**：macOS 桌面端集成纯离线 Apple Vision OCR，粘贴截图（macOS `⌘V` / Windows `Ctrl+V`）即可自动填充空白金额、商户与日期，数据永不出本机。

---

## 4. 博物馆级视觉与交互工艺

- **零外部重型图表依赖与零频闪浮窗**：全面移除 `echarts` 与 `recharts`，全部趋势图、90 天智能断轴日支出柱图、环形图、帕累托归因与净值堆叠图均由轻量级原生 SVG 引擎驱动（前端非字体产物仅 `847 KiB` gzip），配备防裁切磨砂浮窗（真实悬停 `0px` 位移）。
- **OKLCH 3D 实体订阅票根卡组**：品牌全卡渐变 + 84 px 无框单色品牌主徽标 + 220 px 低对比角标水印 + 61% 撕裂虚线与左右半圆缺口；支持同日多订阅聚簇芯片、标尺 `×N` 角标、多帧物理弹簧跳转动画与宽屏默认展开滚动决策流。
- **月度中文热力日历与多目标规划**：支持按支出、收入、净流切换 4 档 OKLCH 热力强度并统计「零消费冷静日」；规划中心提供实时月度现金流瀑布、多目标资金池冲突统筹与 360 期房贷/分期摊还试算。
- **macOS & Windows 一等桌面体验**：
  - 瓷釉印章透明圆角图标（Icon C），配齐 macOS HIG 10 层 `AppIcon.icns` 与 Windows 7 层 `icon.ico`；
  - Windows 标题栏零冗余交通灯留白，全站快捷键按 OS 自适应显示（`⌘K / ⌘V` ↔ `Ctrl K / Ctrl+V`）；
  - 系统托盘新增「Agent 与连接」「周期与目标」快捷入口，macOS 支持 Dock 激活一键回前台。

---

## 5. 数据主权、桌面规格与商用字体合规

### 桌面平台与发布规格

- **支持平台**：macOS（Apple Silicon / Intel）与 Windows（x64），采用原生 Go（`CGO_ENABLED=0`）+ 轻量原生 WebView（MyGo）架构，无需 Electron 重型运行时。
- **发行物形态**：macOS 提供 `.dmg`、`.app.zip` 与独立 CLI/MCP 二进制；Windows 提供 NSIS `setup.exe` 安装包与 `yunshu-windows-amd64.zip` 便携包，全部附带 `SHA256SUMS.txt` 与完整离线字体许可证。
- **数据备份与迁移**：内置一键完整性校验、`VerifyAuditChain` 审计链核验、SQLite 快照备份、`.ysarchive.zip` 离线全量归档恢复与 CSV / JSON 导出，零厂商锁定。
- **首次使用零负担**：全新真实账本提供清晰 3 步冷启动引导，同时内置与真实账本物理隔离的「演示沙盒」，随时一键体验完整 12 个月财务视图并切回真实账本。

### 商业分发字体合规（100% SIL OFL 1.1 · 零外部 CDN）

云枢随应用离线内置以下 5 套开源商用字体，运行时**不向任何外部字体 CDN 发起网络请求**，完全符合开源与商业软件打包分发合规要求（完整许可证与版权声明见仓库根目录 [THIRD_PARTY_FONT_LICENSES.md](../THIRD_PARTY_FONT_LICENSES.md)）：

| 字体家族 | 版本 | 离线打包形态 | 开源许可 |
| :--- | :--- | :--- | :--- |
| **Inter** | `v4.1` | Regular / Medium / SemiBold / Bold（完整西文与等宽财务数字） | SIL OFL 1.1 |
| **JetBrains Mono** | `v2.304` | Regular / Medium / SemiBold（代码、配置与审计编号） | SIL OFL 1.1 |
| **Noto Sans SC（思源黑体）** | `v2.004` | Regular / SemiBold（3,786 常用简体汉字离线子集 + 本机完整体优先） | SIL OFL 1.1 |
| **LXGW WenKai（霞鹜文楷）** | `v1.530` | Regular / Medium（3,786 常用简体汉字离线子集，遵循作者 Web 字体附加许可） | SIL OFL 1.1 |
| **Noto Serif SC（思源宋体）** | `v2.003` | Regular / SemiBold（3,786 常用简体汉字离线子集 + 本机完整体优先） | SIL OFL 1.1 |

用户可在「设置 → 外观与字体」自由切换以上字体方案（含系统原生字体），并随时在「关于云枢」中查阅完整授权档案。
