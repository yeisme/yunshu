# W9 CSV legacy account commit fix (2026-12-01)

## Root cause
`internal/store/schema_v3.sql:18` enforces `CHECK (account_id GLOB 'acct_?*')` on `account`
(compat triggers also sync `ledger_accounts`, `internal/store/import.go` commit path).
`parseCSVRow` only validated the account prefix when `!legacy`, so `PreviewCSV` /
`PreviewCSVFile` (legacy=true, used by the desktop app and `importsvc`) carried raw
`DetectCSVFormat().SuggestedMapping.Account` labels (`零钱`, `花呗`, `招商银行(1234)`, `/`, bare
card digits such as `8899`) into `draft.Entry.AccountID`. `CommitImport` then failed with
`CHECK constraint failed: account_id GLOB 'acct_?*'`.

## Fix (`internal/store/import.go`)
```go
account := get(m.Account)
invalidAccount := account != "" && (!strings.HasPrefix(account, "acct_") || len(account) <= len("acct_"))
if account == "" || invalidAccount {
    account = defaultCSVAccount(p.SourceID, currency)
}
```
- Validation now mirrors the schema GLOB (prefix `acct_` and length > 5) in legacy AND strict mode.
- The `!legacy` pending-reason block is unchanged: strict mode still sets
  `pending_reason = "invalid_mapping"` when the mapped account is empty/invalid.
- Raw labels are preserved in `lineage_records.raw_row` (verified by tests).

## Regression tests
- `internal/importsvc/csv_direction_test.go`: `TestCSVChineseDirection` wechat, alipay and new
  `cmb credit card` (卡号末四位) subtests now run `CommitImport` end to end: `err == nil`,
  `Imported == len(Drafts)`, `Duplicates == 0`, replay `Imported == 0 / Duplicates == len(Drafts)`,
  all draft and committed `AccountID` canonical, raw labels (`零钱`, `花呗`, `招商银行(1234)`, `8899`, ...)
  present in `lineage_records.raw_row`.
- `internal/store/import_test.go`: `TestCSVLegacyNonCanonicalAccountCommit` — (a) `零钱`, `/`, `acct_`,
  empty fall back to `defaultCSVAccount` and commit; (b) `acct_manual_cmb` preserved verbatim;
  (c) strict `BeginJob→Parse→Commit` flags non-canonical rows `invalid_mapping` and commits.
- Pre-fix check: with `import.go` reverted, the three importsvc subtests fail
  (`draft row 2 carries non-canonical account "零钱"/"花呗"/"8899"`); with the fix they pass.

## Verification (all exit 0)
| Command | Result |
|---|---|
| `cd internal && go test -race ./store/... ./importsvc/...` | `ok yunshu/internal/store 44.897s`, `ok yunshu/internal/importsvc 2.026s` |
| `cd web && go test -race ./...` | `ok yunshu 8.923s`, `ok yunshu/internal/syncclient/e2e 13.414s` |
| `cd app && go test -race ./...` | `ok yunshu/app 9.255s`, `ok yunshu/app/pages 1.920s` |
| `cd internal && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go test -c -o /dev/null ./store ./importsvc` | exit 0 |
