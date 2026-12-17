# 云枢规格与文档架构总图

> 版本：spec-index-v1（2026-11-20）。本索引先于施工规格阅读。它把 v3 旧 docs、design 参考、research、plan-v6 和 agent-integration 的状态、冲突和依赖写清楚。本文件只新增索引与建议，不修改 docs/00–06 或 design/。

## 1. 结论先行

云枢当前有三条相互叠加的设计线。

1. v3 旧 docs 定义了财务单人桌面产品、五个核心场景和本地确认口径。
2. design/refs、research 和 visual-v5 把视觉和市场证据具体化，但其中存在 shadcn 与 macOS、卡片与单列流的选择冲突。
3. plan-v6 与 agent-integration 把范围扩到订阅生命周期、异常、身体、饮食、设备、读数、资产、Android 与 Agent 接入。

施工以本索引和 spec/ 为准。旧 docs 继续作为主人资产和历史决策记录，除非主人另行批准，不直接改写。plan-v6 的新增域只有字段和缺口证据明确后才进入施工，视觉稿样例不构成真实数据承诺。

## 2. 全仓文档清点

### 2.1 活文档

| 路径 | 状态 | 用途 | 施工关系 |
|---|---|---|---|
| docs/SPEC-INDEX.md | 活 | 总图、冲突、依赖、阅读顺序 | 任何规格变更先更新 |
| spec/README.md | 活 | 规范地位、边界、变更规则 | 规格入口 |
| spec/domain-model.md | 活 | 实体字段、约束、状态机 | 持久化与接口的上游 |
| spec/aggregation.md | 活 | 统计唯一事实源 | UI、导出、Agent 的上游 |
| spec/ui-contract.md | 活 | 屏幕数据与缺口状态 | UI 施工输入 |
| spec/UI-SYSTEM-V3.md | 活 | 全站唯一 UI 规范：器物台设计语言、token 刻度、动效词汇、组件表、反文字墙与空态规则 | 取代 UI-BEAUTY-V1（§C、§G 除外）、UI-TACTILE-V1、UI-SPATIAL-V2、LAYOUT-SYSTEM-V1、v100-de-ai-craft-spec |
| spec/agent-api.md | 活 | MCP、CLI、权限、审计、错误 | 外部入口施工输入 |
| docs/07-roadmap-v2.md | 活 | 新阶段、验收、依赖、风险 | 项目执行入口 |

### 2.2 设计参考系

| 路径 | 状态 | 内容 | 注意 |
|---|---|---|---|
| design/refs/01-macos-native-window.md | 参考系 | 真机窗口、分栏、字号、颜色 | 有实测值，不是领域契约 |
| design/refs/02-data-viz-grammar.md | 参考系 | 五类图的几何规格、稀疏数据语法 | 统计口径以 aggregation 为准 |
| design/refs/03-shadcn-spec.md | 参考系 | shadcn 令牌与组件 | 与 macOS 视觉语言有冲突，见 §4 |
| design/refs/04-shadcn-dashboard-anatomy.md | 参考系 | 官方 dashboard-01 结构 | 不能覆盖场景契约 |
| design/refs/05-charts-icons-colors.md | 参考系 | 七色语义 token、26 图标、11 图表 | 与 refs/02 重叠，统一索引见 §4 |
| design/visual-v5/ | 已认可基准 | 今日、账本、回顾、订阅、设置视觉稿 | 施工时作为视觉验收样例 |
| design/visual-v6/ | 扩展参考 | 异常、身体、饮食、设备、Android 样稿 | 只证明探索，不证明真实数据可用 |

### 2.3 研究和范围文档

| 路径 | 状态 | 内容 | 处置 |
|---|---|---|---|
| design/research/01-market-landscape.md | 研究参考 | 27 产品市场背景 | 只提供背景，不能替代范围决策 |
| design/research/02-feature-matrix.md | 研究参考 | 20 产品功能矩阵，12 项首版建议 | 与 docs/06 冲突，以主人批准的旧功能清单为历史，以本 roadmap 的切片为施工 |
| design/research/03-differentiation.md | 研究参考 | 三个赌注和拒绝清单 | 可作为验收原则 |
| design/research/04-ui-pattern-catalog.md | 研究参考 | 30 个 UI 模式 | 只在 ui-contract 有对应字段时采用 |
| design/plan-v6.md | 待收敛方案 | 跨域、Android、异常和生命周期方案 | 新域进入施工必须经过 domain、aggregation、ui 三份契约 |
| design/agent-integration.md | 待收敛架构 | MCP、CLI、Skill、权限和审计 | 已收敛为 spec/agent-api.md，原文保留取证与历史理由 |
| design/BRIEF-v6.md、design/BRIEF-v7.md | 委托与历史 | 阶段性委托约束 | 不能单独覆盖本索引的冲突裁决 |

### 2.4 历史留痕

| 路径 | 状态 | 用途 |
|---|---|---|
| docs/00–docs/06 | v3 历史主资产 | 记录已经被主人确认过的定位、场景、视觉、模型、架构、路线和功能。冲突只在此索引提出修订建议 |
| docs/99-postmortem-v2.md | 复盘 | 前两版失败原因和不可重复的教训 |
| design/visual-v3/、design/visual-v4/ | 历史样稿 | 不作为当前视觉验收基准 |
| README.md、docs/README.md | 旧入口 | 指向 v3 六篇文档，待主人批准后再更新指向本索引 |

## 3. 冲突清单与裁决建议

行号均为本轮通过 nl -ba 实读得到的行号。建议只记录在这里，不直接改主人资产。

### C1 范围：单机桌面 vs 多设备 Android 与跨域生活账本

- 冲突文件与行号：docs/00-positioning.md:8-16,42-50 规定一个人本地桌面，明确不做云同步与移动端；docs/06-features.md:143-154 把多设备同步和手机端列入第二版/不做；docs/04-architecture.md:28-37,84-90 规定钱不出机器；design/plan-v6.md:17-32,40-47,60-62 改为手机与桌面局域网同步、Android 五屏、异常/身体/饮食/设备八入口；design/agent-integration.md:12-14,349-387 同时规定本地优先、Android 桥接和远程 profile。
- 冲突点：第一版边界、导航入口、同步边界和“钱不出哪台设备”不一致。
- 建议以谁为准：数据安全原则以 docs/04 和 design/agent-integration.md 的本地优先和确认闸门为准。施工范围暂以 plan-v6 作为待批准扩展，第一施工切片仍只承诺财务四屏。对主人提出的 Android 与多设备要求，建议把 docs/00、docs/06 的“不做”改为“第一财务切片不做，扩展切片待设备配对协议批准”，并把“钱不出本机”改为“钱不进云，设备间仅端到端同步”。本任务不改旧 docs。

### C2 功能清单：docs/06 的 14 行 vs research 的 12 项 vs plan-v6 的跨域能力

- 冲突文件与行号：docs/06-features.md:8-27 表头写“13 项”却列出 F1–F14；docs/06-features.md:143-154 列八项不做；design/research/02-feature-matrix.md:108-136 给出首版 12 项并把多币种、投资、同步、模型归类砍掉；design/plan-v6.md:36-47,161-188 增加订阅生命周期、异常、身体、饮食、设备和 Android 屏幕。
- 冲突点：编号、数量、优先级和第一版范围互相不一致。
- 建议以谁为准：现阶段施工功能以 spec/README.md 的第一施工切片和 docs/01 的 S1–S5 验收为准。把 docs/06 的“13 项”改成“14 项”并把 research 的 12 项解释为研究抽象，不应现在直接修改；plan-v6 的新增域进入第二切片前必须补字段、来源、聚合和 UI 缺口契约。

### C3 图表真相源：refs/02 五类图 vs refs/05 十一类图与渐变/颜色规则

- 冲突文件与行号：design/refs/02-data-viz-grammar.md:10-25,31-63 定义通用图卡、灰阶主数据、五类图和无记录/未来语法；design/refs/05-charts-icons-colors.md:1-22,37-65,80-123 扩展七种语义色、八色序列和 11 种图；design/refs/03-shadcn-spec.md:49-59,108-121 规定图表默认灰阶；design/refs/04-shadcn-dashboard-anatomy.md:31-49,77-104 又采用官方面积渐变和 dashboard 卡片。
- 冲突点：图表数量、颜色、渐变、卡片结构和主数据颜色不同，同一日支出图在 refs/02 与 refs/05 甚至使用不同面积语法。
- 建议以谁为准：数据状态与几何边界以 design/refs/02 为准，组件令牌以 design/refs/03 为准，refs/05 仅作为扩展图标/状态 token 候选。第一切片只施工 C1–C5，禁止因为“11 种图”扩大范围。图表唯一事实源仍是 spec/aggregation.md，视觉差异需主人另行拍板。

### C4 视觉骨架：macOS 原生分栏 vs shadcn 单列 dashboard

- 冲突文件与行号：docs/02-visual-language.md:24-31 固定 220px 左栏和整块内容区；design/refs/01-macos-native-window.md:32-39,88-94 实测约 300pt 侧栏、靠线不用阴影；design/refs/03-shadcn-spec.md:78-95,138-145 固定 240px sidebar、选中浅灰底、窗口内 shadcn；design/refs/04-shadcn-dashboard-anatomy.md:8-27,108-120 规定 KPI→图→表的单列流；design/research/04-ui-pattern-catalog.md:107-115,215-222 又建议 220px 和四个入口。
- 冲突点：侧栏宽度、选中态、左右分栏与单列流、卡片阴影和大数字字号不一致。
- 建议以谁为准：视觉施工基准仍是已认可的 design/visual-v5/，窗口外层参考 refs/01，组件令牌参考 refs/03。未完成主人拍板前，不将 220/240/300px 或 30/48/56px 写成实现常量；spec/ui-contract.md 只规定数据，不规定像素。

### C5 统计范围：confirmed-only 财务口径 vs v6 未来、异常、健康和设备读数

- 冲突文件与行号：docs/03-information-model.md:43-67 规定只算已确认、未来不进合计、缺数据不补假；design/plan-v6.md:17-32,112-157,181-188 把预计续费、异常、设备离线、体重和睡眠纳入跨域首页。
- 冲突点：预计值、事件单、实测读数与 confirmed-only 账目共屏时容易被误加总或误写成事实。
- 建议以谁为准：spec/aggregation.md 的 data_scope、coverage_state 和 is_forecast 分层为准。未来预计只进提醒，设备和健康只聚合 observed/accepted 读数，异常是事件单不是金额。缺来源返回 unavailable/empty，不填零。

### C6 资产/投资：旧定位排除资产 vs agent-integration 提供持仓工具

- 冲突文件与行号：docs/00-positioning.md:42-50 排除投资/资产盈亏；design/research/02-feature-matrix.md:125-136 将投资与资产盈亏列为首版砍掉；design/agent-integration.md:80-97,121-131 定义 investments.positions 与 reconcile_draft。
- 冲突点：是否建立资产实体、是否允许 Agent 读取估值、是否把市值放进首页。
- 建议以谁为准：保留字段和只读接口作为待定兼容层，绝不纳入首版 UI 合计和投资执行。价格源、估值时间、币种折算和 stale 规则满足后才进入路线图的扩展门。

### C7 订阅利用率：可计算散点 vs 人工标签

- 冲突文件与行号：design/refs/02-data-viz-grammar.md:79-93 以利用率为 X 轴；docs/03-information-model.md:85-94 明确利用率不可自动计算，需人工标记；docs/06-features.md:120-124 同样要求未标记为空心点；design/plan-v6.md:170-175 扩展订阅生命周期与每次成本。
- 冲突点：图表轴名称容易让实现者生成伪精确百分比。
- 建议以谁为准：docs/03、docs/06 和 spec/aggregation.md 的订阅规则为准。利用率只有 frequent/occasional/unused 标签，未标记 x=null，不进入危险区；若视觉仍需连续轴，必须主人批准数据来源。

### C8 Agent 入口：设计稿 16 工具与首版默认 11 工具

- 冲突文件与行号：design/agent-integration.md:76-97 列 16 个工具；design/agent-integration.md:438-451 又说首版默认发布 11 个只读或草稿工具；docs/04-architecture.md:94-105 还把具体技术选型留白。
- 冲突点：对外能力数量、确认工具是否可见、技术形态的承诺程度不一致。
- 建议以谁为准：spec/agent-api.md 的 16 个稳定契约为接口事实源，以 profile scope 决定首版实际暴露集合。实现前必须把“11 个默认工具”的精确清单写进 token profile 配置并做 tools/list 验收。本任务不替 agent 选择技术栈。

## 4. 文档依赖关系

~~~text
主人决策/范围
  ├── docs/00-positioning.md ──┐
  ├── docs/01-scenes.md ──────┼──> docs/02-visual-language.md
  ├── design/research/* ──────┘          │
  │                                      ├── design/refs/01,03,04,05
  └── design/plan-v6.md ────────────────┘

docs/03-information-model.md ───────┐
design/agent-integration.md ────────┼──> spec/domain-model.md
design/research/02-feature-matrix.md ┘        │
                                               ├──> spec/aggregation.md
docs/04-architecture.md ─────────────────────┤
                                               ├──> spec/ui-contract.md
                                               └──> spec/agent-api.md

spec/domain-model.md ──> aggregation ──> ui-contract ──> agent-api
        │                       │              │              │
        └──────────────> docs/07-roadmap-v2.md <─────────────┘
~~~

变更传播规则如下。

- 改定位或场景：必须检查 roadmap、ui-contract、第一施工切片和冲突清单。
- 改实体字段或状态机：必须同步 aggregation、ui-contract、agent-api 和迁移验收。
- 改统计公式：必须同步 ui-contract、导出、Agent 返回元数据和回归用例。
- 改视觉参考：不得改变数据字段或公式。若屏幕需要新字段，先更新 ui-contract。
- 改 Agent 工具：必须同步权限、审计、错误码、Skill 路由和 roadmap 的接口验收。
- 改 plan-v6 新域：先补 domain、aggregation、ui-contract 三份证据，再进入施工阶段。

## 5. 正确阅读顺序

### 30 分钟路径

1. 读本索引 §1–§3，先知道哪些是当前规范、哪些只是参考和历史。
2. 读 spec/README.md，确认第一施工切片、第二施工切片和待定边界。
3. 读 docs/00-positioning.md 以及 docs/01-scenes.md，建立用户、时刻和 S1–S5 的验收条件。
4. 读 spec/domain-model.md，只看字段、约束和状态机，不先看视觉。
5. 读 spec/aggregation.md §1–§10，掌握 confirmed-only、跨月、未来、缺数据、多币种和重复边界。
6. 读 spec/ui-contract.md §2–§5，对照今日、账本、回顾、订阅需要的字段。
7. 读 docs/04-architecture.md，理解四层边界，再读 spec/agent-api.md 接口和权限。
8. 最后读 docs/07-roadmap-v2.md，从当前阶段找到本周可验收工作。
9. 需要视觉实现时再读 design/visual-v5/README.md、design/refs/01、03，图表实现再读 refs/02，扩展图标时读 refs/05。

### 读完后的判断方式

- 判断需求是否进范围，看 positioning、scenes、SPEC-INDEX 的冲突裁决。
- 判断字段和状态，看 domain-model。
- 判断数字能否相信，看 aggregation 的 formula、coverage_state 和 source_refs。
- 判断屏幕能否施工，看 ui-contract，而不是 HTML 样稿中的示例数字。
- 判断 Agent 是否能调用，看 agent-api 的 level、scope、confirmation 和 revision。

## 6. 待定清单与拍板人

| 待定项 | 缺什么证据 | 进入施工前的门槛 | 拍板人 |
|---|---|---|---|
| v6 是否成为正式范围 | 主人对 docs/00、docs/06 的修订确认 | 明确第一版是否含 Android 与跨域 | 主人 |
| 侧栏与 dashboard 骨架 | visual-v5 与 refs/03/04 的最终选择 | 一张 1000×700 验收基准图 | 主人 |
| 多币种折算 | 汇率来源、舍入、有效期 | 样例数据与边界测试 | 主人+实现者 |
| 资产估值 | 价格源和交易日历 | stale 与 unavailable 规则测试 | 主人 |
| Health Connect 映射 | metric/unit/source schema | 一份真实脱敏导入样本 | 主人 |
| Android 同步 | 配对、冲突、撤销、离线草稿协议 | 安全审查和恢复演练 | 主人 |
| Agent 默认 11 工具 | 精确 allowlist 与 profile | tools/list 和权限回归 | 主人 |

## 7. docs/00-positioning.md 修订建议

本任务不直接修改该文件。建议主人批准后集中修订以下位置。

- docs/00-positioning.md:8-16 将“一台电脑上的原生桌面应用”改成“本地优先的桌面主端，配对设备可有受限草稿与确认通道”，并保留钱不进云的约束。
- docs/00-positioning.md:42-50 将“云端同步、移动端、投资/资产”从永久不做改为“第一财务切片不做，扩展切片待定”，同时明确资产字段不等于资产首页。
- docs/00-positioning.md:72-94 的待拍板项应增加 v6 范围、Android 配对、多币种和价格源问题，并引用本索引 §6。

直到主人拍板，这些建议只作为冲突记录，不作为实现授权。

## 8. 交付文件清单

| 文件 | 角色 | 当前行数以提交前命令为准 |
|---|---|---|
| docs/SPEC-INDEX.md | 总图和冲突 | 本文件 |
| spec/README.md | 规范入口和边界 | 施工入口 |
| spec/domain-model.md | 字段、约束、状态机 | 数据层契约 |
| spec/aggregation.md | 唯一统计口径 | 口径层契约 |
| spec/ui-contract.md | 屏幕字段和缺口 | 界面层契约 |
| spec/agent-api.md | MCP、CLI、权限、审计 | 外部入口契约 |
| docs/07-roadmap-v2.md | 新路线和本周任务 | 执行入口 |
