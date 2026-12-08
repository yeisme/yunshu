package main

import (
	"bytes"
	"testing"

	"github.com/egoist/mygo"
)

func TestLinuxPlatformAndUnknownFallback(t *testing.T) {
	for _, goos := range []string{"linux", "", "unknown"} {
		t.Run(goos, func(t *testing.T) {
			window := windowOptionsForPlatform(goos)
			if window.Frameless || window.TitleBarStyle != mygo.TitleBarDefault || window.TrafficLightPosition != nil {
				t.Fatal("expected native window chrome")
			}
			tray := trayOptionsForPlatformWithWindow(goos, nil)
			if tray.IconIsTemplate || !bytes.Equal(tray.Icon, trayIconColorPNG) {
				t.Fatal("expected the 32x32 color tray icon")
			}
			for id, accelerator := range map[string]string{
				"tray.quick_entry": "Ctrl+N",
				"tray.import_csv":  "Ctrl+I",
				"tray.privacy":     "Ctrl+Shift+P",
				"tray.show":        "", "tray.today": "", "tray.recurring": "", "tray.agents": "",
			} {
				item := tray.Menu.ItemByID(id)
				if item == nil || item.Click == nil || item.Disabled || item.Accelerator != accelerator {
					t.Fatalf("%s: expected active menu action with shortcut %q, got %+v", id, accelerator, item)
				}
				item.Click(item, nil)
			}
		})
	}
}
