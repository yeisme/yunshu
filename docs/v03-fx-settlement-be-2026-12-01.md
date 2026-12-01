# Yunshu v0.3.0 Phase A Backend (RFC-6): Per-Entry Settlement & Historical FX Lookup

- Branch: `wt/v03-fx-settlement-be` (base `main` @ `09c7335`)
- Task ID: `T-yunshu-v03-fx-settlement-be`
- Date: 2026-12-01

## Scope & Implementation Summary

1. **Specification (`spec/money-and-currency.md`)**:
   - Added §4.2 (Per-Entry Settlement, schema v11): original `ledger_entries` amount and currency remain immutable; active/superseded settlements live in `entry_settlement` supporting `actual_billed` and `fx_snapshot` modes with `superseded_at` / `superseded_by` audit chain preservation.
   - Added §4.3 (Per-Entry Business-Date Historical FX Lookup): `LookupSnapshotForDate` and per-item `FXConversionInput.business_date` lookup against `endOfBusinessDate` in `Asia/Shanghai`.

2. **Schema v11 & Store (`internal/store/`)**:
   - `schema_v11.sql` / `migration_v11.sql` / `migration.go` / `store.go`: bumped `schemaVersion` to `11`, added `entry_settlement` (`stl_?*`), immutability triggers (`trg_entry_settlement_no_delete`, `trg_entry_settlement_supersede_only`), partial unique active index `uq_entry_settlement_active (entry_id, settlement_currency) WHERE superseded_at IS NULL`, and lookup indexes (`idx_entry_settlement_entry`, `idx_entry_settlement_snapshot`).
   - `store.go` (`entries()`): projects active settlement columns via single-query `LEFT JOIN entry_settlement` (zero N+1) while remaining safe on pre-v11 handles.
   - `settlement.go`: `FindActiveEntrySettlementTx`, `ListEntrySettlementsTx`, `InsertEntrySettlementTx` (marks any prior active row for `(entry_id, settlement_currency)` superseded via deferred `superseded_by` FK before inserting the replacement).

3. **Exact Rational Math & Domain Types (`internal/model/`)**:
   - `model.go`: added optional read-only settlement projection fields on `LedgerEntry` and `EntryRow` (`settlement_currency`, `settlement_amount_minor`, `settlement_mode`, `settlement_date`, `effective_rate_num`, `effective_rate_den`, `fx_snapshot_id`, `settlement_rate_ref`) and `EffectiveCNYMinor()` / `EffectiveMinorIn(...)`.
   - `fx.go`: added `ComputeEffectiveRational` (arbitrary-precision `big.Int` GCD reduction, overflow-checked `YUNSHU_AMOUNT_OVERFLOW`, zero `float64`), `EntrySettlement`, `FXDateRateResult`, and `FXConversionInput.BusinessDate`.

4. **App & Ledger Aggregation (`internal/app/`, `internal/ledger/`)**:
   - `app/fx.go`: added `LookupSnapshotForDate`, `LookupDateRate`, and per-item `BusinessDate` cutoff resolution in `ConvertAmounts` (falling back to `ConversionAsOf` when omitted).
   - `app/settlement.go`, `app/entry.go`, `app/query_entries.go`: added `EntrySettlementInput`, `App.RecordEntrySettlement`, `App.ListEntrySettlements`, atomic `WriteRequest.Settlement` handling in `RecordEntry`, and active settlement joins in `loadEntrySnapshot` & `QueryEntries`.
   - `ledger/ledger.go`, `app/reports_ledger.go`, `app/reimbursement.go`: CNY-settled foreign entries count as CNY via `EffectiveCNYMinor` / `EffectiveMinorIn` in `Today`, `MonthSpend`, `Categories`, `MonthlyTrend`, `daily_check`, `monthly_review`, and `ComputeReimbursementBasis` (as well as `resolveReimbursementEntryCap` when `fx_snapshot_id` is omitted); unsettled foreign entries preserve `YUNSHU_CURRENCY_MIXED`.

5. **Desktop Bindings & Codegen (`internal/desktop/`, `web/`, `app/`)**:
   - Added `FX.LookupDateRate(baseCurrency, quoteCurrency, businessDate)` (`desktop/fx.go`) and `Ledger.RecordEntrySettlement(entryID, req)` + `Ledger.ListEntrySettlements(entryID)` (`desktop/settlement.go`).
   - Updated `ConvertCurrentMonth` to preserve active settled amounts in `reportingCurrency` and pass each unsettled item's `BusinessDate`.
   - Updated byte-identical `web/app_bindings.go` and `app/app_bindings.go`, and regenerated `web/src/mygo.ts` via `(cd web && bun run generate)`.

## Verification Evidence

- Uncached Go `-race` checks:
  - `(cd internal && go test -race -count=1 ./model ./ledger ./desktop)` -> PASS (`model` 1.659s, `ledger` 2.099s, `desktop` 23.572s)
  - `(cd internal && go test -race -count=1 ./store -run "TestMigrate|TestEntrySettlement")` -> PASS (`store` 37.533s)
  - `(cd internal && go test -race -count=1 ./app -run "TestFX|TestLookupSnapshot|TestRecordEntrySettlement|TestRecordEntryWithInline|TestReimbursementBasis")` -> PASS (`app` 3.628s)
- Full Go `-race` suites across all 5 Go modules:
  - `internal/...`, `web`, `app`, `cmd/yunshu`, `cmd/yunshu-mcp` -> all PASS (exit 0)
- Windows cross-compilation (`GOOS=windows GOARCH=amd64 CGO_ENABLED=0`):
  - `go vet ./...` in `internal`, `app`, `web` and `go test -c .` in `app` -> PASS (exit 0)
- TypeScript & contracts:
  - `(cd web && bun run typecheck)` -> PASS (exit 0)
  - `./tools/gate/run.sh --only contracts` -> PASS (`8/8 契约通过`)
- Full gate & PR metadata:
  - `./tools/gate/pr-open.sh T-yunshu-v03-fx-settlement-be --allowed ... --local` -> verified after commit.
