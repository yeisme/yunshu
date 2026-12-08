# Changelog

All notable changes to **云枢 Yunshu** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [2.3.0] — 2026-12-08

**跨平台公开发行版：瓷釉印章新图标（Icon C）、macOS Dock 与 Windows 一等体验、双平台自动化发版与 GitHub 开源就绪包。**

### Added
- **瓷釉印章图标体系（Icon C · Porcelain Seal）**：全新透明圆角 Apple 连续曲率超椭圆图标，完整覆盖 macOS HIG 10 层 Dock `AppIcon.icns`（824×824 视觉比例 + 柔光底影）、Windows 7 层 RGBA `icon.ico` 与 `icon.png`、Windows 彩色 32×32 系统托盘回退图标、macOS 单色模板托盘图标及 64×64 Web Favicon。
- **跨平台桌面外壳增强**：完善 macOS Dock 唤醒聚焦生命周期，系统托盘菜单新增「Agent 与连接」与「周期与目标」快捷入口。
- **Windows 一等桌面体验**：
  - 消除 Windows 标题栏多余的 macOS 交通灯留白，实现原生级顶栏对齐；
  - 快捷键标识按操作系统自动适配（macOS 显示 `⌘K` / `⌘V`，Windows/Linux 显示 `Ctrl K` / `Ctrl+V`）；
  - 「Agent 与连接 → 快速接入」模板卡新增 `macOS | Windows` 一键切换，完整覆盖 `%APPDATA%\Yunshu\yunshu.db`、`yunshu-cli.exe` / `yunshu-mcp.exe` 与 PowerShell 环境变量语法。
- **双平台 GitHub Release 自动化（`.github/workflows/package.yml`）**：打 `v*` 标签自动并行构建并发布 macOS（`.dmg`、`.app.zip`、`yunshu-darwin-arm64`、`yunshu-mcp-darwin-arm64`）与 Windows（`setup.exe` NSIS 安装程序、`yunshu-windows-amd64.zip` 便携包），自动汇总并校验统一 `SHA256SUMS.txt`。
- **开源社区与展示包**：全新中英双语 `README.md` / `README.en.md`、`docs/assets/` 高清压缩画廊、`CHANGELOG.md`、GitHub Issue/PR 模板，以及更新至 `v2.3.0` 的 `docs/PRODUCT_OVERVIEW.md`。

### Fixed
- **CI 流水线修复（`.github/workflows/ci.yml`）**：
  - 为 `audits` 任务补齐 `actions/setup-go@v7`，使 `web/cmd/preview` 真实 Go SQLite 预览服务可在 GitHub Actions `ubuntu-latest` 正常编译启动；
  - 统一 `go`、`audits`、`contracts`、`windows-go` 任务使用纯 Go `CGO_ENABLED=0`（移除依赖 CGo 的 `-race` 参数）；
  - 深色模式 CDP 审计补齐 `node tools/mobile-audit.mjs --dark`，实现 4/4 Dark 审计全覆盖。
- **流水 90 天图最右 X 轴刻度去重**：修复 `90 天` 视图下倒数第二个常规刻度与末日强制刻度（如 `11-29` / `11-30`）过近碰撞的问题。

---

## [2.2.3] — 2026-12-08

**3D 订阅实体票根弹簧动画与流水 90 天零留白图表升级。**

### Added
- **物理弹簧跳转引擎（`scrub-channel.ts` `animateTo`）**：统一驱动底部分页胶囊、同日切换芯片、「回到最近」、两侧预览卡及标尺 `×N` 角标的多帧连续 3D 扇形展开动画，并完整遵循系统减弱动效偏好。
- **3D 实体票根工艺精修**：沿 61% 撕裂虚线对齐左右半圆缺口，新增周期微标（月付/季付/年付）、纯整数分年化副行、品牌色变形分页胶囊指示器与中心卡悬停柔光投影。
- **「近 90 天每日」智能断轴与原比例切换**：当单日尖峰 `>= 3.5 × p90` 时默认启用断轴缩放并支持一键切换原比例。

### Fixed
- **「近 90 天每日」零留白满铺**：通过 `useContainerSize()` 实时测量容器高度，将 SVG 填充比提升至 `1.0000`，消除原先 ~200px 空白断层。
- 修复 `ChartUnitBar` 右侧参考线标签裁切与鼠标点击柱条误触发整框焦点环问题。

---

## [2.2.2] — 2026-12-08

**全站零频闪悬浮浮窗、同日多订阅聚簇与宽屏滚动决策流。**

### Added
- **全站零位移悬浮浮窗（`ChartFloatingTooltip` / `CategoryFloatingTooltip`）**：覆盖净值曲线、周期占比、帕累托分类分析、14 日 Agent 柱图等全站核心与分类图表，边缘自动防裁切翻向，真实鼠标悬停 `0px` 布局位移。
- **同日多订阅与扩展品牌矩阵**：新增中国联通、中国电信、RackNerd VPS、搬瓦工 VPS、Cloudflare、Vultr、DigitalOcean、Vercel、Claude Pro、ChatGPT、Cursor 等 OKLCH WCAG AA 品牌全卡，支持同日合计与一键切换芯片、`同日 2/3` 磨砂角标与标尺 `×N` 聚簇。
- **默认展开滚动决策流**：「这几天要你决定的」升级为与左侧 3D 舞台等高对齐的滚动详情列表，完整呈现试用转正、涨价预警、需手动续费与同日合扣信息。

---

## [2.2.1] — 2026-12-08

**全站 12 页面商业级精修与 3 项 P0 缺陷根治。**

### Fixed
- **房贷 / 分期试算首屏报错根治**：规范处理 `prepayment_minor == 0` 边界，首屏即完整渲染 360 期摊还表与利息汇总。
- **演示沙盒现金流瀑布与数据联动修复**：月度现金流瀑布、多目标统筹与演示小票预览全面接入隔离演示 SQLite。
- **消除桌面端 1,000Hz 顶栏槽位重渲染循环**：将 `TopbarSubnav` 拆分为独立状态与稳定 Setter Context，彻底解决储蓄目标多目标统筹面板骨架屏卡顿。

### Changed
- 升级 macOS 系统设置风格「跟随系统 / 浅色 / 深色」真实分屏缩略图预览；修复设置页侧栏残留高亮。
- `NativeBarChart` 新增整数刻度引擎（消除 `0.5` 笔账目），流水抽屉补齐淘宝等高频商户品牌卡与小票预览图，修复浅色模式订阅标尺对比度与 360px 窄屏分页圆点零溢出。

---

## [2.2.0] — 2026-12-07

**100× SQLite 极速引擎、`-81,008 LOC` 架构瘦身、零重型图库原生 SVG 与 Agent-First 商业闭环。**

### Added
- **SQLite 生产级 100× 引擎（Schema v23）**：启用 `WAL`、`64 MiB` 页缓存、`256 MiB` mmap、`ledger_entries_fts` Trigram FTS5 与 7 条覆盖复合索引；50,000 条真实账本实测 `SearchFast(">500")` 提速 **1,526×**（`0.56 ms`）、`SearchFast("阿里云")` 提速 **148.4×**（`0.60 ms`）、`CalendarMonth` 提速 **71.4×**（`0.69 ms`）。
- **独立「Agent 与连接」工作台（`#/agents`）**：14 日原生 SVG 写入/调用柱图、Argon2id 密钥保险箱、待人类审阅队列与 Claude / Codex / 飞书 + DeepSeek / CLI & SQLite 4 大一键复制接入模板。
- **双模远程 URL 票据证据**：CLI `yunshu ledger attach --url --mode archive|link` 与 MCP `attach_evidence_url`（后端 SSRF 严格防护、20 MiB 限制、支持一键外链转存本地保险库）。
- **月度中文消费热力日历与统一 Portal 日期选择器**：支持 4 档 OKLCH 热力、零消费冷静日统计与中文输入法快捷预设。
- **5 套离线 SIL OFL 1.1 商用字体与完整合规档案**：内置 `Inter`、`JetBrains Mono`、`Noto Sans SC`、`LXGW WenKai`、`Noto Serif SC`，零外部 CDN 请求，自动随安装包分发 `THIRD_PARTY_FONT_LICENSES.md`。
- **真实 Go HTTP RPC 预览服务（`web/cmd/preview`）**：取代历史假数据模拟器，所有预览与 4 项 CDP 审计均由真实隔离 SQLite 驱动。

### Removed
- 彻底移除 `echarts`、`recharts`、历史退役模块（`app/`、`server/`、`synchub`、`syncclient`、`render`）及假前端模拟器，累计净减 **81,008 行代码（-24.7%）**，前端非字体构建产物压缩至 **`847 KiB` gzip（-35.3%）**。
