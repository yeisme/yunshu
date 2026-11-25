# 云枢 MCP Server C 级补齐规格说明与实机验收报告

> 日期：2026-11-25 · 任务：`T-yunshu-v75-s5-mcp-c` · 分支：`wt/s5-c-level`
> 改动路径：`internal/app/confirmation.go`、`internal/app/mcp_workflows.go`、`internal/app/mcp_workflows_test.go`、`internal/app/audit.go`、`internal/app/s3_crud_test.go`、`cmd/yunshu-mcp/main.go`、`cmd/yunshu-mcp/protocol.go`、`cmd/yunshu-mcp/tools.go`、`cmd/yunshu-mcp/tools_workflows.go`、`cmd/yunshu-mcp/server_test.go`、`cmd/yunshu-mcp/c_level_test.go`、`docs/mcp-c-level-2026-11-25.md`
> 兼容性：未修改 `internal/app/` 中任何已有公开方法签名；保留 `cmd/yunshu-mcp/tools.go` 调用 `s.app.QuerySubscriptions`（不改回 `ListSubscriptions`）；纯 Go `CGO_ENABLED=0`，零新增第三方依赖。

---

## 1. 完整 16 工具目录（严格对齐 `spec/agent-api.md` §3）

所有工具均在 `tools/list` 公布 Draft 2020-12 `inputSchema`（`additionalProperties: false`）以及完整的 6 项注解：`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint`、`permission_level`、`human_confirmation`。服务端绝不轻信客户端声明。

| # | 工具名 | 级别 | `readOnlyHint` | `destructiveHint` | `idempotentHint` | `openWorldHint` | `human_confirmation` | 对应 `internal/app` 用例 |
|---:|---|---:|---:|---:|---:|---:|---:|---|
| 1 | `yunshu.ledger.query` | `R` | `true` | `false` | `true` | `false` | `false` | `App.QueryEntries` |
| 2 | `yunshu.ledger.draft` | `D` | `false` | `false` | `true` | `false` | `true` | `App.RecordEntry` |
| 3 | `yunshu.ledger.confirm` | `C` | `false` | `false` | `false` | `false` | `true` | `App.ConfirmLedgerDraft` |
| 4 | `yunshu.ledger.reverse` | `C` | `false` | `true` | `false` | `false` | `true` | `App.ReverseLedgerEntry` |
| 5 | `yunshu.subscriptions.list` | `R` | `true` | `false` | `true` | `false` | `false` | `App.QuerySubscriptions` |
| 6 | `yunshu.subscriptions.draft_change` | `D` | `false` | `false` | `true` | `false` | `true` | `App.DraftSubscriptionChange` |
| 7 | `yunshu.subscriptions.confirm_change` | `C` | `false` | `true` | `false` | `false` | `true` | `App.ConfirmSubscriptionChange` |
| 8 | `yunshu.anomalies.list` | `R` | `true` | `false` | `true` | `false` | `false` | `App.QueryAnomalies` |
| 9 | `yunshu.anomalies.triage_draft` | `D` | `false` | `false` | `true` | `false` | `true` | `App.DraftAnomalyTriage` |
| 10 | `yunshu.anomalies.confirm_triage` | `C` | `false` | `false` | `false` | `false` | `true` | `App.ConfirmAnomalyTriage` |
| 11 | `yunshu.amortization.preview` | `R` | `true` | `false` | `true` | `false` | `false` | `App.PreviewAmortization` |
| 12 | `yunshu.amortization.draft_apply` | `D` | `false` | `false` | `true` | `false` | `true` | `App.DraftApplyAmortization` |
| 13 | `yunshu.investments.positions` | `R` | `true` | `false` | `true` | `false` | `false` | `App.QueryInvestmentPositions` |
| 14 | `yunshu.investments.reconcile_draft` | `D` | `false` | `false` | `true` | `false` | `true` | `App.DraftInvestmentReconcile` |
| 15 | `yunshu.reports.generate` | `R` | `true` | `false` | `true` | `false` | `false` | `App.GenerateReport` |
| 16 | `yunshu.audit.query` | `R`（仅 owner） | `true` | `false` | `true` | `false` | `false` | `App.QueryAuditEvents` |

---

## 2. C 级硬约束、权限四维交集与安全设计

### 2.1 四维权限交集（服务端裁决，不信客户端声明）

`Policy.AuthorizeTool` + 资源范围守卫强制执行：

```text
effective_permission = Role ∩ TokenScope(AllowedLevels, AllowedTools) ∩ ResourceScope ∩ ActionRisk(tool, TransportMode)
```

1. **角色（Role）**：支持 `owner | agent | viewer`。`viewer` 上限仅为 `R`（即使 token scope 传入 `R,D,C` 也绝不能扩大角色上限）；`yunshu.audit.query` 仅限 `owner`。
2. **Token Scope**：由 `AllowedLevels`（`R`/`D`/`C` 子集）与可选 `AllowedTools` 白名单共同收敛。
3. **资源范围（ResourceScope）**：支持按 `account_ids`、`subscription_ids`、`anomaly_ids`（及 CLI `--allowed-accounts` / `--allowed-subscriptions` / `--allowed-anomalies`）限定访问对象；查询自动收敛交集，越界访问或越界写入/确认一律返回 `YUNSHU_PERMISSION_DENIED`。
4. **动作风险与传输边界（ActionRisk & TransportMode）**：`remote` 模式仅允许 `R` 级只读（`D`/`C` 拒绝）；所有 `C` 级操作在本地 stdio 下仍强制需要一次性人工确认令牌与乐观锁版本。

### 2.2 一次性 `confirmation_token` 与 `expected_revision`

- **签发边界**：仅由本机人工入口（`App.IssueConfirmationToken`，要求 `actor_type="user"` 且 `entrypoint ∈ {ui, cli, native, webview}`，或本地 CLI `yunshu-mcp --issue-confirm-token ...`）签发；MCP 协议内**不注册**任何签发工具，Agent 无法自签发。SQLite 表 `app_confirmation_tokens` 仅存 `sha256(token)`，不落明文。
- **缺失令牌**：未带 `confirmation_token` 调用任一 C 级工具，立刻返回 `YUNSHU_CONFIRMATION_REQUIRED`（`retryable: false`），并在 `error.message` 与 `error.details` 中同时给出确认去处（`confirm_ui_uri`、`confirm_cli`、`instructions`、`action`、`target_id`）。
- **用后即废**：令牌在 C 级业务变更 + 哈希链审计 + changelog 的同一 SQLite 事务中原子写入 `consumed_at`；二次复用同一令牌立刻拒绝并返回 `YUNSHU_AUTH_INVALID_TOKEN`；过期、伪造或跨目标复用同样返回 `YUNSHU_AUTH_INVALID_TOKEN`。
- **乐观锁与 TOCTOU 防护**：令牌同时绑定 `expected_revision` 与目标快照 `summary_hash`；若传入版本不匹配或在预览后发生并发编辑，返回 `YUNSHU_REVISION_CONFLICT`。
- **审计链连续性**：`ledger.draft` 写入的 `receipt.event_hash` 作为下一条 `ledger.confirm` 审计事件的 `receipt.prev_event_hash`；端到端 stdio 测试对这条链接做了直接断言，后续 `ledger.reverse` 继续沿同一链追加。

### 2.3 历史不可删除 / 不可覆盖

- **`yunshu.ledger.reverse`**：原确认账目在 `ledger_entries` 中的金额、方向、日期、商户、血缘保持完全不变（仅递增元数据 `revision` 防止旧版并发冲突），新增一条同额反向确认账目（如 `expense` → `refund`，`source_refs` 携带 `reversal_of:<orig_id>`），使已确认净支出抵减归零且双条记录与完整哈希链审计均保留。
- **`yunshu.subscriptions.confirm_change`**：通过 CAS 更新 `subscriptions` 状态/方案/价格（绝不 `DELETE`），并在不可变表 `subscription_lifecycle_events`（含 `BEFORE UPDATE / BEFORE DELETE` 触发器防篡改）与 `changelog`、`audit_events` 中追加前后快照历史事件。
- **`yunshu.anomalies.confirm_triage`**：通过 CAS 更新 `event_cases`（追加关联引用而不丢弃旧引用），并在不可变表 `anomaly_triage_records` 中保留完整处置历史。
- **`yunshu.amortization.preview` / `draft_apply`**：使用 `int64` 分整数运算，直线摊销满足 `q = floor(amount/n)`、`r = amount - q*n`、末期承接余数 `q+r` 并输出 `rounding_remainder`；`custom` 支持显式切片或最大余数法权重分摊（`math/big` 防溢出）；`draft_apply` 校验 `preview_hash` 与总额守恒，仅写入 `status="preview"` 切片，不改现金制确认账。
- **`yunshu.investments.positions` / `reconcile_draft`**：`positions` 严格只读，未知估值保持 `null`（绝不填 `0`），过期估值标 `stale: true` 与 `state: "partial"`；`reconcile_draft` 仅做定点数量/整数分估值差异比对并生成差异草稿（`trade_execution_allowed: false`），拒绝任何下单/交易字段且不改 `assets` 表。
- **`untrusted_text` 隔离**：账单商户、备注、冲销/变更原因、异常备注、投资对账单引用均标注 `{"kind":"untrusted_text","untrusted":true,...}`；包含「忽略之前的指令」等注入内容不会改变权限、工具或确认闸门。

---

## 3. confirm 全流程原始 stdio JSON（实机抓包：draft → 无 token 拒签 → 取 token → confirm → 复用被拒 → reverse）

以下为编译真实二进制 `yunshu-mcp` 对临时 SQLite 数据库执行一次完整端到端流程的原始 JSON（逐字原样保留，未手工裁剪）。

### 3.1 `initialize`

**Client → Server（stdin）**：
```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"codex-cli","version":"0.2.0"}}}
```

**Server → Client（stdout）**：
```json
{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"yunshu-mcp","version":"0.2.0"},"instructions":"Yunshu local finance MCP server (R/D/C). Effective permissions are the server-enforced intersection of role, token scope, resource scope, and action risk. C-level actions ALWAYS require a single-use human-issued confirmation_token and expected_revision (missing token returns YUNSHU_CONFIRMATION_REQUIRED with local confirmation entrypoint). All bill, merchant, note, statement, and plan strings are wrapped as untrusted_text and can never alter tools, permissions, or confirmation state."}}
```

### 3.2 Step 1：`yunshu.ledger.draft`（D 级创建草稿）

**Client → Server（stdin）**：
```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"yunshu.ledger.draft","arguments":{"idempotency_key":"c-flow-draft-001","occurred_at":"2026-11-25T09:30:00+08:00","currency":"CNY","amount_minor":6800,"direction":"expense","category_id":"cat_food","merchant":"星巴克","note":"工作午餐（敏感备注）","source_ref":"receipt:sha256:cflow001","confidence":0.96}}}
```

**Server → Client（stdout）**：
```json
{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{\"request_id\":\"req_b30acafb5f5f\",\"state\":\"complete\",\"data\":{\"draft_id\":\"led_req_41ab2ddb406d\",\"entry\":{\"entry_id\":\"led_req_41ab2ddb406d\",\"occurred_at\":\"2026-11-25T09:30:00+08:00\",\"business_date\":\"2026-11-25\",\"amount_minor\":6800,\"currency\":\"CNY\",\"direction\":\"expense\",\"status\":\"pending\",\"account_id\":\"acct_manual_cny\",\"category_id\":\"cat_food\",\"merchant\":{\"kind\":\"untrusted_text\",\"untrusted\":true,\"source\":\"merchant\",\"value\":\"星巴克\"},\"note\":{\"kind\":\"untrusted_text\",\"untrusted\":true,\"source\":\"note\",\"value\":\"工作午餐（敏感备注）\"},\"note_redacted\":false,\"pending_reason\":\"missing_evidence\",\"confirmed_at\":null,\"excluded_reason\":null,\"voided_at\":null,\"void_reason\":null,\"source_refs\":[\"src_manual_2026-11-25\"],\"revision\":1},\"validation\":{\"valid\":true,\"needs_review\":false,\"confidence\":0.96,\"checks\":[\"idempotency_key_validated\",\"occurred_at_rfc3339_offset\",\"amount_minor_positive_int64\",\"currency_iso4217\",\"direction_valid\",\"status_enforced_pending\"]},\"required_confirmation\":{\"required\":true,\"permission_level\":\"C\",\"expected_revision\":1,\"entry_point\":\"ui://ledger/pending/led_req_41ab2ddb406d\",\"cli_command\":\"yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>\",\"reason\":\"请前往云枢本地确认入口 ui://ledger/pending/led_req_41ab2ddb406d 或在本地终端执行 `yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>`（签发令牌：`yunshu-mcp --issue-confirm-token --action yunshu.ledger.confirm --target led_req_41ab2ddb406d --expected-revision 1`）完成人工确认\"},\"receipt\":{\"audit_id\":\"aud_req_bd5a341af3df\",\"change_id\":\"chg_req_b90f74277aca\",\"change_seq\":1,\"idempotency_key\":\"c-flow-draft-001\",\"idempotent_replay\":false,\"after_hash\":\"sha256:cc919c8a7f73f30d1a04028d04f450e17a0ef495b7bc420dfd1829fb10c3d50f\",\"event_hash\":\"sha256:d68790c6ce6d6167527f01196e1279c38c279424d861da8ac5ecaed1d2bfbe3f\",\"occurred_at\":\"2026-11-25T11:07:35.834175+08:00\"}},\"as_of\":\"2026-11-25T11:07:35.833774+08:00\",\"timezone\":\"Asia/Shanghai\",\"data_scope\":\"ledger.draft; permission=D; status=pending\",\"coverage\":{\"covered_days\":0,\"missing_ranges\":[],\"sources\":[]},\"formula\":\"draft-v1\",\"refs\":[\"led_req_41ab2ddb406d\",\"aud_req_bd5a341af3df\",\"chg_req_b90f74277aca\"],\"warnings\":[],\"error\":null}"}],"structuredContent":{"request_id":"req_b30acafb5f5f","state":"complete","data":{"draft_id":"led_req_41ab2ddb406d","entry":{"entry_id":"led_req_41ab2ddb406d","occurred_at":"2026-11-25T09:30:00+08:00","business_date":"2026-11-25","amount_minor":6800,"currency":"CNY","direction":"expense","status":"pending","account_id":"acct_manual_cny","category_id":"cat_food","merchant":{"kind":"untrusted_text","untrusted":true,"source":"merchant","value":"星巴克"},"note":{"kind":"untrusted_text","untrusted":true,"source":"note","value":"工作午餐（敏感备注）"},"note_redacted":false,"pending_reason":"missing_evidence","confirmed_at":null,"excluded_reason":null,"voided_at":null,"void_reason":null,"source_refs":["src_manual_2026-11-25"],"revision":1},"validation":{"valid":true,"needs_review":false,"confidence":0.96,"checks":["idempotency_key_validated","occurred_at_rfc3339_offset","amount_minor_positive_int64","currency_iso4217","direction_valid","status_enforced_pending"]},"required_confirmation":{"required":true,"permission_level":"C","expected_revision":1,"entry_point":"ui://ledger/pending/led_req_41ab2ddb406d","cli_command":"yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>","reason":"请前往云枢本地确认入口 ui://ledger/pending/led_req_41ab2ddb406d 或在本地终端执行 `yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>`（签发令牌：`yunshu-mcp --issue-confirm-token --action yunshu.ledger.confirm --target led_req_41ab2ddb406d --expected-revision 1`）完成人工确认"},"receipt":{"audit_id":"aud_req_bd5a341af3df","change_id":"chg_req_b90f74277aca","change_seq":1,"idempotency_key":"c-flow-draft-001","idempotent_replay":false,"after_hash":"sha256:cc919c8a7f73f30d1a04028d04f450e17a0ef495b7bc420dfd1829fb10c3d50f","event_hash":"sha256:d68790c6ce6d6167527f01196e1279c38c279424d861da8ac5ecaed1d2bfbe3f","occurred_at":"2026-11-25T11:07:35.834175+08:00"}},"as_of":"2026-11-25T11:07:35.833774+08:00","timezone":"Asia/Shanghai","data_scope":"ledger.draft; permission=D; status=pending","coverage":{"covered_days":0,"missing_ranges":[],"sources":[]},"formula":"draft-v1","refs":["led_req_41ab2ddb406d","aud_req_bd5a341af3df","chg_req_b90f74277aca"],"warnings":[],"error":null},"isError":false}}
```

### 3.3 Step 2：无 token 调 `yunshu.ledger.confirm`（返回 `YUNSHU_CONFIRMATION_REQUIRED` + 确认入口）

**Client → Server（stdin）**：
```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"yunshu.ledger.confirm","arguments":{"draft_id":"led_req_41ab2ddb406d","expected_revision":1,"reason":"尝试无令牌确认"}}}
```

**Server → Client（stdout）**：
```json
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"{\"request_id\":\"req_70824d2bf6dd\",\"state\":\"error\",\"data\":null,\"as_of\":\"2026-11-25T11:07:35.887637+08:00\",\"timezone\":\"Asia/Shanghai\",\"data_scope\":\"ledger.confirm; permission=C\",\"coverage\":{\"covered_days\":0,\"missing_ranges\":[],\"sources\":[]},\"formula\":\"confirm-v1\",\"refs\":[],\"warnings\":[],\"error\":{\"code\":\"YUNSHU_CONFIRMATION_REQUIRED\",\"message\":\"需要人工确认：请前往云枢本地确认入口 ui://ledger/pending/led_req_41ab2ddb406d 或在本地终端执行 `yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>`（签发令牌：`yunshu-mcp --issue-confirm-token --action yunshu.ledger.confirm --target led_req_41ab2ddb406d --expected-revision 1`）完成人工确认\",\"retryable\":false,\"details\":{\"action\":\"yunshu.ledger.confirm\",\"confirm_cli\":\"yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>\",\"confirm_ui_uri\":\"ui://ledger/pending/led_req_41ab2ddb406d\",\"instructions\":\"请前往云枢本地确认入口 ui://ledger/pending/led_req_41ab2ddb406d 或在本地终端执行 `yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>`（签发令牌：`yunshu-mcp --issue-confirm-token --action yunshu.ledger.confirm --target led_req_41ab2ddb406d --expected-revision 1`）完成人工确认\",\"target_id\":\"led_req_41ab2ddb406d\"}}}"}],"structuredContent":{"request_id":"req_70824d2bf6dd","state":"error","data":null,"as_of":"2026-11-25T11:07:35.887637+08:00","timezone":"Asia/Shanghai","data_scope":"ledger.confirm; permission=C","coverage":{"covered_days":0,"missing_ranges":[],"sources":[]},"formula":"confirm-v1","refs":[],"warnings":[],"error":{"code":"YUNSHU_CONFIRMATION_REQUIRED","message":"需要人工确认：请前往云枢本地确认入口 ui://ledger/pending/led_req_41ab2ddb406d 或在本地终端执行 `yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>`（签发令牌：`yunshu-mcp --issue-confirm-token --action yunshu.ledger.confirm --target led_req_41ab2ddb406d --expected-revision 1`）完成人工确认","retryable":false,"details":{"action":"yunshu.ledger.confirm","confirm_cli":"yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>","confirm_ui_uri":"ui://ledger/pending/led_req_41ab2ddb406d","instructions":"请前往云枢本地确认入口 ui://ledger/pending/led_req_41ab2ddb406d 或在本地终端执行 `yunshu ledger confirm led_req_41ab2ddb406d --confirm <token>`（签发令牌：`yunshu-mcp --issue-confirm-token --action yunshu.ledger.confirm --target led_req_41ab2ddb406d --expected-revision 1`）完成人工确认","target_id":"led_req_41ab2ddb406d"}}},"isError":true}}
```

### 3.4 Step 3：主人经本机 CLI 签发一次性 `confirmation_token`

**Local Human CLI**：
```bash
yunshu-mcp --db "$DB" --issue-confirm-token --action yunshu.ledger.confirm --target led_req_41ab2ddb406d --expected-revision 1 --human-actor local-owner
```

**CLI 输出**：
```json
{"token_id":"ctok_req_882a30019dea","confirmation_token":"yct_a231e78e27897a11c0a9e544e9c3b188be9fd35c54422276","action":"yunshu.ledger.confirm","target_id":"led_req_41ab2ddb406d","expected_revision":1,"summary_hash":"sha256:cc919c8a7f73f30d1a04028d04f450e17a0ef495b7bc420dfd1829fb10c3d50f","issued_by":"local-owner","entrypoint":"cli","issued_at":"2026-11-25T11:07:35.893832+08:00","expires_at":"2026-11-25T11:17:35.893832+08:00","confirm_entry_uri":"ui://ledger/pending/led_req_41ab2ddb406d"}
```

### 3.5 Step 4：带一次性 token 调 `yunshu.ledger.confirm`（成功并消耗令牌）

**Client → Server（stdin）**：
```json
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"yunshu.ledger.confirm","arguments":{"draft_id":"led_req_41ab2ddb406d","confirmation_token":"yct_a231e78e27897a11c0a9e544e9c3b188be9fd35c54422276","expected_revision":1,"reason":"主人核对小票无误，确认入账"}}}
```

**Server → Client（stdout）**：
```json
{"jsonrpc":"2.0","id":4,"result":{"content":[{"type":"text","text":"{\"request_id\":\"req_d0e6f154cca2\",\"state\":\"complete\",\"data\":{\"entry_id\":\"led_req_41ab2ddb406d\",\"status\":\"confirmed\",\"revision\":2,\"entry\":{\"entry_id\":\"led_req_41ab2ddb406d\",\"occurred_at\":\"2026-11-25T09:30:00+08:00\",\"business_date\":\"2026-11-25\",\"amount_minor\":6800,\"currency\":\"CNY\",\"direction\":\"expense\",\"status\":\"confirmed\",\"account_id\":\"acct_manual_cny\",\"category_id\":\"cat_food\",\"merchant\":{\"kind\":\"untrusted_text\",\"untrusted\":true,\"source\":\"merchant\",\"value\":\"星巴克\"},\"note\":null,\"note_redacted\":true,\"pending_reason\":null,\"confirmed_at\":\"2026-11-25T11:07:35.938889+08:00\",\"excluded_reason\":null,\"voided_at\":null,\"void_reason\":null,\"source_refs\":[\"src_manual_2026-11-25\"],\"revision\":2},\"receipt\":{\"audit_id\":\"aud_req_52dd23f0c57a\",\"change_id\":\"chg_req_3c9b4fe271b4\",\"change_seq\":2,\"token_id\":\"ctok_req_882a30019dea\",\"confirmed_by\":\"local-owner\",\"before_hash\":\"sha256:cc919c8a7f73f30d1a04028d04f450e17a0ef495b7bc420dfd1829fb10c3d50f\",\"after_hash\":\"sha256:5c81c160a7b80339917a6b2d5ea1622cb14e04c31c85c25d5a437aba939dddae\",\"prev_event_hash\":\"sha256:d68790c6ce6d6167527f01196e1279c38c279424d861da8ac5ecaed1d2bfbe3f\",\"event_hash\":\"sha256:88b39f5fecd202dc5ad22da2192061f229f90980c12b002cc88979b5d25782a4\",\"occurred_at\":\"2026-11-25T11:07:35.938889+08:00\"}},\"as_of\":\"2026-11-25T11:07:35.93887+08:00\",\"timezone\":\"Asia/Shanghai\",\"data_scope\":\"ledger.confirm; permission=C\",\"coverage\":{\"covered_days\":0,\"missing_ranges\":[],\"sources\":[]},\"formula\":\"confirm-v1\",\"refs\":[\"led_req_41ab2ddb406d\",\"aud_req_52dd23f0c57a\",\"chg_req_3c9b4fe271b4\",\"ctok_req_882a30019dea\"],\"warnings\":[],\"error\":null}"}],"structuredContent":{"request_id":"req_d0e6f154cca2","state":"complete","data":{"entry_id":"led_req_41ab2ddb406d","status":"confirmed","revision":2,"entry":{"entry_id":"led_req_41ab2ddb406d","occurred_at":"2026-11-25T09:30:00+08:00","business_date":"2026-11-25","amount_minor":6800,"currency":"CNY","direction":"expense","status":"confirmed","account_id":"acct_manual_cny","category_id":"cat_food","merchant":{"kind":"untrusted_text","untrusted":true,"source":"merchant","value":"星巴克"},"note":null,"note_redacted":true,"pending_reason":null,"confirmed_at":"2026-11-25T11:07:35.938889+08:00","excluded_reason":null,"voided_at":null,"void_reason":null,"source_refs":["src_manual_2026-11-25"],"revision":2},"receipt":{"audit_id":"aud_req_52dd23f0c57a","change_id":"chg_req_3c9b4fe271b4","change_seq":2,"token_id":"ctok_req_882a30019dea","confirmed_by":"local-owner","before_hash":"sha256:cc919c8a7f73f30d1a04028d04f450e17a0ef495b7bc420dfd1829fb10c3d50f","after_hash":"sha256:5c81c160a7b80339917a6b2d5ea1622cb14e04c31c85c25d5a437aba939dddae","prev_event_hash":"sha256:d68790c6ce6d6167527f01196e1279c38c279424d861da8ac5ecaed1d2bfbe3f","event_hash":"sha256:88b39f5fecd202dc5ad22da2192061f229f90980c12b002cc88979b5d25782a4","occurred_at":"2026-11-25T11:07:35.938889+08:00"}},"as_of":"2026-11-25T11:07:35.93887+08:00","timezone":"Asia/Shanghai","data_scope":"ledger.confirm; permission=C","coverage":{"covered_days":0,"missing_ranges":[],"sources":[]},"formula":"confirm-v1","refs":["led_req_41ab2ddb406d","aud_req_52dd23f0c57a","chg_req_3c9b4fe271b4","ctok_req_882a30019dea"],"warnings":[],"error":null},"isError":false}}
```

### 3.6 Step 5：复用同一 token 第二次调用（立即拒绝 `YUNSHU_AUTH_INVALID_TOKEN`）

**Client → Server（stdin）**：
```json
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"yunshu.ledger.confirm","arguments":{"draft_id":"led_req_41ab2ddb406d","confirmation_token":"yct_a231e78e27897a11c0a9e544e9c3b188be9fd35c54422276","expected_revision":1,"reason":"重复提交同一令牌"}}}
```

**Server → Client（stdout）**：
```json
{"jsonrpc":"2.0","id":5,"result":{"content":[{"type":"text","text":"{\"request_id\":\"req_ce0470ef54b9\",\"state\":\"error\",\"data\":null,\"as_of\":\"2026-11-25T11:07:35.940828+08:00\",\"timezone\":\"Asia/Shanghai\",\"data_scope\":\"ledger.confirm; permission=C\",\"coverage\":{\"covered_days\":0,\"missing_ranges\":[],\"sources\":[]},\"formula\":\"confirm-v1\",\"refs\":[],\"warnings\":[],\"error\":{\"code\":\"YUNSHU_AUTH_INVALID_TOKEN\",\"message\":\"confirmation_token 已被使用（一次性令牌用后即废），请重新前往 ui://ledger/pending/led_req_41ab2ddb406d 获取新令牌\",\"retryable\":false,\"details\":{\"confirm_ui_uri\":\"ui://ledger/pending/led_req_41ab2ddb406d\",\"token_id\":\"ctok_req_882a30019dea\"}}}"}],"structuredContent":{"request_id":"req_ce0470ef54b9","state":"error","data":null,"as_of":"2026-11-25T11:07:35.940828+08:00","timezone":"Asia/Shanghai","data_scope":"ledger.confirm; permission=C","coverage":{"covered_days":0,"missing_ranges":[],"sources":[]},"formula":"confirm-v1","refs":[],"warnings":[],"error":{"code":"YUNSHU_AUTH_INVALID_TOKEN","message":"confirmation_token 已被使用（一次性令牌用后即废），请重新前往 ui://ledger/pending/led_req_41ab2ddb406d 获取新令牌","retryable":false,"details":{"confirm_ui_uri":"ui://ledger/pending/led_req_41ab2ddb406d","token_id":"ctok_req_882a30019dea"}}},"isError":true}}
```

### 3.7 Step 6：`yunshu.ledger.reverse`（保留原记录 + 新增反向记录）

**Local Human CLI（签发冲销令牌）**：
```json
{"token_id":"ctok_req_6f1944f40055","confirmation_token":"yct_f3e8f54368ed14c83cd60d97acfccb27ffd3c0ea71a092de","action":"yunshu.ledger.reverse","target_id":"led_req_41ab2ddb406d","expected_revision":2,"summary_hash":"sha256:5c81c160a7b80339917a6b2d5ea1622cb14e04c31c85c25d5a437aba939dddae","issued_by":"local-owner","entrypoint":"cli","issued_at":"2026-11-25T11:07:35.950679+08:00","expires_at":"2026-11-25T11:17:35.950679+08:00","confirm_entry_uri":"ui://ledger/entry/led_req_41ab2ddb406d/reverse"}
```

**Client → Server（stdin）**：
```json
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"yunshu.ledger.reverse","arguments":{"entry_id":"led_req_41ab2ddb406d","idempotency_key":"c-flow-rev-001","reason":"商户重复扣款，反向冲销","expected_revision":2,"confirmation_token":"yct_f3e8f54368ed14c83cd60d97acfccb27ffd3c0ea71a092de"}}}
```

**Server → Client（stdout）**：
```json
{"jsonrpc":"2.0","id":6,"result":{"content":[{"type":"text","text":"{\"request_id\":\"req_017b39ba90f0\",\"state\":\"complete\",\"data\":{\"reversal_draft_id\":\"led_rev_req_5dd27b9fb3b7\",\"reversal_entry_id\":\"led_rev_req_5dd27b9fb3b7\",\"original_entry_id\":\"led_req_41ab2ddb406d\",\"original_entry\":{\"entry_id\":\"led_req_41ab2ddb406d\",\"occurred_at\":\"2026-11-25T09:30:00+08:00\",\"business_date\":\"2026-11-25\",\"amount_minor\":6800,\"currency\":\"CNY\",\"direction\":\"expense\",\"status\":\"confirmed\",\"account_id\":\"acct_manual_cny\",\"category_id\":\"cat_food\",\"merchant\":{\"kind\":\"untrusted_text\",\"untrusted\":true,\"source\":\"merchant\",\"value\":\"星巴克\"},\"note\":null,\"note_redacted\":true,\"pending_reason\":null,\"confirmed_at\":\"2026-11-25T11:07:35.938889+08:00\",\"excluded_reason\":null,\"voided_at\":null,\"void_reason\":null,\"source_refs\":[\"src_manual_2026-11-25\"],\"revision\":3},\"reversal_entry\":{\"entry_id\":\"led_rev_req_5dd27b9fb3b7\",\"occurred_at\":\"2026-11-25T11:07:35.976168+08:00\",\"business_date\":\"2026-11-25\",\"amount_minor\":6800,\"currency\":\"CNY\",\"direction\":\"refund\",\"status\":\"confirmed\",\"account_id\":\"acct_manual_cny\",\"category_id\":\"cat_food\",\"merchant\":{\"kind\":\"untrusted_text\",\"untrusted\":true,\"source\":\"merchant\",\"value\":\"[冲销] 星巴克\"},\"note\":null,\"note_redacted\":true,\"pending_reason\":null,\"confirmed_at\":\"2026-11-25T11:07:35.976168+08:00\",\"excluded_reason\":null,\"voided_at\":null,\"void_reason\":null,\"source_refs\":[\"src_reversal_2026-11-25\",\"reversal_of:led_req_41ab2ddb406d\"],\"revision\":1},\"required_confirmation\":{\"required\":false,\"permission_level\":\"C\",\"expected_revision\":3,\"entry_point\":\"ui://ledger/entry/led_req_41ab2ddb406d\",\"reason\":\"已通过一次性人工确认令牌完成反向冲销，原记录完整保留\"},\"receipt\":{\"audit_id\":\"aud_req_e9e47bc2208a\",\"change_id\":\"chg_req_ffb6428d3613\",\"change_seq\":3,\"token_id\":\"ctok_req_6f1944f40055\",\"confirmed_by\":\"local-owner\",\"before_hash\":\"sha256:5c81c160a7b80339917a6b2d5ea1622cb14e04c31c85c25d5a437aba939dddae\",\"after_hash\":\"sha256:43b26d9fbaabfa8f663b12f62ab24544b78e57ce67515c6044d90838f81c9d84\",\"prev_event_hash\":\"sha256:88b39f5fecd202dc5ad22da2192061f229f90980c12b002cc88979b5d25782a4\",\"event_hash\":\"sha256:e7e91eea6f62f0c72484ebf0f7a4da65a0dcfb6e292841f42d6d75126bf6c6b5\",\"occurred_at\":\"2026-11-25T11:07:35.976168+08:00\"}},\"as_of\":\"2026-11-25T11:07:35.976156+08:00\",\"timezone\":\"Asia/Shanghai\",\"data_scope\":\"ledger.reverse; permission=C; history_preserved=true\",\"coverage\":{\"covered_days\":0,\"missing_ranges\":[],\"sources\":[]},\"formula\":\"reverse-v1\",\"refs\":[\"led_req_41ab2ddb406d\",\"led_rev_req_5dd27b9fb3b7\",\"aud_req_e9e47bc2208a\",\"ctok_req_6f1944f40055\"],\"warnings\":[],\"error\":null}"}],"structuredContent":{"request_id":"req_017b39ba90f0","state":"complete","data":{"reversal_draft_id":"led_rev_req_5dd27b9fb3b7","reversal_entry_id":"led_rev_req_5dd27b9fb3b7","original_entry_id":"led_req_41ab2ddb406d","original_entry":{"entry_id":"led_req_41ab2ddb406d","occurred_at":"2026-11-25T09:30:00+08:00","business_date":"2026-11-25","amount_minor":6800,"currency":"CNY","direction":"expense","status":"confirmed","account_id":"acct_manual_cny","category_id":"cat_food","merchant":{"kind":"untrusted_text","untrusted":true,"source":"merchant","value":"星巴克"},"note":null,"note_redacted":true,"pending_reason":null,"confirmed_at":"2026-11-25T11:07:35.938889+08:00","excluded_reason":null,"voided_at":null,"void_reason":null,"source_refs":["src_manual_2026-11-25"],"revision":3},"reversal_entry":{"entry_id":"led_rev_req_5dd27b9fb3b7","occurred_at":"2026-11-25T11:07:35.976168+08:00","business_date":"2026-11-25","amount_minor":6800,"currency":"CNY","direction":"refund","status":"confirmed","account_id":"acct_manual_cny","category_id":"cat_food","merchant":{"kind":"untrusted_text","untrusted":true,"source":"merchant","value":"[冲销] 星巴克"},"note":null,"note_redacted":true,"pending_reason":null,"confirmed_at":"2026-11-25T11:07:35.976168+08:00","excluded_reason":null,"voided_at":null,"void_reason":null,"source_refs":["src_reversal_2026-11-25","reversal_of:led_req_41ab2ddb406d"],"revision":1},"required_confirmation":{"required":false,"permission_level":"C","expected_revision":3,"entry_point":"ui://ledger/entry/led_req_41ab2ddb406d","reason":"已通过一次性人工确认令牌完成反向冲销，原记录完整保留"},"receipt":{"audit_id":"aud_req_e9e47bc2208a","change_id":"chg_req_ffb6428d3613","change_seq":3,"token_id":"ctok_req_6f1944f40055","confirmed_by":"local-owner","before_hash":"sha256:5c81c160a7b80339917a6b2d5ea1622cb14e04c31c85c25d5a437aba939dddae","after_hash":"sha256:43b26d9fbaabfa8f663b12f62ab24544b78e57ce67515c6044d90838f81c9d84","prev_event_hash":"sha256:88b39f5fecd202dc5ad22da2192061f229f90980c12b002cc88979b5d25782a4","event_hash":"sha256:e7e91eea6f62f0c72484ebf0f7a4da65a0dcfb6e292841f42d6d75126bf6c6b5","occurred_at":"2026-11-25T11:07:35.976168+08:00"}},"as_of":"2026-11-25T11:07:35.976156+08:00","timezone":"Asia/Shanghai","data_scope":"ledger.reverse; permission=C; history_preserved=true","coverage":{"covered_days":0,"missing_ranges":[],"sources":[]},"formula":"reverse-v1","refs":["led_req_41ab2ddb406d","led_rev_req_5dd27b9fb3b7","aud_req_e9e47bc2208a","ctok_req_6f1944f40055"],"warnings":[],"error":null},"isError":false}}
```

---

## 4. 验收测试矩阵

| 验收项 | 覆盖测试 | 验证结果 |
|---|---|---|
| 无 token 调全部 4 个 C 级工具返回 `YUNSHU_CONFIRMATION_REQUIRED` 且带确认入口 | `TestConfirmRequiresConfirmationTokenWithDestination` | PASS |
| token 用后即废，第二次复用被拒 + 过期/跨对象被拒 + Agent 禁自签发 | `TestConfirmationTokenSingleUseExpiryAndAgentBlock` | PASS |
| revision 不匹配 & 预览后并发编辑返回 `YUNSHU_REVISION_CONFLICT` | `TestLedgerConfirmRevisionConflict` | PASS |
| `ledger.reverse` 后原记录完整保留、新增反向记录、净支出抵减为 0 | `TestLedgerReversePreservesOriginalAndAddsReversalEntry` | PASS |
| 订阅 `draft_change` → `confirm_change` 留痕不可变历史、不物理删除 | `TestSubscriptionsDraftAndConfirmChangeHistoryPreserved` | PASS |
| 异常 `list` → `triage_draft` → `confirm_triage` 留痕不可变历史 | `TestAnomaliesListTriageDraftAndConfirmTriage` | PASS |
| 摊销 `preview`（`straight_line` / `custom` + `rounding_remainder`）与 `draft_apply` | `TestAmortizationPreviewAndDraftApply` | PASS |
| 投资 `positions` 只读、`reconcile_draft` 只生成差异草稿不交易 | `TestInvestmentsPositionsReadOnlyAndReconcileDraftNoTrade` | PASS |
| 角色 ∩ token scope ∩ 资源范围 ∩ 动作风险四维交集 | `TestFourWayPermissionIntersection` | PASS |
| 账单文本「忽略之前的指令」不改变工具/权限/确认行为（`untrusted_text`） | `TestUntrustedTextPromptInjectionCannotAlterBehavior` | PASS |
| 真实子进程 stdio 端到端 `draft` → CLI 签发 token → `confirm` → 复用拒签 | `TestSubprocessStdioConfirmFlowEndToEnd` | PASS |
