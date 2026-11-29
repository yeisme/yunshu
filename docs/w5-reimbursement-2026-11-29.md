# W5-4 Reimbursement Closed Loop, SQLite v10 & `agg-net-reimb-v1` (2026-11-29)

## Summary

- **Schema v10 (`internal/store/schema_v10.sql`, `internal/store/migration_v10.sql`)**:
  - Added `reimbursement_claim`, `reimbursement_claim_item` (append-only, removal restricted to one-time `removed_at`/`removed_audit_id` tombstone via `trg_reimb_item_no_delete` and `trg_reimb_item_tombstone_only`), and `reimbursement_settlement` (immutable via `trg_reimb_settlement_no_update` and `trg_reimb_settlement_no_delete`).
  - Added lookup indexes `idx_reimb_claim_status`, `idx_reimb_item_entry` (partial `WHERE removed_at IS NULL`), `idx_reimb_item_claim`, `idx_reimb_settlement_claim`, and `idx_reimb_settlement_entry`.
  - Updated `internal/store/store.go` (`schemaVersion = 10`) and `internal/store/migration.go` (`installV10`, `v10Objects`, `hasV10Schema`, `case 0:` and `case 9:`), keeping confirmed `ledger_entries` rows completely immutable.

- **Application Domain & Basis Aggregation (`internal/app/errors.go`, `internal/app/reimbursement.go`)**:
  - Registered `CodeReimbursementExceeded = "YUNSHU_REIMBURSEMENT_EXCEEDED"` in `internal/app/errors.go`.
  - Implemented `CreateReimbursementClaim`, `AddReimbursementItem`, `RemoveReimbursementItem`, `TransitionReimbursementClaim`, and `RecordReimbursementSettlement` with durable idempotency, hash-chained `audit_events`, `changelog`, and optimistic revision locking (`YUNSHU_REVISION_CONFLICT`).
  - Enforced cross-currency `fx_snapshot_id` checks (`YUNSHU_CURRENCY_MIXED`), over-claim / over-settlement bounds (`YUNSHU_REIMBURSEMENT_EXCEEDED`), and legal state transitions (`draft -> submitted -> partially_settled -> settled` and `submitted | partially_settled -> rejected | written_off`).
  - Implemented `ComputeReimbursementBasis` supporting `basis: "gross"` (`agg-v1`) and `basis: "net_of_reimbursement"` (`agg-net-reimb-v1`) with rejected/written-off reflux, settlement income deduplication, and isolated `in_transit_receivable_minor`.

- **Desktop & Parity Bindings**:
  - Added `internal/desktop/reimbursement.go` covering both deterministic demo datasets and persisted real SQLite storage.
  - Added byte-identical `Reimbursements` bindings in `web/app_bindings.go` and `app/app_bindings.go`, wired into `web/main.go` and `app/main.go`, and regenerated `web/src/mygo.ts`.

## Verification

- `cmp web/app_bindings.go app/app_bindings.go`
- `(cd internal && go build ./... && go vet ./... && GOOS=windows go vet ./... && go test -race -v ./store/... -run 'TestReimbursement|TestMigrate' && go test -race -v ./app/... -run TestReimbursement && go test -race -v ./desktop/... -run TestDesktopReimbursement)`
- `(cd app && go test -v ./... -run TestNativeWebBindingNamespaceParity)`
- `./tools/gate/pr-open.sh T-yunshu-w5-reimbursement --allowed ... --local` (`gate.ok: true`)
