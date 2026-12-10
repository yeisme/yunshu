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
| Android Widgets | `mobile/android-widget/` | Jetpack Glance 1.1 (`QuickSpendGlanceWidget`, `BudgetRunwayGlanceWidget`, `UpcomingBillsGlanceWidget`), Quick Settings `QuickEntryTileService`, and static launcher `shortcuts.xml`. |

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
- macOS with **Xcode 16+** (Command Line Tools installed, `xcode-select -p` pointing to `Xcode.app`)
- **Go 1.24+** and **Bun** (for `web/` frontend bundle)
- **MyGo CLI** (`go install github.com/egoist/mygo/cmd/mygo@v0.10.0`)
- Apple Developer signing team & App Group capability (`group.app.yunshu.mobile`) for physical device installation

### Android Build
- **JDK 17+** (`java`, `javac`)
- **Android SDK** (`ANDROID_HOME` or `ANDROID_SDK_ROOT`) with API 34+ platform & build-tools
- **Android NDK** (`ANDROID_NDK_HOME` or `$ANDROID_HOME/ndk/<version>`) for CGO `libsqlite3` + MyGo Go core
- **Go 1.24+**, **Bun**, and **MyGo CLI**

---

## 4. Build Commands

```bash
# Validate iOS toolchain & stage WidgetKit extension
./tools/mobile/build-ios.sh --check-only
./tools/mobile/build-ios.sh --simulator   # iOS Simulator build
./tools/mobile/build-ios.sh --device      # Signed iOS device build

# Validate Android toolchain & build APK/AAB with Glance widgets overlay
./tools/mobile/build-android.sh --check-only
./tools/mobile/build-android.sh --apk     # Debug/Release APK
./tools/mobile/build-android.sh --aab     # Play Store App Bundle
```

---

## 5. Embedding the iOS WidgetKit Extension in Xcode

After `tools/mobile/build-ios.sh` builds the MyGo iOS host project and stages `mobile/ios-widget/YunshuWidgets/`:
1. Open the generated `.xcodeproj` in Xcode.
2. Add a **Widget Extension** target named `YunshuWidgets` (Bundle ID `app.yunshu.mobile.widgets`), or link the staged `YunshuWidgets` folder.
3. Enable the **App Groups** capability on both the main app target and `YunshuWidgets` with identifier `group.app.yunshu.mobile`.
4. Set `YunshuWidgets.entitlements` and `Info.plist` from `mobile/ios-widget/YunshuWidgets/`.
5. Build & run on simulator or device; verify Home Screen widgets, Lock Screen accessories, and iOS 18 Control Center button.

---

## 6. No-Xcode Quick Capture via iOS Shortcuts

Even without building the native iOS app, users running Yunshu Desktop Hub or Yunshu Sync Server can trigger deterministic quick capture from iOS Shortcuts / Back Tap / Siri:
- **Method**: `POST https://<hub-host>/v1/shortcuts/quick-capture`
- **Headers**: `Authorization: Bearer <device-access-token>`, `Content-Type: application/json`
- **Body**: `{"text": "瑞幸 18.5 咖啡", "idempotency_key": "sc_<timestamp>"}`
