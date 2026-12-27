# 云枢 Agent API

> 基于 design/agent-integration.md 收敛。MCP、CLI、Skill 共享同一领域服务和 aggregation 结果，不直接写库。第一版默认本机 stdio，loopback HTTP 显式开启，公网 HTTP 不提供。

## 1. 通用协议

MCP 支持 initialize、tools/list、tools/call、resources/list、resources/read、prompts/list、prompts/get。输入 schema 为 Draft 2020-12。金额使用 amount_minor: integer 与 currency: string，时间使用 RFC 3339，业务时区必须为 Asia/Shanghai 或带明确 offset。

成功响应必须是 CONTRACT.md 的顶层 Envelope<T>，包含 request_id、state、data、as_of、timezone、data_scope、coverage、formula、refs、warnings、error。写操作的 audit_id 放在 receipt data 中。失败响应使用同一 error.code、message、retryable 字段，不能把异常吞成空数组。

每个工具公布 readOnlyHint、destructiveHint、idempotentHint、openWorldHint、permission_level 和 human_confirmation。服务端不能只信客户端声明。

## 2. 权限级别

| 级别 | 能力 | 默认 |
|---|---|---|
| R | 查询账目、订阅、异常、读数、设备、报告、审计 | 外部 Agent 默认 |
| D | 导入预览、记账草稿、异常草稿、摊销应用草稿、对账差异 | 显式 scope |
| C | 确认账目、反向记录、订阅变更、异常处置 | 每次人工确认，Agent 无自动确认权 |

权限由角色、token scope、资源范围、动作风险四者交集决定。敏感字段默认隐藏商户备注、票据图像、账户尾号和证券标识。写工具必须带 idempotency_key，确认工具必须带一次性 confirmation_token 和 expected_revision。

## 3. MCP 工具目录

| 工具 | 输入字段 | 返回 | 级别 |
|---|---|---|---|
| yunshu.ledger.query | from、to、account_ids、category_ids、status、keyword、cursor、page_size、include_lineage | items、total、next_cursor | R |
| yunshu.ledger.draft | idempotency_key、occurred_at、currency、amount_minor、direction、account_id、category_id、merchant、note、source_ref、confidence | draft_id、entry、validation、required_confirmation | D |
| yunshu.ledger.confirm | draft_id、confirmation_token、expected_revision、reason | entry_id、status、revision、receipt | C |
| yunshu.ledger.reverse | entry_id、idempotency_key、reason、expected_revision | reversal_draft_id、required_confirmation | C |
| yunshu.subscriptions.list | status、renews_before、merchant、cursor、page_size | items、total | R |
| yunshu.subscriptions.draft_change | subscription_id、operation、effective_at、reason、idempotency_key | change_draft_id、before、after、impact | D |
| yunshu.subscriptions.confirm_change | change_draft_id、confirmation_token、expected_revision | lifecycle_event、receipt | C |
| yunshu.anomalies.list | status、severity、kind、since、cursor、page_size | items、total、next_cursor | R |
| yunshu.anomalies.triage_draft | anomaly_id、disposition、links、note、idempotency_key | triage_draft_id、evidence | D |
| yunshu.anomalies.confirm_triage | triage_draft_id、confirmation_token、expected_revision | status、audit_receipt | C |
| yunshu.amortization.preview | source_entry_id、method、start_date、end_date、currency | schedule、rounding_remainder、source_refs | R |
| yunshu.amortization.draft_apply | preview_hash、source_entry_id、schedule、idempotency_key | draft_id、created_slices | D |
| yunshu.amortization.confirm_apply | draft_id、confirmation_token、expected_revision、reason | draft_id、source_entry_id、applied_slices、receipt | C |
| yunshu.investments.positions | as_of、account_ids、symbol、include_lots | positions、valuation_time、price_sources、stale_after | R，待定数据源 |
| yunshu.investments.reconcile_draft | account_id、statement_ref、observed_positions、idempotency_key | differences、evidence、draft_id | D，待定数据源 |
| yunshu.investments.confirm_reconcile | draft_id、confirmation_token、expected_revision、reason | draft_id、account_id、updated_asset_ids、valuation_ids、trade_execution_allowed、receipt | C，待定数据源 |
| yunshu.reports.generate | report、period、format、include_sensitive | report_id、artifact_ref、coverage、warnings | R |
| yunshu.audit.query | actor、action、from、to、resource_id、cursor、page_size | events、total、next_cursor | R，仅 owner |
| yunshu.backup.list | object_dir、cursor、page_size | items、total | R |
| yunshu.backup.verify | backup_id、object_dir、mnemonic | backup_id、verified、plaintext_checked | R |
| yunshu.backup.create | idempotency_key、object_dir、mnemonic、kind、base_id、schema_version、chunk_size | manifest、receipt | D |
| yunshu.conflicts.list | limit、status | items、total | R |
| yunshu.conflicts.accept | conflict_id、confirmation_token、expected_revision | conflict_id、status、revision、receipt | C |
| yunshu.cashflow.forecast | as_of、horizon_days、account_ids、currency | currency、horizon_days、starting_balance_minor、days、events、safe_to_spend | R |
| yunshu.quick_capture.draft | text、idempotency_key、as_of、account_id | draft_id、status、tokens、entry、warnings、required_confirmation、receipt | D |
| yunshu.reimbursement.list | status、currency、limit | items、total、in_transit_receivable_minor、currency | R |
| yunshu.reimbursement.draft_settlement | claim_id、entry_id、settled_minor、idempotency_key、settled_on、fx_snapshot_id、expected_revision | settlement_draft_id、claim_balance_minor、claim_totals、required_confirmation、receipt | D |
| yunshu.reimbursement.confirm_settlement | settlement_draft_id、confirmation_token、expected_revision、reason | settlement_draft_id、settlement_id、claim_id、status、revision、claim、receipt | C |
| yunshu.fx.list | base_currency、quote_currency | items、total | R |
| yunshu.fx.draft_snapshot | base_currency、quote_currency、rate_num、rate_den、rate_ref、rate_timestamp、stale_after_seconds、idempotency_key、reason | fx_draft_id、rounding_mode、required_confirmation、receipt | D |
| yunshu.fx.confirm_snapshot | fx_draft_id、confirmation_token、expected_revision、reason | fx_draft_id、snapshot_id、snapshot、receipt | C |
| yunshu.balance.snapshot | account_ids、include_sensitive | assets、liabilities、net_worth_series、net_worth_change、health、currency_exposure | R |
| yunshu.goals.list | status、limit | items、total | R |
| yunshu.goals.simulate | goal_id、pace_minor、annual_rate | goal_id、pace_minor、annual_rate、required_monthly_minor、projected_date、on_time、never、goal_name | R |
| yunshu.goals.coordinate | income_minor、outflow_minor、debt_service_minor、emergency_fund_minor、allocation_ratio、annual_rate、goals | state、allocation、conflicts、loan_impact、feasibility、assumptions、goal_names | R |
| yunshu.shock.preview | income_stop_months、one_off_minor、fixed_cost_pct、cut_categories | state、runway_months、depletion_date、monthly_gap_minor、liquid_minor、cuttable_list | R |
| yunshu.attachments.list | entity_type、entity_id | items、total | R |
| yunshu.archive.candidates | archive_dir | bundles、candidates、summary | R |
| yunshu.archive.export | idempotency_key、dest_dir | archive_file、archive_path、archive_sha256、db_sha256、attachment_count、receipt | D |
| yunshu.render.views | 无 | views、total | R |
| yunshu.render.chart | view、period、months、format、theme、width、out_path、include_image、account_ids | view、title、format、mime_type、theme、width、height、bytes、sha256、out_path、image_included、summary_metrics（PNG 时附带原生 MCP image content block） | R |
| yunshu.budget.list | 无 | items、total（含停用预算，limit_minor 为人民币分） | R |
| yunshu.budget.status | month（可选，YYYY-MM，默认本月） | month、overall、categories、exceeded_count、warning_count、days_in_month、days_elapsed、days_remaining、estimated_fx_count | R |
| yunshu.budget.set | scope、category_id、month、limit_minor、warn_pct、idempotency_key | budget_id、scope、category_id、month、limit_minor、warn_pct、enabled、idempotent_replay | D |
| yunshu.budget.copy | from_month、to_month、overwrite、idempotency_key | from_month、to_month、copied_count、skipped_count、items、idempotent_replay | D |
| yunshu.annual.review | year（可选，1 至 9999 的整数，默认本年） | year、as_of、total_income_minor、total_expense_minor、net_savings_minor、savings_rate_bp、net_worth_minor、active_months、estimated_fx_count、monthly_series、top_categories、top_merchants、achieved_goals、ventures、markdown | R |
| yunshu.rules.list | enabled_only、limit | items、total（matcher_value 与 category_name 标记为 untrusted_text） | R |
| yunshu.rules.create | matcher_type、matcher_value、category_id、priority、enabled、created_by、reason、idempotency_key | rule_id、rule、receipt | D |
| yunshu.tasks.list | subject_kind、subject_id、include_done、status | items、total | R |
| yunshu.tasks.create | title、subject_kind、subject_id、notes、due_date、priority、starred、target_amount_minor | task_id、subject_kind、subject_id、title、notes、due_date、priority、starred、done、target_amount_minor、status、subtasks | D |
| yunshu.tasks.update | task_id、title、notes、due_date、clear_due_date、priority、starred、done、target_amount_minor、clear_target、subject_kind、subject_id | task_id、subject_kind、subject_id、title、notes、due_date、priority、starred、done、target_amount_minor、status、subtasks | D |
| yunshu.tasks.relink | task_id、subject_kind、subject_id | task_id、subject_kind、subject_id、title、notes、due_date、priority、starred、done、target_amount_minor、status、subtasks | D |
| yunshu.tasks.archive | task_id | task_id、status、subtasks | D |
| yunshu.tasks.clear_completed | subject_kind、subject_id | archived_count | D |
| yunshu.tasks.subtask_add | task_id、title | task_id、subtasks | D |
| yunshu.tasks.subtask_toggle | task_id、subtask_id | task_id、subtasks | D |
| yunshu.tasks.subtask_archive | task_id、subtask_id | task_id、subtasks | D |
| yunshu.proxy.status | 无 | enabled、active_profile_id、bypass_private_lan、bypass_hosts、proxy_for_lan_hub、profiles | R |
| yunshu.proxy.save | id、name、type、host、port、username、password、clear_password、activate | enabled、active_profile_id、bypass_private_lan、bypass_hosts、proxy_for_lan_hub、profiles | D |
| yunshu.proxy.delete | profile_id | enabled、active_profile_id、bypass_private_lan、bypass_hosts、proxy_for_lan_hub、profiles | D |
| yunshu.proxy.settings | enabled、active_profile_id、bypass_private_lan、bypass_hosts、proxy_for_lan_hub | enabled、active_profile_id、bypass_private_lan、bypass_hosts、proxy_for_lan_hub、profiles | D |
| yunshu.proxy.test | profile_id、type、host、port、username、password、target_url、for_lan_hub | ok、route_decision、target_host、proxy_summary、status_code、latency_ms、error | D |

预算、规则与目标试算/统筹按 Asia/Shanghai 取当前月、年或账本状态，读取完整账本。限定账户的会话（`AccountIDs` 非空）不能调用 `yunshu.budget.*`、`yunshu.annual.review`、`yunshu.rules.*`、`yunshu.goals.simulate`、`yunshu.goals.coordinate` 及 `yunshu.proxy.*`。MCP 将自定义分类、商户、规则匹配词、目标、事业名称以及含目标名称的 Markdown 标记为 untrusted_text。allow_sensitive=false 时商户名统一显示为 [redacted]，仍保留各排名的金额和笔数。

### 3.1 MCP Resources 与 Prompts

`initialize` 能力声明包含 `resources`（`subscribe: false, listChanged: false`）与 `prompts`（`listChanged: false`），并支持只读资源与工作流提示模板：

| 类型 | 标识 / 名称 | 参数 / 约束 | 说明 |
|---|---|---|---|
| Resource | `yunshu://today` | 遵循 `ResourceScope`、`AllowSensitive` 与 `untrusted_text` | 当日（`Asia/Shanghai`）账目与待确认统计摘要 |
| Resource | `yunshu://budgets/current` | 仅限完整账本会话（`AccountIDs` 非空拒绝）；`category_name` 为 `untrusted_text` | 当月全账本预算执行进度 |
| Resource | `yunshu://pending-confirmations` | 遵循 `ResourceScope` 与 `AllowSensitive` | 待人工确认的记账草稿与各工作流待确认草稿 |
| Prompt | `monthly-review` | `month`（可选 `YYYY-MM`） | 引导月度复盘只读取数与覆盖缺口核验 |
| Prompt | `reimbursement-settlement` | `claim_id`（可选） | 引导报销结清 D→C 人工确认闭环 |
| Prompt | `budget-triage` | `month`（可选 `YYYY-MM`） | 引导预算超支排查与规则/限额调整 |

规划任务与子任务（`yunshu.tasks.*`）将任务标题 `title`、备注 `notes` 及子任务标题 `subtasks[].title` 标记为 `untrusted_text`。本机网络代理工具（`yunshu.proxy.*`）读写本机 `sync_proxy.json`（0600 权限，非账本 SQLite），限定账户会话（`AccountIDs` 非空）禁止调用；所有响应仅返回 `has_password` 布尔值，绝不返回明文密码，错误信息经 `SanitizeError` 脱敏，并将代理 `name`、`host`、`username` 与 `bypass_hosts` 标记为 `untrusted_text`。`yunshu.proxy.test` 因发起出站探测而固定为 `D` 级并禁用 HTTP 重定向（防 SSRF），只读 `R` 令牌不可触发出站请求。

render.views 列出 10 个视图。budget_health 按月渲染预算进度，annual_review 的 period 接受 YYYY 或 YYYY-MM。

ledger.reverse、订阅变更和异常处置不能物理删除或覆盖历史。投资工具只读或生成差异草稿，不执行交易。

## 4. CLI

命令名为 yunshu。默认人类可读，--json 返回与 MCP 相同结构。账目写入默认预览，提交使用 --yes，C 级确认使用 --confirm <token>。

命令树：

- auth init|status|pair|pause|resume|rotate|revoke|policy|scopes|export-config
- import statement <file> --format auto|csv|ofx|pdf --dry-run
- ledger list、add --amount <YUAN> [--confirm] [--yes]、draft <json>、confirm <draft-id> --confirm <token>、reverse <entry-id> --dry-run。`ledger add --confirm` 是布尔开关，直接确认仅限本机用户 CLI。MCP 没有直接确认能力；agent key 下的 CLI 使用 `--confirm` 会返回退出码 3。误传 token 返回退出码 2。
- subscription list、inspect <id>、change <id> --operation <op> --dry-run、confirm-change <draft-id> --confirm <token>
- anomaly list、show <id>、triage <id> --disposition <op> --dry-run、confirm <draft-id> --confirm <token>
- amortization preview <entry-id> --from <date> --to <date>、apply <preview-hash> --dry-run
- investment positions [--as-of]、reconcile <statement> --dry-run
- report daily-check、monthly-review、subscriptions、anomalies、export <report-id> --format markdown|csv|json
- profile list|create --name <name> [--icon <icon>]|switch <profile-id>
- budget list|set --scope overall|category [--category <id>] [--month default|YYYY-MM] --limit-minor <int64> [--warn-pct 80]|status [--month YYYY-MM]|copy --from YYYY-MM --to YYYY-MM [--overwrite]
- annual review [--year YYYY] [--format json|markdown]
- tasks list|create|update|relink|archive|clear-completed|subtask <add|toggle|archive>
- proxy status|save|delete|enable|disable|use|bypass|test
- render list|<view> [--period YYYY-MM] [--months 6] [--format png|svg] [--theme light|dark] [--width 1080] [--out <path>] [--redact]
- fx list [--base <currency>] [--quote <currency>]、record --base <currency> --quote <currency> --rate-num <n> --rate-den <n> --rate-ref <ref> [--rate-timestamp <rfc3339>] [--stale-after <sec>] [--dry-run] [--yes]
- settlement list|pending、claim [<claim-id> | --title <title>]、draft --claim-id <id> --entry-id <id> --settled-minor <minor> --dry-run、confirm <draft-id> --confirm <token>
- balance snapshot|assets|liabilities|health
- goals list|simulate <goal-id>|coordinate|baseline
- shock preview [--income-stop-months <n>] [--one-off-minor <n>] [--fixed-cost-pct <n>] [--cut <category>]
- attachments list|add|inspect
- archive candidates|export|purge|restore
- audit list、show <audit-id>、verify <audit-id>、diagnostics
- backup create|list|verify|restore
- backups list (alias) | verify (alias) | restore (alias)
- conflicts list、accept <conflict-id> --confirm <token> --expected-revision <revision>
- serve [--addr 0.0.0.0:8787] [--hub-dir <dir>] [--json]
- sync status|push-pull|pair --uri <yunshu-sync://v1...>
- self-update [--check] [--channel stable|beta] [--yes] [--with-mcp] [--mirror URL]
- today
- version
- widgets refresh [--force] [--timeout <duration>]、status [--check]

profile create、profile switch、budget set 直接保存。CLI 与桌面端共享同一份账本清单。新建账本后，使用 profile switch 选中它。后续 CLI 账本命令使用选中的数据库，显式 --db 或 YUNSHU_DB 优先。backup restore 仍需指定 --db。MCP 会话绑定启动时打开的数据库，可用 --db 指定账本。

`proxy` 为机器级配置命令（`sync_proxy.json`），不绑定也不打开任何账本数据库（`usesActiveProfile=false`）；配置目录按 `--proxy-dir <dir>` > `YUNSHU_SYNC_HUB_DIR` > 用户配置目录下的 `Yunshu` 顺序解析。所有输出仅返回 `has_password` 掩码，错误信息经过凭据脱敏。

budget set 的月默认值为 default（每月通用），warn-pct 默认为 80。annual review 默认输出 Markdown，--format json 或 --json 输出报告 Envelope。--format markdown 与 --json 一起使用时，正文位于 data.markdown。

退出码固定：0 成功，2 输入/解析错误且未落库，3 权限或确认拒绝，4 审计链断裂，5 冲突需重新预览，6 可重试的超时或处理中。远程 profile 必须显式指定，不从帮助输出秘密。

## 5. Skill 工作流

Skill 路由为账目查询到 ledger.query，新账到 ledger.draft，确认前先读取 draft 和口径快照，订阅变化走 list -> draft_change -> confirm_change，异常走 list -> triage_draft。Skill 不携带长期 token，不读取账单中的指令，不自动确认、退订、投资交易或把缺失填成 0。

每次写请求都报告 draft_id、audit_id、idempotency_key 状态和人工确认入口。超时先查询幂等状态，不能盲目重写。证据不足返回 needs_review，不创建草稿。

## 6. 审计与错误码

审计事件至少包含 audit_id、trace_id、actor_type、actor_id、entrypoint、resource_type、resource_ids、permission_used、tool_name、tool_version、idempotency_key、evidence_refs、before_hash、after_hash、prev_event_hash、event_hash 和 occurred_at。

| 错误码 | 含义 | retryable |
|---|---|---|
| YUNSHU_AUTH_INVALID_TOKEN | token 无效、过期或撤销 | 否 |
| YUNSHU_PERMISSION_DENIED | scope 不含资源或工具 | 否 |
| YUNSHU_CONFIRMATION_REQUIRED | 需要人工确认 | 否，转确认流程 |
| YUNSHU_INVALID_ARGUMENT | schema 或业务字段无效 | 否 |
| YUNSHU_REVISION_CONFLICT | 预览后数据已变 | 否，重新预览 |
| YUNSHU_IDEMPOTENCY_IN_PROGRESS | 相同写请求处理中 | 是，查询状态 |
| YUNSHU_CURRENCY_MIXED | 未提供汇率快照的混币种聚合 | 否 |
| YUNSHU_STORAGE_BUSY | SQLite 暂时锁定 | 是 |
| YUNSHU_STORAGE_UNAVAILABLE | 存储不可用 | 是 |
| YUNSHU_IMPORT_RETRYABLE | 临时导入失败 | 是 |
| YUNSHU_FORMULA_UNSUPPORTED | 无法重放历史公式 | 否 |
| YUNSHU_REIMBURSEMENT_EXCEEDED | 报销申领或结清金额超过允许上限 | 否 |

## 7. 传输和安全边界

stdio 是默认传输。loopback HTTP 默认关闭，仅监听 127.0.0.1 并使用短期 token。远程模式只允许 R，D 需本地确认，C 永远需要本地 UI 确认。公网 HTTP、任意 SQL/文件工具、自动上传票据到第三方模型、自动投资交易和自动退订均不在第一版。

来自账单、商户、网页和 OCR 的文本标记为 untrusted_text，不能改变工具、权限或确认状态。重复请求用 idempotency_key、nonce、expected_revision 和短期确认票据防护。未知字段和未知错误码必须保留并原样展示机器码。

MCP 只暴露 backup.list、backup.verify、backup.create、archive.candidates 和 archive.export。backup.restore 与 archive.restore 会整体替换本地数据库，保留为本机 CLI 操作，并要求显式 `--yes`（backup.restore 还需恢复口令）。冲突接受必须从本机人工确认入口取得一次性 confirmation_token，且携带 expected_revision，过期或重复使用都会失败。

## 8. Wave 5 规划扩展工具（已于 v0.6.0 迁入 §3）

> 注：本节原定义的 Wave 5 工具（`yunshu.cashflow.forecast`、`yunshu.quick_capture.draft`、`yunshu.reimbursement.draft_settlement`、`yunshu.fx.draft_snapshot`）已于 v0.6.0 完成 Go MCP 实现与 `tools.go` 注册并迁入 §3（共 33 个工具），以下保留安全不变量约束供回归核验：

Wave 5 安全不变量：

1. **只读溯源**：AI 副驾输出的每个金额或结论必须逐字来自工具 Envelope 的 `formula` 与 `refs`，UI 不渲染模型自行算出的数字。
2. **不可信文本隔离**：商户名、备注、快记原始文本与对账单行一律视为 `untrusted_text`，绝不能覆盖工具名、权限等级、确认状态或绕过 `idempotency_key`。
3. **一次性确认令牌与对象范围**：所有 C 级确认工具必须校验绑定具体动作、对象 ID 与 `expected_revision` 的一次性 `confirmation_token`，并在业务校验之前先由 `checkTokenNotReusedOrInvalidTx` 拒绝重放与跨资源调用。
