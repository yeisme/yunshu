# Yunshu v0.3.0 Phase C Backend — Schema v13, WAL+FULL, Real BalanceSheet CRUD/FX/Analytics & Release Prep

- **Date**: 2026-12-01
- **Branch**: `wt/v03-balance-wal-be` (base `fad8d51`)
- **Scope**: Schema v13 (`asset_valuation_history` & extended `assets`/`liabilities`), SQLite `journal_mode=WAL` + `synchronous=FULL` with `checkpointTruncate`, real SQLite `BalanceSheet` CRUD/FX/History/Analytics across `internal/store`, `internal/app`, `internal/desktop`, byte-identical `web/planner.go` & `app/planner.go`, regenerated `web/src/mygo.ts`, `v0.3.0` version bump, and ASCII `.app.zip` release packaging.

## 1. Schema v13 (`internal/store/schema_v13.sql`, `migration_v13.sql`, `migration.go`)

- Extended `assets` with `name`, `liquidity`, `cost_minor`, `valuation_source`, `stale_after_days`, `goal_id`, `auto_inflow_minor`, `note`, `archived_at` (with integer minor `CHECK` constraints).
- Extended `liabilities` with `name`, `short_term_minor`, `annual_rate_bps`, `apr_bps`, `note`, `archived_at`.
- Added append-only `asset_valuation_history` (`val_*`, `cny_equivalent_minor`, `fx_rate_num`, `fx_rate_den`, `valuation_at`, `valuation_source`, `note`, `recorded_at`), indexed via `idx_asset_valuation_history_asset`, with `BEFORE UPDATE` and `BEFORE DELETE` triggers raising `ABORT` (`asset_valuation_history is append-only`).
- Bumped `schemaVersion = 13` in `internal/store/store.go` and implemented idempotent `installV13` / `hasV13Schema` in `internal/store/migration.go` (`case 0:` and `case 12:`).

## 2. SQLite `journal_mode=WAL` + `synchronous=FULL` (`internal/store/`)

- `OpenStore` activates `_pragma=journal_mode(WAL)&_pragma=synchronous(2)` for file-backed databases only (keeping `:memory:` and `OpenMaintenance` untouched).
- Added `(s *Store) checkpointTruncate(ctx)` executing `PRAGMA wal_checkpoint(TRUNCATE)` with short `busy_timeout` guard and retry loop when `busy != 0`, called under `s.mu` before `Backup`, `Restore`, `ExportArchiveBundle`, and inside `Close()` (joining errors cleanly).
- Kept `checkNoSidecars` in `internal/store/restore.go` intact for absent-path restores.
- Added `internal/store/wal_test.go` verifying WAL+FULL activation, `checkpointTruncate`, sidecar cleanup on `Close()`, and full `Backup` / `Verify` / `Restore` / `RestoreTo` / `ExportArchiveBundle` roundtrips under WAL.

## 3. Real SQLite BalanceSheet CRUD, FX & Analytics (`internal/store/balance_sheet.go`, `internal/app/balance_sheet.go`, `internal/desktop/balance_sheet.go`)

- **Integer-minor & FX discipline**: All monetary computations use `int64` minor units and `model.ConvertMinor` (`big.Int` rational arithmetic) via `App.LookupSnapshotForDate` + `App.ConvertAmounts` (`internal/app/fx.go`). Missing or stale FX snapshots are never silently coerced to CNY.
- **Additive `planning` types (`internal/planning/types.go`, `internal/planning/envelope.go`)**:
  - `AssetValuation`: additive `currency`, `original_value_minor`, `fx_rate_num`, `fx_rate_den`, `note`.
  - `Liability`: additive `currency`, `original_balance_minor`, `fx_rate_num`, `fx_rate_den`.
  - `NetWorthPoint`: additive `checkin_ids`.
  - `BalanceSheetScreen` & `BalancePayload`: additive `currency_exposure` (`[]CurrencyExposureItem`) and `wealth_bridge` (`*WealthBridge`, compliant with `contracts/money.mjs`).
- **Auto-account resolution**: `CreateAsset` accepts optional `account_id`; when omitted, `EnsureDefaultAssetAccountTx` resolves an existing active account or creates a default active account in both `account` and `ledger_accounts` inside the same transaction.
- **Audit & immutability**: Every asset/liability/valuation mutation appends hash-chained `audit_events` (`VerifyAuditChain` valid) and `changelog` entries.
- **Demo/Real isolation & empty-state grace**: `dataset == "real"` builds live `BalanceSheetScreen` from SQLite (`archived_at IS NULL`) and returns empty slices + a complete `"now"` `HealthMetrics` point when 0 assets exist; `dataset != "real"` preserves demo fixtures. Updated `web/contract_vectors_test.go` and `web/services_test.go` to select `"demo"` explicitly around demo planning vector assertions while testing `BalanceSheetEnvelope.Snapshot()` in `"real"` mode.
- **Bound methods (`web/planner.go`, `app/planner.go`, `web/src/mygo.ts`)**:
  - `Snapshot()`
  - `RecordValuation(assetID, marketValueMinor, valuationAt, source)` (backwards compatible; persists + appends `asset_valuation_history` + audit in real mode)
  - `RecordValuationCheckin(req)` -> `{asset, valuation_id, audit_id}`
  - `CreateAsset(req)` / `UpdateAsset(req)` / `ArchiveAsset(assetID)`
  - `CreateLiability(req)` / `UpdateLiability(req)` / `ArchiveLiability(liabilityID)`
  - `ListValuationHistory(assetID)`

## 4. Release Prep & Codegen

- Bumped `version` in `web/mygo.config.ts` (`"0.2.0"` -> `"0.3.0"`) and `BackupAppVersion` in `internal/store/backup.go` (`"0.1.0"` -> `"0.3.0"`).
- Updated `.github/workflows/package.yml` to produce ASCII zip asset name `zip_name="${dmg_name%.dmg}.app.zip"` and verify `SHA256SUMS.txt`.
- Regenerated `web/src/mygo.ts` via `MYGO_GENERATE=1` (`cd web && bun run generate`).
