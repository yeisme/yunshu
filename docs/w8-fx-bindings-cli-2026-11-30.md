# W8-1 FX bindings and CLI delivery

Date: 2026-11-30

## Delivered

- Added `App.ListFXSnapshots` with validated optional currency filters and a non-nil empty result.
- Added explicit `ReportQuery.ReportingCurrency` conversion for daily-check and monthly-review reports. Confirmed expense, refund, income, category and merchant totals use checked integer FX conversion. Missing and stale snapshots remain visible through `fx_missing:*` and `fx_stale:*` warnings, and snapshot and rate references are retained.
- Added shared desktop FX bindings for listing, recording and current-month conversion. Demo mode exposes one deterministic USD/CNY reference snapshot and remains read-only. Real mode uses the injected clock and persisted app services.
- Added matching `FX` namespaces to the web and native shells, enabled `YUNSHU_DATASET=real` in the web shell, and regenerated `web/src/mygo.ts`.
- Added `yunshu fx list` and `yunshu fx record`, `--reporting-currency` for report commands, stable help handling, and invalid-flag mapping to `YUNSHU_INVALID_ARGUMENT`.

## Verification

| Check | Result |
|---|---|
| `go test ./...` in `internal`, `app`, `cmd/yunshu`, `web` | passed |
| `go test -race ./...` in `internal`, `app`, `cmd/yunshu`, `cmd/yunshu-mcp` | passed |
| `go test -race ./...` in `web` | existing `internal/syncclient/e2e/TestTwoDBsPushPullConverge` race failure. The failure is in the pre-existing test server output buffer lifecycle and outside this task's write scope |
| Windows/amd64 `CGO_ENABLED=0` build, vet and `go test -exec=true` for `internal`, `app`, `cmd/yunshu`, `cmd/yunshu-mcp`, `web` | passed |
| `bun run generate` | passed |
| `bun run typecheck` and `bun test` in `web` | passed, 135 tests |
| `./tools/gate/run.sh --only contracts` | passed, 8/8 contracts |

## Compatibility note

The deployed SQLite schema accepts the existing audit entrypoint vocabulary. Desktop FX requests default to `desktop` at the binding boundary and use the existing native validation vocabulary when persisting the audit event, avoiding a schema migration in this scoped change.

## Scope note

`internal/app/reports.go` is included because `GenerateReport` owns the `ReportQuery` dispatch and must pass the new reporting currency into the allowed report implementation file.
