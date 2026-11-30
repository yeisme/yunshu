# Track B: 后端持久化归类规则与主流银行 CSV 解析（2026-11-28）

- **Task ID**: `T-yunshu-be-rules-banks`
- **Branch**: `wt/be-rules-banks`

## 1. 变更摘要

1. **持久化 `classification_rule` 表与 Store 层（对齐 `spec/domain-model.md §5`）**
   - [internal/store/app_schema.sql](internal/store/app_schema.sql)：新增 `classification_rule` 表及 `idx_classification_rule_lookup` 索引，保持 `schema_version = 6` 兼容。
   - [internal/store/app_schema.go](internal/store/app_schema.go)：更新 `hasAppSchema` 检查，确保对全新库与存量已完成 ledger 重写的 v6 数据库幂等补建 `classification_rule`。
   - [internal/store/app_schema_test.go](internal/store/app_schema_test.go)：更新表数校验并新增 `TestAppSchemaClassificationRuleIdempotentUpgradeOnExistingV6`，验证存量 v6 库丢表后重跑 `Migrate` 幂等补建且不破坏 `schema_version=6` 与既有账目。
   - [internal/store/classification_rule.go](internal/store/classification_rule.go)：实现 `ListClassificationRules`、`GetClassificationRule`、`CreateClassificationRule`、`UpdateClassificationRule`、`IncrementClassificationRuleHits` 与纯确定性匹配函数 `MatchClassificationRule`（仅看 `enabled == true`，按 `priority ASC` -> 特异性 `merchant_exact` > `source_exact` > `merchant_contains` -> `created_at ASC` -> `rule_id ASC`；同优先级同特异性存在多分类命中时显式返回 `Conflict: true` 与 `ConflictRuleIDs`，绝不猜测）。
   - [internal/store/classification_rule_test.go](internal/store/classification_rule_test.go)：覆盖 Store CRUD、修订冲突、命中计数与匹配优先级/冲突测试。

2. **审计应用层 `internal/app/classification_rule.go`**
   - [internal/app/audit.go](internal/app/audit.go) 与 [internal/app/errors.go](internal/app/errors.go)：将 `rule.*` 纳入 `isAppAuditAction` 哈希链校验，并将 `store.ErrClassificationRuleNotFound` / `store.ErrClassificationRuleInvalid` 映射为稳定 `YUNSHU_*` 错误码。
   - [internal/app/classification_rule.go](internal/app/classification_rule.go)：实现 `ListClassificationRules`、`CreateClassificationRule`、`UpdateClassificationRule`、`PreviewClassificationRule`（只读试跑：统计 `matched_total`、`pending_rewrite`、`conflict_entry_count`、同行竞争规则 `conflict_rules`、最多 8 条样本）与 `ApplyClassificationRule`（单事务将命中的 `pending`/`uncategorized` 非作废流水归类，跳过冲突流水不猜测，累加 `confirmed_count` 并写入 `audit_events` 与 `changelog`）。
   - [internal/app/classification_rule_test.go](internal/app/classification_rule_test.go)：覆盖全链路正向测试、幂等重放、8 条样本上限与完整反例测试。

3. **扩展国内主流银行 CSV 检测（`internal/importsvc/`）**
   - [internal/importsvc/csv_detect.go](internal/importsvc/csv_detect.go)：在 `wechat`、`alipay`、`cmb` 基础上新增工行（`icbc` 中国工商银行）、建行（`ccb` 中国建设银行）、中行（`boc` 中国银行）表头识别、BOM/CRLF 处理、前置说明行跳过与非重叠 `ImportMapping` 推断。
   - [internal/importsvc/csv_detect_test.go](internal/importsvc/csv_detect_test.go)：新增工行、建行、中行及通用/边界反例单测。

4. **桌面端绑定、`mygo generate` 与预览运行时对齐**
   - [web/app_bindings.go](web/app_bindings.go)、[app/app_bindings.go](app/app_bindings.go)、[web/main.go](web/main.go)、[app/main.go](app/main.go)：新增并注册完全一致的 `Rules` 服务（`ListRules`、`CreateRule`、`UpdateRule`、`PreviewRule`、`ApplyRule`）。
   - [web/src/mygo.ts](web/src/mygo.ts)：通过 `cd web && bun run generate` 重新生成类型化客户端绑定。
   - [web/src/lib/mygo-preview.ts](web/src/lib/mygo-preview.ts)：补充 `Rules.*` 五个方法的内存级预览实现及 `Importer.DetectCSV` 对 `icbc`/`ccb`/`boc` 的识别对齐。

## 2. 验证命令与结果

- `cd internal && go test -race -count=1 ./...` -> **通过**（`app`, `backup`, `cli`, `importsvc`, `ledger`, `model`, `obs`, `planning`, `store`, `syncclient` 全部 pass）
- `cd app && go test ./...` -> **通过**（`yunshu/app`, `yunshu/app/pages` 全部 pass，包含 `TestNativeWebBindingNamespaceParity`）
- `cd web && go vet ./... && go test ./... && bun run typecheck` -> **通过**（`yunshu`, `yunshu/internal/syncclient/e2e` 与 `tsc --noEmit` 全部 pass）

## 3. 反例拦截证据

- **非法 `matcher_type` 拒绝**：`TestClassificationRuleCounterExamplesAndConflicts` 传入 `"wildcard_regex"`，返回 `YUNSHU_INVALID_ARGUMENT`。
- **空白 `matcher_value` 拒绝**：传入纯空白字符串被 Store 与 App 校验拒绝，返回 `YUNSHU_INVALID_ARGUMENT`。
- **不存在或已归档分类拒绝**：引用不存在分类返回 `YUNSHU_NOT_FOUND`，引用已归档分类返回 `YUNSHU_INVALID_ARGUMENT`。
- **乐观锁 `expected_revision` 冲突拒绝**：传入过期 `expected_revision=99` 更新规则，返回 `YUNSHU_REVISION_CONFLICT`。
- **冲突规则不猜测**：同优先级、同特异性、不同分类的两条启用规则同时命中“苹果应用商店”时，`PreviewClassificationRule` 返回 `conflict_entry_count=1` 与竞争规则列表；`ApplyClassificationRule` 跳过该笔流水（`updated_count=0`, `skipped_conflict=1`, `confirmed_count=0`），账目保持未归类。
- **已禁用规则不可应用**：对 `enabled=false` 的规则调用 `ApplyClassificationRule` 返回 `YUNSHU_INVALID_ARGUMENT`。
- **银行 CSV 误识别反例**：含“中国工商银行导出说明”前置行但表头为 `foo,bar` 的非银行两列 CSV 保持回退 `generic`；纯英文通用 CSV `date,amount,merchant,note` 与空白 CSV 均安全回退 `generic`；工行前置文本不会误判为中行（`boc`）。
