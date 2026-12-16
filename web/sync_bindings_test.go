package main

import (
	"strings"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/widgets"
)

func TestResolveDeepLinkAndScriptEscaping(t *testing.T) {
	cases := []struct {
		name      string
		rawURL    string
		wantOK    bool
		wantRoute string
		wantEvent string
		wantKey   string
		wantVal   string
	}{
		{"quick-add bare", "yunshu://quick-add", true, "#/ledger", "yunshu:open-mobile-quick-entry", "", ""},
		{"quick-add preset", "yunshu://quick-add?direction=expense&category=cat_food", true, "#/ledger", "yunshu:open-mobile-quick-entry", "category", "cat_food"},
		{"overview", "yunshu://overview", true, "#/overview", "", "", ""},
		{"today alias", "yunshu://today", true, "#/overview", "", "", ""},
		{"ledger", "yunshu://ledger", true, "#/ledger", "", "", ""},
		{"ledger pending", "yunshu://ledger?status=pending", true, "#/ledger?status=pending", "", "", ""},
		{"recurring", "yunshu://recurring", true, "#/recurring", "", "", ""},
		{"subscriptions", "yunshu://subscriptions?id=sub_1", true, "#/recurring?id=sub_1", "", "", ""},
		{"budgets", "yunshu://budgets", true, "#/planning", "", "", ""},
		{"sync", "yunshu://sync", true, "#/settings?section=sync", "", "", ""},
		{"sync conflicts", "yunshu://sync/conflicts", true, "#/settings?section=sync", "yunshu:open-sync-conflicts", "", ""},
		{"sync scan", "yunshu://sync/scan", true, "#/settings?section=sync", "yunshu:open-sync-scan", "", ""},
		{"pair with uri", "yunshu://pair?uri=yunshu-sync%3A%2F%2Fv2%3Fdata%3Dabc123", true, "#/settings?section=sync", "yunshu:open-sync-pair", "uri", "yunshu-sync://v2?data=abc123"},
		{"reject http scheme", "https://yunshu.app/overview", false, "", "", "", ""},
		{"reject unknown target", "yunshu://evil-route", false, "", "", "", ""},
		{"reject empty", "   ", false, "", "", "", ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			action, ok := resolveDeepLink(tc.rawURL)
			if ok != tc.wantOK {
				t.Fatalf("resolveDeepLink(%q) ok=%v, want %v (action=%+v)", tc.rawURL, ok, tc.wantOK, action)
			}
			if !ok {
				return
			}
			if action.HashRoute != tc.wantRoute {
				t.Errorf("HashRoute = %q, want %q", action.HashRoute, tc.wantRoute)
			}
			if action.EventName != tc.wantEvent {
				t.Errorf("EventName = %q, want %q", action.EventName, tc.wantEvent)
			}
			if tc.wantKey != "" && action.Detail[tc.wantKey] != tc.wantVal {
				t.Errorf("Detail[%q] = %q, want %q", tc.wantKey, action.Detail[tc.wantKey], tc.wantVal)
			}
			script := buildDeepLinkScript(action)
			if !strings.Contains(script, tc.wantRoute) {
				t.Errorf("script missing route %q: %s", tc.wantRoute, script)
			}
		})
	}

	// Ensure untrusted query payloads are JSON-encoded safely (no raw single-quote breakout).
	action, ok := resolveDeepLink("yunshu://pair?uri=test%27%3Balert%281%29%2F%2F")
	if !ok {
		t.Fatal("expected pair deep link to parse")
	}
	script := buildDeepLinkScript(action)
	if !strings.Contains(script, `"uri":"test';alert(1)//"`) {
		t.Fatalf("expected JSON-quoted detail payload, got: %s", script)
	}
}

func TestIsMobilePlatform(t *testing.T) {
	if !isMobilePlatform("ios") || !isMobilePlatform("android") {
		t.Fatal("ios and android must be detected as mobile")
	}
	for _, desktopOS := range []string{"darwin", "windows", "linux", ""} {
		if isMobilePlatform(desktopOS) {
			t.Errorf("%q must not be detected as mobile", desktopOS)
		}
	}
}

func TestTrayIncludesSyncItems(t *testing.T) {
	opts := trayOptionsForPlatform("darwin", nil)
	if status := opts.Menu.ItemByID("tray.sync_status"); status == nil || !status.Disabled {
		t.Fatalf("tray.sync_status should exist and be disabled, got %+v", status)
	}
	for id, wantLabel := range map[string]string{
		"tray.sync_settings": "多端同步与二维码",
		"tray.sync_now":      "立即同步",
	} {
		item := opts.Menu.ItemByID(id)
		if item == nil || item.Click == nil || item.Disabled {
			t.Fatalf("missing or inactive tray item %q", id)
		}
		if item.Label != wantLabel {
			t.Errorf("%s label = %q, want %q", id, item.Label, wantLabel)
		}
		item.Click(item, nil)
	}
}

func TestSyncAndWidgetsWebWrappers(t *testing.T) {
	s := testStore(t)
	installTestStore(t, s)

	st, err := (Sync{}).Status()
	if err != nil || st.Mode != "local_only" {
		t.Fatalf("Sync.Status: %+v err=%v", st, err)
	}

	prefs, err := (Widgets{}).GetPrefs()
	if err != nil || prefs.PrivacyMasked || len(prefs.QuickPresets) == 0 {
		t.Fatalf("Widgets.GetPrefs: %+v err=%v", prefs, err)
	}

	updated, err := (Widgets{}).UpdatePrefs(widgets.WidgetPrefs{PrivacyMasked: true})
	if err != nil || !updated.PrivacyMasked {
		t.Fatalf("Widgets.UpdatePrefs: %+v err=%v", updated, err)
	}

	snap, err := (Widgets{}).GetSnapshot()
	if err != nil || !snap.PrivacyMasked || snap.SchemaVersion != widgets.SnapshotSchemaVersion {
		t.Fatalf("Widgets.GetSnapshot: %+v err=%v", snap, err)
	}

	if _, err := (Widgets{}).ScanQRCode(); err == nil || app.ErrorCode(err) != "YUNSHU_UNSUPPORTED" {
		t.Fatalf("expected YUNSHU_UNSUPPORTED from Widgets.ScanQRCode on desktop, got err=%v code=%q", err, app.ErrorCode(err))
	}
}
