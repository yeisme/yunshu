# Yunshu Mobile & Home Screen Widgets Guide

Yunshu delivers a single-codebase mobile architecture built on **MyGo (`github.com/egoist/mygo`)**, the shared Go E2EE sync engine (`internal/syncclient`), the privacy-safe widget snapshot engine (`internal/widgets`), and native OS widget extensions for **iOS WidgetKit** and **Android Jetpack Glance**.

---

## 1. Architecture Overview

| Layer | Package / Path | Responsibility |
| --- | --- | --- |
| SQLite Driver Split | `internal/store/driver_desktop.go` (`!ios && !android`)<br>`internal/store/driver_mobile.go` (`ios \|\| android`) | Desktop stays pure-Go `modernc.org/sqlite` (`CGO_ENABLED=0`). Mobile links system `libsqlite3` with WAL, foreign keys, FTS5, interactive transactions, and `sqlite3_backup`. |
| E2EE Sync Engine | `internal/syncclient/` | Zero-registration Argon2id + HKDF-SHA256 (`AuthKey` / `KEK`), AES-256-GCM envelope & blob encryption with strict AAD, TLS leaf cert SHA-256 pinning, 3-way field merge, persisted `sync_conflicts`, deferred FK/entity replay queue, SSE realtime watcher. |
| OS Credential Custody | `internal/syncclient/custody_*.go` | macOS Keychain (`darwin && !ios`), Windows DPAPI (`windows`), iOS Keychain / Android Keystore via `mygo.Secrets` (`ios \|\| android`), explicit refuse backend on headless Linux (`unavailable`). |
| Widget Snapshot Engine | `internal/widgets/` | Builds `WidgetSnapshotV1` (`widget_snapshot.json`) obeying `Unknown != 0`, single reporting currency, exact `int64 *_minor`, and `privacy_masked` balance stripping (`"¥••••"` + omitted `*_minor`). |
| Native Mobile Bridge | `internal/mobilebridge/` | MyGo plugin (`yunshu_mobile`) exposing native QR camera scanning (`scanQRCode`) and atomic OS container snapshot writes + widget reload (`writeWidgetSnapshot`). |
| iOS Widgets | `mobile/ios-widget/YunshuWidgets/` | SwiftUI WidgetKit (`QuickSpendWidget`, `BudgetRunwayWidget`, `UpcomingBillsWidget`, `LockScreenSummaryWidget`), iOS 18 `QuickAddControlWidget`, and Siri/Shortcuts `AppIntents` (`"用云枢记一笔"`). |
| Android Widgets | `mobile/android-widget/` | Jetpack Glance widgets (`QuickSpendGlanceWidget`, `BudgetRunwayGlanceWidget`, `UpcomingBillsGlanceWidget`, plus the v2 `QuickCapsuleGlanceWidget` / `PanoramaGlanceWidget`), Quick Settings `QuickEntryTileService`, static launcher `shortcuts.xml`, and the pure display-state logic in `logic/` that is unit-tested in CI. |

---

## 2. Shared Data & Deep Link Contracts

### 2.1 `widget_snapshot.json` Locations
- **iOS**: Shared App Group container `group.app.yunshu.mobile/widget_snapshot.json` (fallback `group.app.yunshu.desktop/widget_snapshot.json`), written atomically with `.completeFileProtectionUntilFirstUserAuthentication`.
- **Android**: Private app files directory `${context.filesDir}/widgets/widget_snapshot.json`, written atomically via temp file + `fsync` + `renameTo`.
- **Privacy Mask**: When `privacy_masked: true` is enabled in widget preferences, all `*_minor` fields are omitted from JSON and all display strings are written as `"¥••••"` before hitting shared OS storage.

### 2.2 Deep Links (`yunshu://`)
- `yunshu://quick-add` — Opens Quick Entry sheet.
- `yunshu://quick-add?direction=expense&category=cat_food` — Pre-selects direction and category.
- `yunshu://quick-add?direction=income` — Pre-selects income entry.
- `yunshu://today` — Opens Today overview.
- `yunshu://budgets` — Opens Monthly Budgets.
- `yunshu://subscriptions` — Opens Subscriptions & Upcoming Bills.
- `yunshu://sync/scan` — Opens Sync pairing QR scanner.

---

## 3. Prerequisites

### iOS Build
- macOS with **Xcode 16+** (Command Line Tools installed, `xcode-select -p` pointing at `Xcode.app`)
- **Go 1.24+** and **Bun** (for the `web/` frontend bundle)
- **MyGo CLI** — installs with the pinned dev dependency: `cd web && bun install` (`web/node_modules/.bin/mygo`), or `go install github.com/egoist/mygo/cmd/mygo@v0.10.0`
- Apple Developer signing team & App Group capability (`group.app.yunshu.mobile`) for physical device installation

### Android Build
- **JDK 17+** (`java`, `javac`; CI exports `JAVA_HOME` from the runner's preinstalled JDK 17)
- **Android SDK** (`ANDROID_HOME` or `ANDROID_SDK_ROOT`) with `platforms;android-35` and `build-tools;35.0.0`
- **Android NDK** (`ANDROID_NDK_HOME` or `$ANDROID_HOME/ndk/<version>`) for CGO `libsqlite3` + the MyGo Go core. CI installs NDK r27c (`27.2.12479018`) and can be overridden with the repo variable `ANDROID_NDK_VERSION`.
- **Go 1.24+**, **Bun**, and the pinned **MyGo CLI** (`web/node_modules/.bin/mygo`)

> `CGO_ENABLED=0` stays mandatory for desktop / `yunshud` / CLI / MCP. The Android APK is the single documented exception: MyGo builds it through the NDK with `CGO_ENABLED=1`.

---

## 4. Build Commands

```bash
# iOS
./tools/mobile/build-ios.sh --check-only
./tools/mobile/build-ios.sh --simulator   # iOS Simulator build
./tools/mobile/build-ios.sh --device      # Signed iOS device build

# Android (MyGo output: web/build/android/yunshu-<version>.apk)
./tools/mobile/build-android.sh --check-only   # toolchain + staging-target writability
./tools/mobile/build-android.sh --dry-run      # print the full plan, incl. staging target
./tools/mobile/build-android.sh --apk          # APK
./tools/mobile/build-android.sh --aab          # Play Store App Bundle
```

### 4.1 Widget staging (no more `overlay/` copies)

MyGo's `project()` writer only creates template files at the start of a build and never deletes extra
files, so the widgets are staged **into the generated `:mygo` module before `mygo build` runs**:

```bash
./tools/mobile/stage-android-widgets.sh            # used by build-android.sh
./tools/mobile/stage-android-widgets.sh --dry-run  # print the staging plan
./tools/mobile/stage-android-widgets.sh --check-only
```

What it guarantees:

| Rule | Reason |
| --- | --- |
| Kotlin sources land in `web/.mygo/android/mygo/src/main/java/app/yunshu/widgets/` | the `:mygo` library module already carries the Glance dependency and `YunshuMobilePlugin.kt` |
| `mobile/android-widget/test/` is **never** copied | test sources must not ship in the APK |
| `res/values/strings.xml` is renamed to `yunshu_widget_strings.xml` | avoids clobbering the host's own `strings.xml` |
| `res/xml/*.xml` (incl. `shortcuts.xml`) and `res/drawable/ic_ys_*.xml` are copied | widget metadata + icons |
| previously staged copies are removed first | deleted upstream files cannot linger |

The old `dist/mobile/android/overlay` copy step has been removed; `web/.mygo/` is git-ignored.

### 4.2 APK verification

```bash
./tools/mobile/verify-android-apk.sh web/build/android/*.apk
```

Assertions (all via `$ANDROID_HOME/cmdline-tools/latest/bin/apkanalyzer`):

- the five receivers exist in `AndroidManifest.xml` (`QuickSpendWidgetReceiver`, `BudgetRunwayWidgetReceiver`,
  `UpcomingBillsWidgetReceiver`, `QuickCapsuleWidgetReceiver`, `PanoramaWidgetReceiver`);
- `QuickEntryTileService` exists and holds `android.permission.BIND_QUICK_SETTINGS_TILE`;
- the dex defines `app.yunshu.widgets.WidgetDisplayLogic` and every `*GlanceWidget`;
- `resources names --type xml` still contains every `yunshu_widget_*` entry;
- `manifest min-sdk` is exactly `26`;
- `apksigner verify --print-certs` SHA-256 matches the repo variable `YUNSHU_ANDROID_CERT_SHA256`
  (skipped with a warning when the variable is absent, e.g. fork PRs);
- the APK stays below 80MB (warning only).

`APKANALYZER` / `APKSIGNER` can be overridden — that is how the negative test injects a stub analyzer
whose manifest lacks a receiver and asserts a non-zero exit.

### 4.3 Native display-state logic tests

```bash
./tools/mobile/native-logic-test.sh kotlin   # mobile/android-widget/logic + test + generated vectors
./tools/mobile/native-logic-test.sh swift    # iOS WidgetDisplayLogic + Tests + generated vectors
```

- `kotlin` uses `kotlinc` from `PATH`; when absent it downloads the pinned
  `kotlin-compiler-2.0.21.zip` from the JetBrains release page and verifies its SHA-256
  (`0352c0a4…7bcf2a`) before extracting, then runs the tests with `java -jar`.
- `swift` compiles with `xcrun swiftc -parse-as-library` on macOS.
- Missing logic/vector files are skipped with a notice so this lane can land before the
  Android/iOS lanes deliver their sources; set `YUNSHU_NATIVE_LOGIC_STRICT=1` to make that a failure.

---

## 5. CI: `.github/workflows/mobile-android.yml` & `mobile-ios-check.yml`

| Workflow | Trigger | What runs |
| --- | --- | --- |
| `Mobile Android APK` | push to `main` (mobile paths), any PR touching those paths, manual dispatch with `signing: release\|debug` | `widget-logic` (Kotlin vectors) → `apk` (SDK/NDK pin, MyGo build, `verify-android-apk.sh`, checksums, artifact upload) |
| `Mobile iOS Check` | push/PR touching `mobile/ios-widget/**`, vectors, `tools/mobile/**` | `xcrun --sdk iphoneos swiftc -typecheck` over `YunshuWidgets/*.swift`, then `native-logic-test.sh swift` |

`ci.yml` builds/tests the Go matrix with `CGO_ENABLED=0` for `web`, `internal`, `cmd/yunshu`,
`cmd/yunshu-mcp` **and `server`** (Linux + Windows), and parses both mobile workflows as YAML.

### 5.1 Release signing & upgrade-compatibility

`web/mygo.config.ts` is environment-driven (identifier stays frozen at `app.yunshu.desktop`):

| Env | Effect |
| --- | --- |
| `YUNSHU_ANDROID_KEYSTORE` | release keystore path; without it MyGo signs with the debug key |
| `YUNSHU_ANDROID_KEY_ALIAS` | key alias inside the keystore (default `yunshu`) |
| `YUNSHU_ANDROID_VERSION_CODE` | `versionCode = 1_000_000 + value`; CI passes `github.run_number` so every build is monotonically upgradeable |
| `MYGO_ANDROID_KEYSTORE_PASSWORD`, `MYGO_ANDROID_KEY_PASSWORD` | keystore / key passwords (read by MyGo) |

Required repository configuration:

- secrets: `YUNSHU_ANDROID_KEYSTORE_B64` (base64 of the `.jks`), `YUNSHU_ANDROID_KEY_ALIAS`,
  `MYGO_ANDROID_KEYSTORE_PASSWORD`, `MYGO_ANDROID_KEY_PASSWORD`
- variable: `YUNSHU_ANDROID_CERT_SHA256` (expected signer digest, compared on every release build)
- optional variable: `ANDROID_NDK_VERSION`

Fork PRs never get secrets, so they build and verify receivers/classes/resources only: the artifact is
named `yunshu-android-<sha>-debugsigned`, kept 3 days, and the job summary says
「调试签名，不可覆盖升级，勿安装」.

---

## 6. Automation tokens (`yst_`) & structured v2 quick capture

### 6.1 Issuing a token

Automation tokens belong to **your own hub** (no third-party account). The server stores only the
SHA-256 hash, so revoking is immediate and the plaintext is shown exactly once.

| Property | Value |
| --- | --- |
| Format | `yst_` + `base64url(32 random bytes)`; the token body is 43 characters |
| Scopes | `widgets:read` (read snapshots), `capture:pending` (quick capture forced to `pending`), `capture:confirm` (also allows `confirm:true`). Only `widgets:read` is preselected |
| Options | `force_masked` (default `false`), `ttl_days` (`0` = never, max `365`, default `180`), `label` (1–64 chars) |
| Limit | at most 20 active tokens per hub |

Issue and manage via HTTP (session auth; cookie auth needs CSRF):

```bash
# Create (plaintext returned once, 201)
curl -sS -X POST https://<hub-host>/v1/automation/tokens \
  -H 'Content-Type: application/json' \
  -b 'yunshu_session=<session-cookie>' \
  -d '{"label":"KWGT","scopes":["widgets:read"],"force_masked":true,"ttl_days":180}'

curl -sS https://<hub-host>/v1/automation/tokens -b 'yunshu_session=<session-cookie>'   # list (no plaintext)
curl -sS -X POST https://<hub-host>/v1/automation/tokens/<token_id>/revoke -b '...'      # revoke
```

or from `yunshud`:

```bash
yunshud tokens create --label KWGT --scope widgets:read [--force-masked] [--ttl-days 180]
yunshud tokens list
yunshud tokens revoke <token_id>
```

`yst_` tokens are **only** accepted by `GET /v1/widgets/snapshot` and `POST /v1/shortcuts/quick-capture`.
Every `/api/rpc/*` call with an `yst_` token returns `401`, and token management is not exposed through
`rpcgateway` — the PWA can only manage tokens through `/v1/automation/tokens`.

### 6.2 Structured quick capture (v2)

`POST /v1/shortcuts/quick-capture` accepts a superset of the v1 body (`DisallowUnknownFields` still applies):

```json
{
  "idempotency_key": "qc_01JF0X9Z4T7Q",
  "amount_minor": 1850,
  "currency": "CNY",
  "direction": "expense",
  "category_id": "cat_food",
  "account_id": "acct_wechat",
  "merchant_name": "瑞幸",
  "note": "",
  "occurred_at": "2026-12-15T08:30:00+08:00",
  "confirm": true
}
```

| Rule | Violation |
| --- | --- |
| `idempotency_key` required, 1–200 printable ASCII chars | `400 YUNSHU_INVALID_ARGUMENT` |
| exactly one of `text` / `amount_minor` | `400` (「text 与 amount_minor 互斥」) |
| `amount_minor` integer > 0 | `400` |
| `confirm:true` requires an explicit `amount_minor` | `400` (「直接确认仅支持结构化金额」) |
| `confirm:true` requires a full device session or a token with `capture:confirm` | `403 YUNSHU_SCOPE_DENIED` |
| structured capture requires the host to wire the v2 hook | `404 YUNSHU_NOT_FOUND` |

```bash
curl -sS -X POST https://<hub-host>/v1/shortcuts/quick-capture \
  -H 'Authorization: Bearer yst_…' \
  -H 'Content-Type: application/json' \
  -d '{"idempotency_key":"qc_20261215_01","amount_minor":1850,"merchant_name":"瑞幸","direction":"expense","category_id":"cat_food","confirm":true}'
```

- **Text path (v1)** is unchanged: `entrypoint=import`, always `pending`. Natural-language amounts are inferences, so they can never be auto-confirmed.
- **Structured path** records with `actor_type=user`, `entrypoint=native`; `confirm:true` goes through the
  「保存并直接确认」 transaction (audit events `entry.record` + `entry.confirm` in one SQLite transaction).
- Response adds `amount_minor`, `status`/`confirmed`, `revision`, `amount_text`, `audit_ids`, `idempotent_replay`.

### 6.3 No-Xcode iPad/iPhone shortcuts

Without building the native iOS app, Shortcuts / Back Tap / Siri can still call the hub:

- **Endpoint**: `POST https://<hub-host>/v1/shortcuts/quick-capture`
- **Headers**: `Authorization: Bearer yst_…` (scope `capture:confirm` or `capture:pending`), `Content-Type: application/json`
- **Body**: the structured v2 JSON above (or the legacy `{"text": "瑞幸 18.5 咖啡", "idempotency_key": "sc_<timestamp>"}` form, which stays pending)

> Never put a token in a URL query string (KWGT's `wg()` cannot set headers; use HTTP Shortcuts/Tasker to
> broadcast the value instead).

---

## 7. Recommended deployment: Tailscale HTTPS as the single PWA source

1. Start the sync hub on the Mac: the desktop app (`:8787`, web enabled) or
   `yunshud serve --ledger-db <db> --enable-web`.
2. Enable MagicDNS + HTTPS Certificates in the tailnet admin, then run
   `tailscale serve --bg http://127.0.0.1:8787` (check `tailscale serve --help` for your build) and note
   `https://<mac>.<tailnet>.ts.net`.
3. Set that HTTPS URL as `public_url` in the hub settings; it becomes the first pairing candidate.
4. Install the PWA on the phone **only** from this HTTPS origin: Service Workers, `crypto.subtle`
   (offline-queue encryption) and PWA installation all require a secure context, and self-signed
   certificates block Service Worker registration. Different origins isolate IndexedDB and sessions,
   so there must be exactly one canonical source.
5. The native app pins the TLS leaf certificate SHA-256 instead, so it may keep using any candidate
   (LAN or Tailscale IP, HTTP or self-signed HTTPS).

---

## 8. Embedding the iOS WidgetKit Extension in Xcode

After `tools/mobile/build-ios.sh` builds the MyGo iOS host project and stages `mobile/ios-widget/YunshuWidgets/`:
1. Open the generated `.xcodeproj` in Xcode.
2. Add a **Widget Extension** target named `YunshuWidgets` (Bundle ID `app.yunshu.mobile.widgets`), or link the staged `YunshuWidgets` folder.
3. Enable the **App Groups** capability on both the main app target and `YunshuWidgets` with identifier `group.app.yunshu.mobile`.
4. Set `YunshuWidgets.entitlements` and `Info.plist` from `mobile/ios-widget/YunshuWidgets/`.
5. Build & run on simulator or device; verify Home Screen widgets, Lock Screen accessories, and the iOS 18 Control Center button.
