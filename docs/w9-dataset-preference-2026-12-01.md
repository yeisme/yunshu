# W9 — Desktop dataset preference persistence (2026-12-01)

Both desktop shells (`web/` webview executable, `app/` native shell) now remember
the last dataset the user picked (`real` / `demo`) across restarts.

## Storage

`preferences.json` lives **beside the SQLite store** (`<dir(yunshu.db)>/preferences.json`,
e.g. `~/Library/Application Support/Yunshu/preferences.json`) and holds:

```json
{"dataset": "real"}
```

Implemented in `internal/desktop/preferences.go` (no platform-specific code):

| Function | Behaviour |
|---|---|
| `LoadDatasetPreference(storePath)` | `("", false)` for `""` / `:memory:` path, missing file, corrupt JSON or any value other than lowercase `real` / `demo`. |
| `SaveDatasetPreference(storePath, key)` | Rejects invalid `key` (even for no-op paths). No-op (`nil`) for `""` / `:memory:`. Creates the parent dir (0700), writes via temp file in the same dir → `Sync` → `Close` → `Rename`. On Windows a failed rename retries after removing the target. Temp file is removed on any failure. |
| `ResolveInitialDataset(env, storePath)` | 1) non-blank env wins and must be exactly `demo`/`real` (else error); 2) saved preference; 3) `demo`. |

## Precedence at startup

`YUNSHU_DATASET` (always wins, invalid → startup error) > saved `preferences.json` > `demo`.
Callers lowercase the env value first, preserving the native shell's pre-existing
case-insensitive behaviour.

## Wiring

- `web/main.go`: right after `setAppStore(store)`, resolves with `store.Path()` and sets
  `current` under `mu.Lock()`. Invalid `YUNSHU_DATASET` is fatal (previously silently ignored;
  the native shell already rejected it). Skipped under `MYGO_GENERATE`, so binding
  generation never touches user data (`web/src/mygo.ts` diff is empty).
- `web/workspace.go` `Workspace.SetDataset`: after `current = key`, persists with
  `s.Path()`; failure is logged (`slog.Warn`) and does not fail the switch.
- `app/today_service.go`: `newLocalToday()` resolves against `userStorePath()`
  (`store.UserDBPath`, a package variable seam) via `newLocalTodayWithStorePath(path)`;
  the resolved path is kept in `localToday.prefPath`. `switchDataset` persists to
  `prefPath`, falling back to `db.Path()` for fixtures built as `localToday{db: …}`;
  failures are logged only. Switching to `demo` never opens the store.

## Test isolation

- `app/today_service_test.go` has a `TestMain` that stubs `userStorePath` to `""`, so no
  `app` test (including `parity_test.go`'s `newLocalToday()` calls) can read the real
  `~/Library/Application Support/Yunshu/preferences.json`.
- Web/app persistence tests bind stores in `t.TempDir()` and restore package globals.
- Live user directory was inspected before/after test runs: no `preferences.json` created.

## Tests added

- `internal/desktop/preferences_test.go`: round-trip real/demo, exact file bytes, overwrite &
  no temp leftovers, parent-dir creation, invalid keys, missing/corrupt/empty/invalid/wrong-case/
  wrong-type files, unknown fields, `""`/`:memory:` no-ops (no files in cwd), env precedence
  both ways, blank env, invalid env errors, corrupt saved → demo.
- `web/workspace_pref_test.go`: `SetDataset("real")` writes `preferences.json`, re-resolve gives
  `real`, `YUNSHU_DATASET=demo` overrides, demo switch persists, rejected key persists nothing,
  persistence failure (blocked path) does not fail the switch.
- `app/today_service_test.go`: constructor precedence (incl. invalid env, unlocatable path),
  `newLocalTodayWithStorePath`, `switchDataset` persistence (db path, constructor path, no path,
  unwritable path).

## Verification

See the PR description / verifier hand-off for exact command outputs
(`go test -race` in `internal`, `web`, `app`; `bun run generate` leaves `web/src/mygo.ts`
unchanged; Windows `go vet` + `go test -c` cross-checks).
