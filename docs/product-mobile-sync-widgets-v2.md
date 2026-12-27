# 云枢（Yunshu）移动端体验、数据同步与手机小组件 v2 产品方案

> 撰写角色：产品决策与总调度（Agy）  
> 基线分支：`main`（`799587e`）· 工作分支：`feat/mobile-sync-widgets-v2`  
> 目标读者：统一架构与视觉设计师（Claude Opus Plan 模式），用于输出统一的技术架构、接口契约、小组件视觉规范与施工切片。

---

## 1. 一句话产品目标

先彻底消除当前真实记账中的 3 个高频摩擦（手工记账被强塞进待确认、手工来源滞后假告警、CLI 记账后小组件快照陈旧），再以**「今天就能在手机上零门槛用起来（PWA + Tailscale/LAN + 实时快照 API）」**和**「原生 Android APK / iOS WidgetKit 旗舰级桌面小组件体验」**双轨推进，让云枢从“电脑端本地账本”升级为“手机随手记、多端实时 E2EE 同步、桌面一瞥即知的个人财务中枢”。

---

## 2. 现状盘点与痛点诊断（基于真实账本实测）

1. **已具备的 75% 基础设施**
   - 服务端与同步：`yunshud` + `internal/synchub`（零注册 Argon2id/HKDF/AES-256-GCM 盲中继、SSE 推送、`--enable-web` PWA 网关、`/v1/shortcuts/quick-capture`）、`internal/syncclient`（全实体推拉、3-way 字段合并、冲突抽屉、TLS 指纹锁定、系统钥匙串托管）。
   - 小组件骨架：`internal/widgets`（`WidgetSnapshotV1`）+ `internal/mobilebridge` + `mobile/ios-widget/`（WidgetKit + LockScreen + iOS 18 Control + AppIntents）+ `mobile/android-widget/`（Jetpack Glance + Quick Settings Tile + shortcuts.xml）+ 应用内 `WidgetGalleryPreview`。
2. **实测暴露的 3 个立即阻碍日常使用的真实问题（P0 清理修复）**
   - **P0-1 手工/移动端快记强塞「待确认」**：`MobileQuickEntrySheet.tsx` 与 `EntryFormDialog.tsx` 写死 `status: "pending"`，本人随手记或已安排好的支出每次都要去待确认队列再确认一遍，形成高摩擦噪音；
   - **P0-2 `MonthSpend()` 狂刷每日手工源假告警**：每次手工记账新建按天 `src_manual_YYYY-MM-DD`，导致 `internal/ledger/ledger.go` `MonthSpend()` 把过去每一天都判成“只覆盖到 YYYY-MM-DD”，持续刷屏 18+ 条假告警并把数据状态错误降级为 `partial`；
   - **P0-3 CLI 写入与同步后小组件快照失步**：用户大量日常记账通过 `yunshu` CLI（及自动化助手）完成，但 CLI 写入未刷新 `widget_snapshot.json`，导致桌面/小组件长期停留在几天前的旧数据。
3. **手机使用、同步与小组件的 4 个核心产品断层**
   - **断层 A：手机快记缺失真实账户与常用金额能力**：`MobileQuickEntrySheet` 不能选账户（如微信/支付宝/招行卡）、不能切币种、没有常用金额快选与“直接确认入账”开关。
   - **断层 B：PWA 弱网/地铁场景下直接丢单**：`web/public/sw.js` 仅缓存静态壳，无离线写队列；网络抖动时手机记一笔直接失败。
   - **断层 C：无原生 App 时手机小组件拿不到快照**：当前缺少面向外部小组件/自动化（Android KWGT/Tasker/HTTP Shortcuts、iOS Scriptable/快捷指令）的鉴权只读快照接口 `GET /v1/widgets/snapshot`，且当前开发机无 Xcode/Android SDK，尚无 CI 自动出 Android APK 流水线。
   - **断层 D：手机小组件视觉与信息层级停留在“功能骨架”**：缺少云枢标志性的温暖纸感/金属财务仪表视觉语言、缺少**预算时间进度参考游标**（消费进度 vs 本月已过天数）、缺少可交互快捷操作、缺少「每日可花额度」与「同步状态微指示」、以及更清晰的空态/隐私态/陈旧态设计。

---

## 3. 产品立场与优先级决策

| 决策项 | 产品立场 | 理由 |
|---|---|---|
| **手机先落地 PWA 还是先死磕原生？** | **双轨并行，PWA + Shortcuts 零等待今天可用，Android APK 通过 CI 紧随其后** | 用户现役手机为 Android（已在同一 Tailscale 内网），且本机无 Android SDK/Xcode。先打通 `yunshud --enable-web` + 离线记账队列 + `/v1/widgets/snapshot` 能立刻用上；同时完善原生 Glance/WidgetKit 视觉与 GitHub Actions Android APK 打包，长期提供系统级小组件体验。 |
| **手工记一笔默认待确认还是直接确认？** | **本人主动记一笔（桌面/手机快记）支持「直接确认入账」（移动端快记默认开启，桌面端提供清晰开关并记忆偏好）；CSV/银行导入、外部 Agent/MCP 推账维持强制待确认** | 消除“我自己刚花完还要再审一遍”的荒谬摩擦；同时底层仍严格落双步审计（`entry.record` → `entry.confirm`），不降低外部自动化与导入的安全红线。 |
| **小组件展示哪些信息、克制掉什么？** | **聚焦「一瞥知冷暖 + 一键能记账」** | 桌面小组件不是迷你报表页：禁止塞折线图/密密麻麻文字墙；用**等宽大字号数字 + 时间游标跑道 + 最多 3 个高对比微件元素 + 隐私一键遮罩**建立辨识度。 |
| **数据同步定位** | **以零知识 E2EE 同步为唯一真源，Tailscale/LAN 局域网中枢与自托管 `yunshud` 一视同仁** | 不引入云端 SaaS 账号注册，保持零注册、密钥本机钥匙串/Keystore 托管、冲突字段级可审、同步完成即刷新小组件。 |

---

## 4. 核心用户流程

### 流程 1：手机 3 秒极速记账（在线 & 地铁离线）
1. 用户从手机桌面小组件 / Android 下拉快捷磁贴 / iOS 控制中心 / PWA 桌面图标点击「餐饮」或「快记」。
2. 打开 `MobileQuickEntrySheet`（自动预选方向与分类、自动带出上次常用账户，如「微信支付」或「招行信用卡」）。
3. 点击快捷金额芯片（或键入金额），可选填商户/备注；底部开关默认「保存并确认入账」（可切换为「仅存待确认」）。
4. **在线时**：立即提交并更新今日/本月统计与小组件快照；**离线/弱网时**：存入本地离线出队队列，显示「已离线暂存（待回传 1 笔）」，网络恢复后自动按 `idempotency_key` 幂等重放，绝不重复记账或静默丢单。

### 流程 2：Mac ↔ 手机 零注册扫码配对与实时同步
1. Mac 桌面端（或 `yunshud`）一键启动同步中枢，自动识别可用局域网 IP 与 Tailscale IP（如 `100.64.x.x`），生成 `yunshu-sync://v2` 二维码与密码。
2. 手机扫码（原生相机或 PWA 粘贴/扫码）→ 输入密码完成配对 → 密钥写入系统安全区（Android Keystore / iOS Keychain）或 PWA 受保护会话。
3. 任意一端记账/改账/确认后，通过增量推送 + SSE 实时通知对端拉取合并；若有同字段并发冲突，顶部 `SyncStatusPill` 亮起提醒，点击打开冲突抽屉逐字段裁决；每次同步完成自动刷新小组件快照。

### 流程 3：手机桌面与锁屏小组件 Matrix（6 形态统一视觉系统）
1. **极速记账胶囊（Android 2×1 / iOS Small 快捷模式 / Control Center / Quick Settings Tile）**：高频预设分类一键直达，零废话。
2. **今日与月度脉搏（2×2 / Small）**：本月已支主数 + 今日已支 + 每日可支配（或未设预算温和引导）+ 同步状态微灯 + 待确认角标（仅 `>0` 显示）+ 隐私遮罩态。
3. **预算跑道与时间游标（4×2 / Medium）**：总预算消耗条上叠加**本月已过天数时间游标刻度**（直观看出“钱花得比时间快还是慢”）+ Top 3 分类微型进度条。
4. **即将扣款与固定账单（4×2 / Medium）**：未来 7/14 天订阅/房租/信用卡还款倒计时，3 天内高亮提醒，点击直达对应账单。
5. **账本全景卡（4×4 / Large）**：上半区预算跑道 + 下半区最近 4 笔流水（带分类色点与等宽金额）+ 底部 1 行快捷记账预设 + 顶部同步状态与隐私图标。
6. **锁屏微件（iOS Accessory Circular / Rectangular / Inline；Android 锁屏/快捷磁贴）**：单指标高对比极简信息，零敏感明细泄露。

---

## 5. 严格边界（本轮做什么 / 明确不做什么）

### 本轮范围（In Scope）
1. **P0 清理修复**：`MonthSpend()` 消除手工源假告警；桌面+移动手工记账「保存并直接确认」能力（双审计事件）；CLI 写入自动刷新 `widget_snapshot.json` + `yunshu widgets refresh|status`。
2. **PWA + 移动体验补齐**：`MobileQuickEntrySheet` 账户/币种/快捷金额/直接确认升级；PWA IndexedDB 离线记账队列与自动重放；`GET /v1/widgets/snapshot` 鉴权快照端点；Tailscale/LAN 候选地址识别与配对体验优化。
3. **小组件视觉与契约升级（v2）**：向下兼容扩展 `WidgetSnapshotV1`（新增预算时间进度、日均可支配、同步健康摘要、陈旧语义等），同步升级 **应用内画廊 `WidgetGalleryPreview`**、**Android Jetpack Glance（`mobile/android-widget/`）** 与 **iOS WidgetKit（`mobile/ios-widget/`）** 视觉系统与交互，并设计 GitHub Actions Android APK 自动构建工作流。

### 明确不做（Out of Scope）
- 不引入第三方云账号/手机号注册/中心化明文存储。
- 不破坏既有安全红线：CSV 导入、外部 Agent/MCP 推账依然强制先入待确认队列；`sw.js` 绝不缓存 `/api/` 或 `/v1/` 明文响应；`privacy_masked=true` 时所有 `*_minor` 必须从快照 JSON 中剥离；金额永不将未知填为 `0`。
- 不在宿主机安装庞大的 Xcode/Android Studio（原生 APK 打包由 CI 流水线承担，Swift/Kotlin 源码结构与契约在本仓完整交付）。
- 不改动账本 SQLite 不可删除触发器与 SHA-256 审计哈希链规则。

---

## 6. 给架构与视觉设计（Claude Opus）的交付要求

请基于本产品方案并通读仓库现有实现（`internal/ledger/ledger.go`、`internal/app/entry.go`、`internal/widgets/`、`internal/synchub/`、`internal/syncclient/`、`cmd/yunshu/`、`web/src/components/yunshu/mobile/`、`web/src/components/yunshu/sync/`、`web/src/components/yunshu/entry/EntryFormDialog.tsx`、`mobile/android-widget/`、`mobile/ios-widget/`、`spec/UI-SPATIAL-V2.md`），输出一份可直接指导多路并行施工的完整设计与契约文档，包含：

1. **统一架构与数据流图**：覆盖 CLI / Desktop / `yunshud` / PWA 离线队列 / Native Mobile / Widget Snapshot 刷新链路；
2. **精确接口与契约变更清单**：
   - `MonthSpend()` 修复语义与边界测试口径；
   - 「保存并直接确认」的 Go/RPC/CLI/UI 契约与双审计事件设计；
   - `GET /v1/widgets/snapshot` HTTP 协议、鉴权、限流、ETag/缓存头与隐私遮罩契约；
   - `WidgetSnapshotV1` 向下兼容扩展字段精确 JSON Schema（严守 `Unknown != 0` 与 `privacy_masked`）；
   - PWA IndexedDB 离线写队列状态机、加密/隔离策略、冲突与重放规则；
   - Tailscale/LAN 多地址候选识别与 `yunshu-sync://v2` 配对体验优化；
   - GitHub Actions Android APK 构建流水线设计。
3. **小组件视觉与交互设计系统（Widget Visual Spec v2）**：
   - 亮/暗双主题语义色彩 Token、字体排版（等宽数字、字号阶梯、截断策略）、间距与圆角规范；
   - 6 种小组件形态的精确版式线框图（ASCII 布局 + 字段映射 + 空态/隐私态/陈旧态/同步异常态）；
   - `MobileQuickEntrySheet` 单手操作信息架构与交互细节。
4. **互不重叠的施工切片拆分（供 Agy 派发给 Codex / 低档 Worker 并行施工）**：
   - 每个切片给出精确的文件独占写边界、依赖顺序、正/反例测试清单与验收命令。
