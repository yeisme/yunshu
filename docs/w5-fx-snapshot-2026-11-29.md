# Wave 5 RFC-4: 显式多币种汇率快照引擎（`W5-1` / SQLite `schemaVersion = 8`）

- 分支：`wt/be-fx-snapshot`
- 作用域：`internal/model/fx{,_test}.go`、`internal/store/{store.go,migration.go,schema_v8.sql,migration_v8.sql,fx.go,fx_test.go,migration_test.go}`、`internal/app/fx{,_test}.go`、`docs/w5-fx-snapshot-2026-11-29.md`

## 1. 设计与契约实现

1. **纯 `big.Int` 精确整数换算（[`internal/model/fx.go`](file:///Users/yeshugen/workspace/yunshu/internal/model/fx.go)）**：
   - 零浮点、`time.Now()` 与 `time.Local`；通过 `contracts/money` 与 `contracts/timezone` 契约校验。
   - 收录 ISO 4217 最小单位指数表（`CNY/USD/EUR/GBP/HKD/SGD/AUD/CAD/CHF: 2`、`JPY/KRW: 0`、`KWD/BHD/OMR: 3`）。
   - 实现 `ConvertMinor`：`round_half_away_from_zero(source_minor * rate_num * 10^e_quote / (rate_den * 10^e_base))`，正负对称 `.5` 向远离零方向舍入，超出 `int64` 返回 `YUNSHU_AMOUNT_OVERFLOW`。
2. **SQLite `schemaVersion = 8` 不可变快照表（[`internal/store/schema_v8.sql`](file:///Users/yeshugen/workspace/yunshu/internal/store/schema_v8.sql)、[`migration_v8.sql`](file:///Users/yeshugen/workspace/yunshu/internal/store/migration_v8.sql)）**：
   - 新建 `fx_rate_snapshot`（含 `rate_num > 0`、`rate_den > 0`、`stale_after_seconds > 0`、`base_currency <> quote_currency`、`rounding_mode = 'half_away_from_zero'`、`audit_id` 外键）与不可变触发器 `trg_fx_rate_snapshot_no_update` / `trg_fx_rate_snapshot_no_delete`。
   - 新建复合索引 `idx_fx_lookup(base_currency, quote_currency, rate_timestamp_epoch_ms)`，使 `ORDER BY rate_timestamp_epoch_ms DESC, rowid DESC LIMIT 1` 通过反向索引扫描完成且无 `TEMP B-TREE`。
   - [`internal/store/fx.go`](file:///Users/yeshugen/workspace/yunshu/internal/store/fx.go) 提供 `InsertFXSnapshotTx`、`FindLatestFXSnapshotTx`、`ListFXSnapshotsTx`。
3. **应用层快照确认与 RFC-4 查找引擎（[`internal/app/fx.go`](file:///Users/yeshugen/workspace/yunshu/internal/app/fx.go)）**：
   - `RecordFXSnapshot`：按注入时钟 `a.now()` 原子写入 `audit_events`（`fx.snapshot_record`）、`fx_rate_snapshot`、`changelog` 与幂等收据。
   - `ConvertAmounts` 严格执行 RFC-4 六条查找原则：
     1. `conversion_as_of > as_of` 返回 `YUNSHU_INVALID_ARGUMENT`；
     2. 取 `rate_timestamp_epoch_ms <= conversion_as_of` 最新 `(base, quote)` 快照，缺失返 `null` + `fx_missing:<BASE>/<QUOTE>`；
     3. `conversion_as_of - rate_timestamp > stale_after_seconds` 拒用过期快照，返 `null` + `fx_stale:<snapshot_id>`；
     4. 禁止自动取倒数与三角换算；
     5. 未传 `reporting_currency` 维持单币种校验与 `YUNSHU_CURRENCY_MIXED`；显式传入时输出 `complete` / `partial`（保留未折算明细与警告）/ `error`，并记录 `snapshot_id` 与 `rate_ref`；
     6. 快照一经确认不可变。

## 2. 实测验证输出

```text
$ (cd internal && go build ./... && go vet ./... && GOOS=windows go vet ./... && go test -race -v ./model/... -run 'TestCurrencyExponent|TestConvertMinor' && go test -race -v ./store/... -run 'TestFX|TestMigrateFreshDatabaseInstallsV8|TestMigrateV7ToV8' && go test -race -v ./app/... -run TestFX)
PASS ok yunshu/internal/model (TestCurrencyExponent, TestConvertMinorRFC4VectorsAndRounding 11/11, TestConvertMinorOverflowAndValidation 4/4)
PASS ok yunshu/internal/store 3.027s (TestFXSnapshotStoreImmutabilityConstraintsAndLookupPlan, TestMigrateFreshDatabaseInstallsV8, TestMigrateV7ToV8InstallsFXSnapshotAndIndexPlan)
PASS ok yunshu/internal/app 1.754s (TestFXRecordSnapshotAndRFC4ConversionRules)

$ ./tools/gate/run.sh --only go,contracts
[OK] go (16778 ms) 6/6 模块 gofmt+build+vet+test 通过
[OK] contracts (1645 ms) 8/8 契约通过
gate OK (18427 ms) · .gate/report.json
```
