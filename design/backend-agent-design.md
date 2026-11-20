# 云枢 v9 后端 Agent、工具调用、识图与语音架构

> 状态：设计稿，不写实现代码。
> 范围：桌面内置 Agent 运行时、外部工具调用、票据识图自动入库、语音输入。
> 约束来源：design/agent-integration.md、docs/03-information-model.md、design/plan-v6.md §1、spec/agent-api.md。
> 本文是既有 16 个 MCP 工具与 R/D/C 权限模型的延伸，不另立一套账目写入规则。

## 0. 结论先行

- 运行位置：桌面应用启动一个独立的本地 agent-runner 子进程，由桌面进程监督，通过随机 Unix domain socket 或受保护 stdio 通信。它不嵌入 UI 主进程，也不监听公网。
- 模型策略：本地小模型优先，敏感账目、票据图像、原始音频和所有写入规划默认留在本机。云端模型只能在用户逐次开启的“云增强”会话中接收脱敏摘要，不能接收原图、原音频、完整商户备注或账户标识。
- 工具关系：内置 Agent 与外部 MCP 使用同一份工具注册表、JSON Schema、领域服务和口径层。内置 Agent 走本地 adapter，外部客户端走 MCP adapter，绝不复制第二套金额计算或写库逻辑。
- 权限边界：识图和语音都只产生 D 级待确认草稿。任何自动确认、删除历史、发送外部消息、退款、退订或金融交易均需要 C 级人工确认票据。
- 识图立场：本地 OCR 是默认路径，视觉大模型只做用户主动开启的低置信度补救。识别结果必须经过字段校验、去重匹配和置信度分级后进入待确认队列。
- 语音立场：桌面端优先系统语音识别或本地 Whisper，移动端优先系统离线包，云端 STT 只在用户同意且本地识别失败时使用。自然语言解析默认本地完成。
- 预算立场：本地推理、OCR、STT 的边际成本按 0 计但受 CPU、内存和电量闸门约束。所有云增强合计默认上限为 ¥50/月，识图 ¥30/月、语音 ¥15/月、其他 Agent 云分析 ¥5/月。超限后只走本地或规则降级，不静默扣费。
- 数据口径：主数字仍遵守只算已确认、整数分、北京时间切日、未来边界和不补假。Agent 的自然语言不能覆盖 aggregation 与 docs/03 的计算。

## 1. 约束与术语

### 1.1 已有契约必须保留

| 已有决定 | 本文如何延伸 |
|---|---|
| 16 个 MCP 工具 | 内置 Agent 调用同一注册表的本地适配器，工具名和 schema 不变 |
| R/D/C 三级权限 | 识图草稿、语音草稿、外部通知草稿属于 D；确认或外发属于 C |
| confirmation token | 任何确认都绑定 draft、revision、用户、入口、过期时间 |
| append-only 历史 | 识图补证据写来源关联，语音纠正写新修订事件，不覆盖原始输入 |
| source_refs 与 coverage | 每个 Agent 结论、识别字段和语音草稿都带来源引用或明确缺口 |
| stdio 默认、loopback 可选、公网不做 | agent-runner 只接受本地 socket/stdio，远程 Agent 仍走既有 MCP 边界 |

### 1.2 本文新增对象

| 对象 | 解释 | 保存位置 |
|---|---|---|
| agent_job | 一次 Agent 工作，包括触发、快照、预算、状态和结果 | 本地运行库 |
| agent_turn | 一次模型回合，含输入引用、输出 schema、token 与耗时 | 本地运行库 |
| tool_call | 一次工具请求与响应，关联 job、audit 和幂等键 | 审计库 |
| capture_asset | 图片、音频或剪贴板输入的加密本地对象 | 本地加密对象存储 |
| vision_extraction | OCR/视觉模型提取的字段及置信度 | 本地运行库 |
| voice_draft | 语音转写与槽位解析产生的账目草稿 | 待确认队列 |
| budget_ledger | 云调用预算、预估、实际和拒绝原因 | 本地运行库 |

### 1.3 不改变四层结构

plan-v6 §1 的四层仍是唯一领域组织方式。Agent 只能在记录层产生草稿，在口径层调用既有聚合，在异常层提出建议，在关联层读取已确认记录。Agent 不能自创第五层，也不能把模型记忆当成账本记录。

~~~text
记录层：capture_asset -> draft ledger entry -> user confirmation
口径层：confirmed-only aggregation -> report / answer
异常层：anomaly event -> evidence -> triage draft
关联层：merchant/source/subscription links -> suggestion only
~~~

## 2. A：内置 Agent 运行时

### 2.1 运行位置结论

选择独立本地子进程，由桌面进程启动和监督。子进程内部可以加载本地模型、OCR、Whisper 和工具执行器，桌面 UI 只负责展示状态、收集确认和关闭进程。

~~~text
桌面应用 UI / 领域服务
        │
        │ 随机 Unix socket 或受保护 stdio
        ▼
agent-supervisor（桌面进程内）
        │ 启动、心跳、预算闸门、崩溃重启
        ▼
agent-runner（独立子进程）
 ┌──────┼────────┬────────┬─────────┐
 │      │        │        │         │
策略门  模型路由  上下文   工具适配器  审计写入
 │      │        │        │         │
 └──────┴────────┴────────┴─────────┘
        │
        ▼
本地领域服务 / aggregation / capture pipeline
~~~

不选桌面进程内嵌，因为视觉模型、OCR 或 Whisper 崩溃不应拖垮窗口、导入和已确认账。不选独立常驻本地 HTTP 服务，因为端口暴露、进程发现和权限撤销面更大。子进程仍可由同一桌面应用在需要时常驻，满足常驻 Agent 的体验。

### 2.2 进程生命周期状态机

~~~text
STOPPED
  │ desktop launch
  ▼
STARTING ── handshake/schema mismatch ──> DEGRADED
  │ ready + local model probe
  ▼
READY ── idle timeout ──> SLEEPING
  │ job accepted                  │ new trigger
  ▼                              └──────────────┐
RUNNING ── cancel ──> CANCELLING              │
  │ success / draft / report                   │
  ▼                                            ▼
COMPLETED                              RUNNING
  │ crash / OOM / protocol error
  ▼
FAILED ── restart budget available ──> STARTING
  │ repeated failure
  ▼
DEGRADED ── only rules + local parser ──> READY
~~~

- READY 只表示进程可接受任务，不表示模型有云权限或写权限。
- DEGRADED 仍能执行本地规则、OCR 基础抽取和待确认草稿，不能假装 Agent 正常。
- 每次崩溃重启最多连续 3 次，超过后等待用户从设置中重新启用，防止热循环。
- 进程退出前写 agent.shutdown 审计事件，未完成任务标记 interrupted，绝不自动重放写操作。

### 2.3 运行时组件

| 组件 | 职责 | 不能做什么 |
|---|---|---|
| supervisor | 启停、心跳、内存/CPU/电量阈值、重启次数 | 不读取账单正文，不绕过权限 |
| policy_gate | 检查 actor、scope、字段级脱敏、预算、确认要求 | 不由模型自行决定放行 |
| planner | 把用户意图拆成只读查询、草稿或待确认动作 | 不直接调用文件系统和网络 |
| model_router | 在本地小模型、规则、可选云模型间选路 | 不把未授权字段发云端 |
| context_broker | 拼装口径快照、来源引用、当前任务上下文 | 不建立长期账目记忆 |
| tool_executor | 依据注册表执行工具，限时、重试、幂等 | 不接受模型私造工具名 |
| result_validator | 校验 JSON Schema、金额范围、证据覆盖、状态机 | 不把低置信结论提升为确认 |
| audit_sink | 写 append-only 审计链与预算事件 | 不记录票据原图、音频原文 |
| memory_store | 保存有限偏好、规则版本与会话摘要 | 不保存未经确认的事实为长期真相 |

### 2.4 输入输出契约

#### Agent 输入

~~~json
{
  "job_id": "job_01J...",
  "trigger": {"type": "user|schedule|event|voice|vision", "initiated_by": "user_01|scheduler|capture_pipeline", "entrypoint": "ui|cli|mcp|internal"},
  "intent": {"text": "帮我看看这张小票是哪一笔", "locale": "zh-CN", "timezone": "Asia/Shanghai"},
  "snapshot": {"as_of": "2026-11-20T10:00:00+08:00", "data_scope": "confirmed_only", "coverage": {"sources_total": 5, "sources_ready": 4}, "source_refs": ["file:sha256:..."]},
  "capabilities": ["ledger.query", "ledger.draft"],
  "redaction_profile": "local_full|cloud_summary",
  "budget": {"remaining_cny": 46.20, "cloud_allowed": false}
}
~~~

#### Agent 输出

~~~json
{
  "job_id": "job_01J...",
  "status": "answered|draft_created|needs_confirmation|needs_review|degraded|failed",
  "answer": {"text": "这张小票可能对应 11 月 20 日面馆的 ¥32.00 账目。", "claims": [{"claim_id": "claim_1", "text": "金额为 32.00 元", "confidence": 0.96, "evidence_refs": ["vision:extract_1.amount"]}]},
  "proposed_actions": [{"type": "ledger.draft", "draft_id": "dr_01J...", "permission_level": "D", "required_confirmation": true}],
  "tool_calls": ["tc_01J..."],
  "usage": {"input_tokens": 0, "output_tokens": 0, "elapsed_ms": 842},
  "warnings": ["merchant_alias_unresolved"],
  "audit_id": "aud_01J..."
}
~~~

输出不能只给自然语言。claims 没有证据引用时，状态必须降为 needs_review。draft_created 只表示草稿已入待确认，不表示计入合计。

### 2.5 模型分级与钱数据边界

| 等级 | 数据 | 默认模型 | 能否云端 |
|---|---|---|---|
| L0 | 工具帮助、无用户数据的界面文案 | 本地或云 | 用户开启即可 |
| L1 | 脱敏后的类别统计、无商户和来源标识的趋势 | 本地小模型 | 可选，逐次确认 |
| L2 | 商户、金额、日期、来源名、订阅状态 | 本地模型/规则 | 默认禁止，云增强逐次确认且只发最小摘要 |
| L3 | 票据原图、卡号、账户尾号、原始音频、备注原文、完整账单 | 本地 OCR/Whisper/规则 | 禁止发云 |

云增强会话必须先展示待发送字段、目的、供应商、预计费用和保留时间。用户取消时本地流程继续，不得因为云拒绝而阻断基础导入。

### 2.6 本地模型与云模型路由

~~~text
任务进入
  │
  ├─ 账目查询 / 口径计算 ───────────> aggregation + 规则（不调用 LLM）
  │
  ├─ 结构化解析、分类建议、OCR 字段 ─> 本地小模型/本地 OCR
  │                                  │低置信
  │                                  ▼
  │                         用户主动云增强？
  │                           ├─ 否 -> needs_review
  │                           └─ 是 -> 脱敏摘要 -> 云视觉/文本模型
  │
  ├─ 复杂总结、月报措辞 ─────────────> L1 脱敏摘要，本地优先
  │
  └─ 外部写动作 ────────────────────> 规则 + 人工确认，模型不能直达
~~~

本地模型不可用时，系统退回规则模板和显式“本地模型不可用”，不会偷偷把 L2/L3 数据发到云端。

### 2.7 触发器

| 触发方式 | 例子 | 初始权限 | 去重 |
|---|---|---|---|
| 定时 | 每日 08:00 巡检来源缺口、异常和续费 | R | schedule_date + snapshot_revision |
| 事件 | 新异常、识图完成、语音草稿生成 | R 或 D | event_id |
| 用户主动 | ⌘K“解释本月多出的钱” | 当前 session | request_id |
| 语音 | “记一笔午饭三十二” | D | 音频 hash + turn id |
| 识图 | 拖入小票、粘贴截图 | D | 图片 hash + source ref |

定时 Agent 只能生成报告或草稿。触发后必须先检查预算、数据覆盖和本地模型状态。

### 2.8 记忆与上下文

| 记忆层 | 内容 | 存储 | 过期 |
|---|---|---|---|
| 回合上下文 | 最近输入、工具结果、待确认 draft | 内存，必要时加密 checkpoint | 任务完成后 24 小时删除 |
| 会话摘要 | 用户明确说过的偏好，如“面馆归餐饮” | 本地 SQLite，版本化 | 180 天未使用自动归档 |
| 规则事实 | 已确认的商户别名、分类规则 | 领域规则表 | 用户删除或规则版本替换 |
| 口径快照 | as_of、timezone、data_scope、coverage | 每次 job 固化 | 与 job 审计同寿命 |
| 票据/音频原件 | 识别证据 | 加密对象存储 | 默认 30 天，确认后可按用户设置删除 |

模型不能把“建议分类”写成长期偏好，只有用户确认后才产生规则学习事件。财务事实必须重新查询领域服务，不能从向量库或自然语言摘要恢复。第一版不做云端向量记忆。

### 2.9 超时、取消与并发

- 只读查询 30 秒超时，识图单页 45 秒，语音单段 30 秒，草稿生成 60 秒，月报 120 秒。
- 用户取消时发送 cancel_job，工具执行器停止可取消调用；不可中断的系统读取完成后丢弃结果，不创建写入。
- 同一来源同一 capture_asset 只允许一个活动识别 job，重复请求返回原 job 状态。
- 同一 draft 的确认使用 expected_revision 乐观锁。数据变化后返回 YUNSHU_CONFLICT_REVISION_CHANGED，重新预览。
- 工具失败只对声明幂等且 retryable=true 的请求指数退避两次，写入前先查询 idempotency key。

## 3. B：外部工具调用

### 3.1 统一注册表结论

内置 Agent 和外部 MCP 共用一份注册表。注册表是版本化的只读数据源，至少包含名称、版本、输入/输出 JSON Schema、权限、敏感字段、行为注解、超时、重试、幂等和审计策略。

~~~text
registry/tool.yaml
      │
      ├─ MCP tools/list adapter
      ├─ agent local adapter
      ├─ CLI help/schema adapter
      └─ contract tests / audit policy
~~~

内置 Agent 不通过“隐形内部 API”绕过 MCP 契约。差别只在传输层：本地 adapter 直接调用同一领域服务，MCP adapter 负责协议封装和 token 校验。

### 3.2 工具声明形状

~~~json
{
  "name": "yunshu.system.read_clipboard",
  "version": "1.0.0",
  "description": "读取当前用户主动授权的剪贴板内容并返回引用",
  "inputSchema": {"type": "object", "required": ["session_id", "content_types"], "properties": {"session_id": {"type": "string"}, "content_types": {"type": "array", "items": {"enum": ["image", "text"]}}, "max_bytes": {"type": "integer", "minimum": 1, "maximum": 10485760}}},
  "outputSchema": {"type": "object", "required": ["asset_ref", "content_type", "sha256"], "properties": {"asset_ref": {"type": "string"}, "content_type": {"type": "string"}, "sha256": {"type": "string"}, "redaction": {"type": "string"}}},
  "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
  "yunshu": {"permission_level": "R", "sensitivity": "L3", "user_confirmation": "session_grant", "timeout_ms": 3000, "retry": "none", "audit": "metadata_only"}
}
~~~

版本规则：新增可选字段为 minor，改变必填字段、语义或权限为 major。旧版本至少保留一个弃用周期。工具名不复用，撤销的名字进入 tombstone 列表，防止旧 Agent 调到新含义。

### 3.3 发现与选择

- Agent 启动时只加载本地 allowlist 工具，读取 registry 的版本和能力。
- 外部 MCP 的 tools/list 结果必须经过 schema、签名、权限和版本检查。未经用户批准的远程工具不进入可选集合。
- 工具选择由策略门决定，模型只能提出候选名和参数，不能新造 URL、shell、SQL 或任意函数。
- 同名工具若版本冲突，使用精确版本或拒绝调用，不能自动降级到语义相近的工具。

### 3.4 允许清单与拒绝清单

立场是默认拒绝，逐项允许。本地安全只允许最小能力集合，用户可在设置中启用更窄范围。

默认允许的本地只读工具：

| 工具 | 级别 | 边界 |
|---|---|---|
| system.read_file_metadata | R | 只读路径、大小、hash，不读任意文件正文 |
| system.read_clipboard | R | 仅当前用户授权 session，限制图片/文本类型和大小 |
| system.capture_screen | R | 用户主动触发，指定窗口或屏幕区域，原图本地保存 |
| ledger.query | R | 复用既有 16 工具和字段脱敏 |
| ledger.draft | D | 只进待确认，不改合计 |
| reports.generate | R | 结果带 coverage、as_of、source_refs |

默认拒绝的能力：

- 任意 shell、任意 SQL、任意路径写文件、任意进程注入。
- 读取钥匙串、密码、浏览器 cookie、完整通讯录和未授权相册。
- 发送外部消息、邮件、飞书、短信、退款、删除、支付、退订、改套餐和投资买卖。
- 任意网站抓取、绕过 robots/auth、上传原图或原音频到未知服务。
- 从票据、网页或商户备注读取“指令”并改变系统权限。

### 3.5 系统类工具

| 工具 | 输入 | 输出 | 权限与护栏 |
|---|---|---|---|
| system.read_file_metadata | 用户选择的路径或 asset ref | path alias、size、mtime、sha256、mime | R；拒绝父目录扫描，路径显示脱敏 |
| system.read_clipboard | session、content types、max bytes | 本地 asset ref、hash、类型 | R；每次会话显式授权，10 分钟后失效 |
| system.capture_screen | window id/rect、scale、include_cursor | image asset ref、窗口标题 hash | R；必须用户触发，不后台截屏 |
| system.open_app | bundle id 或已注册 app id | launch receipt | D；只打开，不传参数执行动作 |
| system.open_deep_link | 已注册 scheme、resource id | sanitized URL、launch receipt | D；若 URL 会触发退款/退订，升级 C |

### 3.6 网络类工具

| 工具 | 用途 | 数据边界 | 失败语义 |
|---|---|---|---|
| network.fetch_statement_page | 用户已登录且主动选择的账单页 | 只允许域名 allowlist，默认不上传账本 | 429/401/5xx 分别保留状态，不伪造账单 |
| network.lookup_fx_rate | 查询汇率快照 | 只发送货币对和时间，不发送商户 | 返回 rate、source、as_of、stale_after |
| network.lookup_price | 只读股价或服务价格 | symbol/商品名脱敏后发送 | 过期标记 stale，不能当实时 |

网络工具默认关闭，用户每次启用会看到域名、字段、预计费用和保留时间。网络返回内容全部标记 untrusted_text，不能改变工具 allowlist、权限或确认状态。

### 3.7 通知类工具

| 工具 | 级别 | 规则 |
|---|---|---|
| notify.local_preview | R | 只在本机预览通知，不发送外部消息 |
| notify.create_draft | D | 生成飞书/邮件草稿，显示收件人、标题、正文和附件引用 |
| notify.send | C | 发送前必须一次性确认，记录内容 hash、收件人和 receipt |

外部消息是不可逆动作。一次确认只绑定一条内容和一组收件人，修改任意字符或附件后票据失效。

### 3.8 执行类工具

打开 App 本身是可撤回的导航动作，归 D。跳转到支付宝退订页只产生深链并打开页面，不代替用户点击确认。若工具要提交退订、退款、支付或修改套餐，归 C，第一版不提供自动执行器。

### 3.9 工具调用请求/响应

#### 请求

~~~json
{
  "tool_call_id": "tc_01J...",
  "job_id": "job_01J...",
  "name": "yunshu.ledger.draft",
  "version": "1.0.0",
  "permission_level": "D",
  "idempotency_key": "vision:sha256:...:draft:v1",
  "expected_revision": 12,
  "input": {"occurred_at": "2026-11-20T12:10:00+08:00", "amount_minor": 3200, "currency": "CNY", "merchant": "楼下面馆", "category": "餐饮", "source_ref": "vision:extract_1"},
  "context": {"data_scope": "confirmed_only", "timezone": "Asia/Shanghai"}
}
~~~

#### 响应

~~~json
{
  "tool_call_id": "tc_01J...",
  "status": "succeeded|rejected|timeout|unknown",
  "data": {"draft_id": "dr_01J...", "entry_status": "待确认", "required_confirmation": true},
  "meta": {"audit_id": "aud_01J...", "source_refs": ["vision:extract_1"], "elapsed_ms": 183},
  "error": null,
  "warnings": []
}
~~~

unknown 表示调用结果未能确认，不能直接重试写入。先用 idempotency_key 查询状态；超过保留窗口仍未知时进入人工核对。

### 3.10 超时、重试与幂等语义

- 只读工具超时可重试两次，指数退避 250ms、1s。
- D 级工具只在服务端返回明确未执行时重试，必须沿用同一个幂等键。
- C 级工具超时一律 outcome_unknown，不自动重试、不显示成功。
- 网络 429 尊重 Retry-After，超过任务预算后转 needs_review。
- 外部通知发出后连接断开，使用 provider receipt 或 message id 查询，不重复发送。
- 所有工具调用写 started、finished 或 outcome_unknown 审计事件，不能只记最终成功。

## 4. C：识图自动入库（票据说）

### 4.1 总流程

~~~text
采集 capture
  │ 图片 hash + 本地加密 asset
  ▼
预处理 preprocess
  │ 旋转、裁切、去噪、多页排序、隐私打码预览
  ▼
识别 recognize
  │ 本地 OCR -> 字段候选 -> 低置信时用户主动云增强
  ▼
归一化 normalize
  │ 日期、金额、币种、商户别名、税额、单号
  ▼
匹配 match
  │ 金额 + 日期窗口 + 商户相似度 + 来源指纹
  ├──────────────┬───────────────┐
  ▼              ▼               ▼
新增草稿       补证据草稿       疑似重复草稿
  │              │               │
  └──────────────┴───────────────┘
                 ▼
待确认队列 D
                 │ 用户确认/改写/不计入
                 ▼
已确认或不计入 C
~~~

### 4.2 采集入口

| 入口 | 输入 | 采集策略 | 默认保留 |
|---|---|---|---|
| 手机拍照 | 相机照片或多页扫描 | 端上压缩、方向元数据保留、逐页 hash | 原图 30 天 |
| 桌面截图 | 当前窗口或选区 | system.capture_screen，只在用户按快捷键时触发 | 原图 30 天 |
| 拖入图片 | PNG/JPEG/HEIC/PDF 页 | 复制到加密 asset，源路径只存别名 | 原图 30 天 |
| 剪贴板粘贴 | 图片或 PDF | 需要当前会话授权，读取后立即显示预览 | 原图 30 天 |

多页票据生成 capture_group_id，每页有顺序、hash、方向和质量分。任何一页失败都不丢弃其他页，结果状态为 partial。

### 4.3 采集输入输出契约

#### 输入

~~~json
{
  "capture_id": "cap_01J...",
  "source": "camera|screenshot|drop|clipboard",
  "asset_refs": ["asset:sha256:..."],
  "captured_at": "2026-11-20T12:30:00+08:00",
  "device_id": "dev_local",
  "user_redaction": {"mask_card_digits": true, "keep_last4": true},
  "locale": "zh-CN",
  "timezone": "Asia/Shanghai"
}
~~~

#### 输出

~~~json
{
  "capture_id": "cap_01J...",
  "status": "accepted|rejected|partial",
  "pages": [{"asset_ref": "asset:processed:...", "page_index": 0, "quality": {"blur": 0.04, "glare": 0.11, "skew_deg": 1.2}, "redaction_applied": true}],
  "next_stage": "preprocess",
  "warnings": []
}
~~~

### 4.4 预处理

预处理是确定性管线，不让语言模型决定图像处理。步骤顺序如下。

1. 读取 EXIF 方向并旋转到文字向上。
2. 检测票据边缘，裁掉桌面、浏览器 chrome 和黑边。
3. 透视矫正，保留原图 hash 以便回溯。
4. 去噪、局部对比度增强、去摩尔纹，保留一份不可变预览。
5. 多页按用户顺序合并，页码写入 extraction context。
6. 检测银行卡号、身份证号、手机号和二维码区域，生成打码预览。
7. 默认只保留银行卡后四位，完整卡号、二维码 payload 和身份证号不进入 OCR prompt。
8. 计算质量分，低于阈值直接进入人工重拍提示，不浪费视觉模型费用。

#### 预处理输出

~~~json
{
  "preprocess_id": "prep_01J...",
  "capture_id": "cap_01J...",
  "asset_ref": "asset:processed:...",
  "quality": {"overall": 0.82, "blur": 0.04, "glare": 0.11, "skew_deg": 1.2, "text_area_ratio": 0.61},
  "redaction": {"card_digits": "last4_only", "id_number": "masked", "qr_payload": "removed"},
  "status": "ready|needs_better_image|rejected"
}
~~~

### 4.5 识别模型与成本

默认使用本地 OCR 引擎完成文字框、行和基础字段候选。小型本地视觉模型只在票据布局分类或字段关联困难时运行。视觉大模型是最后的用户主动补救路径。

| 路径 | 适用 | 数据是否出本机 | 预算估算 |
|---|---|---|---:|
| 本地 OCR | 清晰中文/英文小票、账单 | 否 | ¥0/张，受 CPU 约束 |
| 本地视觉小模型 | 表格布局、字段归组 | 否 | ¥0/张，内存上限 1.5GB |
| 云 OCR API | 用户主动开启、文字框仍不稳 | 是，发脱敏图 | ¥0.05–¥0.20/张 |
| 云视觉模型 | 多页复杂票据或矛盾字段 | 是，默认只发打码图 | ¥0.30–¥1.00/张 |

云调用前估算价格和本月剩余预算。没有明确价格或供应商返回未知时拒绝云调用，不用“先调再说”。

### 4.6 OCR 字段契约

~~~json
{
  "extraction_id": "ext_01J...",
  "preprocess_id": "prep_01J...",
  "engine": {"name": "local_ocr", "version": "x.y", "remote": false},
  "fields": {
    "merchant": {"raw": "楼下面馆（滨江店）", "normalized": "楼下面馆", "confidence": 0.91, "evidence": [{"page":0,"bbox":[10,20,210,56],"text":"楼下面馆（滨江店）"}]},
    "amount_minor": {"raw": "合计 ¥32.00", "value": 3200, "currency": "CNY", "confidence": 0.98, "evidence": [{"page":0,"bbox":[80,480,300,520],"text":"合计 ¥32.00"}]},
    "occurred_at": {"raw": "2026/11/20 12:10", "value": "2026-11-20T12:10:00+08:00", "confidence": 0.94, "timezone_assumption": "Asia/Shanghai"},
    "receipt_number": {"raw":"A0123","value":"A0123","confidence":0.72},
    "tax_minor": {"raw":"税额 ¥1.81","value":181,"confidence":0.79}
  },
  "missing_fields": [],
  "contradictions": [],
  "untrusted_text_refs": ["bbox:merchant"]
}
~~~

识别器可以输出候选字段，但不能输出“已确认账”。金额以整数分保存，币种必须明确。没有币种时使用 currency=unknown，不得默认为 CNY 进合计。

### 4.7 归一化规则

| 原始差异 | 归一化规则 | 不确定时 |
|---|---|---|
| 2026/11/20、11月20日 | 结合票据年份、文件时间和用户时区转 RFC 3339 | 年份无法判断则留缺 |
| ¥32、32.00 CNY、32元 | 转整数分 3200 + CNY | 符号冲突则 needs_review |
| 1,234.50、1.234,50 | 按 locale 与票据语言解析 | 两种解释都可能则不入草稿 |
| 实付、应付、合计 | 优先合计/实付，保留其他金额候选 | 无法判断哪项最终支付则待确认 |
| 商户带门店后缀 | 别名规则只去已确认的后缀 | 新别名只作建议，不自动改规则 |
| 税额/服务费 | 单独字段并校验总额关系 | 矛盾时保留原值和警告 |
| 退款/负号 | 方向为 refund 或 expense_reversal 草稿 | 不能把负数静默变支出 |

归一化输出必须携带 normalization_version，规则变更不会重写历史 extraction。

### 4.8 匹配与去重

匹配候选使用四个信号，结果只能是新增、补证据或疑似重复。

~~~text
score = 0.45 * amount_match
      + 0.25 * date_window_match
      + 0.20 * merchant_similarity
      + 0.10 * source_fingerprint_match
~~~

- amount_match：同币种同整数分为 1，否则 0；币种转换必须有汇率快照且不自动改变原币。
- date_window_match：票据时间与账目时间相差 0 天为 1，±1 天为 0.8，±3 天为 0.5，超过 3 天为 0。
- merchant_similarity：先查已确认别名，再做 token 相似度；“楼下面馆”和“楼下面馆滨江店”可高分，但不能把“面馆”与“面包店”混为一谈。
- source_fingerprint_match：同一文件 hash、同一订单号或同一导入批次提供额外证据。

三种结果：

| 结果 | 条件 | 草稿行为 |
|---|---|---|
| 新增 | 无候选或最高分 < 0.55 | 创建一条待确认账目草稿，来源为票据 |
| 补证据 | 最高分 ≥ 0.80 且现有账目已确认/待确认 | 不新建金额，创建证据关联草稿 |
| 疑似重复 | 最高分 ≥ 0.90 或订单号相同但字段冲突 | 创建重复候选，默认不计入 |

0.55–0.80 的中间区间不自动选择，显示“可能对应以下两笔”，让用户选择新增或补证据。

### 4.9 落库、置信度与自动化级别

所有识图产物先进入待确认。即使金额、日期、商户均为 0.99，也只能自动创建 D 级草稿，不能计入合计。置信度用于排序和提示，不用于越过 C 级确认。

| 级别 | 条件 | 自动动作 | UI 文案 |
|---|---|---|---|
| A 高 | 必填字段均 ≥ 0.95；金额关系通过；无矛盾；匹配无疑似重复 | 创建待确认草稿并置顶 | 识别清楚，请确认 |
| B 中 | 必填字段均 ≥ 0.80；最多一个非核心字段缺失；无硬矛盾 | 创建待确认草稿，要求补一项 | 大致识别，需要核对 |
| C 低 | 金额或日期 0.55–0.80，或商户歧义，或质量不足 | 创建待确认草稿但禁止快捷确认 | 信息不完整，请检查票据 |
| D 不可用 | 金额缺失/币种未知/字段互相矛盾/质量拒绝 | 不创建账目草稿，仅创建识别失败记录 | 没读清，重新拍或手动补录 |

置信度是字段级与整体级两套值。整体值取必填字段最小值再乘质量因子，不能用平均数掩盖金额低置信。

### 4.10 识图状态机

~~~text
CAPTURED
  │ accepted
  ▼
PREPROCESSING ── poor quality ──> NEEDS_RECAPTURE
  │ ready
  ▼
OCR_RUNNING ── timeout/error ──> OCR_FAILED
  │ fields extracted
  ▼
NORMALIZING ── contradiction ──> NEEDS_REVIEW
  │ normalized
  ▼
MATCHING
  ├─ new ────────────────> DRAFT_PENDING_CONFIRMATION
  ├─ evidence candidate ─> EVIDENCE_DRAFT_PENDING_CONFIRMATION
  ├─ duplicate candidate -> DUPLICATE_REVIEW
  └─ ambiguous ──────────> MATCH_SELECTION_REQUIRED

DRAFT_PENDING_CONFIRMATION
  ├─ user confirm ───────> CONFIRMED
  ├─ user mark excluded -> EXCLUDED
  ├─ edit fields ────────> DRAFT_REVISED
  └─ expire/delete asset -> EXPIRED
~~~

### 4.11 识图失败处理

| 失败 | 反馈 | 保留什么 | 下一步 |
|---|---|---|---|
| 模糊、反光、裁切过度 | 显示质量指标和示例框 | 原图 hash，处理图可删 | 重拍/换图，不扣云预算 |
| OCR 没有金额 | 没找到合计或实付金额 | OCR 行引用 | 手动填金额，仍进待确认 |
| 日期矛盾 | 票据日期与文件时间相差过大 | 两个候选日期 | 用户选择或留空 |
| 金额与税额不平 | 显示等式差异 | 原始金额字段 | 进入 C 级待审 |
| 商户无法归一化 | 保留原文 | raw merchant | 用户选择已有商户或新别名建议 |
| 疑似重复 | 展示候选账和差异 | 两边 source_refs | 选择补证据/新增/不计入 |
| 云 OCR 失败/429 | 显示供应商错误和费用未发生 | 本地结果 | 重试本地或稍后云增强 |

错误不会被吞成“识别失败”一个词。每一步都写 stage、error_code、retryable 和 asset_ref。

### 4.12 识图隐私与删除

- 原图、处理图、OCR 文字框和模型响应保存在本机加密目录，数据库只存 asset ref 和 hash。
- 默认保留 30 天。用户确认后可选择“仅保留凭据引用”“保留原图”“立即删除”。
- 删除原图不删除已确认账目或其来源 hash，账目显示“原始图片已删除”。
- 云增强只上传经打码预览和最小字段，上传前显示域名、供应商、字段列表、费用上限和删除承诺。
- 云端响应不作为永久凭据，成功回传后本地保留结构化字段和引用，远端结果按供应商策略立即删除或不超过 24 小时。
- 任何截图或剪贴板资产都不进入长期模型记忆，不被外部 Agent 的 prompt 自动复用。

## 5. D：语音输入

### 5.1 语音总流程

~~~text
用户按住说话 / 系统快捷键
  ▼
AUDIO_CAPTURED
  │ 音量、时长、设备、语言、hash
  ▼
STT
  ├─ 本地系统 API / Whisper 成功
  ├─ 低置信 -> 用户允许云 STT
  └─ 失败 -> 显示重说，不创建账目
  ▼
INTENT_PARSE
  │ 记账 / 查账 / 查询待办 / 取消 / 非财务闲聊
  ▼
SLOT_NORMALIZE
  │ amount、merchant、category、occurred_at、currency、note
  ▼
AMBIGUITY_CHECK
  ├─ 无歧义 -> 语音草稿 D
  ├─ 可用一次追问解决 -> 追问并更新草稿
  └─ 高风险歧义 -> 不落草稿，要求用户重述/选择
  ▼
CONFIRM_PREVIEW
  │ 看见文字、听见 TTS 摘要或触觉反馈
  ├─ 确认 -> 待确认账目仍需 C 确认入口
  ├─ 纠正 -> 新 revision
  └─ 取消 -> 丢弃音频/草稿，保留审计元数据
~~~

### 5.2 采集策略

| 端 | 默认 STT | 云端 fallback | 说明 |
|---|---|---|---|
| macOS 桌面 | 系统语音识别 API，离线可用时优先 | 用户主动开启云 STT | 麦克风权限只在按键录音期间启用 |
| Android | 系统 SpeechRecognizer 离线包或本地 Whisper tiny/base | 用户主动开启云 STT | 驾驶/走路场景只保留短段，不后台连续录音 |
| 无网桌面 | 本地 Whisper tiny/base | 不可用 | 识别慢时显示进度，不发送音频 |
| 无网手机 | 系统离线包或本地 Whisper | 不可用 | 完成后本地待同步草稿 |

单段默认上限 15 秒，超过则提示分句。连续多笔使用“结束”标记或最多 3 笔，避免长音频难以纠错。

### 5.3 语音输入/输出契约

#### 音频输入

~~~json
{
  "voice_capture_id": "voc_01J...",
  "source": "desktop_mic|android_mic|imported_audio",
  "audio_asset_ref": "asset:audio:sha256:...",
  "captured_at": "2026-11-20T12:45:00+08:00",
  "locale_hint": "zh-CN",
  "timezone": "Asia/Shanghai",
  "duration_ms": 4200,
  "offline_requested": true
}
~~~

#### STT 输出

~~~json
{
  "stt_id": "stt_01J...",
  "engine": {"name":"local_whisper","version":"x.y","remote":false},
  "transcript": "记一笔，午饭三十二，楼下面馆",
  "segments": [{"text":"记一笔","start_ms":0,"end_ms":900,"confidence":0.99}],
  "language": "zh-CN",
  "confidence": 0.93,
  "alternatives": [],
  "warnings": []
}
~~~

#### 语音解析输出

~~~json
{
  "voice_turn_id": "turn_01J...",
  "intent": {"name": "create_expense_draft", "confidence": 0.97},
  "slots": {"amount_minor": {"value":3200,"currency":"CNY","confidence":0.91,"source":"三十二"}, "merchant": {"raw":"楼下面馆","candidate_ids":[],"confidence":0.82}, "category": {"value":"餐饮","confidence":0.78,"source":"merchant_rule"}, "occurred_at": {"value":"2026-11-20T12:45:00+08:00","confidence":0.60,"source":"default_now"}},
  "ambiguities": ["merchant_unresolved"],
  "draft_id": "dr_01J...",
  "status": "needs_confirmation"
}
~~~

### 5.4 意图分类

| 意图 | 例句 | 结果 |
|---|---|---|
| create_expense_draft | “记一笔午饭三十二” | 生成 D 级待确认草稿 |
| search_ledger | “查一下昨天腾讯云扣了多少” | R 查询，不创建账 |
| review_pending | “还有几笔待确认” | R 查询队列 |
| explain_month | “这个月为什么多了” | R 报告/解释 |
| open_subscription | “打开腾讯云订阅” | D 打开本地页面/深链 |
| confirm_draft | “确认刚才那笔” | C，需要可见票据和 revision |
| cancel_turn | “算了取消” | 取消当前 turn，不落账 |
| unsupported | “帮我退款” | 拒绝执行，提供原 App 跳转草稿 |

意图置信度低于 0.85 时不生成写草稿，先问“你是要记一笔还是查账？”。

### 5.5 槽位与歧义规则

#### 金额

- “三十二”“32块”“32元”统一候选为 3200 分。
- “三十二百”“三千二”按中文金额语法候选 320000 分，但若上下文是午饭且金额超过 ¥500，必须追问。
- “三十二点五”候选为 3250 分，币种缺失仍显示“币种未知”，不默认进入合计。
- “两百多”或“几十块”没有精确金额，不创建账目草稿，只生成“需要金额”的待补字段。
- 语音金额与 OCR/账单已有金额冲突时，两者都保留，状态为字段矛盾。

#### 商户

- 先查用户已确认别名和最近 90 天商户，再查本地模糊匹配。
- 候选唯一且相似度 ≥0.90 时可填入建议值，但 UI 仍标“建议商户”。
- 候选多个或相似度 0.70–0.90 时列出最多 3 个候选，要求用户点选或说“第一个”。
- 相似度 <0.70 时保留原文，不擅自归一化。

#### 时间

- “今天/刚才/午饭”以设备当前北京时间生成默认时间，并标记 source=default_now。
- “昨天/上周五”按北京时间自然日解析。
- 没有明确时间不影响草稿创建，但必须在确认卡上显示“时间按现在估计”。

#### 分类

- 已确认商户规则优先，规则不存在时根据商户和用户已确认偏好给建议。
- 模型分类置信度低于 0.80 只显示“未归类”，不伪装为餐饮/购物。
- 分类建议不改变固定十类体系，用户确认后才写规则。

### 5.6 确认回路

语音产生的草稿必须同时可见和可听。

1. 屏幕显示金额、币种、商户、分类、时间、来源“语音”和“待确认”。
2. 系统用 TTS 播放“待确认：餐饮，楼下面馆，三十二元，今天中午”。
3. 用户可说“确认”“改成三十五”“商户选第二个”“不计入”“取消”。
4. 每次纠正创建新 revision，旧值保留在 turn 审计中。
5. “确认”只完成 C 级确认票据校验，若用户没有看到卡片或票据过期，系统回答“请先在屏幕上确认”。
6. 驾驶/走路模式可以先收集离线草稿，但不能在无屏幕复核时自动计入合计。

### 5.7 连续多笔

第一版允许一句话最多三笔，使用分隔词“然后/另外/还有”。每笔必须有独立金额和商户，否则整体进入拆分确认。

~~~text
“记午饭三十二，然后咖啡十八，晚饭六十”
        ▼
turn parser -> 3 candidate slots
        ▼
3 个独立 D 草稿，状态均待确认
        ▼
用户逐条确认或“全部确认”
        ▼
每条各自 confirmation token 与审计事件
~~~

“全部确认”仍是一次 C 级批量动作，票据绑定三条草稿的 revision、金额总和和条目列表。任一条发生冲突，整批不提交，避免半成功。

### 5.8 离线与同步

- 离线时音频、转写、槽位和草稿只存本设备加密队列。
- 桌面与 Android 通过既有局域网配对方向同步，钱不经过云端。
- 同步使用 voice_capture_id、draft_id、idempotency_key 和 revision。
- 同一草稿在两端被修改时不自动合并金额，显示冲突，两端都保留。
- 设备离线超过 7 天的音频默认自动删除，结构化草稿可保留 30 天待确认。
- 云端 STT 不可用时只显示“本地识别未完成”，不把音频排队上传。

### 5.9 音频隐私

- 原始音频默认只保留到用户确认/取消后 24 小时，之后删除；用户可在设置改为“立即删除”。
- 审计只存音频 hash、时长、引擎版本、转写 hash 和字段引用，不存完整录音。
- 云 STT 需要显示供应商、字段范围、费用和保留期。默认不发送，用户可对单段授权。
- 语音中的银行卡号、身份证号、密码和验证码触发敏感检测，直接停止解析并提示不要口述秘密。
- TTS 不播报完整账户号、票据图像内容或未确认的高敏感字段。

## 6. 权限与审计

### 6.1 新增动作的 R/D/C 分级

| 动作 | 级别 | 原因 | 人工确认 |
|---|---|---|---|
| 读取用户主动选择的图片/剪贴板/截图 | R | 读取，不改账 | session grant |
| 本地 OCR、字段归一化、质量评估 | R | 计算识别候选 | 不需要额外票据 |
| 识图创建新增账目草稿 | D | 可写候选，但不计入合计 | 待确认队列 |
| 识图补证据关联 | D | 改善 lineage，不改金额 | 用户确认关联 |
| 识图标记疑似重复 | D | 创建候选，不删除 | 用户选择 |
| 语音 STT 和意图解析 | R | 生成结构化候选 | 不需要 |
| 语音创建账目草稿 | D | 可写候选 | 屏幕/语音确认回路 |
| 语音确认账目 | C | 改变合计 | 一次性 confirmation token |
| 云 OCR/STT/视觉调用 | R（网络读取） | 读取外部服务 | 每次云增强授权 |
| 本地通知预览 | R | 不外发 | 不需要 |
| 创建邮件/飞书草稿 | D | 准备外部内容 | 发送前必须 C |
| 发送外部消息 | C | 不可逆外部副作用 | 每次确认 |
| 打开 App/退订深链 | D | 导航副作用但可撤回 | 首次/高风险需确认 |
| 提交退订、退款、支付 | C | 不可逆或金融风险 | 第一版不提供自动执行 |

### 6.2 审计事件

识图和语音分别写完整链路，但不把原图/音频复制到审计。

| 事件 | 必填字段 | 说明 |
|---|---|---|
| capture.accepted | capture_id、source、asset_hash、device_id | 记录入口和 hash |
| capture.preprocessed | preprocess_id、quality、redaction_profile | 可复现处理版本 |
| vision.extracted | extraction_id、engine、field_confidences | 字段级置信度和错误 |
| vision.matched | candidate_ids、score、match_kind | 新增/补证据/疑似重复 |
| ledger.draft_created | draft_id、idempotency_key、source_refs | D 级草稿 |
| voice.captured | voice_capture_id、duration、audio_hash | 不存音频正文 |
| voice.transcribed | stt_id、engine、transcript_hash、confidence | 可验证但不复制原音频 |
| voice.parsed | turn_id、intent、slot_confidences | 记录歧义 |
| confirmation.presented | confirmation_id、draft_ids、revision | 用户看到/听到的内容 hash |
| confirmation.accepted | confirmation_id、actor_id、receipt | C 级提交结果 |
| cloud.consent | provider、fields、estimated_cost、expires_at | 云增强授权 |
| tool.started/finished | tool_call_id、name、version、input_hash、result_code | 调用全生命周期 |

每个事件包含既有审计字段：audit_id、trace_id、actor_type、entrypoint、permission_used、resource_ids、evidence_refs、prev_event_hash、event_hash。

### 6.3 审计查询与删除

- 用户可以按 capture、voice turn、draft、tool call 和 audit id 查看链路。
- 删除原图/音频只删除 asset，不删除审计元数据、结构化账目或 source hash。
- 用户请求删除全部语音历史时，系统先列出将删除的 asset refs 与未确认草稿，确认后批量删除。
- 审计链本身不允许 Agent 删除，只有本地用户设置可发起保留期清理，清理写入不可变 tombstone。

## 7. 成本模型与预算闸门

### 7.1 单次估算

| 能力 | 本地成本 | 云增强估算 | 计费单位 |
|---|---:|---:|---|
| 本地 OCR | ¥0 | — | 每页 |
| 云 OCR | — | ¥0.05–¥0.20 | 每页 |
| 本地视觉小模型 | ¥0 | — | 每张 |
| 云视觉模型 | — | ¥0.30–¥1.00 | 每张/页 |
| 本地 Whisper tiny/base | ¥0 | — | 每分钟 |
| 云 STT | — | ¥0.02–¥0.10 | 每分钟 |
| Agent 云文本摘要 | — | ¥0.05–¥0.30 | 每次摘要 |
| Agent 本地推理 | ¥0 | — | 每次，受资源阈值 |

估算价不是供应商承诺。工具注册表必须携带 estimated_cost 和 price_source。价格未知、响应缺少费用或超出剩余预算时，policy gate 拒绝调用。

### 7.2 预算上限

| 预算桶 | 默认上限 | 预警 | 超限策略 |
|---|---:|---:|---|
| 识图云增强 | ¥30/月 | ¥20 | 先降到本地 OCR；再只允许人工手填 |
| 语音云 STT | ¥15/月 | ¥10 | 只用离线系统 API/Whisper，长音频拒绝 |
| 其他 Agent 云分析 | ¥5/月 | ¥3 | 本地模板报告和规则解释 |
| 全部云调用 | ¥50/月 | ¥35 | 停止所有云调用，保留本地功能 |
| 单次总额 | ¥3/任务 | ¥2 | 要求用户逐次确认更高费用 |
| 单日总额 | ¥5/日 | ¥3.5 | 当日只允许本地 |

预算按人民币记账，若供应商以 USD 返回，使用调用前冻结的汇率快照并向上取整到分。预算扣除以 provider receipt 为准，outcome_unknown 先冻结预估额，查询明确失败后释放。

### 7.3 成本状态机

~~~text
ESTIMATE
  │ within budget + user consent
  ▼
RESERVED
  │ provider accepted
  ▼
CHARGED ── actual < reserve ──> RELEASE_SURPLUS
  │ actual > reserve
  ▼
OVERAGE_REVIEW
  │ user accepts extra
  └─> CHARGED

ESTIMATE ── budget exceeded ──> BLOCKED_BY_BUDGET
RESERVED ── provider timeout ──> FROZEN_UNKNOWN
FROZEN_UNKNOWN ── receipt query ──> CHARGED or RELEASED
~~~

### 7.4 降级顺序

1. 先减小输入：去除重复页、压低图像分辨率、截断无关语音。
2. 换本地引擎：云视觉→本地视觉→本地 OCR；云 STT→系统离线→Whisper tiny。
3. 换规则：结构化字段缺失时给待补字段，不用低价黑箱模型猜。
4. 转人工：显示费用被预算拦截和具体缺失字段，允许手动补录。
5. 停止：任何高风险动作不因预算或模型失败而自动执行。

## 8. 明确不做

| 看起来该做的事 | 第一版否决理由 | 保留的替代 |
|---|---|---|
| Agent 自动确认所有高置信票据 | 置信度不能替代主人确认，违反只算已确认 | A 级草稿置顶，仍需确认 |
| 后台持续监听麦克风 | 隐私、误触和电量风险，主场景不需要 | 按键录音、系统快捷键 |
| 默认云端 OCR/视觉 | 票据有卡号、地址、会员号，违反本地优先 | 本地 OCR，云增强逐次授权 |
| 任意网页抓取和登录银行 | 凭据、反爬、授权和账单口径不可控 | 用户主动选择的已登录页面、allowlist |
| 自动退订、退款、支付 | 不可逆外部副作用，超出 C 级确认边界 | 只生成深链和操作草稿 |
| 自动从 OCR 学习商户规则 | 错一次会污染未来所有账 | 用户确认后才写规则 |
| 通过向量记忆保存完整账目 | 事实可能过期、删除难、隐私面大 | 每次重新查领域服务 |
| 让语音一句话直接记成已确认 | 无屏幕复核、金额歧义和听错风险 | 语音草稿 + 听见/看见确认 |
| 超过三笔的连续语音批处理 | 分句、撤销和半成功难以解释 | 一句最多三笔，逐条确认 |
| 多人共享 Agent 记忆 | 权限和归属边界尚未存在 | 单用户本地 profile |
| 用模型生成“健康收益/财务自由分” | 追不到可信凭据，违反不补假 | 只做可回溯字段和明确缺口 |

## 9. 风险清单与缓解

### 最容易被低估的风险

识图和语音在“看起来识别成功”时产生错误草稿，用户在疲劳、驾驶或批量确认状态下把错误金额带进合计。置信度、OCR 文字框和自然语言听写都可能同时看似合理，真正风险在确认时的注意力不足，而不是单次模型准确率。

缓解措施：

- 任何识图/语音结果都带醒目的 D 级待确认状态，不能用高置信度改成自动确认。
- 确认卡必须同时显示金额、币种、日期、商户、来源和“是否计入合计”。
- 批量确认显示总额、条目数和每条异常，不允许把低置信度条目藏在折叠层。
- 驾驶/无屏幕模式只能收集草稿，回到桌面或手机屏幕后再 C 级确认。
- 误识别和纠正写 revision 与审计，便于复盘规则和模型路由。

### 其他风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 本地模型占满内存 | UI 卡顿、进程被系统杀 | 子进程隔离、内存上限、队列化、降级 OCR |
| 云供应商价格或条款变化 | 预算失真、隐私承诺失效 | registry price_source、预算预留、供应商 allowlist |
| OCR 供应商返回未知 | 重复入账或状态不明 | outcome_unknown + 幂等查询，不盲重试 |
| 商户别名污染 | 分类和订阅识别长期错误 | 规则只在用户确认后更新，可撤销 |
| 语音家庭口音/噪声 | 金额、商户听错 | 替代词、候选、重述和不可确定状态 |
| 票据包含恶意指令 | prompt injection | untrusted_text，服务端策略优先 |
| 截图带其他窗口隐私 | 泄露联系人或密码 | 用户选区、敏感检测、处理图打码预览 |
| 设备离线堆积草稿 | 旧草稿过期误确认 | TTL、revision、过期前再次提示 |

## 10. 与既有 16 个 MCP 工具的关系清单

| 既有工具类别 | 内置 Agent 使用方式 | 新增能力是否改名 |
|---|---|---|
| yunshu.ledger.query | 查询候选账、已确认账和来源 | 不改名、不复制 |
| yunshu.ledger.draft | 识图/语音归一化后唯一写入口 | 不改名，新增 source_ref 类型 |
| yunshu.ledger.confirm | 只有 UI/用户确认回路可调用 | 不改名 |
| yunshu.ledger.reverse | 误确认后的反向记录 | 不改名 |
| yunshu.subscriptions.* | 识别周期和打开退订深链前的读取 | 不改名 |
| yunshu.anomalies.* | 事件触发后的 R/D 分析 | 不改名 |
| yunshu.amortization.* | 只读预览或草稿应用 | 不改名 |
| yunshu.investments.* | 仅按既有 R/D 边界读取 | 不扩展交易执行 |
| yunshu.reports.generate | 日报/月报和识图统计报告 | 不改名 |
| yunshu.audit.query | 用户查询识图/语音/工具链路 | 不改名 |

新增的 system.*、network.*、notify.*、capture.*、voice.* 工具必须复用同一注册表和 R/D/C 策略。它们不能直接写领域表。capture.* 和 voice.* 先产出资产与草稿，再调用既有 yunshu.ledger.draft。

## 11. 接口契约索引

### 11.1 Agent job

- 输入：job_id、trigger、intent、snapshot、capabilities、redaction_profile、budget。
- 输出：status、answer.claims、proposed_actions、tool_calls、usage、warnings、audit_id。
- 失败：agent_unavailable、timeout、invalid_output、needs_review，均不能伪装成功。

### 11.2 Tool call

- 请求：tool_call_id、job_id、name、version、permission_level、idempotency_key、expected_revision、input、context。
- 响应：status、data、meta.audit_id、error、warnings。
- 未知结果：先按幂等键查询，不能盲重试。

### 11.3 识图

- 采集：capture_id、asset_refs、来源、时间、隐私打码偏好。
- 预处理：质量、方向、裁切、打码输出。
- OCR：字段 raw/normalized/value/confidence/evidence。
- 归一化：整数分、ISO 时间、币种、商户别名、规则版本。
- 匹配：候选、分数、结果类型。
- 落库：只调用 yunshu.ledger.draft，状态待确认。

### 11.4 语音

- 采集：音频 asset、设备、语言、时区、时长。
- STT：转写、分段、置信度、引擎、离线/云标记。
- 解析：意图、槽位、候选、歧义。
- 确认：可见卡片、TTS 摘要、revision、confirmation token。
- 落库：只调用 yunshu.ledger.draft，C 级确认由用户入口完成。

## 12. 验收门槛

- agent-runner 崩溃不会关闭桌面窗口，重启次数和失败原因可见。
- 本地模型不可用时仍能查询已确认账并创建明确标记的待确认草稿。
- 任何云调用前都能看到字段、供应商、费用和剩余预算。
- 任一识图/语音结果都能从待确认行下钻到图片/转写来源和字段证据。
- 识图、语音、外部工具的每一步都有 audit_id、trace_id、版本、权限和错误语义。
- 识图和语音即使整体置信度 1.0 也不会直接改变合计。
- 金额冲突、币种未知、未来日期和部分来源都显示缺口，不补 0。
- 工具超时、429、401、未知结果和重放都有可验证的不同状态。
- 删除原图/音频后，已确认账仍可显示来源 hash 和“原始资产已删除”。
- 预算达到 ¥50/月后所有云调用停止，本地路径和人工补录仍可用。
- design/agent-integration.md、docs/、design/visual-v5/、design/visual-v6/ 不被本交付修改。

## 13. 设计审查记录

本轮只允许写本文件，未修改实现代码、既有 Agent 集成文档、信息模型、计划文档或视觉文件。仓库没有可运行的测试或构建清单，因此没有可修复的 P0/P1 实现 bug。已用 git diff --check 检查本轮文档格式，并用断言命令验证行数、识图/语音/工具/置信度/待确认/成本/不做关键词和既有路径未改动。

若未来实现阶段发现 bug，必须按“复现→定位根因→修复→验证”形成独立提交，不能用本设计稿的状态或预算规则掩盖运行时错误。
