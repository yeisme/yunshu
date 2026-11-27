# Track C — 前端持久化归类规则工作台交付报告（2026-11-28）

- **任务 ID**：`T-yunshu-fe-rules-workbench`
- **Worktree / 分支**：`/Users/yeshugen/.herdr/worktrees/yunshu/wt-fe-rules-workbench`（`wt/fe-rules-workbench`）
- **写域范围**：仅修改 `web/src/` 与 `docs/fe-rules-workbench-2026-11-28.md`；未修改 `web/src/mygo.ts`、`web/src/lib/mygo-preview.ts` 或任何 Go 后端代码。

---

## 1. 变更文件清单

| 文件路径 | 类型 | 说明 |
| --- | --- | --- |
| `web/src/lib/rules.ts` | 新增 | 归类规则纯逻辑辅助：`MATCHER_TYPE_LABEL`、NFKC/空白折叠规范化、规则输入校验、优先级/特异度排序、冲突摘要、安全 ASCII 幂等键构建、只读演示模式判断与规则应用结果摘要格式化 |
| `web/src/lib/rules.test.ts` | 新增 | `rules.ts` 单元测试（仅使用 `.toBe()` 与 `.toEqual()`），覆盖正例与反例校验拒绝 |
| `web/src/components/yunshu/category/RuleFormDialog.tsx` | 新增 | `<DialogContent size="md">` 新建/编辑持久化归类规则弹窗，支持 `expected_revision` 乐观锁、内置实时试跑预览（`Rules.previewRule`）、同级冲突提示、最多 8 条样本明细与只读演示模式保护 |
| `web/src/components/yunshu/category/PersistedRulesWorkbench.tsx` | 新增 | 持久化归类规则工作台（对接 `Rules.listRules`、`Rules.updateRule`、`Rules.previewRule`、`Rules.applyRule`），提供「新建规则」（`data-testid="rules-create-btn"`）、编辑、启用/停用与「先预览后应用到待确认/未归类」 |
| `web/src/components/yunshu/category/index.ts` | 修改 | 导出 `RuleFormDialog`、`PersistedRulesWorkbench` 与 `notifyPersistedRulesChanged` |
| `web/src/components/yunshu/settings/RulesSection.tsx` | 修改 | 在顶部接入 `PersistedRulesWorkbench` 展示 SQLite 持久化规则；保留原有已确认流水归纳与品牌建议，并为品牌建议增加一键「存为永久规则」 |
| `web/src/components/yunshu/category/CategoryRulesPanel.tsx` | 修改 | 新增「已持久化规则（SQLite 规则引擎）」独立区块并接入 `PersistedRulesWorkbench`；品牌建议支持一键「存为永久规则」 |
| `web/src/pages/Settings.tsx` | 修改 | 向 `RulesSection` 传递 `onDataChanged={refresh}`，确保规则应用后同步刷新设置页覆盖率与流水数据 |
| `web/src/pages/Categories.tsx` | 修改 | 向 `CategoryRulesPanel` 传递 `workspaceVersion`、`onRulesApplied` 与 `onActionSuccess` |
| `web/src/pages/Ledger.tsx` | 修改 | 在待确认 `merchantRuleOffer` 行内反馈条新增同级按钮「保存为永久规则」（`data-testid="ledger-merchant-rule-persist-btn"`），调用 `Rules.createRule` 并播报审计编号 |

---

## 2. 门禁与设计红线自检

1. **零硬编码色值**：`web/src/components/**/*.tsx` 与 `web/src/pages/**/*.tsx` 未引入任何 `#...` 十六进制色值或 Tailwind 调色板色阶类，全部复用语义 token（`positive` / `warning` / `negative` / `muted` / `border`）。
2. **禁止渐变 / glow / emoji**：所有 TSX 文件未使用 `bg-gradient-*`、`from-*`/`via-*`/`to-*`、`glow` 或 emoji。
3. **禁止转圈加载器**：未使用 `animate-spin` 或 `Loader2`，加载状态采用静态 `Clock` 图标与文字提示。
4. **图标无障碍**：所有 Lucide 图标均显式设置 `aria-hidden="true"`；表单输入保留移动端 `>= 16px`（`md:text-sm`），按钮遵循 `size="sm"`（32px）与 `size="xs"`（24px + `max-md:h-9` 触控补强）。
5. **弹窗与卡片层级**：`RuleFormDialog` 严格使用 `<DialogContent size="md">`，无 `max-w-*` 覆盖；无嵌套按钮、无嵌套卡片、无 `>= 3` 同级卡片墙。

---

## 3. 正例验证结果

### 3.1 单元测试、类型检查与前端构建

执行命令：`cd web && bun test && bun run typecheck && bun run build:web`

- `bun test`：**52 pass / 0 fail / 279 expect() calls**（共 10 个测试文件，耗时 103.00ms），其中 `src/lib/rules.test.ts` 11 个用例全部通过：
  - `MATCHER_TYPE_LABEL` 中文化映射验证
  - `normalizeMatcherValue` 对全角字符 NFKC 规范化与多空白折叠验证
  - `validateRuleInput` 正例（含 `priority: "0"` 非负整数边界）
  - `sortClassificationRules` 按 `enabled DESC -> priority ASC -> specificity ASC -> created_at ASC -> rule_id ASC` 排序验证
  - `summarizeRuleConflicts` 无冲突与多同级冲突规则摘要验证
  - `buildRuleIdempotencyKey` 对中文商户名（如「星巴克 咖啡（虹桥）」）生成确定性纯可见 ASCII 幂等键验证
  - `findMatchingPersistedRule`、`isReadOnlyDemoRulesMode` 与 `formatRuleApplySummary` 验证
- `bun run typecheck`：`tsc --noEmit` 零错误通过。
- `bun run build:web`：Vite 生产构建通过（`3361 modules transformed`）。

### 3.2 CDP 交互、无障碍、布局与移动端审计

- `node tools/m4-interaction-audit.mjs`：
  - `M4_INTERACTION_AUDIT_PASS (7/7)`（隐私遮罩、快捷键帮助窗、`⌘K` 命令面板与谓词、账本键盘分拣与 4 秒延时撤销、资产过期快速盘点、CSV 导入流程、0 console.error / 未捕获异常）。
- `node tools/a11y-audit.mjs --dark`：
  - `ALL_8_ROUTES_PASS`（8 个路由 `h1Count=1`、`nestedButtons=0`、`svgsWithoutHidden=0`、`hardcodedColors=0`、`outlineNone=0`、`horizontalOverflow=0`；`GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0`）。
- `node tools/layout-audit.mjs --dark`：
  - `LAYOUT_AUDIT_PASS`（抽屉/浮层宽度 `3 (<=3)` `static=[lg,md,sm] runtime=[384,448,640px] rawOverrides=0`；卡片内边距 `2 (<=2)` `[16px, 24px]`；区块间距 `1 (<=3)` `[16px]`；字号种类 `6 (<=6)` `[11px, 12px, 14px, 16px, 20px, 30px]`；按钮尺寸种类 `2 (<=4)` `[24px, 32px] undersized=0`；`nestedCards=0`；`cardWalls=0`；`spinners=0`）。
- `node tools/mobile-audit.mjs --dark --route categories` / `settings` / `ledger`：
  - `categories`（含 `categories/manage`、`categories/rules`）：`MOBILE_AUDIT_PASS (3 views, overflow 0, out-of-bounds 0, squeezed 0)`。
  - `settings`（含 `settings/data`、`settings/advanced`）：`MOBILE_AUDIT_PASS (3 views, overflow 0, out-of-bounds 0, squeezed 0)`。
  - `ledger`：`MOBILE_AUDIT_PASS (1 views, overflow 0, out-of-bounds 0, squeezed 0)`。

---

## 4. 反例验证证据（Negative / Rejection Cases）

1. **空白 `matcher_value` 校验拒绝**（`src/lib/rules.test.ts`）：
   - 输入 `matcher_value: "   \u3000\t  "` 时，`validateRuleInput` 返回 `{ ok: false, errors: { matcher_value: "匹配值不能为空" } }`，阻止空规则或纯空白规则提交到后端。
2. **负数与非整数 `priority` 校验拒绝**（`src/lib/rules.test.ts`）：
   - 输入 `priority` 为 `-1`、`-100`、`1.5`、`"-5"`、`"12.3"`、`"abc"`、`""` 时，`validateRuleInput` 全部拒绝并返回 `errors.priority: "优先级必须为 0 到 999999 之间的非负整数"`。
3. **非法匹配类型与未选择分类拒绝**（`src/lib/rules.test.ts`）：
   - 输入 `matcher_type: "regex_match"` 返回 `errors.matcher_type: "请选择受支持的匹配类型"`；输入 `category_id: "__uncategorized__"` 返回 `errors.category_id: "请选择目标分类"`。
4. **非 ASCII / 含空白 / 过短幂等键校验拒绝**（`src/lib/rules.test.ts`）：
   - `isSafeIdempotencyKey("ui_rule_星巴克_12345678")`、`isSafeIdempotencyKey("ui_rule with space 1234")`、`isSafeIdempotencyKey("short_key")` 均返回 `false`；实际写请求通过 `buildRuleIdempotencyKey` 对参数做十六进制摘要编码，保证 100% 纯可见 ASCII。
5. **非预览模式只读 `demo` 数据集保护**（`RuleFormDialog.tsx`、`PersistedRulesWorkbench.tsx`、`Ledger.tsx`、`rules.test.ts`）：
   - `isReadOnlyDemoRulesMode("demo", false)` 返回 `true`，界面展示明确提示「演示模式下规则只读，切换至真实账本可持久化写入」并禁用写入操作，试跑预览仍可只读运行，异常统一通过 `parseDomainApiError` 显式展示，绝不静默吞错。
