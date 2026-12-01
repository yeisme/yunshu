# Wave 8 Phase 2 (`W8-3`): Multi-Currency FX UI

## 交付范围

本次前端交付基于已合入 `main` 的 Wave 8 Phase 1（`FX` 桌面端绑定与 CLI），在不改动 `web/src/mygo.ts` 与后端 Go 代码的前提下，完成多币种折算展示与不可变汇率快照录入闭环：

1. **纯前端汇率工具与单元测试**（`web/src/lib/fx.ts`、`web/src/lib/fx.test.ts`）
   - `isCurrencyMixedError` / `isTodayCurrencyMixed`：识别 `YUNSHU_CURRENCY_MIXED` 错误码与今日账本错误信封。
   - `parseDecimalRate`：纯字符串 + `BigInt` 确定性解析十进制汇率（例如 `"7.25"` -> `{ rateNum: 725, rateDen: 100 }`，`"1.005"` -> `{ rateNum: 1005, rateDen: 1000 }`），零浮点运算，满足 `contracts/money-frontend` 约束，拒绝负数、零值、科学计数法及超长小数。
   - `formatRationalDecimal` / `formatRate`：基于 `BigInt` 长除法格式化单条汇率（如 `1 USD = 7.25 CNY`）。
   - `convertMinorBigInt`：基于 `BigInt` 与 `round_half_away_from_zero` 舍入的精确分值换算（供浏览器预览与单测对账）。
   - `formatFxWarning` / `extractMissingCurrencyPairs` / `extractStaleSnapshotIds` / `formatStaleWindow` / `isSnapshotStale`：将 `fx_missing:*` 与 `fx_stale:*` 告警转换为自然中文提示并提取缺失币种对。

2. **不可变汇率快照录入弹窗**（`web/src/components/yunshu/FxSnapshotDialog.tsx`）
   - 通过 `FX.recordSnapshot` 写入 `base_currency`、`quote_currency`、整数有理数 `rate_num`/`rate_den`、`rate_ref` 来源说明与 `stale_after_seconds`（默认 `86400` 秒）。
   - 实时预览精确有理数表达，演示数据模式（`dataset === "demo"`）明确提示只读并禁用提交按钮，提交携带固定 `idempotency_key`。

3. **今日页面多币种恢复卡片**（`web/src/pages/Today.tsx`）
   - 当 `LedgerEnvelope.today()` 返回 `error` 且包含 `YUNSHU_CURRENCY_MIXED` 时，自动调用 `FX.convertCurrentMonth("CNY")` 并在原提示区展示冷静、可操作的多币种折算卡片（折算净支出、部分未折算提示、`fx_missing:*` / `fx_stale:*` 中文说明、明细条目及 `snapshot_id` / `rate_ref` 引用）。
   - 主操作按钮预填缺失币种对并打开 `FxSnapshotDialog`，保存快照后立即重载 `Today` 与 `FX.convertCurrentMonth("CNY")`。

4. **设置页汇率快照管理区块**（`web/src/components/yunshu/settings/FxSnapshotsSection.tsx`、`web/src/pages/Settings.tsx`）
   - 在设置页「常用」分区接入 `FxSnapshotsSection`，读取 `FX.listSnapshots("", "")`，支持按币种筛选、状态标识（有效 / 已超过有效期）、手动刷新及打开 `FxSnapshotDialog` 新增快照。

5. **浏览器预览垫片补全**（`web/src/lib/mygo-preview.ts`）
   - 补充 `FX.ListSnapshots`、`FX.RecordSnapshot`、`FX.ConvertCurrentMonth` 垫片实现（演示模式与 `internal/desktop/fx.go` 口径一致，支持 `?visual=currency_mixed` 预览）。

## 契约与视觉核查

- `web/src/components/**/*.tsx` 零 `#hex` 硬编码颜色，零组件内联 `rgb(...)` 颜色。
- 无 `float` 金额与汇率算术；`web/src/mygo.ts`、Go 源码与导航标签未改动。
- 验证命令：`bun run typecheck`、`bun test`、`bun run build:web`、`node tools/a11y-audit.mjs --dark` 及 `./tools/gate/pr-open.sh` 全量门禁。
