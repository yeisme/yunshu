# 同步冲突审阅界面（T-yunshu-v87-conflict-ui · 2026-11-26）

> 主人原话：「继续安排后续，设计定时监控要求反复推进」
> 边界：只改前端（`web/src`、`web/tools`、`docs/`），不改 Go 后端（`internal/`、`server/`、`app/`、`cmd/`、`web/*.go` 一律未动）。

## 现状与问题

- Go 已有 `Sync.Conflicts`（`internal/syncclient.Client.Conflicts`，按 `created_at` 倒序）。每条 `ConflictRecord` 带 `conflicting_fields[]`，每个 `FieldConflict` 有 `base_value / local_value / remote_value / winner / winning_value / losing_value`，记录本身有 `local_device_id / remote_device_id / winner_device_id`。
- `web/src/mygo.ts` 早已生成绑定，但没有任何 `.tsx` 调用它：用户看不到「数据被哪台设备在哪个字段覆盖」。
- 演示数据集下 Go 直接返回 `[]`（`web/sync_bindings.go`）；浏览器预览垫片没有 `Sync.*` 回放，调用会 reject。
- 后端没有「已读 / 确认」绑定，本轮也不能改 Go。

## 设计

### 入口（未读数只在 > 0 时出现）

| 位置 | 内容 |
| --- | --- |
| 设置 · 常用 · 同步 | 新增「同步冲突」行：`N 条未读 · 共 M 条` +「审阅冲突」按钮；演示数据集写明「演示数据集不参与同步」；读取失败显示原因 + 重试（不显示旧结果）。 |
| 桌面侧栏 | 「设置」导航项带未读数；侧栏底部「N 条同步冲突待审阅」直接打开审阅抽屉（与「同步离线」提示同位置同样式）。 |
| 窄屏 | 底部「更多」标签带未读数；「更多」抽屉里「设置」格带数，底部一条直达按钮。 |

### 审阅抽屉（`ChartDetailSheet size="lg"`：桌面 640px，窄屏满宽）

- 顶部一句规则说明 + 分段筛选（未读 / 已接受 / 全部）。
- 每条冲突一张卡：实体类型 + 名称 + 现状摘要（取合并后的快照 = 账本里的现值）+ 冲突时间。
- 一句话回答「谁覆盖了谁」：`按「后写入者胜」保留了 设备 X 的修改，本机改的「金额」「备注」被覆盖`。
- 逐字段三方对比：`共同基线 | 本机 | 对方设备`，胜出一侧标「现值」，另一侧标「被覆盖」。
- 列顺序：有「本机」时本机列永远在前。`ConflictRecord.local` 指「解决这次冲突的设备」，不一定是本机：A 拉到 B 解决的冲突时 `local = B`，所以用 `Sync.Status.device_id` 判定哪一侧是本机，不能按字段名直译。
- 宽度自适应：卡片是 CSS 容器（`@container`）；容器 ≥ 32rem 时四列表格，更窄时每个字段一块、三行「标签 | 值」，长文本 `overflow-wrap:anywhere`，窄屏不横向溢出。
- 技术细节折叠：`conflict_id / audit_id / entity_id`、基线 / 服务端 / 合并后修订号、完整设备 ID、规则 `lww`。

### 未读与「接受现状」

- 「接受现状」= 认可 LWW 已写入的合并结果，不改账本数据；可「标为未读」撤销；底部「全部接受现状」。
- 未读 = 还没接受的冲突。
- 持久化：本机 `localStorage`（键 `yunshu.sync.conflictAcks.v1`，`conflict_id → 接受时间`，上限 2000 条按时间保留最新），刷新页面 / 重开应用后仍在；其他窗口修改通过 `storage` 事件同步；存储不可用（隐私模式 / 配额满）时界面提示「仅本次有效」。
- 不跨设备：接受状态不会随同步传到其他设备，需要后端补绑定（见「没做」）。

### 定时巡检（对应「定时监控」）

- `Sync.Conflicts` 只读本地 SQLite，开销小 → 前台每 60s 刷新一次；切回前台 / 窗口获得焦点且距上次刷新超过 15s 时立即刷新；切换数据集立即刷新。
- `Sync.Status` 会顺带请求云端 `/v1/sync/state` → 只在加载 / 切换数据集时调一次，取本机设备 ID 与名称，不进轮询。
- 巡检发现新的未读冲突时用 `aria-live` 播报一次。

### 时间

- Go 冲突时间戳是 UTC（`…Z`），按业务时区 `Asia/Shanghai` 显示。不能沿用 `timeHM` 截字符串，否则北京时间 09:22 会显示成 01:22。

### 审计约束（动手前量过基线：三个审计在未改动的 HEAD 上全过）

- `layout-audit` 的字号集合已是 6 个上限（11/12/14/16/20/30px）：设置页新增行只用 12/14px；抽屉在 `#main` 外，也只用 11/12/14/16px。
- 按钮只用 `sm`(32px) / `xs`(24px)，不引入新高度；不用转圈加载（只用骨架）；颜色只用语义 token。
- 分类名：`resolveManagedCategoryName` 对未知 ID 返回「未归类」，会把冲突值标错 → 改为按 ID 查，查不到显示原 ID（等宽）。

### 预览数据（审计与截图用）

- 浏览器预览回放的冲突来自真实 Go 代码：用一个临时测试（跑真实 `yunshud` + 两台设备 MacBook Pro / iPhone 15，跑完即删，未提交）制造 5 条同字段冲突：账目 ×2、订阅、目标、账户；本机胜 / 对方胜、本机解决 / 对方解决都有。`Client.Conflicts()` 与 `Client.Status()` 的原始输出存为 `web/src/lib/sync-conflicts-preview.json`。
- 回放口径与 Go 一致：演示数据集 → `[]`；真实数据集（`?dataset=real`）→ 这 5 条。

## 改了什么

| 文件 | 要点 |
| --- | --- |
| `web/src/components/yunshu/sync/conflict-store.ts`（新） | 「接受现状」本机存储（容错解析、配额 / 隐私模式降级、上限 2000 条）、未读计数、业务时区时间格式。不引任何标签表，常驻主包。 |
| `web/src/components/yunshu/sync/conflict-model.ts`（新） | 字段中文名、值人话化（分→元、UTC→北京时间、枚举复用各页已有标签表、分类 ID→分类名且未知 ID 原样显示）、设备标注（本机 / 设备编号）、逐字段三方视图、「谁覆盖了谁」一句话。 |
| `web/src/components/yunshu/sync/conflict-context.tsx`（新） | `SyncConflictsProvider`：调 `Sync.conflicts()` / `Sync.status()`，60s 定时巡检 + 回前台补刷 + 数据集切换刷新，跨窗口 `storage` 同步，新冲突 `aria-live` 播报，审阅抽屉开关。 |
| `web/src/components/yunshu/sync/ConflictReviewSheet.tsx`（新） | 审阅抽屉：筛选、单条展开、三方对比表（`@container` 宽窄两种布局）、接受现状 / 标为未读 / 全部接受、技术细节、空 / 演示 / 失败 / 加载四种状态。按需懒加载（独立 chunk 20 kB；主包 306→302 kB）。 |
| `web/src/components/yunshu/settings/SyncConflictsRow.tsx`（新）、`SyncSection.tsx` | 设置 · 同步区「同步冲突」行。 |
| `web/src/App.tsx`、`web/src/components/yunshu/mobile/MobileNav.tsx`、`web/src/main.tsx` | 侧栏「设置」未读角标 + 底部直达；窄屏「更多」角标、抽屉「设置」格角标 + 直达（先收起 vaul 抽屉再开审阅抽屉）；挂载 Provider 与懒加载抽屉。 |
| `web/src/lib/mygo-preview.ts`、`web/src/lib/sync-conflicts-preview.json`（新） | 浏览器预览回放 `Sync.Status` / `Sync.Conflicts`（演示集 = 与 Go 同口径的空；真实集 = 真实 Go 两设备往返输出）。 |
| `web/src/components/yunshu/sync/conflict-model.test.ts`（新） | 10 个单测：UTC→北京时间、本机判定与列顺序、真实冲突的三方值、未知分类 ID 不标成「未归类」、接受→新 store 仍在→撤销、存储损坏 / 不可写 / 不存在、上限。 |
| `web/tools/conflict-audit.mjs`（新） | 专项 CDP 审计 25 项 + 14 张截图（见下）。 |
| `web/tools/mobile-audit.mjs` | 浮层实测加一项「同步冲突审阅」（`?dataset=real`，越界 / 视口外 / 挤压 / 热区 / Esc 收起）；`gotoRoute` 支持查询串（默认空串，原有 URL 不变）。 |

## 怎么验

在最终工作树上逐条照抄验收命令跑（真实输出）：

```text
bun run typecheck && bun run build:web >/tmp/v87.log 2>&1 && echo BUILD_OK      → BUILD_OK
node tools/a11y-audit.mjs   | tail -1 | grep -q ALL_8_ROUTES_PASS && echo A11Y_OK → A11Y_OK
node tools/layout-audit.mjs | tail -1 | grep -q LAYOUT_AUDIT_PASS && echo LAYOUT_OK → LAYOUT_OK
node tools/mobile-audit.mjs | tail -1 | grep -q MOBILE_AUDIT_PASS && echo MOBILE_OK → MOBILE_OK
bash /tmp/conflict-check.sh <worktree>                                          → SHOTS_14
grep … 'Sync\.Conflicts|conflicts\(' web/src --include=*.tsx                     → BINDING_USED
grep … 'conflicting_fields|FieldConflict' web/src --include=*.tsx                → FIELD_COMPARE
bun test src                                                                    → 25 pass / 0 fail（原 15 + 新 10）
node tools/conflict-audit.mjs                                                   → CONFLICT_AUDIT_PASS (25 checks)
```

注：两条 grep 要用 bash 跑；在 zsh 里不加引号的 `--include=*.tsx` 会先被当成通配符报 `no matches found`（与代码无关）。

审计细节摘录：

```text
layout-audit  字号种类 6 (≤ 6) [11, 12, 14, 16, 20, 30px]（与改动前基线完全相同）· 按钮尺寸 [24px, 32px]
mobile-audit  ok 同步冲突审阅 box=0,0,390,844 在视口内=true 可滚=true oob=0 offX=0 挤压=0 tap<24=0 Esc收起=true
              PASS | 导航与浮层交互 | 标签栏 + 更多抽屉 + 7 个浮层 + 横屏全过，路由可达 9/9
              MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)
conflict-audit
  PASS | 桌面·设置行未读数 | phase=ready 「5 条未读· 共 5 条」
  PASS | 桌面·抽屉 640px 贴右 | box=800,0,640,900 rightEdge=0 size=lg
  PASS | 桌面·列表与默认展开 | cards=5 filter「未读 5已接受 0全部 5」 时间按北京时间=true
  PASS | 桌面·谁在哪个字段覆盖了谁 | 「按「后写入者胜」保留了设备 67c8…7576的修改，本机改的「金额」「备注」被覆盖」 首个设备列=本机MacBook Pro
  PASS | 桌面·金额与备注三方值 | amount_minor:¥38.00|¥42.00|¥45.00 ; note:拿铁|拿铁 + 可颂|拿铁大杯
  PASS | 桌面·接受现状 | 行「4 条未读」 按钮=标为未读 焦点=conflict-accept-toggle localStorage=conf_req_4954753fccf3
  PASS | 桌面·Esc 关闭焦点回入口 | closed=true 焦点=sync-conflicts-open
  PASS | 桌面·刷新后仍是 4 条未读 | Page.reload 真刷新后从 localStorage 读回
  PASS | 桌面·侧栏直达 / 筛选 / 标为未读 | 未读视图=4 已接受视图=1:accepted 撤销后「5 条未读」
  PASS | 桌面·全部接受现状 | 行「全部已接受现状」 角标=null 已接受=5 焦点=conflict-list
  PASS | 桌面·抽屉无障碍结构 / 溢出 | 跳级=0 嵌套=0 svg=0 h1=1 越界=0
  PASS | 窄屏·更多抽屉角标与直达 | 设置格=5 高=44
  PASS | 窄屏·三方对比改为每格自带标签 | 表头隐藏=true 格内标签=true
  PASS | 窄屏 390·越界/横滑/挤压/热区 | 越界=0 横滑=0 挤压=0 tap<24=0
  PASS | 窄屏 360·越界/横滑/挤压/热区 | box=0,0,360,780 越界=0 横滑=0 挤压=0 tap<24=0
  PASS | 演示数据集·不参与同步 | phase=demo
  PASS | 控制台错误 | 0
```

截图 `docs/shots-v64/`（14 张，`node tools/conflict-audit.mjs --shots ../docs/shots-v64` 生成）：`d1440-01` 设置行 + 侧栏角标、`d1440-02` 抽屉列表、`d1440-03` 账目三方对比、`d1440-04` 接受后、`d1440-05` 刷新后仍 4 条未读、`d1440-06` 全部接受、`d1440-07` 深色、`m390-08` 窄屏设置行、`m390-09` 更多抽屉角标、`m390-10` 窄屏抽屉、`m390-11` 窄屏三方对比、`m360-12` 360 复核、`m390-13` 窄屏深色、`d1440-14` 演示数据集。

## 没做 / 已知限制

- 对方设备名：Go 绑定只给设备 ID，本机名来自 `Sync.Status`，对方设备只显示编号（如「设备 67c8…7576」）。服务端 `GET /v1/auth/sessions` 有 `device_name`，但要求 web 会话已登录且要正确处理令牌轮换，本轮未接。
- 接受状态不跨设备同步：需要后端加类似 `Sync.AcknowledgeConflict` 的绑定（本轮禁止改 Go）。
- 不提供「改回被覆盖的值」：需要按实体类型调各自写接口并带预期修订号，本轮只做审阅。
- 真机：验证全在 Chrome 无头仿真（含 390 / 360 触屏仿真）+ 浏览器预览回放。MyGo 桌面窗口（WKWebView）里 localStorage 的持久化、真实 SQLite 里的冲突记录渲染、60s 巡检，都还没在真机 / 真实双设备同步上走一遍。
