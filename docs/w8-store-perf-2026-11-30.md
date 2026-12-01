# W8 store performance

`internal/store.entries` now loads `ledger_entry_metadata.revision` and
`ledger_entry_metadata.source_refs` in the same `LEFT JOIN` query as each
ledger entry. The per-entry metadata `QueryRow` loop was removed for both the
legacy and normalized entry projections. Metadata remains fail-closed. A
missing revision or source reference value returns an error, and malformed
`source_refs` JSON still returns the unmarshal error.

## Benchmark

`BenchmarkStoreDatasetLoad5000` seeds 5,000 confirmed entries and measures
`Store.Dataset` and `Store.Entries` with allocations reported. Both runs used
the following command on an Apple M4 with `darwin/arm64` and `-benchtime=3s`.

```text
(cd internal && go test ./store -run '^$' -bench '^BenchmarkStoreDatasetLoad5000$' -benchtime=3s -count=1)
```

| Case | Before ns/op | After ns/op | Before B/op | After B/op | Before allocs/op | After allocs/op |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Dataset | 29,428,701 | 13,673,696 | 18,638,365 | 14,609,042 | 375,064 | 260,074 |
| Entries | 28,957,986 | 12,680,536 | 16,826,110 | 12,800,300 | 369,968 | 254,981 |

## Regression coverage

`TestEntriesJoinFetchesMetadataAndRejectsMissingMetadata` verifies exact
revision and source reference round-tripping through `Entries` and `Dataset`,
then removes one metadata row and verifies that `Entries` returns an error.
