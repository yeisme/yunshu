# Yunshu v0.3.1 Backend Hardening, Audit Coverage & Archive Restore (2026-12-01)

## Summary of Fixes

1. **[P0] Audit Hash-Chain Tamper-Detection Coverage**
   - Updated `isAppAuditAction` (`internal/app/audit.go`) and `isCanonicalHashedAuditAction` (`internal/store/archive.go`) to cover all canonical app and vault action prefixes: `"entry."`, `"category."`, `"rule."`, `"subscription."`, `"goal."`, `"venture."`, `"account."`, `"anomaly."`, `"amortization."`, `"investment."`, `"confirmation."`, `"attachment."`, `"entity_memo."`, `"balance."`, `"fx."`, and `"reimbursement."`.
   - Verified `store.appendVaultAuditTx` and `app.ComputeEventHash` serialize identical canonical JSON payloads (`expected_revision = 0`, `idempotency_key = ""`).
   - Added regression tests (`TestIsAppAuditActionCoversAllCanonicalPrefixes`, `TestAuditChainDetectsTamperingOnBalanceVaultFXAndReimbursement` in `internal/app/audit_test.go`, and `TestIsCanonicalHashedAuditActionCoversAllPrefixes` in `internal/store/archive_test.go`) confirming tampering with `after_hash`, `resource_refs`, or `evidence_refs` on `balance.asset.create`, `attachment.attach`, `entity_memo.upsert`, `fx.snapshot_record`, and `reimbursement.claim_create` is rejected by both `App.VerifyAuditChain` and `store.VerifyArchiveBundle`.

2. **[P0] Complete `.ysarchive.zip` Verification + List + Restore**
   - Hardened `store.VerifyArchiveBundle` (`internal/store/archive.go`) with `verifyStagedAttachments` inspecting active `attachment_blob` rows in `stagedDB` (`SELECT DISTINCT b.rel_path, b.thumb_rel_path, b.sha256 ... WHERE l.removed_at IS NULL`), failing if any active blob or non-empty thumbnail is missing from `manifest.AttachmentHashes`, missing from zip entries, or fails SHA-256 verification against `attachment_blob.sha256`.
   - Added `store.ArchiveRecord` and `store.ListArchiveBundles(dir)` scanning regular `*.ysarchive.zip` files newest-first while rejecting symlink directories and ignoring symlink entries.
   - Added `(s *Store) RestoreArchiveBundle(ctx, archivePath)` + `store.ArchiveRestoreReport`: calls `VerifyArchiveBundle` first, stages `yunshu.db` and verified `attachments/...` into a `0700` temp dir with zip-slip/symlink guards, shares `restoreVerifiedSnapshot` (`checkpointTruncate(ctx, true)` + `.pre-restore` snapshot + `installSnapshot`), and installs verified attachments via `writePrivateVaultFile` (which also heals same-size corrupted blobs).
   - Wired `ListArchiveBundles() ([]StoreArchiveListItem, error)` and `RestoreArchiveBundle(archivePath string) (StoreArchiveRestoreResult, error)` in `internal/desktop/attachments.go`, byte-identical `{web,app}/store_bindings.go`, and regenerated `web/src/mygo.ts`.

3. **[P1] Multi-Currency BalanceSheet Accuracy & Field Preservation**
   - Fixed `internal/store/balance_sheet.go` (`assetSelectCols`) NULL `asset_class` fallback from invalid `'other'` to `CASE asset_type WHEN 'cash' THEN 'cash' WHEN 'security' THEN 'mixed' WHEN 'property' THEN 'self_use' ELSE 'cash' END` matching the schema `CHECK` constraint.
   - Extended `planning.AssetValuation` (`AssetType`, `AccountID`, `OriginalCostMinor`) and `planning.Liability` (`AccountID`, `OriginalShortTermMinor`, `FXMissing`) in `internal/planning/types.go` and `internal/app/balance_sheet.go`:
     - Foreign-currency `CostMinor` converts via `model.ConvertMinor` when FX is available and clears to `nil` when FX is missing while preserving `OriginalCostMinor`.
     - Non-unlinked foreign-currency liabilities with missing/stale FX (`cnyBal == nil`) set `BalanceMinor = nil`, `ShortTermMinor = nil`, and `FXMissing = true` while preserving `OriginalBalanceMinor` and `OriginalShortTermMinor`.
   - Updated `UpdateLiability` to support `ClearFields` (`annual_rate_bps`, `apr_bps`, `short_term_minor`, `principal_minor`, `billed_minor`), clear `PrincipalMinor` when `BilledMinor != nil && PrincipalMinor == nil`, and recompute `ShortTermMinor` on `credit_card`/`bnpl` when balance changes and `ShortTermMinor == nil`.
   - Updated `ArchiveAsset` & `ArchiveLiability` to accept variadic `actors ...store.AuditActor`, wired `desktop-user`/`desktop` (`normalized -> native`) from `internal/desktop/balance_sheet.go`.

4. **[P1] SQLite WAL `checkpointTruncate` Strictness**
   - Added `store.ErrCheckpointBusy` and `strict bool` parameter to `checkpointTruncate(ctx, strict)` in `internal/store/store.go`: returns `ErrCheckpointBusy` when `strict && busy != 0` after retries.
   - Kept `strict=false` in `Close`, `Backup`, and `ExportArchiveBundle`, and enforced `strict=true` in `Restore` and `RestoreArchiveBundle`.
   - Added `TestCheckpointTruncateStrictReturnsErrCheckpointBusy` in `internal/store/wal_test.go`.

5. **[P1] Version Alignment (`0.3.1`) & CLI `YUNSHU_DB` Env Support**
   - Aligned version to `"0.3.1"` in `internal/cli/cli.go`, `cmd/yunshu-mcp/protocol.go`, `internal/store/backup.go`, and `web/mygo.config.ts`.
   - Updated `cli.DefaultDBPath` (`internal/cli/cli.go`) to honor `YUNSHU_DB` when `--db` is omitted (`--db` > `YUNSHU_DB` > default path), matching `cmd/yunshu-mcp/main.go`.

## Verification (all exit 0)

| Check | Result |
|---|---|
| `cmp web/store_bindings.go app/store_bindings.go && cmp web/planner.go app/planner.go` | exit 0 (byte-identical) |
| `(cd internal && go test -race ./...)` | all 11 test packages `ok` (`app` 63.210s, `backup` 8.992s, `cli` 13.804s, `desktop` 18.953s, `importsvc` 7.417s, `ledger` 5.724s, `model` 4.143s, `obs` 2.045s, `planning` 12.835s, `store` 128.363s, `syncclient` 31.864s) |
| `(cd web && go test -race ./...)` | `yunshu` 24.633s, `yunshu/internal/syncclient/e2e` 21.472s |
| `(cd app && go test -race ./...)` | `yunshu/app` 11.165s, `yunshu/app/pages` 2.088s |
| `(cd cmd/yunshu && go test -race ./...)` | `yunshu/cmd/yunshu` 19.529s |
| `(cd cmd/yunshu-mcp && go test -race ./...)` | `yunshu/cmd/yunshu-mcp` 25.789s |
| `(cd internal && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go vet ./... && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go test -c -o /dev/null ./store)` | exit 0 |
| `(cd web && bun run typecheck && bun test && bun run build)` | `tsc --noEmit` exit 0; `175 pass, 0 fail` (883 `expect()` calls, 23 files); `Built 云枢 0.3.1` |
